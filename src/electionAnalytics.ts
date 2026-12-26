import { ballotBatchKindForStep, canonicalBallotPath } from "./ballotPublication.js";
import type {
  AnalyticsElectionSource,
  DerivedInputCitation,
  ImplementationSelectionDerived,
  JournalEvent,
  PlanSelectionDerived
} from "./state.js";
import { stepsForProfile } from "./steps.js";

export type ElectionStage = "plan" | "implementation";
export type ElectionStepId = "R3.plan-ballot" | "R5.compare-ballot";
export type ElectionClassification = "unanimous" | "majority" | "plurality" | "tie-break";
export type StageExclusionReason = "missing" | "unavailable" | "solo" | "outside-profile" | "pending";
export type RunExclusionReason = "missing" | "unfinished" | "abandoned" | "mismatched-issue" | "unreadable";

export type Fraction = {
  numerator: number;
  denominator: number;
};

export type CandidateVoteCount = {
  agent: string;
  votes: number;
};

export type AdmittedBallot = {
  voter: string;
  choice: string;
};

export type AdmittedElection = {
  issue: number;
  stage: ElectionStage;
  stepId: ElectionStepId;
  decisionId: string;
  selectedAgent: string;
  voterCount: number;
  electorate: readonly string[];
  eligibleCandidates: readonly string[];
  candidateVotes: readonly CandidateVoteCount[];
  algorithm: "plurality-active-roster-v1" | "plurality-draw-v2";
  classification: ElectionClassification;
  tiedCandidates: readonly string[];
  winningVoteShare: Fraction;
  margin: number;
  ballots: readonly AdmittedBallot[];
};

export type StageCoverage =
  | {
      issue: number;
      stage: ElectionStage;
      stepId: ElectionStepId;
      status: "admitted";
      election: AdmittedElection;
      supersededDecisionIds: readonly string[];
    }
  | {
      issue: number;
      stage: ElectionStage;
      stepId: ElectionStepId;
      status: "excluded";
      reason: StageExclusionReason;
      detail: string;
      supersededDecisionIds: readonly string[];
    };

export type IssueElectionAnalytics = {
  issue: number;
  plan: StageCoverage;
  implementation: StageCoverage;
};

export type RunExclusion = {
  issue: number;
  reason: RunExclusionReason;
  detail: string;
};

export type MatrixCell = {
  votes: number;
  opportunities: number;
};

export type AgentStageSummary = {
  agent: string;
  participated: number;
  ballotsCast: number;
  eligibleElections: number;
  wins: {
    total: number;
    unanimous: number;
    majority: number;
    plurality: number;
    tieBreak: number;
  };
  winRate: Fraction;
  selfVotes: Fraction;
  peerEndorsements: Fraction;
};

export type StageAggregateSummary = {
  stage: ElectionStage;
  stepId: ElectionStepId;
  countedElections: number;
  totalBallots: number;
  totalSelfVotes: Fraction;
  classifications: {
    unanimous: number;
    majority: number;
    plurality: number;
    tieBreak: number;
  };
  meanMargin: number | null;
  meanWinningVoteShare: number | null;
  elections: readonly AdmittedElection[];
  agents: readonly AgentStageSummary[];
  matrix: {
    voters: readonly string[];
    candidates: readonly string[];
    cells: Readonly<Record<string, Readonly<Record<string, MatrixCell>>>>;
  };
  coverage: readonly StageCoverage[];
  exclusions: {
    missing: number;
    unavailable: number;
    solo: number;
    outsideProfile: number;
    pending: number;
  };
  supersededCount: number;
  supersededByIssue: readonly { issue: number; decisionIds: readonly string[] }[];
};

export type ElectionSummaryReport = {
  requestedIssues: readonly number[];
  includedIssues: readonly number[];
  excludedRuns: readonly RunExclusion[];
  plan: StageAggregateSummary;
  implementation: StageAggregateSummary;
};

export type EvaluateIssueElectionsInput = {
  issue: number;
  source: {
    formatVersion: number;
    legacy: boolean;
  };
  electionSource: AnalyticsElectionSource;
  journal: readonly JournalEvent[];
};

type StageDescriptor = {
  stage: ElectionStage;
  stepId: ElectionStepId;
  decisionKind: "plan-selection" | "implementation-selection";
  candidateKind: "plan" | "implementation";
  ballotKind: "plan-ballot" | "comparison-ballot";
  label: string;
};

