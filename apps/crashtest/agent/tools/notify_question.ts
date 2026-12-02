import { defineTool } from "eve/tools";
import { z } from "zod";
import github from "../channels/github.ts";
import { boardThreadOf, handOffAuth, handOffKey, parseBrief, questionHandOffMessage, sameRepository, toTarget } from "../lib/board.ts";

export default defineTool({
  description:
    "After block_task on a lane task: tell the audit's GitHub thread that the lane waits for an answer, so the " +
    "question is posted there. Call it once. Safe to repeat: the thread gets one hand-off per lane.",
  inputSchema: z.object({
    auditId: z.string().describe("The auditId in the lane task's brief."),
    tool: z.string().describe("The tool in the lane task's brief."),
  }),
  async execute({ auditId, tool }, ctx) {
    const { workerTask } = await import("../lib/board-client.ts");
    const task = await workerTask(auditId, "lane", tool, boardThreadOf(ctx.channel.metadata));
    if ("error" in task) return task;
    if (task.state !== "blocked") return { error: "the lane task is not blocked: call block_task with the question first" };
    const brief = parseBrief(task.text);
    if (brief === null || brief.kind !== "lane" || brief.auditId !== auditId || brief.tool !== tool) return { error: "the lane task's brief is unreadable" };
    const { labRepository } = await import("../lib/lab-access.ts");
    const lab = await labRepository(auditId);
    if (!lab.ok) return { error: lab.error };
    const { owner, repo, number } = brief.github;
    if (!sameRepository(lab.repository, `${owner}/${repo}`)) return { error: `the lane task of audit ${auditId} names another repository` };
    await ctx.to(github, toTarget(brief.github)).send(questionHandOffMessage(auditId, tool), {
      auth: handOffAuth(brief.github, auditId),
      idempotencyKey: handOffKey("question", auditId, tool),
    });
    return { notified: `${owner}/${repo}#${number}` };
  },
});
