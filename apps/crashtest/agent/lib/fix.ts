// Pure rules of the fix flow: what the engine's fix result says, when a PR may be opened, what the PR says, and the
// steps that create it once. Nothing here is imported from the engine; the shapes are the subset of its JSON used.
import { z } from "zod";
import { LabInputError } from "./lab.ts";

/** A fix result as open_fix_pr takes it: stars are the engine's whole 1–5 (null is not evaluated). */
const STARS = z.number().int().min(1).max(5).nullable();
export const fixResultSchema = z.object({
  tool: z.string(),
  before: STARS,
  after: STARS,
  strategy: z.string().nullable(),
  improved: z.boolean(),
  worse: z.boolean(),
  runs: z.number().int().min(0),
  eve: z.string().nullable(),
});

/** What open_fix_pr is told about a tool's fix: the fields the guard compares with the lab. */
export type FixSummary = z.infer<typeof fixResultSchema>;

/** Where a fix's identity fields came from: the repository's crashtest.config.json, the fixer, or the defaults. */
export type IdentitySource = "config" | "fixer" | "default";

export interface FixResult {
  tool: string;
  before: number | null;
  after: number | null;
  strategy: string | null;
  improved: boolean;
  worse: boolean;
  /** The runs of the chosen candidate's lane, and the eve version of its lab (for the PR's lab line). */
  runs: number;
  eve: string | null;
  /** The fields the op-key is built from, and where they came from. */
  identity: string[];
  identitySource: IdentitySource;
}

interface RatingJson {
  stars: number | null;
  cells?: { cellId: string; kind: string }[];
}

interface FixOutcomeJson {
  tool: string;
  identity?: unknown;
  identitySource?: unknown;
  before: RatingJson;
  chosen: { strategy: string; after?: RatingJson; runs?: number; eveVersion?: string } | null;
}

/** The engine's identity source as the agent names it: `--identity` is how the fixer's choice reaches the engine. */
const SOURCES: Record<string, IdentitySource> = { flag: "fixer", config: "config", default: "default" };

/**
 * The requested tools whose identity the fixer must choose: those the report does not say come from the repository's
 * crashtest.config.json (whose identity the engine then uses as it is).
 */
export function fixerTools(report: { tools: { tool: string; identitySource?: string }[] }, tools: string[]): string[] {
  return tools.filter((tool) => report.tools.find((entry) => entry.tool === tool)?.identitySource !== "config");
}

/** A fix request names at most this many tools. */
export const MAX_FIX_TOOLS = 3;

/** The tools a fix covers when the request names none: the report's tools below 4 stars, in report order, at most 3. */
export function defaultFixTools(report: { tools: { tool: string; stars: number | null }[] }): string[] {
  return report.tools.filter((entry) => entry.stars !== null && entry.stars < 4).map((entry) => entry.tool).slice(0, MAX_FIX_TOOLS);
}

/** How bad a cell verdict is, as the engine orders them. */
const SEVERITY: Record<string, number> = { clean: 0, "phantom-failure": 1, "lost-effect": 1, dup: 2, invalid: 3 };

function severity(kind: string): number {
  return SEVERITY[kind] ?? 3;
}

/** Whether any cell of `after` has a worse verdict than the same cell before. */
function cellWorse(before: RatingJson, after: RatingJson): boolean {
  const was = new Map((before.cells ?? []).map((cell) => [cell.cellId, severity(cell.kind)]));
  return (after.cells ?? []).some((cell) => was.has(cell.cellId) && severity(cell.kind) > was.get(cell.cellId)!);
}

function isOutcome(json: unknown, tool: string): json is FixOutcomeJson {
  if (typeof json !== "object" || json === null) return false;
  const o = json as Record<string, unknown>;
  return o.tool === tool && typeof o.before === "object" && o.before !== null && "chosen" in o;
}

