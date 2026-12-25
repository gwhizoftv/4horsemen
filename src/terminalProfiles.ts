import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentOwnerUiDefaults, type EffectOptions } from "./setupWorkspace.js";
import type { CoordinatorConfig } from "./state.js";
import { resolveTerminalProfile } from "./tmux.js";

export type TerminalProfileImport =
  | { status: "installed" | "exists"; warning?: string }
  | { status: "skipped"; reason: string };

export type TerminalProfileHost = {
  /** A read failure is distinct from having no saved settings. */
  installed(): ReadonlySet<string> | null;
  importProfile(name: string, file: string): TerminalProfileImport;
};

// Keep polling and selection independent of Terminal so tests can supply window snapshots.
export const chooseImportWindowScript = `
on chooseImportWindow(priorIds, snapshots, wanted)
  set candidate to missing value
  considering case
    repeat with snapshot in snapshots
      set wid to windowId of snapshot
      if priorIds does not contain wid and tabCount of snapshot is 1 and profileName of snapshot is wanted then
        -- Ambiguity is final, even if one of the windows later disappears.
        if candidate is not missing value then return {missing value, true}
        set candidate to wid
      end if
    end repeat
  end considering
  return {candidate, candidate is not missing value}
end chooseImportWindow

on waitForImportWindow(priorIds, wanted, importName)
  repeat 25 times
    delay 0.2
    set {observed, snapshots} to my importSnapshot(priorIds, wanted, importName)
    set {candidate, done} to my chooseImportWindow(priorIds, snapshots, observed)
    if done then return {candidate, observed}
  end repeat
  return {missing value, importName}
end waitForImportWindow`;

// Terminal names a new settings set after the file, even when the plist names it differently.
const temporaryName = "Coord Temporary Import";
const importScript = `${chooseImportWindowScript}

on importSnapshot(priorIds, wanted, importName)
  tell application "Terminal"
    considering case
      set savedNames to name of every settings set
      if savedNames contains wanted then set importName to wanted
      if savedNames does not contain importName then return {importName, {}}
      set snapshots to {}
      -- Resolve the list first so the loop holds numbers, not Terminal object specifiers.
      set liveIds to id of every window
      repeat with wid in liveIds
        if (contents of wid) is not missing value and priorIds does not contain (contents of wid) then
          try
            set w to window id (contents of wid)
            set n to count tabs of w
            if n > 0 then set end of snapshots to {windowId:(contents of wid), tabCount:n, profileName:(name of current settings of tab 1 of w)}
          on error
            -- A window may have disappeared. Never choose from a partial snapshot.
            return {importName, {}}
          end try
        end if
      end repeat
      return {importName, snapshots}
    end considering
  end tell
end importSnapshot

on run argv
  set wanted to item 1 of argv
  set profileFile to POSIX file (item 2 of argv) as alias
  set importName to wanted
  if (item 2 of argv) ends with "/${temporaryName}.terminal" then set importName to "${temporaryName}"
  if application "Terminal" is not running then return "closed"
  tell application "Terminal"
    considering case
      set savedNames to name of every settings set
      if savedNames contains wanted then return "exists"
      if exists settings set importName then return "conflict"
      set priorIds to id of every window
      set oldDefault to name of default settings
      set oldStartup to name of startup settings
      open profileFile
      set {candidate, importName} to my waitForImportWindow(priorIds, wanted, importName)
      set closedWindow to false
      if candidate is not missing value then
        try
          set w to window id candidate
          if (count tabs of w) is 1 and name of current settings of tab 1 of w is importName then
            -- The tab has a private copy. Rename only the new, uniquely identified saved set.
            if importName is not wanted then
              if exists settings set wanted then return "conflict"
              if (count (settings sets whose name is importName)) is not 1 then return "conflict"
              set name of settings set importName to wanted
            end if
            close w saving no
            set closedWindow to true
          end if
        end try
      end if
      set savedNames to name of every settings set
      if savedNames does not contain wanted then return "unconfirmed"
      if name of default settings is not oldDefault or name of startup settings is not oldStartup then return "changed"
      if not closedWindow then return "check-window"
      return "installed"
    end considering
  end tell
end run`;

const stockDirectory = "/System/Applications/Utilities/Terminal.app/Contents/Resources/Initial Settings";

const profileFiles = (directory: string): Map<string, string> => {
  const profiles = new Map<string, string>();
  for (const file of readdirSync(directory, { withFileTypes: true })) {
    if (file.isFile() && file.name.endsWith(".terminal")) {
      profiles.set(file.name.slice(0, -".terminal".length), join(directory, file.name));
    }
  }
  return profiles;
};

