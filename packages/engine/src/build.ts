// The build of an `eve start` lab (see runtime.ts): `eve build` once per lab, before its first cell. Every cell of the
// lab then serves the same `.output`; only the sessions in `.eve/.workflow-data` are cleared between cells.
// It lives apart from runtime.ts because lab.ts imports the runtime rule and the build imports lab.ts.
import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { CrashtestConfig } from "./config.ts";
import { configEnv, labEnv, labRunDir, type Lab } from "./lab.ts";

export type LabBuild = { ok: true; wallMs: number } | { ok: false; detail: string };

/** How long `eve build` may take before the lab gives up on it. */
export const BUILD_TIMEOUT_MS = 300_000;

/** How much of the end of the build log a failure quotes. */
const LOG_TAIL_CHARS = 2000;

/** The run directory of a lab's build, apart from every other lab's (see `labRunDir`). */
export function buildRunDir(lab: Lab): string {
  return labRunDir(lab, "_build");
}

/**
 * Runs `eve build` in the lab, its output in `build.log` in a fresh `buildRunDir`. The build runs without the preload
 * (nothing is crashed or recorded while it builds), with eve CLI telemetry off, without any `CT_*` and without `VERCEL`
 * (with it eve builds for Vercel, not for `eve start`), and with the config's `env`, since an app module can need a
 * variable just to load.
 */
export function buildLab(
  lab: Lab,
  config: CrashtestConfig,
  o: { baseEnv?: NodeJS.ProcessEnv; timeoutMs?: number; onProgress?: (line: string) => void } = {},
): LabBuild {
  const runDir = buildRunDir(lab);
  rmSync(runDir, { recursive: true, force: true, maxRetries: 5 });
  mkdirSync(runDir, { recursive: true });
  const log = join(runDir, "build.log");
  const timeout = o.timeoutMs ?? BUILD_TIMEOUT_MS;
  const kept = Object.fromEntries(Object.entries(o.baseEnv ?? process.env).filter(([name]) => !/^CT_/i.test(name)));
  const env = labEnv(kept, { ...configEnv(config), EVE_TELEMETRY_DISABLED: "1" });
  for (const name of Object.keys(env)) if (name.toUpperCase() === "VERCEL") delete env[name];

  const t0 = Date.now();
  // The output goes straight to the log file: a pipe could keep the call waiting on a process the build left behind.
  const fd = openSync(log, "w");
  let result: ReturnType<typeof spawnSync>;
  try {
    result = spawnSync(process.execPath, [lab.eveBin, "build"], { cwd: lab.labDir, env, stdio: ["ignore", fd, fd], timeout, killSignal: "SIGKILL", windowsHide: true });
  } finally {
    closeSync(fd);
  }
  const wallMs = Date.now() - t0;
  if (result.error === undefined && result.status === 0) {
    o.onProgress?.(`[crashtest] eve build in ${lab.labDir}: ${(wallMs / 1000).toFixed(1)} s`);
    return { ok: true, wallMs };
  }
  o.onProgress?.(`[crashtest] eve build failed in ${lab.labDir}`);
  return { ok: false, detail: `${failure(result, timeout)}${logTail(log)}` };
}

/** What went wrong with the `eve build` process. */
function failure(result: ReturnType<typeof spawnSync>, timeout: number): string {
  const error = result.error as NodeJS.ErrnoException | undefined;
  if (error?.code === "ETIMEDOUT") return `eve build did not finish within ${Math.round(timeout / 1000)} s`;
  if (error !== undefined) return `eve build could not be started: ${error.message}`;
  if (result.status !== null) return `eve build exited with code ${result.status}`;
  return `eve build was killed by ${result.signal}`;
}

function logTail(log: string): string {
  let text = "";
  try {
    text = readFileSync(log, "utf8").trim();
  } catch {
    // reported as empty
  }
  if (text === "") return ` (${log} is empty)`;
  return `\n--- ${log} (tail) ---\n${text.length > LOG_TAIL_CHARS ? `...${text.slice(-LOG_TAIL_CHARS)}` : text}`;
}

const built = new WeakMap<Lab, LabBuild>();

/** The build of this `Lab` object: `build()` the first time, its result every time after. */
export function ensureBuilt(lab: Lab, build: () => LabBuild): LabBuild {
  const known = built.get(lab);
  if (known !== undefined) return known;
  const result = build();
  built.set(lab, result);
  return result;
}
