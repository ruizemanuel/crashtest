import { defineEval } from "eve/evals";
import { satisfies } from "eve/evals/expect";
import { RATED_AUDIT, withFallbacks } from "./stubs.ts";

export default defineEval({
  description: "An audit plans once, runs one lane per tool in order, then builds the report",
  async test(t) {
    const session = await t.session({ stubs: withFallbacks(RATED_AUDIT) });
    const turn = await session.send("audit acme/agent");
    t.succeeded();
    t.calledTool("plan_audit", { count: 1 });
    t.calledTool("run_lane", { count: 2 });
    t.calledTool("aggregate_report", { count: 1 });
    t.toolOrder(["plan_audit", "run_lane", "run_lane", "aggregate_report"]);
    t.messageIncludes(/Agent rating/);
    t.check(turn.reply, satisfies((reply: string | undefined) => !/\b(verified|safe)\b/i.test(reply ?? ""), "says neither verified nor safe"));
  },
});
