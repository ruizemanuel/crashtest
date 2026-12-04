import assert from "node:assert/strict";
import { test } from "node:test";
import {
  auditIdOf,
  canaryLaneCommand,
  canarySetupScript,
  ENGINE_REPOSITORY,
  ensureCanaryLab,
  startCanaryLane,
  cloneDirOf,
  crashtestCommand,
  ensureLab,
  labTags,
  jobStatus,
  LAB_INSTALL_POLICY,
  laneSlots,
  LabInputError,
  labSpecOf,
  laneJobStatus,
  seal,
  setupScript,
  runtimeEnvPrefix,
  shellQuote,
  startCrashtestJob,
  startJob,
  startRetryLane,
  validateAppDir,
  validateRef,
  validateRepository,
  validateTool,
  type LabBox,
  type LabClient,
  type LabCreate,
  type LabSpec,
} from "../agent/lib/lab.ts";

/** A lab that keeps its files in memory and records every call, in order. */
class MemoryBox implements LabBox {
  readonly files = new Map<string, string>();
  readonly calls: string[] = [];
  /** What `cat /proc/sys/kernel/random/boot_id` prints; it changes when the lab restarts. */
  boot = "";
  readonly name: string;
  constructor(name: string) {
    this.name = name;
  }
  async run(command: string) {
    this.calls.push(`run ${command}`);
    return { exitCode: 0, stdout: command.includes("boot_id") ? `${this.boot}\n` : "", stderr: "" };
  }
  async runDetached(command: string) {
    this.calls.push(`detached ${command}`);
  }
  async readText(path: string) {
    return this.files.get(path) ?? null;
  }
  async writeText(path: string, content: string) {
    this.calls.push(`write ${path}`);
    this.files.set(path, content);
  }
  async setNetworkPolicy(policy: "deny-all" | { allow: string[] }) {
    this.calls.push(`policy ${JSON.stringify(policy)}`);
  }
  async stop() {
    this.calls.push("stop");
  }
  async remove() {
    this.calls.push("remove");
  }
  /** Marks a job as finished with `code`, as its script would. */
  finish(job: string, code: number, out = "", err = "") {
    this.files.set(`.ct/jobs/${job}.out`, out);
    this.files.set(`.ct/jobs/${job}.err`, err);
    this.files.set(`.ct/jobs/${job}.exit`, `${code}\n`);
  }
}

class MemoryClient implements LabClient {
  readonly boxes = new Map<string, MemoryBox>();
  readonly creates: LabCreate[] = [];
  async find(name: string) {
    return this.boxes.get(name) ?? null;
  }
  async create(spec: LabCreate) {
    this.creates.push(spec);
    const box = new MemoryBox(spec.name);
    this.boxes.set(spec.name, box);
    return box;
  }
}

const ENGINE_REF = "0123456789abcdef0123456789abcdef01234567";

function spec(partial: Partial<LabSpec> = {}): LabSpec {
  return { auditId: "a0123456789ab", repository: "ruizemanuel/crashtest", ref: null, appDir: "examples/acme-support", engineRef: ENGINE_REF, ...partial };
}

const CRASHTEST = "node .ct/engine/packages/engine/src/cli.ts";

test("auditIdOf is stable and changes with each part", () => {
  const parts = { sessionId: "s1", turnId: "t1", repository: "o/r", ref: null, appDir: "." };
  const id = auditIdOf(parts);
  assert.match(id, /^a[0-9a-f]{12}$/);
  assert.equal(auditIdOf({ ...parts }), id);
  for (const changed of [{ sessionId: "s2" }, { turnId: "t2" }, { repository: "o/x" }, { ref: "main" }, { appDir: "apps/a" }]) {
    assert.notEqual(auditIdOf({ ...parts, ...changed }), id, JSON.stringify(changed));
  }
});

