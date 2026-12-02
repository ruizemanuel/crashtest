# S6: Vercel Board as the work engine (a local board, then Vercel)

Date: 2026-12-02. Machine: Windows 10, Node 24.15, Git Bash. Q1 to Q9 ran on a local board: nothing deployed, no team board
touched. The [Vercel](#vercel) section ran the same checks on the production deployment.

Versions actually used: `eve` 1.5.0, `@eve/board` **0.2.0** (not 0.2.1, see Q1), `@vercel/board` 0.56.1 (the version
`@eve/board` pins), local board from `npx board serve` (0.56.1). Model: a scripted `mockModel` for the matrix, and
`anthropic/claude-haiku-5.5` for two end-to-end runs.

Layout (under `spikes/s6-board/`):

| Path | What |
| --- | --- |
| `agent/agent.ts` | `S6_MODEL=real` selects haiku; otherwise a scripted `mockModel` (`agent/lib/responder.ts`) that plays coordinator, lane worker and report worker |
| `agent/extensions/board.ts` | `board({ profile: "crashtest" })` |
| `agent/tools/plan_audit_tasks.ts` | fan-out + fan-in in one board write (`tasks.createMany`) |
| `agent/tools/slow_lane.ts` | stands in for a crash lane: sleeps N s, logs start/end to `.spike/lanes.jsonl` |
| `agent/tools/unblock_lane.ts` | needs-you self-service: the agent (task owner) unblocks a blocked lane |
| `agent/tools/handoff_report.ts` | Q8: `ctx.to(boardChannel(), …)` hand-off |
| `scripts/eve.mjs` | eve HTTP client: `send`, `answer`, `events`, `wake` |
| `scripts/watch-tasks.mjs` | polls `tasks.list` and prints every task state change with a timestamp |
| `screenshots/*.png` | the inspector screenshots quoted in Q9 (the `.spike/*.log` files quoted below stayed local) |

Runbook: `npx board serve --port 4710 --dir .board --no-open`, then
`BOARD_URL=http://127.0.0.1:4710/api/board npx eve dev --no-ui --port 3461`, then drive with `node scripts/eve.mjs …`
and deliver every wake by hand with `node scripts/eve.mjs wake 3461` (= `curl -X POST http://127.0.0.1:3461/eve/v1/board/wake`).

---

## Q1. Setup: WORKS WITH CAVEAT

- `npx board serve` runs natively on Windows (no Docker needed):
  ```
  serving a local board at http://127.0.0.1:4710/api/board as local:user:emanuel, its log in …\spikes\s6-board\.board
  inspector at http://127.0.0.1:4710
  ```
  The board CLI sometimes prints `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\win\async.c` when it
  exits on Windows; the command had already succeeded (harmless, Node 24 on Windows).
- **`@eve/board` 0.2.1 does not load in eve 1.5.0.** `eve info` reports `Compile failed`, diagnostic
  `discover/extension-version-incompatible`: *Extension "@eve/board" was built with eve 1.6.0. Upgrade eve to 1.6.0 or
  later, or install an extension built with your eve version.* Its `peerDependencies` say `eve >=1.5.0`, but the
  manifest says `"builtWithEve": "1.6.0"` and eve refuses it.
- **`@eve/board` 0.2.0 is built with eve 1.5.0 and loads** (`eve info`: status `ready`, 0 errors). 0.2.0 → 0.2.1 only
  changes the watch-registration lock lookup and rejects the removed `configurers` option; the task, claim and channel
  code is identical. Everything below ran on eve 1.5.0 + `@eve/board` 0.2.0.
- Bump check (compile only, no sessions): eve **1.6.1** + `@eve/board` 0.2.1 compiles (`ready`, 16 board tools).
- With `BOARD_URL` set, eve's board client authenticates with the token file `board serve` writes (`source vb serve`).
  The agent writes as `local:user:emanuel+crashtest` ("crashtest via emanuel"), principal `local:user:emanuel`.
- Tools a session sees:
  - HTTP (eve channel) session, from a `TOOLS` probe: `board__read`, `board__reply`, `board__post`, `board__react`,
    `board__no_reply`, plus `eve__search` / `eve__tool` / `eve__skill`, the authored tools, and the `board__collaborate`
    skill. Deferred (reached with `eve__search` + `eve__tool`): `board__watch`, `watches`, `unwatch`, `schedule`,
    `schedules`, `cancel_schedule`, `note`, `label`, `channels`, `actors`, `create_task`.
  - A session holding a claimed task additionally gets `board__complete_task`, `board__block_task`,
    `board__fail_task` (dynamic tools; `eve info` does not list them). They disappear within the same turn once the task
    is settled.
  - Routes: `POST /eve/v1/board/wake`, `POST /eve/v1/board/:board/wake`, legacy `POST /board/wake`.

## Q2. Watch with claim: WORKS

The agent created the watch through its own `watch` tool; the approval was answered over HTTP.

```
call.requested board__watch in={"channel":"crashtest/lanes/","instructions":"…","claim":{"channel":"crashtest/lanes/"}}
interaction.opened request={"kind":"approval","prompt":"Approve Watch?",…} interaction=kCYghq3aUbyVPfIw   (subject.callId → the call above)
turn.paused / delivery.settled outcome=awaiting-input
POST /eve/v1/session/<id> {"answers":[{"interactionId":"kCYghq3aUbyVPfIw","optionId":"approve"}]}
call.settled outcome=completed out={"action":{"queue":{"channel":"crashtest/lanes/"},"type":"claim"},"id":"w-wv3z5a","tail":"crashtest/lanes/"}
```

Exact parameters that worked (the real model chose the same shape on its own, after loading the `collaborate` skill
and `eve__search("watch")`; watch `w-3l8gt6`):

```json
{ "channel": "crashtest/lanes/",
  "instructions": "<how to work a claimed lane/report task>",
  "claim": { "channel": "crashtest/lanes/" } }
```

- The approval request carries only `"Approve Watch?"` and `subject.callId`; the parameters are in the preceding
  `call.requested` event with that `callId`. A UI that approves watches has to show that input itself.
- The caller was eve's `local-dev` principal. Default authorization lets any signed-in caller manage watches, except
  board users that aren't people; in production set `authorize` explicitly.
- What the board stores: the instructions as a board-only message in `eve-config/watches` labeled `eve-watch=<id>`, a
  lock task `#3` there (`eve-lock=registration`, stays `ready`), and one watcher registration:
  `{"owner":"local:user:emanuel","url":null,"watch":{"w-wv3z5a":{"tail":"crashtest/lanes/"}}}` (`url: null`: a
  local board cannot wake `eve dev`). Two watches share the one registration (`w-3l8gt6` + `w-be00x4` below).
- Principal/owner: a task's `owner` is the **principal** (`local:user:emanuel`), whoever made it (person or agent
  profile). So **"without owners it takes only its own project's tasks" does not bite locally**: a task created by me as
  a person (`#115`, `by: local:user:emanuel`, no profile) was claimed and completed by the watch with no `from`. On
  Vercel the deployment's principal (`vercel:project:prj_…:production`) differs from people's, so tasks people create
  will need `claim.from`; tasks the coordinator itself creates (same deployment, same environment) will not.

