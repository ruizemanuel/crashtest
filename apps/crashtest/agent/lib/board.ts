// Board mode: the pure parts. An audit on GitHub can fan its lanes out as Vercel Board tasks; a watch wakes one worker
// session per task, and the report task hands the report back to the GitHub thread. Task briefs are prose for the
// model plus a fenced `ct` block that the tools read: anyone who can post in the channel can write a task, so a brief
// is trusted only when the whole block parses, field by field. The board client lives in `board-client.ts`.
import type { TaskInBatch } from "@vercel/board";
import { LabInputError, validateRepository, validateTool } from "./lab.ts";

/** The GitHub thread an audit reports to: an issue or a pull request of `owner/repo`. */
export type GitHubTarget = { owner: string; repo: string; kind: "issue" | "pull_request"; number: number };
export type LaneBrief = { kind: "lane"; auditId: string; tool: string; github: GitHubTarget };
export type ReportBrief = { kind: "report"; auditId: string; tools: string[]; github: GitHubTarget };
export type Brief = LaneBrief | ReportBrief;

const AUDIT_ID = /^a[0-9a-f]{12}$/;

export function isAuditId(value: string): boolean {
  return AUDIT_ID.test(value);
}
const FENCE = "```";
const MAX_TOOLS = 8;
const RESULT_MAX = 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function validRepository(repository: string): boolean {
  try {
    validateRepository(repository);
    return true;
  } catch (err) {
    if (err instanceof LabInputError) return false;
    throw err;
  }
}

function validTool(name: unknown): name is string {
  if (typeof name !== "string") return false;
  try {
    validateTool(name);
    return true;
  } catch (err) {
    if (err instanceof LabInputError) return false;
    throw err;
  }
}

function positiveInteger(value: unknown): number | null {
  if (typeof value === "number") return Number.isInteger(value) && value > 0 ? value : null;
  if (typeof value === "string" && /^[1-9]\d{0,9}$/.test(value)) return Number(value);
  return null;
}

/** The GitHub thread of a session started by the GitHub channel, from its auth attributes; null otherwise. */
export function githubTargetOf(attributes: Record<string, unknown> | undefined | null): GitHubTarget | null {
  if (!isRecord(attributes)) return null;
  const repository = attributes.repository;
  if (typeof repository !== "string" || !validRepository(repository)) return null;
  const [owner, repo] = repository.split("/") as [string, string];
  const issue = positiveInteger(attributes.issue_number);
  if (issue !== null) return { owner, repo, kind: "issue", number: issue };
  const pull = positiveInteger(attributes.pull_request_number);
  if (pull !== null) return { owner, repo, kind: "pull_request", number: pull };
  return null;
}

/** The target `ctx.to(github, …)` takes for a thread. */
export function toTarget(t: GitHubTarget): { owner: string; repo: string; issueNumber: number } | { owner: string; repo: string; pullRequestNumber: number } {
  return t.kind === "issue" ? { owner: t.owner, repo: t.repo, issueNumber: t.number } : { owner: t.owner, repo: t.repo, pullRequestNumber: t.number };
}

function githubOf(value: unknown): GitHubTarget | null {
  if (!isRecord(value) || !hasOnlyKeys(value, ["owner", "repo", "kind", "number"])) return null;
  const { owner, repo, kind, number } = value;
  if (typeof owner !== "string" || typeof repo !== "string" || !validRepository(`${owner}/${repo}`)) return null;
  if (kind !== "issue" && kind !== "pull_request") return null;
  if (typeof number !== "number" || positiveInteger(number) === null) return null;
  return { owner, repo, kind, number };
}

export function laneChannel(auditId: string): string {
  return `crashtest/lanes/${auditId}`;
}

export function batchId(auditId: string): string {
  return `ct-audit-${auditId}`;
}

/** A task's text: one or two sentences for the model, then the `ct` block the tools read. */
export function briefText(brief: Brief): string {
  const prose =
    brief.kind === "lane"
      ? `Crashtest lane: crash-test the tool \`${brief.tool}\` of audit ${brief.auditId}. Load the lane-worker skill and follow it.`
      : `Crashtest report for audit ${brief.auditId}: every lane task in ${laneChannel(brief.auditId)} has completed. Load the lane-worker skill and follow it.`;
  return `${prose}\n\n${FENCE}ct\n${JSON.stringify(brief)}\n${FENCE}`;
}

