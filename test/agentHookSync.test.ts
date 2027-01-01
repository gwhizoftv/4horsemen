import { symlinkSync, utimesSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AGENT_LIFECYCLE_HOOK_MARKER,
  agentLifecycleHookPath,
  copilotManagedEvents,
  cursorManagedEvents,
  inspectAgentLifecycleHooks,
  inspectCopilotHookConflicts,
  removeAgentLifecycleHooks,
  renderShellGuardHookCommand,
  removeAntigravityStatusLine,
  syncAgentLifecycleHooks,
  syncAntigravityStatusLine
} from "../src/agentHookSync.js";
import { assertCopilotHookExclusivity, assertCopilotLaunchReady } from "../src/copilotSandbox.js";
import {
  effectOptions,
  writeAgentLauncher,
  writeCopilotBashWrapper,
  writeGhWrapper,
  writeGitWrapper
} from "../src/setupWorkspace.js";
import { ensureBuilt, git, repoRoot } from "./support/workspaceFixture.js";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync } from "node:fs";
import {
  claudeStatusLinePaths,
  inspectClaudeStatusLine,
  removeClaudeStatusLine,
  syncClaudeStatusLine
} from "../src/claudeStatusLine.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const fixture = () => {
  const root = mkdtempSync(join(tmpdir(), "coord-agent-hooks-"));
  roots.push(root);
  const clone = join(root, "clone");
  mkdirSync(clone);
  mkdirSync(join(root, "coord/dist"), { recursive: true });
  mkdirSync(join(root, "coord/scripts/lib"), { recursive: true });
  writeFileSync(join(root, "coord/scripts/lib/node-runtime.sh"), readFileSync("scripts/lib/node-runtime.sh"), { mode: 0o700 });
  return { root, clone, cliEntry: join(root, "coord", "dist", "main.js") };
};

const json = (path: string): Record<string, unknown> => JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;

