import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { formatEdited } from "../../src/fix/format.ts";
import { fakeCalls, installFakeFormatter } from "./fake-formatter.ts";

const PATH = "agent/tools/x.ts";
const ORIGINAL = "const x = 1;\n";
const EDITED = "const x = 1;\nonce(a);\n";
/** A rule that only the codemod's text triggers. */
const SPLIT_ONCE = { from: "once(a)", to: "once(\n  a,\n)" };
const FORMATTED = "const x = 1;\nonce(\n  a,\n);\n";

function tempRoot(t: TestContext, files: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), "ct-format-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
  return root;
}

test("no formatter config leaves the edit as it is", (t) => {
  const root = tempRoot(t);
  const oxfmt = installFakeFormatter(root, "oxfmt", { oxfmt: "cli.js" }, [SPLIT_ONCE]);

  assert.deepEqual(formatEdited(root, PATH, ORIGINAL, EDITED), { formatter: null, applied: false, text: EDITED });
  assert.deepEqual(fakeCalls(oxfmt), [], "an installed formatter without a config is not run");
});

test("oxfmt formats the edited file through stdin with the app-relative path", (t) => {
  const root = tempRoot(t, { "oxfmt.config.ts": "export default {};\n" });
  const oxfmt = installFakeFormatter(root, "oxfmt", { oxfmt: "cli.js" }, [SPLIT_ONCE]);

  assert.deepEqual(formatEdited(root, PATH, ORIGINAL, EDITED), { formatter: "oxfmt", applied: true, text: FORMATTED });
  const calls = fakeCalls(oxfmt);
  assert.equal(calls.length, 2, "the original is checked, then the edit is formatted");
  for (const call of calls) {
    assert.deepEqual(call.argv, [`--stdin-filepath=${PATH}`]);
    assert.equal(realpathSync(call.cwd), realpathSync(root));
  }
});

test("a byte order mark is kept away from the formatter and put back", (t) => {
  const root = tempRoot(t, { ".oxfmtrc.json": "{}\n" });
  const oxfmt = installFakeFormatter(root, "oxfmt", { oxfmt: "cli.js" }, [SPLIT_ONCE]);
  const bom = "﻿";

  assert.deepEqual(formatEdited(root, PATH, bom + ORIGINAL, bom + EDITED), { formatter: "oxfmt", applied: true, text: bom + FORMATTED });
  assert.deepEqual(
    fakeCalls(oxfmt).map((call) => call.bom),
    [false, false],
  );
});

test("an original the formatter would change is left unformatted, with a reason", (t) => {
  const root = tempRoot(t, { "oxfmt.config.ts": "export default {};\n" });
  const oxfmt = installFakeFormatter(root, "oxfmt", { oxfmt: "cli.js" }, [{ from: "const x = 1;", to: "const x = 1" }]);

  assert.deepEqual(formatEdited(root, PATH, ORIGINAL, EDITED), {
    formatter: "oxfmt",
    applied: false,
    reason: `${PATH} is not formatted with oxfmt, so formatting it would change more than the fix`,
    text: EDITED,
  });
  assert.equal(fakeCalls(oxfmt).length, 1, "the edit is not formatted");
});

test("a formatter that fails leaves the edit unformatted with its first stderr line", (t) => {
  const root = tempRoot(t, { "oxfmt.config.ts": "export default {};\n" });
  installFakeFormatter(root, "oxfmt", { oxfmt: "cli.js" }, [{ exit: 2, stderr: `\nboom: ${"x".repeat(300)}\nsecond line` }]);

  const outcome = formatEdited(root, PATH, ORIGINAL, EDITED);

  assert.equal(outcome.applied, false);
  assert.equal(outcome.formatter, "oxfmt");
  assert.equal(outcome.text, EDITED);
  assert.equal(outcome.reason, `oxfmt failed: ${`boom: ${"x".repeat(300)}`.slice(0, 200)}`);
});

