import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readAction, writeAction } from "../src/action.js";
import { markActionInjected, observeAgentLifecycle, readAgentLifecycle } from "../src/agentLifecycle.js";
import { BareMirror } from "../src/mirror.js";
import { agentResponsePath, agentRuntimePaths } from "../src/paths.js";
import { buildOrder, CoordinatorRunLoop } from "../src/runLoop.js";
import {
  cursorsStateSchema,
  appendJournal,
  dropAgent,
  mutateCursorsState,
  readCursorsState,
  readJournal,
  readStartState,
  setPaused,
  writeCursorsState
} from "../src/state.js";
import { TmuxController } from "../src/tmux.js";
import { writeAgentResponse } from "../src/ballotResponse.js";
import { applyOwnerAnswer, dropOwnerAgent } from "../src/ownerControls.js";
import type { ConsensusBallotResponse } from "../src/protocol.js";
import * as stateModule from "../src/state.js";
import { actionIdFor, fixture, IDLE_PANE, safetyFixture } from "./support/runLoopFixture.js";

describe("effectful run loop", () => {
  // Muse sends no lifecycle callbacks: JOIN and each handoff rest on complete and ready alone.
  it.each(["claude", "muse"])("records %s ready before verification and sends the next action exactly once after acceptance", async (vendor) => {
    const f = safetyFixture(vendor);
    await f.tick(); f.advance(10);
    if (vendor !== "muse") f.working();
    const runtime = agentRuntimePaths(f.paths, vendor);
    const completedId = readCursorsState(f.paths).agents[vendor]!.actionId!;
    const start = readStartState(f.paths);
    let sha = "d".repeat(40);
    const plan = ["Exact File List to be changed or deleted", "Exact file list to be created", "Reuse and Scope", "Tests",
      "Alternatives Rejected", "Risks and Mitigations", "Conclusion"].map((heading) => `## ${heading}\n\n\`src/main.ts\`\n`).join("\n");
    const mirror = new BareMirror(f.paths.mirror, start.origin, async (args) => {
      if (args[2] === "rev-parse") return { exitCode: 0, stdout: Buffer.from(`${sha}\n`), stderr: "" };
      if (args[2] === "show") return { exitCode: 0, stdout: Buffer.from(args[3]?.endsWith("plan.md") ? plan : JSON.stringify({
        protocolVersion: 1, artifact: "participation-ready", issue: start.issue, issueSessionId: start.issueSessionId,
        agent: vendor, baselineSha: start.baselineSha, automationDigest: start.automationDigest
      })), stderr: "" };
      return { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" };
    });
    writeFileSync(runtime.complete, sha);
    writeFileSync(runtime.ready, `ready ${completedId}\n`);
    // The receipt is consumed into state before verification; the pane refuses the next action's first send.
    f.ui.foreground = "bash";
    const loop = f.makeLoop({ mirror });
    await loop.runTick();
    expect(existsSync(runtime.ready)).toBe(false);
    expect(readAgentLifecycle(f.paths).agents[vendor]!.ready).toEqual({ actionId: completedId, at: f.now() });
    expect(f.ui.sends).toBe(1);
    f.ui.foreground = "harness";
    for (let tick = 0; tick < 5; tick++) { f.advance(1_000); await loop.runTick(); }
    const next = readCursorsState(f.paths).agents[vendor]!;
    expect(next.lastAcceptedActionId).toBe(completedId);
    expect(next.actionId).not.toBe(completedId);
    expect(f.ui.sends).toBe(2);
    expect(f.ui.sentTexts.at(-1)).toContain(next.actionId!);
    expect(readAgentLifecycle(f.paths).agents[vendor]!.ready).toBeNull();
    expect(readJournal(f.paths).filter((event) => event.type === "nudged" && event.actionId === next.actionId)).toEqual([
      expect.objectContaining({ details: expect.objectContaining({ readyFor: completedId }) })
    ]);
    // A second handoff, again from complete and ready alone.
    if (vendor !== "muse") f.working();
    sha = "e".repeat(40);
    writeFileSync(runtime.complete, sha);
    writeFileSync(runtime.ready, `ready ${next.actionId}\n`);
    for (let tick = 0; tick < 5; tick++) { f.advance(1_000); await loop.runTick(); }
    const third = readCursorsState(f.paths).agents[vendor]!;
    expect(third.lastAcceptedActionId).toBe(next.actionId);
    expect(f.ui.sends).toBe(3);
    expect(f.ui.sentTexts.at(-1)).toContain(third.actionId!);
    expect(readJournal(f.paths).filter((event) => event.type === "nudged" && event.actionId === third.actionId)).toEqual([
      expect.objectContaining({ details: expect.objectContaining({ readyFor: next.actionId }) })
    ]);
  });

  it.each(["valid", "current-id", "hook-after", "wrong-id", "malformed", "missing", "stale"])(
    "consumes ready receipts by action identity only: %s", async (scenario) => {
      const f = safetyFixture("claude");
      f.ui.foreground = "bash";
      await f.tick(); // order, but never send
      const cursor = readCursorsState(f.paths).agents.claude;
      const previous = actionIdFor("claude", 42);
      mutateCursorsState(f.paths, (state) => ({ ...state, agents: { ...state.agents,
        claude: { ...state.agents.claude, lastAcceptedActionId: previous } } }));
      const runtime = agentRuntimePaths(f.paths, "claude");
      const id = scenario === "wrong-id" ? actionIdFor("claude", 43) : scenario === "current-id" ? cursor.actionId : previous;
      if (scenario === "stale") {
        // The current action was already sent, so a receipt for the previous one predates that send.
        const action = readAgentLifecycle(f.paths).agents.claude.action!;
        markActionInjected(f.paths, "claude", action.actionId, action.actionDigest, f.now());
      }
      if (scenario !== "missing") writeFileSync(runtime.ready, scenario === "malformed" ? "ready nope" : `ready ${id}\n`);
      f.advance(10);
      // Issue 396: a hook after the ready write no longer vetoes the send.
      if (scenario === "hook-after") observeAgentLifecycle(f.paths, "claude",
        { kind: "stopped", eventName: "Stop", sessionId: "session" }, f.now());
      f.ui.foreground = "harness";
      await f.tick();
      const sent = ["valid", "current-id", "hook-after"].includes(scenario);
      expect(f.ui.sends).toBe(sent ? 1 : 0);
      expect(existsSync(runtime.ready)).toBe(scenario === "malformed");
      const consumed = readJournal(f.paths).filter((event) => event.type === "agent-lifecycle" &&
        ["ready-consumed", "ready-ignored"].includes(String(event.details.event))).map((event) => event.details.event);
      expect(consumed).toEqual(sent ? ["ready-consumed"] : ["wrong-id", "stale"].includes(scenario) ? ["ready-ignored"] : []);
      expect(readJournal(f.paths).some((event) => event.details.code === "no-idle-sentinel" || event.details.code === "working")).toBe(false);
      await f.tick();
      expect(f.ui.sends).toBe(sent ? 1 : 0);
    }
  );

  it("prepares opaque actions for simultaneous agents", async () => {
    const { paths } = fixture();
    const loop = new CoordinatorRunLoop(paths, { tmux: null });
    const cursors = await loop.runTick();
    expect(cursors.agents.claude?.status).toBe("ordered");
    expect(cursors.agents.codex?.status).toBe("ordered");
    const action = readAction(agentRuntimePaths(paths, "codex").action);
    expect(action.submissionMode).not.toBe("response");
    if (action.submissionMode !== "response") {
      expect(action.requiredPath).toBe(".signals/issue-1/participation-ready-codex.json");
    }
    expect(action.body).not.toContain("gate-1-join");
    expect(action.body).toContain('"artifact": "participation-ready"');
    expect(action.body).toContain("```json");
    const start = readStartState(paths);
    expect(action.body).toContain(`"baselineSha": "${start.baselineSha}"`);
    expect(action.body).toContain(`"automationDigest": "${start.automationDigest}"`);
  });

  it("logs phase start timestamps and elapsed time once per transition", async () => {
    const { paths } = fixture();
    const startedAt = readStartState(paths).createdAt;
    const now = new Date(Date.parse(startedAt) + 65_250).toISOString();
    const messages: string[] = [];
    const loop = new CoordinatorRunLoop(paths, {
      tmux: null,
      now: () => now,
      log: (message) => messages.push(message)
    });
    await loop.runTick();
    await loop.runTick();
    expect(messages).toEqual([`Issue 1: R1.join; started at ${startedAt}`]);

    mutateCursorsState(paths, (current) =>
      cursorsStateSchema.parse({
        ...current,
        accepted: current.activeRoster.map((agent) => ({
          stepId: "R1.join" as const,
          agent,
          round: null,
          submissionSha: "c".repeat(40),
          path: `.signals/issue-1/participation-ready-${agent}.json`,
          acceptedAt: now
        })),
        agents: Object.fromEntries(
          current.activeRoster.map((agent) => {
            const cursor = current.agents[agent];
            if (cursor === undefined) throw new Error(`missing cursor ${agent}`);
            return [
              agent,
              { ...cursor, status: "waiting-peer", actionId: null, submissionSha: null, outstanding: [] }
            ];
          })
        )
      })
    );
    await loop.runTick();
    expect(messages).toEqual([
      `Issue 1: R1.join; started at ${startedAt}`,
      `Issue 1: R1.join → R2.plan; R1.join took 65.250s; started at ${now}`
    ]);
  });

  it("resumes the journaled phase clock and preserves revision rounds through completion", async () => {
    const { paths } = fixture();
    const start = readStartState(paths);
    const at = (seconds: number) => new Date(Date.parse(start.createdAt) + seconds * 1000).toISOString();
    let cursors = mutateCursorsState(paths, (current) => ({ ...current,
      issueCursor: { stepId: "R6.revise", gateId: "gate-6-consensus", round: 1 }
    })).state;
    appendJournal(paths, { type: "gate-advanced", details: { from: "R5.compare-ballot", to: "R6.revise", round: 1 } }, at(10));
    const messages: string[] = [];
    const controller = new AbortController();
    mutateCursorsState(paths, (current) => setPaused(current, true, at(11)));
    await new CoordinatorRunLoop(paths, {
      tmux: null, now: () => at(20), log: (message) => messages.push(message),
      sleep: async () => { controller.abort(); }
    }).run(controller.signal);
    expect(messages).toContain(`Issue 1: R6.revise (round 1); started at ${at(10)}`);
    cursors = mutateCursorsState(paths, (current) => setPaused(current, false, at(20))).state;
    messages.length = 0;

    const transitions = [
      { from: "R6.revise", to: "R6.ballot", round: 1 },
      { from: "R6.ballot", to: "R6.revise", round: 2 },
      { from: "R6.revise", to: "R7.finalize", round: null },
      { from: "R7.finalize", to: null, round: null }
    ] as const;
    for (const [index, transition] of transitions.entries()) {
      // Restart before every transition; elapsed time must include downtime and pauses.
      const loop = new CoordinatorRunLoop(paths, { tmux: null, now: () => at(30 + index * 10),
        log: (message) => messages.push(message) });
      cursors = await loop["applyDecisions"](start, cursors, [{ type: "advance-step", ...transition }]);
    }
    expect(messages).toEqual([
      `Issue 1: R6.revise (round 1) → R6.ballot (round 1); R6.revise (round 1) took 20.000s; started at ${at(30)}`,
      `Issue 1: R6.ballot (round 1) → R6.revise (round 2); R6.ballot (round 1) took 10.000s; started at ${at(40)}`,
      `Issue 1: R6.revise (round 2) → R7.finalize; R6.revise (round 2) took 10.000s; started at ${at(50)}`,
      "Issue 1: R7.finalize → complete; R7.finalize took 10.000s"
    ]);
  });

  it.each([false, true])("times owner-answer phase changes across runner restarts (restart: %s)", async (restart) => {
    const { paths } = fixture();
    const start = readStartState(paths);
    const at = (seconds: number) => new Date(Date.parse(start.createdAt) + seconds * 1000).toISOString();
    const questionId = actionIdFor("codex");
    mutateCursorsState(paths, (current) => ({ ...current,
      issueCursor: { stepId: "R6.ballot", gateId: "gate-6-consensus", round: 1 },
      ownerQuestion: { id: questionId, kind: "ballot-escalation", round: 1,
        allowedAnswers: ["retry", "revise", "abandon"], createdAt: at(15) }
    }));
    appendJournal(paths, { type: "gate-advanced", details: { from: "R6.revise", to: "R6.ballot", round: 1 } }, at(10));
    const messages: string[] = [];
    const makeLoop = () => new CoordinatorRunLoop(paths, { tmux: null, now: () => at(130),
      log: (message) => messages.push(message) });
    let loop = makeLoop();
    loop["logPhase"](start, readCursorsState(paths));
    messages.length = 0;
    applyOwnerAnswer(paths, questionId, "revise", at(100));
    // Reapplying an answer must not introduce another boundary.
    expect(applyOwnerAnswer(paths, questionId, "revise", at(110)).alreadyApplied).toBe(true);
    if (restart) loop = makeLoop();
    await loop.runTick({ observeOnly: true });
    await loop.runTick({ observeOnly: true });
    await loop["applyDecisions"](start, readCursorsState(paths), [
      { type: "advance-step", from: "R6.revise", to: "R6.ballot", round: 2 }
    ]);
    expect(messages).toEqual([
      `Issue 1: R6.ballot (round 1) → R6.revise (round 2); R6.ballot (round 1) took 90.000s; started at ${at(100)}`,
      `Issue 1: R6.revise (round 2) → R6.ballot (round 2); R6.revise (round 2) took 30.000s; started at ${at(130)}`
    ]);
  });

  it.each([false, true])("times drop-triggered phase resets once (amendment: %s)", async (amendment) => {
    const { paths } = fixture();
    const start = readStartState(paths);
    const at = (seconds: number) => new Date(Date.parse(start.createdAt) + seconds * 1000).toISOString();
    mutateCursorsState(paths, (current) => cursorsStateSchema.parse({ ...current,
      issueCursor: amendment
        ? { stepId: "R4.amend-ballot", gateId: "gate-4-implementations", round: 1 }
        : { stepId: "R5.compare", gateId: "gate-5-comparison", round: null },
      derived: { ...current.derived, planSelection: {
        kind: "plan-selection", algorithm: "plurality-active-roster-v1", inputSetHash: "f".repeat(64),
        activeRoster: current.activeRoster,
        inputs: [{ kind: "plan", agent: "claude", submissionSha: "1".repeat(40), path: ".plans/issue-1/plan.md" }],
        decisionId: `plan-selection:${"f".repeat(64)}`,
        supersedes: null, decidedAt: at(5), selectedAgents: ["claude"]
      } },
      ...(amendment ? { amendmentSequence: 1, pendingAmendment: {
        sequence: 1, request: { agent: "codex", commitSha: "d".repeat(40), path: ".signals/issue-1/implementation-ready-codex.json" },
        proposal: { protocolVersion: 1, artifact: "plan-amendment-request", issue: 1, issueSessionId: start.issueSessionId,
          agent: "codex", actionId: actionIdFor("codex"), inputSetHash: "e".repeat(64), scopeHash: "f".repeat(64),
          explanation: "Missing regression", additionalPaths: [{ path: "test/product.test.ts", reason: "Regression" }] },
        plans: [{ agent: "claude", commitSha: "1".repeat(40), path: ".plans/issue-1/plan.md" }],
        activeRoster: current.activeRoster, resume: { stepId: "R4.implement", round: null }, requestedAt: at(10)
      } } : {})
    }));
    appendJournal(paths, { type: amendment ? "amendment-requested" : "gate-advanced", details: {} }, at(10));
    const messages: string[] = [];
    const loop = new CoordinatorRunLoop(paths, { tmux: null, now: () => at(130), log: (message) => messages.push(message) });
    loop["logPhase"](start, readCursorsState(paths));
    messages.length = 0;
    dropOwnerAgent(paths, "claude", at(100));
    await loop.runTick({ observeOnly: true });
    await loop["applyDecisions"](start, readCursorsState(paths), [
      { type: "advance-step", from: "R4.implement", to: "R5.compare", round: null }
    ]);
    const from = amendment ? "R4.amend-ballot (round 1)" : "R5.compare";
    expect(messages).toEqual([
      `Issue 1: ${from} → R4.implement; ${from} took 90.000s; started at ${at(100)}`,
      `Issue 1: R4.implement → R5.compare; R4.implement took 30.000s; started at ${at(130)}`
    ]);
  });

  it("keeps the phase clock when an owner retry and drop leave the cursor unchanged", async () => {
    const { paths } = fixture();
    const start = readStartState(paths);
    const at = (seconds: number) => new Date(Date.parse(start.createdAt) + seconds * 1000).toISOString();
    const questionId = actionIdFor("codex");
    mutateCursorsState(paths, (current) => ({ ...current,
      issueCursor: { stepId: "R6.ballot", gateId: "gate-6-consensus", round: 1 },
      ownerQuestion: { id: questionId, kind: "ballot-escalation", round: 1,
        allowedAnswers: ["retry", "revise", "abandon"], createdAt: at(15) }
    }));
    appendJournal(paths, { type: "gate-advanced", details: { from: "R6.revise", to: "R6.ballot", round: 1 } }, at(10));
    const messages: string[] = [];
    const loop = new CoordinatorRunLoop(paths, { tmux: null, now: () => at(130), log: (message) => messages.push(message) });
    loop["logPhase"](start, readCursorsState(paths));
    applyOwnerAnswer(paths, questionId, "retry", at(100));
    dropOwnerAgent(paths, "claude", at(110));
    await loop.runTick({ observeOnly: true });
    await loop["applyDecisions"](start, readCursorsState(paths), [
      { type: "advance-step", from: "R6.ballot", to: "R6.revise", round: 2 }
    ]);
    expect(messages).toEqual([
      `Issue 1: R6.ballot (round 1); started at ${at(10)}`,
      `Issue 1: R6.ballot (round 1) → R6.revise (round 2); R6.ballot (round 1) took 120.000s; started at ${at(130)}`
    ]);
  });

  it("does not announce a phase transition when the state mutation fails", async () => {
    const { paths } = fixture();
    const messages: string[] = [];
    const loop = new CoordinatorRunLoop(paths, { tmux: null, log: (message) => messages.push(message) });
    const stale = readCursorsState(paths);
    mutateCursorsState(paths, (current) => setPaused(current, true));
    await expect(loop["applyDecisions"](readStartState(paths), stale, [
      { type: "advance-step", from: "R1.join", to: "R2.plan", round: null }
    ])).rejects.toThrow(stateModule.StateConflictError);
    expect(messages).toEqual([]);
  });

  it("clears malformed completion and reissues the same action with a concrete correction", async () => {
    const { paths } = fixture();
    const start = readStartState(paths);
    writeFileSync(
      paths.start,
      `${JSON.stringify(
        {
          ...start,
          agents: start.agents.map((agent) =>
            agent.id === "codex" ? { ...agent, delivery: "both", harnessProcess: "codex" } : agent
          )
        },
        null,
        2
      )}\n`
    );
    let literalNudges = 0;
    const tmux = new TmuxController(async (args) => {
      if (args[0] === "display-message") return { exitCode: 0, stdout: "0\tcodex\t0\n", stderr: "" };
      if (args[0] === "capture-pane") return { exitCode: 0, stdout: IDLE_PANE, stderr: "" };
      if (args[0] === "send-keys" && args.includes("-l")) literalNudges += 1;
      return { exitCode: 0, stdout: "", stderr: "" };
    });
    let nowMs = Date.now();
    const messages: string[] = [], verbose: string[] = [];
    const loop = new CoordinatorRunLoop(paths, { now: () => new Date(nowMs).toISOString(), tmux,
      log: (message) => messages.push(message), verbose: (message) => verbose.push(message) });
    await loop.runTick();
    const firstNudges = literalNudges;
    expect(firstNudges).toBeGreaterThan(0);
    const runtime = agentRuntimePaths(paths, "codex");
    const actionId = readCursorsState(paths).agents.codex?.actionId;
    nowMs += 60_000;
    rmSync(runtime.protocol);
    writeFileSync(runtime.complete, "not-a-sha\n");
    await loop.runTick();
    expect(readFileSync(runtime.protocol, "utf8")).toContain("coord containment-probe");
    expect(readCursorsState(paths).agents.codex).toMatchObject({ actionId, status: "ordered", attempt: 2 });
    expect(readAction(runtime.action).body).toContain("complete must contain a 40-character lowercase Git SHA");
    expect(messages).toContain("[WAIT] codex: submission needs correction; preparing its correction instructions (no owner action needed).");
    expect(verbose.join("\n")).toContain("complete must contain a 40-character lowercase Git SHA");
    expect(readJournal(paths).some((event) => event.type === "verify-result")).toBe(true);
    expect(readJournal(paths).some((event) => event.type === "nudged" && event.details.reissue === true)).toBe(true);
    expect(literalNudges).toBeGreaterThan(firstNudges);
  });


  it("journals each deferred reason once across repeated ticks and restarts", async () => {
    const { paths } = fixture();
    const start = readStartState(paths);
    writeFileSync(
      paths.start,
      `${JSON.stringify(
        {
          ...start,
          agents: start.agents.map((agent) =>
            agent.id === "codex" ? { ...agent, delivery: "both", harnessProcess: "codex" } : agent
          )
        },
        null,
        2
      )}\n`
    );
    const messages: string[] = [];
    const foreground = "bash";
    const tmux = new TmuxController(async (args) => {
      if (args[0] === "display-message") return { exitCode: 0, stdout: `0\t${foreground}\t0\t0\n`, stderr: "" };
      if (args[0] === "capture-pane") return { exitCode: 0, stdout: "some output", stderr: "" };
      return { exitCode: 0, stdout: "", stderr: "" };
    });
    const loop = new CoordinatorRunLoop(paths, { tmux, log: (message) => messages.push(message) });
    await loop.runTick();
    const first = readJournal(paths).filter((event) => event.type === "nudge-deferred" && event.agent === "codex");
    expect(first).toHaveLength(1);
    expect(first[0]?.details).toMatchObject({
      layer: "scrape",
      code: "foreground-mismatch",
      detail: "bash",
      // The action is out and unanswered, so the workflow is blocked on it.
      gateWaiting: true
    });
    expect(first[0]?.details.human).toBe("the foreground process is not this agent's harness");
    const printedOnce = messages.filter((message) => message.includes("the foreground process is not this agent's harness"));
    expect(printedOnce).toHaveLength(1);
    // The durable key suppresses journal and console repeats, including restart.
    await loop.runTick();
    expect(
      readJournal(paths).filter((event) => event.type === "nudge-deferred" && event.agent === "codex").length
    ).toBe(1);
    await new CoordinatorRunLoop(paths, { tmux, log: (message) => messages.push(message) }).runTick();
    expect(readJournal(paths).filter((event) => event.type === "nudge-deferred" && event.agent === "codex")).toHaveLength(1);
    expect(messages.filter((message) => message.includes("the foreground process is not this agent's harness"))).toHaveLength(1);
  });

  it("explains a Codex composer deferral once without printing or journalling the draft", async () => {
    const { paths } = fixture();
    const start = readStartState(paths);
    writeFileSync(paths.start, JSON.stringify({ ...start, agents: start.agents.map((agent) =>
      agent.id === "codex" ? { ...agent, delivery: "both", harnessProcess: "codex" } : agent) }));
    const draft = "private meeting notes";
    const tmux = new TmuxController(async (args) => {
      if (args[0] === "display-message") return { exitCode: 0, stdout: "0\tcodex\t0\t0", stderr: "" };
      if (args[0] === "capture-pane") return { exitCode: 0, stdout: `›\n  ${draft}\n? for shortcuts`, stderr: "" };
      return { exitCode: 0, stdout: "", stderr: "" };
    });
    const messages: string[] = [];
    const loop = new CoordinatorRunLoop(paths, { tmux, log: (message) => messages.push(message) });
    await loop.runTick();
    await loop.runTick();
    const events = readJournal(paths).filter((event) => event.type === "nudge-deferred" && event.agent === "codex");
    expect(events).toHaveLength(1);
    const detail = "2 composer lines, line 2 [text redacted]";
    expect(events[0]?.details).toMatchObject({ code: "codex-composer-not-ready", detail });
    const waits = messages.filter((message) => message.includes("waiting to send to codex"));
    expect(waits).toHaveLength(1);
    expect(waits[0]).toContain(detail);
    expect(waits[0]).toContain("clear any text in the prompt box");
    expect(waits[0]).toContain("press n and select codex");
    expect(messages.join("\n")).not.toContain(draft);
    expect(JSON.stringify(events)).not.toContain(draft);
  });

  it.each(["accepted", "reread"] as const)("does not report %s work as waiting to send", async (state) => {
    const { paths } = fixture();
    const start = readStartState(paths);
    writeFileSync(paths.start, `${JSON.stringify({ ...start, agents: start.agents.map((agent) =>
      agent.id === "codex" ? { ...agent, delivery: "both", harnessProcess: "codex" } : agent) }, null, 2)}\n`);
    const messages: string[] = [];
    let foreground = "bash";
    const tmux = new TmuxController(async (args) => {
      if (args[0] === "display-message") return { exitCode: 0, stdout: `0\t${foreground}\t0\t0\n`, stderr: "" };
      if (args[0] === "capture-pane") return { exitCode: 0, stdout: "• working", stderr: "" };
      return { exitCode: 0, stdout: "", stderr: "" };
    });
    const loop = new CoordinatorRunLoop(paths, { tmux, log: (message) => messages.push(message) });
    await loop.runTick();
    expect(messages.join("\n")).toContain("waiting to send to codex");
    const action = readAgentLifecycle(paths).agents.codex!.action!;
    if (state === "accepted") {
      observeAgentLifecycle(paths, "codex", { kind: "prompt-submitted", eventName: "UserPromptSubmit", sessionId: "session-1",
        turnId: "turn-1", actionId: action.actionId, actionDigest: action.actionDigest });
    } else {
      // Not JOIN and no ready receipt: the agent may pick the action up by rereading, so nothing is sent or reported.
      mutateCursorsState(paths, (current) => ({ ...current, agents: { ...current.agents,
        codex: { ...current.agents.codex!, lastAcceptedActionId: actionIdFor("codex", 9) } } }));
    }
    foreground = "codex";
    messages.length = 0;
    await loop.runTick();
    const deferred = readJournal(paths).filter((event) => event.type === "nudge-deferred" && event.agent === "codex");
    expect(deferred).toHaveLength(1);
    expect(deferred[0]?.details).toMatchObject({ code: "foreground-mismatch", gateWaiting: true });
    expect(messages.join("\n")).not.toContain("waiting to send to codex");
    expect(readJournal(paths).filter((event) => event.type === "nudged")).toHaveLength(0);
    expect(readCursorsState(paths).agents.codex?.status).toBe("ordered");
  });

  it("does not turn delayed correlation into a health warning when lifecycle hooks are live", async () => {
    const { paths } = fixture();
    const start = readStartState(paths);
    writeFileSync(
      paths.start,
      `${JSON.stringify(
        {
          ...start,
          agents: start.agents.map((agent) =>
            agent.id === "codex" ? { ...agent, delivery: "both", harnessProcess: "codex" } : agent
          )
        },
        null,
        2
      )}\n`
    );
    let nowMs = Date.parse("2026-08-18T00:00:00.000Z");
    let paneText = IDLE_PANE;
    const messages: string[] = [];
    const tmux = new TmuxController(async (args) => {
      if (args[0] === "display-message") return { exitCode: 0, stdout: "0\tcodex\t0\t0\n", stderr: "" };
      if (args[0] === "capture-pane") return { exitCode: 0, stdout: paneText, stderr: "" };
      return { exitCode: 0, stdout: "", stderr: "" };
    });
    const loop = new CoordinatorRunLoop(paths, {
      tmux,
      now: () => new Date(nowMs).toISOString(),
      log: (message) => messages.push(message)
    });
    // The session announced itself, so the bridge is demonstrably up.
    observeAgentLifecycle(
      paths,
      "codex",
      { kind: "session-start", eventName: "SessionStart", sessionId: "session-1" },
      new Date(nowMs).toISOString()
    );
    nowMs += 1_000;
    await loop.runTick();
    const actionId = readCursorsState(paths).agents.codex?.actionId;
    paneText = actionId as string;
    nowMs += 45_000 + 1;
    await loop.runTick();
    expect(readAgentLifecycle(paths).agents.codex).toMatchObject({
      health: "unknown",
      degradedCause: null
    });
    const text = messages.join("\n");
    expect(text).not.toContain("no lifecycle signal correlated with the last delivery");
    expect(text).not.toContain("Restart");
    const degraded = readJournal(paths).find((event) => event.type === "agent-observability-degraded");
    expect(degraded).toBeUndefined();
  });

  it("does not warn at 45 seconds and never treats Stop as authority to resend", async () => {
    const { paths } = fixture();
    const start = readStartState(paths);
    writeFileSync(
      paths.start,
      `${JSON.stringify(
        {
          ...start,
          agents: start.agents.map((agent) =>
            agent.id === "codex" ? { ...agent, delivery: "both", harnessProcess: "codex" } : agent
          )
        },
        null,
        2
      )}\n`
    );
    let nowMs = Date.parse("2026-08-18T00:00:00.000Z");
    let literalNudges = 0;
    let paneText = IDLE_PANE;
    const messages: string[] = [];
    const tmux = new TmuxController(async (args) => {
      if (args[0] === "display-message") return { exitCode: 0, stdout: "0\tcodex\t0\n", stderr: "" };
      if (args[0] === "capture-pane") return { exitCode: 0, stdout: paneText, stderr: "" };
      if (args[0] === "send-keys" && args.includes("-l")) literalNudges += 1;
      return { exitCode: 0, stdout: "", stderr: "" };
    });
    const loop = new CoordinatorRunLoop(paths, {
      tmux,
      now: () => new Date(nowMs).toISOString(),
      log: (message) => messages.push(message)
    });
    await loop.runTick();
    expect(literalNudges).toBe(1);
    const actionId = readCursorsState(paths).agents.codex?.actionId;
    expect(actionId).toMatch(/^[0-9a-f-]{36}$/);
    paneText = actionId as string;
    await loop.runTick();
    expect(literalNudges).toBe(1);
    nowMs += 45_000 - 1;
    await loop.runTick();
    expect(literalNudges).toBe(1);
    nowMs += 1;
    await loop.runTick();
    expect(literalNudges).toBe(1);
    expect(readAgentLifecycle(paths).agents.codex?.health).toBe("unknown");
    expect(messages.join("\n")).not.toContain("Restart codex's CLI");
    const action = readAgentLifecycle(paths).agents.codex?.action;
    expect(action).not.toBeNull();
    observeAgentLifecycle(
      paths,
      "codex",
      {
        kind: "prompt-submitted",
        eventName: "UserPromptSubmit",
        sessionId: "session-1",
        turnId: "turn-1",
        actionId: action!.actionId,
        actionDigest: action!.actionDigest
      },
      new Date(nowMs + 1).toISOString()
    );
    observeAgentLifecycle(
      paths,
      "codex",
      {
        kind: "stopped",
        eventName: "Stop",
        sessionId: "session-1",
        turnId: "turn-1"
      },
      new Date(nowMs + 2).toISOString()
    );
    nowMs += 10_000;
    await loop.runTick();
    await loop.runTick();
    expect(literalNudges).toBe(1);
    expect(readCursorsState(paths).agents.codex).toMatchObject({ actionId, status: "ordered" });
    expect(readAgentLifecycle(paths).agents.codex?.action).toMatchObject({ delivery: "accepted", turnId: "turn-1" });
    const nudged = readJournal(paths).filter((event) => event.type === "nudged" && event.agent === "codex");
    expect(nudged).toHaveLength(1);
  });

  it("sends JOIN despite a stale working report and lets owner reminders bypass the composer veto", async () => {
    const { paths } = fixture();
    const start = readStartState(paths);
    writeFileSync(paths.start, `${JSON.stringify({ ...start, agents: start.agents.map((agent) =>
      agent.id === "codex" ? { ...agent, delivery: "both", harnessProcess: "codex" } : agent) }, null, 2)}\n`);
    // The previous turn's Stop never reached this issue; that no longer matters to delivery.
    observeAgentLifecycle(paths, "codex", { kind: "prompt-submitted", eventName: "UserPromptSubmit", sessionId: "session-1", turnId: "turn-0" });
    let literalNudges = 0;
    let body = "• done";
    let draft = "";
    let nowMs = Date.now();
    const tmux = new TmuxController(async (args) => {
      if (args[0] === "display-message") return { exitCode: 0, stdout: "0\tcodex\t0\n", stderr: "" };
      if (args[0] === "capture-pane") return { exitCode: 0, stdout: `${body}\n\n› ${draft}\n\n  ? for shortcuts`, stderr: "" };
      if (args[0] === "send-keys" && args.includes("-l")) literalNudges += 1;
      return { exitCode: 0, stdout: "", stderr: "" };
    });
    const loop = new CoordinatorRunLoop(paths, { tmux, now: () => new Date(nowMs).toISOString() });
    await loop.runTick();
    expect(literalNudges).toBe(1);
    expect(readAgentLifecycle(paths).agents.codex?.action?.delivery).toBe("injected");
    const nudged = readJournal(paths).filter((event) => event.type === "nudged" && event.agent === "codex");
    expect(nudged).toHaveLength(1);
    expect(nudged[0]?.details).toMatchObject({ readiness: "vendor-prompt" });
    expect(nudged[0]?.details).not.toHaveProperty("lifecycleOverride");
    await loop.runTick();
    expect(literalNudges).toBe(1);

    const action = readAgentLifecycle(paths).agents.codex!.action!;
    observeAgentLifecycle(paths, "codex", { kind: "prompt-submitted", eventName: "UserPromptSubmit", sessionId: "session-1",
      turnId: "turn-2", actionId: action.actionId, actionDigest: action.actionDigest }, new Date(++nowMs).toISOString());
    nowMs += 60_000;
    body = `• ${action.actionId} done`;
    draft = "owner is editing";
    loop.reminders().find((item) => item.label === "codex")!.request();
    await loop.runTick();
    expect(literalNudges).toBe(2);
    draft = "";
    loop.reminders().find((item) => item.label === "codex")!.request();
    await loop.runTick();
    expect(literalNudges).toBe(3);
    expect(readJournal(paths)).toContainEqual(expect.objectContaining({ type: "nudged", agent: "codex",
      actionId: action.actionId, details: expect.objectContaining({ owner: true }) }));
  });

  it("retries an action that a busy pane never injected", async () => {
    const { paths } = fixture();
    const start = readStartState(paths);
    writeFileSync(
      paths.start,
      `${JSON.stringify(
        {
          ...start,
          agents: start.agents.map((agent) =>
            agent.id === "codex" ? { ...agent, delivery: "both", harnessProcess: "codex" } : agent
          )
        },
        null,
        2
      )}\n`
    );
    let busy = true;
    let literalNudges = 0;
    const tmux = new TmuxController(async (args) => {
      if (args[0] === "display-message") {
        return { exitCode: 0, stdout: busy ? "0\tcodex\t1\n" : "0\tcodex\t0\n", stderr: "" };
      }
      if (args[0] === "capture-pane") return { exitCode: 0, stdout: IDLE_PANE, stderr: "" };
      if (args[0] === "send-keys" && args.includes("-l")) literalNudges += 1;
      return { exitCode: 0, stdout: "", stderr: "" };
    });
    const loop = new CoordinatorRunLoop(paths, { tmux });
    await loop.runTick();
    expect(literalNudges).toBe(0);
    expect(readAgentLifecycle(paths).agents.codex?.action?.delivery).toBe("ordered");

    busy = false;
    await loop.runTick();
    expect(literalNudges).toBe(1);
    expect(readAgentLifecycle(paths).agents.codex?.action?.delivery).toBe("injected");
    await loop.runTick();
    expect(literalNudges).toBe(1);
  });

  it("still clears a legacy degraded state when work reaches completion", async () => {
    const f = safetyFixture();
    await f.tick();
    const actionId = readCursorsState(f.paths).agents.codex!.actionId!;
    f.ui.text = actionId;
    f.advance(45_001);
    const { markActionWorkflowComplete, markObservabilityDegraded } = await import("../src/agentLifecycle.js");
    markObservabilityDegraded(f.paths, "codex", f.now()); // persisted by an older coordinator
    await f.tick();
    expect(f.messages.join("\n")).not.toMatch(/Restart|no lifecycle signal has ever arrived/);
    const cleared = markActionWorkflowComplete(f.paths, "codex", actionId, f.now());
    expect(cleared.clearedDegraded).toBe(true);
    expect(readAgentLifecycle(f.paths).agents.codex).toMatchObject({ health: "healthy", degradedCause: null });
  });

  it.each(["claude", "codex"])("does not resend to %s after a delayed SessionStart", async (vendor) => {
    const f = safetyFixture(vendor);
    await f.tick();
    expect(f.ui.sends).toBe(1);
    expect(readAgentLifecycle(f.paths).agents[vendor]).toMatchObject({ action: { delivery: "injected" } });
    f.advance(1_000);
    observeAgentLifecycle(f.paths, vendor, {
      kind: "session-start", eventName: "SessionStart", sessionId: "session-1"
    }, f.now());
    // The prompt may already be running in this first-seen session: it is not fresh.
    expect(readAgentLifecycle(f.paths).agents[vendor]?.freshSession).toBe(false);
    f.ui.text = "ready\n❯"; // The action UUID has scrolled out of the captured viewport.
    f.advance(120_000);
    await f.tick();
    await f.tick();
    expect(f.ui.sends).toBe(1);
    expect(readAgentLifecycle(f.paths).agents[vendor]?.action?.delivery).toBe("injected");
    expect(readJournal(f.paths).some((event) => event.details?.event === "prompt-ready-action-absent")).toBe(false);
  });

  it.each(["claude", "codex", "muse"])("resends a lost %s prompt once after a quiet minute, then reports [WAIT], with no ack timer", async (vendor) => {
    const f = safetyFixture(vendor);
    f.ui.quiet = true;
    const loop = f.makeLoop();
    await loop.runTick();
    expect(f.ui.sends).toBe(1);
    // No prompt-submit ever arrives; neither 30 nor 60 seconds is a retry. The
    // first check after the send is the baseline; a quiet minute after it resends.
    for (const sends of [1, 1]) {
      f.advance(30_000);
      await loop.runTick();
      expect(f.ui.sends).toBe(sends);
    }
    f.advance(30_000);
    await loop.runTick();
    expect(f.ui.sends).toBe(2);
    expect(f.ui.sentTexts.at(-1)).toMatch(/^ ?If you already wrote complete for this action, only write its ready file\. Read and execute coordinator action /);
    expect(readAgentLifecycle(f.paths).agents[vendor]?.action?.resentAt).toBe(f.now());
    for (let minute = 0; minute < 15; minute++) { f.advance(60_000); await loop.runTick(); }
    expect(f.ui.sends).toBe(2);
    const actionId = readCursorsState(f.paths).agents[vendor]!.actionId!;
    expect(f.messages.filter((message) => message.startsWith(`[WAIT] Issue 1: ${vendor} owes action ${actionId} and has been quiet for`))).toHaveLength(1);
    expect(readJournal(f.paths).filter((event) => event.details.code === "stalled")).toHaveLength(1);
    expect(readAgentLifecycle(f.paths).agents[vendor]?.health).toBe("unknown");
    expect(readJournal(f.paths).some((event) => event.type === "agent-observability-degraded")).toBe(false);
  });

  it("does not degrade pull-only agents that are intentionally never injected", async () => {
    const { paths } = fixture();
    let nowMs = Date.parse("2026-08-18T00:00:00.000Z");
    const tmux = new TmuxController(async (args) =>
      args[0] === "display-message"
        ? { exitCode: 0, stdout: "0\tcodex\t0\n", stderr: "" }
        : { exitCode: 0, stdout: "", stderr: "" }
    );
    const loop = new CoordinatorRunLoop(paths, { tmux, now: () => new Date(nowMs).toISOString() });
    await loop.runTick();
    nowMs += 45_000;
    await loop.runTick();
    expect(readAgentLifecycle(paths).agents.codex?.health).toBe("unknown");
    expect(readJournal(paths).some((event) => event.type === "agent-observability-degraded")).toBe(false);
  });

  it("preserves completion and emits no artifact verdict on transient fetch failure", async () => {
    const { paths } = fixture();
    const mirror = new BareMirror(paths.mirror, "/origin.git", async () => ({
      exitCode: 1,
      stdout: Buffer.alloc(0),
      stderr: "fatal: network timeout"
    }));
    const loop = new CoordinatorRunLoop(paths, { tmux: null, mirror });
    await loop.runTick();
    const runtime = agentRuntimePaths(paths, "codex");
    writeFileSync(runtime.complete, `${"d".repeat(40)}\n`);
    await loop.runTick();
    expect(readFileSync(runtime.complete, "utf8")).toBe(`${"d".repeat(40)}\n`);
    expect(readCursorsState(paths).agents.codex).toMatchObject({ status: "intent" });
    expect(readJournal(paths).filter((event) => event.type === "verify-result")).toHaveLength(0);
  });

  it("holds rather than accepting an origin tip when a harness disappears without completion", async () => {
    const { paths } = fixture();
    let branch = "";
    const tip = "d".repeat(40);
    const mirror = new BareMirror(paths.mirror, "/origin.git", async (args) => {
      const command = args[2];
      if (command === "fetch") {
        branch = args.at(-1)?.includes("claude") === true ? "claude" : "codex";
        return { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" };
      }
      if (command === "rev-parse") return { exitCode: 0, stdout: Buffer.from(`${tip}\n`), stderr: "" };
      if (command === "merge-base") return { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" };
      if (command === "show") {
        return {
          exitCode: 0,
          stdout: Buffer.from(
            JSON.stringify({
              protocolVersion: 1,
              artifact: "participation-ready",
              issue: 1,
              issueSessionId: `issue-1:${"a".repeat(40)}`,
              agent: branch,
              baselineSha: "a".repeat(40),
              automationDigest: "b".repeat(64)
            })
          ),
          stderr: ""
        };
      }
      return { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" };
    });
    const tmux = new TmuxController(async (args) => {
      const target = args[args.indexOf("-t") + 1] ?? "";
      return target.includes("claude")
        ? { exitCode: 1, stdout: "", stderr: "gone" }
        : { exitCode: 0, stdout: "0\tcodex\t0\n", stderr: "" };
    });
    const loop = new CoordinatorRunLoop(paths, { mirror, tmux });
    await loop.runTick();
    const cursors = await loop.runTick();
    expect(cursors.accepted).toEqual([]);
    expect(cursors.paused).toBe(true);
    expect(cursors.holds).toEqual([expect.objectContaining({ agent: "claude", reason: "harness-gone", resetsAt: null })]);
    expect(readJournal(paths).some((event) => event.details.pushedThenDied === true)).toBe(false);
  });

  it.each(["pause", "abandon", "drop"] as const)(
    "does not overwrite a concurrent %s control while a fetch is in flight",
    async (control) => {
      const { paths } = fixture();
      let releaseFetch: (() => void) | undefined;
      let announceFetch: (() => void) | undefined;
      const fetchStarted = new Promise<void>((resolve) => (announceFetch = resolve));
      const fetchRelease = new Promise<void>((resolve) => (releaseFetch = resolve));
      const commands: string[] = [];
      const mirror = new BareMirror(paths.mirror, "/origin.git", async (args) => {
        const command = args[2] ?? "";
        commands.push(command);
        if (command === "fetch") {
          announceFetch?.();
          await fetchRelease;
          return { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" };
        }
        if (command === "rev-parse") {
          return { exitCode: 0, stdout: Buffer.from(`${"d".repeat(40)}\n`), stderr: "" };
        }
        return { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" };
      });
      const progress: string[] = [];
      const loop = new CoordinatorRunLoop(paths, { tmux: null, mirror, log: (message) => progress.push(message) });
      await loop.runTick();
      const completion = agentRuntimePaths(paths, "codex").complete;
      loop.reminders().find((item) => item.label === "codex")!.request();
      // The receipt is the one runtime file an agent writes, and it must not be
      // inside the tree that holds cursors.json and every peer's action.md.
      expect(completion.startsWith(`${paths.completesRoot}/`)).toBe(true);
      expect(completion.startsWith(`${paths.coordRoot}/`)).toBe(false);
      writeFileSync(completion, `${"d".repeat(40)}\n`);
      const pendingTick = loop.runTick();
      await fetchStarted;
      expect(progress.join("\n")).toContain("completion marker received; checking the submission");
      expect(progress.join("\n")).not.toContain("validated and accepted");
      expect(progress.join("\n")).toContain("codex: reminder not sent; terminal-unavailable.");
      mutateCursorsState(paths, (current) => {
        if (control === "pause") return setPaused(current, true);
        if (control === "drop") return dropAgent(current, "claude");
        return cursorsStateSchema.parse({ ...current, abandoned: true, updatedAt: new Date().toISOString() });
      });
      releaseFetch?.();
      const after = await pendingTick;
      if (control === "pause") expect(after.paused).toBe(true);
      if (control === "abandon") expect(after.abandoned).toBe(true);
      if (control === "drop") expect(after.activeRoster).toEqual(["codex"]);
      expect(after.accepted.some((submission) => submission.agent === "codex" && submission.stepId === "R1.join")).toBe(false);
      expect(readFileSync(completion, "utf8")).toBe(`${"d".repeat(40)}\n`);
      expect(commands).not.toContain("show");
    }
  );

  it("accepts an in-flight completion while an owner question remains open", async () => {
    const { paths } = fixture();
    const start = readStartState(paths);
    const current = readCursorsState(paths);
    const now = "2026-08-11T17:00:00.000Z";
    const actionId = "ce80f31a-6884-42cf-b0ff-b0fb27fc6cc8";
    const revisionPin = "e".repeat(40);
    const seeded = cursorsStateSchema.parse({
      ...current,
      issueCursor: { stepId: "R6.ballot", gateId: "gate-6-consensus", round: 1 },
      derived: {
        planSelection: null,
        implementationSelection: {
          kind: "implementation-selection",
          algorithm: "plurality-active-roster-v1",
          inputSetHash: "b".repeat(64),
          activeRoster: current.activeRoster,
          inputs: [
            {
              kind: "implementation",
              agent: "codex",
              submissionSha: "d".repeat(40),
              path: ".signals/issue-1/implementation-ready-codex.json",
              productPin: "f".repeat(40)
            }
          ],
          decisionId: `implementation-selection:${"b".repeat(64)}`,
          supersedes: null,
          decidedAt: now,
          winner: "codex",
          implementationPin: "f".repeat(40),
          reviser: "codex"
        },
        consensus: null
      },
      ownerQuestion: {
        id: "10000000-0000-4000-8000-000000000001",
        kind: "ballot-escalation",
        round: 1,
        allowedAnswers: ["retry", "revise", "abandon"],
        createdAt: now
      },
      agents: {
        ...current.agents,
        claude: {
          ...current.agents.claude,
          stepId: "R6.ballot",
          evidenceId: "consensus-response-accepted",
          submissionMode: "response",
          actionId,
          status: "ordered",
          updatedAt: now
        }
      },
      accepted: [
        {
          stepId: "R6.revise",
          agent: "codex",
          round: 1,
          submissionSha: "c".repeat(40),
          productPin: revisionPin,
          path: ".signals/issue-1/revision-ready-codex-round-1.json",
          acceptedAt: now
        }
      ],
      updatedAt: now
    });
    writeCursorsState(paths, seeded);
    const order = buildOrder(paths, start, seeded, "claude", "R6.ballot", 1, actionId);
    writeAction(paths.coordRoot, agentRuntimePaths(paths, "claude").action, order);
    const response: ConsensusBallotResponse = {
      requiredChanges: [],
      actionId,
      disposition: "approve",
      rationale: "The revision is ready."
    };
    const responsePath = agentResponsePath(paths, "claude", actionId);
    writeAgentResponse(responsePath, paths.issueRoot, response);
    writeFileSync(agentRuntimePaths(paths, "claude").complete, `response ${actionId}\n`);
    writeFileSync(agentRuntimePaths(paths, "claude").ready, `ready ${actionId}\n`);

    const progress: string[] = [];
    writeFileSync(paths.start, JSON.stringify({ ...start, reviewVerification: true }));
    let verifyCalls = 0;
    const loop = new CoordinatorRunLoop(paths, {
      tmux: null,
      processRunner: async () => { verifyCalls += 1; return { exitCode: 0, stdout: "", stderr: "" }; },
      log: (message) => progress.push(message)
    });
    loop.reminders().find((item) => item.label === "claude")!.request();
    const after = await loop.runTick();
    expect(verifyCalls).toBe(0);
    expect(after.reviewVerification).toBeUndefined();
    expect(progress.findIndex((message) => message.includes("completion marker received")))
      .toBeLessThan(progress.findIndex((message) => message.includes("private response validated and accepted")));
    expect(progress.join("\n")).not.toMatch(/approve|The revision is ready/);
    expect(after.ownerQuestion?.id).toBe("10000000-0000-4000-8000-000000000001");
    expect(after.acceptedResponses).toContainEqual(
      expect.objectContaining({
        stepId: "R6.ballot",
        agent: "claude",
        round: 1,
        disposition: "approve",
        actionId
      })
    );
    expect(after.agents.claude?.status).toBe("waiting-peer");
    expect(after.agents.claude?.lastAcceptedActionId).toBe(actionId);
    // The receipt is consumed into lifecycle state, ready for the agent's next action.
    expect(existsSync(agentRuntimePaths(paths, "claude").ready)).toBe(false);
    expect(readAgentLifecycle(paths).agents.claude?.ready?.actionId).toBe(actionId);
    expect(existsSync(agentRuntimePaths(paths, "claude").complete)).toBe(false);
    expect(existsSync(responsePath)).toBe(false);
  });
});
