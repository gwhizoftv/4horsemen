import { existsSync, readFileSync } from "node:fs";
import { agentRuntimePaths, type IssueRuntimePaths } from "./paths.js";
import {
  readAgentLifecycleIfPresent,
  readOwnerObservation,
  type AgentLifecycleEntry,
  type OwnerObservation
} from "./agentLifecycle.js";
import {
  readCursorsState,
  readStartState,
  type CursorsState,
  type StartState
} from "./state.js";
import {
  harnessPromptReadiness,
  paneHasBusyIndicator,
  panePermissionMenu,
  paneTrustDialog,
  paneUsageExhausted,
  stripAnsi
} from "./tmux.js";

export const ATTENTION_STATES = [
  "needs-decision",
  "gone",
  "blocked-permission",
  "out-of-allowance",
  "unknown",
  "working",
  "idle"
] as const;
export type AttentionState = (typeof ATTENTION_STATES)[number];

export type AttentionChip = {
  id: string;
  agentId: string | null;
  state: AttentionState;
  reasons: AttentionState[];
  label: string;
};

export type AgentAttentionSample = {
  agentId: string;
  inspectFailed: boolean;
  alive: boolean | null;
  paneText: string;
  holdReasons?: readonly string[];
  harnessGone?: boolean;
  quotaUnknown?: boolean;
};

export type AttentionProjection = {
  chips: AttentionChip[];
  questionCount: number;
  unknownCount: number;
};

const later = (left: string | null | undefined, right: string | null | undefined): boolean =>
  left != null && right != null && Date.parse(left) > Date.parse(right);

const boundaryAt = (
  entry: AgentLifecycleEntry | null,
  observation: OwnerObservation | null
): string | null => {
  if (entry === null) return observation?.kind === "interrupt" ? observation.observedAt : null;
  const times: string[] = [];
  const event = (entry.lastEvent ?? "").toLowerCase();
  if (entry.lastEventAt !== null && ["stop", "stopfailure", "sessionend", "interrupt"].includes(event)) {
    times.push(entry.lastEventAt);
  }
  if (entry.action?.waitReportedAt) times.push(entry.action.waitReportedAt);
  if (observation?.kind === "interrupt") times.push(observation.observedAt);
  if (entry.lastFailure !== null && entry.lastEventAt !== null && event === "stopfailure") {
    times.push(entry.lastEventAt);
  }
  return times.sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
};

const activityAfter = (entry: AgentLifecycleEntry | null, boundary: string | null): boolean => {
  if (entry === null) return false;
  const event = (entry.lastEvent ?? "").toLowerCase();
  if (["userpromptsubmit", "prompt-submitted"].includes(event) && (boundary === null || later(entry.lastEventAt, boundary))) {
    return true;
  }
  if (entry.action?.acceptedAt && (boundary === null || later(entry.action.acceptedAt, boundary))) return true;
  if (entry.toolActivity.at && (boundary === null || later(entry.toolActivity.at, boundary))) return true;
  return false;
};

const owedAccepted = (entry: AgentLifecycleEntry | null): boolean =>
  entry?.action !== null && entry?.action !== undefined &&
  entry.action.delivery === "accepted" && entry.action.workflowCompleteAt === null;

const idleEvidence = (entry: AgentLifecycleEntry | null, cursorStatus: string | undefined): boolean => {
  if (entry?.ready !== null && entry?.ready !== undefined) return true;
  if (entry?.action?.workflowCompleteAt) return true;
  return cursorStatus === "idle" || cursorStatus === "waiting-peer";
};

const questionTarget = (cursors: CursorsState): string | null => {
  const question = cursors.ownerQuestion;
  if (question === null) return null;
  if (question.kind === "plan-ballot-escalation" || question.kind === "plan-revision-limit") {
    const selected = cursors.derived.planSelection?.selectedAgents ?? [];
    const active = selected.filter((agent) => cursors.activeRoster.includes(agent));
    return active.length === 1 ? active[0]! : null;
  }
  const reviser = cursors.derived.implementationSelection?.reviser;
  return reviser !== undefined && cursors.activeRoster.includes(reviser) ? reviser : null;
};

const chipLabel = (state: AttentionState, agentId: string | null): string =>
  agentId === null ? `Issue: ${state}` : `${agentId}: ${state}`;

