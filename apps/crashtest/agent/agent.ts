import { defineAgent } from "eve";

export default defineAgent({
  model: "anthropic/claude-haiku-5.5",
  // No bash and no file tools: target code runs only in the audit's lab sandbox, through the audit tools.
  defaultTools: false,
  limits: {
    sessionUsage: ({ window }) => (window.costUsd ?? 0) >= 0.5 || window.outputTokens >= 40_000,
  },
  experimental: { workflow: { retention: "default" } },
});
