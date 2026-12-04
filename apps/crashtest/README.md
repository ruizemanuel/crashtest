# Crashtest agent

The deployed side of Crashtest: an [eve](https://www.npmjs.com/package/eve) agent that crash-tests the tools of other
eve agents from a GitHub issue. A person with write access comments on an issue of a repository where the Crashtest
GitHub App is installed; the agent audits the named tools in a sealed lab, posts the report as a comment and, on
request, prepares a fix that it opens as a pull request only after that person approves it.

The ratings come from the engine in [`packages/engine`](../../packages/engine): each tool's lane kills the agent with
`kill -9` mid-turn, resumes it and counts the external effects that fire twice. The agent drives that engine; it
never rates anything itself.

## Use it from an issue

Mention the bot (the App's slug, `eve-crashtest` for this deployment) in a new issue comment:

| Comment | What happens |
| --- | --- |
| `@eve-crashtest audit [appDir] [tools…]` | Audits the eve app at `appDir` (default `.`) on this repository's default branch: every tool the engine finds, or only the named ones (at most 8; at most 4 in a [public audit](#lab-time)). The report is posted as its own comment, followed by a short summary. |
| `@eve-crashtest fix [tools…]` | After an audit: prepares a fix for the tools rated below 4 stars (at most 3) and asks to open a pull request. |
| `@eve-crashtest approve` / `deny` | Answers the pull-request request. Only the person who asked for the fix can answer it. |
| `@eve-crashtest answer <tool> <text>` / `skip <tool>` | Board lanes only: answers the question a lane asked in the thread (see [Board lanes](#board-lanes)), or leaves that lane not evaluated. |

Results describe the lab run only: the agent states them as `In lab: <runs> runs, eve <version>, commit <sha>`,
and replies in the language of the comment. Its rating line counts the evaluated tools against every tool the plan
found (`Agent rating: 1/5 (1 of 2 planned tools evaluated)`), so a lane that failed, or a tool left out of the
request, is visible in the summary; the report comment then carries the same coverage under its agent rating. A
failed lane does not stop the audit; the summary names it.

An audit of two tools takes about four minutes; a fix of one tool about two and a half. Comments sent while a turn is
running wait for it instead of interrupting it.

## Who can start a turn

A comment starts a turn only when all of these hold:

- it is a new comment that mentions the bot (edited comments, bots and the App's own comments are ignored);
- a person (a GitHub user, not a bot or an organization) wrote it;
- the repository owner is listed in `CRASHTEST_ALLOWED_OWNERS` (an empty list allows nobody; `*` allows any owner,
  which makes the App public);
- that person has `write`, `maintain` or `admin` permission on the repository.

Any other comment is ignored.

## The lab

Target code never runs in the agent's runtime or in eve's session sandbox, whose network carries the GitHub App's
credentials. Each audit gets its own [Vercel Sandbox](https://vercel.com/docs/vercel-sandbox), named `ct-<auditId>`:

1. It clones the public repository over HTTPS with no credentials, and no secret or environment variable is passed
   into it. A repository it cannot clone (private or missing) is reported as such.
2. While it installs the repository's dependencies (by its root lockfile: pnpm, npm, yarn or bun) and the engine
   (a fixed commit of this repository), its network allows only `registry.npmjs.org`, `github.com`,
   `codeload.github.com` and `objects.githubusercontent.com`.
3. It is sealed with a `deny-all` network policy before every `crashtest` command, including after it was stopped
   and resumed.
4. The workflow tools start each job in the background and poll its exit file with durable sleeps, so no function
   waits on a lane. Inside the lab a job starts at most once. Setup, plan, report and fix hold the lab's lock alone;
   lanes share it and each takes one of `CRASHTEST_LANE_SLOTS` slots, so lanes of different tools run side by side,
   each in a copy of the app of its own, and never beside a setup, report or fix. A job that a lab restart killed is
   reported as failed instead of waited on.
5. After the report, and after any failure, the lab is stopped, keeping its files for a fix; a fix runs
   `crashtest fix --apply` in the same lab and re-runs the lanes on the patched copy.
6. The agent does not find its way around the lab through files there: the clone's directory comes from a sandbox
   tag the agent sets at creation, commands run through `bash --noprofile --norc`, and the audit spec saved in the
   lab is validated again every time it is read. This keeps stray files and shell profiles from redirecting it; it
   is no defence against hostile target code, which can do anything inside the lab. The boundary is the lab itself:
   it is sealed and holds no credentials, its results are only reported, and its patch reaches the repository only
   as a pull request that a person approved.

The fix's identity fields (the input fields that identify one business operation) come from the repository's
`crashtest.config.json` when it declares them for the tool; the agent then does not ask the `fixer`. For the other
tools they are chosen by the `fixer` subagent, which reads the tool sources from the lab through a read-only tool and
has no shell.

The pull request commits only the files the engine's patches for the requested tools wrote, and the helper they
import; a tool file that an earlier fix request patched stays out. The edited tool file is formatted with the
repository's own formatter when the original already is, so the pull request carries no formatting of code the fix did
not touch. The approval request lists the files and shows, for each tool, the first 80 lines of its diff, its
identity fields and where they came from, and then the engine's notes; the agent checks that all of it is the lab's
own before it opens anything. The pull request is created by the GitHub channel through the REST API, with the App's
installation token, only when the audited commit is on the default branch, and once per audit: the branch is
`crashtest/fix-<auditId>`, and the report comment, the pull request and its link comment carry markers that are
looked for, in the bot's own comments only, before anything is written again.

## Board lanes

By default the coordinator runs the lanes itself, one `run_lane` call after another. With `CRASHTEST_LANES=board`,
an audit asked for in a GitHub thread fans its lanes out on the team's Vercel Board instead, through
[`@eve/board`](https://www.npmjs.com/package/@eve/board) as the `crashtest` profile; the code decides the mode, never
the model.

1. `plan_audit` returns `lanes: "board"`, and `start_lanes` writes one task per planned tool to the channel
   `crashtest/lanes/<auditId>`, plus a report task that needs every lane task. The write is idempotent per audit; a
   plan longer than one board write holds (six lanes and the report) goes in parts.
2. A board watch wakes one worker session per task. Each worker runs its tool's lane (`run_lane`) and completes the
   task with the result; the lanes run side by side in the audit's lab.
3. When every lane task is done, the board releases the report task; its worker hands off to the GitHub thread, where
   the coordinator builds the report and replies as usual.

Task briefs end in a fenced `ct` block that the tools parse field by field. The worker tools (`lane_context`,
`retry_lane`, `notify_question`, `hand_off_report`) answer only the board session of the task they act on, never a
GitHub thread; the board tools a thread uses (`start_lanes`, `relay_question`, `answer_lane`) check that the audit's
repository is the thread's; and a report asked for in a thread before every lane is done is refused, so the lab keeps
running for the lanes. GitHub sessions get none of the board's read or write tools: only the task tools (offered
while a session holds a task) and the watch tools, which only the GitHub logins in `CRASHTEST_BOARD_ADMINS` may use. An admin creates the watch once, from any thread:

```
@eve-crashtest create a board watch on channel `crashtest/lanes/` that claims tasks from `crashtest/lanes/`, with the instructions: "You hold a Crashtest task. Load the lane-worker skill and follow it."
```

The bot asks to approve the watch in the thread. `@eve-crashtest remove the board watch <id>` removes it the same way.
The project needs no board grant beyond the team's default for projects (`read`, `post`, `react`, `label`, `sync`).

**A lane that needs a person.** When a lane's baseline fails (the tool cannot run once without a crash, say because it
needs a value its code does not reveal), the worker reads the tool's file and the repository's config and retries the
lane once with a config of its own. A retry may change `scenarios`, `env`, `fixtures` and `auth`, never the keys that
change a rating. If the baseline still fails, the worker blocks its task with one question, which is posted in the
thread with mentions, issue references, links and markers removed. `@eve-crashtest answer <tool> <text>` passes the
answer to the lane, which runs once more with it; `@eve-crashtest skip <tool>` leaves the lane not evaluated. A lane
gets at most two retries and asks one question at most: a task a person answered is never blocked again. [`examples/needs-input`](../../examples/needs-input) is such a tool.

## Environment

| Variable | Meaning |
| --- | --- |
| `CRASHTEST_ALLOWED_OWNERS` | Comma-separated repository owners whose repositories may be audited. Empty or unset allows nobody; `*` allows any owner. |
| `CRASHTEST_UNCAPPED_OWNERS` | Comma-separated owners without the [lab-time cap](#lab-time): never measured, up to 8 tools, and their labs never spend the public budget. Empty or unset: every owner has the cap. |
| `CRASHTEST_PUBLIC_CPU_MIN` | Minutes of Sandbox Active CPU that public audits may use in 30 days. Default 120. |
| `CRASHTEST_TOTAL_CPU_MIN` | Minutes of Sandbox Active CPU that every lab of the project may use in 30 days, the canary's included. Default 240. |
| `CRASHTEST_REPO_AUDITS_PER_DAY` | Public audits a repository gets in 24 hours. Default 2. |
| `CRASHTEST_PUBLIC_MAX_TOOLS` | Tools a public audit runs. Default 4. |
| `CRASHTEST_CANARY_ISSUE` | `owner/repo#<n>`: the issue where the [release canary](#release-canary) comments its results. Unset: the results stay on the board. |
| `CRASHTEST_ENGINE_REF` | The full commit SHA of this repository whose engine the lab clones. Falls back to `VERCEL_GIT_COMMIT_SHA`; the commit must be pushed. |
| `CRASHTEST_LANES` | `board` fans the lanes of a GitHub audit out on the Vercel Board. Anything else, or unset, runs them one after another. |
| `CRASHTEST_BOARD_ADMINS` | Comma-separated GitHub logins that may create, list and remove board watches. Empty or unset allows nobody. |
| `CRASHTEST_LANE_SLOTS` | How many lanes run at the same time in one lab, 1 to 4. Default 4. |
| `CRASHTEST_RUNTIME` | `dev` or `start`: forces the eve runtime of every lab and canary lane (the engine's override). Unset: `eve start` from eve 1.7.0, `eve dev` below it. |

The models go through Vercel AI Gateway with the deployment's OIDC token; the lab sandboxes use the same token.

## Set it up

1. Link this directory to a Vercel project and pull its environment: `vercel link`, then `vercel env pull .env.local`
   (`eve link` does the same once the agent exists).
2. Add the GitHub channel: `eve add channel/github`, with the events `issue_comment` and
   `pull_request_review_comment`. Vercel Connect creates the GitHub App; its slug becomes `botName` in
   `agent/channels/github.ts`.
3. Give the App only what it needs: Contents, Issues and Pull requests read and write (Metadata read comes with
   every App).
4. Set the project's Framework Preset to `eve`, then set `CRASHTEST_ALLOWED_OWNERS` and `CRASHTEST_ENGINE_REF` for
   production and an AI Gateway budget for the project.
5. Deploy from this directory with `pnpm exec eve deploy`. Through `npx`, `eve deploy` looks for pnpm in the wrong
   place and stops at its install step. `.vercelignore` keeps local state (`.eve/`, `.env*`) out of the upload.
6. Install the App on the repositories to audit, and only those.

Local runs use `eve dev`; outside GitHub the request names the repository: `audit <owner/repo> [appDir] [tools…]`.
`scripts/lab-smoke.ts` exercises a lab end to end without a model.

`pnpm eval` runs the eval suite in `evals/` against a local `eve dev` with the real model and stubbed tools: the
audit order, the not-evaluated reply, both answers to the pull-request approval, and an `approve` with nothing to
approve. One run costs about US$0.01. Only the local-development caller may stub tools, so a deployment refuses
stubs.

## Release canary

The `eve-release-watch` schedule runs every day at 13:00 UTC. It reads eve's published versions from npm. For each
stable version above 1.5.0 without a release thread (at most 3 a day), it opens a thread `eve <v> published` in the
board channel `crashtest/releases`. In that thread the agent rates the zoo's `naive` and `approval_naive` on that eve
in a lab named after the release (`cn-eve-1-7-0` for eve 1.7.0) and replies once with the result against eve 1.5.0 in
the same runtime (`eve dev`, or `eve start` from eve 1.7.0 on; the reply names both):
unchanged, changed (with each cell that moved) or failed. With `CRASHTEST_CANARY_ISSUE` set, the result is also posted as a comment on that issue. Only the
schedule's own sessions run a canary; a person cannot ask for one.

Run it by hand on the deployment with `vercel schedules invoke eve.eve-release-watch`; a second run opens nothing for
the versions it already has. A canary lab counts toward `CRASHTEST_TOTAL_CPU_MIN`. In Docker, one version took about
two minutes of process CPU under `eve dev` and about one under `eve start` (setup and two lanes); the Active CPU on Vercel is in the
[ops findings](../../docs/findings/m4-ops.md).

## Caps

- The root agent (`anthropic/claude-haiku-5.5`) stops a session at US$0.50 or 40,000 output tokens per window, and
  the `fixer` (`anthropic/claude-sonnet-5.5`) at US$0.50.
- At most 8 tools per audit and 3 per fix request.
- The lab-time cap below, for every owner not in `CRASHTEST_UNCAPPED_OWNERS`.
- A lab sandbox has 4 vCPUs and a 45-minute session.
- At most `CRASHTEST_LANE_SLOTS` lanes (1 to 4, default 4) run at the same time in one lab; setup, plan, report and fix
  run alone.

## Lab time

Labs run on the project's Sandbox Active CPU, which the Hobby plan caps at 5 hours a month. Before an audit creates
its lab, the agent sums the active CPU of the labs created in the last 30 days and refuses the audit when:

- it names more than `CRASHTEST_PUBLIC_MAX_TOOLS` tools (an unnamed plan is trimmed to that many, and the summary
  names the rest);
- every lab together reached `CRASHTEST_TOTAL_CPU_MIN`;
- public audits reached `CRASHTEST_PUBLIC_CPU_MIN`;
- the repository already had `CRASHTEST_REPO_AUDITS_PER_DAY` audits in the last 24 hours.

Labs are tagged with their owner and repository. The public budget counts only labs of owners with the cap. An
uncapped owner is never measured and does not spend the public budget, only the total. When the agent cannot read
the usage, it refuses public audits. A refusal names the limit and the command that runs the same audit locally,
`npx eve-crashtest run --app <dir>`.

## Limits

- Public repositories only: the lab clones without credentials.
- One lab per audit. A lane that fails leaves the lab running for the other lanes; the lab stops after the report, or
  at its timeout.
- One audit per comment; a new audit in the same thread starts a new lab.
- The fix pull request holds the patch only (not the report, the badge or a CI workflow). Its body ends with the job
  that runs [Crashtest in CI](../../README.md#crashtest-in-your-ci) on the audited app.
- Labs are stopped, not deleted, after an audit, so their files stay for a fix; nothing deletes them yet.
