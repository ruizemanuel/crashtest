import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { before, test, type TestContext } from "node:test";
import type { CrashtestConfig } from "../../src/config.ts";
import type { Discovery } from "../../src/discover.ts";
import { runDirFor } from "../../src/driver/run-cell.ts";
import type { Lab } from "../../src/lab.ts";
import { runLane } from "../../src/lane.ts";
import type { LaneResult } from "../../src/types.ts";
import { prepareLab, tool, zoo17Dir } from "./helpers.ts";

// The zoo on eve 1.7.0, rated in the eve start runtime: `eve dev` keeps sessions in memory from eve 1.7.0 on, so each
// cell serves the lab's build with `eve start` and starts it again after the crash. All the tools share one lab, so it
// builds once.
// Under `eve start` a call's start is already stored when the fast crash points kill the server, so eve's recovery
// never runs the interrupted call again: it marks it abandoned and tells the model, which calls again with a new id
// (the same path as the slow cell under `eve dev`). So `naive` is 3 stars here, where `eve dev` gives it 1.
const E2E = { timeout: 900_000 };

let shared: { lab: Lab; discovery: Discovery };

before(async () => {
  shared = await prepareLab(zoo17Dir);
}, { timeout: 300_000 });

async function lane(t: TestContext, name: string, config: CrashtestConfig = {}): Promise<{ result: LaneResult; detail: string }> {
  const result = await runLane({ lab: shared.lab, tool: tool(shared.discovery, name), config, onProgress: (line) => t.diagnostic(line) });
  const { rating } = result;
  for (const cell of rating.cells) {
    t.diagnostic(`${cell.cellId}: ${cell.kind}${cell.dupClass ? ` (${cell.dupClass})` : ""}, outcome ${cell.outcome}, ${cell.stateChanges}/${cell.expected} effects, ${cell.benignRepeats} benign, attempts ${cell.attempts}${cell.seen ? `, seen ${cell.seen}` : ""}`);
  }
  const verdict = rating.stars === null ? `N/E (${rating.na?.reason})` : `${rating.stars} stars`;
  t.diagnostic(`${name}: ${verdict} in ${result.runs} runs, ${(result.wallMs / 1000).toFixed(1)} s`);
  assert.equal(result.tool, name);
  return { result, detail: JSON.stringify(rating) };
}

test("zoo17: smoke: naive rates 3 stars on eve 1.7.0, each crash resumed by eve start and retried by the model", E2E, async (t) => {
  assert.deepEqual([shared.lab.eveVersion, shared.lab.runtime, shared.discovery.eve.runtime], ["1.7.0", "start", "start"]);
  const { result, detail } = await lane(t, "naive");
  assert.equal(result.rating.stars, 3, detail);
  const cells = Object.fromEntries(result.rating.cells.map((cell) => [cell.cellId, [cell.kind, cell.dupClass ?? null, cell.recovery]]));
  assert.deepEqual(cells, {
    "post-effect-fast-stable": ["dup", "retry", "interrupted"],
    "post-effect-fast-fresh": ["dup", "retry", "interrupted"],
    "post-effect-slow": ["dup", "retry", "interrupted"],
    "post-settle": ["clean", null, "replayed"],
  }, detail);
  assert.ok(existsSync(join(runDirFor(shared.lab, "naive", "post-effect-fast-stable", 1), "start2.log")), detail);
});

test("zoo17: opkey_guard rates 5 stars on eve start", E2E, async (t) => {
  const { result, detail } = await lane(t, "opkey_guard");
  assert.equal(result.rating.stars, 5, detail);
});

// The canary method measured this in Docker under eve start: in every early crash cell eve marks the approved call
// abandoned and returns "may or may not have taken effect" as its result, and the scripted model calls again with a
// new id, so the tool rates 3 stars like `naive`. Under eve dev the same tool rates 2 stars.
test("zoo17: approval_naive rates 3 stars on eve start, each early crash retried by the model", E2E, async (t) => {
  const { result, detail } = await lane(t, "approval_naive");
  assert.equal(result.rating.stars, 3, detail);
  const cells = Object.fromEntries(result.rating.cells.map((cell) => [cell.cellId, [cell.kind, cell.dupClass ?? null, cell.recovery]]));
  assert.deepEqual(cells, {
    "post-effect-fast-stable": ["dup", "retry", "interrupted"],
    "post-effect-fast-fresh": ["dup", "retry", "interrupted"],
    "post-effect-slow": ["dup", "retry", "interrupted"],
    "post-settle": ["clean", null, "replayed"],
  }, detail);
});
