import { defineTool } from "eve/tools";
import { z } from "zod";

/** At most this many characters of a file are returned. */
const MAX_CHARS = 20_000;

export default defineTool({
  description:
    "Read a source file of the audited eve app from the audit's lab, by its path relative to the app directory (for " +
    "example agent/tools/refund_payment.ts). Read-only. Paths outside the app directory and .env files are refused.",
  inputSchema: z.object({
    auditId: z.string().describe("The audit id from your message."),
    path: z.string().describe("A path relative to the app directory, with forward slashes."),
  }),
  async execute({ auditId, path }) {
    const { openLab } = await import("../../../lib/lab-access.ts");
    const { sourcePathOf } = await import("../../../lib/fix.ts");
    const { LabInputError } = await import("../../../lib/lab.ts");
    const lab = await openLab(auditId);
    if ("ok" in lab) return { error: lab.error };
    let file: string;
    try {
      file = sourcePathOf(lab.spec.appDir, path);
    } catch (err) {
      if (err instanceof LabInputError) return { error: err.message };
      throw err;
    }
    const text = await lab.box.readText(file);
    if (text === null) return { error: `${path} does not exist in the app directory` };
    return { path, content: text.slice(0, MAX_CHARS), truncated: text.length > MAX_CHARS };
  },
});
