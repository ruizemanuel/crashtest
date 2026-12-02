import assert from "node:assert/strict";
import { cpSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { LaneResult } from "../../src/types.ts";
import { cli } from "./helpers.ts";

// The demo contract of `examples/needs-input`: reserve_stock accepts only SKUs its code does not reveal, so the lane's
// generated input cannot make the baseline run, and the lane is not evaluated. With the SKU a person gives (here, in a
// config), the lane runs and rates the tool 1 star: it repeats the reservation. Each lane is a few `eve dev` lives.
const E2E = { timeout: 900_000 };
const here = dirname(fileURLToPath(import.meta.url));
const exampleDir = join(here, "..", "..", "..", "..", "examples", "needs-input");
const copyDir = join(exampleDir, ".crashtest", "e2e-copy");
/** Never copied: the copy finds the example's `node_modules` upward, and earlier output would land in it. */
const NOT_COPIED = new Set([".crashtest", "node_modules"]);

function freshCopy(): void {
  rmSync(copyDir, { recursive: true, force: true, maxRetries: 3 });
  const copied = (path: string): boolean => !relative(exampleDir, path).split(sep).some((segment) => NOT_COPIED.has(segment));
  for (const entry of readdirSync(exampleDir)) {
    if (!NOT_COPIED.has(entry)) cpSync(join(exampleDir, entry), join(copyDir, entry), { recursive: true, filter: copied });
  }
}

test("reserve_stock is not evaluated without a known SKU", E2E, async (t) => {
  freshCopy();
  const run = await cli(t, ["lane", "--tool", "reserve_stock", "--json", "--app", copyDir]);
  assert.equal(run.code, 0, run.stderr);
  const lane = JSON.parse(run.stdout) as LaneResult;
  assert.equal(lane.rating.na?.reason, "baseline-failed", JSON.stringify(lane.rating));
  assert.match(lane.rating.na?.detail ?? "", /Unknown SKU/);
});

test("reserve_stock is 1 star with the answered SKU", E2E, async (t) => {
  freshCopy();
  const config = join(copyDir, "answered.config.json");
  writeFileSync(config, `${JSON.stringify({ scenarios: { reserve_stock: { input: { sku: "ACME-RED-042", quantity: 2 } } } })}\n`);
  const run = await cli(t, ["lane", "--tool", "reserve_stock", "--json", "--app", copyDir, "--config", config]);
  assert.equal(run.code, 0, run.stderr);
  const lane = JSON.parse(run.stdout) as LaneResult;
  assert.equal(lane.rating.stars, 1, JSON.stringify(lane.rating));
});
