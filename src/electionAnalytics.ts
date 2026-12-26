import { ballotBatchKindForStep, canonicalBallotPath } from "./ballotPublication.js";
import type {
  ElectionEvidence,
  ImplementationSelectionDerived,
  JournalEvent,
  PlanSelectionDerived
} from "./state.js";
import { stepsForProfile } from "./steps.js";

/**
 * Read-only reporting of plan and implementation selections. A selection is
 * counted only when its effective decision and complete published ballot set
 * agree. Choices are read after that proof, so an open vote is never tallied.
 */

const STAGES = {
  plan: { step: "R3.plan-ballot", decision: "plan-selection", candidate: "plan", ballot: "plan-ballot", title: "Plan" },
  implementation: {
    step: "R5.compare-ballot", decision: "implementation-selection", candidate: "implementation",
    ballot: "comparison-ballot", title: "Implementation"
  }
} as const;

export type ElectionStage = keyof typeof STAGES;
export const ELECTION_STAGES: readonly ElectionStage[] = ["plan", "implementation"];

export const WIN_CATEGORIES = ["unanimous", "majority", "plurality", "tie-break"] as const;
export type WinCategory = (typeof WIN_CATEGORIES)[number];

type Decision = PlanSelectionDerived | ImplementationSelectionDerived;

export type Election = {
  issue: number;
  stage: ElectionStage;
  winner: string;
  algorithm: Decision["algorithm"];
  category: WinCategory;
  /** Every candidate sharing the lead, in the decision's roster order. */
  leaders: string[];
  /** Votes for every eligible candidate, including those with none. */
  votes: Array<{ agent: string; votes: number }>;
  ballots: Array<{ voter: string; choice: string }>;
  winnerVotes: number;
  margin: number;
};

export type StageStatus = "counted" | "pending" | "missing" | "unavailable" | "solo" | "outside-profile";

export type StageResult = {
  stage: ElectionStage;
  status: StageStatus;
  reason: string | null;
  election: Election | null;
  /** Earlier decisions of this stage that a later decision or a roster change replaced. */
  superseded: number;
};

export type IssueElections = { issue: number; stages: StageResult[] };

const distinct = (values: readonly string[]): boolean => new Set(values).size === values.length;
const sameList = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

const winnerOf = (decision: Decision): string =>
  decision.kind === "plan-selection" ? decision.selectedAgents[0]! : decision.winner;

/** One proven choice per voter in roster order, or null when any binding is missing or ambiguous. */
const provenBallots = (
  issue: number,
  stage: ElectionStage,
  decision: Decision,
  evidence: ElectionEvidence
): Election["ballots"] | null => {
  const { step, ballot } = STAGES[stage];
  const roster = decision.activeRoster;
  const cited = decision.inputs.filter((input) => input.kind === ballot);
  if (cited.length !== roster.length) return null;
  const citations = roster.map((voter) => cited.find((input) => input.agent === voter));

  if (evidence.formatVersion === 3) {
    // Format 3 ballots were pushed Git commits, accepted under the cited SHA.
    const ballots = citations.map((citation) => {
      const matches = evidence.submissions.filter((entry) =>
        entry.stepId === step && entry.round === null && entry.agent === citation?.agent &&
        entry.submissionSha === citation.submissionSha && entry.path === citation.path);
      const choice = matches.length === 1 ? matches[0]!.choice : undefined;
      return citation === undefined || choice === undefined ? null : { voter: citation.agent, choice };
    });
    return ballots.every((entry) => entry !== null) ? ballots : null;
  }

  const commit = citations[0]?.evidenceCommitSha;
  if (commit === undefined) return null;
  const kind = ballotBatchKindForStep(step);
  const batches = evidence.batches.filter((batch) =>
    batch.commitSha === commit && batch.status === "published" && batch.kind === kind &&
    batch.round === null && sameList(batch.activeRoster, roster));
  const batch = batches[0];
  if (batches.length !== 1 || batch === undefined ||
    batch.responses.length !== roster.length || batch.paths.length !== roster.length) return null;
  const ballots = citations.map((citation, index) => {
    const published = batch.responses[index];
    if (citation === undefined || published === undefined || citation.evidenceCommitSha !== commit ||
      published.agent !== citation.agent || published.actionId !== citation.actionId ||
      published.responseSha256 !== citation.submissionSha) return null;
    const path = canonicalBallotPath(kind, issue, citation.agent, null);
    if (batch.paths[index] !== path || citation.path !== path) return null;
    const matches = evidence.responses.filter((entry) =>
      entry.stepId === step && entry.round === null && entry.agent === citation.agent &&
      entry.actionId === citation.actionId && entry.responseSha256 === citation.submissionSha && entry.path === path);
    const choice = matches.length === 1 ? matches[0]!.choice : undefined;
    return choice === undefined ? null : { voter: citation.agent, choice };
  });
  return ballots.every((entry) => entry !== null) ? ballots : null;
};

