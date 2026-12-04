import assert from "node:assert/strict";
import { test } from "node:test";
import { ConfigError } from "../../src/errors.ts";
import { RUNTIME_ENV, runtimeFor, START_RUNTIME_FROM } from "../../src/runtime.ts";

test("runtimeFor picks eve start from eve 1.7.0 on, prereleases of 1.7.0 included", () => {
  assert.equal(START_RUNTIME_FROM, "1.7.0");
  for (const v of ["1.2.0", "1.5.0", "1.6.1", "1.6.9-rc.1"]) assert.equal(runtimeFor(v, {}), "dev", v);
  for (const v of ["1.7.0", "1.7.0-beta.2", "1.7.3", "1.8.0", "2.0.0"]) assert.equal(runtimeFor(v, {}), "start", v);
});

test("CRASHTEST_RUNTIME forces the runtime; empty means unset; anything else is a config error", () => {
  assert.equal(RUNTIME_ENV, "CRASHTEST_RUNTIME");
  assert.equal(runtimeFor("1.6.1", { CRASHTEST_RUNTIME: "start" }), "start");
  assert.equal(runtimeFor("1.7.0", { CRASHTEST_RUNTIME: " Dev " }), "dev");
  assert.equal(runtimeFor("1.7.0", { CRASHTEST_RUNTIME: "" }), "start");
  assert.equal(runtimeFor("1.6.1", { CRASHTEST_RUNTIME: "   " }), "dev");
  assert.throws(
    () => runtimeFor("1.7.0", { CRASHTEST_RUNTIME: "prod" }),
    (e: unknown) => e instanceof ConfigError && e.message === 'CRASHTEST_RUNTIME must be "dev" or "start", got "prod"',
  );
});
