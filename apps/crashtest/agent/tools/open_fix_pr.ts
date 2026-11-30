import { defineTool } from "eve/tools";
import { always } from "eve/tools/approval";
import { z } from "zod";
import type { FixResult } from "../lib/fix.ts";

const RESULT = z.object({
  tool: z.string(),
  before: z.number().nullable(),
  after: z.number().nullable(),
  strategy: z.string().nullable(),
  improved: z.boolean(),
  worse: z.boolean(),
  runs: z.number(),
  eve: z.string().nullable(),
});

function stars(value: number | null): string {
  return value === null ? "not evaluated" : `${"★".repeat(value)}${"☆".repeat(5 - value)}`;
}

export default defineTool({
  description:
    "Open the pull request with the fix that prepare_fix checked in the lab. Pass the auditId, the results array and " +
    "the files array exactly as prepare_fix returned them. A person approves it in the thread before anything is created.",
  inputSchema: z.object({
    auditId: z.string(),
    results: z.array(RESULT).min(1).max(3),
    files: z.array(z.string()).min(1).max(20),
  }),
  approval: {
    request: always(),
    prompt: ({ input }) =>
      [
        "Open a pull request with the crash-safety fix?",
        "",
        ...(input?.results ?? []).map((r) => `\`${r.tool}\`: ${stars(r.before)} → ${stars(r.after)} with ${r.strategy ?? "no patch"}`),
        "",
        "Files:",
        ...(input?.files ?? []).map((file) => `- \`${file}\``),
        "",
        "The fix was checked in the lab only.",
      ].join("\n"),
  },
  async execute({ auditId, results, files: named }, ctx) {
    const { openLab, savedPlan } = await import("../lib/lab-access.ts");
    const { approverOf, openFixGuard, prBody, prBranch, prTitle } = await import("../lib/fix.ts");
    const lab = await openLab(auditId);
    if ("ok" in lab) return { error: lab.error };
    // Reading the lab resumed it; every exit stops it again.
    const fail = async (error: string) => {
      await lab.box.stop();
      return { error };
    };
    const text = await lab.box.readText(".ct/fix.json");
    const plan = await savedPlan(lab.box);
    if (text === null || plan === null) return fail(`audit ${auditId} has no prepared fix: run prepare_fix first`);
    const fix = JSON.parse(text) as { results: FixResult[]; files: string[]; notes: string[] };
    const guard = openFixGuard({ results, files: named }, { results: fix.results, files: fix.files });
    if (!guard.ok) return fail(guard.error);

    const files: { path: string; content: string }[] = [];
    for (const path of fix.files) {
      const content = await lab.box.readText(path);
      if (content === null) return fail(`the changed file ${path} is missing from the lab`);
      files.push({ path, content });
    }
    const improved = fix.results.filter((result) => result.improved);
    const output = {
      auditId,
      repository: lab.spec.repository,
      base: plan.commit,
      branch: prBranch(auditId),
      title: prTitle(improved.map((result) => result.tool)),
      body: prBody({
        auditId,
        results: fix.results,
        notes: fix.notes,
        runs: fix.results.reduce((sum, result) => sum + result.runs, 0),
        eve: improved.find((result) => result.eve !== null)?.eve ?? plan.eve,
        commit: plan.commit,
        approver: approverOf(ctx.approval, ctx.session.auth.current),
      }),
      files,
    };
    await lab.box.stop();
    return output;
  },
});
