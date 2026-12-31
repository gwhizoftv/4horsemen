import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { computeInputSetHash } from "../src/evidence.js";
import { finalReviewChain, finalReviewInputs, finalReviewOutcome, selectFinalReviewer } from "../src/finalReview.js";
import { decide } from "../src/machine.js";
import { planAmendmentRequestSchema } from "../src/protocol.js";
import {
  cursorsStateSchema,
  initialCursors,
  startStateSchema,
  type AcceptedResponse,
  type AcceptedSubmission,
  type BallotBatch,
  type CursorsState
} from "../src/state.js";
import { STEP_DEFINITIONS } from "../src/steps.js";

const now = "2026-08-11T12:00:00.000Z";
const roster = ["claude", "codex", "cursor", "antigravity"];

const responseDigest = (seed: string): string => createHash("sha256").update(seed, "utf8").digest("hex");
const gitSha = (seed: string): string =>
  createHash("sha256").update(`git:${seed}`, "utf8").digest("hex").slice(0, 40);
const actionIdFor = (agent: string): string => {
  const nibble = (agent.charCodeAt(0) % 10).toString();
  return `10000000-0000-4000-8000-${`${nibble}0`.padStart(12, "0")}`;
};
const acceptedResponseFixture = (input: {
  stepId: AcceptedResponse["stepId"];
  agent: string;
  round?: number | null;
  choice?: string;
  disposition?: AcceptedResponse["disposition"];
  acceptedAt?: string;
}): AcceptedResponse => {
  const actionId = actionIdFor(input.agent);
  return {
    stepId: input.stepId,
    agent: input.agent,
    actionId,
    round: input.round === undefined ? null : input.round,
    responseSha256: responseDigest(input.agent),
    rationale: "fixture rationale",
    path: `/runtime/accepted-responses/${input.agent}/${actionId}.json`,
    acceptedAt: input.acceptedAt ?? now,
    ...(input.choice === undefined ? {} : { choice: input.choice }),
    ...(input.disposition === undefined ? {} : { disposition: input.disposition })
  };
};
const publishedBallotBatchFixture = (input: {
  kind: BallotBatch["kind"];
  activeRoster: readonly string[];
  round?: number | null;
  commitSha?: string;
  createdAt?: string;
}): BallotBatch => {
  const createdAt = input.createdAt ?? now;
  const round = input.round === undefined ? null : input.round;
  return {
    batchId: "20000000-0000-4000-8000-000000000001",
    kind: input.kind,
    round,
    inputSetHash: responseDigest("batch"),
    activeRoster: [...input.activeRoster],
    responses: input.activeRoster.map((agent) => ({
      agent,
      actionId: actionIdFor(agent),
      responseSha256: responseDigest(agent)
    })),
    paths: input.activeRoster.map((agent) =>
      input.kind === "plan-ballot-batch"
        ? `.plans/issue-1/ballot-${agent}.json`
        : input.kind === "comparison-ballot-batch"
          ? `.code-reviews/issue-1/ballot-${agent}.json`
          : `.code-reviews/issue-1/consensus-ballot-${agent}-round-${round ?? 1}.json`
    ),
    branch: "issue-1/coordinator-evidence",
    parentSha: gitSha("a"),
    commitSha: input.commitSha ?? gitSha("b"),
    status: "published",
    attempts: 1,
    error: null,
    supersedes: null,
    createdAt,
    updatedAt: createdAt
  };
};

const start = startStateSchema.parse({
  formatVersion: 4,
  issue: 1,
  issueSessionId: `issue-1:${"a".repeat(40)}`,
  baselineSha: "a".repeat(40),
  profile: "consensus",
  originalRoster: roster,
  branchTemplate: "issue-{issue}/{agent}",
  baseBranch: "main",
  maxRevisionRounds: 3,
  prPolicy: "owner-only",
  automationDigest: "b".repeat(64),
  automationDigestScheme: "sha256-length-prefixed-v1",
  automationDigestSources: [{ id: "config", sha256: "b".repeat(64) }],
  trustedSourceCommit: "c".repeat(40),
  origin: "/origin.git",
  coordRoot: "/runtime",
  configPath: "/config.json",
  agents: roster.map((id) => ({ id, root: `/clones/${id}`, launcher: `start-${id}.sh`, delivery: "pull" })),
  checks: [{ name: "check", argv: ["pnpm", "check"] }],
  pollIntervalMs: 1000,
  createdAt: now
});

const accepted = (
  stepId: AcceptedSubmission["stepId"],
  agent: string,
  round: number | null = null,
  disposition?: AcceptedSubmission["disposition"]
): AcceptedSubmission => ({
  stepId,
  agent,
  round,
  submissionSha: (agent.charCodeAt(0) % 10).toString().repeat(40),
  path: `.signals/issue-1/${agent}.json`,
  acceptedAt: now,
  ...(disposition === undefined ? {} : { disposition })
});

const consensusResponses = (round: number, reviseAgent: string | null, escalateAgent: string | null = null) =>
  roster.map((agent) =>
    acceptedResponseFixture({
      stepId: "R6.ballot",
      agent,
      round,
      acceptedAt: now,
      disposition:
        agent === escalateAgent ? "escalate" : agent === reviseAgent ? "revise" : "approve"
    })
  );

const consensusBatch = (round: number) =>
  publishedBallotBatchFixture({
    kind: "consensus-ballot-batch",
    activeRoster: roster,
    round,
    createdAt: now
  });

