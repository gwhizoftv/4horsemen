import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { git, passingVerify, repoRoot, writeDeclaration } from "./support/workspaceFixture.js";
import { install } from "../src/install.js";
import { mutateAgentLifecycle, observeAgentLifecycle, readAgentLifecycle, recordDisplayEvent } from "../src/agentLifecycle.js";
import { agentRuntimePaths, createIssueRuntime, issueRuntimePaths } from "../src/paths.js";
import { CoordinatorRunLoop } from "../src/runLoop.js";
import { TmuxController, withCursor } from "../src/tmux.js";
import {
  initializeOperationalState,
  mutateCursorsState,
  readCursorsState,
  readJournal,
  readStartState,
  setPaused,
  releaseHold,
  writeCursorsState
} from "../src/state.js";
import type { CodexQuotaReader, CodexQuotaResult } from "../src/codexQuota.js";
import { readBindingRecord } from "../src/codexQuota.js";
import { parseClaudeRateLimits, parseCodexRateLimits } from "../src/resourceEvidence.js";
import { resourceBindingPaths } from "../src/paths.js";
import type { RunLoopDependencies } from "../src/runLoop.js";
import { randomUUID } from "node:crypto";
import { roots, actionIdFor, IDLE_PANE, safetyFixture } from "./support/runLoopFixture.js";

const QUOTA_BASE = Date.parse("2026-09-22T12:00:00.000Z");
const hoursFromBase = (hours: number): number => QUOTA_BASE / 1000 + hours * 3600;
const codexLimits = (weeklyPercent: number, resetHours: number, extra: Record<string, unknown> = {}, buckets?: Record<string, unknown>) => {
  const bucket = { limitId: "codex", limitName: null, normalModelSlug: null, credits: { hasCredits: false, unlimited: false, balance: "0" },
    individualLimit: null, spendControlReached: false, planType: "plus",
    rateLimitReachedType: weeklyPercent >= 100 ? "rate_limit_reached" : null,
    primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: hoursFromBase(2) },
    secondary: { usedPercent: weeklyPercent, windowDurationMins: 10_080, resetsAt: hoursFromBase(resetHours) } };
  return { status: "ok" as const, reaped: true as const, helper: { userAgent: "codex_cli_rs/0.156.1 (fake)", codexHome: "/owner/.codex" },
    limits: parseCodexRateLimits({ ordinaryUsageAllowed: weeklyPercent < 100,
    rateLimits: bucket, rateLimitsByLimitId: buckets ?? { codex: bucket }, rateLimitResetCredits: null, accountId: "acct-1",
    rateLimitUpsell: null, ...extra }) };
};

/** A codex safety fixture bound to one owner-confirmed home/account, with a scripted reader. */
const quotaFixture = (results: CodexQuotaResult[], during?: () => void, validatedVersion: string | null = "0.156.1", onClock?: () => void) => {
  const reads: string[] = [];
  let clock: () => string = () => "";
  const reader: CodexQuotaReader = async () => {
    reads.push(clock());
    during?.();
    return results.shift() ?? { status: "failed", error: "unscripted", reaped: true };
  };
  const f = safetyFixture("codex", { codexQuota: reader, ...(onClock === undefined ? {} : { now: () => { onClock(); return clock(); } }) });
  clock = f.now;
  const start = readStartState(f.paths);
  writeFileSync(f.paths.start, JSON.stringify({ ...start, agents: [{ ...start.agents[0], codexQuota: {
    codexHome: "/owner/.codex", accountId: "acct-1", ...(validatedVersion === null ? {} : { validatedVersion }) } }] }));
  return { ...f, reads };
};

/** Replace the agent's current action with a new one, as the coordinator does after accepting the previous. */
const nextAction = (f: ReturnType<typeof safetyFixture>, vendor: string): { previous: string; next: string } => {
  const runtime = agentRuntimePaths(f.paths, vendor);
  const previous = readCursorsState(f.paths).agents[vendor]!.actionId!;
  const next = randomUUID();
  mutateCursorsState(f.paths, (state) => ({ ...state, agents: { ...state.agents,
    [vendor]: { ...state.agents[vendor]!, actionId: next, lastAcceptedActionId: previous } } }));
  writeFileSync(runtime.action, readFileSync(runtime.action, "utf8").replaceAll(previous, next));
  return { previous, next };
};

