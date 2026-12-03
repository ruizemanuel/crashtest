// The agent's settings from its environment. Both are read inside steps, never in a workflow body.

/** The engine commit the lab clones: `CRASHTEST_ENGINE_REF`, else the deployment's own commit. A full SHA. */
export function engineRef(env: Record<string, string | undefined> = process.env): string {
  const ref = env.CRASHTEST_ENGINE_REF || env.VERCEL_GIT_COMMIT_SHA;
  if (ref === undefined || ref === "") throw new Error("CRASHTEST_ENGINE_REF is not set");
  if (!/^[0-9a-f]{40}$/.test(ref)) throw new Error(`CRASHTEST_ENGINE_REF must be a full commit SHA of 40 lowercase hex chars, got "${ref}"`);
  return ref;
}

/** The repo owners whose repos may be audited, from `CRASHTEST_ALLOWED_OWNERS`; `*` means any owner, empty means nobody. */
export function allowedOwners(env: Record<string, string | undefined> = process.env): string[] {
  return (env.CRASHTEST_ALLOWED_OWNERS ?? "")
    .split(",")
    .map((owner) => owner.trim().toLowerCase())
    .filter((owner) => owner !== "");
}
