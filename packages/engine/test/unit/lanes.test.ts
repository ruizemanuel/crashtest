import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { EngineError } from "../../src/errors.ts";
import { rateTool } from "../../src/rate.ts";
import { laneFilePath, readLaneFiles, writeLaneFile } from "../../src/report/lanes.ts";
import type { EveFacts, LaneResult } from "../../src/types.ts";

const EVE: EveFacts = { version: "1.5.0", capabilities: { replayNever: false } };

function tempApp(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "ct-lanes-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function lane(tool: string, runs = 6): LaneResult {
  return { tool, rating: rateTool({ tool, approval: false, cells: [], identity: [], identitySource: "default" }), runs, wallMs: 1000 * runs };
}

test("writeLaneFile then readLaneFiles round-trips two lanes sorted by tool", (t) => {
  const app = tempApp(t);
  writeLaneFile(app, EVE, lane("zeta", 10));
  writeLaneFile(app, EVE, lane("alpha"));

  assert.equal(laneFilePath(app, "zeta"), join(app, ".crashtest", "lanes", "zeta.json"));
  const saved = JSON.parse(readFileSync(laneFilePath(app, "zeta"), "utf8")) as Record<string, unknown>;
  assert.deepEqual(Object.keys(saved), ["schemaVersion", "eve", "lane"]);
  assert.equal(saved.schemaVersion, 1);

  const read = readLaneFiles(app);
  assert.deepEqual(read.eve, EVE);
  assert.deepEqual(read.lanes.map((l) => l.tool), ["alpha", "zeta"]);
  assert.deepEqual(read.lanes[1], lane("zeta", 10));
});

test("readLaneFiles with no lanes directory is an EngineError naming the path", (t) => {
  const app = tempApp(t);
  assert.throws(
    () => readLaneFiles(app),
    (err: unknown) => err instanceof EngineError && err.message === `no saved lanes in ${join(app, ".crashtest", "lanes")}: run crashtest lane first`,
  );
});

test("saved lanes of two runtimes are refused, and a lane saved before runtimes counts as eve dev", (t) => {
  const app = tempApp(t);
  writeLaneFile(app, EVE, lane("alpha"));
  writeLaneFile(app, { ...EVE, runtime: "dev" }, lane("beta"));
  assert.deepEqual(readLaneFiles(app).lanes.map((saved) => saved.tool), ["alpha", "beta"]);
  writeLaneFile(app, { ...EVE, runtime: "start" }, lane("gamma"));
  assert.throws(
    () => readLaneFiles(app),
    (err: unknown) => err instanceof EngineError && /ran on different eve runtimes: dev, start; run the lanes again/.test(err.message),
  );
});

test("lane files with different eve versions are an EngineError naming both", (t) => {
  const app = tempApp(t);
  writeLaneFile(app, EVE, lane("alpha"));
  writeLaneFile(app, { version: "1.2.0", capabilities: { replayNever: false } }, lane("beta"));
  assert.throws(
    () => readLaneFiles(app),
    (err: unknown) => err instanceof EngineError && /1\.5\.0/.test(err.message) && /1\.2\.0/.test(err.message),
  );
});
