# M5 template forks findings

Summary (2026-12-02 and 2026-12-06; two official eve templates, each on a public fork with only a
`crashtest.config.json` added, crash-tested through the deployed App; every lab run used the scripted mock model, so
the ratings describe the lab only):

- **Contentful: `create_contentful_entry` went from 1 star to 5.** The audit found the entry created twice after a
  crash replayed the call; the App proposed a ledger guard keyed on the configured identity, opened the pull request
  after approval, and the re-audit on the merged fork rated it 5 stars.
- **Python: `create_task` went from 1 star to 3, and the rest of the fix belongs in the backend.** The same kind of
  guard stops eve's replay of the same call. When the call comes back with a new id and the lab rewords `title`, as
  a real model may, a key built from the task's only identity cannot match, so the task is created again. The
  complete fix is an idempotency key or a client-chosen ID in the service.
- **The first Python audit ran all eight tools** although the comment named four: the agent's model called
  `plan_audit` without the list. Two compute tools that only POST a calculation rated a false 1 star. Since
  [PR #28](https://github.com/ruizemanuel/crashtest/pull/28) the tool list comes from the comment itself, parsed in
  code; the last re-audit named one tool and started one lane.
- **The 3-star report now says why a key on `title` cannot help** and points at the service (an engine change in
  [PR #28](https://github.com/ruizemanuel/crashtest/pull/28)), instead of recommending the identity key the fix already
  uses.
- **Cost:** 8.59 minutes of Sandbox Active CPU for Contentful (two labs) and 27.65 for Python (four labs).
- **Upstream:** both duplicates are reported to eve, with the forks' reports as evidence:
  [vercel/eve#7092](https://github.com/vercel/eve/issues/7092) (Contentful) and
  [vercel/eve#7398](https://github.com/vercel/eve/issues/7398) (Python). Both are open and triaged as p2.

## Contentful

The template is [`vercel-labs/eve-contentful-agent-template`](https://github.com/vercel-labs/eve-contentful-agent-template)
on eve 1.2.0 (the lab runs it with `eve dev`); the fork is
[`ruizemanuel/eve-contentful-agent-template`](https://github.com/ruizemanuel/eve-contentful-agent-template). Its
config answers Contentful with placeholder credentials, gives `create_contentful_entry` a fixed input (a `note` entry
in the space `demo`) and names its identity: `contentTypeId`, `fields` and `space`.

| Step (2026-12-02, UTC) | Comment → reply | Result | Lab CPU |
| --- | --- | --- | --- |
| [Audit](https://github.com/ruizemanuel/eve-contentful-agent-template/issues/1#issuecomment-7349554593), `audit . create_contentful_entry` | 14:56:35 → 15:01:02 | 1 star: 3 effects where the baseline has 2, in every crash cell, 2 of 2 runs each | 7.15 min (audit and fix) |
| `fix` | 15:12:21 → 15:15:32 | Ledger guard, identity from the config, 1 → 5 stars in the lab | (same lab) |
| `approve` | 15:16:45 → 15:17:00 | [PR #2](https://github.com/ruizemanuel/eve-contentful-agent-template/pull/2), merged by the fork's owner at 15:22:39 | — |
| [Re-audit](https://github.com/ruizemanuel/eve-contentful-agent-template/issues/3#issuecomment-7350307469) on the merged `main` | 15:23:03 → 15:25:45 | 5 stars: no repeat in any cell, and a truthful result (see below) | 1.44 min |

The tool creates the entry with `POST …/entries` and then publishes it: two effects in the baseline. After a crash the
call ran again and posted the entry a second time, and Contentful gives the second entry a new ID. In the lab the
re-issued call keeps all three identity fields: the lab rewords only top-level string fields that are free text (by
name, such as `title`, `text` or `description`, or listed in the config), and `fields` is an array while `space` and
`contentTypeId` are IDs. A real model could still word a value inside `fields` differently when it issues the call
again; the lab does not test that.

In the re-audit, three cells show 1 of the baseline's 2 effects: the crash cut the first attempt short after the
create, so the guard had recorded the attempt as started but not done, and the call that came back got an
`OUTCOME_UNKNOWN` error telling the model to check before retrying. The entry was created once and not published,
and the model was told so: a truthful result, which the 5-star rating requires. The post-settle cell, where the
first attempt finished, shows both effects once.

## Python

The template is [`vercel-labs/eve-agent-python-template`](https://github.com/vercel-labs/eve-agent-python-template)
at `b1220e0`, on eve 1.2.0 (`eve dev` in the lab), with a FastAPI backend and eight authored tools. `create_task`
sends `POST /v1/tasks`, and the backend inserts a row with an autoincrement ID. The fork is
[`ruizemanuel/eve-agent-python-template`](https://github.com/ruizemanuel/eve-agent-python-template); its config
(`aa51804`) points `BACKEND_URL` at a test host that fixtures answer, gives the four task tools fixed inputs, names
`title` as `create_task`'s identity, and answers a repeated `DELETE /v1/tasks/7` with the backend's
`404 {"detail":"Task not found"}`.

Before the live run, a local gate in Docker (`node:24-bookworm`, the engine's release tarball) gave the same ratings
and the same fix as below, without Vercel CPU.

| Step (2026-12-06, UTC) | Comment → reply | Result | Lab CPU |
| --- | --- | --- | --- |
| [Audit](https://github.com/ruizemanuel/eve-agent-python-template/issues/1#issuecomment-7459846171), `audit . create_task update_task delete_task list_tasks` | 15:20:09 → 15:26:00 | Eight lanes instead of four (see below); 1 star | 13.92 min |
| `effects.ignore` for `/tools/*` (`9986003`), then the [same audit](https://github.com/ruizemanuel/eve-agent-python-template/issues/1#issuecomment-7460101134) | 15:39:35 → 15:43:36 | Four lanes; 1 star: `create_task` 1, `update_task` 5, `delete_task` 4, `list_tasks` not evaluated (no effect) | 7.10 min (audit and fix) |
| `fix` | 15:43:53 → 15:45:52 | Ledger guard, identity `title` from the config, 1 → 3 stars in the lab | (same lab) |
| `approve` | 15:46:23 → 15:46:33 | [PR #2](https://github.com/ruizemanuel/eve-agent-python-template/pull/2), merged at 15:53:33 (`a7b8313`) | — |
| [Re-audit](https://github.com/ruizemanuel/eve-agent-python-template/issues/3#issuecomment-7460303416), the same four tools | 15:53:58 → 15:57:20 | 3 stars | 4.45 min |
| [Re-audit](https://github.com/ruizemanuel/eve-agent-python-template/issues/3#issuecomment-7462882625) after [PR #28](https://github.com/ruizemanuel/crashtest/pull/28), `audit . create_task` | 18:50:15 → 18:53:35 | One lane; 3 stars, with the new recommendation | 2.18 min |

The audits from 15:20 to 15:57 ran engine `d7346ff`, and the last one `50f3e7b`.

### The eight-lane audit

The comment named four tools, but the agent's model (Claude Haiku) called `plan_audit` without them, and the plan
ran every authored tool. `analyze_text` and `compute_stats` POST to the backend's `/tools/analyze-text` and
`/tools/stats`, which compute a result and change nothing, so their 1-star ratings were false: in the lab every POST to
a host outside the catalog counts as a state change. The fork's config now lists those endpoints under
`effects.ignore`, and the audit ran again with the four task tools. Since
[PR #28](https://github.com/ruizemanuel/crashtest/pull/28) the agent reads the tool list from the comment in code
(`parseRequest` in `apps/crashtest/agent/lib/github.ts`) whenever every name is a planned tool; the 18:50 re-audit
named `create_task` alone and started one lane.

### Why the fix reaches 3 stars

The fix wraps the POST in `once(opKey(ctx, { title: input.title }), …)`: a key on the session, the turn, the tool and
the title. A call that comes back with that key gets the stored result when the first attempt finished, or an
`OUTCOME_UNKNOWN` error that tells the model to check before retrying when the attempt was cut short, instead of a
second task.

- In the 15:57 re-audit the stable-id cell was clean: eve ran the step again with the same call id, the crash had
  cut the first attempt short, and the guard answered `OUTCOME_UNKNOWN` instead of posting again. The other three
  cells still showed two tasks: the call came back with a new id, and the lab reworded `title` (` (rewritten <n>)`),
  as a real model may when it issues a call again. The key changed, and the task was created twice. A duplicate
  only with a new id is 3 stars.
- In the 18:53 re-audit all four cells showed two tasks, every one with a new id. The stable-id cell came back as
  interrupted instead of replayed, so eve told the model about the call and the model issued it again; the guard
  stopped no cell in that run, and the rating is the same.

`title` is free text and the tool's only identity, so no key that the tool can build from its input survives a
reworded call. The 18:53 report says so:

> The repeated call changed `title`, an identity field, so a key built from it cannot match the first call.
> Deduplicate in the service (an idempotency key or a client-chosen ID that it honors), or key on fields the model
> keeps when it re-issues the call.

The complete fix is in the backend: an idempotency key on `POST /v1/tasks`, stored with a unique constraint so that a
repeat returns the first row, or a task ID chosen by the client. Neither may come from `ctx.callId` or from the title
alone. [vercel/eve#7398](https://github.com/vercel/eve/issues/7398) describes the duplicate, the partial fix as
evidence and these two options.

The other task tools: `update_task` held in every cell (a `PATCH` to a fixed ID; a repeat changes nothing), and
`delete_task` deleted the task once, but the replayed `DELETE` got the 404 and the tool reported a failure, so the model
heard that a task it had deleted was not deleted (4 stars; the report recommends an explicit uncertain-outcome error).
The App offers a fix only below 4 stars.

## Cost

| Lab | Runs | Sandbox Active CPU |
| --- | --- | --- |
| `ct-a169d8b942987` | Contentful audit and fix | 7.15 min |
| `ct-aec540172cf2c` | Contentful re-audit | 1.44 min |
| `ct-a5f79dfa4e036` | Python eight-lane audit | 13.92 min |
| `ct-a5f5f72c0a6c4` | Python audit and fix | 7.10 min |
| `ct-aae912b7a5a9f` | Python re-audit, four tools | 4.45 min |
| `ct-a8b20aa887b95` | Python re-audit, `create_task` | 2.18 min |

A fix runs in the lab of the audit it follows, so it has no lab of its own. Numbers from
`apps/crashtest/scripts/lab-usage.ts` on 2026-12-07.

## Open

- **After a 3-star report the summary offers `fix` again** for a tool that already has the guard.
- **The stable-id cell came back as interrupted** in the 18:53 re-audit, under `eve dev`, where the earlier runs on
  both forks replayed it. Why it did is not checked.
- **The Contentful 5 stars rest on the model keeping `fields`** when it issues the call again; the lab does not
  reword values inside an identity field.