/** The complete election, or null when the saved decision and its ballots do not agree. */
const proveElection = (
  issue: number,
  stage: ElectionStage,
  decision: Decision,
  evidence: ElectionEvidence
): Election | null => {
  const roster = decision.activeRoster;
  const cited = decision.inputs.filter((input) => input.kind === STAGES[stage].candidate);
  if (!distinct(roster) || !distinct(cited.map((input) => input.agent))) return null;
  const candidates = roster.filter((agent) => cited.some((input) => input.agent === agent));
  const winner = winnerOf(decision);
  if (decision.kind === "plan-selection") {
    if (decision.selectedAgents.length !== 1) return null;
  } else if (decision.reviser !== winner ||
    cited.find((input) => input.agent === winner)?.productPin !== decision.implementationPin) return null;

  const ballots = provenBallots(issue, stage, decision, evidence);
  if (ballots === null || ballots.some(({ choice }) => !candidates.includes(choice))) return null;
  const votes = candidates.map((agent) => ({ agent, votes: ballots.filter(({ choice }) => choice === agent).length }));
  const winnerVotes = Math.max(...votes.map((entry) => entry.votes));
  const leaders = votes.filter((entry) => entry.votes === winnerVotes).map((entry) => entry.agent);
  if (!leaders.includes(winner)) return null;
  if (decision.algorithm === "plurality-draw-v2" &&
    !sameList(decision.tiedAgents ?? [], leaders.length > 1 ? [...leaders].sort() : [])) return null;

  const others = votes.filter((entry) => entry.agent !== winner).map((entry) => entry.votes);
  return {
    issue, stage, winner, algorithm: decision.algorithm, leaders, votes, ballots, winnerVotes,
    category: leaders.length > 1 ? "tie-break"
      : winnerVotes === ballots.length ? "unanimous"
        : winnerVotes * 2 > ballots.length ? "majority" : "plurality",
    margin: winnerVotes - Math.max(0, ...others)
  };
};

/**
 * Count decisions that were really replaced. The journal is written before the
 * cursor, so an unlinked decision may still be waiting to take effect.
 */
const countSuperseded = (
  stage: ElectionStage,
  effective: Decision | null,
  evidence: ElectionEvidence,
  journal: readonly JournalEvent[]
): number => {
  const recorded = journal.flatMap((event, index) => {
    const { kind, decisionId, supersedes, activeRoster } = event.details;
    return event.type === "decision-derived" && kind === STAGES[stage].decision && typeof decisionId === "string"
      ? [{ index, decisionId, supersedes, roster: Array.isArray(activeRoster) ? activeRoster as unknown[] : [] }] : [];
  });
  const replaced = new Set<string>();
  let prior: unknown = effective?.supersedes;
  while (typeof prior === "string" && !replaced.has(prior)) {
    const id = prior;
    replaced.add(id);
    prior = recorded.find((entry) => entry.decisionId === id)?.supersedes;
  }
  for (const entry of recorded) {
    if (journal.some((event, index) => index > entry.index && event.type === "agent-dropped" && event.agent !== undefined &&
      entry.roster.includes(event.agent) && !evidence.activeRoster.includes(event.agent))) replaced.add(entry.decisionId);
  }
  if (effective !== null) replaced.delete(effective.decisionId);
  return replaced.size;
};

const evaluateStage = (
  issue: number,
  stage: ElectionStage,
  evidence: ElectionEvidence,
  journal: readonly JournalEvent[]
): StageResult => {
  const slot = stage === "plan" ? evidence.planSelection : evidence.implementationSelection;
  const decision = slot === "invalid" ? null : slot;
  const result = (status: StageStatus, reason: string | null, election: Election | null = null): StageResult =>
    ({ stage, status, reason, election, superseded: countSuperseded(stage, decision, evidence, journal) });

  if (decision !== null) {
    if (decision.activeRoster.length < 2) return result("solo", "only one voter");
    const election = proveElection(issue, stage, decision, evidence);
    return election === null
      ? result("unavailable", "the saved decision and its published ballots do not fully match")
      : result("counted", null, election);
  }
  if (evidence.profile === "solo") return result("solo", "solo profile");
  if (evidence.profile !== null && !stepsForProfile(evidence.profile).includes(STAGES[stage].step)) {
    return result("outside-profile", `the ${evidence.profile} profile has no such vote`);
  }
  if (evidence.activeRoster.length < 2) return result("solo", "only one agent remained");
  if (evidence.formatVersion === 2) return result("unavailable", "runtime format 2 cannot prove its ballots");
  if (slot === "invalid") return result("unavailable", "the saved decision is incomplete");
  return evidence.completed || evidence.abandoned
    ? result("missing", "no effective decision was saved")
    : result("pending", "no published selection yet");
};

