// SPIKE (S6): stands in for one crash lane. Sleeps, logs start/end, returns a fake lane result.
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { defineTool } from "eve/tools";
import { z } from "zod";

const LOG_DIR = process.env.S6_LOG_DIR ?? join(process.cwd(), ".spike");

function log(row: Record<string, unknown>) {
  mkdirSync(LOG_DIR, { recursive: true });
  appendFileSync(join(LOG_DIR, "lanes.jsonl"), `${JSON.stringify(row)}\n`);
}

export default defineTool({
  description:
    "Run the crash lane for one tool of an audit. Takes `seconds` to finish. Returns the lane result " +
    "(verdict and how many side effects fired twice). Call it once per claimed lane task.",
  inputSchema: z.object({
    auditId: z.string(),
    tool: z.string(),
    seconds: z.number().int().min(0).max(120).default(30),
  }),
  async execute({ auditId, tool, seconds }, ctx) {
    const start = Date.now();
    log({ ev: "start", auditId, tool, session: ctx.session.id, callId: ctx.callId, pid: process.pid, t: start });
    await new Promise((r) => setTimeout(r, seconds * 1000));
    const end = Date.now();
    log({ ev: "end", auditId, tool, session: ctx.session.id, callId: ctx.callId, pid: process.pid, t: end });
    const dup = tool.length % 2; // deterministic fake verdict
    return { auditId, tool, verdict: dup ? "duplicate" : "clean", duplicates: dup, ms: end - start };
  },
});
