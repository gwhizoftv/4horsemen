import { ownerPhaseTransition, type JournalEvent, type StartState } from "./state.js";
import { stages, summarizeStage, type ElectionRow } from "./electionAnalytics.js";
import { FINAL_REVIEW_ROUNDS } from "./protocol.js";
import { readCursorHookUsage } from "./cursorHookUsage.js";
import { verificationMeasurementSchema } from "./verificationLog.js";
import {
  readTranscript,
  type AnalyticsCoverage,
  type TokenUsage,
  type TranscriptReadResult,
  type TranscriptVendor,
  type UsageVendor
} from "./transcriptRead.js";

export type MetricState = "complete" | "in-progress" | "invalid";

export type PhaseAnalytics = {
  index: number;
  name: string;
  round: number | null;
  startedAt: string;
  endedAt: string;
  durationMs: number | null;
  state: MetricState;
  actions: number;
};

export type WaitAnalytics = {
  agent: string;
  count: number;
  medianMs: number | null;
  maxMs: number | null;
};

export type IntervalAnalytics = {
  count: number;
  medianMs: number | null;
  maxMs: number | null;
};

export type FinalCheckAnalytics = {
  at: string;
  agent: string | null;
  name: string | null;
  tier: string | null;
  exitCode: number | null;
  durationMs: number | null;
};

export type PhaseUsageAnalytics = {
  phaseIndex: number;
  phase: string;
  round: number | null;
  tokens: TokenUsage | null;
  toolCalls: number | null;
  tokenCoverage: AnalyticsCoverage;
  toolCoverage: AnalyticsCoverage;
};

export type AgentUsageAnalytics = {
  agent: string;
  vendor: UsageVendor | null;
  tokenCoverage: AnalyticsCoverage;
  tokenReason: string | null;
  toolCoverage: AnalyticsCoverage;
  toolReason: string | null;
  phases: PhaseUsageAnalytics[];
  unassigned: {
    tokens: TokenUsage;
    toolCalls: number;
    records: number;
    tokenRecords: number;
    toolRecords: number;
  };
};

/** One accepted final review, with the author's matching answer. Null counts mean no answer was accepted. */
export type FinalReviewRoundAnalytics = {
  round: number;
  reviewer: string;
  reviewedSha: string;
  blocking: number;
  minor: number;
  fixed: string[];
  rejected: string[];
  unanswered: string[];
};

export type FinalReviewAnalytics = {
  issue: number;
  /** `incomplete`: a review or answer is still owed, or the run ended first. */
  state: "complete" | "skipped" | "incomplete";
  skipped: string | null;
  rounds: FinalReviewRoundAnalytics[];
  /** Whole workflow intervals, so waits and CLI restarts count. */
  reviewMs: number | null;
  fixMs: number | null;
};

export type AnalyticsReport = {
  issue: number;
  /** Null on runs that never reached a final review, including every older run. */
  finalReview: FinalReviewAnalytics | null;
  elections?: ElectionRow[];
  source: {
    formatVersion: number;
    legacy: boolean;
    skippedJournalRecords: number;
  };
  phaseCount: number;
  run: {
    startedAt: string;
    endedAt: string;
    durationMs: number | null;
    pausedMs: number | null;
    unpausedMs: number | null;
    state: MetricState;
  };
  phases: PhaseAnalytics[];
  waits: WaitAnalytics[];
  /** Agent ballot/response wait: nudged → response-accepted (excludes publication). */
  responseLatency: WaitAnalytics[];
  /** Coordinator evidence publication: ballot-batch-pending → published (retries do not add agent turns). */
  evidencePublicationLatency: IntervalAnalytics;
  finalChecks: FinalCheckAnalytics[];
  verification: {
    recordedRunners: number;
    skipped: number;
    artifactValidations: number;
    aggregateRunnerMs: number | null;
    /** Union of recorded runner intervals, including limiter queue wait, not summed concurrent waits. */
    criticalPathWaitMs: number | null;
    byPhase: Record<string, number>;
    /** Executed runners and their time by owner: hook, coordinator candidate, or coordinator final gate. */
    byTrigger: Record<"hook" | "candidate" | "final", { runners: number; runnerMs: number | null }>;
    /** Commands satisfied by a trusted receipt or by joining another runner's execution. */
    reused: number;
    joined: number;
    /** Original durations of the executions that reused or joined results replaced. */
    avoidedMs: number;
    queueWaitMs: number;
  };
  usage: {
    agents: AgentUsageAnalytics[];
    tokenTotal: TokenUsage | null;
    tokenTotalReason: string | null;
  } | null;
};

export type AnalyticsStart = Pick<StartState, "issue" | "originalRoster" | "createdAt">;

type JsonObject = Record<string, unknown>;
type ActionTurn = {
  actionId: string;
  agent: string;
  sessionId: string;
  turnId: string;
  startedMs: number;
  endedMs: number | null;
  phaseIndex: number | null;
};

type TurnPhaseResolution = {
  phaseIndex: number | null;
  exact: boolean;
  sharedVendorTurn: boolean;
};

const resolveTurnPhase = (
  matching: readonly ActionTurn[],
  singleMatchExact: boolean
): TurnPhaseResolution => {
  if (matching.length === 0) return { phaseIndex: null, exact: false, sharedVendorTurn: false };
  if (matching.length === 1) {
    const phaseIndex = matching[0]?.phaseIndex ?? null;
    return { phaseIndex, exact: phaseIndex !== null && singleMatchExact, sharedVendorTurn: false };
  }
  const first = matching[0];
  if (
    first === undefined ||
    matching.some((turn) => turn.sessionId !== first.sessionId || turn.turnId !== first.turnId)
  ) {
    return { phaseIndex: null, exact: false, sharedVendorTurn: false };
  }
  const selected = matching.reduce((latest, turn) =>
    turn.startedMs > latest.startedMs ? turn : latest
  );
  return { phaseIndex: selected.phaseIndex, exact: false, sharedVendorTurn: true };
};

/**
 * The action owning `at` within one vendor turn shared by `siblings`: its slice runs from its prompt to
 * the next sibling's prompt and never past its own stop; an unstopped last action is bounded by its
 * phase. Null when `at` is missing, outside every slice, or claimed by tied prompts in different phases.
 */
