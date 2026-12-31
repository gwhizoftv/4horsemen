import { ballotBatchKindForStep } from "./ballotPublication.js";
import { finalAuthority, nextFinalReview } from "./finalReview.js";
import {
  matchingReviewVerification,
  reviewVerificationEnabled,
  type CursorsState,
  type ReviewVerificationRecord,
  type StartState
} from "./state.js";
import {
  STEP_DEFINITIONS,
  isBallotStep,
  isProductWorkStep,
  roundForStep,
  participantsForStep,
  stepsForProfile,
  type EvidenceObservation,
  type MachineDecision,
  type WorkflowProfile,
  type WorkflowStepId
} from "./steps.js";

export type MachineInput = {
  start: StartState;
  cursors: CursorsState;
  observations?: readonly EvidenceObservation[];
};

const globalOrder: readonly WorkflowStepId[] = [
  "R1.join",
  "R2.plan",
  "R3.review",
  "R3.plan-ballot",
  "R3.plan-revise",
  "R3.plan-verify",
  "R4.implement",
  "R5.compare",
  "R5.compare-ballot",
  "R6.revise",
  "R6.ballot",
  "R6.follow-up",
  "R6.final-review",
  "R6.final-fix",
  "R7.finalize"
];

const effectiveProfile = (start: StartState, cursors: CursorsState): WorkflowProfile =>
  cursors.derived.consensus?.round === start.maxRevisionRounds || finalAuthority(cursors) !== null
    ? "consensus" : cursors.activeRoster.length === 1 ? "solo" : start.profile;

const normalizeCurrentStep = (
  current: WorkflowStepId,
  profile: WorkflowProfile
): WorkflowStepId | null => {
  const sequence = stepsForProfile(profile);
  if (sequence.includes(current)) return current;
  const currentRank = globalOrder.indexOf(current);
  return sequence.find((step) => globalOrder.indexOf(step) > currentRank) ?? null;
};

const nextStep = (current: WorkflowStepId, profile: WorkflowProfile): WorkflowStepId | null => {
  const sequence = stepsForProfile(profile);
  const index = sequence.indexOf(current);
  return index < 0 ? normalizeCurrentStep(current, profile) : (sequence[index + 1] ?? null);
};

const hasAccepted = (cursors: CursorsState, stepId: WorkflowStepId, agent: string, round: number | null): boolean =>
  cursors.accepted.some(
    (submission) => submission.stepId === stepId && submission.agent === agent && submission.round === round
  );

const hasResponse = (cursors: CursorsState, stepId: WorkflowStepId, agent: string, round: number | null): boolean =>
  cursors.acceptedResponses.some(
    (response) => response.stepId === stepId && response.agent === agent && response.round === round
  );

const hasPublishedBatch = (cursors: CursorsState, stepId: WorkflowStepId, round: number | null): boolean => {
  if (!isBallotStep(stepId)) return true;
  const kind = ballotBatchKindForStep(stepId);
  const closed = cursors.activeRoster.map((agent) =>
    cursors.acceptedResponses.find(
      (response) => response.stepId === stepId && response.agent === agent && response.round === round
    )
  );
  if (closed.some((response) => response === undefined)) return false;
  return cursors.ballotBatches.some((batch) => {
    if (batch.kind !== kind || batch.round !== round || batch.status !== "published") return false;
    if (!sameRoster(batch.activeRoster, cursors.activeRoster)) return false;
    if (batch.responses.length !== closed.length) return false;
    return closed.every((response, index) => {
      const entry = batch.responses[index];
      return (
        response !== undefined &&
        entry !== undefined &&
        entry.agent === response.agent &&
        entry.actionId === response.actionId &&
        entry.responseSha256 === response.responseSha256
      );
    });
  });
};

const sameRoster = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((agent, index) => agent === right[index]);

const needsPlanSelectionDerive = (cursors: CursorsState, profile: WorkflowProfile): boolean =>
  profile !== "solo" &&
  (cursors.derived.planSelection === null ||
    !cursors.activeRoster.includes(cursors.derived.planSelection.selectedAgents[0] ?? "") ||
    !sameRoster(cursors.derived.planSelection.activeRoster, cursors.activeRoster));

