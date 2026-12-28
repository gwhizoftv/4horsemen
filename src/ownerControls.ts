import { randomUUID } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { clearCompletion } from "./action.js";
import { finalAuthority, finalReviewEnabled, nextFinalReview } from "./finalReview.js";
import { clearAgentResponse } from "./ballotResponse.js";
import { agentResponsePath, agentRuntimePaths, type IssueRuntimePaths } from "./paths.js";
import { computeConsensusDerived, computeImplementationSelectionDerived, computePlanSelectionDerived,
  derivedDecisionJournalDetails, selectedPlanInputs, selectionsHold } from "./runLoop.js";
import { appendJournal, cursorsStateSchema, dropAgent, enqueueOwnerGuidance, mutateCursorsState,
  readStartState, replaceCursor, resetOwnerGuidance, setPaused, releaseHold,
  type BallotBatch, type CursorsState } from "./state.js";
import { DEFAULT_MAX_REVISION_ROUNDS, STEP_DEFINITIONS, roundForStep, type WorkflowStepId } from "./steps.js";

export const invalidateUnpublishedBatches = (
  batches: readonly BallotBatch[],
  now: string,
  reason: string
): BallotBatch[] =>
  batches.map((batch) =>
    batch.status === "published" || batch.status === "invalidated"
      ? batch
      : {
          ...batch,
          status: "invalidated" as const,
          error: batch.error ?? reason,
          updatedAt: now
        }
  );

export const clearAgentLocalWork = (paths: IssueRuntimePaths, agent: string, actionId: string | null): void => {
  const runtime = agentRuntimePaths(paths, agent);
  clearCompletion(runtime.complete);
  if (existsSync(runtime.action)) unlinkSync(runtime.action);
  if (actionId !== null) clearAgentResponse(agentResponsePath(paths, agent, actionId));
};