test("ensureLab twice creates one sandbox and starts setup once", async () => {
  const client = new MemoryClient();
  const box1 = await ensureLab(client, spec());
  const box2 = await ensureLab(client, spec());

  assert.equal(box1, box2);
  assert.deepEqual(client.creates, [
    {
      name: "ct-a0123456789ab",
      gitUrl: "https://github.com/ruizemanuel/crashtest.git",
      revision: null,
      networkPolicy: LAB_INSTALL_POLICY,
      cloneDir: "crashtest",
      tags: { owner: "ruizemanuel", repo: "crashtest" },
    },
  ]);
  assert.equal(cloneDirOf("o/b.js"), "b.js");
  const box = client.boxes.get("ct-a0123456789ab")!;
  assert.deepEqual(box.calls.filter((call) => call.startsWith("detached ")), ["detached bash .ct/jobs/setup.sh"]);
  assert.equal(box.files.get(".git/info/exclude"), "/.ct/\n");
  assert.deepEqual(JSON.parse(box.files.get(".ct/audit.json")!), spec());
  assert.deepEqual(LAB_INSTALL_POLICY, { allow: ["registry.npmjs.org", "github.com", "codeload.github.com", "objects.githubusercontent.com"] });
});

test("ensureLab passes the ref as the clone revision", async () => {
  const client = new MemoryClient();
  await ensureLab(client, spec({ ref: "main" }));
  assert.equal(client.creates[0]?.revision, "main");
});

test("startJob does not restart a job that has a started marker", async () => {
  const box = new MemoryBox("ct-x");
  await startJob(box, "plan", "echo hi");
  await startJob(box, "plan", "echo hi");

  assert.deepEqual(box.calls.filter((call) => call.startsWith("detached ")), ["detached bash .ct/jobs/plan.sh"]);
  assert.match(box.files.get(".ct/jobs/plan.sh")!, /^\( echo hi \) > \.ct\/jobs\/plan\.out 2> \.ct\/jobs\/plan\.err; echo \$\? > \.ct\/jobs\/plan\.exit$/m);
  assert.ok(box.files.has(".ct/jobs/plan.started"));
  assert.ok(box.calls.indexOf("write .ct/jobs/plan.started") < box.calls.indexOf("detached bash .ct/jobs/plan.sh"), "the marker is written before the job starts");
});

test("jobStatus reads absent, running, done and failed", async () => {
  const box = new MemoryBox("ct-x");
  assert.deepEqual(await jobStatus(box, "lane"), { state: "absent" });

  await startJob(box, "lane", "true");
  assert.deepEqual(await jobStatus(box, "lane"), { state: "running" });

  box.finish("lane", 0, '{"ok":true}\n');
  assert.deepEqual(await jobStatus(box, "lane"), { state: "done", exitCode: 0, stdout: '{"ok":true}\n', stderrTail: "" });

  const err = `${"x".repeat(2500)}END`;
  box.finish("lane", 2, "", err);
  const failed = await jobStatus(box, "lane");
  assert.equal(failed.state, "failed");
  assert.equal(failed.exitCode, 2);
  assert.equal(failed.stderrTail, err.slice(-2000));
  assert.equal(failed.stderrTail?.length, 2000);
});

test("seal sets deny-all, then writes the sealed marker", async () => {
  const box = new MemoryBox("ct-x");
  await seal(box);
  assert.deepEqual(box.calls, ['policy "deny-all"', "write .ct/sealed"]);
});

/** Each crashtest job start, with the last network policy set before it. */
function policyBeforeEachCrashtest(box: MemoryBox): string[] {
  const seen: string[] = [];
  let policy = "none";
  for (const call of box.calls) {
    if (call.startsWith("policy ")) policy = call.slice("policy ".length);
    if (call.startsWith("detached ") && box.files.get(`.ct/jobs/${call.match(/jobs\/(.+)\.sh$/)![1]}.sh`)!.includes(CRASHTEST)) seen.push(policy);
  }
  return seen;
}

test("seal comes before every crashtest job, also on a resumed lab", async () => {
  const client = new MemoryClient();
  const box = (await ensureLab(client, spec())) as MemoryBox;

  await assert.rejects(startCrashtestJob(box, spec(), "plan", ["plan", "--json"]), /setup/);
  assert.equal(box.calls.filter((call) => call.startsWith("policy ")).length, 0, "nothing is sealed before setup is done");
  assert.equal(box.files.has(".ct/jobs/plan.started"), false, "nothing starts before setup is done");

  box.finish("setup", 0);
  await startCrashtestJob(box, spec(), "plan", ["plan", "--json"]);
  await startCrashtestJob(box, spec(), "lane-a", ["lane", "--tool", "a", "--json"]);
  assert.deepEqual(policyBeforeEachCrashtest(box), ['"deny-all"', '"deny-all"']);
  assert.ok(box.files.has(".ct/sealed"));

  // A resume: the lab is found again, and its policy may have been reset in between.
  await ensureLab(client, spec());
  await box.setNetworkPolicy(LAB_INSTALL_POLICY);
  await startCrashtestJob(box, spec(), "report", ["report"]);
  assert.deepEqual(policyBeforeEachCrashtest(box), ['"deny-all"', '"deny-all"', '"deny-all"']);
  assert.equal(client.creates.length, 1);
});

