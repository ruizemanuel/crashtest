// SPIKE (S6): needs-you, self-service. A person's reply in a blocked lane's thread doesn't resume it;
// only the task's owner (or `manage` in the channel) can unblock. The agent's own profile made the
// task, so it owns it and can unblock it once a person has answered.
import { board } from "@vercel/board";
import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description: "Unblock a blocked Crashtest lane task after a person answered its question in the thread, so a worker claims it again.",
  inputSchema: z.object({ id: z.string().min(1).describe("The blocked task's ID.") }),
  async execute({ id }) {
    const root = await board().as("crashtest").tasks.unblock(id);
    return { id: root.id, state: root.task?.state };
  },
});
