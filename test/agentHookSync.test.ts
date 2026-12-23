import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AGENT_LIFECYCLE_HOOK_MARKER,
  agentLifecycleHookPath,
  inspectAgentLifecycleHooks,
  removeAgentLifecycleHooks,
  renderShellGuardHookCommand,
  removeAntigravityStatusLine,
  syncAgentLifecycleHooks,
  syncAntigravityStatusLine
} from "../src/agentHookSync.js";
import { findTrackedPath } from "../src/gitExec.js";
import { effectOptions } from "../src/setupWorkspace.js";
import { spawnSync } from "node:child_process";
import { chmodSync } from "node:fs";
import {
  claudeStatusLinePaths,
  inspectClaudeStatusLine,
  removeClaudeStatusLine,
  syncClaudeStatusLine
} from "../src/claudeStatusLine.js";
import { git } from "./support/workspaceFixture.js";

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
  it.each(["codex", "claude", "cursor", "antigravity"] as const)("installs %s guard shape and preserves co-located owner handlers", (agent) => {
    const { clone, cliEntry } = fixture();
    const path = agentLifecycleHookPath(clone, agent)!;
    const options = effectOptions(() => undefined, false);
    syncAgentLifecycleHooks({ clone, agent, cliEntry, options });
    const document = json(path);
    const events = (agent === "antigravity" ? document["coord-agent-lifecycle"] : document.hooks) as Record<string, unknown[]>;
    const event = agent === "cursor" ? "beforeShellExecution" : "PreToolUse";
    const group = events[event]![0] as { matcher?: string; hooks?: unknown[]; command?: string };
    if (agent === "cursor") {
      expect(group.command).toContain("git-guard"); events[event]!.push({ command: "owner" });
    } else {
      expect(group.matcher).toBe(agent === "antigravity" ? "run_command" : "Bash");
      expect(JSON.stringify(group.hooks)).toContain("git-guard");
      group.hooks!.push({ type: "command", command: "owner" });
    }
    writeFileSync(path, JSON.stringify(document));
    syncAgentLifecycleHooks({ clone, agent, cliEntry, options });
    expect(readFileSync(path, "utf8")).toContain('"owner"');
    expect(syncAgentLifecycleHooks({ clone, agent, cliEntry, options }).changed).toBe(false);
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
    for (const event of ends) expect(hooks[event]![0]!.hooks[0]!.command).toContain(`--event '${event}'`);
    if (agent === "codex") expect(hooks).not.toHaveProperty("PostToolUseFailure");
    expect(syncAgentLifecycleHooks({ clone, agent, cliEntry, options }).changed).toBe(false);
    removeAgentLifecycleHooks({ clone, agent, options });
    expect(existsSync(path) ? readFileSync(path, "utf8") : "").not.toContain(AGENT_LIFECYCLE_HOOK_MARKER);
  });

  it.each(["codex", "claude", "cursor", "antigravity"] as const)("prefilters %s without starting Node and decodes escaped JSON through Node", (vendor) => {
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
  for (const agent of ["codex", "claude", "cursor", "antigravity"] as const) {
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

  it("installs all managed Cursor lifecycle and analytics hooks", () => {
    const { clone, cliEntry } = fixture();
    const effects = effectOptions(() => undefined, false);
    syncAgentLifecycleHooks({ clone, agent: "cursor", cliEntry, options: effects });
    const document = json(agentLifecycleHookPath(clone, "cursor")!);
    const hooks = document.hooks as Record<string, unknown[]>;
    expect(Object.keys(hooks).sort()).toEqual(
      [
        "afterAgentResponse",
        "beforeSubmitPrompt",
        "beforeShellExecution",
        "postToolUse",
        "postToolUseFailure",
        "sessionEnd",
        "sessionStart",
        "stop"
      ].sort()
    );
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
      env: { ...process.env, PATH: `${bin}:/usr/bin:/bin`, COORD_NODE: process.execPath } });
    // The receiver runs in the background; let it release its exclusion before the tree is removed.
    const settled = async (): Promise<void> => {
      for (let attempt = 0; attempt < 200 && existsSync(claudeStatusLinePaths(base.clone).lock); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    };
    return { ...base, home, received, owner, context, run, settled };
  };

  it("runs the owner's effective command on the original bytes and restores the clone layer exactly", async () => {
    const f = teeFixture();
    writeFileSync(join(f.home, ".claude", "settings.json"), JSON.stringify({ statusLine: { type: "command", command: f.owner, padding: 2 } }));
    const local = claudeStatusLinePaths(f.clone).local;
    mkdirSync(dirname(local), { recursive: true });
    writeFileSync(local, JSON.stringify({ hooks: { Stop: [] } }));
    const options = effectOptions(() => undefined, false);
    expect(syncClaudeStatusLine({ ...f.context, options })).toEqual({ changed: true, disabled: null });
    expect(json(local).statusLine).toEqual({ type: "command", command: claudeStatusLinePaths(f.clone).wrapper, padding: 2 });
    const payload = `{"session_id":"s1","rate_limits":{}}\nsecond line\n`;
    const result = f.run(payload);
    expect(result.stdout).toBe(`owner:{"session_id":"s1","rate_limits":{}}|second line\n`);
    expect(result.stderr).toContain("owner-stderr");
    expect(result.status).toBe(7);
    for (let attempt = 0; attempt < 100 && !existsSync(f.received); attempt++) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(readFileSync(f.received, "utf8")).toBe(payload);
    await f.settled();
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

  it("skips Claude status-line sync and removal when a lock descendant is git-tracked while keeping lifecycle hooks working", () => {
    const f = teeFixture();
    git(f.clone, "init", "-q", "--initial-branch=main");
    git(f.clone, "config", "user.name", "Fixture");
    git(f.clone, "config", "user.email", "fixture@example.com");
    const child = join(f.clone, ".claude", "coord-statusline.lock", "owner.txt");
    mkdirSync(dirname(child), { recursive: true });
    writeFileSync(child, "keep owner lock child\n");
    git(f.clone, "add", "-f", ".claude/coord-statusline.lock/owner.txt");
    git(f.clone, "commit", "-qm", "track lock child");

    const logs: string[] = [];
    const options = effectOptions((line) => logs.push(line), false);
    expect(syncAgentLifecycleHooks({ clone: f.clone, agent: "claude", cliEntry: f.cliEntry, options }).changed).toBe(true);
    expect(syncClaudeStatusLine({ ...f.context, options })).toMatchObject({
      changed: false,
      disabled: null,
      skippedTracked: { trackedPath: ".claude/coord-statusline.lock/owner.txt", scope: "sidecar" }
    });
    expect(logs.join("")).toContain(".claude/coord-statusline.lock/owner.txt");
    expect(inspectClaudeStatusLine(f.context)).toMatchObject({
      kind: "tracked",
      trackedPath: ".claude/coord-statusline.lock/owner.txt",
      scope: "sidecar"
    });
    expect(existsSync(claudeStatusLinePaths(f.clone).wrapper)).toBe(false);

    expect(removeClaudeStatusLine({ clone: f.clone, options: effectOptions(() => undefined, false) })).toMatchObject({
      changed: false,
      kept: false,
      skippedTracked: { trackedPath: ".claude/coord-statusline.lock/owner.txt", scope: "sidecar" }
    });
    expect(readFileSync(child, "utf8")).toBe("keep owner lock child\n");
    expect(git(f.clone, "status", "--porcelain")).toBe("");
  });
});

describe("git-tracked hook file preservation", () => {
  const initGit = (dir: string) => {
    git(dir, "init", "-q", "--initial-branch=main");
    git(dir, "config", "user.name", "Fixture");
    git(dir, "config", "user.email", "fixture@example.com");
  };

  it.each([
    ["codex", ".codex/HOOKS.JSON"],
    ["claude", ".claude/SETTINGS.LOCAL.JSON"],
    ["cursor", ".cursor/HOOKS.JSON"],
    ["antigravity", ".agents/HOOKS.JSON"]
  ] as const)("skips and preserves tracked %s (%s) across unborn index, HEAD-only removal, invalid JSON, and post-install tracking", (agent, trackedAlias) => {
    const { clone, cliEntry } = fixture();
    initGit(clone);

    // Unborn branch: staged index-only invalid JSON must be skipped untouched.
    const aliasPath = join(clone, trackedAlias);
    mkdirSync(dirname(aliasPath), { recursive: true });
    writeFileSync(aliasPath, "{ not valid json\n");
    git(clone, "add", "-f", trackedAlias);
    const logs: string[] = [];
    const syncEffects = effectOptions((line) => logs.push(line), false);
    expect(syncAgentLifecycleHooks({ clone, agent, cliEntry, options: syncEffects })).toMatchObject({
      supported: true,
      changed: false,
      skippedTracked: trackedAlias
    });
    expect(syncEffects.changes).toEqual([]);
    expect(logs.join("")).toContain(trackedAlias);
    expect(inspectAgentLifecycleHooks({ clone, agent, cliEntry })).toMatchObject({ kind: "tracked", trackedPath: trackedAlias });
    expect(readFileSync(aliasPath, "utf8")).toBe("{ not valid json\n");

    // Commit then stage deletion (HEAD-only tracked): still skipped untouched.
    git(clone, "commit", "-qm", "track hook alias");
    git(clone, "rm", "--cached", "-q", trackedAlias);
    expect(inspectAgentLifecycleHooks({ clone, agent, cliEntry })).toMatchObject({ kind: "tracked", trackedPath: trackedAlias });
    expect(removeAgentLifecycleHooks({ clone, agent, options: effectOptions(() => undefined, false) })).toMatchObject({
      changed: false,
      kept: false,
      skippedTracked: trackedAlias
    });
    expect(readFileSync(aliasPath, "utf8")).toBe("{ not valid json\n");
  });

  it("handles realpath aliases, nested non-roots, failed inventories, and tracked paths past 1 MiB in index and HEAD", () => {
    const { root, clone, cliEntry } = fixture();
    initGit(clone);
    const aliasLink = join(root, "clone-symlink");
    symlinkSync(clone, aliasLink);

    // Nested non-root directory must not inherit parent repository's tracked files.
    const nested = join(clone, "sub");
    mkdirSync(nested);
    const codexFile = join(clone, ".codex", "hooks.json");
    mkdirSync(dirname(codexFile), { recursive: true });
    writeFileSync(codexFile, '{"owner":true}\n');
    git(clone, "add", "-f", ".codex/hooks.json");
    git(clone, "commit", "-qm", "track codex");
    expect(findTrackedPath(nested, ".codex/hooks.json")).toBeNull();
    expect(findTrackedPath(aliasLink, ".codex/hooks.json")).toBe(".codex/hooks.json");

    // Broken local .git entry fails closed without mutating owner bytes.
    const broken = join(root, "broken");
    mkdirSync(join(broken, ".codex"), { recursive: true });
    writeFileSync(join(broken, ".git"), "gitdir: /nonexistent/coord-missing-gitdir\n");
    writeFileSync(join(broken, ".codex", "hooks.json"), '{"keep":true}\n');
    expect(() => syncAgentLifecycleHooks({ clone: broken, agent: "codex", cliEntry, options: effectOptions(() => undefined, false) }))
      .toThrow(/Cannot resolve Git worktree root/);
    expect(readFileSync(join(broken, ".codex", "hooks.json"), "utf8")).toBe('{"keep":true}\n');

    // Inventory > 1 MiB: bulk-load entries sorting before a mixed-case hook path, testing index and HEAD.
    const large = join(root, "large");
    mkdirSync(large);
    initGit(large);
    const blob = spawnSync("git", ["hash-object", "-w", "--stdin"], { cwd: large, input: "x\n", encoding: "utf8" }).stdout.trim();
    const lines: string[] = [];
    // '.' (0x2e) sorts before 'a', so put padding under '!' (0x21) to sort strictly before '.codex/...'.
    for (let i = 0; i < 12_000; i += 1) {
      lines.push(`100644 ${blob}\t!pad-${String(i).padStart(5, "0")}/${"p".repeat(80)}.txt`);
    }
    lines.push(`100644 ${blob}\t.codex/HOOKS.JSON`);
    const feed = spawnSync("git", ["update-index", "--index-info"], { cwd: large, input: `${lines.join("\n")}\n`, encoding: "utf8" });
    expect(feed.status).toBe(0);
    expect(findTrackedPath(large, ".codex/hooks.json")).toBe(".codex/HOOKS.JSON");

    // Commit tree then remove only the hook from the index to test HEAD-only inventory past 1 MiB.
    git(large, "commit", "-qm", "large tree");
    git(large, "rm", "--cached", "-q", ".codex/HOOKS.JSON");
    expect(findTrackedPath(large, ".codex/hooks.json")).toBe(".codex/HOOKS.JSON");
  });
});
