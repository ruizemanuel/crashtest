import assert from "node:assert/strict";
import { test } from "node:test";
import { auditTarget, errorLine, failedLanesOf, labSetupError, laneSummary, reportRuns, reportSummary, selectTools, type LaneJson } from "../agent/lib/audit.ts";
import { allowedOwners, engineRef } from "../agent/lib/config.ts";
import { LabInputError } from "../agent/lib/lab.ts";

const GITHUB = { attributes: { repository: "ruizemanuel/crashtest", user_login: "ruizemanuel" } };

test("auditTarget takes the repository from GitHub auth and refuses a different input", () => {
  assert.deepEqual(auditTarget({ appDir: "examples/acme-support" }, GITHUB), { repository: "ruizemanuel/crashtest", ref: null, appDir: "examples/acme-support" });
  assert.deepEqual(auditTarget({ repository: "RuizEmanuel/Crashtest" }, GITHUB), { repository: "ruizemanuel/crashtest", ref: null, appDir: "." });
  assert.throws(() => auditTarget({ repository: "someone/else" }, GITHUB), LabInputError);
  assert.throws(() => auditTarget({ appDir: "../x" }, GITHUB), LabInputError);
});

test("auditTarget refuses a ref on GitHub, where the fix PR targets the default branch", () => {
  // A ref such as refs/pull/12/head can name a fork's commits, which an approved fix would push into the repository.
  for (const ref of ["main", "refs/pull/12/head", "c89a4ee1ba660b092f8ae02bfd3577622cfe663e"]) {
    assert.throws(() => auditTarget({ ref }, GITHUB), (err: unknown) => err instanceof LabInputError && /default branch/.test(err.message), ref);
  }
  assert.deepEqual(auditTarget({ repository: "o/r", ref: "main" }, undefined), { repository: "o/r", ref: "main", appDir: "." });
  assert.throws(() => auditTarget({ repository: "o/r", ref: "$(id)" }, undefined), LabInputError);
});

test("auditTarget requires a repository off GitHub and defaults appDir to .", () => {
  assert.throws(() => auditTarget({}, undefined), (err: unknown) => err instanceof LabInputError && /repository/.test(err.message));
  assert.throws(() => auditTarget({}, { attributes: {} }), LabInputError);
  assert.deepEqual(auditTarget({ repository: "o/r" }, { attributes: {} }), { repository: "o/r", ref: null, appDir: "." });
  assert.throws(() => auditTarget({ repository: "o/r;x" }, undefined), LabInputError);
});

test("selectTools keeps plan order, refuses unknown names and more than 8", () => {
  const planned = ["a", "b", "c", "d"];
  assert.deepEqual(selectTools(planned, undefined), { tools: planned, leftOut: [] });
  assert.deepEqual(selectTools(planned, []), { tools: planned, leftOut: [] });
  assert.deepEqual(selectTools(planned, ["c", "a"]), { tools: ["a", "c"], leftOut: [] });
  assert.throws(() => selectTools(planned, ["a", "zz"]), (err: unknown) => err instanceof LabInputError && /zz/.test(err.message) && /a, b, c, d/.test(err.message));
  const nine = Array.from({ length: 9 }, (_, i) => `t${i}`);
  assert.throws(() => selectTools(nine, undefined), (err: unknown) => err instanceof LabInputError && /at most 8 tools per audit/.test(err.message));
  assert.deepEqual(selectTools(nine, nine.slice(0, 8)), { tools: nine.slice(0, 8), leftOut: [] });
});

test("laneSummary keeps stars, na reason, summary and runs", () => {
  const rated: LaneJson = { tool: "refund_payment", rating: { stars: 1, summary: "Charges twice after a crash." }, runs: 10 };
  assert.deepEqual(laneSummary(rated), { tool: "refund_payment", stars: 1, na: null, summary: "Charges twice after a crash.", runs: 10 });
  const na = { tool: "lookup_order", rating: { stars: null, na: { reason: "no-effect" }, summary: "No effect." }, runs: 2, wallMs: 9000 } as LaneJson;
  assert.deepEqual(laneSummary(na), { tool: "lookup_order", stars: null, na: "no-effect", summary: "No effect.", runs: 2 });
});

test("errorLine picks the crashtest error, else the last line, cut to 300 chars", () => {
  assert.equal(errorLine("[crashtest] a baseline-1\ncrashtest: tool \"x\" cannot run: not discovered\n"), 'crashtest: tool "x" cannot run: not discovered');
  assert.equal(errorLine("npm warn x\nERR_PNPM_OUTDATED_LOCKFILE  Cannot install\n\n"), "ERR_PNPM_OUTDATED_LOCKFILE  Cannot install");
  assert.equal(errorLine(""), "no error output");
  assert.equal(errorLine("x".repeat(400)).length, 300);
});

