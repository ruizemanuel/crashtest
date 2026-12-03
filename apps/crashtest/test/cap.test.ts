import assert from "node:assert/strict";
import { test } from "node:test";
import { capDecision, capMessage, capSettings, checkCap, type CapSettings } from "../agent/lib/cap.ts";
import type { LabUsage } from "../agent/lib/vercel-lab.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = 40 * DAY;

const SETTINGS: CapSettings = capSettings({ CRASHTEST_UNCAPPED_OWNERS: "ruizemanuel" });

function lab(name: string, minutes: number, o: { owner?: string | null; repo?: string | null; ago?: number } = {}): LabUsage {
  return { name, createdAt: NOW - (o.ago ?? HOUR), cpuMs: minutes * MIN, owner: o.owner ?? null, repo: o.repo ?? null };
}

const decide = (repository: string, labs: LabUsage[], requestedTools = 0, settings = SETTINGS) => capDecision({ repository, requestedTools, labs, now: NOW, settings });

test("capSettings reads the variables, with defaults for missing or invalid values", () => {
  assert.deepEqual(capSettings({}), { uncapped: [], publicCpuMin: 120, totalCpuMin: 240, repoAuditsPerDay: 2, publicMaxTools: 4 });
  assert.deepEqual(
    capSettings({ CRASHTEST_PUBLIC_CPU_MIN: "-1", CRASHTEST_REPO_AUDITS_PER_DAY: "x", CRASHTEST_TOTAL_CPU_MIN: "1.5", CRASHTEST_UNCAPPED_OWNERS: " RuizEmanuel , acme " }),
    { uncapped: ["ruizemanuel", "acme"], publicCpuMin: 120, totalCpuMin: 240, repoAuditsPerDay: 2, publicMaxTools: 4 },
  );
  assert.deepEqual(capSettings({ CRASHTEST_PUBLIC_CPU_MIN: "0", CRASHTEST_PUBLIC_MAX_TOOLS: "3" }).publicCpuMin, 0);
  assert.deepEqual(capSettings({ CRASHTEST_PUBLIC_MAX_TOOLS: "3" }).publicMaxTools, 3);
});

test("an uncapped owner passes with 8 tools whatever the usage", () => {
  const labs = [lab("ct-a1", 999, { owner: "acme", repo: "agent" }), lab("cn-eve-1-7-0", 999)];
  assert.deepEqual(decide("ruizemanuel/crashtest", labs, 8), { ok: true, uncapped: true, maxTools: 8 });
});

test("uncapped owners and repository counts ignore case", () => {
  assert.deepEqual(decide("RuizEmanuel/x", []), { ok: true, uncapped: true, maxTools: 8 });
  const labs = [lab("ct-a1", 1, { owner: "acme", repo: "agent" }), lab("ct-a2", 1, { owner: "acme", repo: "agent" })];
  const refused = decide("ACME/Agent", labs);
  assert.equal(refused.ok, false);
  assert.equal(!refused.ok && refused.limit, "repo-daily");
});

test("public audits ask for at most 4 tools", () => {
  const five = decide("acme/agent", [], 5);
  assert.equal(!five.ok && five.limit, "tools");
  assert.deepEqual(decide("acme/agent", [], 0), { ok: true, uncapped: false, maxTools: 4 });
  assert.deepEqual(decide("acme/agent", [], 4), { ok: true, uncapped: false, maxTools: 4 });
});

test("the public budget counts only public labs of the last 30 days", () => {
  const ignored = [
    lab("ct-old", 500, { owner: "someone", repo: "x", ago: 31 * DAY }),
    lab("ct-untagged", 20),
    lab("ct-mine", 20, { owner: "ruizemanuel", repo: "crashtest" }),
    lab("cn-eve-1-7-0", 20),
  ];
  const under = decide("acme/agent", [...ignored, lab("ct-p1", 119, { owner: "someone", repo: "x" })]);
  assert.equal(under.ok, true);
  const full = decide("acme/agent", [...ignored, lab("ct-p1", 120, { owner: "someone", repo: "x" })]);
  assert.equal(!full.ok && full.limit, "public-cpu");
});

test("the total budget counts every lab of the last 30 days", () => {
  const labs = [lab("ct-untagged", 100), lab("ct-mine", 80, { owner: "ruizemanuel", repo: "crashtest" }), lab("cn-eve-1-7-0", 60)];
  const full = decide("acme/agent", labs);
  assert.equal(!full.ok && full.limit, "total-cpu");
  assert.equal(decide("acme/agent", labs.slice(0, 2)).ok, true);
});

test("the repository limit counts only the last 24 hours", () => {
  const labs = [lab("ct-a1", 1, { owner: "acme", repo: "agent", ago: 25 * HOUR }), lab("ct-a2", 1, { owner: "acme", repo: "agent" })];
  assert.equal(decide("acme/agent", labs).ok, true);
});

test("checkCap passes an audit whose lab already exists without measuring", async () => {
  let calls = 0;
  const decision = await checkCap({
    repository: "acme/agent",
    appDir: ".",
    requestedTools: 0,
    labExists: true,
    now: NOW,
    settings: SETTINGS,
    usage: async () => {
      calls += 1;
      return [];
    },
  });
  assert.equal(decision.ok, true);
  assert.equal(calls, 0);
});

test("checkCap fails closed for public audits when the listing throws", async () => {
  let calls = 0;
  const usage = async (): Promise<LabUsage[]> => {
    calls += 1;
    throw new Error("listing down");
  };
  const base = { appDir: "examples/acme-support", requestedTools: 0, labExists: false, now: NOW, settings: SETTINGS, usage };
  const refused = await checkCap({ ...base, repository: "acme/agent" });
  assert.equal(!refused.ok && refused.limit, "unmeasured");
  assert.match(!refused.ok ? refused.message : "", /npx eve-crashtest run --app examples\/acme-support/);
  assert.equal(calls, 1);
  const mine = await checkCap({ ...base, repository: "ruizemanuel/crashtest" });
  assert.deepEqual(mine, { ok: true, uncapped: true, maxTools: 8 });
  assert.equal(calls, 1);
});

test("checkCap fills the app dir into the refusal", async () => {
  const usage = async () => [lab("ct-p1", 200, { owner: "someone", repo: "x" })];
  const refused = await checkCap({ repository: "acme/agent", appDir: "apps/bot", requestedTools: 0, labExists: false, now: NOW, settings: SETTINGS, usage });
  assert.match(!refused.ok ? refused.message : "", /--app apps\/bot$/);
});

test("capMessage names a way to run locally and no account figures", () => {
  const o = { appDir: "examples/acme-support", settings: SETTINGS };
  for (const limit of ["public-cpu", "total-cpu", "repo-daily", "unmeasured"] as const) {
    assert.match(capMessage(limit, o), /npx eve-crashtest run --app examples\/acme-support/, limit);
  }
  assert.equal(capMessage("public-cpu", o), capMessage("total-cpu", o));
  for (const limit of ["public-cpu", "total-cpu", "repo-daily", "unmeasured", "tools"] as const) {
    assert.doesNotMatch(capMessage(limit, o), /\d+\s*min/i, limit);
  }
  assert.match(capMessage("tools", o), /at most 4 tools/);
  assert.match(capMessage("repo-daily", o), /already had 2 Crashtest audits/);
});
