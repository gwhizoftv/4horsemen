import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import {
  applyLifecycleObservation, currentDisplayEvent, observeAgentLifecycle, orderAgentAction,
  readAgentLifecycle, recordAgentReady, recordDisplayEvent, updateActionWatch
} from "../src/agentLifecycle.js";
import { BareMirror } from "../src/mirror.js";
import { agentRuntimePaths, issueRuntimePaths } from "../src/paths.js";
import { CoordinatorRunLoop } from "../src/runLoop.js";
import { readCursorsState, readStartState, writeCursorsState } from "../src/state.js";
import { ownerDecision, ownerSnapshot, projectOwner } from "../src/ownerAttention.js";
import { ownerPaneFacts, TmuxController } from "../src/tmux.js";
import { actionIdFor, fixture, safetyFixture, IDLE_PANE } from "./support/runLoopFixture.js";

const idle = ownerPaneFacts(IDLE_PANE, "codex");
const menu = "Would you like to run the following command?\n  $ cat file\n› 1. Yes, proceed (y)\n  2. No (esc)";

it.each(["```", "~~~"])("recognizes menus and live limit messages after a clipped %s block while rejecting prose and resumed output", fence => {
  const facts = (text: string) => ownerPaneFacts(text, "codex");
  expect(facts("some code\n" + fence + "\n" + menu).permission).toBe(true);
  expect(facts(fence + "\n" + menu + "\n" + fence).permission).toBe(false);
  expect(facts(menu + "\n" + fence + "\nmore output").permission).toBe(false);
  expect(facts(fence + "\nUsage limit reached").exhausted).toBe(true);
  const clipped = "const x = 1;\n" + fence + "\n";
  expect(ownerPaneFacts(clipped + "Do you want to proceed?\n❯ 1. Yes\n  2. No", "claude").permission).toBe(true);
  expect(ownerPaneFacts(clipped + "Do you trust this folder?\n❯ 1. Yes\n  2. No", "claude").permission).toBe(true);

  const limitCases: Array<[string, string, boolean]> = [
    ["antigravity", "Quota limit reached  (Google AI Pro)\n> Upgrade to AI Ultra\n  Not now\nKeyboard: ↑/↓ Navigate  enter Select", true],
    ["claude", "Usage limit reached", true],
    ["claude", "Usage limit reached · continuing automatically at 3:45pm · esc to cancel", true],
    ["claude", "⠧ Usage limit reached · continuing automatically at 3:45pm", true],
    ["claude", "│ Usage limit reached · continuing automatically at 3:45pm │", true],
    ["claude", "You've hit your Opus limit · resets 3:45pm", true],
    ["claude", "You've hit your usage limit.", true],
    ["claude", "Out of credits", true],
    ["codex", "■ You've hit your usage limit. Upgrade to Pro to continue.", true],
    ["codex", "■ Your workspace is out of credits. Purchase more to continue.", true],
    ["codex", "■ You hit your spend cap. Update limits to continue.", true],
    ["codex", "• Explored src/ownerAttention.ts\n■ You've hit your usage limit.\n› ", true],
    ["claude", "● Usage limit reached is the text Claude prints\n❯ ", false],
    ["claude", "● Claude says:\nYou've hit your usage limit. That line is prose.\n❯ ", false],
    ["claude", "> Usage limit reached\n❯ ", false],
    ["claude", "Usage limit reached\nUsage limit reset · continuing automatically\n❯ ", false],
    ["claude", "Usage limit reached\n● Continuing with the next step\n❯ ", false],
    ["claude", "Usage limit reached\n⏺ Read(src/ownerAttention.ts)\n❯ ", false],
    ["claude", "Usage limit reached\n⠧ Thinking...\n❯ ", false],
    ["codex", "■ You've hit your usage limit.\n• Explored src/ownerAttention.ts\n› ", false]
  ];
  for (const [vendor, text, expected] of limitCases) {
    expect(ownerPaneFacts(text, vendor).exhausted, `${vendor}: ${text}`).toBe(expected);
  }
});

it.each(["codex", "claude"])("requires fresh progress after a %s permission callback and respects a still-visible menu", async id => {
  const f = safetyFixture(id);
  await f.tick();
  f.advance(1); f.working();
  const cursors = readCursorsState(f.paths);
  const entry = readAgentLifecycle(f.paths).agents[id]!;
  f.advance(1);
  expect(recordDisplayEvent(f.paths, id, "permission", "session", "turn-1", f.now())).toBe(true);
  const sample = (agent: typeof entry, pane = idle) => projectOwner(id, pane, {
    cursors, entry: agent, bound: false, event: currentDisplayEvent(f.paths, id, agent)
  });
  expect(sample(entry)).toMatchObject({ status: "assigned", step: "plan" });
  expect(sample(entry, { ...idle, busy: true })).toMatchObject({ status: "assigned", step: "plan" });
  f.advance(1);
  const resumed = observeAgentLifecycle(f.paths, id, {
    kind: "tool-activity", eventName: "PostToolUse", sessionId: "session"
  }, f.now()).agents[id]!;
  expect(currentDisplayEvent(f.paths, id, resumed)?.kind).toBe("permission");
  expect(sample(resumed, ownerPaneFacts(menu, id))).toMatchObject({ status: "blocked-permission", step: "plan" });
  expect(sample(resumed)).toMatchObject({ status: "working", step: "plan" });
  expect(sample(resumed, { ...idle, busy: true })).toMatchObject({ status: "working", step: "plan" });
  expect(sample({ ...resumed, action: { ...resumed.action!, workflowCompleteAt: f.now() } }).status).toBe("idle");
  expect(sample({ ...entry, ready: { actionId: entry.action!.actionId, at: f.now() } }).status).toBe("idle");
});

