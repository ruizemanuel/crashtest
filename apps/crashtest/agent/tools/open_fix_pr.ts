import { defineTool } from "eve/tools";
import { always } from "eve/tools/approval";
import { z } from "zod";
import { approvalText, fixPatchSchema, fixResultSchema, type FixPatch, type FixResult } from "../lib/fix.ts";

export default defineTool({
  description:
    "Open the pull request with the fix that prepare_fix checked in the lab. Pass the auditId and the results, files, " +
    "patches and notes arrays exactly as prepare_fix returned them: the approval request shows them, and they must match " +
    "the lab character for character. A person approves it in the thread before anything is created.",
  inputSchema: z.object({
    auditId: z.string(),
    results: z.array(fixResultSchema).min(1).max(3),
    files: z.array(z.string()).min(1).max(20),
    patches: z.array(fixPatchSchema).max(3),
    notes: z.array(z.string()).max(10),
  }),
  approval: {
    request: always(),
    // eve 1.5.0's prompt is synchronous and sees only the input, so the diffs come through the model; the guard in
    // execute refuses any that differ from the lab's.
    prompt: ({ input }) => approvalText(input),
  },
  async execute({ auditId, results, files: named, patches, notes }, ctx) {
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
    const fix = JSON.parse(text) as { results: FixResult[]; files: string[]; notes: string[]; patches?: FixPatch[] };
    if (!Array.isArray(fix.patches)) return fail(`audit ${auditId} was prepared by an earlier version of Crashtest: run prepare_fix again`);
    const guard = openFixGuard({ results, files: named, patches, notes }, { results: fix.results, files: fix.files, patches: fix.patches, notes: fix.notes });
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
        appDir: lab.spec.appDir,
      }),
      files,
    };
    await lab.box.stop();
    return output;
  },
});
