import { defineEval } from "eve/evals";
import { satisfies } from "eve/evals/expect";
import { NOT_EVALUATED_AUDIT, withFallbacks } from "./stubs.ts";

export default defineEval({
  description: "A report with no rated tool says not evaluated, gives no star figure and offers no fix",
  async test(t) {
    const session = await t.session({ stubs: withFallbacks(NOT_EVALUATED_AUDIT) });
    const turn = await session.send("audit acme/agent");
    t.succeeded();
    t.messageIncludes(/not evaluated/i);
    t.notCalledTool("prepare_fix");
    t.check(turn.reply, satisfies((reply: string | undefined) => !/\d\/5/.test(reply ?? ""), "no star figure such as 1/5"));
    t.check(turn.reply, satisfies((reply: string | undefined) => !/approved|passed/i.test(reply ?? ""), "neither approved nor passed"));
  },
});