it.each([
  ["codex", menu],
  ["codex", "Would you like to grant these permissions?\n› 1. Yes\n  2. No"],
  ["codex", "Would you like to send input to the existing terminal?\n› 1. Yes\n  2. No"],
  ["claude", "Do you want to create example.ts?\n❯ 1. Yes\n  2. No"],
  ["claude", "Do you want to overwrite example.ts?\n❯ 1. Yes\n  2. No"],
  ["claude", "Do you want to proceed?\n❯ 1. Yes\n  2. Yes, and don't ask again\n  3. No\nEsc to cancel"],
  ["muse", "Would you like to continue?\n> 1. Allow once\n  2. Deny"],
  ["grok", "Run this command?\n❯ 1. Yes\n  2. No"],
  ["grok", "Allow Edit?\n❯ Allow once\n  Deny"],
  ["grok", "Allow Delete?\n❯ Allow once\n  Deny"],
  ["grok", "Do you want to run this?\n❯ Allow once\n  Allow this command for the session\n  Deny"],
  ["grok", "Do you want to run this?\n❯ 1. Yes\n  2. No"]
] as const)("requires live controls for %s, including manual sessions (case %#)", (id, prompt) => {
  const sample = (text: string) => projectOwner(id, ownerPaneFacts(text, id));
  const live = sample(prompt);
  expect(live.status).toBe("blocked-permission");
  expect(live.cleared).not.toContain("blocked-permission");
  expect(sample(prompt.replace(/^[❯›>]/gm, "")).status).not.toBe("blocked-permission");
  expect(sample(prompt + "\n› \n? for shortcuts").status).not.toBe("blocked-permission");
  expect(sample(prompt.replace(/^/gm, "quoted ")).status).not.toBe("blocked-permission");
  expect(sample("Usage limit reset · continuing automatically\n❯")).toMatchObject({ status: "none", reasons: [] });
  expect(sample("Usage limit reached")).toMatchObject({ status: "stopped", reason: "usage limit", reasons: ["out-of-allowance"] });
  expect(sample("■ You've hit your usage limit.")).toMatchObject({ status: "stopped", reason: "usage limit", reasons: ["out-of-allowance"] });
  expect(sample("■ Conversation interrupted")).toMatchObject({ status: "none", reasons: [] });
  expect(projectOwner(id, { ...idle, busy: true })).toMatchObject({ status: "working", step: null });
  expect(projectOwner(id, null)).toMatchObject({ status: "none", step: null, cleared: [] });
  expect(projectOwner(id, "dead").status).toBe("gone");
});

it("shows an accepted agent as idle while its peer still owes work, never idle when quota evidence is missing", async () => {
  const { paths } = fixture();
  const { issue, issueSessionId, baselineSha, automationDigest, origin } = readStartState(paths);
  const sha = "d".repeat(40);
  const join = { protocolVersion: 1, artifact: "participation-ready", issue, issueSessionId,
    agent: "codex", baselineSha, automationDigest };
  const mirror = new BareMirror(paths.mirror, origin, async args => ({
    exitCode: 0, stderr: "", stdout: Buffer.from(args[2] === "show" ? JSON.stringify(join) : args[2] === "rev-parse" ? sha : "")
  }));
  const loop = new CoordinatorRunLoop(paths, { tmux: null, mirror, log: () => undefined });
  const ordered = await loop.runTick();
  const { actionId, actionDigest } = ordered.agents.codex!;
  observeAgentLifecycle(paths, "codex", { kind: "prompt-submitted", eventName: "UserPromptSubmit",
    sessionId: "session", turnId: "turn", actionId: actionId!, actionDigest: actionDigest! });
  observeAgentLifecycle(paths, "codex", { kind: "stopped", eventName: "Stop", sessionId: "session", turnId: "turn" });
  writeFileSync(agentRuntimePaths(paths, "codex").complete, sha);
  const cursors = await loop.runTick();
  const entry = readAgentLifecycle(paths).agents.codex!;
  const cursor = cursors.agents.codex!;
  expect(cursor).toMatchObject({ status: "waiting-peer", actionId: null, actionDigest: null, lastAcceptedActionId: actionId });
  expect(cursors.agents.claude?.status).toBe("ordered");
  expect(entry).toMatchObject({ lastEvent: "Stop", ready: null, action: { actionId, workflowCompleteAt: expect.any(String) } });
  expect(projectOwner("codex", idle, { cursors, entry, bound: false }).status).toBe("idle");

  const sample = (pane = idle) => projectOwner("codex", pane, { cursors, entry, bound: true });
  const safety = cursors.actionSafety.codex!;
  const missingQuota = () => {
    const { status, step, cleared } = sample();
    expect(status).not.toBe("idle");
    expect(step).toBe("plan");
    expect(cleared).not.toContain("out-of-allowance");
  };
  missingQuota(); // No successful quota observation yet.
  safety.resource.starts = 1;
  expect(sample().status).toBe("idle");
  expect(sample().cleared).toContain("out-of-allowance");
  expect(sample(ownerPaneFacts(menu, "codex")).status).toBe("blocked-permission");
  expect(sample({ ...idle, exhausted: true })).toMatchObject({ status: "out-of-allowance", reason: "usage limit", reasons: ["out-of-allowance"] });
  entry.sessionId = "replacement";
  missingQuota();
  entry.sessionId = "session";
  entry.ready = { actionId: actionId!, at: cursor.updatedAt };
  expect(sample().status).toBe("idle");
  safety.resource.failures = 1;
  missingQuota();
  safety.resource.failures = 0;
  safety.actionId = actionIdFor("codex", 5);
  missingQuota();
  safety.actionId = actionId!;
  cursor.status = "ordered";
  cursor.actionId = actionIdFor("codex", 6);
  expect(sample()).toMatchObject({ status: "not-started", step: "plan" });
  expect(sample().cleared).not.toContain("out-of-allowance");
});

