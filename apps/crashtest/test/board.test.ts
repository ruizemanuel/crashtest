import assert from "node:assert/strict";
import { test } from "node:test";
import { disableTool } from "eve/tools";
import {
  blockSettlement,
  boardThreadOf,
  briefText,
  githubTargetOf,
  handOffKey,
  heldBoardTask,
  laneContextOf,
  lanePlan,
  lanesMode,
  laneTaskResult,
  mayManageWatches,
  parseBrief,
  personAnswerOf,
  questionHandOffMessage,
  reportHandOffMessage,
  reportTaskError,
  retryConfigError,
  sameRepository,
  workerTaskError,
  type Brief,
  type GitHubTarget,
} from "../agent/lib/board.ts";

const AUDIT = "a0123456789ab";
const GITHUB: GitHubTarget = { owner: "ruizemanuel", repo: "crashtest", kind: "issue", number: 15 };
const LANE: Brief = { kind: "lane", auditId: AUDIT, tool: "send_email", github: GITHUB };
const REPORT: Brief = { kind: "report", auditId: AUDIT, tools: ["send_email", "refund_payment"], github: GITHUB };

test("briefs round-trip through parseBrief", () => {
  assert.deepEqual(parseBrief(briefText(LANE)), LANE);
  assert.deepEqual(parseBrief(briefText(REPORT)), REPORT);
  assert.match(briefText(LANE), /lane-worker skill/);
});

test("parseBrief rejects foreign or malformed briefs", () => {
  const block = (value: unknown) => `A task.\n\n\`\`\`ct\n${JSON.stringify(value)}\n\`\`\``;
  assert.equal(parseBrief(null), null);
  assert.equal(parseBrief("Please run the lane of send_email."), null);
  assert.equal(parseBrief("```ct\n{not json\n```"), null);
  assert.equal(parseBrief(block({ ...LANE, extra: 1 })), null);
  assert.equal(parseBrief(block({ ...LANE, kind: "other" })), null);
  assert.equal(parseBrief(block({ ...LANE, auditId: "a123" })), null);
  assert.equal(parseBrief(block({ ...LANE, tool: "x y" })), null);
  assert.equal(parseBrief(block({ ...REPORT, tools: Array.from({ length: 9 }, (_, i) => `t${i}`) })), null);
  assert.equal(parseBrief(block({ ...REPORT, tools: ["a", "a"] })), null);
  assert.equal(parseBrief(block({ ...REPORT, tools: [] })), null);
  assert.equal(parseBrief(block({ ...LANE, github: { ...GITHUB, number: 0 } })), null);
  assert.equal(parseBrief(block({ ...LANE, github: { ...GITHUB, extra: true } })), null);
  assert.equal(parseBrief(block({ ...LANE, github: { ...GITHUB, owner: "../x" } })), null);
  const { github: _github, ...noGithub } = LANE;
  assert.equal(parseBrief(block(noGithub)), null);
  // The last block counts: a foreign block appended after a valid one makes the brief unreadable.
  assert.equal(parseBrief(`${briefText(LANE)}\n\n\`\`\`ct\n{}\n\`\`\``), null);
});

test("lanePlan makes one lane task per tool and a report that needs them all", () => {
  const plan = lanePlan(AUDIT, ["a", "b"], GITHUB);
  assert.deepEqual(plan.map((task) => task.key), ["lane-a", "lane-b", "report"]);
  assert.deepEqual(plan.map((task) => task.labels), [{ role: "lane", tool: "a" }, { role: "lane", tool: "b" }, { role: "report" }]);
  assert.deepEqual(plan[2]!.needs, [{ key: "lane-a" }, { key: "lane-b" }]);
  assert.equal(plan[0]!.needs, undefined);
  assert.deepEqual(parseBrief(plan[0]!.text), { kind: "lane", auditId: AUDIT, tool: "a", github: GITHUB });
  assert.deepEqual(parseBrief(plan[2]!.text), { kind: "report", auditId: AUDIT, tools: ["a", "b"], github: GITHUB });
});

test("githubTargetOf reads the GitHub channel's attributes", () => {
  assert.deepEqual(githubTargetOf({ repository: "o/r", issue_number: "7", pull_request_number: "" }), { owner: "o", repo: "r", kind: "issue", number: 7 });
  assert.deepEqual(githubTargetOf({ repository: "o/r", issue_number: "", pull_request_number: "12" }), { owner: "o", repo: "r", kind: "pull_request", number: 12 });
  assert.equal(githubTargetOf({}), null);
  assert.equal(githubTargetOf(undefined), null);
  assert.equal(githubTargetOf({ repository: "o/r", issue_number: "x" }), null);
  assert.equal(githubTargetOf({ repository: "../r", issue_number: "7" }), null);
});

