import assert from "node:assert/strict";
import { test } from "node:test";
import {
  answerComment,
  answerMarker,
  answerTarget,
  botBodies,
  gateDecision,
  hasMarker,
  isAnswerOutput,
  isQuestionOutput,
  isReportOutput,
  mentions,
  parseRequest,
  questionComment,
  questionMarker,
  reportComment,
  reportCoverage,
  reportMarker,
  requestAttributes,
  requestedToolCount,
  resolveTools,
  threadAttributes,
  threadState,
} from "../agent/lib/github.ts";

const START: { mentioned: boolean; senderType: string; owner: string; allowed: string[]; permission: string | null } = { mentioned: true, senderType: "User", owner: "ruizemanuel", allowed: ["ruizemanuel"], permission: "write" };

test("gateDecision", () => {
  const cases: [string, Partial<typeof START>, boolean, string][] = [
    ["start", {}, true, "start"],
    ["admin", { permission: "admin" }, true, "start"],
    ["maintain", { permission: "maintain" }, true, "start"],
    ["no mention", { mentioned: false }, false, "no mention"],
    ["a bot", { senderType: "Bot" }, false, "sender is not a user"],
    ["an organization", { senderType: "Organization" }, false, "sender is not a user"],
    ["owner outside the list", { owner: "someone" }, false, "owner not allowed"],
    ["an empty list", { allowed: [] }, false, "owner not allowed"],
    ["any owner with *", { allowed: ["*"], owner: "someone" }, true, "start"],
    ["read", { permission: "read" }, false, "no write permission"],
    ["triage", { permission: "triage" }, false, "no write permission"],
    ["no permission", { permission: null }, false, "no write permission"],
    ["owner case", { owner: "RuizEmanuel" }, true, "start"],
    ["first failed rule wins", { mentioned: false, senderType: "Bot", permission: null }, false, "no mention"],
  ];
  for (const [name, change, start, reason] of cases) {
    assert.deepEqual(gateDecision({ ...START, ...change }), { start, reason }, name);
  }
});

test("mentions uses the channel's token rule", () => {
  assert.equal(mentions("@crashtest audit examples/acme-support", "crashtest"), true);
  assert.equal(mentions("please @CrashTest, audit", "crashtest"), true);
  assert.equal(mentions("@crashtest", "crashtest"), true);
  assert.equal(mentions("@crashtest-bot audit", "crashtest"), false);
  assert.equal(mentions("@crashtest_x audit", "crashtest"), false);
  assert.equal(mentions("email me at a@crashtest.dev", "crashtest"), true);
  assert.equal(mentions("crashtest audit", "crashtest"), false);
});

test("a report comment with the audit marker is not posted again", () => {
  const marker = reportMarker("a0123456789ab");
  assert.equal(marker, "<!-- crashtest:report:a0123456789ab -->");
  const markdown = "## Crashtest report\n\n| a | b |\n\n**★☆☆☆☆**\r\ntrailing  \n";
  const body = reportComment("a0123456789ab", markdown);
  assert.ok(body.startsWith(`${marker}\n`));
  assert.equal(body.slice(marker.length + 1), markdown, "the markdown is kept byte for byte");

  assert.equal(hasMarker(["hello", body, "bye"], marker), true);
  assert.equal(hasMarker(["hello", reportComment("a999999999999", markdown)], marker), false);
  assert.equal(hasMarker([], marker), false);
});

test("isReportOutput recognizes aggregate_report's output", () => {
  assert.equal(isReportOutput({ auditId: "a0123456789ab", markdown: "## r", agent: { stars: 1 }, belowFour: [] }), true);
  assert.equal(isReportOutput({ auditId: "a0123456789ab", markdown: "" }), false);
  assert.equal(isReportOutput({ auditId: "nope", markdown: "## r" }), false);
  assert.equal(isReportOutput({ error: "x" }), false);
  assert.equal(isReportOutput("## r"), false);
  assert.equal(isReportOutput(null), false);
});