it("distinguishes a later assignment with no quota check due from missing or failed evidence", async () => {
  const f = safetyFixture();
  await f.tick();
  f.advance(1); f.working();
  const cursors = readCursorsState(f.paths);
  const entry = readAgentLifecycle(f.paths).agents.codex!;
  const check = () => projectOwner("codex", idle, { cursors, entry, bound: true });
  const safety = cursors.actionSafety.codex!;
  expect(check()).toMatchObject({ status: "working", step: "plan" });
  expect(check().cleared).not.toContain("out-of-allowance");
  cursors.resourceBindingChecks.codex = f.now();
  expect(safety.resource.starts).toBe(0);
  expect(check()).toMatchObject({ status: "working", step: "plan" });
  expect(check().cleared).toContain("out-of-allowance");
  const initial = safety.resource;
  for (const patch of [{ starts: 1, failures: 1 }, { nextAt: f.now() }, { inFlight: "pending" }, { terminal: "ended" }]) {
    safety.resource = { ...initial, ...patch };
    expect(check()).toMatchObject({ status: "working", step: "plan" });
    expect(check().cleared).not.toContain("out-of-allowance");
  }
  safety.resource = { ...initial, starts: 1 };
  expect(check().cleared).toContain("out-of-allowance");
  delete cursors.actionSafety.codex;
  expect(check().cleared).not.toContain("out-of-allowance");
});

it("recognizes a reread step from current-session tool activity and rejects other or anonymous sessions", async () => {
  const f = safetyFixture("claude");
  const loop = f.makeLoop({ tmux: null });
  await loop.runTick();
  const cursors = readCursorsState(f.paths);
  cursors.agents.claude!.stepId = "R4.implement";
  writeCursorsState(f.paths, cursors);
  const ordered = readCursorsState(f.paths);
  const action = readAgentLifecycle(f.paths).agents.claude!.action!;
  expect(action.delivery).toBe("ordered");

  observeAgentLifecycle(f.paths, "claude", { kind: "session-start", eventName: "SessionStart", sessionId: "s1" }, f.now());
  const project = (entry = readAgentLifecycle(f.paths).agents.claude!) =>
    projectOwner("claude", idle, { cursors: ordered, entry, bound: false });

  expect(project()).toMatchObject({ status: "not-started", step: "coding" });
  f.advance(10);
  // Another session or an anonymous tool call must not count as pickup.
  observeAgentLifecycle(f.paths, "claude", { kind: "tool-activity", eventName: "PostToolUse", sessionId: "other" }, f.now());
  observeAgentLifecycle(f.paths, "claude", { kind: "tool-activity", eventName: "PostToolUse" }, f.now());
  expect(project()).toMatchObject({ status: "not-started", step: "coding" });

  // Current-session tool activity newer than orderedAt proves reread pickup.
  f.advance(10);
  observeAgentLifecycle(f.paths, "claude", { kind: "tool-activity", eventName: "PostToolUse", sessionId: "s1" }, f.now());
  expect(project()).toMatchObject({ status: "working", step: "coding" });

  // A stop after reread pickup shows stopped; newer tool activity restores working.
  f.advance(10);
  observeAgentLifecycle(f.paths, "claude", { kind: "stopped", eventName: "Stop", sessionId: "s1" }, f.now());
  expect(project()).toMatchObject({ status: "stopped", step: "coding" });
  expect(project().reason).toBeUndefined();
  f.advance(10);
  observeAgentLifecycle(f.paths, "claude", { kind: "tool-activity", eventName: "PostToolUse", sessionId: "s1" }, f.now());
  expect(project()).toMatchObject({ status: "working", step: "coding" });

  // Replacing the session clears inherited toolActivity.at so the new session starts as not-started.
  f.advance(10);
  observeAgentLifecycle(f.paths, "claude", { kind: "session-start", eventName: "SessionStart", sessionId: "s2" }, f.now());
  expect(project()).toMatchObject({ status: "not-started", step: "coding" });
});

