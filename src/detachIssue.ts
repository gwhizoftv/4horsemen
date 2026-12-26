import { spawnSync } from "node:child_process";
import type { TmuxRunner, OwnerTerminalCloser, TmuxResult, SessionKey } from "./tmux.js";
import {
  agentLinkName,
  closeDarwinTerminalWindows,
  OWNER_UI_OPTION,
  OWNER_VIEWERS,
  ownerTerminalTitlesToClose,
  runTmux,
  TmuxController
} from "./tmux.js";
import { platform } from "node:os";
import { ownerUiKindSchema, type OwnerUiKind } from "./state.js";

export type DetachIssueLogger = (message: string) => void;

/** Vitest sets this; refuse live owner-UI side effects so unit tests cannot kill dogfood sessions. */
const underVitest = (): boolean => process.env.VITEST !== undefined;

const vitestNoopTmuxRunner: TmuxRunner = async (): Promise<TmuxResult> => ({
  exitCode: 0,
  stdout: "",
  stderr: ""
});

const resolveTmuxRunner = (injected: TmuxRunner | undefined): TmuxRunner | undefined => {
  if (injected !== undefined) return injected;
  // Default runner would spawn real tmux; never do that from the test suite.
  return underVitest() ? vitestNoopTmuxRunner : undefined;
};

const resolveTerminalCloser = (injected: OwnerTerminalCloser | null | undefined): OwnerTerminalCloser | null => {
  if (injected !== undefined) return injected;
  if (underVitest()) return null;
  return platform() === "darwin" ? closeDarwinTerminalWindows : null;
};

const listSessionsLive = (): string[] => {
  const listed = spawnSync("tmux", ["list-sessions", "-F", "#{session_name}"], { encoding: "utf8" });
  if ((listed.status ?? 1) !== 0) return [];
  return listed.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((name) => name !== "");
};

const killSessionLive = (name: string): void => {
  spawnSync("tmux", ["kill-session", "-t", name]);
};

/** Shows the viewer recorded on each listed session. A missing target would answer for another session, so list instead. */
const VIEWER_LISTING = ["list-sessions", "-F", `#{session_name}:#{${OWNER_UI_OPTION}}`];
const listViewersLive = (): string => spawnSync("tmux", VIEWER_LISTING, { encoding: "utf8" }).stdout ?? "";

export type DetachIssueOptions = {
  /** Numeric issue UI, or the workspace-scoped owner-driven manual UI. */
  issue: SessionKey;
  agentIds: readonly string[];
  tmuxNamespace?: string | null;
  /** Workspace fingerprint for Terminal titles (always preferred over tmuxNamespace). */
  terminalGroup?: string | null;
  dryRun?: boolean;
  log?: DetachIssueLogger;
  tmuxRunner?: TmuxRunner;
  /** Override the viewer's closer (tests). `null` skips closing. Default: platform closer. */
  terminalCloser?: OwnerTerminalCloser | null;
  /** The issue's frozen viewer or, for manual mode, the workspace's when the session recorded none. */
  viewer?: OwnerUiKind;
  /** Revokes this group's browser pages; harmless without a daemon. */
  browserCloser?: OwnerTerminalCloser | null;
};

export type DetachIssueResult = {
  /** Which viewer `terminalClose` describes; absent means Terminal. */
  viewer?: OwnerUiKind;
  killedSessions: string[];
  closedTerminalTitles: string[];
  terminalClose: "closed" | "unsupported" | "failed" | "skipped";
  terminalError?: string;
};

const safeName = (value: string): string => value.replace(/[^A-Za-z0-9_-]/g, "-");

const sessionPrefix = (key: SessionKey, namespace: string | null, terminalGroup: string | null = namespace): string => {
  if (key === "manual") {
    if (terminalGroup === null || terminalGroup === "") {
      throw new Error("Manual tmux sessions require a workspace group id.");
    }
    return `coord-manual-${safeName(terminalGroup)}`;
  }
  return `coord-${key}${namespace === null || namespace === "" ? "" : `-${safeName(namespace)}`}`;
};

