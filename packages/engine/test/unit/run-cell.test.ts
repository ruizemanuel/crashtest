import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { freePort } from "../../src/driver/ports.ts";
import { SESSION_CREATE_TIMEOUT_MS, answerApproval, readSessionStream, runCell } from "../../src/driver/run-cell.ts";
import type { Lab } from "../../src/lab.ts";

/** A local HTTP server answering with `handler`; closed after the test. Returns its base URL. */
async function serve(t: TestContext, handler: (req: IncomingMessage, body: string, res: ServerResponse) => void): Promise<string> {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => handler(req, body, res));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const signal = (): AbortSignal => AbortSignal.timeout(5000);

test("readSessionStream parses the recorded history", async (t) => {
  const base = await serve(t, (req, _body, res) => {
    assert.equal(req.url, "/eve/v1/session/wrun_A/stream?follow=false");
    res.end(`${JSON.stringify({ facts: [{ type: "turn.settled", data: { outcome: "completed" } }] })}\n`);
  });
  const read = await readSessionStream(base, "wrun_A", signal());
  assert.ok(read.ok);
  assert.equal(read.stream.turnOutcome, "completed");
});

test("readSessionStream reports a gone session (404/410) as terminal, with status and body", async (t) => {
  for (const status of [404, 410]) {
    const base = await serve(t, (_req, _body, res) => {
      res.statusCode = status;
      res.end('{"error":"session_gone"}');
    });
    const read = await readSessionStream(base, "wrun_A", signal());
    assert.ok(!read.ok);
    assert.equal(read.terminal, true);
    assert.match(read.problem, new RegExp(`HTTP ${status}`));
    assert.match(read.problem, /session_gone/);
  }
});

test("readSessionStream reports other failures as retryable", async (t) => {
  const base = await serve(t, (_req, _body, res) => {
    res.statusCode = 503;
    res.end("busy");
  });
  const busy = await readSessionStream(base, "wrun_A", signal());
  assert.ok(!busy.ok);
  assert.equal(busy.terminal, false);
  assert.match(busy.problem, /HTTP 503 busy/);

  const refused = await readSessionStream(`http://127.0.0.1:${await freePort()}`, "wrun_A", signal());
  assert.ok(!refused.ok);
  assert.equal(refused.terminal, false);
  assert.match(refused.problem, /stream read failed: \S/);
});

test("answerApproval sends the approve option and reports a rejected answer with status and body", async (t) => {
  const received: string[] = [];
  const base = await serve(t, (req, body, res) => {
    received.push(`${req.method} ${req.url} ${body}`);
    res.statusCode = body.includes("req_bad") ? 400 : 200;
    res.end(res.statusCode === 200 ? '{"ok":true}' : '{"error":"unknown_option"}');
  });
  assert.deepEqual(await answerApproval(base, "wrun_A", "req_ok", signal()), { ok: true });
  const rejected = await answerApproval(base, "wrun_A", "req_bad", signal());
  assert.ok(!rejected.ok);
  assert.match(rejected.problem, /req_bad/);
  assert.match(rejected.problem, /HTTP 400 \{"error":"unknown_option"\}/);
  assert.deepEqual(received[0], `POST /eve/v1/session/wrun_A ${JSON.stringify({ answers: [{ interactionId: "req_ok", optionId: "approve" }] })}`);
});

/**
 * A stand-in for `eve dev` and `eve start`: prints the ready line of the command in its argv and serves health, session
 * create, a stream and answers.
 * Mode "stream-gone": the stream answers 410. Mode "approval-rejected": the stream shows an open approval
 * that never settles and every answer gets a 400. Mode "record-env": as "stream-gone", after writing the
 * CT_EFFECTS_IGNORE and CT_SESSION_AUTH it was started with (null when unset) to stub-env.json in the run directory, its
 * arguments, CT_LAB_TOKEN and VERCEL to stub-start.json, and the lab token header of each request (null when absent) to
 * stub-headers.jsonl. Mode "exit-early": prints boom and exits with code 3 before it is ready.
 */
