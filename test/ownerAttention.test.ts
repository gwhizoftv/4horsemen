import { existsSync, readFileSync, rmSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  applyLifecycleObservation, initialAgentLifecycle, type AgentLifecycleEntry, type LifecycleObservation, type OwnerObservation
} from "../src/agentLifecycle.js";
import {
  AttentionEpisodes, pendingQuestion, projectAgent, readIssueEvidence, type AgentAttention, type IssueEvidence, type PaneSample
} from "../src/ownerAttention.js";
import type { CursorsState } from "../src/state.js";
import { fixture, IDLE_PANE, safetyFixture } from "./support/runLoopFixture.js";

type Hold = CursorsState["holds"][number];
const at = (second: number) => new Date(Date.parse("2026-12-01T00:00:00.000Z") + second * 1_000).toISOString();
const actionId = "11111111-1111-4111-8111-111111111111";
const otherAction = "22222222-2222-4222-8222-222222222222";
const digest = "d".repeat(64);
const idle: PaneSample = { status: "live", text: IDLE_PANE };
const claudeMenu = "⏺ I need to run this\n\nBash command\n\n  rm -rf build\n\nDo you want to proceed?\n❯ 1. Yes\n  2. Yes, and don't ask again\n" +
  "  3. No, and tell Claude what to do differently (esc)\n\nEsc to cancel";
const codexMenu = "  Would you like to run the following command?\n\n  $ rm -rf build\n\n› 1. Yes, proceed (y)\n" +
  "  2. No, and tell Codex what to do differently (esc)\n\n  Press enter to confirm or esc to cancel";

/** An accepted, unfinished assignment, built through the real lifecycle reducer. */
const accepted = (agent = "codex", events: readonly [number, LifecycleObservation][] = []): AgentLifecycleEntry => {
  let entry: AgentLifecycleEntry = { ...initialAgentLifecycle([agent], at(0)).agents[agent]!, action: {
    actionId, actionDigest: digest, delivery: "injected", orderedAt: at(1), injectedAt: at(2), acceptedAt: null, sessionId: null, turnId: null,
    workflowCompleteAt: null, sentHoldGeneration: null, resentAt: null, waitReportedAt: null, watch: null } };
  for (const [second, event] of [[0, { kind: "session-start", eventName: "SessionStart", sessionId: "s" }],
    [3, { kind: "prompt-submitted", eventName: "UserPromptSubmit", sessionId: "s", turnId: "t1", actionId, actionDigest: digest }],
    ...events] as const) entry = applyLifecycleObservation(entry, event, at(second));
  return entry;
};
const evidence = (entry: AgentLifecycleEntry | undefined, cursors: Partial<CursorsState> = {}, observation: OwnerObservation | null = null,
  agent = "codex"): IssueEvidence => {
  const base = readIssueEvidence(fixture({ roster: ["codex", "claude"] }).paths)!;
  return {
    ...base, observations: { [agent]: observation },
    lifecycle: entry === undefined ? null : { ...initialAgentLifecycle([agent], at(0)), agents: { [agent]: entry } },
    cursors: { ...base.cursors, agents: { ...base.cursors.agents,
      [agent]: { ...base.cursors.agents[agent]!, actionId, actionDigest: digest, status: "ordered" } }, ...cursors }
  };
};
const state = (seen: IssueEvidence | null | undefined, pane: PaneSample = idle, previousActivity: string | null = null, agent = "codex") =>
  projectAgent({ agent, pane, previousActivity, evidence: seen, now: at(1_000) });
const seenEvent = (kind: OwnerObservation["kind"], second: number): OwnerObservation =>
  ({ kind, sessionId: "s", actionId, turnId: "t1", hookSequence: 0, at: at(second) });
const hold = (fields: Partial<Hold>): Hold => ({ id: "33333333-3333-4333-8333-333333333333", agent: "codex", actionId, sessionId: "s",
  reason: "vendor-wait", evidenceId: "e", observedAt: at(5), resetsAt: null, confidence: "unknown", retryOwner: "owner", evidence: null, ...fields });
const exhausted = (failureClass: string, classConfidence = "confirmed") => ({ failureClass, classConfidence }) as unknown as Hold["evidence"];