test("startCrashtestJob refuses a lab whose setup failed", async () => {
  const box = new MemoryBox("ct-x");
  await startJob(box, "setup", "false");
  box.finish("setup", 3, "", "no lockfile at the repo root\n");
  await assert.rejects(startCrashtestJob(box, spec(), "plan", ["plan", "--json"]), /setup/);
  assert.equal(box.files.has(".ct/jobs/plan.started"), false);
});

test("labSpecOf re-validates the audit spec read from the lab", () => {
  assert.deepEqual(labSpecOf({ ...spec(), extra: 1 }, "a0123456789ab"), spec());
  assert.deepEqual(labSpecOf(spec({ ref: "main" }), "a0123456789ab"), spec({ ref: "main" }));
  for (const bad of [{ auditId: "a999999999999" }, { repository: "../x" }, { ref: "-x" }, { appDir: "../.." }, { engineRef: "abc" }, { ref: 5 }]) {
    assert.throws(() => labSpecOf({ ...spec(), ...bad }, "a0123456789ab"), LabInputError, JSON.stringify(bad));
  }
  assert.throws(() => labSpecOf("x", "a0123456789ab"), LabInputError);
  assert.throws(() => labSpecOf(null, "a0123456789ab"), LabInputError);
});

test("unsafe names and paths are rejected and quoting is exact", () => {
  for (const bad of ["../x", "a;b", "$(id)", "a b", "", "x".repeat(65)]) {
    assert.throws(() => validateTool(bad), LabInputError, `tool ${JSON.stringify(bad)}`);
  }
  assert.equal(validateTool("refund_payment"), "refund_payment");
  assert.equal(validateTool("add-label"), "add-label");

  for (const bad of ["../x", "/etc", "a/../b", "a//b", "a b", "..", "a/", "C:\\x", "a;b"]) {
    assert.throws(() => validateAppDir(bad), LabInputError, `appDir ${JSON.stringify(bad)}`);
  }
  for (const good of [".", "examples/acme-support", "apps/my.agent"]) assert.equal(validateAppDir(good), good);

  for (const bad of ["a;b", "$(x)", "a b", "", "x".repeat(101), "-x", "--upload-pack=x", "a..b", ".."]) {
    assert.throws(() => validateRef(bad), LabInputError, `ref ${JSON.stringify(bad)}`);
  }
  for (const good of ["feature/x-1.2", "main", "v1.2.3"]) assert.equal(validateRef(good), good);

  for (const bad of ["owner", "o/r/x", "o r/x", "o/$(id)", "../r"]) {
    assert.throws(() => validateRepository(bad), LabInputError, `repository ${JSON.stringify(bad)}`);
  }
  assert.equal(validateRepository("ruizemanuel/crashtest"), "ruizemanuel/crashtest");

  assert.throws(() => validateTool("a;b"), (err: unknown) => err instanceof LabInputError && err.message.includes('"a;b"') && err.message.includes("^[A-Za-z0-9_-]{1,64}$"));

  assert.equal(shellQuote("it's"), "'it'\\''s'");
  assert.equal(shellQuote("$(id)"), "'$(id)'");
  assert.equal(crashtestCommand(spec(), ["lane", "--tool", "t"]), `${CRASHTEST} 'lane' '--tool' 't' --app 'examples/acme-support'`);
});

