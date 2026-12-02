# Crashtest

Crash-test ratings for eve agents: kill -9 mid-turn, catch tools that fire twice, PR the fix. (Work in progress.)

The engine ([`packages/engine`](packages/engine), the `crashtest` CLI) rates each tool of an eve agent in a lab. The
agent ([`apps/crashtest`](apps/crashtest)) is a deployed eve agent that runs the engine from GitHub: comment
`@eve-crashtest audit <appDir>` on an issue of a repository where its App is installed, and it audits the tools in a
sealed sandbox, posts the report and, after your approval, opens the fix as a pull request. See the
[agent's README](apps/crashtest/README.md).

Each tool's lane runs in a copy of the app of its own, so up to four lanes run side by side in one lab and give the
ratings of a serial run in less time (539 s instead of 1271 s for 21 tools). With `CRASHTEST_LANES=board`, the agent puts each lane on the team's
Vercel Board as a task: workers claim them in parallel, a lane that needs a value only a person knows asks one
question in the issue, and the report comes back to the thread when every lane is done. The
[board findings](docs/findings/m4-board.md) have the measurements.