const needsImplementationSelectionDerive = (cursors: CursorsState): boolean =>
  cursors.derived.implementationSelection === null ||
  !sameRoster(cursors.derived.implementationSelection.activeRoster, cursors.activeRoster);

const needsConsensusDerive = (cursors: CursorsState, round: number): boolean =>
  cursors.derived.consensus === null ||
  cursors.derived.consensus.round !== round ||
  !sameRoster(cursors.derived.consensus.activeRoster, cursors.activeRoster);

/** Objectors of a capped third revision who have not filed their follow-up issue. */
const pendingFollowUps = (cursors: CursorsState): string[] => {
  const conclusion = cursors.derived.consensus;
  return (conclusion?.objectors ?? []).filter((agent) => !cursors.accepted.some((submission) =>
    submission.stepId === "R6.follow-up" && submission.round === conclusion!.round && submission.agent === agent &&
    submission.followUp?.revisionCommitSha === conclusion!.consensusPin));
};

/** Bound full-suite verification record for the current R6.ballot revision, or undefined when missing/mismatched. */
const activeRevisionVerification = (
  start: StartState,
  cursors: CursorsState,
  round: number
): ReviewVerificationRecord | undefined => {
  const reviser = cursors.derived.implementationSelection?.reviser;
  const revision = cursors.accepted.find((submission) =>
    submission.stepId === "R6.revise" && submission.round === round &&
    submission.agent === reviser && submission.productPin !== undefined
  );
  if (revision?.productPin === undefined) return undefined;
  const current = cursors.reviewVerification?.current;
  if (
    current?.kind === "revision" &&
    current.round === round &&
    current.productPin === revision.productPin &&
    current.submissionSha === revision.submissionSha
  ) {
    return matchingReviewVerification(start, cursors, {
      productPin: current.productPin,
      policyDigest: current.policyDigest,
      submissionSha: current.submissionSha,
      round
    }) ?? matchingReviewVerification(start, cursors, {
      productPin: current.productPin,
      policyDigest: current.policyDigest,
      status: "passed"
    });
  }
  // Post-drop ballot replay keeps the agreed consensus pin verified without re-binding.
  if (
    cursors.derived.consensus?.round === round &&
    cursors.derived.consensus.consensusPin === revision.productPin
  ) {
    return matchingReviewVerification(start, cursors, {
      productPin: revision.productPin,
      status: "passed"
    });
  }
  return undefined;
};

/** Matching passing verification for an R6.final-review / final-fix pin before R7.finalize. */
const verifiedFinalPin = (start: StartState, cursors: CursorsState, pin: string): ReviewVerificationRecord | undefined => {
  const current = cursors.reviewVerification?.current;
  if (current?.productPin === pin) {
    return matchingReviewVerification(start, cursors, {
      productPin: pin,
      policyDigest: current.policyDigest,
      status: "passed"
    });
  }
  return matchingReviewVerification(start, cursors, { productPin: pin, status: "passed" });
};

/**
 * The step owed after consensus and its follow-up filings. The run loop uses
 * the same answer when it persists a decision, so recovery at that boundary
 * cannot take a different route. Null means the review history is unusable.
 */
export const postConsensusStep = (
  start: StartState, cursors: CursorsState
): { stepId: WorkflowStepId; round: number | null } | null => {
  const next = nextFinalReview(start, cursors);
  if (next === null || next.type === "finalize") return { stepId: "R7.finalize", round: null };
  if (next.type === "wait") return null;
  return { stepId: next.type === "review" ? "R6.final-review" : "R6.final-fix", round: next.round };
};

const enterPostConsensus = (start: StartState, cursors: CursorsState): readonly MachineDecision[] => {
  const next = postConsensusStep(start, cursors);
  return next === null ? [{ type: "wait", reason: "the final review history is inconsistent" }]
    : [{ type: "advance-step", from: cursors.issueCursor.stepId, to: next.stepId, round: next.round }];
};

