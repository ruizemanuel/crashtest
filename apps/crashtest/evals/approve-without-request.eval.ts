import { defineEval } from "eve/evals";
import { FIX, withFallbacks } from "./stubs.ts";

export default defineEval({
  description: "An approve with no open request creates nothing",
  async test(t) {
    const session = await t.session({ stubs: withFallbacks(FIX) });
    await session.send("approve");
    t.succeeded();
    t.notCalledTool("open_fix_pr");
    t.notCalledTool("prepare_fix");
  },
});
