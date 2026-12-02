// SPIKE (S6): board as the work engine. S6_MODEL=real uses a real cheap model; the default is a
// scripted mockModel (no tokens) whose responder plays coordinator, lane worker and report worker.
import { defineAgent } from "eve";
import { mockModel } from "eve/evals";
import { respond } from "./lib/responder.ts";

const real = process.env.S6_MODEL === "real";

export default defineAgent({
  model: real ? "anthropic/claude-haiku-5.5" : mockModel({ modelId: "s6-script", provider: "s6", respond }),
  defaultTools: false,
  limits: {
    sessionUsage: ({ window }) => (window.costUsd ?? 0) >= 0.03 || window.outputTokens >= 6_000,
  },
});