/** The brief of a task's text: its last `ct` block, only when every field is one a Crashtest brief has. */
export function parseBrief(text: string | null | undefined): Brief | null {
  if (typeof text !== "string") return null;
  const blocks = [...text.matchAll(/```ct\n([\s\S]*?)\n```/g)];
  const last = blocks.at(-1);
  if (last === undefined) return null;
  let value: unknown;
  try {
    value = JSON.parse(last[1]!);
  } catch {
    return null;
  }
  if (!isRecord(value) || typeof value.auditId !== "string" || !AUDIT_ID.test(value.auditId)) return null;
  const github = githubOf(value.github);
  if (github === null) return null;
  if (value.kind === "lane") {
    if (!hasOnlyKeys(value, ["kind", "auditId", "tool", "github"]) || !validTool(value.tool)) return null;
    return { kind: "lane", auditId: value.auditId, tool: value.tool, github };
  }
  if (value.kind === "report") {
    if (!hasOnlyKeys(value, ["kind", "auditId", "tools", "github"])) return null;
    const tools = value.tools;
    if (!Array.isArray(tools) || tools.length === 0 || tools.length > MAX_TOOLS || !tools.every(validTool)) return null;
    if (new Set(tools).size !== tools.length) return null;
    return { kind: "report", auditId: value.auditId, tools: [...tools], github };
  }
  return null;
}

/** The board write of an audit: one lane task per tool, then a report task that needs every lane. */
export function lanePlan(auditId: string, tools: string[], github: GitHubTarget): TaskInBatch[] {
  const key = (tool: string) => `lane-${tool}`;
  return [
    ...tools.map((tool) => ({ key: key(tool), text: briefText({ kind: "lane", auditId, tool, github }), labels: { role: "lane", tool } })),
    { key: "report", text: briefText({ kind: "report", auditId, tools, github }), labels: { role: "report" }, needs: tools.map((tool) => ({ key: key(tool) })) },
  ];
}

/** A lane task's result: compact JSON of at most 1,000 characters, the board's limit; an error is cut to fit. */
export function laneTaskResult(r: { tool: string; stars: number | null; na: string | null; runs: number } | { tool: string; error: string }): string {
  const text = JSON.stringify(r);
  if (text.length <= RESULT_MAX || !("error" in r)) return text;
  let keep = r.error.length;
  let cut = text;
  while (cut.length > RESULT_MAX && keep > 0) {
    keep = Math.max(0, keep - Math.max(1, cut.length - RESULT_MAX));
    cut = JSON.stringify({ tool: r.tool, error: `${r.error.slice(0, keep)}…` });
  }
  return cut;
}

type AuthLike = { authenticator?: string; attributes?: Record<string, unknown> } | null | undefined;

/** `board` only when `CRASHTEST_LANES=board` and the session is a GitHub thread: the report goes back there by hand-off. */
export function lanesMode(env: Record<string, string | undefined>, auth: AuthLike): "board" | "serial" {
  if (env.CRASHTEST_LANES !== "board") return "serial";
  if (auth?.authenticator !== "github-webhook") return "serial";
  return githubTargetOf(auth.attributes) === null ? "serial" : "board";
}

/** The GitHub logins that may manage board watches: `CRASHTEST_BOARD_ADMINS`, comma-separated, any case. */
export function boardAdmins(env: Record<string, string | undefined>): string[] {
  return (env.CRASHTEST_BOARD_ADMINS ?? "").split(",").map((login) => login.trim().toLowerCase()).filter((login) => login !== "");
}

/** Watches are managed only from GitHub, by an admin; board sessions and everyone else are refused. */
export function mayManageWatches(auth: AuthLike, admins: string[]): boolean {
  if (auth?.authenticator !== "github-webhook") return false;
  const login = auth.attributes?.user_login;
  return typeof login === "string" && login !== "" && admins.includes(login.toLowerCase());
}

/** The idempotency key of a hand-off: the same for every retry and resume of the same audit, kind and tool. */
export function handOffKey(kind: "report" | "question", auditId: string, tool?: string): string {
  return `crashtest:${kind}:${auditId}${tool === undefined ? "" : `:${tool}`}`;
}

/** The caller a hand-off brings to the GitHub thread: Crashtest's board service, with the thread's own attributes. */
export function handOffAuth(target: GitHubTarget, auditId: string) {
  const number: Record<string, string> = target.kind === "issue" ? { issue_number: String(target.number) } : { pull_request_number: String(target.number) };
  return {
    authenticator: "crashtest-board",
    principalType: "service" as const,
    principalId: "crashtest:board",
    attributes: { repository: `${target.owner}/${target.repo}`, ...number, crashtest_audit_id: auditId },
  };
}

/** Whether two `owner/repo` names are the same repository (GitHub ignores case); false for anything but a string. */
export function sameRepository(a: string, b: unknown): boolean {
  return typeof b === "string" && b !== "" && a.toLowerCase() === b.toLowerCase();
}

/** What the report task sends the GitHub thread when every lane is done. */
export function reportHandOffMessage(auditId: string): string {
  return `The lanes of audit ${auditId} are done. Call aggregate_report with auditId ${auditId}, then reply as step 5 of the audit-coordinator skill says.`;
}

/** What the board's lane task sends the GitHub thread when it blocks on a question. */
export function questionHandOffMessage(auditId: string, tool: string): string {
  return `The lane of ${tool} in audit ${auditId} is blocked on a question. Call relay_question with auditId ${auditId} and tool ${tool}.`;
}

const CONTEXT_MAX = 20_000;

function cutText(text: string): string {
  if (text.length <= CONTEXT_MAX) return text;
  const note = `\n[cut at 20,000 characters of ${text.length}]`;
  return `${text.slice(0, CONTEXT_MAX - note.length)}${note}`;
}