it("keeps verifying in checking across ready, stop, pause and screen limits, and handles returned corrections", async () => {
  const f = safetyFixture("claude");
  await f.tick();
  f.advance(1); f.working();
  const actionId = readCursorsState(f.paths).agents.claude!.actionId!;
  f.advance(1);
  recordAgentReady(f.paths, "claude", actionId, f.now());
  f.advance(1);
  observeAgentLifecycle(f.paths, "claude", { kind: "stopped", eventName: "Stop", sessionId: "session", turnId: "turn-1" }, f.now());

  const base = readCursorsState(f.paths);
  const verifyingCursors = {
    ...base,
    paused: true,
    agents: { ...base.agents, claude: { ...base.agents.claude!, stepId: "R7.finalize" as const, status: "verifying" as const } }
  };
  const entry = readAgentLifecycle(f.paths).agents.claude!;
  for (const [label, pane] of [["idle", idle], ["screen limit", ownerPaneFacts("Usage limit reached\n❯", "claude")]] as const) {
    const sample = projectOwner("claude", pane, { cursors: verifyingCursors, entry, bound: false });
    expect(sample, label).toMatchObject({ status: "checking", step: "finishing", reasons: [] });
    if (label === "screen limit") expect(sample.cleared).not.toContain("out-of-allowance");
  }

  // Step returns with the same actionId and a new digest: the earlier ready receipt must not show idle.
  f.advance(10);
  const newDigest = "f".repeat(64);
  orderAgentAction(f.paths, "claude", actionId, newDigest, f.now());
  const returned = {
    ...base,
    agents: { ...base.agents, claude: { ...base.agents.claude!, stepId: "R7.finalize" as const, status: "ordered" as const, actionDigest: newDigest } }
  };
  expect(projectOwner("claude", idle, { cursors: returned, entry: readAgentLifecycle(f.paths).agents.claude!, bound: false }))
    .toMatchObject({ status: "not-started", step: "finishing" });

  // Late ready for the same action arrives after the new order, followed by a tool call and Stop: still not-started (or on-hold if paused).
  f.advance(5);
  const lateReady = { ...readAgentLifecycle(f.paths).agents.claude!, ready: { actionId, at: f.now() } };
  f.advance(1);
  const afterTool = applyLifecycleObservation(lateReady, { kind: "tool-activity", eventName: "PostToolUse", sessionId: "session" }, f.now());
  f.advance(1);
  const afterStop = applyLifecycleObservation(afterTool, { kind: "stopped", eventName: "Stop", sessionId: "session" }, f.now());
  expect(projectOwner("claude", idle, { cursors: returned, entry: afterStop, bound: false }))
    .toMatchObject({ status: "not-started", step: "finishing" });
  expect(projectOwner("claude", idle, { cursors: { ...returned, paused: true }, entry: afterStop, bound: false }))
    .toMatchObject({ status: "on-hold", step: "finishing" });

  // Fresh work on the returned order restores the step alone.
  f.advance(5);
  const workingAgain = applyLifecycleObservation(afterStop, {
    kind: "prompt-submitted", eventName: "UserPromptSubmit", sessionId: "session", turnId: "turn-2", actionId, actionDigest: newDigest
  }, f.now());
  expect(projectOwner("claude", idle, { cursors: returned, entry: workingAgain, bound: false }))
    .toMatchObject({ status: "working", step: "finishing" });
});

it("suppresses false stops for valid queued submissions in a custom mailbox and rejects invalid or stale markers", async () => {
  const f = safetyFixture("claude");
  const customCompletes = join(dirname(f.paths.coordRoot), "custom-completes");
  const start = readStartState(f.paths);
  writeFileSync(f.paths.start, JSON.stringify({ ...start, completesRoot: customCompletes }));
  await f.tick();
  f.advance(1); f.working();
  f.advance(5);
  observeAgentLifecycle(f.paths, "claude", { kind: "stopped", eventName: "Stop", sessionId: "session", turnId: "turn-1" }, f.now());

  const cursors = readCursorsState(f.paths);
  const actionId = cursors.agents.claude!.actionId!;
  const orderedAtMs = Date.parse(readAgentLifecycle(f.paths).agents.claude!.action!.orderedAt);
  const customPaths = issueRuntimePaths(f.paths.coordRoot, 1, customCompletes);
  const completeFile = agentRuntimePaths(customPaths, "claude").complete;
  mkdirSync(dirname(completeFile), { recursive: true });

  const tmux = new TmuxController(async (args) => {
    if (args[0] === "display-message") return { exitCode: 0, stdout: "0\tclaude\t0\t0\n", stderr: "" };
    if (args[0] === "capture-pane") return { exitCode: 0, stdout: IDLE_PANE, stderr: "" };
    return { exitCode: 0, stdout: "", stderr: "" };
  });
  // Pass default paths (without customCompletes) so ownerSnapshot must resolve withStoredMailbox.
  const defaultPaths = issueRuntimePaths(f.paths.coordRoot, 1);
  const runSnapshot = async () => (await ownerSnapshot(tmux, 1, [{ id: "claude", bound: false }], defaultPaths)).samples[0]!;
  const writeMarker = (content: string, mtimeMs = orderedAtMs + 5_000) => {
    writeFileSync(completeFile, content);
    utimesSync(completeFile, mtimeMs / 1000, mtimeMs / 1000);
  };

  // Git mode: valid fresh SHA prevents stopped; wrong kind, malformed, oversized, and pre-order SHA still show stopped.
  writeMarker("a".repeat(40) + "\n");
  expect(await runSnapshot()).toMatchObject({ status: "assigned", step: "plan" });
  writeMarker(`response ${actionId}\n`);
  expect(await runSnapshot()).toMatchObject({ status: "stopped", step: "plan" });
  writeMarker("not-a-sha\n");
  expect(await runSnapshot()).toMatchObject({ status: "stopped", step: "plan" });
  writeMarker("a".repeat(100) + "\n");
  expect(await runSnapshot()).toMatchObject({ status: "stopped", step: "plan" });
  writeMarker("a".repeat(40) + "\n", orderedAtMs - 1_000);
  expect(await runSnapshot()).toMatchObject({ status: "stopped", step: "plan" });

  // Response mode: matching actionId prevents stopped; another actionId or a SHA still shows stopped.
  cursors.agents.claude!.submissionMode = "response";
  cursors.agents.claude!.stepId = "R3.plan-ballot";
  writeCursorsState(f.paths, cursors);
  writeMarker(`response ${actionId}\n`);
  expect(await runSnapshot()).toMatchObject({ status: "assigned", step: "plan review" });
  writeMarker(`response ${actionIdFor("claude", 9)}\n`);
  expect(await runSnapshot()).toMatchObject({ status: "stopped", step: "plan review" });
  writeMarker("a".repeat(40) + "\n");
  expect(await runSnapshot()).toMatchObject({ status: "stopped", step: "plan review" });
});

