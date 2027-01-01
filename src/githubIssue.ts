import { readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { sha256 } from "./hash.js";
import type { FinalReviewOutcome } from "./finalReview.js";
import type { FollowUpEvidence } from "./protocol.js";

export type CommandResult = { exitCode: number; stdout: string; stderr: string };
export type CommandRunner = (argv: readonly string[], cwd: string) => Promise<CommandResult>;

const issueResponseSchema = z
  .object({
    number: z.number().int().positive(),
    title: z.string(),
    body: z
      .string()
      .nullable()
      .transform((body) => body ?? ""),
    url: z.string().url()
  })
  .strict();

const issueSnapshotSchema = z
  .object({
    repository: z.string().min(1),
    number: z.number().int().positive(),
    title: z.string(),
    body: z.string(),
    url: z.string().url()
  })
  .strict();

export type GitHubIssueSnapshot = {
  repository: string;
  number: number;
  title: string;
  body: string;
  url: string;
};

/** Load the start-time `github-issue.json` snapshot written under the issue runtime. */
export const readGitHubIssueSnapshot = (path: string): GitHubIssueSnapshot => {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (error) {
    throw new Error(
      `Cannot read GitHub issue snapshot ${path}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  const parsed = issueSnapshotSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`GitHub issue snapshot ${path} is invalid.`);
  }
  return parsed.data;
};

/** Kept below GitHub's 65,536-character limit for comments and pull request bodies. */
export const REVIEW_TEXT_MAX_UTF16 = 60_000;

type Quote = (text: string) => string;

/** At most `limit` UTF-16 units, cut between words where possible and never inside a character. */
const shorten = (text: string, limit: number): string => {
  if (text.length <= limit) return text;
  if (limit < 2) return "";
  const cut = text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "");
  const space = cut.lastIndexOf(" ");
  return `${space > limit / 2 ? cut.slice(0, space) : cut}…`;
};

/**
 * Agent-written text goes into code spans, so it cannot mention anyone, close
 * an issue, add markup or imitate coord's own marker. When the whole text is too
 * long, every quotation is shortened to the largest shared length that fits;
 * identities, outcomes and links are never cut.
 */
const fitQuotes = (render: (quote: Quote) => string): string => {
  const at = (limit: number): string => render((text) => {
    const prose = shorten(text.replace(/\s+/g, " ").trim().replaceAll("`", "'").replaceAll("<!--", "<!\u200b--"), limit);
    return prose === "" ? "" : `\`${prose}\``;
  });
  const whole = at(Number.MAX_SAFE_INTEGER);
  if (whole.length <= REVIEW_TEXT_MAX_UTF16) return whole;
  let low = 0, high = REVIEW_TEXT_MAX_UTF16;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (at(middle).length <= REVIEW_TEXT_MAX_UTF16) low = middle;
    else high = middle - 1;
  }
  return at(low);
};

/** What the owner must settle before merging; empty when the last review cleared the whole change. */
const reviewWarningLines = (outcome: FinalReviewOutcome, quote: Quote): string[] => {
  const lines = [
    ...(outcome.chain?.inconsistent == null ? [] : [`- The final review history is inconsistent: ${outcome.chain.inconsistent}.`]),
    ...outcome.disputed.map(({ round, finding, explanation }) => {
      if (explanation === null) return `- Blocker **${finding.id}** from review ${round} has no answer.`;
      const reason = quote(explanation);
      return `- Blocker **${finding.id}** from review ${round} was rejected by the author${reason === "" ? "; see the linked response" : `: ${reason}`}`;
    }),
    ...(outcome.unreviewed === null ? []
      : [`- Changes from ${outcome.unreviewed.from} to ${outcome.unreviewed.to} came after the last review. Nobody has reviewed them.`])
  ];
  return lines.length === 0 ? [] : ["**The owner must review this before merging it:**", "", ...lines, ""];
};

export const finalReviewMarker = (issueSessionId: string, finalSha: string): string =>
  `<!-- coord-final-review ${sha256(`${issueSessionId}:${finalSha}`)} -->`;

