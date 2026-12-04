import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { BUILD_TIMEOUT_MS, buildLab, buildRunDir } from "../../src/build.ts";
import type { Lab } from "../../src/lab.ts";

/**
 * A stand-in for `eve build`: reads `build-mode` from its cwd, writes its environment to `build-env.json` there and
 * prints `built`. Mode "ok" then writes `.output/server/index.mjs`; "fail" prints boom to stderr and exits with code 2;
 * "hang" sleeps 10 s.
 */
const STUB_EVE_BUILD = `const fs = require("node:fs");
const mode = fs.readFileSync("build-mode", "utf8").trim();
fs.writeFileSync("build-env.json", JSON.stringify(process.env));
console.log("built");
if (mode === "ok") { fs.mkdirSync(".output/server", { recursive: true }); fs.writeFileSync(".output/server/index.mjs", ""); }
if (mode === "fail") { console.error("boom"); process.exit(2); }
if (mode === "hang") setTimeout(() => {}, 10_000);
`;

function stubLab(t: TestContext, mode: string, labName = "lab"): Lab {
  const root = mkdtempSync(join(tmpdir(), "ct-build-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const outDir = join(root, "app", ".crashtest");
  const labDir = join(outDir, labName);
  mkdirSync(labDir, { recursive: true });
  writeFileSync(join(labDir, "build-mode"), mode);
  const eveBin = join(root, "eve-build.cjs");
  writeFileSync(eveBin, STUB_EVE_BUILD);
  return { appDir: join(root, "app"), outDir, labDir, eveBin, eveVersion: "1.7.0", runtime: "start" };
}

test("buildLab runs eve build in the lab without the preload, telemetry off and no VERCEL, and keeps its log", (t) => {
  const lab = stubLab(t, "ok");
  const baseEnv = { ...process.env, CT_RUN_DIR: "/somewhere", VERCEL: "1", NODE_OPTIONS: "--max-old-space-size=4096" };
  const lines: string[] = [];
  const built = buildLab(lab, { env: { APP_FLAG: "1" } }, { baseEnv, onProgress: (line) => lines.push(line) });
  assert.equal(built.ok, true, built.ok ? "" : built.detail);
  assert.ok(existsSync(join(lab.labDir, ".output", "server", "index.mjs")));
  assert.match(readFileSync(join(buildRunDir(lab), "build.log"), "utf8"), /built/);
  const env = JSON.parse(readFileSync(join(lab.labDir, "build-env.json"), "utf8")) as Record<string, string | undefined>;
  assert.equal(env.NODE_OPTIONS, "--max-old-space-size=4096");
  assert.equal(env.EVE_TELEMETRY_DISABLED, "1");
  assert.equal(env.VERCEL, undefined);
  assert.equal(env.CT_RUN_DIR, undefined);
  assert.equal(env.APP_FLAG, "1");
  assert.ok(lines.some((line) => line.startsWith(`[crashtest] eve build in ${lab.labDir}: `)), lines.join("\n"));
});

test("buildLab reports a failed build with its exit code and the end of its log", (t) => {
  const built = buildLab(stubLab(t, "fail"), {});
  assert.equal(built.ok, false);
  if (built.ok) return;
  assert.match(built.detail, /eve build exited with code 2/);
  assert.match(built.detail, /boom/);
  assert.match(built.detail, /build\.log/);
});

test("buildLab gives up on a build that does not finish in time", (t) => {
  assert.equal(BUILD_TIMEOUT_MS, 300_000);
  const built = buildLab(stubLab(t, "hang"), {}, { timeoutMs: 1000 });
  assert.equal(built.ok, false);
  if (built.ok) return;
  assert.match(built.detail, /eve build did not finish within 1 s/);
});

test("buildRunDir keeps each lab's build apart", (t) => {
  const lab = stubLab(t, "ok");
  assert.equal(buildRunDir(lab), join(lab.outDir, "runs", "_build"));
  const lane = stubLab(t, "ok", "lab-lane-naive");
  assert.equal(buildRunDir(lane), join(lane.outDir, "runs", "_build-lab-lane-naive"));
});
