import { defineWorkflowTool } from "eve/tools";
import { sleep } from "eve/workflow";
import { z } from "zod";
import { resolveTools } from "../lib/github.ts";
import { collectFix, fixTargets, jobState, startFixJob, stopLab } from "../lib/lab-steps.ts";

const IDENTITY = z.object({
  tools: z.array(z.object({ tool: z.string(), identity: z.array(z.string()), rationale: z.string() })),
});

export default defineWorkflowTool({
  description:
    "Prepare a crash-safety fix in the audit's lab for up to 3 tools rated below 4 stars: each tool's identity fields " +
    "come from the repository's crashtest.config.json, else the fixer picks them; then Crashtest patches the tool and " +
    "crashes it again. Returns each tool's stars before and after, its identity and the changed files. Takes several " +
    "minutes. Opens no pull request.",
  inputSchema: z.object({
    auditId: z.string().optional().describe("The auditId of the audit whose report rated these tools. Default: this thread's last audit."),
    tools: z.array(z.string()).optional().describe("1 to 3 tools from the report's belowFour list. Default: the report's tools below 4 stars, at most 3. On GitHub the tools named in the comment are used."),
  }),
  async execute(input, ctx) {
    "use workflow";
    // On GitHub the thread's last audit comes from the bot's report markers (onComment puts it in the auth).
    const auditId = input.auditId ?? ctx.session.auth.current?.attributes?.crashtest_audit_id ?? "";
    if (typeof auditId !== "string" || auditId === "") return { error: "no audit in this thread yet" };
    // Every failure stops the lab (ending a fix that is still running); its files stay.
    const fail = async (error: string) => {
      await stopLab(auditId);
      return { error };
    };
    // On GitHub the comment's own tool names win over the model's (onComment parses them into the auth).
    const targets = await fixTargets(auditId, resolveTools("fix", input.tools, ctx.session.auth.current?.attributes ?? {}));
    if (!targets.ok) return fail(targets.error);

    // The fixer chooses only the identities the repository's config does not declare; the engine reads the others.
    const chosen = new Map<string, string[]>();
    if (targets.fixerTools.length > 0) {
      const response = await ctx.agent("fixer").send(targets.message, { outputSchema: IDENTITY });
      const answer = await response.result();
      if (answer.status !== "completed" || answer.data === undefined) {
        return fail(`the fixer did not choose the identity fields: ${answer.status === "failed" ? answer.error.message : answer.status}`);
      }
      for (const tool of targets.fixerTools) {
        const choice = answer.data.tools.find((entry) => entry.tool === tool);
        if (choice === undefined) return fail(`the fixer chose no identity fields for ${tool}`);
        chosen.set(tool, choice.identity);
      }
    }

    for (const tool of targets.tools) {
      const started = await startFixJob(auditId, tool, chosen.get(tool) ?? null);
      if (!started.ok) return fail(started.error);
      const job = `fix-${tool}`;
      let fix = await jobState(auditId, job);
      for (let i = 0; i < 90 && "state" in fix && fix.state === "running"; i += 1) {
        await sleep("20s");
        fix = await jobState(auditId, job);
      }
      if (!("state" in fix)) return fail(fix.error);
      if (fix.state === "failed") return fail(`the fix of ${tool} failed: ${fix.error}`);
      if (fix.state !== "done") return fail(`the fix of ${tool} did not finish in 30 minutes`);
    }

    const collected = await collectFix(auditId, targets.tools);
    if (!collected.ok) return fail(collected.error);
    const { ok: _ok, ...output } = collected;
    const identities = output.results.map(({ tool, identity, identitySource }) => ({ tool, identity, identitySource }));
    return { ...output, identities };
  },
});
