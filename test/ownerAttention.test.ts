import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  applyLifecycleObservation,
  initialAgentLifecycle,
  initializeAgentLifecycle,
  readAgentLifecycle
} from "../src/agentLifecycle.js";
import { paneSampleFromCapture, projectOwnerAttention, sampleIssueAttention } from "../src/ownerAttention.js";
import { readCursorsState, readStartState, writeCursorsState, cursorsStateSchema } from "../src/state.js";
import { harnessPromptReadiness, panePermissionMenu } from "../src/tmux.js";
import { fixture, IDLE_PANE, safetyFixture } from "./support/runLoopFixture.js";

const now = "2026-09-22T12:00:00.000Z";
const later = "2026-09-22T12:01:00.000Z";
const actionId = "11111111-1111-4111-8111-111111111111";
const digest = "a".repeat(64);
const questionId = "22222222-2222-4222-8222-222222222222";

const owed = (agent = "codex") => {
  const state = initialAgentLifecycle([agent], now);
  return {
    ...state,
    agents: {
      ...state.agents,
      [agent]: {
        ...state.agents[agent]!,
        sessionId: "s1",
        action: {
          actionId, actionDigest: digest, delivery: "accepted" as const, orderedAt: now, injectedAt: now,
          acceptedAt: now, sessionId: "s1", turnId: "t1", workflowCompleteAt: null,
          sentHoldGeneration: null, resentAt: null, waitReportedAt: null, watch: null
        }
      }
    }
  };
};

const project = (
  overrides: Partial<Parameters<typeof projectOwnerAttention>[0]> = {},
  roster: string[] = ["codex"]
) => {
  const { paths } = fixture({ roster });
  initializeAgentLifecycle(paths, roster, now);
  return projectOwnerAttention({
    start: readStartState(paths),
    cursors: readCursorsState(paths),
    samples: roster.map((agentId) => paneSampleFromCapture(agentId, IDLE_PANE, { failed: false, alive: true })),
    lifecycle: readAgentLifecycle(paths).agents,
    observations: Object.fromEntries(roster.map((agentId) => [agentId, null])),
    ...overrides
  });
};

