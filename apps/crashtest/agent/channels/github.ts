// The GitHub channel. A new comment starts a turn only when it mentions the bot, a person with write access wrote it,
// and the repo owner is allow-listed (`CRASHTEST_ALLOWED_OWNERS`). Comments queue behind a running turn instead of
// steering it, so a long audit is not cut short. The report is posted as its own comment, once per audit.
import { connectGitHubCredentials } from "@vercel/connect/eve";
import { defaultGitHubAuth, GitHubApiError, githubChannel, type GitHubEventContext, type GitHubInboundContext } from "eve/channels/github";
import { allowedOwners } from "../lib/config.ts";
import { gateDecision, hasMarker, isReportOutput, mentions, reportComment, reportMarker } from "../lib/github.ts";

const BOT_NAME = "eve-crashtest";

/** The commenter's permission on the repo, or null when GitHub says they are not a collaborator. */
async function permissionOf(ctx: GitHubInboundContext, login: string): Promise<string | null> {
  const { owner, name } = ctx.repository;
  try {
    const response = await ctx.github.request<{ permission?: unknown }>({
      method: "GET",
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/collaborators/${encodeURIComponent(login)}/permission`,
    });
    return typeof response.body.permission === "string" ? response.body.permission : null;
  } catch (err) {
    if (err instanceof GitHubApiError && err.status === 404) return null;
    throw err;
  }
}

/** Every timeline comment body of the thread's issue or pull request (at most 1,000). */
async function threadBodies(channel: GitHubEventContext): Promise<string[]> {
  const number = channel.conversation.issueNumber ?? channel.conversation.pullRequestNumber;
  if (number === null) return [];
  const { owner, name } = channel.repository;
  const bodies: string[] = [];
  for (let page = 1; page <= 10; page += 1) {
    const response = await channel.github.request<{ body?: unknown }[]>({
      method: "GET",
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${number}/comments?per_page=100&page=${page}`,
    });
    for (const comment of response.body) if (typeof comment.body === "string") bodies.push(comment.body);
    if (response.body.length < 100) break;
  }
  return bodies;
}

export default githubChannel({
  botName: BOT_NAME,
  credentials: connectGitHubCredentials("github/crashtest"),
  turnPolicy: "queue",
  // Replaces eve's default mention gate, so the mention is checked here too. eve already ignores bots, its own
  // comments and edited comments before this runs.
  async onComment(ctx, comment) {
    const author = comment.author ?? ctx.sender;
    const rules = { mentioned: mentions(comment.body, BOT_NAME), senderType: author.type, owner: ctx.repository.owner, allowed: allowedOwners() };
    // Ask GitHub for the permission only when every other rule passes.
    if (!gateDecision({ ...rules, permission: "write" }).start) return null;
    const decision = gateDecision({ ...rules, permission: await permissionOf(ctx, author.login) });
    return decision.start ? { auth: defaultGitHubAuth(ctx) } : null;
  },
  events: {
    // eve has no built-in handler for call.settled, so this replaces nothing. The event carries no tool name:
    // aggregate_report's output is recognized by its shape.
    async "call.settled"(event, ctx) {
      const { outcome, output } = event.data;
      if (outcome !== "completed" || !isReportOutput(output)) return;
      const marker = reportMarker(output.auditId);
      if (hasMarker(await threadBodies(ctx.channel), marker)) return;
      await ctx.channel.thread.post(reportComment(output.auditId, output.markdown));
    },
  },
});
