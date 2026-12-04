import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CANARY_APP,
  CANARY_CHANNEL,
  CANARY_TOOLS,
  canaryCallerError,
  canaryChanges,
  canaryCommentError,
  canaryHandOffAuth,
  canaryComment,
  canaryHandOffMessage,
  canaryIssueOf,
  canaryLabName,
  canaryMarker,
  canaryReplyText,
  canaryRepliedIn,
  canaryResultIn,
  canaryRunMessage,
  canaryThreadText,
  canaryVerdict,
  isCanaryOutput,
  isCanaryVersion,
  laneRuntime,
  newCanaryVersions,
  parseCanaryReply,
  referenceFor,
  releaseWatchPlan,
  toolSignature,
  type CanaryReference,
  type CanaryResult,
  type ToolSignature,
} from "../agent/lib/canary.ts";

const CELL_IDS = ["baseline-1", "baseline-2", "post-effect-fast-stable", "post-effect-fast-fresh", "post-effect-slow", "post-settle"];

/** A lane result shaped as the engine's `LaneResult`, with every field the engine writes. */
function laneResult(tool: string, stars: number | null, change: Record<string, Record<string, string>> = {}) {
  return {
    tool,
    runs: 9,
    wallMs: 1234,
    rating: {
      tool,
      stars,
      approval: false,
      benignRepeats: false,
      identity: [],
      summary: "s",
      recommendation: "r",
      cells: CELL_IDS.map((cellId) => ({
        cellId,
        kind: "clean",
        recovery: cellId.startsWith("baseline") ? "none" : "replayed",
        outcome: "success",
        stateChanges: 1,
        expected: 1,
        benignRepeats: 0,
        attempts: 1,
        evidence: [],
        ...change[cellId],
      })),
    },
  };
}

/** A lane result for a tool the engine could not rate, as it writes one: no stars, no cells, and the reason. */
function notRated(tool: string, reason: string, detail: string) {
  const lane = laneResult(tool, null);
  return { ...lane, runs: 2, rating: { ...lane.rating, na: { reason, detail }, cells: [] } };
}

const sig = (tool: string, stars: number | null, change: Record<string, Record<string, string>> = {}): ToolSignature => toolSignature(laneResult(tool, stars, change))!;

test("canary constants name the release channel, the fixtures and the zoo", () => {
  assert.equal(CANARY_CHANNEL, "crashtest/releases");
  assert.deepEqual([...CANARY_TOOLS], ["naive", "approval_naive"]);
  assert.equal(CANARY_APP, "packages/engine/test/fixtures/zoo");
  assert.equal(canaryLabName("1.7.0"), "cn-eve-1-7-0");
  assert.equal(isCanaryVersion("1.7.0"), true);
  for (const bad of ["1.7", "1.7.0-rc.1", "v1.7.0", "1.7.0 ", "01.7.0x"]) assert.equal(isCanaryVersion(bad), false, bad);
});

test("newCanaryVersions keeps stable versions above 1.5.0 in numeric order, at most 3", () => {
  const published = ["1.4.0", "1.5.0", "1.10.0", "1.6.0", "1.6.1", "1.7.0-rc.1", "1.7.0", "1.9.0"];
  assert.deepEqual(newCanaryVersions(published, ["1.6.0"]), ["1.6.1", "1.7.0", "1.9.0"]);
  assert.deepEqual(newCanaryVersions(published, ["1.6.0"], 5), ["1.6.1", "1.7.0", "1.9.0", "1.10.0"]);
  assert.deepEqual(newCanaryVersions(["2.0.0", "1.5.1"], []), ["1.5.1", "2.0.0"]);
  assert.deepEqual(newCanaryVersions(["1.5.0", "1.4.9"], []), []);
});

test("toolSignature reads stars and each cell's kind, recovery and outcome", () => {
  const signature = sig("naive", 1, { "post-settle": { kind: "dup", recovery: "interrupted" } });
  assert.equal(signature.tool, "naive");
  assert.equal(signature.stars, 1);
  assert.equal(signature.cells.length, 6);
  assert.deepEqual(signature.cells[5], { cellId: "post-settle", kind: "dup", recovery: "interrupted", outcome: "success" });
  assert.deepEqual(signature.cells[0], { cellId: "baseline-1", kind: "clean", recovery: "none", outcome: "success" });
  for (const garbage of [{}, null, "x", { tool: "t", rating: { stars: 1, cells: [{ kind: "clean" }] } }, { tool: "t", rating: { stars: "1", cells: [] } }]) {
    assert.equal(toolSignature(garbage), null, JSON.stringify(garbage));
  }
  assert.equal(toolSignature(laneResult("naive", null))?.stars, null);
});

