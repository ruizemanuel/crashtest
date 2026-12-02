import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { removeLab } from "../../src/lab.ts";
import { hashTree, prepareLab, tool, zooDir } from "./helpers.ts";

test("smoke: discover the zoo", { timeout: 900_000 }, async (t) => {
  const before = hashTree(zooDir, ["node_modules", ".crashtest", ".eve"]);
  const { lab, discovery } = await prepareLab(zooDir);
  // The shard's later files share the zoo's output directory: leave no lab behind.
  t.after(() => removeLab(lab));
  assert.deepEqual(discovery.tools.map((t) => t.name), [
    "approval_naive",
    "benign_labels",
    "blob_default",
    "blob_overwrite",
    "blob_reworded",
    "callid_guard",
    "callid_put",
    "check_before_act",
    "delete_repeat",
    "fs_effect",
    "naive",
    "opkey_guard",
    "phantom_failure",
    "post_reads",
    "put_timestamped",
    "readonly",
    "refuses_as_value",
    "session_auth",
    "strict_input",
    "upstream_key",
    "wrapped_naive",
  ]);
  assert.equal(discovery.eve.version, "1.5.0"); assert.equal(discovery.eve.capabilities.replayNever, false);
  assert.deepEqual(Object.keys((tool(discovery, "naive").inputSchema as any).properties), ["to", "orderId", "text"]);
  assert.ok(existsSync(join(lab.labDir, "agent", "agent.ctorig.spec.ts")));
  // eve info ran with the preload, so whatever it fetched was answered by the fake provider.
  assert.ok(existsSync(join(lab.outDir, "runs", "_discover", "preload.ready")), "eve info loaded the preload");
  assert.equal(hashTree(zooDir, ["node_modules", ".crashtest", ".eve"]), before);
});
