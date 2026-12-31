import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { git, repoRoot } from "./support/workspaceFixture.js";
import { syncAgentLifecycleHooks } from "../src/agentHookSync.js";
import { effectOptions, writeGitWrapper } from "../src/setupWorkspace.js";
import { containmentPolicy } from "../src/shellGuard.js";
import { observeAgentLifecycle, readAgentLifecycle } from "../src/agentLifecycle.js";
import { BareMirror } from "../src/mirror.js";
import { agentRuntimePaths } from "../src/paths.js";
import { runArgv, CoordinatorRunLoop } from "../src/runLoop.js";
import {
  cursorsStateSchema,
  dropAgent,
  mutateCursorsState,
  readCursorsState,
  readJournal,
  readStartState,
  setPaused,
  releaseHold
} from "../src/state.js";
import { agentClientManualCommand, renderNudgeText, TmuxController, WAKE_UP_TEXT, type OwnerTerminalLaunch } from "../src/tmux.js";
import type { TerminalAdapter } from "../src/terminal.js";
import { queueOwnerGuidance } from "../src/ownerControls.js";
import { createHash, randomUUID } from "node:crypto";
import { roots, fixture, IDLE_PANE, safetyFixture } from "./support/runLoopFixture.js";

describe("bounded process runner", () => {
  it("preserves ordinary results and handles bounded output and missing executables", async () => {
    const argv = [process.execPath, "-e", 'process.stdout.write("ok"); process.stderr.write("detail"); process.exitCode=3;'];
    const expected = { exitCode: 3, stdout: "ok", stderr: "detail" };
    expect(await runArgv(argv, process.cwd())).toEqual(expected);
    expect(await runArgv(argv, process.cwd(), { timeoutMs: 2_000 })).toEqual(expected);
    await expect(runArgv(["/nonexistent/coord-test-command"], process.cwd(), { timeoutMs: 50 })).rejects.toThrow();
    const output = await runArgv([process.execPath, "-e",
      'process.stdout.write("a".repeat(200000)); process.stderr.write("b".repeat(200000));'], process.cwd(), { timeoutMs: 2_000 });
    expect(output.exitCode).toBe(0);
    expect(Buffer.byteLength(output.stdout) + Buffer.byteLength(output.stderr)).toBe(64 * 1024);
  });

  it.skipIf(process.platform === "win32").each(["inherited pipes", "closed pipes"])(
    "kills installer descendants before resolving a timeout with %s", async (mode) => {
      const root = mkdtempSync(join(tmpdir(), "coord-process-timeout-"));
      roots.push(root);
      const marker = join(root, "late-write"), pids = join(root, "pids");
      const descendant = `process.on('SIGTERM',()=>{}); setTimeout(()=>require('node:fs').writeFileSync(${JSON.stringify(marker)},'alive'),2200); setInterval(()=>{},1000);`;
      const script = `const {spawn}=require('node:child_process');
        const child=spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{stdio:${JSON.stringify(mode === "inherited pipes" ? "inherit" : "ignore")}});
        require('node:fs').writeFileSync(${JSON.stringify(pids)},JSON.stringify([process.pid,child.pid]));
        ${mode === "inherited pipes" ? "process.on('SIGTERM',()=>{});" : ""}
        setInterval(()=>{},1000);`;
      const cleanup = () => {
        if (!existsSync(pids)) return;
        const [leader, child] = JSON.parse(readFileSync(pids, "utf8")) as number[];
        for (const pid of [-leader!, leader!, child!]) {
          try { process.kill(pid, "SIGKILL"); } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
          }
        }
      };
      const watchdog = setTimeout(cleanup, 5_000);
      const started = Date.now();
      try {
        const result = await runArgv([process.execPath, "-e", script], root, { timeoutMs: 400 });
        expect(result.exitCode).toBe(124);
        expect(result.stderr).toContain("Timed out after 400 ms");
        expect(Date.now() - started).toBeLessThan(3_000);
        await new Promise((resolve) => setTimeout(resolve, Math.max(0, 2_500 - (Date.now() - started))));
        expect(existsSync(marker)).toBe(false);
      } finally {
        clearTimeout(watchdog);
        cleanup();
      }
    }
  );
});

