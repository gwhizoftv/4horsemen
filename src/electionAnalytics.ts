import { ballotBatchKindForStep, canonicalBallotPath } from "./ballotPublication.js";
import { stepsForProfile } from "./steps.js";
import type { AnalyticsRuntimeState, ImplementationSelectionDerived, PlanSelectionDerived } from "./state.js";

export const stages = ["plan", "implementation"] as const;
type Stage = typeof stages[number];
type Decision = PlanSelectionDerived | ImplementationSelectionDerived;
const steps = { plan: "R3.plan-ballot", implementation: "R5.compare-ballot" } as const;
type Category = "unanimous" | "majority" | "plurality" | "tie-break";
type Ballot = { voter: string; choice: string };
type Election = {
  winner: string;
  algorithm: Decision["algorithm"];
  counts: Map<string, number>;
  ballots: Ballot[];
  leaders: string[];
  category: Category;
  margin: number;
  share: number;
};

export type ElectionRow = {
  issue: number;
  stage: Stage;
  superseded: number;
} & ({ election: Election; reason?: never } |
  { election: null; reason: "pending" | "missing" | "solo" | "outside profile" });

const sameOrder = (a: string[], b: string[]) => a.length === b.length && a.every((id, i) => id === b[i]);

// Publication alone is insufficient. The effective decision must cite every published vote.
const publishedBallots = (run: AnalyticsRuntimeState, stage: Stage, decision: Decision): Ballot[] | null => {
  const step = steps[stage];
  const roster = decision.activeRoster;
  const citations = decision.inputs.filter((input) => input.kind === (stage === "plan" ? "plan-ballot" : "comparison-ballot"));
  if (citations.length !== roster.length || new Set(roster).size !== roster.length) return null;
  const byVoter = new Map(citations.map((input) => [input.agent, input]));
  const ballots: Ballot[] = [];

  if (run.source.formatVersion === 3) {
    for (const voter of roster) {
      const citation = byVoter.get(voter);
      if (!citation) return null;
      const matches = run.gitBallots.filter((entry) => entry.stepId === step && entry.round === null &&
        entry.agent === voter && entry.submissionSha === citation.submissionSha && entry.path === citation.path);
      if (matches.length !== 1 || !matches[0].choice) return null;
      ballots.push({ voter, choice: matches[0].choice });
    }
    return ballots;
  }

  const kind = ballotBatchKindForStep(step);
  const commit = citations[0]?.evidenceCommitSha;
  if (run.source.formatVersion !== 4 || !commit) return null;
  const batches = run.ballotBatches.filter((batch) => batch.status === "published" && batch.kind === kind &&
    batch.commitSha === commit && batch.round === null && sameOrder(batch.activeRoster, roster));
  if (batches.length !== 1) return null;
  const [batch] = batches;
  if (batch.responses.length !== roster.length || batch.paths.length !== roster.length) return null;
  for (const [i, voter] of roster.entries()) {
    const citation = byVoter.get(voter);
    const response = batch.responses[i];
    const path = canonicalBallotPath(kind, run.start.issue, voter, null);
    if (!citation || citation.evidenceCommitSha !== commit || response.agent !== voter ||
      citation.actionId !== response.actionId || citation.submissionSha !== response.responseSha256 ||
      citation.path !== path || batch.paths[i] !== path) return null;
    const matches = run.acceptedResponses.filter((entry) => entry.stepId === step && entry.round === null &&
      entry.agent === voter && entry.actionId === response.actionId &&
      entry.responseSha256 === response.responseSha256 && entry.path === path);
    if (matches.length !== 1 || !matches[0].choice) return null;
    ballots.push({ voter, choice: matches[0].choice });
  }
  return ballots;
};

const readElection = (run: AnalyticsRuntimeState, stage: Stage, decision: Decision): Election | null => {
  const candidates = decision.inputs.filter((input) => input.kind === stage);
  const counts = new Map(candidates.map(({ agent }) => [agent, 0]));
  if (counts.size !== candidates.length || candidates.some(({ agent }) => !decision.activeRoster.includes(agent))) return null;
  const ballots = publishedBallots(run, stage, decision);
  if (!ballots) return null;
  for (const { choice } of ballots) {
    const count = counts.get(choice);
    if (count === undefined) return null;
    counts.set(choice, count + 1);
  }
  if (decision.kind === "plan-selection" && decision.selectedAgents.length !== 1) return null;
  const winner = decision.kind === "plan-selection" ? decision.selectedAgents[0] : decision.winner;
  if (decision.kind === "implementation-selection") {
    const selected = candidates.find(({ agent }) => agent === winner);
    if (decision.reviser !== winner || selected?.productPin !== decision.implementationPin) return null;
  }
  const best = Math.max(...counts.values());
  const leaders = [...counts.keys()].filter((id) => counts.get(id) === best).sort();
  if (!leaders.includes(winner)) return null;
  const tied = leaders.length > 1;
  if (decision.algorithm === "plurality-draw-v2" &&
    (!decision.tiedAgents || !sameOrder(decision.tiedAgents, tied ? leaders : []))) return null;
  const category = tied ? "tie-break" : best === ballots.length ? "unanimous" :
    best * 2 > ballots.length ? "majority" : "plurality";
  const other = [...counts].filter(([id]) => id !== winner).map(([, votes]) => votes);
  return { winner, algorithm: decision.algorithm, counts, ballots, leaders, category,
    margin: best - Math.max(0, ...other), share: best / ballots.length };
};

