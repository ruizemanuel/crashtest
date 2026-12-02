import { defineDynamic, defineTool } from "eve/tools";
import { z } from "zod";
import { blockSettlement, heldBoardTask } from "../lib/board.ts";

// Replaces the board extension's block_task with the same settlement, offered only while the session holds a task,
// and refused once a person answered the task's question: a worker woken again after the answer must settle the lane,
// never ask twice.
export default defineDynamic((ctx) =>
  heldBoardTask(ctx.channel.metadata) === null
    ? null
    : defineTool({
        description:
          "Hold the board task you hold for a person, with the one question they must answer. Blocking ends your " +
          "claim; once a person answers and the task is unblocked, you are woken on it again. Refused when a person " +
          "already answered this task's question.",
        inputSchema: z.object({
          reason: z.string().min(1).max(1000).describe("The question, in one line."),
          kind: z
            .string()
            .regex(/^[a-z0-9][a-z0-9_.-]{0,63}$/u)
            .optional()
            .describe("What the hold is for, such as `needs_input`."),
        }),
        async execute({ reason, kind }, toolCtx) {
          const held = heldBoardTask(toolCtx.channel.metadata);
          if (held === null) return blockSettlement(null, Date.now(), null, { reason, kind });
          const { taskReplies } = await import("../lib/board-client.ts");
          const { personAnswerOf } = await import("../lib/board.ts");
          return blockSettlement(held, Date.now(), personAnswerOf(await taskReplies(held.id)), { reason, kind });
        },
      }),
);
