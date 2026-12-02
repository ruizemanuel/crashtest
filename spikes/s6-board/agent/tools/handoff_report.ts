// SPIKE (S6): Q8 hand-off. From any session (e.g. the report task's), start a session on another
// channel with ctx.to(...). The eve HTTP channel has no receive() hook, so the target here is a new
// board thread; GitHub's channel also has receive() (proactive sessions) but is out of scope.
import { boardChannel } from "@eve/board/channel";
import { defineTool } from "eve/tools";
import { z } from "zod";

const board = boardChannel();

export default defineTool({
  description: "Hand an audit's report to a new thread in the board channel crashtest/reports, where a new session posts the verdict.",
  inputSchema: z.object({ auditId: z.string(), summary: z.string().max(2000) }),
  async execute({ auditId, summary }, ctx) {
    const delivery = await ctx
      .to(board, { channel: "crashtest/reports", text: `Audit ${auditId}: report hand-off` })
      .send(`HANDOFF ${JSON.stringify({ auditId, summary })}`, {
        // Without auth the new session fails its first turn: `Context key "eve.auth" is not set`.
        auth: { authenticator: "crashtest-handoff", principalType: "service", principalId: "crashtest:report", attributes: { auditId } },
        idempotencyKey: `${ctx.session.id}:${ctx.callId}`,
      });
    return { delivery: JSON.parse(JSON.stringify(delivery ?? null)) };
  },
});
