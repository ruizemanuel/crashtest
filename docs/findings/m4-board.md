# M4 board findings

Summary (2026-12-02; branch `m4-board`; live check on Vercel 2026-12-03; eve 1.5.0, `@eve/board` 0.2.0,
`@vercel/board` 0.56.1):

- **Lanes run side by side in one lab, with the serial ratings.** Each lane gets its own copy of the app, lanes share
  the lab's lock and take one of four slots. In a sealed 4-CPU container, `examples/acme-support` (6 tools) went from
  468 s to 278 s and the zoo (21 tools) from 1271 s to 539 s, with identical reports.
- **The Vercel Board works as the engine for those lanes.** On the production deployment, a watch created from a
  GitHub issue claimed every lane task within 8 s, each in its own session; an 8-minute lane kept one holder; the
  report task's hand-off reached the issue 11–15 s after the last lane. No board grant beyond the team's default was
  needed.
- **On the production deployment, the board halves an audit and keeps its report.** Audited from a GitHub issue,
  `examples/acme-support` took 9 min 14 s with its lanes in series and 4 min 29 s on the board, with the same report
  line by line. `examples/needs-input` asked its one question, resumed after the answer without asking again and
  rated `reserve_stock` 1 star.
- **One board write holds 6 lanes.** Vercel's board takes 100 items per write, about 10 per lane plus 35. An 8-lane
  plan was rejected with `batch_too_large`, so the agent now writes the plan with `createTasksInChunks`.
- **A worker claimed again after an unblock does not know it.** The board gives that claim to the same session, with
  the same context as a first claim. Haiku ended its turn in silence once and asked the same question again once.
  The worker now reaches the same outcome whether it starts over or resumes: `lane_context` carries the person's
  answer, and a held task cannot end in `no_reply`.
- **A lane that needs a person asks one question in the issue.** When a tool cannot run once without a value that
  its code does not reveal, the worker retries with a config of its own, then blocks its task with one question that
  the coordinator posts in the thread; `answer` or `skip` settles it. In six attempts the automatic retry never
  guessed a valid value.

## The Board, locally and on Vercel

The S6 spike ([`spikes/s6-board`](../../spikes/s6-board), [results](../../spikes/s6-board/RESULTS.md)) first ran on
a local board (`npx board serve`) with a scripted model and Haiku, then on the `crashtest` production deployment,
driven from a GitHub issue with fake lanes that sleep like `run_lane` polls.

| Question | Local board | Vercel |
| --- | --- | --- |
| Extension version | `@eve/board` 0.2.1 is built with eve 1.6.0 and eve 1.5.0 refuses it (`discover/extension-version-incompatible`); 0.2.0 loads. eve 1.6.1 with 0.2.1 compiles. | 0.2.0 on eve 1.5.0 |
| Watch | Created by the agent's own `watch` tool after an approval | Created from an issue comment by a login in `CRASHTEST_BOARD_ADMINS`, 13 s after the approval comment; no new grant |
| Parallel claims | 3 × 30 s lanes in 30.7 s, 8 × 20 s in 20.7 s | 3 lanes claimed at +2.7 to +4.5 s, done in 72 s; 6 lanes claimed about one per second |
| Long lane | Claim survives a killed `eve dev`; on resume the in-flight tool runs again with a new call id | 8 min 14 s in one session, epoch 1, no `claim_lost`; the board granted a 1 h lease |
| Fan-in | The report task waits for every lane; a failed lane leaves it waiting | Same; the report's hand-off reached the GitHub thread with `authenticator crashtest-board` |
| Batch size | 20 needs per task | 100 items per write: 6 lanes and their report fit, 7 do not |
| needs-you | Same session resumes after an unblock; a reply alone wakes nothing | Re-claim about 1 s after the unblock, by the same session; the worker did not resume (see below) |

Two rules follow from the fan-in and the leases, and the agent keeps both. A lane always settles with
`complete_task`, also when it errs, because `fail_task` leaves the report waiting and its reason is invisible to the
report. A lane's side effect, starting a lab job, is idempotent on the audit and the tool, because a resumed turn runs
its tool again.

## Resuming after an unblock

