import type { FinalFixRecord, FinalReviewFinding, FinalReviewRecord } from "./protocol.js";
import { FINAL_REVIEW_ROUNDS } from "./protocol.js";
import { agentSeat } from "./state.js";
import type { AcceptedSubmission, CursorsState, FinalAuthority, StartState } from "./state.js";
import { STEP_DEFINITIONS, coordMergesPullRequest } from "./steps.js";

/**
 * Rules for the independent review of the final change, derived only from
 * persisted evidence. The machine, run loop, owner controls and reports all ask
 * here so that recovery, cleanup and publication cannot disagree.
 */

/** Runs started before this feature have no frozen preference and never enter it. */
export const finalReviewEnabled = (start: Pick<StartState, "profile" | "finalReviewer">): boolean =>
  start.profile === "consensus" && start.finalReviewer !== undefined;

/**
 * Harnesses that report which session is running, so coord can prove a restart
 * replaced it. Grok (including a legacy Cursor seat), OpenCode and Muse cannot.
 */
const SESSION_REPORTING_SEATS: ReadonlySet<string> = new Set(["codex", "claude", "antigravity"]);

export type ReviewerSelection = { agent: string | null; passedOver: { agent: string; reason: string }[] };

/** First eligible seat, scanning the saved roster cyclically from the preferred one. */
export const selectFinalReviewer = (
  start: Pick<StartState, "originalRoster" | "finalReviewer">,
  cursors: Pick<CursorsState, "activeRoster">,
  author: string
): ReviewerSelection => {
  const roster = start.originalRoster;
  const preferred = roster.findIndex((id) => agentSeat(id) === agentSeat(start.finalReviewer ?? ""));
  const passedOver: ReviewerSelection["passedOver"] = preferred >= 0 || start.finalReviewer === undefined ? []
    : [{ agent: start.finalReviewer, reason: "is not part of this issue" }];
  for (let offset = 0; offset < roster.length; offset += 1) {
    const agent = roster[(Math.max(preferred, 0) + offset) % roster.length]!;
    if (agentSeat(agent) === agentSeat(author)) passedOver.push({ agent, reason: "wrote the final change" });
    else if (!cursors.activeRoster.includes(agent)) passedOver.push({ agent, reason: "was dropped" });
    else if (!SESSION_REPORTING_SEATS.has(agentSeat(agent))) {
      passedOver.push({ agent, reason: "cannot report which session is running" });
    } else return { agent, passedOver };
  }
  return { agent: null, passedOver };
};

type ReviewSubmission = AcceptedSubmission & { finalReview: FinalReviewRecord };
type FixSubmission = AcceptedSubmission & { finalFix: FinalFixRecord; productPin: string };
export type FinalReviewRound = { round: number; review: ReviewSubmission; fix: FixSubmission | null };
export type FinalReviewChain = {
  /** The product authorized so far: the agreed revision, then the last accepted fix. */
  pin: string;
  rounds: FinalReviewRound[];
  inconsistent: string | null;
};

export const blockersOf = (review: FinalReviewRecord): FinalReviewFinding[] =>
  review.findings.filter((finding) => finding.severity === "blocking");

export const finalAuthority = (cursors: Pick<CursorsState, "finalReview">): FinalAuthority | null =>
  cursors.finalReview?.authority ?? null;

/**
 * Follow accepted reviews and answers from the agreed revision. Every link must
 * name its predecessor; an accepted record left over means the history does not
 * describe one product line, and nothing may be authorized from it.
 */
export const finalReviewChain = (
  start: Pick<StartState, "issue">, cursors: Pick<CursorsState, "finalReview" | "accepted">
): FinalReviewChain | null => {
  const authority = finalAuthority(cursors);
  if (authority === null) return null;
  const records = cursors.accepted.filter((entry) => entry.stepId === "R6.final-review" || entry.stepId === "R6.final-fix");
  const expectedPath = (entry: AcceptedSubmission): boolean =>
    entry.path === STEP_DEFINITIONS[entry.stepId].requiredPath(start.issue, entry.agent, entry.round);
  const rounds: FinalReviewRound[] = [];
  let pin = authority.consensus.consensusPin;
  let used = 0;
  for (let round = 1; round <= FINAL_REVIEW_ROUNDS; round += 1) {
    const review = records.find((entry): entry is ReviewSubmission => entry.stepId === "R6.final-review" &&
      entry.round === round && entry.agent !== authority.author && entry.finalReview?.reviewedSha === pin && expectedPath(entry));
    if (review === undefined) break;
    const answer = { round, review, fix: null as FixSubmission | null };
    rounds.push(answer);
    used += 1;
    if (blockersOf(review.finalReview).length === 0) break;
    const parent = pin;
    const fix = records.find((entry): entry is FixSubmission => entry.stepId === "R6.final-fix" && entry.round === round &&
      entry.agent === authority.author && entry.productPin !== undefined && entry.finalFix?.parentSha === parent &&
      entry.finalFix.reviewSubmissionSha === review.submissionSha && expectedPath(entry));
    if (fix === undefined) break;
    answer.fix = fix;
    used += 1;
    pin = fix.productPin;
  }
  return { pin, rounds, inconsistent: used === records.length ? null
    : "accepted final reviews and fixes do not form one product history" };
};