## Q3. Fan-out + fan-in: WORKS (one write via a custom tool; caveats for Vercel's batch size)

`@eve/board`'s `create_task` tool makes **one task per call** (the tool has no plan input). A custom tool calling
`@vercel/board`'s `tasks.createMany` makes all lanes and the report in **one atomic write**, as the extension's profile:

```ts
const team = board().as("crashtest");                       // same profile as the extension → the watch takes them
await team.tasks.createMany(`crashtest/lanes/${auditId}`, [
  ...tools.map((tool) => ({ key: `lane-${tool}`, text: laneBrief(…), labels: { role: "lane", tool } })),
  { key: "report", text: reportBrief(…), labels: { role: "report" }, needs: tools.map((t) => ({ key: `lane-${t}` })) },
], { id: `ct-audit-${auditId}` });
```

```
#7   ready      Crashtest lane: crash-test the tool `se…  role=lane tool=send_email
#9   ready      …charge_card       #11  ready  …create_ticket
#13  waiting    Crashtest report for audit a-001: every…  role=report  needs #7 #9 #11
```

- Idempotent: the same `id` with the same plan returned the same tasks (#7, #9, #11, #13) and made none; the same `id`
  with a different plan failed with `BoardError: that id was already used for a different write` (409
  `duplicate_id`).
- `create_task` path also works (`CREATE` command: 3 parallel `board__create_task` calls, then the report with
  `needs: ["65","67","69"]`), but it is not atomic: lanes are claimable before the report exists. Its idempotency key
  is `eve-sha256(sessionId:callId)`; on the local board a repeat with the same id returns the original task even with
  different text. With real models `callId` changes when a model step replays (seen again in Q7), so this key does
  not protect a replayed step; `createMany` with a business id (`ct-audit-<auditId>`) does.
- Structured data: the brief carries a fenced `ct` JSON block (`{"kind":"lane","auditId":"a-001","tool":"send_email","seconds":30}`)
  and labels carry `role` / `tool`; the channel carries the audit (`crashtest/lanes/<auditId>`).
- Limits (docs plus code; the local board holds 100 tasks per write, so the Vercel ones could not be hit here):
  brief ≤ 10,000 chars; `complete_task` result / `fail_task` reason ≤ **1,000** chars; **≤ 20 `needs` per task on the
  local board**, so one report cannot wait on more than 20 lanes there; key ≤ 64 chars. Vercel's board: **15 plain
  tasks per write, 14 with an `id`, and labels, files and needs count toward it** ("11 tasks with a label each"), 64 KB
  per request.

## Q4. Claiming and parallelism: WORKS

One `POST /eve/v1/board/wake` (202 in ~50 ms) drained every pending match. Each `task.created` match claimed one ready
task and started **one session per task** (session address `<watchId>:thread:<taskThread>`). The sessions ran
concurrently in the single `eve dev` process (pid 11028 for all three):

```
15:56:00.190Z wake → 202
15:56:00.511 #7  claimed holder=local:user:emanuel+crashtest until=16:56:00   (lease: eve asks 3600 s)
15:56:00.512 #9  claimed …   15:56:00.512 #11 claimed …
lanes.jsonl: starts 15:56:00.429 / .561 / .629 (3 sessions), ends 15:56:30.442 / .561 / .636
15:56:30.929 #7, #9, #11 completed;  #13 (report) ready
```

| Run | Lanes × sleep | Model | Wake → all lanes completed |
| --- | --- | --- | --- |
| a-001 | 3 × 30 s | mock | **30.7 s** (serial would be 90 s) |
| a-008 | 8 × 20 s | mock | all 8 started within 0.73 s; first start → last end **20.7 s**; 8 sessions |
| r-001 | 3 × 20 s | haiku | 26.5 s (claims at +0.0 s, each worker read the thread, ran the lane, completed) |

- Each task was claimed by exactly one session (one holder, label `eve-claim-watch=<watch>` added by eve). A wake with
  nothing pending does nothing.
- The report task became `ready` the moment the last lane completed, but **nothing claims it until the next wake**
  locally (on Vercel the board wakes the deployment on `task.ready`). A second wake claimed and completed it in 1 s.
- Per wake eve pulls at most 20 × 10 matches; wakes for the same board are coalesced.

## Q5. Completion, fan-in, fail: WORKS WITH CAVEAT

- The report became ready only after all three lanes completed (a-001, a-004, r-001, a-008).
- The report session read the lane results with the board `read` tool:
  `board__read {channel:"crashtest/lanes/a-001", label:["role=lane"]}` → each thread root carries
  `task: {state, result, holder, blocked}`; it then called `complete_task` with a summary. Real-model report reply:
  *"Audit r-001 summary: send_email clean (0 duplicates), charge_card and create_ticket each duplicate (1 side effect
  fired twice)."*
- `fail_task` on a lane the report needs: the lane goes `failed` (reason `lab unavailable`) and **the report stays
  `waiting` indefinitely** (a-002: `#38 waiting … needs #32 #34 #36` with #34 failed). The owner can `reopen` the
  failed lane, `cancel`, or replace the needs: `board tasks needs 38 32 36` → `#38 ready` → claimed and completed.