describe("owner reminders and advisory diagnostics", () => {
  it("restores and delivers through the selected adapter with one automatic reservation", async () => {
    const f = safetyFixture("codex");
    const paths = agentRuntimePaths(f.paths, "codex");
    const unused = () => { throw new Error("unexpected terminal operation"); };
    const deliveries: unknown[] = [];
    const terminal: TerminalAdapter = {
      sessionName: unused, preflight: unused, startSession: unused, stopSession: unused,
      ensureSession: async (issue, agents, assertAuthority, logs, grok) => {
        assertAuthority!();
        deliveries.push(["ensure", issue, agents.map((agent) => agent.id), logs!("codex")]);
        expect(grok?.paths).toBe(f.paths);
      },
      openOwnerAgentClients: async (issue, agents, options) => {
        options!.assertAuthority!();
        expect(options!.onlyMissing).toBe(true);
        deliveries.push(["restore", issue, agents[0]!.id]);
        return { status: "opened", count: 1, viewer: "xterm" };
      },
      target: (issue, agent) => `alternate/${issue}/${agent}`,
      inspectPane: async () => ({ alive: true, foreground: "harness", ownerTyping: false, inputOff: false }),
      capturePane: async () => IDLE_PANE,
      nudge: async (issue, agent, path, assertAuthority, id, digest, reserve) => {
        assertAuthority!();
        reserve!();
        const safety = readCursorsState(f.paths).actionSafety.codex!;
        deliveries.push(["automatic", issue, agent.id, path, id, digest, safety.sends, safety.reserved]);
        return { status: "sent", reason: "sent", stage: "complete" };
      },
      remind: async (issue, agent, text, assertAuthority, onBegin) => {
        assertAuthority!();
        onBegin!();
        deliveries.push(["owner", issue, agent.id, text]);
        return { status: "sent", reason: "sent", stage: "complete" };
      }
    };
    terminal.confirmLaunch = async () => ["codex exited. Last output: bad launcher"];
    expect(await f.makeLoop({ terminal, skipOwnerViews: true }).restoreTerminals()).toBeNull();
    expect(deliveries.splice(0)).toEqual([["ensure", 1, ["codex"], paths.terminalLogs]]);
    expect(f.messages).toContain("codex exited. Last output: bad launcher");
    const loop = f.makeLoop({ terminal });
    expect(await loop.restoreTerminals()).toEqual({ status: "opened", count: 1, viewer: "xterm" });
    const initial = await loop.runTick();
    const id = initial.agents.codex!.actionId!;
    const digest = createHash("sha256").update(readFileSync(paths.action)).digest("hex");
    expect(initial.actionSafety.codex).toMatchObject({ sends: 1, reserved: false });
    loop.reminders()[0]!.request();
    const after = await loop.runTick();
    expect(deliveries).toEqual([
      ["ensure", 1, ["codex"], paths.terminalLogs],
      ["restore", 1, "codex"],
      ["automatic", 1, "codex", paths.action, id, digest, 1, true],
      ["owner", 1, "codex", expect.stringContaining(`${id} digest ${digest}`)]
    ]);
    expect(after.actionSafety.codex).toMatchObject({ sends: 1, reserved: false });
    expect(f.ui.sends).toBe(0);
  });

  it("resolves a menu selection against the current action at dispatch", async () => {
    const f = safetyFixture("codex"), loop = f.makeLoop();
    await loop.runTick();
    const selected = loop.reminders()[0]!;
    const path = agentRuntimePaths(f.paths, "codex").action;
    const previous = readCursorsState(f.paths).agents.codex!.actionId!;
    const next = randomUUID();
    mutateCursorsState(f.paths, (state) => ({ ...state,
      agents: { ...state.agents, codex: { ...state.agents.codex!, actionId: next } }
    }));
    writeFileSync(path, readFileSync(path, "utf8").replaceAll(previous, next));
    selected.request();
    await loop.runTick();
    expect(f.ui.sends).toBe(2);
    expect(f.ui.sentTexts.at(-1)).toContain(next);
    expect(f.ui.sentTexts.at(-1)).toContain(createHash("sha256").update(readFileSync(path)).digest("hex"));
    expect(f.ui.sentTexts.at(-1)).not.toContain(previous);
  });

  it.each(["working", "queued", "background", "unknown", "session", "pause", "hold", "budget", "reserved",
    "foreground", "typing", "missing-capture", "new-hook", "observe-only"])(
    "sends an explicit owner reminder despite %s without spending automatic credit", async (scenario) => {
      const f = safetyFixture("codex"), loop = f.makeLoop();
      await loop.runTick(); f.advance(1); f.working();
      f.ui.text = "Working...\n> unfinished draft";
      if (scenario === "queued" || scenario === "background" || scenario === "unknown") observeAgentLifecycle(f.paths, "codex", {
        kind: "tool-start", eventName: "postToolUse", sessionId: "session"
      }, f.now());
      if (scenario === "session") observeAgentLifecycle(f.paths, "codex", { kind: "session-start", eventName: "SessionStart", sessionId: "new-session" }, f.now());
      if (scenario === "pause") mutateCursorsState(f.paths, (state) => setPaused(state, true, f.now()));
      if (scenario === "hold") {
        f.advance(1); f.stop();
        mutateCursorsState(f.paths, (state) => ({ ...state, paused: true, holds: [{
          id: randomUUID(), agent: "codex", actionId: state.agents.codex!.actionId!, sessionId: "session", reason: "nudge-loop",
          evidenceId: "budget", observedAt: f.now(), confidence: "unknown", resetsAt: null, retryOwner: "owner", evidence: null
        }], actionSafety: { ...state.actionSafety, codex: { ...state.actionSafety.codex!, sends: 4 } } }));
      }
      if (scenario === "budget" || scenario === "reserved") mutateCursorsState(f.paths, (state) => ({ ...state,
        actionSafety: { ...state.actionSafety, codex: { ...state.actionSafety.codex!, sends: 4, reserved: scenario === "reserved" } }
      }));
      if (scenario === "foreground") f.ui.foreground = "bash";
      if (scenario === "typing") f.ui.busy = true;
      if (scenario === "missing-capture") f.ui.failCapture = true;
      if (scenario === "new-hook") f.ui.onCapture = () => { f.working(); f.ui.onCapture = undefined; };
      const before = readCursorsState(f.paths);
      const action = readFileSync(agentRuntimePaths(f.paths, "codex").action, "utf8");
      loop.reminders()[0]!.request();
      const after = await loop.runTick({ observeOnly: scenario === "observe-only" });
      expect(f.ui.sends).toBe(2);
      expect(after.actionSafety.codex).toMatchObject({ sends: before.actionSafety.codex!.sends,
        lastSendAt: before.actionSafety.codex!.lastSendAt, reserved: before.actionSafety.codex!.reserved });
      expect(after.holds.map((hold) => hold.id)).toEqual(before.holds.map((hold) => hold.id));
      expect(after.manualPaused).toBe(before.manualPaused);
      expect(after.issueCursor).toEqual(before.issueCursor);
      expect(readFileSync(agentRuntimePaths(f.paths, "codex").action, "utf8")).toBe(action);
      expect(readJournal(f.paths)).toContainEqual(expect.objectContaining({ type: "nudged", agent: "codex",
        details: expect.objectContaining({ owner: true, outcome: "sent", messageKind: "action" }) }));
    });

  it("attempts every deliberate selection without a cooldown or automatic duplicate", async () => {
    const f = safetyFixture("codex"), loop = f.makeLoop();
    await loop.runTick(); f.advance(1); f.working();
    const before = readCursorsState(f.paths).actionSafety.codex;
    loop.reminders()[0]!.request(); loop.reminders()[0]!.request();
    await loop.runTick();
    expect(f.ui.sends).toBe(3);
    expect(readCursorsState(f.paths).actionSafety.codex).toEqual(before);
    const owner = readJournal(f.paths).filter((event) => event.details.owner === true);
    expect(owner).toHaveLength(2);
    expect(new Set(owner.map((event) => event.details.requestId)).size).toBe(2);
    await loop.runTick();
    expect(f.ui.sends).toBe(3);
  });

  it("sends a check-in for an owner selection before the first assignment, then delivers it automatically", async () => {
    const f = safetyFixture("claude"), loop = f.makeLoop();
    loop.reminders()[0]!.request();
    await loop.runTick();
    expect(f.ui.sentTexts).toEqual([WAKE_UP_TEXT]);
    expect(f.messages).toContain("[OK] claude has no outstanding action; check-in sent; terminal delivery only.");
    expect(readAgentLifecycle(f.paths).agents.claude).toMatchObject({ action: { delivery: "ordered", injectedAt: null } });
    expect(readCursorsState(f.paths).actionSafety.claude!.sends).toBe(0);
    f.ui.foreground = "bash";
    await f.tick(); // A new runner retries, but still requires automatic pane readiness.
    expect(f.ui.sends).toBe(1);
    f.ui.foreground = "harness";
    await f.tick();
    expect(f.ui.sends).toBe(2);
    expect(f.ui.sentTexts.at(-1)).toContain(readCursorsState(f.paths).agents.claude!.actionId!);
    expect(readCursorsState(f.paths).actionSafety.claude!.sends).toBe(1);
  });

  it("lists every configured agent and sends a check-in to a dropped one, even with unfinished work left in its action file", async () => {
    const { paths } = fixture();
    await new CoordinatorRunLoop(paths, { tmux: null }).runTick();
    const stale = agentRuntimePaths(paths, "claude").action, bytes = readFileSync(stale, "utf8");
    const staleId = readCursorsState(paths).agents.claude!.actionId!;
    expect(bytes).toContain(staleId);
    mutateCursorsState(paths, (state) => setPaused(dropAgent(state, "claude"), true));
    const lifecycle = readAgentLifecycle(paths);
    const sent: string[] = [], messages: string[] = [];
    const tmux = new TmuxController(async (args) => {
      if (args[0] === "display-message") return { exitCode: 0,
        stdout: args.join(" ").includes("codex") ? "1\tbash\t0\t0" : "0\tharness\t0\t0", stderr: "" };
      if (args.includes("-l")) sent.push(args[args.indexOf("-l") + 3]!);
      return { exitCode: 0, stdout: "", stderr: "" };
    }, undefined, undefined, undefined, async () => undefined);
    const loop = new CoordinatorRunLoop(paths, { tmux, log: (message) => messages.push(message) });
    const menu = loop.reminders();
    expect(menu.map((item) => item.label)).toEqual(["claude", "codex"]);
    for (const item of menu) item.request();
    await loop.runTick();
    expect(sent).toEqual([WAKE_UP_TEXT]);
    // Checked apart from the constant: this text must never restart withdrawn work.
    expect(sent[0]).toContain("Do not start or repeat an earlier action. Wait for the next coordinator assignment.");
    expect(sent[0]).not.toContain("action.md");
    expect(sent[0]).not.toContain(staleId);
    expect(messages).toContain("[WARN] codex: reminder not sent; pane-dead.");
    const owner = readJournal(paths).filter((event) => event.details.owner === true);
    expect(owner).toEqual([
      expect.objectContaining({ type: "nudged", agent: "claude", details: expect.objectContaining({ messageKind: "wake-up", outcome: "sent" }) }),
      expect.objectContaining({ type: "nudge-deferred", agent: "codex", details: expect.objectContaining({ messageKind: "action", outcome: "failed", code: "pane-dead" }) })
    ]);
    expect(owner[0]).not.toHaveProperty("actionId");
    expect(readFileSync(stale, "utf8")).toBe(bytes);
    expect(readAgentLifecycle(paths)).toEqual(lifecycle);
    expect(readCursorsState(paths).manualPaused).toBe(true);
  });

  it("resends owed work and checks in with a finished agent in the same paused poll", async () => {
    const { paths } = fixture();
    await new CoordinatorRunLoop(paths, { tmux: null }).runTick();
    const complete = agentRuntimePaths(paths, "codex").complete;
    writeFileSync(complete, "d".repeat(40));
    mutateCursorsState(paths, (state) => setPaused({ ...state, agents: { ...state.agents,
      codex: { ...state.agents.codex!, status: "waiting-peer" } } }, true));
    const before = readCursorsState(paths), lifecycle = readAgentLifecycle(paths), owed = before.agents.claude!;
    const sent: [string, string][] = [];
    const tmux = new TmuxController(async (args) => {
      if (args.includes("-l")) sent.push([args[args.indexOf("-l") + 2]!, args[args.indexOf("-l") + 3]!]);
      return { exitCode: 0, stdout: args[0] === "display-message" ? "0\tharness\t0\t0" : "", stderr: "" };
    }, undefined, undefined, undefined, async () => undefined);
    const loop = new CoordinatorRunLoop(paths, { tmux });
    for (const item of loop.reminders()) item.request();
    await loop.runTick();
    expect(sent).toEqual([
      [tmux.target(1, "claude"), renderNudgeText(agentRuntimePaths(paths, "claude").action, owed.actionId!, owed.actionDigest!, true)],
      [tmux.target(1, "codex"), WAKE_UP_TEXT]
    ]);
    const owner = readJournal(paths).filter((event) => event.details.owner === true);
    expect(owner).toMatchObject([
      { type: "nudged", agent: "claude", actionId: owed.actionId, details: { messageKind: "action", actionDigest: owed.actionDigest } },
      { type: "nudged", agent: "codex", details: { messageKind: "wake-up" } }
    ]);
    expect(owner[1]).not.toHaveProperty("actionId");
    expect(readAgentLifecycle(paths).agents.codex).toEqual(lifecycle.agents.codex);
    expect(readAgentLifecycle(paths).agents.claude!.action!.delivery).toBe("injected");
    expect(readCursorsState(paths).actionSafety).toEqual(before.actionSafety);
    expect(readFileSync(complete, "utf8")).toBe("d".repeat(40));
  });

  it("types owner guidance once while paused, in the order requested, without touching the workflow", async () => {
    const f = safetyFixture("codex"), loop = f.makeLoop();
    mutateCursorsState(f.paths, (state) => setPaused(state, true, f.now()));
    const before = readCursorsState(f.paths), lifecycle = readAgentLifecycle(f.paths);
    loop.reminders()[0]!.request("answer yes"); loop.reminders()[0]!.request();
    await loop.runTick(); await loop.runTick();
    expect(f.ui.sentTexts).toEqual(["answer yes", WAKE_UP_TEXT]);
    const owner = readJournal(f.paths).filter((event) => event.details.owner === true);
    expect(owner.map((event) => event.details.messageKind)).toEqual(["guidance", "wake-up"]);
    expect(owner[0]).not.toHaveProperty("actionId");
    expect(f.messages).toContain("[OK] Guidance sent to codex; terminal delivery only.");
    expect(readCursorsState(f.paths)).toEqual(before);
    expect(readAgentLifecycle(f.paths)).toEqual(lifecycle);
  });

  it.each(["missing-action", "mismatched-action", "accepted", "pending-completion"])(
    "sends only a check-in to an agent with %s and preserves submitted evidence", async (scenario) => {
      const f = safetyFixture("codex"), loop = f.makeLoop();
      await loop.runTick(); f.advance(1); f.working();
      const runtime = agentRuntimePaths(f.paths, "codex");
      if (scenario === "missing-action") rmSync(runtime.action);
      if (scenario === "mismatched-action") writeFileSync(runtime.action, readFileSync(runtime.action, "utf8").replaceAll(readCursorsState(f.paths).agents.codex!.actionId!, randomUUID()));
      if (scenario === "pending-completion") writeFileSync(runtime.complete, "d".repeat(40));
      mutateCursorsState(f.paths, (state) => setPaused(scenario === "accepted" ?
        { ...state, agents: { ...state.agents, codex: { ...state.agents.codex!, status: "waiting-peer" } } } : state, true, f.now()));
      const before = readCursorsState(f.paths), lifecycle = readAgentLifecycle(f.paths);
      loop.reminders()[0]!.request(); await loop.runTick();
      expect(f.ui.sends).toBe(2);
      expect(f.ui.sentTexts.at(-1)).toBe(WAKE_UP_TEXT);
      expect(readCursorsState(f.paths).agents).toEqual(before.agents);
      expect(readCursorsState(f.paths).actionSafety).toEqual(before.actionSafety);
      expect(readAgentLifecycle(f.paths)).toEqual(lifecycle);
      if (scenario === "pending-completion") expect(readFileSync(runtime.complete, "utf8")).toBe("d".repeat(40));
    });

  it.each(["before", "between-keys", "after-submit"])("reports a task change during owner delivery: %s", async (stage) => {
    const vendor = stage === "between-keys" ? "antigravity" : "codex";
    const f = safetyFixture(vendor), loop = f.makeLoop();
    await loop.runTick(); f.advance(1); f.working();
    const before = readCursorsState(f.paths).actionSafety[vendor];
    const change = () => {
      const runtime = agentRuntimePaths(f.paths, vendor);
      writeFileSync(runtime.action, readFileSync(runtime.action, "utf8") + "\nchanged\n");
    };
    if (stage === "before") f.ui.onCapture = change; else f.ui.onSend = change;
    loop.reminders()[0]!.request(); await loop.runTick();
    expect(f.ui.sends).toBe(stage === "before" ? 1 : 2);
    expect(readCursorsState(f.paths).actionSafety[vendor]).toEqual(before);
    expect(readJournal(f.paths)).toContainEqual(expect.objectContaining({ type: stage === "after-submit" ? "nudged" : "nudge-deferred",
      details: expect.objectContaining({ owner: true, outcome: stage === "before" ? "failed" : stage === "between-keys" ? "uncertain" : "sent",
        detail: expect.stringContaining("The reminder's assignment or submission changed during delivery.") }) }));
    expect(f.messages.join("\n").includes("[OK] Current action resent")).toBe(stage === "after-submit");
  });

  it.each(["completion", "finished"])("preserves owner transport success when %s arrives before tmux returns", async (change) => {
    const f = safetyFixture("codex"), loop = f.makeLoop();
    await loop.runTick(); f.advance(1); f.working();
    mutateCursorsState(f.paths, (state) => setPaused(state, true, f.now()));
    const before = readAgentLifecycle(f.paths);
    f.ui.onSend = () => {
      if (change === "completion") writeFileSync(agentRuntimePaths(f.paths, "codex").complete, "d".repeat(40));
      else mutateCursorsState(f.paths, (state) => ({ ...state, abandoned: true }));
    };
    loop.reminders()[0]!.request(); await loop.runTick();
    expect(f.ui.sends).toBe(2);
    expect(readJournal(f.paths).filter((event) => event.details.owner === true)).toEqual([
      expect.objectContaining({ type: "nudged", details: expect.objectContaining({ outcome: "sent" }) })
    ]);
    expect(readAgentLifecycle(f.paths)).toEqual(before);
    expect(f.messages.join("\n")).toContain("[OK] Current action resent to codex");
  });

  it("records each ambiguous owner attempt without charging or automatically replaying it", async () => {
    const f = safetyFixture("codex"), loop = f.makeLoop();
    await loop.runTick(); f.advance(1); f.working();
    const before = readCursorsState(f.paths).actionSafety.codex;
    f.ui.failSubmit = true;
    loop.reminders()[0]!.request(); await loop.runTick();
    loop.reminders()[0]!.request(); await loop.runTick();
    expect(f.ui.sends).toBe(3);
    expect(readCursorsState(f.paths).actionSafety.codex).toEqual(before);
    expect(readCursorsState(f.paths).holds).toEqual([]);
    expect(readJournal(f.paths).filter((event) => event.details.owner === true)).toEqual([
      expect.objectContaining({ details: expect.objectContaining({ outcome: "uncertain", detail: "connection lost" }) }),
      expect.objectContaining({ details: expect.objectContaining({ outcome: "uncertain", detail: "connection lost" }) })
    ]);
    await loop.runTick();
    expect(f.ui.sends).toBe(3);
  });

  it("keeps startup diagnostics advisory and never warns about missing Stop hooks", async () => {
    const f = safetyFixture("claude"), loop = f.makeLoop();
    await loop.reportStartup();
    await loop.reportStartup(); // the foreground run reuses the already-diagnosed startup instance
    expect(f.messages.join("\n")).toContain("runtime hook trust/activity not yet verified");
    expect(f.messages.filter((message) => message.includes("claude: runtime hook trust/activity not yet verified"))).toHaveLength(1);
    // Per-agent tmux placement is reported once, from the same startup pass.
    expect(f.messages.filter((message) => /^\[(OK|WARN)\] claude: (running in|the pane in) coord-/.test(message))).toHaveLength(1);
    await loop.runTick(); f.advance(1); f.working(); f.advance(1); f.working();
    await loop.runTick(); await loop.runTick();
    expect(f.messages.join("\n")).not.toContain("No Stop hook");
    expect(readCursorsState(f.paths).holds).toEqual([]);
    expect(readAgentLifecycle(f.paths).agents.claude).toMatchObject({ health: "healthy" });
    expect(f.ui.sends).toBe(1);

    // With a frozen matching guardReuse and no session reported yet, startup reports reuse without warning.
    const warm = safetyFixture("claude");
    const clone = mkdtempSync(join(tmpdir(), "coord-startup-guard-"));
    roots.push(clone);
    const options = effectOptions(() => undefined, false);
    writeGitWrapper({ installRoot: repoRoot, clone, options });
    syncAgentLifecycleHooks({ clone, agent: "claude", cliEntry: join(repoRoot, "dist/main.js"), options });
    const policy = containmentPolicy(clone, "claude")!;
    const start = readStartState(warm.paths);
    writeFileSync(warm.paths.start, JSON.stringify({
      ...start,
      agents: start.agents.map((agent) => ({ ...agent, root: clone })),
      guardReuse: { claude: { issue: 313, version: "claude 2.0", binding: policy.binding, verifiedAt: "2026-09-20T00:00:00.000Z" } }
    }));
    expect(readAgentLifecycle(warm.paths).agents.claude?.sessionId).toBeNull();
    await warm.makeLoop().reportStartup();
    expect(warm.messages.join("\n")).toContain("[OK] claude: Git guard active, reused from issue 313 (verified 2026-09-20T00:00:00.000Z, version claude 2.0).");
    expect(warm.messages.join("\n")).not.toContain("runtime hook trust/activity not yet verified");
  });
});

