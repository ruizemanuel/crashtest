import { defineAgent } from "eve";

export default defineAgent({
  description: "Chooses the business identity fields of a tool that repeats an effect after a crash, from its source.",
  model: "anthropic/claude-sonnet-5.5",
  // Only prepare_fix calls it, through ctx.agent; the root model never sees it as a tool.
  tool: false,
  // No bash and no file tools: it reads sources only through read_source, from the audit's lab.
  defaultTools: false,
  limits: {
    sessionUsage: ({ window }) => (window.costUsd ?? 0) >= 0.5,
  },
});
