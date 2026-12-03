// The release canary's daily watch: it reads eve's published versions from npm and opens one release thread on the
// board per stable version above 1.5.0 that has none yet (at most 3 a day), where the agent runs the canary. The
// threads are the record of versions seen, so a repeated run opens nothing new.
import { boardChannel } from "@eve/board/channel";
import { defineSchedule } from "eve/schedules";
import { CANARY_CHANNEL, releaseWatchPlan } from "../lib/canary.ts";

const board = boardChannel();

export default defineSchedule({
  cron: "0 13 * * *",
  async run({ to, waitUntil, appAuth }) {
    let published: string[];
    try {
      const response = await fetch("https://registry.npmjs.org/eve", { headers: { accept: "application/vnd.npm.install-v1+json" } });
      if (!response.ok) throw new Error(`npm answered ${response.status}`);
      const body = (await response.json()) as { versions?: Record<string, unknown> };
      published = Object.keys(body.versions ?? {});
    } catch (err) {
      console.error(`[eve-release-watch] could not read eve's versions from npm: ${(err as Error).message}`);
      return;
    }
    const { releaseThreads } = await import("../lib/board-client.ts");
    const seen = (await releaseThreads()).map((thread) => thread.version);
    for (const entry of releaseWatchPlan(published, seen)) {
      waitUntil(to(board, { channel: CANARY_CHANNEL, text: entry.text }).send(entry.message, { auth: appAuth, idempotencyKey: entry.idempotencyKey }));
    }
  },
});