/** The result of `crashtest fix --tool <tool>` from its `.crashtest/fix/<tool>.json`. */
export function fixResultOf(json: unknown, tool: string): FixResult {
  if (!isOutcome(json, tool)) throw new Error(`the fix output is not a crashtest fix result for ${tool}`);
  const before = json.before.stars;
  const chosen = json.chosen;
  // An engine older than the identity source wrote neither field reliably: its identity reads as the defaults.
  const identity = Array.isArray(json.identity) ? json.identity.filter((field): field is string => typeof field === "string") : [];
  const identitySource = (typeof json.identitySource === "string" && Object.hasOwn(SOURCES, json.identitySource) ? SOURCES[json.identitySource] : undefined) ?? "default";
  if (chosen === null) return { tool, before, after: null, strategy: null, improved: false, worse: false, runs: 0, eve: null, identity, identitySource };
  const after = chosen.after?.stars ?? null;
  const improved = before !== null && after !== null && after > before;
  const worse = after === null || (before !== null && after < before) || (chosen.after !== undefined && cellWorse(json.before, chosen.after));
  return { tool, before, after, strategy: chosen.strategy, improved, worse, runs: chosen.runs ?? 0, eve: chosen.eveVersion ?? null, identity, identitySource };
}

/** Same tools in the same order, with the same stars and strategies. */
export function fixMatches(claimed: FixSummary[], lab: FixSummary[]): boolean {
  return (
    claimed.length === lab.length &&
    claimed.every((c, i) => {
      const l = lab[i]!;
      return c.tool === l.tool && c.before === l.before && c.after === l.after && c.strategy === l.strategy;
    })
  );
}

/**
 * One tool's patch as the approval shows it: its identity fields, where they came from, the first lines of the tool
 * file's diff (what the approval shows, and what the model copies), and how many lines it leaves out.
 */
export interface FixPatch {
  tool: string;
  identity: string[];
  identitySource: IdentitySource;
  diff: string;
  moreLines: number;
}

export const fixPatchSchema = z.object({
  tool: z.string(),
  identity: z.array(z.string()).max(20),
  identitySource: z.enum(["config", "fixer", "default"]),
  diff: z.string(),
  moreLines: z.number().int().min(0),
});

/** What open_fix_pr is given (copied by the model from prepare_fix) and what the lab saved for it. */
export interface FixClaim {
  results: FixSummary[];
  files: string[];
  patches: FixPatch[];
  notes: string[];
}

function samePatches(claimed: FixPatch[], lab: FixPatch[]): boolean {
  return (
    claimed.length === lab.length &&
    claimed.every((c, i) => {
      const l = lab[i]!;
      return c.tool === l.tool && c.identitySource === l.identitySource && c.diff === l.diff && c.moreLines === l.moreLines && c.identity.length === l.identity.length && c.identity.every((field, j) => field === l.identity[j]);
    })
  );
}

/**
 * A PR may be opened only for the lab's own results and files (the ones the approval named), when at least one tool
 * improved and none got worse. The approval shows the patches and notes the model passed, so they must be the lab's,
 * character for character.
 */
export function openFixGuard(claimed: FixClaim, lab: FixClaim): { ok: true } | { ok: false; error: string } {
  if (!fixMatches(claimed.results, lab.results)) return { ok: false, error: "the fix summary does not match the lab's fix result; run prepare_fix again" };
  const named = [...new Set(claimed.files)].sort();
  const written = [...new Set(lab.files)].sort();
  if (named.length !== written.length || named.some((file, i) => file !== written[i])) {
    return { ok: false, error: "the files to commit do not match the files the lab's fix changed; run prepare_fix again" };
  }
  if (!samePatches(claimed.patches, lab.patches) || claimed.notes.length !== lab.notes.length || claimed.notes.some((note, i) => note !== lab.notes[i])) {
    return { ok: false, error: "the patches or notes differ from the lab's fix, so the approval would not show what is committed; pass them exactly as prepare_fix returned them" };
  }
  if (written.length === 0) return { ok: false, error: "the lab's fix changed no file, so there is nothing to open a pull request for" };
  if (!lab.results.some((result) => result.improved)) return { ok: false, error: "no tool improved in the lab, so there is nothing to open a pull request for" };
  if (lab.results.some((result) => result.worse)) return { ok: false, error: "a fix made a cell worse in the lab, so no pull request is opened" };
  return { ok: true };
}

/**
 * The repo-relative files a fix PR commits: those the engine's chosen candidates for the requested `tools` wrote
 * (`chosen.files`, relative to the app dir), and the files any fix of the audit created (the helper a later patch
 * reuses), kept only when git sees them changed. A tool file an earlier request patched, and anything else that
 * changed in the clone, is left out: the approval shows only the requested tools' diffs.
 */
