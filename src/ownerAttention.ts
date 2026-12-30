import { parseCompletion, readReceipt } from "./action.js";
import { currentDisplayEvent, existingLifecycle, type AgentLifecycleEntry } from "./agentLifecycle.js";
import { roundHeading, stepLabels, type StepLabel } from "./issueReport.js";
import { agentRuntimePaths, type IssueRuntimePaths } from "./paths.js";
import type { FailureClass } from "./resourceEvidence.js";
import { readCursorsState, type CursorsState } from "./state.js";
import { ownerPaneFacts, type TmuxController, type SessionKey } from "./tmux.js";
import { withStoredMailbox } from "./workspace.js";

type Block = "gone" | "blocked-permission" | "out-of-allowance" | "needs-decision";
export type StopReason =
  | "usage limit"
  | "billing"
  | "signed out"
  | "context full"
  | "rate limited"
  | "server error"
  | "interrupted";
export type OwnerStatus =
  | Block
  | "working"
  | "assigned"
  | "idle"
  | "checking"
  | "stopped"
  | "on-hold"
  | "quiet"
  | "not-started"
  | "no-data"
  | "none";
export type OwnerSample = {
  id: string;
  status: OwnerStatus;
  step: StepLabel | null;
  reason?: StopReason | null;
  resetsAt?: string | null;
  reasons: Block[];
  cleared: Block[];
};
type Pane = ReturnType<typeof ownerPaneFacts> | "dead" | null;
type Evidence = {
  cursors: CursorsState;
  entry?: AgentLifecycleEntry;
  bound: boolean;
  event?: ReturnType<typeof currentDisplayEvent>;
  queued?: boolean;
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

const failureReason = (failureClass: FailureClass): StopReason | null => {
  switch (failureClass) {
    case "usage-window": return "usage limit";
    case "billing": return "billing";
    case "auth-account": return "signed out";
    case "context-overflow": return "context full";
    case "throttled": return "rate limited";
    case "transport": return "server error";
    default: return null;
  }
};

const usageFromHold = (hold: CursorsState["holds"][number], now: number): { resetsAt: string | null } | null => {
  const quota = hold.evidence;
  if (!quota) return null;
  if (quota.classConfidence === "confirmed") {
    if (quota.failureClass === "billing") return { resetsAt: null };
    if (quota.failureClass !== "usage-window") return null;
    const active = (!hold.resetsAt || stamp(hold.resetsAt) > now) &&
      (!quota.windows.length || quota.windows.some(w => !w.resetsAt || stamp(w.resetsAt) > now));
    if (!active) return null;
    return { resetsAt: hold.resetsAt && stamp(hold.resetsAt) > now ? hold.resetsAt : null };
  }
  return quota.vendor === "claude" && quota.failureClass === "usage-window" ? { resetsAt: null } : null;
};

const usageFromFailure = (
  failure: NonNullable<AgentLifecycleEntry["lastFailure"]>, now: number
): { resetsAt: string | null } | null => {
  const quota = failure.evidence;
  if (quota.failureClass !== "usage-window") return null;
  if (quota.classConfidence === "confirmed") {
    const active = (!failure.resetsAt || stamp(failure.resetsAt) > now) &&
      (!quota.windows.length || quota.windows.some(w => !w.resetsAt || stamp(w.resetsAt) > now));
    if (!active) return null;
    return { resetsAt: failure.resetsAt && stamp(failure.resetsAt) > now ? failure.resetsAt : null };
  }
  return quota.vendor === "claude" ? { resetsAt: null } : null;
};

const hasQueuedSubmission = (
  mailboxPaths: IssueRuntimePaths,
  id: string,
  cursor: CursorsState["agents"][string] | undefined,
  entry: AgentLifecycleEntry | undefined
): boolean => {
  if (!cursor || cursor.actionId === null || !["ordered", "intent"].includes(cursor.status)) return false;
  const mode = cursor.submissionMode;
  if (mode !== "git" && mode !== "response") return false;
  const action = entry?.action;
  const matching = Boolean(action && action.actionId === cursor.actionId && action.actionDigest === cursor.actionDigest);
  const orderAt = stamp(matching ? action!.orderedAt : cursor.updatedAt);
  const runtime = agentRuntimePaths(mailboxPaths, id);
  const receipt = readReceipt(runtime.complete, mailboxPaths.completesRoot);
  if (receipt === null) return false;
  if (orderAt > 0 && receipt.mtimeMs < orderAt) return false;
  const parsed = parseCompletion(receipt.raw);
  if (parsed.status !== "valid") return false;
  if (mode === "response") return parsed.kind === "response" && parsed.actionId === cursor.actionId;
  return parsed.kind === "sha";
};

/** All positive blocks survive chip prioritization. null evidence means an
 * unreadable issue, undefined is manual mode. No provider calls or mutations. */
export const projectOwner = (id: string, pane: Pane, evidence?: Evidence | null, now = Date.now()): OwnerSample => {
  const cursor = evidence?.cursors.agents[id];
  const entry = evidence?.entry;
  const action = entry?.action;
  const live = pane === "dead" ? null : pane;
  const activeSession = Boolean(entry?.sessionId && !entry.retiredSessionIds.includes(entry.sessionId));
  const sameSession = !action?.sessionId || action.sessionId === entry?.sessionId;
  const matching = Boolean(
    cursor && action && sameSession &&
    cursor.actionId !== null && action.actionId === cursor.actionId && action.actionDigest === cursor.actionDigest
  );
  // Acceptance clears the current ID and digest but retains the finished
  // turn and its quota observation until the next assignment. Never use
  // this fallback for active work, delivery or holds.
  const waitingAfterAcceptance = Boolean(
    cursor?.status === "waiting-peer" && cursor.actionId === null &&
    sameSession && action?.actionId === cursor.lastAcceptedActionId
  );
  const holds = evidence?.cursors.holds.filter(h => h.agent === id && h.actionId === cursor?.actionId &&
    (!h.sessionId || h.sessionId === entry?.sessionId)) ?? [];
  const safety = evidence?.cursors.actionSafety[id];
  const resourceId = waitingAfterAcceptance ? cursor!.lastAcceptedActionId : cursor?.actionId;
  const resource = safety && safety.actionId === resourceId ? safety.resource : null;
  // Only the initial binding check and explicit triggers require a read.
  // A new assignment starts with zero reads even after a successful binding.
  const quotaUnknown = Boolean(evidence?.bound && (!resource ||
    (!resource.starts && !evidence.cursors.resourceBindingChecks[id]) ||
    resource.inFlight || resource.terminal || resource.nextAt || resource.failures));
  const verifying = Boolean(cursor?.status === "verifying");
  const queued = Boolean(evidence?.queued && cursor && ["ordered", "intent"].includes(cursor.status));
  const step: StepLabel | null = cursor?.stepId ? stepLabels[cursor.stepId] : null;
  const activeStep: StepLabel | null = cursor?.actionId ? step : null;

  const unsent = Boolean(cursor?.actionId && (!matching || action!.delivery === "ordered"));
  const orderAt = matching ? stamp(action!.orderedAt) : stamp(cursor?.updatedAt);
  const sentAt = matching && action!.delivery !== "ordered" ? stamp(action!.injectedAt) : 0;
  const assignedAt = Math.max(orderAt, sentAt);
  const acceptedAt = matching && activeSession && action!.delivery === "accepted" && action!.sessionId === entry!.sessionId
    ? stamp(action!.acceptedAt) : 0;
  const toolAt = activeSession && sameSession ? stamp(entry!.toolActivity.at) : 0;
  const promptAt = activeSession && /^(userpromptsubmit|beforesubmitprompt|prompt)$/i.test(entry!.lastEvent ?? "")
    ? stamp(entry!.lastEventAt) : 0;
  const progressAt = Math.max(toolAt, acceptedAt, promptAt);

  const stopEventAt = activeSession && /^(stop|stopfailure|sessionend|session-end|failed|interrupt|turnfailed)$/i.test(entry!.lastEvent ?? "")
    ? stamp(entry!.lastEventAt) : 0;
  const retainedEndAt = activeSession ? stamp(entry!.idleEvidence.turnEndedAt) : 0;
  const interruptAt = matching && evidence?.event?.kind === "interrupt" ? stamp(evidence.event.at) : 0;
  const permissionAt = matching && evidence?.event?.kind === "permission" ? stamp(evidence.event.at) : 0;
  const failure = entry?.lastFailure;
  const matchingFailure = activeSession && cursor?.actionId && failure && failure.sessionId === entry!.sessionId &&
    (failure.actionId === cursor.actionId || failure.actionId === null) &&
    stamp(failure.evidence.observedAt) > assignedAt
    ? failure : null;
  const failureAt = matchingFailure ? stamp(matchingFailure.evidence.observedAt) : 0;
  const endedAt = Math.max(stopEventAt, retainedEndAt, failureAt, interruptAt);
  const ended = endedAt > 0 && endedAt >= assignedAt && endedAt >= progressAt;

  const finished = Boolean(
    cursor && (
      waitingAfterAcceptance ||
      (matching && action!.workflowCompleteAt !== null) ||
      (!cursor.actionId && ["idle", "waiting-peer", "complete"].includes(cursor.status)) ||
      (entry?.ready && cursor.actionId !== null && entry.ready.actionId === cursor.actionId &&
        stamp(entry.ready.at) > assignedAt && stamp(entry.ready.at) >= progressAt && (!unsent || queued))
    )
  );
  const readyHandoff = unsent && !queued && Boolean(entry?.ready) && ended;
  const pickedUp = Boolean(cursor?.actionId && (!unsent || (!readyHandoff && toolAt > orderAt)));

  const screenLimit = Boolean(live?.exhausted && !live.busy);
  const holdUsages = holds.map(h => usageFromHold(h, now)).filter((item): item is { resetsAt: string | null } => item !== null);
  const failureUsage = !finished && matchingFailure && failureAt >= progressAt && failureAt >= endedAt
    ? usageFromFailure(matchingFailure, now) : null;
  const hasUsageEvidence = holdUsages.length > 0 || failureUsage !== null || screenLimit;
  const usageAlert = hasUsageEvidence && !verifying;
  const usageResetsAt = [...holdUsages, ...(failureUsage ? [failureUsage] : [])]
    .map(item => item.resetsAt)
    .filter((iso): iso is string => iso !== null)
    .sort((left, right) => stamp(left) - stamp(right))
    .at(-1) ?? null;

  const provenStop = Boolean(
    !finished && !verifying && !queued && !live?.busy &&
    ((pickedUp && ended) || screenLimit)
  );

  const reasons: Block[] = [];
  if (pane === "dead" || holds.some(h => h.reason === "harness-gone")) reasons.push("gone");
  if (live?.permission) reasons.push("blocked-permission");
  if (usageAlert) reasons.push("out-of-allowance");
  if (evidence && ownerDecision(evidence.cursors)?.agent === id) reasons.push("needs-decision");

  // A live prompt can prove a menu cleared even when activity is uncertain.
  // Never clear out-of-allowance while quota evidence is missing or limit evidence persists.
  const cleared: Block[] = [];
  if (live && evidence !== null) {
    if (!live.permission) cleared.push("blocked-permission");
    if (!reasons.includes("gone")) cleared.push("gone");
    if (!quotaUnknown && !hasUsageEvidence) cleared.push("out-of-allowance");
  }

  const result = (
    status: OwnerStatus,
    label: StepLabel | null = null,
    reason: StopReason | null = null,
    resetsAt: string | null = null
  ): OwnerSample => ({
    id, status, step: label,
    ...(reason === null ? {} : { reason }),
    ...(resetsAt === null ? {} : { resetsAt }),
    reasons, cleared
  });

  // Manual mode: no steps, alerts still show, busy -> working, otherwise blank.
  if (evidence === undefined) {
    if (reasons.includes("gone")) return result("gone");
    if (reasons.includes("blocked-permission")) return result("blocked-permission");
    if (usageAlert) return result("stopped", null, "usage limit", null);
    return result(live?.busy ? "working" : "none");
  }

  // Row 1: exited or live permission menu.
  if (reasons.includes("gone")) return result("gone", activeStep);
  if (reasons.includes("blocked-permission")) return result("blocked-permission", activeStep);

  // Row 2: unreadable issue state, missing cursor, or dropped agent.
  if (evidence === null || !cursor || !evidence.cursors.activeRoster.includes(id)) return result("no-data");

  // Row 3: usage limit (outside verifying).
  if (usageAlert) {
    return result(provenStop ? "stopped" : "out-of-allowance", activeStep, "usage limit", usageResetsAt);
  }

  // Row 4: pending owner question scoped to this agent.
  if (reasons.includes("needs-decision")) return result("needs-decision", activeStep ?? step);

  // Row 5: coordinator verification.
  if (verifying) return result("checking", activeStep ?? step);

  // Row 6: step finished (missing quota evidence must never show idle).
  if (finished) {
    if (quotaUnknown) return step ? result("assigned", step) : result("no-data");
    return result("idle");
  }

  // Row 7: proven stop with known reason only.
  if (provenStop) {
    let reason: StopReason | null = null;
    if (interruptAt > 0 && interruptAt >= endedAt) reason = "interrupted";
    else if (matchingFailure && matchingFailure.evidence.vendor === "claude" && failureAt >= progressAt && failureAt >= endedAt) {
      reason = matchingFailure.evidence.failureClass === "usage-window" ? null : failureReason(matchingFailure.evidence.failureClass);
    }
    return result("stopped", activeStep ?? step, reason);
  }

  // Row 8: delivery hold on this action, or issue paused with unsent, un-picked-up work.
  if (holds.length > 0 || (evidence.cursors.paused && unsent && !pickedUp && !queued)) {
    return result("on-hold", activeStep ?? step);
  }

  // Row 9: coord reported quiet with no later progress or successful watchdog change.
  const quietAt = matching ? stamp(action!.waitReportedAt) : 0;
  const watch = matching ? action!.watch : null;
  const watchResumed = Boolean(
    watch && !watch.fingerprint.startsWith("unavailable:") &&
    watch.checkedAt === watch.quietSince && stamp(watch.checkedAt) > quietAt
  );
  if (quietAt > 0 && progressAt <= quietAt && !watchResumed) {
    return result("quiet", activeStep ?? step);
  }

  // Row 10: unsent and not picked up, terminal not busy.
  if (unsent && !pickedUp && !queued && !live?.busy) {
    return result("not-started", activeStep ?? step);
  }

  // Row 11: working (proven) vs assigned (step alone, neutral color).
  const blockedByPermissionCallback = permissionAt > 0 && progressAt <= permissionAt;
  const provenWorking = Boolean(
    !queued && !blockedByPermissionCallback && (
      live?.busy ||
      (acceptedAt > 0 && acceptedAt >= assignedAt) ||
      (toolAt > orderAt && toolAt > endedAt) ||
      (promptAt > assignedAt && promptAt > endedAt)
    )
  );
  return result(provenWorking ? "working" : "assigned", activeStep ?? step);
};

export const ownerSnapshot = async (
  tmux: TmuxController, key: SessionKey, agents: readonly { id: string; bound: boolean }[], paths?: IssueRuntimePaths
) => {
  let cursors: CursorsState | undefined;
  try { if (paths) cursors = readCursorsState(paths); } catch { /* Unreadable until a consistent snapshot is available. */ }
  const lifecycle = paths && existingLifecycle(paths);
  let mailboxPaths = paths;
  if (paths) {
    try { mailboxPaths = withStoredMailbox(paths); } catch { /* Fall back to default mailbox path. */ }
  }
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
      cursors,
      entry,
      bound,
      event: entry && currentDisplayEvent(paths, id, entry),
      queued: mailboxPaths ? hasQueuedSubmission(mailboxPaths, id, cursors.agents[id], entry) : false
    } : null);
  }));
  return {
    samples,
    question: cursors ? ownerDecision(cursors) : null,
    heading: cursors ? roundHeading(cursors) : null,
    available: !paths || !!cursors
  };
};