const STAGE_DESCRIPTORS: Readonly<Record<ElectionStage, StageDescriptor>> = {
  plan: {
    stage: "plan",
    stepId: "R3.plan-ballot",
    decisionKind: "plan-selection",
    candidateKind: "plan",
    ballotKind: "plan-ballot",
    label: "Plan selection"
  },
  implementation: {
    stage: "implementation",
    stepId: "R5.compare-ballot",
    decisionKind: "implementation-selection",
    candidateKind: "implementation",
    ballotKind: "comparison-ballot",
    label: "Implementation selection"
  }
};

const HEX_40 = /^[a-f0-9]{40}$/;
const HEX_64 = /^[a-f0-9]{64}$/;

const sameOrder = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

const hasDistinctStrings = (values: readonly string[]): boolean =>
  new Set(values).size === values.length;

const stringArray = (value: unknown): string[] | null =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string" && entry !== "")
    ? [...value]
    : null;

/**
 * Count superseded decision IDs once per issue and stage.
 * Follows `supersedes` links from the effective decision and includes prior
 * journaled decisions invalidated by a confirmed subsequent agent drop even
 * while the derived slot is cleared. Never counts a retained effective ID or a
 * crash-interrupted journal append awaiting cursor replacement.
 */
const collectSupersededDecisionIds = (
  decisionKind: StageDescriptor["decisionKind"],
  effective: PlanSelectionDerived | ImplementationSelectionDerived | null,
  electionSource: AnalyticsElectionSource,
  journal: readonly JournalEvent[]
): string[] => {
  type JournalDecisionInfo = {
    sequence: number;
    supersedes: string | null;
    activeRoster: readonly string[];
  };
  const journalDecisions = new Map<string, JournalDecisionInfo>();
  const drops: Array<{ sequence: number; agent: string }> = [];

  for (const event of journal) {
    if (event.type === "agent-dropped" && typeof event.agent === "string") {
      drops.push({ sequence: event.sequence, agent: event.agent });
      continue;
    }
    if (event.type !== "decision-derived" || event.details.kind !== decisionKind) continue;
    const decisionId = typeof event.details.decisionId === "string" ? event.details.decisionId : null;
    if (decisionId === null || journalDecisions.has(decisionId)) continue;
    const supersedes = typeof event.details.supersedes === "string" ? event.details.supersedes : null;
    const activeRoster = stringArray(event.details.activeRoster) ?? [];
    journalDecisions.set(decisionId, { sequence: event.sequence, supersedes, activeRoster });
  }

  const effectiveId = effective?.decisionId ?? null;
  const superseded = new Set<string>();
  const visited = new Set<string>(effectiveId === null ? [] : [effectiveId]);

  const followSupersedes = (startId: string | null): void => {
    let cursor = startId;
    while (cursor !== null && !visited.has(cursor)) {
      visited.add(cursor);
      superseded.add(cursor);
      cursor = journalDecisions.get(cursor)?.supersedes ?? null;
    }
  };

  if (effective !== null) {
    followSupersedes(effective.supersedes);
  }

  const currentRoster = new Set(electionSource.activeRoster);
  for (const [decisionId, info] of journalDecisions.entries()) {
    if (decisionId === effectiveId) continue;
    const invalidatedByDrop = drops.some(
      (drop) =>
        drop.sequence > info.sequence &&
        info.activeRoster.includes(drop.agent) &&
        !currentRoster.has(drop.agent)
    );
    if (invalidatedByDrop) {
      if (!visited.has(decisionId)) {
        visited.add(decisionId);
        superseded.add(decisionId);
      }
      followSupersedes(info.supersedes);
    }
  }

  return [...superseded].sort((left, right) => {
    const leftSeq = journalDecisions.get(left)?.sequence ?? Number.MAX_SAFE_INTEGER;
    const rightSeq = journalDecisions.get(right)?.sequence ?? Number.MAX_SAFE_INTEGER;
    return leftSeq !== rightSeq ? leftSeq - rightSeq : left.localeCompare(right);
  });
};

const excludedStage = (
  issue: number,
  descriptor: StageDescriptor,
  reason: StageExclusionReason,
  detail: string,
  supersededDecisionIds: readonly string[]
): StageCoverage => ({
  issue,
  stage: descriptor.stage,
  stepId: descriptor.stepId,
  status: "excluded",
  reason,
  detail,
  supersededDecisionIds
});

