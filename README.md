# Crashtest

Crash-test ratings for eve agents: kill -9 mid-turn, catch tools that fire twice, PR the fix. (Work in progress.)

The engine ([`packages/engine`](packages/engine), the `crashtest` CLI) rates each tool of an eve agent in a lab. The
agent ([`apps/crashtest`](apps/crashtest)) is a deployed eve agent that runs the engine from GitHub: comment
`@eve-crashtest audit <appDir>` on an issue of a repository where its App is installed, and it audits the tools in a
sealed sandbox, posts the report and, after your approval, opens the fix as a pull request. See the
[agent's README](apps/crashtest/README.md). To keep a rating from slipping, run
[Crashtest in your CI](#crashtest-in-your-ci).

Each tool's lane runs in a copy of the app of its own, so up to four lanes run side by side in one lab and give the
ratings of a serial run in less time (539 s instead of 1271 s for 21 tools). With `CRASHTEST_LANES=board`, the agent puts each lane on the team's
Vercel Board as a task: workers claim them in parallel, a lane that needs a value only a person knows asks one
question in the issue, and the report comes back to the thread when every lane is done. The
[board findings](docs/findings/m4-board.md) have the measurements.

## Crashtest in your CI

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

The engine is tested on eve 1.5.0 and 1.7.0. From eve 1.7.0 on, the lab runs the app with `eve build` and `eve start`:
since [eve PR #7010](https://github.com/vercel/eve/pull/7010), `eve dev` keeps sessions in memory and cannot resume one
after a crash. Later versions are rated by the daily canary; the [eve 1.7 findings](docs/findings/m5-eve17.md) say how.

## License

[MIT](LICENSE). The idempotency helper that a fix copies into an app (`agent/lib/crashtest-idempotency.generated.ts`)
is under MIT-0, as its first line says: the app may keep it, change it or ship it without attribution.
