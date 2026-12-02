# M4 engine findings

Summary (2026-11-30; branch `m4-engine-batch`; eve 1.5.0 in the zoo):

- **A fixture no longer makes a duplicate.** Before this batch, a write that a fixture answered always counted as a
  state change. Without a fixture, a PUT, PATCH or DELETE repeated with the same body is a benign repeat. So an app
  that needed fixtures for its updates and deletes saw duplicates that the same tool without fixtures did not show.
  Now a fixture sets only the answer, and the fake provider counts the write as it counts any write to a host outside
  its catalog. That includes `Idempotency-Key`: a fix that adds a key toward a host with a fixture now shows as one
  effect in the lab.
- **Fixtures can repeat the request and answer a repeat differently.** Some clients choose the id of what they
  create, send it in the path, and check that the answer names it. A static fixture cannot answer them, so such a tool
  was not evaluated. Template tokens (`{{path.N}}`, `{{body}}`, `{{body.<field>}}`) echo the request. A `repeat`
  answer gives a repeated PUT, PATCH or DELETE the answer the real service gives (a version conflict, a 404 for an
  object already deleted). That keeps the lab from rating a tool higher than its real behavior when the service
  refuses the repeat.
- **Ids that embed a hash are ids.** A path segment such as `<prefix>-<sha256>-<suffix>` or one holding a UUID now
  normalizes as `:id`. An id derived from the session or the call differs in each baseline, so before this the two
  baselines wrote to two endpoints and the tool came out "baselines differ". The baselines now also learn the varying
  fields of such writes, so a replay that overwrites its own object with a new timestamp is a benign repeat.
- **`eve info` gets the config's `env`.** An app whose channel or module needs a variable at load time (a connector
  name) stopped discovery before any lane ran, although the cells would have had the variable.
- **A cold start no longer makes a tool not evaluated.** Creating the session waits 30 s instead of 10 s. A baseline
  whose dev server did not take the session runs once more. A first container start had turned a 5-star tool into
  "not evaluated".

## The zoo

Two tools pin the new behavior end to end. These are in-lab results from the e2e tests on Windows, eve 1.5.0.

| Tool | Config | Rating | Cells |
| --- | --- | --- | --- |
| `callid_put`: `PUT /v1/notes/note-<sha256(session, callId)>` with an `updatedAt`; checks that the answer names its note | none | not evaluated (baseline failed: the generic answer names no note) | — |
| `callid_put` | a fixture that echoes `{{path.-1}}` | ★★★☆☆ | stable id: clean (the replay overwrote its note, `updatedAt` masked); fresh id: dup; retry: dup; post-settle: dup (the call was abandoned and the model called again with a new id) |
| `delete_repeat`: `DELETE /v1/tasks/<id>`, throws on an error status | a fixture with `repeat: { status: 404 }` | ★★★★☆ | phantom failure in all four cells: one delete happened, and the model got `delete failed: 404` |
| `delete_repeat` | the same fixture without `repeat` | ★★★★★ | clean in all four cells, each with one benign repeat |

The `callid_put` rows reproduce, on the zoo, the pattern the eve docs suggest for idempotency (a key derived from
`ctx.callId`). A replay with the same call id overwrites its own note; a call issued again with a new id writes a
second record. That is the 3-star line of the rating.

## Carried over from the pre-M4 batch

- **The engine on eve 1.6.0.** A copy of `examples/acme-support` with `eve@1.6.0` (`ai` resolved to 7.0.185),
  outside the workspace, ran `crashtest run` on Windows with the engine unchanged since `9650948`. It took 45 cells in
  13 min 13 s, with no errors. The ratings were identical to the eve 1.5.0 contract:
  - `refund_payment` 1 (dup ×4);
  - `post_slack_update` 2 (dup, dup, clean, clean);
  - `send_email` 3 (clean, dup ×3);
  - `upload_receipt` 4 (phantom failure ×4, "412");
  - `add_ticket_label` 5;
  - `lookup_order` not evaluated (no effect).

  `replay: "never"` is still not available: 1.6.0's types have no `replay?:`. eve 1.6.0's durability and
  human-in-the-loop docs are unchanged from 1.5.0.
