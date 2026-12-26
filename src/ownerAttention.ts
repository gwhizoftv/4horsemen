import { currentDisplayEvent, existingLifecycle, type AgentLifecycleEntry } from "./agentLifecycle.js";
import { readCursorsState, type CursorsState } from "./state.js";
import type { IssueRuntimePaths } from "./paths.js";
import { ownerPaneFacts, type TmuxController, type SessionKey } from "./tmux.js";

type Block = "gone" | "blocked-permission" | "out-of-allowance" | "needs-decision";
export type OwnerStatus = Block | "working" | "idle" | "unknown";
export type OwnerSample = {
  id: string; status: OwnerStatus; reasons: Block[]; cleared: Block[];
};
type Pane = ReturnType<typeof ownerPaneFacts> | "dead" | null;
type Evidence = {
  cursors: CursorsState; entry?: AgentLifecycleEntry; bound: boolean;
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

/** All positive blocks survive chip prioritization. null evidence means an
 * unreadable issue, undefined is manual mode. No provider calls or mutations. */
export const projectOwner = (id: string, pane: Pane, evidence?: Evidence | null, now = Date.now()): OwnerSample => {
  const cursor = evidence?.cursors.agents[id];
  const entry = evidence?.entry;
  const action = entry?.action;
  const sameSession = !action?.sessionId || action.sessionId === entry?.sessionId;
  const matching = action && sameSession && action.actionId === cursor?.actionId && action.actionDigest === cursor.actionDigest;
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
  const exhausted = holds.some(({ evidence: quota, resetsAt }) =>
    quota?.classConfidence === "confirmed" &&
    (quota.failureClass === "billing" || (quota.failureClass === "usage-window" &&
      (!resetsAt || stamp(resetsAt) > now) &&
      (!quota.windows.length || quota.windows.some(w => !w.resetsAt || stamp(w.resetsAt) > now)))));
  const reasons: Block[] = [];
  if (pane === "dead" || holds.some(h => h.reason === "harness-gone")) reasons.push("gone");
  if (live?.permission) reasons.push("blocked-permission");
  if (live?.exhausted || exhausted) reasons.push("out-of-allowance");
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
    if (!quotaUnknown && !reasons.includes("out-of-allowance")) cleared.push("out-of-allowance");
  }
  const result = (status: OwnerStatus): OwnerSample => ({ id, status, reasons, cleared });
  if (reasons[0]) return result(reasons[0]);
  if (!live || live.waiting || holds.length || evidence === null) return result("unknown");
  if (!evidence) return result(live.busy ? "working" : "unknown");
  if (!cursor || !entry || !evidence.cursors.activeRoster.includes(id) ||
      (entry.sessionId && entry.retiredSessionIds.includes(entry.sessionId)) ||
      quotaUnknown) return result("unknown");
  if (cursor.actionId && !matching) return result("unknown");
  if (waitingAfterAcceptance || (matching && action.workflowCompleteAt) ||
      (entry.ready && entry.ready.actionId === (cursor.actionId ?? cursor.lastAcceptedActionId)))
    return result("idle");

  // Stop preserves acceptedAt. Tool activity advances neither lastEvent nor
  // the receipt sequence on a permission callback. Only newer activity can
  // establish progress past either boundary. A visible menu always wins above.
  const failure = entry.lastFailure;
  const boundary = Math.max(
    /^(stop|stopfailure|sessionend|session-end|failed|interrupt|turnfailed)$/i.test(entry.lastEvent ?? "") ? stamp(entry.lastEventAt) : 0,
    matching && failure?.actionId === action.actionId && failure.sessionId === entry.sessionId &&
      (!failure.turnId || !action.turnId || failure.turnId === action.turnId) ? stamp(failure.evidence.observedAt) : 0,
    stamp(evidence.event?.at),
    matching ? stamp(action.waitReportedAt) : 0);
  if (matching && action.delivery === "accepted" && action.sessionId && action.sessionId === entry.sessionId &&
      !action.workflowCompleteAt && ["ordered", "intent", "verifying"].includes(cursor.status) &&
      Math.max(stamp(action.acceptedAt), stamp(entry.toolActivity.at)) > boundary) return result("working");
  if (boundary) return result("unknown");
  if (live.busy) return result("working");
  if (!cursor.actionId && ["idle", "waiting-peer", "complete"].includes(cursor.status)) return result("idle");
  return result("unknown");
};

export const ownerSnapshot = async (
  tmux: TmuxController, key: SessionKey, agents: readonly { id: string; bound: boolean }[], paths?: IssueRuntimePaths
) => {
  let cursors: CursorsState | undefined;
  try { if (paths) cursors = readCursorsState(paths); } catch { /* Unknown until a consistent snapshot is available. */ }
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
      cursors, entry, bound, event: entry && currentDisplayEvent(paths, id, entry)
    } : null);
  }));
  return { samples, question: cursors ? ownerDecision(cursors) : null, available: !paths || !!cursors };
};
