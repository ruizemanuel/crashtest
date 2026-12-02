import assert from "node:assert/strict";
import { test } from "node:test";
import { BoardError, type MessageView, type TaskBatches, type TaskInBatch } from "@vercel/board";
import { createLaneTasks } from "../agent/lib/board-client.ts";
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