export type FinalReviewNext =
  | { type: "wait"; reason: string }
  | { type: "review" | "fix"; agent: string; round: number; pin: string }
  /** `skip` explains a review that was due but cannot run, until it is recorded. */
  | { type: "finalize"; pin: string; skip: string | null };

/** What the run owes after consensus. Null keeps the sequence without a final review. */
export const nextFinalReview = (start: StartState, cursors: CursorsState): FinalReviewNext | null => {
  const authority = finalAuthority(cursors);
  const chain = finalReviewEnabled(start) ? finalReviewChain(start, cursors) : null;
  if (authority === null || chain === null) return null;
  if (chain.inconsistent !== null) return { type: "wait", reason: chain.inconsistent };
  const last = chain.rounds.at(-1);
  if (last !== undefined && blockersOf(last.review.finalReview).length > 0 && last.fix === null) {
    // An owed answer comes first, even after a skip: objections are never dropped silently.
    return { type: "fix", agent: authority.author, round: last.round, pin: chain.pin };
  }
  const done = last !== undefined && (last.fix === null || last.round === FINAL_REVIEW_ROUNDS);
  if (done || cursors.finalReview?.skipped != null) return { type: "finalize", pin: chain.pin, skip: null };
  const { agent, passedOver } = selectFinalReviewer(start, cursors, authority.author);
  if (agent === null) {
    return { type: "finalize", pin: chain.pin,
      skip: `no eligible reviewer: ${passedOver.map((entry) => `${entry.agent} ${entry.reason}`).join("; ")}` };
  }
  return { type: "review", agent, round: (last?.round ?? 0) + 1, pin: chain.pin };
};

export type FinalReviewOutcome = {
  chain: FinalReviewChain | null;
  /** Blockers of the last review that were rejected or never answered. */
  disputed: { round: number; finding: FinalReviewFinding; explanation: string | null }[];
  /** Product work accepted after the last review saw the code. */
  unreviewed: { from: string; to: string } | null;
  skipped: string | null;
  /** Coord may merge under the configured policy; false always means a draft and owner merge. */
  merges: boolean;
  warnings: string[];
};

/**
 * One effective merge decision for opening, retrying, merging and reporting. A
 * later clean review of the whole change clears earlier objections; a disputed
 * blocker or an unreviewed fix always needs the owner.
 */
export const finalReviewOutcome = (start: StartState, cursors: CursorsState): FinalReviewOutcome => {
  const chain = finalReviewEnabled(start) ? finalReviewChain(start, cursors) : null;
  const last = chain?.rounds.at(-1);
  const blockers = last === undefined ? [] : blockersOf(last.review.finalReview);
  const disputed = last === undefined ? [] : blockers.flatMap((finding) => {
    const answer = last.fix?.finalFix.dispositions.find((entry) => entry.id === finding.id);
    return answer?.disposition === "fixed" ? []
      : [{ round: last.round, finding, explanation: answer?.explanation ?? null }];
  });
  const reviewed = last?.review.finalReview.reviewedSha;
  const unreviewed = chain !== null && reviewed !== undefined && chain.pin !== reviewed
    ? { from: reviewed, to: chain.pin } : null;
  const skipped = cursors.finalReview?.skipped?.reason ?? null;
  const warnings = [
    ...(chain?.inconsistent == null ? [] : [`The final review history is inconsistent: ${chain.inconsistent}.`]),
    ...disputed.map(({ round, finding, explanation }) =>
      `Review ${round} blocker ${finding.id} is ${explanation === null ? "unanswered" : "disputed by the author"}.`),
    ...(unreviewed === null ? []
      : [`Changes from ${unreviewed.from.slice(0, 12)} to ${unreviewed.to.slice(0, 12)} were made after the last review and have not been reviewed.`])
  ];
  return { chain, disputed, unreviewed, skipped, warnings,
    merges: coordMergesPullRequest(start.prPolicy) && warnings.length === 0 };
};