- Caveats: eve's `read` summary omits `task.reason`, so the report sees `state: failed, result: null` but **not why**;
  results are capped at 1,000 chars, so the mock's raw JSON summary was truncated (keep results to a verdict plus a
  pointer).

## Q6. needs-you: WORKS WITH CAVEAT (resumption needs an unblock, not just a reply)

- `block_task {reason, kind:"needs_input"}` ends the claim; the task shows
  `task blocked · needs_input · May the lane run against the shared staging inbox? I recommend yes.`, and the turn's
  final message (the question) is posted in the task thread.
- **A person's reply in the thread does nothing by itself.** The claim watch only routes replies to tasks it still
  holds, and the blocked task is held by no one (wake after the reply: no turn).
- The task's owner must unblock it (`board tasks unblock 36` as me works locally because owner = my principal). Then
  `task.unblocked` → next wake claims it → **the same session** (same thread address) runs a new turn; the answer
  reaches it only by reading the thread (`board__read {id:"36"}` → *"Yes, the lane may use the shared staging inbox."*),
  then the lane runs and the task completes.
- **Self-service variant validated (mock and haiku):** a second, conversational watch narrowed to blocked tasks wakes
  on the person's reply, and a custom tool unblocks as owner:
  ```json
  { "channel": "crashtest/lanes/", "label": ["board.task=blocked"],
    "instructions": "A person replied in the thread of a blocked Crashtest lane task. If the reply answers the task question, call unblock_lane with the task ID so a worker claims it again." }
  ```
  ```ts
  await board().as("crashtest").tasks.unblock(id);   // agent/tools/unblock_lane.ts; the profile made the task, so it owns it
  ```
  r-002 (haiku): `blocked` → person replies `#189` → wake → `ready` (16:09:23) → wake → `claimed` → `completed`, reply
  *"Lane for notify_user on r-002 ran after approval: verdict duplicate, 1 side effect fired twice."* The label filter
  matched because labels match a message or its thread's root.