export function patchFilesOf(appDir: string, outcomes: unknown[], changed: string[], tools: string[]): string[] {
  const written = new Set<string>();
  for (const outcome of outcomes) {
    const o = outcome as { tool?: unknown; chosen?: { files?: unknown } } | null;
    const files = o?.chosen?.files;
    if (!Array.isArray(files)) continue;
    const requested = typeof o?.tool === "string" && tools.includes(o.tool);
    for (const file of files) {
      const f = file as { path?: unknown; before?: unknown } | null;
      const created = f?.before === null;
      if (typeof f?.path === "string" && f.path !== "" && (requested || created)) written.add(appDir === "." ? f.path : `${appDir}/${f.path}`);
    }
  }
  return [...new Set(changed)].filter((path) => written.has(path)).sort();
}

/** Whether GitHub's compare of `<default>...<base>` puts the base on the default branch (its tip or an ancestor). */
export function baseIsOnDefault(status: string | undefined): boolean {
  return status === "identical" || status === "behind";
}

/**
 * The engine's notes for a patch: the trade-off, the store, what production requires and why the formatter did not
 * run. A note can carry the target repo's text (a formatter's stderr), and it is posted in the thread and the PR, so
 * it never carries an @.
 */
export function fixNotes(stdout: string): string[] {
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^(Trade-off:|Store:|Production requires|Format:)/.test(line))
    .map((line) => line.replaceAll("@", ""));
}

const HUNK = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/;

/**
 * The section of `path` in a `crashtest fix` patch (file headers only, one `--- a/<path>` / `+++ b/<path>` section per
 * file), without a trailing newline, or null when the patch has none. Hunks are read by their line counts, so a
 * changed line that looks like a file header stays in its hunk.
 */
export function toolDiffOf(patch: string, path: string): string | null {
  const lines = patch.split("\n");
  let i = 0;
  // Walk section by section: a header pair, then its hunks.
  while (i < lines.length - 1) {
    if (!lines[i]!.startsWith("--- ") || !lines[i + 1]!.startsWith("+++ ")) return null;
    const start = i;
    const mine = lines[i] === `--- a/${path}` && lines[i + 1] === `+++ b/${path}`;
    i += 2;
    for (let hunk = HUNK.exec(lines[i] ?? ""); hunk !== null; hunk = HUNK.exec(lines[i] ?? "")) {
      let old = hunk[1] === undefined ? 1 : Number(hunk[1]);
      let added = hunk[2] === undefined ? 1 : Number(hunk[2]);
      i += 1;
      while (i < lines.length && (old > 0 || added > 0 || lines[i]!.startsWith("\\"))) {
        const kind = lines[i]![0];
        if (kind === " " || kind === undefined) [old, added] = [old - 1, added - 1];
        else if (kind === "-") old -= 1;
        else if (kind === "+") added -= 1;
        else if (kind !== "\\") return null;
        i += 1;
      }
    }
    if (mine) return lines.slice(start, i).join("\n");
  }
  return null;
}

/**
 * The patch the approval shows for a fixed tool: the first lines of the section of `<tool>.patch` for its tool file,
 * the chosen candidate's file that existed before the fix (the helper it creates did not). Null when there is none.
 * The rest of the diff is in the pull request; the model only has to copy what the person sees.
 */
export function fixPatchOf(outcome: unknown, result: FixResult, patch: string | null): FixPatch | null {
  const files = (outcome as { chosen?: { files?: unknown } } | null)?.chosen?.files;
  if (patch === null || !Array.isArray(files)) return null;
  const toolFile = files.find((file) => {
    const f = file as { path?: unknown; before?: unknown } | null;
    return typeof f?.path === "string" && typeof f.before === "string";
  }) as { path: string } | undefined;
  const diff = toolFile === undefined ? null : toolDiffOf(patch, toolFile.path);
  if (diff === null) return null;
  const lines = diff.split("\n");
  const shown = lines.slice(0, APPROVAL_DIFF_LINES);
  return { tool: result.tool, identity: result.identity, identitySource: result.identitySource, diff: shown.join("\n"), moreLines: lines.length - shown.length };
}

/** How the approval and the PR name where a tool's identity fields came from. */
const SOURCE_LABEL: Record<IdentitySource, string> = {
  config: "from crashtest.config.json",
  fixer: "chosen by the fixer",
  default: "Crashtest's default",
};