const rederiveAfterDrop = (
  paths: IssueRuntimePaths,
  cursors: CursorsState,
  dropped: string,
  now: string
): CursorsState => {
  const priorPlan = cursors.derived.planSelection;
  const priorImplementation = cursors.derived.implementationSelection;
  const priorConsensus = cursors.derived.consensus;
  const authority = finalAuthority(cursors);
  let next = dropAgent(cursors, dropped, now);
  // Any review order still out was made for the old roster. Accepted reviews and answers stay.
  if (next.finalReview !== undefined) next = { ...next, finalReview: { ...next.finalReview, assignment: null } };
  // A completed third revision is product authority, not a fresh plurality
  // election. Republish only the final denominator before deriving its successor.
  // The same holds for any agreed revision once its author is the only agent left,
  // or while the remaining votes still elect the plan and implementation it came from.
  const agreed = authority?.consensus ?? priorConsensus;
  if (agreed !== null && (authority !== null
    ? agreed.round === DEFAULT_MAX_REVISION_ROUNDS || next.activeRoster.length === 1 || selectionsHold(next, cursors.derived)
    : agreed.round === DEFAULT_MAX_REVISION_ROUNDS && ["R6.ballot", "R6.follow-up", "R7.finalize"].includes(cursors.issueCursor.stepId))) {
    const agents = { ...next.agents };
    for (const agent of next.activeRoster) {
      clearAgentLocalWork(paths, agent, cursors.agents[agent]?.actionId ?? null);
      agents[agent] = { ...agents[agent]!, stepId: "R6.ballot", evidenceId: "consensus-response-accepted",
        actionId: null, actionDigest: null, submissionMode: null, status: "idle", submissionSha: null,
        outstanding: [], updatedAt: now };
    }
    clearAgentLocalWork(paths, dropped, cursors.agents[dropped]?.actionId ?? null);
    return resetOwnerGuidance(cursorsStateSchema.parse({
      ...next, agents,
      issueCursor: { stepId: "R6.ballot", gateId: "gate-6-consensus", round: agreed.round },
      // Preserve the old decision until the reduced roster's batch is published.
      derived: cursors.derived,
      // The product pin and its checked cleanup did not change. Keep any
      // accepted finalization and PR identity while rebuilding ballot evidence.
      accepted: cursors.accepted,
      acceptedResponses: cursors.acceptedResponses,
      ownerQuestion: null,
      publication: cursors.publication,
      completed: false, updatedAt: now
    }));
  }

  if (cursors.pendingAmendment != null) {
    for (const agent of cursors.activeRoster) clearAgentLocalWork(paths, agent, cursors.agents[agent]?.actionId ?? null);
  }
  // A ballot cast for an agent who is no longer eligible must be replaced by
  // its active author. Other evidence from the dropped agent remains as
  // historical provenance but is excluded by every active-only derivation.
  // Published ballot batches are retained; unpublished roster batches are
  // invalidated by dropAgent.
  next = cursorsStateSchema.parse({
    ...next,
    accepted: next.accepted.filter(
      (submission) =>
        !(
          next.activeRoster.includes(submission.agent) &&
          (submission.stepId === "R3.plan-ballot" || submission.stepId === "R5.compare-ballot") &&
          submission.choice === dropped
        )
    ),
    acceptedResponses: next.acceptedResponses.filter(
      (response) =>
        !(
          next.activeRoster.includes(response.agent) &&
          (response.stepId === "R3.plan-ballot" || response.stepId === "R5.compare-ballot") &&
          response.choice === dropped
        )
    ),
    ownerQuestion: null,
    updatedAt: now
  });

  const persistDecision = <T extends NonNullable<CursorsState["derived"][keyof CursorsState["derived"]]>>(
    record: T
  ): T => {
    const event = appendJournal(
      paths,
      { type: "decision-derived", details: derivedDecisionJournalDetails(record) },
      record.decidedAt
    );
    return { ...record, decidedAt: event.at };
  };

  const resetTo = (
    state: CursorsState,
    stepId: WorkflowStepId,
    round: number | null,
    removeStep: (step: WorkflowStepId) => boolean
  ): CursorsState => {
    const accepted = state.accepted.filter((submission) => !removeStep(submission.stepId));
    const acceptedResponses = state.acceptedResponses.filter((response) => !removeStep(response.stepId));
    const agents = { ...state.agents };
    for (const agent of state.activeRoster) {
      const cursor = agents[agent];
      if (cursor === undefined) continue;
      const definition = STEP_DEFINITIONS[stepId];
      const satisfied =
        definition.submissionMode === "response"
          ? acceptedResponses.find(
              (response) => response.stepId === stepId && response.agent === agent && response.round === round
            )
          : accepted.find(
              (submission) => submission.stepId === stepId && submission.agent === agent && submission.round === round
            );
      agents[agent] = {
        ...cursor,
        stepId,
        evidenceId: definition.evidenceId,
        actionId: null,
        submissionMode: null,
        status: satisfied === undefined ? "idle" : "waiting-peer",
        submissionSha: null,
        outstanding: [],
        updatedAt: now
      };
      clearAgentLocalWork(paths, agent, cursor.actionId);
    }
    return resetOwnerGuidance(cursorsStateSchema.parse({
      ...state,
      // Withdrawing the agreed revision withdraws its approved scope and reviews too.
      ...(removeStep("R6.revise") ? { finalReview: undefined } : {}),
      issueCursor: { stepId, gateId: STEP_DEFINITIONS[stepId].gateId, round },
      agents,
      accepted,
      acceptedResponses,
      ballotBatches: invalidateUnpublishedBatches(state.ballotBatches, now, `invalidated by reset to ${stepId}`),
      ownerQuestion: null,
      publication: {
        status: "not-required",
        finalSha: null,
        branch: null,
        url: null,
        error: null,
        attempts: state.publication.attempts
      },
      completed: false,
      updatedAt: now
    }));
  };

  const afterSelection = (step: WorkflowStepId): boolean =>
    ["R3.plan-revise", "R3.plan-verify", "R4.implement", "R5.compare", "R5.compare-ballot",
      "R6.revise", "R6.ballot", "R6.follow-up", "R6.final-review", "R6.final-fix", "R7.finalize"].includes(step);
  let reset = false;
  if (priorPlan !== null) {
    if (next.activeRoster.length === 1) {
      // Publication may be durable before the transition to implementation.
      // Retain the full voting record only if the survivor's plan already won approval.
      const verifying = cursors.issueCursor.stepId === "R3.plan-verify";
      const survivor = priorPlan.selectedAgents[0] === next.activeRoster[0];
      if (verifying && survivor && selectedPlanInputs(cursors).length > 0) {
        const formerVotes = cursors.acceptedResponses.filter((vote) => vote.agent === dropped && vote.stepId === "R3.plan-verify");
        next = resetTo({ ...next, acceptedResponses: [...next.acceptedResponses, ...formerVotes] }, "R4.implement", null, () => false);
        reset = true;
      } else if (!survivor || verifying || cursors.issueCursor.stepId === "R3.plan-revise") {
        next = resetTo(next, "R4.implement", null, afterSelection);
        reset = true;
      }
    } else {
      const plan = computePlanSelectionDerived(next, now, priorPlan.decisionId);
      if (plan === null) {
        next = resetTo(next, "R3.plan-ballot", null, afterSelection);
        reset = true;
      } else {
        next = cursorsStateSchema.parse({
          ...next,
          derived: { ...next.derived, planSelection: persistDecision(plan) },
          updatedAt: now
        });
        if (plan.selectedAgents[0] !== priorPlan.selectedAgents[0]) {
          next = resetTo(next, "R3.plan-revise", 1, afterSelection);
          reset = true;
        }
      }
    }
  }

  if (!reset && priorImplementation !== null && next.activeRoster.length > 1) {
    const implementation = computeImplementationSelectionDerived(next, now, priorImplementation.decisionId);
    if (implementation === null) {
      next = resetTo(next, "R5.compare-ballot", null, (step) =>
        ["R6.revise", "R6.ballot", "R6.follow-up", "R6.final-review", "R6.final-fix", "R7.finalize"].includes(step)
      );
      reset = true;
    } else {
      next = cursorsStateSchema.parse({
        ...next,
        derived: { ...next.derived, implementationSelection: persistDecision(implementation) },
        updatedAt: now
      });
      if (
        implementation.winner !== priorImplementation.winner ||
        implementation.implementationPin !== priorImplementation.implementationPin
      ) {
        next = resetTo(next, "R6.revise", 1, (step) =>
          ["R6.revise", "R6.ballot", "R6.follow-up", "R6.final-review", "R6.final-fix", "R7.finalize"].includes(step)
        );
        reset = true;
      }
    }
  }

  if (!reset && priorConsensus !== null && next.activeRoster.length > 1) {
    const consensus = computeConsensusDerived(next, priorConsensus.round, now, priorConsensus.decisionId);
    if (consensus === null) {
      next = resetTo(next, "R6.ballot", priorConsensus.round, (step) => step === "R7.finalize");
      reset = true;
    } else {
      next = cursorsStateSchema.parse({
        ...next,
        derived: { ...next.derived, consensus: persistDecision(consensus) },
        updatedAt: now
      });
      if (consensus.consensusPin !== priorConsensus.consensusPin) {
        next = resetTo(next, "R7.finalize", null, (step) => step === "R7.finalize");
        reset = true;
      }
    }
  }

  clearAgentLocalWork(paths, dropped, cursors.agents[dropped]?.actionId ?? null);
  if (reset) return next;

  const currentStep = next.issueCursor.stepId;
  const round = roundForStep(currentStep, next.issueCursor.round);
  const definition = STEP_DEFINITIONS[currentStep];
  for (const agent of next.activeRoster) {
    const alreadySatisfied =
      definition.submissionMode === "response"
        ? next.acceptedResponses.some(
            (response) => response.stepId === currentStep && response.agent === agent && response.round === round
          )
        : next.accepted.some(
            (submission) => submission.stepId === currentStep && submission.agent === agent && submission.round === round
          );
    if (alreadySatisfied) continue;
    const runtime = agentRuntimePaths(paths, agent);
    const priorActionId = next.agents[agent]?.actionId ?? null;
    if (existsSync(runtime.action)) unlinkSync(runtime.action);
    if (priorActionId !== null) clearAgentResponse(agentResponsePath(paths, agent, priorActionId));
    next = replaceCursor(
      next,
      agent,
      { actionId: null, status: "idle", submissionSha: null, outstanding: [] },
      now
    );
  }
  return next;
};

