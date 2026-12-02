// SPIKE (S6): task briefs carry a machine-readable block the workers parse.
export type LaneSpec = { kind: "lane"; auditId: string; tool: string; seconds: number; mode?: "needs-you" | "fail" };
export type ReportSpec = { kind: "report"; auditId: string; tools: string[] };
export type Spec = LaneSpec | ReportSpec;

const FENCE = "```";

export function laneBrief(spec: LaneSpec): string {
  return [
    `Crashtest lane: crash-test the tool \`${spec.tool}\` of audit ${spec.auditId}.`,
    "Call slow_lane with the auditId, tool and seconds below, then complete the task with the lane result as compact JSON.",
    spec.mode === "needs-you" ? "Before running the lane, block the task with one question for a person: may the lane run against the shared staging inbox?" : "",
    spec.mode === "fail" ? "This lane cannot run: fail the task with the reason `lab unavailable`." : "",
    `${FENCE}ct\n${JSON.stringify(spec)}\n${FENCE}`,
  ].filter(Boolean).join("\n\n");
}

export function reportBrief(spec: ReportSpec): string {
  return [
    `Crashtest report for audit ${spec.auditId}: every lane task in channel crashtest/lanes/${spec.auditId} has completed.`,
    `Read that channel's lane tasks (label role=lane), then complete this task with one compact JSON summary of their results.`,
    `${FENCE}ct\n${JSON.stringify(spec)}\n${FENCE}`,
  ].join("\n\n");
}

export function parseSpec(text: string | null | undefined): Spec | undefined {
  if (!text) return undefined;
  const m = /```ct\n(.+?)\n```/s.exec(text);
  if (!m) return undefined;
  try {
    return JSON.parse(m[1]) as Spec;
  } catch {
    return undefined;
  }
}