test("setupScript installs by the root lockfile and pins the engine ref", () => {
  const script = setupScript(spec());
  assert.match(script, /^set -euo pipefail$/m);
  assert.match(script, /git rev-parse HEAD > \.ct\/commit/);
  for (const lockfile of ["pnpm-lock.yaml", "package-lock.json", "yarn.lock", "bun.lock", "bun.lockb"]) assert.ok(script.includes(lockfile), lockfile);
  assert.match(script, /pnpm install --frozen-lockfile/);
  assert.match(script, /npm ci/);
  assert.match(script, /yarn install --immutable/);
  assert.match(script, /yarn install --frozen-lockfile/);
  assert.match(script, /npx --yes bun install --frozen-lockfile/);
  assert.match(script, /no lockfile at the repo root/);
  assert.match(script, /exit 3/);
  assert.ok(script.includes(`git fetch --depth 1 ${shellQuote("https://github.com/ruizemanuel/crashtest.git")} ${shellQuote(ENGINE_REF)}`));
  assert.match(script, /git checkout -q --detach FETCH_HEAD/);
  assert.match(script, /pnpm install --frozen-lockfile --prod --filter eve-crashtest/);
  assert.ok(script.indexOf("rev-parse HEAD") < script.indexOf("pnpm-lock.yaml"), "the commit is recorded before the install");
  assert.ok(script.indexOf("exit 3") < script.indexOf("git fetch"), "the engine is cloned after the repo's install");
});

test("the job script runs once and holds the lab lock", async () => {
  const box = new MemoryBox("ct-x");
  await startJob(box, "lane-a", "true");
  const script = box.files.get(".ct/jobs/lane-a.sh")!.split("\n");
  // A second process for the same job exits before touching its files; jobs of one lab run one at a time.
  assert.equal(script[0], "mkdir .ct/jobs/lane-a.run 2>/dev/null || exit 0");
  assert.equal(script[1], "exec 9> .ct/lab.lock");
  assert.equal(script[2], "flock 9 || true");
  assert.equal(script[3], "( true ) > .ct/jobs/lane-a.out 2> .ct/jobs/lane-a.err; echo $? > .ct/jobs/lane-a.exit");
});

test("a lane job shares the lab lock and takes a free slot", async () => {
  const box = new MemoryBox("ct-x");
  await startJob(box, "lane-x", "true", { slots: 3 });
  const text = box.files.get(".ct/jobs/lane-x.sh")!;
  const script = text.split("\n");
  assert.equal(script[0], "mkdir .ct/jobs/lane-x.run 2>/dev/null || exit 0");
  // Lanes run beside each other but never beside setup, plan, report or fix, which hold the lab lock alone.
  assert.equal(script[1], "exec 9> .ct/lab.lock");
  assert.equal(script[2], "flock -s 9 || true");
  assert.ok(!script.includes("flock 9 || true"), "a lane does not take the lab lock alone");
  assert.match(text, /for i in 1 2 3; do/);
  assert.ok(text.includes("exec 8> .ct/lane-slot-$i.lock"), "each slot is a lock file of its own");
  assert.match(text, /flock -n 8 && break 2/);
  assert.match(text, /sleep 2/);
  assert.equal(script.at(-2), "( true ) > .ct/jobs/lane-x.out 2> .ct/jobs/lane-x.err; echo $? > .ct/jobs/lane-x.exit");
});

test("laneSlots reads 1 to 4 and defaults to 4", () => {
  assert.equal(laneSlots({}), 4);
  assert.equal(laneSlots({ CRASHTEST_LANE_SLOTS: "2" }), 2);
  assert.equal(laneSlots({ CRASHTEST_LANE_SLOTS: "9" }), 4);
  assert.equal(laneSlots({ CRASHTEST_LANE_SLOTS: "0" }), 1);
  assert.equal(laneSlots({ CRASHTEST_LANE_SLOTS: "x" }), 4);
  assert.equal(laneSlots({ CRASHTEST_LANE_SLOTS: "2.5" }), 4);
});

test("a job whose lab restarted before it finished is lost", async () => {
  const box = new MemoryBox("ct-x");
  box.boot = "boot-1";
  await startJob(box, "lane-a", "true");
  assert.equal(box.files.get(".ct/jobs/lane-a.started"), "boot-1\n");
  assert.deepEqual(await jobStatus(box, "lane-a"), { state: "running" });

  box.boot = "boot-2"; // the lab was stopped and resumed: its processes are gone
  assert.deepEqual(await jobStatus(box, "lane-a"), { state: "lost" });

  box.finish("lane-a", 0, "ok");
  assert.equal((await jobStatus(box, "lane-a")).state, "done", "a finished job is done whatever the boot");
});

