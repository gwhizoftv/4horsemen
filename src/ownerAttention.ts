import { parseCompletion, readReceipt } from "./action.js";
import { currentDisplayEvent, existingLifecycle, type AgentLifecycleEntry } from "./agentLifecycle.js";
import { roundHeading, stepLabels } from "./issueReport.js";
import type { FailureClass, ResourceEvidence } from "./resourceEvidence.js";
import { readCursorsState, type CursorsState } from "./state.js";
import { agentRuntimePaths, type IssueRuntimePaths } from "./paths.js";
import { ownerPaneFacts, type TmuxController, type SessionKey } from "./tmux.js";
import { withStoredMailbox } from "./workspace.js";

/** The page shows out-of-allowance as "usage limit". The key stays, so an open page does not repeat an alert. */
type Block = "gone" | "blocked-permission" | "out-of-allowance" | "needs-decision";
/** `working` is proven and `assigned` is not. Both show the step alone. An empty status shows nothing. */
export type OwnerStatus = Block | "working" | "assigned" | "idle" | "checking" | "stopped" | "quiet" | "on hold" |
  "not started" | "no data" | "";
export type OwnerSample = {
  id: string; status: OwnerStatus; step: string | null;
  /** Why the agent stopped, only when known. */
  reason: string | null;
  /** When a usage limit resets, only as the provider's own future time. */
  resetsAt: string | null;
  reasons: Block[]; cleared: Block[];
};
type Pane = ReturnType<typeof ownerPaneFacts> | "dead" | null;
type Evidence = {
  cursors: CursorsState; entry?: AgentLifecycleEntry; bound: boolean;
  event?: ReturnType<typeof currentDisplayEvent>;
  /** The agent has answered this order, but coord has not read the marker yet. */
  queued?: boolean;
};

const failureReasons: Partial<Record<FailureClass, string>> = {
  "usage-window": "usage limit", billing: "billing", "auth-account": "signed out",
  "context-overflow": "context full", throttled: "rate limited", transport: "server error"
};

export const ownerDecision = (cursors: CursorsState) => {
  const question = cursors.ownerQuestion;
  if (!question) return null;
  const candidates = question.kind.startsWith("plan-") ? cursors.derived.planSelection?.selectedAgents :
    [cursors.derived.implementationSelection?.reviser];
  const active = candidates?.filter(id => id && cursors.activeRoster.includes(id));
  return { id: question.id, agent: active?.length === 1 ? active[0] : null };
};

const stamp = (at?: string | null) => at ? Date.parse(at) : 0;

/** All positive blocks survive chip prioritization. null evidence means an
 * unreadable issue, undefined is manual mode. No provider calls or mutations. */
