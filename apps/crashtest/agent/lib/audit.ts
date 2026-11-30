// Pure rules of an audit: what is audited, which tools, and what the agent reads from the engine's output. Nothing
// here is imported from the engine; the shapes below are the subset of its JSON the agent relies on.
import { LabInputError, validateAppDir, validateRef, validateRepository } from "./lab.ts";

/** At most this many tools per audit (spec U5). */
export const MAX_TOOLS = 8;

/**
 * The repository, ref and app dir to audit. On GitHub the repository is the thread's own, from the channel's auth;
 * an input that names another repository is refused. Elsewhere the input must name it. Every value is validated.
 */
export function auditTarget(
  input: { repository?: string; ref?: string; appDir?: string },
  auth: { attributes?: Record<string, unknown> } | undefined,
): { repository: string; ref: string | null; appDir: string } {
  const thread = auth?.attributes?.repository;
  let repository: string;
  if (typeof thread === "string") {
    if (input.repository !== undefined && input.repository.toLowerCase() !== thread.toLowerCase()) {
      throw new LabInputError(`on GitHub Crashtest audits the repository of this thread (${thread}), not ${input.repository}`);
    }
    // A fix PR targets the default branch, so the audit must be of it: another ref could hold commits from a fork.
    if (input.ref !== undefined) throw new LabInputError(`on GitHub Crashtest audits the default branch of ${thread}; leave the ref out`);
    repository = thread;
  } else {
    if (input.repository === undefined || input.repository === "") throw new LabInputError("a repository (owner/repo) is required outside GitHub");
    repository = input.repository;
  }
  return {
    repository: validateRepository(repository),
    ref: input.ref === undefined ? null : validateRef(input.ref),
    appDir: validateAppDir(input.appDir ?? "."),
  };
}

/** The planned tools to run, in plan order: all of them, or the requested ones. Unknown names and more than 8 are refused. */
export function selectTools(planned: string[], requested: string[] | undefined): string[] {
  let tools = planned;
  if (requested !== undefined && requested.length > 0) {
    const unknown = requested.filter((name) => !planned.includes(name));
    if (unknown.length > 0) throw new LabInputError(`not in the plan: ${unknown.join(", ")}; the planned tools are ${planned.join(", ")}`);
    tools = planned.filter((name) => requested.includes(name));
  }
  if (tools.length > MAX_TOOLS) throw new LabInputError(`at most 8 tools per audit; pick up to 8 of ${tools.join(", ")}`);
  return tools;
}

/** The subset of the engine's `LaneResult` that the agent reads. */
export interface LaneJson {
  tool: string;
  rating: { stars: number | null; na?: { reason: string }; summary: string };
  runs: number;
}

export function laneSummary(lane: LaneJson): { tool: string; stars: number | null; na: string | null; summary: string; runs: number } {
  return { tool: lane.tool, stars: lane.rating.stars, na: lane.rating.na?.reason ?? null, summary: lane.rating.summary, runs: lane.runs };
}

/**
 * The line of a job's stderr that says what went wrong: the engine's `crashtest: <message>` line when there is one
 * (its progress lines come first), else the last non-empty line. At most 300 chars.
 */
export function errorLine(stderr: string): string {
  const lines = stderr.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
  const line = lines.findLast((candidate) => candidate.startsWith("crashtest: ")) ?? lines.at(-1) ?? "no error output";
  return line.slice(0, 300);
}
