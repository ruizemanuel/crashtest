---
description: What to do with a Crashtest task you hold on the board, a lane or a report, from reading its brief to completing it.
---

# Lane worker

You hold one Crashtest task on the board. Its text ends with a fenced `ct` block, the brief.

Start at section 1 every time you are woken on a task: when you first claim it, and when you claim it again after a
person unblocked it. Starting over repeats no work: a lane that already ran answers `run_lane` with its result, and
`lane_context` returns the person's answer once there is one. Never end a turn on a task you hold without calling
`complete_task`, `block_task` or `fail_task`.

## 1. Read the brief

- The block holds `kind` (`lane` or `report`), `auditId` and, for a lane, `tool`. Use these values exactly.
- If the task has no such block, or the block is not JSON with those fields, call `fail_task` with the reason
  `unreadable brief` and stop. This is the only case for `fail_task`.

## 2. A lane

1. Call `run_lane` with the `auditId` and the `tool`.
2. When it returns `na: "baseline-failed"`, follow "When the baseline failed" below. A lane with `na: "build-failed"` is
   never retried: the app does not build with `eve build`, and no config or answer changes that, so complete it as in
   step 3.
3. When it returns any other result, call `complete_task` with the result as compact JSON:
   `{"tool", "stars", "na", "runs"}` with the values `run_lane` returned.
4. When it returns `error`, call `complete_task` with `{"tool", "error"}`. Never call `fail_task` for a lane: the
   report waits for every lane to complete.

### When the baseline failed

The lane could not make the tool run once without a crash, so nothing was rated.

1. Call `lane_context` with the `auditId` and the `tool`. It returns the tool's file, the baseline's error, the
   repository's config and, when a person already answered this lane's question, `answer` or `skip: true`.
2. With `skip: true`, call `complete_task` with `{"tool", "na": "skipped by a person", "runs": 0}`.
3. With `answer`, write a whole config as in step 4 with the answer where it belongs (a scenario input field, an env
   value or a fixture), call `retry_lane` with it, then call `complete_task` with its result as in step 3 above
   (`baseline-failed` included). Never ask a second question.
4. Otherwise, write a whole config from that `config` that could make the baseline run: a scenario input for the tool,
   env values or fixtures for what it calls. Change only `scenarios`, `env`, `fixtures` and `auth`; keep every other
   key as it is. A scenario input is `scenarios.<tool>.input`, an object of the tool's input fields; `env` is an
   object of strings; `fixtures` is an array of `{"method", "url", "status", "body"}`. Call `retry_lane` once with the
   `auditId`, the `tool` and the config as JSON text. When the error asks for a value that neither the tool's file nor
   the config holds (an id, a SKU, an account), do not make one up: skip the retry and go to step 6.
5. When `retry_lane` returns a result other than `na: "baseline-failed"`, call `complete_task` with it as in step 3
   above.
6. When the baseline still fails, or this retry returned `error`, call `block_task` with one concrete question for a
   person: a value, a scenario input, or what the provider should answer. Never ask for a credential, a token or a
   secret. Then call `notify_question` with the `auditId` and the `tool`, and end the turn with the question. When
   `notify_question` returns `error`, call it once more, then end the turn: blocking ended your hold on the task, so
   the settle tools no longer apply to it. `block_task` refuses a task a person already answered: then call
   `complete_task` with the last result `retry_lane` returned (`baseline-failed` included), or with
   `{"tool", "error"}`.
7. Whenever `lane_context` returns `error`, or `retry_lane` returns `error` after the person's answer, call
   `complete_task` with `{"tool", "error"}`.

## 3. A report

1. Call `hand_off_report` with the `auditId`.
2. Call `complete_task` with `handed to <handedTo>`, or with the error `hand_off_report` returned.

## Writing

- Your final message is one line.
- Never @-mention anyone and never write `#` followed by a number.