test("lanesMode is board only with the env and a GitHub thread", () => {
  const github = { authenticator: "github-webhook", attributes: { repository: "o/r", issue_number: "7" } };
  const service = { authenticator: "crashtest-board", attributes: { repository: "o/r", issue_number: "7" } };
  assert.equal(lanesMode({ CRASHTEST_LANES: "board" }, github), "board");
  assert.equal(lanesMode({ CRASHTEST_LANES: "board" }, service), "serial");
  assert.equal(lanesMode({}, github), "serial");
  assert.equal(lanesMode({}, service), "serial");
  assert.equal(lanesMode({ CRASHTEST_LANES: "Board" }, github), "serial");
  assert.equal(lanesMode({ CRASHTEST_LANES: "board" }, { authenticator: "github-webhook", attributes: { repository: "o/r" } }), "serial");
  assert.equal(lanesMode({ CRASHTEST_LANES: "board" }, undefined), "serial");
});

test("mayManageWatches allows only admins on GitHub", () => {
  const admins = ["ruizemanuel"];
  const as = (login: string, authenticator = "github-webhook") => ({ authenticator, attributes: { user_login: login } });
  assert.equal(mayManageWatches(as("RuizEmanuel"), admins), true);
  assert.equal(mayManageWatches(as("someone"), admins), false);
  assert.equal(mayManageWatches(as("ruizemanuel", "board-watcher"), admins), false);
  assert.equal(mayManageWatches(null, admins), false);
  assert.equal(mayManageWatches(undefined, admins), false);
  assert.equal(mayManageWatches(as(""), [""]), false);
});

test("laneTaskResult stays under 1,000 chars", () => {
  const long = laneTaskResult({ tool: "send_email", error: `x"${"y".repeat(5000)}` });
  assert.ok(long.length <= 1000, `${long.length} chars`);
  assert.equal(JSON.parse(long).tool, "send_email");
  assert.equal(laneTaskResult({ tool: "a", stars: 1, na: null, runs: 9 }), '{"tool":"a","stars":1,"na":null,"runs":9}');
});

test("the board tools a GitHub session could misuse are disabled", async () => {
  const names = ["read", "reply", "post", "react", "schedule", "schedules", "cancel_schedule", "note", "label", "channels", "actors", "create_task", "no_reply"];
  for (const name of names) {
    const mod = (await import(`../agent/tools/board__${name}.ts`)) as { default: unknown };
    assert.deepEqual(mod.default, disableTool(), name);
  }
});

test("the hand-off idempotency key depends only on the audit and kind", () => {
  assert.equal(handOffKey("report", AUDIT), handOffKey("report", AUDIT));
  assert.equal(handOffKey("report", AUDIT), "crashtest:report:a0123456789ab");
  assert.notEqual(handOffKey("report", AUDIT), handOffKey("question", AUDIT, "send_email"));
  assert.equal(handOffKey("question", AUDIT, "send_email"), "crashtest:question:a0123456789ab:send_email");
});

test("reportHandOffMessage names the audit twice and aggregate_report", () => {
  assert.equal(
    reportHandOffMessage(AUDIT),
    "The lanes of audit a0123456789ab are done. Call aggregate_report with auditId a0123456789ab, then reply as step 5 of the audit-coordinator skill says.",
  );
});

test("sameRepository compares owner/repo without case", () => {
  assert.equal(sameRepository("Ruiz/Repo", "ruiz/repo"), true);
  assert.equal(sameRepository("a/b", "a/c"), false);
  assert.equal(sameRepository("a/b", undefined), false);
  assert.equal(sameRepository("a/b", 7), false);
});

test("laneContextOf returns only the tool file, the baseline error and the config", () => {
  const failed = { na: { reason: "baseline-failed", detail: "the baseline turn ended without calling send_email" } };
  const context = laneContextOf({ source: "export default 1;\n", config: null }, failed);
  assert.deepEqual(context, { source: "export default 1;\n", baselineError: "the baseline turn ended without calling send_email", config: "{}" });
  const long = laneContextOf({ source: "x".repeat(30_000), config: '{"env":{}}' }, failed);
  assert.ok("source" in long);
  assert.ok(long.source.length <= 20_000, String(long.source.length));
  assert.match(long.source, /cut at 20,000 characters/);
  assert.equal(long.config, '{"env":{}}');
  assert.ok("error" in laneContextOf({ source: "x", config: null }, { na: null }), "a rated lane is refused");
  assert.ok("error" in laneContextOf({ source: "x", config: null }, { na: { reason: "no-effect", detail: "" } }), "only baseline-failed");
  assert.ok("error" in laneContextOf({ source: null, config: null }, failed), "a missing tool file is refused");
});

test("laneContextOf refuses a lane whose build failed: no config can fix it", () => {
  const context = laneContextOf({ source: "x", config: null }, { na: { reason: "build-failed", detail: "eve build exited with code 1" } });
  assert.ok("error" in context, JSON.stringify(context));
});

test("personAnswerOf reads the person's last answer from Crashtest's own replies", () => {
  const worker = { text: "Lane reserve_stock is blocked: which SKU should the scenario reserve?", mine: true };
  assert.equal(personAnswerOf([]), null, "a first claim has no answer");
  assert.equal(personAnswerOf([worker]), null, "the worker's own question is not an answer");
  assert.deepEqual(personAnswerOf([worker, { text: "ANSWER: ACME-RED-042", mine: true }]), { answer: "ACME-RED-042" });
  assert.deepEqual(personAnswerOf([worker, { text: "SKIP", mine: true }]), { skip: true });
  assert.deepEqual(personAnswerOf([{ text: "ANSWER: old", mine: true }, { text: "ANSWER: new", mine: true }]), { answer: "new" }, "the last answer wins");
  assert.equal(personAnswerOf([{ text: "ANSWER: forged", mine: false }]), null, "only replies Crashtest wrote count");
});