const implementationDerived = {
  kind: "implementation-selection" as const,
  algorithm: "plurality-active-roster-v1" as const,
  inputSetHash: "d".repeat(64),
  activeRoster: roster,
  inputs: [
    {
      kind: "implementation" as const,
      agent: "codex",
      submissionSha: "e".repeat(40),
      path: ".signals/issue-1/implementation-ready-codex.json",
      productPin: "d".repeat(40)
    }
  ],
  decisionId: `implementation-selection:${"d".repeat(64)}`,
  supersedes: null,
  decidedAt: now,
  winner: "codex",
  implementationPin: "d".repeat(40),
  reviser: "codex"
};

/** Give each final review and fix the hash of the inputs its order had. */
const withInputHashes = (run: Parameters<typeof finalReviewChain>[0], cursors: CursorsState): CursorsState => {
  const final = (entry: CursorsState["accepted"][number]) => entry.finalReview !== undefined || entry.finalFix !== undefined;
  return cursors.accepted.filter(final).reduce<CursorsState>((state, entry) => {
    const inputSetHash = computeInputSetHash(finalReviewInputs(state, finalReviewChain(run, state)!.rounds, entry.stepId as "R6.final-review" | "R6.final-fix", entry.round!));
    return { ...state, accepted: [...state.accepted, { ...entry, ...(entry.finalReview && { finalReview: { ...entry.finalReview, inputSetHash } }),
      ...(entry.finalFix && { finalFix: { ...entry.finalFix, inputSetHash } }) }] };
  }, { ...cursors, accepted: cursors.accepted.filter((entry) => !final(entry)) });
};

