# M5 eve 1.7 findings

Summary (2026-12-03; branch `m5-eve17`; Windows 10 and Docker `node:24-bookworm` with 4 CPUs, Node 24; every run
used the scripted mock model, so no tokens were spent):

- **eve 1.7.0's `eve dev` cannot resume a session after a crash.** Since eve PR #7010 it runs in process and keeps
  sessions in memory, so the engine could not rate any tool on it.
- **From eve 1.7.0 on, the lab builds the app once with `eve build` and serves each cell with `eve start`**, which
  keeps sessions in `.eve/.workflow-data` and resumes them on its own when it starts again. Up to eve 1.6 nothing
  changed: the lab runs `eve dev`, and the zoo's ratings on eve 1.5.0 are the same.
- **The runtime changes what a crash shows.** Under `eve start`, eve has already stored more of the interrupted
  attempt at each crash point, so it tells the model about the interrupted call instead of running the step again.
  On eve 1.5.0, 1.6.1 and 1.7.0 alike, the zoo's `naive` rates 3 stars under `eve start` (1 under `eve dev`) and
  `approval_naive` 5 (2 under `eve dev`).
- **The canary keeps one reference per runtime.** The `eve start` reference comes from two identical eve 1.5.0 runs.
  eve 1.6.1 (twice) and eve 1.7.0 read the same as it.
- **A lane under `eve start` costs about half the CPU of one under `eve dev`**: the build takes 3 to 5 s, and fewer
  findings need confirmation runs.

## What changed in eve 1.7.0

eve PR #7010 made `eve dev` run in process. With eve 1.7.0 and no engine involved:

- sessions are `session_…`, and `.eve/in-process/` appears instead of `.eve/.workflow-data`;
- `eve dev --resume` is accepted, but the host ignores it: `eve dev` always uses `createInProcessDevelopmentServer`
  and `createInProcessRuntime`, which keep runs in a `Map`;
- even a session that settled cleanly, without a crash, answers `HTTP 503 Session stream unavailable` after the
  server is stopped and started again with `--resume`.

