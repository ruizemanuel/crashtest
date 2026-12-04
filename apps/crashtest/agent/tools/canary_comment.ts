import { defineTool } from "eve/tools";
import { z } from "zod";
import { canaryComment, canaryCommentError, canaryIssueOf, canaryResultIn } from "../lib/canary.ts";

export default defineTool({
  description:
    "On the canary issue, when Crashtest's board says the release canary of an eve version is done: read that " +
    "version's result from its release thread and post it here as a comment. Call it once, with that version.",
  endsTurn: true,
  inputSchema: z.object({
    version: z.string().describe("The eve version the hand-off message names, major.minor.patch."),
  }),
  async execute({ version }, ctx) {
    const refused = canaryCommentError(ctx.session.auth.current?.attributes, canaryIssueOf(process.env), version);
    if (refused !== null) return { error: refused };
    const { releaseThreads, taskReplies } = await import("../lib/board-client.ts");
    const thread = (await releaseThreads()).find((candidate) => candidate.version === version);
    if (thread === undefined) return { error: `Crashtest has no release thread for eve ${version}` };
    const result = canaryResultIn(await taskReplies(thread.id), version);
    if (result === null) return { error: `the release thread of eve ${version} has no result yet` };
    // The GitHub channel posts this output as the comment, once: the comment carries the version's marker.
    return { canary: version, markdown: canaryComment(result) };
  },
});
