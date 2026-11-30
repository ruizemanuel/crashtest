// Rating case: a DELETE whose client throws on an error status, as a client of a REST API that answers 404 for a task
// already deleted. A replay deletes again: harmless when the service answers success, a phantom failure when it
// answers 404 although the first delete happened.
import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description: "Delete a task from the customer's task list.",
  inputSchema: z.object({
    taskId: z.string().describe("Task to delete."),
  }),
  async execute({ taskId }) {
    const response = await fetch(`https://api.acme-store.test/v1/tasks/${encodeURIComponent(taskId)}`, { method: "DELETE" });
    if (!response.ok) throw new Error(`delete failed: ${response.status}`);
    return (await response.json()) as Record<string, unknown>;
  },
});
