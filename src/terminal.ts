import { platform } from "node:os";
import type { IssueRuntimePaths } from "./paths.js";
import type { ProcessRunner } from "./runLoop.js";
import {
  defaultOwnerUiKind,
  resolveOwnerUi,
  type AgentConfig,
  type OwnerUiKind,
  type ResolvedOwnerUi
} from "./state.js";
import {
  detachAllOwnerUiSync, detachIssue, type DetachIssueOptions, type DetachIssueResult
} from "./detachIssue.js";
import { TmuxController, tmuxSessionExists } from "./tmux.js";
import {
  closeOwnerUiViews,
  createXtermOwnerHandlers,
  shutdownOwnerUiDaemon
} from "./xtermOwnerUi.js";

export {
  harnessPromptReadiness, paneActivityDigest, paneHasBusyIndicator, renderNudgeText, resolveAgentLauncher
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

/** Session names must be stable across commands. Only the issuing adapter interprets a pane target. */
export interface TerminalAdapter {
  sessionName(key: SessionKey): string;
  preflight(agents: readonly AgentConfig[]): Promise<void>;
  startSession(issue: number, agents: readonly AgentConfig[], terminalLogDir?: TerminalLogDir, grok?: GrokLaunch): Promise<void>;
  stopSession(key: SessionKey): Promise<void>;
  ensureSession(
    key: SessionKey, agents: readonly AgentConfig[], assertAuthority?: () => void,
    terminalLogDir?: TerminalLogDir, grok?: GrokLaunch
  ): Promise<void>;
  openOwnerAgentClients(
    key: SessionKey, agents: readonly AgentConfig[], options?: { onlyMissing?: boolean; assertAuthority?: () => void }
  ): Promise<OpenOwnerAgentClientsResult>;
  issueEnvironmentDiagnostic?(issue: number): Promise<string>;
  agentPlacementDiagnostics?(key: SessionKey, agents: readonly AgentConfig[]): Promise<string[]>;

  target(key: SessionKey, agent: string): string;
  inspectPane(target: string): Promise<PaneState>;
  /** Recent screen with styling intact for composer checks. Empty means unavailable. */
  capturePane(target: string): Promise<string>;

  /**
   * Automatic input requires a live pane outside scrollback, enabled input, the expected
   * foreground process and vendor prompt and composer checks before typing. A new backend
   * must share the vendor rules in tmux.ts before enabling automatic delivery. Keep timed
   * batches, draft protection, submit-only recovery and key choices intact. Recapture for
   * Antigravity and gate each Grok key, checking the exact composer before Enter.
   * Recheck authority across waits and before further writes. Call reserveSend once,
   * just before the first write. A partial send must surface as mid-send or throw so the loop
   * can keep the reservation and hold uncertain delivery. Sent only means injection.
   */
  nudge(
    issue: number, agent: AgentConfig, actionPath: string, assertAuthority?: () => void,
    actionId?: string, actionDigest?: string, reserveSend?: () => void, options?: { resend?: boolean }
  ): Promise<NudgeOutcome>;

  /**
   * Owner requests require liveness and authority across waits and before remaining keys.
   * Grok (including the Cursor alias) keeps every automatic gate. Other reminders leave
   * scrollback and bypass foreground, prompt and composer vetoes, using capture for keys only.
   * Call onBegin immediately before the first message write without spending automatic credit.
   * Fail before typing, report uncertainty after partial delivery and preserve a successful
   * final submit even when completion races its return.
   */
  remind(
    issue: number, agent: AgentConfig, text: string, assertAuthority?: () => void, onBegin?: () => void
  ): Promise<OwnerReminderOutcome>;
}

/** Flat workspaces have no session namespace but still need their own owner window group. */
export type TerminalWorkspace = {
  namespace: string | null;
  terminalGroup: string;
  ownerUi?: ResolvedOwnerUi;
  runtimeRoot?: string;
};

export const terminalWorkspace = (
  paths: Pick<IssueRuntimePaths, "tmuxNamespace" | "terminalGroup"> & { coordRoot?: string },
  ownerUi?: ResolvedOwnerUi
): TerminalWorkspace => ({
  namespace: paths.tmuxNamespace,
  terminalGroup: paths.terminalGroup,
  ...(ownerUi === undefined ? {} : { ownerUi }),
  ...(paths.coordRoot === undefined ? {} : { runtimeRoot: paths.coordRoot })
});

export const resolveWorkspaceOwnerUi = (input: {
  flag?: OwnerUiKind;
  frozen?: ResolvedOwnerUi;
  saved?: CoordinatorOwnerUi;
  osPlatform?: NodeJS.Platform;
} = {}): ResolvedOwnerUi => resolveOwnerUi(input);

type CoordinatorOwnerUi = import("./state.js").OwnerUiSetting;

type Teardown = TerminalWorkspace & Pick<DetachIssueOptions, "agentIds" | "dryRun" | "log" | "ownerUi" | "runtimeRoot" | "terminalCloser">;

/** Select once per command, including operations that have no running issue loop. */
export interface TerminalBackend {
  /** Construction must have no side effects. Conflict checks also use this to resolve names. */
  create(workspace: TerminalWorkspace): TerminalAdapter;
  sessionExists(name: string, runner: ProcessRunner, cwd: string): Promise<boolean>;
  detachIssue(options: Teardown & { issue: SessionKey; terminalCloser?: OwnerTerminalCloser | null }): Promise<DetachIssueResult>;
  detachAllOwnerUiSync(options: Teardown & { issues: readonly number[]; includeManual: boolean }): DetachIssueResult;
}

const selectedOwnerUi = (workspace: TerminalWorkspace): ResolvedOwnerUi =>
  workspace.ownerUi ?? resolveOwnerUi({ osPlatform: platform() });

const xtermHandlers = (workspace: TerminalWorkspace) => {
  if (workspace.runtimeRoot === undefined || process.env.VITEST !== undefined) return null;
  return createXtermOwnerHandlers(workspace.runtimeRoot);
};

export const defaultTerminalBackend: TerminalBackend = {
  create: (workspace) => {
    const ownerUi = selectedOwnerUi(workspace);
    if (ownerUi.kind === "xterm") {
      const handlers = xtermHandlers(workspace);
      return new TmuxController(
        undefined, workspace.namespace,
        handlers?.opener ?? null,
        handlers?.closer ?? null,
        undefined,
        workspace.terminalGroup,
        handlers?.probe ?? null,
        null,
        { viewer: "xterm", runtimeRoot: workspace.runtimeRoot }
      );
    }
    if (ownerUi.kind === "none") {
      return new TmuxController(
        undefined, workspace.namespace, null, null, undefined, workspace.terminalGroup, null, null,
        { viewer: "none", runtimeRoot: workspace.runtimeRoot }
      );
    }
    return new TmuxController(
      undefined, workspace.namespace, undefined, undefined, undefined, workspace.terminalGroup,
      undefined, undefined,
      { viewer: "terminal", runtimeRoot: workspace.runtimeRoot }
    );
  },
  sessionExists: async (name, runner, cwd) =>
    process.env.VITEST === undefined && tmuxSessionExists(name, runner, cwd),
  detachIssue: ({ namespace, ownerUi, runtimeRoot, ...options }) => {
    const kind = ownerUi?.kind ?? defaultOwnerUiKind();
    const closer = options.terminalCloser !== undefined
      ? options.terminalCloser
      : kind === "xterm" && runtimeRoot !== undefined && process.env.VITEST === undefined
        ? (titles: readonly string[]) => {
          const session = titles[0]?.split("/")[0];
          if (session !== undefined) closeOwnerUiViews(runtimeRoot, session, session);
        }
        : kind === "none" ? null : undefined;
    return detachIssue({
      ...options,
      tmuxNamespace: namespace,
      ownerUi,
      runtimeRoot,
      ...(closer === undefined ? {} : { terminalCloser: closer })
    });
  },
  detachAllOwnerUiSync: ({ namespace, ownerUi, runtimeRoot, ...options }) => {
    const kind = ownerUi?.kind ?? defaultOwnerUiKind();
    const closer = options.terminalCloser !== undefined
      ? options.terminalCloser
      : kind === "none" || kind === "xterm" ? null : undefined;
    const result = detachAllOwnerUiSync({
      ...options,
      tmuxNamespace: namespace,
      ownerUi,
      runtimeRoot,
      ...(closer === undefined ? {} : { terminalCloser: closer })
    });
    if (kind === "xterm" && runtimeRoot !== undefined && options.dryRun !== true && process.env.VITEST === undefined) {
      if (runtimeRoot) {
        for (const issue of options.issues ?? []) closeOwnerUiViews(runtimeRoot, `coord-${issue}`, `coord-${issue}`);
        shutdownOwnerUiDaemon(runtimeRoot);
      }
    }
    return result;
  }
};
