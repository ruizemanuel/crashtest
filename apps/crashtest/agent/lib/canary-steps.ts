// The steps of run_canary. A step runs at least once, so each one is safe to repeat: the canary lab has a
// deterministic name, its jobs start once, and the result is replied once, read back from the thread on a repeat.
// canary.ts reaches lab.ts (node:crypto) and board-client.ts reaches the board, so every module is imported inside the
// steps: the workflow body that imports this file loads none of them.
import type { CanaryResult } from "./canary.ts";
import type { LabBox } from "./lab.ts";

type Failure = { ok: false; error: string };

async function canaryLab(version: string): Promise<LabBox | null> {
  const { canaryLabName } = await import("./canary.ts");
  const { vercelLabClient } = await import("./vercel-lab.ts");
  return vercelLabClient().find(canaryLabName(version));
}

/** Why this session may not run the canary of `version`, or null. */
async function callerError(version: string, auth: unknown, metadata: unknown): Promise<string | null> {
  const { isScheduleAuth } = await import("eve/schedules");
  const { boardThreadOf } = await import("./board.ts");
  const { threadRoot } = await import("./board-client.ts");
  const { canaryCallerError, isCanaryVersion } = await import("./canary.ts");
  const scheduled = isScheduleAuth(auth as Parameters<typeof isScheduleAuth>[0]);
  const boardThread = boardThreadOf(metadata);
  const root = scheduled && boardThread !== null && isCanaryVersion(version) ? await threadRoot(boardThread) : null;
  return canaryCallerError({ scheduled, boardThread, root, version });
}

/**
 * Starts the canary of `version`: the caller check, then the lab. `refused` marks a caller that may not run it, which
 * gets nothing in any thread; any other failure is the canary's own and is reported as a failed result.
 */
export async function beginCanary(version: string, auth: unknown, metadata: unknown): Promise<{ ok: true } | (Failure & { refused: boolean })> {
  "use step";
  const refused = await callerError(version, auth, metadata);
  if (refused !== null) return { ok: false, error: refused, refused: true };
  const { engineRef } = await import("./config.ts");
  const { ensureCanaryLab } = await import("./lab.ts");
  const { vercelLabClient } = await import("./vercel-lab.ts");
  try {
    await ensureCanaryLab(vercelLabClient(), { version, engineRef: engineRef() });
  } catch (err) {
    return { ok: false, error: `could not set up the canary lab: ${(err as Error).message}`, refused: false };
  }
  return { ok: true };
}

export async function canaryJobState(version: string, job: string): Promise<{ state: "absent" | "running" | "done" | "failed"; error?: string } | Failure> {
  "use step";
  const box = await canaryLab(version);
  if (box === null) return { ok: false, error: `the canary lab of eve ${version} is gone` };
  const { jobStatus } = await import("./lab.ts");
  const { errorLine } = await import("./audit.ts");
  const status = await jobStatus(box, job);
  if (status.state === "lost") return { state: "failed", error: `the lab stopped while ${job} ran, so it never finished` };
  return status.state === "failed" ? { state: "failed", error: errorLine(status.stderrTail ?? "") } : { state: status.state };
}

/** Starts both canary lanes, sealing the lab first; returns their job names. */
export async function startCanaryLanes(version: string): Promise<{ ok: true; jobs: string[] } | Failure> {
  "use step";
  const box = await canaryLab(version);
  if (box === null) return { ok: false, error: `the canary lab of eve ${version} is gone` };
  const { CANARY_TOOLS } = await import("./canary.ts");
  const { startCanaryLane } = await import("./lab.ts");
  for (const tool of CANARY_TOOLS) await startCanaryLane(box, tool);
  return { ok: true, jobs: CANARY_TOOLS.map((tool) => `lane-${tool}`) };
}

/** What the lab says of the canary: the zoo's eve version and each lane's state and output, judged by canaryVerdict. */
async function labResult(version: string): Promise<CanaryResult> {
  const { CANARY_TOOLS, canaryVerdict } = await import("./canary.ts");
  const { CANARY_REFERENCE } = await import("./canary-reference.ts");
  const { jobStatus } = await import("./lab.ts");
  const { errorLine } = await import("./audit.ts");
  const box = await canaryLab(version);
  if (box === null) return { version, verdict: "failed", cells: 0, changes: [], error: `the canary lab of eve ${version} is gone` };
  const lanes: { tool: string; state: string; stdout?: string; error?: string }[] = [];
  for (const tool of CANARY_TOOLS) {
    const status = await jobStatus(box, `lane-${tool}`);
    const error = status.state === "lost" ? "the lab stopped while it ran" : errorLine(status.stderrTail ?? "");
    lanes.push({ tool, state: status.state, stdout: status.stdout, error });
  }
  return canaryVerdict({ version, installed: await box.readText(".ct/eve-version"), lanes, reference: CANARY_REFERENCE.tools });
}

/**
 * Ends the canary of `version`: its result (failed with `error` when the run broke before the lanes finished), replied
 * once in the release thread, then the lab stopped. A result this profile already replied is read back instead, so a
 * repeated step never writes twice nor rates anew.
 */
export async function finishCanary(version: string, metadata: unknown, error?: string): Promise<CanaryResult> {
  "use step";
  const { boardThreadOf } = await import("./board.ts");
  const { replyInTask, taskReplies } = await import("./board-client.ts");
  const { canaryReplyText, parseCanaryReply } = await import("./canary.ts");
  const thread = boardThreadOf(metadata);
  const head = `Canary result for eve ${version}:`;
  const earlier = thread === null ? [] : (await taskReplies(thread)).filter((reply) => reply.mine && reply.text.startsWith(head));
  let result = earlier.map((reply) => parseCanaryReply(reply.text)).find((parsed) => parsed !== null && parsed.version === version) ?? null;
  if (result === null) {
    result = error === undefined ? await labResult(version) : { version, verdict: "failed", cells: 0, changes: [], error };
    if (thread !== null && earlier.length === 0) await replyInTask(thread, canaryReplyText(result));
  }
  const box = await canaryLab(version);
  await box?.stop();
  return result;
}
