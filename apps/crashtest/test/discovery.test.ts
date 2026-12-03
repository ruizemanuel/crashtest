import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const appDir = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The installed eve CLI, run with this Node. */
function eveBin(): string {
  const pkgPath = createRequire(join(appDir, "package.json")).resolve("eve/package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { bin: string | Record<string, string> };
  return join(dirname(pkgPath), typeof pkg.bin === "string" ? pkg.bin : pkg.bin.eve!);
}

function names(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  return list.map((item) => (typeof item === "string" ? item : String((item as { name?: unknown }).name))).sort();
}

test("eve info lists exactly the audit tools and no default tools", { timeout: 180_000 }, () => {
  const result = spawnSync(process.execPath, [eveBin(), "info", "--json"], { cwd: appDir, encoding: "utf8", timeout: 170_000, env: { ...process.env, EVE_TELEMETRY_DISABLED: "1" } });
  const start = result.stdout.indexOf("{");
  assert.ok(start >= 0, `eve info printed no JSON (exit ${result.status}):\n${result.stderr}`);
  const info = JSON.parse(result.stdout.slice(start)) as { status: unknown; tools: unknown; skills: unknown; model: unknown; diagnostics?: unknown };

  assert.equal(info.status, "ready", JSON.stringify(info.diagnostics));
  // Of the board extension, only the admin-only watch tools stay; the task tools appear only while a board session
  // holds a task.
  assert.deepEqual(names(info.tools), ["aggregate_report", "answer_lane", "board__unwatch", "board__watch", "board__watches", "canary_comment", "hand_off_canary", "hand_off_report", "lane_context", "notify_question", "open_fix_pr", "plan_audit", "prepare_fix", "relay_question", "retry_lane", "run_canary", "run_lane", "start_lanes"]);
  const skills = names(info.skills);
  assert.ok(skills.includes("audit-coordinator"), skills.join(", "));
  assert.ok(skills.includes("report-style"), skills.join(", "));
  assert.equal(info.model, "anthropic/claude-haiku-5.5");
});