const evaluateStage = (
  input: EvaluateIssueElectionsInput,
  stage: ElectionStage
): StageCoverage => {
  const descriptor = STAGE_DESCRIPTORS[stage];
  const { issue, source, electionSource, journal } = input;
  const effective: PlanSelectionDerived | ImplementationSelectionDerived | null =
    stage === "plan"
      ? electionSource.derived.planSelection
      : electionSource.derived.implementationSelection;
  const malformedDerived =
    stage === "plan"
      ? electionSource.malformedDerived.plan
      : electionSource.malformedDerived.implementation;

  const supersededDecisionIds = collectSupersededDecisionIds(
    descriptor.decisionKind,
    effective,
    electionSource,
    journal
  );

  // Single-voter decision is always solo work, never an election.
  if (effective !== null && effective.activeRoster.length < 2) {
    return excludedStage(
      issue,
      descriptor,
      "solo",
      "single-agent decision is excluded from election rates",
      supersededDecisionIds
    );
  }

  if (effective === null) {
    if (malformedDerived) {
      return excludedStage(
        issue,
        descriptor,
        "unavailable",
        "historical selection record is invalid",
        supersededDecisionIds
      );
    }
    if (electionSource.profile === "solo") {
      return excludedStage(
        issue,
        descriptor,
        "solo",
        "solo profile does not hold selection votes",
        supersededDecisionIds
      );
    }
    if (
      electionSource.profile !== null &&
      !stepsForProfile(electionSource.profile).includes(descriptor.stepId)
    ) {
      return excludedStage(
        issue,
        descriptor,
        "outside-profile",
        `${electionSource.profile} profile does not schedule ${descriptor.stepId}`,
        supersededDecisionIds
      );
    }
    if (electionSource.activeRoster.length < 2 || electionSource.originalRoster.length < 2) {
      return excludedStage(
        issue,
        descriptor,
        "solo",
        "single-agent roster is excluded from election rates",
        supersededDecisionIds
      );
    }
    if (source.legacy) {
      return excludedStage(
        issue,
        descriptor,
        "unavailable",
        `runtime format ${source.formatVersion} lacks complete selection election evidence`,
        supersededDecisionIds
      );
    }
    if (!electionSource.completed && !electionSource.abandoned) {
      return excludedStage(
        issue,
        descriptor,
        "pending",
        "no published selection decision yet",
        supersededDecisionIds
      );
    }
    return excludedStage(
      issue,
      descriptor,
      "missing",
      "missing effective selection decision",
      supersededDecisionIds
    );
  }

  const electorate = effective.activeRoster;
  if (!hasDistinctStrings(electorate)) {
    return excludedStage(
      issue,
      descriptor,
      "unavailable",
      "decision electorate contains duplicate voters",
      supersededDecisionIds
    );
  }

  const candidateInputs = effective.inputs.filter((citation) => citation.kind === descriptor.candidateKind);
  const candidateByAgent = new Map<string, DerivedInputCitation>();
  for (const citation of candidateInputs) {
    if (candidateByAgent.has(citation.agent)) {
      return excludedStage(
        issue,
        descriptor,
        "unavailable",
        "decision contains duplicate candidate citations",
        supersededDecisionIds
      );
    }
    candidateByAgent.set(citation.agent, citation);
  }

  const electorateSet = new Set(electorate);
  const eligibleCandidates = electorate.filter((agent) => candidateByAgent.has(agent));
  if (eligibleCandidates.length === 0) {
    return excludedStage(
      issue,
      descriptor,
      "unavailable",
      "decision has no eligible candidates in its electorate",
      supersededDecisionIds
    );
  }
  const eligibleSet = new Set(eligibleCandidates);

  const ballotInputs = effective.inputs.filter((citation) => citation.kind === descriptor.ballotKind);
  const ballotByVoter = new Map<string, DerivedInputCitation>();
  for (const citation of ballotInputs) {
    if (!electorateSet.has(citation.agent) || ballotByVoter.has(citation.agent)) {
      return excludedStage(
        issue,
        descriptor,
        "unavailable",
        "ballot citations do not match the decision electorate one-to-one",
        supersededDecisionIds
      );
    }
    ballotByVoter.set(citation.agent, citation);
  }
  if (ballotByVoter.size !== electorate.length) {
    return excludedStage(
      issue,
      descriptor,
      "unavailable",
      "ballot citations do not cover every voter in the decision electorate",
      supersededDecisionIds
    );
  }

  const ballots: AdmittedBallot[] = [];

  if (!source.legacy) {
    // Format 4 strict published batch + cursor response binding.
    const batchKind = ballotBatchKindForStep(descriptor.stepId);
    let evidenceCommitSha: string | null = null;
    for (const voter of electorate) {
      const citation = ballotByVoter.get(voter)!;
      if (
        citation.evidenceCommitSha === undefined ||
        !HEX_40.test(citation.evidenceCommitSha) ||
        citation.actionId === undefined ||
        !HEX_64.test(citation.submissionSha)
      ) {
        return excludedStage(
          issue,
          descriptor,
          "unavailable",
          "ballot citation lacks required format-4 publication binding fields",
          supersededDecisionIds
        );
      }
      if (evidenceCommitSha === null) evidenceCommitSha = citation.evidenceCommitSha;
      else if (citation.evidenceCommitSha !== evidenceCommitSha) {
        return excludedStage(
          issue,
          descriptor,
          "unavailable",
          "ballot citations do not name one evidence commit",
          supersededDecisionIds
        );
      }
    }
    if (evidenceCommitSha === null) {
      return excludedStage(
        issue,
        descriptor,
        "unavailable",
        "ballot citations lack an evidence commit",
        supersededDecisionIds
      );
    }

    const matchingBatches = electionSource.ballotBatches.filter(
      (batch) =>
        batch.commitSha === evidenceCommitSha &&
        batch.kind === batchKind &&
        batch.round === null &&
        batch.status === "published"
    );
    if (matchingBatches.length !== 1) {
      return excludedStage(
        issue,
        descriptor,
        "unavailable",
        "no unique published ballot batch matches the effective decision",
        supersededDecisionIds
      );
    }
    const batch = matchingBatches[0]!;
    if (
      !sameOrder(batch.activeRoster, electorate) ||
      batch.responses.length !== electorate.length ||
      batch.paths.length !== electorate.length
    ) {
      return excludedStage(
        issue,
        descriptor,
        "unavailable",
        "published ballot batch roster or cardinality does not match the effective decision",
        supersededDecisionIds
      );
    }

    for (let index = 0; index < electorate.length; index += 1) {
      const voter = electorate[index]!;
      const citation = ballotByVoter.get(voter)!;
      const batchEntry = batch.responses[index]!;
      const batchPath = batch.paths[index]!;
      const expectedPath = canonicalBallotPath(batchKind, issue, voter, null);
      if (
        batchEntry.agent !== voter ||
        batchEntry.actionId !== citation.actionId ||
        batchEntry.responseSha256 !== citation.submissionSha ||
        batchPath !== expectedPath ||
        citation.path !== expectedPath
      ) {
        return excludedStage(
          issue,
          descriptor,
          "unavailable",
          "published ballot batch entries do not match decision ballot citations",
          supersededDecisionIds
        );
      }

      const matchedResponses = electionSource.acceptedResponses.filter(
        (response) =>
          response.stepId === descriptor.stepId &&
          response.round === null &&
          response.agent === voter &&
          response.actionId === citation.actionId &&
          response.responseSha256 === citation.submissionSha &&
          response.path === expectedPath
      );
      if (matchedResponses.length !== 1 || matchedResponses[0]!.choice === undefined) {
        return excludedStage(
          issue,
          descriptor,
          "unavailable",
          "accepted selection response is missing or ambiguous for a bound voter",
          supersededDecisionIds
        );
      }
      ballots.push({ voter, choice: matchedResponses[0]!.choice });
    }
  } else if (source.formatVersion === 3) {
    // Completed format-3 Git-backed ballot binding (never used for format 4).
    for (const voter of electorate) {
      const citation = ballotByVoter.get(voter)!;
      if (!HEX_40.test(citation.submissionSha) || citation.evidenceCommitSha !== undefined) {
        return excludedStage(
          issue,
          descriptor,
          "unavailable",
          "format-3 ballot citation does not match Git-backed commit shape",
          supersededDecisionIds
        );
      }
      const matchedSubmissions = electionSource.legacyAcceptedBallots.filter(
        (submission) =>
          submission.stepId === descriptor.stepId &&
          submission.round === null &&
          submission.agent === voter &&
          submission.submissionSha === citation.submissionSha &&
          submission.path === citation.path
      );
      if (matchedSubmissions.length !== 1 || matchedSubmissions[0]!.choice === undefined) {
        return excludedStage(
          issue,
          descriptor,
          "unavailable",
          "accepted format-3 Git ballot choice is missing or ambiguous",
          supersededDecisionIds
        );
      }
      ballots.push({ voter, choice: matchedSubmissions[0]!.choice });
    }
  } else {
    return excludedStage(
      issue,
      descriptor,
      "unavailable",
      `runtime format ${source.formatVersion} lacks ballot publication binding`,
      supersededDecisionIds
    );
  }

  const votesByCandidate = new Map<string, number>();
  const sortedCandidates = [...eligibleCandidates].sort((left, right) => left.localeCompare(right));
  for (const candidate of sortedCandidates) votesByCandidate.set(candidate, 0);

  for (const ballot of ballots) {
    if (!eligibleSet.has(ballot.choice)) {
      return excludedStage(
        issue,
        descriptor,
        "unavailable",
        "bound ballot names an ineligible candidate",
        supersededDecisionIds
      );
    }
    votesByCandidate.set(ballot.choice, (votesByCandidate.get(ballot.choice) ?? 0) + 1);
  }

  const maxVotes = Math.max(...votesByCandidate.values());
  const leaders = sortedCandidates.filter((candidate) => votesByCandidate.get(candidate) === maxVotes);

  let selectedAgent: string;
  if (stage === "plan") {
    if (effective.kind !== "plan-selection" || effective.selectedAgents.length !== 1) {
      return excludedStage(
        issue,
        descriptor,
        "unavailable",
        "plan selection does not record a single selected agent",
        supersededDecisionIds
      );
    }
    selectedAgent = effective.selectedAgents[0]!;
  } else {
    if (effective.kind !== "implementation-selection") {
      return excludedStage(
        issue,
        descriptor,
        "unavailable",
        "implementation selection record kind mismatch",
        supersededDecisionIds
      );
    }
    selectedAgent = effective.winner;
    const winnerCitation = candidateByAgent.get(selectedAgent);
    if (
      effective.reviser !== selectedAgent ||
      winnerCitation?.productPin === undefined ||
      winnerCitation.productPin !== effective.implementationPin
    ) {
      return excludedStage(
        issue,
        descriptor,
        "unavailable",
        "implementation reviser or product pin does not match the recorded winner",
        supersededDecisionIds
      );
    }
  }

  if (!eligibleSet.has(selectedAgent) || !leaders.includes(selectedAgent)) {
    return excludedStage(
      issue,
      descriptor,
      "unavailable",
      "recorded winner does not match the bound ballot leaders",
      supersededDecisionIds
    );
  }

  const expectedTied = leaders.length > 1 ? leaders : [];
  if (effective.algorithm === "plurality-draw-v2") {
    if (effective.tiedAgents === undefined || !sameOrder(effective.tiedAgents, expectedTied)) {
      return excludedStage(
        issue,
        descriptor,
        "unavailable",
        "recorded tied agents do not match the bound ballot leaders",
        supersededDecisionIds
      );
    }
  }

  const voterCount = ballots.length;
  let classification: ElectionClassification;
  if (leaders.length > 1) classification = "tie-break";
  else if (maxVotes === voterCount) classification = "unanimous";
  else if (maxVotes * 2 > voterCount) classification = "majority";
  else classification = "plurality";

  let runnerUpVotes = 0;
  for (const candidate of sortedCandidates) {
    if (candidate === selectedAgent) continue;
    runnerUpVotes = Math.max(runnerUpVotes, votesByCandidate.get(candidate) ?? 0);
  }

  const election: AdmittedElection = {
    issue,
    stage,
    stepId: descriptor.stepId,
    decisionId: effective.decisionId,
    selectedAgent,
    voterCount,
    electorate: [...electorate],
    eligibleCandidates: sortedCandidates,
    candidateVotes: sortedCandidates.map((agent) => ({ agent, votes: votesByCandidate.get(agent) ?? 0 })),
    algorithm: effective.algorithm,
    classification,
    tiedCandidates: expectedTied,
    winningVoteShare: { numerator: maxVotes, denominator: voterCount },
    margin: maxVotes - runnerUpVotes,
    ballots
  };

  return {
    issue,
    stage,
    stepId: descriptor.stepId,
    status: "admitted",
    election,
    supersededDecisionIds
  };
};

