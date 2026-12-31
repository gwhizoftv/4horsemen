import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { expect, it } from "vitest";
import {
  applyLifecycleObservation, currentDisplayEvent, markActionInjected, observeAgentLifecycle, orderAgentAction, readAgentLifecycle,
  recordAgentReady, recordDisplayEvent, updateActionWatch, type LifecycleObservation
} from "../src/agentLifecycle.js";
import { BareMirror } from "../src/mirror.js";
import { agentRuntimePaths, issueRuntimePaths } from "../src/paths.js";
import { CoordinatorRunLoop } from "../src/runLoop.js";
import { readCursorsState, readStartState, writeCursorsState, type CursorsState } from "../src/state.js";
import { ownerDecision, ownerSnapshot, projectOwner } from "../src/ownerAttention.js";
import { ownerPaneFacts, TmuxController } from "../src/tmux.js";
import { actionIdFor, fixture, safetyFixture, IDLE_PANE } from "./support/runLoopFixture.js";

const idle = ownerPaneFacts(IDLE_PANE, "codex");
const menu = "Would you like to run the following command?\n  $ cat file\n› 1. Yes, proceed (y)\n  2. No (esc)";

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

/** The menu captured in issue 313. */
const agyQuota = `Antigravity CLI  quota limit reached
Quota limit reached  (Google AI Pro)

> Upgrade to AI Ultra
  You can upgrade to a Google AI Ultra plan to receive higher rate limits.
  Use AI credits
  You have 1000 AI credits available
  Switch model
  Continue with another available model (/model)
  Not now
  Wait until quota resets 10:03 PM

Keyboard: ↑/↓ Navigate  enter Select  esc Close

coord lifecycle`;

it("reads a live limit message only as a whole line with nothing newer below it", () => {
  const limit = (text: string) => ownerPaneFacts(text, "claude").exhausted;
  for (const live of [agyQuota, "⎿  You've hit your limit · resets 3pm\n❯ ", "You've hit your Opus limit · resets 3:45pm",
    "⠧ Usage limit reached · continuing automatically at 3:45pm\n❯ ", "│ Usage limit reached · continuing automatically at 3:45pm │",
    "Usage limit reached again · set to continue automatically at 3:45pm", "You've hit your channel's monthly spend limit.",
    "⎿  You've hit your monthly spend limit. See Usage in Settings or switch models to continue this chat.\n❯ ",
    "■ You've hit your usage limit.", "• Explored\n■ You've hit your usage limit. Try again at 3:05 PM.\n› ",
    "■ You've hit your usage limit for GPT-5.3-Codex. Switch to another model now, or try again later.\n› ",
    "■ Your workspace is out of credits. Add credits to continue.\n› ", "Out of credits",
    "■ You hit your spend cap set in your workspace. Increase your spend cap to continue.\n› ",
    "■ You hit your spend cap set by the owner of your workspace. Ask an owner to increase your spend cap to continue.\n› ",
    "⎿  You've hit your limit · resets 3pm\n✻ Cooked for 5m 12s\n❯ ", "⎿  You've hit your limit · resets 3pm\n✻ Baked for 41s\n❯ "])
    expect(limit(live), live).toBe(true);
  for (const other of ["● Usage limit reached is the text Claude prints\n❯ ", "● It says:\n  You've hit your usage limit. Claude prints that when\n❯ ",
    "■ Your workspace is out of credits is the text to test.", "You've hit your quota test case without triggering a usage limit.",
    ...["✻ Reading (3s · esc to interrupt)", "✽ Reading files (12s · 1.2k tokens)", "⠧ Reading (1m 3s · esc to interrupt)"]
      .map(row => `⎿  You've hit your limit · resets 3pm\n❯ continue\n${row}\n❯ `),
    "quoted Usage limit reached", "Usage limit reached\nUsage limit reset · continuing automatically\n❯",
    "Usage limit reached\n⚠️ Usage limit reset · continuing automatically\n❯ ",
    "⎿  You've hit your limit · resets 3pm\n❯ continue\n● Resuming the work.\n❯ ", "⎿  You've hit your limit · resets 3pm\n❯ continue\n· Baking… (2s)\n❯ ",
    "■ You've hit your usage limit.\n› continue\n• Explored\n  └ Read a.ts\n› "]) expect(limit(other), other).toBe(false);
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
  expect(status(entry)).toBe("assigned"); // The step alone, not proven.
  expect(status(entry, { ...idle, busy: true })).toBe("assigned"); // Busy does not answer it.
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
  expect(status("Usage limit reset · continuing automatically\n❯")).toBe("");
  expect(projectOwner(id, ownerPaneFacts("Usage limit reached", id)))
    .toMatchObject({ status: "stopped", step: null, reason: "usage limit", reasons: ["out-of-allowance"] });
  expect(status("■ Conversation interrupted")).toBe("");
  expect(projectOwner(id, { ...idle, busy: true }).status).toBe("working");
  expect(projectOwner(id, null).status).toBe("");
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
    const { status, step, cleared } = sample();
    expect({ status, step }).toEqual({ status: expected, step: "plan" });
    expect(cleared).not.toContain("out-of-allowance");
  };
  unknownQuota(); // No successful quota observation yet.
  safety.resource.starts = 1;
  expect(sample().status).toBe("idle");
  expect(sample().cleared).toContain("out-of-allowance");
  expect(sample(ownerPaneFacts(menu, "codex")).status).toBe("blocked-permission");
  expect(sample({ ...idle, exhausted: true }).reasons).toEqual(["out-of-allowance"]);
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
  unknownQuota("not started"); // The lifecycle record has not caught up with this order.
});