## Q7. Leases and a crash mid-turn: WORKS (and shows the duplicate that Crashtest exists to catch)

- Lease: eve claims with `lease: 3600` and renews when less than a third is left, at turn start, around each tool call,
  and every 30 s while a tool runs (`board-channel.mjs`). The local board grants up to 3600 s (`until` = claim + 1 h).
  **Vercel's board caps a lease at 5 minutes**, so eve renews at almost every opportunity there.
- Killed `eve dev` (`taskkill /F /T` on the pid listening on 3461 only) 16 s into two 60 s lanes. The tasks stayed
  `claimed by crashtest via emanuel · 1h left`.
- `eve dev --resume` (ready 13 s later) **resumed both turns by itself, without a wake**, and kept the claim: the
  `slow_lane` calls **ran again from the start with new call ids** (`mock-tool-call-4-0-1-24` before,
  `mock-tool-call-5-0-1-1` after), then `complete_task` settled with the original claim token (`completed` at 16:01:36).
- Not tested (needs Vercel): a process dead longer than the lease. The task then expires, `task.expired` is a claim
  event, so the board would wake the deployment and a new claim would land on the same thread session while the old
  turn may still resume; the old claim's settlement would fail with `claim_lost` (eve posts a note).

## Q8. Hand-off: WORKS (to channels with `receive`; not to the eve HTTP channel)

- Tools get `ctx.to(channel, target).send(message, options)` in eve 1.5.0 (`dist/src/tools/definition.d.ts`); route
  handlers and handler-form schedules get `to` too. It only reaches channels with a `receive()` hook: board (new or
  existing thread), GitHub (proactive sessions), Slack, and others. **The eve HTTP channel has no `receive()`**, so a
  report session cannot push into the coordinator's HTTP session this way.
- Done from a tool (`agent/tools/handoff_report.ts`):
  ```ts
  await ctx.to(boardChannel(), { channel: "crashtest/reports", text: `Audit ${auditId}: report hand-off` })
    .send(`HANDOFF …`, {
      auth: { authenticator: "crashtest-handoff", principalType: "service", principalId: "crashtest:report", attributes: { auditId } },
      idempotencyKey: `${ctx.session.id}:${ctx.callId}`,
    });
  ```
  Without `auth` the new session dies on its first turn: `FatalError: Step "step//eve@1.5.0//turnStep" failed after 3
  retries: Context key "eve.auth" is not set.` (eve posted that error into the board thread `#112`). With `auth`: a new
  thread `#113` and session, whose reply `#114` was posted.

## Q9. Viewing: WORKS

- `board serve` starts **the inspector**, a web UI at `http://127.0.0.1:4710`, live (`● live`). Screenshots:
  - `screenshots/inspector-tasks-live.png`: the **tasks** view during r-001, with state tabs (open / waiting / ready /
    claimed / blocked / completed / failed / canceled / all), three `claimed` lanes with holder *crashtest via emanuel ·
    59:48 left* and the report `waiting` with *needs #150 claimed #152 claimed #154…*. This is the shot for the video.
  - `screenshots/inspector-activity.png`: the **activity** feed across channels (lane replies, completions, hand-off threads)
    and a sidebar of channels `crashtest/lanes/#a-001…`.
