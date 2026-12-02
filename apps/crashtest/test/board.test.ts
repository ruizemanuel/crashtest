import assert from "node:assert/strict";
import { test } from "node:test";
import { disableTool } from "eve/tools";
import {
  briefText,
  githubTargetOf,
  handOffKey,
  lanePlan,
  lanesMode,
  laneTaskResult,
  mayManageWatches,
  parseBrief,
  reportHandOffMessage,
  sameRepository,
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
  const names = ["read", "reply", "post", "react", "schedule", "schedules", "cancel_schedule", "note", "label", "channels", "actors", "create_task"];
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
