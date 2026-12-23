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
import { trackedPaths } from "../src/gitExec.js";
import { effectOptions } from "../src/setupWorkspace.js";
import { git } from "./support/workspaceFixture.js";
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

const initRepository = (path: string): void => {
  git(path, "init", "-q", "--initial-branch=main");
  git(path, "config", "user.name", "Fixture");
  git(path, "config", "user.email", "fixture@example.com");
};

describe("tracked hook files", () => {
  const hook = ".codex/hooks.json";
  const track = (clone: string, path: string, text: string): void => {
    mkdirSync(dirname(join(clone, path)), { recursive: true });
    writeFileSync(join(clone, path), text);
    git(clone, "add", "-f", "--", path);
  };

  it("reads only the clone's own repository, through any path to it, and fails on a broken one", () => {
    const { root, clone } = fixture();
    initRepository(root);
    track(root, `clone/${hook}`, "{}");
    expect(trackedPaths(clone, [hook])).toEqual([]);
    expect(trackedPaths(root, [`clone/${hook}`])).toEqual([`clone/${hook}`]);
    symlinkSync(root, join(root, "alias"));
    expect(trackedPaths(join(root, "alias"), [`clone/${hook}`])).toEqual([`clone/${hook}`]);

    writeFileSync(join(clone, ".git"), "gitdir: /nowhere\n");
    const { cliEntry } = fixture();
    writeFileSync(join(clone, hook), "owner bytes");
    expect(() => syncAgentLifecycleHooks({ clone, agent: "codex", cliEntry, options: effectOptions(() => undefined, false) })).toThrow();
    expect(readFileSync(join(clone, hook), "utf8")).toBe("owner bytes");
  });

  it("counts index-only additions before the first commit, staged removals, and nothing after a broken HEAD", () => {
    const { clone } = fixture();
    initRepository(clone);
    expect(trackedPaths(clone, [hook])).toEqual([]);
    track(clone, hook, "{}");
    expect(trackedPaths(clone, [hook])).toEqual([hook]);
    git(clone, "commit", "-qm", "hooks");
    git(clone, "rm", "-q", "--cached", "--", hook);
    expect(trackedPaths(clone, [hook])).toEqual([hook]);
    git(clone, "commit", "-qm", "untrack hooks");
    expect(trackedPaths(clone, [hook])).toEqual([]);
    writeFileSync(join(clone, ".git/refs/heads/main"), `${"d".repeat(40)}\n`);
    expect(() => trackedPaths(clone, [hook])).toThrow("Cannot list HEAD");
    writeFileSync(join(clone, ".git/refs/heads/main"), "corrupt\n");
    expect(() => trackedPaths(clone, [hook])).toThrow();
  });

  it("finds a case alias past the first MiB of both the index and HEAD", () => {
    const { clone } = fixture();
    initRepository(clone);
    writeFileSync(join(clone, "blob"), "x");
    const blob = git(clone, "hash-object", "-w", "blob");
    // Leading "!" sorts the filler ahead of the hook file.
    const filler = Array.from({ length: 6000 }, (_, index) => `100644 ${blob}\t!${"f".repeat(190)}${index}`);
    execFileSync("git", ["update-index", "--index-info"], { cwd: clone, input: `${filler.join("\n")}\n100644 ${blob}\t.codex/HOOKS.json\n` });
    expect(trackedPaths(clone, [hook])).toEqual([".codex/HOOKS.json"]);
    git(clone, "commit", "-qm", "large tree");
    git(clone, "update-index", "--force-remove", ".codex/HOOKS.json");
    expect(trackedPaths(clone, [hook])).toEqual([".codex/HOOKS.json"]);
  });

  it("stops managing a file tracked after installation, even one that is now invalid JSON", () => {
    const { clone, cliEntry } = fixture();
    initRepository(clone);
    const messages: string[] = [];
    const options = effectOptions((message) => messages.push(message), false);
    expect(syncAgentLifecycleHooks({ clone, agent: "codex", cliEntry, options })).toMatchObject({ changed: true, tracked: null });
    track(clone, hook, "coord-managed-agent-lifecycle-v1 but not JSON");
    expect(syncAgentLifecycleHooks({ clone, agent: "codex", cliEntry, options })).toMatchObject({ changed: false, tracked: hook });
    expect(messages.join("")).toContain(`[WARN] codex: ${hook} is tracked`);
    expect(inspectAgentLifecycleHooks({ clone, agent: "codex", cliEntry })).toEqual({ kind: "tracked", path: hook });
    expect(removeAgentLifecycleHooks({ clone, agent: "codex", options })).toMatchObject({ changed: false, kept: true, tracked: hook });
    expect(readFileSync(join(clone, hook), "utf8")).toBe("coord-managed-agent-lifecycle-v1 but not JSON");
  });
});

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
    expect(removeClaudeStatusLine({ clone: f.clone, options: effectOptions(() => undefined, false) })).toEqual({ changed: true, kept: false, tracked: null });
    expect(json(local)).toEqual({ hooks: { Stop: [] } });
    expect(existsSync(claudeStatusLinePaths(f.clone).wrapper)).toBe(false);
  });

  it("leaves the whole tee alone when a file under its lock is tracked, while lifecycle hooks still install", () => {
    const f = teeFixture();
    initRepository(f.clone);
    const messages: string[] = [];
    const options = effectOptions((message) => messages.push(message), false);
    const child = ".claude/coord-statusline.lock/owner.txt";
    expect(syncClaudeStatusLine({ ...f.context, options }).changed).toBe(true);
    mkdirSync(dirname(join(f.clone, child)));
    writeFileSync(join(f.clone, child), "owner\n");
    git(f.clone, "add", "-f", "--", child);
    const before = readFileSync(claudeStatusLinePaths(f.clone).local, "utf8");
    expect(syncClaudeStatusLine({ ...f.context, cliEntry: join(f.root, "coord/dist/other.js"), options })).toMatchObject({ changed: false });
    expect(messages.join("")).toContain(`${child} is tracked`);
    expect(inspectClaudeStatusLine(f.context)).toEqual({ kind: "tracked", path: child, sidecarOnly: true });
    expect(removeClaudeStatusLine({ clone: f.clone, options })).toEqual({ changed: false, kept: true, tracked: child });
    expect(readFileSync(join(f.clone, child), "utf8")).toBe("owner\n");
    expect(readFileSync(claudeStatusLinePaths(f.clone).local, "utf8")).toBe(before);
    expect(syncAgentLifecycleHooks({ clone: f.clone, agent: "claude", cliEntry: f.cliEntry, options })).toMatchObject({ changed: true, tracked: null });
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
    expect(removeClaudeStatusLine({ clone: f.clone, options: effectOptions(() => undefined, false) })).toEqual({ changed: false, kept: true, tracked: null });
    expect(json(local).statusLine).toEqual({ type: "command", command: "mine" });
  });
});
