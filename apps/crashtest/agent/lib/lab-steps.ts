// The steps of the audit tools. A step runs at least once, so each one is safe to repeat: the lab has a deterministic
// name, jobs start once, and files are whole-file writes. The modules that use Node APIs and the Sandbox SDK are
// imported inside the steps, so a workflow body that imports this file loads none of them.
import type { Failure, SavedPlan } from "./lab-access.ts";
import type { FixPatch, FixResult } from "./fix.ts";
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

/**
 * Starts an audit: its spec, the cap check (before any lab exists; an audit whose lab exists is not measured again),
 * then its lab. `maxTools` is what the audit may run: 8, or the public limit.
 */
export async function beginAudit(o: {
  sessionId: string;
  turnId: string;
  attributes: Record<string, unknown>;
  input: { repository?: string; ref?: string; appDir?: string };
  requestedTools: number;
}): Promise<{ ok: true; auditId: string; maxTools: number } | Failure> {
  "use step";
  const { auditTarget, labSetupError } = await import("./audit.ts");
  const { capSettings, checkCap } = await import("./cap.ts");
  const { engineRef } = await import("./config.ts");
  const { auditIdOf, ensureLab, labName } = await import("./lab.ts");
  const { labUsage, vercelLabClient } = await import("./vercel-lab.ts");
  let spec: LabSpec;
  try {
    const target = auditTarget(o.input, { attributes: o.attributes });
    const auditId = auditIdOf({ sessionId: o.sessionId, turnId: o.turnId, ...target });
    spec = { auditId, ...target, engineRef: engineRef() };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
  const client = vercelLabClient();
  let maxTools: number;
  try {
    const cap = await checkCap({
      repository: spec.repository,
      appDir: spec.appDir,
      requestedTools: o.requestedTools,
      labExists: (await client.find(labName(spec.auditId))) !== null,
      now: Date.now(),
      settings: capSettings(process.env),
      usage: (since) => labUsage(since),
    });
    if (!cap.ok) return { ok: false, error: cap.message };
    maxTools = cap.maxTools;
    await ensureLab(client, spec);
  } catch (err) {
    return { ok: false, error: labSetupError(spec.repository, err) };
  }
  return { ok: true, auditId: spec.auditId, maxTools };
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
  auth: { authenticator?: string; attributes?: Record<string, unknown> } | undefined,
  maxTools: number,
): Promise<
  | {
      ok: true;
      auditId: string;
      repository: string;
      commit: string;
      appDir: string;
      eve: string;
      tools: string[];
      leftOut: string[];
      skipped: { name: string; reason: string }[];
      estimatedMinutes: number;
      lanes: "board" | "serial";
    }
  | Failure
> {
  "use step";
  const lab = await labOf(auditId);
  if ("ok" in lab) return lab;
  const { jobStatus } = await import("./lab.ts");
  const { MAX_TOOLS, selectTools } = await import("./audit.ts");
  const { lanesMode } = await import("./board.ts");
  const status = await jobStatus(lab.box, "plan");
  const plan = JSON.parse(status.stdout ?? "") as { eve: { version: string }; tools: { name: string }[]; skipped: { name: string; reason: string }[] };
  const planned = plan.tools.map((tool) => tool.name);
  const { resolveTools } = await import("./github.ts");
  const named = resolveTools("audit", requested, auth?.attributes ?? {}, planned);
  let tools: string[];
  let leftOut: string[];
  try {
    ({ tools, leftOut } = selectTools(planned, named, { max: maxTools, trim: maxTools < MAX_TOOLS }));
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
  const commit = ((await lab.box.readText(".ct/commit")) ?? "").trim();
  const saved: SavedPlan = { tools, planned, skipped: plan.skipped, eve: plan.eve.version, commit, leftOut };
  await lab.box.writeText(".ct/plan.json", `${JSON.stringify(saved, null, 2)}\n`);
  return {
    ok: true,
    auditId,
    repository: lab.spec.repository,
    commit: commit.slice(0, 7),
    appDir: lab.spec.appDir,
    eve: plan.eve.version,
    tools,
    leftOut,
    skipped: plan.skipped,
    // One lane is six cells of about 15 s each, before confirmation runs.
    estimatedMinutes: Math.max(1, Math.ceil((tools.length * 6 * 15) / 60)),
    // The code decides the mode, never the model: board only with CRASHTEST_LANES=board in a GitHub thread.
    lanes: lanesMode(process.env, auth),
  };
}

export async function startLaneJob(auditId: string, tool: string): Promise<{ ok: true } | Failure> {
  "use step";
  const lab = await labOf(auditId);
  if ("ok" in lab) return lab;
  const { LabInputError, laneSlots, startCrashtestJob, validateTool } = await import("./lab.ts");
  try {
    validateTool(tool);
  } catch (err) {
    if (err instanceof LabInputError) return { ok: false, error: err.message };
    throw err;
  }
  const plan = await savedPlan(lab.box);
  if (plan === null) return { ok: false, error: `audit ${auditId} has no plan yet: run plan_audit first` };
  if (!plan.tools.includes(tool)) return { ok: false, error: `${tool} is not in this audit's plan; the planned tools are ${plan.tools.join(", ")}` };
  await startCrashtestJob(lab.box, lab.spec, `lane-${tool}`, ["lane", "--tool", tool, "--json"], { slots: laneSlots() });
  return { ok: true };
}

/**
 * Starts a retry of a tool's lane with the worker's config, which may change only what makes the baseline run. Only
 * the worker of the lane's own task may start one: a lane has two retries. The caller passes its channel's metadata
 * as it is: board.ts loads lab.ts, which uses Node APIs, so only a step may import it.
 */
export async function startRetryJob(auditId: string, tool: string, config: string, channelMetadata: unknown): Promise<{ ok: true; job: string; attempt: 1 | 2 } | Failure> {
  "use step";
  const { boardThreadOf } = await import("./board.ts");
  const { workerTask } = await import("./board-client.ts");
  const task = await workerTask(auditId, "lane", tool, boardThreadOf(channelMetadata));
  if ("error" in task) return { ok: false, error: task.error };
  const lab = await labOf(auditId);
  if ("ok" in lab) return lab;
  const { laneSlots, startRetryLane } = await import("./lab.ts");
  const { retryConfigError } = await import("./board.ts");
  const plan = await savedPlan(lab.box);
  if (plan === null) return { ok: false, error: `audit ${auditId} has no plan yet: run plan_audit first` };
  if (!plan.tools.includes(tool)) return { ok: false, error: `${tool} is not in this audit's plan` };
  let retry: unknown = null;
  try {
    retry = JSON.parse(config);
  } catch {
    // startRetryLane answers text that is not JSON.
  }
  if (retry !== null) {
    let repo: unknown = {};
    try {
      repo = JSON.parse((await lab.box.readText(`${lab.spec.appDir}/crashtest.config.json`)) ?? "{}");
    } catch {
      repo = {};
    }
    const refused = retryConfigError(repo, retry);
    if (refused !== null) return { ok: false, error: refused };
  }
  const started = await startRetryLane(lab.box, lab.spec, tool, config, laneSlots());
  if ("error" in started) return { ok: false, error: started.error };
  return { ok: true, ...started };
}

/** The result of a tool's latest finished lane job: the lane, or a retry that ran. */
export async function laneResult(auditId: string, tool: string): Promise<{ ok: true; tool: string; stars: number | null; na: string | null; summary: string; runs: number } | Failure> {
  "use step";
  const lab = await labOf(auditId);
  if ("ok" in lab) return lab;
  const { laneJobStatus } = await import("./lab.ts");
  const { laneSummary } = await import("./audit.ts");
  const { status } = await laneJobStatus(lab.box, tool);
  if (status.state !== "done") return { ok: false, error: `the lane of ${tool} has no result: it is ${status.state}` };
  return { ok: true, ...laneSummary(JSON.parse(status.stdout ?? "")) };
}

/**
 * Why the report of a board audit, asked for in a person's GitHub turn, cannot be built yet; null when it can. The
 * report job runs once per audit and stops the lab, so building it before every lane is done would freeze it without
 * the late lanes. The report hand-off's own turn, and every serial audit, never wait here.
 */
export async function boardReportError(auditId: string, auth: { authenticator?: string; attributes?: Record<string, unknown> } | undefined): Promise<string | null> {
  "use step";
  const { isAuditId, lanesMode, reportTaskError } = await import("./board.ts");
  if (lanesMode(process.env, auth) !== "board" || !isAuditId(auditId)) return null;
  const { findTask } = await import("./board-client.ts");
  return reportTaskError(auditId, await findTask(auditId, "report"));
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
  | {
      ok: true;
      auditId: string;
      markdown: string;
      agent: { stars: number | null; evaluated: number; total: number };
      belowFour: string[];
      planned: number;
      coverage: string;
      runs: number;
      failedLanes: { tool: string; error: string }[];
      eve: string;
      commit: string;
      leftOut: string[];
    }
  | Failure
> {
  "use step";
  const lab = await labOf(auditId);
  if ("ok" in lab) return lab;
  const { errorLine, failedLanesOf, reportRuns, reportSummary } = await import("./audit.ts");
  const { laneJobStatus } = await import("./lab.ts");
  const dir = `${lab.spec.appDir}/.crashtest`;
  const markdown = await lab.box.readText(`${dir}/report.md`);
  const json = await lab.box.readText(`${dir}/report.json`);
  if (markdown === null || json === null) return { ok: false, error: `the report of audit ${auditId} is missing` };
  const plan = await savedPlan(lab.box);
  const report = JSON.parse(json) as unknown;
  const tools = plan?.tools ?? [];
  const states: Record<string, { state: string; error?: string }> = {};
  for (const tool of tools) {
    const { status } = await laneJobStatus(lab.box, tool);
    states[tool] = status.state === "failed" ? { state: "failed", error: errorLine(status.stderrTail ?? "") } : { state: status.state };
  }
  // The board's report hand-off reaches the coordinator in a later turn, so the lab conditions come with the report.
  return {
    ok: true,
    auditId,
    markdown,
    ...reportSummary(report, plan),
    runs: reportRuns(report),
    failedLanes: failedLanesOf(tools, states),
    eve: plan?.eve ?? "",
    commit: (plan?.commit ?? "").slice(0, 7),
    leftOut: plan?.leftOut ?? [],
  };
}

/** Stops the lab's compute; its files stay for a fix. */
export async function stopLab(auditId: string): Promise<void> {
  "use step";
  const lab = await labOf(auditId);
  if ("ok" in lab) return;
  await lab.box.stop();
}

/**
 * The tools a fix request may cover (1 to 3 planned tools rated below 4 stars), the ones among them whose identity the
 * fixer chooses (those whose identity the repository's crashtest.config.json does not declare), and the fixer's
 * message about those.
 */
/**
 * The tools of a fix request; with none named, the report's tools below 4 stars (at most 3). On GitHub the comment's
 * names win over `requested` when each is in the report (resolveTools).
 */
export async function fixTargets(auditId: string, requested: string[] | undefined, attributes: Record<string, unknown> = {}): Promise<{ ok: true; tools: string[]; fixerTools: string[]; message: string } | Failure> {
  "use step";
  const lab = await labOf(auditId);
  if ("ok" in lab) return lab;
  const json = await lab.box.readText(`${lab.spec.appDir}/.crashtest/report.json`);
  if (json === null) return { ok: false, error: `audit ${auditId} has no report yet: run aggregate_report first` };
  const report = JSON.parse(json) as { tools: { tool: string; stars: number | null; summary: string; recommendation: string; identity: string[]; identitySource?: string }[] };
  const { defaultFixTools, fixerTools } = await import("./fix.ts");
  const { resolveTools } = await import("./github.ts");
  const named = resolveTools("fix", requested, attributes, report.tools.map((entry) => entry.tool));
  if (named !== undefined && named.length > MAX_FIX_TOOLS) return { ok: false, error: "a fix request covers 1 to 3 tools" };
  const tools = named === undefined || named.length === 0 ? defaultFixTools(report) : named;
  if (tools.length === 0) return { ok: false, error: `the report of audit ${auditId} has no tool below 4 stars: there is nothing to fix` };
  const picked: string[] = [];
  const lines = new Map<string, string>();
  for (const tool of [...new Set(tools)]) {
    const rating = report.tools.find((entry) => entry.tool === tool);
    if (rating === undefined) return { ok: false, error: `${tool} is not in the report of audit ${auditId}` };
    if (rating.stars === null || rating.stars >= 4) return { ok: false, error: `${tool} is rated ${rating.stars ?? "not evaluated"}; only tools below 4 stars get a fix` };
    picked.push(tool);
    lines.set(tool, `- ${tool} (${rating.stars} of 5 stars): ${rating.summary} Recommendation: ${rating.recommendation} Default identity: ${rating.identity.join(", ") || "none"}.`);
  }
  const asked = fixerTools(report, picked);
  const message = [
    `Audit ${auditId}. Choose the business identity fields of each tool below, which repeat an external effect after a crash.`,
    `Read each tool's source with read_source (auditId ${auditId}, path agent/tools/<tool>.ts, and the files it imports).`,
    "",
    ...asked.map((tool) => lines.get(tool)!),
  ].join("\n");
  return { ok: true, tools: picked, fixerTools: asked, message };
}

/**
 * Starts the engine's fix for one tool and applies the chosen patch: with the identity fields the fixer chose, or with
 * none (`null`), so that the engine takes the identity the repository's crashtest.config.json declares.
 */
export async function startFixJob(auditId: string, tool: string, identity: string[] | null): Promise<{ ok: true } | Failure> {
  "use step";
  const lab = await labOf(auditId);
  if ("ok" in lab) return lab;
  const { LabInputError, startCrashtestJob, validateTool } = await import("./lab.ts");
  const { identityFields } = await import("./fix.ts");
  try {
    validateTool(tool);
    if (identity !== null) identityFields(identity);
  } catch (err) {
    if (err instanceof LabInputError) return { ok: false, error: err.message };
    throw err;
  }
  // The report was made at this commit on a clean clone, so the first fix reuses its ratings instead of a new lane.
  const identityArgs = identity === null ? [] : ["--identity", identity.join(",")];
  const args = ["fix", "--tool", tool, ...identityArgs, "--apply", "--report", `${lab.spec.appDir}/.crashtest/report.json`];
  await startCrashtestJob(lab.box, lab.spec, `fix-${tool}`, args);
  return { ok: true };
}

/**
 * Reads each tool's fix result (with its identity), its tool file's diff and the engine's notes, and the files the
 * applied patches changed, and saves them to `.ct/fix.json`.
 */
export async function collectFix(
  auditId: string,
  tools: string[],
): Promise<{ ok: true; auditId: string; results: FixResult[]; files: string[]; patches: FixPatch[]; notes: string[] } | Failure> {
  "use step";
  const lab = await labOf(auditId);
  if ("ok" in lab) return lab;
  const { jobStatus, shellQuote } = await import("./lab.ts");
  const { fixNotes, fixPatchOf, fixResultOf, patchFilesOf } = await import("./fix.ts");
  const fixDir = `${lab.spec.appDir}/.crashtest/fix`;
  const results: FixResult[] = [];
  const patches: FixPatch[] = [];
  const allNotes: string[] = [];
  for (const tool of tools) {
    const json = await lab.box.readText(`${fixDir}/${tool}.json`);
    if (json === null) return { ok: false, error: `the fix of ${tool} wrote no result` };
    const outcome: unknown = JSON.parse(json);
    const result = fixResultOf(outcome, tool);
    results.push(result);
    if (result.strategy !== null) {
      // The approval shows the tool file's diff, so a patched tool without one is not offered.
      const patch = fixPatchOf(outcome, result, await lab.box.readText(`${fixDir}/${tool}.patch`));
      if (patch === null) return { ok: false, error: `the fix of ${tool} wrote no patch of its tool file` };
      patches.push(patch);
    }
    allNotes.push(...fixNotes((await jobStatus(lab.box, `fix-${tool}`)).stdout ?? ""));
  }
  // Every tool's fix prints the same store and production lines; the approval lists each note once.
  const notes = [...new Set(allNotes)];
  // The PR commits only what the engine's patches for these tools wrote, plus any file a fix of this audit created
  // (an earlier fix's helper may be what these patches import), and only where git sees a change. A tool file an
  // earlier request patched stays out: the approval shows only these tools' diffs.
  const outcomes: unknown[] = [];
  const names = await lab.box.run(`ls -1 ${shellQuote(fixDir)}`);
  for (const name of names.stdout.split("\n").map((line) => line.trim()).filter((line) => line.endsWith(".json"))) {
    const json = await lab.box.readText(`${fixDir}/${name}`);
    if (json !== null) outcomes.push(JSON.parse(json));
  }
  const dir = shellQuote(lab.spec.appDir);
  const listed = await lab.box.run(`git diff --name-only -- ${dir} && git ls-files --others --exclude-standard -- ${dir}`);
  if (listed.exitCode !== 0) return { ok: false, error: `could not list the changed files: ${listed.stderr.trim().slice(0, 300)}` };
  const files = patchFilesOf(lab.spec.appDir, outcomes, listed.stdout.split("\n").map((line) => line.trim()), tools);
  await lab.box.writeText(".ct/fix.json", `${JSON.stringify({ results, files, notes, patches }, null, 2)}\n`);
  return { ok: true, auditId, results, files, patches, notes };
}