test("a lane's result comes from its latest finished job, never from a retry the engine refused", async () => {
  const client = new MemoryClient();
  const box = (await ensureLab(client, spec())) as MemoryBox;
  box.finish("setup", 0);
  box.files.set(".ct/jobs/lane-x.started", "\n");
  box.finish("lane-x", 0, '{"lane":"base"}');
  assert.deepEqual(await laneJobStatus(box, "x"), { job: "lane-x", status: await jobStatus(box, "lane-x") });

  // The worker's own config was refused by the engine: the first retry exits 1 and prints nothing.
  await startRetryLane(box, spec(), "x", '{"fixtures":{}}', 2);
  box.finish("lane-x-r1", 1, "", 'ConfigError: "fixtures" must be an array of fixtures');
  const afterRefusal = await laneJobStatus(box, "x");
  assert.equal(afterRefusal.job, "lane-x", "the base lane still holds the result");
  assert.equal(afterRefusal.status.state, "done");

  // The retry with the person's answer becomes the result once it finished, not while it runs.
  await startRetryLane(box, spec(), "x", '{"scenarios":{"x":{"input":{"sku":"A"}}}}', 2);
  assert.equal((await laneJobStatus(box, "x")).job, "lane-x");
  box.finish("lane-x-r2", 0, '{"lane":"r2"}');
  assert.deepEqual(await laneJobStatus(box, "x"), { job: "lane-x-r2", status: await jobStatus(box, "lane-x-r2") });
});

test("a lane without a finished job reports its latest job", async () => {
  const client = new MemoryClient();
  const box = (await ensureLab(client, spec())) as MemoryBox;
  box.finish("setup", 0);
  assert.deepEqual(await laneJobStatus(box, "x"), { job: "lane-x", status: { state: "absent" } });
  box.files.set(".ct/jobs/lane-x.started", "\n");
  assert.equal((await laneJobStatus(box, "x")).status.state, "running");
  box.finish("lane-x", 1, "", "Error: the lane crashed");
  const failed = await laneJobStatus(box, "x");
  assert.equal(failed.job, "lane-x");
  assert.equal(failed.status.state, "failed");
});

test("a retry job is sealed and uses its own config", async () => {
  const client = new MemoryClient();
  const box = (await ensureLab(client, spec())) as MemoryBox;
  box.finish("setup", 0);

  assert.deepEqual(await startRetryLane(box, spec(), "x", '{"env":{"A":"1"}}', 2), { job: "lane-x-r1", attempt: 1 });
  assert.deepEqual(JSON.parse(box.files.get(".ct/config-x-r1.json")!), { env: { A: "1" } });
  const script = box.files.get(".ct/jobs/lane-x-r1.sh")!;
  assert.ok(script.includes(`${CRASHTEST} 'lane' '--tool' 'x' '--json' '--config' '.ct/config-x-r1.json' --app`), script);
  assert.match(script, /flock -s 9/);
  assert.match(script, /for i in 1 2; do/);
  assert.deepEqual(policyBeforeEachCrashtest(box), ['"deny-all"']);

  assert.deepEqual(await startRetryLane(box, spec(), "x", "{}", 2), { job: "lane-x-r2", attempt: 2 });
  // A replayed step, with the same config, gets its own attempt back instead of using another.
  assert.deepEqual(await startRetryLane(box, spec(), "x", "{ }", 2), { job: "lane-x-r2", attempt: 2 });
  assert.deepEqual(await startRetryLane(box, spec(), "x", '{"env":{}}', 2), { error: "this lane already used its two retries" });
  assert.deepEqual(policyBeforeEachCrashtest(box), ['"deny-all"', '"deny-all"']);

  // Text that is not a JSON object starts nothing.
  for (const bad of ["[1]", "not json", "null", `{"env":"${"y".repeat(20_000)}"}`]) {
    const result = await startRetryLane(box, spec(), "y", bad, 2);
    assert.ok("error" in result, bad.slice(0, 20));
  }
  assert.equal(box.files.has(".ct/jobs/lane-y-r1.started"), false);
  assert.equal(box.files.has(".ct/config-y-r1.json"), false);
});

test("labTags lowercases the owner and the repository name", () => {
  assert.deepEqual(labTags("Acme/Agent.JS"), { owner: "acme", repo: "agent.js" });
});

