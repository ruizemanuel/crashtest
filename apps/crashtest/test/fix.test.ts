import assert from "node:assert/strict";
import { test } from "node:test";
import { approvalText, approverOf, baseIsOnDefault, defaultFixTools, fixerTools, fixMatches, fixNotes, fixPatchOf, fixResultOf, fixResultSchema, identityFields, isFixPrOutput, openFixGuard, patchFilesOf, prBody, prBranch, prComment, prSteps, prTitle, sourcePathOf, toolDiffOf, type FixPatch, type FixResult } from "../agent/lib/fix.ts";
import { LabInputError } from "../agent/lib/lab.ts";

/** The shape of `.crashtest/fix/<tool>.json`, trimmed from the acme e2e output (refund_payment, upstream-key chosen). */
function outcome(over: { beforeStars?: number | null; chosen?: "upstream-key" | "ledger-guard" | null; afterStars?: number; afterCells?: string[]; identitySource?: string } = {}) {
  const cells = (kinds: string[]) => ["post-effect-fast-stable", "post-effect-fast-fresh", "post-effect-slow", "post-settle"].map((cellId, i) => ({ cellId, kind: kinds[i] ?? "clean" }));
  const before = { tool: "refund_payment", stars: over.beforeStars === undefined ? 1 : over.beforeStars, cells: cells(["dup", "dup", "dup", "dup"]) };
  const candidate = (strategy: string) => ({
    strategy,
    applied: true,
    after: { tool: "refund_payment", stars: over.afterStars ?? 5, cells: cells(over.afterCells ?? ["clean", "clean", "clean", "clean"]) },
    files: [{ path: "agent/tools/refund_payment.ts", before: "a", after: "b" }],
    runs: 6,
    eveVersion: "1.5.0",
  });
  const chosen = over.chosen === undefined ? "upstream-key" : over.chosen;
  return {
    tool: "refund_payment",
    identity: ["chargeId", "amount", "reason"],
    ...(over.identitySource === undefined ? {} : { identitySource: over.identitySource }),
    before,
    candidates: [candidate("upstream-key"), candidate("ledger-guard")],
    chosen: chosen === null ? null : candidate(chosen),
    patchPath: chosen === null ? null : ".crashtest/fix/refund_payment.patch",
  };
}

const FILES = ["examples/acme-support/agent/lib/crashtest-idempotency.generated.ts", "examples/acme-support/agent/tools/refund_payment.ts"];

const NO_PATCH = { patches: [] as FixPatch[], notes: [] as string[] };

/** The tool file's section of a `crashtest fix` patch (the engine's `patchOf`: file headers only, one section per file). */
const TOOL_DIFF = [
  "--- a/agent/tools/send_email.ts",
  "+++ b/agent/tools/send_email.ts",
  "@@ -1,3 +1,4 @@",
  ' import { defineTool } from "eve/tools";',
  '+import { defaultStore, once, opKey } from "../lib/crashtest-idempotency.generated";',
  " ",
  "-  execute: async (input, ctx) => {",
  "+  execute: (input, ctx) => once(opKey(ctx, { orderId: input.orderId, to: input.to }), defaultStore(), async () => {",
  "@@ -9,2 +10,2 @@",
  // A removed and an added line that look like file headers: the hunk counts say they are not.
  "--- not a header",
  "+++ not a header either",
  "-  },",
  "+  }),",
].join("\n");
const HELPER_DIFF = ["--- /dev/null", "+++ b/agent/lib/crashtest-idempotency.generated.ts", "@@ -0,0 +1,2 @@", "+// helper", "+export {};"].join("\n");

const IDENTITY = { identity: ["chargeId", "amount", "reason"], identitySource: "default" } as const;
const IMPROVED: FixResult = { tool: "refund_payment", before: 1, after: 5, strategy: "upstream-key", improved: true, worse: false, runs: 6, eve: "1.5.0", identity: [...IDENTITY.identity], identitySource: IDENTITY.identitySource };