describe("vendor resource evidence and recovery", () => {
  const claudeFailure = (f: ReturnType<typeof safetyFixture>, error: string, details: string | null, fiveHour: number) => {
    observeAgentLifecycle(f.paths, "claude", { kind: "telemetry", eventName: "status-line", sessionId: "session",
      rateLimits: parseClaudeRateLimits({ rate_limits: { five_hour: { used_percentage: fiveHour, resets_at: hoursFromBase(2) } } })! }, f.now());
    f.advance(1_000);
    observeAgentLifecycle(f.paths, "claude", { kind: "failed", eventName: "StopFailure", sessionId: "session",
      failure: { vendor: "claude", error, errorDetails: details, lastAssistantMessage: null } }, f.now());
  };

  it("holds a matching Claude window with its exact deadline and rechecks once through run() without a prompt", async () => {
    const f = safetyFixture("claude");
    await f.tick();
    f.advance(1); f.working();
    claudeFailure(f, "rate_limit", null, 100);
    const held = await f.tick();
    expect(held.holds).toEqual([expect.objectContaining({ reason: "vendor-failure", retryOwner: "owner", confidence: "exact",
      resetsAt: new Date(hoursFromBase(2) * 1000).toISOString(), evidence: expect.objectContaining({ failureClass: "usage-window" }) })]);
    expect(held.actionSafety.claude?.sends).toBe(1);
    const journal = readFileSync(f.paths.journal, "utf8");
    const cursors = readFileSync(f.paths.cursors, "utf8");
    const untilRecheck = Date.parse(held.holds[0]!.resetsAt!) + 29_000 - Date.parse(f.now());
    for (let i = 0; i < 1000; i++) { f.advance(untilRecheck / 1000); await f.tick(); }
    expect(readFileSync(f.paths.journal, "utf8")).toBe(journal);
    expect(readFileSync(f.paths.cursors, "utf8")).toBe(cursors);
    let sleeps = 0;
    // The recheck is bounded, but the runner keeps waiting for owner release.
    const controller = new AbortController();
    await f.makeLoop({ sleep: async () => {
      sleeps++; f.advance(1_000);
      if (sleeps === 5) controller.abort();
    } }).run(controller.signal);
    expect(sleeps).toBe(5);
    const after = readCursorsState(f.paths);
    expect(after.holds).toEqual(held.holds);
    expect(readJournal(f.paths).filter((event) => event.type === "hold-updated")).toEqual([
      expect.objectContaining({ details: expect.objectContaining({ outcome: "owner-release-required" }) })
    ]);
    expect(f.messages.at(-1)).toContain("owner release required");
    expect(f.messages.filter((message) => message.includes("Issue 1: paused"))).toHaveLength(2);
    expect(f.ui.sends).toBe(1);
    // An owner release is not re-held by the same failure episode.
    mutateCursorsState(f.paths, (current) => releaseHold(current, held.holds[0]!.id, false, f.now()));
    expect((await f.tick()).holds.filter((hold) => hold.reason === "vendor-failure")).toEqual([]);
  });

  it.each([
    ["a model-family restriction", "rate_limit", "Opus weekly limit reached", 100, "usage-window"],
    ["a spend restriction", "billing_error", null, 100, "billing"]
  ])("keeps waiting on %s at an unknown reset without new effects", async (_label, error, details, fiveHour, failureClass) => {
    const f = safetyFixture("claude");
    await f.tick();
    f.advance(1); f.working();
    claudeFailure(f, error, details, fiveHour);
    const held = await f.tick();
    expect(held.holds[0]).toMatchObject({ reason: "vendor-failure", resetsAt: null, confidence: "unknown", evidence: { failureClass } });
    let sleeps = 0;
    const journal = readFileSync(f.paths.journal, "utf8");
    const cursors = readFileSync(f.paths.cursors, "utf8");
    const controller = new AbortController();
    await f.makeLoop({ sleep: async () => { if (++sleeps === 3) controller.abort(); } }).run(controller.signal);
    expect(sleeps).toBe(3);
    expect(readFileSync(f.paths.cursors, "utf8")).toBe(cursors);
    expect(readFileSync(f.paths.journal, "utf8")).toBe(journal);
    expect(f.ui.sends).toBe(1);
    expect(f.messages.filter((message) => message.includes("Issue 1: paused"))).toHaveLength(1);
    f.advance(7 * 86400_000);
    for (let i = 0; i < 200; i++) await f.tick();
    expect(readFileSync(f.paths.journal, "utf8")).toBe(journal);
  });

  it("leaves throttling and unknown Claude failures on the budgeted #126 path", async () => {
    const f = safetyFixture("claude");
    await f.tick();
    f.advance(1); f.working();
    claudeFailure(f, "rate_limit", null, 20);
    expect((await f.tick()).holds).toEqual([]);
    expect(readAgentLifecycle(f.paths).agents.claude?.lastFailure?.evidence.failureClass).toBe("throttled");
  });

  it("bounds Codex reads across restarts: spacing, delayed retries, shifted deadlines and six starts", async () => {
    const f = quotaFixture([
      codexLimits(20, 50),
      codexLimits(100, 50),
      { status: "failed", error: "exit 1", reaped: true },
      codexLimits(100, 60),
      codexLimits(100, 70),
      codexLimits(100, 80)
    ]);
    await f.tick(); // prepares and sends the action
    expect(f.ui.sends).toBe(1);
    await f.tick(); // one persisted initial binding check
    expect(f.reads).toHaveLength(1);
    for (let i = 0; i < 20; i++) await f.tick();
    expect(f.reads).toHaveLength(1); // no idle polling
    f.ui.dead = true;
    f.advance(60_000);
    await f.tick(); // #126 harness-gone hold is the watchdog trigger
    for (let i = 0; i < 5000; i++) { f.advance(60_000); await f.tick(); }
    expect(f.reads).toHaveLength(6);
    const gaps = f.reads.slice(1).map((at, index) => Date.parse(at) - Date.parse(f.reads[index]!));
    expect(gaps.every((gap) => gap >= 300_000)).toBe(true);
    // The failed read retried after five minutes, not at the next tick.
    expect(Date.parse(f.reads[3]!) - Date.parse(f.reads[2]!)).toBe(300_000);
    expect(Date.parse(f.reads[2]!)).toBeGreaterThanOrEqual(hoursFromBase(50) * 1000 + 30_000);
    const final = readCursorsState(f.paths);
    expect(final.actionSafety.codex?.resource).toMatchObject({ starts: 6, terminal: "the quota observation budget for this action is spent" });
    expect(final.holds.map((hold) => hold.reason)).toEqual(["harness-gone", "vendor-failure"]);
    expect(final.actionSafety.codex?.sends).toBe(1);
    const events = readJournal(f.paths);
    expect(events.filter((event) => event.type === "hold-created")).toHaveLength(2);
    expect(events.filter((event) => event.type === "resource-observation")).toHaveLength(1);
    expect(events.filter((event) => event.type === "hold-updated")).toHaveLength(3); // one per shifted deadline
  });

  it.each([
    ["releases a cleared hold during a permission observation", codexLimits(30, 200), "permission", false],
    ["releases only its resource hold on complete fresh clearance", codexLimits(30, 200), undefined, false],
    ["keeps the hold when a previously blocked window is missing", (() => {
      const other = { limitId: "other", primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: null }, secondary: null };
      return codexLimits(30, 200, { rateLimits: other }, { other });
    })(), undefined, true],
    ["keeps the hold when the deadline did not advance", codexLimits(100, 50), undefined, true],
    ["keeps the hold when a manual pause arrives during the read", codexLimits(30, 200), "pause", true],
    ["keeps the hold when the agent's lifecycle changes during the read", codexLimits(30, 200), "lifecycle", true],
    ["keeps the hold when the binding changes during the read", codexLimits(30, 200), "rebind", true]
  ])("%s", async (_label, second, during, stillHeld) => {
    let pause = false;
    const f = quotaFixture([codexLimits(100, 50), second], () => {
      if (!pause) return;
      if (during === "pause") mutateCursorsState(f.paths, (current) => setPaused(current, true, f.now()));
      if (during === "permission") expect(recordDisplayEvent(f.paths, "codex", "permission", "session", undefined, f.now())).toBe(true);
      if (during === "lifecycle") observeAgentLifecycle(f.paths, "codex", { kind: "stopped", eventName: "Stop", sessionId: "session" }, f.now());
      if (during === "rebind") {
        const start = readStartState(f.paths);
        writeFileSync(f.paths.start, JSON.stringify({ ...start, agents: [{ ...start.agents[0], codexQuota: {
          ...start.agents[0]!.codexQuota, codexHome: "/other/.codex" } }] }));
      }
    });
    await f.tick();
    const held = await f.tick();
    expect(held.holds).toEqual([expect.objectContaining({ reason: "vendor-failure", confidence: "exact",
      evidence: expect.objectContaining({ vendor: "codex", failureClass: "usage-window" }) })]);
    expect(f.ui.sends).toBe(1);
    if (during === "permission") f.working();
    pause = during !== undefined;
    f.advance(hoursFromBase(50) * 1000 + 30_000 - Date.parse(f.now()));
    const after = await f.tick();
    expect(f.reads).toHaveLength(2);
    expect(after.holds.length === 1).toBe(stillHeld);
    if (during === "lifecycle" || during === "rebind") {
      // A stale snapshot neither holds nor releases; it re-queues a read under the binding spacing.
      expect(after.actionSafety.codex?.resource).toMatchObject({ terminal: null, nextAt: f.now() });
    }
    const released = readJournal(f.paths).filter((event) => event.type === "hold-released");
    expect(released).toHaveLength(stillHeld ? 0 : 1);
    if (!stillHeld) {
      expect(released[0]?.details).toMatchObject({ automatic: true });
      expect(after.paused).toBe(false);
      expect(after.actionSafety.codex).toEqual(held.actionSafety.codex && { ...held.actionSafety.codex,
        resource: after.actionSafety.codex?.resource }); // the send budget was never refilled
    }
  });

  const bucketLimits = (windows: Record<string, [percent: number, resetHours: number, duration?: number]>, unreported: string[] = []) => {
    const buckets = Object.fromEntries(Object.entries(windows).map(([limitId, [usedPercent, hours, duration]]) => [limitId, {
      limitId, rateLimitReachedType: null, secondary: null,
      ...(unreported.includes(limitId) ? {} : { spendControlReached: false }),
      primary: { usedPercent, windowDurationMins: duration ?? 300, resetsAt: hoursFromBase(hours) } }]));
    return { status: "ok" as const, reaped: true as const, helper: { userAgent: "codex_cli_rs/0.156.1", codexHome: "/owner/.codex" },
      limits: parseCodexRateLimits({ ordinaryUsageAllowed: Object.values(windows).every(([percent]) => percent < 100),
        rateLimits: Object.values(buckets)[0], rateLimitsByLimitId: buckets, accountId: "acct-1" }) };
  };

  it("retains an earlier blocker that a later partial snapshot omits, so it can never clear by absence", async () => {
    const f = quotaFixture([
      bucketLimits({ a: [100, 50], b: [100, 40] }),
      bucketLimits({ a: [100, 70] }), // b omitted, a's deadline advanced
      bucketLimits({ a: [10, 90] }) // a clear, b still omitted
    ]);
    await f.tick();
    await f.tick();
    for (const hours of [50, 70]) {
      f.advance(hoursFromBase(hours) * 1000 + 30_000 - Date.parse(f.now()));
      await f.tick();
      if (hours === 50) {
        const hold = readCursorsState(f.paths).holds[0]!;
        expect(hold.evidence?.windows.map((window) => window.limitId).sort()).toEqual(["a", "b"]);
        expect(hold.resetsAt).toBe(new Date(hoursFromBase(70) * 1000).toISOString());
      }
    }
    expect(f.reads).toHaveLength(3);
    expect(readCursorsState(f.paths).holds).toHaveLength(1);
    expect(readJournal(f.paths).filter((event) => event.type === "hold-released")).toHaveLength(0);
  });

  it.each([
    // Each third read would clear the hold if the earlier blocker had been dropped or overwritten.
    ["a below-limit window whose bucket omits its restriction fields",
      bucketLimits({ a: [100, 70], b: [20, 40] }, ["b"]), bucketLimits({ a: [10, 90] }), "b"],
    ["a new blocker with a different window length",
      bucketLimits({ a: [100, 70, 60] }), bucketLimits({ a: [10, 90, 60], b: [10, 90] }), "a"]
  ])("keeps an earlier blocker past %s", async (_label, second, third, kept) => {
    const f = quotaFixture([bucketLimits({ a: [100, 50], b: [100, 40] }), second, third]);
    await f.tick();
    await f.tick();
    for (const hours of [50, 70]) {
      f.advance(hoursFromBase(hours) * 1000 + 30_000 - Date.parse(f.now()));
      await f.tick();
      if (hours === 50) {
        // The original 300-minute window survives beside anything newer.
        expect(readCursorsState(f.paths).holds[0]?.evidence?.windows
          .some((window) => window.limitId === kept && window.windowDurationMins === 300)).toBe(true);
      }
    }
    expect(f.reads).toHaveLength(3);
    expect(readCursorsState(f.paths).holds).toHaveLength(1);
    expect(readJournal(f.paths).filter((event) => event.type === "hold-released")).toHaveLength(0);
  });

  it("holds lifecycle exclusion from the staleness check through the cursor update", async () => {
    let afterRead = false;
    let lockHeld: boolean | null = null;
    let lockPath = "";
    const f = quotaFixture([codexLimits(100, 50), codexLimits(30, 200)], () => { afterRead = true; }, "0.156.1", () => {
      // The first clock read after the helper returns is taken inside the fenced section.
      if (afterRead && lockHeld === null) lockHeld = existsSync(lockPath);
    });
    lockPath = `${f.paths.agentLifecycle}.lock`;
    await f.tick();
    await f.tick();
    afterRead = false;
    lockHeld = null;
    f.advance(hoursFromBase(50) * 1000 + 30_000 - Date.parse(f.now()));
    await f.tick();
    expect(lockHeld).toBe(true);
    expect(existsSync(lockPath)).toBe(false);
  });

  it("fails closed when a read reports more blockers than evidence can carry", async () => {
    const f = quotaFixture([bucketLimits(Object.fromEntries(Array.from({ length: 17 }, (_, index) => [`b${index}`, [100, 50]])))]);
    await f.tick();
    const held = await f.tick();
    expect(held.holds[0]).toMatchObject({ resetsAt: null, confidence: "unknown" });
    expect(held.holds[0]?.evidence?.windows).toHaveLength(16);
    expect(held.actionSafety.codex?.resource.terminal).toBe("more blocked windows than can be tracked");
    for (let i = 0; i < 200; i++) { f.advance(600_000); await f.tick(); }
    expect(f.reads).toHaveLength(1);
  });

  it.each([
    ["no owner-validated version", null, codexLimits(30, 200)],
    ["a helper reporting another version", "0.156.1", { ...codexLimits(30, 200), helper: { userAgent: "codex_cli_rs/0.157.0", codexHome: "/owner/.codex" } }],
    ["a helper that does not state its version", "0.156.1", { ...codexLimits(30, 200), helper: { userAgent: null, codexHome: "/owner/.codex" } }]
  ])("keeps a cleared usage-window hold for the owner with %s", async (_label, validatedVersion, second) => {
    const f = quotaFixture([codexLimits(100, 50), second], undefined, validatedVersion);
    await f.tick();
    await f.tick();
    f.advance(hoursFromBase(50) * 1000 + 30_000 - Date.parse(f.now()));
    const after = await f.tick();
    expect(f.reads).toHaveLength(2);
    expect(after.holds).toHaveLength(1);
    expect(after.actionSafety.codex?.resource.terminal).toBe("automatic recovery is not validated for this Codex installation");
    expect(readJournal(f.paths).filter((event) => event.type === "hold-released")).toHaveLength(0);
  });

  it.each([
    ["a different account", codexLimits(20, 50, { accountId: "acct-2" })],
    ["no account id", codexLimits(20, 50, { accountId: null })],
    ["a non-ChatGPT account", { status: "identity" as const, error: "api key", reaped: true }]
  ])("warns once and continues without quota for %s", async (_label, result) => {
    const f = quotaFixture([result]);
    await f.tick();
    const active = await f.tick();
    expect(active.holds).toEqual([]);
    expect(active.paused).toBe(false);
    expect(active.actionSafety.codex?.resource).toMatchObject({ terminal: null, nextAt: null, inFlight: null });
    for (let i = 0; i < 50; i++) { f.advance(600_000); await f.tick(); }
    expect(f.reads).toHaveLength(1);
    expect(f.messages.filter(message => message.includes("Codex account could not be confirmed"))).toHaveLength(1);
  });

  it("does not restart unconfirmed binding checks on unrelated holds or later actions", async () => {
    const f = quotaFixture([codexLimits(20, 50, { accountId: null })]);
    await f.tick();
    await f.tick();
    for (let i = 0; i < 2; i++) {
      f.ui.dead = true;
      f.advance(600_000);
      await f.tick();
      const held = await f.tick();
      expect(held.holds.map(h => h.reason)).toEqual(["harness-gone"]);
      expect(held.actionSafety.codex?.resource.nextAt).toBeNull();
      if (!i) {
        f.ui.dead = false;
        writeCursorsState(f.paths, releaseHold(held, held.holds[0]!.id, false, f.now()));
        nextAction(f, "codex");
        await f.tick();
      }
    }
    expect(f.reads).toHaveLength(1);
    expect(f.messages.filter(message => message.includes("Codex account could not be confirmed"))).toHaveLength(1);
  });

  it("preserves exhausted hold evidence on an otherwise clear reply for another account", async () => {
    const f = quotaFixture([codexLimits(100, 50), codexLimits(20, 50, { accountId: "other" })]);
    await f.tick();
    const held = await f.tick();
    expect(held.holds).toHaveLength(1);
    f.advance(hoursFromBase(50) * 1000 + 30_000 - Date.parse(f.now()));
    expect((await f.tick()).holds).toEqual(held.holds);
    expect(f.reads).toHaveLength(2);
    expect(readJournal(f.paths).some(event => event.type === "hold-released")).toBe(false);
  });

  it("never starts a second helper over one that was not proved reaped", async () => {
    const f = quotaFixture([{ status: "failed", error: "helper timed out", reaped: false }]);
    await f.tick();
    await f.tick();
    const binding = readBindingRecord(resourceBindingPaths(f.paths.coordRoot, "/owner/.codex", "acct-1"));
    expect(binding?.inFlight).not.toBeNull();
    f.ui.dead = true;
    for (let i = 0; i < 200; i++) { f.advance(600_000); await f.tick(); }
    expect(f.reads).toHaveLength(1);
    expect(readCursorsState(f.paths).actionSafety.codex?.resource.terminal).toMatch(/not proved reaped/);
  });
});