/** Every review and answer in order, in one comment, with warnings first. */
export const renderFinalReviewComment = (input: {
  repository: string; finalSha: string; marker: string; outcome: FinalReviewOutcome;
}): string => fitQuotes((quote) => {
  const { outcome, repository } = input;
  const link = (label: string, entry: { submissionSha: string; path: string }): string =>
    `[${label}](https://github.com/${repository}/blob/${entry.submissionSha}/${entry.path})`;
  const lines = [...reviewWarningLines(outcome, quote), "## Final review", "", `Final commit: ${input.finalSha}`];
  if (outcome.skipped !== null) lines.push("", `No further review was run: ${outcome.skipped}.`);
  for (const { round, review, fix } of outcome.chain?.rounds ?? []) {
    lines.push("", `### Review ${round} by ${review.agent}`, "", `Reviewed commit: ${review.finalReview.reviewedSha}`,
      ...(fix === null ? [] : [`Commit after the response: ${fix.productPin}`]),
      [link("Full review", review), ...(fix === null ? [] : [link("Full response", fix)])].join(" · "));
    const verdict = quote(review.finalReview.verdict);
    if (verdict !== "") lines.push("", `Verdict: ${verdict}`);
    lines.push("");
    if (review.finalReview.findings.length === 0) lines.push("No findings.");
    for (const finding of review.finalReview.findings) {
      const answer = fix?.finalFix.dispositions.find((entry) => entry.id === finding.id);
      const details = ([["at", `${finding.path}:${finding.line}`], ["rule", finding.rule], ["failure", finding.failure],
        ["response", answer?.explanation ?? ""]] as const).map(([label, text]) => [label, quote(text)] as const)
        .filter(([, text]) => text !== "").map(([label, text]) => `; ${label} ${text}`).join("");
      lines.push(`- **${finding.id}** ${finding.severity}, ${answer?.disposition ?? "unanswered"}${details}`);
    }
  }
  return [...lines, "", input.marker].join("\n");
});

/**
 * Post the review comment once, or find the copy an earlier attempt posted. It
 * looks for the marker from this same account on every page first, and throws
 * instead of posting when that lookup fails.
 */
export const publishFinalReviewComment = async (input: {
  repository: string; pull: number; marker: string; body: string; bodyPath: string; cwd: string; runner: CommandRunner;
}): Promise<number> => {
  const gh = async (what: string, ...args: string[]): Promise<string> => {
    const result = await input.runner(["gh", "api", ...args], input.cwd);
    if (result.exitCode !== 0) throw new Error(`${what} failed: ${result.stderr.trim() || result.stdout.trim() || `gh exited ${result.exitCode}`}`);
    return result.stdout.trim();
  };
  const login = (await gh("Reading the GitHub account", "user", "--jq", ".login")).toLowerCase();
  if (login === "") throw new Error("Reading the GitHub account returned no login.");
  const comments = `repos/${input.repository}/issues/${input.pull}/comments`;
  const listed = await gh("Looking for an earlier review comment", "--paginate", `${comments}?per_page=100`, "--jq", ".[] | [.id, .user.login, .body] | @json");
  for (const line of listed.split("\n").filter((entry) => entry !== "")) {
    const [id, author, body] = z.tuple([z.number().int().positive(), z.string().nullable(), z.string().nullable()]).parse(JSON.parse(line));
    if (author?.toLowerCase() === login && body?.includes(input.marker)) return id;
  }
  // A file, because one argument cannot hold a comment of this size on every platform.
  writeFileSync(input.bodyPath, input.body, { mode: 0o600 });
  const id = Number(await gh("Posting the review comment", "--method", "POST", comments, "-F", `body=@${input.bodyPath}`, "--jq", ".id"));
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("Posting the review comment returned no comment ID.");
  return id;
};

/**
 * Title and body for the coordinator-opened finalization PR.
 * `Closes #N` must appear in the body so GitHub auto-closes the issue on merge.
 * Optional evidence fields name the coordinator-authored ballot publication
 * branch; they are not a cryptographic agent signature.
 */
