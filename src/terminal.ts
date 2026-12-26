import type { IssueRuntimePaths } from "./paths.js";
import type { ProcessRunner } from "./runLoop.js";
import type { AgentConfig, OwnerUi, OwnerUiKind } from "./state.js";
import {
  detachAllOwnerUiSync, detachIssue, type DetachIssueOptions, type DetachIssueResult
} from "./detachIssue.js";
import { TmuxController, tmuxSessionExists } from "./tmux.js";
import { closeXtermViews, openXtermTitles, shutdownXtermDaemon, xtermPageOpener } from "./xtermOwnerUi.js";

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

const VIEW_NOUNS: Record<OwnerUiKind, string> = { terminal: "Terminal window(s)", xterm: "browser view(s)", none: "owner view(s)" };

/** What happened to the owner's views, one line each, ending with any commands to run by hand. */
export const ownerClientReport = (result: OpenOwnerAgentClientsResult, viewer: OwnerUiKind = "terminal"): string[] => {
  const views = VIEW_NOUNS[viewer];
  if (result.status === "opened") return result.count > 0 ? [`Opened ${result.count} ${views}, one per agent client.`] : [];
  if (result.status === "already-open") return [`All ${result.count} agent ${views} are already open.`];
  const heading = result.status === "failed"
    ? `Could not open ${viewer === "terminal" ? "Terminal windows" : "browser views"} (${result.error}).${result.commands.length > 0 ? " Attach manually:" : ""}`
    : viewer === "none" ? "Owner views are not opened automatically. Attach manually:"
      : "Owner Terminal auto-open is unavailable on this platform. Attach manually:";
  return [heading, ...result.commands.map((command) => `  ${command}`)];
};

/** Session names must be stable across commands. Only the issuing adapter interprets a pane target. */
export interface TerminalAdapter {
  /** Which viewer this adapter opens, for wording only; absent means Terminal. */
  readonly ownerUi?: OwnerUiKind;
  sessionName(key: SessionKey): string;
  preflight(agents: readonly AgentConfig[]): Promise<void>;
  startSession(issue: number, agents: readonly AgentConfig[], terminalLogDir?: TerminalLogDir, grok?: GrokLaunch): Promise<void>;
  stopSession(key: SessionKey): Promise<void>;
  ensureSession(
    key: SessionKey, agents: readonly AgentConfig[], assertAuthority?: () => void,
    terminalLogDir?: TerminalLogDir, grok?: GrokLaunch
  ): Promise<void>;
  /** `coalesce` marks an automatic restore: it joins a browser launch still in progress instead of starting another. */
  openOwnerAgentClients(
    key: SessionKey, agents: readonly AgentConfig[],
    options?: { onlyMissing?: boolean; assertAuthority?: () => void; coalesce?: boolean }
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

/**
 * Flat workspaces have no session namespace but still need their own owner window group.
 * `root` holds this workspace's browser daemon. Without `ownerUi` the workspace uses Terminal.
 */
export type TerminalWorkspace = { namespace: string | null; terminalGroup: string; root: string; ownerUi?: OwnerUi };

export const terminalWorkspace = (
  paths: Pick<IssueRuntimePaths, "tmuxNamespace" | "terminalGroup" | "coordRoot">, ownerUi?: OwnerUi
): TerminalWorkspace => ({
  namespace: paths.tmuxNamespace, terminalGroup: paths.terminalGroup, root: paths.coordRoot,
  ...(ownerUi === undefined ? {} : { ownerUi })
});

type Teardown = TerminalWorkspace & Pick<DetachIssueOptions, "agentIds" | "dryRun" | "log">;

/** Select once per command, including operations that have no running issue loop. */
export interface TerminalBackend {
  /** Construction must have no side effects. Conflict checks also use this to resolve names. */
  create(workspace: TerminalWorkspace): TerminalAdapter;
  sessionExists(name: string, runner: ProcessRunner, cwd: string): Promise<boolean>;
  detachIssue(options: Teardown & { issue: SessionKey; terminalCloser?: OwnerTerminalCloser | null }): Promise<DetachIssueResult>;
  /** Uninstall only: also stops this workspace's browser daemon. `viewerOf` gives an issue's frozen viewer. */
  detachAllOwnerUiSync(options: Teardown & {
    issues: readonly number[]; includeManual: boolean; viewerOf?: (key: SessionKey) => OwnerUiKind | undefined;
  }): DetachIssueResult;
}

export const defaultTerminalBackend: TerminalBackend = {
  create: ({ namespace, terminalGroup, root, ownerUi }) => {
    if (ownerUi === undefined || ownerUi.kind === "terminal") {
      return new TmuxController(undefined, namespace, undefined, undefined, undefined, terminalGroup);
    }
    const browser = ownerUi.kind === "xterm";
    return new TmuxController(undefined, namespace, browser ? xtermPageOpener(root, ownerUi) : null,
      browser ? (titles) => closeXtermViews(root, titles) : null, undefined, terminalGroup,
      browser ? (titles) => openXtermTitles(root, titles) : null, null, browser ? "xterm" : "fallback");
  },
  sessionExists: async (name, runner, cwd) =>
    process.env.VITEST === undefined && tmuxSessionExists(name, runner, cwd),
  // Both teardown paths choose their own closers: they do not go through `create`.
  detachIssue: ({ namespace, root, ownerUi, ...options }) => detachIssue({
    ...options, tmuxNamespace: namespace, viewer: ownerUi?.kind, browserCloser: (titles) => closeXtermViews(root, titles)
  }),
  detachAllOwnerUiSync: ({ namespace, root, ownerUi, viewerOf, ...options }) => {
    const result = detachAllOwnerUiSync({
      ...options, tmuxNamespace: namespace, viewerOf: (key) => viewerOf?.(key) ?? ownerUi?.kind,
      browserCloser: (titles) => closeXtermViews(root, titles)
    });
    if (options.dryRun !== true) shutdownXtermDaemon(root, options.log);
    return result;
  }
};
