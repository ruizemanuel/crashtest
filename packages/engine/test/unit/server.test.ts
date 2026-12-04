import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { clearRunState, LAB_TOKEN_HEADER, LAB_TOKEN_VAR, newLabToken, serverSpec } from "../../src/driver/server.ts";
import * as labAuth from "../../templates/lab-auth.ts";

test("serverSpec keeps eve dev exactly as before", () => {
  assert.deepEqual(serverSpec({ eveBin: "/e/eve.js", runtime: "dev" }, 4100, 1), {
    args: ["/e/eve.js", "dev", "--no-ui", "--no-default-extensions", "--port", "4100"],
    label: "eve dev",
    log: "dev1.log",
    ready: /^\[DEV\] ready at /m,
  });
  const second = serverSpec({ eveBin: "/e/eve.js", runtime: "dev" }, 4100, 2);
  assert.deepEqual(second.args, ["/e/eve.js", "dev", "--no-ui", "--no-default-extensions", "--port", "4100", "--resume"]);
  assert.deepEqual([second.label, second.log], ["eve dev --resume", "dev2.log"]);
});

test("serverSpec runs eve start on loopback without schedules, the same command after the crash", () => {
  const first = serverSpec({ eveBin: "/e/eve.js", runtime: "start" }, 4100, 1);
  assert.deepEqual(first.args, ["/e/eve.js", "start", "--host", "127.0.0.1", "--port", "4100", "--no-schedules"]);
  assert.deepEqual([first.label, first.log], ["eve start", "start1.log"]);
  assert.ok(first.ready.test("➜ Listening on: http://127.0.0.1:4100/\n[START] server listening at http://127.0.0.1:4100/\n"));
  assert.ok(!first.ready.test("[DEV] ready at http://127.0.0.1:4100/"));
  const second = serverSpec({ eveBin: "/e/eve.js", runtime: "start" }, 4100, 2);
  assert.deepEqual([second.args, second.label, second.log], [first.args, "eve start", "start2.log"]);
});

function labWithState(t: TestContext): string {
  const labDir = mkdtempSync(join(tmpdir(), "ct-server-"));
  t.after(() => rmSync(labDir, { recursive: true, force: true }));
  for (const rel of [".eve/.workflow-data/world.db", ".eve/compile/x", ".output/server/index.mjs"]) {
    const file = join(labDir, ...rel.split("/"));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, rel);
  }
  return labDir;
}

test("clearRunState wipes .eve under eve dev, and only .eve/.workflow-data under eve start", (t) => {
  const dev = labWithState(t);
  clearRunState({ labDir: dev, runtime: "dev" });
  assert.deepEqual([existsSync(join(dev, ".eve")), existsSync(join(dev, ".output", "server", "index.mjs"))], [false, true]);

  const start = labWithState(t);
  clearRunState({ labDir: start, runtime: "start" });
  assert.equal(existsSync(join(start, ".eve", ".workflow-data")), false);
  assert.equal(existsSync(join(start, ".eve", "compile", "x")), true);
  assert.equal(existsSync(join(start, ".output", "server", "index.mjs")), true);
});

test("the token names match the lab channel's", () => {
  assert.equal(LAB_TOKEN_VAR, labAuth.LAB_TOKEN_VAR);
  assert.equal(LAB_TOKEN_HEADER, labAuth.LAB_TOKEN_HEADER);
  assert.match(newLabToken(), /^[0-9a-f]{64}$/);
  assert.notEqual(newLabToken(), newLabToken());
});