const closed = "Open Terminal and rerun coord install or coord onboard.";
export const darwinTerminalProfileHost: TerminalProfileHost = {
  installed() {
    // Font and image archives can push a valid defaults export past Node's 1 MiB limit.
    const read = { encoding: "utf8", timeout: 5_000, maxBuffer: 64 * 1024 * 1024 } as const;
    const prefs = spawnSync("defaults", ["export", "com.apple.Terminal", "-"], read);
    if (prefs.error || prefs.status !== 0) return null;
    const names = spawnSync("plutil", ["-extract", "Window Settings", "raw", "-expect", "dictionary", "-o", "-", "-"],
      { ...read, input: prefs.stdout });
    if (names.error || (names.status !== 0 && !names.stderr?.includes("No value at that key path"))) return null;
    const result = new Set(names.status === 0 ? names.stdout.split(/\r?\n/).filter(Boolean) : []);
    if (process.platform === "darwin") {
      try {
        for (const name of profileFiles(stockDirectory).keys()) result.add(name);
      } catch {
        return null;
      }
    }
    return result;
  },
  importProfile(name, file) {
    const user = process.getuid?.();
    const running = spawnSync("pgrep", [...(user === undefined ? [] : ["-a", "-u", String(user)]), "-x", "Terminal"],
      { timeout: 5_000 });
    if (running.status !== 0) return { status: "skipped", reason: closed };
    const result = spawnSync("osascript", ["-", name, file], { input: importScript, encoding: "utf8", timeout: 30_000 });
    switch (result.status === 0 && result.stdout.trim()) {
      case "exists": return { status: "exists" };
      case "installed": return { status: "installed" };
      case "check-window": return { status: "installed", warning: "Check Terminal for an import window and close it manually." };
      case "closed": return { status: "skipped", reason: closed };
      case "conflict": return { status: "skipped", reason: `Check "${temporaryName}" in Terminal and create the requested profile manually.` };
      case "changed": return { status: "installed", warning: "Check the default and startup profiles in Terminal settings." };
      default: return { status: "skipped", reason: "Import unconfirmed. Check Automation permission for Terminal and rerun setup, or import manually." };
    }
  }
};

export const defaultTerminalProfileHost = (): TerminalProfileHost | null =>
  process.platform === "darwin" && process.env.VITEST === undefined ? darwinTerminalProfileHost : null;

const readInstalled = (host: TerminalProfileHost): ReadonlySet<string> | null => {
  try {
    return host.installed();
  } catch {
    return null;
  }
};

const configuredProfiles = (config: CoordinatorConfig): Map<string, string> => {
  const profiles = new Map<string, string>();
  for (const agent of config.agents) {
    const name = resolveTerminalProfile(agent);
    if (!profiles.has(name)) profiles.set(name, agentOwnerUiDefaults(agent.id).terminalProfile);
  }
  return profiles;
};

export const missingTerminalProfiles = (host: TerminalProfileHost, config: CoordinatorConfig): string[] | null => {
  const installed = readInstalled(host);
  return installed && [...configuredProfiles(config).keys()].filter((name) => !installed.has(name));
};

const importCustomProfile = (host: TerminalProfileHost, name: string, template: string): TerminalProfileImport => {
  const escaped = name.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&apos;");
  const xml = readFileSync(template, "utf8");
  const key = /(<key>name<\/key>\s*<string>)[^<]*<\/string>/;
  if (!key.test(xml)) throw new Error("Missing Terminal profile name");
  const directory = mkdtempSync(join(tmpdir(), "coord-terminal-"));
  try {
    const file = join(directory, `${temporaryName}.terminal`);
    writeFileSync(file, xml.replace(key, (_, prefix) => `${prefix}${escaped}</string>`));
    return host.importProfile(name, file);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

export const syncTerminalProfiles = (input: {
  host: TerminalProfileHost; config: CoordinatorConfig; installRoot: string; options: EffectOptions;
}): void => {
  const { host, config, installRoot, options } = input;
  const warn = (message: string) => options.log(`  Warning: ${message}\n`);
  options.log("\nTerminal profiles\n");
  const installed = readInstalled(host);
  if (!installed) {
    warn("Could not read Terminal profiles. Check Terminal settings and rerun setup.");
    return;
  }
  try {
    const bundled = profileFiles(join(installRoot, "templates", "terminal-profiles"));
    for (const [name, fallback] of configuredProfiles(config)) {
      const label = JSON.stringify(name);
      const exact = bundled.get(name);
      const template = exact ?? bundled.get(fallback);
      if (!name.trim() || /\p{Cc}/u.test(name)) {
        warn(`Invalid Terminal profile ${label}. Change terminalProfile in the workspace config.`);
        continue;
      }
      if (installed.has(name)) {
        options.log(`  Already installed ${label}\n`);
        continue;
      }
      if (!template) {
        warn(`Create ${label} in Terminal or change terminalProfile in the workspace config.`);
        continue;
      }
      if (options.dryRun) {
        options.log(`  Would install ${label}\n`);
      } else {
        const result = exact ? host.importProfile(name, exact) : importCustomProfile(host, name, template);
        if (result.status === "skipped") {
          warn(`${label}: ${result.reason}`);
          return;
        }
        options.log(`  ${result.status === "exists" ? "Already installed" : "Installed"} ${label}\n`);
        if (result.warning) warn(`${label}: ${result.warning}`);
        if (result.status === "exists") continue;
      }
      options.changes.push(`install Terminal profile ${label}`);
    }
  } catch {
    warn("Could not provision Terminal profiles. Check the bundled files and import missing profiles manually.");
  }
};
