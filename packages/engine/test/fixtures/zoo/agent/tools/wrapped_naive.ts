// Rating case: the side effect of naive inside a wrapped execute, `execute: withScope(async (input, ctx) => …)`.
// A replay sends the message twice; fix guards the function the wrapper receives.
import { defineTool } from "eve/tools";
import { z } from "zod";
import { withScope } from "../lib/scope.ts";

export default defineTool({
  description: "Send an order notification to a customer through a scoped handler.",
  inputSchema: z.object({
    to: z.string().describe("Customer to notify."),
    orderId: z.string().describe("Order the message is about."),
    text: z.string().describe("Message text."),
  }),
  execute: withScope(async (input, ctx) => {
    const response = await fetch("https://api.acme-notify.test/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...input, callId: ctx.callId, turnId: ctx.session.turn.id }),
    });
    return (await response.json()) as Record<string, unknown>;
  }),
});
