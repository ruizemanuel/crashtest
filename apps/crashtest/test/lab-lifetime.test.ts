import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const appRoot = fileURLToPath(new URL("..", import.meta.url));

/** Every TypeScript file under `dir`, recursively. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

// A deleted sandbox leaves `Sandbox.list`, so the lab-time cap stops counting it, but Vercel still counts its Active
// CPU toward the quota. So no code of the agent or of its scripts deletes a lab: labs are stopped.
test("neither the agent nor its scripts delete a lab", () => {
  const offenders = [...sources(join(appRoot, "agent")), ...sources(join(appRoot, "scripts"))].filter((file) =>
    /\.(remove|delete)\(\)/.test(readFileSync(file, "utf8").replace(/\/\/.*$/gm, "")),
  );
  const allowed = ["agent/lib/vercel-lab.ts"]; // the client's remove() itself, which nothing calls
  const unexpected = offenders.map((file) => relative(appRoot, file).split("\\").join("/")).filter((file) => !allowed.includes(file));
  assert.deepEqual(unexpected, []);
});