test("read_source refuses paths outside the app dir", () => {
  for (const bad of ["../x", "/etc/passwd", "a/../../x", ".env.local", "agent/.env", "C:\\x", "\\\\server\\x", "", "a\\..\\b", "agent/../../x"]) {
    assert.throws(() => sourcePathOf("examples/acme-support", bad), LabInputError, JSON.stringify(bad));
  }
  assert.equal(sourcePathOf("examples/acme-support", "agent/tools/refund_payment.ts"), "examples/acme-support/agent/tools/refund_payment.ts");
  assert.equal(sourcePathOf(".", "agent/tools/refund_payment.ts"), "agent/tools/refund_payment.ts");
  assert.equal(sourcePathOf(".", "./agent/lib/x.ts"), "agent/lib/x.ts");
});

test("fixResultOf reads before, after, strategy, improved and worse", () => {
  assert.deepEqual(fixResultOf(outcome(), "refund_payment"), IMPROVED);
  assert.deepEqual(fixResultOf(outcome({ chosen: null }), "refund_payment"), { tool: "refund_payment", before: 1, after: null, strategy: null, improved: false, worse: false, runs: 0, eve: null, identity: ["chargeId", "amount", "reason"], identitySource: "default" });
  // A chosen candidate with fewer stars, or a cell that got worse than before, is worse.
  assert.equal(fixResultOf(outcome({ beforeStars: 3, afterStars: 2 }), "refund_payment").worse, true);
  assert.equal(fixResultOf(outcome({ beforeStars: 4, afterStars: 5, afterCells: ["clean", "invalid"] }), "refund_payment").worse, true);
  assert.throws(() => fixResultOf(outcome(), "send_email"), /send_email/);
  assert.throws(() => fixResultOf({ nope: true }, "refund_payment"), /refund_payment/);
});

test("fixerTools leaves out tools whose identity comes from the config", () => {
  const report = { tools: [{ tool: "a", identitySource: "config" }, { tool: "b", identitySource: "default" }, { tool: "c" }] };
  assert.deepEqual(fixerTools(report, ["a", "b", "c"]), ["b", "c"]);
  assert.deepEqual(fixerTools(report, ["a"]), []);
  assert.deepEqual(fixerTools(report, ["missing"]), ["missing"]);
});

test("fixResultOf reads the identity and maps flag to fixer", () => {
  const fromFlag = fixResultOf(outcome({ identitySource: "flag" }), "refund_payment");
  assert.deepEqual([fromFlag.identity, fromFlag.identitySource], [["chargeId", "amount", "reason"], "fixer"]);
  assert.equal(fixResultOf(outcome({ identitySource: "config" }), "refund_payment").identitySource, "config");
  assert.equal(fixResultOf(outcome({ identitySource: "default" }), "refund_payment").identitySource, "default");
  assert.equal(fixResultOf(outcome({ identitySource: "config", chosen: null }), "refund_payment").identitySource, "config");
});

test("a fix result without identitySource reads as default", () => {
  assert.equal(fixResultOf(outcome(), "refund_payment").identitySource, "default");
  assert.equal(fixResultOf(outcome({ identitySource: "something new" }), "refund_payment").identitySource, "default");
  const { identity: _identity, ...withoutIdentity } = outcome();
  assert.deepEqual(fixResultOf(withoutIdentity, "refund_payment").identity, []);
});

test("open_fix_pr refuses when no tool improved", () => {
  const none: FixResult = { ...IMPROVED, after: null, strategy: null, improved: false, runs: 0, eve: null };
  const fix = (results: FixResult[]) => ({ results, files: FILES, ...NO_PATCH });
  assert.deepEqual(openFixGuard(fix([IMPROVED]), fix([IMPROVED])), { ok: true });
  assert.equal(openFixGuard(fix([none]), fix([none])).ok, false);
  assert.equal(openFixGuard(fix([]), fix([])).ok, false);
  const worse: FixResult = { ...IMPROVED, worse: true };
  assert.equal(openFixGuard(fix([IMPROVED, worse]), fix([IMPROVED, worse])).ok, false, "any worse result refuses");
});