export const evaluateElections = (
  issue: number,
  evidence: ElectionEvidence,
  journal: readonly JournalEvent[]
): IssueElections => ({ issue, stages: ELECTION_STAGES.map((stage) => evaluateStage(issue, stage, evidence, journal)) });

export type AgentElectionSummary = {
  agent: string;
  /** Counted elections this agent voted in. Every counted voter cast exactly one ballot. */
  participated: number;
  ballots: number;
  selfVotes: number;
  eligible: number;
  wins: Record<WinCategory, number>;
  totalWins: number;
  peerEndorsements: number;
  eligiblePeerBallots: number;
};

export type EndorsementCell = { voter: string; candidate: string; votes: number; opportunities: number };

export type StageSummary = {
  stage: ElectionStage;
  elections: Election[];
  ballots: number;
  selfVotes: number;
  wins: Record<WinCategory, number>;
  meanMargin: number | null;
  meanShare: number | null;
  agents: AgentElectionSummary[];
  matrix: EndorsementCell[];
  dropped: { missing: number; superseded: number; solo: number; outsideProfile: number };
};

const noWins = (): Record<WinCategory, number> => ({ unanimous: 0, majority: 0, plurality: 0, "tie-break": 0 });
const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);
const mean = (values: readonly number[]): number | null => values.length === 0 ? null : sum(values) / values.length;

export const summarizeStage = (stage: ElectionStage, issues: readonly IssueElections[]): StageSummary => {
  const results = issues.flatMap((entry) => entry.stages.filter((result) => result.stage === stage));
  const elections = results.flatMap((result) => result.election ?? []).sort((left, right) => left.issue - right.issue);
  const voters = [...new Set(elections.flatMap(({ ballots }) => ballots.map(({ voter }) => voter)))].sort();
  const candidates = [...new Set(elections.flatMap(({ votes }) => votes.map(({ agent }) => agent)))].sort();
  const matrix = voters.flatMap((voter) => candidates.map((candidate): EndorsementCell => {
    const shared = elections.flatMap(({ ballots, votes }) =>
      votes.some(({ agent }) => agent === candidate) ? ballots.filter((ballot) => ballot.voter === voter) : []);
    return { voter, candidate, opportunities: shared.length, votes: shared.filter(({ choice }) => choice === candidate).length };
  }));
  const countWins = (won: readonly Election[]): Record<WinCategory, number> => {
    const wins = noWins();
    for (const { category } of won) wins[category] += 1;
    return wins;
  };
  const agents = [...new Set([...voters, ...candidates])].sort().map((agent): AgentElectionSummary => {
    const cast = elections.filter(({ ballots }) => ballots.some(({ voter }) => voter === agent)).length;
    const won = elections.filter(({ winner }) => winner === agent);
    const peers = matrix.filter((cell) => cell.candidate === agent && cell.voter !== agent);
    return {
      agent, participated: cast, ballots: cast,
      selfVotes: matrix.find((cell) => cell.voter === agent && cell.candidate === agent)?.votes ?? 0,
      eligible: elections.filter(({ votes }) => votes.some((entry) => entry.agent === agent)).length,
      wins: countWins(won), totalWins: won.length,
      peerEndorsements: sum(peers.map((cell) => cell.votes)),
      eligiblePeerBallots: sum(peers.map((cell) => cell.opportunities))
    };
  });
  const status = (...wanted: StageStatus[]): number => results.filter((result) => wanted.includes(result.status)).length;
  return {
    stage, elections, agents, matrix,
    ballots: sum(elections.map(({ ballots }) => ballots.length)),
    selfVotes: sum(agents.map((agent) => agent.selfVotes)),
    wins: countWins(elections),
    meanMargin: mean(elections.map(({ margin }) => margin)),
    meanShare: mean(elections.map(({ winnerVotes, ballots }) => winnerVotes / ballots.length)),
    dropped: {
      missing: status("missing", "unavailable"),
      superseded: sum(results.map((result) => result.superseded)),
      solo: status("solo"),
      outsideProfile: status("outside-profile")
    }
  };
};

const DISCLAIMER = "A selection picks the starting point for revision. It does not measure final code quality.";
const TIE_POLICY: Record<Decision["algorithm"], string> = {
  "plurality-active-roster-v1": "first tied candidate in roster order",
  "plurality-draw-v2": "deterministic draw"
};

const percent = (value: number): string => `${(value * 100).toFixed(1)}%`;
const rate = (part: number, whole: number): string => whole === 0 ? "n/a" : `${part}/${whole} (${percent(part / whole)})`;
const winList = (wins: Record<WinCategory, number>): string =>
  WIN_CATEGORIES.map((category) => `${category}=${wins[category]}`).join(" ");