/** Identity fields as code spans; a field cannot leave its span or the line. */
function fieldList(fields: string[]): string {
  return fields.length === 0 ? "none" : fields.map((field) => `\`${field.replace(/[`\r\n]/g, "")}\``).join(", ");
}

/** At most this many diff lines per tool in the approval request. */
const APPROVAL_DIFF_LINES = 80;

/** A fenced diff block whose fence is longer than any run of backticks in the diff, and the count of lines left out. */
function diffBlock(diff: string, moreLines: number): string[] {
  const lines = diff.split("\n");
  const shown = lines.slice(0, APPROVAL_DIFF_LINES);
  const longest = Math.max(0, ...[...shown.join("\n").matchAll(/`+/g)].map((run) => run[0].length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  const block = [`${fence}diff`, ...shown, fence];
  const hidden = lines.length - shown.length + moreLines;
  if (hidden > 0) block.push(`… ${hidden} more lines in the pull request`);
  return block;
}

/**
 * The approval request of open_fix_pr: the question, each tool's stars, identity and diff, the files, the engine's
 * notes and the lab caveat. It is built from the call's input, which the guard then checks against the lab.
 */
export function approvalText(input: FixClaim): string {
  const lines = ["Open a pull request with the crash-safety fix?"];
  for (const result of input.results) {
    lines.push("", `\`${result.tool}\`: ${stars(result.before)} → ${stars(result.after)} with ${result.strategy ?? "no patch"}`);
    const patch = input.patches.find((entry) => entry.tool === result.tool);
    if (patch === undefined) continue;
    lines.push(`Identity (${SOURCE_LABEL[patch.identitySource]}): ${fieldList(patch.identity)}`, "", ...diffBlock(patch.diff, patch.moreLines));
  }
  lines.push("", "Files:", ...input.files.map((file) => `- \`${file}\``));
  if (input.notes.length > 0) lines.push("", "Notes:", ...input.notes.map((note) => `- ${note}`));
  lines.push("", "The fix was checked in the lab only.");
  return lines.join("\n");
}

/**
 * The path in the lab that `read_source` reads for `path`, relative to the app dir. An absolute path, a drive or UNC
 * path, a `..` segment, a backslash or an `.env*` file is refused.
 */
export function sourcePathOf(appDir: string, path: string): string {
  const refuse = (why: string): never => {
    throw new LabInputError(`read_source refuses ${JSON.stringify(path)}: ${why}`);
  };
  if (path === "") refuse("the path is empty");
  if (path.includes("\\")) refuse("use forward slashes");
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) refuse("the path must be relative to the app directory");
  const segments = path.split("/").filter((segment) => segment !== "" && segment !== ".");
  if (segments.includes("..")) refuse("the path must stay inside the app directory");
  if (segments.length === 0) refuse("the path names no file");
  if (/^\.env/i.test(segments.at(-1)!)) refuse("environment files are never read");
  const rel = segments.join("/");
  return appDir === "." ? rel : `${appDir}/${rel}`;
}

/** The identity fields the fixer chose, checked before they reach `--identity`: input field names only. */
export function identityFields(fields: string[]): string[] {
  if (fields.length === 0) throw new LabInputError("the fixer chose no identity fields");
  for (const field of fields) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(field)) throw new LabInputError(`identity field ${JSON.stringify(field)} is not an input field name`);
  }
  return fields;
}

/** A repo-relative path a fix PR may write: plain, relative, never under `.github/` or `.git/`. */
function isPatchPath(path: unknown): boolean {
  if (typeof path !== "string" || path === "" || path.includes("\\") || path.startsWith("/")) return false;
  const segments = path.split("/");
  return !segments.some((segment) => segment === "" || segment === "." || segment === "..") && segments[0] !== ".github" && segments[0] !== ".git";
}

/** `call.settled` carries no tool name: open_fix_pr's output is recognized by its shape, and only a safe one is accepted. */
export function isFixPrOutput(output: unknown): output is { auditId: string; repository: string; base: string; branch: string; title: string; body: string; files: { path: string; content: string }[] } {
  if (typeof output !== "object" || output === null) return false;
  const o = output as Record<string, unknown>;
  return (
    typeof o.auditId === "string" &&
    /^a[0-9a-f]{12}$/.test(o.auditId) &&
    typeof o.repository === "string" &&
    typeof o.base === "string" &&
    /^[0-9a-f]{40}$/.test(o.base) &&
    o.branch === prBranch(o.auditId) &&
    typeof o.title === "string" &&
    typeof o.body === "string" &&
    Array.isArray(o.files) &&
    o.files.length > 0 &&
    o.files.every((file) => typeof file === "object" && file !== null && isPatchPath((file as Record<string, unknown>).path) && typeof (file as Record<string, unknown>).content === "string")
  );
}