test("open_fix_pr refuses a summary that differs from the lab result", () => {
  assert.equal(fixMatches([IMPROVED], [IMPROVED]), true);
  assert.equal(fixMatches([{ ...IMPROVED, after: 4 }], [IMPROVED]), false, "a changed star");
  assert.equal(fixMatches([{ ...IMPROVED, before: 2 }], [IMPROVED]), false, "a changed before star");
  assert.equal(fixMatches([{ ...IMPROVED, strategy: "ledger-guard" }], [IMPROVED]), false, "a changed strategy");
  assert.equal(fixMatches([IMPROVED, { ...IMPROVED, tool: "send_email" }], [{ ...IMPROVED, tool: "send_email" }, IMPROVED]), false, "another order");
  assert.equal(fixMatches([IMPROVED], []), false);
  const guard = openFixGuard({ results: [{ ...IMPROVED, after: 4 }], files: FILES, ...NO_PATCH }, { results: [IMPROVED], files: FILES, ...NO_PATCH });
  assert.equal(guard.ok, false);
});

test("the fix PR holds only the engine's patch files, and the approval must name them", () => {
  // Every file the engine's chosen candidates wrote (app-relative), kept only when git sees it changed.
  const helper = { path: "agent/lib/crashtest-idempotency.generated.ts", before: null, after: "x" };
  const tool = { path: "agent/tools/refund_payment.ts", before: "a", after: "b" };
  const outcomes = [
    { tool: "refund_payment", chosen: { strategy: "upstream-key", files: [tool, helper] } },
    { tool: "send_email", chosen: null },
    { not: "an outcome" },
  ];
  const changed = [
    "examples/acme-support/agent/tools/refund_payment.ts",
    "examples/acme-support/agent/lib/crashtest-idempotency.generated.ts",
    "examples/acme-support/install-artifact.txt",
    "examples/acme-support/agent/tools/other.ts",
  ];
  assert.deepEqual(patchFilesOf("examples/acme-support", outcomes, changed, ["refund_payment", "send_email"]), FILES);
  assert.deepEqual(patchFilesOf(".", [{ tool: "t", chosen: { strategy: "ledger-guard", files: [{ path: "agent/tools/t.ts" }] } }], ["agent/tools/t.ts", "x.ts"], ["t"]), ["agent/tools/t.ts"]);

  assert.deepEqual(openFixGuard({ results: [IMPROVED], files: [...FILES].reverse(), ...NO_PATCH }, { results: [IMPROVED], files: FILES, ...NO_PATCH }), { ok: true }, "order does not matter");
  assert.equal(openFixGuard({ results: [IMPROVED], files: FILES.slice(1), ...NO_PATCH }, { results: [IMPROVED], files: FILES, ...NO_PATCH }).ok, false, "a missing file");
  assert.equal(openFixGuard({ results: [IMPROVED], files: [...FILES, "x.ts"], ...NO_PATCH }, { results: [IMPROVED], files: FILES, ...NO_PATCH }).ok, false, "an extra file");
  assert.equal(openFixGuard({ results: [IMPROVED], files: [], ...NO_PATCH }, { results: [IMPROVED], files: [], ...NO_PATCH }).ok, false, "no file to open a PR with");
});

test("the fix PR is opened only on a base that is on the default branch", () => {
  // GitHub's compare of default...base: the base must be the default branch's tip or one of its ancestors.
  assert.equal(baseIsOnDefault("identical"), true);
  assert.equal(baseIsOnDefault("behind"), true);
  assert.equal(baseIsOnDefault("ahead"), false);
  assert.equal(baseIsOnDefault("diverged"), false);
  assert.equal(baseIsOnDefault(undefined), false);
});

