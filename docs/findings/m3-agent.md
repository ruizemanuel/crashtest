# M3 agent findings

Summary (2026-11-30; branch `m3-agent`; eve 1.5.0, `@vercel/sandbox` 5.0.0, `@vercel/connect` 2.9.6; the lab ran the
engine of commit `9650948` against `ruizemanuel/crashtest` at `c89a4ee`):

- **The deployed agent works end to end from GitHub.** An issue comment started an audit in a sealed Vercel Sandbox,
  the report was posted as its own comment, a `fix` comment produced a patch that held up in the lab (`refund_payment` 1 → 5 stars
  with an upstream idempotency key), and the pull request was opened by the App only after `approve`. A second
  `approve` created nothing.
- **It is cheap.** Both GitHub runs together (five turns: an audit of one tool, an audit of two tools, a fix and its
  pull request, and two short replies) cost US$0.014 in model tokens, including the Sonnet subagent. They used
  6.2 minutes of Active CPU in the two labs, plus 7.1 s in the session sandbox measured for the first run.
- **The lab stays sealed.** A request to `registry.npmjs.org` from inside the lab was blocked after sealing, and
  still blocked after the lab was stopped and resumed; the policy read back as `deny-all` both times.
- **Five things only showed up live** and are now handled: where a git-source sandbox puts the clone, the deploy
  command, the project's framework preset, the deploy root's `tsconfig`, and the GitHub App name.
- **One incident:** for about six minutes a misconfigured deploy served the local `eve dev` state directory
  publicly. It held no secret; the cause is fixed and the deployment is gone (details below).

## L1: the lab on Vercel Sandbox, no model

`scripts/lab-smoke.ts` on `examples/acme-support`, tool `add_ticket_label`:

| Step | Result |
| --- | --- |
| Create + start setup | 3.6 s |
| Setup (root `pnpm install`, engine clone at a fixed commit, its production install) | exit 0, 16.3 s |
| `crashtest plan --json` | exit 0, 18.6 s; the six acme tools |
| Lane | ★★★★★ in 6 runs, 65.5 s |
| `crashtest report` | exit 0, 18.7 s; `report.md` written |
| Stop / resume | 2.3 s / 2.2 s; policy `deny-all` before and after |
| Active CPU, whole lab | 71.4 s |

Durations include up to 15 s of polling slack. The image `vercel/sandbox/node:24` is Ubuntu 26.04 with Node
24.22.3, user `ubuntu`, home `/vercel`; it has `ps`, `git`, `curl`, `corepack` and `pnpm`, but neither `lsof` nor
`fuser`, so the engine's port cleanup treats ports as free there. The lane passed anyway. No host had to be added to
the install allow-list.

**A git source is cloned into a subdirectory.** On this image the clone lands in `/vercel/<repo>`, while commands
and relative file paths start in `/vercel`. The first smoke failed in setup (`not a git repository`), and writing
`.git/info/exclude` had created a stray `.git` in the home directory. The lab client now finds the clone once and
runs every command and file operation there.

## L2: the agent locally, real model

`eve dev`, one message: `audit ruizemanuel/crashtest examples/acme-support add_ticket_label`.

- Tool calls: `plan_audit` (45 s), `run_lane` (92 s, 5 stars in 6 runs), `aggregate_report` (15 s). Wall time
  2 min 43 s; six model calls, US$0.0018.
- The first `plan_audit` call left out the repository, and the tool answered with an error; the model retried
  correctly. The parsing rule in the coordinator skill was ambiguous outside GitHub and now names the repository
  first.
- The reply carried the report and the lab line, and neither "verified" nor "safe".

## L3 and L4: the GitHub App and the deploy

- **The App name `crashtest` is reserved** on GitHub (an account has it), so the App and bot are `eve-crashtest`.
- **The App has three permissions:** Contents, Issues and Pull requests, read and write (Metadata read is implied).
  Vercel Connect proposed eleven, including Workflows, Actions and Pages write; they were removed. It is subscribed
  to `issue_comment` and `pull_request_review_comment`, and installed on one repository.
- **Use `pnpm exec eve deploy`.** Started through `npx`, eve looks for pnpm through `npm_execpath`, finds npm, and
  stops at its install step before deploying.
- **The project needs the `eve` Framework Preset.** This Vercel project predates the agent and had the preset
  "Other", and `eve deploy` only sets presets for host frameworks such as Next.js. With "Other", Vercel published
  the directory as a static site with no build.
- **The deploy root is the app directory,** so a `tsconfig` that extends a file above it fails the build
  (`TSCONFIG_ERROR`). The app's `tsconfig.json` is self-contained.
- A working build installs with npm (there is no lockfile in the app directory), runs `eve build` in about 20 s, and
  deploys a 13.1 MB function bundle.

**Incident.** The static deploy above uploaded the app directory as it was on disk. The Vercel CLI does not read
`.gitignore`, so it included `.eve/`, the local `eve dev` state: the transcript database of the L2 session and a
queue key that only the local dev server uses. Both were publicly readable at the production URL for about six
minutes (12:51 to 12:57 UTC).

- **What leaked:** no secret. A search of the database for gateway keys, OIDC tokens, GitHub tokens and bearer
  headers found nothing. `.env.local` was not uploaded.
- **What changed:**
  - a `.vercelignore` keeps `.eve/`, `.env*`, `.vercel/`, `node_modules/`, `scripts/` and `test/` out of every
    upload;
  - the preset was set to `eve`;
  - the static deployment was deleted.

