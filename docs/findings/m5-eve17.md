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
  `approval_naive` 3 (2 under `eve dev`): every duplicate comes from the model calling again after eve's message.
- **The canary keeps one reference per runtime.** The `eve start` reference comes from two identical eve 1.5.0 runs.
  eve 1.6.1 (twice) and eve 1.7.0 read the same as it.
- **A lane under `eve start` costs about half the CPU of one under `eve dev`**: a built server starts faster than
  `eve dev`, which compiles the app, and the build takes 3 to 5 s once per lab.
- **Live on Vercel (2026-12-04)**, after the merge: an audit of the zoo through the App rated it as the e2e does under
  `eve start`, in 1.43 minutes of Active CPU. The daily canary rated eve 1.8.0 and 1.9.0 unchanged under `eve start`,
  but a check on the reply's first words kept both results off the canary issue; it is fixed.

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
- a call whose start was stored but not its result is marked abandoned, and the model is told that it "may or may not
  have taken effect" (`dist/src/harness/interrupted-attempt.js`): in a framework user message when the step runs
  again, or, for a call that needed approval, as the call's own result;
- anything else runs again as if new; with a stable id, the call keeps its id.

M0 showed that under `eve dev` the call's start is stored only after the fast crash points: the 2 s hold of
`post-effect-slow` is what makes it durable ([M0 findings](m0-spikes.md)). Under `eve start`, both facts are already
stored at the crash points where `eve dev` has not stored them yet. So with the same engine and the same zoo:

| Cell | `naive` under `eve dev` | `naive` under `eve start` | `approval_naive` under `eve dev` | `approval_naive` under `eve start` |
| --- | --- | --- | --- | --- |
| `post-effect-fast-stable` | dup (stable), replayed | dup (retry), interrupted | dup (stable), replayed | dup (retry), interrupted |
| `post-effect-fast-fresh` | dup (fresh), replayed | dup (retry), interrupted | dup (fresh), replayed | dup (retry), interrupted |
| `post-effect-slow` | dup (retry), interrupted | dup (retry), interrupted | clean, interrupted, abandoned | dup (retry), interrupted |
| `post-settle` | dup (retry), interrupted | clean, replayed | clean, interrupted, abandoned | clean, replayed |
| Stars | 1 | 3 | 2 | 3 |

Under `eve start` the framework never ran an interrupted call again in these cells; every duplicate came from the
model calling again after eve's message. For `approval_naive` eve sends that message as the approved call's own
result, not in a note. Under `eve start` the scripted model calls again once after it, as it does after the note. A
first pass did not, and rated `approval_naive` 5 stars under `eve start`: an unprotected tool reported as needing no
change. Under `eve dev` the scripted model keeps the behavior M1 measured, calling again only after the note, so the
slow cell of `approval_naive` stays clean there ([M1 findings](m1-engine.md)) and no `eve dev` rating changes.

The canary method's rule was to treat a difference in stars, kind or recovery as an engine bug until eve explains it.
eve explains this one, and it is the same on three eve versions, so it is the runtime's semantics, not a regression
of eve 1.7.0.

eve 1.5.0 forced to `eve start` in a local lane on Windows gave the same `naive` cells as eve 1.7.0.

## The canary method

The canary compared every release with a reference taken under `eve dev` on eve 1.5.0. A release rated under
`eve start` would mix two variables, so the method measured eve 1.6.1, which has both runtimes, forced to `eve start`
in the Docker gate (`scripts/canary-docker.sh`, the network cut as in a lab), and then the rest:

| eve | Runtime | `naive` | `approval_naive` | vs eve 1.5.0 (eve dev) | vs eve 1.5.0 (eve start) |
| --- | --- | --- | --- | --- | --- |
| 1.5.0, twice | start (forced) | 3★, 9 runs | 3★, 9 runs | 12 changes | the reference |
| 1.6.1 | start (forced) | 3★, 9 runs | 3★, 9 runs | 12 changes | 0 changes |
| 1.7.0 | start (default) | 3★, 9 runs | 3★, 9 runs | 12 changes | 0 changes |

Every run read the same 12 changes against the `eve dev` reference: the stars of both tools and the cells in the
table above. The first pass (eve 1.5.0 and 1.6.1 twice each, eve 1.7.0 once) read the same `naive` and rated
`approval_naive` 5 stars on all three versions; the scripted model's fix above is the only difference between the
passes, and the reference was written again from two new eve 1.5.0 runs. The canary's reference file now holds one
entry per runtime, `eve dev` from eve 1.5.0 as before and
`eve start` from the two eve 1.5.0 runs, so the public text still says "vs eve 1.5.0" and names the runtime of both
sides. A run is compared with the entry of its own runtime, read from the eve facts that `lane --json` now prints. A
lane without them, from an older engine, counts as `eve dev`, and lanes of one canary that ran with different
runtimes fail it. The zoo's eve 1.7.0 e2e (`test/e2e/eve17.test.ts`) pins the same stars and cells for `naive` and
`approval_naive`, plus 5 stars for `opkey_guard`.