export const formatFinalizationPullRequest = (input: {
  issue: number;
  title: string;
  finalSha: string;
  draft: boolean;
  evidenceBranch?: string | null;
  evidenceTip?: string | null;
  closeout?: { round: number; followUps: readonly { agent: string; url: string }[]; droppedAgents: readonly string[];
    unanimousAfterDrop?: boolean };
  /** Set on runs with a final review; its warnings come before everything else. */
  review?: FinalReviewOutcome;
}): { title: string; body: string } => {
  const issueTitle = input.title.trim() === "" ? "coordinated implementation" : input.title.trim();
  const { review } = input;
  const lines = [
    ...(review?.skipped == null ? [] : [`${review.chain?.rounds.length ? "Further final reviews were" : "The final review was"} skipped: ${review.skipped}.`, ""]),
    `Closes #${input.issue}`,
    "",
    input.draft
      ? `Draft PR for issue ${input.issue}. Owner merges. Final pin: ${input.finalSha}.`
      : `PR for issue ${input.issue}. Coordinator merges. Final pin: ${input.finalSha}.`
  ];
  if (input.evidenceBranch !== undefined && input.evidenceBranch !== null && input.evidenceBranch !== "") {
    lines.push(
      "",
      `Ballot evidence branch: ${input.evidenceBranch}` +
        (input.evidenceTip !== undefined && input.evidenceTip !== null && input.evidenceTip !== ""
          ? ` (tip ${input.evidenceTip}).`
          : "."),
      "That branch is coordinator-authored publication of action-bound ballot responses, not a cryptographic agent signature."
    );
  }
  if (input.closeout !== undefined) {
    lines.push("", input.closeout.unanimousAfterDrop === true
      ? `Remaining active agents unanimously approved revision ${input.closeout.round} after agent drops; historical objections remain recorded in the evidence branch.`
      : `Concluded after revision ${input.closeout.round}; objections were recorded (not unanimous approval). Active objectors filed the follow-up issues listed below.`);
    for (const followUp of input.closeout.followUps) lines.push(`- ${followUp.agent}: ${followUp.url}`);
    if (input.closeout.droppedAgents.length > 0) lines.push(
      `Dropped agents: ${input.closeout.droppedAgents.join(", ")}; their historical ballots remain in the evidence branch, not counted as approvals or filed objections.`);
  }
  return {
    title: `Issue ${input.issue}: ${issueTitle}`,
    body: review === undefined ? lines.join("\n") : fitQuotes((quote) => [...reviewWarningLines(review, quote), ...lines].join("\n"))
  };
};

/**
 * A username in an https origin (`https://login@github.com/...`) is accepted
 * but never identifies the repository or the account; `github.account` does.
 */
export const githubRepositoryFromOrigin = (origin: string): string | null => {
  const https = /^https:\/\/(?:[^/@:]+@)?github\.com\/([^/]+\/[^/]+?)\/?$/.exec(origin);
  if (https?.[1] !== undefined) return https[1].replace(/\.git$/, "");
  const ssh = /^git@github\.com:([^/]+\/[^/]+)$/.exec(origin);
  return ssh?.[1]?.replace(/\.git$/, "") ?? null;
};

/** Non-GitHub origins keep the installer's compatibility default without an API call. */
export const fetchGitHubDefaultBranch = async (input: {
  origin: string;
  cwd: string;
  runner: CommandRunner;
}): Promise<string | null> => {
  const repository = githubRepositoryFromOrigin(input.origin);
  if (repository === null) return null;
  const failure = (detail: string): Error => new Error(
    `Cannot discover the GitHub default branch for ${repository}: ${detail}. ` +
      "Repair GitHub CLI access with `gh auth status` and retry, or pass --base-branch <branch>."
  );
  let result: CommandResult;
  try {
    result = await input.runner(["gh", "api", `repos/${repository}`], input.cwd);
  } catch (error) {
    throw failure(error instanceof Error ? error.message : String(error));
  }
  if (result.exitCode !== 0) {
    throw failure(result.stderr.trim() || result.stdout.trim() || `gh exited ${result.exitCode}`);
  }
  let value: unknown;
  try {
    value = JSON.parse(result.stdout) as unknown;
  } catch {
    throw failure("invalid repository JSON");
  }
  const parsed = z.object({ default_branch: z.string().min(1).refine((branch) => !/\s/.test(branch)) }).safeParse(value);
  if (!parsed.success) throw failure("invalid or missing default_branch");
  return parsed.data.default_branch;
};

export const renderGitHubIssueSnapshot = (snapshot: GitHubIssueSnapshot): string =>
  `${JSON.stringify(snapshot, null, 2)}\n`;

const remediation = (repository: string, issue: number): string =>
  `Create GitHub issue ${issue} in ${repository} first, or repair GitHub CLI access with \`gh auth status\`.`;

