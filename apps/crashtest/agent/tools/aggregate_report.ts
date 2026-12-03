import { defineWorkflowTool } from "eve/tools";
import { sleep } from "eve/workflow";
import { z } from "zod";
import { boardReportError, jobState, readReport, startReportJob, stopLab } from "../lib/lab-steps.ts";

export default defineWorkflowTool({
  description:
    "Build the audit's report from the lanes that ran, after the last run_lane. Returns the report in Markdown, the " +
    "agent rating, the coverage against the planned tools (copy `coverage` as returned), the tools rated below 4 " +
    "stars, the total `runs`, the `failedLanes` with their errors, the lab's `eve` version and `commit`, and `leftOut` (planned " +
    "tools a public audit did not run), then stops the lab (its files stay for a fix).",
  inputSchema: z.object({
    auditId: z.string().describe("The auditId plan_audit returned."),
  }),
  async execute({ auditId }, ctx) {
    "use workflow";
    // Refused before anything starts: the lab keeps running for the lanes.
    const current = ctx.session.auth.current;
    const held = await boardReportError(auditId, { authenticator: current?.authenticator, attributes: current?.attributes ?? {} });
    if (held !== null) return { error: held };
    const fail = async (error: string) => {
      await stopLab(auditId);
      return { error };
    };
    const started = await startReportJob(auditId);
    if (!started.ok) return fail(started.error);
    let report = await jobState(auditId, "report");
    for (let i = 0; i < 20 && "state" in report && report.state === "running"; i += 1) {
      await sleep("15s");
      report = await jobState(auditId, "report");
    }
    if (!("state" in report)) return fail(report.error);
    if (report.state === "failed") return fail(`crashtest report failed: ${report.error}`);
    if (report.state !== "done") return fail("crashtest report did not finish in 5 minutes");

    const result = await readReport(auditId);
    await stopLab(auditId);
    if (!result.ok) return { error: result.error };
    const { ok: _ok, ...output } = result;
    return output;
  },
});