// Owner controls can reset work without changing its phase. Only a changed
// step or round ends the current interval; keep analytics' gate events intact.
const phaseChangeDetails = (before: CursorsState, after: CursorsState): Record<string, unknown> =>
  before.issueCursor.stepId === after.issueCursor.stepId && before.issueCursor.round === after.issueCursor.round
    ? {}
    : { phaseFrom: before.issueCursor, phaseTo: after.issueCursor };

/** Shared owner controls mutate once; only the CLI decides whether to run a tick. */
export const applyOwnerAnswer = (
  paths: IssueRuntimePaths, questionId: string, answer: "retry" | "revise" | "abandon", now = new Date().toISOString()
): { state: CursorsState; alreadyApplied: boolean } => {
  let alreadyApplied = false;
  const result = mutateCursorsState(paths, (current) => {
        if (current.lastOwnerAnswer?.questionId === questionId && current.lastOwnerAnswer.answer === answer) {
          alreadyApplied = true;
          return current;
        }
        const question = current.ownerQuestion;
        if (current.holds.length > 0 && answer !== "abandon") throw new Error("Release active holds explicitly before advancing an owner question.");
        if (question === null || question.id !== questionId) throw new Error(`Owner question ${questionId} is stale or unknown.`);
        const plan = current.issueCursor.stepId === "R3.plan-verify";
        if (!plan && answer === "retry" && question.round === readStartState(paths).maxRevisionRounds) {
          throw new Error("The third revision concludes automatically after its final evidence is complete; retry cannot discard its ballots.");
        }
        if (!question.allowedAnswers.includes(answer)) {
          throw new Error(`Answer ${answer} is not allowed for owner question ${questionId}.`);
        }
        if (answer === "revise" && question.round + 1 > readStartState(paths).maxRevisionRounds) {
          throw new Error("Owner answer cannot enter revision round 4.");
        }
        let next: CursorsState = cursorsStateSchema.parse({
          ...current,
          ownerQuestion: null,
          lastOwnerAnswer: { questionId, answer, answeredAt: now },
          abandoned: answer === "abandon" ? true : current.abandoned,
          updatedAt: now
        });
        if (answer === "retry" || answer === "revise") {
          const targetRound = answer === "revise" ? question.round + 1 : question.round;
          if (targetRound > readStartState(paths).maxRevisionRounds) throw new Error("Owner answer cannot enter revision round 4.");
          const ballot = plan ? "R3.plan-verify" : "R6.ballot";
          const stepId = answer === "revise" ? (plan ? "R3.plan-revise" : "R6.revise") : ballot;
          next = cursorsStateSchema.parse({
            ...next,
            issueCursor: { stepId, gateId: STEP_DEFINITIONS[stepId].gateId, round: targetRound },
            accepted:
              answer === "retry"
                ? next.accepted.filter(
                    (submission) => !(submission.stepId === ballot && submission.round === question.round)
                  )
                : next.accepted,
            acceptedResponses:
              answer === "retry"
                ? next.acceptedResponses.filter(
                    (response) => !(response.stepId === ballot && response.round === question.round)
                  )
                : next.acceptedResponses,
            // Retain published batch history; invalidate only unpublished stale batches.
            ballotBatches: invalidateUnpublishedBatches(
              next.ballotBatches,
              now,
              `invalidated by owner ${answer}`
            ),
            updatedAt: now
          });
          for (const agent of next.activeRoster) {
            const priorActionId = next.agents[agent]?.actionId ?? null;
            clearAgentLocalWork(paths, agent, priorActionId);
            next = replaceCursor(
              next,
              agent,
              { stepId, evidenceId: STEP_DEFINITIONS[stepId].evidenceId, actionId: null, status: "idle", submissionSha: null, outstanding: [] },
              now
            );
          }
        }
        appendJournal(paths, { type: "owner-answer", details: {
          questionId, kind: question.kind, round: question.round, answer, ...phaseChangeDetails(current, next)
        } }, now);
        return answer === "abandon" ? next : resetOwnerGuidance(next);
      });
  return { state: result.state, alreadyApplied };
};