export const fetchGitHubIssue = async (input: {
  origin: string;
  issue: number;
  cwd: string;
  runner: CommandRunner;
}): Promise<GitHubIssueSnapshot> => {
  const repository = githubRepositoryFromOrigin(input.origin);
  if (repository === null) {
    throw new Error(
      `Cannot read GitHub issue ${input.issue}: origin ${input.origin} is not a supported github.com repository. ` +
        `Point the workspace at the GitHub repository that owns the issue, create issue ${input.issue} there first, ` +
        "and verify GitHub CLI access with `gh auth status`."
    );
  }

  let result: CommandResult;
  try {
    result = await input.runner(
      [
        "gh",
        "issue",
        "view",
        String(input.issue),
        "--repo",
        repository,
        "--json",
        "number,title,body,url"
      ],
      input.cwd
    );
  } catch (error) {
    throw new Error(
      `Cannot read GitHub issue ${input.issue} from ${repository}: ${error instanceof Error ? error.message : String(error)}. ` +
        remediation(repository, input.issue)
    );
  }
  if (result.exitCode !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim() || `gh exited ${result.exitCode}`;
    throw new Error(`Cannot read GitHub issue ${input.issue} from ${repository}: ${detail}. ${remediation(repository, input.issue)}`);
  }

  let value: unknown;
  try {
    value = JSON.parse(result.stdout) as unknown;
  } catch (error) {
    throw new Error(
      `GitHub issue ${input.issue} from ${repository} returned invalid JSON: ${error instanceof Error ? error.message : String(error)}. ` +
        remediation(repository, input.issue)
    );
  }
  const parsed = issueResponseSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(
      `GitHub issue ${input.issue} from ${repository} returned an invalid snapshot. ${remediation(repository, input.issue)}`
    );
  }
  if (parsed.data.number !== input.issue) {
    throw new Error(
      `GitHub returned issue ${parsed.data.number} while issue ${input.issue} was requested from ${repository}. ` +
        remediation(repository, input.issue)
    );
  }
  return { repository, ...parsed.data };
};

/** Stable across replacement actions and coordinator restarts. */
export const followUpKey = (issueSessionId: string, agent: string, revisionCommitSha: string): string =>
  `coord-follow-up:${sha256(JSON.stringify([issueSessionId, agent, revisionCommitSha]))}`;

export type FollowUpAssessment =
  | { status: "satisfied"; followUp: FollowUpEvidence }
  | { status: "rejected" | "retry"; outstanding: readonly string[] };

/** Read-only verification; the objecting agent owns creation and reconciliation. */
export const assessFollowUpIssue = async (input: {
  origin: string; issue: number; issueSessionId: string; agent: string;
  revisionCommitSha: string; url: string; cwd: string; runner: CommandRunner;
}): Promise<FollowUpAssessment> => {
  const repository = githubRepositoryFromOrigin(input.origin);
  const reject = (message: string): FollowUpAssessment => ({ status: "rejected", outstanding: [message] });
  if (repository === null) return reject("Cannot identify the GitHub repository for follow-up verification.");
  const prefix = `https://github.com/${repository}/issues/`;
  const suffix = input.url.startsWith(prefix) ? input.url.slice(prefix.length) : "";
  const number = Number(suffix);
  if (!/^[1-9][0-9]*$/.test(suffix) || !Number.isSafeInteger(number) || number === input.issue) {
    return reject(`Follow-up URL must identify a different issue in ${repository}.`);
  }
  let issue: GitHubIssueSnapshot;
  try {
    issue = await fetchGitHubIssue({ origin: input.origin, issue: number, cwd: input.cwd, runner: input.runner });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // A missing issue needs a corrected receipt. Transport/authentication outages
    // retain the submitted receipt; they never ask an agent to file again.
    if (/could not resolve to an issue|could not find issue|HTTP 404|issue[^\n]*not found/i.test(message)) {
      return reject("The cited follow-up issue does not exist; reconcile your existing filing before correcting the receipt.");
    }
    return { status: "retry", outstanding: [`Follow-up lookup unavailable; retaining the receipt: ${message}`] };
  }
  if (issue.url !== input.url) return reject("GitHub returned a different follow-up issue URL.");
  const parentUrl = `https://github.com/${repository}/issues/${input.issue}`;
  const lines = issue.body.split(/\r?\n/).map((line) => line.trim());
  if (!lines.includes(`Related to ${parentUrl}`)) return reject(`Follow-up body must include this non-closing backlink on its own line: Related to ${parentUrl}`);
  if (!lines.includes(`Revision: ${input.revisionCommitSha}`)) return reject("Follow-up body must name the exact final revision on its Revision line.");
  if (!lines.includes(`Tracking key: ${followUpKey(input.issueSessionId, input.agent, input.revisionCommitSha)}`)) {
    return reject("Follow-up body must include the supplied stable tracking key; reuse your existing issue when correcting it.");
  }
  return { status: "satisfied", followUp: { number, url: issue.url, revisionCommitSha: input.revisionCommitSha } };
};

const issueStateSchema = z.object({
  state: z.string(),
  closedAt: z.string().nullable().optional()
});

