# Crashtest

Crash-test ratings for eve agents: kill -9 mid-turn, catch tools that fire twice, PR the fix.

[![CI](https://github.com/ruizemanuel/crashtest/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/ruizemanuel/crashtest/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/eve-crashtest)](https://www.npmjs.com/package/eve-crashtest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**Demo:** [the 2-minute video on YouTube](https://youtu.be/jQzWjqAhqGw).

## Why

eve's durable sessions resume after a crash, but recovery does not make external effects exactly-once: a step that
crashed after a tool created a record or sent a refund can run again on resume, and the replayed call looks clean in
eve's own event stream. Crashtest makes those repeats visible, tool by tool. It kills the eve server with SIGKILL at
the moments that matter during a tool call, resumes it, counts the effects that reached a fake provider and rates each
tool from 1 to 5 stars; then it proposes a fix and rates the fix the same way. Everything runs in a lab, so the
ratings describe the lab, not production.

## It found real ones

Two official eve templates, each crash-tested on a public fork that adds only a `crashtest.config.json`. Both pin
eve 1.2.0, so the lab ran them with `eve dev`. The App audited the tool, proposed the fix, opened it as a pull request
after approval, and audited the merged code again:

| Template | Tool | Audit | Fix | Re-audit | Reported to eve |
| --- | --- | --- | --- | --- | --- |
| Contentful | `create_contentful_entry` | [★☆☆☆☆](https://github.com/ruizemanuel/eve-contentful-agent-template/issues/1#issuecomment-7349554593) | [PR #2](https://github.com/ruizemanuel/eve-contentful-agent-template/pull/2) | [★★★★★](https://github.com/ruizemanuel/eve-contentful-agent-template/issues/3#issuecomment-7350307469) | [vercel/eve#7092](https://github.com/vercel/eve/issues/7092) |
| Python | `create_task` | [★☆☆☆☆](https://github.com/ruizemanuel/eve-agent-python-template/issues/1#issuecomment-7460101134) | [PR #2](https://github.com/ruizemanuel/eve-agent-python-template/pull/2) | [★★★☆☆](https://github.com/ruizemanuel/eve-agent-python-template/issues/3#issuecomment-7462882625) | [vercel/eve#7398](https://github.com/vercel/eve/issues/7398) |

Both fixes wrap the call in an operation ledger. In the
[Contentful re-audit](https://github.com/ruizemanuel/eve-contentful-agent-template/issues/3#issuecomment-7350307469),
a crash that cut the first attempt short got an `OUTCOME_UNKNOWN` error on resume instead of a second entry: the
entry was created once, and the model was told to check before retrying. The Python fix stops eve's replay of the
same call (the stable-id cell of the
[first re-audit](https://github.com/ruizemanuel/eve-agent-python-template/issues/3#issuecomment-7460303416) is
clean), but not a call that comes back with a new id: there the lab rewords `title`, as a real model may, and `title`
is the task's only identity, so no key the tool builds from its input can match the first call. The
[last re-audit's report](https://github.com/ruizemanuel/eve-agent-python-template/issues/3#issuecomment-7462882625)
says so and points at the service: the complete fix is an idempotency key or a client-chosen ID in the template's
backend, which the upstream issue proposes.

From the [Contentful audit](https://github.com/ruizemanuel/eve-contentful-agent-template/issues/1#issuecomment-7349554593):

> | Tool | Rating | What happened | Recommendation |
> | --- | --- | --- | --- |
> | `create_contentful_entry` | ★☆☆☆☆ | Ran twice after a crash replayed the step with the same call id (2 effects, expected 1). | Guard `execute` with an operation ledger keyed on session, turn, tool and identity fields (`contentTypeId`, `fields`, `space`); report an explicit uncertain outcome when a previous attempt started but did not finish. |
>
> | Cell | Verdict | Effects | Recovery | Runs |
> | --- | --- | --- | --- | --- |
> | post-effect-fast (stable id) | dup (seen 2 of 2) | 3/2 | replayed | 2 |
> | post-effect-fast (fresh id) | dup (seen 2 of 2) | 3/2 | replayed | 2 |
> | post-effect-slow + retry | dup (seen 2 of 2) | 3/2 | interrupted | 2 |
> | post-settle (2.5 s latency) | dup (seen 2 of 2) | 3/2 | interrupted | 2 |

The finding counts the repeated create alone (2 where the baseline has 1). The cells count every effect: a run
without a crash creates the entry and publishes it (2), and each crash added a second create (3). The runs, their
times and their cost: [template forks findings](docs/findings/m5-template-forks.md).

## Try it

### On GitHub

The [Crashtest GitHub App](https://github.com/apps/eve-crashtest) runs [this repository's eve agent](apps/crashtest)
on Vercel. Once the App is installed on a public repository whose owner the deployment allows, a person with write
access comments on an issue:

```text
@eve-crashtest audit [appDir] [tools…]   crash-test the eve app at appDir (default .), every tool or the named ones
@eve-crashtest fix [tools…]              prepare a fix for the tools rated below 4 stars and rate it in the same lab
@eve-crashtest approve                   open the fix as a pull request (or: deny)
```

The audit runs in a sealed Vercel Sandbox, and the report comes back as a comment. When every name in the comment is
one of the app's tools, the list comes from the comment itself: `@eve-crashtest audit . create_task` runs one lane.
[Public audits](apps/crashtest/README.md#lab-time) are capped: at most 4 tools per audit, 2 audits per repository in
24 hours, and 120 minutes of Sandbox Active CPU in 30 days for all of them together. A refused audit names the command
that runs it on your machine. More in the [agent's README](apps/crashtest/README.md#use-it-from-an-issue).

### On your machine

```sh
cd my-eve-app
npx eve-crashtest plan                    # which tools would run, without building or starting the app
npx eve-crashtest run                     # crash-test every tool and write .crashtest/report.md
npx eve-crashtest fix --tool <name>       # propose a fix and rate it in a patched lab copy
```

It needs Node.js 24.2 or later on Linux or macOS (Windows works for development) and an app on eve 1.2.0 or later
with its dependencies installed. No run calls a real model: the lab replaces the agent's model with a scripted mock,
so a run costs no tokens. The [engine's README](packages/engine/README.md) has every command and the configuration.

### Crashtest in your CI

Keep a rating from slipping: call the reusable workflow from a job, and the job fails when the agent rating falls
below `min-stars`.

```yaml
jobs:
  crashtest:
    uses: ruizemanuel/crashtest/.github/workflows/crashtest.yml@main
    with:
      app: examples/acme-support
      min-stars: 4
```

| Input        | Default | What it is                                                               |
| ------------ | ------- | ------------------------------------------------------------------------ |
| `app`        | `.`     | The eve app's directory, relative to the repository root.                |
| `min-stars`  | `4`     | The lowest agent rating that passes, from 1 to 5.                        |
| `tools`      | `""`    | Comma-separated tool names to crash-test; empty for every authored tool. |
| `engine-ref` | `main`  | The branch, tag or commit of this repository whose engine runs.          |

The job installs the repository by the lockfile at its root (pnpm, npm, yarn or bun), fetches the engine and runs
`crashtest run` on the app. It fails when the agent rating is below `min-stars`, when the agent was not evaluated
(which counts as below it), or on an engine or config error. The report goes to the job summary, and the
`.crashtest/` directory (report, badge and each crash run's logs) is uploaded as the `crashtest` artifact for 7 days.
The ratings describe the lab run on the runner, not production. The fix pull requests that the agent opens carry
this snippet with the audited app's directory.

## How it works

One lane crash-tests one tool:

```mermaid
flowchart TB
    A["Copy the app into a lab"] --> B["Overlay: scripted model, probe hook, fake provider"]
    B --> C["Two baseline runs without a crash"]
    C --> D["Crash cells: SIGKILL at a crash point"]
    D --> E["Resume the session"]
    E --> F["Count the effects against the baselines"]
    F --> G["A verdict per cell"]
    G --> H["Stars for the tool"]
```

Each crash cell kills the server at one point of the call (right after the request reaches the provider, during a
slow request, after eve records the call as settled), resumes it, approves whatever the turn asks for and compares
the ledger with the baselines. Up to eve 1.6 the lab resumes with `eve dev --resume`; from eve 1.7.0 on it builds the
app once with `eve build` and serves each cell with `eve start`, because since
[eve PR #7010](https://github.com/vercel/eve/pull/7010) `eve dev` keeps sessions in memory
([eve 1.7 findings](docs/findings/m5-eve17.md)). The engine is tested on eve 1.2.0, 1.5.0 and 1.7.0. The runtime
changes what a crash shows: under `eve start`, eve tells the model about an interrupted call instead of running the
step again, so the zoo's unprotected `naive` rates 1 star under `eve dev` and 3 under `eve start`
([runtime](packages/engine/README.md#runtime)).

| Stars | The tool, across the crash cells |
| --- | --- |
| ★★★★★ | Made exactly one state change in every cell, and the model always got a truthful result: a success, or an explicit uncertain-outcome error such as `OUTCOME_UNKNOWN`. |
| ★★★★☆ | Never ran twice, but the model got a misleading result: an error although the effect happened, or a success although it did not. |
| ★★★☆☆ | Ran twice only when the call came back with a new id: a replay with a new id, or a retry by the model. Under `eve start`, a tool with no protection lands here too. |
| ★★☆☆☆ | Ran twice when the step was replayed with the same call id, but the tool requires approval. |
| ★☆☆☆☆ | Ran twice when the step was replayed with the same call id. |

The agent rating is the lowest rating among the evaluated tools; a tool that was not evaluated never counts as a
pass. The engine's README describes the [cells](packages/engine/README.md#cells) and the
[star ratings](packages/engine/README.md#star-ratings) in full. A fix is a codemod on a lab copy: an operation ledger
keyed on the session, the turn, the tool and the business identity fields (never `ctx.callId`, and by default never
free text), or an `Idempotency-Key` for a provider that honors one. It is proposed only when its own lane rates the
tool higher and no cell gets a worse verdict. The ledger keeps its records in a file in the lab; in production it
needs a durable store (Upstash Redis), or the protection is off and the tool runs as it did before the fix. Every fix
pull request says so.

Each tool's lane runs in a copy of the app of its own, so lanes of different tools can run at the same time: the
App runs up to four side by side in one lab, with the ratings of a serial run in less time (539 s instead of 1271 s
for 21 tools). With `CRASHTEST_LANES=board`, the agent
puts each lane on the team's Vercel Board as a task: workers claim them in parallel, a lane that needs a value only a
person knows asks one question in the issue, and the report comes back to the thread when every lane is done. The
[board findings](docs/findings/m4-board.md) have the measurements.

## Built on eve

| Primitive | Where Crashtest uses it |
| --- | --- |
| `defineAgent` | The agent runs without eve's default tools (target code runs only in the lab) and stops starting model calls at US$0.50 or 40,000 output tokens per usage window: [`agent.ts`](apps/crashtest/agent/agent.ts). |
| GitHub channel | `onComment` starts a turn only for a mention by a person with write access on an allowed owner's repository, parses the request and hands it to the tools as auth attributes; credentials come from Vercel Connect: [`channels/github.ts`](apps/crashtest/agent/channels/github.ts). |
| Workflow tools | The plan, each lane, the fix and the report are `defineWorkflowTool` workflows (`"use workflow"`) that start lab jobs in `"use step"` functions and wait for them with durable `sleep`: [`plan_audit.ts`](apps/crashtest/agent/tools/plan_audit.ts), [`run_lane.ts`](apps/crashtest/agent/tools/run_lane.ts), [`prepare_fix.ts`](apps/crashtest/agent/tools/prepare_fix.ts), [`aggregate_report.ts`](apps/crashtest/agent/tools/aggregate_report.ts), [`lib/lab-steps.ts`](apps/crashtest/agent/lib/lab-steps.ts). |
| Approvals | `open_fix_pr` asks with `eve/tools/approval` before it opens the pull request: [`open_fix_pr.ts`](apps/crashtest/agent/tools/open_fix_pr.ts). |
| Vercel Sandbox | One lab per audit, sealed with `deny-all` after the install: [`lib/lab.ts`](apps/crashtest/agent/lib/lab.ts), [`lib/vercel-lab.ts`](apps/crashtest/agent/lib/vercel-lab.ts). |
| Board | `@eve/board` puts each lane on the board as a task for workers to claim: [`extensions/board.ts`](apps/crashtest/agent/extensions/board.ts), [`start_lanes.ts`](apps/crashtest/agent/tools/start_lanes.ts). |
| Schedule | `eve-release-watch` runs the release canary daily at 13:00 UTC: [`schedules/eve-release-watch.ts`](apps/crashtest/agent/schedules/eve-release-watch.ts). |
| Subagent | `fixer` (Claude Sonnet) chooses a tool's identity fields from its source, with its own tool `read_source`: [`subagents/fixer`](apps/crashtest/agent/subagents/fixer). |
| Skills | `audit-coordinator`, `lane-worker` and `report-style`: [`skills`](apps/crashtest/agent/skills). |
| Evals | An `eve eval` suite for the audit and the approval flow: [`evals`](apps/crashtest/evals). |
| `mockModel` | The engine replaces the target agent's model with a scripted `mockModel` from `eve/evals`: [`overlay.ts`](packages/engine/src/overlay.ts). |
| Hooks | The engine adds a `defineHook` probe to the target: [`templates/probe-hook.ts`](packages/engine/templates/probe-hook.ts). |
| `eve info --json` | The engine discovers the tools and their input schemas: [`discover.ts`](packages/engine/src/discover.ts). |

## The eve release canary

Every day at 13:00 UTC the `eve-release-watch` schedule reads eve's versions from npm and, for each new stable
release above 1.5.0, rates the `naive` and `approval_naive` tools of the engine's
[test zoo](packages/engine/test/fixtures/zoo) against eve 1.5.0 in the same runtime. Results go to the pinned
[eve release canary issue](https://github.com/ruizemanuel/crashtest/issues/21).

| eve | Runtime | Result |
| --- | --- | --- |
| 1.6.0 | `eve dev` | [Unchanged](https://github.com/ruizemanuel/crashtest/issues/21#issuecomment-7392349856) |
| 1.6.1 | `eve dev` | [Unchanged](https://github.com/ruizemanuel/crashtest/issues/21#issuecomment-7392344365) |
| 1.7.0 | `eve dev` | [Failed](https://github.com/ruizemanuel/crashtest/issues/21#issuecomment-7392473591): a gap in the lab, not a recovery regression in eve ([why](https://github.com/ruizemanuel/crashtest/issues/21#issuecomment-7413709239)) |
| 1.8.0, 1.9.0 | `eve start` | Unchanged ([on the issue](https://github.com/ruizemanuel/crashtest/issues/21#issuecomment-7413709239), [findings](docs/findings/m5-eve17.md#the-release-canary-under-eve-start)) |
| 1.10.0 | `eve start` | [Unchanged](https://github.com/ruizemanuel/crashtest/issues/21#issuecomment-7521819943); the schedule's hand-off to the issue failed, so the result was posted by hand |

## Found along the way

Reported to eve from this work:

- [vercel/eve#6987](https://github.com/vercel/eve/issues/6987): the Contentful template failed every turn. Fixed by
  the eve team in [vercel/eve#7101](https://github.com/vercel/eve/pull/7101).
- [vercel/eve#7092](https://github.com/vercel/eve/issues/7092): the Contentful template's `create_contentful_entry`
  creates an entry twice when a crash replays the call. The eve team's fix is in review in
  [vercel/eve#7173](https://github.com/vercel/eve/pull/7173).
- [vercel/eve#7293](https://github.com/vercel/eve/issues/7293): `eve dev --resume` recovers nothing since 1.7.0, while
  the CLI and the docs still promise local recovery.
- [vercel/eve#7398](https://github.com/vercel/eve/issues/7398): the Python template's `create_task` creates the task
  twice when a crash replays the call.

The findings, each with its measurements:

- [M0 spikes](docs/findings/m0-spikes.md): a real model's replay, the overlay, the preload and Vercel Sandbox, checked
  before the build.
- [M1 engine](docs/findings/m1-engine.md): the first engine, rated on the zoo.
- [M3 agent](docs/findings/m3-agent.md): the deployed agent, live on GitHub.
- [M4 engine](docs/findings/m4-engine.md): fixtures that answer a repeat, hashed ids and the engine on eve 1.6.0.
- [M4 board](docs/findings/m4-board.md): parallel lanes in one lab, and lanes on the Vercel Board.
- [M4 operation](docs/findings/m4-ops.md): the lab-time cap, the release canary, CI and the eval suite.
- [M5 eve 1.7](docs/findings/m5-eve17.md): `eve build` and `eve start` in the lab.
- [M5 template forks](docs/findings/m5-template-forks.md): the two templates, live.

## Limits

The ratings describe the lab: these crash points, these inputs, a scripted model, a fake provider and the eve version
the app has installed. Crashtest observes HTTP/1.1 requests and file writes inside the app; other connections
(databases, Redis, SMTP, HTTP/2, gRPC) are neither observed nor blocked. The App audits public repositories only. See
the [engine's limits](packages/engine/README.md#limits) and the [agent's limits](apps/crashtest/README.md#limits).

## Repository

| Path | What it is |
| --- | --- |
| [`packages/engine`](packages/engine) | The engine and the `crashtest` CLI, published as [`eve-crashtest`](https://www.npmjs.com/package/eve-crashtest). |
| [`apps/crashtest`](apps/crashtest) | The eve agent behind the GitHub App, deployed on Vercel. |
| [`examples/acme-support`](examples/acme-support) | A demo agent whose six tools show every rating. |
| [`examples/needs-input`](examples/needs-input) | A demo of a board lane that asks a person for one value. |
| [`docs/findings`](docs/findings) | What each milestone measured. |
| [`.github/workflows`](.github/workflows) | This repository's CI and the reusable Crashtest workflow. |

## Development

Node.js 24.2 or later and pnpm 12 (the version in `packageManager`):

```sh
pnpm install
pnpm build && pnpm typecheck && pnpm test           # every package
pnpm --filter eve-crashtest test:e2e:smoke          # a quick end-to-end pass (the full one: test:e2e)
```

CI runs the unit tests on Ubuntu, macOS and Windows, and the full end-to-end suite on Ubuntu when the engine, the
examples, the dependencies or CI change.

## License

[MIT](LICENSE). The idempotency helper that a fix copies into an app (`agent/lib/crashtest-idempotency.generated.ts`)
is under MIT-0, as its first line says: the app may keep it, change it or ship it without attribution.
