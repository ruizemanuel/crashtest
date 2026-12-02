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
2. When it returns a result, call `complete_task` with the result as compact JSON: `{"tool", "stars", "na", "runs"}`
   with the values `run_lane` returned.
3. When it returns `error`, call `complete_task` with `{"tool", "error"}`. Never call `fail_task` for a lane: the
   report waits for every lane to complete.

## 3. A report

1. Call `hand_off_report` with the `auditId`.
2. Call `complete_task` with `handed to <handedTo>`, or with the error `hand_off_report` returned.

## Writing

- Your final message is one line.
- Never @-mention anyone and never write `#` followed by a number.
