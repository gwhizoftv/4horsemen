import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";
import { agentOwnerUiDefaults, type EffectOptions } from "./setupWorkspace.js";
import type { CoordinatorConfig } from "./state.js";
import { resolveTerminalProfile } from "./tmux.js";

export type TerminalProfileImport =
  | { status: "installed"; warning?: string }
  | { status: "exists"; warning?: string }
  | { status: "skipped"; reason: string };

export type TerminalProfileHost = {
  /** Installed names, or null when unreadable. Never launches Terminal. */
  installed(): ReadonlySet<string> | null;
  importProfile(name: string, file: string): TerminalProfileImport;
};

const READ_TIMEOUT_MS = 5_000;
const IMPORT_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const INITIAL_SETTINGS_DIR = "/System/Applications/Utilities/Terminal.app/Contents/Resources/Initial Settings";

/** Stock macOS Terminal.app profiles shipped in Terminal's Initial Settings resources. */
const BUILTIN_STOCK_PROFILES = [
  "Basic",
  "Clear Dark",
  "Clear Light",
  "Grass",
  "Homebrew",
  "Man Page",
  "Novel",
  "Ocean",
  "Pro",
  "Red Sands",
  "Silver Aerogel",
  "Solid Colors"
] as const;

/**
 * Pure AppleScript handler that selects the single new one-tab window opened by
 * importing `targetName`. Exported so tests can execute the exact handler
 * through `osascript` on plain records without addressing Terminal.app.
 */
export const CHOOSE_IMPORT_WINDOW_HANDLER = [
  "on chooseImportWindow(beforeIds, afterWindows, targetName)",
  "  set matchIds to {}",
  "  considering case",
  "    repeat with winRec in afterWindows",
  "      set wid to winId of winRec",
  "      if beforeIds does not contain wid then",
  "        set profiles to tabProfiles of winRec",
  "        if (count of profiles) is 1 and (item 1 of profiles) is targetName then",
  "          set end of matchIds to wid",
  "        end if",
  "      end if",
  "    end repeat",
  "  end considering",
  "  if (count of matchIds) is 1 then",
  "    return item 1 of matchIds",
  "  end if",
  "  return missing value",
  "end chooseImportWindow"
].join("\n");

/**
 * Fixed AppleScript passed on stdin to `osascript`; profile name and file path
 * arrive only as `argv` items, never interpolated into script text.
 */
export const IMPORT_PROFILE_APPLESCRIPT = [
  CHOOSE_IMPORT_WINDOW_HANDLER,
  "",
  "on profileExists(targetName)",
  "  tell application \"Terminal\"",
  "    considering case",
  "      repeat with s in settings sets",
  "        if (name of s as text) is targetName then return true",
  "      end repeat",
  "    end considering",
  "  end tell",
  "  return false",
  "end profileExists",
  "",
  "on run argv",
  "  set targetName to item 1 of argv",
  "  set profilePath to item 2 of argv",
  "  if my profileExists(targetName) then return \"exists\"",
  "  tell application \"Terminal\"",
  "    set beforeIds to {}",
  "    repeat with w in windows",
  "      try",
  "        set end of beforeIds to (id of w)",
  "      end try",
  "    end repeat",
  "    set origDefault to name of default settings as text",
  "    set origStartup to name of startup settings as text",
  "    open POSIX file profilePath",
  "    set imported to false",
  "    set chosenId to missing value",
  "    repeat 25 times",
  "      if my profileExists(targetName) then",
  "        set imported to true",
  "        set afterWindows to {}",
  "        repeat with w in windows",
  "          try",
  "            set wid to id of w",
  "            set tabProfiles to {}",
  "            repeat with tb in tabs of w",
  "              try",
  "                set end of tabProfiles to (name of current settings of tb as text)",
  "              end try",
  "            end repeat",
  "            set end of afterWindows to {winId:wid, tabProfiles:tabProfiles}",
  "          end try",
  "        end repeat",
  "        set chosenId to my chooseImportWindow(beforeIds, afterWindows, targetName)",
  "        if chosenId is not missing value then exit repeat",
  "      end if",
  "      delay 0.2",
  "    end repeat",
  "    if not imported then",
  "      if my profileExists(targetName) then set imported to true",
  "    end if",
  "    if not imported then return \"not-verified\"",
  "    set closeNote to \"\"",
  "    if chosenId is not missing value then",
  "      try",
  "        close (first window whose id is chosenId) saving no",
  "      on error",
  "        set closeNote to \"close-failed\"",
  "      end try",
  "    else",
  "      set closeNote to \"window-ambiguous\"",
  "    end if",
  "    set curDefault to name of default settings as text",
  "    set curStartup to name of startup settings as text",
  "    considering case",
  "      if curDefault is not origDefault or curStartup is not origStartup then",
  "        return \"defaults-changed\"",
  "      end if",
  "    end considering",
  "    if closeNote is \"\" then return \"installed\"",
  "    return \"installed:\" & closeNote",
  "  end tell",
  "end run"
].join("\n");

