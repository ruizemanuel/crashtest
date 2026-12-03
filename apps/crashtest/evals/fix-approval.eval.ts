import { defineEval } from "eve/evals";
import { FIX, RATED_AUDIT, withFallbacks } from "./stubs.ts";

export default defineEval({
  description: "A fix parks on the pull-request approval: a denial opens nothing, an approval opens it once",
  async test(t) {
    const parked = async () => {
      const session = await t.session({ stubs: withFallbacks([...RATED_AUDIT, ...FIX]) });
      (await session.send("audit acme/agent")).expectOk();
      await session.send("fix");
      session.requireInteraction({ toolName: "open_fix_pr" });
      return session;
    };
    const [denied, approved] = await Promise.all([parked(), parked()]);

    const deniedTurn = await denied.respondAll("deny");
    deniedTurn.messageIncludes(/not (been )?(opened|created)|won't open|will not open|didn't open|did not open|denied|declined|cancel/i);
    denied.calledTool("open_fix_pr", { status: "rejected", count: 1 });
    denied.calledTool("open_fix_pr", { status: "completed", count: 0 });

    await approved.respondAll("approve");
    approved.calledTool("open_fix_pr", { status: "completed", count: 1 });
    t.succeeded();
  },
});