const mergedPullRequestListSchema = z.array(
  z.object({
    headRefName: z.string(),
    url: z.string()
  })
);

const pullRequestViewSchema = z.object({
  state: z.string(),
  baseRefName: z.string()
});

const compareStatusSchema = z.object({
  status: z.string()
});

const githubPullRequestRepository = (url: string): string | null => {
  const matched = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/[1-9][0-9]*\/?$/i.exec(url);
  return matched?.[1] ?? null;
};

/** Read-only check for whether a paused run's issue was closed or its work was merged on GitHub. */
export const finishedOnGitHub = async (input: {
  origin: string;
  issue: number;
  pullRequest?: string | null;
  branches: readonly string[];
  commits?: readonly string[];
  baseBranch: string;
  since: string;
  cwd: string;
  runner: CommandRunner;
}): Promise<string | null> => {
  const repository = githubRepositoryFromOrigin(input.origin);
  if (repository === null) return null;
  const sinceMs = Date.parse(input.since);

  const runGhJson = async (argv: readonly string[]): Promise<unknown | null> => {
    try {
      const result = await input.runner(argv, input.cwd);
      if (result.exitCode !== 0) return null;
      return JSON.parse(result.stdout) as unknown;
    } catch {
      return null;
    }
  };

  const checkIssueClosed = async (): Promise<string | null> => {
    const raw = await runGhJson([
      "gh", "issue", "view", String(input.issue), "--repo", repository, "--json", "state,closedAt"
    ]);
    const parsed = issueStateSchema.safeParse(raw);
    if (!parsed.success || parsed.data.state.toUpperCase() !== "CLOSED") return null;
    const closedAt = parsed.data.closedAt ?? null;
    if (closedAt === null) return null;
    const closedMs = Date.parse(closedAt);
    if (!Number.isFinite(closedMs) || (Number.isFinite(sinceMs) && closedMs < sinceMs)) return null;
    return `GitHub issue #${input.issue} was closed on ${closedAt}.`;
  };

  const checkRecordedPr = async (): Promise<string | null> => {
    const url = input.pullRequest ?? null;
    if (url === null) return null;
    const prRepo = githubPullRequestRepository(url);
    if (prRepo === null || prRepo.toLowerCase() !== repository.toLowerCase()) return null;
    const raw = await runGhJson(["gh", "pr", "view", url, "--json", "state,baseRefName"]);
    const parsed = pullRequestViewSchema.safeParse(raw);
    if (!parsed.success) return null;
    if (parsed.data.state.toUpperCase() !== "MERGED" || parsed.data.baseRefName !== input.baseBranch) return null;
    return `Pull request ${url} was merged into ${input.baseBranch}.`;
  };

  const checkBranchPrs = async (): Promise<string | null> => {
    if (input.branches.length === 0) return null;
    const branchSet = new Set(input.branches);
    const raw = await runGhJson([
      "gh", "pr", "list", "--repo", repository, "--state", "merged",
      "--base", input.baseBranch, "--search", `merged:>=${input.since}`,
      "--limit", "200", "--json", "headRefName,url"
    ]);
    const parsed = mergedPullRequestListSchema.safeParse(raw);
    if (!parsed.success) return null;
    const matched = parsed.data.find((pr) => branchSet.has(pr.headRefName));
    if (matched === undefined) return null;
    return `Pull request ${matched.url} (${matched.headRefName}) was merged into ${input.baseBranch}.`;
  };

  const checkCommits = async (): Promise<string | null> => {
    const uniqueCommits = [...new Set((input.commits ?? []).filter((sha) => sha.trim() !== ""))];
    if (uniqueCommits.length === 0) return null;
    const results = await Promise.all(uniqueCommits.map(async (sha): Promise<string | null> => {
      const raw = await runGhJson([
        "gh", "api", `repos/${repository}/compare/${encodeURIComponent(input.baseBranch)}...${encodeURIComponent(sha)}`
      ]);
      const parsed = compareStatusSchema.safeParse(raw);
      if (!parsed.success) return null;
      if (parsed.data.status !== "behind" && parsed.data.status !== "identical") return null;
      return `Commit ${sha.slice(0, 12)} is already merged into ${repository} ${input.baseBranch}.`;
    }));
    return results.find((entry) => entry !== null) ?? null;
  };

  const [closed, recordedPr, branchPr, commit] = await Promise.all([
    checkIssueClosed(),
    checkRecordedPr(),
    checkBranchPrs(),
    checkCommits()
  ]);
  return closed ?? recordedPr ?? branchPr ?? commit;
};
