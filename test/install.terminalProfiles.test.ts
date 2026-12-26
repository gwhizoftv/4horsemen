import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readConfig } from "../src/state.js";
import { agentOwnerUiDefaults, effectOptions } from "../src/setupWorkspace.js";
import {
  chooseImportWindowScript,
  darwinTerminalProfileHost,
  defaultTerminalProfileHost,
  syncTerminalProfiles,
  type TerminalProfileHost
} from "../src/terminalProfiles.js";
import { repoRoot, silence } from "./support/workspaceFixture.js";
import { product, installOnce } from "./support/installFixture.js";

describe("Terminal profiles", () => {
  const directory = join(repoRoot, "templates", "terminal-profiles");
  const template = (name: string) => readFileSync(join(directory, name + ".terminal"), "utf8");

  it("imports only missing names, records confirmed changes and stops on failure", () => {
    const fixture = product();
    const names = new Set(["Claude 1"]);
    const io = silence();
    const importProfile = vi.fn((name: string) => {
      names.add(name);
      return { status: "installed" as const };
    });
    const terminalProfileHost = { installed: () => names, importProfile };
    const options = { agents: ["claude", "codex", "muse"], terminalProfileHost, log: io.log };
    const result = installOnce(fixture, options);
    expect(importProfile.mock.calls.map(([name]) => name)).toEqual(["Codex 1", "Muse 1"]);
    expect(result.changes.filter((line) => line.includes("Terminal profile"))).toEqual([
      'install Terminal profile "Codex 1"', 'install Terminal profile "Muse 1"'
    ]);
    expect(installOnce(fixture, options).changes).toEqual([]);
    expect(importProfile).toHaveBeenCalledTimes(2);

    const config = readConfig(result.configPath);
    const effects = effectOptions(io.log, false);
    const sync = (host: TerminalProfileHost) => syncTerminalProfiles({ host, config, installRoot: repoRoot, options: effects });
    sync({ installed: () => null, importProfile });
    expect(importProfile).toHaveBeenCalledTimes(2);
    expect(io.lines.join("")).toContain("Could not read Terminal profiles");
    const denied = vi.fn(() => ({ status: "skipped" as const, reason: "permission denied" }));
    sync({ installed: () => new Set(), importProfile: denied });
    expect(denied).toHaveBeenCalledTimes(1);
    expect(io.lines.join("")).toContain("permission denied");
    sync({ installed: () => new Set(), importProfile: () => ({ status: "exists" }) });
    expect(effects.changes).toEqual([]);
  }, 30_000);

  it("keeps owner settings, migrates generated Basic, and safely shares the first agent's custom template", () => {
    const fixture = product();
    const agents = ["claude", "codex", "antigravity", "muse", "grok", "opencode"];
    const { configPath } = installOnce(fixture, { agents });
    const config = readConfig(configPath);
    const custom = '../"A" $& <B>/Desk';
    for (const agent of config.agents) agent.terminalProfile = ["codex", "antigravity"].includes(agent.id) ? custom : "Basic";
    writeFileSync(configPath, JSON.stringify(config));
    const files: { name: string; file: string; xml: string }[] = [];
    installOnce(fixture, { agents, terminalProfileHost: {
      installed: () => new Set(["Basic"]),
      importProfile: (name, file) => {
        files.push({ name, file, xml: readFileSync(file, "utf8") });
        return { status: "installed" };
      }
    } });
    expect(readConfig(configPath).agents.map((agent) => agent.terminalProfile))
      .toEqual(["Basic", custom, custom, "Muse 1", "Grok 1", "OpenCode 1"]);
    expect(files.map((item) => item.name)).toEqual([custom, "Muse 1", "Grok 1", "OpenCode 1"]);
    expect(files[0]!.xml).toBe(template("Codex 1").replace("Codex 1", () => "../&quot;A&quot; $&amp; &lt;B&gt;/Desk"));
    expect(files[0]!.file).toMatch(/\/Coord Temporary Import\.terminal$/);
    expect(existsSync(dirname(files[0]!.file))).toBe(false);
  }, 30_000);

  it("ships only safe Codex-sized profiles with distinct, legible backgrounds", () => {
    const agents = ["claude", "codex", "antigravity", "cursor", "grok", "muse", "opencode"];
    const names = agents.map((agent) => agentOwnerUiDefaults(agent).terminalProfile);
    expect(readdirSync(directory).sort()).toEqual(names.map((name) => name + ".terminal").sort());
    const decode = (xml: string, key: string) => {
      const value = xml.match(new RegExp("<key>" + key + "</key>\\s*<data>([^<]+)</data>"));
      return Buffer.from(value![1]!, "base64").toString("utf8");
    };
    const backgrounds: number[][] = [];
    for (const name of names) {
      const xml = template(name);
      expect([...xml.matchAll(/<key>([^<]+)<\/key>/g)].map((match) => match[1]).sort()).toEqual([
        "type", "name", "ProfileCurrentVersion", "Font", "BackgroundColor", "TextColor", "TextBoldColor", "rowCount",
        "columnCount", "useOptionAsMetaKey", "deleteSendsBackspace", "shellExitAction", "warnOnShellCloseAction",
        "ShowRepresentedURLPathInTitle", "ShowTerminalInDockIcon"
      ].sort());
      expect(xml).toContain("<string>" + name + "</string>");
      expect(xml).toMatch(/<key>columnCount<\/key>\s*<integer>80<\/integer>/);
      expect(xml).toMatch(/<key>rowCount<\/key>\s*<integer>70<\/integer>/);
      const font = decode(xml, "Font");
      expect(font).toContain("<string>SFMono-Regular</string>");
      expect(font).toMatch(/<key>NSSize<\/key>\s*<real>18<\/real>/);
      const rgba = (key: string) => decode(decode(xml, key), "NSComponents").split(" ").map(Number);
      expect(rgba("TextColor")).toEqual([1, 1, 1, 1]);
      expect(rgba("TextBoldColor")).toEqual([1, 1, 1, 1]);
      const background = rgba("BackgroundColor");
      expect(background[3]).toBe(1);
      const rgb = background.slice(0, 3);
      const [r, g, b] = rgb.map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      expect(1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05)).toBeGreaterThanOrEqual(3);
      for (const other of backgrounds) {
        expect(Math.hypot(...rgb.map((v, i) => v - other[i]))).toBeGreaterThanOrEqual(0.2);
      }
      backgrounds.push(rgb);
    }
  });

  it("reads saved names, distinguishes errors, and passes import arguments outside AppleScript", () => {
    expect(defaultTerminalProfileHost()).toBeNull();
    const fixture = product();
    const bin = join(fixture.workspaceRoot, "profile-bin");
    mkdirSync(bin);
    const fake = (command: string, body: string) =>
      writeFileSync(join(bin, command), "#!/bin/sh\n" + body + "\n", { mode: 0o700 });
    const record = join(fixture.workspaceRoot, "args");
    vi.stubEnv("RECORD", record);
    vi.stubEnv("PATH", bin);
    fake("defaults", "exit 1");
    const host = darwinTerminalProfileHost;
    expect(host.installed()).toBeNull();
    fake("defaults", "echo prefs");
    fake("plutil", 'echo "No value at that key path" >&2; exit 1');
    const stock = host.installed();
    expect(stock).not.toBeNull();
    expect(stock?.has("Agent One")).toBe(false);
    fake("defaults", 'echo "<plist><dict><key>Window Settings</key><string>invalid</string></dict></plist>"');
    fake("plutil", 'if [ "$4 $5" = "-expect dictionary" ]; then echo "Wrong type" >&2; exit 1; fi; echo invalid');
    expect(host.installed()).toBeNull();
    const prefs = join(fixture.workspaceRoot, "Terminal.plist");
    writeFileSync(prefs, '<plist version="1.0"><dict><key>Window Settings</key><dict>' +
      '<key>Agent One</key><dict><key>Image</key><data>' + "A".repeat(1_200_000) + '</data></dict>' +
      '<key>Agent Two</key><dict/></dict></dict></plist>');
    vi.stubEnv("PREFS", prefs);
    fake("defaults", '/bin/cat "$PREFS"');
    fake("plutil", '/usr/bin/cmp -s "$PREFS" - && printf "Agent One\\nAgent Two\\n"');
    expect(host.installed()).toEqual(new Set([...stock!, "Agent One", "Agent Two"]));
    fake("pgrep", "exit 1");
    fake("osascript", 'printf "%s\\n" "$@" > "$RECORD"; /bin/cat > "$RECORD.script"; echo "$REPLY_WORD"');
    const name = 'a "quoted"/name';
    const file = "/some dir/Test.terminal";
    expect(host.importProfile(name, file).status).toBe("skipped");
    expect(existsSync(record)).toBe(false);
    fake("pgrep", process.getuid ? `[ "$*" = "-a -u ${process.getuid()} -x Terminal" ]` : "exit 0");
    vi.stubEnv("REPLY_WORD", "unexpected");
    expect(host.importProfile(name, file).status).toBe("skipped");
    expect(readFileSync(record, "utf8")).toBe(["-", name, file, ""].join("\n"));
    const script = readFileSync(record + ".script", "utf8");
    expect(script).not.toContain(name);
    expect(script).not.toContain(file);
    vi.stubEnv("REPLY_WORD", "installed");
    expect(host.importProfile(name, file)).toEqual({ status: "installed" });
    vi.stubEnv("REPLY_WORD", "changed");
    expect(host.importProfile(name, file)).toMatchObject({ status: "installed", warning: expect.stringContaining("default") });
  });

  it.runIf(process.platform === "darwin")("waits past unrelated windows and selects only one new matching tab", () => {
    const input = chooseImportWindowScript + `
      property polls : 0
      on importSnapshot(priorIds, wanted, importName)
        set polls to polls + 1
        set unrelated to {windowId:2, tabCount:1, profileName:"Basic"}
        if polls is 1 then return {importName, {unrelated}}
        return {importName, {unrelated, {windowId:3, tabCount:1, profileName:importName}}}
      end importSnapshot
      set {chosen, observed} to waitForImportWindow({1}, "Custom", "Coord Temporary Import")
      set a to {windowId:7, tabCount:1, profileName:"Test"}
      set b to {windowId:9, tabCount:1, profileName:"Test"}
      set c to {windowId:8, tabCount:2, profileName:"Test"}
      set d to {windowId:6, tabCount:1, profileName:"test"}
      return {polls, chosen, observed, chooseImportWindow({7}, {a,b,d}, "Test"), chooseImportWindow({}, {a,b}, "Test"), ¬
        chooseImportWindow({7}, {a}, "Test"), chooseImportWindow({}, {c}, "Test"), chooseImportWindow({}, {d}, "Test")}
    `;
    expect(execFileSync("osascript", ["-s", "s", "-"], { input, encoding: "utf8", timeout: 5000 }).trim())
      .toBe('{2, 3, "Coord Temporary Import", {9, true}, {missing value, true}, {missing value, false}, ' +
        '{missing value, false}, {missing value, false}}');
  });
});

