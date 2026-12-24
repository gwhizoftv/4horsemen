import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveTerminalProfile } from "./tmux.js";
import { agentOwnerUiDefaults, type EffectOptions } from "./setupWorkspace.js";
import type { CoordinatorConfig } from "./state.js";

/**
 * macOS Terminal.app profile provisioning for `coord install`/`onboard`.
 *
 * The only writer of user Terminal settings in this package. Production
 * reaches Terminal through small, fixed `defaults`/`plutil`/`pgrep`/
 * `osascript` invocations found on PATH; tests inject a `TerminalProfileHost`
 * fake instead, so no test ever touches the owner's Terminal. Profile names
 * always travel as data (command arguments or plist values), never inside
 * script text or shell commands.
 */

export type TerminalProfileImport =
  | { status: "installed" | "exists"; warning?: string }
  | { status: "skipped"; reason: string };

export type TerminalProfileHost = {
  /** Installed settings-set names, or null when they cannot be read. Never launches Terminal. */
  installed(): ReadonlySet<string> | null;
  /** Import one bundled file and close the window that importing opens. */
  importProfile(name: string, file: string): TerminalProfileImport;
};

type RunResult = { ok: boolean; stdout: string };

const run = (command: string, args: readonly string[], input?: string, timeoutMs = 5000): RunResult => {
  try {
    const result = spawnSync(command, [...args], {
      encoding: "utf8",
      input,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024
    });
    if (result.error !== undefined || result.status !== 0) return { ok: false, stdout: "" };
    return { ok: true, stdout: result.stdout ?? "" };
  } catch {
    return { ok: false, stdout: "" };
  }
};

/** Terminal.app's factory profiles; a configured name found here needs no import. */
const stockSettingsDir = (): string =>
  "/System/Applications/Utilities/Terminal.app/Contents/Resources/Initial Settings";

export const isStockTerminalProfile = (name: string): boolean =>
  !name.includes("/") && existsSync(join(stockSettingsDir(), `${name}.terminal`));

/**
 * Import window chooser, shared by the live import script and its test.
 * Candidates carry plain data so the rule stays testable without Terminal.
 */
export const chooseImportWindowHandlerSource = (): string =>
  [
    "on chooseImportWindow(beforeIds, candidates, profileName)",
    "  set matches to {}",
    "  repeat with c in candidates",
    "    set wid to windowId of c",
    "    if beforeIds does not contain wid then",
    "      set profs to tabProfiles of c",
    "      if (count of profs) is 1 and (item 1 of profs is profileName) then set end of matches to wid",
    "    end if",
    "  end repeat",
    "  if (count of matches) is 1 then return item 1 of matches",
    "  return -1",
    "end chooseImportWindow"
  ].join("\n");