it("handles sent stops across Antigravity status renders, later-turn failures, handoffs, pauses and lifecycle lag", async () => {
  const f = safetyFixture("antigravity");
  await f.tick();
  const cursors = readCursorsState(f.paths);
  cursors.agents.antigravity!.stepId = "R4.implement";
  writeCursorsState(f.paths, cursors);
  const current = readCursorsState(f.paths);
  const actionId = current.agents.antigravity!.actionId!;

  // Sent (injected) without acceptance or tool call -> Stop -> status-line overwrites lastEvent -> still stopped via turnEndedAt.
  f.advance(10);
  observeAgentLifecycle(f.paths, "antigravity", { kind: "status", eventName: "status-line", sessionId: "agy-1" }, f.now());
  f.advance(10);
  observeAgentLifecycle(f.paths, "antigravity", { kind: "stopped", eventName: "Stop", sessionId: "agy-1" }, f.now());
  f.advance(10);
  observeAgentLifecycle(f.paths, "antigravity", { kind: "status", eventName: "status-line", sessionId: "agy-1" }, f.now());
  const agyEntry = readAgentLifecycle(f.paths).agents.antigravity!;
  expect(agyEntry.lastEvent).toBe("status-line");
  expect(projectOwner("antigravity", idle, { cursors: current, entry: agyEntry, bound: false }))
    .toMatchObject({ status: "stopped", step: "coding" });

  // Lifecycle record lagging behind cursor (e.g. reserved R6.final-review) -> not-started.
  const reserved = {
    ...current,
    agents: {
      ...current.agents,
      antigravity: { ...current.agents.antigravity!, stepId: "R6.final-review" as const, actionId: actionIdFor("antigravity", 9), actionDigest: null, status: "idle" as const }
    }
  };
  expect(projectOwner("antigravity", idle, { cursors: reserved, entry: agyEntry, bound: false }))
    .toMatchObject({ status: "not-started", step: "code review" });

  // Ready handoff to an unsent step -> not-started (or on-hold if issue is paused).
  const nextId = actionIdFor("antigravity", 12);
  const nextDigest = "e".repeat(64);
  f.advance(10);
  orderAgentAction(f.paths, "antigravity", nextId, nextDigest, f.now());
  const nextCursors = {
    ...current,
    agents: { ...current.agents, antigravity: { ...current.agents.antigravity!, stepId: "R5.compare" as const, actionId: nextId, actionDigest: nextDigest, status: "ordered" as const } }
  };
  f.advance(1);
  recordAgentReady(f.paths, "antigravity", actionId, f.now());
  f.advance(1);
  observeAgentLifecycle(f.paths, "antigravity", { kind: "tool-activity", eventName: "PostInvocation", sessionId: "agy-1" }, f.now());
  f.advance(1);
  observeAgentLifecycle(f.paths, "antigravity", { kind: "stopped", eventName: "Stop", sessionId: "agy-1" }, f.now());
  const handoffEntry = readAgentLifecycle(f.paths).agents.antigravity!;
  expect(projectOwner("antigravity", idle, { cursors: nextCursors, entry: handoffEntry, bound: false }))
    .toMatchObject({ status: "not-started", step: "code review" });
  expect(projectOwner("antigravity", idle, { cursors: { ...nextCursors, paused: true }, entry: handoffEntry, bound: false }))
    .toMatchObject({ status: "on-hold", step: "code review" });
});

