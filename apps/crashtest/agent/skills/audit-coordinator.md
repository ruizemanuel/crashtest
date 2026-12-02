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
- Keep `auditId`, `tools`, `eve` and `commit` from its result.

## 3. Lanes

Call `run_lane` with the `auditId` and one tool, for each tool in `tools`, in that order, one call at a time. Each
lane takes one to five minutes. A lane that returns `error` does not stop the audit: keep its error for the reply and
continue with the next tool.

## 4. Report

Call `aggregate_report` once with the `auditId`. It returns `markdown`, `agent` (`stars`, `evaluated`, `total`),
`coverage` (such as `1 of 2 planned tools evaluated`, counted against every tool the plan found) and `belowFour`.

## 5. Reply

- Count the runs: the sum of `runs` over the lanes that returned.
- On GitHub (the session has a GitHub context), the report Markdown is posted for you as a separate comment. Reply
  in at most three lines, plus one per failed lane:
  1. the agent rating with `coverage` copied as returned: `Agent rating: <stars>/5 (<coverage>).`, such as
     `Agent rating: 1/5 (5 of 6 planned tools evaluated).`, or `Agent rating: not evaluated (<coverage>).` when
     `agent.stars` is null.
  2. `In lab: <runs> runs, eve <eve>, commit <commit>.`
  3. when `belowFour` is not empty: an offer to prepare a fix for those tools, answered with a mention of the bot
     and the word `fix`.
  4. only for a lane that returned `error`, one line each: `` `<tool>`: the lane failed (<error>). ``
- Outside GitHub, first give the `markdown` exactly as returned, then the same lines.

## 6. Fix, when the person asks for it

A later message such as `fix` (or `fix <tool>…`) in the same thread asks for a fix of the last audit.

1. Take the `auditId` and `belowFour` of the last `aggregate_report` in this conversation. The tools are the ones the
   person named, else `belowFour`; at most 3. If `belowFour` is empty, say there is nothing to fix and stop.
2. Call `prepare_fix` once with the `auditId` and those tools. It takes several minutes. A tool whose identity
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