describe("independent final review", () => {
  const agreed = gitSha("agreed");
  const consensus = { kind: "consensus", algorithm: "unanimous-active-roster-v1", inputSetHash: "f".repeat(64), activeRoster: roster,
    inputs: implementationDerived.inputs, decisionId: `consensus:${"f".repeat(64)}:r1`, supersedes: null, decidedAt: now, round: 1, consensusPin: agreed };
  /** The state after an owner drop, once the remaining agents' ballots are published again. */
  const republished = (activeRoster: string[]) => ({ activeRoster,
    derived: { planSelection: null, implementationSelection: implementationDerived, consensus: { ...consensus, activeRoster } },
    ballotBatches: [publishedBallotBatchFixture({ kind: "consensus-ballot-batch", activeRoster, round: 1 })] });
  const enabled = (patch: object = {}) => startStateSchema.parse({ ...start, finalReviewer: "antigravity", ...patch });
  const finding = (id: string, severity = "blocking") => ({ id, severity, path: "src/a.ts", line: 1, rule: "It must hold.", failure: "It fails." });
  const submission = (stepId: "R6.final-review" | "R6.final-fix", agent: string, round: number) => ({ stepId, agent, round,
    submissionSha: gitSha(`${stepId}-${round}`), path: STEP_DEFINITIONS[stepId].requiredPath(1, agent, round), acceptedAt: now });
  const review = (round: number, reviewedSha: string, findings: object[], agent = "antigravity") => ({
    ...submission("R6.final-review", agent, round),
    finalReview: { actionId: actionIdFor(agent), inputSetHash: "a".repeat(64), reviewedSha, verdict: "Reviewed.", findings } });
  const fix = (round: number, parentSha: string, productPin: string, id: string, disposition = "fixed") => ({
    ...submission("R6.final-fix", "codex", round), productPin,
    finalFix: { actionId: actionIdFor("codex"), inputSetHash: "a".repeat(64), reviewSubmissionSha: gitSha(`R6.final-review-${round}`),
      parentSha, dispositions: [{ id, disposition, explanation: "Because." }] } });
  const state = (accepted: object[] = [], patch: object = {}) => {
    const base = initialCursors(start, now);
    return withInputHashes(start, cursorsStateSchema.parse({ ...base, issueCursor: { stepId: "R6.ballot", gateId: "gate-6-consensus", round: 1 },
      derived: { ...base.derived, implementationSelection: implementationDerived, consensus }, accepted,
      acceptedResponses: consensusResponses(1, null), ballotBatches: [consensusBatch(1)],
      finalReview: { authority: { consensus, author: "codex", plans: [], verification: null,
        revision: { agent: "codex", commitSha: gitSha("revision"), path: ".signals/issue-1/revision-ready-codex-round-1.json" } },
      assignment: null, skipped: null }, ...patch }));
  };
  const next = (accepted: object[], patch: object = {}, run = enabled()) => decide({ start: run, cursors: state(accepted, patch) });

  it("enters from the last ballot and from the last follow-up, and leaves older runs and other profiles unchanged", () => {
    const owed = [{ type: "advance-step", from: "R6.ballot", to: "R6.final-review", round: 1 }];
    expect(next([])).toEqual(owed);
    const concluded = { ...consensus, algorithm: "revision-limit-active-roster-v1", objectors: ["claude"], round: 3, decisionId: `consensus:${"f".repeat(64)}:r3` };
    const filed = { ...accepted("R6.follow-up", "claude", 3), followUp: { number: 2, url: "https://github.com/acme/app/issues/2", revisionCommitSha: agreed } };
    const base = state([filed]);
    expect(next([filed], { issueCursor: { stepId: "R6.follow-up", gateId: "gate-6-consensus", round: 3 },
      derived: { ...base.derived, consensus: concluded }, acceptedResponses: consensusResponses(3, "claude"), ballotBatches: [consensusBatch(3)],
      finalReview: { ...base.finalReview, authority: { ...base.finalReview!.authority, consensus: concluded } } }))
      .toEqual([{ ...owed[0], from: "R6.follow-up" }]);
    const finalize = [{ type: "advance-step", from: "R6.ballot", to: "R7.finalize", round: null }];
    expect(next([], {}, start)).toEqual(finalize);
    expect(next([], {}, enabled({ profile: "reviewed" }))[0]).not.toMatchObject({ to: "R6.final-review" });
  });

  it("chooses the first eligible reviewer in roster order and says why it passed over the others", () => {
    const select = (activeRoster: string[], author: string, run = enabled()) => selectFinalReviewer(run, { activeRoster }, author);
    expect(select(roster, "codex")).toEqual({ agent: "antigravity", passedOver: [] });
    expect(select(roster, "antigravity")).toMatchObject({ agent: "claude", passedOver: [{ agent: "antigravity", reason: "wrote the final change" }] });
    // An upgraded Cursor seat runs Grok, which cannot show that a restart replaced its session.
    const grokFirst = enabled({ originalRoster: ["antigravity", "cursor", "codex", "claude"] });
    expect(select(["cursor", "codex", "claude"], "codex", grokFirst)).toEqual({ agent: "claude", passedOver: [
      { agent: "antigravity", reason: "was dropped" }, { agent: "cursor", reason: "cannot report which session is running" },
      { agent: "codex", reason: "wrote the final change" }] });
    expect(select(roster, "codex", enabled({ finalReviewer: "muse" }))).toMatchObject({ agent: "claude",
      passedOver: [{ agent: "muse", reason: "is not part of this issue" }] });
    expect(select(["codex", "cursor"], "codex").agent).toBeNull();
    // With nobody able to review, the run finishes instead of waiting for ever.
    expect(next([], republished(["codex", "cursor"]))).toMatchObject([{ type: "advance-step", to: "R7.finalize" }]);
  });

  it("asks the author to answer blockers, reviews the answer again and stops after three reviews", () => {
    const at = (stepId: string, round: number) => ({ issueCursor: { stepId, gateId: "gate-6-consensus", round } });
    const [one, two, three] = ["one", "two", "three"].map(gitSha) as [string, string, string];
    expect(next([review(1, agreed, [finding("M1", "minor")])], at("R6.final-review", 1))).toMatchObject([{ to: "R7.finalize" }]);
    const history: object[] = [review(1, agreed, [finding("B1")])];
    expect(next(history, at("R6.final-review", 1))).toMatchObject([{ to: "R6.final-fix", round: 1 }]);
    // A rejection alone also goes back to a reviewer, on the unchanged commit.
    history.push(fix(1, agreed, agreed, "B1", "rejected"));
    expect(next(history, at("R6.final-fix", 1))).toMatchObject([{ to: "R6.final-review", round: 2 }]);
    // A dropped first reviewer is replaced once, with the earlier rounds kept.
    expect(next(history, { ...at("R6.final-review", 2), ...republished(["claude", "codex", "cursor"]) }))
      .toEqual([{ type: "prepare-action", agent: "claude", stepId: "R6.final-review", round: 2 }]);
    // A quota hold is not a drop: the same reviewer keeps the review.
    const hold = { id: actionIdFor("h"), agent: "antigravity", actionId: actionIdFor("antigravity"), sessionId: null, reason: "vendor-wait", evidenceId: "quota",
      observedAt: now, resetsAt: null, confidence: "unknown", retryOwner: "owner" };
    expect(selectFinalReviewer(enabled(), state(history, { holds: [hold], paused: true }), "codex").agent).toBe("antigravity");
    history.push(review(2, agreed, [finding("B2")], "claude"), fix(2, agreed, two, "B2"), review(3, two, [finding("B3")]), fix(3, two, three, "B3", "rejected"));
    const last = state(history, at("R6.final-fix", 3));
    expect(decide({ start: enabled(), cursors: last })).toMatchObject([{ to: "R7.finalize" }]);
    const outcome = finalReviewOutcome(enabled({ prPolicy: "coord-merged" }), last);
    expect(outcome).toMatchObject({ merges: false, unreviewed: { from: two, to: three }, disputed: [{ round: 3, finding: { id: "B3" } }] });
    // A later clean review of the whole change clears the earlier objection.
    const cleared = [review(1, agreed, [finding("B1")]), fix(1, agreed, one, "B1"), review(2, one, [])];
    expect(finalReviewOutcome(enabled({ prPolicy: "coord-merged" }), state(cleared))).toMatchObject({ merges: true, warnings: [], chain: { pin: one } });
    // A record that does not extend the agreed product authorizes nothing.
    expect(next([review(1, one, [])], at("R6.final-review", 1))[0]?.type).toBe("wait");
  });
});