const STUB_EVE = `const http = require("node:http");
const fs = require("node:fs");
const mode = fs.readFileSync("stub-mode", "utf8").trim();
if (mode === "record-env") fs.writeFileSync(require("node:path").join(process.env.CT_RUN_DIR, "stub-env.json"), JSON.stringify({ ignore: process.env.CT_EFFECTS_IGNORE ?? null, sessionAuth: process.env.CT_SESSION_AUTH ?? null }));
if (mode === "record-env") fs.writeFileSync(require("node:path").join(process.env.CT_RUN_DIR, "stub-start.json"), JSON.stringify({ argv: process.argv.slice(2), token: process.env.CT_LAB_TOKEN ?? null, vercel: process.env.VERCEL ?? null }));
if (mode === "exit-early") { console.log("boom"); process.exit(3); }
const start = process.argv.includes("start");
const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
const server = http.createServer((req, res) => {
  const path = new URL(req.url, "http://stub").pathname;
  if (mode === "record-env") fs.appendFileSync(require("node:path").join(process.env.CT_RUN_DIR, "stub-headers.jsonl"), JSON.stringify(req.headers["x-crashtest-lab-token"] ?? null) + "\\n");
  if (path === "/eve/v1/health") return res.end('{"ok":true}');
  if (req.method === "POST" && path === "/eve/v1/session") return res.end('{"ok":true,"sessionId":"wrun_stub"}');
  if (path === "/eve/v1/session/wrun_stub/stream") {
    if (mode !== "approval-rejected") { res.statusCode = 410; return res.end('{"error":"session_gone"}'); }
    return res.end(JSON.stringify({ facts: [{ type: "interaction.opened", data: { interactionId: "req_1" } }] }) + "\\n");
  }
  if (req.method === "POST" && path === "/eve/v1/session/wrun_stub") { res.statusCode = 400; return res.end('{"error":"unknown_option"}'); }
  res.statusCode = 404;
  res.end();
});
server.listen(port, "127.0.0.1", () => console.log((start ? "[START] server listening at" : "[DEV] ready at") + " http://127.0.0.1:" + port + "/"));
`;