/** Parse issue numbers from live tmux session names for this namespace. */
export const discoverCoordIssues = (sessionNames: readonly string[], namespace: string | null = null): number[] => {
  const issues = new Set<number>();
  for (const name of sessionNames) {
    if (namespace !== null && namespace !== "") {
      const safe = namespace.replace(/[^A-Za-z0-9_-]/g, "-");
      const matched = name.match(new RegExp(`^coord-(\\d+)-${safe}(?:-|$)`));
      if (matched?.[1] !== undefined) issues.add(Number(matched[1]));
      continue;
    }
    const matched = name.match(/^coord-(\d+)(?:-|$)/);
    if (matched?.[1] !== undefined) issues.add(Number(matched[1]));
  }
  return [...issues].sort((left, right) => left - right);
};

export const filterSessionsForIssue = (
  sessionNames: readonly string[],
  issue: SessionKey,
  namespace: string | null = null,
  terminalGroup: string | null = namespace,
  agentIds?: readonly string[]
): string[] => {
  const prefix = sessionPrefix(issue, namespace, terminalGroup);
  if (issue === "manual" && agentIds !== undefined) {
    const exact = new Set([prefix, ...agentIds.flatMap((agentId) => OWNER_VIEWERS.map((viewer) => agentLinkName(prefix, agentId, viewer)))]);
    return sessionNames.filter((name) => exact.has(name));
  }
  return sessionNames.filter((name) => name === prefix || name.startsWith(`${prefix}-`));
};

/** The choice `ensureSession` recorded on this workspace's manual session or, if that is gone, on one of its links. */
const recordedManualViewer = (listing: string, names: readonly string[]): OwnerUiKind | undefined => {
  const rows = new Map(listing.split("\n").map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1).trim()]));
  return names.map((name) => ownerUiKindSchema.safeParse(rows.get(name))).find((kind) => kind.success)?.data;
};

const closeTitles = (
  titles: readonly string[],
  closer: OwnerTerminalCloser | null,
  dryRun: boolean,
  log: DetachIssueLogger,
  viewer: OwnerUiKind = "terminal"
): Pick<DetachIssueResult, "closedTerminalTitles" | "terminalClose" | "terminalError" | "viewer"> => {
  if (titles.length === 0 || viewer === "none") {
    return { closedTerminalTitles: [], terminalClose: "skipped", ...(viewer === "none" ? { viewer } : {}) };
  }
  if (viewer === "xterm") {
    if (dryRun) log(`would close browser view(s): ${titles.join(", ")}\n`);
    if (dryRun || closer === null) return { viewer, closedTerminalTitles: dryRun ? [...titles] : [], terminalClose: "skipped" };
    try {
      closer(titles);
      log(`closed browser view(s): ${titles.join(", ")}\n`);
      return { viewer, closedTerminalTitles: [...titles], terminalClose: "closed" };
    } catch (error) {
      const terminalError = error instanceof Error ? error.message : String(error);
      log(`could not close browser views (${terminalError}).\n`);
      return { viewer, closedTerminalTitles: [...titles], terminalClose: "failed", terminalError };
    }
  }
  if (dryRun) {
    log(`would close Terminal window(s): ${titles.join(", ")}\n`);
    return { closedTerminalTitles: [...titles], terminalClose: "skipped" };
  }
  if (closer === null) {
    log("Terminal window close is unavailable on this platform; tmux sessions were torn down.\n");
    return { closedTerminalTitles: [...titles], terminalClose: "unsupported" };
  }
  try {
    closer(titles);
    log(`closed Terminal window(s): ${titles.join(", ")}\n`);
    return { closedTerminalTitles: [...titles], terminalClose: "closed" };
  } catch (error) {
    const terminalError = error instanceof Error ? error.message : String(error);
    log(`could not close Terminal windows (${terminalError}).\n`);
    return { closedTerminalTitles: [...titles], terminalClose: "failed", terminalError };
  }
};

