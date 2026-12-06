// Live smoke of the lab on Vercel Sandbox: set up a lab for one repo and app, seal it, run `plan`, one lane and the
// report, then stop it, get it again by name and check that it is still sealed. The lab is stopped at the end, also on
// failure, and never deleted: a deleted sandbox drops out of the lab-time cap but still counts toward Vercel's quota.
// It costs Sandbox CPU and no model tokens.
//
//   node --env-file=.env.local scripts/lab-smoke.ts --repository <owner/repo> --ref <sha> --app <dir> --tool <name> --engine-ref <sha>
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  auditIdOf,
  ensureLab,
  jobStatus,
  labName,
  startCrashtestJob,
  validateAppDir,
  validateRef,
  validateRepository,
  validateTool,
  type JobStatus,
  type LabBox,
  type LabSpec,
} from "../agent/lib/lab.ts";
import { vercelLabClient } from "../agent/lib/vercel-lab.ts";

const { values } = parseArgs({
  options: {
    repository: { type: "string" },
    ref: { type: "string" },
    app: { type: "string" },
    tool: { type: "string" },
    "engine-ref": { type: "string" },
  },
});

function required(name: keyof typeof values): string {
  const value = values[name];
  if (value === undefined) throw new Error(`--${name} is required`);
  return value;
}

const repository = validateRepository(required("repository"));
const ref = validateRef(required("ref"));
const appDir = validateAppDir(required("app"));
const tool = validateTool(required("tool"));
const engineRef = required("engine-ref");
if (!/^[0-9a-f]{40}$/.test(engineRef)) throw new Error("--engine-ref must be a full commit SHA");

const auditId = auditIdOf({ sessionId: "lab-smoke", turnId: new Date().toISOString(), repository, ref, appDir });
const spec: LabSpec = { auditId, repository, ref, appDir, engineRef };
const client = vercelLabClient();
const started = Date.now();

function since(t: number): string {
  return `${((Date.now() - t) / 1000).toFixed(1)} s`;
}

async function waitJob(box: LabBox, job: string, everyMs: number, max: number): Promise<JobStatus> {
  for (let i = 0; i < max; i += 1) {
    const status = await jobStatus(box, job);
    if (status.state === "done" || status.state === "failed") return status;
    await sleep(everyMs);
  }
  throw new Error(`the job ${job} did not finish in ${(everyMs * max) / 1000} s`);
}

async function step(job: string, run: () => Promise<void>, box: LabBox): Promise<JobStatus> {
  const t = Date.now();
  await run();
  const status = await waitJob(box, job, 15_000, 60);
  console.log(`${job}: ${status.state} (exit ${status.exitCode}) in ${since(t)}`);
  if (status.state !== "done") throw new Error(`${job} failed:\n${status.stderrTail}`);
  return status;
}

console.log(`lab ${labName(auditId)} for ${repository}@${ref.slice(0, 7)} ${appDir}, engine ${engineRef.slice(0, 7)}`);
try {
  let t = Date.now();
  const box = await ensureLab(client, spec);
  console.log(`create + start setup: ${since(t)}`);
  t = Date.now();
  const setup = await waitJob(box, "setup", 15_000, 40);
  console.log(`setup: ${setup.state} (exit ${setup.exitCode}) in ${since(t)}`);
  if (setup.state !== "done") throw new Error(`setup failed:\n${setup.stderrTail}`);

  const image = await box.run(
    "node --version; for c in ps lsof fuser corepack pnpm git curl; do printf '%s: ' $c; command -v $c || echo missing; done; pwd; head -2 /etc/os-release",
  );
  console.log(`image:\n${image.stdout.trim()}`);

  const plan = await step("plan", () => startCrashtestJob(box, spec, "plan", ["plan", "--json"]), box);
  const tools = (JSON.parse(plan.stdout ?? "{}") as { tools?: { name: string }[] }).tools?.map((entry) => entry.name) ?? [];
  console.log(`plan tools: ${tools.join(", ")}`);

  const reach = await box.run("curl -sS -m 5 -o /dev/null https://registry.npmjs.org/ && echo reachable || echo blocked");
  console.log(`network while sealed: ${reach.stdout.trim()}`);

  const lane = await step(`lane-${tool}`, () => startCrashtestJob(box, spec, `lane-${tool}`, ["lane", "--tool", tool]), box);
  console.log(`lane: ${lane.stdout?.trim()}`);

  const report = await step("report", () => startCrashtestJob(box, spec, "report", ["report"]), box);
  console.log(`report: ${report.stdout?.trim()}`);
  const markdown = await box.readText(`${appDir}/.crashtest/report.md`);
  console.log(`report.md: ${markdown === null ? "missing" : `${markdown.length} chars`}`);

  t = Date.now();
  await box.stop();
  console.log(`stop: ${since(t)}`);
  const { Sandbox } = await import("@vercel/sandbox");
  const again = await Sandbox.get({ name: labName(auditId) });
  console.log(`after stop: status ${again.status}, active CPU ${again.activeCpuUsageMs ?? "?"} ms, total ${again.totalActiveCpuDurationMs ?? "?"} ms`);
  console.log(`network policy after stop: ${JSON.stringify(again.networkPolicy)}`);
  const resumed = await client.find(labName(auditId));
  if (resumed === null) throw new Error("the lab is gone after stop");
  t = Date.now();
  const reachAfter = await resumed.run("curl -sS -m 5 -o /dev/null https://registry.npmjs.org/ && echo reachable || echo blocked");
  console.log(`network after resume: ${reachAfter.stdout.trim()} (resume + command ${since(t)})`);
  const policyAfter = await Sandbox.get({ name: labName(auditId) });
  console.log(`network policy after resume: ${JSON.stringify(policyAfter.networkPolicy)}`);
} finally {
  try {
    const lab = await client.find(labName(auditId));
    if (lab !== null) await lab.stop();
    console.log(`lab stopped; total ${since(started)}`);
  } catch (err) {
    console.log(`could not stop the lab ${labName(auditId)}: ${(err as Error).message}`);
  }
}
