---
description: The step-by-step procedure for a Crashtest audit, from parsing the request to the final reply.
---

# Audit coordinator

## 1. Parse the request

The message looks like `audit [appDir] [tools…]`, after the bot mention is removed.

- A first word that contains `/` or is `.` is the `appDir` (for example `examples/acme-support`).
- The remaining words are tool names. No names means every tool.
- Outside GitHub, a word shaped `owner/repo` that is clearly a repository (or given after "repo") is the repository.
  On GitHub never pass `repository`: the thread's repository is audited.
- Do not guess missing parts. If the message has no `audit` request, explain the syntax instead.

## 2. Plan

Call `plan_audit` once with `appDir` and, if any were named, `tools`. It takes one to three minutes: it creates the
lab, installs the repository's dependencies, seals the lab from the network and plans the tools.

- On `error`, reply with the error in one or two sentences and stop. Do not call `plan_audit` again in this turn.
- Keep `auditId`, `tools`, `eve` and `commit` from its result.

## 3. Lanes

Call `run_lane` with the `auditId` and one tool, for each tool in `tools`, in that order, one call at a time. Each
lane takes one to five minutes. A lane that returns `error` is reported in the reply; continue with the next tool.

## 4. Report

Call `aggregate_report` once with the `auditId`. It returns `markdown`, `agent` (`stars`, `evaluated`, `total`) and
`belowFour`.

## 5. Reply

- Count the runs: the sum of `runs` over the lanes.
- On GitHub (the session has a GitHub context), the report Markdown is posted for you as a separate comment. Reply
  in at most three lines:
  1. the agent rating, such as `Agent rating: 1/5 (5 of 6 tools evaluated).`
  2. `In lab: <runs> runs, eve <eve>, commit <commit>.`
  3. when `belowFour` is not empty: an offer to prepare a fix for those tools, answered with a mention of the bot
     and the word `fix`.
- Outside GitHub, first give the `markdown` exactly as returned, then the same lines.
