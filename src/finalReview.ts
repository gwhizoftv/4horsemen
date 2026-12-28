import { agentSeat, type AcceptedSubmission, type CursorsState, type StartState } from "./state.js";
import { coordMergesPullRequest, type WorkflowStepId } from "./steps.js";

export const reviewEnabled = (start: StartState): boolean =>
  start.profile === "consensus" && start.finalReviewer !== undefined;

export function chooseReviewer(start: StartState, active: readonly string[], author: string) {
  const roster = start.originalRoster;
  const seat = roster.findIndex(id => agentSeat(id) === agentSeat(start.finalReviewer ?? "antigravity"));
  const ordered = seat < 0 ? roster : [...roster.slice(seat), ...roster.slice(0, seat)];
  const capable = start.reviewLaunchers ?? ["antigravity", "claude", "codex"];
  const peers = ordered.filter(id => agentSeat(id) !== agentSeat(author) && active.includes(id));
  const reviewer = peers.find(id => capable.includes(id));
  const excluded = peers.filter(id => !capable.includes(id));
  return { reviewer, excluded };
}

export type ReviewRound = {
  review: AcceptedSubmission & { report: NonNullable<AcceptedSubmission["report"]> };
  response?: AcceptedSubmission & { fix: NonNullable<AcceptedSubmission["fix"]> };
};

type Progress = {
  author: string;
  product: AcceptedSubmission;
  reviewer?: string;
  excluded: string[];
  history: ReviewRound[];
  step: "R6.final-review" | "R6.final-fix" | "R7.finalize";
  round: number | null;
  skipped?: string;
  blockers: string[];
  unreviewed: boolean;
};

/** Reconstruct the one chain rooted in the revision the voters actually saw. */
export function reviewProgress(start: StartState, state: CursorsState): Progress | undefined {
  if (!reviewEnabled(start)) return;
  const saved = state.finalReview;
  const decision = saved?.consensus ?? state.derived.consensus;
  const author = saved?.author ?? state.derived.implementationSelection?.reviser;
  if (!decision || !author) return;
  const citation = decision.inputs.find(input => input.kind === "revision");
  const original = state.accepted.find(s => s.stepId === "R6.revise" && s.agent === author &&
    s.round === decision.round && s.submissionSha === citation?.submissionSha && s.productPin === decision.consensusPin);
  if (!original || citation?.agent !== author || citation.productPin !== decision.consensusPin ||
      citation.path !== original.path || !state.activeRoster.includes(author) ||
      (state.derived.consensus && state.derived.consensus.consensusPin !== decision.consensusPin)) {
    throw new Error("Final review does not match the authorized revision");
  }
  const result: Progress = { author, product: original, ...chooseReviewer(start, state.activeRoster, author),
    history: [], step: "R7.finalize", round: null, blockers: [], unreviewed: false };
  for (let k = 1; k <= 3; k++) {
    const review = state.accepted.find(s => s.stepId === "R6.final-review" && s.round === k);
    if (!review) {
      if (saved?.skipped || !result.reviewer) {
        result.skipped = saved?.skipped ?? "no eligible independent reviewer";
      } else {
        result.step = "R6.final-review";
        result.round = k;
      }
      return result;
    }
    if (!review.report || review.report.pin !== result.product.productPin || !start.originalRoster.includes(review.agent) ||
        agentSeat(review.agent) === agentSeat(author))
      throw new Error("Final review has the wrong author or product pin");
    const entry: ReviewRound = { review: { ...review, report: review.report } };
    result.history.push(entry);
    result.unreviewed = false;
    result.blockers = review.report.findings.filter(f => f.severity === "blocking").map(f => f.id);
    if (!result.blockers.length) return result;
    const response = state.accepted.find(s => s.stepId === "R6.final-fix" && s.round === k);
    if (!response) {
      result.step = "R6.final-fix";
      result.round = k;
      return result;
    }
    const fix = response.fix;
    if (!fix || response.agent !== author || fix.agent !== author || fix.reviewSha !== review.submissionSha ||
        fix.responses.length !== review.report.findings.length ||
        !review.report.findings.every(f => fix.responses.some(r => r.id === f.id)) ||
        fix.basedOn[0] !== review.report.pin || fix.revisedBranchHead !== response.productPin ||
        fix.round !== k || fix.issueSessionId !== start.issueSessionId || fix.issue !== start.issue)
      throw new Error("Final review response does not match the reviewed revision");
    entry.response = { ...response, fix };
    result.product = response;
    result.blockers = result.blockers.filter(id => !fix.responses.some(r => r.id === id && r.disposition === "fixed"));
    result.unreviewed = response.productPin !== review.report.pin;
  }
  return result;
}

