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
    // A failed or timed-out lane leaves the lab running: other lanes may be running beside it. The lab stops at
    // aggregate_report, or at its timeout.
    const fail = (error: string) => ({ error });
    const started = await startLaneJob(auditId, tool);
    if (!started.ok) return fail(started.error);
    const job = `lane-${tool}`;
    let lane = await jobState(auditId, job);
    for (let i = 0; i < 60 && "state" in lane && lane.state === "running"; i += 1) {
      await sleep("20s");
      lane = await jobState(auditId, job);
    }
    if (!("state" in lane)) return fail(lane.error);
    if (lane.state === "failed") return fail(`the lane of ${tool} failed: ${lane.error}`);
    if (lane.state !== "done") return fail(`the lane of ${tool} did not finish in 20 minutes`);

    const result = await laneResult(auditId, tool);
    if (!result.ok) return fail(result.error);
    const { ok: _ok, ...output } = result;
    return output;
  },
});
