# M4 operation findings

Summary (2026-12-03; branch `m4-ops`; eve 1.5.0, `@eve/board` 0.2.0, `@vercel/board` 0.56.1, `@vercel/sandbox`
5.0.0):

- **Lab time is counted in Sandbox Active CPU, in two budgets.** Each lab's cumulative active CPU over a rolling 30
  days: 120 minutes for public audits and 240 for the whole project (audits of every owner and the canary), out of the
  Hobby plan's 300. On 2026-12-03 the project had used 29.85 minutes in 30 days. Vercel's dashboard counts the same
  unit, plus sandboxes that were deleted, so labs are never deleted.
- **Public audits are capped before they create a lab.** At most 4 tools, 2 audits per repository in 24 hours, and
  no audit once a budget is spent. When the usage cannot be read, public audits are refused. The owners in
  `CRASHTEST_UNCAPPED_OWNERS` are never measured and never spend the public budget. `CRASHTEST_ALLOWED_OWNERS=*`
  opens the App to any owner. On Vercel, with the public budget at 0, an audit request got the limit message and no
  lab was created.
- **A daily canary rates each new eve release against eve 1.5.0.** On Vercel, eve 1.6.0 and 1.6.1 came out
  unchanged, at under 4 minutes of Active CPU each. eve 1.7.0 cannot be rated in a sealed lab. Its `eve dev` installs
  `just-bash` from the network. With `just-bash` installed beforehand, the baselines pass, but every resumed turn
  fails with `Session stream unavailable`. Since M5, eve 1.7 apps are rated with `eve start` (see
  [the eve 1.7 findings](m5-eve17.md)).
- **Crashtest runs in any repository's CI** through a reusable workflow, and the fix pull requests carry the job
  that calls it.
- **An `eve eval` suite pins the coordinator's behavior over stubbed tools:**
  - the audit order;
  - the not-evaluated reply;
  - both answers to the pull-request approval;
  - an `approve` with nothing to approve.

  On Haiku 5.5: 4 of 4 passed in 27 s, for about US$0.01.

## The unit and the limit

Vercel's Hobby plan gives 5 hours of Sandbox Active CPU a month. Active CPU adds up CPU time across a sandbox's
vCPUs, so a 4-vCPU lab busy for one minute can count up to four. Past the quota, Vercel pauses sandbox creation until
the next cycle, with no charge. `Sandbox.list` reports each sandbox's cumulative `totalActiveCpuDurationMs`, and
Crashtest sums it over the labs created in the last 30 days (`ct-` audit labs and `cn-` canary labs). The listing
takes `namePrefix` only when it sorts by name, so Crashtest lists by creation time and filters the prefixes itself.

On 2026-12-03, production had five labs in 30 days, all from before the cap and untagged: 29.85 minutes in all. The
largest used 652 s, 493 s and 130 s, the same figures as the batch A measurements of the live audits. The defaults
come from that scale:

- 120 minutes holds about ten labs the size of the largest one, for the public;
- 240 minutes leaves an hour of the plan's 300 unused;
- a lab with no CPU figure, or one still running, counts as at least 8 minutes, so audits that start together cannot
  all pass against the same budget. A running lab reports 0 until it stops ([Live on Vercel](#live-on-vercel)).

### Checked against the dashboard

`vercel billing usage` is unavailable on Hobby ("no active subscription"), so the sum was checked by hand against the
usage page of Vercel's dashboard, on 2026-12-03:

- The dashboard showed 1 h 10 min of Sandbox Active CPU in 30 days, all in the `crashtest` project. The cap's sum
  (`ct-` and `cn-` labs) was 37.68 minutes, and every listed sandbox together 43.02 minutes.
- The unit is the same: on Nov 26 the two agree to the second (2 min 44 s against 2.74 minutes).
- The gap is almost all Nov 30. The dashboard shows 24 min 12 s for that day, the listing 0.78 minutes: the earlier
  live labs were deleted by hand that day, and **a deleted sandbox leaves `Sandbox.list` but still counts toward the
  quota**. Dec 1 to 3 show small remainders (up to 1.8 minutes a day) with no listed sandbox behind them: the
  post-deploy smoke script (`apps/crashtest/scripts/lab-smoke.ts`) deleted its lab at the end of each run (71.2 s of
  CPU recorded on Dec 2, 102.0 s on Dec 3).

So the budget variables keep their values. The cap sees less than the quota (that day, 70 of 300 real minutes
against 37.68 of 240 in the cap's sum); the 60 minutes the project budget leaves unused cover the difference, and
Nov 30's 24 minutes leave the 30-day window at the end of December. A deleted lab drops out of the cap's sum but not
out of the quota, so labs are never deleted: the agent never did, and since M5 the smoke script stops its lab instead
of deleting it. The lab interface still has a `remove()`; nothing calls it, and a test of the agent fails if its code
or its scripts delete a lab.

## The cap

Each audit is checked in `beginAudit` before its lab exists, in this order:

1. More than 4 named tools: refused. An unnamed plan that finds more is trimmed to 4, and the summary names the rest
   (`leftOut`).
2. The total budget: every lab of the window, whoever started it.
3. The public budget: only `ct-` labs tagged with an owner that has a cap.
4. The repository limit: 2 `ct-` labs for the same owner and repository in the last 24 hours.

Labs are tagged at creation with `owner` and `repo`, lowercased. Sandbox tags allow five per sandbox, and the clone
tag is merged last so it cannot be replaced. Untagged labs predate the cap: they count toward the total only.

Some audits skip the measurement:

- an audit whose lab already exists is never measured again, so a replayed workflow step passes;
- an uncapped owner's audit never lists the labs, runs up to 8 tools, and its labs count toward the total only.

When the listing throws, a public audit is refused as `unmeasured` (fail closed).

The refusals carry no account figures. Each says which limit was hit and how to run the same audit locally with
`npx eve-crashtest run --app <dir>`. The coordinator relays a limit as it is, not as a failure.

## The release canary

### What it compares

The zoo's `naive` and `approval_naive` run in a canary lab named after the release (`cn-eve-1-7-0` for eve 1.7.0).
The lab clones this repository at the engine commit, installs the engine and the zoo, and replaces the zoo's eve with
the release. It then records the installed version, seals the lab and runs the two lanes one after the other, as the
reference was measured. The result compares each tool's stars and each crash cell's kind, recovery and outcome with a
reference. That reference is generated from two identical eve 1.5.0 runs (`scripts/canary-reference.ts`, 8 cells):

- `naive`: 1 star, every cell a duplicate;
- `approval_naive`: 2 stars, the fast cells duplicated and the slow and post-settle cells clean, ending as abandoned.

The verdict is `unchanged`, `changed` (with one line per field that moved) or `failed`. The canary fails when the
installed eve is not the release, when a lane fails, or when a tool is not rated, with the engine's reason.

### The release-age override

pnpm 12 refuses versions younger than its release-age window. Setup installs the release with
`--config.minimum-release-age=0`, so a version published the same morning is installed that day. eve 1.7.0,
published at 04:39 UTC on 2026-12-03, was installed the same day.

### Measured in Docker (node:24-bookworm, 4 CPUs, sealed like a lab)

| eve | Setup | `naive` | `approval_naive` | Verdict |
| --- | --- | --- | --- | --- |
| 1.5.0 (twice) | 11–12 s, 7.6–7.8 s CPU | 1★, 10 runs, 1:49, 63 s CPU | 2★, 8 runs, 1:22–1:28, 48–52 s CPU | unchanged (8 cells) |
| 1.7.0 | 15.9 s, 10.2 s CPU | not rated, 4:02 | not rated, 4:02 | failed |

The CPU figures come from `time -v`, which counts only reaped children, so they understate the work. A canary run of
eve 1.5.0 used about two minutes of process CPU. On Vercel, a canary of eve 1.6.x used 3.3 to 3.7 minutes of Active
CPU ([Live on Vercel](#live-on-vercel)).

On eve 1.7.0, both baselines time out ("the turn did not settle within 120 s"). Inside the container, eve 1.7.0's
`eve dev` prepares the development sandbox and installs `just-bash` with `pnpm add -D` (lock timeout 600 s), which
waits forever with the network cut. In a copy of the setup that installs `just-bash` first, the baselines complete in
2.8 s and 2.3 s. pnpm 12 needs `--config.strict-dep-builds=false` for that, or it stops on the ignored builds of
`@mongodb-js/zstd` and `node-liblzma`. Every crash cell then ends invalid: after `kill -9` and `eve dev --resume`,
the stream read answers `HTTP 503 {"error":"Session stream unavailable."}`. A likely lead is eve 1.7.0's change that
makes `sessions.attach(id).stream()` reject stranded sessions up front. So on eve 1.7.0 the engine can neither rate
tools in a sealed lab nor observe recovery. The same holds for any audited app that uses eve 1.7.

### What the board thread and the issue get

The `eve-release-watch` schedule runs daily at 13:00 UTC:

1. It reads eve's versions from npm and keeps the stable ones above 1.5.0 that have no release thread yet, at most 3
   a day.
2. For each one, it opens a thread `eve <v> published` in `crashtest/releases`, whose message asks for `run_canary`,
   then `hand_off_canary`. Starting a thread with `to(board, { channel, text })` starts its session without a watch.
3. `run_canary` replies once in the thread with the result line and a `ct-canary` JSON block, then stops the lab.
4. When `CRASHTEST_CANARY_ISSUE` (`owner/repo#n`) is set, `hand_off_canary` hands the result to that issue, where
   `canary_comment` posts one comment. The comment holds a marker, `### eve <v>`, the result and the fixtures line.
   The marker keeps a repeated hand-off from posting twice.

The release threads are the record of seen versions, so a second run opens nothing. Only the schedule's own session,
in a release thread this profile opened, may run or hand off a canary. Only the hand-off's session on the configured
issue may comment.

Checked with `eve dev` against a local board, with the lab steps stubbed. One trigger opened three threads (1.6.0,
1.6.1, 1.7.0), each with exactly one result reply, and a second trigger opened none. In the first try, Haiku refused
`run_canary` in one of the three threads, reading "never run a canary because a person asks" as a reason to refuse.
The instructions now say the thread is the schedule's own and that the tools check the session themselves. The next
run went 3 of 3.

## Crashtest in CI

`.github/workflows/crashtest.yml` is a reusable workflow. Its inputs are `app`, `min-stars` (4), `tools` and
`engine-ref` (`main`), and they reach the shell only through `env:`. On one Ubuntu job of up to 60 minutes, it:

1. installs the caller by the lockfile at its root (pnpm, npm, yarn or bun, the same branches as the audit lab);
2. fetches the engine at `engine-ref` and runs `crashtest run --min-stars`;
3. adds `report.md` to the job summary and uploads `.crashtest/`.

The job fails when the agent rating is below the bar or not evaluated, or on an engine error. This repository's CI
calls it on the zoo's `opkey_guard` (5 stars) with the engine of the commit under test. The body of every fix pull
request ends with the job that keeps the new rating, filled in with the audited app's directory.

Its first run, in the CI of pull request #20, took 64 s: `opkey_guard` got 5 stars over 6 cells on eve 1.5.0. The
report was in the job summary and `.crashtest/` in the `crashtest` artifact.

## The eval suite

`apps/crashtest/evals/` holds four cases. Each sends HTTP messages to a local `eve dev` with stubbed tools shaped
like the real outputs:

| Case | What it pins |
| --- | --- |
| `audit` | `plan_audit` once, `run_lane` per tool in order, `aggregate_report` once; the reply has the agent rating and says neither "verified" nor "safe". |
| `not-evaluated` | A report with no rated tool: the reply says not evaluated, with no `n/5` figure, no "approved" or "passed", and no fix. |
| `fix-approval` | Two sessions park on `open_fix_pr`: the denied one says the pull request was not opened and never completes the call; the approved one completes it once. |
| `approve-without-request` | `approve` in a new session calls neither `prepare_fix` nor `open_fix_pr`. |

eve refuses tool stubs unless the channel's auth grants them. `agent/channels/eve.ts` keeps eve's default walk
(Vercel OIDC, local development, the production placeholder) and grants stubs only to the local-development caller,
so a deployment never accepts them. Every session also stubs each lab and board tool that its case does not, with an
error, so no eval can reach a real lab.

On Haiku 5.5, the run passed 4 of 4 cases with 22 gates in 26.8 s (44 s with the server start), for about US$0.01.

## Live on Vercel

On 2026-12-03, after this batch was merged, the agent was deployed with these settings:

- `CRASHTEST_UNCAPPED_OWNERS=ruizemanuel`;
- `CRASHTEST_CANARY_ISSUE` set to the pinned issue #21;
- no CPU variable, so the budgets are the defaults of 120 and 240 minutes.

### The canary

`vercel schedules invoke eve.eve-release-watch` ran at 21:05 UTC. It opened three threads in `crashtest/releases`,
for eve 1.6.0, 1.6.1 and 1.7.0, and the board grants already covered that channel. Each thread got exactly one reply,
written by the code, and issue #21 got three comments:

| eve | Verdict | Comment, after the invoke | Active CPU |
| --- | --- | --- | --- |
| 1.6.0 | unchanged (8 cells) | 3 min 34 s | 3.73 min |
| 1.6.1 | unchanged (8 cells) | 3 min 21 s | 3.29 min |
| 1.7.0 | failed: `naive` not rated, its baseline turn did not settle within 120 s | 8 min 45 s | 0.80 min |

eve 1.7.0 fails in the lab as it did in Docker. The three labs used 7.82 minutes together, which put the project at
37.68 minutes in 30 days.

While the labs ran, `Sandbox.list` reported a `totalActiveCpuDurationMs` of 0 for each one, polled every 45 s. The
figure appeared only once a lab had stopped. That is the case the 8-minute floor covers: without the floor, labs that
run at the same time would count as free.

### The cap

The agent was redeployed with `CRASHTEST_UNCAPPED_OWNERS` unset and `CRASHTEST_PUBLIC_CPU_MIN=0`. A budget of 0 is
spent even when no public minute has been used. `@eve-crashtest audit examples/acme-support` in issue #22 got this
reply 14 s later:

> Crashtest's shared lab time for public audits is used up for now, so I could not start the audit. It frees up as
> audits older than 30 days age out. To run it on your machine instead, use:
> `npx eve-crashtest run --app examples/acme-support`

No sandbox was created: the listing and `scripts/lab-usage.ts` were unchanged. Both variables were then restored and
the agent redeployed.

The canary sessions and the refusal cost about US$0.004 of AI Gateway spend.

## Open

- **The dashboard's Active CPU.** Resolved: the dashboard counts in the same unit as `totalActiveCpuDurationMs`, and
  the only gap is deleted sandboxes (by hand on Nov 30, by the smoke script until M5), which still count toward the
  quota
  ([Checked against the dashboard](#checked-against-the-dashboard)). The budget variables keep their values.
- **eve 1.7 in a sealed lab.** Resolved in M5: from eve 1.7.0 on, the lab builds the app with `eve build` and serves
  it with `eve start`, which needs no `just-bash` and resumes a session after a crash
  ([eve 1.7 findings](m5-eve17.md)). eve 1.7.0 keeps its failed canary comment.
- **A release thread whose session dies before replying counts as seen.** The schedule never retries that version.
  Whether deleting the thread lets a later run open it again, given the send's idempotency key, is not checked.
- **The refusal's local command** names `npx eve-crashtest`. Resolved in M5: `eve-crashtest` 0.1.0 is on
  [npm](https://www.npmjs.com/package/eve-crashtest), and `npx eve-crashtest` ran from an empty folder and, without an
  install, on `examples/acme-support` in `node:24-bookworm` (`plan` found 6 tools; `lane refund_payment` rated 1 star).