describe("agent lifecycle hook synchronization", () => {
  it("finds a case alias past 1 MiB in both the unborn index and a staged deletion", () => {
    const { clone, root, cliEntry } = fixture();
    git(clone, "init", "-q");
    const blob = git(clone, "hash-object", "-w", join(root, "coord/scripts/lib/node-runtime.sh"));
    const alias = ".CODEX/Hooks.JSON";
    const earlier = Array.from({ length: 5400 }, (_, i) => `!${i}-${"a".repeat(200)}`);
    expect(earlier.join("\0").length).toBeGreaterThan(1024 * 1024);
    execFileSync("git", ["update-index", "-z", "--index-info"], { cwd: clone,
      input: [...earlier, alias].map(path => `100644 ${blob}\t${path}\0`).join("") });
    const linked = join(root, "linked");
    symlinkSync(clone, linked);
    const input = { agent: "codex", clone: linked, cliEntry, options: effectOptions(() => undefined, false) };
    expect(inspectAgentLifecycleHooks(input)).toEqual({ kind: "tracked", path: alias });
    expect(syncAgentLifecycleHooks(input).changed).toBe(false);
    git(clone, "commit", "-qm", "large tree");
    git(clone, "update-index", "--force-remove", alias);
    expect(inspectAgentLifecycleHooks(input)).toEqual({ kind: "tracked", path: alias });
    expect(syncAgentLifecycleHooks(input).changed).toBe(false);
    expect(existsSync(join(clone, ".codex/hooks.json"))).toBe(false);
    const nested = join(clone, "nested");
    mkdirSync(nested);
    expect(inspectAgentLifecycleHooks({ ...input, clone: nested }).kind).toBe("missing");
  });

  it("preserves newly tracked hooks and refuses an unreadable index", () => {
    const { clone, cliEntry } = fixture();
    git(clone, "init", "-q");
    const input = { agent: "grok", clone, cliEntry, options: effectOptions(() => undefined, false) };
    const path = syncAgentLifecycleHooks(input).path!;
    git(clone, "add", "-f", "--", path);
    const before = readFileSync(path);
    expect(removeAgentLifecycleHooks(input).changed).toBe(false);
    expect(readFileSync(path)).toEqual(before);
    writeFileSync(path, "not JSON");
    expect(syncAgentLifecycleHooks(input).changed).toBe(false);
    writeFileSync(join(clone, ".git/index"), "broken");
    expect(() => syncAgentLifecycleHooks(input)).toThrow(/tracked paths/);
    expect(readFileSync(path, "utf8")).toBe("not JSON");
  });


  it("reports explicitly disabled guard definitions without reenabling owner settings", () => {
    const { clone, cliEntry } = fixture();
    const options = effectOptions(() => undefined, false);
    syncAgentLifecycleHooks({ clone, agent: "antigravity", cliEntry, options });
    const path = agentLifecycleHookPath(clone, "antigravity")!;
    const document = json(path);
    (document["coord-agent-lifecycle"] as Record<string, unknown>).enabled = false;
    writeFileSync(path, JSON.stringify(document));
    expect(inspectAgentLifecycleHooks({ clone, agent: "antigravity", cliEntry }).kind).toBe("modified");
    syncAgentLifecycleHooks({ clone, agent: "antigravity", cliEntry, options });
    expect((json(path)["coord-agent-lifecycle"] as Record<string, unknown>).enabled).toBe(false);
  });
  it.each(["codex", "claude", "grok", "antigravity"] as const)("installs %s guard shape and preserves co-located owner handlers", (agent) => {
    const { clone, cliEntry } = fixture();
    const path = agentLifecycleHookPath(clone, agent)!;
    const options = effectOptions(() => undefined, false);
    syncAgentLifecycleHooks({ clone, agent, cliEntry, options });
    const document = json(path);
    const events = (agent === "antigravity" ? document["coord-agent-lifecycle"] : document.hooks) as Record<string, unknown[]>;
    const group = events.PreToolUse![0] as { matcher?: string; hooks?: unknown[] };
    expect(group.matcher).toBe(agent === "antigravity" ? "run_command" : "Bash");
    expect(JSON.stringify(group.hooks)).toContain("git-guard");
    group.hooks!.push({ type: "command", command: "owner" });
    writeFileSync(path, JSON.stringify(document));
    const refreshed = join(dirname(cliEntry), "new.js");
    expect(syncAgentLifecycleHooks({ clone, agent, cliEntry: refreshed, options }).changed).toBe(true);
    expect(readFileSync(path, "utf8")).toContain('"owner"');
    expect(syncAgentLifecycleHooks({ clone, agent, cliEntry: refreshed, options }).changed).toBe(false);
    removeAgentLifecycleHooks({ clone, agent, options });
    expect(readFileSync(path, "utf8")).toContain('"owner"');
    expect(readFileSync(path, "utf8")).not.toContain(AGENT_LIFECYCLE_HOOK_MARKER);
  });

  it.each(["codex", "claude"] as const)("installs all-tools %s activity hooks beside the Bash shell guard", (agent) => {
    const { clone, cliEntry } = fixture();
    const path = agentLifecycleHookPath(clone, agent)!;
    const options = effectOptions(() => undefined, false);
    syncAgentLifecycleHooks({ clone, agent, cliEntry, options });
    const hooks = json(path).hooks as Record<string, { matcher?: string; hooks: { command: string }[] }[]>;
    const [guard, activity] = hooks.PreToolUse!;
    expect(guard).toMatchObject({ matcher: "Bash" });
    expect(guard!.hooks[0]!.command).toContain("git-guard");
    expect(activity).not.toHaveProperty("matcher");
    expect(activity!.hooks[0]!.command).toContain("agent-event");
    expect(activity!.hooks[0]!.command).toContain("--event 'PreToolUse'");
    const ends = agent === "claude" ? ["PostToolUse", "PostToolUseFailure"] : ["PostToolUse"];
    for (const event of [...ends, "PermissionRequest", "Interrupt"]) expect(hooks[event]![0]!.hooks[0]!.command).toContain(`--event '${event}'`);
    if (agent === "codex") expect(hooks).not.toHaveProperty("PostToolUseFailure");
    expect(syncAgentLifecycleHooks({ clone, agent, cliEntry, options }).changed).toBe(false);
    removeAgentLifecycleHooks({ clone, agent, options });
    expect(existsSync(path) ? readFileSync(path, "utf8") : "").not.toContain(AGENT_LIFECYCLE_HOOK_MARKER);
  });

  it.each(["codex", "claude", "cursor", "antigravity", "grok"] as const)("prefilters %s without starting Node and decodes escaped JSON through Node", (vendor) => {
    const { root, clone, cliEntry } = fixture();
    writeFileSync(cliEntry, 'process.stdout.write("decoded\\n")');
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "node"), "#!/bin/sh\n[ \"$1\" = --version ] || exit 99\necho v16.18.0\n", { mode: 0o700 });
    const command = renderShellGuardHookCommand(cliEntry, clone, vendor);
    const run = (input: string) => spawnSync("/bin/sh", ["-c", command], { input, encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:/usr/bin:/bin`, COORD_NODE: process.execPath } });
    const allow = vendor === "cursor" ? '{"permission":"allow"}\n' : vendor === "antigravity" ? '{"decision":"allow"}\n' : "";
    expect(run('{"command":"echo hello"}').stdout).toBe(allow);
    expect(run('{"command":"git status"}').stdout).toBe("decoded\n");
    expect(run('{"command":"g\\u0069t status"}').stdout).toBe("decoded\n");
    expect(run(JSON.stringify({ command: "g'it' status" })).stdout).toBe("decoded\n");
  });
  for (const agent of ["codex", "claude", "grok", "antigravity"] as const) {
    it(`installs and removes only the managed ${agent} definitions`, () => {
      const { clone, cliEntry } = fixture();
      const path = agentLifecycleHookPath(clone, agent)!;
      mkdirSync(dirname(path), { recursive: true });
      const existing =
        agent === "antigravity"
          ? { "third-party": { Stop: [{ command: "echo keep" }] } }
          : { hooks: { ThirdParty: [{ command: "echo keep" }] }, custom: true };
      writeFileSync(path, `${JSON.stringify(existing, null, 2)}\n`);
      const effects = effectOptions(() => undefined, false);
      expect(syncAgentLifecycleHooks({ clone, agent, cliEntry, options: effects }).changed).toBe(true);
      expect(readFileSync(path, "utf8")).toContain(AGENT_LIFECYCLE_HOOK_MARKER);
      expect(inspectAgentLifecycleHooks({ clone, agent, cliEntry }).kind).toBe("current");
      if (agent === "claude") expect(json(path).editorMode).toBe("normal");

      const second = effectOptions(() => undefined, false);
      expect(syncAgentLifecycleHooks({ clone, agent, cliEntry, options: second }).changed).toBe(false);
      expect(second.changes).toEqual([]);

      const removal = effectOptions(() => undefined, false);
      expect(removeAgentLifecycleHooks({ clone, agent, options: removal }).changed).toBe(true);
      expect(readFileSync(path, "utf8")).not.toContain(AGENT_LIFECYCLE_HOOK_MARKER);
      expect(JSON.stringify(json(path))).toContain("echo keep");
      if (agent === "claude") expect(json(path).editorMode).toBeUndefined();
    });
  }

  it.each(["normal", "vim"])("preserves an owner's Claude editorMode %s through install and uninstall", (editorMode) => {
    const { clone, cliEntry } = fixture();
    const path = agentLifecycleHookPath(clone, "claude")!;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ editorMode }));
    const options = effectOptions(() => undefined, false);
    syncAgentLifecycleHooks({ clone, agent: "claude", cliEntry, options });
    expect(json(path).editorMode).toBe(editorMode);
    expect(syncAgentLifecycleHooks({ clone, agent: "claude", cliEntry, options }).changed).toBe(false);
    removeAgentLifecycleHooks({ clone, agent: "claude", options });
    expect(json(path)).toEqual({ editorMode });
  });

  it("preserves a later owner edit to the managed Claude editor mode", () => {
    const { clone, cliEntry } = fixture();
    const options = effectOptions(() => undefined, false);
    syncAgentLifecycleHooks({ clone, agent: "claude", cliEntry, options });
    const path = agentLifecycleHookPath(clone, "claude")!;
    writeFileSync(path, JSON.stringify({ ...json(path), editorMode: "vim" }));
    syncAgentLifecycleHooks({ clone, agent: "claude", cliEntry, options });
    removeAgentLifecycleHooks({ clone, agent: "claude", options });
    expect(json(path)).toEqual({ editorMode: "vim" });
  });

  it.each(["cursor", "grok"])("replaces old Cursor hooks for %s with only Grok's Git guard", (agent) => {
    const { clone, cliEntry } = fixture();
    const legacy = join(clone, ".cursor/hooks.json");
    mkdirSync(dirname(legacy));
    // What an earlier coord installed, beside one owner handler.
    writeFileSync(legacy, JSON.stringify({ version: 1, hooks: Object.fromEntries(cursorManagedEvents.map((event) =>
      [event, [{ command: `node x ${AGENT_LIFECYCLE_HOOK_MARKER}` }, ...(event === "stop" ? [{ command: "owner" }] : [])]])) }));
    const options = effectOptions(() => undefined, false);
    const { path } = syncAgentLifecycleHooks({ clone, agent, cliEntry, options });
    expect(path).toBe(join(clone, ".grok/hooks/coord.json"));
    expect((json(legacy).hooks as Record<string, unknown>)).toEqual({ stop: [{ command: "owner" }] });
    const hooks = json(path!).hooks as Record<string, { matcher: string; hooks: { command: string }[] }[]>;
    expect(Object.keys(hooks)).toEqual(["PreToolUse"]);
    expect(hooks.PreToolUse).toHaveLength(1);
    expect(hooks.PreToolUse![0]!.matcher).toBe("Bash");
    expect(hooks.PreToolUse![0]!.hooks.map((hook) => hook.command)).toEqual([expect.stringContaining("git-guard --vendor grok ")]);
    expect(inspectAgentLifecycleHooks({ clone, agent, cliEntry }).kind).toBe("current");
  });

  it.each([".cursor", ".grok"])("never follows a linked %s folder out of the clone", (folder) => {
    const { root, clone, cliEntry } = fixture();
    const input = { clone, agent: "grok", cliEntry, options: effectOptions(() => undefined, false) };
    const outside = join(root, "outside"), file = join(outside, folder === ".cursor" ? "hooks.json" : "hooks/coord.json");
    const guard = syncAgentLifecycleHooks(input).path!;
    mkdirSync(dirname(file), { recursive: true });
    // Only managed handlers: following the link would delete the whole file.
    writeFileSync(file, folder === ".grok" ? readFileSync(guard)
      : JSON.stringify({ version: 1, hooks: { stop: [{ command: `node x ${AGENT_LIFECYCLE_HOOK_MARKER}` }] } }));
    const before = readFileSync(file, "utf8");
    rmSync(join(clone, folder), { recursive: true, force: true });
    symlinkSync(outside, join(clone, folder));
    expect(inspectAgentLifecycleHooks(input).kind).toBe(folder === ".grok" ? "modified" : "current");
    expect(() => syncAgentLifecycleHooks(input)).toThrow(/symbolic link.*coord install/);
    expect(removeAgentLifecycleHooks(input)).toMatchObject({ kept: true, redirected: join(clone, folder, folder === ".cursor" ? "hooks.json" : "hooks/coord.json") });
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(existsSync(guard)).toBe(folder === ".grok");
  });

  it("reports dry-run work without creating vendor files", () => {
    const { clone, cliEntry } = fixture();
    const effects = effectOptions(() => undefined, true);
    const outcome = syncAgentLifecycleHooks({ clone, agent: "codex", cliEntry, options: effects });
    expect(outcome.changed).toBe(true);
    expect(existsSync(outcome.path!)).toBe(false);
    expect(effects.changes).toHaveLength(1);
  });

  it("keeps an owner handler added beside a managed nested handler", () => {
    const { clone, cliEntry } = fixture();
    const path = agentLifecycleHookPath(clone, "codex")!;
    syncAgentLifecycleHooks({
      clone,
      agent: "codex",
      cliEntry,
      options: effectOptions(() => undefined, false)
    });
    const document = json(path);
    const hooks = document.hooks as Record<string, unknown[]>;
    const managedGroup = hooks.Stop?.at(-1) as Record<string, unknown>;
    managedGroup.hooks = [
      ...((managedGroup.hooks as unknown[]) ?? []),
      { type: "command", command: "owner-stop-handler" }
    ];
    writeFileSync(path, `${JSON.stringify(document, null, 2)}\n`);

    removeAgentLifecycleHooks({
      clone,
      agent: "codex",
      options: effectOptions(() => undefined, false)
    });
    expect(readFileSync(path, "utf8")).toContain("owner-stop-handler");
    expect(readFileSync(path, "utf8")).not.toContain(AGENT_LIFECYCLE_HOOK_MARKER);
  });

  it("refuses to overwrite an unrelated Antigravity hook with the managed name", () => {
    const { clone, cliEntry } = fixture();
    const path = agentLifecycleHookPath(clone, "antigravity")!;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify({ "coord-agent-lifecycle": { Stop: [{ command: "owner-hook" }] } })}\n`);
    expect(() =>
      syncAgentLifecycleHooks({
        clone,
        agent: "antigravity",
        cliEntry,
        options: effectOptions(() => undefined, false)
      })
    ).toThrow("already defines");
    expect(readFileSync(path, "utf8")).toContain("owner-hook");
  });

  it("multiplexes and restores an existing Antigravity status line", () => {
    const { root, cliEntry } = fixture();
    const home = join(root, "home");
    const settings = join(home, ".gemini", "antigravity-cli", "settings.json");
    mkdirSync(dirname(settings), { recursive: true });
    const original = { type: "command", command: "/opt/owner-status", padding: 2 };
    writeFileSync(settings, `${JSON.stringify({ theme: "dark", statusLine: original }, null, 2)}\n`);
    const effects = effectOptions(() => undefined, false);
    expect(syncAntigravityStatusLine({ home, cliEntry, options: effects }).changed).toBe(true);
    const installed = json(settings);
    const command = (installed.statusLine as Record<string, unknown>).command as string;
    expect(command).toContain("coord-agent-lifecycle-statusline.sh");
    const wrapper = readFileSync(command, "utf8");
    expect(wrapper).toContain("/opt/owner-status");
    expect(wrapper).toContain("agent-event --vendor antigravity --event status-line");
    expect(wrapper).toContain(") &");
    expect(JSON.stringify(installed)).not.toContain("stack_with_default");

    expect(removeAntigravityStatusLine({ home, options: effectOptions(() => undefined, false) })).toEqual({
      changed: true,
      kept: false
    });
    expect(json(settings)).toEqual({ theme: "dark", statusLine: original });
    expect(existsSync(command)).toBe(false);
  });

  it("leaves a user-edited Antigravity status line in place during uninstall", () => {
    const { root, cliEntry } = fixture();
    const home = join(root, "home");
    const effects = effectOptions(() => undefined, false);
    syncAntigravityStatusLine({ home, cliEntry, options: effects });
    const settings = join(home, ".gemini", "antigravity-cli", "settings.json");
    writeFileSync(settings, `${JSON.stringify({ statusLine: { type: "command", command: "owner-new" } }, null, 2)}\n`);
    expect(removeAntigravityStatusLine({ home, options: effectOptions(() => undefined, false) })).toEqual({
      changed: false,
      kept: true
    });
    expect(readFileSync(settings, "utf8")).toContain("owner-new");
  });

  it("syncs, inspects, and removes Copilot hooks while enforcing exclusive hook ownership and managed wrappers", () => {
    const { root, clone } = fixture();
    git(clone, "init", "-q");
    const cliEntry = join(repoRoot, "dist/main.js");
    const opts = () => effectOptions(() => undefined, false);
    const localPath = agentLifecycleHookPath(clone, "copilot")!;
    mkdirSync(dirname(localPath), { recursive: true });
    writeFileSync(localPath, `${JSON.stringify({ banner: "never" }, null, 2)}\n`);

    // Tracked .claude/settings.json WITHOUT hooks or disableAllHooks allows Copilot hooks cleanly.
    mkdirSync(join(clone, ".claude"), { recursive: true });
    writeFileSync(join(clone, ".claude/settings.json"), `${JSON.stringify({ theme: "dark" })}\n`);
    git(clone, "add", "-f", ".claude/settings.json");

    // Stale untracked coord-only .claude/settings.local.json is safely cleaned while keeping unrelated owner keys.
    syncAgentLifecycleHooks({ clone, agent: "claude", cliEntry, options: opts() });
    const claudeLocal = join(clone, ".claude/settings.local.json");
    const claudeDoc = json(claudeLocal);
    claudeDoc.customSetting = true;
    writeFileSync(claudeLocal, `${JSON.stringify(claudeDoc, null, 2)}\n`);

    const synced = syncAgentLifecycleHooks({ clone, agent: "copilot", cliEntry, options: opts() });
    expect(synced).toMatchObject({ supported: true, changed: true, path: localPath });
    expect(synced.conflict).toBeUndefined();
    expect(json(claudeLocal)).toEqual({ customSetting: true });

    const doc = json(localPath);
    expect(doc.banner).toBe("never");
    expect(doc.editorMode).toBe("normal");
    const hooks = doc.hooks as Record<string, Array<Record<string, unknown>>>;
    expect(Object.keys(hooks).sort()).toEqual([...copilotManagedEvents].sort());
    expect(hooks.preToolUse!.some((entry) => entry.matcher === "bash|powershell" && String(entry.bash).includes("git-guard --vendor copilot"))).toBe(true);
    expect(inspectAgentLifecycleHooks({ clone, agent: "copilot", cliEntry }).kind).toBe("current");

    // Wire managed launcher & wrappers so assertCopilotLaunchReady passes cleanly.
    writeAgentLauncher({ installRoot: repoRoot, clone, agent: "copilot", label: "Copilot", baseBranch: "main", options: opts() });
    writeGitWrapper({ installRoot: repoRoot, clone, options: opts() });
    writeGhWrapper({ installRoot: repoRoot, clone, options: opts() });
    writeCopilotBashWrapper({ installRoot: repoRoot, clone, options: opts() });
    const agent = { id: "copilot", root: clone, launcher: "start-copilot.sh" };
    expect(() => assertCopilotLaunchReady({ agent, cliEntry, installRoot: repoRoot, baseBranch: "main" })).not.toThrow();

    // Tampered copilot-bash, git, gh, launcher, or macOS sandbox profile is refused.
    for (const rel of [".coord/bin/copilot-bash", ".coord/bin/git", ".coord/bin/gh", "start-copilot.sh"]) {
      const file = join(clone, rel);
      const original = readFileSync(file, "utf8");
      writeFileSync(file, `${original}\n# tampered\n`, { mode: 0o755 });
      expect(() => assertCopilotLaunchReady({ agent, cliEntry, installRoot: repoRoot, baseBranch: "main" }), rel).toThrow();
      writeFileSync(file, original, { mode: 0o755 });
    }
    writeFileSync(join(clone, ".coord/copilot-sandbox.sb"), "(version 1)(allow default)\n");
    expect(() => assertCopilotLaunchReady({ agent, cliEntry, installRoot: repoRoot, baseBranch: "main" })).toThrow(/not written by coord/);
    rmSync(join(clone, ".coord/copilot-sandbox.sb"));

    // Foreign preToolUse handler inside untracked .github/copilot/settings.local.json is a conflict and preserved untouched.
    const withForeign = json(localPath);
    (withForeign.hooks as Record<string, unknown[]>).preToolUse!.push({ type: "command", bash: "echo owner-guard" });
    writeFileSync(localPath, `${JSON.stringify(withForeign, null, 2)}\n`);
    expect(inspectCopilotHookConflicts(clone)).toMatchObject({ path: localPath });
    expect(inspectAgentLifecycleHooks({ clone, agent: "copilot", cliEntry })).toMatchObject({ kind: "conflict", path: localPath });
    expect(() => assertCopilotLaunchReady({ agent, cliEntry, installRoot: repoRoot, baseBranch: "main" })).toThrow(/conflicting/);
    // Sync strips coord handlers on conflict while preserving owner handler and banner.
    const blocked = syncAgentLifecycleHooks({ clone, agent: "copilot", cliEntry, options: opts() });
    expect(blocked.conflict?.path).toBe(localPath);
    expect(readFileSync(localPath, "utf8")).toContain("owner-guard");
    expect(readFileSync(localPath, "utf8")).not.toContain(AGENT_LIFECYCLE_HOOK_MARKER);

    // Restore clean Copilot local settings, then test external conflict sources.
    writeFileSync(localPath, `${JSON.stringify({ banner: "never" })}\n`);
    syncAgentLifecycleHooks({ clone, agent: "copilot", cliEntry, options: opts() });

    // 1. Tracked .claude/settings.json with foreign hooks.
    writeFileSync(join(clone, ".claude/settings.json"), JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: "command", command: "true" }] }] } }));
    expect(inspectCopilotHookConflicts(clone)?.path).toContain(".claude/settings.json");
    expect(() => assertCopilotHookExclusivity(clone)).toThrow(/conflicting/);
    expect(() => assertCopilotLaunchReady({ agent, cliEntry, installRoot: repoRoot, baseBranch: "main" })).toThrow(/conflicting/);
    writeFileSync(join(clone, ".claude/settings.json"), '{"theme":"dark"}\n');
    expect(() => assertCopilotHookExclusivity(clone)).not.toThrow();

    // 2. Tracked .claude/settings.local.json with coord-marked Claude handlers cannot be safely removed and conflicts.
    syncAgentLifecycleHooks({ clone, agent: "claude", cliEntry, options: opts() });
    git(clone, "add", "-f", ".claude/settings.local.json");
    expect(inspectCopilotHookConflicts(clone)?.path).toContain(".claude/settings.local.json");
    git(clone, "rm", "-q", "-f", "--cached", ".claude/settings.local.json");
    rmSync(join(clone, ".claude/settings.local.json"));

    // 3. Symlinked .claude/settings.local.json with coord-marked Claude handlers cannot be safely removed and conflicts.
    const outside = join(root, "outside-claude.json");
    writeFileSync(outside, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: `echo ${AGENT_LIFECYCLE_HOOK_MARKER}` }] }] } }));
    symlinkSync(outside, join(clone, ".claude/settings.local.json"));
    expect(inspectCopilotHookConflicts(clone)?.path).toContain(".claude/settings.local.json");
    rmSync(join(clone, ".claude/settings.local.json"));

    // 4. .github/copilot/settings.json with disableAllHooks or hooks.
    writeFileSync(join(clone, ".github/copilot/settings.json"), JSON.stringify({ disableAllHooks: true }));
    expect(inspectCopilotHookConflicts(clone)?.path).toContain(".github/copilot/settings.json");
    rmSync(join(clone, ".github/copilot/settings.json"));

    // 5. .github/hooks/*.json.
    mkdirSync(join(clone, ".github/hooks"), { recursive: true });
    writeFileSync(join(clone, ".github/hooks/product.json"), '{"hooks":{}}\n');
    expect(inspectCopilotHookConflicts(clone)?.path).toContain(".github/hooks/product.json");
    rmSync(join(clone, ".github/hooks"), { recursive: true, force: true });

    // Clean removal removes coord hooks & coord editorMode while keeping owner banner.
    const removed = removeAgentLifecycleHooks({ clone, agent: "copilot", options: opts() });
    expect(removed).toEqual({ path: localPath, changed: true, kept: false });
    expect(json(localPath)).toEqual({ banner: "never" });
  });

  it("keeps built ESM entrypoints free of top-level circular initialization crashes", () => {
    ensureBuilt();
    for (const moduleName of ["hookPolicy.js", "shellGuard.js", "doctor.js", "copilotSandbox.js"]) {
      const modulePath = join(repoRoot, "dist", moduleName);
      const res = spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(modulePath)})`], {
        encoding: "utf8"
      });
      expect(res.status, `${moduleName}: ${res.stderr}`).toBe(0);
    }
  });
});

describe("Claude status-line tee", () => {
  const teeFixture = () => {
    const base = fixture();
    const home = join(base.root, "home");
    mkdirSync(join(home, ".claude"), { recursive: true });
    // Stand-in coord CLI: records the telemetry copy it receives.
    const received = join(base.root, "received.json");
    mkdirSync(dirname(base.cliEntry), { recursive: true });
    writeFileSync(base.cliEntry, `require("fs").writeFileSync(${JSON.stringify(received)}, require("fs").readFileSync(0));\n`);
    const owner = join(base.root, "owner-statusline.sh");
    const bin = join(base.root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "node"), "#!/bin/sh\n[ \"$1\" = --version ] || exit 99\necho v16.18.0\n", { mode: 0o700 });
    // Newline-sensitive owner command: \`read\` fails without the terminating newline.
    writeFileSync(owner, "#!/bin/sh\n[ \"$(node --version)\" = v16.18.0 ] || exit 99\nread -r first || exit 9\nprintf 'owner:%s|' \"$first\"\ncat\necho owner-stderr >&2\nexit 7\n");
    chmodSync(owner, 0o700);
    const context = { clone: base.clone, home, cliEntry: base.cliEntry, managedSettings: [] as string[] };
    const run = (input: string) => spawnSync(claudeStatusLinePaths(base.clone).wrapper, { input, encoding: "utf8",
      env: { ...process.env, TMPDIR: base.root, PATH: `${bin}:/usr/bin:/bin`, COORD_NODE: process.execPath } });
    const settled = async (): Promise<void> => {
      await expect.poll(() => existsSync(claudeStatusLinePaths(base.clone).lock), { timeout: 5000 }).toBe(false);
    };
    return { ...base, home, received, owner, context, run, settled };
  };

  const abandon = (lock: string): void => {
    const stale = new Date(Date.now() - 300_000);
    utimesSync(lock, stale, stale);
  };

  it.each(["owner.txt", "pid", "payload"])("leaves a stale lock without a valid PID alone when it holds %s", (name) => {
    const f = teeFixture();
    const paths = claudeStatusLinePaths(f.clone);
    writeFileSync(join(f.home, ".claude/settings.json"), JSON.stringify({ statusLine: { command: "echo shown" } }));
    syncClaudeStatusLine({ ...f.context, options: effectOptions(() => undefined, false) });
    mkdirSync(paths.lock);
    writeFileSync(join(paths.lock, name), "owned");
    abandon(paths.lock);
    expect(f.run("{}")).toMatchObject({ status: 0, stdout: "shown\n", stderr: "" });
    expect(readFileSync(join(paths.lock, name), "utf8")).toBe("owned");
    expect(existsSync(paths.wrapper)).toBe(true);
  });

  it("skips telemetry, not the lifecycle hooks, while the lock holds a tracked file", () => {
    const f = teeFixture();
    const paths = claudeStatusLinePaths(f.clone);
    const input = { ...f.context, options: effectOptions(() => undefined, false) };
    git(f.clone, "init", "-q");
    writeFileSync(join(f.home, ".claude/settings.json"), JSON.stringify({ statusLine: { command: "echo shown" } }));
    expect(syncClaudeStatusLine(input).changed).toBe(true);
    mkdirSync(paths.lock);
    const child = join(paths.lock, "owner.txt");
    writeFileSync(child, "owned");
    git(f.clone, "add", "-f", "--", child);
    const index = readFileSync(join(f.clone, ".git/index"));
    expect(inspectClaudeStatusLine(input)).toMatchObject({ kind: "tracked", path: ".claude/coord-statusline.lock/owner.txt" });
    expect(syncClaudeStatusLine({ ...input, cliEntry: "updated" }).disabled).toContain("telemetry is skipped");
    expect(removeClaudeStatusLine(input).changed).toBe(false);
    abandon(paths.lock);
    expect(f.run("{}")).toMatchObject({ status: 0, stdout: "shown\n", stderr: "" });
    expect(readFileSync(join(f.clone, ".git/index"))).toEqual(index);
    expect(readFileSync(child, "utf8")).toBe("owned");
    expect(existsSync(paths.wrapper)).toBe(true);
    expect(syncAgentLifecycleHooks({ ...input, agent: "claude" }).changed).toBe(true);
  });

  it("recovers an abandoned untracked lock and distinguishes tracked settings from inventory failures", async () => {
    const f = teeFixture();
    const paths = claudeStatusLinePaths(f.clone);
    const input = { ...f.context, options: effectOptions(() => undefined, false) };
    git(f.clone, "init", "-q");
    syncClaudeStatusLine(input);
    mkdirSync(paths.lock);
    writeFileSync(join(paths.lock, "pid"), "99999999");
    writeFileSync(join(paths.lock, "payload"), "stale");
    abandon(paths.lock);
    expect(f.run("{}").status).toBe(0);
    await f.settled();
    git(f.clone, "add", "-f", "--", paths.local);
    expect(syncClaudeStatusLine(input).disabled).toContain("Native hooks and signals are skipped");
    writeFileSync(join(f.clone, ".git/index"), "broken");
    expect(() => inspectClaudeStatusLine(input)).toThrow(/tracked paths/);
  });

  it("preserves owner input, output and settings without invoking Git on each refresh", async () => {
    const f = teeFixture();
    writeFileSync(join(f.home, ".claude", "settings.json"), JSON.stringify({ statusLine: { type: "command", command: f.owner, padding: 2 } }));
    const local = claudeStatusLinePaths(f.clone).local;
    mkdirSync(dirname(local), { recursive: true });
    writeFileSync(local, JSON.stringify({ hooks: { Stop: [] } }));
    const options = effectOptions(() => undefined, false);
    expect(syncClaudeStatusLine({ ...f.context, options })).toEqual({ changed: true, disabled: null });
    expect(json(local).statusLine).toEqual({ type: "command", command: claudeStatusLinePaths(f.clone).wrapper, padding: 2 });
    const gitCalled = join(f.root, "git-called");
    writeFileSync(join(f.root, "bin/git"), `#!/bin/sh\ntouch "${gitCalled}"\nexit 1\n`, { mode: 0o700 });
    const payload = `{"session_id":"s1","rate_limits":{}}\nsecond line\n`;
    const result = f.run(payload);
    expect(result.stdout).toBe(`owner:{"session_id":"s1","rate_limits":{}}|second line\n`);
    expect(result.stderr).toContain("owner-stderr");
    expect(result.status).toBe(7);
    await f.settled();
    expect(readFileSync(f.received, "utf8")).toBe(payload);
    expect(existsSync(gitCalled)).toBe(false);
    const repeat = effectOptions(() => undefined, false);
    syncClaudeStatusLine({ ...f.context, options: repeat });
    expect(repeat.changes).toEqual([]);
    expect(inspectClaudeStatusLine(f.context).kind).toBe("current");
    // The owner's effective command moved: report drift, never keep running the old one silently.
    writeFileSync(join(f.home, ".claude", "settings.json"), JSON.stringify({ statusLine: { type: "command", command: "echo new" } }));
    expect(inspectClaudeStatusLine(f.context).kind).toBe("modified");
    expect(removeClaudeStatusLine({ clone: f.clone, options: effectOptions(() => undefined, false) })).toEqual({ changed: true, kept: false });
    expect(json(local)).toEqual({ hooks: { Stop: [] } });
    expect(existsSync(claudeStatusLinePaths(f.clone).wrapper)).toBe(false);
  });

  it("kills and reaps a receiver that never finishes, one at a time, without touching owner output", async () => {
    const f = teeFixture();
    writeFileSync(join(f.home, ".claude", "settings.json"), JSON.stringify({ statusLine: { type: "command", command: "echo shown" } }));
    const pids = join(f.root, "receiver-pids");
    writeFileSync(f.cliEntry, `require("fs").appendFileSync(${JSON.stringify(pids)}, process.pid + "\\n"); setInterval(() => {}, 1000);\n`);
    syncClaudeStatusLine({ ...f.context, options: effectOptions(() => undefined, false) });
    const lock = join(f.clone, ".claude", "coord-statusline.lock");
    const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
    const wait = async (condition: () => boolean, ms: number): Promise<void> => {
      for (const until = Date.now() + ms; !condition() && Date.now() < until;) await new Promise((resolve) => setTimeout(resolve, 50));
    };
    expect(f.run("{}\n")).toMatchObject({ stdout: "shown\n", status: 0 });
    await wait(() => existsSync(pids), 3_000);
    expect(f.run("{}\n")).toMatchObject({ stdout: "shown\n", status: 0 }); // no second receiver while one holds the lock
    const pid = Number(readFileSync(pids, "utf8").trim());
    expect(readFileSync(pids, "utf8").trim().split("\n")).toHaveLength(1);
    await wait(() => !alive(pid) && !existsSync(lock), 8_000);
    expect(alive(pid)).toBe(false);
    expect(existsSync(lock)).toBe(false);
  }, 15_000);

  it("prints nothing without an owner command and disables itself when precedence is not provable", async () => {
    const f = teeFixture();
    const dry = effectOptions(() => undefined, true);
    syncClaudeStatusLine({ ...f.context, options: dry });
    expect(dry.changes).toHaveLength(1);
    expect(existsSync(claudeStatusLinePaths(f.clone).local)).toBe(false);
    syncClaudeStatusLine({ ...f.context, options: effectOptions(() => undefined, false) });
    const quiet = f.run("{}\n");
    await f.settled();
    expect(quiet.stdout).toBe("");
    expect(quiet.status).toBe(0);

    const managed = join(f.root, "managed-settings.json");
    writeFileSync(managed, JSON.stringify({ statusLine: { type: "command", command: "managed" } }));
    const other = fixture();
    const shadowed = syncClaudeStatusLine({ ...f.context, clone: other.clone, managedSettings: [managed], options: effectOptions(() => undefined, false) });
    expect(shadowed.disabled).toMatch(/managed settings/);
    expect(existsSync(claudeStatusLinePaths(other.clone).local)).toBe(false);
    const launcher = join(other.clone, "start-claude.sh");
    writeFileSync(launcher, "exec claude --settings /elsewhere.json\n");
    expect(syncClaudeStatusLine({ ...f.context, clone: other.clone, launcher, options: effectOptions(() => undefined, false) }).disabled)
      .toMatch(/--settings/);

    // An owner edit after installation wins, and uninstall leaves it alone.
    const local = claudeStatusLinePaths(f.clone).local;
    writeFileSync(local, JSON.stringify({ statusLine: { type: "command", command: "mine" } }));
    expect(syncClaudeStatusLine({ ...f.context, options: effectOptions(() => undefined, false) }).disabled).toMatch(/owner replaced/);
    expect(removeClaudeStatusLine({ clone: f.clone, options: effectOptions(() => undefined, false) })).toEqual({ changed: false, kept: true });
    expect(json(local).statusLine).toEqual({ type: "command", command: "mine" });
  });
});