const sharedTurnOwner = (
  siblings: readonly ActionTurn[],
  phases: readonly PhaseAnalytics[],
  at: string | null
): ActionTurn | null => {
  const atMs = at === null ? null : milliseconds(at);
  if (at === null || atMs === null) return null;
  const owners = siblings.filter((turn) => {
    if (atMs < turn.startedMs) return false;
    const nextStart = siblings.reduce<number | null>(
      (next, other) =>
        other.startedMs > turn.startedMs && (next === null || other.startedMs < next) ? other.startedMs : next,
      null
    );
    if (nextStart !== null && atMs >= nextStart) return false;
    if (turn.endedMs !== null) return atMs <= turn.endedMs;
    return nextStart !== null || (turn.phaseIndex !== null && phaseIndexAt(phases, at) === turn.phaseIndex);
  });
  const first = owners[0];
  return first !== undefined && owners.every((turn) => turn.phaseIndex === first.phaseIndex) ? first : null;
};

const object = (value: unknown): JsonObject | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : null;
const string = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const integer = (value: unknown): number | null => (typeof value === "number" && Number.isInteger(value) ? value : null);
const nonnegativeInteger = (value: unknown): number | null => {
  const parsed = integer(value);
  return parsed !== null && parsed >= 0 ? parsed : null;
};
const milliseconds = (value: string): number | null => {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const emptyTokens = (): TokenUsage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: null });
const addTokens = (left: TokenUsage, right: TokenUsage): TokenUsage => ({
  input: left.input + right.input,
  output: left.output + right.output,
  cacheRead: left.cacheRead + right.cacheRead,
  cacheWrite: left.cacheWrite + right.cacheWrite,
  reasoning:
    left.reasoning === null && right.reasoning === null ? null : (left.reasoning ?? 0) + (right.reasoning ?? 0)
});

const coverageRank: Record<AnalyticsCoverage, number> = {
  complete: 0,
  partial: 1,
  unsupported: 2,
  unavailable: 3
};

const combineTranscriptCoverage = (
  results: readonly TranscriptReadResult[],
  metric: "tokenCoverage" | "toolCoverage"
): AnalyticsCoverage => {
  if (results.length === 0 || results.every((result) => result[metric] === "unavailable")) return "unavailable";
  if (results.every((result) => result[metric] === "unsupported" || result[metric] === "unavailable")) {
    return results.some((result) => result[metric] === "unsupported") ? "unsupported" : "unavailable";
  }
  if (results.some((result) => result[metric] !== "complete")) return "partial";
  return "complete";
};

const worseCoverage = (left: AnalyticsCoverage, right: AnalyticsCoverage): AnalyticsCoverage =>
  coverageRank[left] >= coverageRank[right] ? left : right;

const median = (values: readonly number[]): number | null => {
  if (values.length === 0) return null;
  const ordered = [...values].sort((left, right) => left - right);
  return ordered[Math.floor(ordered.length / 2)] ?? null;
};

const phaseIndexAt = (phases: readonly PhaseAnalytics[], at: string): number | null => {
  const target = milliseconds(at);
  if (target === null) return null;
  for (const phase of phases) {
    const start = milliseconds(phase.startedAt);
    const end = milliseconds(phase.endedAt);
    if (start !== null && end !== null && target >= start && (target < end || phase.index === phases.length - 1 && target === end)) {
      return phase.index;
    }
  }
  return null;
};

const derivePhases = (start: AnalyticsStart, journal: readonly JournalEvent[], now: string): PhaseAnalytics[] => {
  const startedEvent = journal.find((event) => event.type === "started");
  const started = startedEvent?.at ?? start.createdAt;
  const phases: PhaseAnalytics[] = [];
  let phaseStart = started;
  // Journals from issues that began with a separate join do not name their first step.
  let activeName: string | null = string(object(startedEvent?.details)?.stepId) ?? "R1.join";
  let activeRound: number | null = null;
  for (const gate of journal) {
    const transition = ownerPhaseTransition(gate);
    if (gate.type !== "gate-advanced" && transition === null) continue;
    const details = transition === null ? object(gate.details) : {
      from: transition.from.stepId, to: transition.to.stepId, round: transition.to.round
    };
    const name = string(details?.from);
    if (name === null) continue;
    const startMs = milliseconds(phaseStart);
    const endMs = milliseconds(gate.at);
    const valid = startMs !== null && endMs !== null && endMs >= startMs;
    phases.push({
      index: phases.length,
      name,
      // Older journals can omit the transition that reopened selection.
      round: name === activeName ? activeRound : null,
      startedAt: phaseStart,
      endedAt: gate.at,
      durationMs: valid ? endMs - startMs : null,
      state: valid ? "complete" : "invalid",
      actions: 0
    });
    phaseStart = gate.at;
    activeName = string(details?.to);
    activeRound = activeName?.startsWith("R6.") === true || activeName === "R3.plan-revise" || activeName === "R3.plan-verify"
      ? integer(details?.round) : null;
  }
  if (activeName !== null) {
    const startMs = milliseconds(phaseStart);
    const endMs = milliseconds(now);
    const valid = startMs !== null && endMs !== null && endMs >= startMs;
    phases.push({
      index: phases.length,
      name: activeName,
      round: activeRound,
      startedAt: phaseStart,
      endedAt: now,
      durationMs: valid ? endMs - startMs : null,
      state: valid ? "in-progress" : "invalid",
      actions: 0
    });
  }
  for (const event of journal) {
    if (event.type !== "action-prepared") continue;
    const index = phaseIndexAt(phases, event.at);
    if (index !== null && phases[index] !== undefined) phases[index].actions += 1;
  }
  return phases;
};