describe("turn boundaries", () => {
  const stopped = (eventName: string): [number, LifecycleObservation] => [10, { kind: "stopped", eventName, sessionId: "s", turnId: "t1" }];
  const failed: [number, LifecycleObservation] = [10, { kind: "failed", eventName: "StopFailure", sessionId: "s",
    failure: { vendor: "claude", error: "rate_limit", errorDetails: null, lastAssistantMessage: null } }];
  const ended: [number, LifecycleObservation] = [10, { kind: "session-end", eventName: "SessionEnd", sessionId: "s" }];
  const boundaries: [string, () => { entry: AgentLifecycleEntry; observation?: OwnerObservation }][] = [
    ["Stop", () => ({ entry: accepted("codex", [stopped("Stop")]) })],
    ["StopFailure", () => ({ entry: accepted("codex", [failed]) })],
    ["SessionEnd", () => ({ entry: accepted("codex", [ended]) })],
    ["Interrupt", () => ({ entry: accepted(), observation: seenEvent("interrupt", 10) })],
    ["an unanswered watchdog wait", () => {
      const entry = accepted();
      return { entry: { ...entry, action: { ...entry.action!, waitReportedAt: at(10) } } };
    }]
  ];

  it("shows an accepted, unfinished assignment as working", () => {
    expect(state(evidence(accepted())).state).toBe("working");
  });

  it.each(boundaries)("shows unknown after %s although the assignment stays accepted", (_name, make) => {
    const { entry, observation = null } = make();
    if (entry.lastEvent !== "SessionEnd") expect(entry.action).toMatchObject({ delivery: "accepted", workflowCompleteAt: null });
    const seen = (next: AgentLifecycleEntry) => evidence(next, {}, observation);
    expect(state(seen(entry)).state).toBe("unknown");
    // A busy line that never repaints is a leftover, not a running turn.
    const frozen: PaneSample = { status: "live", text: "• Working (12s • esc to interrupt)\n› \n? for shortcuts" };
    const { activity } = state(seen(entry), frozen);
    expect(activity).not.toBeNull();
    expect(state(seen(entry), frozen, activity).state).toBe("unknown");
    // A watchdog check or a tool event from before the boundary is no new activity.
    expect(state(seen({ ...entry, toolActivity: { ...entry.toolActivity, at: at(9) } })).state).toBe("unknown");
    expect(state(seen({ ...entry, updatedAt: at(50) } as AgentLifecycleEntry)).state).toBe("unknown");
    // The question still wins, and later activity restores working even with the boundary on record.
    expect(state(seen(entry), { status: "live", text: codexMenu }).state).toBe("blocked-permission");
    expect(state(seen({ ...entry, toolActivity: { ...entry.toolActivity, at: at(11) } })).state).toBe("working");
    const running: PaneSample = { status: "live", text: "• Working (13s • esc to interrupt)\n› \n? for shortcuts" };
    expect(state(seen(entry), running, activity).state).toBe("working");
  });

  it("restores working on a later prompt, and ignores one for a superseded assignment", () => {
    const resumed = accepted("codex", [stopped("Stop"), [20, { kind: "prompt-submitted", eventName: "UserPromptSubmit", sessionId: "s", turnId: "t2" }]]);
    expect(state(evidence(resumed)).state).toBe("working");
    const replaced = evidence(accepted());
    replaced.cursors.agents.codex!.actionId = otherAction;
    expect(state(replaced).state).toBe("unknown");
  });

  it("shows idle only for finished or unassigned work", () => {
    const entry = accepted("codex", [stopped("Stop")]);
    expect(state(evidence({ ...entry, ready: { actionId, actionDigest: digest, at: at(12) } as AgentLifecycleEntry["ready"] })).state).toBe("idle");
    // The tool call that wrote the ready file may end after the receipt.
    expect(state(evidence({ ...entry, ready: { actionId, actionDigest: digest, at: at(12) } as AgentLifecycleEntry["ready"],
      toolActivity: { ...entry.toolActivity, at: at(13) } })).state).toBe("idle");
    const waiting = evidence(entry);
    waiting.cursors.agents.codex!.status = "waiting-peer";
    expect(state(waiting).state).toBe("idle");
    // An order alone, or a prompt line that could take keys, proves nothing.
    const ordered = accepted();
    expect(state(evidence({ ...ordered, action: { ...ordered.action!, delivery: "injected", acceptedAt: null }, lastEvent: null, lastEventAt: null })).state).toBe("unknown");
  });
});