it("distinguishes a later assignment with no quota check due from missing or failed evidence", async () => {
  const f = safetyFixture();
  await f.tick();
  f.advance(1); f.working();
  const cursors = readCursorsState(f.paths);
  const entry = readAgentLifecycle(f.paths).agents.codex!;
  // The step comes from coord's own record, so a missing reading never hides it. It must not clear an alert either.
  const check = () => {
    const { status, cleared } = projectOwner("codex", idle, { cursors, entry, bound: true });
    expect(status).toBe("working");
    return cleared.includes("out-of-allowance");
  };
  const safety = cursors.actionSafety.codex!;
  expect(check()).toBe(false);
  cursors.resourceBindingChecks.codex = f.now();
  expect(safety.resource.starts).toBe(0);
  expect(check()).toBe(true);
  const initial = safety.resource;
  for (const patch of [{ starts: 1, failures: 1 }, { nextAt: f.now() }, { inFlight: "pending" }, { terminal: "ended" }]) {
    safety.resource = { ...initial, ...patch };
    expect(check()).toBe(false);
  }
  safety.resource = { ...initial, starts: 1 };
  expect(check()).toBe(true);
  delete cursors.actionSafety.codex;
  expect(check()).toBe(false);
});

it("respects actual turn boundaries and stalls despite retained debt and static chrome", async () => {
  const f = safetyFixture();
  await f.tick();
  f.advance(1); f.working();
  const cursors = readCursorsState(f.paths);
  const entry = readAgentLifecycle(f.paths).agents.codex!;
  const state = (agent = entry, busy = true) =>
    projectOwner("codex", { ...idle, busy }, { cursors, entry: agent, bound: false }).status;
  expect(state(entry, false)).toBe("working");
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
  for (const ended of [stalled, ...(["Stop", "SessionEnd", "StopFailure"] as const).map(eventName =>
    applyLifecycleObservation(earlier, { eventName, sessionId: "session",
      kind: eventName === "Stop" ? "stopped" : eventName === "SessionEnd" ? "session-end" : "failed" }, at))]) {
    expect(state(ended, false)).toBe(ended === stalled ? "quiet" : "stopped");
    expect(state(ended)).toBe(ended === stalled ? "quiet" : "working"); // A busy screen is not a stopped agent.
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

const actionId = actionIdFor("claude", 1);
const digest = "a".repeat(64);
const at = (second: number) => new Date(Date.parse("2026-12-30T12:00:00.000Z") + second * 1000).toISOString();
const events = {
  start: { kind: "session-start", eventName: "SessionStart" }, prompt: { kind: "prompt-submitted", eventName: "UserPromptSubmit" },
  toolStart: { kind: "tool-start", eventName: "PreToolUse" }, tool: { kind: "tool-activity", eventName: "PostToolUse" },
  stop: { kind: "stopped", eventName: "Stop" }, render: { kind: "status", eventName: "status-line" }
} as const satisfies Record<string, LifecycleObservation>;
const failed = (error: string, errorDetails: string | null = null) => ({ kind: "failed", eventName: "StopFailure",
  failure: { vendor: "claude", error, errorDetails, lastAssistantMessage: null } }) as const satisfies LifecycleObservation;

/** One R4 step ordered at second 10 for a session that began at second 1, recorded through the real lifecycle functions. */
const assigned = (id = "claude", session: string | undefined = "s") => {
  const { paths } = safetyFixture(id);
  const cursors = readCursorsState(paths);
  const cursor = cursors.agents[id]!;
  const order = (second: number, actionDigest = digest) => {
    Object.assign(cursor, { stepId: "R4.implement", actionId, actionDigest, submissionMode: "git", status: "ordered", updatedAt: at(second) });
    orderAgentAction(paths, id, actionId, actionDigest, at(second));
  };
  const send = (second: number) => markActionInjected(paths, id, actionId, cursor.actionDigest!, at(second));
  const see = (second: number, event: LifecycleObservation, sessionId = session) =>
    observeAgentLifecycle(paths, id, { ...event, ...(sessionId ? { sessionId } : {}) }, at(second));
  const sample = ({ pane = idle, ...evidence }: { pane?: Parameters<typeof projectOwner>[1]; queued?: boolean; bound?: boolean } = {}, now = 1000) => {
    const entry = readAgentLifecycle(paths).agents[id]!;
    return projectOwner(id, pane, { cursors, entry, bound: false, event: currentDisplayEvent(paths, id, entry), ...evidence }, Date.parse(at(now)));
  };
  const tab = (...input: Parameters<typeof sample>) => {
    const { status, reason } = sample(...input);
    return reason ? `${status}: ${reason}` : status;
  };
  if (session) see(1, events.start);
  order(10);
  return { paths, cursors, cursor, order, send, see, sample, tab };
};
const pause = (cursors: CursorsState, paused = true) => Object.assign(cursors, { paused, manualPaused: paused });

it("follows a step found by rereading, by the current session's own activity", () => {
  const f = assigned();
  expect(f.sample()).toMatchObject({ step: "coding", status: "not started" });
  f.see(11, events.tool, "another");
  observeAgentLifecycle(f.paths, "claude", events.tool, at(12)); // Names no session.
  expect(f.tab()).toBe("not started");
  f.see(13, events.tool);
  expect(f.sample()).toMatchObject({ step: "coding", status: "working", reasons: [] });
  expect(f.tab({ pane: null })).toBe("working"); // The owner is typing.
  f.see(14, events.stop);
  expect(f.tab()).toBe("stopped");
  f.see(15, events.tool);
  expect(f.tab()).toBe("working");
  f.see(16, events.start, "replacement");
  expect(f.tab()).toBe("not started"); // Another session's calls are not this one's.
});

it("shows a submission being checked, then a returned step the agent has not seen", () => {
  const f = assigned();
  f.send(20); f.see(21, events.tool); f.see(22, events.stop);
  recordAgentReady(f.paths, "claude", actionId, at(23));
  expect(f.tab()).toBe("idle");
  f.see(24, events.tool);
  expect(f.tab()).toBe("working");
  f.see(25, events.stop);
  expect(f.tab()).toBe("idle");
  f.cursor.status = "verifying";
  const limit = { ...idle, exhausted: true };
  for (const paused of [false, true]) {
    pause(f.cursors, paused);
    expect(f.sample()).toMatchObject({ status: "checking", reasons: [] });
    const hidden = f.sample({ pane: limit });
    expect(hidden).toMatchObject({ status: "checking", reasons: [], reason: null });
    expect(hidden.cleared).not.toContain("out-of-allowance");
  }
  pause(f.cursors, false);
  f.order(30, "b".repeat(64)); // The check failed: same action ID, new digest.
  expect(f.tab()).toBe("not started");
  expect(f.sample({ pane: limit }).reasons).toEqual(["out-of-allowance"]);
  f.see(31, events.tool);
  expect(f.tab()).toBe("working");

  // A quick failure: the agent rereads, sees the same action ID and writes ready for the submission it just made.
  const late = assigned();
  late.send(20); late.see(21, events.tool); late.order(30, "b".repeat(64));
  recordAgentReady(late.paths, "claude", actionId, at(33));
  expect(late.tab()).toBe("not started");
  late.see(34, events.tool); late.see(35, events.stop);
  expect(late.tab()).toBe("not started");
  pause(late.cursors);
  expect(late.tab()).toBe("on hold");
  pause(late.cursors, false);
  // Its prompt arrives before the send is recorded, which is when that ready is cleared.
  late.see(39, { ...events.prompt, actionId, actionDigest: "b".repeat(64) });
  expect(late.tab()).toBe("working");
  late.send(40);
  expect(late.tab()).toBe("assigned");
});

it("shows only the step while a submission waits its turn, for an agent without hooks", () => {
  const f = assigned("grok", "");
  const queued = (pane = idle) => f.sample({ pane, queued: true }).status;
  expect([f.tab(), queued()]).toEqual(["not started", "assigned"]);
  pause(f.cursors);
  expect([f.tab(), queued()]).toEqual(["on hold", "assigned"]);
  pause(f.cursors, false);
  updateActionWatch(f.paths, "grok", actionId, digest, { waitReportedAt: at(140) }, at(140));
  expect([f.tab(), queued()]).toEqual(["quiet", "assigned"]);
  expect(queued({ ...idle, permission: true })).toBe("blocked-permission");
  f.cursor.status = "verifying";
  expect(queued()).toBe("checking");
});

it("does not call a submission that waits its turn stopped, and trusts only a marker for this order", async () => {
  const f = assigned();
  f.see(12, events.tool); f.see(14, events.stop);
  const stored = readStartState(f.paths).completesRoot;
  const defaults = issueRuntimePaths(f.paths.coordRoot, f.paths.issue);
  expect(stored).not.toBe(defaults.completesRoot);
  const { complete } = agentRuntimePaths(f.paths, "claude");
  mkdirSync(dirname(complete), { recursive: true });
  const screen = { typing: 0, text: IDLE_PANE };
  const tmux = new TmuxController(async args => ({ exitCode: 0, stderr: "",
    stdout: args[0] === "display-message" ? `0\tharness\t${screen.typing}\t0\n` : screen.text }));
  const read = () => ownerSnapshot(tmux, f.paths.issue, [{ id: "claude", bound: false }], defaults);
  const status = async (marker: string, submissionMode: "git" | "response", written = 13) => {
    f.cursor.submissionMode = submissionMode;
    writeCursorsState(f.paths, { ...f.cursors, stateRevision: readCursorsState(f.paths).stateRevision });
    writeFileSync(complete, marker);
    utimesSync(complete, new Date(at(written)), new Date(at(written)));
    return (await read()).samples[0]!.status;
  };
  const sha = "d".repeat(40);
  expect(await status(sha, "git")).toBe("assigned");
  expect(await status(`response ${actionId}\n`, "response")).toBe("assigned");
  for (const [marker, mode, written] of [[`response ${actionIdFor("codex", 2)}`, "response"], [sha, "response"], [`response ${actionId}`, "git"],
    ["not a marker", "git"], [sha + "\n".repeat(100), "git"], [sha, "git", 9]] as const)
    expect(await status(marker, mode, written), `${mode} ${marker.trim()} ${written}`).toBe("stopped");

  f.see(15, events.tool);
  screen.typing = 1;
  const typing = await read();
  expect(typing.samples[0]).toMatchObject({ step: "coding", status: "working", reasons: [] });
  expect(typing).toMatchObject({ available: true, heading: "Round 1: checking agent readiness" });

  // The next order is on the cursor, but not yet in the lifecycle record.
  Object.assign(f.cursor, { actionId: actionIdFor("claude", 5), actionDigest: "c".repeat(64), updatedAt: at(16) });
  f.see(17, events.tool); f.see(19, events.stop);
  expect(await status(sha, "git", 18)).toBe("assigned");
  expect(await status(sha, "git", 15)).toBe("stopped");
  writeFileSync(f.paths.cursors, "{");
  expect(await read()).toMatchObject({ available: false, heading: null, samples: [{ step: null, status: "no data" }] });
});

it("says stopped only for an ending that belongs to a step the agent has", () => {
  const agy = assigned("antigravity");
  agy.send(20); agy.see(22, events.stop); agy.see(23, events.render); // The render replaces the last event.
  expect(agy.tab()).toBe("stopped");
  observeAgentLifecycle(agy.paths, "antigravity", { ...events.tool, eventName: "PostInvocation" }, at(24)); // Names no session.
  expect(agy.tab()).toBe("stopped");
  agy.see(25, events.tool);
  expect(agy.tab()).toBe("working");

  const later = assigned();
  later.send(20);
  later.see(21, { ...events.prompt, turnId: "one", actionId, actionDigest: digest });
  later.see(23, { ...events.prompt, turnId: "two" }); // The owner types "continue".
  later.see(24, { ...failed("billing_error"), turnId: "two" });
  expect(later.tab()).toBe("stopped: billing");

  const ready = (accepted = 2) => {
    const f = assigned();
    f.cursor.lastAcceptedActionId = actionIdFor("claude", accepted);
    f.see(8, events.prompt);
    recordAgentReady(f.paths, "claude", actionIdFor("claude", 2), at(9));
    return f;
  };
  const handoff = ready();
  handoff.see(11, events.tool); handoff.see(12, events.stop); // Writing ready finished after the next order.
  expect(handoff.tab()).toBe("not started");
  pause(handoff.cursors);
  expect(handoff.tab()).toBe("on hold");
  // Any other ending is not that turn's, or did not end it normally.
  const older = ready(3);
  older.see(11, events.tool); older.see(12, events.stop);
  expect(older.tab()).toBe("stopped");
  const replaced = ready();
  replaced.see(10, events.start, "next"); replaced.see(11, events.tool, "next"); replaced.see(12, events.stop, "next");
  expect(replaced.tab()).toBe("stopped");
  const prompted = ready();
  prompted.see(10, events.prompt); prompted.see(11, events.tool); prompted.see(12, events.stop);
  expect(prompted.tab()).toBe("stopped");
  const broken = ready();
  broken.see(11, events.tool); broken.see(12, failed("billing_error"));
  expect(broken.tab()).toBe("stopped: billing");
  const interrupted = ready();
  interrupted.see(11, events.tool);
  expect(recordDisplayEvent(interrupted.paths, "claude", "interrupt", "s", undefined, at(12))).toBe(true);
  expect(interrupted.tab()).toBe("stopped: interrupted");

  const early = assigned();
  Object.assign(early.cursor, { status: "idle", actionId: actionIdFor("claude", 3), actionDigest: null, stepId: "R6.final-review" });
  expect(early.sample()).toMatchObject({ step: "code review", status: "not started" });
});

it("gives a reason only from evidence about the latest ending", () => {
  const reading = (limits: { resetsAt: string | null; usedPercent?: number }) => ({ kind: "telemetry", eventName: "statusline",
    rateLimits: { sevenDay: null, fiveHour: { source: "claude-statusline", limitId: "five_hour", window: "five_hour", usedPercent: 100,
      windowDurationMins: 300, ...limits } } }) as const satisfies LifecycleObservation;
  const fail = (error: string, detail: string | null = null, limits?: Parameters<typeof reading>[0]) => {
    const f = assigned();
    f.see(12, events.tool); // Found by rereading, so the failure names no action.
    if (limits) f.see(13, reading(limits));
    f.see(14, failed(error, detail));
    expect(readAgentLifecycle(f.paths).agents.claude!.lastFailure!.actionId).toBeNull();
    return f;
  };
  for (const [error, detail, expected] of [["billing_error", null, "stopped: billing"], ["authentication_failed", null, "stopped: signed out"],
    ["invalid_request", "prompt is too long", "stopped: context full"], ["server_error", null, "stopped: server error"],
    ["rate_limit", null, "stopped"], ["other", null, "stopped"]] as const) {
    const f = fail(error, detail);
    expect(f.tab(), error).toBe(expected);
    expect(f.sample().reasons).toEqual([]);
  }
  const limited = fail("rate_limit", null, { resetsAt: at(5000) });
  expect(limited.sample()).toMatchObject({ status: "stopped", reason: "usage limit", resetsAt: at(5000), reasons: ["out-of-allowance"] });
  expect(limited.sample({}, 5001)).toMatchObject({ status: "stopped", reason: null, resetsAt: null, reasons: [] });
  expect(fail("rate_limit", null, { resetsAt: null }).sample()).toMatchObject({ reason: "usage limit", resetsAt: null, reasons: ["out-of-allowance"] });
  expect(fail("rate_limit", "Opus limit reached", { resetsAt: at(5000) }).sample()).toMatchObject({ reason: "usage limit", resetsAt: null });

  expect(fail("rate_limit", null, { resetsAt: at(5000), usedPercent: 40 }).sample())
    .toMatchObject({ status: "stopped", reason: "rate limited", resetsAt: null, reasons: [] });

  for (const [error, expected] of [["server_error", { reason: "server error", resetsAt: null, reasons: [] }],
    ["rate_limit", { reason: "usage limit", resetsAt: at(5000), reasons: ["out-of-allowance"] }]] as const) {
    const f = fail(error, null, { resetsAt: at(5000) });
    f.see(16, events.prompt); // The owner retries without an action ID.
    expect(f.tab()).toBe("working");
    f.see(18, failed(error)); // The same episode.
    expect(f.sample()).toMatchObject({ status: "stopped", ...expected });
    f.see(20, events.prompt); f.see(22, events.stop);
    expect(f.tab()).toBe("stopped");
  }

  // A retry in the same episode has its own evidence: a new window after the first reset, or a one-model limit before it.
  for (const [retry, detail, resetsAt] of [[120, null, at(5000)], [16, "Opus limit reached", null]] as const) {
    const f = fail("rate_limit", null, { resetsAt: at(100) });
    f.see(retry, events.prompt);
    if (resetsAt) f.see(retry + 1, reading({ resetsAt }));
    f.see(retry + 2, failed("rate_limit", detail));
    const latest = { status: "stopped", reason: "usage limit", resetsAt, reasons: ["out-of-allowance"] };
    expect(f.sample({}, retry + 3)).toMatchObject(latest);
    const recorded = readAgentLifecycle(f.paths).agents.claude!.lastFailure;
    f.see(retry + 3, failed("rate_limit", "reworded")); // A duplicate callback.
    expect(readAgentLifecycle(f.paths).agents.claude!.lastFailure).toEqual(recorded);
    expect(f.sample({}, retry + 4)).toMatchObject(latest);
  }
});

it("keeps one quota alert with its reset time, and says stopped only once the agent has", () => {
  const f = assigned("codex");
  f.send(20); f.see(21, events.tool);
  f.cursors.holds = [{ id: actionIdFor("codex", 4), agent: "codex", actionId, sessionId: null, reason: "vendor-failure", evidenceId: "quota",
    observedAt: at(21), resetsAt: at(5000), confidence: "exact", retryOwner: "owner", evidence: { vendor: "codex", failureClass: "usage-window",
      classConfidence: "confirmed", windows: [], detail: null, episodeId: "quota", observedAt: at(21) } }];
  const alert = { reasons: ["out-of-allowance"], resetsAt: at(5000) };
  for (const pane of [idle, { ...idle, busy: true }, null]) expect(f.sample({ pane })).toMatchObject({ ...alert, status: "out-of-allowance" });
  f.see(22, events.stop);
  expect(f.sample()).toMatchObject({ ...alert, status: "stopped", reason: "usage limit" });
  expect(f.sample({ pane: { ...idle, busy: true } })).toMatchObject({ ...alert, status: "out-of-allowance" });
  f.cursors.holds[0]!.evidence = null;
  f.see(23, events.tool);
  expect(f.sample()).toMatchObject({ status: "on hold", reasons: [], resetsAt: null });

  // A limit on screen outlives the issue state, and the tab names the same alert.
  const limit = { ...idle, exhausted: true };
  const unknown = [null, { cursors: { ...f.cursors, agents: {} }, bound: false }, { cursors: { ...f.cursors, activeRoster: ["claude"] }, bound: false }];
  for (const evidence of unknown) {
    expect(projectOwner("codex", limit, evidence)).toMatchObject({ status: "stopped", reason: "usage limit", reasons: ["out-of-allowance"] });
    expect(projectOwner("codex", idle, evidence)).toMatchObject({ status: "no data", reason: null, reasons: [] });
  }
});

it("clears quiet on a real change but not on a failed observation, for an agent without hooks", () => {
  const f = assigned("grok", "");
  f.send(20);
  expect(f.tab()).toBe("assigned");
  const watch = (checked: number, quietSince: number, fingerprint: string) => updateActionWatch(f.paths, "grok", actionId, digest,
    { waitReportedAt: at(140), watch: { checkedAt: at(checked), quietSince: at(quietSince), fingerprint } }, at(checked));
  for (const [checked, since] of [[140, 80], [100, 100]] as const) { // The second is older than the report.
    watch(checked, since, "same");
    expect(f.tab()).toBe("quiet");
  }
  watch(200, 200, `unavailable:${at(200)}`);
  expect(f.tab()).toBe("quiet");
  watch(260, 260, "changed");
  expect(f.tab()).toBe("assigned");
});

it("projects Copilot working, idle, blocked-permission, out-of-allowance, gone, and unknown states", () => {
  const f = assigned("copilot", "cop-s1");
  f.send(20);
  // Unknown / assigned before activity.
  expect(f.sample().status).toBe("assigned");
  expect(projectOwner("copilot", idle, null).status).toBe("no data");

  // Working via userPromptSubmitted / preToolUse.
  f.see(21, { kind: "prompt-submitted", eventName: "userPromptSubmitted", sessionId: "cop-s1", actionId, actionDigest: digest });
  expect(f.sample().status).toBe("working");

  // Blocked permission from permissionRequest display event + Copilot permission prompt wording.
  expect(recordDisplayEvent(f.paths, "copilot", "permission", "cop-s1", undefined, at(22))).toBe(true);
  expect(f.sample({ pane: idle }).status).toBe("assigned");
  const permPane = ownerPaneFacts(
    "Allow Copilot to run this command?\n  npm test\n❯ 1. Yes\n  2. Yes, and don't ask again\n  3. No, and tell Copilot what to do differently\n↑/↓ to navigate · enter to select · esc to cancel\n",
    "copilot"
  );
  expect(f.sample({ pane: permPane }).status).toBe("blocked-permission");

  // Out of allowance from Copilot errorOccurred and from complete Copilot pane limit line (not prose or other agents).
  expect(ownerPaneFacts("Plan: 100% used for the migration\n", "copilot").exhausted).toBe(false);
  expect(ownerPaneFacts("Plan: 100% used for the migration\n", "codex").exhausted).toBe(false);
  f.see(25, {
    kind: "failed",
    eventName: "errorOccurred",
    sessionId: "cop-s1",
    failure: { vendor: "copilot", error: "RateLimitError", errorDetails: "You've hit your session rate limit.", lastAssistantMessage: null }
  });
  expect(f.sample()).toMatchObject({ status: "stopped", reason: "usage limit", reasons: ["out-of-allowance"] });
  expect(projectOwner("copilot", ownerPaneFacts("Plan: 100% used\n", "copilot"), {
    cursors: f.cursors,
    entry: readAgentLifecycle(f.paths).agents.copilot!,
    bound: false
  }).reasons).toContain("out-of-allowance");

  // Other Copilot errorOccurred classes project stopped with their classified reason, including repeated episodes.
  for (const [error, errorDetails, expectedReason] of [
    ["AuthError", "Unauthorized: token expired (401)", "signed out"],
    ["BillingError", "Payment required (402)", "billing"],
    ["ContextError", "Prompt is too long for context window", "context full"],
    ["TransportError", "Bad gateway (502)", "server error"]
  ] as const) {
    const failedRun = assigned("copilot", "cop-err");
    failedRun.send(20);
    failedRun.see(21, { kind: "prompt-submitted", eventName: "userPromptSubmitted", sessionId: "cop-err", actionId, actionDigest: digest });
    failedRun.see(22, {
      kind: "failed",
      eventName: "errorOccurred",
      sessionId: "cop-err",
      failure: { vendor: "copilot", error, errorDetails, lastAssistantMessage: null }
    });
    expect(failedRun.sample(), expectedReason).toMatchObject({ status: "stopped", reason: expectedReason });
    // Duplicate errorOccurred delivery keeps original observation while advancing lastEventAt/failedAt.
    failedRun.see(24, {
      kind: "failed",
      eventName: "errorOccurred",
      sessionId: "cop-err",
      failure: { vendor: "copilot", error, errorDetails, lastAssistantMessage: null }
    });
    expect(failedRun.sample(), `${expectedReason} duplicate`).toMatchObject({ status: "stopped", reason: expectedReason });
    // Owner retry followed by another errorOccurred projects stopped with the reason again.
    failedRun.see(26, { kind: "prompt-submitted", eventName: "userPromptSubmitted", sessionId: "cop-err" });
    expect(failedRun.sample().status).toBe("working");
    failedRun.see(28, {
      kind: "failed",
      eventName: "errorOccurred",
      sessionId: "cop-err",
      failure: { vendor: "copilot", error, errorDetails, lastAssistantMessage: null }
    });
    expect(failedRun.sample(), `${expectedReason} retry`).toMatchObject({ status: "stopped", reason: expectedReason });
  }

  // Gone on dead pane.
  expect(f.sample({ pane: "dead" }).status).toBe("gone");

  // Idle after agentStop + ready receipt.
  f.see(30, { kind: "stopped", eventName: "agentStop", sessionId: "cop-s1" });
  const entry = { ...readAgentLifecycle(f.paths).agents.copilot!, ready: { actionId, at: at(31) } };
  expect(projectOwner("copilot", idle, { cursors: f.cursors, entry, bound: false }).status).toBe("idle");
});
