import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, platform } from "node:os";
import { join } from "node:path";
import { resolveTerminalProfile } from "./tmux.js";
import type { CoordinatorConfig } from "./state.js";
import type { EffectOptions } from "./setupWorkspace.js";

export type TerminalProfileImport =
  | { status: "installed" | "exists"; warning?: string }
  | { status: "skipped"; reason: string };

export type TerminalProfileHost = {
  /** Installed names, or null when unreadable. Never launches Terminal. */
  installed(): ReadonlySet<string> | null;
  importProfile(name: string, file: string): TerminalProfileImport;
};

const READ_TIMEOUT_MS = 5_000;
const IMPORT_TIMEOUT_MS = 30_000;
const STOCK_SETTINGS_DIR =
  "/System/Applications/Utilities/Terminal.app/Contents/Resources/Initial Settings";

const run = (
  command: string,
  args: readonly string[],
  timeout: number,
  input?: string
): { status: number | null; stdout: string; stderr: string; timedOut: boolean } => {
  const result = spawnSync(command, [...args], {
    encoding: "utf8",
    timeout,
    input,
    maxBuffer: 16 * 1024 * 1024
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    timedOut: result.error !== undefined && "code" in result.error && result.error.code === "ETIMEDOUT"
  };
};

const xmlEscape = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const hasControlCharacter = (value: string): boolean =>
  [...value].some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127;
  });

export const terminalProfileDirectory = (installRoot: string): string =>
  join(installRoot, "templates", "terminal-profiles");

export const bundledTerminalProfileFiles = (installRoot: string): string[] => {
  try {
    return readdirSync(terminalProfileDirectory(installRoot)).filter((name) => name.endsWith(".terminal"));
  } catch {
    return [];
  }
};

const bundledFileForName = (installRoot: string, name: string): string | null => {
  const match = bundledTerminalProfileFiles(installRoot).find((file) => file === `${name}.terminal`);
  return match === undefined ? null : join(terminalProfileDirectory(installRoot), match);
};

const stockTerminalProfileNames = (): Set<string> => {
  try {
    return new Set(
      readdirSync(STOCK_SETTINGS_DIR)
        .filter((name) => name.endsWith(".terminal"))
        .map((name) => name.slice(0, -".terminal".length))
    );
  } catch {
    return new Set();
  }
};

const parseProfileNames = (raw: string): string[] => {
  const trimmed = raw.trim();
  if (trimmed.startsWith("<?xml") || trimmed.startsWith("<plist") || trimmed.startsWith("<")) {
    return [...trimmed.matchAll(/<key>([^<]*)<\/key>/g)].map((match) =>
      (match[1] ?? "")
        .replace(/&quot;/g, '"')
        .replace(/&gt;/g, ">")
        .replace(/&lt;/g, "<")
        .replace(/&amp;/g, "&")
    );
  }
  return trimmed === "" ? [] : trimmed.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
};

const readInstalledProfileNames = (): ReadonlySet<string> | null => {
  const exported = run("defaults", ["export", "com.apple.Terminal", "-"], READ_TIMEOUT_MS);
  if (exported.timedOut || exported.status !== 0) return null;
  const extracted = run(
    "plutil",
    ["-extract", "Window Settings", "raw", "-o", "-", "-"],
    READ_TIMEOUT_MS,
    exported.stdout
  );
  const names = new Set(stockTerminalProfileNames());
  if (extracted.timedOut) return null;
  if (extracted.status !== 0) {
    const missing = /Could not extract|No value at that key path|Key path not found/i.test(
      `${extracted.stderr}\n${extracted.stdout}`
    );
    return missing ? names : null;
  }
  for (const name of parseProfileNames(extracted.stdout)) names.add(name);
  return names;
};

const terminalIsRunning = (): boolean => {
  const result = run("pgrep", ["-x", "Terminal"], READ_TIMEOUT_MS);
  return result.status === 0;
};

/** Window-choice rule used after an import. Tests run this on plain records. */
export const terminalProfileWindowChoiceScript = `on chooseImportWindow(beforeIds, windowList, profileName)
  set matches to {}
  repeat with candidate in windowList
    set candidateId to id of candidate
    set isNew to beforeIds does not contain candidateId
    if isNew and tabCount of candidate is 1 and profile of candidate is profileName then
      set end of matches to candidateId
    end if
  end repeat
  if (count of matches) is 1 then return item 1 of matches as text
  return ""
end chooseImportWindow
`;

const importAppleScript = `on run argv
  set profileName to item 1 of argv
  set profileFile to item 2 of argv
  tell application "Terminal"
    try
      if exists settings set profileName then return "exists"
    end try
    set beforeIds to id of every window
    set defaultName to name of default settings
    set startupName to name of startup settings
    open POSIX file profileFile
    set waited to 0
    repeat while waited < 5
      delay 0.2
      set waited to waited + 0.2
      try
        if exists settings set profileName then exit repeat
      end try
    end repeat
    set matches to {}
    set currentIds to id of every window
    repeat with windowId in currentIds
      set isNew to beforeIds does not contain windowId
      if isNew then
        try
          set candidate to window id windowId
          if (count of tabs of candidate) is 1 then
            set tabProfile to name of current settings of tab 1 of candidate
            if tabProfile is profileName then set end of matches to windowId
          end if
        end try
      end if
    end repeat
    if (count of matches) is 1 then
      try
        close window id (item 1 of matches) saving no
      end try
    end if
    try
      if not (exists settings set profileName) then return "missing"
    on error
      return "missing"
    end try
    if name of default settings is not defaultName then return "changed-default"
    if name of startup settings is not startupName then return "changed-startup"
    if (count of matches) is 0 then return "installed-open"
    if (count of matches) > 1 then return "installed-ambiguous"
    return "installed"
  end tell
end run
`;

