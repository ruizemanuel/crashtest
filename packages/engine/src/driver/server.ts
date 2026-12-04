// How a cell serves the app in each runtime (see runtime.ts): the eve command of each server life, its log and ready
// line, the state a cell clears before it starts, and the lab token that lets the engine through the lab channel under
// `eve start`, where eve's local check refuses every caller (templates/lab-auth.ts holds the server's side).
import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { Lab } from "../lab.ts";

/** The server's copy of the cell's token; the same name as in templates/lab-auth.ts. */
export const LAB_TOKEN_VAR = "CT_LAB_TOKEN";
/** The header the engine sends the token in; the same name as in templates/lab-auth.ts. */
export const LAB_TOKEN_HEADER = "x-crashtest-lab-token";

/** One server life of a cell: the arguments after the node binary, the command's name, its log file and its ready line. */
export interface ServerSpec {
  args: string[];
  label: string;
  log: string;
  ready: RegExp;
}

/**
 * The server of life 1 (before the crash) or 2 (after it). `eve dev` is resumed with `--resume`; `eve start` resumes
 * on its own, so life 2 runs the same command. `eve start` binds loopback only and runs no authored schedule, as
 * `eve dev` never does.
 */
export function serverSpec(lab: Pick<Lab, "eveBin" | "runtime">, port: number, life: 1 | 2): ServerSpec {
  if (lab.runtime === "start") {
    return {
      args: [lab.eveBin, "start", "--host", "127.0.0.1", "--port", String(port), "--no-schedules"],
      label: "eve start",
      log: `start${life}.log`,
      ready: /^\[START\] server listening at /m,
    };
  }
  const resume = life === 2;
  return {
    args: [lab.eveBin, "dev", "--no-ui", "--no-default-extensions", "--port", String(port), ...(resume ? ["--resume"] : [])],
    label: resume ? "eve dev --resume" : "eve dev",
    log: `dev${life}.log`,
    ready: /^\[DEV\] ready at /m,
  };
}

/**
 * Clears what would let a cell resume a session of an earlier cell: all of `.eve` under `eve dev`; under `eve start`
 * only its sessions (`.eve/.workflow-data`), never the build in `.output`.
 */
export function clearRunState(lab: Pick<Lab, "labDir" | "runtime">): void {
  const state = lab.runtime === "start" ? join(lab.labDir, ".eve", ".workflow-data") : join(lab.labDir, ".eve");
  rmSync(state, { recursive: true, force: true, maxRetries: 5 });
}

/** A fresh random token for one cell: 32 bytes as 64 hex chars. */
export function newLabToken(): string {
  return randomBytes(32).toString("hex");
}
