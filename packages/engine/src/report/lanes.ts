// The lanes a run saves to disk, one file per tool, so a later `crashtest report` can build the report from lanes that
// ran in separate processes (the hosted agent runs one `crashtest lane` per tool).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EngineError } from "../errors.ts";
import type { EveFacts, LaneResult, Runtime } from "../types.ts";

const RUNTIMES: readonly Runtime[] = ["dev", "start"];

interface LaneFile {
  schemaVersion: 1;
  eve: EveFacts;
  lane: LaneResult;
}

function lanesDir(appDir: string): string {
  return join(appDir, ".crashtest", "lanes");
}

export function laneFilePath(appDir: string, tool: string): string {
  return join(lanesDir(appDir), `${tool}.json`);
}

/** Saves one lane as a whole-file write, replacing an earlier lane of the same tool. */
export function writeLaneFile(appDir: string, eve: EveFacts, lane: LaneResult): void {
  mkdirSync(lanesDir(appDir), { recursive: true });
  const file: LaneFile = { schemaVersion: 1, eve, lane };
  writeFileSync(laneFilePath(appDir, lane.tool), `${JSON.stringify(file, null, 2)}\n`);
}

function isLaneFile(value: unknown): value is LaneFile {
  if (typeof value !== "object" || value === null) return false;
  const { schemaVersion, eve, lane } = value as Record<string, unknown>;
  return (
    schemaVersion === 1 &&
    typeof eve === "object" &&
    eve !== null &&
    typeof (eve as Record<string, unknown>).version === "string" &&
    typeof lane === "object" &&
    lane !== null &&
    typeof (lane as Record<string, unknown>).tool === "string" &&
    typeof (lane as Record<string, unknown>).runs === "number"
  );
}

/** Every saved lane, sorted by tool name. No lane, a file that is not a lane, or lanes of two eve versions are errors. */
export function readLaneFiles(appDir: string): { eve: EveFacts; lanes: LaneResult[] } {
  const dir = lanesDir(appDir);
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".json"));
  } catch {
    names = [];
  }
  if (names.length === 0) throw new EngineError(`no saved lanes in ${dir}: run crashtest lane first`);

  const files = names.map((name) => {
    const path = join(dir, name);
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch (err) {
      throw new EngineError(`${path} is not valid JSON (${(err as Error).message})`);
    }
    if (!isLaneFile(parsed)) throw new EngineError(`${path} is not a saved crashtest lane (schemaVersion 1)`);
    return parsed;
  });
  const versions = [...new Set(files.map((file) => file.eve.version))];
  if (versions.length > 1) throw new EngineError(`the saved lanes in ${dir} ran on different eve versions: ${versions.join(", ")}; run the lanes again`);
  // A lane saved before runtimes were recorded ran `eve dev`.
  const runtimes = RUNTIMES.filter((runtime) => files.some((file) => (file.eve.runtime ?? "dev") === runtime));
  if (runtimes.length > 1) throw new EngineError(`the saved lanes in ${dir} ran on different eve runtimes: ${runtimes.join(", ")}; run the lanes again`);

  const lanes = files.map((file) => file.lane).sort((a, b) => (a.tool < b.tool ? -1 : a.tool > b.tool ? 1 : 0));
  return { eve: files[0]!.eve, lanes };
}
