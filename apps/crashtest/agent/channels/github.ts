// The GitHub channel. A new comment starts a turn only when it mentions the bot, a person with write access wrote it,
// and the repo owner is allow-listed (`CRASHTEST_ALLOWED_OWNERS`). Comments queue behind a running turn instead of
// steering it, so a long audit is not cut short. The report is posted as its own comment, once per audit; the markers
// that say a write already happened are read from the bot's own comments only.
import { connectGitHubCredentials } from "@vercel/connect/eve";
import { defaultGitHubAuth, GitHubApiError, githubChannel, type GitHubEventContext, type GitHubHandle, type GitHubInboundContext } from "eve/channels/github";
import { canaryMarker, isCanaryOutput } from "../lib/canary.ts";
import { allowedOwners } from "../lib/config.ts";
import { baseIsOnDefault, isFixPrOutput, prComment, prSteps } from "../lib/fix.ts";
import {
  answerComment,
  answerMarker,
  botBodies,
  gateDecision,
  hasMarker,
  isAnswerOutput,
  isQuestionOutput,
  isReportOutput,
  mentions,
  parseRequest,
  questionComment,
  questionMarker,
  reportComment,
  reportCoverage,
  reportMarker,
  requestAttributes,
  threadAttributes,
  threadState,
} from "../lib/github.ts";

const BOT_NAME = "eve-crashtest";
/** The App's comments are written by this login. */
const BOT_LOGIN = `${BOT_NAME}[bot]`;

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

