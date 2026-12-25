import type { AgentConfig } from "./state.js";
import type { IssueRuntimePaths } from "./paths.js";
import type { ProcessRunner } from "./runLoop.js";
import type { DetachIssueResult } from "./detachIssue.js";
import { detachAllOwnerUiSync, detachIssue } from "./detachIssue.js";
import {
  harnessPromptReadiness,
  paneActivityDigest,
  paneHasBusyIndicator,
  renderNudgeText,
  resolveAgentLauncher,
  TmuxController,
  tmuxSessionExists
} from "./tmux.js";

export type SessionKey = number | "manual";

export type PaneState = {
  alive: boolean;
  foreground: string;
  ownerTyping: boolean;
  inputOff: boolean;
};

/** Why a pane refused a paste. A closed union so journal consumers can match it. */
export type PromptBlockedReason =
  | "trust-dialog"
  | "claude-no-prompt"
  | "claude-usage-wait"
  | "grok-turn-chrome"
  | "grok-no-prompt"
  | "grok-composer-not-ready"
  | "antigravity-turn-chrome"
  | "antigravity-verify-overlay"
  | "antigravity-no-prompt"
  | "codex-turn-chrome"
  | "codex-composer-not-ready"
  | "muse-turn-chrome"
  | "muse-no-prompt"
  | "muse-composer-not-ready"
  | "pane-capture-unavailable";

/** Why the pane gate refused. A closed union, like `PromptBlockedReason`. */
export type GateReason = "ok" | "pane-dead" | "owner-typing" | "input-off" | "foreground-mismatch";

/**
 * The result of one delivery attempt.
 *
 * `reason` stays a closed union value; where in the attempt it was refused
 * lives in `stage` rather than being composed into the reason string, so a
 * consumer matching `reason === "foreground-mismatch"` sees every occurrence.
 */
export type NudgeOutcome = {
  status: "sent" | "disabled" | "busy" | "gone";
  reason: GateReason | PromptBlockedReason | "delivery-disabled" | "sent";
  stage: "config" | "gate" | "prompt" | "antigravity-recapture" | "mid-send" | "complete";
  detail?: string;
};

export type OwnerReminderOutcome = {
  status: "sent" | "failed" | "uncertain";
  reason: string;
  stage: "gate" | "mid-send" | "complete";
  detail?: string;
};

/** Close tabs whose custom title is in this exact list (unique group ids). */
export type OwnerTerminalCloser = (titles: readonly string[]) => void;

export type OpenOwnerAgentClientsResult =
  | { status: "opened"; count: number }
  | { status: "already-open"; count: number }
  | { status: "unsupported"; commands: readonly string[] }
  | { status: "failed"; error: string; commands: readonly string[] };

/** Directory that receives one agent's per-run terminal logs. */
export type TerminalLogDir = (agentId: string) => string;

/** What an issue's Grok pane needs beyond its launcher. Manual sessions have none. */
export type GrokLaunch = {
  /** The saved issue locations, which the launcher checks again before granting access. */
  paths: IssueRuntimePaths;
  /** Repeat the read-only checks before any pane is repaired, if Grok's own is missing or dead. */
  prepare?: (agent: AgentConfig) => Promise<void>;
};

export type TerminalCreateInput = {
  namespace: string | null;
  terminalGroup: string;
};

export type TerminalDetachIssueRequest = {
  issue: SessionKey;
  agentIds: readonly string[];
  namespace: string | null;
  terminalGroup: string | null;
  dryRun?: boolean;
  log?: (message: string) => void;
  terminalCloser?: OwnerTerminalCloser | null;
};

export type TerminalDetachAllRequest = {
  agentIds: readonly string[];
  namespace: string | null;
  terminalGroup: string | null;
  issues?: readonly number[];
  includeManual?: boolean;
  dryRun?: boolean;
  log?: (message: string) => void;
};

/**
 * Session operations used on a running issue or manual session.
 *
 * Targets are opaque strings returned to the same adapter. A capture is the
 * visible pane text with styling preserved for the vendor checks. Callers never
 * assemble targets, parse attach commands or send transport argv.
 *
 * Delivery guarantees for the shipped tmux backend, and for any later backend
 * that enables automatic typing:
 *
 * For automatic `nudge`, check pane liveness, scrollback/copy mode, enabled
 * input, expected foreground process, vendor prompt readiness and composer
 * contents before typing. Respect the vendor's draft protection, submit-only
 * recovery and key selection. Keep pre-send checks at their current batch or
 * key boundaries, including Antigravity recapture and Grok's exact message
 * check before Enter. Recheck authority across waits and before further writes.
 * Call `reserveSend` once immediately before the first write. Refusals before
 * typing cost nothing. For partial delivery, preserve the mid-send result or
 * exception so the loop can retain the reservation and record delivery
 * uncertainty pending reconciliation.
 *
 * For explicit `remind`, check liveness and authority, recheck across waits
 * before any remaining input and call `onBegin` immediately before the first
 * message write. Never charge automatic credit. Grok and its saved Cursor alias
 * keep the full per-key foreground, scrollback, input, prompt and composer
 * gates for both modes. Other explicit reminders exit scrollback and
 * deliberately bypass the automatic foreground, prompt and composer vetoes.
 * Capture only guides key selection. Report failure before sending and
 * uncertainty after a partial send. A completed owner submission stays sent if
 * completion races the return. Terminal delivery alone never proves vendor
 * acknowledgement.
 *
 * Before enabling automatic delivery on another backend, extract and share the
 * vendor rules from `src/tmux.ts` so there is one implementation of prompt,
 * composer and key safety. That extraction waits until the second transport
 * exists. Keep `injectionGate`, `grokRefusal`, `deliverGrok` and `typeAndSubmit`
 * intact in the shipped controller, including the single timed batches for
 * Claude, Codex and Muse and the separate sends for Antigravity and Grok.
 */
