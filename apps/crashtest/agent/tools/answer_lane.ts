import { defineTool } from "eve/tools";
import { z } from "zod";
import { sameRepository } from "../lib/board.ts";
import { answerTarget } from "../lib/github.ts";

export default defineTool({
  description:
    "For a request `answer <tool> <text>` or `skip <tool>`: pass the person's answer to the lane that asked about " +
    "<tool> in this thread, or skip that lane. Give exactly one of `answer` and `skip`.",
  inputSchema: z.object({
    tool: z.string().describe("The tool named in the request."),
    answer: z.string().min(1).max(500).optional().describe("The person's answer, as they wrote it."),
    skip: z.boolean().optional().describe("true for `skip <tool>`."),
  }),
  async execute({ tool, answer, skip }, ctx) {
    if ((answer === undefined) === (skip !== true)) return { error: "give exactly one of answer and skip" };
    // The open question comes from the bot's own markers, which onComment put in the auth: never from the model.
    const attributes = ctx.session.auth.current?.attributes;
    const target = answerTarget(attributes, tool);
    if ("error" in target) return target;
    const { auditId } = target;
    const { labRepository } = await import("../lib/lab-access.ts");
    const lab = await labRepository(auditId);
    if (!lab.ok) return { error: lab.error };
    if (!sameRepository(lab.repository, attributes?.repository)) return { error: `audit ${auditId} is not an audit of this repository` };
    const { findTask, replyInTask, unblockTask } = await import("../lib/board-client.ts");
    const task = await findTask(auditId, "lane", tool);
    if (task === null) return { error: `audit ${auditId} has no lane task for ${tool}` };
    if (task.state !== "blocked") return { error: `the lane of ${tool} is not waiting for an answer` };
    const skipped = skip === true;
    await replyInTask(task.id, skipped ? "SKIP" : `ANSWER: ${answer}`);
    await unblockTask(task.id);
    // The channel posts the answer comment once, when this call settles; it closes the question in the thread.
    return { kind: "crashtest-answer" as const, auditId, tool, skipped };
  },
});