describe("owner attention projection", () => {
  it("covers the seven states and keeps a pending question counted once", () => {
    expect(project().chips.find((chip) => chip.agentId === "codex")?.state).toBe("idle");

    const { paths } = fixture({ roster: ["codex"] });
    initializeAgentLifecycle(paths, ["codex"], now);
    const start = readStartState(paths);
    const cursors = readCursorsState(paths);
    const withQuestion = cursorsStateSchema.parse({
      ...cursors,
      ownerQuestion: {
        id: questionId,
        kind: "plan-ballot-escalation",
        round: 1,
        allowedAnswers: ["retry", "revise", "abandon"],
        createdAt: now
      },
    });
    writeCursorsState(paths, withQuestion);
    const decision = projectOwnerAttention({
      start,
      cursors: withQuestion,
      samples: [paneSampleFromCapture("codex", IDLE_PANE, { failed: false, alive: true })],
      lifecycle: readAgentLifecycle(paths).agents,
      observations: { codex: null }
    });
    expect(decision.questionCount).toBe(1);
    expect(decision.chips.filter((chip) => chip.state === "needs-decision")).toHaveLength(1);
    expect(decision.chips.find((chip) => chip.agentId === null)?.state).toBe("needs-decision");

    expect(project({
      samples: [paneSampleFromCapture("codex", IDLE_PANE, { failed: false, alive: false })]
    }).chips.find((chip) => chip.agentId === "codex")?.state).toBe("gone");

    expect(project({
      samples: [paneSampleFromCapture("claude", "Do you want to proceed?\n❯ 1. Yes\n  2. No", { failed: false, alive: true })]
    }, ["claude"]).chips.find((chip) => chip.agentId === "claude")?.state).toBe("blocked-permission");

    expect(project({
      samples: [paneSampleFromCapture("codex", "usage limit reached", { failed: false, alive: true })]
    }).chips.find((chip) => chip.agentId === "codex")?.state).toBe("out-of-allowance");

    expect(project({
      samples: [paneSampleFromCapture("codex", IDLE_PANE, { failed: true, alive: null })]
    }).chips.find((chip) => chip.agentId === "codex")?.state).toBe("unknown");

    const working = owed();
    expect(project({
      samples: [paneSampleFromCapture("codex", "Working", { failed: false, alive: true })],
      lifecycle: working.agents
    }).chips.find((chip) => chip.agentId === "codex")?.state).toBe("working");
  });

  it("treats Stop, failure, session end, interrupt and waitReportedAt as working boundaries", () => {
    const { paths } = fixture({ roster: ["codex"] });
    const start = readStartState(paths);
    const cursors = readCursorsState(paths);
    const state = owed();
    expect(projectOwnerAttention({
      start, cursors,
      samples: [paneSampleFromCapture("codex", "Working", { failed: false, alive: true })],
      lifecycle: state.agents,
      observations: { codex: null }
    }).chips.find((chip) => chip.agentId === "codex")?.state).toBe("working");

    for (const event of ["Stop", "StopFailure", "SessionEnd"] as const) {
      const stopped = applyLifecycleObservation(state.agents.codex!, {
        kind: event === "StopFailure" ? "failed" : event === "SessionEnd" ? "session-end" : "stopped",
        eventName: event,
        sessionId: "s1",
        ...(event === "StopFailure" ? { failure: { vendor: "claude" as const, status: "error", error: null, errorDetails: null, lastAssistantMessage: null } } : {})
      }, later);
      expect(projectOwnerAttention({
        start, cursors,
        samples: [paneSampleFromCapture("codex", "Working", { failed: false, alive: true })],
        lifecycle: { ...state.agents, codex: stopped },
        observations: { codex: null }
      }).chips.find((chip) => chip.agentId === "codex")?.state).toBe("unknown");
      expect(stopped.action?.delivery).toBe("accepted");
      expect(stopped.action?.workflowCompleteAt).toBeNull();
    }

    const waited = {
      ...state.agents.codex!,
      action: { ...state.agents.codex!.action!, waitReportedAt: later }
    };
    expect(projectOwnerAttention({
      start, cursors,
      samples: [paneSampleFromCapture("codex", IDLE_PANE, { failed: false, alive: true })],
      lifecycle: { ...state.agents, codex: waited },
      observations: { codex: null }
    }).chips.find((chip) => chip.agentId === "codex")?.state).toBe("unknown");

    expect(projectOwnerAttention({
      start, cursors,
      samples: [paneSampleFromCapture("codex", IDLE_PANE, { failed: false, alive: true })],
      lifecycle: state.agents,
      observations: { codex: { kind: "interrupt", sessionId: "s1", actionId, actionDigest: digest, turnId: "t1", hookReceiptSequence: 1, observedAt: later } }
    }).chips.find((chip) => chip.agentId === "codex")?.state).toBe("unknown");

    const revived = {
      ...state.agents.codex!,
      lastEvent: "Stop",
      lastEventAt: later,
      toolActivity: { at: "2026-09-22T12:02:00.000Z", sequence: 2, pending: 0 }
    };
    expect(projectOwnerAttention({
      start, cursors,
      samples: [paneSampleFromCapture("codex", IDLE_PANE, { failed: false, alive: true })],
      lifecycle: { ...state.agents, codex: revived },
      observations: { codex: null }
    }).chips.find((chip) => chip.agentId === "codex")?.state).toBe("working");
  });

  it("does not initialize a missing lifecycle file while sampling a legacy issue", async () => {
    const { paths } = fixture({ roster: ["codex"] });
    writeFileSync(paths.agentLifecycle, "");
    unlinkSync(paths.agentLifecycle);
    expect(existsSync(paths.agentLifecycle)).toBe(false);
    await sampleIssueAttention({
      paths,
      samples: [paneSampleFromCapture("codex", IDLE_PANE, { failed: false, alive: true })]
    });
    expect(existsSync(paths.agentLifecycle)).toBe(false);
  });

  it("leaves readiness checks unchanged when a permission menu is visible", () => {
    const pane = "Do you want to proceed?\n❯ 1. Yes\n  2. No";
    const before = harnessPromptReadiness(IDLE_PANE, "claude");
    expect(panePermissionMenu(pane, "claude")).toBe(true);
    expect(harnessPromptReadiness(pane, "claude").ready).toBe(harnessPromptReadiness(pane, "claude").ready);
    expect(before.ready).toBe(harnessPromptReadiness(IDLE_PANE, "claude").ready);
    const f = safetyFixture("codex");
    expect(f.ui.text).toBe(IDLE_PANE);
  });

  it("uses pane evidence only for manual views and ignores quoted permission text", () => {
    const { paths } = fixture({ roster: ["codex"] });
    const start = readStartState(paths);
    const cursors = readCursorsState(paths);
    expect(projectOwnerAttention({
      start, cursors, manual: true,
      samples: [paneSampleFromCapture("codex", IDLE_PANE, { failed: false, alive: true })],
      lifecycle: {},
      observations: {}
    }).chips.find((chip) => chip.agentId === "codex")?.state).toBe("idle");
    expect(panePermissionMenu("> Do you want to proceed?\n> ❯ 1. Yes\n› draft", "claude")).toBe(false);
    expect(project({
      samples: [paneSampleFromCapture("codex", "Usage limit reset · continuing automatically", { failed: false, alive: true })]
    }).chips.find((chip) => chip.agentId === "codex")?.state).not.toBe("out-of-allowance");
  });
});
