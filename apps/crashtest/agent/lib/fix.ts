// Pure rules of the fix flow: what the engine's fix result says, when a PR may be opened, what the PR says, and the
// steps that create it once. Nothing here is imported from the engine; the shapes are the subset of its JSON used.
import { z } from "zod";
import { LabInputError } from "./lab.ts";

/** A fix result as open_fix_pr takes it: stars are the engine's whole 1–5 (null is not evaluated). */
const STARS = z.number().int().min(1).max(5).nullable();
export const fixResultSchema = z.object({
  tool: z.string(),
  before: STARS,
  after: STARS,
  strategy: z.string().nullable(),
  improved: z.boolean(),
  worse: z.boolean(),
  runs: z.number().int().min(0),
  eve: z.string().nullable(),
});

/** What open_fix_pr is told about a tool's fix: the fields the guard compares with the lab. */
export type FixSummary = z.infer<typeof fixResultSchema>;

/** Where a fix's identity fields came from: the repository's crashtest.config.json, the fixer, or the defaults. */
export type IdentitySource = "config" | "fixer" | "default";

export interface FixResult {
  tool: string;
  before: number | null;
  after: number | null;
  strategy: string | null;
  improved: boolean;
  worse: boolean;
  /** The runs of the chosen candidate's lane, and the eve version of its lab (for the PR's lab line). */
  runs: number;
  eve: string | null;
  /** The fields the op-key is built from, and where they came from. */
  identity: string[];
  identitySource: IdentitySource;
}

interface RatingJson {
  stars: number | null;
  cells?: { cellId: string; kind: string }[];
}

interface FixOutcomeJson {
  tool: string;
  identity?: unknown;
  identitySource?: unknown;
  before: RatingJson;
  chosen: { strategy: string; after?: RatingJson; runs?: number; eveVersion?: string } | null;
}

/** The engine's identity source as the agent names it: `--identity` is how the fixer's choice reaches the engine. */
const SOURCES: Record<string, IdentitySource> = { flag: "fixer", config: "config", default: "default" };

/**
 * The requested tools whose identity the fixer must choose: those the report does not say come from the repository's
 * crashtest.config.json (whose identity the engine then uses as it is).
 */
export function fixerTools(report: { tools: { tool: string; identitySource?: string }[] }, tools: string[]): string[] {
  return tools.filter((tool) => report.tools.find((entry) => entry.tool === tool)?.identitySource !== "config");
}

/** How bad a cell verdict is, as the engine orders them. */
const SEVERITY: Record<string, number> = { clean: 0, "phantom-failure": 1, "lost-effect": 1, dup: 2, invalid: 3 };

function severity(kind: string): number {
  return SEVERITY[kind] ?? 3;
}

/** Whether any cell of `after` has a worse verdict than the same cell before. */
function cellWorse(before: RatingJson, after: RatingJson): boolean {
  const was = new Map((before.cells ?? []).map((cell) => [cell.cellId, severity(cell.kind)]));
  return (after.cells ?? []).some((cell) => was.has(cell.cellId) && severity(cell.kind) > was.get(cell.cellId)!);
}

function isOutcome(json: unknown, tool: string): json is FixOutcomeJson {
  if (typeof json !== "object" || json === null) return false;
  const o = json as Record<string, unknown>;
  return o.tool === tool && typeof o.before === "object" && o.before !== null && "chosen" in o;
}

/** The result of `crashtest fix --tool <tool>` from its `.crashtest/fix/<tool>.json`. */
export function fixResultOf(json: unknown, tool: string): FixResult {
  if (!isOutcome(json, tool)) throw new Error(`the fix output is not a crashtest fix result for ${tool}`);
  const before = json.before.stars;
  const chosen = json.chosen;
  // An engine older than the identity source wrote neither field reliably: its identity reads as the defaults.
  const identity = Array.isArray(json.identity) ? json.identity.filter((field): field is string => typeof field === "string") : [];
  const identitySource = (typeof json.identitySource === "string" && Object.hasOwn(SOURCES, json.identitySource) ? SOURCES[json.identitySource] : undefined) ?? "default";
  if (chosen === null) return { tool, before, after: null, strategy: null, improved: false, worse: false, runs: 0, eve: null, identity, identitySource };
  const after = chosen.after?.stars ?? null;
  const improved = before !== null && after !== null && after > before;
  const worse = after === null || (before !== null && after < before) || (chosen.after !== undefined && cellWorse(json.before, chosen.after));
  return { tool, before, after, strategy: chosen.strategy, improved, worse, runs: chosen.runs ?? 0, eve: chosen.eveVersion ?? null, identity, identitySource };
}

