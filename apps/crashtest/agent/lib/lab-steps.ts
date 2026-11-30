// The steps of the audit tools. A step runs at least once, so each one is safe to repeat: the lab has a deterministic
// name, jobs start once, and files are whole-file writes. The modules that use Node APIs and the Sandbox SDK are
// imported inside the steps, so a workflow body that imports this file loads none of them.
import type { Failure, SavedPlan } from "./lab-access.ts";
import type { FixResult } from "./fix.ts";
import type { LabBox, LabSpec } from "./lab.ts";

async function labOf(auditId: string): Promise<{ box: LabBox; spec: LabSpec } | Failure> {
  const { openLab } = await import("./lab-access.ts");
  return openLab(auditId);
}

async function savedPlan(box: LabBox): Promise<SavedPlan | null> {
  const access = await import("./lab-access.ts");
  return access.savedPlan(box);
}

/** At most this many tools per fix request. */
const MAX_FIX_TOOLS = 3;

export async function beginAudit(o: {
  sessionId: string;
  turnId: string;
  attributes: Record<string, unknown>;
  input: { repository?: string; ref?: string; appDir?: string };
}): Promise<{ ok: true; auditId: string } | Failure> {
  "use step";
  const { auditTarget } = await import("./audit.ts");
  const { engineRef } = await import("./config.ts");
  const { auditIdOf, ensureLab } = await import("./lab.ts");
  const { vercelLabClient } = await import("./vercel-lab.ts");
  let spec: LabSpec;
  try {
    const target = auditTarget(o.input, { attributes: o.attributes });
    const auditId = auditIdOf({ sessionId: o.sessionId, turnId: o.turnId, ...target });
    spec = { auditId, ...target, engineRef: engineRef() };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
  try {
    await ensureLab(vercelLabClient(), spec);
  } catch (err) {
    return { ok: false, error: `could not set up a lab with a clone of ${spec.repository}: ${(err as Error).message}. Crashtest audits public repositories only.` };
  }
  return { ok: true, auditId: spec.auditId };
}

/** A job's state; a failed job carries the line of its stderr that says why. */
export async function jobState(auditId: string, job: string): Promise<{ state: "absent" | "running" | "done" | "failed"; error?: string } | Failure> {
  "use step";
  const lab = await labOf(auditId);
  if ("ok" in lab) return lab;
  const { jobStatus } = await import("./lab.ts");
  const { errorLine } = await import("./audit.ts");
  const status = await jobStatus(lab.box, job);
  if (status.state === "lost") return { state: "failed", error: `the lab stopped while ${job} ran, so it never finished; ask for the audit again` };
  return status.state === "failed" ? { state: "failed", error: errorLine(status.stderrTail ?? "") } : { state: status.state };
}

export async function startPlanJob(auditId: string): Promise<{ ok: true } | Failure> {
  "use step";
  const lab = await labOf(auditId);
  if ("ok" in lab) return lab;
  const { startCrashtestJob } = await import("./lab.ts");
  await startCrashtestJob(lab.box, lab.spec, "plan", ["plan", "--json"]);
  return { ok: true };
}

export async function finishPlan(
  auditId: string,
  requested: string[] | undefined,
): Promise<
  | { ok: true; auditId: string; repository: string; commit: string; appDir: string; eve: string; tools: string[]; skipped: { name: string; reason: string }[]; estimatedMinutes: number }
  | Failure
> {
  "use step";
  const lab = await labOf(auditId);
  if ("ok" in lab) return lab;
  const { jobStatus } = await import("./lab.ts");
  const { selectTools } = await import("./audit.ts");
  const status = await jobStatus(lab.box, "plan");
  const plan = JSON.parse(status.stdout ?? "") as { eve: { version: string }; tools: { name: string }[]; skipped: { name: string; reason: string }[] };
  const planned = plan.tools.map((tool) => tool.name);
  let tools: string[];
  try {
    tools = selectTools(planned, requested);
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
  const commit = ((await lab.box.readText(".ct/commit")) ?? "").trim();
  const saved: SavedPlan = { tools, planned, skipped: plan.skipped, eve: plan.eve.version, commit };
  await lab.box.writeText(".ct/plan.json", `${JSON.stringify(saved, null, 2)}\n`);
  return {
    ok: true,
    auditId,
    repository: lab.spec.repository,
    commit: commit.slice(0, 7),
    appDir: lab.spec.appDir,
    eve: plan.eve.version,
    tools,
    skipped: plan.skipped,
    // One lane is six cells of about 15 s each, before confirmation runs.
    estimatedMinutes: Math.max(1, Math.ceil((tools.length * 6 * 15) / 60)),
  };
}

export async function startLaneJob(auditId: string, tool: string): Promise<{ ok: true } | Failure> {
  "use step";
  const lab = await labOf(auditId);
  if ("ok" in lab) return lab;
  const { LabInputError, startCrashtestJob, validateTool } = await import("./lab.ts");
  try {
    validateTool(tool);
  } catch (err) {
    if (err instanceof LabInputError) return { ok: false, error: err.message };
    throw err;
  }
  const plan = await savedPlan(lab.box);
  if (plan === null) return { ok: false, error: `audit ${auditId} has no plan yet: run plan_audit first` };
  if (!plan.tools.includes(tool)) return { ok: false, error: `${tool} is not in this audit's plan; the planned tools are ${plan.tools.join(", ")}` };
  await startCrashtestJob(lab.box, lab.spec, `lane-${tool}`, ["lane", "--tool", tool, "--json"]);
  return { ok: true };
}

export async function laneResult(auditId: string, tool: string): Promise<{ ok: true; tool: string; stars: number | null; na: string | null; summary: string; runs: number } | Failure> {
  "use step";
  const lab = await labOf(auditId);
  if ("ok" in lab) return lab;
  const { jobStatus } = await import("./lab.ts");
  const { laneSummary } = await import("./audit.ts");
  const status = await jobStatus(lab.box, `lane-${tool}`);
  return { ok: true, ...laneSummary(JSON.parse(status.stdout ?? "")) };
}

export async function startReportJob(auditId: string): Promise<{ ok: true } | Failure> {
  "use step";
  const lab = await labOf(auditId);
  if ("ok" in lab) return lab;
  const { startCrashtestJob } = await import("./lab.ts");
  await startCrashtestJob(lab.box, lab.spec, "report", ["report"]);
  return { ok: true };
}

export async function readReport(auditId: string): Promise<
  { ok: true; auditId: string; markdown: string; agent: { stars: number | null; evaluated: number; total: number }; belowFour: string[] } | Failure
> {
  "use step";
  const lab = await labOf(auditId);
  if ("ok" in lab) return lab;
  const dir = `${lab.spec.appDir}/.crashtest`;
  const markdown = await lab.box.readText(`${dir}/report.md`);
  const json = await lab.box.readText(`${dir}/report.json`);
  if (markdown === null || json === null) return { ok: false, error: `the report of audit ${auditId} is missing` };
  const report = JSON.parse(json) as { agent: { stars: number | null; evaluated: number; total: number }; tools: { tool: string; stars: number | null }[] };
  const belowFour = report.tools.filter((tool) => tool.stars !== null && tool.stars < 4).map((tool) => tool.tool);
  return { ok: true, auditId, markdown, agent: report.agent, belowFour };
}

/** Stops the lab's compute; its files stay for a fix. */
export async function stopLab(auditId: string): Promise<void> {
  "use step";
  const lab = await labOf(auditId);
  if ("ok" in lab) return;
  await lab.box.stop();
}

/** The tools a fix request may cover: 1 to 3 planned tools rated below 4 stars, and the fixer's message about them. */
export async function fixTargets(auditId: string, tools: string[]): Promise<{ ok: true; tools: string[]; message: string } | Failure> {
  "use step";
  const lab = await labOf(auditId);
  if ("ok" in lab) return lab;
  if (tools.length === 0 || tools.length > MAX_FIX_TOOLS) return { ok: false, error: "a fix request covers 1 to 3 tools" };
  const json = await lab.box.readText(`${lab.spec.appDir}/.crashtest/report.json`);
  if (json === null) return { ok: false, error: `audit ${auditId} has no report yet: run aggregate_report first` };
  const report = JSON.parse(json) as { tools: { tool: string; stars: number | null; summary: string; recommendation: string; identity: string[] }[] };
  const picked: string[] = [];
  const lines: string[] = [];
  for (const tool of [...new Set(tools)]) {
    const rating = report.tools.find((entry) => entry.tool === tool);
    if (rating === undefined) return { ok: false, error: `${tool} is not in the report of audit ${auditId}` };
    if (rating.stars === null || rating.stars >= 4) return { ok: false, error: `${tool} is rated ${rating.stars ?? "not evaluated"}; only tools below 4 stars get a fix` };
    picked.push(tool);
    lines.push(`- ${tool} (${rating.stars} of 5 stars): ${rating.summary} Recommendation: ${rating.recommendation} Default identity: ${rating.identity.join(", ") || "none"}.`);
  }
  const message = [
    `Audit ${auditId}. Choose the business identity fields of each tool below, which repeat an external effect after a crash.`,
    `Read each tool's source with read_source (auditId ${auditId}, path agent/tools/<tool>.ts, and the files it imports).`,
    "",
    ...lines,
  ].join("\n");
  return { ok: true, tools: picked, message };
}

/** Starts the engine's fix for one tool, with the identity fields the fixer chose, and applies the chosen patch. */
export async function startFixJob(auditId: string, tool: string, identity: string[]): Promise<{ ok: true } | Failure> {
  "use step";
  const lab = await labOf(auditId);
  if ("ok" in lab) return lab;
  const { LabInputError, startCrashtestJob, validateTool } = await import("./lab.ts");
  const { identityFields } = await import("./fix.ts");
  try {
    validateTool(tool);
    identityFields(identity);
  } catch (err) {
    if (err instanceof LabInputError) return { ok: false, error: err.message };
    throw err;
  }
  // The report was made at this commit on a clean clone, so the first fix reuses its ratings instead of a new lane.
  const args = ["fix", "--tool", tool, "--identity", identity.join(","), "--apply", "--report", `${lab.spec.appDir}/.crashtest/report.json`];
  await startCrashtestJob(lab.box, lab.spec, `fix-${tool}`, args);
  return { ok: true };
}

/** Reads each tool's fix result and the files the applied patches changed, and saves them to `.ct/fix.json`. */
export async function collectFix(auditId: string, tools: string[]): Promise<{ ok: true; auditId: string; results: FixResult[]; files: string[] } | Failure> {
  "use step";
  const lab = await labOf(auditId);
  if ("ok" in lab) return lab;
  const { jobStatus, shellQuote } = await import("./lab.ts");
  const { fixNotes, fixResultOf, patchFilesOf } = await import("./fix.ts");
  const fixDir = `${lab.spec.appDir}/.crashtest/fix`;
  const results: FixResult[] = [];
  const notes: string[] = [];
  for (const tool of tools) {
    const json = await lab.box.readText(`${fixDir}/${tool}.json`);
    if (json === null) return { ok: false, error: `the fix of ${tool} wrote no result` };
    results.push(fixResultOf(JSON.parse(json), tool));
    notes.push(...fixNotes((await jobStatus(lab.box, `fix-${tool}`)).stdout ?? ""));
  }
  // The PR commits only what the engine's applied patches wrote (every fix of this audit so far, since an earlier
  // fix's helper file may be what a later patch imports), and only where git sees a change.
  const outcomes: unknown[] = [];
  const names = await lab.box.run(`ls -1 ${shellQuote(fixDir)}`);
  for (const name of names.stdout.split("\n").map((line) => line.trim()).filter((line) => line.endsWith(".json"))) {
    const json = await lab.box.readText(`${fixDir}/${name}`);
    if (json !== null) outcomes.push(JSON.parse(json));
  }
  const dir = shellQuote(lab.spec.appDir);
  const listed = await lab.box.run(`git diff --name-only -- ${dir} && git ls-files --others --exclude-standard -- ${dir}`);
  if (listed.exitCode !== 0) return { ok: false, error: `could not list the changed files: ${listed.stderr.trim().slice(0, 300)}` };
  const files = patchFilesOf(lab.spec.appDir, outcomes, listed.stdout.split("\n").map((line) => line.trim()));
  await lab.box.writeText(".ct/fix.json", `${JSON.stringify({ results, files, notes }, null, 2)}\n`);
  return { ok: true, auditId, results, files };
}