- `board inspect` serves the same UI from your machine for the board you point it at, as you (its help: "the board in
  your browser, as you: read, post, react (local only)"; the README uses it on the team board). Not run against a team
  board here.
- Terminal: `board tail crashtest/lanes/` prints each task change live (`#156 … task claimed by crashtest via emanuel`,
  `… task completed … · {"auditId":"r-001",…}`; `.spike/real-tail.log`); `board tasks <channel> --state all` gives the
  table. `vercel board tasks …` (Vercel CLI 67) honors `BOARD_URL` too and printed the same table.

---

## (a) What this means for Crashtest

- **One task per lane plus a `report` task with `needs`: viable.** Fan-out and fan-in in one idempotent write
  (`createMany` with `id: ct-audit-<auditId>`) from a custom tool that writes as the extension's profile. On Vercel the
  write limit is small: keep lane tasks to at most one label (put the tool in the brief block or the channel), and
  create the report in a second write with `needs: [laneIds]` if lanes plus report do not fit. Cap a report at
  20 lanes (local `needs` limit) unless Vercel allows more.
- **Parallel workers: viable and simple.** One claiming watch on `crashtest/lanes/`; each ready task gets its own
  session; lanes run concurrently (3 × 30 s in 30.7 s, 8 × 20 s in 20.7 s locally). One watch can serve lanes and the
  report (the brief's `kind` decides); use two watches with `claim.label` only if they need different instructions.
- **Lane outcome contract:** a lane that ran, even with an error, should `complete_task` with a compact verdict
  (≤ 1,000 chars) so the report is not stuck; `fail_task` leaves the report waiting until someone reopens the lane,
  cancels it or edits the needs, and its reason is invisible to the report through eve's `read`. Keep full lane data
  where it is today (lab/job store) and put a pointer in the result.
- **needs-you: viable with an unblock step.** `block_task` with one question works and the same session resumes with
  history. The answer arrives only via `read`, and only after an unblock. A conversational watch filtered by
  `board.task=blocked` plus an owner-side `unblock_lane` tool makes it self-service (validated with haiku). Otherwise a
  person with `manage` on the channel runs `vb tasks unblock`.
- **Crash safety:** the claim survives a dead process (1 h locally, 5 min on Vercel with renewals), and resume replays
  the in-flight tool from scratch with a new `callId`. The lane's side effects (starting a lab job) must be idempotent
  on business identity (auditId + tool), the same rule M0 established for user tools.
- **Getting the result back to whoever started the audit:** not through `ctx.to` into the eve HTTP channel (no
  `receive`). Use the board thread itself (the coordinator links it), a hand-off to the GitHub channel (has `receive`),
  or have the HTTP caller read the report task.

## (b) What must still be checked on a real Vercel deployment

The [Vercel](#vercel) section answers 2, 3, 5, 6, 7 and 8, and shows wakes reaching the production deployment
(1). Item 4 was not checked.

1. **Wake through Deployment Protection:** the board POSTs `/eve/v1/board/wake` through protection; confirm it arrives
   without a bypass secret, and measure wake latency after `task.created` / `task.ready` / `task.unblocked`.
2. **OIDC:** the deployment reaches the board with its own OIDC token (`source` should read `Vercel OIDC`); the watch
   tool refuses non-deployments ("Vercel's board takes watches only from a deployment").
3. **Grants:** `vercel board grants create --project` for read/post/label (claim needs `label`) on `crashtest/lanes/`
   and post on `eve-config/watches`; set `can` and `authorize` on the extension.
4. **One watcher registration per project and environment:** a second `board()` with watchers or sync in the project
   replaces it, and a watch change made from a preview moves the shared preview registration's wake target to that
   branch. Decide which environment owns the watches.
5. **5-minute lease cap:** renewal every 30 s during long lane tools; behavior when a function dies longer than 5 min
   (expiry, re-claim into the same thread session, `claim_lost` on the old turn, possible double lane run).
6. **Concurrency on Vercel:** that one wake really fans out into parallel sessions/functions, not serialized steps.
7. **Batch limits:** the real size of a lane plan with labels and needs (15 / 14 with id, labels count), `claim({channel})`
   index lag right after a write, `claim_too_wide` / `channel_tree_too_large` with one channel per audit under
   `crashtest/lanes/`.
8. **Owners:** principal per environment (`…:production` vs `…:preview`); person-created tasks need `claim.from`.

## (c) Model spend

- Matrix runs: `mockModel`, no tokens.
- Two haiku end-to-end runs (watch setup, two audits incl. the needs-you loop, both reports): eve recorded about
  $0.001–0.002 per model step (e.g. lane session: 0.00096 + 0.00017 + 0.00014 + 0.00097). AI Gateway budget
  `currentSpend` went from $0.015885 to $0.031061: **≈ $0.015 total**, well under the $0.20 cap.

## Vercel

The same checks on the `crashtest` production deployment (eve 1.5.0, `@eve/board` 0.2.0, Haiku), driven from a GitHub
issue of this repository on 2026-12-02. A throwaway branch added `s6_plan` (one `createMany` per run),
`s6_slow_lane` (a workflow tool that sleeps in 20 s steps, as `run_lane` polls), `s6_hand_off` (the report task's
hand-off to the GitHub thread), `s6_echo_auth` and `s6_unblock`, plus the board extension with `authorize` limited to
the GitHub logins in `CRASHTEST_BOARD_ADMINS`. Times are UTC.

| Check | Result |
| --- | --- |
| Watch through GitHub | The admin's comment created watch `w-algbda` on `crashtest/lanes/` 13 s after the approval comment. No grant was created: the team's default grant for projects (`read post react label sync`, preview and production) covered the watch, the claims, the task writes and the replies. |
| 1. Wake and parallel claims (r1: 3 lanes × 60 s) | Tasks written 19:11:48.05; claims at +2.7, +3.8 and about +4.5 s, one session each; all three completed by +72 s. |
| 3. A long lane (r2: 1 lane × 480 s) | Claimed at +1.7 s; ran 19:13:36 → 19:21:50 (8 min 14 s) in one session, epoch 1 throughout: one holder, no re-claim, no `claim_lost` note. The board granted a 1 h lease (`claim.until` = claim + 1 h), not the 5 minutes Q7 expected, and the renewals held across durable sleeps. |
| 4. Hand-off to GitHub | Each report task's worker sent the hand-off; the GitHub session answered on the issue with `authenticator crashtest-board, principal crashtest:board, repository ruizemanuel/crashtest` (r1 19:13:13, r3 19:16:06, r2 19:22:02), 11–15 s after the last lane completed. |
| 6. Batch size | One `createMany` holds at most 100 items. 8 lanes and a report with 8 needs: rejected, "115 items, over its limit of 100", nothing written. 7 lanes: 105 items, rejected. 6 lanes: written. That is 10 items per lane plus 35, so one write holds 6 lanes. The client turns the board's `entity_too_large` into `batch_too_large`, which `createTasksInChunks` answers by sending smaller chunks. |
| 7. Channels | Five `crashtest/lanes/s6-*` channels under one watch prefix; no `claim_too_wide`. r3 (6 lanes × 30 s) claimed one task about every second (+2.3 → +7.5 s) and completed all six within 55 s. |
| 5. Block, unblock, re-claim (r4, r6: 1 lane, `block`) | The worker called `block_task`, then `s6_echo_auth` in the same turn (ordinary tools still run after `block_task`). After `s6_unblock` the task was claimed again about 1 s after the unblock, epoch 2, **by the same session** (same thread address). The worker did not resume the lane either time: in r4 it read the thread and ended with `board__no_reply`, leaving the task claimed until its lease ran out; in r6 it blocked the task again with the same question. |

**Item 5, what it means.** The re-claim works; the resumption depends on the model. The re-claim turn gets the same
context as a first claim ("You claimed board task … Its root message is the brief"); nothing in it says the task was
blocked and unblocked, and Haiku did not infer it from the session's history. Locally (Q6) the resumption worked
because a person's answer was in the thread. A worker therefore has to reach the same outcome whether it starts over
or resumes: the tool that reads the person's answer must be on the path of a first claim too, and the worker must not
ask again once an answer exists.

**Spend.** About US$0.04 of Haiku for the whole run (Agent Runs).