/** Same tools in the same order, with the same stars and strategies. */
export function fixMatches(claimed: FixSummary[], lab: FixSummary[]): boolean {
  return (
    claimed.length === lab.length &&
    claimed.every((c, i) => {
      const l = lab[i]!;
      return c.tool === l.tool && c.before === l.before && c.after === l.after && c.strategy === l.strategy;
    })
  );
}

/**
 * A PR may be opened only for the lab's own results and files (the ones the approval named), when at least one tool
 * improved and none got worse.
 */
export function openFixGuard(
  claimed: { results: FixSummary[]; files: string[] },
  lab: { results: FixSummary[]; files: string[] },
): { ok: true } | { ok: false; error: string } {
  if (!fixMatches(claimed.results, lab.results)) return { ok: false, error: "the fix summary does not match the lab's fix result; run prepare_fix again" };
  const named = [...new Set(claimed.files)].sort();
  const written = [...new Set(lab.files)].sort();
  if (named.length !== written.length || named.some((file, i) => file !== written[i])) {
    return { ok: false, error: "the files to commit do not match the files the lab's fix changed; run prepare_fix again" };
  }
  if (written.length === 0) return { ok: false, error: "the lab's fix changed no file, so there is nothing to open a pull request for" };
  if (!lab.results.some((result) => result.improved)) return { ok: false, error: "no tool improved in the lab, so there is nothing to open a pull request for" };
  if (lab.results.some((result) => result.worse)) return { ok: false, error: "a fix made a cell worse in the lab, so no pull request is opened" };
  return { ok: true };
}

/**
 * The repo-relative files a fix PR commits: those the engine's chosen candidates wrote (`chosen.files`, relative to
 * the app dir), kept only when git sees them changed. Anything else that changed in the clone is left out.
 */
export function patchFilesOf(appDir: string, outcomes: unknown[], changed: string[]): string[] {
  const written = new Set<string>();
  for (const outcome of outcomes) {
    const files = (outcome as { chosen?: { files?: unknown } } | null)?.chosen?.files;
    if (!Array.isArray(files)) continue;
    for (const file of files) {
      const path = (file as { path?: unknown } | null)?.path;
      if (typeof path === "string" && path !== "") written.add(appDir === "." ? path : `${appDir}/${path}`);
    }
  }
  return [...new Set(changed)].filter((path) => written.has(path)).sort();
}

/** Whether GitHub's compare of `<default>...<base>` puts the base on the default branch (its tip or an ancestor). */
export function baseIsOnDefault(status: string | undefined): boolean {
  return status === "identical" || status === "behind";
}

/** The engine's notes for a patch: the trade-off, the store and what production requires. */
export function fixNotes(stdout: string): string[] {
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^(Trade-off:|Store:|Production requires)/.test(line));
}

/**
 * The path in the lab that `read_source` reads for `path`, relative to the app dir. An absolute path, a drive or UNC
 * path, a `..` segment, a backslash or an `.env*` file is refused.
 */
export function sourcePathOf(appDir: string, path: string): string {
  const refuse = (why: string): never => {
    throw new LabInputError(`read_source refuses ${JSON.stringify(path)}: ${why}`);
  };
  if (path === "") refuse("the path is empty");
  if (path.includes("\\")) refuse("use forward slashes");
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) refuse("the path must be relative to the app directory");
  const segments = path.split("/").filter((segment) => segment !== "" && segment !== ".");
  if (segments.includes("..")) refuse("the path must stay inside the app directory");
  if (segments.length === 0) refuse("the path names no file");
  if (/^\.env/i.test(segments.at(-1)!)) refuse("environment files are never read");
  const rel = segments.join("/");
  return appDir === "." ? rel : `${appDir}/${rel}`;
}

/** The identity fields the fixer chose, checked before they reach `--identity`: input field names only. */
export function identityFields(fields: string[]): string[] {
  if (fields.length === 0) throw new LabInputError("the fixer chose no identity fields");
  for (const field of fields) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(field)) throw new LabInputError(`identity field ${JSON.stringify(field)} is not an input field name`);
  }
  return fields;
}