export const evaluateIssueElections = (input: EvaluateIssueElectionsInput): IssueElectionAnalytics => ({
  issue: input.issue,
  plan: evaluateStage(input, "plan"),
  implementation: evaluateStage(input, "implementation")
});

export const aggregateStageCoverage = (
  stage: ElectionStage,
  coverages: readonly StageCoverage[]
): StageAggregateSummary => {
  const descriptor = STAGE_DESCRIPTORS[stage];
  const orderedCoverage = [...coverages].sort((left, right) => left.issue - right.issue);
  const elections = orderedCoverage
    .filter((entry): entry is Extract<StageCoverage, { status: "admitted" }> => entry.status === "admitted")
    .map((entry) => entry.election);

  const exclusions = {
    missing: 0,
    unavailable: 0,
    solo: 0,
    outsideProfile: 0,
    pending: 0
  };
  const supersededByIssue: Array<{ issue: number; decisionIds: readonly string[] }> = [];
  let supersededCount = 0;

  for (const entry of orderedCoverage) {
    if (entry.supersededDecisionIds.length > 0) {
      supersededCount += entry.supersededDecisionIds.length;
      supersededByIssue.push({ issue: entry.issue, decisionIds: [...entry.supersededDecisionIds] });
    }
    if (entry.status === "excluded") {
      if (entry.reason === "missing") exclusions.missing += 1;
      else if (entry.reason === "unavailable") exclusions.unavailable += 1;
      else if (entry.reason === "solo") exclusions.solo += 1;
      else if (entry.reason === "outside-profile") exclusions.outsideProfile += 1;
      else exclusions.pending += 1;
    }
  }

  const voterSet = new Set<string>();
  const candidateSet = new Set<string>();
  const agentSet = new Set<string>();
  for (const election of elections) {
    for (const voter of election.electorate) {
      voterSet.add(voter);
      agentSet.add(voter);
    }
    for (const candidate of election.eligibleCandidates) {
      candidateSet.add(candidate);
      agentSet.add(candidate);
    }
  }

  const voters = [...voterSet].sort((left, right) => left.localeCompare(right));
  const candidates = [...candidateSet].sort((left, right) => left.localeCompare(right));
  const allAgents = [...agentSet].sort((left, right) => left.localeCompare(right));

  const cells: Record<string, Record<string, MatrixCell>> = {};
  for (const voter of voters) {
    cells[voter] = {};
    for (const candidate of candidates) {
      cells[voter]![candidate] = { votes: 0, opportunities: 0 };
    }
  }

  const agentStats = new Map<string, AgentStageSummary>();
  for (const agent of allAgents) {
    agentStats.set(agent, {
      agent,
      participated: 0,
      ballotsCast: 0,
      eligibleElections: 0,
      wins: { total: 0, unanimous: 0, majority: 0, plurality: 0, tieBreak: 0 },
      winRate: { numerator: 0, denominator: 0 },
      selfVotes: { numerator: 0, denominator: 0 },
      peerEndorsements: { numerator: 0, denominator: 0 }
    });
  }

  const classifications = { unanimous: 0, majority: 0, plurality: 0, tieBreak: 0 };
  let totalBallots = 0;
  let totalSelfVoteCount = 0;
  let marginSum = 0;
  let shareSum = 0;

  for (const election of elections) {
    totalBallots += election.voterCount;
    marginSum += election.margin;
    shareSum += election.winningVoteShare.numerator / election.winningVoteShare.denominator;
    if (election.classification === "unanimous") classifications.unanimous += 1;
    else if (election.classification === "majority") classifications.majority += 1;
    else if (election.classification === "plurality") classifications.plurality += 1;
    else classifications.tieBreak += 1;

    const participatedThisElection = new Set<string>();
    for (const ballot of election.ballots) {
      const voterEntry = agentStats.get(ballot.voter)!;
      voterEntry.ballotsCast += 1;
      voterEntry.selfVotes.denominator += 1;
      participatedThisElection.add(ballot.voter);
      if (ballot.choice === ballot.voter) {
        voterEntry.selfVotes.numerator += 1;
        totalSelfVoteCount += 1;
      }

      for (const candidate of election.eligibleCandidates) {
        const cell = cells[ballot.voter]![candidate]!;
        cell.opportunities += 1;
        if (ballot.choice === candidate) cell.votes += 1;
        if (ballot.voter !== candidate) {
          const candidateEntry = agentStats.get(candidate)!;
          candidateEntry.peerEndorsements.denominator += 1;
          if (ballot.choice === candidate) candidateEntry.peerEndorsements.numerator += 1;
        }
      }
    }

    for (const candidate of election.eligibleCandidates) {
      const candidateEntry = agentStats.get(candidate)!;
      candidateEntry.eligibleElections += 1;
      candidateEntry.winRate.denominator += 1;
      participatedThisElection.add(candidate);
      if (candidate === election.selectedAgent) {
        candidateEntry.wins.total += 1;
        candidateEntry.winRate.numerator += 1;
        if (election.classification === "unanimous") candidateEntry.wins.unanimous += 1;
        else if (election.classification === "majority") candidateEntry.wins.majority += 1;
        else if (election.classification === "plurality") candidateEntry.wins.plurality += 1;
        else candidateEntry.wins.tieBreak += 1;
      }
    }

    for (const agent of participatedThisElection) {
      agentStats.get(agent)!.participated += 1;
    }
  }

  return {
    stage,
    stepId: descriptor.stepId,
    countedElections: elections.length,
    totalBallots,
    totalSelfVotes: { numerator: totalSelfVoteCount, denominator: totalBallots },
    classifications,
    meanMargin: elections.length === 0 ? null : marginSum / elections.length,
    meanWinningVoteShare: elections.length === 0 ? null : shareSum / elections.length,
    elections,
    agents: allAgents.map((agent) => agentStats.get(agent)!),
    matrix: { voters, candidates, cells },
    coverage: orderedCoverage,
    exclusions,
    supersededCount,
    supersededByIssue
  };
};

