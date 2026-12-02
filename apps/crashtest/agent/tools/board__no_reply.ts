// A worker that holds a board task must settle it (complete, block or fail), never end its turn in silence: on
// Vercel, a worker woken again after an unblock ended with no_reply and left its task claimed.
import { disableTool } from "eve/tools";

export default disableTool();
