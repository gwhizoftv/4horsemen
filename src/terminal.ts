import { spawnSync } from "node:child_process";
import { browserBatch, browserLink, viewerControl } from "./xtermOwnerUi.js";
import { issueRuntimePaths, type IssueRuntimePaths } from "./paths.js";
import type { ProcessRunner } from "./runLoop.js";
import { readConfig, readStartState, ownerUiKindSchema, resolveOwnerUi,
  type AgentConfig, type OwnerUi, type OwnerUiKind, type ViewerSettings } from "./state.js";
import {
  detachAllOwnerUiSync, detachIssue, type DetachIssueOptions, type DetachIssueResult
} from "./detachIssue.js";
import {
  agentLinkName, agentLinks, closeDarwinTerminalWindows, ownerTerminalTitlesToClose, TmuxController, tmuxSessionExists
} from "./tmux.js";

export {
  harnessPromptReadiness, paneActivityDigest, paneHasBusyIndicator, renderNudgeText, resolveAgentLauncher
} from "./tmux.js";

export type SessionKey = number | "manual";

export type PaneState = {
  alive: boolean;
  foreground: string;
  ownerTyping: boolean;
  inputOff: boolean;
  /** The inspection failed or was incomplete, so nothing here is proof of an exit or of an idle terminal. */
  unknown?: true;
};

/** Why a pane refused a paste. A closed union so journal consumers can match it. */
export type PromptBlockedReason =
  | "trust-dialog"
  | "claude-no-prompt"
  | "claude-usage-wait"
  | "claude-composer-not-ready"
  | "grok-turn-chrome"
  | "grok-no-prompt"
  | "grok-composer-not-ready"
  | "antigravity-turn-chrome"
  | "antigravity-verify-overlay"
  | "antigravity-no-prompt"
  | "antigravity-composer-not-ready"
  | "codex-turn-chrome"
  | "codex-composer-not-ready"
  | "muse-turn-chrome"
  | "muse-no-prompt"
  | "muse-composer-not-ready"
  | "pane-capture-unavailable";

/** Why the pane gate refused. A closed union, like `PromptBlockedReason`. */
export type GateReason = "ok" | "pane-dead" | "pane-unknown" | "owner-typing" | "input-off" | "foreground-mismatch";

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
  | { status: "opened"; count: number; viewer?: "xterm" }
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

/** One exact pane and process. `token` names the final-review launch that started it, if any. */
export type PaneIdentity = { windowId: string; paneId: string; panePid: number; dead: boolean; token: string | null };
/** Antigravity review keys must still target the process marked by this restart. */
export type ReviewPane = { windowId: string; paneId: string; token: string; correction?: boolean };

/** A program to run in the control window with exactly this environment. */
export type HostedCommand = { argv: readonly string[]; cwd: string; env: NodeJS.ProcessEnv };

/** Whether an agent this adapter launched is really running, with its last output when it is not. */
export type LaunchCheck = { agent: string; state: "running" | "exited" | "unconfirmed"; detail: string; output: string[] };

export type PaneRestartOutcome =
  | { status: "restarted" }
  /** Nothing was replaced: the pane is not provably idle, or is no longer the same process. */
  | { status: "deferred"; reason: string };

/** What to tell the owner about agents that are not running, or nothing. */
export const launchProblems = (checks: readonly LaunchCheck[]): string[] => checks.filter((check) => check.state !== "running")
  .flatMap((check) => [`[WARN] ${check.agent}: ${check.detail}. ${check.output.length > 0 ? "Its last output:" : "It printed nothing."}`,
    ...check.output.map((line) => `    ${line}`)]);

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

  /** Look once, after the views have opened, at the agents this adapter launched. Others are left out. */
  confirmLaunch?(key: SessionKey, agents: readonly AgentConfig[]): Promise<LaunchCheck[]>;
  /** Run the coordinator in the issue's control window. Refuses when the owner uses that window. */
  hostConsole?(issue: number, command: HostedCommand): Promise<void>;
  /** How the coordinator in the control window ended, or null while it runs. */
  consoleExit?(issue: number): Promise<{ code: number | null; output: string } | null>;
  /** Show the coordinator in this terminal until the owner leaves it or `ended` says that it is over. */
  followConsole?(issue: number, ended: () => boolean): Promise<void>;
  /** End the agents and their views but keep the control window. */
  stopAgents?(issue: number, agents: readonly AgentConfig[]): Promise<void>;
  /** A one-time browser link for whoever receives it. Opens nothing here and does not wait for the page. */
  remoteLink?(key: SessionKey, agents: readonly AgentConfig[]): Promise<string>;

  target(key: SessionKey, agent: string): string;
  inspectPane(target: string): Promise<PaneState>;
  /**
   * Final review only. Null when the exact pane cannot be identified, which is
   * never evidence that its process exited.
   */
  identifyPane?(target: string): Promise<PaneIdentity | null>;
  /**
   * Final review only: start a new process for this agent in the same pane.
   * A live process must be the vendor's own, idle, with an empty composer in two
   * captures; no send-time exception applies to replacing it. `begin` runs
   * last, saves the attempt and may throw to stop it. The replacement itself is
   * conditional, inside the terminal, on the process identified before.
   */
  restartPane?(
    issue: number, agent: AgentConfig, pane: PaneIdentity, token: string, begin: () => void, logDir?: string
  ): Promise<PaneRestartOutcome>;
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
    actionId?: string, actionDigest?: string, reserveSend?: () => void,
    options?: { resend?: boolean; hookIdle?: () => boolean; review?: ReviewPane }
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
    issue: number, agent: AgentConfig, text: string, assertAuthority?: () => void, onBegin?: () => void, review?: ReviewPane
  ): Promise<OwnerReminderOutcome>;
}

