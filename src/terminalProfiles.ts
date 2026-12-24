import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";
import { agentOwnerUiDefaults, type EffectOptions } from "./setupWorkspace.js";
import type { CoordinatorConfig } from "./state.js";
import { resolveTerminalProfile } from "./tmux.js";

/**
 * macOS Terminal profiles named by the workspace config.
 *
 * A profile is only ever added when its name is absent. Existing profiles, the
 * default and startup profiles, and windows coord did not open stay untouched.
 * Profiles are cosmetic, so every failure here is a warning.
 */

export type TerminalProfileImport =
  | { status: "installed" | "exists"; warning?: string }
  /** Terminal is unavailable to coord, so trying another profile is pointless. */
  | { status: "skipped"; reason: string };

export type TerminalProfileHost = {
  /** Saved and stock profile names, or null when unreadable. Never launches Terminal. */
  installed(): ReadonlySet<string> | null;
  importProfile(name: string, file: string): TerminalProfileImport;
};

const EXTENSION = ".terminal";
const STOCK_PROFILES = "/System/Applications/Utilities/Terminal.app/Contents/Resources/Initial Settings";
const READ_TIMEOUT_MS = 5_000;
/** Leaves time to answer a macOS permission prompt. */
const IMPORT_TIMEOUT_MS = 30_000;

/**
 * Choose the window an import opened: new, one tab, using the imported profile,
 * and the only such window. Otherwise nothing, so no other shell is closed.
 */
export const IMPORT_WINDOW_HANDLER = `on importWindow(candidates, knownIds, profileName)
  set found to missing value
  considering case
    repeat with candidate in candidates
      set {windowId, tabCount, tabProfile} to contents of candidate
      if knownIds does not contain windowId and tabCount is 1 and tabProfile is profileName then
        if found is not missing value then return missing value
        set found to windowId
      end if
    end repeat
  end considering
  return found
end importWindow`;

const IMPORT_SCRIPT = `${IMPORT_WINDOW_HANDLER}

on windowSummaries()
  set summaries to {}
  tell application "Terminal"
    repeat with w in windows
      try
        set end of summaries to {id of w, count of tabs of w, name of current settings of tab 1 of w}
      end try
    end repeat
  end tell
  return summaries
end windowSummaries

on run argv
  set profileName to item 1 of argv
  set profileFile to POSIX file (item 2 of argv)
  if application "Terminal" is not running then return "not-running"
  tell application "Terminal"
    if exists settings set profileName then return "exists"
    set knownIds to id of every window
    set selected to {name of default settings, name of startup settings}
    open profileFile
  end tell
  set opened to missing value
  repeat 25 times
    delay 0.2
    tell application "Terminal" to set added to exists settings set profileName
    if added then set opened to my importWindow(my windowSummaries(), knownIds, profileName)
    if opened is not missing value then exit repeat
  end repeat
  tell application "Terminal"
    if not (exists settings set profileName) then return "missing"
    set closed to false
    if opened is not missing value then
      try
        close (first window whose id is opened)
        set closed to true
      end try
    end if
    if selected is not {name of default settings, name of startup settings} then return "selection-changed"
    if not closed then return "window-open"
  end tell
  return "installed"
end run`;

const readInstalled = (): ReadonlySet<string> | null => {
  // Preferences embed fonts and images, so allow far more than the 1 MiB default.
  const options = { encoding: "utf8", timeout: READ_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 } as const;
  const exported = spawnSync("defaults", ["export", "com.apple.Terminal", "-"], options);
  if (exported.status !== 0) return null;
  const names = spawnSync("plutil", ["-extract", "Window Settings", "raw", "-o", "-", "-"], { ...options, input: exported.stdout });
  // A Mac where Terminal has saved no profile yet has no such key.
  if (names.status !== 0 && !`${names.stdout}${names.stderr}`.includes("No value at that key path")) return null;
  const saved = names.status === 0 ? names.stdout.split("\n").filter((name) => name !== "") : [];
  return new Set([...saved, ...profileFiles(STOCK_PROFILES)]);
};

const importProfile = (name: string, file: string): TerminalProfileImport => {
  // Launching Terminal would open an unrelated startup window, and fails without a desktop session.
  const running = spawnSync("pgrep", ["-x", "Terminal"], { encoding: "utf8", timeout: READ_TIMEOUT_MS });
  const notRunning = { status: "skipped", reason: "Terminal is not running" } as const;
  if (running.status !== 0) return notRunning;
  const result = spawnSync("osascript", ["-", name, file], {
    encoding: "utf8", input: IMPORT_SCRIPT, timeout: IMPORT_TIMEOUT_MS
  });
  const reply = result.status === 0 ? result.stdout.trim() : "";
  switch (reply) {
    case "installed":
    case "exists":
      return { status: reply };
    case "window-open":
      return { status: "installed", warning: "coord could not tell which window the import opened, so it closed none" };
    case "selection-changed":
      return { status: "installed", warning: "Terminal's default or startup profile changed during the import; check Terminal > Settings" };
    case "not-running":
      return notRunning;
    case "missing":
      return { status: "skipped", reason: `Terminal did not add ${name}` };
    default:
      return { status: "skipped", reason: (result.error?.message ?? result.stderr.trim()) || "Terminal gave no usable reply" };
  }
};

