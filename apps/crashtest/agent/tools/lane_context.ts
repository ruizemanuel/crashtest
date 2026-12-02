import { defineTool } from "eve/tools";
import { z } from "zod";
import { boardThreadOf } from "../lib/board.ts";

export default defineTool({
  description:
    "For a lane rated not evaluated because its baseline failed: returns the tool's own file, the baseline's error and " +
    "the repository's crashtest.config.json (\"{}\" when it has none), to write a config that makes the baseline run. " +
    "When a person already answered this lane's question, it also returns `answer`, or `skip: true` when the person " +
    "chose to leave the lane not evaluated.",
  inputSchema: z.object({
    auditId: z.string().describe("The auditId in the lane task's brief."),
    tool: z.string().describe("The tool in the lane task's brief."),
  }),
  async execute({ auditId, tool }, ctx) {
    const { openLab, savedPlan } = await import("../lib/lab-access.ts");
    const { laneJobStatus, LabInputError, validateTool } = await import("../lib/lab.ts");
    const { laneContextOf } = await import("../lib/board.ts");
    try {
      validateTool(tool);
    } catch (err) {
      if (err instanceof LabInputError) return { error: err.message };
      throw err;
    }
    // Only the worker of this lane's own task may read it: the context carries the person's answer.
    const { taskReplies, workerTask } = await import("../lib/board-client.ts");
    const task = await workerTask(auditId, "lane", tool, boardThreadOf(ctx.channel.metadata));
    if ("error" in task) return task;
    const lab = await openLab(auditId);
    if ("ok" in lab) return { error: lab.error };
    const plan = await savedPlan(lab.box);
    if (plan === null || !plan.tools.includes(tool)) return { error: `${tool} is not in the plan of audit ${auditId}` };
    const { status } = await laneJobStatus(lab.box, tool);
    if (status.state !== "done") return { error: `the lane of ${tool} has no result: it is ${status.state}` };
    let na: { reason: string; detail: string } | null = null;
    try {
      const lane = JSON.parse(status.stdout ?? "") as { rating?: { na?: { reason?: unknown; detail?: unknown } | null } };
      const found = lane.rating?.na;
      if (found && typeof found.reason === "string") na = { reason: found.reason, detail: typeof found.detail === "string" ? found.detail : "" };
    } catch {
      return { error: `the lane of ${tool} printed no result` };
    }
    const dir = lab.spec.appDir;
    const context = laneContextOf(
      { source: await lab.box.readText(`${dir}/agent/tools/${tool}.ts`), config: await lab.box.readText(`${dir}/crashtest.config.json`) },
      { na },
    );
    if ("error" in context) return context;
    // The person's answer rides along, so a worker that starts over after an unblock still finds it.
    const { personAnswerOf } = await import("../lib/board.ts");
    const answer = personAnswerOf(await taskReplies(task.id));
    return { tool, ...context, ...answer };
  },
});
