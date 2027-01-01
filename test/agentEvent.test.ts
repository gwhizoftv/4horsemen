import { existsSync, readFileSync, statSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { extractPromptActionIdentity, handleAgentEvent, normalizeAgentEvent, normalizeCursorUsageEvent } from "../src/agentEvent.js";
import {
  initializeAgentLifecycle, currentDisplayEvent,
  initialAgentLifecycle,
  applyLifecycleObservation,
  markActionInjected,
  orderAgentAction,
  readAgentLifecycle
} from "../src/agentLifecycle.js";
import { createIssueRuntime, issueRuntimePaths } from "../src/paths.js";
import { initializeOperationalState, mutateCursorsState, readJournal } from "../src/state.js";
import { runCli } from "../src/cli.js";
import { classifyClaudeFailure, classifyCursorStatus, parseClaudeRateLimits } from "../src/resourceEvidence.js";
import { plainClone } from "./support/plainClones.js";
import { addConfig, git } from "./support/workspaceFixture.js";

vi.mock("../src/gitExec.js", async (importOriginal) =>
  (await import("./support/plainClones.js")).withPlainClones(await importOriginal()));

const actionId = "11111111-1111-4111-8111-111111111111";
const digest = "a".repeat(64);
const prompt = `Read and execute coordinator action ${actionId} digest ${digest} at /runtime/issue-86/agents/codex/action.md`;
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** One case keeps a real clone; the rest are about what an event does once its clone is known. */
const runtimeFixture = (agent: "codex" | "claude" | "cursor" | "antigravity" | "copilot", repository = false) => {
  const root = mkdtempSync(join(tmpdir(), "coord-agent-event-"));
  roots.push(root);
  const clone = join(root, "clone");
  mkdirSync(clone);
  const configPath = join(root, "config.json");
  const configuredAgent = { id: agent, root: clone, launcher: `start-${agent}.sh`, delivery: "both" as const };
  writeFileSync(
    configPath,
    `${JSON.stringify({
      project: "fixture",
      origin: "https://github.com/example/fixture.git",
      branch: "issue-{issue}/{agent}",
      agents: [configuredAgent],
      checks: [{ name: "true", argv: ["true"] }]
    })}\n`
  );
  const settings = { "coord.workspaceConfig": configPath, "consensus.agentId": agent };
  if (repository) {
    git(clone, "init", "-q");
    addConfig(clone, settings);
  } else plainClone(clone, settings);
  const paths = issueRuntimePaths(root, 86);
  createIssueRuntime(paths, [agent]);
  initializeOperationalState(paths, {
    issue: 86,
    issueSessionId: `issue-86:${"b".repeat(40)}`,
    baselineSha: "b".repeat(40),
    profile: "solo",
    originalRoster: [agent],
    branchTemplate: "issue-{issue}/{agent}",
    baseBranch: "main",
    maxRevisionRounds: 3,
    prPolicy: "coord-open-unmerged",
    automationDigest: "c".repeat(64),
    automationDigestScheme: "sha256-length-prefixed-v1",
    automationDigestSources: [{ id: "config", sha256: "c".repeat(64) }],
    trustedSourceCommit: "d".repeat(40),
    origin: "https://github.com/example/fixture.git",
    coordRoot: root,
    configPath,
    agents: [configuredAgent],
    checks: [{ name: "true", argv: ["true"] }],
    pollIntervalMs: 1000
  });
  initializeAgentLifecycle(paths, [agent]);
  return { clone, paths };
};

describe("vendor lifecycle event normalization", () => {
  it.each(["codex", "claude"] as const)("isolates %s display callbacks from the workflow", vendor => {
    const { clone, paths } = runtimeFixture(vendor);
    const event = (name: string, issue?: number, session = "s") => handleAgentEvent({
      vendor, clone, issue, raw: { session_id: session, hook_event_name: name, tool_input: "sensitive" }
    });
    event("SessionStart", 86);
    const journal = readJournal(paths);
    const before = readFileSync(paths.agentLifecycle, "utf8");
    expect(event("PermissionRequest").observed).toBe(false);
    expect(event("PermissionRequest", 86, "stale").observed).toBe(false);
    expect(event("PermissionRequest", 86).observed).toBe(true);
    const file = join(paths.issueRoot, "agents", vendor, "owner-observation.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).not.toContain("sensitive");
    const current = () => currentDisplayEvent(paths, vendor, readAgentLifecycle(paths).agents[vendor]!);
    expect(current()?.kind).toBe("permission");
    expect(event("Interrupt", 86).observed).toBe(true);
    expect(current()?.kind).toBe("interrupt");
    expect(readFileSync(paths.agentLifecycle, "utf8")).toBe(before);
    expect(readJournal(paths)).toEqual(journal);
    event("Stop", 86);
    expect(current()).toBeNull();
  });
  it("extracts the action UUID, digest, path, and issue from the exact nudge", () => {
    expect(extractPromptActionIdentity(prompt)).toEqual({
      actionId,
      actionDigest: digest,
      actionPath: "/runtime/issue-86/agents/codex/action.md",
      issue: 86
    });
    expect(extractPromptActionIdentity(`Read action ${actionId}`)).toBeNull();
  });

  it("normalizes Codex prompt and stop events with the same turn", () => {
    expect(
      normalizeAgentEvent("codex", {
        hook_event_name: "UserPromptSubmit",
        session_id: "thread-1",
        turn_id: "turn-1",
        prompt
      })
    ).toMatchObject({
      kind: "prompt-submitted",
      sessionId: "thread-1",
      turnId: "turn-1",
      actionId,
      actionDigest: digest
    });
    expect(
      normalizeAgentEvent("codex", {
        hook_event_name: "Stop",
        session_id: "thread-1",
        turn_id: "turn-1"
      })
    ).toMatchObject({ kind: "stopped", sessionId: "thread-1", turnId: "turn-1" });
  });

  it("maps Claude and Codex tool hooks to watchdog activity and keeps Stop free of execution state", () => {
    for (const vendor of ["claude", "codex"] as const) {
      expect(normalizeAgentEvent(vendor, { hook_event_name: "PreToolUse", session_id: "s" })).toEqual({ kind: "tool-start", eventName: "PreToolUse", sessionId: "s" });
      expect(normalizeAgentEvent(vendor, { hook_event_name: "PostToolUse", session_id: "s" })).toEqual({ kind: "tool-activity", eventName: "PostToolUse", sessionId: "s" });
    }
    expect(normalizeAgentEvent("claude", { hook_event_name: "PostToolUseFailure", session_id: "s" })).toMatchObject({ kind: "tool-activity" });
    const stop = normalizeAgentEvent("claude", { hook_event_name: "Stop", session_id: "claude-1", background_tasks: [{ id: "task-1" }] });
    expect(stop).toEqual({ kind: "stopped", eventName: "Stop", sessionId: "claude-1" });
    expect(
      normalizeAgentEvent("claude", { hook_event_name: "StopFailure", session_id: "claude-1" })
    ).toMatchObject({ kind: "failed" });
  });

  it("classifies Claude failures without inferring a deadline from anything but a fresh matching epoch", () => {
    const now = "2026-09-22T12:00:00.000Z";
    const epoch = (hours: number) => Date.parse(now) / 1000 + hours * 3600;
    const fields = (error: string, errorDetails: string | null = null) => ({ error, errorDetails, lastAssistantMessage: null });
    const telemetry = (fiveHour: number, sevenDay: number, observedAt = now, sessionId = "s1") => ({
      sessionId, observedAt,
      limits: parseClaudeRateLimits({ rate_limits: {
        five_hour: { used_percentage: fiveHour, resets_at: epoch(2) },
        seven_day: { used_percentage: sevenDay, resets_at: epoch(50) }
      } })!
    });
    const classify = (error: string, details: string | null, cached: ReturnType<typeof telemetry> | null) =>
      classifyClaudeFailure(fields(error, details), cached, { sessionId: "s1", now });
    expect(classify("authentication_failed", null, null).failureClass).toBe("auth-account");
    expect(classify("billing_error", null, telemetry(100, 0))).toMatchObject({ failureClass: "billing", resetsAt: null });
    expect(classify("server_error", null, null).failureClass).toBe("transport");
    expect(classify("invalid_request", "Prompt is too long", null).failureClass).toBe("context-overflow");
    expect(classify("invalid_request", "bad tool schema", null).failureClass).toBe("unknown");
    expect(classify("max_output_tokens", null, null).failureClass).toBe("unknown");
    // A typed rate limit alone, stale or foreign telemetry, or rendered clock text proves nothing.
    expect(classify("rate_limit", "Limit reached · resets 3:45pm", null)).toMatchObject({ failureClass: "unknown", resetsAt: null });
    expect(classify("rate_limit", null, telemetry(100, 0, "2026-09-22T11:54:00.000Z"))).toMatchObject({ failureClass: "unknown", resetsAt: null });
    expect(classify("rate_limit", null, telemetry(100, 0, now, "other"))).toMatchObject({ failureClass: "unknown", resetsAt: null });
    expect(classify("rate_limit", null, telemetry(40, 10)).failureClass).toBe("throttled");
    expect(classify("rate_limit", null, telemetry(100, 20))).toMatchObject({
      failureClass: "usage-window", classConfidence: "confirmed", resetsAt: new Date(epoch(2) * 1000).toISOString()
    });
    // Both applicable windows are kept; the later one governs the recheck.
    const both = classify("rate_limit", null, telemetry(100, 100));
    expect(both.windows.map((window) => window.limitId)).toEqual(["five_hour", "seven_day"]);
    expect(both.resetsAt).toBe(new Date(epoch(50) * 1000).toISOString());
    // A model-family restriction never borrows a general window's epoch.
    expect(classify("rate_limit", "Opus weekly limit reached", telemetry(100, 0))).toMatchObject({ failureClass: "usage-window", resetsAt: null });
    expect(parseClaudeRateLimits({ rate_limits: { five_hour: { used_percentage: 100, resets_at: epoch(2) * 1000 } } })?.fiveHour?.resetsAt).toBeNull();
    expect(classifyCursorStatus("aborted")).toBe("cancelled");
    expect(classifyCursorStatus("error")).toBe("unknown");
  });

  it("keeps actual Claude failure fields, redacted, and never journals or counts status renders as activity", () => {
    const { clone, paths } = runtimeFixture("claude");
    orderAgentAction(paths, "claude", actionId, digest, "2026-09-22T11:59:00.000Z");
    markActionInjected(paths, "claude", actionId, digest, "2026-09-22T11:59:00.000Z");
    const route = (raw: Record<string, unknown>, now: string, explicitEvent?: string) =>
      handleAgentEvent({ vendor: "claude", clone, environmentIssue: "86", raw, now, ...(explicitEvent === undefined ? {} : { explicitEvent }) });
    route({ hook_event_name: "UserPromptSubmit", session_id: "s1", prompt_id: "t1",
      prompt: `Read and execute coordinator action ${actionId} digest ${digest} at ${paths.issueRoot}/agents/claude/action.md` }, "2026-09-22T12:00:00.000Z");
    const before = readAgentLifecycle(paths).agents.claude!;
    const journal = readJournal(paths).length;
    const resetsAt = Date.parse("2026-09-22T15:00:00.000Z") / 1000;
    const render = { session_id: "s1", cwd: clone, model: { id: "x" }, rate_limits: { five_hour: { used_percentage: 100, resets_at: resetsAt } } };
    for (let index = 0; index < 100; index++) route(render, `2026-09-22T12:0${index < 50 ? 1 : 3}:00.000Z`, "status-line");
    const cached = readAgentLifecycle(paths).agents.claude!;
    expect(readJournal(paths)).toHaveLength(journal);
    expect(cached).toMatchObject({ lastEvent: before.lastEvent, lastEventAt: before.lastEventAt, sessionId: "s1" });
    // An identical re-render does not refresh the original observation age.
    expect(cached.claudeRateLimits).toMatchObject({ sessionId: "s1", observedAt: "2026-09-22T12:01:00.000Z" });
    route({ session_id: "other", rate_limits: render.rate_limits }, "2026-09-22T12:04:00.000Z", "status-line");
    expect(readAgentLifecycle(paths).agents.claude!.claudeRateLimits?.sessionId).toBe("s1");

    const failure = { hook_event_name: "StopFailure", session_id: "s1", error: "rate_limit",
      error_details: "\u001b[31mBearer abcdefghijklmnop\u001b[0m for owner@example.com · resets 3:45pm", last_assistant_message: "API Error: sk-ant-1234567890abcdef" };
    route(failure, "2026-09-22T12:05:00.000Z");
    const failed = readAgentLifecycle(paths).agents.claude!.lastFailure!;
    expect(failed).toMatchObject({
      actionId, sessionId: "s1", error: "rate_limit", resetsAt: "2026-09-22T15:00:00.000Z",
      evidence: { vendor: "claude", failureClass: "usage-window", classConfidence: "confirmed" }
    });
    expect(JSON.stringify(failed)).not.toMatch(/abcdefghijklmnop|owner@example.com|sk-ant/);
    expect(`${failed.errorDetails}`).not.toContain(String.fromCharCode(27));
    expect(failed.errorDetails).toContain("Bearer [redacted]");
    expect(readJournal(paths).at(-1)).toMatchObject({ type: "agent-lifecycle", details: { failureClass: "usage-window", correlated: true } });
    const afterFailure = readJournal(paths).length;
    route({ ...failure, error_details: "reworded" }, "2026-09-22T12:06:00.000Z");
    expect(readJournal(paths)).toHaveLength(afterFailure);
    expect(readAgentLifecycle(paths).agents.claude!.lastFailure?.evidence.observedAt).toBe(failed.evidence.observedAt);
  });

  it("correlates Cursor conversation and generation identifiers", () => {
    expect(
      normalizeAgentEvent("cursor", {
        hook_event_name: "beforeSubmitPrompt",
        conversation_id: "conversation-1",
        generation_id: "generation-1",
        prompt
      })
    ).toMatchObject({
      kind: "prompt-submitted",
      sessionId: "conversation-1",
      turnId: "generation-1",
      actionId,
      actionDigest: digest
    });
    expect(
      normalizeAgentEvent("cursor", {
        hook_event_name: "stop",
        conversation_id: "conversation-1",
        generation_id: "generation-1",
        status: "error"
      })
    ).toMatchObject({ kind: "failed", failure: { vendor: "cursor", status: "error" } });
    expect(
      normalizeAgentEvent("cursor", { hook_event_name: "stop", conversation_id: "conversation-1", status: "aborted" })
    ).toMatchObject({ kind: "failed", failure: { status: "aborted" } });
  });

  it("normalizes Cursor analytics hooks for tools and token usage", () => {
    expect(
      normalizeCursorUsageEvent("cursor", {
        hook_event_name: "postToolUse",
        conversation_id: "conversation-1",
        generation_id: "generation-1",
        tool_name: "Read"
      })
    ).toMatchObject({ kind: "tool-used", sessionId: "conversation-1", turnId: "generation-1", toolCalls: 1 });
    for (const hook_event_name of ["postToolUse", "postToolUseFailure"]) {
      expect(normalizeAgentEvent("cursor", { hook_event_name, conversation_id: "conversation-1", generation_id: "generation-1" }))
        .toEqual({ kind: "tool-activity", eventName: hook_event_name, sessionId: "conversation-1", turnId: "generation-1" });
    }
    expect(
      normalizeCursorUsageEvent("cursor", {
        hook_event_name: "afterAgentResponse",
        conversation_id: "conversation-1",
        generation_id: "generation-1",
        input_tokens: 12,
        output_tokens: 4,
        cache_read_tokens: 1,
        cache_write_tokens: 0
      })
    ).toMatchObject({
      kind: "turn-usage",
      tokens: { input: 12, output: 4, cacheRead: 1, cacheWrite: 0, reasoning: null }
    });
  });

  it.each(["codex", "claude", "cursor", "antigravity"] as const)("ends %s tool calls on Stop without any idle state", (vendor) => {
    const current = { ...initialAgentLifecycle([vendor]).agents[vendor]!, sessionId: "session",
      toolActivity: { sequence: 3, pending: 1, at: null } };
    const stop = normalizeAgentEvent(vendor, { session_id: "session", conversation_id: "session",
      background_tasks: [{ id: "task" }], fullyIdle: false }, "Stop")!;
    expect(applyLifecycleObservation(current, stop).toolActivity).toEqual({ sequence: 3, pending: 0, at: null });
  });

  it("reduces Antigravity status to session identity and invocations to activity", () => {
    expect(normalizeAgentEvent("antigravity", { conversation_id: "agy-1", agent_state: "working", pending_input_count: 2,
      task_count: 1, tool_confirmation_pending: true }, "status-line")).toEqual({ kind: "status", eventName: "status-line", sessionId: "agy-1" });
    for (const event of ["PreInvocation", "PostInvocation"]) {
      expect(normalizeAgentEvent("antigravity", { conversationId: "agy-1" }, event)).toEqual({ kind: "tool-activity", eventName: event, sessionId: "agy-1" });
    }
    expect(normalizeAgentEvent("antigravity", { conversationId: "agy-1", fullyIdle: false }, "Stop"))
      .toEqual({ kind: "stopped", eventName: "Stop", sessionId: "agy-1" });
  });

  it("normalizes Copilot camelCase lifecycle events, permissionRequest display events, failure classes, and session replacement", () => {
    expect(normalizeAgentEvent("copilot", { sessionId: "cop-1" }, "sessionStart"))
      .toEqual({ kind: "session-start", eventName: "sessionStart", sessionId: "cop-1" });
    expect(normalizeAgentEvent("copilot", { sessionId: "cop-1" }, "sessionEnd"))
      .toEqual({ kind: "session-end", eventName: "sessionEnd", sessionId: "cop-1" });
    expect(normalizeAgentEvent("copilot", { sessionId: "cop-1", prompt }, "userPromptSubmitted"))
      .toMatchObject({ kind: "prompt-submitted", eventName: "userPromptSubmitted", sessionId: "cop-1", actionId, actionDigest: digest });
    expect(normalizeAgentEvent("copilot", { sessionId: "cop-1" }, "preToolUse"))
      .toEqual({ kind: "tool-start", eventName: "preToolUse", sessionId: "cop-1" });
    expect(normalizeAgentEvent("copilot", { sessionId: "cop-1" }, "postToolUse"))
      .toEqual({ kind: "tool-activity", eventName: "postToolUse", sessionId: "cop-1" });
    expect(normalizeAgentEvent("copilot", { sessionId: "cop-1" }, "agentStop"))
      .toEqual({ kind: "stopped", eventName: "agentStop", sessionId: "cop-1" });
    expect(normalizeAgentEvent("copilot", { sessionId: "cop-1", error: { name: "RateLimitError", message: "You've hit your session rate limit." } }, "errorOccurred"))
      .toMatchObject({
        kind: "failed",
        eventName: "errorOccurred",
        sessionId: "cop-1",
        failure: { vendor: "copilot", error: "RateLimitError", errorDetails: "You've hit your session rate limit." }
      });

    const { clone, paths } = runtimeFixture("copilot");
    orderAgentAction(paths, "copilot", actionId, digest);
    markActionInjected(paths, "copilot", actionId, digest);
    handleAgentEvent({
      vendor: "copilot",
      clone,
      environmentIssue: "86",
      explicitEvent: "sessionStart",
      raw: { sessionId: "cop-s1" },
      now: "2026-09-22T12:00:00.000Z"
    });
    handleAgentEvent({
      vendor: "copilot",
      clone,
      environmentIssue: "86",
      explicitEvent: "userPromptSubmitted",
      raw: { sessionId: "cop-s1", prompt: `Read and execute coordinator action ${actionId} digest ${digest} at ${paths.issueRoot}/agents/copilot/action.md` },
      now: "2026-09-22T12:00:05.000Z"
    });
    const perm = handleAgentEvent({
      vendor: "copilot",
      clone,
      environmentIssue: "86",
      explicitEvent: "permissionRequest",
      raw: { sessionId: "cop-s1" },
      now: "2026-09-22T12:00:10.000Z"
    });
    expect(perm.observed).toBe(true);
    expect(existsSync(join(paths.issueRoot, "agents/copilot/owner-observation.json"))).toBe(true);

    // Failure classification for errorOccurred.
    handleAgentEvent({
      vendor: "copilot",
      clone,
      environmentIssue: "86",
      explicitEvent: "errorOccurred",
      raw: { sessionId: "cop-s1", error: { message: "Plan: 100% used" } },
      now: "2026-09-22T12:00:15.000Z"
    });
    expect(readAgentLifecycle(paths).agents.copilot!.lastFailure?.evidence).toMatchObject({
      vendor: "copilot",
      failureClass: "usage-window",
      classConfidence: "reported"
    });

    // Kill/relaunch session replacement resets action to ordered and freshSession=true.
    handleAgentEvent({
      vendor: "copilot",
      clone,
      environmentIssue: "86",
      explicitEvent: "sessionStart",
      raw: { sessionId: "cop-s2" },
      now: "2026-09-22T12:01:00.000Z"
    });
    expect(readAgentLifecycle(paths).agents.copilot).toMatchObject({
      sessionId: "cop-s2",
      freshSession: true,
      action: { actionId, delivery: "ordered" }
    });
  });

  it("never journals tool hooks, which only count as watchdog activity", () => {
    const { clone, paths } = runtimeFixture("claude");
    const route = (hook_event_name: string) => handleAgentEvent({ vendor: "claude", clone, environmentIssue: "86",
      raw: { hook_event_name, session_id: "s1", tool_name: "Bash" } });
    route("SessionStart");
    const journal = readJournal(paths).length;
    route("PreToolUse");
    route("PreToolUse");
    route("PostToolUse");
    expect(readJournal(paths)).toHaveLength(journal);
    expect(readAgentLifecycle(paths).agents.claude!.toolActivity).toMatchObject({ sequence: 3, pending: 1 });
  });

  it("routes a hook through clone identity into the separate lifecycle state", () => {
    const { clone, paths } = runtimeFixture("codex", true);
    orderAgentAction(paths, "codex", actionId, digest);
    markActionInjected(paths, "codex", actionId, digest);
    const exactPrompt = `Read and execute coordinator action ${actionId} digest ${digest} at ${paths.issueRoot}/agents/codex/action.md`;
    const result = handleAgentEvent({
      vendor: "codex",
      clone,
      environmentIssue: "86",
      raw: {
        hook_event_name: "UserPromptSubmit",
        session_id: "session-1",
        turn_id: "turn-1",
        prompt: exactPrompt
      }
    });
    expect(result.observed).toBe(true);
    expect(readAgentLifecycle(paths).agents.codex).toMatchObject({
      health: "healthy",
      action: { delivery: "accepted", sessionId: "session-1", turnId: "turn-1" }
    });
    expect(readJournal(paths).at(-1)).toMatchObject({
      type: "agent-lifecycle",
      agent: "codex",
      actionId,
      details: { sessionId: "session-1", turnId: "turn-1" }
    });

    const journalLength = readJournal(paths).length;
    handleAgentEvent({
      vendor: "codex",
      clone,
      environmentIssue: "86",
      raw: {
        hook_event_name: "UserPromptSubmit",
        session_id: "session-1",
        turn_id: "turn-1",
        prompt: exactPrompt
      }
    });
    expect(readJournal(paths)).toHaveLength(journalLength + 1);
    expect(readJournal(paths).at(-1)).toMatchObject({
      type: "agent-lifecycle",
      actionId,
      details: { kind: "prompt-submitted", sessionId: "session-1", turnId: "turn-1" }
    });

    const stop = {
      hook_event_name: "Stop",
      session_id: "session-1",
      turn_id: "turn-1"
    };
    handleAgentEvent({ vendor: "codex", clone, environmentIssue: "86", raw: stop });
    const stoppedLength = readJournal(paths).length;
    handleAgentEvent({ vendor: "codex", clone, environmentIssue: "86", raw: stop });
    expect(readJournal(paths)).toHaveLength(stoppedLength + 1);
    expect(readJournal(paths).at(-1)).toMatchObject({
      type: "agent-lifecycle",
      details: { kind: "stopped", sessionId: "session-1", turnId: "turn-1" }
    });
  });

  it("journals Claude and Codex identity only when the hooks supply it", () => {
    const identified = runtimeFixture("claude");
    orderAgentAction(identified.paths, "claude", actionId, digest);
    markActionInjected(identified.paths, "claude", actionId, digest);
    handleAgentEvent({
      vendor: "claude",
      clone: identified.clone,
      environmentIssue: "86",
      raw: {
        hook_event_name: "UserPromptSubmit",
        session_id: "claude-session",
        prompt_id: "claude-turn",
        prompt: `Read and execute coordinator action ${actionId} digest ${digest} at ${identified.paths.issueRoot}/agents/claude/action.md`
      }
    });
    expect(readJournal(identified.paths).at(-1)).toMatchObject({
      type: "agent-lifecycle",
      details: { sessionId: "claude-session", turnId: "claude-turn" }
    });

    const anonymous = runtimeFixture("claude");
    handleAgentEvent({
      vendor: "claude",
      clone: anonymous.clone,
      environmentIssue: "86",
      raw: { hook_event_name: "SessionStart" }
    });
    const details = readJournal(anonymous.paths).at(-1)?.details;
    expect(details).not.toHaveProperty("sessionId");
    expect(details).not.toHaveProperty("turnId");

    const anonymousCodex = runtimeFixture("codex");
    handleAgentEvent({
      vendor: "codex",
      clone: anonymousCodex.clone,
      environmentIssue: "86",
      raw: { hook_event_name: "SessionStart" }
    });
    const codexDetails = readJournal(anonymousCodex.paths).at(-1)?.details;
    expect(codexDetails).not.toHaveProperty("sessionId");
    expect(codexDetails).not.toHaveProperty("turnId");
  });

  it("routes Antigravity status-line session identity from payload cwd without flags or issue env", () => {
    const { clone, paths } = runtimeFixture("antigravity");
    const result = handleAgentEvent({
      vendor: "antigravity",
      explicitEvent: "status-line",
      raw: {
        cwd: clone,
        conversation_id: "agy-1",
        agent_state: "working",
        pending_input_count: 2,
        task_count: 0
      }
    });
    expect(result.observed).toBe(true);
    expect(readAgentLifecycle(paths).agents.antigravity).toMatchObject({ sessionId: "agy-1", freshSession: true });
  });

  it("accepts only callbacks inherited from the current Antigravity review launch, even between polls", async () => {
    const { clone, paths } = runtimeFixture("antigravity");
    const token = "22222222-2222-4222-8222-222222222222";
    const event = async (launch: string | undefined, id: string, name = "status-line", issue = "86", activity = "idle") => {
      const output: string[] = [];
      await runCli(["agent-event", "--vendor", "antigravity", "--event", name], { io: {
        env: { COORD_ISSUE: issue, COORD_REVIEW_LAUNCH: launch },
        stdin: () => JSON.stringify({ cwd: clone, conversation_id: id, agent_state: activity, COORD_REVIEW_LAUNCH: token }),
        stdout: (s) => output.push(s), stderr: (s) => output.push(s)
      } });
      expect(output).toEqual([name === "Stop" ? '{"decision":"allow"}\n' : "{}\n"]);
    };
    await event(undefined, "ballot");
    const at = new Date().toISOString();
    mutateCursorsState(paths, (state) => ({ ...state, paused: true, manualPaused: true,
      agents: { antigravity: { ...state.agents.antigravity!, stepId: "R6.final-review", actionId } },
      finalReview: { authority: null, skipped: null, assignment: {
        actionId, agent: "antigravity", round: 1, targetSha: "d".repeat(40), reservedAt: at,
        restart: { token, windowId: "@1", paneId: "%1", panePid: 4, startedAt: at, sessionId: "ballot" },
        sessionId: null, lostSessionId: null, waiting: null
      } }
    }));
    const snapshot = () => [readFileSync(paths.agentLifecycle, "utf8"), readJournal(paths)];
    const foreign = async () => {
      const before = snapshot();
      await event(undefined, "other");
      await event(actionId, "other");
      await event(token, "ballot");
      await event(token, "other", "status-line", "");
      await event(actionId, "", "PreInvocation");
      await event(undefined, "other", "Stop");
      await event(token, "", "status-line", "86", "initializing");
      expect(snapshot()).toEqual(before);
    };
    await foreign();
    await event(token, "");
    expect(readAgentLifecycle(paths).agents.antigravity?.reviewLaunch).toMatchObject({ started: true, sessionId: null });
    orderAgentAction(paths, "antigravity", actionId, digest);
    mutateCursorsState(paths, (state) => {
      state.finalReview!.assignment!.restart!.firstSend = { digest, at };
      return state;
    });
    markActionInjected(paths, "antigravity", actionId, digest, at, { holdGeneration: 2 });
    await foreign();
    await event(token, "real", "PreInvocation");
    await event(token, "real");
    const bound = snapshot();
    await event(token, "other");
    await foreign();
    expect(snapshot()).toEqual(bound);
    expect(readAgentLifecycle(paths).agents.antigravity).toMatchObject({
      sessionId: "real", retiredSessionIds: ["ballot"], sessionUsed: true, freshSession: false,
      action: { actionId, actionDigest: digest, injectedAt: at, delivery: "injected", acceptedAt: null, sentHoldGeneration: 2 }
    });
  });

  it("ignores Cursor callbacks once the clone launches Grok", () => {
    const { clone, paths } = runtimeFixture("cursor");
    writeFileSync(join(clone, "start-cursor.sh"), "#!/bin/bash\n# coord-grok-launcher-v1\n");
    const before = readAgentLifecycle(paths);
    const entries = readJournal(paths).length;
    for (const raw of [{ hook_event_name: "beforeSubmitPrompt", prompt }, { hook_event_name: "stop" }, { hook_event_name: "postToolUse", tool_name: "Read" }]) {
      expect(handleAgentEvent({ vendor: "cursor", clone, environmentIssue: "86",
        raw: { ...raw, conversation_id: "conversation-1", generation_id: "generation-1" } }).observed).toBe(false);
    }
    expect(readAgentLifecycle(paths)).toEqual(before);
    expect(readJournal(paths)).toHaveLength(entries);
  });

  it("journals Cursor tool usage and counts the tool only as watchdog activity", () => {
    const { clone, paths } = runtimeFixture("cursor");
    const result = handleAgentEvent({
      vendor: "cursor",
      clone,
      environmentIssue: "86",
      explicitEvent: "postToolUse",
      raw: {
        conversation_id: "conversation-1",
        generation_id: "generation-1",
        tool_name: "Read"
      }
    });
    expect(result.observed).toBe(true);
    expect(readJournal(paths).at(-1)).toMatchObject({
      type: "agent-usage",
      agent: "cursor",
      details: { kind: "tool-used", sessionId: "conversation-1", turnId: "generation-1" }
    });
    expect(readAgentLifecycle(paths).agents.cursor).toMatchObject({ lastEvent: null, toolActivity: { sequence: 1, pending: 0 } });
  });
});
