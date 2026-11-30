// The steps of the audit tools. A step runs at least once, so each one is safe to repeat: the lab has a deterministic
// name, jobs start once, and files are whole-file writes. The modules that use Node APIs and the Sandbox SDK are
// imported inside the steps, so a workflow body that imports this file loads none of them.
import type { LabBox, LabSpec } from "./lab.ts";

export type Failure = { ok: false; error: string };

/** The plan saved in the lab after `plan_audit`, read by the later tools. */
export interface SavedPlan {
  tools: string[];
  planned: string[];
  skipped: { name: string; reason: string }[];
  eve: string;
  /** The full commit SHA of the clone. */
  commit: string;
}

const AUDIT_ID = /^a[0-9a-f]{12}$/;

async function labOf(auditId: string): Promise<{ box: LabBox; spec: LabSpec } | Failure> {
  if (!AUDIT_ID.test(auditId)) return { ok: false, error: `"${auditId}" is not an audit id: use the auditId that plan_audit returned` };
  const { labName } = await import("./lab.ts");
  const { vercelLabClient } = await import("./vercel-lab.ts");
  const box = await vercelLabClient().find(labName(auditId));
  if (box === null) return { ok: false, error: `there is no lab for audit ${auditId}: run plan_audit first` };
  const audit = await box.readText(".ct/audit.json");
  if (audit === null) return { ok: false, error: `the lab of audit ${auditId} has no audit spec: run plan_audit again` };
  return { box, spec: JSON.parse(audit) as LabSpec };
}

async function savedPlan(box: LabBox): Promise<SavedPlan | null> {
  const text = await box.readText(".ct/plan.json");
  return text === null ? null : (JSON.parse(text) as SavedPlan);
}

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