// A decision-derived append can be durable before its cursor. Only a replacement
// chain or a confirmed drop invalidating the old electorate proves supersession.
const supersededCount = (run: AnalyticsRuntimeState, stage: Stage, current: Decision | null): number => {
  const kind = `${stage}-selection`;
  const history = new Map<string, { previous: string | null; roster: unknown[] }>();
  const removed = new Set<string>();
  const follow = (first: string | null) => {
    let id = first;
    while (id && id.startsWith(kind + ":") && id !== current?.decisionId && !removed.has(id)) {
      removed.add(id);
      id = history.get(id)?.previous ?? null;
    }
  };
  for (const { type, details, agent } of run.journal) {
    if (type === "decision-derived" && details.kind === kind && typeof details.decisionId === "string" &&
      Array.isArray(details.activeRoster)) {
      history.set(details.decisionId, {
        previous: typeof details.supersedes === "string" ? details.supersedes : null,
        roster: details.activeRoster
      });
    }
    if (type === "agent-dropped" && agent && !run.activeRoster.includes(agent)) {
      for (const [id, record] of history) if (record.roster.includes(agent)) follow(id);
    }
  }
  follow(current?.supersedes ?? null);
  return removed.size;
};

export const electionRows = (run: AnalyticsRuntimeState): ElectionRow[] => stages.map((stage): ElectionRow => {
  const decision = stage === "plan" ? run.derived.planSelection : run.derived.implementationSelection;
  const row = { issue: run.start.issue, stage, superseded: supersededCount(run, stage, decision) };
  if (run.profile === "solo") return { ...row, election: null, reason: "solo" };
  if (run.profile && !stepsForProfile(run.profile).includes(steps[stage])) {
    return { ...row, election: null, reason: "outside profile" };
  }
  if ((decision?.activeRoster ?? run.activeRoster).length === 1) return { ...row, election: null, reason: "solo" };
  if (!decision) return { ...row, election: null, reason: run.completed || run.abandoned ? "missing" : "pending" };
  const election = readElection(run, stage, decision);
  return election ? { ...row, election } : { ...row, election: null, reason: "missing" };
});

const categories = () => ({ unanimous: 0, majority: 0, plurality: 0, "tie-break": 0 });
const agentStats = () => ({
  cast: 0, eligible: 0, wins: 0, categories: categories(), self: 0, peers: 0, opportunities: 0,
  votes: new Map<string, { votes: number; opportunities: number }>()
});

export const summarizeStage = (rows: readonly ElectionRow[], stage: Stage) => {
  const agents = new Map<string, ReturnType<typeof agentStats>>();
  const excluded = { missing: 0, pending: 0, solo: 0, "outside profile": 0, superseded: 0 };
  const wins = categories();
  let elections = 0, ballots = 0, self = 0, margin = 0, share = 0;
  for (const row of rows) {
    if (row.stage !== stage) continue;
    excluded.superseded += row.superseded;
    if (!row.election) {
      excluded[row.reason]++;
      continue;
    }
    const result = row.election;
    elections++;
    ballots += result.ballots.length;
    margin += result.margin;
    share += result.share;
    wins[result.category]++;
    for (const { voter } of result.ballots) if (!agents.has(voter)) agents.set(voter, agentStats());
    const winner = agents.get(result.winner)!;
    winner.wins++;
    winner.categories[result.category]++;
    for (const candidate of result.counts.keys()) agents.get(candidate)!.eligible++;
    for (const { voter, choice } of result.ballots) {
      const from = agents.get(voter)!;
      from.cast++;
      if (choice === voter) {
        self++;
        from.self++;
      }
      for (const candidate of result.counts.keys()) {
        const cell = from.votes.get(candidate) ?? { votes: 0, opportunities: 0 };
        cell.opportunities++;
        if (candidate === choice) cell.votes++;
        from.votes.set(candidate, cell);
        if (candidate !== voter) {
          const to = agents.get(candidate)!;
          to.opportunities++;
          if (candidate === choice) to.peers++;
        }
      }
    }
  }
  return { stage, elections, ballots, self, wins, excluded, agents,
    meanMargin: elections ? margin / elections : null, meanShare: elections ? share / elections : null };
};
