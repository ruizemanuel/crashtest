import { defineWorkflowTool } from "eve/tools";
import { sleep } from "eve/workflow";
import { z } from "zod";
import { boardThreadOf } from "../lib/board.ts";
import { jobState, laneResult, startRetryJob } from "../lib/lab-steps.ts";

export default defineWorkflowTool({
  description:
    "Run a tool's lane again with a full crashtest config of your own, after lane_context, when its baseline failed. " +
    "The config may change scenarios, env, fixtures and auth, never identity, effects, waivers or tools. A lane gets " +
    "at most two retries. Returns the lane's result like run_lane, plus `attempt`.",
  inputSchema: z.object({
    auditId: z.string().describe("The auditId in the lane task's brief."),
    tool: z.string().describe("The tool in the lane task's brief."),
    config: z.string().max(20_000).describe("The whole crashtest.config.json to use, as JSON text."),
  }),
  async execute({ auditId, tool, config }, ctx) {
    "use workflow";
    const started = await startRetryJob(auditId, tool, config, boardThreadOf(ctx.channel.metadata));
    if (!started.ok) return { error: started.error };
    let lane = await jobState(auditId, started.job);
    for (let i = 0; i < 60 && "state" in lane && lane.state === "running"; i += 1) {
      await sleep("20s");
      lane = await jobState(auditId, started.job);
    }
    if (!("state" in lane)) return { error: lane.error };
    if (lane.state === "failed") return { error: `the retry of ${tool} failed: ${lane.error}` };
    if (lane.state !== "done") return { error: `the retry of ${tool} did not finish in 20 minutes` };
    const result = await laneResult(auditId, tool);
    if (!result.ok) return { error: result.error };
    const { ok: _ok, ...output } = result;
    return { ...output, attempt: started.attempt };
  },
});