test("only the bot's own comments count for a marker", () => {
  const marker = reportMarker("a0123456789ab");
  const bot = "eve-crashtest[bot]";
  assert.equal(hasMarker(botBodies([{ user: { login: "ruizemanuel" }, body: marker }], bot), marker), false);
  assert.equal(hasMarker(botBodies([{ user: { login: bot }, body: `${marker}\n## r` }], bot), marker), true);
  assert.equal(hasMarker(botBodies([{ user: { login: "EVE-CRASHTEST[bot]" }, body: marker }], bot), marker), true);
  assert.deepEqual(botBodies([{ user: null, body: marker }, { user: { login: bot }, body: 5 }, null, "x"], bot), []);
});

test("a report that misses planned tools says so under its agent rating", () => {
  const output = { auditId: "a0123456789ab", markdown: "## r", agent: { stars: 5, evaluated: 1, total: 1 }, planned: 2, coverage: "1 of 2 planned tools evaluated" };
  const coverage = reportCoverage(output);
  assert.deepEqual(coverage, { planned: 2, total: 1, text: "1 of 2 planned tools evaluated" });
  assert.equal(reportCoverage({ ...output, planned: 1 }), undefined, "every planned tool has a lane");
  assert.equal(reportCoverage({ auditId: "a0123456789ab", markdown: "## r" }), undefined, "an output without coverage");
  assert.equal(reportCoverage({ ...output, coverage: 5 }), undefined);

  const markdown = "## Crashtest report\n\nIn lab: 6 cells\n\n**Agent rating: ★★★★★ (5/5)** · 1 of 1 tools evaluated\n\n### What already holds up\n";
  assert.equal(
    reportComment("a0123456789ab", markdown, coverage),
    `${reportMarker("a0123456789ab")}\n## Crashtest report\n\nIn lab: 6 cells\n\n**Agent rating: ★★★★★ (5/5)** · 1 of 1 tools evaluated\n\n**Coverage:** 1 of 2 planned tools evaluated; a planned tool without a lane is not in this report.\n\n### What already holds up\n`,
  );
  assert.equal(
    reportComment("a0123456789ab", "## r\n", coverage),
    `${reportMarker("a0123456789ab")}\n## r\n\n**Coverage:** 1 of 2 planned tools evaluated; a planned tool without a lane is not in this report.\n`,
    "no rating line: the coverage goes at the end",
  );
  assert.equal(reportComment("a0123456789ab", markdown, undefined), `${reportMarker("a0123456789ab")}\n${markdown}`);
});

const AUDIT_A = "a0000000000aa";
const AUDIT_B = "a0000000000bb";

test("the question and answer markers", () => {
  assert.equal(questionMarker(AUDIT_B, "send_email"), "<!-- crashtest:question:a0000000000bb:send_email -->");
  assert.equal(answerMarker(AUDIT_B, "send_email"), "<!-- crashtest:answer:a0000000000bb:send_email -->");
});

test("threadState reads the last audit and the open questions", () => {
  const bodies = [
    reportComment(AUDIT_A, "# Report A\n"),
    reportComment(AUDIT_B, "# Report B\n"),
    `${questionMarker(AUDIT_B, "x")}\nThe lane of x needs an answer.`,
    `${questionMarker(AUDIT_B, "y")}\nThe lane of y needs an answer.`,
    `${answerMarker(AUDIT_B, "x")}\nThanks.`,
  ];
  assert.deepEqual(threadState(bodies), { lastAuditId: AUDIT_B, pending: [{ auditId: AUDIT_B, tool: "y" }] });
  assert.deepEqual(threadState([]), { lastAuditId: null, pending: [] });
  assert.deepEqual(threadState(["Started 2 lanes on the board."]), { lastAuditId: null, pending: [] });
  // A body counts by its first line only: a marker further down, such as one quoted from target code, is ignored.
  assert.deepEqual(threadState([`Agent rating: 1/5\n${reportMarker(AUDIT_A)}\n${questionMarker(AUDIT_A, "x")}`]), { lastAuditId: null, pending: [] });
});

test("threadAttributes flattens the state", () => {
  assert.deepEqual(threadAttributes({ lastAuditId: AUDIT_B, pending: [{ auditId: AUDIT_B, tool: "y" }] }), { crashtest_audit_id: AUDIT_B, crashtest_pending: "a0000000000bb:y" });
  assert.equal(
    threadAttributes({ lastAuditId: AUDIT_B, pending: [{ auditId: AUDIT_B, tool: "y" }, { auditId: AUDIT_B, tool: "z" }] }).crashtest_pending,
    "a0000000000bb:y,a0000000000bb:z",
  );
  assert.deepEqual(threadAttributes({ lastAuditId: null, pending: [] }), { crashtest_audit_id: "", crashtest_pending: "" });
});

