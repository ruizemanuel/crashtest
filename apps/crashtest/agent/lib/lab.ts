// The lab: one Vercel Sandbox per audit that holds a credential-free clone of the audited repo and runs the crashtest
// engine against it. Everything here is written to be called again after a crash or a replayed workflow step: the
// sandbox has a deterministic name, files are whole-file writes, and a job starts only once (its started marker).
// Target code only ever runs inside the lab, and every `crashtest` command runs after the lab is sealed (`deny-all`).
// Target code can write any file in the lab, so the lab finds its clone from a tag set at creation, and the audit spec
// it saved is validated again every time it is read.
import { createHash } from "node:crypto";
import { CANARY_APP, canaryLabName, isCanaryVersion } from "./canary.ts";

export interface LabBox {
  readonly name: string;
  run(command: string): Promise<{ exitCode: number; stdout: string; stderr: string }>;
  runDetached(command: string): Promise<void>;
  /** The file's text, or null when it does not exist. Paths are relative to the repo root. */
  readText(path: string): Promise<string | null>;
  writeText(path: string, content: string): Promise<void>;
  setNetworkPolicy(policy: "deny-all" | { allow: string[] }): Promise<void>;
  stop(): Promise<void>;
  remove(): Promise<void>;
}

export interface LabCreate {
  name: string;
  gitUrl: string;
  revision: string | null;
  networkPolicy: { allow: string[] };
  /** The directory of the sandbox's home that the git source is cloned into: the repository's name. */
  cloneDir: string;
  /** Tags the lab carries besides its clone tag: an audit lab's owner and repository, which the cap counts by. */
  tags: Record<string, string>;
}

export interface LabClient {
  find(name: string): Promise<LabBox | null>;
  create(spec: LabCreate): Promise<LabBox>;
}

export interface LabSpec {
  auditId: string;
  repository: string;
  ref: string | null;
  appDir: string;
  engineRef: string;
}

/** The hosts the lab may reach while it installs dependencies; after setup it is sealed with `deny-all`. */
export const LAB_INSTALL_POLICY = { allow: ["registry.npmjs.org", "github.com", "codeload.github.com", "objects.githubusercontent.com"] };

/** Where the lab fetches the engine from, at a pinned commit. */
export const ENGINE_REPOSITORY = "https://github.com/ruizemanuel/crashtest.git";

/** A tool name, app dir, ref or repository that is not safe to use. */
export class LabInputError extends Error {
  override name = "LabInputError";
}

/** The lab has no git clone where its tag says, which is what a repository that cannot be cloned leaves. */
export class LabCloneError extends Error {
  override name = "LabCloneError";
}

