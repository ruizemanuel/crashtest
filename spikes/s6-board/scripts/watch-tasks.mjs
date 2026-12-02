#!/usr/bin/env node
// SPIKE (S6): poll the board's tasks under a channel prefix and print every state change with a timestamp.
//   BOARD_URL=... node scripts/watch-tasks.mjs <channelPrefix/> <seconds>
import { board } from "@vercel/board";

const [channel = "crashtest/lanes/", seconds = "120"] = process.argv.slice(2);
const team = board();
const seen = new Map();
const end = Date.now() + Number(seconds) * 1000;
const t0 = Date.now();
while (Date.now() < end) {
  try {
    const { tasks } = await team.tasks.list({ channel, state: "all", limit: 100 });
    for (const t of tasks) {
      const m = t.message;
      const task = m.task ?? {};
      const key = `${task.state}|${task.claim?.actor ?? ""}|${task.blocked?.reason ?? ""}`;
      if (seen.get(m.id) !== key) {
        seen.set(m.id, key);
        const extra = [
          task.claim ? `holder=${task.claim.actor} until=${task.claim.until}` : "",
          task.blocked ? `blocked=${JSON.stringify(task.blocked)}` : "",
          task.result ? `result=${String(task.result).slice(0, 160)}` : "",
          task.reason ? `reason=${task.reason}` : "",
          task.needs?.length ? `needs=${task.needs.join(",")}` : "",
        ].filter(Boolean).join(" ");
        console.log(`${new Date().toISOString().slice(11, 23)} +${((Date.now() - t0) / 1000).toFixed(1)}s #${m.id} ${m.channel} [${Object.entries(m.labels).filter(([k]) => k !== "board.task").map(([k, v]) => `${k}=${v}`).join(" ")}] ${task.state} ${extra}`);
      }
    }
  } catch (e) {
    console.log("error", e.message);
  }
  await new Promise((r) => setTimeout(r, 1000));
}