describe("blocks and doubt", () => {
  it("tells a dead pane from one that could not be read", () => {
    expect(state(evidence(accepted()), { status: "dead" })).toMatchObject({ state: "gone", reasons: ["gone"] });
    expect(state(evidence(accepted()), { status: "unavailable" })).toMatchObject({ state: "unknown", reasons: [], observed: false });
    expect(state(evidence(accepted(), { holds: [hold({ reason: "harness-gone" })] })).state).toBe("gone");
  });

  it.each([
    ["Claude", "claude", claudeMenu], ["Codex", "codex", codexMenu],
    ["Grok", "grok", "Do you want to run this?\n❯ 1. Yes\n  2. No"], ["Muse", "muse", "Would you like to continue?\n> 1. Allow once\n  2. Deny"]
  ])("finds a hidden %s approval menu over owed work and in manual mode", (_name, agent, text) => {
    const pane: PaneSample = { status: "live", text };
    expect(state(evidence(accepted(agent), {}, null, agent), pane, null, agent).state).toBe("blocked-permission");
    expect(state(undefined, pane, null, agent).state).toBe("blocked-permission");
    // Answered: the same page without its menu is no longer blocked.
    expect(state(undefined, idle, null, agent).state).toBe("unknown");
  });

  it.each([
    ["quoted with a composer below", `${claudeMenu}\n\n> ok\n❯ `],
    ["history above later output", `${claudeMenu}\n⏺ Done\nAll tests pass\nNothing else to do\n❯ `],
    ["without an active choice", claudeMenu.replace("❯ 1", "  1")],
    ["without a question", claudeMenu.replace("Do you want to proceed?", "Options:")],
    ["with only one kind of answer", "Do you want to pick a color?\n❯ 1. Red\n  2. Blue"],
    ["typed as a draft", "❯ Do you want to proceed? 1. Yes 2. No"]
  ])("does not call text %s a live menu", (_name, text) => {
    expect(state(undefined, { status: "live", text }, null, "claude").reasons).toEqual([]);
  });

  it("treats a permission event as doubt until a menu confirms it", () => {
    const asked = evidence(accepted(), {}, seenEvent("permission", 5));
    expect(state(asked).state).toBe("unknown");
    expect(state(asked, { status: "live", text: codexMenu }).state).toBe("blocked-permission");
    // An unrelated tool finishing says nothing about a request that may still be open.
    const entry = accepted();
    expect(state(evidence({ ...entry, toolActivity: { ...entry.toolActivity, at: at(9) } }, {}, seenEvent("permission", 5))).state).toBe("unknown");
  });

  it("reports an empty allowance only on confirmed evidence", () => {
    const held = (fields: Partial<Hold>) => state(evidence(accepted(), { holds: [hold(fields)] }));
    expect(held({ evidence: exhausted("usage-window") }).state).toBe("out-of-allowance");
    expect(held({ evidence: exhausted("billing") }).state).toBe("out-of-allowance");
    for (const doubtful of [{ evidence: exhausted("usage-window", "reported") }, { evidence: exhausted("throttled") }, {},
      { evidence: exhausted("usage-window"), resetsAt: at(500), confidence: "exact" as const }]) expect(held(doubtful)).toMatchObject({ state: "unknown", reasons: [] });
    // A hold for work that was superseded no longer applies.
    expect(held({ evidence: exhausted("usage-window"), actionId: otherAction }).state).toBe("working");
    const pane = (text: string, agent = "claude") => state(undefined, { status: "live", text }, null, agent).state;
    expect(pane("Usage limit reached · resets 3am\n❯ ")).toBe("out-of-allowance");
    expect(pane("You've hit your weekly limit\n❯ ")).toBe("out-of-allowance");
    expect(pane("Usage limit reached\nUsage limit reset · continuing automatically\n❯ ")).toBe("unknown");
    expect(pane("The docs say: Usage limit reached\n❯ ")).toBe("unknown");
  });

  it("keeps a failed or exhausted quota read from vouching for accepted work", () => {
    const seen = evidence(accepted());
    const safety = (resource: object | null) => ({ ...seen, cursors: { ...seen.cursors,
      actionSafety: { codex: { actionId, resource } } as unknown as CursorsState["actionSafety"] } });
    expect(state(safety({ failures: 0, terminal: null })).state).toBe("working");
    expect(state(safety({ failures: 1, terminal: null })).state).toBe("unknown");
    expect(state(safety({ failures: 0, terminal: "no answer" })).state).toBe("unknown");
  });
});