export const projectOwner = (id: string, pane: Pane, evidence?: Evidence | null, now = Date.now()): OwnerSample => {
  const cursor = evidence?.cursors.agents[id];
  const entry = evidence?.entry;
  const action = entry?.action;
  const session = entry?.sessionId && !entry.retiredSessionIds.includes(entry.sessionId) ? entry.sessionId : null;
  const sameSession = !action?.sessionId || action.sessionId === entry?.sessionId;
  const order = action && sameSession && action.actionId === cursor?.actionId && action.actionDigest === cursor.actionDigest ? action : null;
  // Acceptance clears the current ID and digest but retains the finished
  // turn and its quota observation until the next assignment. Never use
  // this fallback for active work, delivery or holds.
  const waitingAfterAcceptance = cursor?.status === "waiting-peer" && cursor.actionId === null &&
    sameSession && action?.actionId === cursor.lastAcceptedActionId;
  const holds = evidence?.cursors.holds.filter(h => h.agent === id && h.actionId === cursor?.actionId &&
    (!h.sessionId || h.sessionId === entry?.sessionId)) ?? [];
  const safety = evidence?.cursors.actionSafety[id];
  const resourceId = waitingAfterAcceptance ? cursor.lastAcceptedActionId : cursor?.actionId;
  const resource = safety && safety.actionId === resourceId ? safety.resource : null;
  const live = pane === "dead" ? null : pane;
  const verifying = cursor?.status === "verifying";

  // Judge every event by session and time. A step can span several turns, so
  // its first turn ID cannot rule out a later stop.
  const sent = order !== null && order.delivery !== "ordered";
  const assignedAt = order ? Math.max(stamp(order.orderedAt), sent ? stamp(order.injectedAt) : 0) : stamp(cursor?.updatedAt);
  const toolAt = session ? stamp(entry?.toolActivity.at) : 0;
  const progressAt = session ? Math.max(toolAt, stamp(order?.acceptedAt),
    // An owner's own prompt also starts a turn, with or without an action ID.
    /prompt/i.test(entry?.lastEvent ?? "") ? stamp(entry?.lastEventAt) : 0) : 0;
  const interruptAt = evidence?.event?.kind === "interrupt" ? stamp(evidence.event.at) : 0;
  const endedAt = session ? Math.max(interruptAt, stamp(entry?.idleEvidence.turnEndedAt),
    /^(stop|agentstop|stopfailure|erroroccurred|sessionend|session-end|failed|turnfailed)$/i.test(entry?.lastEvent ?? "") ? stamp(entry?.lastEventAt) : 0) : 0;
  const ended = endedAt > 0 && endedAt >= Math.max(assignedAt, progressAt);
  // A duplicate failure keeps its first observation time, but the last event is
  // still that failure. A step found by rereading records no action ID.
  const last = entry?.lastFailure;
  const failedAt = last ? Math.max(stamp(last.evidence.observedAt), /^(stopfailure|erroroccurred)$/i.test(entry?.lastEvent ?? "") ? stamp(entry?.lastEventAt) : 0) : 0;
  // Writing ready can finish just after the next order, or after a failed check
  // returned this one. That call and the normal end of its turn are not a pickup.
  // Coord keeps a receipt until it next sends a step, so check that this one is current.
  const handoff = ended && endedAt > Math.max(interruptAt, failedAt) && !!entry?.ready && entry.idleEvidence.readyAt !== null &&
    !entry.idleEvidence.prompted && [cursor?.actionId, cursor?.lastAcceptedActionId].includes(entry.ready.actionId);
  // An agent without tool hooks proves it only by submitting.
  const pickedUp = sent || !!evidence?.queued || (toolAt > assignedAt && !handoff);

  const unexpired = (quota: ResourceEvidence, resetsAt: string | null) => (!resetsAt || stamp(resetsAt) > now) &&
    (!quota.windows.length || quota.windows.some(w => !w.resetsAt || stamp(w.resetsAt) > now));
  const exhausted = holds.find(({ evidence: quota, resetsAt }) => quota?.classConfidence === "confirmed" &&
    (quota.failureClass === "billing" || (quota.failureClass === "usage-window" && unexpired(quota, resetsAt))));
  const failure = last && session && last.sessionId === session && (last.actionId === null || last.actionId === cursor?.actionId) &&
    failedAt >= Math.max(assignedAt, progressAt, endedAt) &&
    (last.evidence.failureClass !== "usage-window" || unexpired(last.evidence, last.resetsAt)) ? last : null;
  const failureReason = failure ? failureReasons[failure.evidence.failureClass] ?? null : null;
  const limited = !!(live?.exhausted && !live.busy) || !!exhausted || failure?.evidence.failureClass === "usage-window";
  // A current failure is newer than the hold, and may have no exact time.
  const reset = failure?.evidence.failureClass === "usage-window" ? failure.resetsAt : exhausted?.resetsAt;
  const resetsAt = limited && stamp(reset) > now ? reset ?? null : null;

  const reasons: Block[] = [];
  if (pane === "dead" || holds.some(h => h.reason === "harness-gone")) reasons.push("gone");
  if (live?.permission) reasons.push("blocked-permission");
  if (limited && !verifying) reasons.push("out-of-allowance");
  if (evidence && ownerDecision(evidence.cursors)?.agent === id) reasons.push("needs-decision");
  // Only the initial binding check and explicit triggers require a read.
  // A new assignment starts with zero reads even after a successful binding.
  const quotaUnknown = evidence?.bound && (!resource ||
    (!resource.starts && !evidence.cursors.resourceBindingChecks[id]) ||
    resource.inFlight || resource.terminal || resource.nextAt || resource.failures);
  // A live prompt can prove a menu cleared even when activity is unknown.
  const cleared: Block[] = [];
  if (live && evidence !== null) {
    if (!live.permission) cleared.push("blocked-permission");
    if (!reasons.includes("gone")) cleared.push("gone");
    // A check hides a limit without resolving it.
    if (!quotaUnknown && !limited) cleared.push("out-of-allowance");
  }
  const step = cursor?.stepId ? stepLabels[cursor.stepId] : null;
  const result = (status: OwnerStatus, reason: string | null = null): OwnerSample =>
    ({ id, status, step, reason, resetsAt: verifying ? null : resetsAt, reasons, cleared });

  if (reasons[0] === "gone" || reasons[0] === "blocked-permission") return result(reasons[0]);
  // Like those alerts, a limit outlives unreadable issue state, so name it before "no data".
  const stopped = ((pickedUp && ended) || !!live?.exhausted) && !live?.busy && !verifying && !evidence?.queued;
  if (limited && !verifying) return stopped ? result("stopped", "usage limit") : result("out-of-allowance");
  if (evidence === undefined) return result(live?.busy ? "working" : "");
  if (!evidence || !cursor || !evidence.cursors.activeRoster.includes(id)) return result("no data");
  if (reasons[0]) return result(reasons[0]);
  if (verifying) return result("checking");
  // Work after ready is work, until its turn ends: writing ready is itself a call that finishes later.
  const readyAt = entry?.ready?.actionId === cursor.actionId && (sent || evidence.queued) ? stamp(entry?.ready?.at) : 0;
  const ready = readyAt > Math.max(assignedAt, stamp(order?.acceptedAt)) && (readyAt >= progressAt || ended);
  if (ready || order?.workflowCompleteAt || (!cursor.actionId && ["idle", "waiting-peer", "complete"].includes(cursor.status)))
    return result(quotaUnknown ? "assigned" : "idle");
  if (stopped) return result("stopped", interruptAt === endedAt ? "interrupted" : failureReason);
  if (holds.length || (evidence.cursors.paused && !pickedUp)) return result("on hold");
  // The watchdog reports quiet once per action. A later check that saw a change
  // starts its quiet time again; so does a failed capture, which proves nothing.
  const watch = order?.watch;
  const resumed = progressAt > stamp(order?.waitReportedAt) ||
    (watch && stamp(watch.checkedAt) > stamp(order?.waitReportedAt) && watch.checkedAt === watch.quietSince && !watch.fingerprint.startsWith("unavailable:"));
  if (order?.waitReportedAt && !resumed && !evidence.queued) return result("quiet");
  if (!pickedUp && !live?.busy) return result("not started");
  // A busy screen does not show that a permission request was answered.
  const asked = evidence.event?.kind === "permission" && stamp(evidence.event.at) > progressAt;
  return result((live?.busy && !asked) || (progressAt >= assignedAt && progressAt > Math.max(endedAt, stamp(evidence.event?.at))) ? "working" : "assigned");
};

