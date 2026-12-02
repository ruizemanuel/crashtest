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
  if (!c.allowed.includes(c.owner.toLowerCase())) return { start: false, reason: "owner not allowed" };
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