test("a formatter that exceeds the timeout leaves the edit unformatted", (t) => {
  const root = tempRoot(t, { "oxfmt.config.ts": "export default {};\n" });
  installFakeFormatter(root, "oxfmt", { oxfmt: "cli.js" }, [{ sleepMs: 2000 }]);

  assert.deepEqual(formatEdited(root, PATH, ORIGINAL, EDITED, 200), {
    formatter: "oxfmt",
    applied: false,
    reason: "oxfmt did not finish in 0.2 s",
    text: EDITED,
  });
});

test("a configured formatter that is not installed is reported", (t) => {
  const root = tempRoot(t, { "biome.jsonc": "{}\n" });

  assert.deepEqual(formatEdited(root, PATH, ORIGINAL, EDITED), {
    formatter: "biome",
    applied: false,
    reason: "biome is configured but not installed",
    text: EDITED,
  });
});

test("biome and prettier get their own arguments", (t) => {
  const biomeRoot = tempRoot(t, { "biome.json": "{}\n" });
  const biome = installFakeFormatter(biomeRoot, "@biomejs/biome", { biome: "cli.js" }, [SPLIT_ONCE]);
  const prettierRoot = tempRoot(t, { "package.json": JSON.stringify({ name: "app", prettier: { semi: true } }) });
  const prettier = installFakeFormatter(prettierRoot, "prettier", "./cli.js", [SPLIT_ONCE]);

  assert.deepEqual(formatEdited(biomeRoot, PATH, ORIGINAL, EDITED), { formatter: "biome", applied: true, text: FORMATTED });
  assert.deepEqual(formatEdited(prettierRoot, PATH, ORIGINAL, EDITED), { formatter: "prettier", applied: true, text: FORMATTED });
  assert.deepEqual(fakeCalls(biome)[0]?.argv, ["format", `--stdin-file-path=${PATH}`]);
  assert.deepEqual(fakeCalls(prettier)[0]?.argv, ["--stdin-filepath", PATH]);
});

test("a prettier config file is found too", (t) => {
  const root = tempRoot(t, { ".prettierrc.yaml": "semi: true\n" });
  installFakeFormatter(root, "prettier", "./cli.js", [SPLIT_ONCE]);

  assert.deepEqual(formatEdited(root, PATH, ORIGINAL, EDITED), { formatter: "prettier", applied: true, text: FORMATTED });
});

test("oxfmt wins when several formatters are configured", (t) => {
  const root = tempRoot(t, { ".prettierrc": "{}\n", "biome.json": "{}\n", ".oxfmtrc.jsonc": "{}\n" });
  const oxfmt = installFakeFormatter(root, "oxfmt", { oxfmt: "cli.js" }, [SPLIT_ONCE]);
  const biome = installFakeFormatter(root, "@biomejs/biome", { biome: "cli.js" }, [SPLIT_ONCE]);
  const prettier = installFakeFormatter(root, "prettier", "./cli.js", [SPLIT_ONCE]);

  assert.equal(formatEdited(root, PATH, ORIGINAL, EDITED).formatter, "oxfmt");
  assert.equal(fakeCalls(oxfmt).length, 2);
  assert.deepEqual([fakeCalls(biome), fakeCalls(prettier)], [[], []]);
});

test("the formatter is found in a node_modules above the root, as Node finds it", (t) => {
  const app = tempRoot(t);
  const lab = join(app, ".crashtest", "lab-fix-ledger-guard");
  const oxfmt = installFakeFormatter(app, "oxfmt", { oxfmt: "cli.js" }, [SPLIT_ONCE]);
  installFakeFormatter(lab, "unrelated", "./cli.js");
  writeFileSync(join(lab, "oxfmt.config.ts"), "export default {};\n");

  assert.deepEqual(formatEdited(lab, PATH, ORIGINAL, EDITED), { formatter: "oxfmt", applied: true, text: FORMATTED });
  assert.equal(realpathSync(fakeCalls(oxfmt)[0]!.cwd), realpathSync(lab));
});
