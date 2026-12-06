import { defineWorkflowTool } from "eve/tools";
import { sleep } from "eve/workflow";
import { z } from "zod";
import { requestedToolCount } from "../lib/github.ts";
import { beginAudit, finishPlan, jobState, startPlanJob, stopLab } from "../lib/lab-steps.ts";

export default defineWorkflowTool({
  description:
    "Start a Crashtest audit: create its lab (a sandbox with a clone of the repository, sealed from the network before " +
    "any test runs) and plan which tools to crash-test. Call it once per audit, before run_lane. Returns the auditId " +
    "the other tools need, `lanes`: \"serial\" (call run_lane per tool) or \"board\" (call start_lanes once), and " +
    "`leftOut`: planned tools a public audit will not run. An error may be a limit of public audits: relay it as it is.",
  inputSchema: z.object({
    repository: z.string().optional().describe("owner/repo. On GitHub leave it out: the thread's repository is audited."),
    ref: z.string().optional().describe("A branch, tag or commit to audit, outside GitHub only. Default: the default branch."),
    appDir: z.string().optional().describe('The eve app directory inside the repository, such as "examples/acme-support". Default: "."'),
    tools: z.array(z.string()).optional().describe("Only these tools (at most 8; a public audit, at most 4). Default: every tool the plan finds. On GitHub the tools named in the comment are used."),
  }),
  async execute(input, ctx) {
    "use workflow";
    // On GitHub the comment's own tool names win over the model's when each is a planned tool (onComment parses them
    // into the auth, finishPlan resolves them); the cap counts the fewest tools either list can cover.
    const begun = await beginAudit({
      sessionId: ctx.session.id,
      turnId: ctx.session.turn.id,
      attributes: ctx.session.auth.current?.attributes ?? {},
      input: { repository: input.repository, ref: input.ref, appDir: input.appDir },
      requestedTools: requestedToolCount("audit", input.tools, ctx.session.auth.current?.attributes ?? {}),
    });
    if (!begun.ok) return { error: begun.error };
    const { auditId, maxTools } = begun;
    // Every failure stops the lab, so it uses no compute while nobody needs it; its files stay.
    const fail = async (error: string) => {
      await stopLab(auditId);
      return { error };
    };

    let setup = await jobState(auditId, "setup");
    for (let i = 0; i < 40 && "state" in setup && setup.state === "running"; i += 1) {
      await sleep("15s");
      setup = await jobState(auditId, "setup");
    }
    if (!("state" in setup)) return fail(setup.error);
    if (setup.state === "failed") return fail(`the lab setup failed: ${setup.error}`);
    if (setup.state !== "done") return fail("the lab setup did not finish in 10 minutes");

    const started = await startPlanJob(auditId);
    if (!started.ok) return fail(started.error);
    let plan = await jobState(auditId, "plan");
    for (let i = 0; i < 40 && "state" in plan && plan.state === "running"; i += 1) {
      await sleep("15s");
      plan = await jobState(auditId, "plan");
    }
    if (!("state" in plan)) return fail(plan.error);
    if (plan.state === "failed") return fail(`crashtest plan failed: ${plan.error}`);
    if (plan.state !== "done") return fail("crashtest plan did not finish in 10 minutes");

    const current = ctx.session.auth.current;
    const result = await finishPlan(auditId, input.tools, { authenticator: current?.authenticator, attributes: current?.attributes ?? {} }, maxTools);
    if (!result.ok) return fail(result.error);
    const { ok: _ok, ...output } = result;
    return output;
  },
});