test("canaryChanges lists stars and cell changes, and missing cells", () => {
  const reference = [sig("naive", 1), sig("approval_naive", 2)];
  assert.deepEqual(canaryChanges(reference, [sig("naive", 1), sig("approval_naive", 2)]), []);
  const changed = canaryChanges(reference, [sig("naive", 2, { "post-settle": { recovery: "interrupted" } }), sig("approval_naive", 2)]);
  assert.deepEqual(changed, [
    { tool: "naive", cellId: null, field: "stars", before: "1", after: "2" },
    { tool: "naive", cellId: "post-settle", field: "recovery", before: "replayed", after: "interrupted" },
  ]);
  const shorter: ToolSignature = { ...sig("naive", 1), cells: sig("naive", 1).cells.slice(0, 5) };
  assert.deepEqual(canaryChanges([sig("naive", 1)], [shorter]), [{ tool: "naive", cellId: "post-settle", field: "missing", before: "present", after: "absent" }]);
  assert.deepEqual(canaryChanges([sig("naive", 1)], []), [{ tool: "naive", cellId: null, field: "missing", before: "present", after: "absent" }]);
  assert.deepEqual(canaryChanges([sig("naive", 1)], [sig("naive", null)]), [{ tool: "naive", cellId: null, field: "stars", before: "1", after: "not evaluated" }]);
});

const UNCHANGED: CanaryResult = { version: "1.7.0", verdict: "unchanged", cells: 12, changes: [] };
const CHANGED: CanaryResult = {
  version: "1.7.0",
  verdict: "changed",
  cells: 12,
  changes: [{ tool: "naive", cellId: "post-settle", field: "recovery", before: "replayed", after: "interrupted" }],
};
const FAILED: CanaryResult = { version: "1.7.0", verdict: "failed", cells: 0, changes: [], error: "the lab installed eve 1.6.1, not 1.7.0" };

test("a failed canary never says unchanged", () => {
  for (const text of [canaryReplyText(FAILED), canaryComment(FAILED)]) {
    assert.match(text, /could not rate/);
    assert.doesNotMatch(text, /unchanged/);
  }
  assert.match(canaryReplyText(UNCHANGED), /^Canary result for eve 1\.7\.0: recovery unchanged vs eve 1\.5\.0 \(12 cells, in lab\)\./);
  assert.match(canaryReplyText(CHANGED), /^Canary result for eve 1\.7\.0: recovery changed vs eve 1\.5\.0 in 1 of 12 cells \(in lab\):/);
  assert.match(canaryReplyText(CHANGED), /\| Tool \| Cell \| Field \| eve 1\.5\.0 \| eve 1\.7\.0 \|/);
  assert.match(canaryReplyText(CHANGED), /\| `naive` \| post-settle \| recovery \| replayed \| interrupted \|/);
});

test("canaryReplyText round-trips through parseCanaryReply", () => {
  for (const result of [UNCHANGED, CHANGED, FAILED]) assert.deepEqual(parseCanaryReply(canaryReplyText(result)), result);
  assert.equal(parseCanaryReply("Canary result for eve 1.7.0: recovery unchanged"), null);
  assert.equal(parseCanaryReply("```ct-canary\n{\"version\":\"x\"}\n```"), null);
});

