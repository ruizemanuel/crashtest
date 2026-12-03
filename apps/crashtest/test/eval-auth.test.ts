import assert from "node:assert/strict";
import { test } from "node:test";
import { localDev } from "eve/channels/auth";
import type { EveAuthFn } from "eve/channels/eve";
import { withToolStubs } from "../agent/lib/eval-auth.ts";

const LOOPBACK = () => new Request("http://127.0.0.1:3000/eve/v1/session", { method: "POST" });
const CALLER = { attributes: {}, authenticator: "local-dev", principalId: "local-dev", principalType: "local-dev" } as const;

test("only the local-dev caller may stub tools", async () => {
  const refuses: EveAuthFn = () => null;
  const admits: EveAuthFn = () => CALLER;
  assert.equal(await withToolStubs(refuses)(LOOPBACK()), null);
  assert.deepEqual(await withToolStubs(admits)(LOOPBACK()), { ...CALLER, allowToolStubs: true });

  const saved = { EVE_DEV: process.env.EVE_DEV, VERCEL: process.env.VERCEL, VERCEL_ENV: process.env.VERCEL_ENV };
  try {
    delete process.env.EVE_DEV;
    delete process.env.VERCEL;
    delete process.env.VERCEL_ENV;
    assert.equal(await withToolStubs(localDev())(LOOPBACK()), null, "outside a development server, as in production");
    process.env.EVE_DEV = "1";
    assert.equal((await withToolStubs(localDev())(LOOPBACK()))?.allowToolStubs, true, "under eve dev");
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