/** A repo-relative path a fix PR may write: plain, relative, never under `.github/` or `.git/`. */
function isPatchPath(path: unknown): boolean {
  if (typeof path !== "string" || path === "" || path.includes("\\") || path.startsWith("/")) return false;
  const segments = path.split("/");
  return !segments.some((segment) => segment === "" || segment === "." || segment === "..") && segments[0] !== ".github" && segments[0] !== ".git";
}

/** `call.settled` carries no tool name: open_fix_pr's output is recognized by its shape, and only a safe one is accepted. */
export function isFixPrOutput(output: unknown): output is { auditId: string; repository: string; base: string; branch: string; title: string; body: string; files: { path: string; content: string }[] } {
  if (typeof output !== "object" || output === null) return false;
  const o = output as Record<string, unknown>;
  return (
    typeof o.auditId === "string" &&
    /^a[0-9a-f]{12}$/.test(o.auditId) &&
    typeof o.repository === "string" &&
    typeof o.base === "string" &&
    /^[0-9a-f]{40}$/.test(o.base) &&
    o.branch === prBranch(o.auditId) &&
    typeof o.title === "string" &&
    typeof o.body === "string" &&
    Array.isArray(o.files) &&
    o.files.length > 0 &&
    o.files.every((file) => typeof file === "object" && file !== null && isPatchPath((file as Record<string, unknown>).path) && typeof (file as Record<string, unknown>).content === "string")
  );
}

export function prBranch(auditId: string): string {
  return `crashtest/fix-${auditId}`;
}

export function prTitle(tools: string[]): string {
  return `Crash-safety fix for ${tools.map((tool) => `\`${tool}\``).join(", ")}`;
}

function stars(value: number | null): string {
  return value === null ? "not evaluated" : `${"★".repeat(value)}${"☆".repeat(5 - value)}`;
}

/** The PR body: the fix marker, one line per tool, the engine's notes, the lab conditions and the approver, with no @. */
export function prBody(o: { auditId: string; results: FixResult[]; notes: string[]; runs: number; eve: string; commit: string; approver: string }): string {
  const lines = [
    `<!-- crashtest:fix:${o.auditId} -->`,
    "## Crash-safety fix",
    "",
    "Crashtest crashed these tools mid-turn in a lab, applied the patch below and crashed them again:",
    "",
    ...o.results.map((r) => `- \`${r.tool}\`: ${stars(r.before)} → ${stars(r.after)} with ${r.strategy ?? "no patch"}`),
  ];
  if (o.notes.length > 0) lines.push("", "Notes:", "", ...[...new Set(o.notes)].map((note) => `- ${note}`));
  lines.push(
    "",
    `In lab: ${o.runs} runs, eve ${o.eve}, commit ${o.commit.slice(0, 7)}.`,
    "The lab result describes the lab only; review the patch before merging.",
    "",
    `Approved in the thread by ${o.approver.replaceAll("@", "")}.`,
    "",
  );
  return lines.join("\n");
}

/** An identity as eve passes it to a tool: the GitHub channel puts the login in `subject` and `attributes.user_login`. */
export type Identity = { attributes?: Readonly<Record<string, unknown>>; subject?: string };

/**
 * Who approved the fix PR. eve 1.5.0 sets `ctx.approval` only under an approval `response` policy; with the default
 * rule only the requester may answer, so the approver is the turn's caller. The first non-empty login wins.
 */
export function approverOf(approval: { responder: Identity } | undefined, caller: Identity | null | undefined): string {
  for (const who of [approval?.responder, caller]) {
    for (const value of [who?.attributes?.user_login, who?.subject]) {
      if (typeof value === "string" && value !== "") return value;
    }
  }
  return "the requester";
}

/** The comment that links the PR in the thread, posted once per audit. */
export function prComment(auditId: string, url: string): string {
  return `<!-- crashtest:pr:${auditId} -->\nThe fix pull request: ${url}`;
}

/** What is left to do to open the audit's PR: an existing branch, PR or link comment is reused, not made again. */
export function prSteps(existing: { ref: boolean; pr: string | null; commented: boolean }): ("create-tree" | "create-commit" | "create-ref" | "create-pr" | "comment")[] {
  const steps: ("create-tree" | "create-commit" | "create-ref" | "create-pr" | "comment")[] = [];
  if (!existing.ref) steps.push("create-tree", "create-commit", "create-ref");
  if (existing.pr === null) steps.push("create-pr");
  if (!existing.commented) steps.push("comment");
  return steps;
}