export const dropOwnerAgent = (paths: IssueRuntimePaths, agent: string, now = new Date().toISOString()): CursorsState => {
  return mutateCursorsState(paths, (current) => {
        if (current.holds.length > 0) throw new Error("Release active holds explicitly before dropping an agent.");
        if (current.completed || current.publication.status === "completed") {
          throw new Error("Cannot drop an agent after finalization publication or workflow completion.");
        }
        if (!current.activeRoster.includes(agent)) throw new Error(`${agent} is not active.`);
        if (current.activeRoster.length === 1) throw new Error("Cannot drop the final active agent.");
        if (current.derived.implementationSelection?.reviser === agent) {
          throw new Error(
            `Cannot drop authorized reviser ${agent}; revision and finalization must not be rebound after the canonical implementation decision.`
          );
        }
        const next = rederiveAfterDrop(paths, current, agent, now);
        const pending = current.pendingAmendment;
        appendJournal(paths, { type: "agent-dropped", agent,
          details: pending == null ? phaseChangeDetails(current, next) : {} }, now);
        if (pending != null) {
          // Cancellation already closes the amendment interval. Record its
          // final destination after rederivation, without adding two boundaries.
          appendJournal(paths, { type: "amendment-decided", details: {
            sequence: pending.sequence, outcome: "cancelled", reason: `drop of ${agent}`,
            eventId: `amendment-cancel:${pending.sequence}:${agent}`, ...phaseChangeDetails(current, next)
          } }, now);
        }
        return current.pendingAmendment != null ? resetOwnerGuidance(next) : next;
      }).state;
};