const appleScriptLiteral = (value: string): string =>
  `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

export const chooseImportWindowCall = (
  beforeIds: readonly number[],
  candidates: readonly { id: number; tabs: readonly string[] }[],
  profile: string
): string => {
  const records = candidates
    .map((candidate) =>
      `{windowId:${candidate.id}, tabProfiles:{${candidate.tabs.map(appleScriptLiteral).join(", ")}}}`
    )
    .join(", ");
  return `chooseImportWindow({${beforeIds.join(", ")}}, {${records}}, ${appleScriptLiteral(profile)})`;
};

const liveImportScript = (): string =>
  [
    "on run argv",
    "  set profileName to item 1 of argv",
    "  set profilePath to item 2 of argv",
    "  tell application \"Terminal\"",
    "    if exists settings set profileName then return \"exists\"",
    "    set beforeIds to id of every window",
    "    set defaultBefore to name of default settings",
    "    set startupBefore to name of startup settings",
    "  end tell",
    "  tell current application to do shell script \"open -g -- \" & quoted form of profilePath",
    "  tell application \"Terminal\"",
    "    repeat 25 times",
    "      if exists settings set profileName then exit repeat",
    "      delay 0.2",
    "    end repeat",
    "    if not (exists settings set profileName) then return \"missing\"",
    "    set candidates to {}",
    "    repeat with w in windows",
    "      set profs to {}",
    "      try",
    "        repeat with t in tabs of w",
    "          set end of profs to name of current settings of t",
    "        end repeat",
    "      end try",
    "      set end of candidates to {windowId:id of w, tabProfiles:profs}",
    "    end repeat",
    "    set target to my chooseImportWindow(beforeIds, candidates, profileName)",
    "    set unclosed to true",
    "    if target is not -1 then",
    "      try",
    "        close (first window whose id is target)",
    "        set unclosed to false",
    "      end try",
    "    end if",
    "    if exists settings set profileName then",
    "      if (name of default settings is defaultBefore) and (name of startup settings is startupBefore) then",
    "        if unclosed then",
    "          return \"installed-unclosed\"",
    "        else",
    "          return \"installed\"",
    "        end if",
    "      else",
    "        return \"defaults-changed\"",
    "      end if",
    "    else",
    "      return \"missing\"",
    "    end if",
    "  end tell",
    "end run",
    "",
    chooseImportWindowHandlerSource()
  ].join("\n");

/**
 * Production host built on the PATH-resolved macOS utilities, so tests can
 * substitute fakes. The default host is null under VITEST and off macOS, so
 * no existing test can reach the developer's Terminal.
 */
export const pathTerminalProfileHost = (): TerminalProfileHost => ({
  installed: (): ReadonlySet<string> | null => {
    const exported = run("defaults", ["export", "com.apple.Terminal", "-"]);
    if (!exported.ok) return null;
    const names = run("plutil", ["-extract", "Window Settings", "raw", "-o", "-", "-"], exported.stdout);
    if (!names.ok) return new Set();
    return new Set(names.stdout.split("\n").map((line) => line.trim()).filter((line) => line !== ""));
  },
  importProfile: (name: string, file: string): TerminalProfileImport => {
    if (!run("pgrep", ["-x", "Terminal"]).ok) {
      return { status: "skipped", reason: "Terminal.app is not running; open Terminal and re-run the command" };
    }
    const result = run("osascript", ["-e", liveImportScript(), "--", name, file], undefined, 30_000);
    if (!result.ok) {
      return { status: "skipped", reason: `could not import Terminal profile ${name}; open the bundled .terminal file by hand` };
    }
    const word = result.stdout.trim();
    if (word === "exists") return { status: "exists" };
    if (word === "installed") return { status: "installed" };
    if (word === "installed-unclosed") {
      return { status: "installed", warning: `imported Terminal profile ${name} but left its window open; close it by hand` };
    }
    if (word === "defaults-changed") {
      return { status: "installed", warning: `imported Terminal profile ${name} but the default or startup profile changed; restore it in Terminal settings` };
    }
    return { status: "skipped", reason: `Terminal did not confirm profile ${name}; open the bundled .terminal file by hand` };
  }
});

export const defaultTerminalProfileHost = (): TerminalProfileHost | null => {
  if (process.env.VITEST !== undefined) return null;
  if (process.platform !== "darwin") return null;
  return pathTerminalProfileHost();
};

/** Unique configured profile names in roster order. */
export const configuredTerminalProfiles = (config: CoordinatorConfig): string[] => {
  const names: string[] = [];
  for (const agent of config.agents) {
    const name = resolveTerminalProfile(agent);
    if (!names.includes(name)) names.push(name);
  }
  return names;
};

/** Configured names missing from Terminal, or null when the list is unreadable. */
export const missingTerminalProfiles = (
  host: TerminalProfileHost | null,
  config: CoordinatorConfig
): string[] | null => {
  if (host === null) return null;
  const installed = host.installed();
  if (installed === null) return null;
  return configuredTerminalProfiles(config).filter((name) => !installed.has(name) && !isStockTerminalProfile(name));
};

const hasControlCharacters = (value: string): boolean => {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
};

const xmlEscape = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const bundledTemplateDir = (installRoot: string): string => join(installRoot, "templates", "terminal-profiles");

/** Exact-name bundled file, matched against the directory listing (never a built path). */
const bundledTemplateFor = (templateDir: string, name: string): string | null => {
  let entries: string[];
  try {
    entries = readdirSync(templateDir);
  } catch {
    return null;
  }
  return entries.includes(`${name}.terminal`) ? join(templateDir, `${name}.terminal`) : null;
};

/**
 * Appearance donor for a custom name: the default-profile template of the
 * first agent using the name. The name itself never becomes part of a path.
 */
const customNameTemplate = (
  templateDir: string,
  config: CoordinatorConfig,
  name: string
): { donor: string; agentId: string } | null => {
  const agent = config.agents.find((candidate) => resolveTerminalProfile(candidate) === name);
  if (agent === undefined) return null;
  const donorName = agentOwnerUiDefaults(agent.id).terminalProfile;
  const donor = bundledTemplateFor(templateDir, donorName);
  return donor === null ? null : { donor, agentId: agent.id };
};

const customNameFile = (donor: string, name: string): string | null => {
  const source = readFileSync(donor, "utf8");
  const marker = "<key>name</key>";
  const at = source.indexOf(marker);
  if (at === -1) return null;
  const stringOpen = source.indexOf("<string>", at);
  const stringClose = source.indexOf("</string>", stringOpen);
  if (stringOpen === -1 || stringClose === -1) return null;
  const renamed =
    `${source.slice(0, stringOpen + "<string>".length)}${xmlEscape(name)}${source.slice(stringClose)}`;
  const dir = mkdtempSync(join(tmpdir(), "coord-terminal-"));
  const file = join(dir, "profile.terminal");
  writeFileSync(file, renamed);
  return file;
};

/** Provision every missing configured profile. Cosmetic: warn, never fail. */
export const syncTerminalProfiles = (input: {
  host: TerminalProfileHost | null;
  config: CoordinatorConfig;
  installRoot: string;
  options: EffectOptions;
}): void => {
  const { host, config, installRoot, options } = input;
  if (host === null) return;
  options.log("Configuring macOS Terminal profiles...\n");
  const missing = missingTerminalProfiles(host, config);
  if (missing === null) {
    options.log("warning: could not read Terminal profiles; open the bundled .terminal files by hand\n");
    return;
  }
  const templateDir = bundledTemplateDir(installRoot);
  for (const name of missing) {
    if (options.dryRun) {
      options.log(`  ... ${name}  Would install\n`);
      options.changes.push(`would install Terminal profile ${name}`);
      continue;
    }
    const direct = bundledTemplateFor(templateDir, name);
    let file = direct;
    let cleanup: (() => void) | null = null;
    if (file === null) {
      if (name === "" || hasControlCharacters(name)) {
        options.log(`warning: cannot create Terminal profile ${JSON.stringify(name)}; create it in Terminal or change terminalProfile\n`);
        continue;
      }
      const donor = customNameTemplate(templateDir, config, name);
      if (donor === null) {
        options.log(`warning: no bundled template for Terminal profile ${name}; create it in Terminal or change terminalProfile\n`);
        continue;
      }
      const custom = customNameFile(donor.donor, name);
      if (custom === null) {
        options.log(`warning: no bundled template for Terminal profile ${name}; create it in Terminal or change terminalProfile\n`);
        continue;
      }
      file = custom;
      const dir = file.slice(0, file.lastIndexOf("/"));
      cleanup = (): void => {
        rmSync(dir, { recursive: true, force: true });
      };
    }
    try {
      const outcome = host.importProfile(name, file);
      if (outcome.status === "skipped") {
        options.log(`warning: ${outcome.reason}\n`);
        return;
      }
      if (outcome.status === "exists") {
        options.log(`  ✓ ${name}  Already installed\n`);
      } else {
        options.log(`  ✓ ${name}  Installed\n`);
        options.changes.push(`installed Terminal profile ${name}`);
        if (outcome.warning !== undefined) options.log(`warning: ${outcome.warning}\n`);
      }
    } finally {
      cleanup?.();
    }
  }
  options.log("Terminal profiles ready.\n");
};
