import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const pkg = JSON.parse(readFileSync(fileURLToPath(new URL("../../package.json", import.meta.url)), "utf8")) as {
  license?: string;
  files?: string[];
};
// npm ships only the LICENSE in the package's own folder, so the engine keeps a copy of the repository's.
const engineLicense = fileURLToPath(new URL("../../LICENSE", import.meta.url));
const rootLicense = fileURLToPath(new URL("../../../../LICENSE", import.meta.url));

test("the package ships the repository's MIT license", () => {
  assert.equal(pkg.license, "MIT");
  assert.ok(pkg.files?.includes("LICENSE"), "package.json files does not list LICENSE");
  assert.equal(readFileSync(engineLicense, "utf8"), readFileSync(rootLicense, "utf8"));
  assert.match(readFileSync(rootLicense, "utf8"), /^MIT License\r?\n\r?\nCopyright \(c\) 2026 ruizemanuel\r?\n/);
});
