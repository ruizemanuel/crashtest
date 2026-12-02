// SPIKE (S6): scripted model. Plays three roles, decided from what the session can see:
// - lane/report worker: the session holds a claimed board task (complete_task is offered)
// - coordinator: an eve HTTP session driven by one-line commands (CALL / PLAN / CREATE)
import type { MockModelRequest, MockModelResponse } from "eve/evals";
import { parseSpec } from "./briefs.ts";

type Out = MockModelResponse | string;

const has = (req: MockModelRequest, suffix: string) => req.tools.some((t) => t.name === suffix || t.name.endsWith(`__${suffix}`));
const toolName = (req: MockModelRequest, suffix: string) =>
  req.tools.find((t) => t.name === suffix || t.name.endsWith(`__${suffix}`))?.name ?? `board__${suffix}`;
const short = (v: unknown) => JSON.stringify(v).slice(0, 900);

function lastTask(req: MockModelRequest): string | undefined {
  let id: string | undefined;
  for (const m of req.messages) {
    const all = m.text.matchAll(/You claimed board task #(\S+?) in channel/g);
    for (const x of all) id = x[1];
  }
  return id;
}

function worker(req: MockModelRequest): Out {
  const spec = [...req.userMessages].reverse().map(parseSpec).find(Boolean);
  const last = req.messages.at(-1);
  const results = req.toolResults;
  const prev = results.at(-1);
  const taskId = lastTask(req);
  if (!spec) return "I hold a task whose brief I can't parse.";

  if (last?.role !== "tool") {
    // A new wake in this task's session.
    if (spec.kind === "report") {
      return { toolCalls: [{ name: toolName(req, "read"), input: { channel: `crashtest/lanes/${spec.auditId}`, label: ["role=lane"], limit: 50 } }] };
    }
    if (spec.mode === "fail") return { toolCalls: [{ name: toolName(req, "fail_task"), input: { reason: "lab unavailable" } }] };
    if (spec.mode === "needs-you") {
      const blockedBefore = results.some((r) => r.name.endsWith("block_task"));
      if (!blockedBefore) {
        return {
          text: "I need a person's answer before this lane can run.",
          toolCalls: [{ name: toolName(req, "block_task"), input: { reason: "May the lane run against the shared staging inbox? I recommend yes.", kind: "needs_input" } }],
        };
      }
      return { toolCalls: [{ name: toolName(req, "read"), input: { id: taskId } }] };
    }
    return { toolCalls: [{ name: "slow_lane", input: { auditId: spec.auditId, tool: spec.tool, seconds: spec.seconds } }] };
  }

  // Mid-turn: react to the last tool result.
  const n = prev?.name ?? "";
  if (n === "slow_lane") {
    return { toolCalls: [{ name: toolName(req, "complete_task"), input: { result: short(prev?.output) } }] };
  }
  if (n.endsWith("read") && spec.kind === "report") {
    const out = prev?.output as { threads?: Array<{ message: { id: string; labels: Record<string, string>; task?: { state: string; result: string | null } } }> };
    const lanes = (out?.threads ?? []).map((t) => ({ id: t.message.id, tool: t.message.labels.tool, state: t.message.task?.state, result: t.message.task?.result }));
    return { toolCalls: [{ name: toolName(req, "complete_task"), input: { result: short({ auditId: spec.auditId, lanes }) } }] };
  }
  if (n.endsWith("read") && spec.kind === "lane") {
    const out = prev?.output as { replies?: Array<{ author: string; text: string }> };
    const human = (out?.replies ?? []).filter((r) => !/crashtest/.test(r.author)).at(-1);
    return { toolCalls: [{ name: "slow_lane", input: { auditId: spec.auditId, tool: spec.tool, seconds: 2, ...(human ? {} : {}) } }], text: `Answer found: ${human?.text ?? "(none)"}` };
  }
  if (n.endsWith("complete_task")) return `Settled: completed. ${short(prev?.output)}`;
  if (n.endsWith("fail_task")) return `Settled: failed. ${short(prev?.output)}`;
  if (n.endsWith("block_task")) return "Question for a person: may the lane run against the shared staging inbox? I recommend yes. Reply in this thread; the task's owner then unblocks it.";
  return `Unexpected tool result from ${n}: ${short(prev?.output)}`;
}

function coordinator(req: MockModelRequest): Out {
  const last = req.messages.at(-1);
  const cmd = req.lastUserMessage ?? "";
  if (last?.role === "tool") {
    const created = req.toolResults.filter((r) => r.name === "eve__tool" || r.name.endsWith("create_task"));
    if (/^CREATE /.test(cmd)) {
      const spec = JSON.parse(cmd.slice(7)) as { auditId: string; tools: string[] };
      const lanes = created.slice(-spec.tools.length).map((r) => (r.output as { id?: string })?.id).filter(Boolean) as string[];
      const reportMade = created.some((r) => (r.output as { labels?: Record<string, string> })?.labels?.role === "report");
      if (!reportMade && lanes.length === spec.tools.length) {
        return {
          toolCalls: [{
            name: "eve__tool",
            input: { name: "board__create_task", input: { channel: `crashtest/lanes/${spec.auditId}`, text: `report for ${spec.auditId}\n\n\`\`\`ct\n${JSON.stringify({ kind: "report", auditId: spec.auditId, tools: spec.tools })}\n\`\`\``, labels: { role: "report" }, needs: lanes } },
          }],
        };
      }
    }
    return `RESULT ${short(req.toolResults.at(-1)?.output)}`;
  }
  // A conversational watch woke this session for a person's reply in a blocked task's thread.
  const replied = req.messages.map((m) => /replied in thread #(\S+?) \(message/.exec(m.text)?.[1]).filter(Boolean).at(-1);
  if (replied && !/^(CALL|PLAN|CREATE|TOOLS|HANDOFF)/.test(cmd)) {
    return { toolCalls: [{ name: "unblock_lane", input: { id: replied } }] };
  }
  if (/^CALL /.test(cmd)) {
    const { name, input } = JSON.parse(cmd.slice(5)) as { name: string; input: unknown };
    const direct = req.tools.some((t) => t.name === name);
    return { toolCalls: [direct ? { name, input } : { name: "eve__tool", input: { name, input } }] };
  }
  if (/^PLAN /.test(cmd)) return { toolCalls: [{ name: "plan_audit_tasks", input: JSON.parse(cmd.slice(5)) }] };
  if (/^CREATE /.test(cmd)) {
    const spec = JSON.parse(cmd.slice(7)) as { auditId: string; tools: string[]; seconds?: number };
    return {
      toolCalls: spec.tools.map((tool) => ({
        name: "eve__tool",
        input: { name: "board__create_task", input: { channel: `crashtest/lanes/${spec.auditId}`, text: `lane ${tool}\n\n\`\`\`ct\n${JSON.stringify({ kind: "lane", auditId: spec.auditId, tool, seconds: spec.seconds ?? 30 })}\n\`\`\``, labels: { role: "lane", tool } } },
      })),
    };
  }
  if (/^TOOLS$/.test(cmd)) return `TOOLS ${req.tools.map((t) => t.name).join(",")}`;
  if (/^HANDOFF /.test(cmd)) {
    const { auditId, summary } = JSON.parse(cmd.slice(8)) as { auditId: string; summary: string };
    return `Verdict for audit ${auditId} (handed off): ${summary}`;
  }
  return `Unknown command: ${cmd.slice(0, 80)}`;
}

export function respond(req: MockModelRequest): Out {
  // After a settle tool runs, the task tools disappear within the same turn, so also look for the claim context.
  return has(req, "complete_task") || lastTask(req) !== undefined ? worker(req) : coordinator(req);
}
