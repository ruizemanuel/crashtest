import assert from "node:assert/strict";
import { test } from "node:test";
import type { Sandbox } from "@vercel/sandbox";
import { FIND_CLONE, labBoxOf } from "../agent/lib/vercel-lab.ts";

/**
 * A sandbox shaped like `vercel/sandbox/node:24` with a git source: the home and default working directory are
 * `/vercel`, and the clone sits in `/vercel/<repo>`.
 */
function fakeSandbox() {
  const runs: { cmd: string; args?: string[]; cwd?: string; detached?: boolean }[] = [];
  const reads: { path: string; cwd?: string }[] = [];
  const writes: string[] = [];
  const sandbox = {
    name: "ct-a0123456789ab",
    async runCommand(params: { cmd: string; args?: string[]; cwd?: string; detached?: boolean }) {
      runs.push(params);
      const found = params.args?.at(-1) === FIND_CLONE;
      return { exitCode: 0, stdout: async () => (found ? "/vercel/crashtest\n" : ""), stderr: async () => "" };
    },
    async readFileToBuffer(file: { path: string; cwd?: string }) {
      reads.push(file);
      return Buffer.from("text");
    },
    async writeFiles(files: { path: string; content: string }[]) {
      writes.push(...files.map((file) => file.path));
    },
  };
  return { sandbox: sandbox as unknown as Sandbox, runs, reads, writes };
}

test("the lab box works in the clone's directory, not the sandbox home", async () => {
  const { sandbox, runs, reads, writes } = fakeSandbox();
  const box = labBoxOf(sandbox);

  await box.run("git rev-parse HEAD");
  await box.runDetached("bash .ct/jobs/setup.sh");
  await box.writeText(".git/info/exclude", "/.ct/\n");
  assert.equal(await box.readText(".ct/jobs/setup.exit"), "text");

  assert.equal(runs.filter((run) => run.args?.at(-1) === FIND_CLONE).length, 1, "the clone is looked up once");
  const work = runs.filter((run) => run.args?.at(-1) !== FIND_CLONE);
  assert.deepEqual(work, [
    { cmd: "bash", args: ["-lc", "git rev-parse HEAD"], cwd: "/vercel/crashtest" },
    { cmd: "bash", args: ["-lc", "bash .ct/jobs/setup.sh"], cwd: "/vercel/crashtest", detached: true },
  ]);
  assert.deepEqual(writes, ["/vercel/crashtest/.git/info/exclude"]);
  assert.deepEqual(reads, [{ path: "/vercel/crashtest/.ct/jobs/setup.exit" }]);
});

test("a lab without a git clone is an error before any command runs", async () => {
  const runs: unknown[] = [];
  const sandbox = {
    name: "ct-x",
    async runCommand(params: unknown) {
      runs.push(params);
      return { exitCode: 1, stdout: async () => "", stderr: async () => "" };
    },
  } as unknown as Sandbox;
  await assert.rejects(labBoxOf(sandbox).run("true"), /no git clone/);
  assert.equal(runs.length, 1);
});
