// A fake formatter package for the tests of `crashtest fix`'s formatter step: a Node script under
// `<root>/node_modules/<package>` that reads stdin, applies the rules in its `rules.json` and writes the result.
// Every call appends its arguments, its working directory and whether stdin started with a byte order mark to
// `calls.log` next to it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** A replacement of every `from` with `to`, a failure with an exit code and stderr, or a hang. */
export type FakeRule = { from: string; to: string } | { exit: number; stderr: string } | { sleepMs: number };

export interface FakeCall {
  argv: string[];
  cwd: string;
  bom: boolean;
}

const CLI = `const fs = require("node:fs");
const path = require("node:path");
const rules = JSON.parse(fs.readFileSync(path.join(__dirname, "rules.json"), "utf8"));
let input = fs.readFileSync(0, "utf8");
fs.appendFileSync(
  path.join(__dirname, "calls.log"),
  JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), bom: input.startsWith("\\uFEFF") }) + "\\n",
);
for (const rule of rules) {
  if (rule.sleepMs !== undefined) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, rule.sleepMs);
  if (rule.exit !== undefined) {
    process.stderr.write(rule.stderr + "\\n");
    process.exit(rule.exit);
  }
  if (rule.from !== undefined) input = input.split(rule.from).join(rule.to);
}
process.stdout.write(input);
`;

/**
 * Installs a fake formatter package in `<root>/node_modules/<pkg>`. `bin` is the package's `bin` field, naming
 * `cli.js`: a string, or an object such as `{ oxfmt: "cli.js" }`. Returns the package directory.
 */
export function installFakeFormatter(root: string, pkg: string, bin: string | Record<string, string>, rules: FakeRule[] = []): string {
  const dir = join(root, "node_modules", ...pkg.split("/"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: pkg, version: "0.0.0", bin }));
  writeFileSync(join(dir, "cli.js"), CLI);
  writeFileSync(join(dir, "rules.json"), JSON.stringify(rules));
  return dir;
}

/** The calls the fake formatter in `dir` received, oldest first. */
export function fakeCalls(dir: string): FakeCall[] {
  const log = join(dir, "calls.log");
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as FakeCall);
}