const deriveActionTurns = (journal: readonly JournalEvent[], phases: readonly PhaseAnalytics[]): ActionTurn[] => {
  const preparedPhase = new Map<string, number | null>();
  for (const event of journal) {
    if (event.type === "action-prepared" && event.actionId !== undefined) {
      preparedPhase.set(event.actionId, phaseIndexAt(phases, event.at));
    }
  }

  const lifecycle = journal.filter((event) => event.type === "agent-lifecycle");
  const turns: ActionTurn[] = [];
  const seen = new Set<string>();
  for (const event of lifecycle) {
    if (event.agent === undefined || event.actionId === undefined) continue;
    const details = object(event.details);
    if (details?.kind !== "prompt-submitted") continue;
    const sessionId = string(details.sessionId);
    const turnId = string(details.turnId);
    const startedMs = milliseconds(event.at);
    if (sessionId === null || turnId === null || startedMs === null) continue;
    const key = `${event.agent}\u0000${event.actionId}\u0000${sessionId}\u0000${turnId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const stopped = lifecycle.find((candidate) => {
      if (candidate.agent !== event.agent || candidate.sequence <= event.sequence) return false;
      const candidateDetails = object(candidate.details);
      return (
        candidateDetails?.kind === "stopped" &&
        string(candidateDetails.sessionId) === sessionId &&
        string(candidateDetails.turnId) === turnId
      );
    });
    turns.push({
      actionId: event.actionId,
      agent: event.agent,
      sessionId,
      turnId,
      startedMs,
      endedMs: stopped === undefined ? null : milliseconds(stopped.at),
      phaseIndex: preparedPhase.get(event.actionId) ?? null
    });
  }
  return turns;
};

const deriveWaits = (roster: readonly string[], journal: readonly JournalEvent[]): WaitAnalytics[] => {
  const waits = new Map<string, number[]>();
  for (const agent of roster) waits.set(agent, []);
  const pendingNudge = new Map<string, number>();
  for (const event of journal) {
    if (event.actionId === undefined || event.agent === undefined) continue;
    const key = `${event.agent}\u0000${event.actionId}`;
    if (event.type === "nudged") {
      const at = milliseconds(event.at);
      if (at !== null && !pendingNudge.has(key)) pendingNudge.set(key, at);
    } else if (event.type === "intent-seen") {
      const from = pendingNudge.get(key);
      const to = milliseconds(event.at);
      if (from !== undefined && to !== null && to >= from) {
        const values = waits.get(event.agent) ?? [];
        values.push(to - from);
        waits.set(event.agent, values);
        pendingNudge.delete(key);
      }
    }
  }
  return [...waits.entries()]
    .map(([agent, values]) => ({
      agent,
      count: values.length,
      medianMs: median(values),
      maxMs: values.length === 0 ? null : Math.max(...values)
    }))
    .sort((left, right) => left.agent.localeCompare(right.agent));
};

/**
 * Agent response latency for ballot actions: nudged → response-accepted.
 * Publication retries and ballot-batch events are excluded; they are not agent turns.
 */
const deriveResponseLatency = (
  roster: readonly string[],
  journal: readonly JournalEvent[]
): WaitAnalytics[] => {
  const waits = new Map<string, number[]>();
  for (const agent of roster) waits.set(agent, []);
  const pendingNudge = new Map<string, number>();
  for (const event of journal) {
    if (event.actionId === undefined || event.agent === undefined) continue;
    const key = `${event.agent}\u0000${event.actionId}`;
    if (event.type === "nudged") {
      const at = milliseconds(event.at);
      if (at !== null && !pendingNudge.has(key)) pendingNudge.set(key, at);
    } else if (event.type === "response-accepted") {
      const from = pendingNudge.get(key);
      const to = milliseconds(event.at);
      if (from !== undefined && to !== null && to >= from) {
        const values = waits.get(event.agent) ?? [];
        values.push(to - from);
        waits.set(event.agent, values);
        pendingNudge.delete(key);
      }
    }
  }
  return [...waits.entries()]
    .map(([agent, values]) => ({
      agent,
      count: values.length,
      medianMs: median(values),
      maxMs: values.length === 0 ? null : Math.max(...values)
    }))
    .sort((left, right) => left.agent.localeCompare(right.agent));
};

/**
 * Coordinator evidence-publication latency: first ballot-batch-pending for a
 * batchId → ballot-batch-published. Failed retries do not start a new interval
 * and are not counted as agent turns.
 */
const deriveEvidencePublicationLatency = (journal: readonly JournalEvent[]): IntervalAnalytics => {
  const pendingAt = new Map<string, number>();
  const durations: number[] = [];
  for (const event of journal) {
    const details = object(event.details);
    const batchId = string(details?.batchId);
    if (batchId === null) continue;
    if (event.type === "ballot-batch-pending") {
      const at = milliseconds(event.at);
      if (at !== null && !pendingAt.has(batchId)) pendingAt.set(batchId, at);
    } else if (event.type === "ballot-batch-published") {
      const from = pendingAt.get(batchId);
      const to = milliseconds(event.at);
      if (from !== undefined && to !== null && to >= from) {
        durations.push(to - from);
        pendingAt.delete(batchId);
      }
    } else if (event.type === "ballot-batch-failed" || event.type === "ballot-batch-invalidated") {
      // Keep the original pending timestamp so a later publish still measures
      // wall time from first enqueue; do not treat the failure as a new turn.
    }
  }
  return {
    count: durations.length,
    medianMs: median(durations),
    maxMs: durations.length === 0 ? null : Math.max(...durations)
  };
};

const derivePausedMs = (
  journal: readonly JournalEvent[],
  startedAt: string,
  endedAt: string
): number | null => {
  const startMs = milliseconds(startedAt);
  const endMs = milliseconds(endedAt);
  if (startMs === null || endMs === null || endMs < startMs) return null;
  let pausedAt: number | null = null;
  let pausedMs = 0;
  for (const event of journal) {
    if (event.type !== "paused" && event.type !== "resumed") continue;
    const at = milliseconds(event.at);
    if (at === null) return null;
    if (event.type === "paused") {
      if (pausedAt === null && at <= endMs) pausedAt = Math.max(at, startMs);
      continue;
    }
    if (pausedAt === null || at < startMs) continue;
    if (at < pausedAt) return null;
    pausedMs += Math.max(0, Math.min(at, endMs) - pausedAt);
    pausedAt = null;
  }
  if (pausedAt !== null) pausedMs += Math.max(0, endMs - pausedAt);
  return Math.min(pausedMs, endMs - startMs);
};

const deriveFinalChecks = (journal: readonly JournalEvent[]): FinalCheckAnalytics[] =>
  journal
    .filter((event) => event.type === "final-check")
    .map((event) => {
      const details = object(event.details);
      return {
        at: event.at,
        agent: event.agent ?? null,
        name: string(details?.name),
        tier: string(details?.tier),
        exitCode: integer(details?.exitCode),
        durationMs: nonnegativeInteger(details?.durationMs)
      };
    });

const deriveVerification = (journal: readonly JournalEvent[]): AnalyticsReport["verification"] => {
  const measurements = journal.filter((event) => event.type === "verification-run")
    .flatMap((event) => {
      const parsed = verificationMeasurementSchema.strip().safeParse(event.details);
      return parsed.success ? [parsed.data] : [];
    });
  const runners = measurements.filter((row) => row.command !== null);
  const intervals = runners.map((row) => [Date.parse(row.startedAt) - (row.queueWaitMs ?? 0), Date.parse(row.completedAt)] as const)
    .sort((a, b) => a[0] - b[0]);
  const valid = measurements.length > 0 && runners.every((row) => row.durationMs !== null) && intervals.every(([from, to]) => to >= from);
  let end = -Infinity, wait = 0;
  for (const [from, to] of intervals) {
    wait += Math.max(0, to - Math.max(from, end));
    end = Math.max(end, to);
  }
  const byPhase: Record<string, number> = {};
  for (const row of runners) byPhase[row.phase] = (byPhase[row.phase] ?? 0) + 1;
  const byTrigger: AnalyticsReport["verification"]["byTrigger"] = {
    hook: { runners: 0, runnerMs: 0 }, candidate: { runners: 0, runnerMs: 0 }, final: { runners: 0, runnerMs: 0 }
  };
  for (const row of runners) {
    const bucket = byTrigger[row.trigger === "hook" ? "hook" : row.phase === "candidate" ? "candidate" : "final"];
    bucket.runners += 1;
    bucket.runnerMs = bucket.runnerMs === null || row.durationMs === null ? null : bucket.runnerMs + row.durationMs;
  }
  const shared = journal.filter((event) => event.type === "verification-reused" || event.type === "verification-joined");
  return {
    recordedRunners: runners.length,
    skipped: measurements.length - runners.length,
    artifactValidations: journal.filter((event) => event.type === "verify-result").length,
    aggregateRunnerMs: valid ? runners.reduce((sum, row) => sum + row.durationMs!, 0) : null,
    criticalPathWaitMs: valid ? wait : null,
    byPhase,
    byTrigger,
    reused: shared.filter((event) => event.type === "verification-reused").length,
    joined: shared.filter((event) => event.type === "verification-joined").length,
    avoidedMs: shared.reduce((sum, event) => sum + (nonnegativeInteger(object(event.details)?.originalDurationMs) ?? 0), 0),
    queueWaitMs: runners.reduce((sum, row) => sum + (row.queueWaitMs ?? 0), 0)
  };
};

/** Returning to one of these withdraws the agreed revision, and with it every review of that revision. */
const WITHDRAWS_FINAL_REVIEWS: ReadonlySet<string> = new Set(["R3.plan-ballot", "R3.plan-revise", "R4.implement", "R5.compare-ballot", "R6.revise"]);

export const deriveFinalReview = (
  issue: number, journal: readonly JournalEvent[], phases: readonly PhaseAnalytics[]
): FinalReviewAnalytics | null => {
  const entries = (value: unknown): JsonObject[] => Array.isArray(value) ? value.map(object).filter((entry): entry is JsonObject => entry !== null) : [];
  // Replayed journal lines name the same submission, so key by it.
  const rounds = new Map<string, FinalReviewRoundAnalytics>();
  let skipped: string | null = null;
  let withdrawnAt = "";
  for (const event of journal) {
    const details = object(event.details);
    const moved = ownerPhaseTransition(event);
    if (moved !== null && moved.to.stepId !== null && WITHDRAWS_FINAL_REVIEWS.has(moved.to.stepId)) {
      rounds.clear();
      skipped = null;
      withdrawnAt = event.at;
    }
    if (event.type === "final-review-skipped") skipped = string(details?.reason) ?? "reason not recorded";
    if (event.type === "final-review-accepted" && event.submissionSha !== undefined && !rounds.has(event.submissionSha)) {
      const findings = entries(details?.findings);
      const count = (severity: string) => findings.filter((entry) => entry.severity === severity).length;
      rounds.set(event.submissionSha, { round: integer(details?.round) ?? 0, reviewer: event.agent ?? "unknown",
        reviewedSha: string(details?.reviewedSha) ?? "unknown", blocking: count("blocking"), minor: count("minor"),
        fixed: [], rejected: [], unanswered: findings.map((entry) => string(entry.id) ?? "unknown") });
    }
    if (event.type === "final-fix-accepted") {
      const review = rounds.get(string(details?.reviewSubmissionSha) ?? "");
      for (const { id, disposition } of review === undefined ? [] : entries(details?.dispositions)) {
        const index = review!.unanswered.indexOf(string(id) ?? "");
        if (index < 0 || (disposition !== "fixed" && disposition !== "rejected")) continue;
        review![disposition].push(...review!.unanswered.splice(index, 1));
      }
    }
  }
  const current = phases.filter((phase) => phase.startedAt >= withdrawnAt);
  const elapsed = (name: string): number | null => {
    const matching = current.filter((phase) => phase.name === name);
    return matching.some((phase) => phase.durationMs === null) ? null : matching.reduce((sum, phase) => sum + phase.durationMs!, 0);
  };
  if (rounds.size === 0 && skipped === null && !current.some((phase) => phase.name === "R6.final-review")) return null;
  const last = [...rounds.values()].at(-1);
  const done = last !== undefined && (last.blocking === 0 || (last.round === FINAL_REVIEW_ROUNDS && last.unanswered.length === 0));
  return { issue, state: done ? "complete" : skipped !== null ? "skipped" : "incomplete", skipped, rounds: [...rounds.values()],
    reviewMs: elapsed("R6.final-review"), fixMs: elapsed("R6.final-fix") };
};

/** The same summary for a completed run read outside its own report. */
export const finalReviewForRun = (start: AnalyticsStart, journal: readonly JournalEvent[]): FinalReviewAnalytics | null =>
  deriveFinalReview(start.issue, journal, derivePhases(start, journal, journal.at(-1)?.at ?? start.createdAt));

const usageVendorForAgent = (agent: string, journal: readonly JournalEvent[]): UsageVendor | null => {
  if (agent === "cursor") return "cursor";
  for (const event of [...journal].reverse()) {
    if (event.type !== "agent-lifecycle" || event.agent !== agent) continue;
    const vendor = string(object(event.details)?.vendor);
    if (vendor === "claude" || vendor === "codex") return vendor;
  }
  return agent === "claude" || agent === "codex" ? agent : null;
};

const unavailableUsage = (
  agent: string,
  vendor: UsageVendor | null,
  phases: readonly PhaseAnalytics[],
  reason: string
): AgentUsageAnalytics => ({
  agent,
  vendor,
  tokenCoverage: "unavailable",
  tokenReason: reason,
  toolCoverage: "unavailable",
  toolReason: reason,
  phases: phases.map((phase) => ({
    phaseIndex: phase.index,
    phase: phase.name,
    round: phase.round,
    tokens: null,
    toolCalls: null,
    tokenCoverage: "unavailable",
    toolCoverage: "unavailable"
  })),
  unassigned: { tokens: emptyTokens(), toolCalls: 0, records: 0, tokenRecords: 0, toolRecords: 0 }
});

export type BuildAnalyticsInput = {
  start: AnalyticsStart;
  elections?: ElectionRow[];
  journal: readonly JournalEvent[];
  activeRoster?: readonly string[];
  now?: string;
  transcriptRoots?: Partial<Record<TranscriptVendor, string | null>>;
  source?: AnalyticsReport["source"];
};

export const buildAnalytics = (input: BuildAnalyticsInput): AnalyticsReport => {
  if (!input.journal.some((event) => event.type === "started")) {
    throw new Error(`No journal exists for issue ${input.start.issue}.`);
  }
  const now = input.now ?? new Date().toISOString();
  const roster = [...(input.activeRoster ?? input.start.originalRoster)];
  const phases = derivePhases(input.start, input.journal, now);
  const gates = input.journal.filter((event) => event.type === "gate-advanced");
  const terminalGate = [...gates].reverse().find((event) => object(event.details)?.to === null);
  const startedAt = input.journal.find((event) => event.type === "started")?.at ?? input.start.createdAt;
  const endedAt = terminalGate?.at ?? now;
  const startMs = milliseconds(startedAt);
  const endMs = milliseconds(endedAt);
  const runValid = startMs !== null && endMs !== null && endMs >= startMs;
  const runState: MetricState = !runValid ? "invalid" : terminalGate === undefined ? "in-progress" : "complete";
  const turns = deriveActionTurns(input.journal, phases);
  const hasSessionIdentity = input.journal.some((event) => {
    if (event.type !== "agent-lifecycle") return false;
    const details = object(event.details);
    return string(details?.sessionId) !== null || string(details?.turnId) !== null;
  });

  let usage: AnalyticsReport["usage"] = null;
  if (hasSessionIdentity) {
    const agents: AgentUsageAnalytics[] = [];
    for (const agent of roster) {
      const vendor = usageVendorForAgent(agent, input.journal);
      if (vendor === null) {
        agents.push(unavailableUsage(agent, vendor, phases, "no supported local usage store for this agent"));
        continue;
      }
      const agentTurns = turns.filter((turn) => turn.agent === agent);
      const sessions = [...new Set(agentTurns.map((turn) => turn.sessionId))];
      if (sessions.length === 0) {
        agents.push(unavailableUsage(agent, vendor, phases, "no journaled session identity for this agent"));
        continue;
      }
      const attemptedActions = new Set(
        input.journal
          .filter((event) => event.type === "nudged" && event.agent === agent && event.actionId !== undefined)
          .map((event) => event.actionId as string)
      );
      const boundActions = new Set(agentTurns.map((turn) => turn.actionId));
      const missingIdentity = [...attemptedActions].filter((actionId) => !boundActions.has(actionId));
      const results = sessions.map((sessionId) =>
        vendor === "cursor"
          ? readCursorHookUsage(input.journal, sessionId)
          : readTranscript({ vendor, sessionId, root: input.transcriptRoots?.[vendor] ?? null })
      );
      let tokenCoverage = combineTranscriptCoverage(results, "tokenCoverage");
      let toolCoverage = combineTranscriptCoverage(results, "toolCoverage");
      const tokenReasons = results
        .filter((result) => result.tokenReason !== null)
        .map((result) => `${result.sessionId}: ${result.tokenReason}`);
      const toolReasons = results
        .filter((result) => result.toolReason !== null)
        .map((result) => `${result.sessionId}: ${result.toolReason}`);
      if (missingIdentity.length > 0) {
        tokenCoverage = worseCoverage(tokenCoverage, "partial");
        toolCoverage = worseCoverage(toolCoverage, "partial");
        const identityReason = `${missingIdentity.length} attempted action(s) have no complete session/turn identity`;
        tokenReasons.push(identityReason);
        toolReasons.push(identityReason);
      }
      const phaseUsage: PhaseUsageAnalytics[] = phases.map((phase) => ({
        phaseIndex: phase.index,
        phase: phase.name,
        round: phase.round,
        tokens: emptyTokens(),
        toolCalls: 0,
        tokenCoverage,
        toolCoverage
      }));
      let unassignedTokens = emptyTokens();
      let unassignedTools = 0;
      let unassignedRecords = 0;
      let unassignedTokenRecords = 0;
      let unassignedToolRecords = 0;
      let tokenFallbackUsed = false;
      let toolFallbackUsed = false;
      let sharedTurnTokenFallbackUsed = false;
      let sharedTurnToolFallbackUsed = false;

      const assign = (
        phaseIndex: number | null,
        record: {
          tokens: TokenUsage;
          toolCalls: number;
          tokenRecords: number;
          toolRecords: number;
        },
        exact: boolean
      ): void => {
        if (phaseIndex === null || phaseUsage[phaseIndex] === undefined) {
          if (record.tokenRecords > 0) {
            unassignedTokens = addTokens(unassignedTokens, record.tokens);
            unassignedTokenRecords += record.tokenRecords;
            tokenCoverage = worseCoverage(tokenCoverage, "partial");
          }
          if (record.toolRecords > 0) {
            unassignedTools += record.toolCalls;
            unassignedToolRecords += record.toolRecords;
            toolCoverage = worseCoverage(toolCoverage, "partial");
          }
          unassignedRecords += record.tokenRecords + record.toolRecords;
          return;
        }
        const bucket = phaseUsage[phaseIndex];
        if (record.tokenRecords > 0) bucket.tokens = addTokens(bucket.tokens ?? emptyTokens(), record.tokens);
        if (record.toolRecords > 0) bucket.toolCalls = (bucket.toolCalls ?? 0) + record.toolCalls;
        if (!exact && record.tokenRecords > 0) {
          tokenFallbackUsed = true;
          tokenCoverage = worseCoverage(tokenCoverage, "partial");
          bucket.tokenCoverage = worseCoverage(bucket.tokenCoverage, "partial");
        }
        if (!exact && record.toolRecords > 0) {
          toolFallbackUsed = true;
          toolCoverage = worseCoverage(toolCoverage, "partial");
          bucket.toolCoverage = worseCoverage(bucket.toolCoverage, "partial");
        }
      };

      const turnGroups = new Map<string, ActionTurn[]>();
      for (const turn of agentTurns) {
        const key = `${turn.sessionId}\u0000${turn.turnId}`;
        turnGroups.set(key, [...(turnGroups.get(key) ?? []), turn]);
      }
      const sharedTurnGroups = vendor === "codex" ? [...turnGroups.values()].filter((group) => group.length > 1) : [];

      for (const result of results) {
        for (const turnUsage of result.turns) {
          const matching = agentTurns.filter(
            (turn) => turn.sessionId === result.sessionId && turn.turnId === turnUsage.turnId
          );
          const resolved = resolveTurnPhase(matching, true);
          if (vendor === "codex" && resolved.sharedVendorTurn && turnUsage.samples !== undefined) {
            for (const sample of turnUsage.samples) {
              const owner = sharedTurnOwner(matching, phases, sample.at);
              if (owner !== null) {
                assign(owner.phaseIndex, sample, owner.phaseIndex !== null);
                continue;
              }
              if (resolved.phaseIndex !== null) {
                if (sample.tokenRecords > 0) sharedTurnTokenFallbackUsed = true;
                if (sample.toolRecords > 0) sharedTurnToolFallbackUsed = true;
              }
              assign(resolved.phaseIndex, sample, false);
            }
            continue;
          }
          if (resolved.sharedVendorTurn && resolved.phaseIndex !== null) {
            if (turnUsage.tokenRecords > 0) sharedTurnTokenFallbackUsed = true;
            if (turnUsage.toolRecords > 0) sharedTurnToolFallbackUsed = true;
          }
          assign(resolved.phaseIndex, turnUsage, resolved.exact);
        }
        for (const record of result.unattributed) {
          const at = record.at === null ? null : milliseconds(record.at);
          const matching =
            at === null
              ? []
              : agentTurns.filter(
                  (turn) =>
                    turn.sessionId === result.sessionId &&
                    turn.endedMs !== null &&
                    at >= turn.startedMs &&
                    at <= turn.endedMs
                );
          const resolved = resolveTurnPhase(matching, record.windowAttribution === "exact");
          // A shared turn's slices bound its actions even before a stop is journaled; a complete
          // window from another turn still makes the record ambiguous.
          const owners = sharedTurnGroups
            .filter((group) => group[0]?.sessionId === result.sessionId)
            .map((group) => sharedTurnOwner(group, phases, record.at))
            .filter((owner): owner is ActionTurn => owner !== null);
          const owner = owners[0];
          if (owner !== undefined) {
            if (owners.length === 1 && matching.every((turn) => turn.turnId === owner.turnId)) {
              assign(owner.phaseIndex, record, owner.phaseIndex !== null && record.windowAttribution === "exact");
            } else {
              assign(null, record, false);
            }
            continue;
          }
          if (resolved.sharedVendorTurn && resolved.phaseIndex !== null) {
            if (record.tokenRecords > 0) sharedTurnTokenFallbackUsed = true;
            if (record.toolRecords > 0) sharedTurnToolFallbackUsed = true;
          }
          assign(resolved.phaseIndex, record, resolved.exact);
        }
      }
      if (unassignedTokenRecords > 0) tokenReasons.push("one or more measured token records are unassigned");
      if (unassignedToolRecords > 0) toolReasons.push("one or more measured tool records are unassigned");
      if (tokenFallbackUsed) {
        tokenReasons.push("one or more token records used a non-exact attribution fallback");
      }
      if (toolFallbackUsed) {
        toolReasons.push("one or more tool records used a non-exact attribution fallback");
      }
      if (sharedTurnTokenFallbackUsed) {
        tokenReasons.push("one or more token records were shared by one vendor turn across several actions");
      }
      if (sharedTurnToolFallbackUsed) {
        toolReasons.push("one or more tool records were shared by one vendor turn across several actions");
      }
      for (const phase of phaseUsage) {
        phase.tokenCoverage = worseCoverage(phase.tokenCoverage, tokenCoverage);
        phase.toolCoverage = worseCoverage(phase.toolCoverage, toolCoverage);
        if (tokenCoverage === "unavailable" || tokenCoverage === "unsupported") phase.tokens = null;
        if (toolCoverage === "unavailable" || toolCoverage === "unsupported") phase.toolCalls = null;
      }
      const tokenReason = [...new Set(tokenReasons)].join("; ");
      const toolReason = [...new Set(toolReasons)].join("; ");
      agents.push({
        agent,
        vendor,
        tokenCoverage,
        tokenReason: tokenReason === "" ? null : tokenReason,
        toolCoverage,
        toolReason: toolReason === "" ? null : toolReason,
        phases: phaseUsage,
        unassigned: {
          tokens: unassignedTokens,
          toolCalls: unassignedTools,
          records: unassignedRecords,
          tokenRecords: unassignedTokenRecords,
          toolRecords: unassignedToolRecords
        }
      });
    }

    const tokenTotal =
      phases.length > 0 &&
      agents.every((agent) => agent.tokenCoverage === "complete" && agent.unassigned.tokenRecords === 0)
        ? agents.reduce(
            (total, agent) =>
              agent.phases.reduce(
                (phaseTotal, phase) => addTokens(phaseTotal, phase.tokens ?? emptyTokens()),
                total
              ),
            emptyTokens()
          )
        : null;
    const tokenTotalBlockers = agents
      .filter((agent) => agent.tokenCoverage !== "complete" || agent.unassigned.tokenRecords > 0)
      .map((agent) =>
        `${agent.agent}: ${
          agent.tokenCoverage !== "complete"
            ? `coverage=${agent.tokenCoverage}`
            : `${agent.unassigned.tokenRecords} unassigned token record(s)`
        }`
      );
    const tokenTotalReason =
      phases.length === 0
        ? "no workflow phases were available"
        : tokenTotalBlockers.length === 0
          ? null
          : tokenTotalBlockers.join("; ");
    usage = {
      agents: agents.sort((left, right) => left.agent.localeCompare(right.agent)),
      tokenTotal,
      tokenTotalReason
    };
  }

  const durationMs = runValid ? endMs - startMs : null;
  const pausedMs = derivePausedMs(input.journal, startedAt, endedAt);

  return {
    issue: input.start.issue,
    finalReview: deriveFinalReview(input.start.issue, input.journal, phases),
    elections: input.elections,
    source: input.source ?? {
      formatVersion: input.journal[0]?.formatVersion ?? 4,
      legacy: false,
      skippedJournalRecords: 0
    },
    phaseCount: phases.length,
    run: {
      startedAt,
      endedAt,
      durationMs,
      pausedMs,
      unpausedMs: durationMs === null || pausedMs === null ? null : durationMs - pausedMs,
      state: runState
    },
    phases,
    waits: deriveWaits(roster, input.journal),
    responseLatency: deriveResponseLatency(roster, input.journal),
    evidencePublicationLatency: deriveEvidencePublicationLatency(input.journal),
    finalChecks: deriveFinalChecks(input.journal),
    verification: deriveVerification(input.journal),
    usage
  };
};

const formatDuration = (durationMs: number | null): string => {
  if (durationMs === null) return "invalid";
  return `${(durationMs / 60_000).toFixed(2)} min`;
};

const formatOptionalDuration = (durationMs: number | null): string =>
  durationMs === null ? "unavailable" : `${(durationMs / 1000).toFixed(1)}s`;

const formatTokens = (tokens: TokenUsage | null): string => {
  if (tokens === null) return "unavailable";
  return (
    `input=${tokens.input} output=${tokens.output} cacheRead=${tokens.cacheRead} cacheWrite=${tokens.cacheWrite}` +
    (tokens.reasoning === null ? "" : ` reasoning=${tokens.reasoning}`)
  );
};

const formatPhase = (phase: Pick<PhaseUsageAnalytics, "phase" | "round">): string =>
  `${phase.phase}${phase.round === null ? "" : ` round ${phase.round}`}`;

const fraction = (n: number, d: number) => d === 0 ? "n/a" : `${n}/${d}`;
const categories = (wins: Record<string, number>) =>
  Object.entries(wins).map(([name, count]) => `${name}=${count}`).join(" ");

export const renderElections = (rows: readonly ElectionRow[]): string => {
  const lines = ["Published selections (starting points for revision)"];
  for (const stage of stages) {
    const totals = summarizeStage(rows, stage);
    lines.push("", stage === "plan" ? "Plan (R3.plan-ballot)" : "Implementation (R5.compare-ballot)");
    for (const row of rows) {
      if (row.stage !== stage) continue;
      const prefix = `- Issue ${row.issue}${row.superseded ? ` (superseded=${row.superseded})` : ""}`;
      if (!row.election) {
        lines.push(`${prefix}  ${row.reason}`);
        continue;
      }
      const { winner, category, ballots, counts, leaders, algorithm, margin } = row.election;
      const rule = algorithm === "plurality-draw-v2" ? "deterministic draw" : "first leader in roster order";
      const votes = [...counts].map(([id, count]) => `${id}=${count}`).join(" ");
      lines.push(`${prefix}  selected=${winner}  ${category}  voters=${ballots.length}  votes [${votes}]`,
        `  margin=${margin}  winning share=${fraction(counts.get(winner)!, ballots.length)}  rule=${algorithm}` +
        (leaders.length > 1 ? ` (${rule})  leaders=${leaders.join(",")}` : ""));
    }
    const { excluded, agents, meanMargin, meanShare } = totals;
    lines.push(`Elections=${totals.elections} ballots=${totals.ballots} self=${totals.self}  ${categories(totals.wins)}`,
      `Mean margin=${meanMargin?.toFixed(2) ?? "n/a"}  mean winning share=${meanShare === null ? "n/a" : (100 * meanShare).toFixed(2) + "%"}`,
      `Excluded  missing=${excluded.missing} superseded=${excluded.superseded} solo=${excluded.solo}` +
        ` outside profile=${excluded["outside profile"]} pending=${excluded.pending}`);
    const ids = [...agents.keys()].sort();
    if (!ids.length) continue;
    for (const id of ids) {
      const a = agents.get(id)!;
      lines.push(`- ${id}  participated=${a.cast} ballots=${a.cast} eligible=${a.eligible} wins/eligible=${fraction(a.wins, a.eligible)}` +
        ` self=${fraction(a.self, a.cast)} peer=${fraction(a.peers, a.opportunities)}`,
        `  Wins  ${categories(a.categories)}`);
    }
    lines.push("Endorsements by voter -> candidate (votes/opportunities)");
    for (const id of ids) {
      const cells = agents.get(id)!.votes;
      lines.push(`- ${id} -> ` + ids.map((candidate) => {
        const cell = cells.get(candidate);
        return `${candidate}=${cell ? fraction(cell.votes, cell.opportunities) : "n/a"}`;
      }).join(" "));
    }
  }
  return lines.join("\n");
};

export const renderFinalReviews = (runs: readonly FinalReviewAnalytics[]): string => {
  const lines = ["Final reviews"];
  const none = () => ({ reviews: 0, blocking: 0, minor: 0, fixed: 0, rejected: 0, unanswered: 0 });
  const counts = (value: ReturnType<typeof none>): string => Object.entries(value).map(([name, count]) => `${name}=${count}`).join(" ");
  const totals = none();
  const reviewers = new Map<string, ReturnType<typeof none>>();
  for (const run of runs) {
    lines.push(`- Issue ${run.issue}: ${run.state}; reviews=${run.rounds.length} review time=${formatDuration(run.reviewMs)} fix time=${formatDuration(run.fixMs)}` +
      (run.skipped === null ? "" : `; skipped: ${run.skipped}`));
    for (const round of run.rounds) {
      const ids = (label: string, values: readonly string[]) => ` ${label}=${values.length}${values.length === 0 ? "" : ` (${values.join(",")})`}`;
      lines.push(`  - review ${round.round} by ${round.reviewer} at ${round.reviewedSha.slice(0, 12)}: blocking=${round.blocking} minor=${round.minor}` +
        ids("fixed", round.fixed) + ids("rejected", round.rejected) + ids("unanswered", round.unanswered));
      const reviewer = reviewers.get(round.reviewer) ?? none();
      reviewers.set(round.reviewer, reviewer);
      for (const sum of [totals, reviewer]) {
        sum.reviews += 1;
        sum.blocking += round.blocking;
        sum.minor += round.minor;
        sum.fixed += round.fixed.length;
        sum.rejected += round.rejected.length;
        sum.unanswered += round.unanswered.length;
      }
    }
  }
  if (runs.length > 1) {
    const time = (values: readonly (number | null)[]): string => {
      const valid = values.filter((value) => value !== null);
      return formatDuration(valid.reduce((sum, value) => sum + value, 0)) +
        (valid.length === values.length ? "" : ` (${values.length - valid.length} invalid)`);
    };
    lines.push(`Total ${counts(totals)} review time=${time(runs.map((run) => run.reviewMs))} fix time=${time(runs.map((run) => run.fixMs))}`,
      ...[...reviewers].sort(([left], [right]) => left.localeCompare(right)).map(([name, value]) => `- by ${name}: ${counts(value)}`));
  }
  return lines.join("\n");
};

export const renderAnalytics = (report: AnalyticsReport): string => {
  const lines = [
    `Issue ${report.issue} analytics`,
    ...(report.source.legacy || report.source.skippedJournalRecords > 0
      ? [
          `Source: runtime format ${report.source.formatVersion}${report.source.legacy ? " (legacy read-only)" : ""}; skipped journal records=${report.source.skippedJournalRecords}`
        ]
      : []),
    "",
    "Time",
    `Run: elapsed=${formatDuration(report.run.durationMs)} paused=${formatDuration(report.run.pausedMs)} unpaused=${formatDuration(report.run.unpausedMs)} (${report.run.state})`,
    ...report.phases.map(
      (phase) =>
        `- ${phase.name}${phase.round === null ? "" : ` round ${phase.round}`}: ${formatDuration(phase.durationMs)}; actions=${phase.actions}; ${phase.state}`
    ),
    "",
    "Final checks",
    ...(report.finalChecks.length === 0
      ? ["- none recorded"]
      : report.finalChecks.map(
          (check) =>
            `- ${check.name ?? "unknown"}${check.tier === null ? "" : ` (${check.tier})`}: exit=${check.exitCode ?? "unavailable"} duration=${formatOptionalDuration(check.durationMs)}`
        )),
    "",
    "Recorded verification (hook observations are advisory; manual commands are unobserved)",
    `Runners=${report.verification.recordedRunners} skipped=${report.verification.skipped} artifact validations=${report.verification.artifactValidations}`,
    `Aggregate runner time=${formatOptionalDuration(report.verification.aggregateRunnerMs)}; non-overlapping verification wait=${formatOptionalDuration(report.verification.criticalPathWaitMs)}`,
    ...Object.entries(report.verification.byPhase).map(([phase, count]) => `- ${phase}: ${count} runner(s)`),
    ...Object.entries(report.verification.byTrigger).filter(([, entry]) => entry.runners > 0)
      .map(([trigger, entry]) => `- ${trigger} trigger: ${entry.runners} runner(s), ${formatOptionalDuration(entry.runnerMs)}`),
    `Reused results=${report.verification.reused}; joined runs=${report.verification.joined}; ` +
      `time avoided=${formatOptionalDuration(report.verification.avoidedMs)}; limiter queue wait=${formatOptionalDuration(report.verification.queueWaitMs)}`,
    "",
    "Phase count",
    `${report.phaseCount}`,
    "",
    "Agent wait (nudged -> intent-seen)",
    ...report.waits.map(
      (wait) =>
        `- ${wait.agent}: count=${wait.count} median=${wait.medianMs === null ? "unavailable" : `${(wait.medianMs / 1000).toFixed(1)}s`} max=${wait.maxMs === null ? "unavailable" : `${(wait.maxMs / 1000).toFixed(1)}s`}`
    ),
    "",
    "Agent response latency (nudged -> response-accepted)",
    ...report.responseLatency.map(
      (wait) =>
        `- ${wait.agent}: count=${wait.count} median=${wait.medianMs === null ? "unavailable" : `${(wait.medianMs / 1000).toFixed(1)}s`} max=${wait.maxMs === null ? "unavailable" : `${(wait.maxMs / 1000).toFixed(1)}s`}`
    ),
    "",
    "Evidence publication latency (ballot-batch-pending -> published)",
    `- count=${report.evidencePublicationLatency.count} median=${
      report.evidencePublicationLatency.medianMs === null
        ? "unavailable"
        : `${(report.evidencePublicationLatency.medianMs / 1000).toFixed(1)}s`
    } max=${
      report.evidencePublicationLatency.maxMs === null
        ? "unavailable"
        : `${(report.evidencePublicationLatency.maxMs / 1000).toFixed(1)}s`
    }`
  ];
  if (report.usage !== null) {
    lines.push("", "Token count");
    for (const agent of report.usage.agents) {
      lines.push(
        `- ${agent.agent}: coverage=${agent.tokenCoverage}${agent.tokenReason === null ? "" : ` (${agent.tokenReason})`}`
      );
      for (const phase of agent.phases) {
        lines.push(`  - ${formatPhase(phase)}: ${formatTokens(phase.tokens)}; coverage=${phase.tokenCoverage}`);
      }
      if (agent.unassigned.tokenRecords > 0) {
        lines.push(
          `  - unassigned: ${formatTokens(agent.unassigned.tokens)}; records=${agent.unassigned.tokenRecords}`
        );
      }
    }
    lines.push(
      report.usage.tokenTotal === null
        ? `Cross-roster token total: unavailable (${report.usage.tokenTotalReason ?? "not every active agent has complete coverage and zero unassigned token records"})`
        : `Cross-roster token total: ${formatTokens(report.usage.tokenTotal)}`,
      "",
      "Tool count"
    );
    for (const agent of report.usage.agents) {
      lines.push(
        `- ${agent.agent}: coverage=${agent.toolCoverage}${agent.toolReason === null ? "" : ` (${agent.toolReason})`}`
      );
      for (const phase of agent.phases) {
        lines.push(
          `  - ${formatPhase(phase)}: ${phase.toolCalls === null ? "unavailable" : phase.toolCalls}; coverage=${phase.toolCoverage}`
        );
      }
      if (agent.unassigned.toolRecords > 0) {
        lines.push(`  - unassigned: ${agent.unassigned.toolCalls}; records=${agent.unassigned.toolRecords}`);
      }
    }
    lines.push("Cross-roster tool total: intentionally not reported");
  }
  if (report.finalReview !== null) lines.push("", renderFinalReviews([report.finalReview]));
  if (report.elections) lines.push("", renderElections(report.elections));
  return `${lines.join("\n")}\n`;
};