describe("coord install — two-mode footprint", () => {
  it("checks the browser viewer before creating clones and keeps its settings on reinstall", () => {
    const fixture = product();
    const profiles: TerminalProfileHost = { installed: () => { throw new Error("no Terminal here"); }, importProfile: () => { throw new Error("no Terminal here"); } };
    const seen: { repair: unknown; clones: boolean }[] = [];
    const run = (overrides: Parameters<typeof installOnce>[1] = {}) => {
      const logs: string[] = [];
      const result = installOnce(fixture, { terminalProfileHost: profiles, log: (message: string) => void logs.push(message),
        xtermHost: ({ root, repair } = {}) => {
          expect(root).toBeDefined();
          seen.push({ repair, clones: readdirSync(dirname(fixture.productRoot)).some((name) => name.endsWith("-claude")) });
          return { daemon: "stopped", warnings: ["Browser viewer: tmux is not on PATH."] };
        }, ...overrides });
      return { ...result, text: logs.join("") };
    };
    const first = run({ ownerUi: "xterm" });
    // The warning comes first and stops nothing.
    expect(seen).toEqual([{ repair: true, clones: false }]);
    expect(first.text).toContain("Agent views: xterm");
    expect(first.text).toContain("Warning: Browser viewer: tmux is not on PATH.");
    const saved = JSON.parse(readFileSync(first.configPath, "utf8")) as { ownerUi: unknown; agents: { xterm?: unknown }[] };
    expect(saved.ownerUi).toBe("xterm");
    saved.ownerUi = { kind: "xterm", fontFamily: "Menlo", fontSize: 18 };
    saved.agents[0]!.xterm = { theme: "Ocean" };
    writeFileSync(first.configPath, JSON.stringify(saved));
    run();
    expect(readConfig(first.configPath)).toMatchObject({ ownerUi: saved.ownerUi, agents: [{ xterm: { theme: "Ocean" } }] });
    expect(seen).toHaveLength(2);
    // Changing only the kind keeps the fonts, and nothing asks this host about Terminal profiles.
    run({ ownerUi: "none" });
    expect(readConfig(first.configPath).ownerUi).toEqual({ kind: "none", fontFamily: "Menlo", fontSize: 18 });
    expect(seen).toHaveLength(2);
    run({ ownerUi: "xterm", dryRun: true });
    expect(seen.at(-1)).toMatchObject({ repair: false });
  });

  it("writes per-agent Terminal profile defaults into workspace config", () => {
    const fixture = product();
    const result = installOnce(fixture, {
      agents: ["claude", "codex", "grok", "antigravity"]
    });
    const profiles = Object.fromEntries(
      readConfig(result.configPath).agents.map((agent) => [agent.id, agent.terminalProfile])
    );
    expect(profiles).toEqual({
      claude: "Claude 1",
      codex: "Codex 1",
      grok: "Grok 1",
      antigravity: "Gemini 1"
    });
  });
});
