// Pure rules of the GitHub channel: who can start a turn, and how a GitHub write is marked so it happens once.

/** Repository permissions that may start an audit. */
const WRITE_PERMISSIONS = new Set(["admin", "maintain", "write"]);

/**
 * Whether a new comment starts a turn: it mentions the bot, a person wrote it, the repo owner is allow-listed (an
 * empty list allows nobody), and the person can write to the repo. `reason` names the first rule that failed.
 */
export function gateDecision(c: { mentioned: boolean; senderType: string; owner: string; allowed: string[]; permission: string | null }): { start: boolean; reason: string } {
  if (!c.mentioned) return { start: false, reason: "no mention" };
  if (c.senderType !== "User") return { start: false, reason: "sender is not a user" };
  if (!c.allowed.includes("*") && !c.allowed.includes(c.owner.toLowerCase())) return { start: false, reason: "owner not allowed" };
  if (c.permission === null || !WRITE_PERMISSIONS.has(c.permission)) return { start: false, reason: "no write permission" };
  return { start: true, reason: "start" };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** eve's GitHub mention rule: `@<botName>` followed by the end or a char that cannot continue a login, any case. */
export function mentions(body: string, botName: string): boolean {
  return new RegExp(`@${escapeRegExp(botName.trim())}(?=$|[^A-Za-z0-9_-])`, "iu").test(body);
}

export function reportMarker(auditId: string): string {
  return `<!-- crashtest:report:${auditId} -->`;
}

export function questionMarker(auditId: string, tool: string): string {
  return `<!-- crashtest:question:${auditId}:${tool} -->`;
}

export function answerMarker(auditId: string, tool: string): string {
  return `<!-- crashtest:answer:${auditId}:${tool} -->`;
}

export type ThreadState = { lastAuditId: string | null; pending: { auditId: string; tool: string }[] };

const MARKER_LINE = /^<!-- crashtest:(report|question|answer):(a[0-9a-f]{12})(?::([A-Za-z0-9_-]{1,64}))? -->$/;

/**
 * What the bot's comments say about the thread: the audit of the last report, and the questions with no answer yet,
 * in thread order. A comment counts by its first line only, where the bot puts its marker.
 */
export function threadState(bodies: string[]): ThreadState {
  let lastAuditId: string | null = null;
  const questions: { auditId: string; tool: string }[] = [];
  const answered = new Set<string>();
  for (const body of bodies) {
    const match = MARKER_LINE.exec(body.split("\n", 1)[0]!.trim());
    if (match === null) continue;
    const [, kind, auditId, tool] = match as unknown as [string, string, string, string | undefined];
    if (kind === "report" && tool === undefined) lastAuditId = auditId;
    else if (kind === "question" && tool !== undefined) questions.push({ auditId, tool });
    else if (kind === "answer" && tool !== undefined) answered.add(`${auditId}:${tool}`);
  }
  return { lastAuditId, pending: questions.filter((q) => !answered.has(`${q.auditId}:${q.tool}`)) };
}

/** The thread state as the auth attributes onComment adds to a turn (attributes are strings). */
export function threadAttributes(state: ThreadState): { crashtest_audit_id: string; crashtest_pending: string } {
  return { crashtest_audit_id: state.lastAuditId ?? "", crashtest_pending: state.pending.map((q) => `${q.auditId}:${q.tool}`).join(",") };
}

export type ParsedRequest = { request: "audit" | "fix" | ""; tools: string[] };

const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
/** Words people put between tool names ("a and b", "fix it, please") that never name a tool. */
const FILLER_WORDS = new Set(["all", "also", "and", "it", "please", "the", "them", "these", "this", "those", "too", "tool", "tools"]);
const NO_REQUEST: ParsedRequest = { request: "", tools: [] };

/**
 * The request a comment makes, read in code so the model cannot drop it: on the first line that mentions the bot and
 * is not a quote, the word after the mention is the request (`audit` or `fix`). For `audit`, a next word that is `.`
 * or has a `/` is the app directory. The other words are tool names, without backticks, Markdown emphasis, quotes,
 * brackets or trailing punctuation; filler words and anything else are dropped. Any other line shape, or words after
 * the request of which none is a name, is no request, and the model reads the comment as before.
 */
export function parseRequest(body: string, botName: string): ParsedRequest {
  const mention = new RegExp(`@${escapeRegExp(botName.trim())}(?=$|[^A-Za-z0-9_-])`, "iu");
  for (const line of body.split(/\r?\n/)) {
    if (line.trimStart().startsWith(">")) continue;
    const match = mention.exec(line);
    if (match === null) continue;
    const words = line.slice(match.index + match[0].length).trim().split(/\s+/).filter((word) => word !== "");
    const request = words[0]?.toLowerCase();
    if (request !== "audit" && request !== "fix") return NO_REQUEST;
    let rest = words.slice(1).map((word) => word.replaceAll("`", ""));
    if (request === "audit" && rest[0] !== undefined && (rest[0] === "." || rest[0].includes("/"))) rest = rest.slice(1);
    const cleaned = rest.map((word) => word.replace(/^[*"'([{<]+/u, "").replace(/[*"')\]}>,.;:!?]+$/u, "")).filter((word) => !FILLER_WORDS.has(word.toLowerCase()));
    const tools = cleaned.filter((word) => TOOL_NAME.test(word));
    return tools.length === 0 && cleaned.length > 0 ? NO_REQUEST : { request, tools };
  }
  return NO_REQUEST;
}

/** The parsed request as the auth attributes onComment adds to a turn (attributes are strings). */
export function requestAttributes(parsed: ParsedRequest): { crashtest_request: string; crashtest_tools: string } {
  return { crashtest_request: parsed.request, crashtest_tools: parsed.tools.join(",") };
}

/** The tool names of a GitHub comment that made this request, or null when the turn's comment made another one. */
function commentTools(kind: "audit" | "fix", attributes: Record<string, unknown>): string[] | null {
  if (attributes.crashtest_request !== kind) return null;
  return typeof attributes.crashtest_tools === "string" ? attributes.crashtest_tools.split(",").filter((name) => name !== "") : [];
}

/**
 * The tools an `audit` or `fix` covers: on a GitHub turn whose comment made that request, the names it gave when each
 * one is in `known` (the plan's tools, or the report's), whatever the model passed, and `undefined` when it gave none
 * (every tool, or fix's default). A name that is not a known tool means the comment was not a plain list ("audit this
 * repo"), so the model's input is used, as it is off GitHub.
 */
export function resolveTools(kind: "audit" | "fix", input: string[] | undefined, attributes: Record<string, unknown>, known: string[]): string[] | undefined {
  const names = commentTools(kind, attributes);
  if (names === null) return input;
  if (names.length === 0) return undefined;
  return names.every((name) => known.includes(name)) ? names : input;
}

/**
 * The tool count a public audit's cap checks before the plan exists: the fewest tools the request can cover, since
 * resolveTools picks between the comment's names and the model's input only once the plan is known.
 */
export function requestedToolCount(kind: "audit" | "fix", input: string[] | undefined, attributes: Record<string, unknown>): number {
  const names = commentTools(kind, attributes);
  const fromModel = input?.length ?? 0;
  return names === null ? fromModel : Math.min(names.length, fromModel);
}

export type ReportCoverage = { planned: number; total: number; text: string };

/**
 * aggregate_report's coverage when the plan found tools that have no lane in the report (a failed lane, or a tool
 * left out of the request): the engine's Markdown counts only the lanes it has, so it would look complete.
 */
export function reportCoverage(output: unknown): ReportCoverage | undefined {
  const o = (output ?? {}) as { planned?: unknown; coverage?: unknown; agent?: { total?: unknown } | null };
  const total = o.agent?.total;
  if (typeof o.planned !== "number" || typeof o.coverage !== "string" || typeof total !== "number" || o.planned <= total) return undefined;
  return { planned: o.planned, total, text: o.coverage };
}

/**
 * The report comment: the marker, a newline, then the engine's Markdown unchanged, except that a report missing
 * planned tools gets a coverage line right after its agent rating line (or at the end when it has none).
 */
export function reportComment(auditId: string, markdown: string, coverage?: ReportCoverage): string {
  if (coverage === undefined) return `${reportMarker(auditId)}\n${markdown}`;
  const line = `**Coverage:** ${coverage.text}; a planned tool without a lane is not in this report.`;
  const rating = /^\*\*Agent rating:.*$/m.exec(markdown);
  const body =
    rating === null
      ? `${markdown.replace(/\n*$/, "")}\n\n${line}\n`
      : `${markdown.slice(0, rating.index + rating[0].length)}\n\n${line}${markdown.slice(rating.index + rating[0].length)}`;
  return `${reportMarker(auditId)}\n${body}`;
}

/**
 * The bodies of the comments the bot wrote (`user.login` equal to `botLogin`, any case). Markers are looked for only
 * there, so a person who pastes one cannot stop the report or the PR link from being posted.
 */
export function botBodies(comments: unknown[], botLogin: string): string[] {
  const login = botLogin.toLowerCase();
  const bodies: string[] = [];
  for (const comment of comments) {
    if (typeof comment !== "object" || comment === null) continue;
    const { user, body } = comment as { user?: { login?: unknown } | null; body?: unknown };
    if (typeof user?.login === "string" && user.login.toLowerCase() === login && typeof body === "string") bodies.push(body);
  }
  return bodies;
}

export function hasMarker(bodies: string[], marker: string): boolean {
  return bodies.some((body) => body.includes(marker));
}

/** `call.settled` carries no tool name: aggregate_report's output is recognized by its audit id and Markdown. */
export function isReportOutput(output: unknown): output is { auditId: string; markdown: string } {
  if (typeof output !== "object" || output === null) return false;
  const { auditId, markdown } = output as Record<string, unknown>;
  return typeof auditId === "string" && /^a[0-9a-f]{12}$/.test(auditId) && typeof markdown === "string" && markdown !== "";
}

const AUDIT_ID = /^a[0-9a-f]{12}$/;
const QUESTION_MAX = 500;

/**
 * A question for the thread, written by a worker that read target code: it mentions nobody, links no issue or page,
 * carries no marker and no Markdown link or HTML, and is at most 500 characters on one line.
 */
export function sanitizeQuestion(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .replaceAll("<!--", "")
    .replaceAll("-->", "")
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, "[link removed]")
    .replaceAll("@", "")
    .replace(/#(\d+)/g, "$1")
    .replace(/\bGH-(\d+)/gi, "GH $1")
    .replaceAll("](", "] (")
    .replaceAll("<", "‹")
    .replaceAll(">", "›")
    .trim()
    .slice(0, QUESTION_MAX);
}

/** The comment that asks the thread a lane's question; its marker makes it a pending question. */
export function questionComment(auditId: string, tool: string, question: string): string {
  return [
    questionMarker(auditId, tool),
    `The lane of \`${tool}\` needs an answer before it can run:`,
    "",
    `> ${sanitizeQuestion(question)}`,
    "",
    `Reply with \`@eve-crashtest answer ${tool} <value>\`, or \`@eve-crashtest skip ${tool}\` to leave it not evaluated.`,
  ].join("\n");
}

/** The comment that closes a lane's question. */
export function answerComment(auditId: string, tool: string, skipped: boolean): string {
  const text = skipped ? `The lane of \`${tool}\` is skipped and stays not evaluated.` : `Thanks: the lane of \`${tool}\` runs again with your answer.`;
  return `${answerMarker(auditId, tool)}\n${text}`;
}

function isAuditTool(o: Record<string, unknown>): boolean {
  return typeof o.auditId === "string" && AUDIT_ID.test(o.auditId) && typeof o.tool === "string" && TOOL_NAME.test(o.tool);
}

/** relay_question's output, which `call.settled` posts as a question comment. */
export function isQuestionOutput(output: unknown): output is { kind: "crashtest-question"; auditId: string; tool: string; question: string } {
  if (typeof output !== "object" || output === null) return false;
  const o = output as Record<string, unknown>;
  return o.kind === "crashtest-question" && isAuditTool(o) && typeof o.question === "string";
}

/** answer_lane's output, which `call.settled` posts as an answer comment. */
export function isAnswerOutput(output: unknown): output is { kind: "crashtest-answer"; auditId: string; tool: string; skipped: boolean } {
  if (typeof output !== "object" || output === null) return false;
  const o = output as Record<string, unknown>;
  return o.kind === "crashtest-answer" && isAuditTool(o) && typeof o.skipped === "boolean";
}

/** The audit of the thread's last open question about `tool`, from the `crashtest_pending` auth attribute. */
export function answerTarget(attributes: Record<string, unknown> | undefined | null, tool: string): { auditId: string } | { error: string } {
  const pending = attributes?.crashtest_pending;
  const entries = typeof pending === "string" && pending !== "" ? pending.split(",") : [];
  for (const entry of entries.reverse()) {
    const colon = entry.indexOf(":");
    const auditId = entry.slice(0, colon);
    if (colon > 0 && entry.slice(colon + 1) === tool && AUDIT_ID.test(auditId)) return { auditId };
  }
  return { error: `there is no open question about ${tool} in this thread` };
}
