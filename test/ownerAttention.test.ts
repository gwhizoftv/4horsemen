import { utimesSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  applyLifecycleObservation, currentDisplayEvent, observeAgentLifecycle, readAgentLifecycle, recordDisplayEvent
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

it("recognizes only live whole-line limit messages at the screen tail", () => {
  const banner = "■ You've hit your usage limit. Try again later.";
  const spinner = "⠧ Usage limit reached · continuing automatically at 3:45pm";
  expect(ownerPaneFacts(spinner, "claude")).toMatchObject({ waiting: true, exhausted: true });
  for (const line of ["│ Usage limit reached · resets 3:45pm │", "⎿ You've hit your Opus limit · resets 3:45pm",
    "⚠ You've hit your usage limit.", "You've hit your usage limit.", "Out of credits", "You're out of credits"]) {
    expect(ownerPaneFacts(line, "claude").exhausted, line).toBe(true);
  }
  expect(ownerPaneFacts("│ Quota limit reached  (Google AI Pro) │\n> 1. Upgrade", "antigravity").exhausted).toBe(true);
  for (const line of ["■ Your workspace is out of credits. Contact your admin.", "You hit your spend cap.", banner]) {
    expect(ownerPaneFacts("• Explored\n" + line + "\n" + IDLE_PANE, "codex").exhausted).toBe(true);
  }
  for (const text of ["● You've hit your usage limit.", "● It can say\nYou've hit your usage limit. This is an example.",
    "> Out of credits", "Usage limit reached is just text", "Usage limit reached\nYour usage limit has reset",
    "Usage limit reached\n● I resumed", "Usage limit reached\n⠧ Working", "```\nUsage limit reached\n```"]) {
    expect(ownerPaneFacts(text, "claude").exhausted, text).toBe(false);
  }
  expect(ownerPaneFacts(banner + "\n• Explored\n" + IDLE_PANE, "codex").exhausted).toBe(false);
  expect(ownerPaneFacts("Your workspace is out of credits. This is an example.", "codex").exhausted).toBe(false);
});

const tool = { kind: "tool-activity", eventName: "PostToolUse", sessionId: "session" } as const;
const stop = { kind: "stopped", eventName: "Stop", sessionId: "session" } as const;

it("attributes unsent work to this session and distinguishes handoffs from stops", async () => {
  const f = safetyFixture("antigravity");
  const cursors = await f.tick();
  const initial = readAgentLifecycle(f.paths).agents.antigravity!;
  const sample = (entry: typeof initial) => projectOwner("antigravity", idle, { cursors, entry, bound: false });
  f.advance(1);
  const ended = applyLifecycleObservation(initial, stop, f.now());
  expect(sample(applyLifecycleObservation(ended, { kind: "status", eventName: "status-line", sessionId: "session" }, f.now())))
    .toMatchObject({ step: "plan", status: "stopped", reasons: [] });
  const ordered = { ...initial, sessionId: "session", action: { ...initial.action!, delivery: "ordered" as const, injectedAt: null } };
  for (const sessionId of ["another", undefined]) {
    expect(sample(applyLifecycleObservation(ordered, { ...tool, sessionId }, f.now())).status).toBe("not started");
  }
  const working = applyLifecycleObservation(ordered, tool, f.now());
  expect(sample(working).status).toBe("working");
  f.advance(1);
  const stopped = applyLifecycleObservation(working, stop, f.now());
  expect(sample(stopped).status).toBe("stopped");
  const handoff = { ...stopped, ready: { actionId: actionIdFor("antigravity", 8), at: f.now() } };
  expect(sample(handoff).status).toBe("not started");
  cursors.paused = true;
  expect(sample(handoff).status).toBe("on hold");
  f.advance(1);
  expect(sample(applyLifecycleObservation(stopped, tool, f.now())).status).toBe("working");
  cursors.paused = false;
  Object.assign(cursors.agents.antigravity!, { status: "idle", stepId: "R6.final-review", actionDigest: null, updatedAt: f.now() });
  expect(sample(initial)).toMatchObject({ step: "code review", status: "not started" });
});

it("keeps verification ahead of ready, pause, stop and limits, then distinguishes a same-ID correction", async () => {
  const f = safetyFixture();
  const cursors = await f.tick();
  const cursor = cursors.agents.codex!;
  cursor.status = "verifying";
  f.advance(1);
  const entry = f.stop().agents.codex!;
  const sample = (pane = idle) => projectOwner("codex", pane, { cursors, entry, bound: false });
  expect(sample().status).toBe("checking");
  entry.ready = { actionId: cursor.actionId!, at: f.now() };
  expect(sample().status).toBe("checking");
  cursors.paused = true;
  const checked = sample({ ...idle, exhausted: true });
  expect(checked).toMatchObject({ status: "checking", reasons: [] });
  expect(checked.cleared).not.toContain("out-of-allowance");
  expect(sample({ ...idle, permission: true }).status).toBe("blocked-permission");
  cursors.paused = false;
  f.advance(1);
  cursor.status = "ordered";
  cursor.actionDigest = "f".repeat(64);
  entry.action = { ...entry.action!, actionDigest: cursor.actionDigest, delivery: "ordered", injectedAt: null, orderedAt: f.now() };
  expect(sample().status).toBe("not started");
  f.advance(1);
  entry.ready.at = f.now();
  expect(sample().status).toBe("not started");
  f.advance(1);
  Object.assign(entry, applyLifecycleObservation(entry, tool, f.now()));
  expect(sample().status).toBe("working");
  f.advance(1);
  Object.assign(entry, applyLifecycleObservation(entry, stop, f.now()));
  expect(sample().status).toBe("not started");
  cursors.paused = true;
  expect(sample().status).toBe("on hold");
});

it("uses only a current matching receipt from the stored mailbox while a submission waits", async () => {
  const f = safetyFixture();
  const cursors = await f.tick();
  const cursor = cursors.agents.codex!;
  const paths = issueRuntimePaths(f.paths.coordRoot, 1);
  expect(paths.completesRoot).not.toBe(f.paths.completesRoot);
  const marker = agentRuntimePaths(f.paths, "codex").complete;
  let typing = true;
  const tmux = new TmuxController(async args => ({ exitCode: 0, stderr: "",
    stdout: args[0] === "display-message" ? "0\tharness\t" + Number(typing) + "\t0" : IDLE_PANE }));
  const snapshot = () => ownerSnapshot(tmux, 1, [{ id: "codex", bound: false }], paths);
  expect(await snapshot()).toMatchObject({ available: true, heading: "Round 1: checking agent readiness",
    samples: [{ step: "plan", status: "assigned" }] });
  typing = false;
  f.advance(1);
  f.stop();
  const check = async (text: string, status: string, offset = 1) => {
    writeFileSync(marker, text);
    const seconds = Date.parse(f.now()) / 1000 + offset;
    utimesSync(marker, seconds, seconds);
    expect((await snapshot()).samples[0].status, text).toBe(status);
  };
  const commit = "e".repeat(40);
  const response = "response " + cursor.actionId;
  await check(commit, "assigned");
  await check(commit, "stopped", -1);
  await check(response, "stopped");
  await check("not a marker", "stopped");
  await check("a".repeat(65), "stopped");
  cursor.submissionMode = "response";
  writeCursorsState(f.paths, cursors);
  await check(response, "assigned");
  await check("response " + actionIdFor("codex", 99), "stopped");
  await check(commit, "stopped");
});

it("uses the latest ending for Claude failure reasons, including across turns and reread steps", async () => {
  const f = safetyFixture("claude");
  const cursors = await f.tick();
  f.advance(1);
  f.working();
  const entry = readAgentLifecycle(f.paths).agents.claude!;
  const sample = (agent: typeof entry) => projectOwner("claude", idle, { cursors, entry: agent, bound: false }, Date.parse(f.now()));
  const fail = (agent: typeof entry, error: string, errorDetails: string | null = null) =>
    applyLifecycleObservation(agent, { kind: "failed", eventName: "StopFailure", sessionId: "session", turnId: "turn-2",
      failure: { vendor: "claude", error, errorDetails, lastAssistantMessage: null } }, f.now());
  f.advance(1);
  for (const [error, details, reason] of [
    ["billing_error", null, "billing"], ["authentication_failed", null, "signed out"],
    ["invalid_request", "prompt is too long", "context full"], ["server_error", null, "server error"],
    ["rate_limit", "Opus", "usage limit"], ["rate_limit", null, undefined], ["other", null, undefined]
  ] as const) {
    const failed = fail(entry, error, details);
    expect(failed.lastFailure?.actionId).toBeNull();
    expect(sample(failed)).toMatchObject({ status: "stopped", reason, resetsAt: undefined,
      reasons: reason === "usage limit" ? ["out-of-allowance"] : [] });
  }
  const failed = fail(entry, "server_error");
  const limited = fail(entry, "rate_limit", "Opus");
  limited.ready = { actionId: entry.action!.actionId, at: f.now() };
  cursors.agents.claude!.status = "verifying";
  expect(sample(limited)).toMatchObject({ status: "checking", reasons: [] });
  expect(sample(limited).cleared).not.toContain("out-of-allowance");
  cursors.agents.claude!.status = "ordered";
  f.advance(1);
  const prompted = applyLifecycleObservation(failed, { kind: "prompt-submitted", eventName: "UserPromptSubmit", sessionId: "session" }, f.now());
  expect(sample(prompted).status).toBe("working");
  f.advance(1);
  expect(sample(applyLifecycleObservation(prompted, stop, f.now()))).toMatchObject({ status: "stopped", reason: undefined });

  const ordered = { ...entry, action: { ...entry.action!, delivery: "ordered" as const, injectedAt: null, acceptedAt: null } };
  const working = applyLifecycleObservation(ordered, tool, f.now());
  const resetsAt = new Date(Date.parse(f.now()) + 60000).toISOString();
  for (const [usedPercent, reset, reason] of [[50, null, "rate limited"], [100, null, "usage limit"],
    [100, resetsAt, "usage limit"], [100, entry.updatedAt, undefined]] as const) {
    const read = applyLifecycleObservation(working, { kind: "telemetry", eventName: "status-line", sessionId: "session",
      rateLimits: { fiveHour: { source: "claude-statusline", limitId: "five_hour", window: "five_hour", usedPercent,
        windowDurationMins: 300, resetsAt: reset }, sevenDay: null } }, f.now());
    f.advance(1);
    expect(sample(fail(read, "rate_limit"))).toMatchObject({ status: "stopped", reason, resetsAt: reset === resetsAt ? reset : undefined,
      reasons: reason === "usage limit" ? ["out-of-allowance"] : [] });
  }
});

it("keeps a confirmed Codex hold separate from proof of a stop", async () => {
  const f = safetyFixture();
  const cursors = await f.tick();
  const entry = readAgentLifecycle(f.paths).agents.codex!;
  const resetsAt = new Date(Date.parse(f.now()) + 60000).toISOString();
  cursors.holds.push({ id: actionIdFor("codex", 99), agent: "codex", actionId: entry.action!.actionId, sessionId: null,
    reason: "vendor-wait", evidenceId: "quota", observedAt: f.now(), resetsAt, confidence: "exact", retryOwner: "owner",
    evidence: { vendor: "codex", failureClass: "usage-window", classConfidence: "confirmed", windows: [],
      episodeId: "limit", detail: null, observedAt: f.now() } });
  const sample = (agent = entry, busy = false) => projectOwner("codex", { ...idle, busy }, { cursors, entry: agent, bound: true }, Date.parse(f.now()));
  expect(sample()).toMatchObject({ status: "out-of-allowance", reasons: ["out-of-allowance"], resetsAt });
  f.advance(1);
  const ended = f.stop().agents.codex!;
  expect(sample(ended)).toMatchObject({ status: "stopped", reason: "usage limit", reasons: ["out-of-allowance"], resetsAt });
  expect(sample(ended, true)).toMatchObject({ status: "out-of-allowance", reasons: ["out-of-allowance"], resetsAt });
});

it("requires a successful changed observation to clear quiet without tool hooks", async () => {
  const f = safetyFixture("muse");
  const cursors = await f.tick();
  const entry = readAgentLifecycle(f.paths).agents.muse!;
  const status = () => projectOwner("muse", idle, { cursors, entry, bound: false }).status;
  entry.action!.waitReportedAt = f.now();
  expect(status()).toBe("quiet");
  f.advance(60000);
  entry.action!.watch = { checkedAt: f.now(), quietSince: f.now(), fingerprint: "unavailable:" + f.now() };
  expect(status()).toBe("quiet");
  f.advance(60000);
  entry.action!.watch = { checkedAt: f.now(), quietSince: f.now(), fingerprint: "changed" };
  expect(status()).toBe("assigned");
});

it.each(["```", "~~~"])("recognizes a menu after a clipped %s block but ignores completed examples", fence => {
  const facts = (text: string) => ownerPaneFacts(text, "codex");
  expect(facts("some code\n" + fence + "\n" + menu).permission).toBe(true);
  expect(facts(fence + "\n" + menu + "\n" + fence).permission).toBe(false);
  expect(facts(menu + "\n" + fence + "\nmore output").permission).toBe(false);
  expect(facts(fence + "\nUsage limit reached").exhausted).toBe(true);
  const clipped = "const x = 1;\n" + fence + "\n";
  expect(ownerPaneFacts(clipped + "Do you want to proceed?\n❯ 1. Yes\n  2. No", "claude").permission).toBe(true);
  expect(ownerPaneFacts(clipped + "Do you trust this folder?\n❯ 1. Yes\n  2. No", "claude").permission).toBe(true);
});

it.each(["codex", "claude"])("requires fresh progress after a %s permission callback and respects a still-visible menu", async id => {
  const f = safetyFixture(id);
  await f.tick();
  f.advance(1); f.working();
  const cursors = readCursorsState(f.paths);
  const entry = readAgentLifecycle(f.paths).agents[id]!;
  f.advance(1);
  expect(recordDisplayEvent(f.paths, id, "permission", "session", "turn-1", f.now())).toBe(true);
  const status = (agent: typeof entry, pane = idle) => projectOwner(id, pane, {
    cursors, entry: agent, bound: false, event: currentDisplayEvent(f.paths, id, agent)
  }).status;
  expect(status(entry)).toBe("assigned");
  expect(status(entry, { ...idle, busy: true })).toBe("assigned");
  f.advance(1);
  const resumed = observeAgentLifecycle(f.paths, id, {
    kind: "tool-activity", eventName: "PostToolUse", sessionId: "session"
  }, f.now()).agents[id]!;
  expect(currentDisplayEvent(f.paths, id, resumed)?.kind).toBe("permission");
  expect(status(resumed, ownerPaneFacts(menu, id))).toBe("blocked-permission");
  expect(status(resumed)).toBe("working");
  expect(status(resumed, { ...idle, busy: true })).toBe("working");
  expect(status({ ...resumed, action: { ...resumed.action!, workflowCompleteAt: f.now() } })).toBe("idle");
  expect(status({ ...entry, ready: { actionId: entry.action!.actionId, at: f.now() } })).toBe("idle");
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
  const status = (text: string) => projectOwner(id, ownerPaneFacts(text, id)).status;
  const live = projectOwner(id, ownerPaneFacts(prompt, id));
  expect(live.status).toBe("blocked-permission");
  expect(live.cleared).not.toContain("blocked-permission");
  expect(status(prompt.replace(/^[❯›>]/gm, ""))).not.toBe("blocked-permission");
  expect(status(prompt + "\n› \n? for shortcuts")).not.toBe("blocked-permission");
  expect(status(prompt.replace(/^/gm, "quoted "))).not.toBe("blocked-permission");
  expect(status("Usage limit reset · continuing automatically\n❯")).toBe("assigned");
  expect(status("Usage limit reached")).toBe("stopped");
  expect(status("■ You've hit your usage limit.")).toBe("stopped");
  expect(status("■ Conversation interrupted")).toBe("assigned");
  expect(projectOwner(id, null).status).toBe("assigned");
  expect(projectOwner(id, "dead").status).toBe("gone");
});

it("shows an accepted agent as idle while its peer still owes work, even without a ready receipt", async () => {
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
  const unknownQuota = (expected = "assigned") => {
    const { status, cleared } = sample();
    expect(status).toBe(expected);
    expect(cleared).not.toContain("out-of-allowance");
  };
  unknownQuota(); // No successful quota observation yet.
  safety.resource.starts = 1;
  expect(sample().status).toBe("idle");
  expect(sample().cleared).toContain("out-of-allowance");
  expect(sample(ownerPaneFacts(menu, "codex")).status).toBe("blocked-permission");
  expect(sample({ ...idle, exhausted: true })).toMatchObject({ status: "stopped", reasons: ["out-of-allowance"] });
  entry.sessionId = "replacement";
  unknownQuota();
  entry.sessionId = "session";
  entry.ready = { actionId: actionId!, at: cursor.updatedAt };
  expect(sample().status).toBe("idle");
  safety.resource.failures = 1;
  unknownQuota();
  safety.resource.failures = 0;
  safety.actionId = actionIdFor("codex", 5);
  unknownQuota();
  safety.actionId = actionId!;
  cursor.status = "ordered";
  cursor.actionId = actionIdFor("codex", 6);
  unknownQuota("not started");
});

it("distinguishes a later assignment with no quota check due from missing or failed evidence", async () => {
  const f = safetyFixture();
  await f.tick();
  f.advance(1); f.working();
  const cursors = readCursorsState(f.paths);
  const entry = readAgentLifecycle(f.paths).agents.codex!;
  const check = () => projectOwner("codex", idle, { cursors, entry, bound: true }).status;
  const safety = cursors.actionSafety.codex!;
  expect(check()).toBe("assigned");
  cursors.resourceBindingChecks.codex = f.now();
  expect(safety.resource.starts).toBe(0);
  expect(check()).toBe("working");
  const initial = safety.resource;
  for (const patch of [{ starts: 1, failures: 1 }, { nextAt: f.now() }, { inFlight: "pending" }, { terminal: "ended" }]) {
    safety.resource = { ...initial, ...patch };
    expect(check()).toBe("assigned");
  }
  safety.resource = { ...initial, starts: 1 };
  expect(check()).toBe("working");
  delete cursors.actionSafety.codex;
  expect(check()).toBe("assigned");
});

it("respects actual turn boundaries and stalls despite retained debt and static chrome", async () => {
  const f = safetyFixture();
  await f.tick();
  f.advance(1); f.working();
  const cursors = readCursorsState(f.paths);
  const entry = readAgentLifecycle(f.paths).agents.codex!;
  const state = (agent = entry, bound = false) =>
    projectOwner("codex", { ...idle, busy: true }, { cursors, entry: agent, bound }).status;
  expect(projectOwner("codex", idle, { cursors, entry, bound: false }).status).toBe("working");
  expect(state(entry, true)).toBe("assigned");
  f.advance(1);
  const earlier = applyLifecycleObservation(entry, { kind: "tool-start", eventName: "PreToolUse", sessionId: "session" }, f.now());
  f.advance(10);
  const at = f.now();
  const stalled = { ...earlier, action: { ...entry.action!, waitReportedAt: at } };
  expect(recordDisplayEvent(f.paths, "codex", "interrupt", "session", "old", at)).toBe(false);
  expect(recordDisplayEvent(f.paths, "codex", "interrupt", "session", "turn-1", at)).toBe(true);
  const event = currentDisplayEvent(f.paths, "codex", entry);
  expect(projectOwner("codex", idle, { cursors, entry, bound: false, event }))
    .toMatchObject({ status: "stopped", reason: "interrupted", reasons: [] });
  f.advance(1);
  for (const ended of [stalled, ...(["Stop", "SessionEnd", "StopFailure"] as const).map(eventName =>
    applyLifecycleObservation(earlier, { eventName, sessionId: "session",
      kind: eventName === "Stop" ? "stopped" : eventName === "SessionEnd" ? "session-end" : "failed" }, at))]) {
    expect(state(ended)).toBe(ended === stalled ? "quiet" : "assigned");
    const resumed = applyLifecycleObservation(ended, { kind: "tool-activity", eventName: "PostToolUse", sessionId: "session" }, f.now());
    expect(projectOwner("codex", idle, { cursors, entry: resumed, bound: false }).status).toBe("working");
    expect(projectOwner("codex", ownerPaneFacts(menu, "codex"), { cursors, entry: ended, bound: true }).status).toBe("blocked-permission");
  }
  expect(state({ ...entry, ready: { actionId: entry.action!.actionId, at } })).toBe("idle");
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
