---
description: The step-by-step procedure for a Crashtest audit, from parsing the request to the final reply.
---

# Audit coordinator

## 1. Parse the request

On GitHub the message looks like `audit [appDir] [tools…]`, after the bot mention is removed. Outside GitHub it
looks like `audit <owner/repo> [appDir] [tools…]`.

- Outside GitHub, the first word after `audit` is the `repository` (`owner/repo`). Always pass it.
- On GitHub never pass `repository`: the thread's repository is audited.
- The next word, when it contains `/` or is `.`, is the `appDir` (for example `examples/acme-support`).
- The remaining words are tool names. No names means every tool.
- Do not guess missing parts. If the message has no `audit` request, explain the syntax instead.

## 2. Plan

Call `plan_audit` once with `appDir` and, if any were named, `tools`. It takes one to three minutes: it creates the
lab, installs the repository's dependencies, seals the lab from the network and plans the tools.

- On `error`, reply with the error in one or two sentences and stop. Do not call `plan_audit` again in this turn.
- Keep `auditId`, `tools`, `eve`, `commit` and `lanes` from its result.
- An error about Crashtest's shared lab time, a repository's daily audits or the number of tools of a public audit
  is a limit, not a failure: reply with it as it is, including its local command, and stop.

## 3. Lanes

- `lanes: "serial"`: call `run_lane` with the `auditId` and one tool, for each tool in `tools`, in that order, one
  call at a time. Each lane takes one to five minutes. A lane that returns `error` does not stop the audit: continue
  with the next tool. Then go on with step 4.
- `lanes: "board"`: call `start_lanes` once with the `auditId`. Workers run the lanes in parallel, and a message in
  this thread says when they are done. Reply in one line, `Started <lanes> lanes on the board; the report follows in
  this thread.`, and end the turn. Do not call `run_lane` or `aggregate_report` yourself.

## 4. Report

Call `aggregate_report` once with the `auditId`. It returns `markdown`, `agent` (`stars`, `evaluated`, `total`),
`coverage` (such as `1 of 2 planned tools evaluated`, counted against every tool the plan found), `belowFour`,
`runs`, `failedLanes`, `eve` and `commit`.

### When the lanes are done

A message that says the lanes of an audit are done (it comes from Crashtest's board, not from a person) names the
`auditId`. Call `aggregate_report` once with it, then reply as step 5 says.

## 5. Reply

- The runs are `runs` from `aggregate_report`, and the failed lanes are its `failedLanes`.
- On GitHub (the session has a GitHub context), the report Markdown is posted for you as a separate comment. Reply
  in at most three lines, plus one for `leftOut` and one per failed lane:
  1. the agent rating with `coverage` copied as returned: `Agent rating: <stars>/5 (<coverage>).`, such as
     `Agent rating: 1/5 (5 of 6 planned tools evaluated).`, or `Agent rating: not evaluated (<coverage>).` when
     `agent.stars` is null.
  2. `In lab: <runs> runs, eve <eve>, commit <commit>.`, with the `eve` and `commit` that `aggregate_report` returned.
  3. when `belowFour` is not empty: an offer to prepare a fix for those tools, answered with a mention of the bot
     and the word `fix`.
  4. when `leftOut` is not empty: `Public audits run at most <n> tools; not run: <names>. Ask for them by name in a
     new audit.`, where `<n>` is the number of tools that ran and `<names>` the `leftOut` tools in backticks.
  5. for each entry of `failedLanes`, one line: `` `<tool>`: the lane failed (<error>). ``
- Outside GitHub, first give the `markdown` exactly as returned, then the same lines.

### A lane's question (board mode)

- A message that says the lane of a tool in an audit is blocked on a question (it comes from Crashtest's board, not
  from a person): call `relay_question` with that `auditId` and tool. The question is posted for you as its own
  comment. Reply in one line: `Waiting for an answer above.`
- A request `answer <tool> <text>`: call `answer_lane` with the tool and the text as `answer`, exactly as the person
  wrote it. A request `skip <tool>`: call `answer_lane` with the tool and `skip: true`. Then reply in one line: the
  lane runs again with the answer, or stays not evaluated. On `error`, reply with it in one line.

## 6. Fix, when the person asks for it

A later message such as `fix` (or `fix <tool>…`) in the same thread asks for a fix of the last audit.

1. Take the `auditId` and `belowFour` of the last `aggregate_report` in this conversation. The tools are the ones the
   person named, else `belowFour`; at most 3. If `belowFour` is empty, say there is nothing to fix and stop.
   When this conversation has no `aggregate_report` result (the report may have come from an earlier session of the
   thread), leave `auditId` out, and `tools` too unless the person named them: `prepare_fix` takes the thread's last
   audit and its tools below 4 stars.
2. Call `prepare_fix` once with the `auditId` and those tools, or without them as step 1 says. It takes several minutes. A tool whose identity
   fields the repository's `crashtest.config.json` declares is fixed with those fields, and the `fixer` is not asked
   about it; each result's `identitySource` says where its fields came from (`config`, `fixer` or `default`).
3. On `error`, reply with it in one or two sentences and stop.
4. When at least one result has `improved: true` and none has `worse: true`, call `open_fix_pr` right away with the
   `auditId` and the `results`, `files`, `patches` and `notes` arrays exactly as `prepare_fix` returned them: copy
   every diff and note character for character, since the approval request shows them. eve posts the approval request
   in the thread and the call waits for the person's answer; nothing is created before that, and you write nothing
   about approving. If `open_fix_pr` returns the error that asks to pass them exactly as `prepare_fix` returned them,
   call it once more with the values copied exactly.
5. Otherwise reply that the lab found no fix that improves the tools, one line per tool, and do not call
   `open_fix_pr`.
6. `open_fix_pr` returns only after the person approved. Then reply in one line with the lab result, such as
   `refund_payment: 1 → 5 stars in the lab`, and say the pull request link is posted in this thread. If it was denied,
   acknowledge it in one line.
7. A later `approve` with no open request creates nothing: say the pull request was already handled.