export const stockTerminalProfiles = (initialSettingsDir = INITIAL_SETTINGS_DIR): ReadonlySet<string> => {
  const names = new Set<string>(BUILTIN_STOCK_PROFILES);
  if (existsSync(initialSettingsDir)) {
    try {
      for (const entry of readdirSync(initialSettingsDir)) {
        if (entry.endsWith(".terminal")) names.add(entry.slice(0, -".terminal".length));
      }
    } catch {
      // Fall back to the known built-in names if Initial Settings cannot be listed.
    }
  }
  return names;
};

/** Bundled template map indexed strictly from directory entries, never from config strings. */
export const bundledTerminalProfileFiles = (installRoot: string): ReadonlyMap<string, string> => {
  const dir = join(installRoot, "templates", "terminal-profiles");
  const files = new Map<string, string>();
  if (!existsSync(dir)) return files;
  for (const entry of readdirSync(dir)) {
    if (!entry.endsWith(".terminal")) continue;
    const name = entry.slice(0, -".terminal".length);
    if (name !== "") files.set(name, join(dir, entry));
  }
  return files;
};

const escapeXml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");

const isInvalidProfileName = (name: string): boolean => {
  if (name.trim() === "") return true;
  for (let index = 0; index < name.length; index += 1) {
    const code = name.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};

const renderCustomProfileXml = (templateXml: string, profileName: string): string => {
  const pattern = /(<key>name<\/key>\s*<string>)[^<]*(<\/string>)/g;
  const matches = [...templateXml.matchAll(pattern)];
  if (matches.length !== 1) {
    throw new Error("Bundled terminal profile template does not contain a single <key>name</key> entry.");
  }
  const escaped = escapeXml(profileName);
  return templateXml.replace(pattern, (_whole, prefix: string, suffix: string) => `${prefix}${escaped}${suffix}`);
};

const parseRawProfileNames = (stdout: string): Set<string> => {
  const names = new Set<string>();
  for (const rawLine of stdout.split("\n")) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line !== "") names.add(line);
  }
  return names;
};

const isAbsentWindowSettingsError = (exportedXml: string, stderr: string): boolean =>
  /No value at that key path/i.test(stderr) && /<plist\b/.test(exportedXml) && !exportedXml.includes("<key>Window Settings</key>");