eve 1.6.1 still writes `.eve/.workflow-data/world.db` and `wrun_…` sessions. eve 1.7.0's own docs still describe
persistence: `concepts/execution-model-and-durability` says that local development persists workflow runs under
`.eve/.workflow-data`, and `reference/cli` ("Local workflow recovery") says that `eve dev --resume` recovers
unfinished runs. In the engine, the first crash cell on eve 1.7.0 ended invalid: one POST in the ledger and a 503 on
the stream read after the restart. The M4 canary reported eve 1.7.0 as failed ([ops findings](m4-ops.md#the-release-canary)).

## The start runtime

- **The rule.** `eve start` from eve 1.7.0, its prereleases included; `eve dev` below it. `CRASHTEST_RUNTIME=dev` or
  `start` (any case, spaces ignored, empty means unset) forces it for a run, so a later eve release that breaks the
  rule needs no new engine; any other value is a configuration error. The plan, `lane`, the report and the canary name
  the runtime next to the version: `eve 1.7.0 (eve start)`.
- **The build.** `eve build` runs once per lab, before its first cell, without the preload, with eve's telemetry off,
  without any `CT_*` and without `VERCEL`: eve 1.7.0 reads `VERCEL` at build time and would build for Vercel. It
  works with the network cut, and so does `eve start`: unlike eve 1.7.0's `eve dev`, neither installs `just-bash`
  (see Limits). When it fails or takes more than 5 minutes, no tool of the lab is evaluated, with the
  new reason `build-failed` and the end of the build log. No configuration fixes a broken build, so the hosted agent
  never retries such a lane and never asks a person about it. `plan` never builds.
- **Each cell.** `eve start --host 127.0.0.1 --port <p> --no-schedules`, ready at `[START] server listening at`, and
  after the crash the same command again: `eve start` resumes the unfinished session from `.eve/.workflow-data` on
  its own. Before each cell only `.eve/.workflow-data` is cleared; the build in `.output` is kept.
- **The caller.** Under `eve start`, eve's `localDev()` accepts no caller. Each cell makes a random 32-byte token that
  the engine sends in the `x-crashtest-lab-token` header and the server gets as `CT_LAB_TOKEN`; the lab channel
  compares the two in constant time and gives the session eve's local-development caller, or the identity the
  configuration sets for the tool. A `CT_LAB_TOKEN` in the configuration's `env` never reaches the server. Under
  `eve dev` the channel behaves as before: eve's local check lets the engine in.
- **`VERCEL`** is also dropped from the environment of each `eve start` server.

## The runtime and the verdicts

When eve resumes a step, it reads what the interrupted attempt stored (`dist/src/execution/session/interrupted-step.js`,
`readInterruptedAttempt`):

- a call whose result was stored gets that result back;
- a call whose start was stored but not its result is marked abandoned, and the model gets a framework user message
  saying that it "may or may not have taken effect" (`dist/src/harness/interrupted-attempt.js`);
- anything else runs again as if new; with a stable id, the call keeps its id.

M0 showed that under `eve dev` the call's start is stored only after the fast crash points: the 2 s hold of
`post-effect-slow` is what makes it durable ([M0 findings](m0-spikes.md)). Under `eve start`, both facts are already
stored at the crash points where `eve dev` has not stored them yet. So with the same engine and the same zoo:

| Cell | `naive` under `eve dev` | `naive` under `eve start` | `approval_naive` under `eve dev` | `approval_naive` under `eve start` |
| --- | --- | --- | --- | --- |
| `post-effect-fast-stable` | dup (stable), replayed | dup (retry), interrupted | dup (stable), replayed | clean, interrupted, abandoned |
| `post-effect-fast-fresh` | dup (fresh), replayed | dup (retry), interrupted | dup (fresh), replayed | clean, interrupted, abandoned |
| `post-effect-slow` | dup (retry), interrupted | dup (retry), interrupted | clean, interrupted, abandoned | clean, interrupted, abandoned |
| `post-settle` | dup (retry), interrupted | clean, replayed | clean, interrupted, abandoned | clean, replayed, success |
| Stars | 1 | 3 | 2 | 5 |

Under `eve start` the framework never ran an interrupted call again in these cells; every duplicate came from the
model calling again after eve's message. `approval_naive` shows none because the scripted model does not issue an
interrupted approved call again, as in the slow cell under `eve dev` ([M1 findings](m1-engine.md)). A real model
might. The design's rule was to treat a difference in stars, kind or recovery as an engine bug until eve explains it.
eve explains this one, and it is the same on three eve versions, so it is the runtime's semantics, not a regression
of eve 1.7.0.

eve 1.5.0 forced to `eve start` in a local lane on Windows gave the same `naive` cells as eve 1.7.0.

## The canary method

The canary compared every release with a reference taken under `eve dev` on eve 1.5.0. A release rated under
`eve start` would mix two variables, so the method measured eve 1.6.1, which has both runtimes, forced to `eve start`
in the Docker gate (`scripts/canary-docker.sh`, the network cut as in a lab), and then the rest:

| eve | Runtime | `naive` | `approval_naive` | vs eve 1.5.0 (eve dev) | vs eve 1.5.0 (eve start) |
| --- | --- | --- | --- | --- | --- |
| 1.5.0, twice | start (forced) | 3★, 9 runs | 5★, 6 runs | 14 changes | the reference |
| 1.6.1, twice | start (forced) | 3★, 9 runs | 5★, 6 runs | 14 changes | 0 changes |
| 1.7.0 | start (default) | 3★, 9 runs | 5★, 6 runs | 14 changes | 0 changes |

Every run read the same 14 changes against the `eve dev` reference: the stars of both tools and the cells in the
table above. The canary's reference file now holds one entry per runtime, `eve dev` from eve 1.5.0 as before and
`eve start` from the two eve 1.5.0 runs, so the public text still says "vs eve 1.5.0" and names the runtime of both
sides. A run is compared with the entry of its own runtime, read from the eve facts that `lane --json` now prints. A
lane without them, from an older engine, counts as `eve dev`, and lanes of one canary that ran with different
runtimes fail it. The zoo's eve 1.7.0 e2e (`test/e2e/eve17.test.ts`) pins the same stars and cells for `naive` and
`approval_naive`, plus 5 stars for `opkey_guard`.

eve 1.7.0 keeps its "failed" comment on the canary issue: the canary does not rate a version twice. The table above
is its measurement with the new engine. The first eve release after the deploy is rated under `eve start` by the
daily canary.

## Cost

In the Docker gate (`time -v`, user plus system seconds; it counts only reaped children, so it understates the
work, as in [M4](m4-ops.md#measured-in-docker-node24-bookworm-4-cpus-sealed-like-a-lab)):

| Step | `eve dev`, eve 1.5.0 (M4) | `eve start`, eve 1.5.0 to 1.7.0 |
| --- | --- | --- |
| Setup | 11–12 s, 7.6–7.8 s CPU | 12.6–16.2 s, 8.7–12.3 s CPU |
| `naive` | 10 runs, 1:49, 63 s CPU | 9 runs, 0:53–0:55, 28–31 s CPU, build 3.5–4.7 s |
| `approval_naive` | 8 runs, 1:22–1:28, 48–52 s CPU | 6 runs, 0:40–0:43, 19–24 s CPU, build 3.3–4.3 s |

Each canary lane builds its own lab, so the build is counted twice per canary. On Windows the build took 5.1 to 6.2 s
for the zoo on eve 1.7.0, and the lanes took 57 to 60 s (`naive`), 48 s (`approval_naive`) and 33 to 35 s (`opkey_guard`). A
lane under `eve start` is cheaper for two reasons: a built server starts faster than `eve dev`, which compiles the
app, and the tools have fewer findings to confirm.

## Limits

- Under `eve start`, a tool that needs eve's sandbox may find none in the sealed lab: `eve build` warns that
  production builds do not fall back to `just-bash`. Its baseline then fails and it is not evaluated. No tool of the
  zoo needs the sandbox, so this is not measured.
- The engine was tested on eve 1.5.0 and 1.7.0. Later versions are rated by the daily canary only; a version that
  breaks the `eve start` path shows up there as failed, and `CRASHTEST_RUNTIME` can force the other runtime without a
  new engine.
- Ratings under `eve start` and under `eve dev` are not comparable tool by tool: the same tool can get more stars
  under `eve start` (see the table above). The report always names the runtime.
- On Vercel, an app runs on Vercel Workflow, neither of the lab's runtimes. Which crash points store what there was
  not measured.