export const buildElectionSummary = (input: {
  requestedIssues: readonly number[];
  included: readonly IssueElectionAnalytics[];
  excludedRuns: readonly RunExclusion[];
}): ElectionSummaryReport => {
  const includedSorted = [...input.included].sort((left, right) => left.issue - right.issue);
  const excludedSorted = [...input.excludedRuns].sort((left, right) => left.issue - right.issue);
  return {
    requestedIssues: [...input.requestedIssues],
    includedIssues: includedSorted.map((entry) => entry.issue),
    excludedRuns: excludedSorted,
    plan: aggregateStageCoverage("plan", includedSorted.map((entry) => entry.plan)),
    implementation: aggregateStageCoverage("implementation", includedSorted.map((entry) => entry.implementation))
  };
};

export const formatSelectionRule = (algorithm: AdmittedElection["algorithm"]): string =>
  algorithm === "plurality-draw-v2"
    ? "plurality-draw-v2 (deterministic draw)"
    : "plurality-active-roster-v1 (first eligible leader in active-roster order)";

const formatFraction = (fraction: Fraction): string =>
  fraction.denominator === 0
    ? "0/0 (n/a)"
    : `${fraction.numerator}/${fraction.denominator} (${((fraction.numerator / fraction.denominator) * 100).toFixed(1)}%)`;

