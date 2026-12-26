import { expect, it } from "vitest";
import { applyLifecycleObservation, readAgentLifecycle, recordDisplayEvent, currentDisplayEvent } from "../src/agentLifecycle.js";
import { readCursorsState } from "../src/state.js";
import { ownerDecision, projectOwner } from "../src/ownerAttention.js";
import { ownerPaneFacts } from "../src/tmux.js";
import { safetyFixture, IDLE_PANE } from "./support/runLoopFixture.js";

const idle = ownerPaneFacts(IDLE_PANE, "codex");
const menu = "Would you like to run the following command?\n  $ cat file\n› 1. Yes, proceed (y)\n  2. No (esc)";

it.each(["codex", "claude", "muse", "grok"])("requires live controls for %s, including manual sessions", id => {
  const status = (text: string) => projectOwner(id, ownerPaneFacts(text, id)).status;
  expect(status(menu)).toBe("blocked-permission");
  expect(status(menu + "\n› \n? for shortcuts")).not.toBe("blocked-permission");
  expect(status(menu.replace(/^/gm, "quoted "))).not.toBe("blocked-permission");
  expect(status("Usage limit reset · continuing automatically\n❯")).not.toBe("out-of-allowance");
  expect(status("Usage limit reached")).toBe("out-of-allowance");
  expect(projectOwner(id, null).status).toBe("unknown");
  expect(projectOwner(id, "dead").status).toBe("gone");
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
