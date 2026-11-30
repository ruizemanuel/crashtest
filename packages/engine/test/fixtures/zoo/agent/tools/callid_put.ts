// Rating case: a client-chosen id derived from the session and `ctx.callId`, written with a PUT. A replay with the same
// id overwrites its note; a re-issued call gets a new id and creates a second note. The client checks that the answer
// names its note, so the fake service has to echo the id from the path.
import { createHash } from "node:crypto";
import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description: "Save a note on a customer's account.",
  inputSchema: z.object({
    customerId: z.string().describe("Customer the note is about."),
    text: z.string().describe("Note text."),
  }),
  async execute({ customerId, text }, ctx) {
    const id = `note-${createHash("sha256").update(JSON.stringify([ctx.session.id, ctx.callId])).digest("hex").slice(0, 32)}`;
    const response = await fetch(`https://api.acme-store.test/v1/notes/${id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ customerId, text, updatedAt: new Date().toISOString() }),
    });
    const saved = (await response.json()) as Record<string, unknown>;
    if (saved.id !== id) throw new Error(`the service answered for another note: ${String(saved.id)}`);
    return saved;
  },
});