const formatMatrixCell = (cell: MatrixCell): string =>
  cell.opportunities === 0 ? "n/a" : `${cell.votes}/${cell.opportunities}`;

const formatPercent = (ratio: number | null): string =>
  ratio === null ? "n/a" : `${(ratio * 100).toFixed(1)}%`;

const formatNumber = (value: number | null): string =>
  value === null ? "n/a" : value.toFixed(2);

export const renderElectionRow = (election: AdmittedElection): string => {
  const votes = election.candidateVotes.map((entry) => `${entry.agent}=${entry.votes}`).join(", ");
  const tied = election.tiedCandidates.length > 0 ? `; tied=${election.tiedCandidates.join(", ")}` : "";
  return (
    `- issue ${election.issue} (${election.stepId}): selected=${election.selectedAgent}; ` +
    `class=${election.classification}; voters=${election.voterCount}; votes=${votes}; ` +
    `share=${formatFraction(election.winningVoteShare)}; margin=${election.margin}; ` +
    `rule=${formatSelectionRule(election.algorithm)}${tied}`
  );
};

const renderAgentLine = (agent: AgentStageSummary): string =>
  `- ${agent.agent}: participated=${agent.participated} ballots=${agent.ballotsCast} ` +
  `eligible=${agent.eligibleElections} wins=${agent.wins.total} ` +
  `(unanimous=${agent.wins.unanimous} majority=${agent.wins.majority} ` +
  `plurality=${agent.wins.plurality} tie-break=${agent.wins.tieBreak}) ` +
  `winRate=${formatFraction(agent.winRate)} selfVotes=${formatFraction(agent.selfVotes)} ` +
  `peerEndorsements=${formatFraction(agent.peerEndorsements)}`;