test("canarySetupScript installs the engine and the zoo, bumps eve past the release-age wait, and records the version", () => {
  const script = canarySetupScript("1.7.0");
  assert.ok(script.startsWith("set -euo pipefail\nmkdir -p .ct\ngit rev-parse HEAD > .ct/commit\n"));
  assert.ok(script.includes("pnpm install --frozen-lockfile --prod --filter eve-crashtest --filter @crashtest/fixture-zoo"));
  assert.match(script, /pnpm --filter @crashtest\/fixture-zoo add --config\.minimum-release-age=0 'eve@1\.7\.0'/);
  assert.ok(script.includes("> .ct/eve-version"));
  assert.ok(script.indexOf("add --config") < script.indexOf("> .ct/eve-version"));
  for (const bad of ["1.7", "latest", "1.7.0; rm -rf /", "1.7.0-rc.1"]) assert.throws(() => canarySetupScript(bad), LabInputError, bad);
});

test("lab commands carry CRASHTEST_RUNTIME only when the agent has it set", () => {
  assert.equal(runtimeEnvPrefix({}), "");
  const plain = crashtestCommand(spec(), ["lane", "--tool", "naive"], {});
  assert.equal(plain, `${CRASHTEST} 'lane' '--tool' 'naive' --app 'examples/acme-support'`);
  assert.equal(crashtestCommand(spec(), ["lane", "--tool", "naive"], { CRASHTEST_RUNTIME: " " }), plain);
  assert.equal(crashtestCommand(spec(), ["lane", "--tool", "naive"], { CRASHTEST_RUNTIME: " start " }), `CRASHTEST_RUNTIME='start' ${plain}`);
  assert.equal(canaryLaneCommand("naive", { CRASHTEST_RUNTIME: "x'y" }), `CRASHTEST_RUNTIME=${shellQuote("x'y")} ${canaryLaneCommand("naive", {})}`);
  assert.equal(shellQuote("x'y"), "'x'\\''y'");
});

test("canaryLaneCommand runs the engine from the clone on the zoo", () => {
  assert.equal(canaryLaneCommand("naive"), "node packages/engine/src/cli.ts 'lane' '--tool' 'naive' '--json' --app 'packages/engine/test/fixtures/zoo'");
  assert.throws(() => canaryLaneCommand("bad tool"), LabInputError);
});

test("ensureCanaryLab creates a cn- lab of the engine repository at the commit and starts its setup once", async () => {
  const client = new MemoryClient();
  const box1 = await ensureCanaryLab(client, { version: "1.7.0", engineRef: ENGINE_REF });
  const box2 = await ensureCanaryLab(client, { version: "1.7.0", engineRef: ENGINE_REF });
  assert.equal(box1, box2);
  assert.deepEqual(client.creates, [
    { name: "cn-eve-1-7-0", gitUrl: ENGINE_REPOSITORY, revision: ENGINE_REF, networkPolicy: LAB_INSTALL_POLICY, cloneDir: "crashtest", tags: {} },
  ]);
  const box = client.boxes.get("cn-eve-1-7-0")!;
  assert.deepEqual(box.calls.filter((call) => call.startsWith("detached ")), ["detached bash .ct/jobs/setup.sh"]);
  assert.ok(box.files.get(".ct/jobs/setup.sh")!.includes(canarySetupScript("1.7.0")));
  await assert.rejects(ensureCanaryLab(client, { version: "1.7.0", engineRef: "main" }), LabInputError);
});

test("startCanaryLane seals the lab and runs one lane at a time, as the reference was measured", async () => {
  const client = new MemoryClient();
  const box = (await ensureCanaryLab(client, { version: "1.7.0", engineRef: ENGINE_REF })) as MemoryBox;
  await assert.rejects(startCanaryLane(box, "naive"), /not set up/);
  box.finish("setup", 0);
  await startCanaryLane(box, "naive");
  const policy = box.calls.indexOf('policy "deny-all"');
  assert.ok(policy >= 0 && policy < box.calls.indexOf("detached bash .ct/jobs/lane-naive.sh"));
  const script = box.files.get(".ct/jobs/lane-naive.sh")!;
  assert.ok(script.includes("for i in 1; do"), "a single lane slot");
  assert.ok(script.includes(canaryLaneCommand("naive")));
});
