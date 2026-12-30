import { parseCompletion, readReceipt } from "./action.js";
import { roundHeading, stepLabels } from "./issueReport.js";
import type { FailureClass, ResourceEvidence } from "./resourceEvidence.js";
import { withStoredMailbox } from "./workspace.js";
import { currentDisplayEvent, existingLifecycle, type AgentLifecycleEntry } from "./agentLifecycle.js";
import { readCursorsState, type AgentCursor, type CursorsState } from "./state.js";
import { agentRuntimePaths, type IssueRuntimePaths } from "./paths.js";
import { ownerPaneFacts, type TmuxController, type SessionKey } from "./tmux.js";

type Block = "gone" | "blocked-permission" | "out-of-allowance" | "needs-decision";
export type OwnerStatus = Block | "working" | "assigned" | "idle" | "checking" |
  "stopped" | "quiet" | "on hold" | "not started" | "no data";
export type OwnerSample = {
  id: string; status: OwnerStatus; step: string | null; reason?: string; resetsAt?: string;
  reasons: Block[]; cleared: Block[];
};
type Pane = ReturnType<typeof ownerPaneFacts> | "dead" | null;
type Evidence = {
  cursors: CursorsState; entry?: AgentLifecycleEntry; bound: boolean; queued?: boolean;
  event?: ReturnType<typeof currentDisplayEvent>;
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

const currentAction = (cursor: AgentCursor, entry?: AgentLifecycleEntry) => {
  const action = entry?.action;
  return action && action.actionId === cursor.actionId && action.actionDigest === cursor.actionDigest &&
    (!action.sessionId || action.sessionId === entry?.sessionId) ? action : null;
};

// The loop may spend minutes checking a peer before reading this marker.
// Its only use here is to avoid inferring abandonment while it waits.
const queuedSubmission = (paths: IssueRuntimePaths, id: string, cursor: AgentCursor, entry?: AgentLifecycleEntry) => {
  if (!cursor.actionId || (cursor.status !== "ordered" && cursor.status !== "intent")) return false;
  const receipt = readReceipt(agentRuntimePaths(paths, id).complete, paths.completesRoot);
  if (!receipt || receipt.mtimeMs < stamp(currentAction(cursor, entry)?.orderedAt ?? cursor.updatedAt)) return false;
  const marker = parseCompletion(receipt.raw);
  return marker.status === "valid" && (marker.kind === "response"
    ? cursor.submissionMode === "response" && marker.actionId === cursor.actionId
    : cursor.submissionMode === "git");
};

const failureReasons: Partial<Record<FailureClass, string>> = {
  billing: "billing", "auth-account": "signed out", "context-overflow": "context full",
  throttled: "rate limited", transport: "server error"
};

const activeLimit = ({ evidence, resetsAt }: { evidence: ResourceEvidence | null; resetsAt: string | null }, now: number) =>
  evidence?.failureClass === "usage-window" && (!resetsAt || stamp(resetsAt) > now) &&
  (!evidence.windows.length || evidence.windows.some(w => !w.resetsAt || stamp(w.resetsAt) > now));

// The assignment can change in the middle of a turn. Conversely, a single
// assignment can span several turns, including an ordinary owner prompt.
const turnEvidence = (cursor: AgentCursor, { entry, event, queued }: Evidence) => {
  const action = currentAction(cursor, entry);
  const assigned = stamp(action?.injectedAt ?? action?.orderedAt ?? cursor.updatedAt);
  const sent = !!action && action.delivery !== "ordered";
  const session = entry?.sessionId && !entry.retiredSessionIds.includes(entry.sessionId) ? entry : null;
  const tool = stamp(session?.toolActivity.at);
  const last = session?.lastEvent ?? "";
  const prompt = /^(userpromptsubmit|beforesubmitprompt|prompt-submitted|prompt)$/i.test(last);
  const progress = Math.max(tool > assigned ? tool : 0, prompt ? stamp(session?.lastEventAt) : 0,
    session && action?.sessionId === session.sessionId ? stamp(action.acceptedAt) : 0);
  const failure = session?.lastFailure;
  const failedAt = failure && failure.sessionId === session?.sessionId && (!failure.actionId || failure.actionId === cursor.actionId)
    ? stamp(failure.evidence.observedAt) : 0;
  const interrupt = action && event?.kind === "interrupt" ? stamp(event.at) : 0;
  const ending = Math.max(interrupt, failedAt, stamp(session?.idleEvidence.turnEndedAt),
    /^(stop|stopfailure|sessionend|session-end|failed|interrupt|turnfailed)$/i.test(last) ? stamp(session?.lastEventAt) : 0);
  const ended = ending >= assigned && ending >= progress;
  // A tool writing ready can finish after the next order, even for a
  // same-ID correction. Its Stop still belongs to the handoff.
  const pickedUp = sent || (tool > assigned && !(entry?.ready && !queued && ended));
  const ready = entry?.ready && entry.ready.actionId === cursor.actionId &&
    stamp(entry.ready.at) > assigned && (sent || queued);
  const finished = (!cursor.actionId && ["idle", "waiting-peer", "complete"].includes(cursor.status)) ||
    !!action?.workflowCompleteAt || !!ready;
  const wait = stamp(action?.waitReportedAt);
  const watch = action?.watch;
  const resumed = watch && watch.checkedAt === watch.quietSince && stamp(watch.checkedAt) > wait &&
    !watch.fingerprint.startsWith("unavailable:");
  return {
    finished, pickedUp, ended, interrupted: interrupt === ending && interrupt > 0,
    failure: ended && failedAt === ending && failedAt > assigned ? failure : null,
    quiet: wait > 0 && wait >= progress && !resumed,
    working: progress >= assigned && progress > Math.max(ending, stamp(event?.at))
  };
};

/** Positive alerts survive chip prioritization. null evidence means an
 * unreadable issue, undefined is manual mode. No provider calls or mutations. */
export const projectOwner = (id: string, pane: Pane, evidence?: Evidence | null, now = Date.now()): OwnerSample => {
  const cursor = evidence?.cursors.agents[id];
  const entry = evidence?.entry;
  const live = pane === "dead" ? null : pane;
  const turn = cursor && evidence ? turnEvidence(cursor, evidence) : null;
  const checking = cursor?.status === "verifying";
  const holds = evidence?.cursors.holds.filter(h => h.agent === id && h.actionId === cursor?.actionId &&
    (!h.sessionId || h.sessionId === entry?.sessionId)) ?? [];
  const limitHold = holds.find(h => h.evidence?.classConfidence === "confirmed" &&
    (h.evidence.failureClass === "billing" || activeLimit(h, now)));
  const failure = turn?.failure;
  const limitFailure = failure && (checking || !turn.finished) && activeLimit(failure, now) ? failure : null;
  const limit = limitHold || limitFailure || live?.exhausted;
  const resetsAt = limitHold?.resetsAt ?? limitFailure?.resetsAt;
  const stopped = !checking && !live?.busy && !evidence?.queued &&
    (live?.exhausted || (turn?.pickedUp && turn.ended && !turn.finished));

  const safety = evidence?.cursors.actionSafety[id];
  const resourceId = cursor?.actionId ?? (cursor?.status === "waiting-peer" &&
    entry?.action?.actionId === cursor.lastAcceptedActionId &&
    (!entry.action.sessionId || entry.action.sessionId === entry.sessionId) ? cursor.lastAcceptedActionId : null);
  const resource = safety && safety.actionId === resourceId ? safety.resource : null;
  const quotaUnknown = evidence?.bound && (!resource ||
    (!resource.starts && !evidence.cursors.resourceBindingChecks[id]) ||
    resource.inFlight || resource.terminal || resource.nextAt || resource.failures);

  const reasons: Block[] = [];
  if (pane === "dead" || holds.some(h => h.reason === "harness-gone")) reasons.push("gone");
  if (live?.permission) reasons.push("blocked-permission");
  if (!checking && (limitHold || (!live?.busy && limit))) reasons.push("out-of-allowance");
  if (evidence && ownerDecision(evidence.cursors)?.agent === id) reasons.push("needs-decision");
  const cleared: Block[] = [];
  if (live && evidence !== null) {
    if (!live.permission) cleared.push("blocked-permission");
    if (!reasons.includes("gone")) cleared.push("gone");
    // Hiding a limit during verification must not re-arm its notification.
    if (!quotaUnknown && !limit) cleared.push("out-of-allowance");
  }

  const step = cursor?.stepId ? stepLabels[cursor.stepId] : null;
  const result = (status: OwnerStatus, reason?: string): OwnerSample => ({
    id, status, step, reasons, cleared, reason, resetsAt: resetsAt && stamp(resetsAt) > now ? resetsAt : undefined
  });
  const alert = reasons[0];
  if (alert === "gone" || alert === "blocked-permission") return result(alert);
  if (evidence !== undefined && (!cursor || !evidence?.cursors.activeRoster.includes(id))) return result("no data");
  if (alert === "out-of-allowance" && stopped) return result("stopped", "usage limit");
  if (alert) return result(alert);
  if (!evidence || !turn) return result(live?.busy ? "working" : "assigned");
  if (checking) return result("checking");
  if (turn.finished) return result(quotaUnknown ? "assigned" : "idle");
  if (stopped) return result("stopped", turn.interrupted ? "interrupted" :
    failure ? failureReasons[failure.evidence.failureClass] : undefined);
  if (holds.length || (evidence.cursors.paused && !turn.pickedUp)) return result("on hold");
  if (turn.quiet) return result("quiet");
  if (!turn.pickedUp && !live?.busy && !evidence.queued) return result("not started");
  return result(turn.working && !quotaUnknown && !evidence.queued ? "working" : "assigned");
};

export const ownerSnapshot = async (
  tmux: TmuxController, key: SessionKey, agents: readonly { id: string; bound: boolean }[], paths?: IssueRuntimePaths
) => {
  let cursors: CursorsState | undefined;
  try { if (paths) cursors = readCursorsState(paths); } catch { /* Unknown until a consistent snapshot is available. */ }
  let mailbox: IssueRuntimePaths | undefined;
  try { if (paths && cursors) mailbox = withStoredMailbox(paths); } catch { /* Receipt is advisory. */ }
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
    const cursor = cursors?.agents[id];
    return projectOwner(id, pane, !paths ? undefined : cursors ? {
      cursors, entry, bound, queued: mailbox && cursor && queuedSubmission(mailbox, id, cursor, entry),
      event: entry && currentDisplayEvent(paths, id, entry)
    } : null);
  }));
  return { samples, heading: cursors ? roundHeading(cursors) : null,
    question: cursors ? ownerDecision(cursors) : null, available: !paths || !!cursors };
};
