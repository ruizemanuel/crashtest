// The repo's own formatter, run by `crashtest fix` on the tool file a codemod edited, so the patch reads like the
// rest of the repo and its format check passes. Only a formatter the app declares with a config file at its root
// and has installed is run, only when the original file is already formatted with it (otherwise the patch would
// carry formatting changes that are not the fix's), and only to format: no lint fixes. It reads the text on stdin
// with the app-relative path, so its config and ignore files resolve from the app copy's root. A formatter that is
// missing, fails or hangs leaves the edit as the codemod wrote it, and the outcome says why.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export type FormatterName = "oxfmt" | "biome" | "prettier";

export interface FormatOutcome {
  /** The formatter the app declares, or null when it declares none. */
  formatter: FormatterName | null;
  applied: boolean;
  /** Why a declared formatter was not applied. */
  reason?: string;
}

interface Formatter {
  name: FormatterName;
  /** Config files at the app root that declare it. */
  configs: readonly string[];
  /** Whether a `package.json` key declares it. */
  packageKey?: string;
  pkg: string;
  args: (path: string) => string[];
}

const JS_EXTENSIONS = ["js", "cjs", "mjs", "ts", "cts", "mts"];

/** In the order they are looked for: the first one declared is the one that runs. */
const FORMATTERS: readonly Formatter[] = [
  {
    name: "oxfmt",
    configs: [".oxfmtrc.json", ".oxfmtrc.jsonc", ...["ts", "mts", "cts", "js", "mjs", "cjs"].map((ext) => `oxfmt.config.${ext}`)],
    pkg: "oxfmt",
    args: (path) => [`--stdin-filepath=${path}`],
  },
  {
    name: "biome",
    configs: ["biome.json", "biome.jsonc"],
    pkg: "@biomejs/biome",
    args: (path) => ["format", `--stdin-file-path=${path}`],
  },
  {
    name: "prettier",
    configs: [
      ".prettierrc",
      ...["json", "json5", "yaml", "yml", "toml", ...JS_EXTENSIONS].map((ext) => `.prettierrc.${ext}`),
      ...JS_EXTENSIONS.map((ext) => `prettier.config.${ext}`),
    ],
    packageKey: "prettier",
    pkg: "prettier",
    args: (path) => ["--stdin-filepath", path],
  },
];

const DEFAULT_TIMEOUT_MS = 30_000;
const BOM = "﻿";

/**
 * Formats `edited`, the codemod's text of the app-relative posix `path`, with the formatter the app at `root`
 * declares. `original` is the file before the codemod. The returned text is `edited` unless `applied` is true.
 */
export function formatEdited(
  root: string,
  path: string,
  original: string,
  edited: string,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): FormatOutcome & { text: string } {
  const formatter = declaredFormatter(root);
  if (formatter === null) return { formatter: null, applied: false, text: edited };
  const { name } = formatter;
  const notApplied = (reason: string): FormatOutcome & { text: string } => ({ formatter: name, applied: false, reason, text: edited });

  const bin = installedBin(root, formatter);
  if (bin === null) return notApplied(`${name} is configured but not installed`);

  const bom = edited.startsWith(BOM) ? BOM : "";
  const plainOriginal = original.startsWith(BOM) ? original.slice(1) : original;
  const check = run(root, bin, formatter, path, plainOriginal, timeoutMs);
  if ("failure" in check) return notApplied(check.failure);
  if (check.text !== plainOriginal) return notApplied(`${path} is not formatted with ${name}, so formatting it would change more than the fix`);

  const formatted = run(root, bin, formatter, path, edited.slice(bom.length), timeoutMs);
  if ("failure" in formatted) return notApplied(formatted.failure);
  return { formatter: name, applied: true, text: bom + formatted.text };
}

/** The first formatter with a config at `root`, or null. */
function declaredFormatter(root: string): Formatter | null {
  let packageKeys: string[] = [];
  try {
    const pkg: unknown = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    if (typeof pkg === "object" && pkg !== null && !Array.isArray(pkg)) packageKeys = Object.keys(pkg);
  } catch {
    // No package.json, or one that does not parse: no key declares a formatter.
  }
  return (
    FORMATTERS.find(
      (formatter) =>
        formatter.configs.some((config) => existsSync(join(root, config))) ||
        (formatter.packageKey !== undefined && packageKeys.includes(formatter.packageKey)),
    ) ?? null
  );
}

/** The bin script of the formatter's package in the first `node_modules` that has it, from `root` up. */
function installedBin(root: string, formatter: Formatter): string | null {
  for (let dir = resolve(root); ; dir = dirname(dir)) {
    const pkgDir = join(dir, "node_modules", ...formatter.pkg.split("/"));
    const manifest = join(pkgDir, "package.json");
    if (existsSync(manifest)) {
      try {
        const { bin } = JSON.parse(readFileSync(manifest, "utf8")) as { bin?: unknown };
        const entry = typeof bin === "string" ? bin : typeof bin === "object" && bin !== null ? (bin as Record<string, unknown>)[formatter.name] : undefined;
        if (typeof entry !== "string") return null;
        const script = resolve(pkgDir, entry);
        return existsSync(script) ? script : null;
      } catch {
        return null;
      }
    }
    if (dirname(dir) === dir) return null;
  }
}

/** Runs the formatter on `text` through stdin; its stdout, or why it gave none. */
function run(root: string, bin: string, formatter: Formatter, path: string, text: string, timeoutMs: number): { text: string } | { failure: string } {
  const result = spawnSync(process.execPath, [bin, ...formatter.args(path)], {
    cwd: root,
    input: text,
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true,
  });
  const code = (result.error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ETIMEDOUT") return { failure: `${formatter.name} did not finish in ${timeoutMs / 1000} s` };
  if (result.error !== undefined) return { failure: `${formatter.name} failed: ${firstLine(result.error.message)}` };
  if (result.status !== 0) {
    const detail = firstLine(result.stderr ?? "") || (result.signal !== null ? `killed by ${result.signal}` : `exit code ${result.status}`);
    return { failure: `${formatter.name} failed: ${detail}` };
  }
  return { text: result.stdout };
}

/** The first line of `text` with something on it, at most 200 characters. */
function firstLine(text: string): string {
  return (text.split(/\r?\n/).find((line) => line.trim() !== "") ?? "").trim().slice(0, 200);
}