describe("pure workflow machine", () => {
  it.each(["reviewed", "consensus"] as const)("requires a published unanimous plan verification under %s", (profile) => {
    const initial = initialCursors({ ...start, profile }, now);
    const cursors = cursorsStateSchema.parse({
      ...initial,
      issueCursor: { stepId: "R3.plan-ballot", round: null, gateId: "gate-3-selection" },
      derived: { ...initial.derived, planSelection: {
        kind: "plan-selection", algorithm: "plurality-active-roster-v1", inputSetHash: responseDigest("plan"),
        decisionId: `plan-selection:${responseDigest("plan")}`, activeRoster: roster, selectedAgents: ["codex"],
        inputs: [{ kind: "plan", agent: "codex", submissionSha: gitSha("plan"), path: ".plans/issue-1/plan.md" }],
        decidedAt: now, supersedes: null
      } },
      accepted: [accepted("R2.plan", "codex")],
      acceptedResponses: roster.map((agent) => acceptedResponseFixture({ stepId: "R3.plan-ballot", agent, choice: "codex" })),
      ballotBatches: [publishedBallotBatchFixture({ kind: "plan-ballot-batch", activeRoster: roster })]
    });
    const run = () => decide({ start: { ...start, profile }, cursors });
    expect(run()).toMatchObject([{ type: "advance-step", to: "R3.plan-revise", round: 1 }]);
    cursors.issueCursor = { stepId: "R3.plan-revise", round: 1, gateId: "gate-3-selection" };
    expect(run()).toEqual([{ type: "prepare-action", stepId: "R3.plan-revise", agent: "codex", round: 1 }]);
    cursors.accepted.push(accepted("R3.plan-revise", "codex", 1));
    expect(run()).toMatchObject([{ type: "advance-step", to: "R3.plan-verify", round: 1 }]);
    cursors.issueCursor.stepId = "R3.plan-verify";
    expect(run().map((decision) => decision.type === "prepare-action" && decision.agent)).toEqual(roster);
    const verify = (round: number) => publishedBallotBatchFixture({ kind: "plan-verify-ballot-batch", activeRoster: roster, round });
    const votes = roster.map((agent) => acceptedResponseFixture({ stepId: "R3.plan-verify", agent, round: 1, disposition: "approve" }));
    cursors.acceptedResponses.push(...votes);
    cursors.ballotBatches.push({ ...verify(2), status: "pending" });
    expect(run()).toEqual([{ type: "publish-ballot-batch", stepId: "R3.plan-verify", round: 1 }]);
    cursors.ballotBatches.push(verify(1));
    expect(run()).toMatchObject([{ type: "advance-step", to: "R4.implement", round: null }]);
    votes[0]!.disposition = "revise";
    expect(run()).toMatchObject([{ type: "advance-step", to: "R3.plan-revise", round: 2 }]);
    votes[1]!.disposition = "escalate";
    expect(run()).toMatchObject([{ type: "owner-action-required", kind: "plan-ballot-escalation",
      allowedAnswers: ["retry", "revise", "abandon"] }]);
    cursors.issueCursor.round = 3;
    cursors.accepted.push(accepted("R3.plan-revise", "codex", 2), accepted("R3.plan-revise", "codex", 3));
    expect(run()).toMatchObject([{ type: "wait" }]);
    cursors.acceptedResponses.push(...votes.map((vote) => ({ ...vote, round: 2, disposition: "revise" as const })));
    cursors.ballotBatches.push(verify(2));
    cursors.acceptedResponses.push(...votes.map((vote) => ({ ...vote, round: 3, disposition: "revise" as const })));
    cursors.ballotBatches.push(verify(3));
    expect(run()).toMatchObject([{ type: "owner-action-required", kind: "plan-revision-limit", allowedAnswers: ["retry", "abandon"] }]);
  });

  it("skips plan voting and verification for a solo planner", () => {
    const cursors = initialCursors(start, now);
    cursors.activeRoster = ["codex"];
    cursors.issueCursor = { stepId: "R2.plan", round: null, gateId: "gate-2-plans" };
    cursors.accepted = [accepted("R2.plan", "codex")];
    expect(decide({ start, cursors })).toMatchObject([{ type: "advance-step", to: "R4.implement", round: null }]);
  });
  it.each(["consensus", "reviewed", "solo"] as const)("requires explicit amendment unanimity under %s", (profile) => {
    const activeRoster = profile === "solo" ? ["codex"] : roster;
    const pending = {
      sequence: 2,
      request: { agent: "codex", commitSha: gitSha("request"), path: ".signals/issue-1/revision-ready-codex-round-1.json" },
      proposal: {
        protocolVersion: 1, artifact: "plan-amendment-request", issue: 1,
        issueSessionId: start.issueSessionId, agent: "codex", actionId: actionIdFor("codex"),
        inputSetHash: responseDigest("inputs"), scopeHash: responseDigest("scope"),
        explanation: "Missing regression test", additionalPaths: [{ path: "test/product.test.ts", reason: "Regression coverage" }]
      },
      plans: [{ agent: "codex", commitSha: gitSha("plan"), path: ".plans/issue-1/plan.md" }],
      activeRoster, resume: { stepId: "R6.revise", round: 1 }, requestedAt: now
    };
    const base = cursorsStateSchema.parse({
      ...initialCursors(start, now), activeRoster, amendmentSequence: 2, pendingAmendment: pending,
      issueCursor: { stepId: "R4.amend-ballot", gateId: "gate-4-implementations", round: 2 },
      acceptedResponses: activeRoster.map((agent) => acceptedResponseFixture({ stepId: "R4.amend-ballot", agent, round: 1, disposition: "approve" }))
    });
    const context = { ...start, profile };
    expect(decide({ start: context, cursors: base })).toEqual(activeRoster.map((agent) => ({
      type: "prepare-action", agent, stepId: "R4.amend-ballot", round: 2
    })));
    const responses = activeRoster.map((agent) => acceptedResponseFixture({ stepId: "R4.amend-ballot", agent, round: 2, disposition: "approve" }));
    const complete = cursorsStateSchema.parse({ ...base, acceptedResponses: [...base.acceptedResponses, ...responses] });
    expect(decide({ start: context, cursors: complete })).toEqual([{ type: "publish-ballot-batch", stepId: "R4.amend-ballot", round: 2 }]);
    const published = cursorsStateSchema.parse({ ...complete, ballotBatches: [publishedBallotBatchFixture({ kind: "amendment-ballot-batch", activeRoster, round: 2 })] });
    expect(decide({ start: context, cursors: published })).toEqual([{ type: "resolve-amendment", approved: true }]);
    published.acceptedResponses.find((response) => response.round === 2)!.disposition = "revise";
    expect(decide({ start: context, cursors: published })).toEqual([{ type: "resolve-amendment", approved: false }]);
    expect(published.pendingAmendment?.resume).toEqual({ stepId: "R6.revise", round: 1 });
    const work = cursorsStateSchema.parse({ ...base, pendingAmendment: null,
      issueCursor: { stepId: "R4.implement", gateId: "gate-4-implementations", round: null },
      agents: Object.fromEntries(activeRoster.map((agent) => [agent, { ...base.agents[agent], stepId: "R4.implement", actionId: actionIdFor(agent) }]))
    });
    const observations = [...activeRoster].reverse().map((agent) => ({ agent, actionId: actionIdFor(agent),
      submissionSha: gitSha(agent), status: "satisfied" as const, outstanding: [],
      amendmentRequest: planAmendmentRequestSchema.parse({ ...pending.proposal, agent, actionId: actionIdFor(agent) }) }));
    expect(decide({ start: context, cursors: work, observations })).toEqual([{
      type: "begin-amendment", agent: activeRoster[0], submissionSha: gitSha(activeRoster[0]!), request: observations.at(-1)!.amendmentRequest
    }]);
  });

  it("orders all four consensus participants at the join gate", () => {
    const decisions = decide({ start, cursors: initialCursors(start, now) });
    expect(decisions).toEqual(
      roster.map((agent) => ({ type: "prepare-action", agent, stepId: "R1.join", round: null }))
    );
  });

  it("advances only after the active gate denominator is satisfied", () => {
    const base = initialCursors(start, now);
    const cursors = cursorsStateSchema.parse({
      ...base,
      issueCursor: { stepId: "R2.plan", gateId: "gate-2-plans", round: null },
      accepted: roster.slice(0, 3).map((agent) => accepted("R2.plan", agent))
    });
    expect(decide({ start, cursors })).toEqual([
      { type: "prepare-action", agent: "antigravity", stepId: "R2.plan", round: null }
    ]);
    const complete = cursorsStateSchema.parse({ ...cursors, accepted: roster.map((agent) => accepted("R2.plan", agent)) });
    expect(decide({ start, cursors: complete })).toEqual([
      { type: "advance-step", from: "R2.plan", to: "R3.review", round: null }
    ]);
  });

  it("degrades future work to solo checks when one active agent remains", () => {
    const base = initialCursors(start, now);
    const cursors = cursorsStateSchema.parse({
      ...base,
      activeRoster: ["claude"],
      droppedAgents: ["codex", "cursor", "antigravity"],
      issueCursor: { stepId: "R5.compare", gateId: "gate-5-comparison", round: null }
    });
    expect(decide({ start, cursors })).toEqual([
      { type: "advance-step", from: "R5.compare", to: "R7.finalize", round: null }
    ]);
  });

  it.each(["revise", "escalate"] as const)("concludes round three with %s after the public batch", (disposition) => {
    const base = initialCursors(start, now);
    const cursors = cursorsStateSchema.parse({
      ...base,
      issueCursor: { stepId: "R6.ballot", gateId: "gate-6-consensus", round: 3 },
      derived: { ...base.derived, implementationSelection: implementationDerived },
      accepted: [{ ...accepted("R6.revise", "codex", 3), productPin: "e".repeat(40) }],
      acceptedResponses: consensusResponses(3, disposition === "revise" ? "codex" : null,
        disposition === "escalate" ? "codex" : null),
      ballotBatches: [consensusBatch(3)]
    });
    expect(decide({ start, cursors })).toEqual([{ type: "derive-consensus", round: 3 }]);
    const incomplete = cursorsStateSchema.parse({ ...cursors, acceptedResponses: cursors.acceptedResponses.slice(1) });
    expect(decide({ start, cursors: incomplete })).toEqual([
      { type: "prepare-action", agent: "claude", stepId: "R6.ballot", round: 3 }
    ]);
    const unpublished = cursorsStateSchema.parse({ ...cursors, ballotBatches: [] });
    expect(decide({ start, cursors: unpublished })).toEqual([{ type: "publish-ballot-batch", stepId: "R6.ballot", round: 3 }]);
    const legacy = cursorsStateSchema.parse({ ...cursors, ownerQuestion: {
      id: actionIdFor("codex"), kind: "revision-limit", round: 3,
      allowedAnswers: ["retry", "abandon"], createdAt: now
    } });
    expect(decide({ start, cursors: legacy })).toEqual([{ type: "retire-terminal-question", questionId: actionIdFor("codex") }]);
    expect(decide({ start, cursors: { ...legacy, paused: true } })[0]?.type).toBe("wait");
    expect(decide({ start, cursors: { ...legacy, ballotBatches: [] } })).toEqual([
      { type: "publish-ballot-batch", stepId: "R6.ballot", round: 3 }
    ]);
  });

  it("requires only active objectors' verified receipts for the exact final revision", () => {
    const base = initialCursors(start, now);
    const pin = "e".repeat(40);
    const conclusion = {
      kind: "consensus", algorithm: "revision-limit-active-roster-v1", objectors: ["claude", "codex"],
      inputSetHash: "f".repeat(64), activeRoster: roster, inputs: implementationDerived.inputs,
      decisionId: `consensus:${"f".repeat(64)}:r3`, supersedes: null, decidedAt: now, round: 3, consensusPin: pin
    };
    const cursors = cursorsStateSchema.parse({ ...base,
      issueCursor: { stepId: "R6.follow-up", gateId: "gate-6-consensus", round: 3 },
      derived: { ...base.derived, implementationSelection: implementationDerived, consensus: conclusion },
      acceptedResponses: consensusResponses(3, "codex", "claude"), ballotBatches: [consensusBatch(3)]
    });
    expect(decide({ start, cursors })).toEqual(["claude", "codex"].map((agent) => ({
      type: "prepare-action", agent, stepId: "R6.follow-up", round: 3
    })));
    const receipt = (agent: string) => ({ ...accepted("R6.follow-up", agent, 3), followUp: {
      number: 2, url: "https://github.com/acme/app/issues/2", revisionCommitSha: pin
    } });
    const partial = { ...cursors, accepted: [receipt("claude"), { ...receipt("codex"), followUp: undefined }] };
    expect(decide({ start, cursors: partial })).toEqual([{ type: "prepare-action", agent: "codex", stepId: "R6.follow-up", round: 3 }]);
    const wrongPin = { ...receipt("codex"), followUp: { ...receipt("codex").followUp, revisionCommitSha: "a".repeat(40) } };
    expect(decide({ start, cursors: { ...partial, accepted: [receipt("claude"), wrongPin] } })[0]?.type).toBe("prepare-action");
    expect(decide({ start, cursors: { ...cursors, accepted: [receipt("claude"), receipt("codex")] } })).toEqual([
      { type: "advance-step", from: "R6.follow-up", to: "R7.finalize", round: null }
    ]);
    expect(decide({ start, cursors: { ...cursors, ballotBatches: [] } })[0]?.type).toBe("wait");
  });

  it("routes revision work to the persisted authorized reviser", () => {
    const base = initialCursors(start, now);
    const cursors = cursorsStateSchema.parse({
      ...base,
      issueCursor: { stepId: "R6.revise", gateId: "gate-6-consensus", round: 1 },
      derived: {
        planSelection: null,
        implementationSelection: {
          kind: "implementation-selection",
          algorithm: "plurality-active-roster-v1",
          inputSetHash: "d".repeat(64),
          activeRoster: roster,
          inputs: [
            {
              kind: "implementation",
              agent: "cursor",
              submissionSha: "e".repeat(40),
              path: ".signals/issue-1/implementation-ready-cursor.json",
              productPin: "d".repeat(40)
            }
          ],
          decisionId: `implementation-selection:${"d".repeat(64)}`,
          supersedes: null,
          decidedAt: now,
          winner: "cursor",
          implementationPin: "d".repeat(40),
          reviser: "cursor"
        },
        consensus: null
      }
    });
    expect(decide({ start, cursors })).toEqual([
      { type: "prepare-action", agent: "cursor", stepId: "R6.revise", round: 1 }
    ]);
  });

  it("routes reviewed implementation to the selected plan winner", () => {
    const reviewed = startStateSchema.parse({ ...start, profile: "reviewed" });
    const base = initialCursors(reviewed, now);
    const cursors = cursorsStateSchema.parse({
      ...base,
      issueCursor: { stepId: "R4.implement", gateId: "gate-4-implementations", round: null },
      derived: {
        planSelection: {
          kind: "plan-selection",
          algorithm: "plurality-active-roster-v1",
          inputSetHash: "d".repeat(64),
          activeRoster: reviewed.originalRoster,
          inputs: [
            {
              kind: "plan",
              agent: "cursor",
              submissionSha: "e".repeat(40),
              path: ".plans/issue-1/plan-cursor.md"
            }
          ],
          decisionId: `plan-selection:${"d".repeat(64)}`,
          supersedes: null,
          decidedAt: now,
          selectedAgents: ["cursor"]
        },
        implementationSelection: null,
        consensus: null
      }
    });
    expect(decide({ start: reviewed, cursors })).toEqual([
      { type: "prepare-action", agent: "cursor", stepId: "R4.implement", round: null }
    ]);
  });

  it("advances revise dispositions through round three and types escalations", () => {
    const base = initialCursors(start, now);
    const revision = cursorsStateSchema.parse({
      ...base,
      issueCursor: { stepId: "R6.ballot", gateId: "gate-6-consensus", round: 1 },
      derived: { ...base.derived, implementationSelection: implementationDerived },
      acceptedResponses: consensusResponses(1, "codex"),
      ballotBatches: [consensusBatch(1)]
    });
    expect(decide({ start, cursors: revision })).toEqual([
      { type: "advance-step", from: "R6.ballot", to: "R6.revise", round: 2 }
    ]);
    const escalation = cursorsStateSchema.parse({
      ...revision,
      acceptedResponses: consensusResponses(1, null, "codex")
    });
    expect(decide({ start, cursors: escalation })).toEqual([
      {
        type: "owner-action-required",
        reason: "consensus ballot round 1 requested escalation",
        kind: "ballot-escalation",
        round: 1,
        allowedAnswers: ["retry", "revise", "abandon"]
      }
    ]);
  });

  it("does not advance a ballot gate before the evidence batch is published", () => {
    const base = initialCursors(start, now);
    const cursors = cursorsStateSchema.parse({
      ...base,
      issueCursor: { stepId: "R6.ballot", gateId: "gate-6-consensus", round: 1 },
      derived: { ...base.derived, implementationSelection: implementationDerived },
      acceptedResponses: consensusResponses(1, null),
      ballotBatches: []
    });
    expect(decide({ start, cursors })).toEqual([
      { type: "publish-ballot-batch", stepId: "R6.ballot", round: 1 }
    ]);
  });

  it("ignores a published batch whose response digests no longer match the closed set", () => {
    const base = initialCursors(start, now);
    const responses = consensusResponses(1, null);
    const stale = publishedBallotBatchFixture({
      kind: "consensus-ballot-batch",
      activeRoster: base.activeRoster,
      round: 1,
      commitSha: "9".repeat(40)
    });
    stale.responses = stale.responses.map((entry) => ({
      ...entry,
      responseSha256: "f".repeat(64)
    }));
    const cursors = cursorsStateSchema.parse({
      ...base,
      issueCursor: { stepId: "R6.ballot", gateId: "gate-6-consensus", round: 1 },
      derived: { ...base.derived, implementationSelection: implementationDerived },
      acceptedResponses: responses,
      ballotBatches: [stale],
      evidence: { branch: "issue-1/coordinator-evidence", tip: "9".repeat(40) }
    });
    expect(decide({ start, cursors })).toEqual([
      { type: "publish-ballot-batch", stepId: "R6.ballot", round: 1 }
    ]);
  });

  it("keeps retry and rejection separate from acceptance", () => {
    const base = initialCursors(start, now);
    const actionId = "ce80f31a-6884-42cf-b0ff-b0fb27fc6cc8";
    const cursors = cursorsStateSchema.parse({
      ...base,
      agents: {
        ...base.agents,
        claude: { ...base.agents.claude, actionId, stepId: "R1.join", evidenceId: "join-published", status: "verifying" }
      }
    });
    expect(
      decide({
        start,
        cursors,
        observations: [
          { agent: "claude", actionId, submissionSha: "d".repeat(40), status: "retry", outstanding: ["fetch failed"] }
        ]
      })
    ).toEqual([{ type: "retry-verification", agent: "claude", outstanding: ["fetch failed"] }]);
  });

  it("processes an in-flight satisfied observation before repeating an owner question", () => {
    const base = initialCursors(start, now);
    const actionId = "ce80f31a-6884-42cf-b0ff-b0fb27fc6cc8";
    const cursors = cursorsStateSchema.parse({
      ...base,
      issueCursor: { stepId: "R6.ballot", gateId: "gate-6-consensus", round: 1 },
      ownerQuestion: {
        id: "10000000-0000-4000-8000-000000000001",
        kind: "ballot-escalation",
        round: 1,
        allowedAnswers: ["retry", "revise", "abandon"],
        createdAt: now
      },
      agents: {
        ...base.agents,
        claude: {
          ...base.agents.claude,
          actionId,
          stepId: "R6.ballot",
          evidenceId: "consensus-response-accepted",
          submissionMode: "response",
          status: "verifying"
        }
      }
    });
    expect(
      decide({
        start,
        cursors,
        observations: [
          {
            agent: "claude",
            actionId,
            submissionSha: "d".repeat(40),
            status: "satisfied",
            outstanding: [],
            disposition: "approve",
            responseSha256: "e".repeat(64),
            rationale: "Looks good."
          }
        ]
      })
    ).toEqual([
      {
        type: "accept-response",
        agent: "claude",
        responseSha256: "e".repeat(64),
        rationale: "Looks good.",
        disposition: "approve"
      }
    ]);
  });

  it("gates R6.ballot consensus and R6.final-review finalization on matching review verification", () => {
    const enabledStart = startStateSchema.parse({ ...start, finalReviewer: "antigravity", reviewVerification: true });
    const pin = gitSha("rev-1");
    const revSha = gitSha("rev-1-signal");
    const policyDigest = "f".repeat(64);
    const makeRecord = (
      status: "pending" | "passed" | "failed" | "baseline-failed",
      overrides: Partial<{ round: number; productPin: string; submissionSha: string }> = {}
    ) => ({
      issueSessionId: enabledStart.issueSessionId,
      baselineSha: enabledStart.baselineSha,
      round: overrides.round ?? 1,
      productPin: overrides.productPin ?? pin,
      policyDigest,
      submissionSha: overrides.submissionSha ?? revSha,
      status,
      command: status === "pending" ? null : "pnpm check",
      exitCode: status === "pending" ? null : status === "passed" ? 0 : 1,
      receiptId: status === "passed" ? "a".repeat(64) : null,
      logPath: status === "pending" ? null : "/runtime/logs/check.log",
      failure: status === "failed" || status === "baseline-failed" ? "check failed with exit 1" : null,
      excerpt: status === "failed" || status === "baseline-failed" ? "[stderr] FAIL" : null,
      evidencePath: `/runtime/inputs/review-verification/round-${overrides.round ?? 1}-${overrides.productPin ?? pin}-${policyDigest.slice(0, 12)}.json`,
      results: [],
      updatedAt: now
    });
    const ballotState = (
      round: number,
      reviseAgent: string | null,
      escalateAgent: string | null,
      reviewVerification?: CursorsState["reviewVerification"]
    ) => {
      const base = initialCursors(enabledStart, now);
      return cursorsStateSchema.parse({
        ...base,
        issueCursor: { stepId: "R6.ballot", gateId: "gate-6-consensus", round },
        derived: { ...base.derived, implementationSelection: implementationDerived },
        accepted: [{
          stepId: "R6.revise",
          agent: "codex",
          round,
          submissionSha: revSha,
          productPin: pin,
          path: `.signals/issue-1/revision-ready-codex-round-${round}.json`,
          acceptedAt: now
        }],
        acceptedResponses: consensusResponses(round, reviseAgent, escalateAgent),
        ballotBatches: [consensusBatch(round)],
        ...(reviewVerification === undefined ? {} : { reviewVerification })
      });
    };

    const currentTarget = (round = 1, productPin = pin) => ({
      kind: "revision" as const,
      round,
      productPin,
      policyDigest,
      submissionSha: revSha
    });

    // Missing, stale, pending, or baseline-failed waits even with unanimous approvals or revise votes.
    for (const rv of [
      undefined,
      { current: currentTarget(1, gitSha("other")), records: [makeRecord("passed", { productPin: gitSha("other") })] },
      { current: currentTarget(), records: [makeRecord("pending")] },
      { current: currentTarget(), records: [makeRecord("baseline-failed")] }
    ]) {
      expect(decide({ start: enabledStart, cursors: ballotState(1, null, null, rv) })[0]?.type).toBe("wait");
      expect(decide({ start: enabledStart, cursors: ballotState(1, "claude", null, rv) })[0]?.type).toBe("wait");
    }

    // Failure forces R6.revise round 2 even on unanimous approval, while escalation keeps priority.
    const failedRv = { current: currentTarget(), records: [makeRecord("failed")] };
    expect(decide({ start: enabledStart, cursors: ballotState(1, null, null, failedRv) })).toEqual([
      { type: "advance-step", from: "R6.ballot", to: "R6.revise", round: 2 }
    ]);
    expect(decide({ start: enabledStart, cursors: ballotState(1, null, "claude", failedRv) })).toMatchObject([
      { type: "owner-action-required", kind: "ballot-escalation", round: 1 }
    ]);

    // Matching pass enables ordinary and capped consensus; failed capped ballot cannot derive consensus.
    const passedRv = { current: currentTarget(), records: [makeRecord("passed")] };
    expect(decide({ start: enabledStart, cursors: ballotState(1, null, null, passedRv) })).toEqual([
      { type: "derive-consensus", round: 1 }
    ]);
    expect(decide({
      start: enabledStart,
      cursors: ballotState(3, null, null, { current: currentTarget(3), records: [makeRecord("failed", { round: 3 })] })
    })[0]?.type).toBe("wait");
    expect(decide({
      start: enabledStart,
      cursors: ballotState(3, null, null, { current: currentTarget(3), records: [makeRecord("passed", { round: 3 })] })
    })).toEqual([{ type: "derive-consensus", round: 3 }]);

    // Legacy runs without reviewVerification keep prior behavior.
    expect(decide({ start, cursors: ballotState(1, null, null) })).toEqual([{ type: "derive-consensus", round: 1 }]);

    // Independent final review and skipped final review require a matching pass before R7.finalize.
    const consensus = {
      kind: "consensus" as const,
      algorithm: "unanimous-active-roster-v1" as const,
      inputSetHash: "f".repeat(64),
      activeRoster: roster,
      inputs: implementationDerived.inputs,
      decisionId: `consensus:${"f".repeat(64)}:r1`,
      supersedes: null,
      decidedAt: now,
      round: 1,
      consensusPin: pin
    };
    const base = initialCursors(enabledStart, now);
    const skippedReview = cursorsStateSchema.parse({
      ...base,
      issueCursor: { stepId: "R6.final-review", gateId: "gate-6-consensus", round: 1 },
      derived: { ...base.derived, implementationSelection: implementationDerived, consensus },
      acceptedResponses: consensusResponses(1, null),
      ballotBatches: [consensusBatch(1)],
      finalReview: {
        authority: {
          consensus,
          author: "codex",
          plans: [],
          verification: null,
          revision: { agent: "codex", commitSha: revSha, path: ".signals/issue-1/revision-ready-codex-round-1.json" }
        },
        assignment: null,
        skipped: { by: "owner", reason: "the owner skipped it", at: now }
      }
    });
    expect(decide({ start: enabledStart, cursors: skippedReview })[0]?.type).toBe("wait");
    expect(decide({
      start: enabledStart,
      cursors: {
        ...skippedReview,
        reviewVerification: {
          current: { kind: "final-review", round: 1, productPin: pin, policyDigest, submissionSha: revSha },
          records: [makeRecord("passed")]
        }
      }
    })).toEqual([{ type: "advance-step", from: "R6.final-review", to: "R7.finalize", round: null }]);
  });
});
