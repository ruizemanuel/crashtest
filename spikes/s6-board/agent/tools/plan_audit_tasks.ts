// SPIKE (S6): fan-out + fan-in in ONE board write: one lane task per tool plus a report task
// that needs all of them. Writes as the same profile as the board extension, so the claiming
// watch (no `from`) takes these tasks as its own.
import { board } from "@vercel/board";
import { defineTool } from "eve/tools";
import { z } from "zod";
import { laneBrief, reportBrief } from "../lib/briefs.ts";

export default defineTool({
  description:
    "Plan an audit on the board: create one lane task per tool and a report task that waits for all of them, " +
    "in one write. Safe to retry: the same auditId makes nothing new.",
  inputSchema: z.object({
    auditId: z.string().regex(/^[a-z0-9-]{1,40}$/),
    tools: z.array(z.string().min(1)).min(1).max(99),
    seconds: z.number().int().min(0).max(120).default(30),
    needsYou: z.array(z.string()).default([]),
    fail: z.array(z.string()).default([]),
  }),
  async execute({ auditId, tools, seconds, needsYou, fail }) {
    const team = board().as("crashtest");
    const channel = `crashtest/lanes/${auditId}`;
    const plan = [
      ...tools.map((tool) => ({
        key: `lane-${tool}`.slice(0, 64),
        text: laneBrief({
          kind: "lane",
          auditId,
          tool,
          seconds,
          ...(needsYou.includes(tool) ? { mode: "needs-you" as const } : {}),
          ...(fail.includes(tool) ? { mode: "fail" as const } : {}),
        }),
        labels: { role: "lane", tool },
      })),
      {
        key: "report",
        text: reportBrief({ kind: "report", auditId, tools }),
        labels: { role: "report" },
        needs: tools.map((tool) => ({ key: `lane-${tool}`.slice(0, 64) })),
      },
    ];
    const roots = await team.tasks.createMany(channel, plan, { id: `ct-audit-${auditId}` });
    return {
      channel,
      tasks: roots.map((r) => ({ id: r.id, labels: r.labels, state: r.task?.state, needs: (r.task as { needs?: string[] } | undefined)?.needs })),
    };
  },
});
