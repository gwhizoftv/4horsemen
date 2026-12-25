import { detachAllOwnerUiSync, detachIssue, type DetachIssueResult } from "./detachIssue.js";
import type { IssueRuntimePaths } from "./paths.js";
import type { ProcessRunner } from "./runLoop.js";
import type { AgentConfig } from "./state.js";
import { TmuxController, tmuxSessionExists } from "./tmux.js";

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

/**
 * One workspace's terminal sessions. Sessions outlive the coordinator process,
 * and a later `coord` command must find them again by the same names.
 *
 * Before another backend enables automatic delivery, extract the vendor prompt,
 * composer and key rules from `src/tmux.ts` and share them; never copy them.
 */
export interface TerminalAdapter {
  sessionName(key: SessionKey): string;
  /** Opaque pane address, meaningful only to the adapter that returned it. */
  target(key: SessionKey, agent: string): string;
  preflight(agents: readonly AgentConfig[]): Promise<void>;
  startSession(issue: number, agents: readonly AgentConfig[], terminalLogDir?: TerminalLogDir, grok?: GrokLaunch): Promise<void>;
  /** Create or repair the session without disturbing agents that are still alive. */
  ensureSession(
    key: SessionKey, agents: readonly AgentConfig[], assertAuthority?: () => void, terminalLogDir?: TerminalLogDir, grok?: GrokLaunch
  ): Promise<void>;
  stopSession(key: SessionKey): Promise<void>;
  openOwnerAgentClients(
    key: SessionKey, agents: readonly AgentConfig[], options?: { onlyMissing?: boolean; assertAuthority?: () => void }
  ): Promise<OpenOwnerAgentClientsResult>;
  inspectPane(target: string): Promise<PaneState>;
  /** Recent pane text with its ANSI styling, which vendor checks read; empty when unavailable. */
  capturePane(target: string): Promise<string>;
  /**
   * Automatic delivery, under the rules in `docs/readiness-policy.md`.
   *
   * - Before typing, check that the pane is alive, out of scrollback, accepting
   *   input and running the expected harness, and that the vendor's prompt and
   *   composer are ready. Never type over or submit an owner's draft.
   * - Keep the vendor's own checks between keys: Antigravity is captured again
   *   before typing, and Grok's composer must hold exactly this message at Enter.
   * - Call `assertAuthority` after every wait and before any further write.
   * - Call `reserveSend` once, immediately before the first write. A refusal
   *   before that costs nothing.
   * - After a partial send, return a `mid-send` outcome or throw. The caller
   *   keeps the reservation and treats delivery as uncertain.
   *
   * `sent` means the terminal took the keys, not that the vendor accepted them.
   */
  nudge(
    issue: number, agent: AgentConfig, actionPath: string, assertAuthority?: () => void, actionId?: string,
    actionDigest?: string, reserveSend?: () => void, options?: { resend?: boolean }
  ): Promise<NudgeOutcome>;
  /**
   * Explicit owner delivery; it never spends automatic credit.
   *
   * - Check liveness and authority first, and authority again after each wait
   *   while input remains. Call `onBegin` immediately before the first message write.
   * - Leave scrollback, and skip the automatic foreground, prompt and composer
   *   checks. Grok is the exception: it keeps every check before each key,
   *   because Enter can approve a permission prompt.
   * - Return `failed` before the first write and `uncertain` after a partial
   *   send. A finished send stays `sent` even if the action completes meanwhile.
   */
  remind(
    issue: number, agent: AgentConfig, text: string, assertAuthority?: () => void, onBegin?: () => void
  ): Promise<OwnerReminderOutcome>;
  issueEnvironmentDiagnostic?(issue: number): Promise<string>;
  agentPlacementDiagnostics?(key: SessionKey, agents: readonly AgentConfig[]): Promise<string[]>;
}

/** `namespace` scopes session names and is null for flat workspaces; `terminalGroup` always identifies the workspace. */
export type TerminalIdentity = { namespace: string | null; terminalGroup: string | null };

type TeardownRequest = TerminalIdentity & {
  agentIds: readonly string[];
  dryRun?: boolean;
  log?: (message: string) => void;
};

/** A terminal implementation. One is selected per command and used for everything that command does. */
export interface TerminalBackend {
  /** Bind to a workspace. Starts nothing. */
  create(identity: TerminalIdentity): TerminalAdapter;
  /** Whether a session named by this backend's adapter is live; `runner` and `cwd` are the command's own. */
  sessionExists(name: string, runner: ProcessRunner, cwd: string): Promise<boolean>;
  /** Close owner views and end the sessions of one issue or manual mode. A null `terminalCloser` leaves views open. */
  detachIssue(request: TeardownRequest & { issue: SessionKey; terminalCloser?: OwnerTerminalCloser | null }): Promise<DetachIssueResult>;
  /** Uninstall's synchronous teardown, limited to these issues and optionally manual mode. */
  detachAllOwnerUiSync(request: TeardownRequest & { issues: readonly number[]; includeManual: boolean }): DetachIssueResult;
}

/** tmux, with Terminal.app owner windows on macOS. */
export const defaultTerminalBackend: TerminalBackend = {
  create: ({ namespace, terminalGroup }) =>
    new TmuxController(undefined, namespace, undefined, undefined, undefined, terminalGroup),
  // Tests must never find the owner's live sessions.
  sessionExists: async (name, runner, cwd) => process.env.VITEST === undefined && tmuxSessionExists(name, runner, cwd),
  detachIssue: ({ namespace, ...request }) => detachIssue({ ...request, tmuxNamespace: namespace }),
  detachAllOwnerUiSync: ({ namespace, ...request }) => detachAllOwnerUiSync({ ...request, tmuxNamespace: namespace })
};