/** Project owner-visible attention from read-only evidence. Never writes lifecycle or workflow state. */
export const projectOwnerAttention = (input: {
  start: StartState;
  cursors: CursorsState;
  samples: readonly AgentAttentionSample[];
  lifecycle: Record<string, AgentLifecycleEntry | undefined>;
  observations: Record<string, OwnerObservation | null>;
  manual?: boolean;
}): AttentionProjection => {
  const chips: AttentionChip[] = [];
  const question = input.cursors.ownerQuestion;
  const target = question === null ? null : questionTarget(input.cursors);
  if (question !== null) {
    chips.push({
      id: `question:${question.id}`,
      agentId: target,
      state: "needs-decision",
      reasons: ["needs-decision"],
      label: chipLabel("needs-decision", target)
    });
  }

  for (const sample of input.samples) {
    if (!input.cursors.activeRoster.includes(sample.agentId) && input.manual !== true) continue;
    const entry = input.manual === true ? null : input.lifecycle[sample.agentId] ?? null;
    const observation = input.manual === true ? null : input.observations[sample.agentId] ?? null;
    const reasons: AttentionState[] = [];
    const pane = sample.paneText;
    const permission = panePermissionMenu(pane, sample.agentId) || paneTrustDialog(pane);
    const exhausted = paneUsageExhausted(pane, sample.agentId);
    const gone = sample.harnessGone === true || (sample.inspectFailed === false && sample.alive === false);
    if (gone) reasons.push("gone");
    if (permission) reasons.push("blocked-permission");
    if (exhausted) reasons.push("out-of-allowance");
    if (question !== null && target === sample.agentId) reasons.push("needs-decision");

    let state: AttentionState = "unknown";
    if (gone) state = "gone";
    else if (permission) state = "blocked-permission";
    else if (exhausted) state = "out-of-allowance";
    else if (question !== null && target === sample.agentId) state = "needs-decision";
    else {
      const unresolvedPermission = observation?.kind === "permission-request" && !permission;
      const ambiguousHold = (sample.holdReasons ?? []).some((reason) =>
        reason !== "harness-gone" && reason !== "owner-question");
      const missingLifecycle = input.manual !== true && entry === null;
      if (
        sample.inspectFailed || unresolvedPermission || ambiguousHold || missingLifecycle ||
        sample.quotaUnknown === true
      ) {
        state = "unknown";
      } else if (input.manual === true) {
        if (sample.alive === true && paneHasBusyIndicator(pane, sample.agentId)) state = "working";
        else if (sample.alive === true && harnessPromptReadiness(pane, sample.agentId).ready) state = "idle";
        else state = "unknown";
      } else {
        const boundary = boundaryAt(entry, observation);
        const laterActivity = activityAfter(entry, boundary);
        const busy = sample.alive === true && paneHasBusyIndicator(pane, sample.agentId);
        if (laterActivity || (busy && (boundary === null || later(entry?.toolActivity.at, boundary)))) {
          state = "working";
        } else if (boundary !== null && !laterActivity) {
          state = "unknown";
        } else if (owedAccepted(entry) && boundary === null) {
          state = "working";
        } else if (idleEvidence(entry, input.cursors.agents[sample.agentId]?.status) && !owedAccepted(entry)) {
          state = "idle";
        } else if (sample.alive === true && harnessPromptReadiness(pane, sample.agentId).ready && !owedAccepted(entry)) {
          state = "idle";
        } else {
          state = "unknown";
        }
      }
    }

    if (question !== null && target === sample.agentId && state !== "needs-decision") {
      reasons.unshift("needs-decision");
    }
    chips.push({
      id: `agent:${sample.agentId}`,
      agentId: sample.agentId,
      state,
      reasons: reasons.length > 0 ? reasons : [state],
      label: chipLabel(state, sample.agentId)
    });
  }

  if (question !== null && target === null && !chips.some((chip) => chip.id === `question:${question.id}`)) {
    chips.unshift({
      id: `question:${question.id}`,
      agentId: null,
      state: "needs-decision",
      reasons: ["needs-decision"],
      label: chipLabel("needs-decision", null)
    });
  }

  return {
    chips,
    questionCount: question === null ? 0 : 1,
    unknownCount: chips.filter((chip) => chip.state === "unknown").length
  };
};

export const sampleIssueAttention = async (input: {
  paths: IssueRuntimePaths;
  samples: readonly AgentAttentionSample[];
  manual?: boolean;
}): Promise<AttentionProjection> => {
  const start = readStartState(input.paths);
  const cursors = readCursorsState(input.paths);
  const lifecycleState = readAgentLifecycleIfPresent(input.paths);
  const observations: Record<string, OwnerObservation | null> = {};
  for (const agent of start.agents) {
    observations[agent.id] = readOwnerObservation(input.paths, agent.id);
  }
  return projectOwnerAttention({
    start,
    cursors,
    samples: input.samples,
    lifecycle: lifecycleState?.agents ?? {},
    observations,
    manual: input.manual
  });
};

export const paneSampleFromCapture = (
  agentId: string,
  paneText: string,
  inspect: { failed: boolean; alive: boolean | null }
): AgentAttentionSample => ({
  agentId,
  inspectFailed: inspect.failed,
  alive: inspect.alive,
  paneText: stripAnsi(paneText)
});

export const ownerObservationPath = (paths: IssueRuntimePaths, agent: string): string =>
  `${agentRuntimePaths(paths, agent).root}/owner-observation.json`;

export const ownerObservationExists = (paths: IssueRuntimePaths, agent: string): boolean =>
  existsSync(ownerObservationPath(paths, agent));

export const readOwnerObservationFile = (paths: IssueRuntimePaths, agent: string): string | null => {
  const path = ownerObservationPath(paths, agent);
  return existsSync(path) ? readFileSync(path, "utf8") : null;
};