export type TerminalAdapter = {
  sessionName(key: SessionKey): string;
  preflight(agents: readonly AgentConfig[]): Promise<void>;
  startSession(
    issue: number,
    agents: readonly AgentConfig[],
    terminalLogDir?: TerminalLogDir,
    grok?: GrokLaunch
  ): Promise<void>;
  stopSession(key: SessionKey): Promise<void>;
  ensureSession(
    key: SessionKey,
    agents: readonly AgentConfig[],
    assertAuthority?: () => void,
    terminalLogDir?: TerminalLogDir,
    grok?: GrokLaunch
  ): Promise<void>;
  openOwnerAgentClients(
    key: SessionKey,
    agents: readonly AgentConfig[],
    options?: { onlyMissing?: boolean; assertAuthority?: () => void }
  ): Promise<OpenOwnerAgentClientsResult>;
  target(key: SessionKey, agent: string): string;
  inspectPane(target: string): Promise<PaneState>;
  capturePane(target: string): Promise<string>;
  nudge(
    issue: number,
    agent: AgentConfig,
    actionPath: string,
    assertAuthority?: () => void,
    actionId?: string,
    actionDigest?: string,
    reserveSend?: () => void,
    options?: { resend?: boolean }
  ): Promise<NudgeOutcome>;
  remind(
    issue: number,
    agent: AgentConfig,
    text: string,
    assertAuthority?: () => void,
    onBegin?: () => void
  ): Promise<OwnerReminderOutcome>;
  issueEnvironmentDiagnostic?(issue: number): Promise<string>;
  agentPlacementDiagnostics?(key: SessionKey, agents: readonly AgentConfig[]): Promise<string[]>;
};

/**
 * Workspace-level backend selected once per CLI invocation. Uninstall and
 * conflict checks can run when no issue loop is active.
 */
export type TerminalBackend = {
  create(input: TerminalCreateInput): TerminalAdapter;
  sessionExists(name: string, runner: ProcessRunner, cwd: string): Promise<boolean>;
  detachIssue(request: TerminalDetachIssueRequest): Promise<DetachIssueResult>;
  detachAllOwnerUiSync(request: TerminalDetachAllRequest): DetachIssueResult;
};

export {
  harnessPromptReadiness,
  paneActivityDigest,
  paneHasBusyIndicator,
  renderNudgeText,
  resolveAgentLauncher
};

/**
 * Shipped tmux + optional macOS Terminal backend. Construction starts no
 * processes. The default liveness wrapper reports absent under Vitest; an
 * injected backend or an explicit probe is never suppressed by that guard.
 */
export const defaultTerminalBackend: TerminalBackend = {
  create: ({ namespace, terminalGroup }) =>
    new TmuxController(undefined, namespace, undefined, undefined, undefined, terminalGroup),
  sessionExists: async (name, runner, cwd) => {
    if (process.env.VITEST !== undefined) return false;
    return tmuxSessionExists(name, runner, cwd);
  },
  detachIssue: (request) =>
    detachIssue({
      issue: request.issue,
      agentIds: request.agentIds,
      tmuxNamespace: request.namespace,
      terminalGroup: request.terminalGroup,
      ...(request.dryRun === undefined ? {} : { dryRun: request.dryRun }),
      ...(request.log === undefined ? {} : { log: request.log }),
      ...(request.terminalCloser === undefined ? {} : { terminalCloser: request.terminalCloser })
    }),
  detachAllOwnerUiSync: (request) =>
    detachAllOwnerUiSync({
      agentIds: request.agentIds,
      tmuxNamespace: request.namespace,
      terminalGroup: request.terminalGroup,
      ...(request.issues === undefined ? {} : { issues: request.issues }),
      ...(request.includeManual === undefined ? {} : { includeManual: request.includeManual }),
      ...(request.dryRun === undefined ? {} : { dryRun: request.dryRun }),
      ...(request.log === undefined ? {} : { log: request.log })
    })
};
