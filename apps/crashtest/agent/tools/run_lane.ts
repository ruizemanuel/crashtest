import { defineWorkflowTool } from "eve/tools";
import { sleep } from "eve/workflow";
import { z } from "zod";
import { jobState, laneResult, startLaneJob } from "../lib/lab-steps.ts";

export default defineWorkflowTool({
  description:
    "Crash-test one planned tool in the audit's lab: its lane kills the agent mid-turn, resumes it and counts the " +
    "effects that fire twice. Takes a few minutes. Call it once per tool, in plan order, after plan_audit.",
  inputSchema: z.object({
    auditId: z.string().describe("The auditId plan_audit returned."),
    tool: z.string().describe("A tool from the plan."),
  }),
  async execute({ auditId, tool }) {
    "use workflow";
    const started = await startLaneJob(auditId, tool);
    if (!started.ok) return { error: started.error };
    const job = `lane-${tool}`;
    let lane = await jobState(auditId, job);
    for (let i = 0; i < 60 && "state" in lane && lane.state === "running"; i += 1) {
      await sleep("20s");
      lane = await jobState(auditId, job);
    }
    if (!("state" in lane)) return { error: lane.error };
    if (lane.state === "failed") return { error: `the lane of ${tool} failed: ${lane.error}` };
    if (lane.state !== "done") return { error: `the lane of ${tool} did not finish in 20 minutes` };

    const result = await laneResult(auditId, tool);
    if (!result.ok) return { error: result.error };
    const { ok: _ok, ...output } = result;
    return output;
  },
});
