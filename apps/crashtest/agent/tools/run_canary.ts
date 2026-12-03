import { defineWorkflowTool } from "eve/tools";
import { sleep } from "eve/workflow";
import { z } from "zod";
import { beginCanary, canaryJobState, finishCanary, startCanaryLanes } from "../lib/canary-steps.ts";

export default defineWorkflowTool({
  description:
    "Run the release canary of a new eve version: rate the zoo's `naive` and `approval_naive` tools on it in a lab of " +
    "their own, compare their recovery with eve 1.5.0, and reply with the result in this release thread. Only the " +
    "release canary's scheduled session may call it, in that version's release thread. Returns the result: `verdict` " +
    "(unchanged, changed or failed), the `cells` compared, the `changes`, and the `error` of a failed run.",
  inputSchema: z.object({
    version: z.string().describe("The eve version, major.minor.patch, as the release thread names it."),
  }),
  async execute({ version }, ctx) {
    "use workflow";
    const metadata = ctx.channel.metadata;
    const begun = await beginCanary(version, ctx.session.auth.current, metadata);
    // A refused caller gets no lab and nothing in any thread; every other failure is replied as a failed result.
    if (!begun.ok && begun.refused) return { error: begun.error };
    if (!begun.ok) return finishCanary(version, metadata, begun.error);

    let setup = await canaryJobState(version, "setup");
    for (let i = 0; i < 40 && "state" in setup && setup.state === "running"; i += 1) {
      await sleep("15s");
      setup = await canaryJobState(version, "setup");
    }
    if (!("state" in setup)) return finishCanary(version, metadata, setup.error);
    if (setup.state === "failed") return finishCanary(version, metadata, `the lab setup failed: ${setup.error}`);
    if (setup.state !== "done") return finishCanary(version, metadata, "the lab setup did not finish in 10 minutes");

    const started = await startCanaryLanes(version);
    if (!started.ok) return finishCanary(version, metadata, started.error);
    for (let i = 0; i < 60; i += 1) {
      let running = false;
      for (const job of started.jobs) {
        const state = await canaryJobState(version, job);
        if ("state" in state && state.state === "running") running = true;
      }
      if (!running) break;
      await sleep("15s");
    }
    return finishCanary(version, metadata);
  },
});
