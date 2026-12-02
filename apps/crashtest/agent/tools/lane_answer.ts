import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description:
    "After a blocked lane task is unblocked: read the person's answer to its question. Returns `answer`, or " +
    "`skip: true` when the person chose to leave the lane not evaluated.",
  inputSchema: z.object({
    auditId: z.string().describe("The auditId in the lane task's brief."),
    tool: z.string().describe("The tool in the lane task's brief."),
  }),
  async execute({ auditId, tool }) {
    const { findTask, taskReplies } = await import("../lib/board-client.ts");
    const task = await findTask(auditId, "lane", tool);
    if (task === null) return { error: `audit ${auditId} has no lane task for ${tool}` };
    // Only Crashtest's own replies count: answer_lane writes them from the GitHub thread.
    const replies = (await taskReplies(task.id)).filter((reply) => reply.mine);
    const last = replies.findLast((reply) => reply.text.startsWith("ANSWER: ") || reply.text === "SKIP");
    if (last === undefined) return { error: "the lane task has no answer yet" };
    return last.text === "SKIP" ? { skip: true as const } : { answer: last.text.slice("ANSWER: ".length) };
  },
});