/** The bodies of the bot's own timeline comments in an issue or pull request (among the first 1,000). */
async function threadBodies(github: GitHubHandle, repository: { owner: string; name: string }, number: number | null): Promise<string[]> {
  if (number === null) return [];
  const { owner, name } = repository;
  const bodies: string[] = [];
  for (let page = 1; page <= 10; page += 1) {
    const response = await github.request<unknown[]>({
      method: "GET",
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${number}/comments?per_page=100&page=${page}`,
    });
    bodies.push(...botBodies(response.body, BOT_LOGIN));
    if (response.body.length < 100) break;
  }
  return bodies;
}

/** The thread's own bot comments, for a channel or inbound context. */
function bodiesOf(ctx: { github: GitHubHandle; repository: { owner: string; name: string }; conversation: { issueNumber: number | null; pullRequestNumber: number | null } }): Promise<string[]> {
  return threadBodies(ctx.github, ctx.repository, ctx.conversation.issueNumber ?? ctx.conversation.pullRequestNumber);
}

type FixPr = { auditId: string; repository: string; base: string; branch: string; title: string; body: string; files: { path: string; content: string }[] };

/** GET that answers null on a 404. */
async function getOrNull<T>(channel: GitHubEventContext, path: string): Promise<T | null> {
  try {
    return (await channel.github.request<T>({ method: "GET", path })).body;
  } catch (err) {
    if (err instanceof GitHubApiError && err.status === 404) return null;
    throw err;
  }
}

/**
 * Opens the fix PR of an approved open_fix_pr call, in the thread's own repository only. Each step looks first for
 * what an earlier run made: the branch `crashtest/fix-<auditId>`, a PR from it, and the comment that links it.
 */
async function openFixPr(channel: GitHubEventContext, fix: FixPr): Promise<void> {
  const { owner, name, fullName } = channel.repository;
  if (fix.repository.toLowerCase() !== fullName.toLowerCase()) return;
  const repo = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  const request = <T>(method: "GET" | "POST", path: string, body?: Record<string, unknown>) =>
    channel.github.request<T>({ method, path: `${repo}${path}`, ...(body === undefined ? {} : { body: body as never }) }).then((response) => response.body);

  const { default_branch: defaultBranch } = await request<{ default_branch: string }>("GET", "");
  const ref = await getOrNull<unknown>(channel, `${repo}/git/ref/heads/${fix.branch}`);
  const pulls = await request<{ html_url: string }[]>("GET", `/pulls?head=${encodeURIComponent(`${owner}:${fix.branch}`)}&state=all`);
  const marker = `<!-- crashtest:pr:${fix.auditId} -->`;
  const steps = prSteps({ ref: ref !== null, pr: pulls[0]?.html_url ?? null, commented: hasMarker(await bodiesOf(channel), marker) });

  // The PR targets the default branch, so its base must be on that branch: otherwise the new branch would carry
  // commits the default branch never had (another branch's, or a fork's).
  if (steps.includes("create-ref") || steps.includes("create-pr")) {
    const compare = await request<{ status?: string }>("GET", `/compare/${encodeURIComponent(defaultBranch)}...${fix.base}`);
    if (!baseIsOnDefault(compare.status)) {
      await channel.thread.post(`The fix pull request was not opened: the audited commit ${fix.base.slice(0, 7)} is not on ${defaultBranch}.`);
      return;
    }
  }

  if (steps.includes("create-ref")) {
    const base = await request<{ tree: { sha: string } }>("GET", `/git/commits/${fix.base}`);
    const tree = await request<{ sha: string }>("POST", "/git/trees", {
      base_tree: base.tree.sha,
      tree: fix.files.map((file) => ({ path: file.path, mode: "100644", type: "blob", content: file.content })),
    });
    const commit = await request<{ sha: string }>("POST", "/git/commits", { message: fix.title, tree: tree.sha, parents: [fix.base] });
    await request("POST", "/git/refs", { ref: `refs/heads/${fix.branch}`, sha: commit.sha });
  }
  let url = pulls[0]?.html_url ?? null;
  if (steps.includes("create-pr")) {
    url = (await request<{ html_url: string }>("POST", "/pulls", { title: fix.title, head: fix.branch, base: defaultBranch, body: fix.body })).html_url;
  }
  if (steps.includes("comment") && url !== null) await channel.thread.post(prComment(fix.auditId, url));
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
    if (!decision.start) return null;
    // The thread's last audit and open questions, from the bot's own markers, reach the tools as auth attributes,
    // and so does the comment's request, parsed here so the tools use the names it gives, not the model's.
    const auth = defaultGitHubAuth(ctx);
    const attributes = { ...auth.attributes, ...threadAttributes(threadState(await bodiesOf(ctx))), ...requestAttributes(parseRequest(comment.body, BOT_NAME)) };
    return { auth: { ...auth, attributes } };
  },
  events: {
    // eve has no built-in handler for call.settled, so this replaces nothing. The event carries no tool name:
    // aggregate_report's, relay_question's, answer_lane's, open_fix_pr's and canary_comment's outputs are recognized by
    // their shape.
    async "call.settled"(event, ctx) {
      const { outcome, output } = event.data;
      if (outcome !== "completed") return;
      if (isFixPrOutput(output)) {
        await openFixPr(ctx.channel, output);
        return;
      }
      // A lane's question and the person's answer are posted once each; their markers make the thread state.
      if (isQuestionOutput(output)) {
        if (hasMarker(await bodiesOf(ctx.channel), questionMarker(output.auditId, output.tool))) return;
        await ctx.channel.thread.post(questionComment(output.auditId, output.tool, output.question));
        return;
      }
      if (isAnswerOutput(output)) {
        if (hasMarker(await bodiesOf(ctx.channel), answerMarker(output.auditId, output.tool))) return;
        await ctx.channel.thread.post(answerComment(output.auditId, output.tool, output.skipped));
        return;
      }
      // The release canary's comment on the canary issue, once per version (canary_comment checked the thread).
      if (isCanaryOutput(output)) {
        if (hasMarker(await bodiesOf(ctx.channel), canaryMarker(output.canary))) return;
        await ctx.channel.thread.post(output.markdown);
        return;
      }
      if (!isReportOutput(output)) return;
      const marker = reportMarker(output.auditId);
      if (hasMarker(await bodiesOf(ctx.channel), marker)) return;
      await ctx.channel.thread.post(reportComment(output.auditId, output.markdown, reportCoverage(output)));
    },
  },
});