/** While coord checks one agent's work, another's finished submission can wait unread. */
const submissionQueued = (mailbox: IssueRuntimePaths, id: string, cursors: CursorsState, entry?: AgentLifecycleEntry): boolean => {
  const cursor = cursors.agents[id];
  if (!cursor?.actionId || !["ordered", "intent"].includes(cursor.status)) return false;
  // The lifecycle record can lag behind a new order.
  const action = entry?.action;
  const orderedAt = action?.actionId === cursor.actionId && action.actionDigest === cursor.actionDigest ? action.orderedAt : cursor.updatedAt;
  const receipt = readReceipt(agentRuntimePaths(mailbox, id).complete, mailbox.completesRoot);
  if (!receipt || receipt.mtimeMs < stamp(orderedAt)) return false;
  const marker = parseCompletion(receipt.raw);
  return marker.status === "valid" && (marker.kind === "response"
    ? cursor.submissionMode === "response" && marker.actionId === cursor.actionId : cursor.submissionMode === "git");
};

export const ownerSnapshot = async (
  tmux: TmuxController, key: SessionKey, agents: readonly { id: string; bound: boolean }[], paths?: IssueRuntimePaths
) => {
  let cursors: CursorsState | undefined;
  try { if (paths) cursors = readCursorsState(paths); } catch { /* No data until a consistent snapshot is available. */ }
  let mailbox: IssueRuntimePaths | undefined;
  try { if (paths) mailbox = withStoredMailbox(paths); } catch { /* No submission can be shown as waiting. */ }
  const lifecycle = paths && existingLifecycle(paths);
  const samples = await Promise.all(agents.map(async ({ id, bound }) => {
    const entry = lifecycle?.agents[id];
    const target = tmux.target(key, id);
    let pane: Pane = null;
    try {
      const inspected = await tmux.inspectPane(target);
      if (!inspected.alive) pane = "dead";
      else if (!inspected.ownerTyping) {
        const text = await tmux.capturePane(target);
        if (text.trim()) pane = ownerPaneFacts(text, id);
      }
    } catch { /* The observer runner throws on failed inspection. */ }
    return projectOwner(id, pane, !paths ? undefined : cursors ? {
      cursors, entry, bound, event: entry && currentDisplayEvent(paths, id, entry),
      queued: !!mailbox && submissionQueued(mailbox, id, cursors, entry)
    } : null);
  }));
  return { samples, question: cursors ? ownerDecision(cursors) : null, heading: cursors ? roundHeading(cursors) : null,
    available: !paths || !!cursors };
};
