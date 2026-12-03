// The public audit budget: pure rules, checked before an audit creates its lab. Sandbox time is counted as the labs'
// cumulative active CPU over a rolling 30 days, in two budgets: the public one (audit labs of owners with a cap) and
// the project's total (every lab, the owner's and the canary's too), so the owner's own runs never close the App to
// the public while the project as a whole still keeps a reserve. A repository also gets a few audits a day, and a
// public audit runs a few tools.
import type { LabUsage } from "./vercel-lab.ts";

export type CapSettings = { uncapped: string[]; publicCpuMin: number; totalCpuMin: number; repoAuditsPerDay: number; publicMaxTools: number };

export type CapLimit = "tools" | "public-cpu" | "total-cpu" | "repo-daily" | "unmeasured";

export type CapDecision = { ok: true; uncapped: boolean; maxTools: number } | { ok: false; limit: CapLimit; message: string };

/** The most tools an audit of an owner without a cap runs (spec U5). */
const UNCAPPED_MAX_TOOLS = 8;
const MINUTE = 60_000;
const DAY = 86_400_000;
const WINDOW = 30 * DAY;

/** A non-negative integer from the environment, or the default for a missing or invalid value. */
function count(raw: string | undefined, fallback: number): number {
  const text = raw?.trim() ?? "";
  return /^\d+$/.test(text) ? Number(text) : fallback;
}

export function capSettings(env: Record<string, string | undefined>): CapSettings {
  return {
    uncapped: (env.CRASHTEST_UNCAPPED_OWNERS ?? "")
      .split(",")
      .map((login) => login.trim().toLowerCase())
      .filter((login) => login !== ""),
    publicCpuMin: count(env.CRASHTEST_PUBLIC_CPU_MIN, 120),
    totalCpuMin: count(env.CRASHTEST_TOTAL_CPU_MIN, 240),
    repoAuditsPerDay: count(env.CRASHTEST_REPO_AUDITS_PER_DAY, 2),
    publicMaxTools: count(env.CRASHTEST_PUBLIC_MAX_TOOLS, 4),
  };
}

function ownerAndRepo(repository: string): { owner: string; repo: string } {
  const [owner = "", repo = ""] = repository.toLowerCase().split("/");
  return { owner, repo };
}

function cpuMs(labs: LabUsage[]): number {
  return labs.reduce((sum, lab) => sum + lab.cpuMs, 0);
}

/** Whether a lab is a public audit's: an audit lab tagged with an owner that has a cap. Untagged labs predate the cap. */
function isPublicLab(lab: LabUsage, uncapped: string[]): boolean {
  return lab.name.startsWith("ct-") && lab.owner !== null && !uncapped.includes(lab.owner.toLowerCase());
}

/** What an audit of `repository` may do given the labs listed in the window. Checks run in order: tools, total, public, repository. */
export function capDecision(o: { repository: string; requestedTools: number; labs: LabUsage[]; now: number; settings: CapSettings }): CapDecision {
  const { settings } = o;
  const { owner, repo } = ownerAndRepo(o.repository);
  if (settings.uncapped.includes(owner)) return { ok: true, uncapped: true, maxTools: UNCAPPED_MAX_TOOLS };
  const refuse = (limit: CapLimit): CapDecision => ({ ok: false, limit, message: capMessage(limit, { appDir: ".", settings }) });
  if (o.requestedTools > settings.publicMaxTools) return refuse("tools");
  const recent = o.labs.filter((lab) => lab.createdAt >= o.now - WINDOW);
  if (cpuMs(recent) >= settings.totalCpuMin * MINUTE) return refuse("total-cpu");
  if (cpuMs(recent.filter((lab) => isPublicLab(lab, settings.uncapped))) >= settings.publicCpuMin * MINUTE) return refuse("public-cpu");
  const today = recent.filter(
    (lab) => lab.name.startsWith("ct-") && lab.createdAt >= o.now - DAY && lab.owner?.toLowerCase() === owner && lab.repo?.toLowerCase() === repo,
  );
  if (today.length >= settings.repoAuditsPerDay) return refuse("repo-daily");
  return { ok: true, uncapped: false, maxTools: settings.publicMaxTools };
}

/**
 * The cap check of an audit about to start. An audit whose lab already exists (a repeated step) is never measured
 * again, and an uncapped owner is never measured at all. When the listing fails, public audits are refused.
 */
export async function checkCap(o: {
  repository: string;
  appDir: string;
  requestedTools: number;
  labExists: boolean;
  now: number;
  settings: CapSettings;
  usage: (since: number) => Promise<LabUsage[]>;
}): Promise<CapDecision> {
  const { owner } = ownerAndRepo(o.repository);
  const uncapped = o.settings.uncapped.includes(owner);
  if (o.labExists) return { ok: true, uncapped, maxTools: uncapped ? UNCAPPED_MAX_TOOLS : o.settings.publicMaxTools };
  if (uncapped) return { ok: true, uncapped: true, maxTools: UNCAPPED_MAX_TOOLS };
  let labs: LabUsage[];
  try {
    labs = await o.usage(o.now - WINDOW);
  } catch {
    return { ok: false, limit: "unmeasured", message: capMessage("unmeasured", o) };
  }
  const decision = capDecision({ repository: o.repository, requestedTools: o.requestedTools, labs, now: o.now, settings: o.settings });
  return decision.ok ? decision : { ...decision, message: capMessage(decision.limit, o) };
}

/** Why an audit did not start, with a way to run it locally; it never gives the account's figures. */
export function capMessage(limit: CapLimit, o: { appDir: string; settings: CapSettings }): string {
  const local = `npx eve-crashtest run --app ${o.appDir}`;
  switch (limit) {
    case "public-cpu":
    case "total-cpu":
      return `Crashtest's shared lab time for public audits is used up for now; it frees up as audits older than 30 days age out. Run the audit on your machine instead: ${local}`;
    case "repo-daily":
      return `This repository already had ${o.settings.repoAuditsPerDay} Crashtest audits in the last 24 hours, the most a public repository gets. Ask again later, or run it on your machine: ${local}`;
    case "tools":
      return `A public audit runs at most ${o.settings.publicMaxTools} tools; name up to ${o.settings.publicMaxTools} of them in the request.`;
    case "unmeasured":
      return `Crashtest could not check its shared lab time, so it did not start the audit. Ask again later, or run it on your machine: ${local}`;
  }
}