export const afterConsensus = (start: StartState, state: CursorsState, from: WorkflowStepId) => {
  const progress = reviewProgress(start, state);
  return { type: "advance-step" as const, from, to: progress?.step ?? "R7.finalize", round: progress?.round ?? null };
};

export function allowMerge(start: StartState, state: CursorsState): boolean {
  const result = reviewProgress(start, state);
  return coordMergesPullRequest(start.prPolicy) && !result?.unreviewed && !result?.blockers.length;
}

const safeText = (text: string) => text.replaceAll("@", "@\u200b").replaceAll("<", "&lt;").replace(/[\r\n]/g, " ");
const shorten = (text: string, limit: number) =>
  text.length <= limit ? text : text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";

export function reviewSummary(start: StartState, state: CursorsState): string {
  if (!reviewEnabled(start)) return "";
  const p = reviewProgress(start, state);
  if (!p) return state.activeRoster.length === 1 ? "Final review skipped (no independent reviewer)." : "";
  const last = p.history.at(-1);
  const preferred = start.finalReviewer!;
  const selected = p.step === "R6.final-review" ? p.reviewer : last?.review.agent;
  const reason = agentSeat(preferred) === agentSeat(p.author) ? "wrote the revision"
    : state.activeRoster.some(a => agentSeat(a) === agentSeat(preferred)) ? "cannot report a session change" : "is inactive";
  const rejected = p.blockers.map(id => {
    const reply = last?.response?.fix.responses.find(r => r.id === id);
    return id + " (" + (reply ? "rejected, " + shorten(safeText(reply.reason), 120) : "unanswered") + ")";
  });
  return [
    p.blockers.length ? `**Unresolved blocking findings** ${rejected.join(", ")} at ${last?.review.report.pin}.` : "",
    p.unreviewed ? `**Last fix unreviewed** ${p.product.productPin}.` : "",
    p.skipped ? `Final review skipped (${p.skipped}).` :
      p.step === "R7.finalize" ? `Final review by ${last?.review.agent} completed in ${p.history.length} round(s).` :
      `Final review round ${p.round} with ${p.step === "R6.final-fix" ? last?.review.agent : p.reviewer}.`,
    selected && agentSeat(selected) !== agentSeat(preferred) ? `Selected ${selected} because ${preferred} ${reason}.` : "",
    p.excluded.length ? `No session identity from ${p.excluded.join(", ")}.` : "",
    p.step === "R6.final-review" ? [
      state.finalReview?.wait ? `Waiting for ${state.finalReview.wait}.` : "",
      `To skip, run coord skip-final-review --issue ${start.issue}.`
    ].filter(Boolean).join(" ") : ""
  ].filter(Boolean).join("\n");
}

export function reviewComment(start: StartState, state: CursorsState, repo: string, marker: string): string {
  const link = (s: AcceptedSubmission) => `[\`${s.submissionSha.slice(0, 10)}\`](https://github.com/${repo}/blob/${s.submissionSha}/${s.path})`;
  const sections = [reviewSummary(start, state), marker];
  const details: string[] = [];
  for (const { review, response } of reviewProgress(start, state)?.history ?? []) {
    sections.push(`### Round ${review.round} · ${review.agent} · ${review.report.verdict}\nReviewed \`${review.report.pin}\` · review ${link(review)}` +
      (response ? ` · ${response.agent} response ${link(response)} · result \`${response.productPin}\`` : ""));
    if (!review.report.findings.length) sections.push("No findings.");
    for (const f of review.report.findings) {
      const reply = response?.fix.responses.find(r => r.id === f.id);
      sections.push(`- \`${f.id}\` · ${f.severity} · ${reply?.disposition ?? "unanswered"}`);
      const prose = safeText([`${f.file}:${f.line}`, f.rule, f.failure, reply?.reason].filter(Boolean).join(" — "));
      details.push(`Round ${review.round} · \`${f.id}\` — ${prose}`);
    }
  }
  const compact = sections.join("\n\n");
  const full = [compact, ...details].join("\n\n");
  if (full.length <= 60_000) return full;
  const budget = Math.max(0, Math.floor((59_800 - compact.length) / details.length) - 4);
  return [compact, "See the linked documents for full text.", ...details.map(s => shorten(s, budget))].join("\n\n");
}
