// Template tokens in a fixture's answer, so a canned response can repeat what the request carried: a path segment
// (an id the client chose) or a value of the request body. Pure and dependency-free: the preload resolves the tokens
// for every answer, and the config loader checks them when it reads the file.
//
// A token is `{{…}}` whose content is `body`, or starts with `path.` or `body.`:
//   {{path.N}}         the N-th non-empty segment of the request path, from 0; a negative N counts from the end
//   {{body}}           the whole request body, as the fake provider parses it
//   {{body.a.b.0}}     a value inside the body; a numeric segment indexes an array
// A string that is exactly one token becomes the value, with its JSON type; a token inside longer text is written
// into it (a string as it is, any other value as JSON). A value that does not exist is null as a whole token and
// empty text inside a string. Any other `{{…}}`, such as `{{firstName}}` in a canned email text, stays literal.
import { isRecord } from "./normalize.ts";

export interface TemplateRequest {
  /** The raw URL pathname of the request. */
  path: string;
  /** The request body as the fake provider parses it. */
  body: unknown;
}

const BRACES = /\{\{([^{}]*)\}\}/g;
const WHOLE = /^\{\{([^{}]*)\}\}$/;
const PATH_TOKEN = /^path\.(-?\d+)$/;
const BODY_TOKEN = /^body(?:\.[^.]+)+$/;

/** Whether `content` (the text between the braces) is a token at all, well formed or not. */
function isToken(content: string): boolean {
  return content === "body" || content.startsWith("path.") || content.startsWith("body.");
}

function wellFormed(content: string): boolean {
  return content === "body" || PATH_TOKEN.test(content) || BODY_TOKEN.test(content);
}

const MISSING = Symbol("missing");

/** The request value a well-formed token names, or MISSING. */
function lookup(content: string, request: TemplateRequest): unknown {
  if (content === "body") return request.body;
  const path = PATH_TOKEN.exec(content);
  if (path) {
    const segments = request.path.split("/").filter((segment) => segment !== "");
    const n = Number(path[1]);
    const index = n < 0 ? segments.length + n : n;
    return index >= 0 && index < segments.length ? segments[index] : MISSING;
  }
  let current: unknown = request.body;
  for (const segment of content.split(".").slice(1)) {
    if (Array.isArray(current) && /^\d+$/.test(segment) && Number(segment) < current.length) current = current[Number(segment)];
    else if (isRecord(current) && Object.hasOwn(current, segment)) current = current[segment];
    else return MISSING;
  }
  return current === undefined ? MISSING : current;
}

function resolveString(text: string, request: TemplateRequest): unknown {
  const whole = WHOLE.exec(text);
  if (whole?.[1] !== undefined && isToken(whole[1]) && wellFormed(whole[1])) {
    const value = lookup(whole[1], request);
    return value === MISSING ? null : value;
  }
  return text.replace(BRACES, (match, content: string) => {
    if (!isToken(content) || !wellFormed(content)) return match;
    const value = lookup(content, request);
    if (value === MISSING) return "";
    return typeof value === "string" ? value : (JSON.stringify(value) ?? "");
  });
}

/** A copy of `value` with every token resolved against the request; `value` is not mutated. */
export function resolveTemplate(value: unknown, request: TemplateRequest): unknown {
  if (typeof value === "string") return resolveString(value, request);
  if (Array.isArray(value)) return value.map((item) => resolveTemplate(item, request));
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, resolveTemplate(inner, request)]));
  return value;
}

/** The malformed tokens in `value` (`{{path.x}}`, `{{body.}}`), as written, depth first. */
export function templateProblems(value: unknown): string[] {
  if (typeof value === "string") {
    return [...value.matchAll(BRACES)].filter((match) => isToken(match[1] ?? "") && !wellFormed(match[1] ?? "")).map((match) => match[0]);
  }
  if (Array.isArray(value)) return value.flatMap(templateProblems);
  if (isRecord(value)) return Object.values(value).flatMap(templateProblems);
  return [];
}
