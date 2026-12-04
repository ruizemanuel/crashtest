// Which runtime the lab serves the app with. Up to eve 1.6 the lab runs `eve dev` and resumes it with `--resume`.
// From eve 1.7.0 on, `eve dev` keeps sessions in memory (eve PR #7010), so a session killed mid-turn is gone; the lab
// builds the app with `eve build` and serves it with `eve start`, which keeps sessions in `.eve/.workflow-data` and
// resumes them on its own when it is started again.
import { compareParts, parseEveVersion } from "./driver/process.ts";
import { ConfigError } from "./errors.ts";
import type { Runtime } from "./types.ts";

/** Forces the runtime for a run of the engine: `dev` or `start`, any case, spaces around it ignored; empty is unset. */
export const RUNTIME_ENV = "CRASHTEST_RUNTIME";

/** The first eve whose lab runs `eve start`. Its prereleases count too: `eve start` works on every eve measured. */
export const START_RUNTIME_FROM = "1.7.0";

/**
 * The runtime of a lab on the eve `version` installed for it: `CRASHTEST_RUNTIME` when set, else `start` from
 * `START_RUNTIME_FROM` on (prereleases of it included) and `dev` below it. An invalid override is a config error.
 */
export function runtimeFor(version: string, env: NodeJS.ProcessEnv = process.env): Runtime {
  const raw = env[RUNTIME_ENV];
  const forced = raw?.trim().toLowerCase() ?? "";
  if (forced === "dev" || forced === "start") return forced;
  if (forced !== "") throw new ConfigError(`${RUNTIME_ENV} must be "dev" or "start", got "${raw}"`);
  const parsed = parseEveVersion(version);
  return parsed !== null && compareParts(parsed.parts, START_RUNTIME_FROM) >= 0 ? "start" : "dev";
}
