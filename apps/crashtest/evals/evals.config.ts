import { defineEvalConfig } from "eve/evals";

// Each eval drives Haiku through several turns over stubbed tools: two at a time keeps the run cheap and steady.
export default defineEvalConfig({
  maxConcurrency: 2,
  timeoutMs: 300_000,
});