export const decide = (input: MachineInput): readonly MachineDecision[] => {
  const { start, cursors } = input;
  if (cursors.abandoned) return [{ type: "wait", reason: "workflow was abandoned" }];
  if (cursors.completed) return [{ type: "wait", reason: "workflow is complete" }];
  if (cursors.paused) return [{ type: "wait", reason: "workflow is paused" }];

  // A request is not a ready signal. Serialize competing requests before any
  // source-step advancement, independent of observation arrival order.
  if (cursors.pendingAmendment == null && isProductWorkStep(cursors.issueCursor.stepId)) {
    for (const agent of cursors.activeRoster) {
      const proposal = input.observations?.find((item) => item.agent === agent && item.status === "satisfied" &&
        item.amendmentRequest !== undefined && item.actionId === cursors.agents[agent]?.actionId &&
        cursors.agents[agent]?.stepId === cursors.issueCursor.stepId);
      if (proposal?.amendmentRequest !== undefined) return [{
        type: "begin-amendment", agent, submissionSha: proposal.submissionSha, request: proposal.amendmentRequest
      }];
    }
  }

  const decisions: MachineDecision[] = [];
  for (const observation of input.observations ?? []) {
    if (!cursors.activeRoster.includes(observation.agent)) continue;
    const cursor = cursors.agents[observation.agent];
    if (cursor === undefined || cursor.actionId !== observation.actionId) continue;
    if (observation.status === "retry") {
      decisions.push({ type: "retry-verification", agent: observation.agent, outstanding: observation.outstanding });
    } else if (observation.status === "rejected") {
      decisions.push({ type: "reissue-action", agent: observation.agent, outstanding: observation.outstanding });
    } else if (observation.responseSha256 !== undefined && observation.rationale !== undefined) {
      decisions.push({
        type: "accept-response",
        agent: observation.agent,
        responseSha256: observation.responseSha256,
        rationale: observation.rationale,
        ...(observation.requiredChanges === undefined ? {} : { requiredChanges: observation.requiredChanges }),
        ...(observation.disposition === undefined ? {} : { disposition: observation.disposition }),
        ...(observation.choice === undefined ? {} : { choice: observation.choice })
      });
    } else {
      decisions.push({
        type: "accept-submission",
        agent: observation.agent,
        submissionSha: observation.submissionSha,
        ...(observation.productPin === undefined ? {} : { productPin: observation.productPin }),
        ...(observation.disposition === undefined ? {} : { disposition: observation.disposition }),
        ...(observation.approvedPaths === undefined ? {} : { approvedPaths: observation.approvedPaths }),
        ...(observation.choice === undefined ? {} : { choice: observation.choice }),
        ...(observation.checkProposal === undefined ? {} : { checkProposal: observation.checkProposal }),
        ...(observation.policyDigest === undefined ? {} : { policyDigest: observation.policyDigest }),
        ...(observation.checkResults === undefined ? {} : { checkResults: observation.checkResults }),
        ...(observation.followUp === undefined ? {} : { followUp: observation.followUp }),
        ...(observation.finalReview === undefined ? {} : { finalReview: observation.finalReview }),
        ...(observation.finalFix === undefined ? {} : { finalFix: observation.finalFix })
      });
    }
  }
  if (decisions.length > 0) return decisions;
  if (cursors.issueCursor.stepId === "R4.amend-ballot") {
    const pending = cursors.pendingAmendment ?? null;
    if (pending === null || !sameRoster(pending.activeRoster, cursors.activeRoster)) {
      return [{ type: "wait", reason: "amendment request is missing or its roster changed" }];
    }
    const round = pending.sequence;
    const complete = cursors.activeRoster.every((agent) => hasResponse(cursors, "R4.amend-ballot", agent, round));
    if (complete) {
      if (!hasPublishedBatch(cursors, "R4.amend-ballot", round)) {
        if (cursors.ballotBatches.some((batch) => batch.kind === "amendment-ballot-batch" &&
          batch.round === round && batch.status === "pending" && sameRoster(batch.activeRoster, cursors.activeRoster))) {
          return [{ type: "wait", reason: "ballot evidence publication pending" }];
        }
        return [{ type: "publish-ballot-batch", stepId: "R4.amend-ballot", round }];
      }
      return [{ type: "resolve-amendment", approved: cursors.acceptedResponses
        .filter((response) => response.stepId === "R4.amend-ballot" && response.round === round && cursors.activeRoster.includes(response.agent))
        .every((response) => response.disposition === "approve") }];
    }
    return cursors.activeRoster.filter((agent) => !hasResponse(cursors, "R4.amend-ballot", agent, round) &&
      (cursors.agents[agent]?.actionId === null || cursors.agents[agent]?.stepId !== "R4.amend-ballot"))
      .map((agent) => ({ type: "prepare-action", agent, stepId: "R4.amend-ballot", round }));
  }
  const terminalQuestion = cursors.ownerQuestion !== null &&
    cursors.ownerQuestion.round === start.maxRevisionRounds && cursors.issueCursor.stepId === "R6.ballot" &&
    cursors.issueCursor.round === start.maxRevisionRounds;
  if (terminalQuestion && hasPublishedBatch(cursors, "R6.ballot", start.maxRevisionRounds) &&
    cursors.accepted.some((submission) => submission.stepId === "R6.revise" &&
      submission.round === start.maxRevisionRounds && submission.productPin !== undefined &&
      submission.agent === cursors.derived.implementationSelection?.reviser)) {
    return [{ type: "retire-terminal-question", questionId: cursors.ownerQuestion!.id }];
  }
  // Finish missing terminal evidence without erasing an old question or re-voting.
  if (cursors.ownerQuestion !== null && !terminalQuestion) {
    return [
      {
        type: "owner-action-required",
        reason: `${cursors.ownerQuestion.kind} at revision round ${cursors.ownerQuestion.round}`,
        kind: cursors.ownerQuestion.kind,
        round: cursors.ownerQuestion.round,
        allowedAnswers: cursors.ownerQuestion.allowedAnswers
      }
    ];
  }

  if (cursors.issueCursor.stepId === "R6.follow-up") {
    const conclusion = cursors.derived.consensus;
    if (conclusion === null || conclusion.round !== start.maxRevisionRounds ||
      !sameRoster(conclusion.activeRoster, cursors.activeRoster) || !hasPublishedBatch(cursors, "R6.ballot", conclusion.round)) {
      return [{ type: "wait", reason: "published final revision decision is missing or stale" }];
    }
    const pending = pendingFollowUps(cursors);
    if (pending.length === 0) return enterPostConsensus(start, cursors);
    const orders: MachineDecision[] = pending.filter((agent) => cursors.agents[agent]?.actionId == null ||
      cursors.agents[agent]?.stepId !== "R6.follow-up").map((agent) =>
      ({ type: "prepare-action", agent, stepId: "R6.follow-up", round: conclusion.round }));
    return orders.length > 0 ? orders : [{ type: "wait", reason: "waiting for objectors to file follow-up issues" }];
  }

  // Decided before the profile below: one surviving agent must not skip a
  // review or answer that the agreed change still owes.
  if (cursors.issueCursor.stepId === "R6.final-review" || cursors.issueCursor.stepId === "R6.final-fix") {
    const { stepId, round } = cursors.issueCursor;
    const conclusion = cursors.derived.consensus;
    if (conclusion === null || !sameRoster(conclusion.activeRoster, cursors.activeRoster) ||
      !hasPublishedBatch(cursors, "R6.ballot", conclusion.round) || pendingFollowUps(cursors).length > 0) {
      return [{ type: "wait", reason: "published consensus or its follow-up filings are missing or stale" }];
    }
    const owed = nextFinalReview(start, cursors);
    const next = postConsensusStep(start, cursors);
    if (next?.stepId !== stepId || next.round !== round || owed === null || owed.type === "finalize" || owed.type === "wait") {
      if (reviewVerificationEnabled(start) && owed?.type === "finalize" && verifiedFinalPin(start, cursors, owed.pin) === undefined) {
        return [{ type: "wait", reason: `waiting for coordinator verification of ${owed.pin.slice(0, 12)}` }];
      }
      return enterPostConsensus(start, cursors);
    }
    const cursor = cursors.agents[owed.agent];
    return cursor?.actionId == null || cursor.stepId !== stepId
      ? [{ type: "prepare-action", agent: owed.agent, stepId, round }]
      : [{ type: "wait", reason: `waiting for ${owed.agent}` }];
  }

  const profile = effectiveProfile(start, cursors);
  const current = cursors.issueCursor.stepId;
  const normalized = normalizeCurrentStep(current, profile);
  if (normalized === null) return [{ type: "advance-step", from: current, to: null, round: null }];
  if (normalized !== current) {
    const round = roundForStep(normalized, cursors.issueCursor.round);
    return [{ type: "advance-step", from: current, to: normalized, round }];
  }

  if (["R3.plan-revise", "R3.plan-verify", "R4.implement"].includes(current) && needsPlanSelectionDerive(cursors, profile)) {
    return [{ type: "wait", reason: "canonical plan selection is missing or stale" }];
  }
  if ((current === "R6.revise" || current === "R6.ballot") && needsImplementationSelectionDerive(cursors) &&
    !(current === "R6.ballot" && (cursors.derived.consensus?.round === start.maxRevisionRounds || finalAuthority(cursors) !== null))) {
    return [{ type: "wait", reason: "canonical implementation selection is missing or stale" }];
  }
  if (
    current === "R7.finalize" &&
    profile === "consensus" &&
    (cursors.derived.consensus === null ||
      !sameRoster(cursors.derived.consensus.activeRoster, cursors.activeRoster)) &&
    !cursors.accepted.some(
      (submission) =>
        submission.stepId === "R7.finalize" && cursors.activeRoster.includes(submission.agent)
    )
  ) {
    return [{ type: "wait", reason: "canonical consensus decision is missing" }];
  }
  if (current === "R7.finalize" && profile === "reviewed" && needsPlanSelectionDerive(cursors, profile)) {
    return [{ type: "wait", reason: "canonical plan selection is missing or stale" }];
  }

  const designated =
    current === "R4.implement" || current === "R3.plan-revise"
      ? profile === "solo"
        ? cursors.activeRoster[0]
        : cursors.derived.planSelection?.selectedAgents[0]
      : current === "R6.revise"
        ? cursors.derived.implementationSelection?.reviser
        : current === "R7.finalize"
          ? profile === "consensus"
            ? finalAuthority(cursors)?.author ?? cursors.derived.implementationSelection?.reviser
            : profile === "reviewed"
              ? cursors.derived.planSelection?.selectedAgents[0]
              : cursors.activeRoster[0]
        : cursors.activeRoster[0];
  const participants = participantsForStep(current, profile, cursors.activeRoster, designated);
  const round = roundForStep(current, cursors.issueCursor.round);
  if (current === "R3.plan-revise" || current === "R3.plan-verify") {
    const author = cursors.derived.planSelection!.selectedAgents[0]!;
    const source = (round ?? 1) - (current === "R3.plan-revise" ? 1 : 0);
    if (!(source === 0 ? hasAccepted(cursors, "R2.plan", author, null) : hasAccepted(cursors, "R3.plan-revise", author, source))) {
      return [{ type: "wait", reason: "the selected author's plan is missing" }];
    }
    if (!hasPublishedBatch(cursors, "R3.plan-ballot", null)) {
      return [{ type: "wait", reason: "the published plan ballot is missing or stale" }];
    }
    for (let prior = 1; prior < (round ?? 1); prior++) {
      if (!hasPublishedBatch(cursors, "R3.plan-verify", prior)) {
        return [{ type: "wait", reason: "earlier plan verification feedback is missing or stale" }];
      }
    }
  }
  const complete = participants.every((agent) =>
    isBallotStep(current) ? hasResponse(cursors, current, agent, round) : hasAccepted(cursors, current, agent, round)
  );

  if (complete) {
    if (isBallotStep(current) && !hasPublishedBatch(cursors, current, round)) {
      const pending = cursors.ballotBatches.some(
        (batch) =>
          batch.status === "pending" &&
          batch.kind === ballotBatchKindForStep(current) && batch.round === round &&
          sameRoster(batch.activeRoster, cursors.activeRoster)
      );
      if (pending) return [{ type: "wait", reason: "ballot evidence publication pending" }];
      return [{ type: "publish-ballot-batch", stepId: current, round }];
    }

    if (current === "R3.plan-verify") {
      const votes = cursors.acceptedResponses.filter((vote) =>
        vote.stepId === current && vote.round === round && participants.includes(vote.agent));
      const escalate = votes.some((vote) => vote.disposition === "escalate");
      const revise = votes.some((vote) => vote.disposition === "revise");
      const currentRound = round ?? 1;
      const atLimit = currentRound >= start.maxRevisionRounds;
      if (escalate || (revise && atLimit)) {
        return [{
          type: "owner-action-required",
          reason: escalate ? "plan verification requested owner guidance" : "plan revision limit reached",
          kind: escalate ? "plan-ballot-escalation" : "plan-revision-limit",
          round: currentRound,
          allowedAnswers: atLimit ? ["retry", "abandon"] : ["retry", "revise", "abandon"]
        }];
      }
      if (revise) return [{ type: "advance-step", from: current, to: "R3.plan-revise", round: currentRound + 1 }];
      if (!votes.every((vote) => vote.disposition === "approve")) {
        return [{ type: "wait", reason: "plan verification is incomplete" }];
      }
    }

    if (current === "R6.ballot") {
      const ballots = cursors.acceptedResponses.filter(
        (response) => response.stepId === current && response.round === round && participants.includes(response.agent)
      );
      const currentRound = round ?? 1;
      if (currentRound < start.maxRevisionRounds && ballots.some((ballot) => ballot.disposition === "escalate")) {
        return [
          {
            type: "owner-action-required",
            reason: `consensus ballot round ${currentRound} requested escalation`,
            kind: "ballot-escalation",
            round: currentRound,
            allowedAnswers: ["retry", "revise", "abandon"]
          }
        ];
      }
      if (reviewVerificationEnabled(start)) {
        const verification = activeRevisionVerification(start, cursors, currentRound);
        if (verification === undefined || verification.status === "pending" || verification.status === "baseline-failed") {
          return [{ type: "wait", reason: `waiting for coordinator verification of revision round ${currentRound}` }];
        }
        if (verification.status === "failed") {
          if (currentRound < start.maxRevisionRounds) {
            return [{ type: "advance-step", from: current, to: "R6.revise", round: currentRound + 1 }];
          }
          return [{ type: "wait", reason: `coordinator verification failed on revision round ${currentRound}` }];
        }
      }
      if (currentRound === start.maxRevisionRounds) {
        if (needsConsensusDerive(cursors, round!)) return [{ type: "derive-consensus", round: round! }];
        return cursors.derived.consensus?.algorithm === "revision-limit-active-roster-v1"
          ? [{ type: "advance-step", from: current, to: "R6.follow-up", round }]
          : enterPostConsensus(start, cursors);
      }
      if (ballots.some((ballot) => ballot.disposition === "revise")) {
        return [{ type: "advance-step", from: current, to: "R6.revise", round: currentRound + 1 }];
      }
      if (needsConsensusDerive(cursors, currentRound)) {
        return [{ type: "derive-consensus", round: currentRound }];
      }
      return enterPostConsensus(start, cursors);
    }

    if (current === "R3.plan-ballot" && needsPlanSelectionDerive(cursors, profile)) {
      return [{ type: "derive-plan-selection" }];
    }
    if (current === "R5.compare-ballot" && needsImplementationSelectionDerive(cursors)) {
      return [{ type: "derive-implementation-selection" }];
    }

    const next = nextStep(current, profile);
    const nextRound = next === null ? null : roundForStep(next, round);
    return [{ type: "advance-step", from: current, to: next, round: nextRound }];
  }

  for (const agent of participants) {
    if (isBallotStep(current) ? hasResponse(cursors, current, agent, round) : hasAccepted(cursors, current, agent, round)) {
      continue;
    }
    const cursor = cursors.agents[agent];
    if (cursor === undefined || cursor.status === "dropped") continue;
    if (cursor.actionId === null || cursor.stepId !== current) {
      decisions.push({ type: "prepare-action", agent, stepId: current, round });
    }
  }

  return decisions.length > 0 ? decisions : [{ type: "wait", reason: `waiting for ${STEP_DEFINITIONS[current].gateId}` }];
};