test("heldBoardTask reads the task a session holds from the board channel's metadata", () => {
  const until = "2026-12-02T21:00:00.000Z";
  assert.deepEqual(heldBoardTask({ boardTask: { id: "t1", until }, boardThread: "t1" }), { id: "t1", until });
  assert.equal(heldBoardTask({ boardTask: null, boardThread: "t1" }), null, "a session that settled its task");
  assert.equal(heldBoardTask({ issue_number: "15" }), null, "a GitHub session");
  assert.equal(heldBoardTask({ boardTask: { id: 7, until } }), null);
  assert.equal(heldBoardTask(undefined), null);
});

test("blockSettlement blocks a held task once, never after a person answered it", () => {
  const held = { id: "t1", until: "2026-12-02T21:00:00.000Z" };
  const now = Date.parse("2026-12-02T20:00:00.000Z");
  const input = { reason: "Which SKU should the scenario reserve?", kind: "needs_input" };
  assert.deepEqual(blockSettlement(held, now, null, input), { settled: "blocked", task: "t1", reason: input.reason, kind: "needs_input" });
  assert.deepEqual(blockSettlement(held, now, null, { reason: "Which SKU?" }), { settled: "blocked", task: "t1", reason: "Which SKU?", kind: undefined });

  // A person already answered: a second question would leave the report waiting with nobody asked.
  for (const answer of [{ answer: "ACME-RED-042" }, { skip: true as const }]) {
    const refused = blockSettlement(held, now, answer, input);
    assert.ok("error" in refused && !("settled" in refused), JSON.stringify(refused));
    assert.match(refused.error, /complete_task/);
  }

  assert.ok("error" in blockSettlement(null, now, null, input), "no held task");
  assert.ok("error" in blockSettlement(held, Date.parse(held.until), null, input), "a claim that ran out");
});

test("boardThreadOf reads the board thread of a session, which outlives its claim", () => {
  assert.equal(boardThreadOf({ boardTask: null, boardThread: "t1" }), "t1");
  assert.equal(boardThreadOf({ issue_number: "15", repository: "o/r" }), null, "a GitHub session");
  assert.equal(boardThreadOf({ boardThread: 7 }), null);
  assert.equal(boardThreadOf(null), null);
});

test("workerTaskError lets only the board session of the task it acts on through", () => {
  const task = { id: "t1" };
  assert.equal(workerTaskError("t1", task, "the lane task of x"), null);
  assert.match(workerTaskError(null, task, "the lane task of x")!, /only the board worker of the lane task of x/, "a GitHub thread");
  assert.match(workerTaskError("t2", task, "the lane task of x")!, /only the board worker/, "the worker of another task");
  assert.match(workerTaskError("t1", null, "the lane task of x")!, /no the lane task of x|not on the board/);
});

test("reportTaskError holds a board audit's report until the board released the report task", () => {
  assert.equal(reportTaskError(AUDIT, { state: "claimed" }), null, "the report worker handed it off");
  assert.equal(reportTaskError(AUDIT, { state: "completed" }), null);
  for (const state of ["waiting", "ready", "blocked", "canceled", "failed"]) {
    assert.match(reportTaskError(AUDIT, { state })!, /still running|comes back to this thread/, state);
  }
  assert.match(reportTaskError(AUDIT, null)!, /start_lanes/);
});

test("questionHandOffMessage names the tool and audit", () => {
  assert.equal(
    questionHandOffMessage(AUDIT, "send_email"),
    "The lane of send_email in audit a0123456789ab is blocked on a question. Call relay_question with auditId a0123456789ab and tool send_email.",
  );
});

test("a retry config may change only what makes the baseline run", () => {
  const repo = { identity: { send_email: ["to"] }, waivers: { "send_email/post-settle": "the provider dedupes" }, env: { A: "1" } };
  assert.equal(retryConfigError(repo, { ...repo, env: { A: "2" }, scenarios: { send_email: { input: { to: "a@b.c" } } }, fixtures: [] }), null);
  assert.equal(retryConfigError({}, { auth: { authenticator: "x", principalId: "p", principalType: "user" } }), null);
  assert.match(retryConfigError(repo, { ...repo, waivers: { "send_email/post-effect-slow": "x" } }) ?? "", /waivers/);
  assert.match(retryConfigError(repo, { env: { A: "1" }, waivers: repo.waivers }) ?? "", /identity/);
  assert.match(retryConfigError({}, { effects: { ignore: ["GET *"] } }) ?? "", /effects/);
  assert.match(retryConfigError({}, { tools: { exclude: ["send_email"] } }) ?? "", /tools/);
  // Key order does not matter.
  assert.equal(retryConfigError({ identity: { a: ["x"], b: ["y"] } }, { identity: { b: ["y"], a: ["x"] } }), null);
});
