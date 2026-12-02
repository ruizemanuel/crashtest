// The only module that calls the Vercel Board, always as the `crashtest` profile (the one the board extension uses,
// so the claiming watch takes these tasks as its own). Tasks are found only among those this profile made: anyone who
// can post in the channel can make a task with the same labels.
import { board, createTasksInChunks, type TaskBatches, type TaskInBatch } from "@vercel/board";
import { batchId, isAuditId, laneChannel, workerTaskError } from "./board.ts";

const team = () => board().as("crashtest");

/**
 * Writes an audit's task plan, idempotently: the same auditId makes nothing new. Vercel's board holds 100 items in
 * one write (6 lanes and their report), so a longer plan goes in parts, each lane before the report that needs it.
 */
export async function createLaneTasks(auditId: string, plan: TaskInBatch[], batches: TaskBatches = team()): Promise<{ lanes: number }> {
  await createTasksInChunks(batches, laneChannel(auditId), plan, { id: batchId(auditId) });
  return { lanes: plan.filter((task) => task.labels?.role === "lane").length };
}

export type FoundTask = { id: string; state: string; text: string; blockedReason: string | null };

/** The lane task of `tool`, or the report task, of an audit; only tasks this profile made count. */
export async function findTask(auditId: string, role: "lane" | "report", tool?: string): Promise<FoundTask | null> {
  const me = await team().me();
  const label: Record<string, string> = tool === undefined ? { role } : { role, tool };
  const page = await team().tasks.list({ channel: laneChannel(auditId), state: "all", label });
  for (const { message } of page.tasks) {
    const task = message.task;
    if (task === undefined || task.by !== me.actor) continue;
    return { id: message.id, state: task.state, text: message.text, blockedReason: task.blocked?.reason ?? null };
  }
  return null;
}

/**
 * The lane task of `tool`, or the report task, of an audit, when the calling session is that task's board worker;
 * otherwise why not. A session outside the board never reaches the board here.
 */
export async function workerTask(auditId: string, role: "lane" | "report", tool: string | undefined, boardThread: string | null): Promise<FoundTask | { error: string }> {
  const what = role === "lane" ? `the lane task of ${tool} in audit ${auditId}` : `the report task of audit ${auditId}`;
  const task = boardThread !== null && isAuditId(auditId) ? await findTask(auditId, role, tool) : null;
  const refused = workerTaskError(boardThread, task, what);
  return refused === null ? task! : { error: refused };
}

export async function replyInTask(id: string, text: string): Promise<void> {
  await team().reply(id, text);
}

/** The profile made the task, so it owns it and may unblock it. */
export async function unblockTask(id: string): Promise<void> {
  await team().tasks.unblock(id);
}

/** A task thread's replies, oldest first; `mine` marks the ones this profile wrote. */
export async function taskReplies(id: string): Promise<{ text: string; mine: boolean }[]> {
  const me = await team().me();
  const thread = await team().thread(id);
  return thread.replies.filter((reply) => !reply.deleted).map((reply) => ({ text: reply.text, mine: reply.by.actor === me.actor }));
}