test("fixNotes keeps the engine's trade-off, store and production lines", () => {
  const stdout = [
    "In lab: send_email ★★★☆☆ → ★★★★★ with ledger-guard (9 runs, eve 1.5.0). Patch: .crashtest/fix/send_email.patch",
    "Trade-off: a second legitimate call with the same identity (to, orderId) in the same turn is blocked.",
    "Store: the lab used the file store, which is for local runs only.",
    "Production requires a durable store: set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN (Upstash Redis REST).",
    "Applied: agent/tools/send_email.ts, agent/lib/crashtest-idempotency.generated.ts",
  ].join("\n");
  assert.deepEqual(fixNotes(stdout), [
    "Trade-off: a second legitimate call with the same identity (to, orderId) in the same turn is blocked.",
    "Store: the lab used the file store, which is for local runs only.",
    "Production requires a durable store: set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN (Upstash Redis REST).",
  ]);
});

test("prBody has the marker, one line per tool, the lab line and no @", () => {
  assert.equal(prBranch("a0123456789ab"), "crashtest/fix-a0123456789ab");
  assert.equal(prTitle(["refund_payment", "send_email"]), "Crash-safety fix for `refund_payment`, `send_email`");
  const body = prBody({
    auditId: "a0123456789ab",
    results: [IMPROVED, { tool: "send_email", before: 3, after: 5, strategy: "ledger-guard", improved: true, worse: false, runs: 9, eve: "1.5.0", identity: ["to", "orderId"], identitySource: "fixer" }],
    notes: ["Trade-off: a second legitimate call with the same identity (to, orderId) in the same turn is blocked."],
    runs: 15,
    eve: "1.5.0",
    commit: "c89a4ee1ba660b092f8ae02bfd3577622cfe663e",
    approver: "ruizemanuel",
    appDir: ".",
  });
  assert.ok(body.startsWith("<!-- crashtest:fix:a0123456789ab -->\n"));
  assert.match(body, /^- `refund_payment`: ★☆☆☆☆ → ★★★★★ with upstream-key$/m);
  assert.match(body, /^- `send_email`: ★★★☆☆ → ★★★★★ with ledger-guard$/m);
  assert.match(body, /^- Trade-off: a second legitimate call/m);
  assert.match(body, /^In lab: 15 runs, eve 1\.5\.0, commit c89a4ee\.$/m);
  assert.match(body, /^Approved in the thread by ruizemanuel\.$/m);
  assert.doesNotMatch(body, /@(?!main$)/m, "no @ but the workflow ref in the CI snippet");
  assert.doesNotMatch(body, /#\d/);
  assert.doesNotMatch(body, /\b(verified|safe)\b/i);
});

test("an existing branch and PR for the audit are reused, not created again", () => {
  assert.deepEqual(prSteps({ ref: false, pr: null, commented: false }), ["create-tree", "create-commit", "create-ref", "create-pr", "comment"]);
  assert.deepEqual(prSteps({ ref: true, pr: null, commented: false }), ["create-pr", "comment"]);
  assert.deepEqual(prSteps({ ref: true, pr: "https://github.com/o/r/pull/9", commented: false }), ["comment"]);
  assert.deepEqual(prSteps({ ref: true, pr: "https://github.com/o/r/pull/9", commented: true }), []);
  const comment = prComment("a0123456789ab", "https://github.com/o/r/pull/9");
  assert.ok(comment.startsWith("<!-- crashtest:pr:a0123456789ab -->\n"));
  assert.match(comment, /https:\/\/github\.com\/o\/r\/pull\/9/);
});

test("isFixPrOutput recognizes open_fix_pr's output and identityFields rejects unsafe fields", () => {
  const pr = {
    auditId: "a0123456789ab",
    repository: "ruizemanuel/crashtest",
    base: "c89a4ee1ba660b092f8ae02bfd3577622cfe663e",
    branch: "crashtest/fix-a0123456789ab",
    title: "Crash-safety fix for `refund_payment`",
    body: "<!-- crashtest:fix:a0123456789ab -->",
    files: [{ path: "examples/acme-support/agent/tools/refund_payment.ts", content: "export {}" }],
  };
  assert.equal(isFixPrOutput(pr), true);
  assert.equal(isFixPrOutput({ ...pr, branch: "main" }), false, "only the audit's own branch");
  assert.equal(isFixPrOutput({ ...pr, base: "main" }), false, "the base is a full commit");
  assert.equal(isFixPrOutput({ ...pr, files: [] }), false);
  assert.equal(isFixPrOutput({ ...pr, files: [{ path: "../x", content: "" }] }), false);
  assert.equal(isFixPrOutput({ ...pr, files: [{ path: ".github/workflows/ci.yml", content: "" }] }), false, "never a workflow file");
  assert.equal(isFixPrOutput({ error: "x" }), false);

  assert.deepEqual(identityFields(["chargeId", "amount"]), ["chargeId", "amount"]);
  for (const bad of [["a,b"], ["a b"], ["$(id)"], [""], []]) assert.throws(() => identityFields(bad), LabInputError, JSON.stringify(bad));
});

test("the approver is the responder's login, else the caller's, since eve lets only the requester answer", () => {
  assert.equal(approverOf({ responder: { attributes: { user_login: "octo" }, subject: "x" } }, undefined), "octo");
  assert.equal(approverOf({ responder: { attributes: {}, subject: "sub" } }, undefined), "sub");
  assert.equal(approverOf(undefined, { attributes: { user_login: "ruizemanuel" }, subject: "ruizemanuel" }), "ruizemanuel");
  assert.equal(approverOf(undefined, { attributes: { user_login: ["a"] }, subject: "s" }), "s");
  assert.equal(approverOf(undefined, { attributes: { user_login: "" } }), "the requester");
  assert.equal(approverOf(undefined, null), "the requester");
});

test("open_fix_pr accepts only whole star counts from 1 to 5", () => {
  const ok = { tool: "t", before: 1, after: 5, strategy: "upstream-key", improved: true, worse: false, runs: 6, eve: "1.5.0" };
  assert.equal(fixResultSchema.safeParse(ok).success, true);
  assert.equal(fixResultSchema.safeParse({ ...ok, after: null }).success, true);
  for (const bad of [{ after: 6 }, { before: 0 }, { after: 2.5 }, { before: -1 }, { runs: -1 }, { runs: 1.5 }]) {
    assert.equal(fixResultSchema.safeParse({ ...ok, ...bad }).success, false, JSON.stringify(bad));
  }
});

test("toolDiffOf returns the tool file's section and leaves out the helper", () => {
  const path = "agent/tools/send_email.ts";
  assert.equal(toolDiffOf(`${TOOL_DIFF}\n${HELPER_DIFF}\n`, path), TOOL_DIFF);
  assert.equal(toolDiffOf(`${HELPER_DIFF}\n${TOOL_DIFF}\n`, path), TOOL_DIFF, "the helper first");
  assert.equal(toolDiffOf(`${TOOL_DIFF}\n`, path), TOOL_DIFF);
  assert.equal(toolDiffOf(`${TOOL_DIFF}\n${HELPER_DIFF}\n`, "agent/tools/other.ts"), null);
  assert.equal(toolDiffOf("", path), null);
});

test("approvalText shows the identity source, the diff and the notes", () => {
  const send: FixResult = { tool: "send_email", before: 3, after: 5, strategy: "ledger-guard", improved: true, worse: false, runs: 9, eve: "1.5.0", identity: ["orderId", "to"], identitySource: "config" };
  const patches: FixPatch[] = [
    { tool: "refund_payment", identity: ["chargeId", "amount", "reason"], identitySource: "fixer", diff: "--- a/agent/tools/refund_payment.ts\n+++ b/agent/tools/refund_payment.ts", moreLines: 0 },
    { tool: "send_email", identity: ["orderId", "to"], identitySource: "config", diff: TOOL_DIFF, moreLines: 0 },
  ];
  const notes = ["Trade-off: a second legitimate call with the same identity (orderId, to) in the same turn is blocked.", "Format: oxfmt failed: exit code 2"];
  const text = approvalText({ results: [IMPROVED, send], files: FILES, patches, notes });
  const order = [
    "Open a pull request with the crash-safety fix?",
    "`refund_payment`: ★☆☆☆☆ → ★★★★★ with upstream-key",
    "Identity (chosen by the fixer): `chargeId`, `amount`, `reason`",
    "`send_email`: ★★★☆☆ → ★★★★★ with ledger-guard",
    "Identity (from crashtest.config.json): `orderId`, `to`",
    `\`\`\`diff\n${TOOL_DIFF}\n\`\`\``,
    "Files:",
    `- \`${FILES[0]}\``,
    "Notes:",
    "- Trade-off: a second legitimate call",
    "- Format: oxfmt failed: exit code 2",
    "The fix was checked in the lab only.",
  ];
  let at = -1;
  for (const part of order) {
    const next = text.indexOf(part, at + 1);
    assert.ok(next > at, `${JSON.stringify(part)} comes next in:\n${text}`);
    at = next;
  }
  assert.doesNotMatch(approvalText({ results: [IMPROVED], files: FILES, patches: patches.slice(0, 1), notes: [] }), /Notes:/);
  // A diff with a fence of its own is shown in a longer fence.
  const fenced = approvalText({ results: [IMPROVED], files: FILES, patches: [{ ...patches[0]!, diff: "+const md = `\n+```ts\n+```\n+`;" }], notes: [] });
  assert.match(fenced, /^````diff$/m);
  // A field name cannot leave its code span.
  assert.match(approvalText({ results: [IMPROVED], files: FILES, patches: [{ ...patches[0]!, identity: ["a`b\nc"] }], notes: [] }), /^Identity \(chosen by the fixer\): `abc`$/m);
});

test("approvalText cuts a long diff at 80 lines", () => {
  const diff = Array.from({ length: 100 }, (_, i) => `+line ${i + 1}`).join("\n");
  const patch: FixPatch = { tool: "refund_payment", identity: ["chargeId"], identitySource: "fixer", diff, moreLines: 0 };
  const text = approvalText({ results: [IMPROVED], files: FILES, patches: [patch], notes: [] });
  assert.match(text, /^\+line 80$/m);
  assert.doesNotMatch(text, /^\+line 81$/m);
  assert.match(text, /^… 20 more lines in the pull request$/m);
  const excerpt = diff.split("\n").slice(0, 80).join("\n");
  assert.doesNotMatch(approvalText({ results: [IMPROVED], files: FILES, patches: [{ ...patch, diff: excerpt }], notes: [] }), /more lines in the pull request/);
  // An excerpt from fixPatchOf says how many lines it left out.
  assert.match(approvalText({ results: [IMPROVED], files: FILES, patches: [{ ...patch, diff: excerpt, moreLines: 20 }], notes: [] }), /^… 20 more lines in the pull request$/m);
});

test("fixPatchOf keeps the first 80 lines of a long diff and counts the rest", () => {
  const result: FixResult = { ...IMPROVED, tool: "send_email", identity: ["orderId", "to"], identitySource: "config" };
  const json = { tool: "send_email", chosen: { strategy: "ledger-guard", files: [{ path: "agent/tools/send_email.ts", before: "a", after: "b" }] } };
  const added = Array.from({ length: 100 }, (_, i) => `+line ${i + 1}`);
  const long = ["--- a/agent/tools/send_email.ts", "+++ b/agent/tools/send_email.ts", "@@ -1,0 +1,100 @@", ...added];
  const patch = fixPatchOf(json, result, `${long.join("\n")}\n${HELPER_DIFF}\n`);
  assert.deepEqual(patch, { tool: "send_email", identity: ["orderId", "to"], identitySource: "config", diff: long.slice(0, 80).join("\n"), moreLines: 23 });
});

test("openFixGuard refuses patches or notes that differ from the lab", () => {
  const patches: FixPatch[] = [{ tool: "refund_payment", identity: ["chargeId", "amount", "reason"], identitySource: "fixer", diff: TOOL_DIFF, moreLines: 0 }];
  const notes = ["Store: the lab used the file store."];
  const lab = { results: [IMPROVED], files: FILES, patches, notes };
  assert.deepEqual(openFixGuard({ ...lab }, lab), { ok: true });
  const changed = [
    { ...lab, patches: [{ ...patches[0]!, diff: TOOL_DIFF.replace("orderId", "orderID") }] },
    { ...lab, patches: [{ ...patches[0]!, identity: ["chargeId", "amount"] }] },
    { ...lab, patches: [{ ...patches[0]!, identitySource: "config" as const }] },
    { ...lab, patches: [{ ...patches[0]!, moreLines: 1 }] },
    { ...lab, patches: [] },
    { ...lab, notes: ["Store: the lab used the file store!"] },
    { ...lab, notes: [] },
  ];
  for (const claimed of changed) {
    const guard = openFixGuard(claimed, lab);
    assert.equal(guard.ok, false, JSON.stringify(claimed));
    assert.match(guard.ok ? "" : guard.error, /pass them exactly as prepare_fix returned them/);
  }
});

test("prBody lists each tool's identity and its source", () => {
  const body = prBody({
    auditId: "a0123456789ab",
    results: [
      { ...IMPROVED, identitySource: "config" },
      { tool: "send_email", before: 3, after: 5, strategy: "ledger-guard", improved: true, worse: false, runs: 9, eve: "1.5.0", identity: ["orderId", "to"], identitySource: "fixer" },
      { tool: "lookup", before: 2, after: null, strategy: null, improved: false, worse: false, runs: 0, eve: null, identity: ["id"], identitySource: "default" },
    ],
    notes: [],
    runs: 15,
    eve: "1.5.0",
    commit: "c89a4ee1ba660b092f8ae02bfd3577622cfe663e",
    approver: "ruizemanuel",
    appDir: ".",
  });
  assert.match(body, /^- `refund_payment`: `chargeId`, `amount`, `reason` \(from crashtest\.config\.json\)$/m);
  assert.match(body, /^- `send_email`: `orderId`, `to` \(chosen by the fixer\)$/m);
  assert.doesNotMatch(body, /`lookup`: `id`/, "a tool without a patch has no identity line");
  assert.ok(body.indexOf("Identity fields:") > body.indexOf("- `send_email`: ★★★☆☆"), "after the tool lines");
});

test("fixNotes keeps Format lines", () => {
  const stdout = ["Store: the lab used the file store.", "Format: oxfmt failed: exit code 2", "Applied: agent/tools/send_email.ts"].join("\n");
  assert.deepEqual(fixNotes(stdout), ["Store: the lab used the file store.", "Format: oxfmt failed: exit code 2"]);
});

test("fixPatchOf takes the chosen candidate's tool file, not the helper it creates", () => {
  const result: FixResult = { ...IMPROVED, tool: "send_email", identity: ["orderId", "to"], identitySource: "config" };
  const json = {
    tool: "send_email",
    chosen: {
      strategy: "ledger-guard",
      files: [
        { path: "agent/lib/crashtest-idempotency.generated.ts", before: null, after: "x" },
        { path: "agent/tools/send_email.ts", before: "a", after: "b" },
      ],
    },
  };
  const patch = `${TOOL_DIFF}\n${HELPER_DIFF}\n`;
  assert.deepEqual(fixPatchOf(json, result, patch), { tool: "send_email", identity: ["orderId", "to"], identitySource: "config", diff: TOOL_DIFF, moreLines: 0 });
  assert.equal(fixPatchOf(json, result, null), null, "no patch file");
  assert.equal(fixPatchOf({ ...json, chosen: { ...json.chosen, files: json.chosen.files.slice(0, 1) } }, result, patch), null, "no tool file");
  assert.equal(fixPatchOf({ tool: "send_email", chosen: null }, result, patch), null);
});

test("a fix PR leaves out a tool file that an earlier request patched, and keeps the helper that request created", () => {
  // `fix a`, denied, then `fix b` in the same lab: a's patch is still applied, and b's patch reuses a's helper.
  const helper = { path: "agent/lib/crashtest-idempotency.generated.ts", before: null, after: "x" };
  const outcomes = [
    { tool: "a", chosen: { strategy: "ledger-guard", files: [{ path: "agent/tools/a.ts", before: "a0", after: "a1" }, helper] } },
    { tool: "b", chosen: { strategy: "ledger-guard", files: [{ path: "agent/tools/b.ts", before: "b0", after: "b1" }] } },
  ];
  const changed = ["agent/tools/a.ts", "agent/tools/b.ts", "agent/lib/crashtest-idempotency.generated.ts"];
  assert.deepEqual(patchFilesOf(".", outcomes, changed, ["b"]), ["agent/lib/crashtest-idempotency.generated.ts", "agent/tools/b.ts"]);
  assert.deepEqual(patchFilesOf(".", outcomes, changed, ["a", "b"]), ["agent/lib/crashtest-idempotency.generated.ts", "agent/tools/a.ts", "agent/tools/b.ts"]);
});

test("fixNotes takes the @ out of the engine's notes, so formatter output mentions no one", () => {
  // A formatter's first stderr line often names a scoped package; in the thread and the PR body it would be a mention.
  const stdout = "Format: biome failed: Cannot find module '@biomejs/cli-linux-x64'\nStore: the lab used the file store.";
  assert.deepEqual(fixNotes(stdout), ["Format: biome failed: Cannot find module 'biomejs/cli-linux-x64'", "Store: the lab used the file store."]);
});

test("fixTargets with no tools takes the report's tools below 4 stars, at most 3", () => {
  const report = { tools: [1, 5, 2, 3, null, 1].map((stars, i) => ({ tool: `t${i}`, stars })) };
  assert.deepEqual(defaultFixTools(report), ["t0", "t2", "t3"]);
  assert.deepEqual(defaultFixTools({ tools: [{ tool: "a", stars: 5 }, { tool: "b", stars: null }] }), []);
});

test("prBody carries the CI snippet with the audit's appDir", () => {
  const body = prBody({
    auditId: "a0123456789ab",
    results: [IMPROVED],
    notes: [],
    runs: 6,
    eve: "1.5.0",
    commit: "c89a4ee1ba660b092f8ae02bfd3577622cfe663e",
    approver: "ruizemanuel",
    appDir: "examples/acme-support",
  });
  assert.match(body, /^Keep this rating in CI:$/m);
  assert.match(body, /^```yaml$/m);
  assert.match(body, /uses: ruizemanuel\/crashtest\/\.github\/workflows\/crashtest\.yml@main/);
  assert.match(body, /^\s+app: examples\/acme-support$/m);
  assert.match(body, /^\s+min-stars: 4$/m);
  assert.ok(body.indexOf("Keep this rating in CI:") < body.indexOf("Approved in the thread by"), "before the approval line");
  assert.doesNotMatch(body, /@(?!main)/, "no mention outside the workflow ref");
});