/** tmux replies for issue 1's owner views. Each opened tab attaches to its own link. */
const ownerViews = (live: readonly string[] = []) => {
  const links = new Map(live.map((id) => [id, `/dev/ttys-${id}`]));
  const ids = ["claude", "codex"];
  const row = (id: string) => `coord-1-${id}:$${ids.indexOf(id) + 1}:coord-1`;
  return {
    open: async ({ agentId }: OwnerTerminalLaunch): Promise<string> => {
      links.set(agentId, `/dev/ttys-${agentId}`);
      return `/dev/ttys-${agentId}`;
    },
    reply: (args: readonly string[]): string => {
      const id = ids.find((name) => args.some((arg) => arg.includes(`coord-1-${name}`)));
      if (args[0] === "new-session" && id !== undefined) {
        links.set(id, "");
        return `$${ids.indexOf(id) + 1}\n`;
      }
      if (args[0] === "list-windows") return "claude\ncodex\n";
      if (args[0] === "if-shell" && args[5]?.startsWith("select-window")) return `${args[3]}:0:${args[5].split(":=")[1]}\n`;
      if (args[0] === "list-sessions") {
        return ["coord-1:$0:coord-1:0", ...[...links].map(([name, tty]) => `${row(name)}:${tty === "" ? 0 : 1}`)].join("\n");
      }
      return args[0] === "list-clients" ? [...links].filter(([, tty]) => tty !== "").map(([name, tty]) => `${tty}:${row(name)}:${name}`).join("\n") : "";
    }
  };
};

