import assert from "node:assert/strict";
import { test } from "node:test";
import { LAB_CALLER, LAB_TOKEN_HEADER, LAB_TOKEN_VAR, labAuth } from "../../templates/lab-auth.ts";

const req = (headers: Record<string, string> = {}): Request => new Request("http://127.0.0.1:4100/eve/v1/session", { headers });
const LOCAL = { attributes: {}, authenticator: "local-dev", principalId: "local-dev", principalType: "local-dev" };
const zoo = { attributes: { team_id: "T0ZOO" }, authenticator: "crashtest-zoo", principalId: "U1", principalType: "user" };
const TOKEN = "a".repeat(64);

test("the lab token travels in CT_LAB_TOKEN and the x-crashtest-lab-token header", () => {
  assert.equal(LAB_TOKEN_VAR, "CT_LAB_TOKEN");
  assert.equal(LAB_TOKEN_HEADER, "x-crashtest-lab-token");
});

test("labAuth keeps eve dev as it was: eve's local caller, or the configured identity", async () => {
  assert.deepEqual(await labAuth(() => LOCAL, {})(req()), LOCAL);
  assert.deepEqual(await labAuth(async () => LOCAL, { CT_SESSION_AUTH: JSON.stringify(zoo) })(req()), zoo);
});

test("labAuth accepts the lab token when eve's local check refuses (eve start)", async () => {
  const env = { CT_LAB_TOKEN: TOKEN };
  assert.deepEqual(await labAuth(() => null, env)(req({ "x-crashtest-lab-token": TOKEN })), LAB_CALLER);
  assert.deepEqual(LAB_CALLER, LOCAL);
  assert.deepEqual(await labAuth(() => null, { ...env, CT_SESSION_AUTH: JSON.stringify(zoo) })(req({ "x-crashtest-lab-token": TOKEN })), zoo);
});

test("labAuth refuses a wrong, missing or differently sized token, and any token when none is set", async () => {
  const auth = labAuth(() => null, { CT_LAB_TOKEN: TOKEN });
  assert.equal(await auth(req({ "x-crashtest-lab-token": "b".repeat(64) })), null);
  assert.equal(await auth(req({ "x-crashtest-lab-token": "a" })), null);
  assert.equal(await auth(req()), null);
  assert.equal(await labAuth(() => null, {})(req({ "x-crashtest-lab-token": "" })), null);
  assert.equal(await labAuth(() => null, { CT_LAB_TOKEN: "" })(req({ "x-crashtest-lab-token": "" })), null);
});

test("labAuth reads the token at each request, not when the channel loads", async () => {
  const env: NodeJS.ProcessEnv = {};
  const auth = labAuth(() => null, env);
  assert.equal(await auth(req({ "x-crashtest-lab-token": TOKEN })), null);
  env.CT_LAB_TOKEN = TOKEN;
  assert.deepEqual(await auth(req({ "x-crashtest-lab-token": TOKEN })), LAB_CALLER);
});
