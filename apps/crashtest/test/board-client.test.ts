import assert from "node:assert/strict";
import { test } from "node:test";
import { BoardError, type MessageView, type TaskBatches, type TaskInBatch } from "@vercel/board";
import { createLaneTasks, releaseThreads, threadRoot } from "../agent/lib/board-client.ts";
import { batchId, lanePlan, laneChannel, type GitHubTarget } from "../agent/lib/board.ts";

// Never the team's board: a call that misses the fake goes to a closed local port and fails.
process.env.BOARD_URL = "http://127.0.0.1:9";

const AUDIT = "a0123456789ab";
const GITHUB: GitHubTarget = { owner: "ruizemanuel", repo: "crashtest", kind: "issue", number: 15 };

/** A board that holds at most `most` tasks in one write, as Vercel's holds 100 items (6 lanes and a report). */
function smallBoard(most: number) {
  const writes: { channel: string; id: string | undefined; tasks: TaskInBatch[] }[] = [];
  let made = 0;
  const board: TaskBatches = {
    tasks: {
      async createMany(channel, tasks, opts) {
        if (tasks.length > most) throw new BoardError("batch_too_large", `This batch would take more than ${most} tasks`, 400);
        writes.push({ channel, id: opts?.id, tasks });
        return tasks.map(() => ({ id: `msg_${++made}` }) as MessageView);
      },
    },
  };
  return { board, writes };
}

test("createLaneTasks writes an 8-lane plan in parts when one write cannot hold it", async () => {
  const tools = ["t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8"];
  const { board, writes } = smallBoard(6);

  assert.deepEqual(await createLaneTasks(AUDIT, lanePlan(AUDIT, tools, GITHUB), board), { lanes: 8 });

  const written = writes.flatMap((write) => write.tasks);
  assert.equal(written.length, 9, "every lane and the report are written once");
  assert.ok(writes.length >= 2, "the plan went in more than one write");
  for (const write of writes) {
    assert.equal(write.channel, laneChannel(AUDIT));
    assert.ok(write.id?.startsWith(`${batchId(AUDIT)}/`), `a part is replayable by the audit's batch id: ${write.id}`);
  }
  const report = written.at(-1);
  assert.equal(report?.labels?.role, "report", "the report is written last");
  assert.equal(report?.needs?.length, 8, "the report still needs every lane");
});

test("createLaneTasks writes a plan that fits in one write", async () => {
  const { board, writes } = smallBoard(100);
  assert.deepEqual(await createLaneTasks(AUDIT, lanePlan(AUDIT, ["send_email", "refund_payment"], GITHUB), board), { lanes: 2 });
  assert.equal(writes.length, 1);
  assert.equal(writes[0]?.tasks.length, 3);
});

/** A board that answers `me`, `threads` and `thread` from a fixed list of thread roots. */
function rootsBoard(roots: { id: string; channel: string; text: string; actor: string; deleted?: boolean }[]) {
  const queries: unknown[] = [];
  const view = (r: (typeof roots)[number]) => ({ id: r.id, channel: r.channel, text: r.text, by: { actor: r.actor }, deleted: r.deleted ?? false }) as unknown as MessageView;
  const client = {
    async me() {
      return { actor: "act_me" };
    },
    async threads(query?: { channel?: string }) {
      queries.push(query);
      return { threads: roots.filter((r) => r.channel === query?.channel).map((r) => ({ message: view(r), replies: 0, last: null })), cursor: "c" };
    },
    async thread(id: string) {
      const root = roots.find((r) => r.id === id);
      if (root === undefined) throw new BoardError("not_found", "no such thread", 404);
      return { message: view(root), replies: [], cursor: "c" };
    },
  };
  return { client: client as unknown as NonNullable<Parameters<typeof releaseThreads>[0]>, queries };
}

test("releaseThreads lists only this profile's release roots", async () => {
  const { client, queries } = rootsBoard([
    { id: "m1", channel: "crashtest/releases", text: "eve 1.7.0 published", actor: "act_me" },
    { id: "m2", channel: "crashtest/releases", text: "eve 1.8.0 published", actor: "act_other" },
    { id: "m3", channel: "crashtest/releases", text: "eve 1.9.0 is out", actor: "act_me" },
    { id: "m4", channel: "crashtest/releases", text: "eve 1.6.0 published", actor: "act_me" },
    { id: "m5", channel: "crashtest/releases", text: "eve 1.6.1 published", actor: "act_me", deleted: true },
    { id: "m6", channel: "crashtest/a0123456789ab", text: "eve 2.0.0 published", actor: "act_me" },
  ]);
  assert.deepEqual(await releaseThreads(client), [
    { id: "m1", version: "1.7.0" },
    { id: "m4", version: "1.6.0" },
  ]);
  assert.equal((queries[0] as { channel?: string }).channel, "crashtest/releases");
});

test("threadRoot reads a thread's root and whether this profile wrote it", async () => {
  const { client } = rootsBoard([
    { id: "m1", channel: "crashtest/releases", text: "eve 1.7.0 published", actor: "act_me" },
    { id: "m2", channel: "crashtest/releases", text: "eve 1.8.0 published", actor: "act_other" },
  ]);
  assert.deepEqual(await threadRoot("m1", client), { channel: "crashtest/releases", text: "eve 1.7.0 published", mine: true });
  assert.deepEqual(await threadRoot("m2", client), { channel: "crashtest/releases", text: "eve 1.8.0 published", mine: false });
  assert.equal(await threadRoot("m9", client), null);
});