function stubLab(t: TestContext, mode: string, runtime: Lab["runtime"] = "dev"): Lab {
  const root = mkdtempSync(join(tmpdir(), "ct-run-cell-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const outDir = join(root, "app", ".crashtest");
  const labDir = join(outDir, "lab");
  mkdirSync(labDir, { recursive: true });
  writeFileSync(join(labDir, "stub-mode"), mode);
  const eveBin = join(root, "eve-stub.cjs");
  writeFileSync(eveBin, STUB_EVE);
  return { appDir: join(root, "app"), outDir, labDir, eveBin, eveVersion: "0.0.0-stub", runtime };
}

function stubCell(lab: Lab, timeoutMs: number): Parameters<typeof runCell>[0] {
  return {
    lab,
    tool: { name: "naive", file: "agent/tools/naive.ts", inputSchema: null },
    cell: { id: "baseline-1", point: "none", idMode: "stable", latencyMs: 0, holdMs: 0 },
    attempt: 1,
    input: {},
    freeTextFields: [],
    config: {},
    timeoutMs,
  };
}

test("runCell ends on a gone stream with the HTTP status and body instead of waiting for the deadline", async (t) => {
  const summary = await runCell(stubCell(stubLab(t, "stream-gone"), 60_000));
  t.diagnostic(`${summary.turnOutcome}: ${summary.error}`);
  assert.equal(summary.turnOutcome, "stream-failed");
  assert.match(summary.error ?? "", /HTTP 410 \{"error":"session_gone"\}/);
  assert.ok(summary.wallMs < 30_000, `ended early (${summary.wallMs} ms)`);
});

test("runCell hands effects.ignore to the preloaded server as CT_EFFECTS_IGNORE", async (t) => {
  const seen = async (config: Parameters<typeof runCell>[0]["config"]): Promise<unknown> => {
    const summary = await runCell({ ...stubCell(stubLab(t, "record-env"), 60_000), config });
    assert.equal(summary.turnOutcome, "stream-failed", summary.error);
    return JSON.parse(readFileSync(join(summary.runDir, "stub-env.json"), "utf8"));
  };
  assert.deepEqual(await seen({ effects: { ignore: ["https://api.vercel.com/v1/connect/*", ".next/*"] } }), {
    ignore: JSON.stringify(["https://api.vercel.com/v1/connect/*", ".next/*"]),
    sessionAuth: null,
  });
  // Always set, so a CT_EFFECTS_IGNORE that the config's `env` names cannot stand in for the ignore list.
  assert.deepEqual(await seen({ env: { CT_EFFECTS_IGNORE: JSON.stringify(["*"]) } }), { ignore: "[]", sessionAuth: null });
});

test("runCell gives the lab session the tool's configured identity", async (t) => {
  const sessionAuth = async (config: Parameters<typeof runCell>[0]["config"], baseEnv?: NodeJS.ProcessEnv): Promise<unknown> => {
    const summary = await runCell({ ...stubCell(stubLab(t, "record-env"), 60_000), config, ...(baseEnv ? { baseEnv } : {}) });
    assert.equal(summary.turnOutcome, "stream-failed", summary.error);
    const recorded = (JSON.parse(readFileSync(join(summary.runDir, "stub-env.json"), "utf8")) as { sessionAuth: string | null }).sessionAuth;
    return recorded === null ? null : JSON.parse(recorded);
  };
  const slack = { authenticator: "slack-webhook", principalId: "U1", principalType: "user", attributes: { team_id: "T1" } };
  const github = { authenticator: "github", principalId: "app", principalType: "service" };
  // The tool's own identity wins over the top-level one; one configured without attributes gets the empty map eve requires.
  assert.deepEqual(await sessionAuth({ auth: slack, scenarios: { naive: { auth: github } } }), { attributes: {}, ...github });
  assert.deepEqual(await sessionAuth({ auth: slack, scenarios: { other: { auth: github } } }), slack);
  assert.equal(await sessionAuth({}), null);
  // Neither the config's `env` nor the caller's environment can stand in for the configured identity, or add one.
  const forged = JSON.stringify(github);
  assert.deepEqual(await sessionAuth({ auth: slack, env: { CT_SESSION_AUTH: forged } }), slack);
  assert.equal(await sessionAuth({ env: { CT_SESSION_AUTH: forged } }), null);
  assert.equal(await sessionAuth({}, { ...process.env, CT_SESSION_AUTH: forged }), null);
});

test("runCell reports the last rejected approval answer when the turn does not settle", async (t) => {
  const summary = await runCell(stubCell(stubLab(t, "approval-rejected"), 4000));
  t.diagnostic(`${summary.turnOutcome}: ${summary.error}`);
  assert.equal(summary.turnOutcome, "timeout");
  assert.equal(summary.approvals, 0);
  assert.match(summary.error ?? "", /did not settle within 4 s/);
  assert.match(summary.error ?? "", /req_1.*HTTP 400 \{"error":"unknown_option"\}/);
});

/** What the stub recorded of how it was started and what each request carried, in mode "record-env". */
function recorded(runDir: string): { argv: string[]; token: string | null; vercel: string | null; headers: (string | null)[] } {
  const started = JSON.parse(readFileSync(join(runDir, "stub-start.json"), "utf8")) as { argv: string[]; token: string | null; vercel: string | null };
  const headers = readFileSync(join(runDir, "stub-headers.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as string | null);
  return { ...started, headers };
}

test("runCell under eve start sends the cell's lab token on every request and keeps it out of the summary", async (t) => {
  const summary = await runCell({
    ...stubCell(stubLab(t, "record-env", "start"), 60_000),
    config: { env: { CT_LAB_TOKEN: "forged" } },
    baseEnv: { ...process.env, VERCEL: "1" },
  });
  assert.equal(summary.turnOutcome, "stream-failed", summary.error);
  const seen = recorded(summary.runDir);
  assert.deepEqual(seen.argv, ["start", "--host", "127.0.0.1", "--port", String(summary.port), "--no-schedules"]);
  assert.match(seen.token ?? "", /^[0-9a-f]{64}$/);
  assert.notEqual(seen.token, "forged");
  assert.equal(seen.vercel, null);
  assert.ok(seen.headers.length >= 3, `requests seen: ${seen.headers.length}`);
  assert.ok(seen.headers.every((header) => header === seen.token), JSON.stringify(seen.headers));
  assert.ok(!readFileSync(join(summary.runDir, "summary.json"), "utf8").includes(seen.token!));
  assert.ok(existsSync(join(summary.runDir, "start1.log")));
  // The scripted model re-issues a call whose own result says it may or may not have taken effect (eve start only).
  assert.equal(JSON.parse(readFileSync(join(summary.runDir, "script.json"), "utf8")).retryUncertainResult, true);
});

test("runCell under eve dev sends no token, passes no configured token and keeps the environment as before", async (t) => {
  const summary = await runCell({ ...stubCell(stubLab(t, "record-env", "dev"), 60_000), config: { env: { CT_LAB_TOKEN: "forged" } }, baseEnv: { ...process.env, VERCEL: "1" } });
  assert.equal(summary.turnOutcome, "stream-failed", summary.error);
  const seen = recorded(summary.runDir);
  assert.equal(seen.argv[0], "dev");
  assert.deepEqual([seen.token, seen.vercel], [null, "1"]);
  assert.ok(seen.headers.length >= 3 && seen.headers.every((header) => header === null), JSON.stringify(seen.headers));
  assert.ok(existsSync(join(summary.runDir, "dev1.log")));
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(summary.runDir, "script.json"), "utf8"))), ["tool", "input", "idMode", "freeTextFields"]);
});

test("runCell under eve start names eve start and its log when the server exits before it is ready", async (t) => {
  const summary = await runCell(stubCell(stubLab(t, "exit-early", "start"), 30_000));
  assert.equal(summary.turnOutcome, "startup-failed");
  assert.match(summary.error ?? "", /eve start exited \(code 3, signal null\) before it was ready/);
  assert.match(summary.error ?? "", /start1\.log/);
  assert.match(summary.error ?? "", /boom/);
});

test("creating a session waits 30 s, longer than the other requests", () => {
  // A cold dev server compiles the agent on its first request; 10 s was not always enough.
  assert.equal(SESSION_CREATE_TIMEOUT_MS, 30_000);
});
