import { defineTool } from "eve/tools";
import { z } from "zod";
import github from "../channels/github.ts";
import { boardThreadOf, handOffAuth, handOffKey, parseBrief, reportHandOffMessage, sameRepository, toTarget } from "../lib/board.ts";

export default defineTool({
  description:
    "For the board's report task of an audit: hand the report back to the audit's GitHub thread, where the coordinator " +
    "aggregates and posts it. Call it once, with the auditId of the report task's brief. Safe to repeat: the thread " +
    "gets one hand-off.",
  inputSchema: z.object({
    auditId: z.string().describe("The auditId in the report task's brief."),
  }),
  async execute({ auditId }, ctx) {
    // Only the report task's worker hands off: an early hand-off would use up the audit's one hand-off.
    const { workerTask } = await import("../lib/board-client.ts");
    const task = await workerTask(auditId, "report", undefined, boardThreadOf(ctx.channel.metadata));
    if ("error" in task) return task;
    const brief = parseBrief(task.text);
    if (brief === null || brief.kind !== "report" || brief.auditId !== auditId) return { error: "the report task's brief is unreadable" };
    const { labRepository } = await import("../lib/lab-access.ts");
    const lab = await labRepository(auditId);
    if (!lab.ok) return { error: lab.error };
    const { owner, repo, number } = brief.github;
    if (!sameRepository(lab.repository, `${owner}/${repo}`)) return { error: `the report task of audit ${auditId} names another repository` };
    // The key depends only on the audit, so a resumed session (with a new call id) sends nothing new.
    await ctx.to(github, toTarget(brief.github)).send(reportHandOffMessage(auditId), {
      auth: handOffAuth(brief.github, auditId),
      idempotencyKey: handOffKey("report", auditId),
    });
    return { handedTo: `${owner}/${repo}#${number}` };
  },
});
