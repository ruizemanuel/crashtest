// The HTTP channel keeps eve 1.5.0's default auth walk (Vercel OIDC, local development, then the placeholder that
// refuses other production callers). Only the local-development caller may stub tools, which `eve eval` needs.
import { localDev, placeholderAuth, vercelOidc } from "eve/channels/auth";
import { eveChannel } from "eve/channels/eve";
import { withToolStubs } from "../lib/eval-auth.ts";

export default eveChannel({
  auth: [vercelOidc(), withToolStubs(localDev()), placeholderAuth()],
});