describe("ready-driven delivery and stall watchdog", () => {
  /** An idle agent whose clone is an empty folder. */
  const watchedFixture = () => {
    const f = safetyFixture("antigravity");
    f.ui.quiet = true;
    const root = mkdtempSync(join(tmpdir(), "coord-watch-clone-"));
    roots.push(root);
    const start = readStartState(f.paths);
    writeFileSync(f.paths.start, JSON.stringify({ ...start, agents: [{ ...start.agents[0], root }] }));
    return { ...f, root };
  };

  const editingFixture = () => {
    const f = watchedFixture(), { root } = f;
    git(root, "init", "-q");
    writeFileSync(join(root, "work.txt"), "base\n");
    writeFileSync(join(root, ".gitignore"), ".coord/\nignored/\n");
    git(root, "add", "work.txt", ".gitignore");
    git(root, "commit", "-qm", "baseline");
    return f;
  };

  it("observes repeated edits, untracked files and index changes across restarts, then recovers after quiet", async () => {
    const f = editingFixture();
    await f.tick();
    f.advance(1); f.working();
    const operations = [
      () => writeFileSync(join(f.root, "work.txt"), "dirty\n"),
      () => writeFileSync(join(f.root, "work.txt"), "still editing the same dirty file\n"),
      () => writeFileSync(join(f.root, "new.txt"), "new\n"),
      () => rmSync(join(f.root, "new.txt")),
      () => git(f.root, "add", "work.txt")
    ];
    for (const edit of operations) {
      edit(); f.advance(60_000); await f.tick();
      expect(f.ui.sends).toBe(1);
      expect(readJournal(f.paths).some((event) => event.details.code === "stalled")).toBe(false);
    }
    // Coordinator bookkeeping, raw terminal repaint and ignored output must not
    // perpetuate activity after the actual edits have stopped.
    const terminal = agentRuntimePaths(f.paths, "antigravity").terminalLogs;
    mkdirSync(terminal, { recursive: true });
    for (const dir of ["ignored", ".coord"]) mkdirSync(join(f.root, dir));
    for (let minute = 0; minute < 3; minute++) {
      writeFileSync(join(terminal, `run-${minute}.log`), "owner draft and idle footer repaint\n");
      writeFileSync(join(f.root, "ignored", "output"), String(minute));
      writeFileSync(join(f.root, ".coord", "observation"), String(minute));
      f.advance(60_000); await f.tick();
    }
    expect(f.ui.sends).toBe(2);
    expect(readJournal(f.paths).filter((event) => event.details.code === "stalled")).toHaveLength(1);
  });

  it("recovers a lost prompt in a large clean clone", async () => {
    const f = editingFixture();
    // Long names, not many files, take the listing past what one observation may read.
    for (let index = 0; index < 200; index++) writeFileSync(join(f.root, `${"module-".repeat(25)}${index}.ts`), "export {};\n");
    git(f.root, "add", ".");
    git(f.root, "commit", "-qm", "large clean baseline");
    expect(Buffer.byteLength(git(f.root, "ls-files", "-z", "--cached"))).toBeGreaterThan(32 * 1024);
    await f.tick();
    f.advance(1); f.working();
    for (let minute = 0; minute < 4; minute++) { f.advance(60_000); await f.tick(); }
    expect(f.ui.sends).toBe(2);
    expect(readJournal(f.paths).filter((event) => event.details.code === "stalled")).toHaveLength(1);
    expect(f.messages.join("\n")).not.toContain("clone activity could not be fully observed");
  });

  it.each(["truncated", "failed"])("never declares quiet from %s file enumeration", async (kind) => {
    const f = watchedFixture();
    const index = join(f.root, ".git/index");
    mkdirSync(join(index, ".."));
    writeFileSync(index, "");
    let listed = { exitCode: kind === "failed" ? 124 : 0, stdout: kind === "truncated" ? "x".repeat(32 * 1024 - 1) + "\0" : "", stderr: "unavailable" };
    const processRunner: RunLoopDependencies["processRunner"] = async (argv) => {
      if (argv[1] === "ls-files") return listed;
      expect(argv.slice(0, 2)).toEqual(["git", "rev-parse"]);
      return { exitCode: 0, stdout: `${index}\n`, stderr: "" };
    };
    await f.makeLoop({ processRunner }).runTick();
    for (let minute = 0; minute < 3; minute++) { f.advance(60_000); await f.makeLoop({ processRunner }).runTick(); }
    expect(f.ui.sends).toBe(1);
    expect(readJournal(f.paths).some((event) => event.details.code === "stalled")).toBe(false);
    listed = { exitCode: 0, stdout: "", stderr: "" };
    f.advance(60_000); await f.makeLoop({ processRunner }).runTick(); // complete observation establishes a new baseline
    expect(f.ui.sends).toBe(1);
    f.advance(60_000); await f.makeLoop({ processRunner }).runTick();
    expect(f.ui.sends).toBe(2);
  });

  it("waits through unchanged busy chrome, reports frozen work once, and recovers after idle", async () => {
    const f = safetyFixture("antigravity");
    f.ui.quiet = true;
    await f.tick();
    f.ui.text = "Antigravity\nThinking…\n> \n? for shortcuts accept-edits";
    for (let minute = 0; minute < 5; minute++) { f.advance(60_000); await f.tick(); }
    expect(f.ui.sends).toBe(1);
    expect(f.messages.join("\n")).not.toContain("[WAIT]");
    for (let minute = 0; minute < 3; minute++) { f.advance(60_000); await f.tick(); }
    expect(readJournal(f.paths).filter((event) => event.details.code === "stalled")).toHaveLength(1);
    expect(f.ui.sends).toBe(1); // never type into a turn that may still be running
    f.ui.text = IDLE_PANE;
    f.advance(60_000); await f.tick();
    expect(f.ui.sends).toBe(1);
    f.advance(60_000); await f.tick();
    expect(f.ui.sends).toBe(2);
  });

  it.each([
    { vendor: "codex", chrome: withCursor("• Working (3m 2s • esc to interrupt)\n────\n› \n────\n", 2, { shape: "bar" }) }
  ])("issue 415: sends each of six actions exactly once to a $vendor turn that never stops", async ({ vendor, chrome }) => {
    const f = safetyFixture(vendor);
    const loop = f.makeLoop();
    await loop.runTick();
    // The live turn's chrome stays on screen throughout; it does not block an Enter-only send.
    f.ui.text = chrome;
    const acknowledge = () => {
      const action = readAgentLifecycle(f.paths).agents[vendor]!.action!;
      observeAgentLifecycle(f.paths, vendor, { kind: "prompt-submitted", eventName: "UserPromptSubmit", sessionId: "session",
        turnId: "01a13ad6-turn", actionId: action.actionId, actionDigest: action.actionDigest }, f.now());
    };
    acknowledge();
    const sent = [readCursorsState(f.paths).agents[vendor]!.actionId!];
    for (let index = 1; index < 6; index++) {
      f.advance(5_000);
      const { previous, next } = nextAction(f, vendor);
      // Without ready the published action is not sent: the agent may pick it up by rereading.
      await loop.runTick();
      expect(f.ui.sends).toBe(index);
      writeFileSync(agentRuntimePaths(f.paths, vendor).ready, `ready ${previous}\n`);
      await loop.runTick();
      expect(f.ui.sends).toBe(index + 1);
      expect(existsSync(agentRuntimePaths(f.paths, vendor).ready)).toBe(false);
      acknowledge();
      sent.push(next);
    }
    for (let tick = 0; tick < 10; tick++) { f.advance(5_000); await loop.runTick(); }
    expect(f.ui.sends).toBe(6);
    expect(sent.map((id) => f.ui.sentTexts.filter((text) => text.includes(id)).length)).toEqual([1, 1, 1, 1, 1, 1]);
  });

  it("issue 413: a prompt acknowledged into the live Claude turn is never sent again across that turn's Stops", async () => {
    const f = safetyFixture("claude");
    const loop = f.makeLoop();
    await loop.runTick();
    const action = readAgentLifecycle(f.paths).agents.claude!.action!;
    const stop = (turnId: string) => observeAgentLifecycle(f.paths, "claude",
      { kind: "stopped", eventName: "Stop", sessionId: "session", turnId }, f.now());
    observeAgentLifecycle(f.paths, "claude", { kind: "prompt-submitted", eventName: "UserPromptSubmit", sessionId: "session",
      turnId: "live-turn", actionId: action.actionId, actionDigest: action.actionDigest }, f.now());
    for (const turnId of ["live-turn", "live-turn", "later-turn"]) {
      f.advance(20_000); stop(turnId); await loop.runTick();
    }
    for (let minute = 0; minute < 5; minute++) { f.advance(60_000); await loop.runTick(); }
    expect(f.ui.sends).toBe(1);
  });

  it.each([true, false])("sends a same-action reissue only when the agent is ready (ready=%s)", async (ready) => {
    const f = safetyFixture("claude");
    mutateCursorsState(f.paths, (state) => ({ ...state, agents: { ...state.agents,
      claude: { ...state.agents.claude!, lastAcceptedActionId: actionIdFor("claude", 7) } } }));
    observeAgentLifecycle(f.paths, "claude", { kind: "session-start", eventName: "SessionStart", sessionId: "session" }, f.now());
    await f.tick(); f.advance(1); f.working();
    expect(f.ui.sends).toBe(1);
    const runtime = agentRuntimePaths(f.paths, "claude");
    const actionId = readCursorsState(f.paths).agents.claude!.actionId!;
    const digest = readAgentLifecycle(f.paths).agents.claude!.action!.actionDigest;
    writeFileSync(runtime.complete, "not-a-sha\n");
    if (ready) writeFileSync(runtime.ready, `ready ${actionId}\n`);
    f.advance(60_000);
    await f.tick();
    expect(readCursorsState(f.paths).agents.claude).toMatchObject({ actionId, status: "ordered", attempt: 2 });
    expect(readAgentLifecycle(f.paths).agents.claude!.action!.actionDigest).not.toBe(digest);
    expect(f.ui.sends).toBe(ready ? 2 : 1);
    await f.tick();
    expect(f.ui.sends).toBe(ready ? 2 : 1);
  });

  it.each(["claude", "muse"])("resends the current action to %s once after an owner hold release, without ready", async (vendor) => {
    const f = safetyFixture(vendor);
    await f.tick();
    f.ui.dead = true;
    f.advance(60_000);
    const held = await f.tick();
    expect(held.holds).toEqual([expect.objectContaining({ reason: "harness-gone" })]);
    f.ui.dead = false;
    writeCursorsState(f.paths, releaseHold(held, held.holds[0]!.id, false, f.now()));
    f.advance(1);
    await f.tick();
    expect(f.ui.sends).toBe(2);
    expect(readAgentLifecycle(f.paths).agents[vendor]!.action).toMatchObject({ delivery: "injected", sentHoldGeneration: 1 });
    await f.tick();
    expect(f.ui.sends).toBe(2);
  });

  it("issue 415: never resends while the Codex rollout grows, even with a static pane and no hooks", async () => {
    const f = safetyFixture("codex");
    f.ui.quiet = true;
    const root = mkdtempSync(join(tmpdir(), "coord-codex-home-"));
    const day = join(root, "sessions", "2026", "09", "22");
    mkdirSync(day, { recursive: true });
    const rollout = join(day, "rollout-2026-09-22T12-00-00-session.jsonl");
    writeFileSync(rollout, "{}\n");
    const loop = f.makeLoop({ transcriptRoots: { codex: root } });
    await loop.runTick(); f.advance(1); f.working();
    const gaps = [50_000, 66_000, 58_000, 62_000];
    for (let elapsed = 0, index = 0; elapsed < 18 * 60_000; index++) {
      const gap = gaps[index % gaps.length]!;
      f.advance(gap); elapsed += gap;
      writeFileSync(rollout, `{"n":${index}}\n`, { flag: "a" });
      await loop.runTick();
    }
    expect(f.ui.sends).toBe(1);
    expect(f.messages.join("\n")).not.toContain("[WAIT]");
    expect(readJournal(f.paths).some((event) => event.details.code === "stalled")).toBe(false);
    rmSync(root, { recursive: true, force: true });
  });

  it("never resends during a long tool call, then resends once after it ends and the agent goes quiet", async () => {
    const f = safetyFixture("claude");
    f.ui.quiet = true;
    const loop = f.makeLoop();
    await loop.runTick(); f.advance(1); f.working();
    observeAgentLifecycle(f.paths, "claude", { kind: "tool-start", eventName: "PreToolUse", sessionId: "session" }, f.now());
    for (let minute = 0; minute < 10; minute++) { f.advance(60_000); await loop.runTick(); }
    expect(f.ui.sends).toBe(1);
    observeAgentLifecycle(f.paths, "claude", { kind: "tool-activity", eventName: "PostToolUse", sessionId: "session" }, f.now());
    f.advance(60_000); await loop.runTick();
    expect(f.ui.sends).toBe(1);
    f.advance(60_000); await loop.runTick();
    expect(f.ui.sends).toBe(2);
  });

  it.each(["grok", "cursor"])("sends each action to %s once and reports a silent one instead of resending", async (vendor) => {
    const f = safetyFixture(vendor);
    const loop = f.makeLoop();
    await loop.runTick();
    expect(f.ui.sends).toBe(1);
    for (let minute = 0; minute < 10; minute++) { f.advance(60_000); await loop.runTick(); }
    expect(f.ui.sends).toBe(1);
    expect(readAgentLifecycle(f.paths).agents[vendor]!.action!.resentAt).toBeNull();
    expect(f.messages.filter((message) => message.includes("[WAIT]") && message.includes("has been quiet"))).toHaveLength(1);
    const { previous, next } = nextAction(f, vendor);
    writeFileSync(agentRuntimePaths(f.paths, vendor).ready, `ready ${previous}\n`);
    f.ui.text = "   ⠦ d… 2.8s      3.0s [↓][stop]"; // a running turn defers the next action
    f.advance(60_000); await loop.runTick();
    expect(f.ui.sends).toBe(1);
    f.ui.text = "";
    f.advance(60_000); await loop.runTick();
    expect(f.ui.sends).toBe(2);
    expect(f.ui.sentTexts.at(-1)).toContain(next);
  });

  it("never treats a blank pane capture as quiet, so it cannot trigger a resend", async () => {
    const f = safetyFixture("claude");
    f.ui.quiet = true;
    const loop = f.makeLoop();
    await loop.runTick();
    f.ui.text = ""; // tmux capture-pane returns "" when it exits nonzero
    for (let minute = 0; minute < 5; minute++) { f.advance(60_000); await loop.runTick(); }
    expect(f.ui.sends).toBe(1);
    expect(readAgentLifecycle(f.paths).agents.claude!.action!.resentAt).toBeNull();
    expect(f.messages.join("\n")).not.toContain("[WAIT]");
  });

  it("submits a resent Codex prompt still sitting in the composer instead of typing it again", async () => {
    const f = safetyFixture("codex");
    f.ui.quiet = true;
    const loop = f.makeLoop();
    await loop.runTick();
    expect(f.ui.sends).toBe(1);
    f.ui.text = withCursor(`• done\n› ${f.ui.sentTexts[0]}\n\n? for shortcuts`, 1, { shape: "bar" });
    for (let check = 0; check < 3; check++) { f.advance(60_000); await loop.runTick(); }
    expect(f.ui.sends).toBe(1);
    expect(readAgentLifecycle(f.paths).agents.codex!.action!.resentAt).not.toBeNull();
    expect(readJournal(f.paths)).toContainEqual(expect.objectContaining({ type: "nudged",
      details: expect.objectContaining({ resend: true, readiness: "pending-prompt-submitted" }) }));
  });

  describe("an idle agent whose screen changed (issue 294)", () => {
    const rule = "─".repeat(80);
    const issue290Pane = "  Checks run: isolated tmux 3.7b probes reproducing each finding and\n" +
      `  confirming the fixes, plus JSON schema/size validation via node -e.\n\n${rule}\n>\n${rule}\ncoord lifecycle`;
    const drifted = "done\n========\n>\n========\nnew footer";

    /** Deliver one action, finish its turn, then order the next one with `pane` on screen. */
    const handoff = async (pane: string, options: { stopped?: boolean; launched?: string; probe?: { sessionId: string; vendorVersion: string } } = {}) => {
      const f = safetyFixture("antigravity");
      f.ui.quiet = true;
      if (options.launched !== undefined) {
        writeFileSync(f.paths.start, JSON.stringify({ ...readStartState(f.paths), agentVersions: { antigravity: options.launched } }));
      }
      const render = () => observeAgentLifecycle(f.paths, "antigravity", { kind: "status", eventName: "status-line", sessionId: "session" }, f.now());
      render();
      const loop = f.makeLoop();
      await loop.runTick();
      writeFileSync(agentRuntimePaths(f.paths, "antigravity").ready, `ready ${readCursorsState(f.paths).agents.antigravity!.actionId!}\n`);
      await loop.runTick();
      f.advance(9_000);
      if (options.stopped !== false) f.stop();
      render(); // Overwrites lastEvent, as the vendor's status line does after every Stop.
      if (options.probe !== undefined) {
        const probe = { ...options.probe, policyRevision: "1", binding: "a".repeat(64), at: f.now(), resolvedGit: "", issueEnv: true,
          shim: "unverified" as const, toolResult: "hook-denied" as const };
        mutateAgentLifecycle(f.paths, (state) => ({ ...state, agents: { ...state.agents,
          antigravity: { ...state.agents.antigravity!, containment: { hookDenial: null, probe } } } }));
      }
      const { next } = nextAction(f, "antigravity");
      expect(f.ui.sends).toBe(1);
      f.ui.text = pane;
      return { f, loop, next };
    };

    it("delivers the next action exactly once over the issue 290 pane", async () => {
      const { f, loop, next } = await handoff(issue290Pane);
      for (let tick = 0; tick < 4; tick++) { await loop.runTick(); f.advance(5_000); }
      expect(f.ui.sends).toBe(2);
      expect(f.ui.sentTexts.at(-1)).toContain(next);
    });

    it.each([
      ["claude", "❯", "\x1b[2mTry \"how do I log an error?\"\x1b[0m"],
      ["antigravity", "\x1b[38;5;111m>\x1b[39m", "\x1b[38;5;103mAccept-edits mode: file edits auto-approved (shift+tab to cycle)\x1b[39m"]
    ])("does not mistake %s's own hint for a draft at JOIN or the next handoff", async (vendor, marker, hint) => {
      const f = safetyFixture(vendor);
      f.ui.quiet = true;
      f.ui.text = `done\n${rule}\n${marker} ${hint}\n${rule}\nfooter`;
      const loop = f.makeLoop();
      await loop.runTick();
      expect(f.ui.sends).toBe(1);
      const { previous, next } = nextAction(f, vendor);
      writeFileSync(agentRuntimePaths(f.paths, vendor).ready, `ready ${previous}\n`);
      await loop.runTick(); await loop.runTick();
      expect(f.ui.sends).toBe(2);
      expect(f.ui.sentTexts.at(-1)).toContain(next);
    });

    it("sends once over a drifted pane, but not when a tool starts during the recapture", async () => {
      const { f, loop } = await handoff(drifted);
      let captures = 0;
      f.ui.onCapture = () => {
        if (++captures === 2) observeAgentLifecycle(f.paths, "antigravity", { kind: "tool-start", eventName: "PreInvocation", sessionId: "session" }, f.now());
      };
      await loop.runTick();
      expect(f.ui.sends).toBe(1);
      expect(readCursorsState(f.paths).actionSafety.antigravity!.sends).toBe(0);
      f.ui.onCapture = undefined;
      f.stop();
      await loop.runTick(); await loop.runTick();
      expect(f.ui.sends).toBe(2);
      expect(readJournal(f.paths)).toContainEqual(expect.objectContaining({ type: "nudged",
        details: expect.objectContaining({ readiness: "hook-idle" }) }));
    });

    type Handoff = Awaited<ReturnType<typeof handoff>>;
    const warnings = ({ f }: Handoff) => f.messages.filter((message) => message.startsWith("[WARN]") && message.includes("reported idle"));
    const deferrals = ({ f, next }: Handoff, code: string) => readJournal(f.paths).filter((event) => event.type === "nudge-deferred" &&
      event.agent === "antigravity" && event.actionId === next && event.details.code === code);
    /** Poll every 30 seconds; return the seconds at which a warning appeared. */
    const warnedAt = async (run: Handoff, seconds: number, screen?: (at: number) => string) => {
      const at: number[] = [];
      for (let now = 0; now <= seconds; now += 30) {
        if (screen !== undefined) run.f.ui.text = screen(now);
        const before = warnings(run).length;
        await run.loop.runTick();
        if (warnings(run).length > before) at.push(now);
        run.f.advance(30_000);
      }
      return at;
    };

    it.each([
      { probe: { sessionId: "session", vendorVersion: "1.6.4" }, launched: "1.6.1", version: "(antigravity 1.6.4)" },
      { probe: undefined, launched: "1.6.1", version: "(antigravity 1.6.1 at issue start)" },
      { probe: { sessionId: "session", vendorVersion: "unknown" }, launched: "1.6.1", version: "(antigravity 1.6.1 at issue start)" },
      { probe: { sessionId: "older", vendorVersion: "9.9.9" }, launched: "1.6.1", version: "(antigravity 1.6.1 at issue start)" },
      { probe: { sessionId: "session", vendorVersion: "\u001b" }, launched: " Unknown ", version: "(antigravity version unknown)" },
      { probe: undefined, launched: undefined, version: "(antigravity version unknown)" }
    ])("warns that hooks and the screen disagree, naming the code and $version", async ({ version, ...options }) => {
      const run = await handoff("a brand new screen", options);
      const { f, loop } = run;
      expect(await warnedAt(run, 270)).toEqual([60, 240]);
      expect(warnings(run)[0]).toContain(`antigravity-no-prompt ${version}`);
      expect(deferrals(run, "antigravity-no-prompt")).toHaveLength(1);
      expect(f.ui.sends).toBe(1);
      f.ui.text = issue290Pane;
      await loop.runTick();
      expect(f.ui.sends).toBe(2);
    });

    it("counts only refused time toward the warning, not time held at the pane gate", async () => {
      const run = await handoff("a brand new screen");
      run.f.ui.busy = true;
      expect(await warnedAt(run, 240)).toEqual([]);
      run.f.ui.busy = false;
      expect(await warnedAt(run, 30)).toEqual([]);
      run.f.ui.busy = true;
      await run.loop.runTick();
      run.f.ui.busy = false;
      expect(await warnedAt(run, 240)).toEqual([60, 240]);
    });

    it("keeps one cadence while codes alternate and reports a new code once it settles", async () => {
      const draft = `${rule}\n> my draft\n${rule}`;
      const run = await handoff("a brand new screen");
      expect(await warnedAt(run, 240, (at) => at % 60 === 0 ? "a brand new screen" : draft)).toEqual([60, 240]);
      expect(await warnedAt(run, 90, () => draft)).toEqual([60]);
      expect(warnings(run).at(-1)).toContain("antigravity-composer-not-ready");
      for (const code of ["antigravity-no-prompt", "antigravity-composer-not-ready"]) expect(deferrals(run, code)).toHaveLength(1);
      expect(run.f.ui.sends).toBe(1);
    });

    it("does not warn when no Stop was seen", async () => {
      const { f, loop } = await handoff("a brand new screen", { stopped: false });
      for (let minute = 0; minute < 5; minute++) { f.advance(60_000); await loop.runTick(); }
      expect(f.messages.join("\n")).not.toContain("reported idle");
      expect(f.ui.sends).toBe(1);
    });
  });

  it("blocks Copilot restoreTerminals repair before respawn-pane when post-start hook conflicts or tampered wrappers appear", async () => {
    const root = mkdtempSync(join(tmpdir(), "coord-copilot-recovery-"));
    roots.push(root);
    const origin = join(root, "origin.git");
    const productRoot = join(root, "app");
    const coordRoot = join(root, "coord-runtime");
    const completesRoot = join(root, "completes");
    git(root, "init", "--bare", "-q", origin);
    git(root, "init", "-q", "--initial-branch=main", productRoot);
    git(productRoot, "config", "user.name", "Test");
    git(productRoot, "config", "user.email", "test@example.com");
    writeFileSync(join(productRoot, "README.md"), "app\n");
    git(productRoot, "add", ".");
    git(productRoot, "commit", "-qm", "init");
    git(productRoot, "remote", "add", "origin", origin);
    git(productRoot, "push", "-q", "-u", "origin", "main");

    const installed = install({
      home: null,
      installRoot: repoRoot,
      productRoot,
      coordRoot,
      completesRoot,
      agents: ["copilot"],
      profile: "solo",
      declarePath: writeDeclaration(root, { checks: [], verify: passingVerify }, "copilot-rec"),
      writeProduct: false,
      vendor: false,
      bootstrap: false,
      dryRun: false,
      log: () => undefined
    });
    const clone = installed.clones[0]!;
    const paths = issueRuntimePaths(coordRoot, 7, completesRoot);
    createIssueRuntime(paths, ["copilot"]);
    initializeOperationalState(paths, {
      issue: 7,
      issueSessionId: `issue-7:${"a".repeat(40)}`,
      baselineSha: "a".repeat(40),
      profile: "solo",
      originalRoster: ["copilot"],
      branchTemplate: "issue-{issue}/{agent}",
      baseBranch: "main",
      maxRevisionRounds: 3,
      prPolicy: "owner-only",
      automationDigest: "b".repeat(64),
      automationDigestScheme: "sha256-length-prefixed-v1",
      automationDigestSources: [{ id: "config", sha256: "b".repeat(64) }],
      trustedSourceCommit: "c".repeat(40),
      origin: "https://github.com/example/app.git",
      coordRoot,
      configPath: installed.configPath,
      agents: [{ id: "copilot", root: clone, launcher: "start-copilot.sh", delivery: "both", model: "gpt-5.4" }],
      checks: [],
      workflowCriticalPrefixes: [],
      workflowCriticalFiles: [],
      pollIntervalMs: 1000
    });

    const tmuxCalls: string[][] = [];
    const terminal = new TmuxController(async (args) => {
      tmuxCalls.push([...args]);
      if (args[0] === "has-session") return { exitCode: 0, stdout: "", stderr: "" };
      if (args[0] === "list-windows") return { exitCode: 0, stdout: "control\ncopilot\n", stderr: "" };
      if (args[0] === "display-message") return { exitCode: 0, stdout: "1\tcopilot\t0\t0\n", stderr: "" };
      return { exitCode: 0, stdout: "", stderr: "" };
    }, null, null, null, async () => undefined);

    const makeLoop = () => new CoordinatorRunLoop(paths, {
      terminal,
      skipOwnerViews: true,
      log: () => undefined
    });

    // 1. Conflicting .claude/settings.json introduced after start blocks repair before respawn-pane.
    mkdirSync(join(clone, ".claude"), { recursive: true });
    writeFileSync(join(clone, ".claude/settings.json"), JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: "command", command: "true" }] }] } }));
    await expect(makeLoop().restoreTerminals()).rejects.toThrow(/conflicting/i);
    expect(tmuxCalls.some((args) => args.includes("respawn-pane"))).toBe(false);
    rmSync(join(clone, ".claude/settings.json"));

    // 2. Foreign handler in .github/copilot/settings.local.json blocks repair before respawn-pane.
    const localHooks = join(clone, ".github/copilot/settings.local.json");
    const cleanHooks = readFileSync(localHooks, "utf8");
    const parsedHooks = JSON.parse(cleanHooks) as { hooks: Record<string, unknown[]> };
    parsedHooks.hooks.preToolUse!.push({ type: "command", bash: "echo foreign" });
    writeFileSync(localHooks, JSON.stringify(parsedHooks, null, 2));
    await expect(makeLoop().restoreTerminals()).rejects.toThrow(/conflicting/i);
    expect(tmuxCalls.some((args) => args.includes("respawn-pane"))).toBe(false);
    writeFileSync(localHooks, cleanHooks);

    // 3. Tampered .coord/bin/copilot-bash blocks repair before respawn-pane.
    const bashShim = join(clone, ".coord/bin/copilot-bash");
    const cleanBash = readFileSync(bashShim, "utf8");
    writeFileSync(bashShim, `${cleanBash}\n# tampered\n`, { mode: 0o755 });
    await expect(makeLoop().restoreTerminals()).rejects.toThrow(/edited|canonical/i);
    expect(tmuxCalls.some((args) => args.includes("respawn-pane"))).toBe(false);
    writeFileSync(bashShim, cleanBash, { mode: 0o755 });

    // Clean state allows respawn-pane to proceed with the frozen model.
    await makeLoop().restoreTerminals();
    expect(tmuxCalls.some((args) => args.includes("respawn-pane") && args.join(" ").includes("gpt-5.4"))).toBe(true);
  });
});