it("classifies stop reasons strictly from current evidence and clears old reasons after an ordinary prompt", async () => {
  const f = safetyFixture("claude");
  await f.tick();
  f.advance(1); f.working();
  const cursors = readCursorsState(f.paths);
  cursors.agents.claude!.stepId = "R4.implement";
  writeCursorsState(f.paths, cursors);
  const current = readCursorsState(f.paths);
  const baseEntry = readAgentLifecycle(f.paths).agents.claude!;
  const nowIso = "2026-09-22T12:05:00.000Z";
  const futureReset = "2026-09-22T15:00:00.000Z";
  const pastReset = "2026-09-22T12:04:00.000Z";

  const withLimits = (usedPercent: number, resetsAt: string | null) =>
    applyLifecycleObservation(baseEntry, {
      kind: "telemetry", eventName: "status-line", sessionId: "session",
      rateLimits: { fiveHour: { source: "claude-statusline", limitId: "five_hour", window: "five_hour", usedPercent, windowDurationMins: 300, resetsAt }, sevenDay: null }
    }, "2026-09-22T12:04:30.000Z");

  const cases: Array<[string, ReturnType<typeof applyLifecycleObservation>, string | undefined, string | undefined, string[]]> = [
    ["billing", applyLifecycleObservation(baseEntry, { kind: "failed", eventName: "StopFailure", sessionId: "session", turnId: "turn-2",
      failure: { vendor: "claude", error: "billing_error", errorDetails: null, lastAssistantMessage: null } }, nowIso), "billing", undefined, []],
    ["signed out", applyLifecycleObservation(baseEntry, { kind: "failed", eventName: "StopFailure", sessionId: "session",
      failure: { vendor: "claude", error: "authentication_failed", errorDetails: null, lastAssistantMessage: null } }, nowIso), "signed out", undefined, []],
    ["context full", applyLifecycleObservation(baseEntry, { kind: "failed", eventName: "StopFailure", sessionId: "session",
      failure: { vendor: "claude", error: "invalid_request", errorDetails: "prompt is too long", lastAssistantMessage: null } }, nowIso), "context full", undefined, []],
    ["rate limited", applyLifecycleObservation(withLimits(50, futureReset), { kind: "failed", eventName: "StopFailure", sessionId: "session",
      failure: { vendor: "claude", error: "rate_limit", errorDetails: null, lastAssistantMessage: null } }, nowIso), "rate limited", undefined, []],
    ["server error", applyLifecycleObservation(baseEntry, { kind: "failed", eventName: "StopFailure", sessionId: "session",
      failure: { vendor: "claude", error: "server_error", errorDetails: null, lastAssistantMessage: null } }, nowIso), "server error", undefined, []],
    ["unclassified", applyLifecycleObservation(baseEntry, { kind: "failed", eventName: "StopFailure", sessionId: "session",
      failure: { vendor: "claude", error: "invalid_request", errorDetails: "bad parameter", lastAssistantMessage: null } }, nowIso), undefined, undefined, []],
    ["confirmed limit with future reset", applyLifecycleObservation(withLimits(100, futureReset), { kind: "failed", eventName: "StopFailure", sessionId: "session",
      failure: { vendor: "claude", error: "rate_limit", errorDetails: null, lastAssistantMessage: null } }, nowIso), "usage limit", futureReset, ["out-of-allowance"]],
    ["confirmed limit without reset", applyLifecycleObservation(withLimits(100, null), { kind: "failed", eventName: "StopFailure", sessionId: "session",
      failure: { vendor: "claude", error: "rate_limit", errorDetails: null, lastAssistantMessage: null } }, nowIso), "usage limit", undefined, ["out-of-allowance"]],
    ["expired confirmed limit", applyLifecycleObservation(withLimits(100, pastReset), { kind: "failed", eventName: "StopFailure", sessionId: "session",
      failure: { vendor: "claude", error: "rate_limit", errorDetails: null, lastAssistantMessage: null } }, nowIso), undefined, undefined, []],
    ["model-family limit", applyLifecycleObservation(withLimits(100, futureReset), { kind: "failed", eventName: "StopFailure", sessionId: "session",
      failure: { vendor: "claude", error: "rate_limit", errorDetails: "Opus weekly limit reached", lastAssistantMessage: null } }, nowIso), "usage limit", undefined, ["out-of-allowance"]]
  ];

  const nowMs = Date.parse("2026-09-22T12:05:10.000Z");
  for (const [name, failedEntry, reason, resetsAt, reasons] of cases) {
    const sample = projectOwner("claude", idle, { cursors: current, entry: failedEntry, bound: false }, nowMs);
    expect(sample, name).toMatchObject({ status: "stopped", step: "coding", reasons });
    expect(sample.reason, name).toBe(reason);
    expect(sample.resetsAt, name).toBe(resetsAt);
  }

  // Advisory failure without an actionId on a reread step still surfaces its reason and reset time.
  const rereadBase = { ...withLimits(100, futureReset), action: { ...baseEntry.action!, delivery: "ordered" as const, acceptedAt: null, injectedAt: null, sessionId: null, turnId: null } };
  const rereadTool = applyLifecycleObservation(rereadBase, { kind: "tool-activity", eventName: "PostToolUse", sessionId: "session" }, "2026-09-22T12:04:40.000Z");
  const rereadFailed = applyLifecycleObservation(rereadTool, { kind: "failed", eventName: "StopFailure", sessionId: "session",
    failure: { vendor: "claude", error: "rate_limit", errorDetails: null, lastAssistantMessage: null } }, nowIso);
  expect(rereadFailed.lastFailure?.actionId).toBeNull();
  expect(projectOwner("claude", idle, { cursors: current, entry: rereadFailed, bound: false }, nowMs))
    .toMatchObject({ status: "stopped", step: "coding", reason: "usage limit", resetsAt: futureReset, reasons: ["out-of-allowance"] });

  // Failure -> plain owner prompt (no action UUID) -> normal Stop: working after prompt, bare stopped at end.
  const serverFailed = cases.find(([name]) => name === "server error")![1];
  const afterPlainPrompt = applyLifecycleObservation(serverFailed, {
    kind: "prompt-submitted", eventName: "UserPromptSubmit", sessionId: "session", turnId: "turn-2"
  }, "2026-09-22T12:06:00.000Z");
  expect(projectOwner("claude", idle, { cursors: current, entry: afterPlainPrompt, bound: false }, nowMs))
    .toMatchObject({ status: "working", step: "coding", reasons: [] });
  const afterNormalStop = applyLifecycleObservation(afterPlainPrompt, {
    kind: "stopped", eventName: "Stop", sessionId: "session", turnId: "turn-2"
  }, "2026-09-22T12:07:00.000Z");
  const bare = projectOwner("claude", idle, { cursors: current, entry: afterNormalStop, bound: false }, nowMs);
  expect(bare).toMatchObject({ status: "stopped", step: "coding", reasons: [] });
  expect(bare.reason).toBeUndefined();

  // Interrupt callback gives "interrupted" without raising an alert.
  expect(recordDisplayEvent(f.paths, "claude", "interrupt", "session", "turn-1", nowIso)).toBe(true);
  const event = currentDisplayEvent(f.paths, "claude", baseEntry);
  expect(projectOwner("claude", idle, { cursors: current, entry: baseEntry, bound: false, event }, nowMs))
    .toMatchObject({ status: "stopped", step: "coding", reason: "interrupted", reasons: [] });
});

