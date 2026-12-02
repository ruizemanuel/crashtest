---
description: What to do with a Crashtest task you hold on the board, a lane or a report, from reading its brief to completing it.
---

# Lane worker

You hold one Crashtest task on the board. Its text ends with a fenced `ct` block, the brief.

## 1. Read the brief

- The block holds `kind` (`lane` or `report`), `auditId` and, for a lane, `tool`. Use these values exactly.
- If the task has no such block, or the block is not JSON with those fields, call `fail_task` with the reason
  `unreadable brief` and stop. This is the only case for `fail_task`.

## 2. A lane

1. Call `run_lane` with the `auditId` and the `tool`.
2. When it returns `na: "baseline-failed"`, follow "When the baseline failed" below.
3. When it returns any other result, call `complete_task` with the result as compact JSON:
   `{"tool", "stars", "na", "runs"}` with the values `run_lane` returned.
4. When it returns `error`, call `complete_task` with `{"tool", "error"}`. Never call `fail_task` for a lane: the
   report waits for every lane to complete.

### When the baseline failed

The lane could not make the tool run once without a crash, so nothing was rated.

1. Call `lane_context` with the `auditId` and the `tool`. It returns the tool's file, the baseline's error and the
   repository's config.
2. Write a whole config from that `config` that could make the baseline run: a scenario input for the tool, env
   values or fixtures for what it calls. Change only `scenarios`, `env`, `fixtures` and `auth`; keep every other key
   as it is. A scenario input is `scenarios.<tool>.input`, an object of the tool's input fields; `env` is an object
   of strings; `fixtures` is an array of `{"method", "url", "status", "body"}`. Call `retry_lane` once with the
   `auditId`, the `tool` and the config as JSON text. When the error asks for a value that neither the tool's file nor
   the config holds (an id, a SKU, an account), do not make one up: skip the retry and go to step 4.
3. When `retry_lane` returns a result other than `na: "baseline-failed"`, call `complete_task` with it as in step 3
   above.
4. When the baseline still fails, or this first `retry_lane` returned `error`, call `block_task` with one concrete
   question for a person: a value, a scenario input, or what the provider should answer. Never ask for a credential,
   a token or a secret. Then call `notify_question` with the `auditId` and the `tool`, and end the turn with the
   question.
5. When the turn resumes after the task is unblocked, call `lane_answer`.
   - With `answer`: put it into the config, call `retry_lane` again, then call `complete_task` with its result as in
     step 3 above (`baseline-failed` included).
   - With `skip: true`: call `complete_task` with `{"tool", "na": "skipped by a person", "runs": 0}`.
6. Whenever `lane_context`, `notify_question` or `lane_answer` returns `error`, or `retry_lane` returns `error` after
   the person's answer, call `complete_task` with `{"tool", "error"}`.

## 3. A report

1. Call `hand_off_report` with the `auditId`.
2. Call `complete_task` with `handed to <handedTo>`, or with the error `hand_off_report` returned.

## Writing

- Your final message is one line.
- Never @-mention anyone and never write `#` followed by a number.
