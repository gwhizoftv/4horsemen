import { symlinkSync, utimesSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import { effectOptions } from "../src/setupWorkspace.js";
import { ensureBuilt, git } from "./support/workspaceFixture.js";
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
    const input = { agent: "cursor", clone, cliEntry, options: effectOptions(() => undefined, false) };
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
    // Use the real installed inventory helper beside the stand-in CLI.
    symlinkSync(join(dirname(ensureBuilt()), "gitExec.js"), join(dirname(base.cliEntry), "gitExec.js"));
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
    // Cleanup follows the lock decision, even when no receiver starts and no lock appears.
    const waitForCleanup = async (): Promise<void> => {
      await expect.poll(() => readdirSync(base.root).filter(name => name.startsWith("coord-claude-statusline.")),
        { timeout: 5000 }).toEqual([]);
    };
    const settled = async (): Promise<void> => {
      await waitForCleanup();
      await expect.poll(() => existsSync(claudeStatusLinePaths(base.clone).lock), { timeout: 5000 }).toBe(false);
    };
    return { ...base, home, received, owner, context, run, waitForCleanup, settled };
  };

  it("returns owner output without waiting for the Git inventory", async () => {
    const f = teeFixture();
    git(f.clone, "init", "-q");
    writeFileSync(join(f.home, ".claude/settings.json"), JSON.stringify({ statusLine: { command: f.owner } }));
    syncClaudeStatusLine({ ...f.context, options: effectOptions(() => undefined, false) });
    // Block Git until the wrapper has returned. Bound the wait so a synchronous regression fails cleanly.
    writeFileSync(join(f.root, "bin/git"), `#!/bin/sh
echo checking >state
i=0
while [ ! -e release ] && [ "$i" -lt 100 ]; do sleep 0.025; i=$((i+1)); done
echo finished >state
exit 1
`, { mode: 0o700 });
    const state = join(f.clone, "state");
    try {
      expect(f.run("first\nsecond\n")).toMatchObject({
        status: 7, stdout: "owner:first|second\n", stderr: "owner-stderr\n"
      });
      await expect.poll(() => readFileSync(state, "utf8").trim(), { timeout: 5000 }).toBe("checking");
    } finally {
      writeFileSync(join(f.clone, "release"), "");
      await f.waitForCleanup();
    }
    expect(readFileSync(state, "utf8").trim()).toBe("finished");
    expect(existsSync(f.received)).toBe(false);
  });

  it.each(["owner.txt", "pid", "payload"])("protects tracked %s during stale lock recovery", async name => {
    const f = teeFixture();
    const paths = claudeStatusLinePaths(f.clone);
    const input = { ...f.context, options: effectOptions(() => undefined, false) };
    git(f.clone, "init", "-q");
    writeFileSync(join(f.home, ".claude/settings.json"), JSON.stringify({ statusLine: { command: "echo shown" } }));
    expect(syncClaudeStatusLine(input).changed).toBe(true);
    mkdirSync(paths.lock);
    const child = join(paths.lock, name);
    writeFileSync(child, "owned");
    git(f.clone, "add", "-f", "--", child);
    const index = git(f.clone, "ls-files", "-sv");
    expect(inspectClaudeStatusLine(input)).toMatchObject({ kind: "tracked", path: `.claude/coord-statusline.lock/${name}` });
    expect(syncClaudeStatusLine({ ...input, cliEntry: "updated" }).disabled).toContain("telemetry is skipped");
    expect(removeClaudeStatusLine(input).changed).toBe(false);
    const stale = new Date(Date.now() - 300_000);
    utimesSync(paths.lock, stale, stale);
    expect(f.run("{}")).toMatchObject({ status: 0, stdout: "shown\n", stderr: "" });
    await f.waitForCleanup();
    expect(git(f.clone, "ls-files", "-sv")).toBe(index);
    expect(readFileSync(child, "utf8")).toBe("owned");
    expect(existsSync(paths.wrapper)).toBe(true);
    expect(syncAgentLifecycleHooks({ ...input, agent: "claude" }).changed).toBe(true);
  });

  it("does not recreate a lock payload staged for deletion or send telemetry", async () => {
    const f = teeFixture();
    const { lock } = claudeStatusLinePaths(f.clone);
    const input = { ...f.context, options: effectOptions(() => undefined, false) };
    git(f.clone, "init", "-q");
    writeFileSync(join(f.home, ".claude/settings.json"), JSON.stringify({ statusLine: { command: f.owner } }));
    expect(syncClaudeStatusLine(input).changed).toBe(true);
    const child = join(lock, "payload");
    mkdirSync(lock);
    writeFileSync(child, "owner data");
    git(f.clone, "add", "-f", "--", child);
    git(f.clone, "commit", "-qm", "track lock payload");
    git(f.clone, "rm", "-q", "--", child);
    const index = git(f.clone, "ls-files", "-sv");
    expect(existsSync(lock)).toBe(false);
    expect(syncClaudeStatusLine(input).disabled).toContain("telemetry is skipped");

    expect(f.run("first\nsecond\n")).toMatchObject({
      status: 7, stdout: "owner:first|second\n", stderr: "owner-stderr\n"
    });
    await f.waitForCleanup();
    expect(existsSync(lock)).toBe(false);
    expect(existsSync(f.received)).toBe(false);
    expect(git(f.clone, "ls-files", "-sv")).toBe(index);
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
    const stale = new Date(Date.now() - 300_000);
    utimesSync(paths.lock, stale, stale);
    expect(f.run("{}").status).toBe(0);
    await f.settled();
    git(f.clone, "add", "-f", "--", paths.local);
    expect(syncClaudeStatusLine(input).disabled).toContain("Native hooks and signals are skipped");
    writeFileSync(join(f.clone, ".git/index"), "broken");
    expect(() => inspectClaudeStatusLine(input)).toThrow(/tracked paths/);
    expect(f.run("{}")).toMatchObject({ status: 0, stdout: "", stderr: "" });
    await f.waitForCleanup();
    expect(existsSync(paths.lock)).toBe(false);
    expect(existsSync(f.received)).toBe(false);
  });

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
    await f.waitForCleanup();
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