it("keeps confirmed Codex quota alerts separate from stop proof and respects reset time", async () => {
  const f = safetyFixture("codex");
  await f.tick();
  f.advance(1); f.working();
  const cursors = readCursorsState(f.paths);
  cursors.agents.codex!.stepId = "R4.implement";
  const actionId = cursors.agents.codex!.actionId!;
  const futureReset = "2026-09-22T15:00:00.000Z";
  cursors.holds.push({
    id: actionIdFor("codex", 8),
    agent: "codex",
    actionId,
    sessionId: "session",
    reason: "vendor-failure",
    evidenceId: "codex-quota",
    observedAt: f.now(),
    resetsAt: futureReset,
    confidence: "exact",
    retryOwner: "owner",
    evidence: {
      vendor: "codex",
      failureClass: "usage-window",
      classConfidence: "confirmed",
      windows: [{ source: "codex-app-server", limitId: "codex", window: "primary", usedPercent: 100, windowDurationMins: 300, resetsAt: futureReset }],
      detail: null,
      episodeId: `${actionId}:codex`,
      observedAt: f.now()
    }
  });
  const entry = readAgentLifecycle(f.paths).agents.codex!;
  const nowMs = Date.parse(f.now());

  // Before Stop (and while terminal looks busy): alert with reset time, never claiming stopped.
  expect(projectOwner("codex", idle, { cursors, entry, bound: true }, nowMs))
    .toMatchObject({ status: "out-of-allowance", step: "coding", reason: "usage limit", resetsAt: futureReset, reasons: ["out-of-allowance"] });
  expect(projectOwner("codex", { ...idle, busy: true }, { cursors, entry, bound: true }, nowMs))
    .toMatchObject({ status: "out-of-allowance", step: "coding", reason: "usage limit", resetsAt: futureReset, reasons: ["out-of-allowance"] });

  // After Stop: same single alert now rendered as stopped: usage limit, resets <time>.
  f.advance(5);
  const stoppedEntry = applyLifecycleObservation(entry, { kind: "stopped", eventName: "Stop", sessionId: "session", turnId: "turn-1" }, f.now());
  expect(projectOwner("codex", idle, { cursors, entry: stoppedEntry, bound: true }, Date.parse(f.now())))
    .toMatchObject({ status: "stopped", step: "coding", reason: "usage limit", resetsAt: futureReset, reasons: ["out-of-allowance"] });
});