/** Flat workspaces have no session namespace but still need their own owner window group. */
type TerminalWorkspace = { namespace: string | null; terminalGroup: string; root?: string; settings?: ViewerSettings };

export const terminalWorkspace = (
  paths: Pick<IssueRuntimePaths, "tmuxNamespace" | "terminalGroup">
): TerminalWorkspace => ({ namespace: paths.tmuxNamespace, terminalGroup: paths.terminalGroup });

export const issueTerminalWorkspace = (paths: IssueRuntimePaths, override?: OwnerUiKind, fallback?: OwnerUi): TerminalWorkspace => {
  let ui = fallback;
  try {
    const start = readStartState(paths);
    ui = start.ownerUi ?? fallback ?? readConfig(start.configPath).ownerUi;
  } catch { /* wipe also handles absent or incomplete runtime state */ }
  return { ...terminalWorkspace(paths), root: paths.coordRoot, settings: resolveOwnerUi(ui, override) };
};

type Teardown = TerminalWorkspace & Pick<DetachIssueOptions, "agentIds" | "dryRun" | "log">;

/** Select once per command, including operations that have no running issue loop. */
export interface TerminalBackend {
  /** Construction must have no side effects. Conflict checks also use this to resolve names. */
  create(workspace: TerminalWorkspace): TerminalAdapter;
  sessionExists(name: string, runner: ProcessRunner, cwd: string): Promise<boolean>;
  /** `finish`: the issue has completed, so its browser page stays open with the result. Otherwise the page is withdrawn. */
  detachIssue(options: Teardown & {
    issue: SessionKey; terminalCloser?: OwnerTerminalCloser | null; finish?: boolean
  }): Promise<DetachIssueResult>;
  detachAllOwnerUiSync(options: Teardown & { issues: readonly number[]; includeManual: boolean }): DetachIssueResult;
}

/** An attach override can leave Terminal links alongside the frozen viewer.
 * Check them before killing sessions, without probing Terminal on xterm-only runs. */
export const darwinTitlesToClose = (options: Teardown, keys: SessionKey[], listing: string) => {
  const { root, settings, namespace, terminalGroup, agentIds } = options;
  if (!root || !settings) return [];
  const tmux = new TmuxController(undefined, namespace, null, null, undefined, terminalGroup);
  const sessions = new Map(listing.split("\n").map(row => {
    const [name, group, kind] = row.split(":");
    return [name, { group, kind }];
  }));
  return keys.flatMap(key => {
    const name = tmux.sessionName(key);
    const primary = sessions.get(name);
    let kind;
    if (key === "manual") {
      const saved = primary?.kind || agentIds.flatMap(id => agentLinks(name, id))
        .map(link => sessions.get(link)?.kind).find(Boolean);
      kind = ownerUiKindSchema.safeParse(saved).data ?? settings.kind;
    } else {
      kind = issueTerminalWorkspace(issueRuntimePaths(root, key), undefined, settings).settings?.kind;
    }
    const ids = kind === "terminal" ? agentIds : agentIds.filter(id =>
      sessions.get(agentLinkName(name, id))?.group === (primary?.group || name));
    return ownerTerminalTitlesToClose(key, ids, terminalGroup);
  });
};

const closerFor = (options: Teardown, keys: SessionKey[], page: "close" | "finish" = "close"): OwnerTerminalCloser | null | undefined => {
  const { root, settings } = options;
  if (!root || !settings || options.dryRun) return undefined;
  if (process.env.VITEST !== undefined) return null;
  return titles => {
    const darwin = process.platform === "darwin" ? darwinTitlesToClose(options, keys,
      spawnSync("tmux", ["list-sessions", "-F", "#{session_name}:#{session_group}:#{@coord-owner-ui}"],
        { encoding: "utf8", timeout: 2000 }).stdout ?? "") : [];
    try { viewerControl(root, page, titles); }
    finally { if (darwin.length) closeDarwinTerminalWindows(darwin); }
  };
};

export const defaultTerminalBackend: TerminalBackend = {
  create: ({ namespace, terminalGroup, root, settings = resolveOwnerUi() }) => {
    if (settings.kind === "terminal" && process.platform === "darwin")
      return new TmuxController(undefined, namespace, undefined, undefined, undefined, terminalGroup);
    if (settings.kind === "xterm" && root && process.env.VITEST === undefined)
      return new TmuxController(undefined, namespace, null, titles => { viewerControl(root, "close", titles); },
        undefined, terminalGroup, titles => viewerControl(root, "probe", titles), null, "xterm",
        browserBatch(root, namespace, terminalGroup, settings), browserLink(root, namespace, terminalGroup, settings));
    return new TmuxController(undefined, namespace, null, null, undefined, terminalGroup, null, null, "none");
  },
  sessionExists: async (name, runner, cwd) =>
    process.env.VITEST === undefined && tmuxSessionExists(name, runner, cwd),
  detachIssue: options => detachIssue({ ...options, tmuxNamespace: options.namespace,
    terminalCloser: options.terminalCloser === undefined
      ? closerFor(options, [options.issue], options.finish ? "finish" : "close") : options.terminalCloser }),
  detachAllOwnerUiSync: options => {
    const result = detachAllOwnerUiSync({ ...options, tmuxNamespace: options.namespace,
      terminalCloser: closerFor(options, options.includeManual ? [...options.issues, "manual"] : [...options.issues]) });
    if (options.root && !options.dryRun && process.env.VITEST === undefined) {
      try { viewerControl(options.root, "shutdown"); }
      catch { options.log?.("Browser daemon shutdown failed.\n"); result.terminalClose = "failed"; }
    }
    return result;
  }
};