/**
 * End the final reviews at the owner's request, only while a reviewer is owed
 * one. Objections the author has not answered and unfiled follow-up issues
 * cannot be skipped this way. Other holds and a manual pause stay in place.
 */
export const skipFinalReview = (paths: IssueRuntimePaths, now = new Date().toISOString()): CursorsState =>
  mutateCursorsState(paths, (current) => {
    const start = readStartState(paths);
    if (!finalReviewEnabled(start)) throw new Error("This issue has no final review.");
    if (current.completed || current.abandoned) throw new Error("This issue has already finished.");
    const owed = nextFinalReview(start, current);
    if (current.issueCursor.stepId !== "R6.final-review" || owed?.type !== "review") {
      throw new Error("No final review is waiting for its reviewer; there is nothing to skip.");
    }
    const { agent, round, pin } = owed;
    const actionId = current.agents[agent]?.actionId ?? null;
    clearAgentLocalWork(paths, agent, actionId);
    const ready = agentRuntimePaths(paths, agent).ready;
    if (existsSync(ready)) unlinkSync(ready);
    const released = current.holds.filter((hold) => hold.agent === agent && hold.actionId === actionId);
    for (const hold of released) appendJournal(paths, { type: "hold-released", agent, details: {
      hold: hold.id, reason: "final-review-skipped", eventId: `release:${hold.id}` } }, now);
    const holds = current.holds.filter((hold) => !released.includes(hold));
    const paused = current.manualPaused || holds.length > 0;
    const reason = "the owner skipped it";
    const event = appendJournal(paths, { type: "final-review-skipped", agent, details: { by: "owner", reason, round, pin,
      eventId: `final-review-skipped:${start.issueSessionId}:${pin}:${round}` } }, now);
    if (current.paused && !paused) appendJournal(paths, { type: "resumed", details: {} }, now);
    const actionSafety = Object.fromEntries(Object.entries(current.actionSafety).filter(([id]) => id !== agent));
    return replaceCursor({ ...current, holds, paused, actionSafety,
      finalReview: { ...current.finalReview!, assignment: null, skipped: { by: "owner", reason, at: event.at } } },
    agent, { actionId: null, submissionMode: null, actionDigest: null, status: "idle", submissionSha: null, outstanding: [] }, now);
  }).state;

export const setOwnerPause = (
  paths: IssueRuntimePaths, paused: boolean | "toggle",
  options: { hold?: string; agent?: string; resetBudget?: boolean } = {}, now = new Date().toISOString()
): CursorsState => {
  const requestedHold = options.hold ?? null;
  const requestedAgent = options.agent ?? null;
  const resetBudget = options.resetBudget ?? false;
  if (requestedHold !== null && requestedAgent !== null) throw new Error("--agent and --hold are mutually exclusive.");
  if (resetBudget && requestedHold === null && requestedAgent === null) throw new Error("--reset-nudge-budget requires --hold or --agent.");
  return mutateCursorsState(paths, (current) => {
        let holdId = requestedHold;
        if (requestedAgent !== null) {
          if (!current.activeRoster.includes(requestedAgent)) throw new Error(`Agent ${requestedAgent} is not active.`);
          const holds = current.holds.filter((hold) => hold.agent === requestedAgent);
          if (holds.length !== 1) {
            throw new Error(`Agent ${requestedAgent} has ${holds.length} active holds; --agent requires exactly one. ` +
              `Use --hold <id> to select one. Hold IDs: ${holds.map((hold) => hold.id).join(", ") || "(none)"}.`);
          }
          holdId = holds[0]!.id;
        }
        const next = holdId === null ? setPaused(current, paused === "toggle" ? !current.manualPaused : paused, now) : releaseHold(current, holdId, resetBudget, now);
        if (holdId !== null) appendJournal(paths, { type: "hold-released", details: {
          hold: holdId, resetNudgeBudget: resetBudget, eventId: `release:${holdId}`
        } }, now);
        // These events measure effective paused time in analytics; a manual
        // toggle beneath a hold must not report that the workflow resumed.
        if (current.paused !== next.paused) appendJournal(paths, { type: next.paused ? "paused" : "resumed", details: {} }, now);
        return next;
      }).state;
};

export const queueOwnerGuidance = (paths: IssueRuntimePaths, text: string, now = new Date().toISOString()): CursorsState => {
  const entry = { id: randomUUID(), text, enqueuedAt: now };
  return mutateCursorsState(paths, (current) => {
    const next = enqueueOwnerGuidance(current, entry);
    appendJournal(paths, { type: "owner-guidance-queued", details: { ...entry, eventId: `guidance:${entry.id}` } }, now);
    return next;
  }).state;
};
