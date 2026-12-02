import { defineTool } from "eve/tools";
import { z } from "zod";
import { githubTargetOf, lanePlan, lanesMode, laneChannel, sameRepository } from "../lib/board.ts";

export default defineTool({
  description:
    "Board mode only, once plan_audit returned lanes \"board\": put each planned tool's lane on the board as a task " +
    "that a worker runs in parallel with the others, plus a report task that hands the report back to this thread " +
    "when every lane is done. Call it once per audit, instead of run_lane. Safe to repeat: it makes nothing new.",
  inputSchema: z.object({
    auditId: z.string().describe("The auditId plan_audit returned."),
  }),
  async execute({ auditId }, ctx) {
    const auth = ctx.session.auth.current;
    if (lanesMode(process.env, auth) !== "board") return { error: "board mode is off for this session: run each lane with run_lane" };
    // The thread comes from the session's auth, never from the model.
    const target = githubTargetOf(auth?.attributes);
    if (target === null) return { error: "this session is not a GitHub thread" };
    const { openLab, savedPlan } = await import("../lib/lab-access.ts");
    const lab = await openLab(auditId);
    if ("ok" in lab) return { error: lab.error };
    if (!sameRepository(lab.spec.repository, `${target.owner}/${target.repo}`)) return { error: `audit ${auditId} is not an audit of this repository` };
    const plan = await savedPlan(lab.box);
    if (plan === null) return { error: `audit ${auditId} has no plan yet: run plan_audit first` };
    const { createLaneTasks } = await import("../lib/board-client.ts");
    const { lanes } = await createLaneTasks(auditId, lanePlan(auditId, plan.tools, target));
    return { lanes, channel: laneChannel(auditId) };
  },
});
