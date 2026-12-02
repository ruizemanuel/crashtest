// The Vercel Board, mounted as `board` with the `crashtest` profile. GitHub sessions get none of the board's read and
// write tools (see the `board__*` files in agent/tools): only the task tools, which the board offers while a session
// holds a task, and the watch tools, which only an admin on GitHub may use.
import board from "@eve/board";
import { boardAdmins, mayManageWatches } from "../lib/board.ts";

export default board({
  profile: "crashtest",
  authorize: (request) => mayManageWatches(request.auth, boardAdmins(process.env)),
});