describe("questions", () => {
  const ask = (kind: NonNullable<CursorsState["ownerQuestion"]>["kind"], derived: object, activeRoster = ["codex", "claude"]) => {
    const base = evidence(accepted());
    return { ...base, cursors: { ...base.cursors, activeRoster, derived: { ...base.cursors.derived, ...derived } as CursorsState["derived"],
      ownerQuestion: { id: "44444444-4444-4444-8444-444444444444", kind, round: 1, askedAt: at(1), allowedAnswers: ["retry", "abandon"] } as unknown as
        CursorsState["ownerQuestion"] } };
  };

  it("names the author under review, and nobody when that is not unique", () => {
    const plan = ask("plan-revision-limit", { planSelection: { selectedAgents: ["claude"] } });
    expect(pendingQuestion(plan)).toMatchObject({ agent: "claude", text: expect.stringContaining("coord answer 44444444-4444-4444-8444-444444444444 retry|abandon --issue 1") });
    expect(state(plan, idle, null, "claude").reasons).toEqual(["needs-decision"]);
    expect(state(plan).state).toBe("working");
    expect(pendingQuestion(ask("ballot-escalation", { implementationSelection: { reviser: "codex" } }))?.agent).toBe("codex");
    expect(pendingQuestion(ask("plan-ballot-escalation", { planSelection: { selectedAgents: ["claude", "codex"] } }))?.agent).toBeNull();
    expect(pendingQuestion(ask("ballot-escalation", { implementationSelection: { reviser: "claude" } }, ["codex"]))?.agent).toBeNull();
    expect(pendingQuestion(ask("ballot-escalation", {}))?.agent).toBeNull();
  });

  it("keeps the question listed when something more urgent takes the chip", () => {
    const seen = ask("ballot-escalation", { implementationSelection: { reviser: "codex" } });
    const both = state(seen, { status: "live", text: codexMenu });
    expect(both).toMatchObject({ state: "blocked-permission", reasons: ["blocked-permission", "needs-decision"] });
    const entries = new AttentionEpisodes().update({ codex: both }, pendingQuestion(seen));
    expect(entries.map((entry) => [entry.reason, entry.agent])).toEqual([["needs-decision", "codex"], ["blocked-permission", "codex"]]);
  });
});

it("names each stretch of trouble once, through failed reads, until it really ends", () => {
  const episodes = new AttentionEpisodes();
  const seen = (reasons: AgentAttention["reasons"], observed = true) =>
    episodes.update({ codex: { state: reasons[0] ?? "unknown", reasons, observed, activity: null } }, null).map((entry) => entry.id);
  const [first] = seen(["blocked-permission"]);
  expect(seen(["blocked-permission"])).toEqual([first]);
  expect(seen([], false)).toEqual([]);
  expect(seen(["blocked-permission"])).toEqual([first]);
  expect(seen([])).toEqual([]);
  const [second] = seen(["blocked-permission"]);
  expect(second).not.toBe(first);
});

it("polls without creating or changing any state, including for an issue without lifecycle records", () => {
  const { paths } = fixture();
  for (let poll = 0; poll < 3; poll += 1) {
    const seen = readIssueEvidence(paths);
    expect(seen).toMatchObject({ lifecycle: null, observations: { claude: null, codex: null } });
    expect(state(seen).state).toBe("unknown");
  }
  expect(existsSync(paths.agentLifecycle)).toBe(false);
  const f = safetyFixture("codex");
  const before = [f.paths.agentLifecycle, f.paths.cursors, f.paths.start].map((path) => readFileSync(path, "utf8"));
  expect(readIssueEvidence(f.paths)?.lifecycle).not.toBeNull();
  expect([f.paths.agentLifecycle, f.paths.cursors, f.paths.start].map((path) => readFileSync(path, "utf8"))).toEqual(before);
  rmSync(f.paths.cursors);
  expect(readIssueEvidence(f.paths)).toBeNull();
  // An unreadable issue hides nothing the pane itself shows, and vouches for nothing else.
  expect(state(null).state).toBe("unknown");
  expect(state(null, { status: "live", text: codexMenu })).toMatchObject({ state: "blocked-permission", observed: false });
});
