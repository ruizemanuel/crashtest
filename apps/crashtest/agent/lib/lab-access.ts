// Plain helpers that open an audit's lab by its id, for steps and ordinary tools alike. The Sandbox SDK and the lab
// driver are imported inside the functions.
import type { LabBox, LabSpec } from "./lab.ts";

export type Failure = { ok: false; error: string };

/** The plan saved in the lab after `plan_audit`, read by the later tools. */
export interface SavedPlan {
  tools: string[];
  planned: string[];
  skipped: { name: string; reason: string }[];
  eve: string;
  /** The full commit SHA of the clone. */
  commit: string;
  /** The planned tools a public audit left out, beyond its tool limit; absent in plans saved before the cap. */
  leftOut?: string[];
}

const AUDIT_ID = /^a[0-9a-f]{12}$/;

/** The audit's lab and its spec, or why it cannot be used. */
export async function openLab(auditId: string): Promise<{ box: LabBox; spec: LabSpec } | Failure> {
  if (!AUDIT_ID.test(auditId)) return { ok: false, error: `"${auditId}" is not an audit id: use the auditId that plan_audit returned` };
  const { labName, labSpecOf } = await import("./lab.ts");
  const { vercelLabClient } = await import("./vercel-lab.ts");
  const box = await vercelLabClient().find(labName(auditId));
  if (box === null) return { ok: false, error: `there is no lab for audit ${auditId}: run plan_audit first` };
  const audit = await box.readText(".ct/audit.json");
  if (audit === null) return { ok: false, error: `the lab of audit ${auditId} has no audit spec: run plan_audit again` };
  // Target code can write the lab's files, so the spec is checked again on every read.
  let spec: LabSpec;
  try {
    spec = labSpecOf(JSON.parse(audit), auditId);
  } catch (err) {
    return { ok: false, error: `the lab of audit ${auditId} has an unusable audit spec (${(err as Error).message}); ask for the audit again` };
  }
  return { box, spec };
}

export async function savedPlan(box: LabBox): Promise<SavedPlan | null> {
  const text = await box.readText(".ct/plan.json");
  return text === null ? null : (JSON.parse(text) as SavedPlan);
}

/** The `owner/repo` an audit's lab was made for, from its checked spec. */
export async function labRepository(auditId: string): Promise<{ ok: true; repository: string } | Failure> {
  const lab = await openLab(auditId);
  if ("ok" in lab) return lab;
  return { ok: true, repository: lab.spec.repository };
}
