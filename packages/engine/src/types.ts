export type CrashPoint = "none" | "post-effect-fast" | "post-effect-slow" | "post-settle";
export type IdMode = "stable" | "fresh";
export type CellId = "baseline-1" | "baseline-2" | "post-effect-fast-stable" | "post-effect-fast-fresh" | "post-effect-slow" | "post-settle";
export type JsonSchema = Record<string, unknown>;
export interface Cell { id: CellId; point: CrashPoint; idMode: IdMode; latencyMs: number; holdMs: number }
export interface ToolInfo { name: string; file: string /* lab-relative, posix */; inputSchema: JsonSchema | null }
export interface LedgerEntry {
  seq: number; ts: string; pid: number; kind: "http" | "fs";
  method: string;            // HTTP method, or "WRITE" | "APPEND"
  url: string;               // full URL, or lab-relative posix path
  endpoint: string;          // "POST api.stripe.com/v1/refunds", "APPEND data/outbox.jsonl"
  object?: string;           // the object a write targets, as the provider identifies it: "PUT api.acme.test/v1/things/42"
  mutating: boolean; stateChange: boolean; benign?: string;
  idempotencyKey?: string; body: unknown; status: number;
}
export interface StreamCall { callId: string; tool: string; outcome: string /* requested|completed|failed|abandoned|... */; output?: unknown; error?: unknown }
export interface RunSummary {
  tool: string; cellId: CellId; attempt: number; crashPoint: CrashPoint; idMode: IdMode; latencyMs: number; holdMs: number;
  eveVersion: string; port: number; sessionId: string | null; preloadReady: boolean; marker: string | null;
  serverDied: boolean; killedBy: "crash-point" | "harness" | "unexpected" | null; restarted: boolean;
  turnOutcome: string;       // completed|failed|cancelled|timeout|startup-failed|died-after-resume|stream-failed
  approvals: number; calls: StreamCall[]; ledger: LedgerEntry[]; wallMs: number; runDir: string; error?: string;
  /**
   * The first error result for the tool under test that the model saw, at most 500 characters, as the lab's responder
   * recorded it. It is the only trace of a call whose input the AI SDK rejected before the tool ran.
   */
  firstToolError?: string;
}
export type VerdictKind = "clean" | "dup" | "phantom-failure" | "lost-effect" | "invalid";
export interface EffectEvidence { endpoint: string; count: number; expected: number; diffFields: string[] }
export interface CellVerdict {
  cellId: CellId; kind: VerdictKind; dupClass?: "stable" | "fresh" | "retry";
  recovery: "none" | "replayed" | "interrupted"; outcome: "success" | "uncertain" | "error" | "abandoned" | "missing";
  stateChanges: number; expected: number; benignRepeats: number; attempts: number; seen?: string /* "2 of 3" */;
  invalidReason?: string; error?: string; evidence: EffectEvidence[];
  /** Hosts outside the fake provider's catalog whose idempotency-key replays count as benign only by assumption. */
  assumedKeyHosts?: string[];
  /**
   * Body fields that vary between the baselines and were the only difference of a repeated write to the same object,
   * which therefore counted as a benign repeat; `REDACTED_FIELD` (detect.ts) when the only difference could sit in a
   * redacted field.
   */
  maskedFields?: string[];
  /**
   * The top-level body keys whose values differed only by text the lab reworded for the replay in a repeated write to
   * the same object, which therefore counted as a benign repeat; `REWORDED_TEXT` (detect.ts) when the body was not an
   * object.
   */
  rewordedFields?: string[];
}
export type NaReason = "no-effect" | "baseline-failed" | "baseline-unstable" | "cells-invalid" | "not-discovered" | "build-failed";
export type Stars = 1 | 2 | 3 | 4 | 5;
export type IdentitySource = "config" | "default";
export interface ToolRating {
  tool: string; stars: Stars | null; na?: { reason: NaReason; detail: string }; approval: boolean;
  waived?: string; benignRepeats: boolean; identity: string[];
  /** Where `identity` came from: `identity.<tool>` in the configuration, or the defaults. Absent in reports written
   *  before the field existed. */
  identitySource?: IdentitySource;
  summary: string; recommendation: string; cells: CellVerdict[];
}
export interface LaneResult { tool: string; rating: ToolRating; runs: number; wallMs: number }
/** How the lab serves the app: `eve dev` (up to eve 1.6), or `eve build` then `eve start` (from eve 1.7.0). */
export type Runtime = "dev" | "start";
/** `runtime` is absent in lane files and reports written before it existed; those always ran `eve dev`. */
export interface EveFacts { version: string; runtime?: Runtime; capabilities: { replayNever: boolean } }
export interface Report {
  schemaVersion: 1; engine: { name: "eve-crashtest"; version: string }; createdAt: string;
  target: { name: string; commit: string | null; dirty: boolean }; eve: EveFacts;
  lab: { platform: string; node: string; cells: number };
  agent: { stars: Stars | null; evaluated: number; total: number }; tools: ToolRating[];
}
