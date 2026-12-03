// The project's Sandbox time as the cap counts it: one JSON line per lab created in the last 30 days (audit labs `ct-`
// and canary labs `cn-`), then the totals in minutes over 30 days and over 24 hours. Public labs are the audit labs of
// an owner outside CRASHTEST_UNCAPPED_OWNERS (default: ruizemanuel); untagged labs count only for the total. It reads
// the listing only: no lab is created, started or changed.
//
//   node --env-file=.env.local scripts/lab-usage.ts
import { labUsage, type LabUsage } from "../agent/lib/vercel-lab.ts";

const DAY = 86_400_000;
const now = Date.now();
const uncapped = (process.env.CRASHTEST_UNCAPPED_OWNERS ?? "ruizemanuel")
  .split(",")
  .map((login) => login.trim().toLowerCase())
  .filter((login) => login !== "");

const labs = await labUsage(now - 30 * DAY);
for (const lab of labs) {
  console.log(JSON.stringify({ ...lab, created: new Date(lab.createdAt).toISOString(), cpuMin: +(lab.cpuMs / 60_000).toFixed(2) }));
}

const isPublic = (lab: LabUsage) => lab.name.startsWith("ct-") && lab.owner !== null && !uncapped.includes(lab.owner.toLowerCase());
const minutes = (list: LabUsage[]) => +(list.reduce((sum, lab) => sum + lab.cpuMs, 0) / 60_000).toFixed(2);
const lastDay = labs.filter((lab) => lab.createdAt >= now - DAY);
console.log(
  JSON.stringify({
    labs: labs.length,
    totalMin30d: minutes(labs),
    publicMin30d: minutes(labs.filter(isPublic)),
    canaryMin30d: minutes(labs.filter((lab) => lab.name.startsWith("cn-"))),
    totalMin24h: minutes(lastDay),
    untagged: labs.filter((lab) => lab.owner === null).length,
  }),
);
