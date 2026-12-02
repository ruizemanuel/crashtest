import { defineTool } from "eve/tools";
import { z } from "zod";
import { sameRepository } from "../lib/board.ts";

export default defineTool({
  description:
    "When a message says a lane is blocked on a question: fetch the question so it is posted in this thread as its " +
    "own comment, with how to answer. Call it once per message.",
  inputSchema: z.object({
    auditId: z.string().describe("The auditId the message names."),
    tool: z.string().describe("The tool the message names."),
  }),
  async execute({ auditId, tool }, ctx) {
    const { LabInputError, validateTool } = await import("../lib/lab.ts");
    try {
      validateTool(tool);
    } catch (err) {
      if (err instanceof LabInputError) return { error: err.message };
      throw err;
    }
    const { labRepository } = await import("../lib/lab-access.ts");
    const lab = await labRepository(auditId);
    if (!lab.ok) return { error: lab.error };
    if (!sameRepository(lab.repository, ctx.session.auth.current?.attributes?.repository)) return { error: `audit ${auditId} is not an audit of this repository` };
    const { findTask } = await import("../lib/board-client.ts");
    const task = await findTask(auditId, "lane", tool);
    if (task === null) return { error: `audit ${auditId} has no lane task for ${tool}` };
    if (task.state !== "blocked" || task.blockedReason === null) return { error: `the lane of ${tool} is not waiting for an answer` };
    // The channel posts the question (sanitized, with its marker) once, when this call settles.
    return { kind: "crashtest-question" as const, auditId, tool, question: task.blockedReason };
  },
});