/** Null off macOS and under Vitest, so tests never reach the developer's Terminal. */
export const defaultTerminalProfileHost = (): TerminalProfileHost | null =>
  process.env.VITEST === undefined && platform() === "darwin" ? darwinTerminalProfileHost : null;

export const darwinTerminalProfileHost: TerminalProfileHost = { installed: readInstalled, importProfile };

/** Profile names that have a file in `directory`. */
const profileFiles = (directory: string): string[] => existsSync(directory)
  ? readdirSync(directory).filter((file) => file.endsWith(EXTENSION)).map((file) => file.slice(0, -EXTENSION.length))
  : [];

/** Each configured name once, with the first agent that uses it. */
const configuredProfiles = (config: CoordinatorConfig): Map<string, string> => {
  const profiles = new Map<string, string>();
  for (const agent of config.agents) {
    const name = resolveTerminalProfile(agent);
    if (!profiles.has(name)) profiles.set(name, agent.id);
  }
  return profiles;
};

/** Configured names Terminal does not have, or null when its profiles cannot be read. */
export const missingTerminalProfiles = (host: TerminalProfileHost, config: CoordinatorConfig): string[] | null => {
  const installed = host.installed();
  return installed === null ? null : [...configuredProfiles(config).keys()].filter((name) => !installed.has(name));
};

const xmlText = (value: string): string => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * Import `name` from its bundled file, or from `source` renamed when the owner
 * chose another name. The name is only ever data, never part of a path.
 */
const importFrom = (host: TerminalProfileHost, name: string, source: string, path: string): TerminalProfileImport => {
  if (source === name) return host.importProfile(name, path);
  const directory = mkdtempSync(join(tmpdir(), "coord-terminal-profile-"));
  try {
    const file = join(directory, `profile${EXTENSION}`);
    const renamed = readFileSync(path, "utf8")
      .replace(/(<key>name<\/key>\s*<string>)[^<]*/, (_match, prefix: string) => `${prefix}${xmlText(name)}`);
    writeFileSync(file, renamed, { mode: 0o600 });
    return host.importProfile(name, file);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

/** Add the configured profiles Terminal lacks. Never throws and never replaces a profile. */
export const syncTerminalProfiles = (input: {
  host: TerminalProfileHost | null; config: CoordinatorConfig; installRoot: string; options: EffectOptions;
}): void => {
  const { host, config, options } = input;
  if (host === null) return;
  const report = (name: string, status: string): void => options.log(`  ${JSON.stringify(name).slice(1, -1)}: ${status}\n`);
  options.log("Configuring macOS Terminal profiles...\n");
  try {
    const missing = missingTerminalProfiles(host, config);
    if (missing === null) {
      options.log("  Warning: Terminal's profiles could not be read, so none were installed.\n");
      return;
    }
    const directory = join(input.installRoot, "templates", "terminal-profiles");
    const bundled = profileFiles(directory);
    for (const [name, agent] of configuredProfiles(config)) {
      if (!missing.includes(name)) {
        report(name, "Already installed");
        continue;
      }
      const source = [name, agentOwnerUiDefaults(agent).terminalProfile].find((candidate) => bundled.includes(candidate));
      if (source === undefined || name.trim() === "" || /\p{Cc}/u.test(name)) {
        report(name, "Warning: coord cannot create this profile. Create it in Terminal, or change terminalProfile in the workspace config.");
        continue;
      }
      if (options.dryRun) {
        options.changes.push(`install Terminal profile ${name}`);
        report(name, "Would install");
        continue;
      }
      const result = importFrom(host, name, source, join(directory, `${source}${EXTENSION}`));
      if (result.status === "skipped") {
        report(name, `Warning: not installed (${result.reason}).`);
        options.log("  Open Terminal, allow coord to control it if macOS asks, and run this command again. Agent windows work without the profiles.\n");
        return;
      }
      if (result.status === "installed") options.changes.push(`install Terminal profile ${name}`);
      report(name, `${result.status === "installed" ? "Installed" : "Already installed"}${result.warning === undefined ? "" : `. Warning: ${result.warning}.`}`);
    }
  } catch (error) {
    options.log(`  Warning: Terminal profiles were not fully installed: ${error instanceof Error ? error.message : String(error)}\n`);
  }
};