export function prBranch(auditId: string): string {
  return `crashtest/fix-${auditId}`;
}

export function prTitle(tools: string[]): string {
  return `Crash-safety fix for ${tools.map((tool) => `\`${tool}\``).join(", ")}`;
}

function stars(value: number | null): string {
  return value === null ? "not evaluated" : `${"★".repeat(value)}${"☆".repeat(5 - value)}`;
}

/**
 * The PR body: the fix marker, one line per tool, each patched tool's identity fields and their source, the engine's
 * notes, the lab conditions and the approver, with no @.
 */
/** The job that runs Crashtest's reusable workflow on the audited app; the fix PR offers it to keep the rating. */
function ciSnippet(appDir: string): string[] {
  return ["```yaml", "jobs:", "  crashtest:", "    uses: ruizemanuel/crashtest/.github/workflows/crashtest.yml@main", "    with:", `      app: ${appDir}`, "      min-stars: 4", "```"];
}

export function prBody(o: { auditId: string; results: FixResult[]; notes: string[]; runs: number; eve: string; commit: string; approver: string; appDir: string }): string {
  const lines = [
    `<!-- crashtest:fix:${o.auditId} -->`,
    "## Crash-safety fix",
    "",
    "Crashtest crashed these tools mid-turn in a lab, applied the patch below and crashed them again:",
    "",
    ...o.results.map((r) => `- \`${r.tool}\`: ${stars(r.before)} → ${stars(r.after)} with ${r.strategy ?? "no patch"}`),
  ];
  const patched = o.results.filter((r) => r.strategy !== null);
  if (patched.length > 0) {
    lines.push("", "Identity fields:", "", ...patched.map((r) => `- \`${r.tool}\`: ${fieldList(r.identity)} (${SOURCE_LABEL[r.identitySource]})`));
  }
  if (o.notes.length > 0) lines.push("", "Notes:", "", ...[...new Set(o.notes)].map((note) => `- ${note}`));
  lines.push(
    "",
    `In lab: ${o.runs} runs, eve ${o.eve}, commit ${o.commit.slice(0, 7)}.`,
    "The lab result describes the lab only; review the patch before merging.",
    "",
    "Keep this rating in CI:",
    "",
    ...ciSnippet(o.appDir),
    "",
    `Approved in the thread by ${o.approver.replaceAll("@", "")}.`,
    "",
  );
  return lines.join("\n");
}

/** An identity as eve passes it to a tool: the GitHub channel puts the login in `subject` and `attributes.user_login`. */
export type Identity = { attributes?: Readonly<Record<string, unknown>>; subject?: string };

/**
 * Who approved the fix PR. eve 1.5.0 sets `ctx.approval` only under an approval `response` policy; with the default
 * rule only the requester may answer, so the approver is the turn's caller. The first non-empty login wins.
 */
export function approverOf(approval: { responder: Identity } | undefined, caller: Identity | null | undefined): string {
  for (const who of [approval?.responder, caller]) {
    for (const value of [who?.attributes?.user_login, who?.subject]) {
      if (typeof value === "string" && value !== "") return value;
    }
  }
  return "the requester";
}

/** The comment that links the PR in the thread, posted once per audit. */
export function prComment(auditId: string, url: string): string {
  return `<!-- crashtest:pr:${auditId} -->\nThe fix pull request: ${url}`;
}

/** What is left to do to open the audit's PR: an existing branch, PR or link comment is reused, not made again. */
export function prSteps(existing: { ref: boolean; pr: string | null; commented: boolean }): ("create-tree" | "create-commit" | "create-ref" | "create-pr" | "comment")[] {
  const steps: ("create-tree" | "create-commit" | "create-ref" | "create-pr" | "comment")[] = [];
  if (!existing.ref) steps.push("create-tree", "create-commit", "create-ref");
  if (existing.pr === null) steps.push("create-pr");
  if (!existing.commented) steps.push("comment");
  return steps;
}