/** A one-off `--owner-ui xterm` can have opened a page for an issue that uses another viewer. */
const revokeOtherPages = (
  titles: readonly string[], closer: OwnerTerminalCloser | null | undefined, dryRun: boolean, log: DetachIssueLogger
): void => {
  if (dryRun || closer == null || titles.length === 0) return;
  try {
    closer(titles);
  } catch (error) {
    log(`could not close browser views (${error instanceof Error ? error.message : String(error)}).\n`);
  }
};

/**
 * Tear down owner UI for an issue: kill tmux sessions and close matching
 * Terminal.app windows. Leaves runtime, clones, and GitHub issue untouched.
 */
export const detachIssue = async (options: DetachIssueOptions): Promise<DetachIssueResult> => {
  const log = options.log ?? (() => undefined);
  const dryRun = options.dryRun === true;
  const titleGroup = options.terminalGroup ?? options.tmuxNamespace ?? null;
  const runner = resolveTmuxRunner(options.tmuxRunner);
  let viewer = options.viewer ?? "terminal";
  if (options.issue === "manual") {
    const listing = await (runner ?? runTmux)(VIEWER_LISTING).catch(() => null);
    const names = filterSessionsForIssue((listing?.stdout ?? "").split("\n").map((line) => line.slice(0, line.indexOf(":"))),
      "manual", options.tmuxNamespace ?? null, titleGroup, options.agentIds);
    viewer = recordedManualViewer(listing?.stdout ?? "", names) ?? viewer;
  }
  const closer = viewer === "terminal" ? resolveTerminalCloser(options.terminalCloser)
    : viewer === "none" ? null : options.terminalCloser === undefined ? options.browserCloser ?? null : options.terminalCloser;
  const tmux = new TmuxController(
    runner,
    options.tmuxNamespace ?? null,
    null,
    closer,
    undefined,
    titleGroup
  );

  // Close Terminal windows first while titles/names still match. Killing tmux
  // first leaves idle bash shells and can clear custom titles, so close fails.
  const titles = ownerTerminalTitlesToClose(options.issue, options.agentIds, titleGroup);
  const closed = closeTitles(titles, closer, dryRun, log, viewer);
  if (viewer !== "xterm") revokeOtherPages(titles, options.browserCloser, dryRun, log);

  const manualAgentIds = options.issue === "manual" ? options.agentIds : undefined;
  const names = await tmux.listIssueSessions(options.issue, manualAgentIds);
  // A one-off `--owner-ui terminal` leaves its own links while its windows are open.
  const strays = viewer === "terminal" ? [] : ownerTerminalTitlesToClose(options.issue,
    options.agentIds.filter((agentId) => names.includes(agentLinkName(tmux.sessionName(options.issue), agentId))), titleGroup);
  if (strays.length > 0) closeTitles(strays, resolveTerminalCloser(options.terminalCloser), dryRun, log);
  for (const name of names) {
    log(`${dryRun ? "would kill" : "killing"} tmux session ${name}\n`);
  }
  if (!dryRun && names.length > 0) {
    await tmux.killIssueSessions(options.issue, manualAgentIds);
  }

  return { killedSessions: names, ...closed };
};

export type DetachAllOwnerUiOptions = {
  agentIds: readonly string[];
  tmuxNamespace?: string | null;
  /** Workspace fingerprint for Terminal titles. */
  terminalGroup?: string | null;
  /** When set, only these issues; otherwise discover from live tmux sessions. */
  issues?: readonly number[];
  /** Include this workspace's exact manual session/titles, even with no issue dirs. */
  includeManual?: boolean;
  dryRun?: boolean;
  log?: DetachIssueLogger;
  terminalCloser?: OwnerTerminalCloser | null;
  /** Inject session list (tests). */
  listSessions?: () => string[];
  /** Inject session killer (tests). */
  killSession?: (name: string) => void;
  /** Inject the recorded-viewer listing (tests). */
  listViewers?: () => string;
  /** The viewer to close for one issue or manual mode; Terminal when unknown. */
  viewerOf?: (key: SessionKey) => OwnerUiKind | undefined;
  browserCloser?: OwnerTerminalCloser | null;
};