## L5: an audit from an issue

`@eve-crashtest audit examples/acme-support add_ticket_label` on a new issue:

- `eyes` reaction, then the report comment (with its `crashtest:report` marker) after 2 min 17 s, then the
  three-line reply 2 s later. The report was posted by the channel's `call.settled` handler, so that event carries
  the tool's output inline even when it includes the whole report.
- `@eve-crashtest hello` from the same person got a reply in 7 s and no second report.
- **The channel's checkout runs.** The first turn of a thread started eve's own session sandbox
  (`vercel/eve/base`, 2 vCPU) and checked the repository out into it. It used 7.1 s of Active CPU and holds nothing
  the agent uses.
- `call.settled` carries a call id, an outcome and the output, but no tool name. The handler recognizes the report,
  and later the pull request, by the shape of the output.

## L6: a fix and its pull request

On a new issue:

| Step | Wall time | Result |
| --- | --- | --- |
| `audit examples/acme-support refund_payment add_ticket_label` | 4 min 7 s | `refund_payment` ★☆☆☆☆, `add_ticket_label` ★★★★★, 16 runs |
| `fix` | 2 min 28 s | Sonnet chose the identity fields; `crashtest fix` picked `upstream-key`, ★☆☆☆☆ → ★★★★★ in 6 runs; the approval request showed that line |
| `approve` | 11 s | Branch `crashtest/fix-<auditId>`, one commit and the pull request by the App, plus one comment with its link |
| `approve` again | 7 s | A reply; no new branch, pull request or comment |

- **The pull request holds the patch only:** the tool change and the generated idempotency helper.
- **Its body** has the fix marker, the tool line and `In lab: 6 runs, eve 1.5.0, commit c89a4ee.`
- **The approver line fell back to "the requester".** `ctx.approval` was absent: eve 1.5.0 records a responder only
  under an approval `response` policy, and its default rule admits the requester's typed answer without one. Fixed
  before M4 (next section).
- **The fix reused the report's ratings** (`crashtest fix --report`). The report was made at the same commit on a
  clean clone, so the fix ran only the candidates' lanes.
- **The lab used 298.8 s of Active CPU:** 167.5 s for the audit and 131.4 s for the fix.

## Before M4: the review fixes live, and the review minors

**The review fixes held up on GitHub.** On a new issue, against the deployment at `345db81`:

| Step | Wall time | Result |
| --- | --- | --- |
| `audit examples/acme-support refund_payment add_ticket_label` | 4 min 55 s | Same ratings as L6 (`refund_payment` ★☆☆☆☆, `add_ticket_label` ★★★★★), 16 runs |
| `fix` | 2 min 27 s | The approval request listed both patch files: the tool and the generated idempotency helper |
| `approve` | about 11 s | The pull request, opened by the App with base `main`: one commit whose parent is `345db81`, and only the two patch files |

The lab used 422.8 s of Active CPU. The approver line still read "the requester" (fixed below). The pull request
was closed unmerged and the lab deleted.

**A repository that cannot be cloned** fails at `Sandbox.create` within about 1.6 s: HTTP 400 with
`{ "error": { "code": "bad_request", "message": "git clone failed", "exitCode": 128 } }`, and no sandbox is left
(probed with a repository that does not exist, which is what a private one looks like without credentials). The
agent now says a clone failed only for that answer; any other Sandbox error is reported as it is.

**The lab finds its clone from a tag.** A lab is created with the tag `clone: <repo>`, and every later step looks
up `$HOME/<repo>` from it. The lab smoke (`add_ticket_label`, engine `9650948`) passed with the tag and with
`bash --noprofile --norc`: setup 16.6 s, plan 19.1 s, lane 82.5 s, report 19.2 s, 100.2 s of Active CPU. After a stop,
`Sandbox.get` returned the tag, and the lab was still `deny-all`. Node and pnpm are on the default `PATH` of the image,
so the login shell was never needed. The engine's own report said `1 of 1 tools evaluated` for a plan of 6 tools,
the case the agent's coverage line now counts.

**Minors closed:**

- The approver: the pull request names the responder's login, or the caller's, since only the requester can answer.
- Coverage: the reply counts the evaluated tools against every planned tool (`1 of 2 planned tools evaluated`), and
  a report comment that misses planned tools carries that line under its agent rating.
- Markers count only in the bot's own comments, so a pasted marker cannot stop the report or the PR link.
- Lab trust: the clone tag, shells without profiles, and `.ct/audit.json` validated again on every read.
- Bounds: a ref cannot start with `-` or contain `..`; `open_fix_pr` takes whole star counts from 1 to 5.
- Wording: a failed lane does not stop the audit and is named in the reply; a lab error says whether the clone
  failed; the README no longer says "acknowledged".

## What M4 needs

- **Parallel lanes:** one lab per lane, which `run_lane` already allows since it takes the audit id.
- **Lab cleanup:** labs are stopped, not deleted, after an audit, so a fix can use them. Delete them after the fix
  pull request, or after a day.
- **Daily caps** on hosted audits, beyond the per-session token caps and the project's AI Gateway budget.
- **`eve eval` suites** with tool stubs for the approval path: no pull request without `approve`, and no "verified"
  or "safe" in replies.
- **`lsof` in the lab,** installed while the network is open, so the engine's port cleanup works there.
