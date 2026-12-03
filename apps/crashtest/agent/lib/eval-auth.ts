// Who may create an eval session with stubbed tools: only the callers `dev` admits. Wrapped around `localDev()`, that
// is a request on a local development server (`eve dev`), never a deployment, so a deployed Crashtest refuses stubs.
import type { EveAuthFn } from "eve/channels/eve";

export function withToolStubs(dev: EveAuthFn): EveAuthFn {
  return async (request) => {
    const caller = await dev(request);
    return caller ? { ...caller, allowToolStubs: true } : null;
  };
}