const TOOL = /^[A-Za-z0-9_-]{1,64}$/;
const APP_DIR = /^(\.|[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*)$/;
const REF = /^[A-Za-z0-9._/-]{1,100}$/;
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** `value` when it matches `rule` and `extra` holds; else a LabInputError that names the rule and the `extra` rule. */
function checked(kind: string, value: string, rule: RegExp, extra = true, extraRule = ""): string {
  if (!rule.test(value) || !extra) throw new LabInputError(`${kind} ${JSON.stringify(value)} must match ${rule.source}${extraRule}`);
  return value;
}

export function validateTool(name: string): string {
  return checked("tool name", name, TOOL);
}

export function validateAppDir(dir: string): string {
  return checked("appDir", dir, APP_DIR, !dir.split("/").includes(".."), " with no .. segment");
}

/** A ref that git could read as an option (leading `-`) or as a range (`..`) is refused. */
export function validateRef(ref: string): string {
  return checked("ref", ref, REF, !ref.startsWith("-") && !ref.includes(".."), " with no leading - and no ..");
}

export function validateRepository(repository: string): string {
  return checked("repository", repository, REPOSITORY, !repository.split("/").some((part) => part === "." || part === ".."));
}

/** The tags of an audit lab of `owner/repo`: both lowercase, as GitHub ignores case. */
export function labTags(repository: string): { owner: string; repo: string } {
  const [owner = "", repo = ""] = repository.toLowerCase().split("/");
  return { owner, repo };
}

/** The directory a git source of `owner/repo` is cloned into. */
export function cloneDirOf(repository: string): string {
  return repository.slice(repository.indexOf("/") + 1);
}

const ENGINE_REF = /^[0-9a-f]{40}$/;

/** The audit spec read back from the lab's `.ct/audit.json`, checked as if it came from outside: only its fields. */
export function labSpecOf(json: unknown, auditId: string): LabSpec {
  if (typeof json !== "object" || json === null) throw new LabInputError("the audit spec is not an object");
  const o = json as Record<string, unknown>;
  if (o.auditId !== auditId) throw new LabInputError(`the audit spec is for ${JSON.stringify(o.auditId)}, not ${auditId}`);
  const text = (key: string): string => {
    if (typeof o[key] !== "string") throw new LabInputError(`the audit spec has no ${key}`);
    return o[key] as string;
  };
  if (o.ref !== null && typeof o.ref !== "string") throw new LabInputError("the audit spec's ref is neither null nor a string");
  const engineRef = text("engineRef");
  if (!ENGINE_REF.test(engineRef)) throw new LabInputError("the audit spec's engineRef is not a full commit SHA");
  return {
    auditId,
    repository: validateRepository(text("repository")),
    ref: o.ref === null ? null : validateRef(o.ref),
    appDir: validateAppDir(text("appDir")),
    engineRef,
  };
}

/** A single-quoted shell word: `'` becomes `'\''`. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** `a` plus 12 hex chars of SHA-256 over the session, turn, repository, ref and app dir. */
export function auditIdOf(parts: { sessionId: string; turnId: string; repository: string; ref: string | null; appDir: string }): string {
  const text = [parts.sessionId, parts.turnId, parts.repository, parts.ref ?? "", parts.appDir].join("\n");
  return `a${createHash("sha256").update(text).digest("hex").slice(0, 12)}`;
}

export function labName(auditId: string): string {
  return `ct-${auditId}`;
}

/**
 * The lab's setup job: record the commit, install the repo's dependencies at its root by lockfile, then clone the
 * engine at the pinned commit and install its production dependencies. It runs while the install policy is on.
 */
export function setupScript(spec: LabSpec): string {
  return [
    "set -euo pipefail",
    "mkdir -p .ct",
    "git rev-parse HEAD > .ct/commit",
    "if [ -f pnpm-lock.yaml ]; then",
    "  corepack enable 2>/dev/null || sudo corepack enable",
    "  pnpm install --frozen-lockfile",
    "elif [ -f package-lock.json ]; then",
    "  npm ci",
    "elif [ -f yarn.lock ]; then",
    "  corepack enable 2>/dev/null || sudo corepack enable",
    "  if [ -f .yarnrc.yml ]; then yarn install --immutable; else yarn install --frozen-lockfile; fi",
    "elif [ -f bun.lock ] || [ -f bun.lockb ]; then",
    "  npx --yes bun install --frozen-lockfile",
    "else",
    '  echo "no lockfile at the repo root" >&2',
    "  exit 3",
    "fi",
    "rm -rf .ct/engine",
    "mkdir -p .ct/engine",
    "cd .ct/engine",
    "git init -q",
    `git fetch --depth 1 ${shellQuote(ENGINE_REPOSITORY)} ${shellQuote(spec.engineRef)}`,
    "git checkout -q --detach FETCH_HEAD",
    "corepack enable 2>/dev/null || sudo corepack enable",
    "pnpm install --frozen-lockfile --prod --filter eve-crashtest",
    "",
  ].join("\n");
}

/**
 * `CRASHTEST_RUNTIME=<value> ` when the agent has the engine's runtime override set (not blank), else nothing: a lab
 * command carries it into the sandbox, so an operator can force `eve dev` or `eve start` without a new engine release.
 */
export function runtimeEnvPrefix(env: Record<string, string | undefined> = process.env): string {
  const value = env.CRASHTEST_RUNTIME?.trim() ?? "";
  return value === "" ? "" : `CRASHTEST_RUNTIME=${shellQuote(value)} `;
}

/** A `crashtest` command line, run from the repo root (the sandbox's working directory). */
export function crashtestCommand(spec: LabSpec, args: string[], env: Record<string, string | undefined> = process.env): string {
  return `${runtimeEnvPrefix(env)}node .ct/engine/packages/engine/src/cli.ts ${args.map(shellQuote).join(" ")} --app ${shellQuote(spec.appDir)}`;
}

/** The audit's lab: found by name or created with the install policy, then set up once. */
export async function ensureLab(client: LabClient, spec: LabSpec): Promise<LabBox> {
  const name = labName(spec.auditId);
  const box =
    (await client.find(name)) ??
    (await client.create({
      name,
      gitUrl: `https://github.com/${spec.repository}.git`,
      revision: spec.ref,
      networkPolicy: LAB_INSTALL_POLICY,
      cloneDir: cloneDirOf(spec.repository),
      tags: labTags(spec.repository),
    }));
  // `.ct/` stays out of git, so the report does not see the clone as dirty.
  await box.writeText(".git/info/exclude", "/.ct/\n");
  await box.writeText(".ct/audit.json", `${JSON.stringify(spec, null, 2)}\n`);
  await startJob(box, "setup", setupScript(spec));
  return box;
}

function jobPath(job: string, ext: string): string {
  return `.ct/jobs/${job}.${ext}`;
}

/** The lab VM's boot id: it changes when a stopped lab resumes, and the processes it ran are gone then. */
async function bootId(box: LabBox): Promise<string> {
  return (await box.run("cat /proc/sys/kernel/random/boot_id")).stdout.trim();
}

/**
 * How a job waits for the lab: `"lab"` holds the lab lock alone (setup, plan, report, fix); `{ slots }` shares it with
 * the other lanes and takes one of `slots` lane slots, so up to that many lanes run at the same time.
 */
export type JobLock = "lab" | { slots: number };

/** The number of lanes that may run at once in one lab: `CRASHTEST_LANE_SLOTS`, 1 to 4; unset or not an integer is 4. */
export function laneSlots(env: Record<string, string | undefined> = process.env): number {
  const raw = env.CRASHTEST_LANE_SLOTS?.trim() ?? "";
  if (!/^\d+$/.test(raw)) return 4;
  return Math.min(4, Math.max(1, Number(raw)));
}

/** The lines that make a job wait for its turn in the lab (see `JobLock`). */
function lockLines(lock: JobLock): string[] {
  if (lock === "lab") return ["exec 9> .ct/lab.lock", "flock 9 || true"];
  const slots = Array.from({ length: Math.max(1, Math.floor(lock.slots)) }, (_, i) => i + 1).join(" ");
  return [
    "exec 9> .ct/lab.lock",
    "flock -s 9 || true",
    // Without flock the lanes run unbounded rather than wait forever.
    "if command -v flock >/dev/null; then",
    "  while :; do",
    `    for i in ${slots}; do`,
    "      exec 8> .ct/lane-slot-$i.lock",
    "      flock -n 8 && break 2",
    "    done",
    "    sleep 2",
    "  done",
    "fi",
  ];
}

/**
 * Starts `command` in the background unless the job was started before; its output and exit code land in files. The
 * started marker holds the boot id, so a job that a lab restart killed reads as lost. In the script, `mkdir` lets only
 * one process run the job, and the lock lines (see `JobLock`) decide what runs beside it, whatever the callers do.
 */
export async function startJob(box: LabBox, job: string, command: string, lock: JobLock = "lab"): Promise<void> {
  if ((await box.readText(jobPath(job, "started"))) !== null) return;
  const script = [
    `mkdir ${jobPath(job, "run")} 2>/dev/null || exit 0`,
    ...lockLines(lock),
    `( ${command} ) > ${jobPath(job, "out")} 2> ${jobPath(job, "err")}; echo $? > ${jobPath(job, "exit")}`,
    "",
  ].join("\n");
  await box.writeText(jobPath(job, "sh"), script);
  await box.writeText(jobPath(job, "started"), `${await bootId(box)}\n`);
  await box.runDetached(`bash ${jobPath(job, "sh")}`);
}

export interface JobStatus {
  /** `lost`: started, never finished, and the lab restarted since, so it will never finish. */
  state: "absent" | "running" | "done" | "failed" | "lost";
  exitCode?: number;
  stdout?: string;
  stderrTail?: string;
}

export async function jobStatus(box: LabBox, job: string): Promise<JobStatus> {
  const started = await box.readText(jobPath(job, "started"));
  if (started === null) return { state: "absent" };
  const exit = await box.readText(jobPath(job, "exit"));
  if (exit === null || exit.trim() === "") {
    const boot = started.trim();
    if (boot !== "") {
      const now = await bootId(box);
      if (now !== "" && now !== boot) return { state: "lost" };
    }
    return { state: "running" };
  }
  const exitCode = Number.parseInt(exit.trim(), 10);
  const stdout = (await box.readText(jobPath(job, "out"))) ?? "";
  const stderr = (await box.readText(jobPath(job, "err"))) ?? "";
  return { state: exitCode === 0 ? "done" : "failed", exitCode, stdout, stderrTail: stderr.slice(-2000) };
}

/** Cuts the lab off the network. */
export async function seal(box: LabBox): Promise<void> {
  await box.setNetworkPolicy("deny-all");
  await box.writeText(".ct/sealed", "deny-all\n");
}

/**
 * The only way to start a `crashtest` command: after setup is done, and after sealing the lab again every time, so a
 * resumed lab whose policy was reset never runs target code with network.
 */
export async function startCrashtestJob(box: LabBox, spec: LabSpec, job: string, args: string[], lock: JobLock = "lab"): Promise<void> {
  const setup = await jobStatus(box, "setup");
  if (setup.state !== "done") throw new Error(`the lab ${box.name} is not set up: the setup job is ${setup.state}`);
  await seal(box);
  await startJob(box, job, crashtestCommand(spec, args), lock);
}

/** A retry's config is JSON text of at most this many characters. */
const RETRY_CONFIG_MAX = 20_000;

/**
 * Where a tool's lane result is: its latest lane job that finished (the second retry, the first, then the lane), so a
 * retry the engine refused or one still running never hides a result; with none finished, its latest job.
 */
export async function laneJobStatus(box: LabBox, tool: string): Promise<{ job: string; status: JobStatus }> {
  const jobs = [`lane-${tool}-r2`, `lane-${tool}-r1`, `lane-${tool}`];
  let latest: { job: string; status: JobStatus } | null = null;
  for (const job of jobs) {
    const status = await jobStatus(box, job);
    if (status.state === "done") return { job, status };
    if (latest === null && status.state !== "absent") latest = { job, status };
  }
  return latest ?? { job: `lane-${tool}`, status: { state: "absent" } };
}

/**
 * Starts a retry of a tool's lane with a config of its own: job `lane-<tool>-r<n>` for the first of 1 and 2 not
 * started yet, reading `.ct/config-<tool>-r<n>.json`. The engine checks the config when the job loads it, so an
 * invalid one fails the job (and uses the attempt). A started retry with the same config is returned again, so a
 * replayed step does not use the second attempt.
 */
export async function startRetryLane(box: LabBox, spec: LabSpec, tool: string, config: string, slots: number): Promise<{ job: string; attempt: 1 | 2 } | { error: string }> {
  try {
    validateTool(tool);
  } catch (err) {
    if (err instanceof LabInputError) return { error: err.message };
    throw err;
  }
  if (config.length > RETRY_CONFIG_MAX) return { error: `the config is ${config.length} characters long; at most 20,000` };
  let parsed: unknown;
  try {
    parsed = JSON.parse(config);
  } catch {
    return { error: "the config is not JSON" };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { error: "the config must be a JSON object" };
  const text = `${JSON.stringify(parsed, null, 2)}\n`;
  for (const attempt of [1, 2] as const) {
    const job = `lane-${tool}-r${attempt}`;
    const path = `.ct/config-${tool}-r${attempt}.json`;
    if ((await box.readText(jobPath(job, "started"))) !== null) {
      if ((await box.readText(path)) === text) return { job, attempt };
      continue;
    }
    await box.writeText(path, text);
    await startCrashtestJob(box, spec, job, ["lane", "--tool", tool, "--json", "--config", path], { slots });
    return { job, attempt };
  }
  return { error: "this lane already used its two retries" };
}

// The release canary's lab: a clone of the engine repository at the pinned commit, whose zoo is moved to another eve
// version. It holds no target code but the zoo, and it is sealed before every lane all the same.

/** The canary lab's directory of the engine repository's clone. */
const ENGINE_CLONE_DIR = "crashtest";

/**
 * The canary lab's setup job: record the commit, install the engine and the zoo by lockfile, move the zoo to `version`
 * (pnpm's wait for new releases is turned off for that command only: the canary runs on the day of a release), then
 * record the eve version the zoo got, which the canary checks before trusting any lane.
 */
export function canarySetupScript(version: string): string {
  if (!isCanaryVersion(version)) throw new LabInputError(`eve version ${JSON.stringify(version)} must be major.minor.patch`);
  return [
    "set -euo pipefail",
    "mkdir -p .ct",
    "git rev-parse HEAD > .ct/commit",
    "corepack enable 2>/dev/null || sudo corepack enable",
    "pnpm install --frozen-lockfile --prod --filter eve-crashtest --filter @crashtest/fixture-zoo",
    `pnpm --filter @crashtest/fixture-zoo add --config.minimum-release-age=0 ${shellQuote(`eve@${version}`)}`,
    `node -p "require('./${CANARY_APP}/node_modules/eve/package.json').version" > .ct/eve-version`,
    "",
  ].join("\n");
}

/** A canary lane: the engine run from the clone on the zoo, its `LaneResult` JSON on stdout. */
export function canaryLaneCommand(tool: string, env: Record<string, string | undefined> = process.env): string {
  return `${runtimeEnvPrefix(env)}node packages/engine/src/cli.ts ${["lane", "--tool", validateTool(tool), "--json"].map(shellQuote).join(" ")} --app ${shellQuote(CANARY_APP)}`;
}

/** The canary lab of `version`: found by name or created from the engine repository at `engineRef`, then set up once. */
export async function ensureCanaryLab(client: LabClient, o: { version: string; engineRef: string }): Promise<LabBox> {
  const name = canaryLabName(o.version);
  if (!ENGINE_REF.test(o.engineRef)) throw new LabInputError(`the engine ref ${JSON.stringify(o.engineRef)} must be a full commit SHA`);
  const box =
    (await client.find(name)) ??
    (await client.create({ name, gitUrl: ENGINE_REPOSITORY, revision: o.engineRef, networkPolicy: LAB_INSTALL_POLICY, cloneDir: ENGINE_CLONE_DIR, tags: {} }));
  await startJob(box, "setup", canarySetupScript(o.version));
  return box;
}

/** Starts a canary lane after setup, sealing the lab first; two lanes share the lab's 4 vCPUs. */
export async function startCanaryLane(box: LabBox, tool: string): Promise<void> {
  const setup = await jobStatus(box, "setup");
  if (setup.state !== "done") throw new Error(`the lab ${box.name} is not set up: the setup job is ${setup.state}`);
  await seal(box);
  // One lane at a time, as the reference was measured: the canary compares each cell's recovery and outcome, which
  // depend on timing more than the stars do.
  await startJob(box, `lane-${validateTool(tool)}`, canaryLaneCommand(tool), { slots: 1 });
}
