// GitHub sessions must not read or write the board: only the task tools (offered while a session holds a task)
// and the admin-only watch tools stay.
import { disableTool } from "eve/tools";

export default disableTool();