const importThroughTerminal = (name: string, file: string): TerminalProfileImport => {
  if (!terminalIsRunning()) {
    return { status: "skipped", reason: "Terminal is not running. Open Terminal and re-run the command." };
  }
  const result = run("osascript", ["-e", importAppleScript, "--", name, file], IMPORT_TIMEOUT_MS);
  if (result.timedOut) {
    return {
      status: "skipped",
      reason: "Terminal import timed out. Grant Automation access if macOS asked, then re-run the command."
    };
  }
  if (result.status !== 0) {
    const denied = /not allowed|(-1743)|10004|not authorized/i.test(`${result.stderr}\n${result.stdout}`);
    return {
      status: "skipped",
      reason: denied
        ? "macOS denied Terminal access. Grant Automation permission for coord, then re-run the command."
        : "Terminal import failed. Open Terminal and import the profile manually, then re-run the command."
    };
  }
  const reply = result.stdout.trim();
  if (reply === "exists") return { status: "exists" };
  if (reply === "installed") return { status: "installed" };
  if (reply === "installed-open") {
    return { status: "installed", warning: `Imported ${name}, but the import window could not be identified and was left open.` };
  }
  if (reply === "installed-ambiguous") {
    return { status: "installed", warning: `Imported ${name}, but more than one new matching window appeared, so none were closed.` };
  }
  return { status: "skipped", reason: `Terminal returned an unexpected import result for ${name}.` };
};

export const createDarwinTerminalProfileHost = (): TerminalProfileHost => ({
  installed: readInstalledProfileNames,
  importProfile: importThroughTerminal
});

export const defaultTerminalProfileHost = (): TerminalProfileHost | null =>
  process.env.VITEST === undefined && platform() === "darwin" ? createDarwinTerminalProfileHost() : null;

const configuredProfileNames = (config: CoordinatorConfig): string[] => {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const agent of config.agents) {
    const name = resolveTerminalProfile(agent);
    if (seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
};

export const missingTerminalProfiles = (
  host: TerminalProfileHost,
  config: CoordinatorConfig
): string[] | null => {
  const installed = host.installed();
  if (installed === null) return null;
  return configuredProfileNames(config).filter((name) => !installed.has(name));
};

const customProfileFile = (source: string, name: string): { directory: string; file: string } => {
  const directory = mkdtempSync(join(tmpdir(), "coord-terminal-profile-"));
  const file = join(directory, "profile.terminal");
  const xml = readFileSync(source, "utf8").replace(
    /<key>name<\/key>\s*<string>[^<]*<\/string>/,
    `<key>name</key>\n\t<string>${xmlEscape(name)}</string>`
  );
  writeFileSync(file, xml);
  return { directory, file };
};

const resolveHost = (host: TerminalProfileHost | null | undefined): TerminalProfileHost | null =>
  host === undefined ? defaultTerminalProfileHost() : host;

export const syncTerminalProfiles = (input: {
  host?: TerminalProfileHost | null;
  config: CoordinatorConfig;
  installRoot: string;
  options: EffectOptions;
  enabled?: boolean;
}): void => {
  if (input.enabled === false) return;
  const host = resolveHost(input.host);
  if (host === null) return;

  const listed = host.installed();
  input.options.log("Terminal profiles\n");
  if (listed === null) {
    input.options.log("  Warning: could not read installed Terminal profiles. Re-run coord install after Terminal is available.\n");
    return;
  }
  const installed = new Set(listed);

  const names = configuredProfileNames(input.config);
  let stop = false;
  for (const name of names) {
    if (stop) break;
    if (installed.has(name)) {
      input.options.log(`  ${name}: Already installed\n`);
      continue;
    }
    if (name.trim() === "" || hasControlCharacter(name)) {
      input.options.log("  Warning: Terminal profile name is blank or contains control characters. Create the profile in Terminal or change the config.\n");
      continue;
    }

    const bundled = bundledFileForName(input.installRoot, name);
    const ownerAgent = input.config.agents.find((agent) => resolveTerminalProfile(agent) === name);
    const source = bundled ?? (ownerAgent === undefined
      ? null
      : bundledFileForName(input.installRoot, resolveTerminalProfile({ ...ownerAgent, terminalProfile: undefined })));
    if (source === null) {
      input.options.log(`  Warning: no bundled Terminal profile for ${name}. Create it in Terminal or change the config.\n`);
      continue;
    }

    if (input.options.dryRun) {
      input.options.log(`  ${name}: Would install\n`);
      input.options.changes.push(`install Terminal profile ${name}`);
      continue;
    }

    let temporary: { directory: string; file: string } | null = null;
    try {
      const file = bundled ?? (temporary = customProfileFile(source, name)).file;
      const result = host.importProfile(name, file);
      if (result.status === "exists") {
        input.options.log(`  ${name}: Already installed\n`);
        continue;
      }
      if (result.status === "installed") {
        input.options.log(`  ${name}: Installed\n`);
        if (result.warning !== undefined) input.options.log(`  Warning: ${result.warning}\n`);
        input.options.changes.push(`install Terminal profile ${name}`);
        installed.add(name);
        continue;
      }
      if (result.status === "skipped") {
        input.options.log(`  Warning: ${result.reason}\n`);
        stop = true;
      }
    } finally {
      if (temporary !== null) rmSync(temporary.directory, { recursive: true, force: true });
    }
  }
};

export const terminalProfileDoctorWarning = (missing: readonly string[]): string =>
  `Missing Terminal profiles: ${missing.join(", ")}. Open Terminal and re-run coord install. If a profile was just imported, Terminal may not have saved it yet.`;
