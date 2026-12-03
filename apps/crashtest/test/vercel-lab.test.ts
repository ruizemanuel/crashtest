import assert from "node:assert/strict";
import { test } from "node:test";
import type { Sandbox } from "@vercel/sandbox";
import { LAB_INSTALL_POLICY } from "../agent/lib/lab.ts";
import { BASH_ARGS, cloneLookup, LAB_IMAGE, LAB_TIMEOUT_MS, labBoxOf, labUsageOf, sandboxCreateParams, UNKNOWN_LAB_CPU_MS } from "../agent/lib/vercel-lab.ts";

type Run = { cmd: string; args?: string[]; cwd?: string; detached?: boolean };

/**
 * A sandbox shaped like `vercel/sandbox/node:24` with a git source: the home and default working directory are
 * `/vercel`, and the clone sits in `/vercel/<repo>`. `given` is its tags (null: none), `lookupExit` the exit code of
 * the clone lookup.
 */
function fakeSandbox(given: Record<string, string> | null = { clone: "crashtest" }, lookupExit = 0) {
  const tags = given ?? undefined;
  const runs: Run[] = [];
  const reads: { path: string; cwd?: string }[] = [];
  const writes: string[] = [];
  const sandbox = {
    name: "ct-a0123456789ab",
    tags,
    async runCommand(params: Run) {
      runs.push(params);
      const lookup = params.args?.at(-1) === cloneLookup(tags?.clone ?? "");
      return {
        exitCode: lookup ? lookupExit : 0,
        stdout: async () => (lookup && lookupExit === 0 ? "/vercel/crashtest\n" : ""),
        stderr: async () => "",
      };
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

test("the lab box finds its clone by tag and runs commands without profiles", async () => {
  const { sandbox, runs, reads, writes } = fakeSandbox();
  const box = labBoxOf(sandbox);

  await box.run("git rev-parse HEAD");
  await box.runDetached("bash .ct/jobs/setup.sh");
  await box.writeText(".git/info/exclude", "/.ct/\n");
  assert.equal(await box.readText(".ct/jobs/setup.exit"), "text");

  assert.deepEqual(runs, [
    { cmd: "bash", args: [...BASH_ARGS, cloneLookup("crashtest")] },
    { cmd: "bash", args: [...BASH_ARGS, "git rev-parse HEAD"], cwd: "/vercel/crashtest" },
    { cmd: "bash", args: [...BASH_ARGS, "bash .ct/jobs/setup.sh"], cwd: "/vercel/crashtest", detached: true },
  ]);
  assert.deepEqual(BASH_ARGS, ["--noprofile", "--norc", "-c"]);
  assert.equal(cloneLookup("crashtest"), `cd "$HOME"/'crashtest' && [ -d .git ] && pwd`);
  assert.deepEqual(writes, ["/vercel/crashtest/.git/info/exclude"]);
  assert.deepEqual(reads, [{ path: "/vercel/crashtest/.ct/jobs/setup.exit" }]);
});

test("a lab without a usable clone tag is an error before any command runs", async () => {
  const cases: (Record<string, string> | null)[] = [null, {}, { clone: ".." }, { clone: "." }, { clone: "a/b" }, { clone: "$(id)" }];
  for (const tags of cases) {
    const { sandbox, runs } = fakeSandbox(tags);
    await assert.rejects(labBoxOf(sandbox).run("true"), /no usable clone tag/, JSON.stringify(tags));
    assert.equal(runs.length, 0, JSON.stringify(tags));
  }
});

test("a lab whose tagged clone is missing is a LabCloneError", async () => {
  const { sandbox, runs } = fakeSandbox({ clone: "crashtest" }, 1);
  await assert.rejects(labBoxOf(sandbox).run("true"), (err: unknown) => err instanceof Error && err.name === "LabCloneError" && /no git clone at \$HOME\/crashtest/.test(err.message));
  assert.equal(runs.length, 1);
});

test("create tags the sandbox with its clone, owner and repository", () => {
  const spec = {
    name: "ct-a0123456789ab",
    gitUrl: "https://github.com/ruizemanuel/crashtest.git",
    revision: null,
    networkPolicy: LAB_INSTALL_POLICY,
    cloneDir: "crashtest",
    tags: { owner: "ruizemanuel", repo: "crashtest" },
  };
  const expected = {
    name: "ct-a0123456789ab",
    source: { type: "git", url: "https://github.com/ruizemanuel/crashtest.git", depth: 1 },
    image: LAB_IMAGE,
    resources: { vcpus: 4 },
    timeout: LAB_TIMEOUT_MS,
    persistent: true,
    networkPolicy: LAB_INSTALL_POLICY,
    tags: { clone: "crashtest", owner: "ruizemanuel", repo: "crashtest" },
  };
  assert.deepEqual(sandboxCreateParams(spec), expected);
  // The clone tag is the agent's own: a tag of the same name in `tags` never replaces it.
  assert.equal(sandboxCreateParams({ ...spec, tags: { clone: "other" } }).tags.clone, "crashtest");
  assert.deepEqual(sandboxCreateParams({ ...spec, revision: "abc1234" }), { ...expected, source: { ...expected.source, revision: "abc1234" } });
});

test("labUsageOf reads CPU and the owner and repo tags", () => {
  const usage = labUsageOf({ name: "ct-a1", createdAt: 5, totalActiveCpuDurationMs: 1000, tags: { clone: "x", owner: "acme", repo: "agent" } });
  assert.deepEqual(usage, { name: "ct-a1", createdAt: 5, cpuMs: 1000, owner: "acme", repo: "agent" });
});

test("labUsageOf counts a lab without reported CPU as 8 minutes", () => {
  const usage = labUsageOf({ name: "ct-a2", createdAt: 7 });
  assert.equal(UNKNOWN_LAB_CPU_MS, 480_000);
  assert.deepEqual(usage, { name: "ct-a2", createdAt: 7, cpuMs: 480_000, owner: null, repo: null });
});

test("labUsageOf counts a lab still running as at least 8 minutes, whatever it reports so far", () => {
  for (const status of ["pending", "running", "stopping", "snapshotting"] as const) {
    assert.equal(labUsageOf({ name: "ct-a3", createdAt: 1, status, totalActiveCpuDurationMs: 0 }).cpuMs, 480_000, status);
  }
  assert.equal(labUsageOf({ name: "ct-a3", createdAt: 1, status: "running", totalActiveCpuDurationMs: 600_000 }).cpuMs, 600_000, "more than 8 minutes is kept");
  assert.equal(labUsageOf({ name: "ct-a3", createdAt: 1, status: "stopped", totalActiveCpuDurationMs: 0 }).cpuMs, 0, "a stopped lab counts what it reports");
});