/**
 * Sync UI teardown for uninstall: kill this workspace's issue tmux sessions
 * and close matching `coord-N[-<group>]/<agent>` Terminal titles.
 * Pass `issues` from this workspace's `issue-*` dirs. Without a namespace,
 * do not discover issue numbers from the global tmux list — that killed other
 * products' `coord-N` sessions. With no matching issues, this is a no-op.
 */
export const detachAllOwnerUiSync = (options: DetachAllOwnerUiOptions): DetachIssueResult => {
  const log = options.log ?? (() => undefined);
  const dryRun = options.dryRun === true;
  const namespace = options.tmuxNamespace ?? null;
  // Under Vitest, default to an empty session list / no-op kill so uninstall
  // fixtures cannot discover and destroy the operator's live coord sessions.
  const listed = (options.listSessions ?? (underVitest() ? () => [] : listSessionsLive))();
  const killSession = options.killSession ?? (underVitest() ? () => undefined : killSessionLive);
  // Flat workspaces share un-namespaced `coord-N` session names. Never invent
  // issue numbers from the global tmux list unless a namespace scopes them.
  const issues =
    options.issues !== undefined
      ? [...options.issues]
      : namespace !== null && namespace !== ""
        ? discoverCoordIssues(listed, namespace)
        : [];

  const titleGroup = options.terminalGroup ?? namespace;
  const includeManual = options.includeManual === true && titleGroup !== null && titleGroup !== "";
  if (issues.length === 0 && !includeManual) {
    return { killedSessions: [], closedTerminalTitles: [], terminalClose: "skipped" };
  }

  const titles: Record<OwnerUiKind, Set<string>> = { terminal: new Set(), xterm: new Set(), none: new Set() };
  const manualSessions = includeManual ? filterSessionsForIssue(listed, "manual", namespace, titleGroup, options.agentIds) : [];
  for (const key of [...issues, ...(includeManual ? ["manual" as const] : [])]) {
    const recorded = key !== "manual" ? undefined
      : recordedManualViewer((options.listViewers ?? (underVitest() ? () => "" : listViewersLive))(), manualSessions);
    const viewer = recorded ?? options.viewerOf?.(key) ?? "terminal";
    for (const title of ownerTerminalTitlesToClose(key, options.agentIds, titleGroup)) titles[viewer].add(title);
  }

  const terminal = closeTitles([...titles.terminal], titles.terminal.size === 0 ? null : resolveTerminalCloser(options.terminalCloser), dryRun, log);
  const browser = closeTitles([...titles.xterm], options.browserCloser ?? null, dryRun, log, "xterm");
  revokeOtherPages([...titles.terminal, ...titles.none], options.browserCloser, dryRun, log);
  const closed = titles.xterm.size === 0 ? terminal : titles.terminal.size === 0 ? browser : {
    ...terminal, closedTerminalTitles: [...terminal.closedTerminalTitles, ...browser.closedTerminalTitles],
    ...(browser.terminalError === undefined ? {} : { terminalClose: "failed" as const, terminalError: browser.terminalError })
  };

  const killedSessions: string[] = [];
  for (const issue of issues) {
    for (const name of filterSessionsForIssue(listed, issue, namespace)) {
      log(`${dryRun ? "would kill" : "killing"} tmux session ${name}\n`);
      if (!dryRun) killSession(name);
      killedSessions.push(name);
    }
  }
  for (const name of manualSessions) {
    log(`${dryRun ? "would kill" : "killing"} tmux session ${name}\n`);
    if (!dryRun) killSession(name);
    killedSessions.push(name);
  }

  return { killedSessions, ...closed };
};