eve 1.7.0 keeps its "failed" comment on the canary issue: the canary does not rate a version twice. The table above
is its measurement with the new engine. The first releases after the deploy, eve 1.8.0 and 1.9.0, were rated under
`eve start` by the daily canary ([Live on Vercel](#live-on-vercel)).

## Cost

In the Docker gate (`time -v`, user plus system seconds; it counts only reaped children, so it understates the
work, as in [M4](m4-ops.md#measured-in-docker-node24-bookworm-4-cpus-sealed-like-a-lab)):

| Step | `eve dev`, eve 1.5.0 (M4) | `eve start`, eve 1.5.0 to 1.7.0 |
| --- | --- | --- |
| Setup | 11–12 s, 7.6–7.8 s CPU | 11.9–16.2 s, 7.8–12.3 s CPU |
| `naive` | 10 runs, 1:49, 63 s CPU | 9 runs, 0:50–0:55, 25–31 s CPU, build 3.3–4.7 s |
| `approval_naive` | 8 runs, 1:22–1:28, 48–52 s CPU | 9 runs, 1:06, 25–27 s CPU, build 3.2–3.4 s |

Each canary lane builds its own lab, so the build is counted twice per canary. On Windows the build took 5.1 to 6.2 s
for the zoo on eve 1.7.0, and the lanes took 57 to 60 s (`naive`), 67 s (`approval_naive`) and 33 to 35 s (`opkey_guard`). A
lane under `eve start` is cheaper because a built server starts faster than `eve dev`, which compiles the app; both
tools still confirm their findings (9 runs each).

## Live on Vercel

On 2026-12-04, after PR #24 was merged, the agent was deployed with `CRASHTEST_ENGINE_REF` set to the merged commit
`e41fa8e`, so the labs clone the new engine. The other settings stayed as in [M4](m4-ops.md#live-on-vercel), and
`CRASHTEST_RUNTIME` is unset: the lab picks the runtime from the eve version.

### An audit of the eve 1.7.0 zoo

`@eve-crashtest audit packages/engine/test/fixtures/zoo17` on issue #25, at 11:56:40 UTC:

| Step | After the comment |
| --- | --- |
| Lab `ct-a043cba511008` created | 13 s |
| 3 lanes started on the board | 52 s |
| Report posted | 2 min 20 s |

The report reads "eve 1.7.0 (eve start) · commit e41fa8e", 24 cells: `naive` 3 stars, `approval_naive` 3 and
`opkey_guard` 5, the stars that the zoo's eve 1.7.0 e2e pins, with its cells for `naive` and `approval_naive`. So
`eve build` works in a Vercel Sandbox lab with the network cut, and `eve start` resumes each crashed session there.
The build output was not inspected; `eve start` serving every cell means that eve built for `eve start`, not for
Vercel.

The lab used 1.43 minutes of Active CPU for its setup and the three lanes, which ran at the same time. That put the
project at 39.1 minutes in 30 days.

### The release canary under `eve start`

eve 1.8.0 (2026-12-03) and 1.9.0 (2026-12-04) came out after the M4 canary run, so they were the first releases rated
under `eve start` on Vercel. Before the schedule ran, the Docker gate at `e41fa8e` rated both like the reference:

| eve | `naive` | `approval_naive` | vs eve 1.5.0 (eve start) | Process CPU: setup, `naive`, `approval_naive` |
| --- | --- | --- | --- | --- |
| 1.8.0 | 3★ | 3★ | 0 changes | 9.7 s, 27.2 s, 27.6 s |
| 1.9.0 | 3★ | 3★ | 0 changes | 10.4 s, 30.9 s, 40.6 s |

The schedule opened both release threads at about 13:11 UTC, not at 13:00, and created the labs `cn-eve-1-9-0` and
`cn-eve-1-8-0` at 13:11:34. About two and a half minutes later each thread got one reply, written by the code:

> Canary result for eve 1.8.0 (eve start): recovery unchanged vs eve 1.5.0 (eve start) (8 cells, in lab).

and the same for eve 1.9.0. The labs used 1.57 minutes (eve 1.8.0) and 1.16 minutes (eve 1.9.0) of Active CPU, against
3.3 to 3.7 minutes per version under `eve dev` in M4. That put the project at 41.83 minutes in 30 days.

Neither result reached the canary issue. `hand_off_canary`, `canary_comment` and `finishCanary` looked for an own reply
that starts with "Canary result for eve <v>:", and a reply that names the runtime does not. So `hand_off_canary`
answered that the thread had no result yet, and no GitHub session started: Agent Runs shows the two board sessions
calling `run_canary` and then `hand_off_canary`, and no other session. `finishCanary` used the same check to never
reply twice, so a repeated step would have rated the release again and replied a second time. The unit tests covered
the reply text and its parser apart, never a reply naming the runtime read back by these three.

The three now go by the reply's `ct-canary` block (`canaryResultIn`), and `finishCanary` also counts a result reply of
its own that it cannot read (`canaryRepliedIn`), as before. The canary does not rate a version twice, and only the
schedule's sessions can hand a result off, so the fix does not post these two results: they stay in their release
threads.

### Upstream

The `eve dev --resume` behavior is reported as [vercel/eve#7293](https://github.com/vercel/eve/issues/7293), still
present in eve 1.9.0. eve's triage accepted it as a p2 CLI bug, separate from vercel/eve#7282 (the in-process runtime
answers 503 instead of 404 for an unknown session).

## Limits

- Under `eve start`, a tool that needs eve's sandbox may find none in the sealed lab: `eve build` warns that
  production builds do not fall back to `just-bash`. Its baseline then fails and it is not evaluated. No tool of the
  zoo needs the sandbox, so this is not measured.
- The engine's e2e runs on eve 1.5.0 and 1.7.0; the Docker gate also rated eve 1.8.0 and 1.9.0. Later versions are
  rated by the daily canary only; a version that breaks the `eve start` path shows up there as failed, and
  `CRASHTEST_RUNTIME` can force the other runtime without a new engine.
- Ratings under `eve start` and under `eve dev` are not comparable tool by tool: the same tool can get more stars
  under `eve start` (see the table above). The report always names the runtime.
- On Vercel, an app runs on Vercel Workflow, neither of the lab's runtimes. Which crash points store what there was
  not measured.
