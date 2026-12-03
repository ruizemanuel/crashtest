import { isScheduleAuth } from "eve/schedules";
import { defineTool } from "eve/tools";
import { z } from "zod";
import github from "../channels/github.ts";
import { boardThreadOf, toTarget } from "../lib/board.ts";
import { canaryCallerError, canaryHandOffAuth, canaryHandOffMessage, canaryIssueOf, isCanaryVersion, parseCanaryReply } from "../lib/canary.ts";

export default defineTool({
  description:
    "For the release canary's scheduled session, after run_canary: hand the result to the public canary issue on " +
    "GitHub, where it is posted as a comment. Call it once, with the version of this release thread. Safe to repeat: " +
    "the issue gets one hand-off per version.",
  endsTurn: true,
  inputSchema: z.object({
    version: z.string().describe("The eve version of this release thread, major.minor.patch."),
  }),
  async execute({ version }, ctx) {
    const { taskReplies, threadRoot } = await import("../lib/board-client.ts");
    const scheduled = isScheduleAuth(ctx.session.auth.current);
    const boardThread = boardThreadOf(ctx.channel.metadata);
    const root = scheduled && boardThread !== null && isCanaryVersion(version) ? await threadRoot(boardThread) : null;
    const refused = canaryCallerError({ scheduled, boardThread, root, version });
    if (refused !== null) return { error: refused };
    // Only a result this profile replied in the thread is handed off: canary_comment reads it back from there.
    const head = `Canary result for eve ${version}:`;
    const replied = (await taskReplies(boardThread!)).some((reply) => reply.mine && reply.text.startsWith(head) && parseCanaryReply(reply.text)?.version === version);
    if (!replied) return { error: `this thread has no canary result for eve ${version} yet: call run_canary first` };
    const issue = canaryIssueOf(process.env);
    if (issue === null) return { skipped: "no canary issue is configured" };
    // The key depends only on the version, so a resumed session (with a new call id) sends nothing new.
    await ctx.to(github, toTarget(issue)).send(canaryHandOffMessage(version), {
      auth: canaryHandOffAuth(issue, version),
      idempotencyKey: `crashtest:canary:${version}`,
    });
    return { handedTo: `${issue.owner}/${issue.repo}#${issue.number}` };
  },
});