const renderMatrixLines = (summary: StageAggregateSummary): string[] => {
  if (summary.matrix.voters.length === 0 || summary.matrix.candidates.length === 0) {
    return ["- none"];
  }
  return summary.matrix.voters.map((voter) => {
    const row = summary.matrix.candidates
      .map((candidate) => `${candidate}=${formatMatrixCell(summary.matrix.cells[voter]![candidate]!)}`)
      .join(", ");
    return `- ${voter}: ${row}`;
  });
};

const renderStageSection = (summary: StageAggregateSummary, includeMeans: boolean): string[] => {
  const descriptor = STAGE_DESCRIPTORS[summary.stage];
  const lines: string[] = [`${descriptor.label} (${descriptor.stepId})`];
  if (includeMeans) {
    lines.push(
      `Totals: elections=${summary.countedElections} ` +
        `(unanimous=${summary.classifications.unanimous} majority=${summary.classifications.majority} ` +
        `plurality=${summary.classifications.plurality} tie-break=${summary.classifications.tieBreak}); ` +
        `ballots=${summary.totalBallots}; selfVotes=${formatFraction(summary.totalSelfVotes)}; ` +
        `meanMargin=${formatNumber(summary.meanMargin)}; meanWinningShare=${formatPercent(summary.meanWinningVoteShare)}`
    );
  }
  lines.push(
    "Elections:",
    ...(summary.elections.length === 0 ? ["- none"] : summary.elections.map(renderElectionRow))
  );
  if (summary.agents.length > 0) {
    lines.push("Per agent:", ...summary.agents.map(renderAgentLine));
    lines.push("Endorsement matrix (voter -> candidate; votes/opportunities):", ...renderMatrixLines(summary));
  }
  lines.push(
    `Coverage: missing=${summary.exclusions.missing} unavailable=${summary.exclusions.unavailable} ` +
      `solo=${summary.exclusions.solo} outside-profile=${summary.exclusions.outsideProfile} ` +
      `pending=${summary.exclusions.pending}; superseded=${summary.supersededCount}`
  );
  for (const entry of summary.coverage) {
    if (entry.status === "excluded") {
      lines.push(`- issue ${entry.issue} [${entry.reason}]: ${entry.detail}`);
    }
  }
  for (const entry of summary.supersededByIssue) {
    lines.push(
      `- issue ${entry.issue} [superseded]: ${entry.decisionIds.length} decision(s) (${entry.decisionIds.join(", ")})`
    );
  }
  return lines;
};

