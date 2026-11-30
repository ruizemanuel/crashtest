# Crashtest

Crash-test ratings for eve agents: kill -9 mid-turn, catch tools that fire twice, PR the fix. (Work in progress.)

The engine ([`packages/engine`](packages/engine), the `crashtest` CLI) rates each tool of an eve agent in a lab. The
agent ([`apps/crashtest`](apps/crashtest)) is a deployed eve agent that runs the engine from GitHub: comment
`@eve-crashtest audit <appDir>` on an issue of a repository where its App is installed, and it audits the tools in a
sealed sandbox, posts the report and, after your approval, opens the fix as a pull request. See the
[agent's README](apps/crashtest/README.md).
