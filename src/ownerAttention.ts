import { randomUUID } from "node:crypto";
import { endsTurn, peekAgentLifecycle, readOwnerObservation, type AgentLifecycleState, type OwnerObservation } from "./agentLifecycle.js";
import type { IssueRuntimePaths } from "./paths.js";
import { readCursorsState, readStartState, type CursorsState, type StartState } from "./state.js";
import { paneActivityDigest, paneAttentionFacts, paneHasBusyIndicator } from "./tmux.js";

/**
 * What the owner page says about each agent. Everything here reads: it starts no
 * provider request, writes no workflow state and never creates a missing file.
 * Doubt is shown as `unknown` rather than hidden behind an earlier state.
 */
export type AttentionReason = "gone" | "blocked-permission" | "out-of-allowance" | "needs-decision";
export type AgentState = AttentionReason | "working" | "idle" | "unknown";

/** For one chip, the reason that stops the agent hardest wins; the banner lists them all. */
const PRIORITY: readonly AttentionReason[] = ["gone", "blocked-permission", "out-of-allowance", "needs-decision"];

export type PaneSample = { status: "live"; text: string } | { status: "dead" | "unavailable" };
export type IssueEvidence = {
  start: StartState;
  cursors: CursorsState;
  lifecycle: AgentLifecycleState | null;
  observations: Readonly<Record<string, OwnerObservation | null>>;
};
export type AgentAttention = {
  state: AgentState;
  reasons: AttentionReason[];
  /** Pane and issue state were both read, so a reason that is missing here has really ended. */
  observed: boolean;
  /** Compare with the next sample: only a turn line that moves proves a running turn. */
  activity: string | null;
};
export type OwnerQuestion = { id: string; agent: string | null; text: string };

/** Null when the issue cannot be read, which proves nothing about any agent. */
export const readIssueEvidence = (paths: IssueRuntimePaths): IssueEvidence | null => {
  try {
    const start = readStartState(paths);
    const cursors = readCursorsState(paths);
    const lifecycle = peekAgentLifecycle(paths);
    return { start, cursors, lifecycle, observations: Object.fromEntries(cursors.activeRoster.map((agent) =>
      [agent, readOwnerObservation(paths, agent, lifecycle?.agents[agent])])) };
  } catch {
    return null;
  }
};

const QUESTIONS: Record<NonNullable<CursorsState["ownerQuestion"]>["kind"], string> = {
  "plan-ballot-escalation": "The plan review was escalated to you",
  "plan-revision-limit": "The plan reached its revision limit",
  "ballot-escalation": "The implementation review was escalated to you",
  "revision-limit": "The implementation reached its revision limit"
};

/** The one pending question. It names the agent whose work is in question, never whoever escalated privately. */
export const pendingQuestion = ({ start, cursors }: Pick<IssueEvidence, "start" | "cursors">): OwnerQuestion | null => {
  const question = cursors.ownerQuestion;
  if (question === null) return null;
  const { planSelection, implementationSelection } = cursors.derived;
  const candidates = (question.kind.startsWith("plan-") ? planSelection?.selectedAgents ?? []
    : implementationSelection === null ? [] : [implementationSelection.reviser])
    .filter((agent) => cursors.activeRoster.includes(agent));
  return {
    id: question.id, agent: candidates.length === 1 ? candidates[0]! : null,
    text: `${QUESTIONS[question.kind]} (round ${question.round}). Answer with: coord answer ${question.id} ` +
      `${question.allowedAnswers.join("|")} --issue ${start.issue}`
  };
};

const later = (at: string | null | undefined, than: number): boolean => at != null && Date.parse(at) > than;