- **The deployed agent after the pre-M4 batch** (production at `db37fda`), on a new issue:
  - An audit of `refund_payment` and `add_ticket_label` took 3 min 53 s. The report comment carried
    `**Coverage:** 2 of 6 planned tools evaluated; a planned tool without a lane is not in this report.` under its
    agent rating, and the reply said `Agent rating: 1/5 (2 of 6 planned tools evaluated).`
  - `fix` took 2 min 24 s, and the approval request listed both patch files.
  - `approve` opened the pull request in about 11 s: base `main`, one commit on `db37fda`, only the two patch files,
    and the line `Approved in the thread by ruizemanuel.` So `ctx.session.auth.current` carries the login during an
    approved call.
  - The lab had the tag `{"clone":"crashtest"}` and used 315.8 s of Active CPU. The pull request was closed, and its
    branch, the issue and the lab were deleted.
- **CI on macOS.** In one run, no hosted macOS runner picked up the job ("The job was not acquired by Runner"), so it
  was cancelled at 15 min and the e2e job was skipped. Re-running only the failed jobs (`gh run rerun <id> --failed`)
  passed.

## `fix` for wrapped tools and strict repos (2026-12-02)

What changed in `crashtest fix`, and why:

- **A wrapped `execute`.** Many tools set `execute` to the result of a higher-order call, such as
  `withAuth(async (input, ctx) => …)`, so the tool runs inside some scope. The codemods only knew a method, an arrow
  function or a function expression, and refused such a tool. They now change the function the wrapper receives: the
  one arrow function or function expression among the call's arguments, following nested calls. A wrapper with no
  such function, or with more than one, is refused with a reason. What the wrapper does before it calls the function
  stays outside the guard; the lane measures the result.
- **Patches that pass a strict linter.** The fields of the op-key object are written in sorted order (the key does
  not change: `opKey` already canonicalizes it). An arrow function becomes `(input, ctx) => once(…, async () => …)`,
  without an `async` of its own; methods keep `return once(…);`.
- **The helper is a generated file.** It is now `agent/lib/crashtest-idempotency.generated.ts`, a name that linters
  and formatters commonly skip, and its exports are tagged `@public` for unused-export checkers. An app that already
  has the helper under its earlier name keeps importing that one.
- **The repo's own formatter.** After the codemod and before the type check and the lane, the edited tool file is
  formatted with the formatter the app declares at its root (oxfmt, then biome, then prettier), on stdin with its
  app-relative path. It runs only when the formatter is installed and the original file is already formatted with
  it, so a patch never carries formatting changes that are not the fix's. A formatter that is missing, fails, takes
  more than 30 s or returns text that does not parse leaves the file unformatted, and `fix` prints a `Format:` line
  that says why.
- **Records that stay out of git.** The file store writes a `.gitignore` with `*` into `.crashtest-idempotency/`
  when it creates it. Before, an app that merged a fix and ran `eve dev` locally had an untracked directory, which
  also made `fix --report` treat the app as changed.
- **No durable store, no failure.** Without the Upstash variables, and where the file store cannot be written
  (`EROFS`, `EACCES`, `EPERM`, as on a read-only deployment), the guard used to fail every call. Now the tool runs as
  it did before the fix and a warning is logged once per process. A configured Redis that fails still fails the call.
- **Where the identity came from.** Each rating in `report.json` carries `identitySource` (`config` or `default`),
  and `<tool>.json` carries it too (`flag`, `config` or `default`), so a caller can tell a declared identity from a
  guessed one.

The zoo pins the wrapped case. In-lab results from the e2e tests on Windows, eve 1.5.0:

| Tool | Rating | Notes |
| --- | --- | --- |
| `wrapped_naive`: naive's POST inside `execute: withScope(async (input, ctx) => …)` | ★☆☆☆☆ | 10 runs, 171.7 s |
| `wrapped_naive` after `fix` | ★★★★★ with ledger-guard | 6 runs; upstream-key not applied (no idempotency-capable host); the patch reads `withScope((input, ctx) => once(opKey(ctx, { orderId: input.orderId, to: input.to }), defaultStore(), async () => { … }))`; `fix` took 249 s |