test("canaryComment carries its marker, says in lab, and neutralizes mentions and issue refs in the error", () => {
  const comment = canaryComment({ ...FAILED, error: "@octocat broke #12 at https://evil.example" });
  assert.ok(comment.startsWith(canaryMarker("1.7.0")));
  assert.equal(canaryMarker("1.7.0"), "<!-- crashtest:canary:1.7.0 -->");
  assert.match(comment, /### eve 1\.7\.0/);
  assert.doesNotMatch(comment, /@octocat|#12|https:\/\//);
  for (const result of [UNCHANGED, CHANGED, FAILED]) {
    const text = canaryComment(result);
    assert.match(text, /in lab|the lab only/);
    assert.doesNotMatch(text, /\b(verified|safe)\b/i);
    assert.match(text, /Fixtures `naive` and `approval_naive` of the Crashtest zoo; the results describe the lab only\./);
  }
});

test("canary messages name the version and the next tool", () => {
  assert.equal(canaryThreadText("1.7.0"), "eve 1.7.0 published");
  assert.equal(canaryRunMessage("1.7.0"), "Run the release canary for eve 1.7.0: call run_canary with version 1.7.0, then hand_off_canary with version 1.7.0.");
  assert.equal(canaryHandOffMessage("1.7.0"), "The release canary of eve 1.7.0 is done. Call canary_comment with version 1.7.0.");
});

test("canaryIssueOf reads owner/repo#n", () => {
  assert.deepEqual(canaryIssueOf({ CRASHTEST_CANARY_ISSUE: "ruizemanuel/crashtest#20" }), { owner: "ruizemanuel", repo: "crashtest", kind: "issue", number: 20 });
  for (const bad of ["", "x#1", "a/b#0", "a/b", "a/b#1x", "../b#1"]) assert.equal(canaryIssueOf({ CRASHTEST_CANARY_ISSUE: bad }), null, bad);
  assert.equal(canaryIssueOf({}), null);
});

test("isCanaryOutput recognizes canary_comment's output only", () => {
  assert.equal(isCanaryOutput({ canary: "1.7.0", markdown: "x" }), true);
  for (const other of [{ canary: "1.7", markdown: "x" }, { canary: "1.7.0" }, { auditId: "a1", markdown: "x" }, null]) assert.equal(isCanaryOutput(other), false);
});

test("canaryCallerError refuses anything but the schedule's session in that version's release thread", () => {
  const ok = { scheduled: true, boardThread: "m1", root: { channel: "crashtest/releases", text: "eve 1.7.0 published", mine: true }, version: "1.7.0" };
  assert.equal(canaryCallerError(ok), null);
  const refused: [string, typeof ok | Record<string, unknown>][] = [
    ["not the schedule", { ...ok, scheduled: false }],
    ["outside the board", { ...ok, boardThread: null }],
    ["no root", { ...ok, root: null }],
    ["another channel", { ...ok, root: { ...ok.root, channel: "crashtest/a0123456789ab" } }],
    ["another version's thread", { ...ok, root: { ...ok.root, text: "eve 1.6.0 published" } }],
    ["someone else's root", { ...ok, root: { ...ok.root, mine: false } }],
    ["not a version", { ...ok, version: "1.7", root: { ...ok.root, text: "eve 1.7 published" } }],
  ];
  for (const [name, caller] of refused) {
    const error = canaryCallerError(caller as typeof ok);
    assert.equal(typeof error, "string", name);
    assert.ok(error!.length > 0, name);
  }
});

test("canaryVerdict fails on a wrong eve version or a lane without a result, and compares otherwise", () => {
  const reference = [sig("naive", 1), sig("approval_naive", 2)];
  const done = (tool: string, stars: number, change: Record<string, Record<string, string>> = {}) => ({ tool, state: "done", stdout: JSON.stringify(laneResult(tool, stars, change)) });
  const lanes = [done("naive", 1), done("approval_naive", 2)];
  const verdict = (installed: string | null, l: { tool: string; state: string; stdout?: string; error?: string }[]) => canaryVerdict({ version: "1.7.0", installed, lanes: l, references: [{ eve: "1.5.0", runtime: "dev", tools: reference }] });

  assert.deepEqual(verdict("1.7.0", lanes), { version: "1.7.0", verdict: "unchanged", cells: 12, changes: [], runtime: "dev", base: { eve: "1.5.0", runtime: "dev" } });
  const changed = verdict("1.7.0", [done("naive", 1, { "post-settle": { recovery: "interrupted" } }), lanes[1]!]);
  assert.equal(changed.verdict, "changed");
  assert.equal(changed.cells, 12);
  assert.equal(changed.changes.length, 1);

  const failures: [string | null, typeof lanes | { tool: string; state: string; error?: string }[], RegExp][] = [
    ["1.6.1", lanes, /^the lab installed eve 1\.6\.1, not 1\.7\.0$/],
    [null, lanes, /^the lab installed eve \(none\), not 1\.7\.0$/],
    ["1.7.0", [lanes[0]!, { tool: "approval_naive", state: "running" }], /approval_naive lane did not finish/],
    ["1.7.0", [lanes[0]!], /approval_naive lane did not finish/],
    ["1.7.0", [lanes[0]!, { tool: "approval_naive", state: "failed", error: "boom" }], /approval_naive lane failed: boom/],
    ["1.7.0", [lanes[0]!, { tool: "approval_naive", state: "done", stdout: "not json" }], /approval_naive lane printed no lane result/],
    ["1.7.0", [lanes[0]!, { tool: "approval_naive", state: "done", stdout: JSON.stringify(laneResult("naive", 1)) }], /approval_naive lane printed no lane result/],
    [
      "1.7.0",
      [lanes[0]!, { tool: "approval_naive", state: "done", stdout: JSON.stringify(notRated("approval_naive", "baseline-failed", "the turn ended as timeout: the turn did not settle within 120 s — see the run directory")) }],
      /^approval_naive was not rated \(baseline-failed\): the turn ended as timeout: the turn did not settle within 120 s$/,
    ],
  ];
  for (const [installed, l, error] of failures) {
    const result = verdict(installed, l);
    assert.equal(result.verdict, "failed", String(error));
    assert.equal(result.cells, 0);
    assert.match(result.error ?? "", error);
  }
});

const ISSUE = { owner: "ruizemanuel", repo: "crashtest", kind: "issue" as const, number: 20 };

test("canaryHandOffAuth is Crashtest's board service on the canary issue, naming the version", () => {
  assert.deepEqual(canaryHandOffAuth(ISSUE, "1.7.0"), {
    authenticator: "crashtest-board",
    principalType: "service",
    principalId: "crashtest:board",
    attributes: { repository: "ruizemanuel/crashtest", issue_number: "20", crashtest_canary: "1.7.0" },
  });
});

test("canaryCommentError refuses every thread but the canary issue", () => {
  const handed = canaryHandOffAuth(ISSUE, "1.7.0").attributes;
  assert.equal(canaryCommentError(handed, ISSUE, "1.7.0"), null);
  assert.equal(canaryCommentError({ ...handed, repository: "RuizEmanuel/Crashtest" }, ISSUE, "1.7.0"), null);
  const refused: [string, Record<string, unknown> | undefined, typeof ISSUE | null, string][] = [
    ["another repository", { ...handed, repository: "someone/crashtest" }, ISSUE, "1.7.0"],
    ["another number", { ...handed, issue_number: "21" }, ISSUE, "1.7.0"],
    ["a pull request", { repository: "ruizemanuel/crashtest", pull_request_number: "20", crashtest_canary: "1.7.0" }, ISSUE, "1.7.0"],
    ["no canary issue", handed, null, "1.7.0"],
    ["a bad version", { ...handed, crashtest_canary: "1.7" }, ISSUE, "1.7"],
    ["a person's turn on the issue", { repository: "ruizemanuel/crashtest", issue_number: "20" }, ISSUE, "1.7.0"],
    ["a hand-off of another version", handed, ISSUE, "1.6.0"],
    ["no attributes", undefined, ISSUE, "1.7.0"],
  ];
  for (const [name, attributes, issue, version] of refused) {
    const error = canaryCommentError(attributes, issue, version);
    assert.equal(typeof error, "string", name);
  }
});

test("releaseWatchPlan sends one message per new version", () => {
  assert.deepEqual(releaseWatchPlan(["1.5.0", "1.6.0", "1.6.1", "1.7.0"], []), [
    { version: "1.6.0", text: "eve 1.6.0 published", message: canaryRunMessage("1.6.0"), idempotencyKey: "crashtest:canary-run:1.6.0" },
    { version: "1.6.1", text: "eve 1.6.1 published", message: canaryRunMessage("1.6.1"), idempotencyKey: "crashtest:canary-run:1.6.1" },
    { version: "1.7.0", text: "eve 1.7.0 published", message: canaryRunMessage("1.7.0"), idempotencyKey: "crashtest:canary-run:1.7.0" },
  ]);
  assert.deepEqual(releaseWatchPlan(["1.6.0", "1.6.1", "1.7.0"], ["1.6.0", "1.6.1", "1.7.0"]), []);
});

test("the changed headline counts the cells that changed, not the fields", () => {
  const many: CanaryResult = {
    version: "1.7.0",
    verdict: "changed",
    cells: 8,
    changes: [
      { tool: "naive", cellId: null, field: "stars", before: "1", after: "5" },
      { tool: "naive", cellId: "post-settle", field: "kind", before: "dup", after: "clean" },
      { tool: "naive", cellId: "post-settle", field: "recovery", before: "interrupted", after: "replayed" },
      { tool: "naive", cellId: "post-effect-slow", field: "kind", before: "dup", after: "clean" },
      { tool: "approval_naive", cellId: "post-settle", field: "outcome", before: "abandoned", after: "success" },
    ],
  };
  for (const text of [canaryReplyText(many), canaryComment(many)]) assert.match(text, /recovery changed vs eve 1\.5\.0 in 3 of 8 cells \(in lab\):/);
  const starsOnly: CanaryResult = { ...many, changes: [{ tool: "naive", cellId: null, field: "stars", before: "1", after: "2" }] };
  assert.match(canaryReplyText(starsOnly), /^Canary result for eve 1\.7\.0: the ratings changed vs eve 1\.5\.0 with no cell changed \(8 cells, in lab\):/);
});

const DEV_REF: CanaryReference = { eve: "1.5.0", runtime: "dev", tools: [sig("naive", 1), sig("approval_naive", 2)] };
const START_REF: CanaryReference = { eve: "1.5.0", runtime: "start", tools: [sig("naive", 3), sig("approval_naive", 3)] };

/** A finished canary lane whose `lane --json` carries the eve facts it ran on (none for an engine older than them). */
function ranOn(runtime: "dev" | "start" | null, tool: string, stars: number) {
  const lane = laneResult(tool, stars);
  const eve = runtime === null ? {} : { eve: { version: "1.7.0", runtime, capabilities: { replayNever: false } } };
  return { tool, state: "done", stdout: JSON.stringify({ ...lane, ...eve }) };
}

test("canaryVerdict compares a start run with the start reference when there is one, else with the dev one", () => {
  const start = [ranOn("start", "naive", 3), ranOn("start", "approval_naive", 3)];
  const devOnly = canaryVerdict({ version: "1.7.0", installed: "1.7.0", lanes: start, references: [DEV_REF] });
  assert.equal(devOnly.runtime, "start");
  assert.deepEqual(devOnly.base, { eve: "1.5.0", runtime: "dev" });
  assert.equal(devOnly.verdict, "changed");
  const both = canaryVerdict({ version: "1.7.0", installed: "1.7.0", lanes: start, references: [DEV_REF, START_REF] });
  assert.deepEqual(both, { version: "1.7.0", verdict: "unchanged", cells: 12, changes: [], runtime: "start", base: { eve: "1.5.0", runtime: "start" } });
  assert.equal(referenceFor([START_REF, DEV_REF], "dev"), DEV_REF);
  assert.equal(referenceFor([DEV_REF], "start"), DEV_REF);
  assert.throws(() => referenceFor([START_REF], "dev"), /no dev reference/);
});

test("canaryVerdict counts a lane without eve facts as eve dev, and fails lanes that ran with different runtimes", () => {
  assert.equal(laneRuntime({ tool: "naive" }), "dev");
  assert.equal(laneRuntime({ eve: { runtime: "start" } }), "start");
  assert.equal(laneRuntime({ eve: { runtime: "other" } }), "dev");
  const old = canaryVerdict({ version: "1.7.0", installed: "1.7.0", lanes: [ranOn(null, "naive", 1), ranOn(null, "approval_naive", 2)], references: [DEV_REF, START_REF] });
  assert.equal(old.verdict, "unchanged");
  assert.equal(old.runtime, "dev");
  const mixed = canaryVerdict({ version: "1.7.0", installed: "1.7.0", lanes: [ranOn("dev", "naive", 1), ranOn("start", "approval_naive", 3)], references: [DEV_REF, START_REF] });
  assert.equal(mixed.verdict, "failed");
  assert.match(mixed.error ?? "", /the lanes ran with different runtimes: dev, start/);
});

test("the canary text names the runtime of the run and of the reference", () => {
  const unchanged: CanaryResult = { ...UNCHANGED, cells: 8, runtime: "start", base: { eve: "1.5.0", runtime: "dev" } };
  assert.ok(canaryReplyText(unchanged).startsWith("Canary result for eve 1.7.0 (eve start): recovery unchanged vs eve 1.5.0 (eve dev) (8 cells, in lab)."));
  const changed: CanaryResult = { ...CHANGED, runtime: "start", base: { eve: "1.5.0", runtime: "start" } };
  assert.ok(canaryReplyText(changed).includes("| Tool | Cell | Field | eve 1.5.0 (eve start) | eve 1.7.0 (eve start) |"));
  assert.ok(canaryComment(changed).includes("recovery changed vs eve 1.5.0 (eve start) in 1 of 12 cells"));
});

// hand_off_canary, canary_comment and finishCanary read the result back from the release thread. On 2026-12-04 they
// looked for "Canary result for eve <v>:", which a reply naming the runtime does not start with, so eve 1.8.0 and
// 1.9.0 were rated and replied but never handed off to the canary issue.
test("canaryResultIn finds this profile's result for a version, whether or not the reply names the runtime", () => {
  const start: CanaryResult = { ...UNCHANGED, version: "1.8.0", cells: 8, runtime: "start", base: { eve: "1.5.0", runtime: "start" } };
  const before: CanaryResult = { ...UNCHANGED, version: "1.6.1", cells: 8 };
  const replies = [
    { mine: false, text: canaryReplyText({ ...FAILED, version: "1.8.0" }) },
    { mine: true, text: "Rating eve 1.8.0 in the lab." },
    { mine: true, text: canaryReplyText(start) },
    { mine: true, text: canaryReplyText(before) },
  ];
  assert.deepEqual(canaryResultIn(replies, "1.8.0"), start);
  assert.deepEqual(canaryResultIn(replies, "1.6.1"), before);
  assert.equal(canaryResultIn(replies, "1.9.0"), null);
  assert.equal(canaryResultIn([{ mine: false, text: canaryReplyText(start) }], "1.8.0"), null);
});

// finishCanary never replies twice: a result reply of its own that it cannot read back still counts as replied.
test("canaryRepliedIn sees this profile's result reply for a version, with or without the runtime, readable or not", () => {
  const unreadable = "Canary result for eve 1.8.0 (eve start): recovery unchanged vs eve 1.5.0 (eve start) (8 cells, in lab).";
  assert.equal(canaryResultIn([{ mine: true, text: unreadable }], "1.8.0"), null);
  assert.equal(canaryRepliedIn([{ mine: true, text: unreadable }], "1.8.0"), true);
  assert.equal(canaryRepliedIn([{ mine: true, text: canaryReplyText({ ...UNCHANGED, version: "1.6.1" }) }], "1.6.1"), true);
  assert.equal(canaryRepliedIn([{ mine: true, text: "Canary result for eve 1.8.10: recovery unchanged" }], "1.8.1"), false);
  assert.equal(canaryRepliedIn([{ mine: false, text: unreadable }], "1.8.0"), false);
  assert.equal(canaryRepliedIn([{ mine: true, text: "Rating eve 1.8.0 in the lab." }], "1.8.0"), false);
});

test("parseCanaryReply reads runtime and base back, and still reads a reply written before them", () => {
  const withRuntime: CanaryResult = { ...CHANGED, runtime: "start", base: { eve: "1.5.0", runtime: "start" } };
  assert.deepEqual(parseCanaryReply(canaryReplyText(withRuntime)), withRuntime);
  assert.deepEqual(parseCanaryReply(canaryReplyText(UNCHANGED)), UNCHANGED);
  assert.ok(canaryReplyText(UNCHANGED).includes("vs eve 1.5.0 (12 cells"));
  const bad = (extra: Record<string, unknown>) => parseCanaryReply(["```ct-canary", JSON.stringify({ ...UNCHANGED, ...extra }), "```"].join("\n"));
  assert.equal(bad({ runtime: "prod" }), null);
  assert.equal(bad({ base: { eve: "x", runtime: "dev" } }), null);
  assert.equal(bad({ base: { eve: "1.5.0", runtime: "prod" } }), null);
  assert.equal(bad({ base: "1.5.0" }), null);
});
