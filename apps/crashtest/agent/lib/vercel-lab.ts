// The lab client on Vercel Sandbox (@vercel/sandbox 5.0.0). The SDK is imported inside each call, so loading this
// module costs nothing until a lab is used. Credentials come from the environment the SDK reads (the deployment's
// OIDC token on Vercel, `VERCEL_OIDC_TOKEN` from `vercel env pull` locally); none of them is passed into the lab.
import type { Sandbox } from "@vercel/sandbox";
import type { LabBox, LabClient, LabCreate } from "./lab.ts";

/** The image S4 measured; Node 24 runs the engine from its TypeScript source. */
export const LAB_IMAGE = "vercel/sandbox/node:24";
/** 45 minutes, the longest session on the Hobby plan. */
export const LAB_TIMEOUT_MS = 2_700_000;

function isNotFound(err: unknown): boolean {
  const status = (err as { response?: { status?: unknown } } | null)?.response?.status;
  return status === 404;
}

function box(sandbox: Sandbox): LabBox {
  return {
    name: sandbox.name,
    async run(command) {
      const done = await sandbox.runCommand({ cmd: "bash", args: ["-lc", command] });
      return { exitCode: done.exitCode, stdout: await done.stdout(), stderr: await done.stderr() };
    },
    async runDetached(command) {
      await sandbox.runCommand({ cmd: "bash", args: ["-lc", command], detached: true });
    },
    async readText(path) {
      const buffer = await sandbox.readFileToBuffer({ path });
      return buffer === null ? null : buffer.toString("utf8");
    },
    async writeText(path, content) {
      await sandbox.writeFiles([{ path, content }]);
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

export function vercelLabClient(): LabClient {
  return {
    async find(name) {
      const { Sandbox } = await import("@vercel/sandbox");
      try {
        return box(await Sandbox.get({ name }));
      } catch (err) {
        if (isNotFound(err)) return null;
        throw err;
      }
    },
    async create(spec: LabCreate) {
      const { Sandbox } = await import("@vercel/sandbox");
      const sandbox = await Sandbox.create({
        name: spec.name,
        source: { type: "git", url: spec.gitUrl, depth: 1, ...(spec.revision === null ? {} : { revision: spec.revision }) },
        image: LAB_IMAGE,
        resources: { vcpus: 2 },
        timeout: LAB_TIMEOUT_MS,
        persistent: true,
        networkPolicy: spec.networkPolicy,
      });
      return box(sandbox);
    },
  };
}