/** Evidence that needs issue state: what the agent owes and what its hooks last said. */
const issueState = (
  evidence: IssueEvidence, agent: string, liveTurn: boolean, now: number
): { reasons: AttentionReason[]; state: "working" | "idle" | "unknown" } => {
  const { cursors, lifecycle } = evidence;
  const cursor = cursors.agents[agent];
  const reasons: AttentionReason[] = [];
  if (cursor === undefined || !cursors.activeRoster.includes(agent)) return { reasons, state: "unknown" };
  const entry = lifecycle?.agents[agent];
  const holds = cursors.holds.filter((hold) => hold.agent === agent && hold.actionId === cursor.actionId &&
    (hold.sessionId === null || entry?.sessionId == null || hold.sessionId === entry.sessionId));
  if (holds.some((hold) => hold.reason === "harness-gone")) reasons.push("gone");
  // Only corroborated exhaustion that has not reached its reset counts; a vendor wait alone does not say why.
  if (holds.some(({ evidence: seen, resetsAt }) => seen?.classConfidence === "confirmed" &&
    (seen.failureClass === "usage-window" || seen.failureClass === "billing") && (resetsAt === null || later(resetsAt, now)))) {
    reasons.push("out-of-allowance");
  }
  const observation = evidence.observations[agent] ?? null;
  if (entry === undefined || holds.length > 0 || observation?.kind === "permission") {
    return { reasons, state: "unknown" };
  }

  const action = entry.action?.actionId === cursor.actionId && entry.action.actionDigest === cursor.actionDigest ? entry.action : null;
  const owed = cursor.actionId !== null && !["idle", "waiting-peer", "verifying", "complete"].includes(cursor.status) &&
    action?.workflowCompleteAt == null && entry.ready?.actionId !== cursor.actionId;
  const boundary = Math.max(
    endsTurn(entry.lastEvent) && entry.lastEventAt !== null ? Date.parse(entry.lastEventAt) : -Infinity,
    entry.lastFailure !== null && entry.lastFailure.actionId === cursor.actionId && entry.lastFailure.sessionId === entry.sessionId
      ? Date.parse(entry.lastFailure.evidence.observedAt) : -Infinity,
    observation?.kind === "interrupt" ? Date.parse(observation.at) : -Infinity,
    action?.waitReportedAt != null ? Date.parse(action.waitReportedAt) : -Infinity
  );
  const promptAt = /^(?:userpromptsubmit|beforesubmitprompt)$/i.test(entry.lastEvent ?? "") ? entry.lastEventAt : null;
  if (!owed) {
    // The tool call that wrote the ready file can finish after the receipt, so only a prompt or a moving turn counts here.
    const finished = Math.max(boundary, Date.parse(entry.ready?.at ?? action?.workflowCompleteAt ?? "") || -Infinity);
    return { reasons, state: liveTurn || (finished > -Infinity && later(promptAt, finished)) ? "working" : "idle" };
  }
  // A turn that is visibly running needs no other proof. Anything recorded must belong to this assignment,
  // and a quota read that failed for it leaves the record in doubt.
  const resource = cursors.actionSafety[agent]?.actionId === cursor.actionId ? cursors.actionSafety[agent]!.resource : null;
  if (liveTurn) return { reasons, state: "working" };
  if (action === null || (resource !== null && (resource.failures > 0 || resource.terminal !== null))) return { reasons, state: "unknown" };
  // Acceptance survives the end of its turn, so like every other record it counts only when nothing later says the turn stopped.
  const accepted = action.delivery === "accepted" && action.sessionId === entry.sessionId && later(action.acceptedAt, boundary);
  const since = Math.max(boundary, Date.parse(action.orderedAt));
  return { reasons, state: accepted || later(promptAt, since) || later(entry.toolActivity.at, since) ? "working" : "unknown" };
};

/** One agent's state. Without issue evidence only positive pane evidence counts, as in manual mode. */
export const projectAgent = (input: {
  agent: string;
  pane: PaneSample;
  previousActivity: string | null;
  /** `undefined` for manual mode, null when an issue's state could not be read. */
  evidence?: IssueEvidence | null;
  now?: string;
}): AgentAttention => {
  const { agent, pane, evidence } = input;
  const facts = pane.status === "live" ? paneAttentionFacts(pane.text, agent) : { permission: false, exhausted: false };
  const busy = pane.status === "live" && paneHasBusyIndicator(pane.text, agent);
  const activity = busy ? paneActivityDigest(pane.text) : null;
  // Frozen chrome looks busy forever; a running turn repaints its timer.
  const liveTurn = busy && input.previousActivity !== null && activity !== input.previousActivity;
  const issue = evidence == null ? { reasons: [], state: evidence === undefined && liveTurn ? "working" as const : "unknown" as const }
    : issueState(evidence, agent, liveTurn, Date.parse(input.now ?? new Date().toISOString()));
  const found = new Set<AttentionReason>(issue.reasons);
  if (pane.status === "dead") found.add("gone");
  if (facts.permission) found.add("blocked-permission");
  if (facts.exhausted) found.add("out-of-allowance");
  if (evidence != null && pendingQuestion(evidence)?.agent === agent) found.add("needs-decision");
  const reasons = PRIORITY.filter((reason) => found.has(reason));
  return { reasons, observed: pane.status === "live" && evidence !== null, activity, state: reasons[0] ?? (pane.status === "live" ? issue.state : "unknown") };
};

export type AttentionEntry = { id: string; agent: string | null; reason: AttentionReason; text: string };

/**
 * Names each stretch of trouble, so the page alerts once per stretch. A failed
 * sample keeps the name; only a sample that saw the pane without the problem
 * ends it, and the next occurrence gets a new one.
 */
export class AttentionEpisodes {
  private readonly open = new Map<string, string>();

  update(agents: Readonly<Record<string, AgentAttention>>, question: OwnerQuestion | null): AttentionEntry[] {
    const entries: AttentionEntry[] = question === null ? []
      : [{ id: `question:${question.id}`, agent: question.agent, reason: "needs-decision", text: question.text }];
    for (const [agent, { reasons, observed }] of Object.entries(agents)) {
      for (const reason of PRIORITY) {
        // A question is counted once by its own ID, however many chips it touches.
        if (reason === "needs-decision") continue;
        const key = `${agent}:${reason}`;
        if (reasons.includes(reason)) {
          const id = this.open.get(key) ?? randomUUID();
          this.open.set(key, id);
          entries.push({ id, agent, reason, text: TEXT[reason] });
        } else if (observed) this.open.delete(key);
      }
    }
    return entries;
  }
}

const TEXT: Record<Exclude<AttentionReason, "needs-decision">, string> = {
  gone: "The agent process has exited",
  "blocked-permission": "Waiting for you to answer a permission prompt",
  "out-of-allowance": "Out of usage allowance"
};