/**
 * What a worker reads to make a failed baseline run: the tool's own file, the baseline's error and the repository's
 * config, each at most 20,000 characters. Only a lane rated not evaluated because its baseline failed gets it.
 */
export function laneContextOf(
  files: { source: string | null; config: string | null },
  lane: { na: { reason: string; detail: string } | null },
): { source: string; baselineError: string; config: string } | { error: string } {
  if (lane.na?.reason !== "baseline-failed") return { error: "only a lane whose baseline failed gets a retry" };
  if (files.source === null) return { error: "the tool's file is not at agent/tools/<tool>.ts" };
  return { source: cutText(files.source), baselineError: lane.na.detail, config: cutText(files.config ?? "{}") };
}

/**
 * The person's answer to a lane's question, from the lane task's replies: answer_lane writes `ANSWER: <text>` or
 * `SKIP` there, as Crashtest, before it unblocks the task. Replies by anyone else never count.
 */
export function personAnswerOf(replies: { text: string; mine: boolean }[]): { answer: string } | { skip: true } | null {
  const last = replies.findLast((reply) => reply.mine && (reply.text.startsWith("ANSWER: ") || reply.text === "SKIP"));
  if (last === undefined) return null;
  return last.text === "SKIP" ? { skip: true } : { answer: last.text.slice("ANSWER: ".length) };
}

export type HeldBoardTask = { id: string; until: string };

/** The board task a session holds, from what the board channel projects into its metadata; null when it holds none. */
export function heldBoardTask(metadata: unknown): HeldBoardTask | null {
  const task = (metadata as { boardTask?: unknown } | null | undefined)?.boardTask as { id?: unknown; until?: unknown } | null | undefined;
  if (task == null || typeof task.id !== "string" || typeof task.until !== "string") return null;
  return { id: task.id, until: task.until };
}

/** The board thread a session works in, from the board channel's metadata; it stays after the claim ends. */
export function boardThreadOf(metadata: unknown): string | null {
  const thread = (metadata as { boardThread?: unknown } | null | undefined)?.boardThread;
  return typeof thread === "string" ? thread : null;
}

/**
 * Why a worker tool refuses the calling session: only the board session of the Crashtest-made task it acts on may
 * call it (a task's thread is the task's own message), never a GitHub thread or the worker of another task.
 */
export function workerTaskError(boardThread: string | null, task: { id: string } | null, what: string): string | null {
  if (boardThread === null || (task !== null && boardThread !== task.id)) return `only the board worker of ${what} may call this`;
  if (task === null) return `${what} is not on the board`;
  return null;
}

/**
 * Why a board audit's report cannot be built yet: the board releases the report task only when every lane task is
 * done, and the report worker holds it (or completed it) when it hands the report off.
 */
export function reportTaskError(auditId: string, task: { state: string } | null): string | null {
  if (task === null) return `audit ${auditId} runs its lanes on the board: call start_lanes, and the report comes back to this thread when every lane is done`;
  if (task.state !== "claimed" && task.state !== "completed") return `the lanes of audit ${auditId} are still running on the board: the report comes back to this thread when every lane is done`;
  return null;
}

/**
 * What `block_task` returns for the held task: the settlement the board channel applies, as the board's own tool
 * returns it, or a refusal. A task a person already answered is never blocked again: its question was asked and
 * closed in the thread, so a second one would reach nobody and the report would wait for it.
 */
export function blockSettlement(
  held: HeldBoardTask | null,
  now: number,
  answer: { answer: string } | { skip: true } | null,
  input: { reason: string; kind?: string },
): { settled: "blocked"; task: string; reason: string; kind: string | undefined } | { error: string } {
  if (held === null) return { error: "This session holds no board task." };
  if (Date.parse(held.until) <= now) return { error: `You no longer hold board task #${held.id}: its claim ran out. Stop working on it.` };
  if (answer !== null) return { error: "A person already answered this lane's question: never ask a second one. Call complete_task with the lane's result, or with {\"tool\", \"error\"}." };
  return { settled: "blocked", task: held.id, reason: input.reason, kind: input.kind };
}

/** The config keys that change a rating rather than whether the baseline runs. */
const RATING_KEYS = ["identity", "effects", "waivers", "tools"] as const;

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  }
  return value === undefined ? "undefined" : JSON.stringify(value);
}

/**
 * Why a retry's config may not run, or null: it may change the scenarios, env, fixtures and auth that make the
 * baseline run, never the keys that change a rating. A worker reads target code, which could steer it to waive cells.
 */
export function retryConfigError(repo: unknown, retry: unknown): string | null {
  const before = isRecord(repo) ? repo : {};
  const after = isRecord(retry) ? retry : {};
  for (const key of RATING_KEYS) {
    if (canonical(before[key]) !== canonical(after[key])) {
      return `a retry may not change "${key}", which changes the rating: keep it as in the repository's crashtest.config.json`;
    }
  }
  return null;
}