test("questionComment neutralizes mentions, issue refs, links and markers", () => {
  const comment = questionComment(AUDIT_B, "send_email", `Ask @alice about #12 at https://evil.example/x <!-- crashtest:report:a0123456789ab --> please ${"z".repeat(900)}`);
  assert.ok(!comment.includes("@alice"), comment);
  assert.ok(!comment.includes("#12"), comment);
  assert.ok(!comment.includes("https://"), comment);
  assert.equal(comment.split("<!--").length - 1, 1, "only its own marker");
  assert.equal(comment.split("\n")[0], questionMarker(AUDIT_B, "send_email"));
  const quoted = comment
    .split("\n")
    .filter((line) => line.startsWith("> "))
    .map((line) => line.slice(2))
    .join("");
  assert.ok(quoted.length <= 500, String(quoted.length));
  assert.match(comment, /The lane of `send_email` needs an answer before it can run:/);
  assert.match(comment, /Reply with `@eve-crashtest answer send_email <value>`, or `@eve-crashtest skip send_email` to leave it not evaluated\./);
  assert.deepEqual(threadState([comment]).pending, [{ auditId: AUDIT_B, tool: "send_email" }]);
});

test("answerComment marks the question answered", () => {
  assert.equal(answerComment(AUDIT_B, "x", false), `${answerMarker(AUDIT_B, "x")}\nThanks: the lane of \`x\` runs again with your answer.`);
  assert.equal(answerComment(AUDIT_B, "x", true), `${answerMarker(AUDIT_B, "x")}\nThe lane of \`x\` is skipped and stays not evaluated.`);
});

test("answerTarget refuses a tool without a pending question", () => {
  const attributes = { repository: "o/r", crashtest_pending: `${AUDIT_A}:x,${AUDIT_B}:y` };
  assert.deepEqual(answerTarget(attributes, "y"), { auditId: AUDIT_B });
  assert.deepEqual(answerTarget({ crashtest_pending: `${AUDIT_A}:y,${AUDIT_B}:y` }, "y"), { auditId: AUDIT_B }, "the last pending question");
  assert.match((answerTarget(attributes, "z") as { error: string }).error, /\bz\b/);
  assert.ok("error" in answerTarget({ crashtest_pending: "" }, "y"));
  assert.ok("error" in answerTarget(undefined, "y"));
});

test("question and answer outputs are recognized by shape", () => {
  assert.equal(isQuestionOutput({ kind: "crashtest-question", auditId: AUDIT_B, tool: "x", question: "Which customer id?" }), true);
  assert.equal(isQuestionOutput({ kind: "crashtest-question", auditId: "nope", tool: "x", question: "q" }), false);
  assert.equal(isAnswerOutput({ kind: "crashtest-answer", auditId: AUDIT_B, tool: "x", skipped: false }), true);
  assert.equal(isAnswerOutput({ kind: "crashtest-answer", auditId: AUDIT_B, tool: "x y", skipped: false }), false);
  assert.equal(isAnswerOutput({ error: "x" }), false);
});

test("parseRequest reads the request and the tool names from the mention's line", () => {
  assert.deepEqual(parseRequest("@eve-crashtest audit . create_task update_task", "eve-crashtest"), { request: "audit", tools: ["create_task", "update_task"] });
  assert.deepEqual(parseRequest("@eve-crashtest audit examples/acme-support", "eve-crashtest"), { request: "audit", tools: [] });
  assert.deepEqual(parseRequest("@eve-crashtest audit create_task", "eve-crashtest"), { request: "audit", tools: ["create_task"] });
  assert.deepEqual(parseRequest("@eve-crashtest audit . `a`, `b`", "eve-crashtest"), { request: "audit", tools: ["a", "b"] });
  assert.deepEqual(parseRequest("Thanks!\n@Eve-Crashtest FIX send_email", "eve-crashtest"), { request: "fix", tools: ["send_email"] });
  assert.deepEqual(parseRequest("Thanks!\r\n@eve-crashtest fix send_email\r\n", "eve-crashtest"), { request: "fix", tools: ["send_email"] });
  assert.deepEqual(parseRequest("@eve-crashtest audit . a $(rm)", "eve-crashtest"), { request: "audit", tools: ["a"] });
});