it("respects actual turn boundaries, stalls, and hookless quiet recovery despite failed captures", async () => {
  const f = safetyFixture();
  await f.tick();
  f.advance(1); f.working();
  const cursors = readCursorsState(f.paths);
  const entry = readAgentLifecycle(f.paths).agents.codex!;
  f.advance(1);
  const earlier = applyLifecycleObservation(entry, { kind: "tool-start", eventName: "PreToolUse", sessionId: "session" }, f.now());
  f.advance(10);
  const at = f.now();
  const stalled = { ...earlier, action: { ...entry.action!, waitReportedAt: at } };
  expect(recordDisplayEvent(f.paths, "codex", "interrupt", "session", "old", at)).toBe(false);
  expect(recordDisplayEvent(f.paths, "codex", "interrupt", "session", "turn-1", at)).toBe(true);
  const event = currentDisplayEvent(f.paths, "codex", entry);
  expect(projectOwner("codex", idle, { cursors, entry, bound: false, event })).toMatchObject({ status: "stopped", reason: "interrupted" });
  f.advance(1);

  expect(projectOwner("codex", { ...idle, busy: true }, { cursors, entry: stalled, bound: false }).status).toBe("quiet");
  const resumedStalled = applyLifecycleObservation(stalled, { kind: "tool-activity", eventName: "PostToolUse", sessionId: "session" }, f.now());
  expect(projectOwner("codex", idle, { cursors, entry: resumedStalled, bound: false }).status).toBe("working");

  for (const ended of (["Stop", "SessionEnd", "StopFailure"] as const).map(eventName =>
    applyLifecycleObservation(earlier, { eventName, sessionId: "session",
      kind: eventName === "Stop" ? "stopped" : eventName === "SessionEnd" ? "session-end" : "failed" }, at))) {
    expect(projectOwner("codex", idle, { cursors, entry: ended, bound: false }).status).toBe("stopped");
    expect(projectOwner("codex", { ...idle, busy: true }, { cursors, entry: ended, bound: false }).status).toBe("working");
    const resumed = applyLifecycleObservation(ended, { kind: "tool-activity", eventName: "PostToolUse", sessionId: "session" }, f.now());
    expect(projectOwner("codex", idle, { cursors, entry: resumed, bound: false }).status).toBe("working");
    expect(projectOwner("codex", ownerPaneFacts(menu, "codex"), { cursors, entry: ended, bound: true }).status).toBe("blocked-permission");
  }
  expect(projectOwner("codex", idle, { cursors, entry: { ...entry, ready: { actionId: entry.action!.actionId, at } }, bound: false }).status).toBe("idle");

  // Hookless agent (Grok): quiet -> failed capture (unavailable fingerprint) stays quiet -> real change clears quiet.
  const grok = safetyFixture("grok");
  await grok.tick();
  const grokCursors = readCursorsState(grok.paths);
  grokCursors.agents.grok!.stepId = "R4.implement";
  const grokAction = readAgentLifecycle(grok.paths).agents.grok!.action!;
  grok.advance(60_000);
  const quietAt = grok.now();
  updateActionWatch(grok.paths, "grok", grokAction.actionId, grokAction.actionDigest, {
    waitReportedAt: quietAt,
    watch: { checkedAt: quietAt, quietSince: grokAction.orderedAt, fingerprint: "static-1" }
  }, quietAt);
  expect(projectOwner("grok", idle, { cursors: grokCursors, entry: readAgentLifecycle(grok.paths).agents.grok!, bound: false }))
    .toMatchObject({ status: "quiet", step: "coding" });

  grok.advance(60_000);
  const failedAt = grok.now();
  updateActionWatch(grok.paths, "grok", grokAction.actionId, grokAction.actionDigest, {
    watch: { checkedAt: failedAt, quietSince: failedAt, fingerprint: `unavailable:${failedAt}` }
  }, failedAt);
  expect(projectOwner("grok", idle, { cursors: grokCursors, entry: readAgentLifecycle(grok.paths).agents.grok!, bound: false }))
    .toMatchObject({ status: "quiet", step: "coding" });

  grok.advance(60_000);
  const changedAt = grok.now();
  updateActionWatch(grok.paths, "grok", grokAction.actionId, grokAction.actionDigest, {
    watch: { checkedAt: changedAt, quietSince: changedAt, fingerprint: "changed-2" }
  }, changedAt);
  expect(projectOwner("grok", idle, { cursors: grokCursors, entry: readAgentLifecycle(grok.paths).agents.grok!, bound: false }))
    .toMatchObject({ status: "assigned", step: "coding" });
});

it("keeps step alone while owner types in a pane and includes the round heading in ownerSnapshot", async () => {
  const f = safetyFixture("claude");
  await f.tick();
  f.advance(1); f.working();
  const cursors = readCursorsState(f.paths);
  cursors.issueCursor = { stepId: "R3.plan-revise", gateId: "gate-3-selection", round: 2 };
  cursors.agents.claude!.stepId = "R3.plan-revise";
  writeCursorsState(f.paths, cursors);

  // pane_in_mode=1 reports ownerTyping=true, so ownerSnapshot passes pane=null without warning.
  const tmux = new TmuxController(async (args) => {
    if (args[0] === "display-message") return { exitCode: 0, stdout: "0\tclaude\t1\t0\n", stderr: "" };
    return { exitCode: 0, stdout: "", stderr: "" };
  }, null, null, null, undefined, "test");
  const snap = await ownerSnapshot(tmux, 1, [{ id: "claude", bound: false }], f.paths);
  expect(snap.available).toBe(true);
  expect(snap.heading).toBe("Round 3: revising the plan (pass 2)");
  expect(snap.samples[0]).toMatchObject({ status: "working", step: "plan", reasons: [] });

  // Unreadable issue gives no-data and null heading; manual mode gives null heading and none status.
  expect(projectOwner("claude", idle, null)).toMatchObject({ status: "no-data", step: null });
  const manual = await ownerSnapshot(tmux, "manual", [{ id: "claude", bound: false }]);
  expect(manual.heading).toBeNull();
  expect(manual.samples[0]).toMatchObject({ status: "none", step: null });
});

it("shows one question with a unique active author or reviser, preserving simultaneous blocks", () => {
  const { paths } = safetyFixture();
  const cursors = readCursorsState(paths);
  cursors.ownerQuestion = { id: "q", kind: "plan-revision-limit", allowedAnswers: ["retry"], createdAt: new Date().toISOString(), round: 1 };
  expect(ownerDecision(cursors)).toEqual({ id: "q", agent: null });
  cursors.derived.planSelection = { selectedAgents: ["codex"] } as NonNullable<typeof cursors.derived.planSelection>;
  const evidence = { cursors, bound: true };
  expect(projectOwner("codex", null, evidence).status).toBe("needs-decision");
  cursors.activeRoster.push("claude");
  cursors.derived.planSelection.selectedAgents.push("claude");
  expect(ownerDecision(cursors)?.agent).toBeNull();
  cursors.ownerQuestion.kind = "ballot-escalation";
  cursors.derived.implementationSelection = { reviser: "claude" } as NonNullable<typeof cursors.derived.implementationSelection>;
  expect(projectOwner("claude", "dead", evidence).reasons).toEqual(["gone", "needs-decision"]);
  cursors.ownerQuestion = null;
  expect(ownerDecision(cursors)).toBeNull();
});
