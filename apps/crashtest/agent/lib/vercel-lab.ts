// The lab client on Vercel Sandbox (@vercel/sandbox 5.0.0). The SDK is imported inside each call, so loading this
// module costs nothing until a lab is used. Credentials come from the environment the SDK reads (the deployment's
// OIDC token on Vercel, `VERCEL_OIDC_TOKEN` from `vercel env pull` locally); none of them is passed into the lab.
import type { Sandbox } from "@vercel/sandbox";
import { LabCloneError, shellQuote, type LabBox, type LabClient, type LabCreate } from "./lab.ts";

/** The image S4 measured; Node 24 runs the engine from its TypeScript source. */
export const LAB_IMAGE = "vercel/sandbox/node:24";
/** 45 minutes, the longest session on the Hobby plan. */
export const LAB_TIMEOUT_MS = 2_700_000;

/**
 * Every command runs through bash without its profiles or rc files: the target's install runs in the lab and could
 * write them, and a login shell would run them before each later command.
 */
export const BASH_ARGS = ["--noprofile", "--norc", "-c"] as const;

/**
 * The sandbox tag that names the clone's directory. The agent sets it at creation; nothing inside the lab can change
 * it, unlike any file there.
 */
export const CLONE_TAG = "clone";

const CLONE_DIR = /^[A-Za-z0-9_.-]{1,100}$/;

function isNotFound(err: unknown): boolean {
  const status = (err as { response?: { status?: unknown } } | null)?.response?.status;
  return status === 404;
}

/**
 * Prints the clone's directory. A git source is cloned into a directory of the sandbox's home named after the
 * repository (on `vercel/sandbox/node:24`: `/vercel/<repo>`), while commands and relative paths start in the home.
 */
export function cloneLookup(dir: string): string {
  return `cd "$HOME"/${shellQuote(dir)} && [ -d .git ] && pwd`;
}

/** What `Sandbox.create` gets for a lab: its own tags, then the clone tag, which nothing else can replace. */
export function sandboxCreateParams(spec: LabCreate) {
  return {
    name: spec.name,
    source: { type: "git" as const, url: spec.gitUrl, depth: 1, ...(spec.revision === null ? {} : { revision: spec.revision }) },
    image: LAB_IMAGE,
    resources: { vcpus: 4 },
    timeout: LAB_TIMEOUT_MS,
    persistent: true,
    networkPolicy: spec.networkPolicy,
    tags: { ...spec.tags, [CLONE_TAG]: spec.cloneDir },
  };
}

/** A lab box whose commands and paths are relative to the clone's directory, which it looks up once from the tag. */
export function labBoxOf(sandbox: Sandbox): LabBox {
  let root: Promise<string> | undefined;
  const clone = (): Promise<string> => {
    root ??= (async () => {
      const dir = sandbox.tags?.[CLONE_TAG];
      if (dir === undefined || dir === "." || dir === ".." || !CLONE_DIR.test(dir)) {
        throw new Error(`the lab ${sandbox.name} has no usable clone tag; ask for the audit again`);
      }
      const found = await sandbox.runCommand({ cmd: "bash", args: [...BASH_ARGS, cloneLookup(dir)] });
      const path = (await found.stdout()).trim();
      if (found.exitCode !== 0 || path === "") throw new LabCloneError(`the lab ${sandbox.name} has no git clone at $HOME/${dir}`);
      return path;
    })().catch((err: unknown) => {
      root = undefined;
      throw err;
    });
    return root;
  };
  return {
    name: sandbox.name,
    async run(command) {
      const done = await sandbox.runCommand({ cmd: "bash", args: [...BASH_ARGS, command], cwd: await clone() });
      return { exitCode: done.exitCode, stdout: await done.stdout(), stderr: await done.stderr() };
    },
    async runDetached(command) {
      await sandbox.runCommand({ cmd: "bash", args: [...BASH_ARGS, command], cwd: await clone(), detached: true });
    },
    async readText(path) {
      const buffer = await sandbox.readFileToBuffer({ path: `${await clone()}/${path}` });
      return buffer === null ? null : buffer.toString("utf8");
    },
    async writeText(path, content) {
      await sandbox.writeFiles([{ path: `${await clone()}/${path}`, content }]);
    },
    async setNetworkPolicy(policy) {
      await sandbox.updateNetworkPolicy(policy);
    },
    async stop() {
      await sandbox.stop();
    },
    async remove() {
      await sandbox.delete();
    },
  };
}

/** A lab's share of the project's Sandbox time, from the sandbox listing. */
export type LabUsage = { name: string; createdAt: number; cpuMs: number; owner: string | null; repo: string | null };

/**
 * What a lab without reported CPU, or still running, counts as at least: a typical public audit of 4 tools. A running
 * lab may report nothing or only part of its CPU yet, and counting that would let several audits start against the
 * same budget.
 */
export const UNKNOWN_LAB_CPU_MS = 480_000;

/** The sandbox states in which a lab may still be using CPU. */
const ACTIVE = new Set(["pending", "running", "stopping", "snapshotting"]);

/** One listed sandbox as lab usage: its cumulative active CPU and the owner and repo tags the agent set at creation. */
export function labUsageOf(entry: { name: string; createdAt: number; status?: string; totalActiveCpuDurationMs?: number; tags?: Record<string, string> }): LabUsage {
  const cpu = entry.totalActiveCpuDurationMs;
  const reported = typeof cpu === "number" && Number.isFinite(cpu) && cpu >= 0 ? cpu : null;
  return {
    name: entry.name,
    createdAt: entry.createdAt,
    cpuMs: reported === null ? UNKNOWN_LAB_CPU_MS : entry.status !== undefined && ACTIVE.has(entry.status) ? Math.max(reported, UNKNOWN_LAB_CPU_MS) : reported,
    owner: entry.tags?.owner ?? null,
    repo: entry.tags?.repo ?? null,
  };
}

/**
 * The labs whose name starts with one of `prefixes`, created at or after `since` (ms since the epoch), newest first.
 * One listing by creation time: the API takes `namePrefix` only when sorting by name.
 */
export async function labUsage(since: number, prefixes: readonly string[] = ["ct-", "cn-"]): Promise<LabUsage[]> {
  const { Sandbox } = await import("@vercel/sandbox");
  const labs: LabUsage[] = [];
  const listing = await Sandbox.list({ sortBy: "createdAt", sortOrder: "desc" });
  pages: for await (const page of listing.pages()) {
    for (const entry of page.sandboxes) {
      if (entry.createdAt < since) break pages;
      if (prefixes.some((prefix) => entry.name.startsWith(prefix))) labs.push(labUsageOf(entry));
    }
  }
  return labs;
}

export function vercelLabClient(): LabClient {
  return {
    async find(name) {
      const { Sandbox } = await import("@vercel/sandbox");
      try {
        return labBoxOf(await Sandbox.get({ name }));
      } catch (err) {
        if (isNotFound(err)) return null;
        throw err;
      }
    },
    async create(spec: LabCreate) {
      const { Sandbox } = await import("@vercel/sandbox");
      return labBoxOf(await Sandbox.create(sandboxCreateParams(spec)));
    },
  };
}
