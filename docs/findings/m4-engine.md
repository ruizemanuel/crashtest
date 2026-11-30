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