test("engineRef requires 40 hex chars and falls back to VERCEL_GIT_COMMIT_SHA", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";
  const other = "fedcba9876543210fedcba9876543210fedcba98";
  assert.equal(engineRef({ CRASHTEST_ENGINE_REF: sha, VERCEL_GIT_COMMIT_SHA: other }), sha);
  assert.equal(engineRef({ VERCEL_GIT_COMMIT_SHA: other }), other);
  assert.throws(() => engineRef({}), /CRASHTEST_ENGINE_REF is not set/);
  assert.throws(() => engineRef({ CRASHTEST_ENGINE_REF: "main" }), /40/);
  assert.throws(() => engineRef({ CRASHTEST_ENGINE_REF: sha.toUpperCase() }), /40/);
});

test("allowedOwners splits, trims and lowercases", () => {
  assert.deepEqual(allowedOwners({ CRASHTEST_ALLOWED_OWNERS: " RuizEmanuel, acme ,,  " }), ["ruizemanuel", "acme"]);
  assert.deepEqual(allowedOwners({ CRASHTEST_ALLOWED_OWNERS: "" }), []);
  assert.deepEqual(allowedOwners({}), []);
});

test("the coverage counts the planned tools, not only the lanes that reported", () => {
  const one = { agent: { stars: 5, evaluated: 1, total: 1 }, tools: [{ tool: "a", stars: 5 }] };
  assert.deepEqual(reportSummary(one, { planned: ["a", "b"] }), { agent: one.agent, belowFour: [], planned: 2, coverage: "1 of 2 planned tools evaluated" });
  assert.equal(reportSummary(one, null).coverage, "1 of 1 planned tool evaluated");
  const mixed = { agent: { stars: 1, evaluated: 2, total: 3 }, tools: [{ tool: "a", stars: 1 }, { tool: "b", stars: 4 }, { tool: "c", stars: null }] };
  assert.deepEqual(reportSummary(mixed, { planned: ["a", "b", "c"] }).belowFour, ["a"]);
  assert.equal(reportSummary({ agent: { stars: null, evaluated: 0, total: 1 }, tools: [{ tool: "a", stars: null }] }, { planned: ["a", "b", "c"] }).coverage, "0 of 3 planned tools evaluated");
  assert.throws(() => reportSummary({ tools: [] }, null), /agent rating/);
});

test("labSetupError tells a clone failure from a Sandbox error", () => {
  const publicOnly = "could not clone o/r into a lab: Crashtest audits public repositories only, and it clones without credentials.";
  const ours = Object.assign(new Error("the lab ct-x has no git clone at $HOME/r"), { name: "LabCloneError" });
  assert.equal(labSetupError("o/r", ours), publicOnly);
  // What Vercel Sandbox answers for a git source it cannot clone (observed for a repository that does not exist).
  const sandbox = Object.assign(new Error("Status code 400 is not ok: git clone failed"), {
    response: { status: 400 },
    json: { error: { code: "bad_request", message: "git clone failed", exitCode: 128 } },
  });
  assert.equal(labSetupError("o/r", sandbox), publicOnly);
  const api = Object.assign(new Error("Unauthorized"), { name: "APIError", response: { status: 401 } });
  assert.equal(labSetupError("o/r", api), "could not set up a lab for o/r: Unauthorized.");
  const long = labSetupError("o/r", new Error("x".repeat(400)));
  assert.doesNotMatch(long, /public repositories/);
  assert.ok(long.length < 360, `${long.length} chars`);
  assert.equal(labSetupError("o/r", "boom"), "could not set up a lab for o/r: boom.");
});

test("failedLanesOf lists planned tools whose lane failed", () => {
  const states = { a: { state: "done" }, b: { state: "failed", error: "x" }, d: { state: "running" }, e: { state: "lost" } };
  assert.deepEqual(failedLanesOf(["a", "b", "c", "d", "e"], states), [
    { tool: "b", error: "x" },
    { tool: "c", error: "the lane never ran" },
    { tool: "d", error: "the lane did not finish" },
    { tool: "e", error: "the lab restarted before the lane finished" },
  ]);
  assert.deepEqual(failedLanesOf(["a"], states), []);
});

test("reportRuns reads the runs the report counted", () => {
  assert.equal(reportRuns({ lab: { cells: 37 } }), 37);
  assert.equal(reportRuns({}), 0);
  assert.equal(reportRuns(null), 0);
});

test("selectTools trims a long plan to the public limit and names the rest", () => {
  const planned = ["t1", "t2", "t3", "t4", "t5", "t6"];
  assert.deepEqual(selectTools(planned, undefined, { max: 4, trim: true }), { tools: ["t1", "t2", "t3", "t4"], leftOut: ["t5", "t6"] });
  assert.deepEqual(selectTools(planned, ["t6", "t2"], { max: 4, trim: true }), { tools: ["t2", "t6"], leftOut: [] });
  assert.throws(() => selectTools(planned, ["t1", "t2", "t3", "t4", "t5"], { max: 4, trim: true }), (err: unknown) => err instanceof LabInputError && /at most 4 tools per audit/.test(err.message));
});

test("selectTools keeps refusing more than 8 for uncapped owners", () => {
  const nine = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];
  assert.throws(() => selectTools(nine, undefined, { max: 8, trim: false }), (err: unknown) => err instanceof LabInputError && /at most 8 tools per audit/.test(err.message));
});