export const createDarwinTerminalProfileHost = (options: {
  env?: NodeJS.ProcessEnv;
} = {}): TerminalProfileHost => {
  const env = options.env ?? process.env;
  return {
    installed(): ReadonlySet<string> | null {
      const exported = spawnSync("defaults", ["export", "com.apple.Terminal", "-"], {
        encoding: "utf8",
        env,
        timeout: READ_TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT_BYTES
      });
      if (exported.error !== undefined || exported.status !== 0) return null;
      const extracted = spawnSync("plutil", ["-extract", "Window Settings", "raw", "-o", "-", "-"], {
        input: exported.stdout,
        encoding: "utf8",
        env,
        timeout: READ_TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT_BYTES
      });
      if (extracted.error !== undefined) return null;
      if (extracted.status === 0) return parseRawProfileNames(extracted.stdout);
      if (isAbsentWindowSettingsError(exported.stdout, extracted.stderr)) return new Set<string>();
      return null;
    },
    importProfile(name: string, file: string): TerminalProfileImport {
      const running = spawnSync("pgrep", ["-x", "Terminal"], {
        encoding: "utf8",
        env,
        timeout: READ_TIMEOUT_MS
      });
      if (running.error !== undefined || running.status !== 0) {
        return {
          status: "skipped",
          reason: "Terminal.app is not running; open Terminal.app and re-run this command to import missing profiles."
        };
      }
      const run = spawnSync("osascript", ["-", name, file], {
        input: IMPORT_PROFILE_APPLESCRIPT,
        encoding: "utf8",
        env,
        timeout: IMPORT_TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT_BYTES
      });
      if (run.error !== undefined) {
        const detail = run.error.message || String(run.error);
        return {
          status: "skipped",
          reason: `osascript failed (${detail}); grant Automation permission for Terminal and re-run coord install.`
        };
      }
      if (run.status !== 0) {
        const stderr = (run.stderr ?? "").trim();
        return {
          status: "skipped",
          reason: `osascript exited ${run.status}${stderr === "" ? "" : ` (${stderr})`}; grant Automation permission for Terminal and re-run coord install.`
        };
      }
      const reply = (run.stdout ?? "").trim();
      switch (reply) {
        case "exists":
          return { status: "exists" };
        case "installed":
          return { status: "installed" };
        case "installed:close-failed":
          return {
            status: "installed",
            warning: "imported profile, but could not close the temporary Terminal window; close it manually."
          };
        case "installed:window-ambiguous":
          return {
            status: "installed",
            warning: "imported profile, but could not uniquely identify the temporary Terminal window; left open."
          };
        case "not-verified":
          return {
            status: "skipped",
            reason: `Terminal did not report profile '${name}' within the verification timeout; re-run coord install or import the profile in Terminal.`
          };
        case "defaults-changed":
          return {
            status: "installed",
            warning: "Terminal's default or startup profile changed unexpectedly during import; check Terminal Settings > Profiles."
          };
        default:
          return {
            status: "skipped",
            reason: `unexpected Terminal import reply '${reply || "<empty>"}'; re-run coord install or import the profile in Terminal.`
          };
      }
    }
  };
};

export const defaultTerminalProfileHost = (
  env: NodeJS.ProcessEnv = process.env,
  osPlatform: NodeJS.Platform = platform()
): TerminalProfileHost | null => {
  if (osPlatform !== "darwin" || env.VITEST !== undefined) return null;
  return createDarwinTerminalProfileHost({ env });
};

type ConfiguredProfileTarget = { name: string; agentId: string };

const configuredProfileTargets = (config: CoordinatorConfig): ConfiguredProfileTarget[] => {
  const targets: ConfiguredProfileTarget[] = [];
  const seen = new Set<string>();
  for (const agent of config.agents) {
    const name = resolveTerminalProfile(agent);
    if (seen.has(name)) continue;
    seen.add(name);
    targets.push({ name, agentId: agent.id });
  }
  return targets;
};

export const missingTerminalProfiles = (
  host: TerminalProfileHost,
  config: CoordinatorConfig
): string[] | null => {
  const installed = host.installed();
  if (installed === null) return null;
  const stock = stockTerminalProfiles();
  return configuredProfileTargets(config)
    .map((target) => target.name)
    .filter((name) => !installed.has(name) && !stock.has(name));
};