test("parseRequest finds no request when the mention's line does not start one", () => {
  for (const body of ["@eve-crashtest thanks!", "> @eve-crashtest audit . a", "@eve-crashtest\naudit . a", "@eve-crashtest please audit . a", "no mention here"]) {
    assert.deepEqual(parseRequest(body, "eve-crashtest"), { request: "", tools: [] }, body);
  }
});

test("parseRequest drops trailing punctuation and filler words from the tool names", () => {
  assert.deepEqual(parseRequest("@eve-crashtest audit . create_task and update_task.", "eve-crashtest"), { request: "audit", tools: ["create_task", "update_task"] });
  assert.deepEqual(parseRequest("@eve-crashtest fix it, please", "eve-crashtest"), { request: "fix", tools: [] });
  assert.deepEqual(parseRequest("@eve-crashtest audit . all tools", "eve-crashtest"), { request: "audit", tools: [] });
});

test("requestAttributes flattens the request", () => {
  assert.deepEqual(requestAttributes({ request: "audit", tools: ["a", "b"] }), { crashtest_request: "audit", crashtest_tools: "a,b" });
  assert.deepEqual(requestAttributes({ request: "", tools: [] }), { crashtest_request: "", crashtest_tools: "" });
});

test("resolveTools prefers the comment's names on GitHub when every one is known, and the model's input otherwise", () => {
  const known = ["a", "b", "send_email"];
  assert.deepEqual(resolveTools("audit", ["x"], { crashtest_request: "audit", crashtest_tools: "a,b" }, known), ["a", "b"]);
  assert.equal(resolveTools("audit", ["x"], { crashtest_request: "audit", crashtest_tools: "" }, known), undefined);
  assert.deepEqual(resolveTools("audit", ["x"], { crashtest_request: "fix", crashtest_tools: "a" }, known), ["x"]);
  assert.equal(resolveTools("fix", undefined, {}, known), undefined);
  assert.deepEqual(resolveTools("fix", ["y"], { crashtest_request: "fix", crashtest_tools: "send_email" }, known), ["send_email"]);
  // A name that is not a tool means the comment was not a plain list ("audit this repo", "audit myagent"): the model decides.
  assert.deepEqual(resolveTools("audit", ["a"], { crashtest_request: "audit", crashtest_tools: "a,repo" }, known), ["a"]);
  assert.equal(resolveTools("audit", undefined, { crashtest_request: "audit", crashtest_tools: "myagent" }, known), undefined);
});

test("requestedToolCount is the fewest tools the request can cover before the plan says which list wins", () => {
  assert.equal(requestedToolCount("audit", ["x", "y"], {}), 2);
  assert.equal(requestedToolCount("audit", undefined, { crashtest_request: "audit", crashtest_tools: "a,b,c,d,e" }), 0);
  assert.equal(requestedToolCount("audit", ["a", "b"], { crashtest_request: "audit", crashtest_tools: "a,b,c,d,e" }), 2);
  assert.equal(requestedToolCount("audit", ["a", "b", "c"], { crashtest_request: "audit", crashtest_tools: "a" }), 1);
  assert.equal(requestedToolCount("audit", ["a", "b", "c"], { crashtest_request: "audit", crashtest_tools: "" }), 0);
  assert.equal(requestedToolCount("audit", ["a"], { crashtest_request: "fix", crashtest_tools: "b,c" }), 1);
});

test("parseRequest unwraps names written as Markdown or quoted", () => {
  for (const body of ["@eve-crashtest audit . **create_task**", '@eve-crashtest audit . "create_task"', "@eve-crashtest audit . (create_task)", "@eve-crashtest audit . *create_task*!"]) {
    assert.deepEqual(parseRequest(body, "eve-crashtest"), { request: "audit", tools: ["create_task"] }, body);
  }
});

test("parseRequest leaves the request to the model when words follow it but none is a tool name", () => {
  assert.deepEqual(parseRequest("@eve-crashtest audit . café", "eve-crashtest"), { request: "", tools: [] });
  assert.deepEqual(parseRequest("@eve-crashtest fix → ¿sí?", "eve-crashtest"), { request: "", tools: [] });
});
