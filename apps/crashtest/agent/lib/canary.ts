// The release canary: pure rules. When eve publishes a stable version, Crashtest rates two zoo tools on it in a lab
// of its own and compares their recovery with eve 1.5.0, the version Crashtest pins. One board thread per version in
// `crashtest/releases` is both where the run happens and the record of versions seen; the result is written there by
// code, and a comment in a public issue mirrors it. Nothing here is written by the model.
import { githubTargetOf, sameRepository, type GitHubTarget } from "./board.ts";
import { sanitizeQuestion } from "./github.ts";
import { LabInputError, validateRepository } from "./lab.ts";

export const CANARY_CHANNEL = "crashtest/releases";
export const CANARY_TOOLS = ["naive", "approval_naive"] as const;
export const CANARY_APP = "packages/engine/test/fixtures/zoo";
/** The eve version Crashtest pins, and the canary's reference. */
export const CANARY_BASE = "1.5.0";

const VERSION = /^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/;
const FENCE = "```";

export type CellSignature = { cellId: string; kind: string; recovery: string; outcome: string };
export type ToolSignature = { tool: string; stars: number | null; cells: CellSignature[] };
/** How the engine served the zoo: `eve dev` up to eve 1.6, `eve start` from eve 1.7.0 (or as CRASHTEST_RUNTIME forces). */
export type CanaryRuntime = "dev" | "start";
/** What two Docker runs of the zoo read on one eve version and runtime: one entry per runtime. */
export type CanaryReference = { eve: string; runtime: CanaryRuntime; tools: ToolSignature[] };
export type CanaryChange = { tool: string; cellId: string | null; field: "stars" | "kind" | "recovery" | "outcome" | "missing"; before: string; after: string };
/**
 * `runtime` is the runtime the lanes ran with and `base` the reference they were compared with; both are absent in
 * results written before runtimes, which ran `eve dev` against eve `CANARY_BASE`.
 */
export type CanaryResult = {
  version: string;
  verdict: "unchanged" | "changed" | "failed";
  cells: number;
  changes: CanaryChange[];
  error?: string;
  runtime?: CanaryRuntime;
  base?: { eve: string; runtime: CanaryRuntime };
};

/** A stable eve version, `major.minor.patch`: prereleases and anything else are not canaried. */
export function isCanaryVersion(version: string): boolean {
  return VERSION.test(version);
}

function versionParts(version: string): [number, number, number] {
  const [major, minor, patch] = version.split(".").map(Number) as [number, number, number];
  return [major, minor, patch];
}