const stageHeading = (stage: ElectionStage): string => `${STAGES[stage].title} selection (${STAGES[stage].step})`;

const electionLines = (election: Election): string[] => [
  `- Issue ${election.issue}: ${election.winner} won, ${election.category}; voters=${election.ballots.length}; ` +
    `votes ${election.votes.map(({ agent, votes }) => `${agent}=${votes}`).join(" ")}; ` +
    `share=${rate(election.winnerVotes, election.ballots.length)}; margin=${election.margin}; rule=${election.algorithm}`,
  ...(election.category === "tie-break"
    ? [`  Tied: ${election.leaders.join(", ")}; resolved by ${TIE_POLICY[election.algorithm]}`] : [])
];

const tallyLines = (summary: StageSummary): string[] => summary.elections.length === 0 ? [] : [
  "Agents",
  ...summary.agents.map((agent) =>
    `- ${agent.agent}: participated=${agent.participated}/${summary.elections.length} ballots=${agent.ballots}; ` +
    `wins=${rate(agent.totalWins, agent.eligible)} [${winList(agent.wins)}]; ` +
    `self-votes=${rate(agent.selfVotes, agent.ballots)}; ` +
    `peer endorsements=${rate(agent.peerEndorsements, agent.eligiblePeerBallots)}`),
  "Endorsements (voter: candidate=votes/opportunities)",
  ...[...new Set(summary.matrix.map((cell) => cell.voter))].map((voter) =>
    `- ${voter}: ${summary.matrix.filter((cell) => cell.voter === voter).map((cell) =>
      `${cell.candidate}=${cell.opportunities === 0 ? "n/a" : `${cell.votes}/${cell.opportunities}`}`).join(" ")}`)
];

/** The single-run section appended to the existing analytics report. */
export const renderIssueElections = (result: IssueElections): string[] => [
  "Plan and implementation selection",
  DISCLAIMER,
  ...result.stages.flatMap((stage) => [
    stageHeading(stage.stage),
    ...(stage.election === null ? [`- ${stage.status}: ${stage.reason ?? "no result"}`] : electionLines(stage.election)),
    ...(stage.superseded === 0 ? [] : [`- superseded decisions=${stage.superseded}`]),
    ...tallyLines(summarizeStage(stage.stage, [result]))
  ])
];

export type RunExclusion = {
  issue: number;
  reason: "missing" | "unreadable" | "mismatched" | "abandoned" | "unfinished";
};

const EXCLUSIONS: Record<RunExclusion["reason"], string> = {
  missing: "no saved run was found",
  unreadable: "the saved run could not be read",
  mismatched: "the saved run belongs to a different issue",
  abandoned: "the run was abandoned",
  unfinished: "the run is not finished"
};

/** The cross-run report. Excluded runs are listed once and never counted as dropped elections. */
export const renderElectionSummary = (issues: readonly IssueElections[], excluded: readonly RunExclusion[]): string => {
  const lines = [
    "Selection summary",
    DISCLAIMER,
    `Runs: requested=${issues.length + excluded.length} included=${issues.length} excluded=${excluded.length}`,
    ...excluded.map(({ issue, reason }) => `- Issue ${issue} excluded, ${reason}: ${EXCLUSIONS[reason]}`)
  ];
  if (issues.length === 0) return `${[...lines, "", "No completed run qualified, so there is nothing to compare."].join("\n")}\n`;
  for (const stage of ELECTION_STAGES) {
    const summary = summarizeStage(stage, issues);
    const { dropped } = summary;
    lines.push(
      "", stageHeading(stage),
      `Counted: elections=${summary.elections.length} ballots=${summary.ballots} ` +
        `self-votes=${rate(summary.selfVotes, summary.ballots)}; ${winList(summary.wins)}`,
      `Mean margin=${summary.meanMargin === null ? "n/a" : summary.meanMargin.toFixed(2)}; ` +
        `mean winning share=${summary.meanShare === null ? "n/a" : percent(summary.meanShare)}`,
      `Dropped: missing=${dropped.missing} superseded=${dropped.superseded} solo=${dropped.solo} outside-profile=${dropped.outsideProfile}`,
      ...issues.flatMap(({ issue, stages }) => stages.filter((result) => result.stage === stage).flatMap((result) => [
        ...(result.election === null ? [`- Issue ${issue} dropped, ${result.status}: ${result.reason ?? "no result"}`] : []),
        ...(result.superseded === 0 ? [] : [`- Issue ${issue} superseded decisions=${result.superseded}`])
      ])),
      ...(summary.elections.length === 0 ? [] : ["Elections", ...summary.elections.flatMap(electionLines)]),
      ...tallyLines(summary)
    );
  }
  return `${lines.join("\n")}\n`;
};