describe("runner waiting and initialization", () => {
  it.each(["missing", "dead", "live"])("restores %s terminals during a hold without resuming workflow", async (pane) => {
    const { paths } = fixture();
    const start = readStartState(paths);
    const agents = start.agents.map((agent) => {
      const root = join(paths.coordRoot, "..", agent.id);
      mkdirSync(root);
      writeFileSync(join(root, agent.launcher), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      return { ...agent, root };
    });
    writeFileSync(paths.start, JSON.stringify({ ...start, agents }));
    await new CoordinatorRunLoop(paths, { tmux: null, log: () => undefined }).runTick();
    mutateCursorsState(paths, (current) => cursorsStateSchema.parse({ ...current, paused: true,
      manualPaused: pane === "missing", holds: [{
        id: "20000000-0000-4000-8000-000000000001", agent: "claude", actionId: current.agents.claude!.actionId,
        sessionId: null, reason: "delivery-uncertain", evidenceId: "fixture", observedAt: current.updatedAt,
        resetsAt: null, confidence: "unknown", retryOwner: "owner"
      }] }));
    const cursors = readFileSync(paths.cursors, "utf8");
    const actions = agents.map((agent) => readFileSync(agentRuntimePaths(paths, agent.id).action, "utf8"));
    const calls: string[][] = [];
    const opened: string[] = [];
    const views = ownerViews();
    const tmux = new TmuxController(async (args) => {
      calls.push([...args]);
      if (args[0] === "has-session") return { exitCode: pane === "missing" ? 1 : 0, stdout: "", stderr: "" };
      if (args[0] === "list-windows" && pane !== "missing") return { exitCode: 0, stdout: "control\n" + views.reply(args), stderr: "" };
      if (args[0] === "list-windows" && pane === "missing") {
        return { exitCode: 0, stdout: "control\n" + calls.filter((call) => call[0] === "new-window").map((call) => call[call.indexOf("-n") + 1]).join("\n"), stderr: "" };
      }
      if (args[0] === "display-message") return { exitCode: 0, stdout: `${pane === "dead" ? 1 : 0}\tclaude\t0\t0\n`, stderr: "" };
      return { exitCode: 0, stdout: views.reply(args), stderr: "" };
    }, null, async (launch) => { opened.push(launch.agentId); return views.open(launch); }, null, async () => undefined, null, () => []);
    const controller = new AbortController();
    const loop = new CoordinatorRunLoop(paths, { tmux, log: () => undefined, sleep: async () => { controller.abort(); },
      launchEnv: { NVM_DIR: paths.coordRoot } });
    // A failed check on the last agent must not leave the first restarted.
    const pin = join(agents.at(-1)!.root, ".nvmrc");
    writeFileSync(pin, "lts/*\n");
    if (pane !== "live") {
      await expect(loop.restoreTerminals()).rejects.toThrow("nvm install 'lts/*'");
      expect(calls.some(args => args.includes("respawn-pane") || args[0] === "new-window" || args[0] === "new-session")).toBe(false);
      expect(opened).toEqual([]);
      rmSync(pin);
    }
    const initialize = vi.spyOn(loop, "initializeEffects");
    await loop.run(controller.signal);
    expect(initialize).not.toHaveBeenCalled();
    expect(opened).toEqual(["claude", "codex"]);
    expect(calls.filter((args) => args[0] === "new-window")).toHaveLength(pane === "missing" ? 2 : 0);
    expect(calls.filter((args) => args[0] === "respawn-pane")).toHaveLength(pane === "dead" ? 2 : 0);
    expect(calls.some((args) => args[0] === "send-keys")).toBe(false);
    expect(readFileSync(paths.cursors, "utf8")).toBe(cursors);
    expect(agents.map((agent) => readFileSync(agentRuntimePaths(paths, agent.id).action, "utf8"))).toEqual(actions);
  });

  it.each(["abandoned", "completed", "dropped"])("stops terminal recovery when the issue is %s during inspection", async (change) => {
    const { paths } = fixture();
    const calls: string[] = [];
    const tmux = new TmuxController(async (args) => {
      calls.push(args[0]!);
      mutateCursorsState(paths, (state) => change === "dropped"
        ? { ...state, activeRoster: state.activeRoster.filter((agent) => agent !== "claude") }
        : { ...state, [change]: true });
      return { exitCode: 1, stdout: "", stderr: "" };
    }, null, null, null);
    const loop = new CoordinatorRunLoop(paths, { tmux, log: () => undefined });
    await expect(loop.restoreTerminals()).rejects.toThrow("Issue finished or its roster changed");
    expect(calls).toEqual(["has-session"]);
    if (change !== "dropped") {
      await expect(loop.restoreTerminals()).rejects.toThrow(change === "completed" ? "complete" : "abandoned");
      expect(calls).toEqual(["has-session"]);
    }
  });

  it("reports a failed browser launch with socket-specific fallback links while preserving the issue", async () => {
    const { paths } = fixture();
    const before = readFileSync(paths.cursors, "utf8");
    const views = ownerViews();
    const tmux = new TmuxController(async args => ({
      exitCode: 0, stderr: "", stdout: args.at(-1)?.includes("socket_path")
        ? "$1\t11\t12\tcoord-1\t/tmp/server\n" : args[0] === "display-message" ? "0\tclaude\t0\t0\n" : views.reply(args)
    }), null, null, null, async () => undefined, null, null, null, "xterm", async () => { throw Error("private"); });
    const messages: string[] = [];
    await new CoordinatorRunLoop(paths, { tmux, log: line => messages.push(line) }).restoreTerminals();
    expect(messages.join("\n")).toContain(agentClientManualCommand("coord-1", "claude", "xterm", "/tmp/server"));
    expect(messages.join("\n")).not.toContain("private");
    expect(readFileSync(paths.cursors, "utf8")).toBe(before);
  });

  it.each(["unsupported", "failed", "unlisted", "already-open"])("keeps restoring during routine state changes and reports %s owner terminals", async (status) => {
    const { paths } = fixture();
    const before = readCursorsState(paths).stateRevision;
    const views = ownerViews(status === "already-open" ? ["claude", "codex"] : []);
    const tmux = new TmuxController(async (args) => {
      mutateCursorsState(paths, (state) => state);
      if (args[0] === "display-message") return { exitCode: 0, stdout: "0\tclaude\t0\t0\n", stderr: "" };
      if (args[0] === "list-clients" && status === "unlisted") return { exitCode: 1, stdout: "", stderr: "busy" };
      return { exitCode: 0, stdout: views.reply(args), stderr: "" };
    }, null, status === "unsupported" ? null : async () => { throw new Error("Terminal refused"); }, null, async () => undefined);
    const messages: string[] = [];
    const loop = new CoordinatorRunLoop(paths, { tmux, log: (message) => messages.push(message) });
    await expect(loop.restoreTerminals()).resolves.toMatchObject({ status: status === "unlisted" ? "failed" : status });
    expect(readCursorsState(paths).stateRevision).toBeGreaterThan(before);
    if (status === "already-open") expect(messages.join("\n")).toContain("already open");
    else if (status === "unlisted") {
      expect(messages.join("\n")).toContain("cannot tell which views are open");
      expect(messages.join("\n")).not.toContain("Attach manually");
    } else {
      expect(messages.join("\n")).toContain(status === "failed" ? "Terminal refused" : "unavailable on this platform");
      for (const agent of ["claude", "codex"]) {
        if (status === "failed") expect(messages.join("\n")).toContain(`${agent}: Terminal refused`);
        expect(messages.join("\n")).toContain(agentClientManualCommand("coord-1", agent));
      }
    }
  });

  it("opens no more views when the issue finishes while one is being prepared", async () => {
    const { paths } = fixture();
    const views = ownerViews();
    const opened: string[] = [];
    const calls: string[][] = [];
    const tmux = new TmuxController(async (args) => {
      calls.push([...args]);
      if (args[0] === "display-message") return { exitCode: 0, stdout: "0\tclaude\t0\t0\n", stderr: "" };
      const stdout = views.reply(args);
      if (args[0] === "new-session") mutateCursorsState(paths, (state) => ({ ...state, completed: true }));
      return { exitCode: 0, stdout, stderr: "" };
    }, null, async (launch) => { opened.push(launch.agentId); return views.open(launch); }, null, async () => undefined);
    await expect(new CoordinatorRunLoop(paths, { tmux, log: () => undefined }).restoreTerminals()).rejects.toThrow("Issue finished");
    expect(opened).toEqual([]);
    // Only the link this attempt created is removed, and only while unused.
    expect(calls.at(-1)).toEqual(["if-shell", "-F", "-t", "$1", "#{&&:#{==:#{session_id},$1},#{!=:#{session_attached},0}}",
      "set-option -t $1 destroy-unattached on ; display-message -p attached", "if-shell -F -t $1 '#{&&:#{==:#{session_id},$1},#{==:#{session_attached},0}}' 'kill-session -t $1'"]);
  });

  it("freezes advice before the first recipient and keeps it across partial preparation, restart and reissue", async () => {
    const { paths } = fixture();
    queueOwnerGuidance(paths, "Cohort advice");
    const mirror = new BareMirror(paths.mirror, "/origin.git", async () => ({ exitCode: 0, stdout: Buffer.alloc(0), stderr: "" }));
    let count = 0;
    const loop = new CoordinatorRunLoop(paths, { mirror, tmux: null, log: () => undefined, actionId: () => {
      if (++count === 2) queueOwnerGuidance(paths, "Next cohort only");
      return `10000000-0000-4000-8000-${String(count).padStart(12, "0")}`;
    } });
    await loop.runTick(); // concurrent advice invalidates the second preparation's CAS
    expect(readCursorsState(paths).agents.codex!.actionId).toBeNull();
    const restarted = new CoordinatorRunLoop(paths, { mirror, tmux: null, log: () => undefined });
    await restarted.runTick();
    for (const agent of ["claude", "codex"]) {
      const text = readFileSync(agentRuntimePaths(paths, agent).action, "utf8");
      expect(text).toContain("- Cohort advice");
      expect(text).not.toContain("Next cohort only");
    }
    const actionId = readCursorsState(paths).agents.codex!.actionId;
    writeFileSync(agentRuntimePaths(paths, "codex").complete, "malformed\n");
    await restarted.runTick();
    expect(readCursorsState(paths).agents.codex!.actionId).toBe(actionId);
    expect(readFileSync(agentRuntimePaths(paths, "codex").action, "utf8")).toContain("- Cohort advice");
    expect(readCursorsState(paths).ownerGuidance!.pending.map((entry) => entry.text)).toEqual(["Next cohort only"]);
    expect(readJournal(paths).filter((entry) => entry.type === "owner-guidance-bound")).toHaveLength(1);
    expect(readJournal(paths).filter((entry) => entry.type === "owner-guidance-queued")).toHaveLength(2);
    mutateCursorsState(paths, (current) => cursorsStateSchema.parse({ ...current,
      accepted: current.activeRoster.map((agent) => ({ stepId: "R2.plan", agent, round: null,
        submissionSha: "c".repeat(40), path: ".plans/issue-1/plan.md", approvedPaths: ["src/main.ts"], acceptedAt: current.updatedAt })),
      agents: Object.fromEntries(current.activeRoster.map((agent) => [agent,
        { ...current.agents[agent], status: "waiting-peer", actionId: null, submissionSha: null, outstanding: [] }]))
    }));
    await restarted.runTick();
    expect(readCursorsState(paths).issueCursor.stepId).toBe("R3.review");
    for (const agent of ["claude", "codex"]) {
      const text = readFileSync(agentRuntimePaths(paths, agent).action, "utf8");
      expect(text).toContain("- Next cohort only");
      expect(text).not.toContain("- Cohort advice");
    }
    expect(readCursorsState(paths).ownerGuidance!.pending).toEqual([]);
  });

  it("does not tick after an abort during slow initialization", async () => {
    const { paths } = fixture();
    const controller = new AbortController();
    const mirror = new BareMirror(paths.mirror, "/origin.git", async () => ({ exitCode: 0, stdout: Buffer.alloc(0), stderr: "" }));
    const loop = new CoordinatorRunLoop(paths, { mirror, tmux: null, log: () => undefined });
    loop.initializeEffects = async () => { controller.abort(); };
    const tick = vi.spyOn(loop, "runTick");
    await loop.run(controller.signal);
    expect(tick).not.toHaveBeenCalled();
  });

  it.each([false, true])("cancels poll waiting immediately with injected sleep=%s and never starts another tick", async (injected) => {
    vi.useFakeTimers();
    try {
      const { paths } = fixture();
      mutateCursorsState(paths, (current) => setPaused(current, true));
      const controller = new AbortController();
      const loop = new CoordinatorRunLoop(paths, { tmux: null, log: () => undefined,
        ...(injected ? { sleep: () => new Promise<void>(() => {}) } : {}) });
      const tick = vi.spyOn(loop, "runTick");
      const running = loop.run(controller.signal);
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(injected ? 0 : 1);
      controller.abort();
      await running;
      expect(vi.getTimerCount()).toBe(0);
      expect(tick).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it.each(["manual", "hold"])("waits through a %s pause and continues in the same runner after release", async (kind) => {
    const f = safetyFixture("claude");
    await f.tick();
    mutateCursorsState(f.paths, (current) => kind === "manual" ? setPaused(current, true, f.now()) :
      cursorsStateSchema.parse({ ...current, paused: true, holds: [{
        id: "20000000-0000-4000-8000-000000000001", agent: "claude", actionId: current.agents.claude!.actionId,
        sessionId: null, reason: "unobservable", evidenceId: "legacy", observedAt: f.now(), resetsAt: null,
        confidence: "unknown", retryOwner: "owner"
      }] }));
    const journal = readFileSync(f.paths.journal, "utf8");
    let initializations = 0;
    let sleeps = 0;
    const mirror = new BareMirror(f.paths.mirror, "/origin.git", async (args) => {
      if (args[0] === "init") initializations++;
      return { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" };
    });
    await f.makeLoop({ tmux: null, mirror, sleep: async (ms) => {
      expect(ms).toBe(readStartState(f.paths).pollIntervalMs);
      sleeps++;
      if (sleeps <= 2) {
        expect(initializations).toBe(0);
        expect(f.ui.sends).toBe(1);
        expect(readFileSync(f.paths.journal, "utf8")).toBe(journal);
      }
      if (sleeps === 2) mutateCursorsState(f.paths, (current) => kind === "manual"
        ? setPaused(current, false, f.now()) : releaseHold(current, current.holds[0]!.id, false, f.now()));
      if (sleeps === 3) {
        expect(initializations).toBe(1);
        expect(readCursorsState(f.paths).paused).toBe(false);
        mutateCursorsState(f.paths, (current) => cursorsStateSchema.parse({ ...current,
          ...(kind === "manual" ? { completed: true } : { abandoned: true }) }));
      }
      if (sleeps > 3) throw new Error("runner did not stop at terminal state");
    } }).run();
    expect(sleeps).toBe(3);
    expect(initializations).toBe(1);
    expect(f.messages.filter((message) => message.includes("Issue 1: paused"))).toHaveLength(1);
  });

  it("defers workflow effects when an owner resumes between the initialization check and the tick", async () => {
    const { paths } = fixture();
    mutateCursorsState(paths, (current) => setPaused(current, true));
    let initializations = 0;
    let sleeps = 0;
    let ticks = 0;
    const mirror = new BareMirror(paths.mirror, "/origin.git", async (args) => {
      if (args[0] === "init") initializations++;
      return { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" };
    });
    const loop = new CoordinatorRunLoop(paths, { mirror, tmux: null, log: () => undefined, sleep: async () => {
      sleeps++;
      expect(readCursorsState(paths).paused).toBe(false);
      expect(initializations).toBe(sleeps === 1 ? 0 : 1);
      for (const agent of ["claude", "codex"]) {
        expect(existsSync(agentRuntimePaths(paths, agent).action)).toBe(sleeps !== 1);
        if (sleeps === 1) expect(readCursorsState(paths).agents[agent]!.actionId).toBeNull();
        else expect(readCursorsState(paths).agents[agent]!.actionId).not.toBeNull();
      }
      if (sleeps === 2) mutateCursorsState(paths, (current) => cursorsStateSchema.parse({ ...current, abandoned: true }));
      if (sleeps > 2) throw new Error("runner did not stop at terminal state");
    } });
    const runTick = loop.runTick.bind(loop);
    loop.runTick = async (...args) => {
      // Model another process releasing the pause after run() decides not to
      // initialize, but before the real tick reads the latest durable state.
      if (++ticks === 1) mutateCursorsState(paths, (current) => setPaused(current, false));
      return runTick(...args);
    };
    await loop.run();
    expect(sleeps).toBe(2);
    expect(ticks).toBe(2);
  });

  it.each([true, false])("reobserves initialization conflicts with paused=%s without hiding other errors", async (pauseOnConflict) => {
    const { paths } = fixture();
    let initializations = 0;
    let sleeps = 0;
    const mirror = new BareMirror(paths.mirror, "/origin.git", async (args) => {
      if (args[0] === "init" && ++initializations === 1) {
        mutateCursorsState(paths, (current) => setPaused(current, pauseOnConflict));
      }
      return { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" };
    });
    const loop = new CoordinatorRunLoop(paths, { mirror, tmux: null, log: () => undefined, sleep: async () => {
      sleeps++;
      if (sleeps === 1) {
        expect(readCursorsState(paths).paused).toBe(pauseOnConflict);
        for (const agent of ["claude", "codex"]) {
          expect(readCursorsState(paths).agents[agent]!.actionId).toBeNull();
          expect(existsSync(agentRuntimePaths(paths, agent).action)).toBe(false);
        }
        mutateCursorsState(paths, (current) => setPaused(current, false));
      } else {
        expect(initializations).toBe(2);
        expect(readCursorsState(paths).agents.codex!.actionId).not.toBeNull();
        mutateCursorsState(paths, (current) => cursorsStateSchema.parse({ ...current, abandoned: true }));
      }
    } });
    await loop.run();
    expect(sleeps).toBe(2);
    mutateCursorsState(paths, (current) => cursorsStateSchema.parse({ ...current, abandoned: false }));
    const failedMirror = new BareMirror(paths.mirror, "/origin.git", async () => { throw new Error("fatal mirror error"); });
    await expect(new CoordinatorRunLoop(paths, { mirror: failedMirror, tmux: null, log: () => undefined }).run())
      .rejects.toThrow("fatal mirror error");
  });
});

describe("effectful run loop", () => {
  it("reopens missing Terminal windows without disturbing same-branch agent WIP", async () => {
    const { paths } = fixture();
    const clone = join(paths.coordRoot, "..", "clone-claude");
    mkdirSync(clone);
    git(clone, "init", "-q", "--initial-branch=issue-1/claude");
    git(clone, "config", "user.name", "Fixture");
    git(clone, "config", "user.email", "fixture@example.com");
    writeFileSync(join(clone, "AGENTS.md"), "# product\n");
    git(clone, "add", "AGENTS.md");
    git(clone, "commit", "-qm", "initial");
    const tip = git(clone, "rev-parse", "HEAD");
    writeFileSync(join(clone, "AGENTS.md"), "# local work\n");
    writeFileSync(join(clone, "plan.md"), "unfinished plan\n");
    const start = readStartState(paths);
    writeFileSync(paths.start, JSON.stringify({ ...start,
      agents: start.agents.map((agent) => agent.id === "claude" ? { ...agent, root: clone } : agent) }));
    const launched: string[] = [];
    const messages: string[] = [];
    const views = ownerViews();
    const tmux = new TmuxController(
      async (args) => {
        if (args[0] === "display-message") return { exitCode: 0, stdout: "0\tclaude\t0\n", stderr: "" };
        return { exitCode: 0, stdout: views.reply(args), stderr: "" };
      },
      null,
      async (launch) => {
        launched.push(launch.agentId);
        return views.open(launch);
      },
      null,
      async () => undefined,
      null,
      () => []
    );
    const mirror = new BareMirror(paths.mirror, "/origin.git", async () => ({ exitCode: 0, stdout: Buffer.alloc(0), stderr: "" }));
    await new CoordinatorRunLoop(paths, { tmux, mirror, log: (message) => messages.push(message) }).initializeEffects();
    expect(launched).toEqual(["claude", "codex"]);
    expect(messages.join("\n")).toContain("Opened 2 Terminal window(s)");
    expect(readFileSync(join(clone, "plan.md"), "utf8")).toBe("unfinished plan\n");
    expect(git(clone, "rev-parse", "HEAD")).toBe(tip);
    expect(git(clone, "ls-files", "-v", "--", "AGENTS.md")).toMatch(/^H /);
    expect(readFileSync(join(clone, "AGENTS.md"), "utf8")).toBe("# local work\n");
  });
});