function compareVersions(a: string, b: string): number {
  const [x, y] = [versionParts(a), versionParts(b)];
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

/** The canary lab of a version: `cn-eve-1-7-0`. */
export function canaryLabName(version: string): string {
  if (!isCanaryVersion(version)) throw new LabInputError(`eve version ${JSON.stringify(version)} must be major.minor.patch`);
  return `cn-eve-${version.replaceAll(".", "-")}`;
}

/** The stable versions above 1.5.0 that have no release thread yet, oldest first, at most `max`. */
export function newCanaryVersions(published: string[], seen: string[], max = 3): string[] {
  const fresh = new Set(published.filter((version) => isCanaryVersion(version) && compareVersions(version, CANARY_BASE) > 0 && !seen.includes(version)));
  return [...fresh].sort(compareVersions).slice(0, Math.max(0, max));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStars(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 5);
}

/** What the canary compares of one lane: the stars and each cell's kind, recovery and outcome; null for anything else. */
export function toolSignature(lane: unknown): ToolSignature | null {
  if (!isRecord(lane) || typeof lane.tool !== "string" || !isRecord(lane.rating)) return null;
  const { stars, cells } = lane.rating;
  if (!isStars(stars) || !Array.isArray(cells)) return null;
  const signatures: CellSignature[] = [];
  for (const cell of cells) {
    if (!isRecord(cell)) return null;
    const { cellId, kind, recovery, outcome } = cell;
    if (typeof cellId !== "string" || typeof kind !== "string" || typeof recovery !== "string" || typeof outcome !== "string") return null;
    signatures.push({ cellId, kind, recovery, outcome });
  }
  return { tool: lane.tool, stars, cells: signatures };
}

function starsText(stars: number | null): string {
  return stars === null ? "not evaluated" : String(stars);
}

/** What changed from the reference: per tool its stars, and per reference cell its kind, recovery and outcome. */
export function canaryChanges(reference: ToolSignature[], current: ToolSignature[]): CanaryChange[] {
  const changes: CanaryChange[] = [];
  for (const before of reference) {
    const after = current.find((tool) => tool.tool === before.tool);
    if (after === undefined) {
      changes.push({ tool: before.tool, cellId: null, field: "missing", before: "present", after: "absent" });
      continue;
    }
    if (before.stars !== after.stars) changes.push({ tool: before.tool, cellId: null, field: "stars", before: starsText(before.stars), after: starsText(after.stars) });
    for (const cell of before.cells) {
      const now = after.cells.find((candidate) => candidate.cellId === cell.cellId);
      if (now === undefined) {
        changes.push({ tool: before.tool, cellId: cell.cellId, field: "missing", before: "present", after: "absent" });
        continue;
      }
      for (const field of ["kind", "recovery", "outcome"] as const) {
        if (cell[field] !== now[field]) changes.push({ tool: before.tool, cellId: cell.cellId, field, before: cell[field], after: now[field] });
      }
    }
  }
  return changes;
}

/** The runtime a lane ran with, from the eve facts `lane --json` prints; a lane without them (an older engine) ran `eve dev`. */
export function laneRuntime(lane: unknown): CanaryRuntime {
  return isRecord(lane) && isRecord(lane.eve) && lane.eve.runtime === "start" ? "start" : "dev";
}

/** The reference of `runtime`, else the `eve dev` one: a runtime without its own reference is compared with `eve dev`. */
export function referenceFor(references: readonly CanaryReference[], runtime: CanaryRuntime): CanaryReference {
  const found = references.find((reference) => reference.runtime === runtime) ?? references.find((reference) => reference.runtime === "dev");
  if (found === undefined) throw new Error("the canary has no dev reference");
  return found;
}

/**
 * The canary's result from what its lab shows: `failed` when the zoo did not get `version`, a lane has no result or
 * the lanes ran with different runtimes, else `changed` or `unchanged` against the reference of their runtime (see
 * `referenceFor`). `cells` counts the reference cells compared.
 */
export function canaryVerdict(o: {
  version: string;
  installed: string | null;
  lanes: { tool: string; state: string; stdout?: string; error?: string }[];
  references: readonly CanaryReference[];
}): CanaryResult {
  const failed = (error: string): CanaryResult => ({ version: o.version, verdict: "failed", cells: 0, changes: [], error });
  const installed = o.installed?.trim() ?? "";
  if (installed !== o.version) return failed(`the lab installed eve ${installed === "" ? "(none)" : installed}, not ${o.version}`);
  // Every reference names the same canary tools; the dev one decides which lanes to read.
  const tools = referenceFor(o.references, "dev").tools.map((signature) => signature.tool);
  const current: ToolSignature[] = [];
  const runtimes = new Set<CanaryRuntime>();
  for (const tool of tools) {
    const lane = o.lanes.find((candidate) => candidate.tool === tool);
    if (lane === undefined || lane.state === "running" || lane.state === "absent") return failed(`the ${tool} lane did not finish in 15 minutes`);
    if (lane.state !== "done") return failed(`the ${tool} lane failed: ${lane.error ?? lane.state}`);
    let parsed: unknown;
    try {
      parsed = JSON.parse(lane.stdout ?? "");
    } catch {
      parsed = null;
    }
    const signature = toolSignature(parsed);
    if (signature === null || signature.tool !== tool) return failed(`the ${tool} lane printed no lane result`);
    // A tool the engine could not rate says nothing about recovery: the lab could not rate the release.
    const na = isRecord(parsed) && isRecord(parsed.rating) && isRecord(parsed.rating.na) ? parsed.rating.na : null;
    if (na !== null) {
      const detail = typeof na.detail === "string" ? na.detail.split(" — ")[0]!.trim() : "";
      return failed(`${tool} was not rated (${typeof na.reason === "string" ? na.reason : "unknown"})${detail === "" ? "" : `: ${detail}`}`);
    }
    current.push(signature);
    runtimes.add(laneRuntime(parsed));
  }
  if (runtimes.size > 1) return failed(`the lanes ran with different runtimes: ${[...runtimes].sort().join(", ")}`);
  const runtime: CanaryRuntime = runtimes.has("start") ? "start" : "dev";
  const reference = referenceFor(o.references, runtime);
  const changes = canaryChanges(reference.tools, current);
  const cells = reference.tools.reduce((sum, tool) => sum + tool.cells.length, 0);
  return { version: o.version, verdict: changes.length === 0 ? "unchanged" : "changed", cells, changes, runtime, base: { eve: reference.eve, runtime: reference.runtime } };
}

/**
 * Why a session may not run the canary, or null: only the schedule's session, in the release thread of that version
 * this profile wrote, may create a canary lab and write the result.
 */
export function canaryCallerError(o: {
  scheduled: boolean;
  boardThread: string | null;
  root: { channel: string; text: string; mine: boolean } | null;
  version: string;
}): string | null {
  if (!o.scheduled) return "run_canary runs only in the release canary's scheduled session";
  if (!isCanaryVersion(o.version)) return `eve version ${JSON.stringify(o.version)} must be major.minor.patch`;
  if (o.boardThread === null || o.root === null) return `run_canary runs only in a release thread of ${CANARY_CHANNEL}`;
  if (o.root.channel !== CANARY_CHANNEL || !o.root.mine || o.root.text !== canaryThreadText(o.version)) {
    return `this thread is not Crashtest's release thread of eve ${o.version}`;
  }
  return null;
}

export function canaryThreadText(version: string): string {
  return `eve ${version} published`;
}

export function canaryRunMessage(version: string): string {
  return `Run the release canary for eve ${version}: call run_canary with version ${version}, then hand_off_canary with version ${version}.`;
}

export function canaryHandOffMessage(version: string): string {
  return `The release canary of eve ${version} is done. Call canary_comment with version ${version}.`;
}

export function canaryMarker(version: string): string {
  return `<!-- crashtest:canary:${version} -->`;
}

/** The result in words: one sentence, and for a change a table of what changed. */
function resultLines(r: CanaryResult): string[] {
  const run = `eve ${r.version}${r.runtime === undefined ? "" : ` (eve ${r.runtime})`}`;
  const base = r.base === undefined ? `eve ${CANARY_BASE}` : `eve ${r.base.eve} (eve ${r.base.runtime})`;
  const head = `Canary result for ${run}:`;
  if (r.verdict === "failed") return [`${head} the lab could not rate it: ${sanitizeQuestion(r.error ?? "no error was recorded").replace(/\.+$/, "")}.`];
  if (r.verdict === "unchanged") return [`${head} recovery unchanged vs ${base} (${r.cells} cells, in lab).`];
  // A cell can change in several fields, and a tool's stars are not a cell: the headline counts distinct cells.
  const cells = new Set(r.changes.filter((c) => c.cellId !== null).map((c) => `${c.tool}\n${c.cellId}`)).size;
  return [
    cells === 0
      ? `${head} the ratings changed vs ${base} with no cell changed (${r.cells} cells, in lab):`
      : `${head} recovery changed vs ${base} in ${cells} of ${r.cells} cells (in lab):`,
    "",
    `| Tool | Cell | Field | ${base} | ${run} |`,
    "| --- | --- | --- | --- | --- |",
    ...r.changes.map((c) => `| \`${c.tool}\` | ${c.cellId ?? "(tool)"} | ${c.field} | ${c.before} | ${c.after} |`),
  ];
}

/** The release thread's result reply: the result in words, then a `ct-canary` block that canary_comment reads back. */
export function canaryReplyText(r: CanaryResult): string {
  return [...resultLines(r), "", `${FENCE}ct-canary`, JSON.stringify(r), FENCE].join("\n");
}

/**
 * The result of `version` that this profile replied in a release thread, or null when it has not replied one. It goes
 * by the reply's `ct-canary` block, not by its first words: a reply names the runtime after the version
 * ("Canary result for eve 1.8.0 (eve start): …"), and replies written before the runtime existed do not.
 */
export function canaryResultIn(replies: readonly { mine: boolean; text: string }[], version: string): CanaryResult | null {
  return (
    replies
      .filter((reply) => reply.mine)
      .map((reply) => parseCanaryReply(reply.text))
      .find((parsed) => parsed !== null && parsed.version === version) ?? null
  );
}

/** Whether this profile already replied a result for `version`, even one whose `ct-canary` block it cannot read. */
export function canaryRepliedIn(replies: readonly { mine: boolean; text: string }[], version: string): boolean {
  const head = `Canary result for eve ${version}`;
  return replies.some((reply) => reply.mine && reply.text.startsWith(head) && /^[: ]/.test(reply.text.slice(head.length)));
}

const FIELDS = new Set(["stars", "kind", "recovery", "outcome", "missing"]);

function changeOf(value: unknown): CanaryChange | null {
  if (!isRecord(value)) return null;
  const { tool, cellId, field, before, after } = value;
  if (typeof tool !== "string" || (cellId !== null && typeof cellId !== "string") || typeof field !== "string" || !FIELDS.has(field)) return null;
  if (typeof before !== "string" || typeof after !== "string") return null;
  return { tool, cellId, field: field as CanaryChange["field"], before, after };
}

/** The result of a reply's last `ct-canary` block, only when every field is one a canary result has. */
export function parseCanaryReply(text: string): CanaryResult | null {
  const last = [...text.matchAll(/```ct-canary\n([\s\S]*?)\n```/g)].at(-1);
  if (last === undefined) return null;
  let value: unknown;
  try {
    value = JSON.parse(last[1]!);
  } catch {
    return null;
  }
  if (!isRecord(value) || typeof value.version !== "string" || !isCanaryVersion(value.version)) return null;
  const { verdict, cells, changes, error } = value;
  if (verdict !== "unchanged" && verdict !== "changed" && verdict !== "failed") return null;
  if (typeof cells !== "number" || !Number.isInteger(cells) || cells < 0 || !Array.isArray(changes)) return null;
  if (error !== undefined && typeof error !== "string") return null;
  const parsed = changes.map(changeOf);
  if (parsed.some((change) => change === null)) return null;
  const { runtime, base } = value;
  if (runtime !== undefined && !isRuntime(runtime)) return null;
  if (base !== undefined && !(isRecord(base) && typeof base.eve === "string" && isCanaryVersion(base.eve) && isRuntime(base.runtime))) return null;
  return {
    version: value.version,
    verdict,
    cells,
    changes: parsed as CanaryChange[],
    ...(error === undefined ? {} : { error }),
    ...(runtime === undefined ? {} : { runtime }),
    ...(base === undefined ? {} : { base: { eve: base.eve as string, runtime: base.runtime as CanaryRuntime } }),
  };
}

function isRuntime(value: unknown): value is CanaryRuntime {
  return value === "dev" || value === "start";
}

/** The public issue's comment for a version: its marker, the result, and what was crash-tested. */
export function canaryComment(r: CanaryResult): string {
  return [
    canaryMarker(r.version),
    `### eve ${r.version}`,
    "",
    ...resultLines(r),
    "",
    "Fixtures `naive` and `approval_naive` of the Crashtest zoo; the results describe the lab only.",
  ].join("\n");
}

/** The canary issue from `CRASHTEST_CANARY_ISSUE` (`owner/repo#<n>`), or null when it is unset or malformed. */
export function canaryIssueOf(env: Record<string, string | undefined>): GitHubTarget | null {
  const match = /^([^/#\s]+)\/([^/#\s]+)#([1-9]\d{0,9})$/.exec(env.CRASHTEST_CANARY_ISSUE?.trim() ?? "");
  if (match === null) return null;
  const [, owner, repo, number] = match as unknown as [string, string, string, string];
  try {
    validateRepository(`${owner}/${repo}`);
  } catch (err) {
    if (err instanceof LabInputError) return null;
    throw err;
  }
  return { owner, repo, kind: "issue", number: Number(number) };
}

/**
 * What the schedule sends for each new stable version: a release thread whose root names the version, the message that
 * runs the canary there, and a key that keeps a repeated run from opening the thread twice.
 */
export function releaseWatchPlan(registryVersions: string[], seen: string[]): { version: string; text: string; message: string; idempotencyKey: string }[] {
  return newCanaryVersions(registryVersions, seen).map((version) => ({
    version,
    text: canaryThreadText(version),
    message: canaryRunMessage(version),
    idempotencyKey: `crashtest:canary-run:${version}`,
  }));
}

/** The caller the canary's hand-off brings to the canary issue: Crashtest's board service, naming the version. */
export function canaryHandOffAuth(issue: GitHubTarget, version: string) {
  return {
    authenticator: "crashtest-board",
    principalType: "service" as const,
    principalId: "crashtest:board",
    attributes: { repository: `${issue.owner}/${issue.repo}`, issue_number: String(issue.number), crashtest_canary: version },
  };
}

/**
 * Why a session may not write the canary comment of `version`, or null: only the hand-off of that version to the
 * configured canary issue may. A person's turn on the issue carries no `crashtest_canary` attribute.
 */
export function canaryCommentError(attributes: Record<string, unknown> | undefined, issue: GitHubTarget | null, version: string): string | null {
  if (issue === null) return "no canary issue is configured";
  if (!isCanaryVersion(version)) return `eve version ${JSON.stringify(version)} must be major.minor.patch`;
  const thread = githubTargetOf(attributes);
  const same = thread !== null && sameRepository(`${issue.owner}/${issue.repo}`, `${thread.owner}/${thread.repo}`) && thread.kind === issue.kind && thread.number === issue.number;
  if (!same) return `canary_comment runs only in the canary issue ${issue.owner}/${issue.repo}#${issue.number}`;
  if (attributes?.crashtest_canary !== version) return `this turn is not the hand-off of the eve ${version} canary`;
  return null;
}

/** canary_comment's output, which the GitHub channel posts as the canary issue's comment. */
export function isCanaryOutput(output: unknown): output is { canary: string; markdown: string } {
  return isRecord(output) && typeof output.canary === "string" && isCanaryVersion(output.canary) && typeof output.markdown === "string";
}