/** Describe missing configured profiles for `coord doctor`'s non-fatal warnings channel. */
export const formatMissingTerminalProfilesWarning = (
  missing: readonly string[],
  config: CoordinatorConfig,
  configPath: string,
  installRoot?: string
): string => {
  const bundled = installRoot === undefined ? new Map<string, string>() : bundledTerminalProfileFiles(installRoot);
  const byName = new Map(configuredProfileTargets(config).map((target) => [target.name, target.agentId]));
  const repairable: string[] = [];
  const manual: string[] = [];
  for (const name of missing) {
    const agentId = byName.get(name);
    const defaultName = agentId === undefined ? null : agentOwnerUiDefaults(agentId).terminalProfile;
    const hasTemplate = !isInvalidProfileName(name) && (bundled.has(name) || (defaultName !== null && bundled.has(defaultName)));
    (hasTemplate ? repairable : manual).push(name);
  }
  const parts: string[] = [];
  if (repairable.length > 0) {
    parts.push(`re-run coord install to import ${repairable.join(", ")}`);
  }
  if (manual.length > 0) {
    parts.push(`create ${manual.join(", ")} in Terminal or change terminalProfile in ${configPath}`);
  }
  return `macOS Terminal profile(s) missing from saved preferences: ${missing.join(", ")} (${parts.join("; ")}; saved preferences can briefly lag behind a profile just imported into a running Terminal).`;
};

export const syncTerminalProfiles = (input: {
  host: TerminalProfileHost | null;
  config: CoordinatorConfig;
  installRoot: string;
  options: EffectOptions;
}): void => {
  if (input.host === null) return;
  const targets = configuredProfileTargets(input.config);
  if (targets.length === 0) return;

  const installed = input.host.installed();
  if (installed === null) {
    input.options.log(
      "Warning: could not read macOS Terminal profiles; skipping automatic profile import. Open Terminal and re-run coord install.\n"
    );
    return;
  }

  const stock = stockTerminalProfiles();
  const bundled = bundledTerminalProfileFiles(input.installRoot);

  input.options.log("Configuring macOS Terminal profiles...\n");
  let allReady = true;
  for (const { name, agentId } of targets) {
    if (installed.has(name) || stock.has(name)) {
      input.options.log(`  ✓ ${name} — Already installed\n`);
      continue;
    }
    if (isInvalidProfileName(name)) {
      allReady = false;
      input.options.log(
        `  ! ${name} — Warning: invalid Terminal profile name; create a valid profile in Terminal or update terminalProfile in config.json.\n`
      );
      continue;
    }
    const directFile = bundled.get(name);
    const seatDefault = agentOwnerUiDefaults(agentId).terminalProfile;
    const seatTemplate = bundled.get(seatDefault);
    if (directFile === undefined && seatTemplate === undefined) {
      allReady = false;
      input.options.log(
        `  ! ${name} — Warning: no bundled template; create this profile in Terminal or change terminalProfile in config.json.\n`
      );
      continue;
    }

    if (input.options.dryRun) {
      input.options.changes.push(`import macOS Terminal profile ${name}`);
      input.options.log(`  • ${name} — Would install\n`);
      continue;
    }

    let tempDir: string | null = null;
    try {
      let importPath: string;
      if (directFile !== undefined) {
        importPath = directFile;
      } else {
        const rendered = renderCustomProfileXml(readFileSync(seatTemplate!, "utf8"), name);
        tempDir = mkdtempSync(join(tmpdir(), "coord-terminal-profile-"));
        importPath = join(tempDir, "profile.terminal");
        writeFileSync(importPath, rendered, { encoding: "utf8", mode: 0o600 });
      }
      const outcome = input.host.importProfile(name, importPath);
      if (outcome.status === "installed") {
        input.options.changes.push(`import macOS Terminal profile ${name}`);
        input.options.log(`  ✓ ${name} — Installed\n`);
        if (outcome.warning !== undefined) {
          input.options.log(`    Warning: ${outcome.warning}\n`);
        }
      } else if (outcome.status === "exists") {
        input.options.log(`  ✓ ${name} — Already installed\n`);
        if (outcome.warning !== undefined) {
          input.options.log(`    Warning: ${outcome.warning}\n`);
        }
      } else {
        allReady = false;
        input.options.log(`  ! ${name} — Warning: ${outcome.reason}\n`);
        break;
      }
    } catch (error) {
      allReady = false;
      input.options.log(
        `  ! ${name} — Warning: could not import profile (${error instanceof Error ? error.message : String(error)}); open the bundled .terminal file manually or re-run coord install.\n`
      );
      break;
    } finally {
      if (tempDir !== null) rmSync(tempDir, { recursive: true, force: true });
    }
  }
  if (allReady) input.options.log("Terminal profiles ready.\n");
};
