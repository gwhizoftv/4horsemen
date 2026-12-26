import { writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  applyLifecycleObservation, currentDisplayEvent, observeAgentLifecycle, readAgentLifecycle, recordDisplayEvent
} from "../src/agentLifecycle.js";
import { BareMirror } from "../src/mirror.js";
import { agentRuntimePaths } from "../src/paths.js";
import { CoordinatorRunLoop } from "../src/runLoop.js";
import { readCursorsState, readStartState } from "../src/state.js";
import { ownerDecision, projectOwner } from "../src/ownerAttention.js";
import { ownerPaneFacts } from "../src/tmux.js";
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
  expect(status(entry)).toBe("unknown");
  expect(status(entry, { ...idle, busy: true })).toBe("unknown");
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
  expect(status("Usage limit reset · continuing automatically\n❯")).not.toBe("out-of-allowance");
  expect(status("Usage limit reached")).toBe("out-of-allowance");
  expect(status("■ You've hit your usage limit.")).toBe("out-of-allowance");
  expect(status("■ Conversation interrupted")).not.toBe("out-of-allowance");
  expect(projectOwner(id, null).status).toBe("unknown");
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
  const unknownQuota = () => {
    const { status, cleared } = sample();
    expect(status).toBe("unknown");
    expect(cleared).not.toContain("out-of-allowance");
  };
  unknownQuota(); // No successful quota observation yet.
  safety.resource.starts = 1;
  expect(sample().status).toBe("idle");
  expect(sample().cleared).toContain("out-of-allowance");
  expect(sample(ownerPaneFacts(menu, "codex")).status).toBe("blocked-permission");
  expect(sample({ ...idle, exhausted: true }).status).toBe("out-of-allowance");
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
  unknownQuota();
});

it("distinguishes a later assignment with no quota check due from missing or failed evidence", async () => {
  const f = safetyFixture();
  await f.tick();
  f.advance(1); f.working();
  const cursors = readCursorsState(f.paths);
  const entry = readAgentLifecycle(f.paths).agents.codex!;
  const check = () => projectOwner("codex", idle, { cursors, entry, bound: true }).status;
  const safety = cursors.actionSafety.codex!;
  expect(check()).toBe("unknown");
  cursors.resourceBindingChecks.codex = f.now();
  expect(safety.resource.starts).toBe(0);
  expect(check()).toBe("working");
  const initial = safety.resource;
  for (const patch of [{ starts: 1, failures: 1 }, { nextAt: f.now() }, { inFlight: "pending" }, { terminal: "ended" }]) {
    safety.resource = { ...initial, ...patch };
    expect(check()).toBe("unknown");
  }
  safety.resource = { ...initial, starts: 1 };
  expect(check()).toBe("working");
  delete cursors.actionSafety.codex;
  expect(check()).toBe("unknown");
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
  expect(state(entry, true)).toBe("unknown");
  f.advance(1);
  const earlier = applyLifecycleObservation(entry, { kind: "tool-start", eventName: "PreToolUse", sessionId: "session" }, f.now());
  f.advance(10);
  const at = f.now();
  const stalled = { ...earlier, action: { ...entry.action!, waitReportedAt: at } };
  expect(recordDisplayEvent(f.paths, "codex", "interrupt", "session", "old", at)).toBe(false);
  expect(recordDisplayEvent(f.paths, "codex", "interrupt", "session", "turn-1", at)).toBe(true);
  const event = currentDisplayEvent(f.paths, "codex", entry);
  expect(projectOwner("codex", idle, { cursors, entry, bound: false, event }).status).toBe("unknown");
  f.advance(1);
  for (const ended of [stalled, ...(["Stop", "SessionEnd", "StopFailure"] as const).map(eventName =>
    applyLifecycleObservation(earlier, { eventName, sessionId: "session",
      kind: eventName === "Stop" ? "stopped" : eventName === "SessionEnd" ? "session-end" : "failed" }, at))]) {
    expect(state(ended)).toBe("unknown");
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