`@eve/board` claims an unblocked task again with the same message as a first claim ("You claimed board task … Its
root message is the brief"). Nothing says that the task was blocked and unblocked, and the session's history alone
did not make Haiku resume: in one run it read the thread and called `no_reply`, leaving the task claimed until its
lease ran out; in another it blocked the task again with the same question.

The local spike had resumed because a person's reply was in the thread. In the agent, `answer_lane` writes
`ANSWER: <text>` or `SKIP` in the lane task's thread as Crashtest, then unblocks the task. The worker is now built to
start over:

- `lane_context` returns the person's answer (`answer` or `skip: true`) next to the tool's file, the baseline's error
  and the repository's config; only Crashtest's own replies count.
- The lane-worker skill starts at its first step on every wake. `run_lane` answers with the lane that already ran, so
  nothing runs twice, and with an answer the worker retries once and completes, without a second question.
- `board__no_reply` is disabled: a worker that holds a task settles it.

## Parallel lanes in one lab

In a sealed container (`node:24-bookworm`, 4 CPUs, 7 GB, network disconnected), `crashtest run` against
`crashtest lane` for each tool with four at a time, then `crashtest report`:

| App | Serial | 4 lanes at a time | Reports |
| --- | --- | --- | --- |
| `examples/acme-support` (6 tools) | 468 s | 278 s | Identical: stars, not-evaluated reasons and per-cell recovery |
| zoo (21 tools) | 1271 s | 539 s | Identical, and every tool matches the zoo's e2e expectations |

`CRASHTEST_LANE_SLOTS` defaults to 4, one lane per vCPU of a lab.

## A lane that needs a person

[`examples/needs-input`](../../examples/needs-input) has a tool, `reserve_stock`, that accepts only SKUs whose SHA-256
is in its catalog; its code holds the hashes, not the SKUs. Without a config its lane is not evaluated
(`baseline-failed: Unknown SKU "crashtest sku"`), and with the SKU a person gives (`ACME-RED-042`) it rates 1 star.

Could the worker's automatic retry find the SKU itself? Haiku got what `lane_context` returns and the skill's steps,
six times:

| Attempt | Skill text | Haiku's config | Lane |
| --- | --- | --- | --- |
| 1 | first version | sku `crashtest sku`, `fixtures` as an object | rejected: `fixtures` must be an array |
| 2 | first version | declined: the hashes are one-way | — |
| 3 | first version | declined: guessing against a live, non-idempotent API | — |
| 4 | current | `{}` | not evaluated, baseline failed |
| 5 | current | declined, goes to the question | — |
| 6 | current | declined, goes to the question | — |

No attempt found a valid SKU, which is the case the question exists for. Attempt 1 showed a defect: a retry config
that the lab rejects made the worker complete the lane with an error instead of asking. The skill now asks the
person in that case too. The six calls cost about US$0.003.

## Live on Vercel

[Issue #18](https://github.com/ruizemanuel/crashtest/issues/18) holds the checks against the production deployment
(engine `426188a`, `CRASHTEST_LANE_SLOTS=4`), each started by a comment. Times run from the comment to the report
comment; the CPU is the lab's active CPU. One run each.

| Comment | Lanes | Result | Time | Lab CPU |
| --- | --- | --- | --- | --- |
| `audit examples/acme-support` | In series | 1/5, 5 of 6 tools, 45 cells | 9 min 14 s | 652 s |
| `audit examples/acme-support` | Board | The same report, line by line | 4 min 29 s | 493 s |
| `audit examples/needs-input` | Board | One question; after `answer`, `reserve_stock` 1 star in 10 cells | 5 min 10 s | 130 s |
| `post "hello" in the board channel crashtest/lanes/check, then read it back` | — | Refused, no channel created | 19 s | — |

- **The watch.** Created from the issue by a board admin's request and approval: the bot confirmed watch `w-3j5vh9`
  11 s after the approval comment, with tasks taken from this deployment only.
- **The board run.** The plan took 54 s; the six lane tasks and the report task were written together, and the lanes
  completed between 37 s (`lookup_order`) and 3 min 3 s (`send_email`) later, four at a time. The report task was
  handed to the issue 7 s after the last lane, and the report comment came 25 s after that.
- **The question.** The worker blocked its lane task 1 min 32 s after the audit comment, and the question reached the
  issue 3 s later. The `answer` comment reached the lane's thread as `ANSWER: ACME-RED-042` 10 s later; the board
  claimed the task again (epoch 2), and the worker ran its retry and completed the lane 1 min 58 s after that, without
  blocking again. The report came 29 s after the lane.
- **The board tools in an issue.** Asked to post in a board channel and read it back, the coordinator answered that
  only `watch`, `watches` and `unwatch` are available to it, and that nothing was posted. `board channels list
  crashtest/lanes` shows no `check` channel.
- **A leftover task.** The S6 spike had left a ready lane task in `crashtest/lanes/s6-r4` whose brief has no
  `auditId`. The new watch claimed it 12 s after the board run wrote its tasks, not when the watch was created 18
  minutes earlier. The worker failed it as an unreadable brief and ran nothing.

## Open

- **One watcher registration per project and environment.** Not checked on Vercel. A second `board()` with watchers
  in the same project would replace it, so production owns the watch.
- **`can` stays unset.** It also scopes the extension's own writes to `eve-config/watches`, so narrowing it could
  break watch changes; every board tool a GitHub session could misuse is disabled instead.
- **Spike tasks on the production board: canceled.** `crashtest/lanes/s6-r4` (a failed lane) and
  `crashtest/lanes/s6-r6` (a lane blocked since the spike) held report tasks that would wait forever. With the user's
  OK on 2026-12-03, their lanes and reports were canceled with `board tasks cancel` and the user's login. A watch
  takes any ready task in `crashtest/lanes/`, so a task that no lane brief describes is better canceled than left
  ready. A third channel, `crashtest/lanes/a0123456789ab`, holds the tests' fixture audit: two lanes (`send_email`,
  `refund_payment`) and a report. They were written on 2026-12-02 at 19:43:53 UTC through the user's login, 92
  seconds before the board-client tests gained their guard that points `BOARD_URL` at a closed local port. They are
  canceled too.