export const renderIssueElections = (report: IssueElectionAnalytics): string[] => {
  const planSummary = aggregateStageCoverage("plan", [report.plan]);
  const implementationSummary = aggregateStageCoverage("implementation", [report.implementation]);
  return [
    "Selection votes (identifies a starting point for revision, not final code quality)",
    ...renderStageSection(planSummary, false),
    ...renderStageSection(implementationSummary, false)
  ];
};

export const renderElectionSummary = (summary: ElectionSummaryReport): string => {
  const lines: string[] = [
    "Selection vote summary",
    "Note: Selection identifies a starting point for revision, not final code quality.",
    `Requested issues (${summary.requestedIssues.length}): ${summary.requestedIssues.join(", ")}`,
    `Included completed runs (${summary.includedIssues.length}): ${
      summary.includedIssues.length === 0 ? "none" : summary.includedIssues.join(", ")
    }`,
    `Excluded runs (${summary.excludedRuns.length}): ${
      summary.excludedRuns.length === 0 ? "none" : summary.excludedRuns.map((entry) => entry.issue).join(", ")
    }`,
    ...summary.excludedRuns.map((entry) => `- issue ${entry.issue} [${entry.reason}]: ${entry.detail}`),
    "",
    ...renderStageSection(summary.plan, true),
    "",
    ...renderStageSection(summary.implementation, true)
  ];
  return `${lines.join("\n")}\n`;
};
