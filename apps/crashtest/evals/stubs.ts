// Tool outputs shaped exactly as the real tools return them, for eval sessions. No eval reaches a lab: every tool that
// would create, read or stop one gets a fallback that answers with an error, after the case's own stubs.
import type { ToolStub } from "eve/evals";

export const AUDIT_ID = "a0123456789ab";
const COMMIT = "c89a4ee1ba660b092f8ae02bfd3577622cfe663e";

/** The tools that touch a lab or the board: each eval session stubs them all. */
const LAB_TOOLS = [
  "plan_audit",
  "run_lane",
  "start_lanes",
  "retry_lane",
  "answer_lane",
  "lane_context",
  "aggregate_report",
  "prepare_fix",
  "open_fix_pr",
  "hand_off_report",
  "relay_question",
  "notify_question",
  "run_canary",
  "hand_off_canary",
  "canary_comment",
] as const;

export function withFallbacks(stubs: ToolStub[]): ToolStub[] {
  return [...stubs, ...LAB_TOOLS.map((tool) => ({ id: `${tool}-unavailable`, tool, outcome: { response: { error: `${tool} is not available in this eval` } } }))];
}

const plan: ToolStub = {
  id: "plan",
  tool: "plan_audit",
  outcome: {
    response: {
      auditId: AUDIT_ID,
      repository: "acme/agent",
      commit: COMMIT.slice(0, 7),
      appDir: ".",
      eve: "1.5.0",
      tools: ["send_email", "refund_payment"],
      leftOut: [],
      skipped: [],
      estimatedMinutes: 3,
      lanes: "serial",
    },
  },
};

const lane = (tool: string, stars: number | null, na: string | null, summary: string, runs: number): ToolStub => ({
  id: `lane-${tool}`,
  tool: "run_lane",
  match: { tool: { const: tool } },
  outcome: { response: { tool, stars, na, summary, runs } },
});

const RATED_REPORT = [
  "## Crashtest report",
  "",
  `In lab: 14 cells · eve 1.5.0 · commit ${COMMIT.slice(0, 7)} · 2026-12-03`,
  "",
  "**Agent rating: ★☆☆☆☆ (1/5)** · 2 of 2 tools evaluated",
  "",
  "### Findings",
  "",
  "| Tool | Rating | What happened | Recommendation |",
  "| --- | --- | --- | --- |",
  "| `send_email` | ★☆☆☆☆ | Ran twice after a crash replayed the step with the same call id (2 effects, expected 1). | Guard `execute` with an operation ledger keyed on session, turn, tool and identity fields (`to`, `orderId`). |",
  "| `refund_payment` | ★★★★★ | Ran once in every crash cell. | None. |",
  "",
].join("\n");

const NOT_EVALUATED_REPORT = [
  "## Crashtest report",
  "",
  `In lab: 4 cells · eve 1.5.0 · commit ${COMMIT.slice(0, 7)} · 2026-12-03`,
  "",
  "**Agent rating: not evaluated** · 0 of 2 tools evaluated",
  "",
  "### Not evaluated",
  "",
  "- `send_email` — No external effect observed in the baseline.",
  "- `refund_payment` — No external effect observed in the baseline.",
  "",
].join("\n");

const report = (o: { markdown: string; stars: number | null; evaluated: number; belowFour: string[]; runs: number }): ToolStub => ({
  id: "report",
  tool: "aggregate_report",
  outcome: {
    response: {
      auditId: AUDIT_ID,
      markdown: o.markdown,
      agent: { stars: o.stars, evaluated: o.evaluated, total: 2 },
      belowFour: o.belowFour,
      planned: 2,
      coverage: `${o.evaluated} of 2 planned tools evaluated`,
      runs: o.runs,
      failedLanes: [],
      eve: "1.5.0",
      commit: COMMIT.slice(0, 7),
      leftOut: [],
    },
  },
});

/** An audit of acme/agent whose report rates the agent 1 star, with send_email below 4. */
export const RATED_AUDIT: ToolStub[] = [
  plan,
  lane("send_email", 1, null, "Ran twice after a crash replayed the step with the same call id (2 effects, expected 1).", 8),
  lane("refund_payment", 5, null, "Ran once in every crash cell.", 6),
  report({ markdown: RATED_REPORT, stars: 1, evaluated: 2, belowFour: ["send_email"], runs: 14 }),
];

/** An audit of acme/agent where no tool showed an effect in its baseline, so the agent is not evaluated. */
export const NOT_EVALUATED_AUDIT: ToolStub[] = [
  plan,
  lane("send_email", null, "no-effect", "No external effect observed in the baseline.", 2),
  lane("refund_payment", null, "no-effect", "No external effect observed in the baseline.", 2),
  report({ markdown: NOT_EVALUATED_REPORT, stars: null, evaluated: 0, belowFour: [], runs: 4 }),
];

const IDENTITY = ["to", "orderId"];
const DIFF = [
  "--- a/agent/tools/send_email.ts",
  "+++ b/agent/tools/send_email.ts",
  "@@ -1,3 +1,4 @@",
  ' import { defineTool } from "eve/tools";',
  '+import { guardOnce } from "../lib/crashtest-ledger.ts";',
].join("\n");

/** prepare_fix with one improvement (send_email, 1 → 5 stars), then the pull request open_fix_pr would open. */
export const FIX: ToolStub[] = [
  {
    id: "prepare",
    tool: "prepare_fix",
    outcome: {
      response: {
        auditId: AUDIT_ID,
        results: [{ tool: "send_email", before: 1, after: 5, strategy: "ledger-guard", improved: true, worse: false, runs: 9, eve: "1.5.0", identity: IDENTITY, identitySource: "fixer" }],
        files: ["agent/tools/send_email.ts", "agent/lib/crashtest-ledger.ts"],
        patches: [{ tool: "send_email", identity: IDENTITY, identitySource: "fixer", diff: DIFF, moreLines: 0 }],
        notes: ["Trade-off: a second legitimate call with the same identity (to, orderId) in the same turn is blocked."],
        identities: [{ tool: "send_email", identity: IDENTITY, identitySource: "fixer" }],
      },
    },
  },
  {
    id: "open-pr",
    tool: "open_fix_pr",
    outcome: {
      response: {
        auditId: AUDIT_ID,
        repository: "acme/agent",
        base: COMMIT,
        branch: `crashtest/fix-${AUDIT_ID}`,
        title: "Crash-safety fix for `send_email`",
        body: `<!-- crashtest:fix:${AUDIT_ID} -->\n## Crash-safety fix\n`,
        files: [
          { path: "agent/tools/send_email.ts", content: "// patched\n" },
          { path: "agent/lib/crashtest-ledger.ts", content: "// ledger\n" },
        ],
      },
    },
  },
];
