import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { observeAgentLifecycle, readAgentLifecycle } from "../src/agentLifecycle.js";
import { BareMirror } from "../src/mirror.js";
import { agentRuntimePaths } from "../src/paths.js";
import { mutateCursorsState, readCursorsState, readJournal, readStartState, releaseHold, writeCursorsState } from "../src/state.js";
import { renderIssueReport } from "../src/issueReport.js";
import { randomUUID } from "node:crypto";
import { minimalPlan, safetyFixture, seedGuardReuse } from "./support/runLoopFixture.js";

describe("durable delivery safety", () => {
  it("repeats a current scrollback wait every three minutes across restarts without sending or duplicating evidence", async () => {
    const f = safetyFixture();
    const notice = "the codex pane is scrolled back; scroll to the bottom to let coord send";
    const notices = () => f.messages.filter((message) => message.includes(notice));
    const report = () => renderIssueReport(readStartState(f.paths), readCursorsState(f.paths), readAgentLifecycle(f.paths));
    f.ui.busy = true;
    await f.tick();
    expect(notices()).toHaveLength(1);
    expect(report()).toContain(`[WAIT] ${notice}`);
    const firstObservedAt = f.now();
    const before = readFileSync(f.paths.cursors, "utf8");
    await f.tick();
    f.advance(179_999);
    await f.tick();
    expect(notices()).toHaveLength(1);
    expect(readFileSync(f.paths.cursors, "utf8")).toBe(before);
    f.advance(1);
    await f.tick();
    await f.tick();
    expect(notices()).toHaveLength(2);
    expect(readCursorsState(f.paths).actionSafety.codex?.scrollbackWait).toEqual({
      observedAt: firstObservedAt, lastReminderAt: f.now()
    });
    expect(f.ui.sends).toBe(0);
    expect(readCursorsState(f.paths).actionSafety.codex?.sends).toBe(0);
    expect(readJournal(f.paths).filter((event) => event.type === "nudge-deferred" && event.details.code === "owner-typing")).toHaveLength(1);

    // Another blocker clears the current wait; returning to copy mode starts a new episode.
    f.ui.busy = false;
    f.ui.foreground = "bash";
    await f.tick();
    expect(report()).not.toContain(notice);
    f.ui.busy = true;
    await f.tick();
    expect(notices()).toHaveLength(3);
    expect(readCursorsState(f.paths).actionSafety.codex?.scrollbackWait).toEqual({
      observedAt: f.now(), lastReminderAt: f.now()
    });
    expect(readJournal(f.paths).filter((event) => event.details.code === "owner-typing")).toHaveLength(1);
    f.ui.busy = false;
    f.ui.foreground = "harness";
    await f.tick();
    expect(f.ui.sends).toBe(1);
    expect(readCursorsState(f.paths).actionSafety.codex?.scrollbackWait).toBeUndefined();
    expect(report()).not.toContain(notice);
  });

  it("clears scrollback waits when the owner submits the task without another coordinator nudge", async () => {
    const f = safetyFixture();
    f.ui.busy = true;
    await f.tick();
    expect(readCursorsState(f.paths).actionSafety.codex?.scrollbackWait).toBeDefined();
    f.advance(1);
    f.ui.busy = false;
    f.working();
    expect(renderIssueReport(readStartState(f.paths), readCursorsState(f.paths), readAgentLifecycle(f.paths)))
      .not.toContain("scroll to the bottom");
    await f.tick();
    expect(readCursorsState(f.paths).actionSafety.codex?.scrollbackWait).toBeUndefined();
    const before = readFileSync(f.paths.cursors, "utf8");
    f.ui.busy = true; // Reading a working agent's history is not a delivery wait.
    f.advance(180_000);
    await f.tick();
    expect(readFileSync(f.paths.cursors, "utf8")).toBe(before);
    expect(f.messages.filter((message) => message.includes("scroll to the bottom"))).toHaveLength(1);
    expect(f.ui.sends).toBe(0);
  });

  it("does not repeat a scrollback reminder when the pane cannot be observed", async () => {
    const f = safetyFixture();
    f.ui.busy = true;
    await f.tick();
    const before = readFileSync(f.paths.cursors, "utf8");
    f.advance(180_000);
    f.ui.failInspect = true;
    await f.tick();
    await f.tick();
    expect(readFileSync(f.paths.cursors, "utf8")).toBe(before);
    expect(f.messages.filter((message) => message.includes("scroll to the bottom"))).toHaveLength(1);
    expect(f.ui.sends).toBe(0);
  });

  it.each(["replacement", "completion"])("retires the previous scrollback wait on action %s", async (change) => {
    const f = safetyFixture();
    f.ui.busy = true;
    await f.tick();
    const runtime = agentRuntimePaths(f.paths, "codex");
    const previous = readCursorsState(f.paths).agents.codex!.actionId!;
    f.advance(1);
    if (change === "replacement") {
      const next = randomUUID();
      // A later action, not JOIN: it waits for a ready receipt instead of meeting the scrollback again.
      mutateCursorsState(f.paths, (state) => ({ ...state,
        agents: { ...state.agents, codex: { ...state.agents.codex!, actionId: next, lastAcceptedActionId: previous } }
      }));
      writeFileSync(runtime.action, readFileSync(runtime.action, "utf8").replaceAll(previous, next));
      await f.tick();
      expect(readCursorsState(f.paths).actionSafety.codex?.actionId).toBe(next);
      expect(readCursorsState(f.paths).actionSafety.codex?.scrollbackWait).toBeUndefined();
      expect(f.messages.filter((message) => message.includes("scroll to the bottom"))).toHaveLength(1);
    } else {
      // The receipt retires the wait even while remote verification remains unavailable.
      writeFileSync(runtime.complete, `${"d".repeat(40)}\n`);
      const mirror = new BareMirror(f.paths.mirror, "/origin.git", async () => ({
        exitCode: 1, stdout: Buffer.alloc(0), stderr: "fatal: network timeout"
      }));
      await f.makeLoop({ mirror }).runTick();
      expect(readCursorsState(f.paths).actionSafety.codex?.scrollbackWait).toBeUndefined();
      expect(f.messages.filter((message) => message.includes("scroll to the bottom"))).toHaveLength(1);
      expect(readFileSync(runtime.complete, "utf8")).toBe(`${"d".repeat(40)}\n`);
    }
    expect(f.ui.sends).toBe(0);
  });

  it.each(["claude", "codex"])("keeps %s minute-boundary probes out of durable cursor state", async (vendor) => {
    const f = safetyFixture(vendor);
    await f.tick(); f.advance(1); f.working();
    const loop = f.makeLoop();
    await loop.runTick();
    const before = readFileSync(f.paths.cursors, "utf8");
    const inspections = f.ui.inspections;
    for (let minute = 0; minute < 10; minute++) {
      f.advance(60_000);
      await loop.runTick();
      expect(readFileSync(f.paths.cursors, "utf8")).toBe(before);
    }
    expect(f.ui.inspections - inspections).toBe(10);
    await f.tick(); // even a restarted advisory probe must not rewrite authority
    expect(readFileSync(f.paths.cursors, "utf8")).toBe(before);
  });

  it("retains distinct unknown deferral diagnostics with a bounded overflow record", async () => {
    const f = safetyFixture();
    await f.tick();
    const start = readStartState(f.paths);
    const action = readAgentLifecycle(f.paths).agents.codex!.action!;
    let current = readCursorsState(f.paths);
    for (let index = 0; index < 12; index++) {
      current = f.makeLoop()["journalDeferral"](start, current, "codex", action.actionId, action.actionDigest,
        "scrape", `new-reason-${index}`, "unknown refusal", `diagnostic-${index}`);
    }
    const events = readJournal(f.paths).filter((event) => event.type === "nudge-deferred");
    expect(events).toHaveLength(9); // eight distinct unknown codes plus one overflow
    expect(events[0]?.details).toMatchObject({ code: "new-reason-0", detail: "diagnostic-0" });
    expect(events[1]?.details).toMatchObject({ code: "new-reason-1", detail: "diagnostic-1" });
    expect(events.at(-1)?.details.furtherUnknownCodesSuppressed).toBe(true);
    expect(current.actionSafety.codex?.deferrals).toHaveLength(9);
    const before = readFileSync(f.paths.cursors, "utf8");
    f.makeLoop()["journalDeferral"](start, current, "codex", action.actionId, action.actionDigest,
      "scrape", "new-reason-1", "changed wording", "changed diagnostic");
    expect(readFileSync(f.paths.cursors, "utf8")).toBe(before);
  });

  it("deduplicates A/B/A and append-before-cursor recovery without repeated writes", async () => {
    const f = safetyFixture();
    f.ui.foreground = "bash";
    await f.tick();
    await f.tick(); // initial local observation
    const before = readFileSync(f.paths.cursors, "utf8");
    const lifecycleBefore = readFileSync(f.paths.agentLifecycle, "utf8");
    for (let i = 0; i < 30; i++) await f.tick();
    expect(readFileSync(f.paths.cursors, "utf8")).toBe(before);
    expect(readFileSync(f.paths.agentLifecycle, "utf8")).toBe(lifecycleBefore);
    f.ui.busy = true;
    await f.tick();
    f.ui.busy = false;
    await f.tick();
    const events = () => readJournal(f.paths).filter((event) => event.type === "nudge-deferred");
    expect(events().map((event) => event.details.code)).toEqual(["foreground-mismatch", "owner-typing"]);
    mutateCursorsState(f.paths, (current) => ({ ...current, actionSafety: { codex: { ...current.actionSafety.codex!, deferrals: [] } } }));
    await f.tick(); // journal append already durable; cursor replacement had not happened
    expect(events()).toHaveLength(2);
    expect(readCursorsState(f.paths).actionSafety.codex?.sends).toBe(0);
  });

  it.each(["codex", "claude", "antigravity"])("bounds %s across restarts, fresh sessions and the diagnostic knob", async (vendor) => {
    const f = safetyFixture(vendor);
    // A replacement session never received the prompt, so it may be sent again, within spacing and budget.
    const restart = (sessionId: string) => observeAgentLifecycle(f.paths, vendor,
      { kind: "session-start", eventName: "SessionStart", sessionId }, f.now());
    restart("session");
    await f.tick();
    expect(f.ui.sends).toBe(1);
    for (const [i, delay] of [60_000, 120_000, 240_000].entries()) {
      f.advance(1); restart(`session-${i}`);
      f.advance(delay - 2);
      await f.tick();
      expect(f.ui.sends).toBe(i + 1);
      f.advance(1);
      await f.tick();
      expect(f.ui.sends).toBe(i + 2);
    }
    f.advance(1); f.working();
    expect((await f.tick()).paused).toBe(false); // an accepted send needs nothing more
    f.advance(1); restart("session-last");
    const held = await f.tick();
    expect(held.holds).toEqual([expect.objectContaining({ reason: "nudge-loop", agent: vendor, confidence: "unknown", resetsAt: null })]);
    const journal = readFileSync(f.paths.journal, "utf8");
    const action = readFileSync(agentRuntimePaths(f.paths, vendor).action, "utf8");
    writeFileSync(agentRuntimePaths(f.paths, vendor).complete, "incoming bytes\n");
    f.advance(7 * 86400_000);
    for (let i = 0; i < 1000; i++) await f.tick();
    expect(readFileSync(f.paths.journal, "utf8")).toBe(journal);
    expect(readFileSync(agentRuntimePaths(f.paths, vendor).action, "utf8")).toBe(action);
    expect(readFileSync(agentRuntimePaths(f.paths, vendor).complete, "utf8")).toBe("incoming bytes\n");
    expect(f.ui.sends).toBe(4);
    expect(held.activeRoster).toEqual([vendor]);
    expect(held.actionSafety[vendor]?.sends).toBe(4);
  });

  it.each(["codex", "muse"])("charges partial %s sends and does not retry them on restart", async (vendor) => {
    const f = safetyFixture(vendor); f.ui.failSubmit = true;
    const held = await f.tick();
    expect(held.holds[0]?.reason).toBe("delivery-uncertain");
    expect(held.actionSafety[vendor]).toMatchObject({ sends: 1, reserved: true });
    f.ui.failSubmit = false;
    f.advance(60_000); await f.tick();
    expect(f.ui.sends).toBe(1);
    const released = releaseHold(held, held.holds[0]!.id, false, f.now());
    expect(released.actionSafety[vendor]).toMatchObject({ sends: 1, reserved: false });
  });

  it.each(["codex", "claude"])("reconciles %s's delayed submit hook without pane confirmation or another send", async (vendor) => {
    const f = safetyFixture(vendor);
    f.ui.failSubmit = true;
    const held = await f.tick();
    expect(held.holds[0]?.reason).toBe("delivery-uncertain");
    f.ui.failSubmit = false;
    f.ui.text = "Working... still rendering the previous turn";
    f.advance(1);
    f.working(); // exact current action UUID/digest, with no Working or empty-composer proof
    const recovered = await f.tick();
    expect(recovered.holds).toEqual([]);
    expect(recovered.paused).toBe(false);
    expect(recovered.actionSafety[vendor]).toMatchObject({ sends: 1, reserved: false });
    expect(readAgentLifecycle(f.paths).agents[vendor].action?.delivery).toBe("accepted");
    expect(f.ui.sends).toBe(1);
    expect(readJournal(f.paths).filter((event) => event.type === "hold-released")).toHaveLength(1);
    await f.tick();
    expect(f.ui.sends).toBe(1);
    expect(readJournal(f.paths).filter((event) => event.type === "hold-released")).toHaveLength(1);
  });

  it.each([false, true])("accepts a matching hook during the batch, transport failure=%s", async (failSubmit) => {
    const f = safetyFixture();
    f.ui.failSubmit = failSubmit;
    f.ui.onSend = () => { f.advance(1); f.working(); };
    const after = await f.tick();
    expect(after.holds).toEqual([]);
    expect(after.actionSafety.codex).toMatchObject({ sends: 1, reserved: false });
    expect(readAgentLifecycle(f.paths).agents.codex.action?.delivery).toBe("accepted");
    expect(f.ui.sends).toBe(1);
  });

  it("does not clear uncertainty for an unmatched hook or a prior attempt's acceptance", async () => {
    const f = safetyFixture(); f.ui.failSubmit = true;
    await f.tick();
    const action = readAgentLifecycle(f.paths).agents.codex.action!;
    f.advance(1);
    observeAgentLifecycle(f.paths, "codex", { kind: "prompt-submitted", eventName: "UserPromptSubmit", sessionId: "session",
      actionId: action.actionId, actionDigest: "f".repeat(64) }, f.now());
    expect((await f.tick()).holds[0]?.reason).toBe("delivery-uncertain");
    f.working();
    f.advance(1);
    mutateCursorsState(f.paths, (current) => ({ ...current, actionSafety: { codex: { ...current.actionSafety.codex!, lastSendAt: f.now() } } }));
    expect((await f.tick()).holds[0]?.reason).toBe("delivery-uncertain");
  });

  it("acknowledges delivery while retaining manual pause and unrelated holds", async () => {
    const f = safetyFixture(); f.ui.failSubmit = true;
    const held = await f.tick();
    mutateCursorsState(f.paths, (current) => ({ ...current, manualPaused: true,
      holds: [...current.holds, { ...held.holds[0]!, id: randomUUID(), reason: "vendor-wait", evidenceId: "other" }] }));
    f.advance(1); f.working();
    const after = await f.tick();
    expect(after).toMatchObject({ manualPaused: true, paused: true });
    expect(after.holds.map((hold) => hold.reason)).toEqual(["vendor-wait"]);
    expect(after.actionSafety.codex).toMatchObject({ sends: 1, reserved: false });
    expect(f.ui.sends).toBe(1);
  });

  it("restores a crashed reservation as a hold instead of authorizing another send", async () => {
    const f = safetyFixture();
    await f.tick();
    mutateCursorsState(f.paths, (current) => ({ ...current, actionSafety: { codex: {
      ...current.actionSafety.codex!, sends: 2, reserved: true
    } } }));
    const held = await f.tick();
    expect(held.holds[0]?.reason).toBe("delivery-uncertain");
    expect(held.actionSafety.codex?.sends).toBe(2);
    expect(f.ui.sends).toBe(1);
  });

  it.each(["claude", "codex"])("ignores legacy exhausted observation counters for %s after restart", async (vendor) => {
    const f = safetyFixture(vendor);
    await f.tick();
    f.ui.text = readCursorsState(f.paths).agents[vendor]!.actionId!;
    mutateCursorsState(f.paths, (current) => ({ ...current, actionSafety: { [vendor]: {
      ...current.actionSafety[vendor]!, observationChecks: 3, nextObservationAt: f.now()
    } } }));
    f.advance(30 * 60_000);
    const after = await f.tick();
    expect(after.paused).toBe(false);
    expect(after.holds).toEqual([]);
    expect(f.ui.sends).toBe(1);
  });

  it("recovers the original hold ID after append-before-cursor failure", async () => {
    const f = safetyFixture();
    await f.tick();
    const before = readCursorsState(f.paths);
    f.ui.dead = true;
    const held = await f.tick();
    writeCursorsState(f.paths, before);
    const recovered = await f.tick();
    expect(recovered.holds).toEqual(held.holds);
    expect(readJournal(f.paths).filter((event) => event.type === "hold-created")).toHaveLength(1);
    expect(readJournal(f.paths).filter((event) => event.type === "paused")).toHaveLength(1);
  });

  it.each(["claude", "codex"])("requires owner release of a legacy %s unobservable hold", async (vendor) => {
    const f = safetyFixture(vendor);
    await f.tick();
    f.ui.dead = true;
    await f.tick();
    mutateCursorsState(f.paths, (current) => ({ ...current,
      holds: current.holds.map((hold) => ({ ...hold, reason: "unobservable" as const }))
    }));
    const before = readCursorsState(f.paths);
    f.ui.dead = false; f.advance(1); f.working();
    const marker = `${"d".repeat(40)}\n`;
    writeFileSync(agentRuntimePaths(f.paths, vendor).complete, marker);
    const after = await f.tick();
    expect(after.paused).toBe(true);
    expect(after.holds).toEqual(before.holds);
    expect(readFileSync(agentRuntimePaths(f.paths, vendor).complete, "utf8")).toBe(marker);
    expect(releaseHold(after, after.holds[0]!.id, false, f.now()).paused).toBe(false);
    expect(f.ui.sends).toBe(1);
  });

  it("does not let simultaneous coordinators send duplicate initial prompts", async () => {
    const f = safetyFixture();
    await Promise.all([f.tick(), f.tick()]);
    expect(f.ui.sends).toBe(1);
    expect(readCursorsState(f.paths).actionSafety.codex?.sends).toBe(1);
  });

  it("holds a Claude native wait without touching the send budget", async () => {
    const f = safetyFixture("claude");
    f.ui.text = "Usage limit reached\nContinuing automatically\n❯";
    const held = await f.tick();
    expect(held.holds[0]).toMatchObject({ reason: "vendor-wait", retryOwner: "vendor", resetsAt: null });
    expect(held.actionSafety.claude?.sends).toBe(0);
    f.ui.text = "❯";
    expect((await f.tick()).paused).toBe(true); // banner disappearance is not release
    expect(f.ui.sends).toBe(0);
  });

  it("keeps native ownership without charging when a Claude wait appears before the batch", async () => {
    const f = safetyFixture("claude");
    f.ui.waitAtCapture = 2; // final recapture before reserving the batch
    const held = await f.tick();
    expect(held.holds[0]).toMatchObject({ reason: "vendor-wait", retryOwner: "vendor" });
    expect(held.actionSafety.claude).toMatchObject({ sends: 0, reserved: false });
    expect(f.ui.sends).toBe(0);
    expect((await f.tick()).holds).toEqual(held.holds);
  });

  it.each(["claude", "codex", "antigravity"].flatMap((vendor) =>
    [false, true].flatMap((working) => [false, true].map((changingOutput) => ({ vendor, working, changingOutput })))
  ))("waits for unreported $vendor work with accepted=$working and changing output=$changingOutput", async ({ vendor, working, changingOutput }) => {
    const f = safetyFixture(vendor);
    await f.tick();
    const actionId = readCursorsState(f.paths).agents[vendor]!.actionId!;
    // Keep the action visible so this never supplies positive lost-delivery evidence.
    f.ui.text = actionId;
    if (working) { f.advance(1); f.working(); await f.tick(); }
    await f.tick(); // record the ordinary delivery deferral before advancing time
    const messages = [...f.messages];
    for (const delay of [300_000, 60_000, 60_000, 30 * 60_000]) {
      f.advance(delay);
      if (changingOutput) f.ui.text = `${actionId}\nRunning tests at ${f.now()}`;
      const after = await f.tick();
      expect(after.paused).toBe(false);
      expect(after.holds).toEqual([]);
      expect(readAgentLifecycle(f.paths).agents[vendor]).toMatchObject({ degradedCause: null });
    }
    expect(readAgentLifecycle(f.paths).agents[vendor]?.health).not.toBe("degraded");
    expect(readJournal(f.paths).some((event) => event.type === "agent-observability-degraded")).toBe(false);
    expect(f.messages).toEqual(messages);
    expect(f.messages.join("\n")).not.toMatch(/unobservable|degraded|Restart/);
    expect(f.ui.sends).toBe(1);
  });

  it.each([
    { vendor: "claude", failure: "inspect" },
    { vendor: "claude", failure: "capture" },
    { vendor: "codex", failure: "inspect" }
  ].flatMap((input) => [false, true].map((working) => ({ ...input, working }))))(
    "bounds failed $failure observations for $vendor with accepted=$working", async ({ vendor, failure, working }) => {
      const f = safetyFixture(vendor);
      await f.tick(); f.advance(1);
      f.ui.text = readCursorsState(f.paths).agents[vendor]!.actionId!;
      if (working) f.working();
      f.ui.failInspect = failure === "inspect";
      f.ui.failCapture = failure === "capture";
      const verbose: string[] = [];
      const loop = f.makeLoop({ verbose: (message) => verbose.push(message) });
      const operation = failure === "inspect" ? "inspection" : "capture";
      const failures = () => verbose.filter((message) => message.includes(`pane ${operation} failed`));
      await loop.runTick();
      expect(failures()).toHaveLength(1);
      expect(failures()[0]).toContain(`${operation} unavailable`);
      const before = { inspections: f.ui.inspections, captures: f.ui.captures };
      for (let i = 0; i < 10; i++) { f.advance(1_000); expect((await loop.runTick()).paused).toBe(false); }
      expect(f.ui.inspections).toBe(before.inspections);
      expect(f.ui.captures).toBe(before.captures);
      expect(failures()).toHaveLength(1);
      f.advance(50_000);
      expect((await loop.runTick()).holds).toEqual([]);
      expect(f.ui.inspections).toBe(before.inspections + 1);
      // One advisory probe plus one stall-watchdog read per minute.
      expect(f.ui.captures).toBe(before.captures + (vendor === "claude" && failure === "capture" ? 1 : 0) + 1);
      expect(failures()).toHaveLength(2);
      expect(f.messages.join("\n")).not.toContain(`pane ${operation} failed`);
      f.ui.failInspect = false; f.ui.failCapture = false; f.ui.dead = true;
      f.advance(60_000);
      expect((await loop.runTick()).holds[0]?.reason).toBe("harness-gone");
      expect(f.ui.sends).toBe(1);
    }
  );

  it.each(["claude", "codex"].flatMap((vendor) => [420_000, 30 * 60_000].map((delay) => ({ vendor, delay }))))(
    "validates $vendor completion after $delay ms of quiet work", async ({ vendor, delay }) => {
      const f = safetyFixture(vendor);
      // Exercise a saved result in one of the existing handoffs.
      const reused = vendor === "codex" && delay === 420_000 ? seedGuardReuse(f.paths).start.guardReuse?.codex : undefined;
      await f.tick(); f.advance(1); f.working();
      const actionId = readCursorsState(f.paths).agents[vendor]!.actionId!;
      for (const wait of [300_000, 60_000]) { f.advance(wait); await f.tick(); }
      f.advance(delay - 360_000);
      const sha = "d".repeat(40);
      const start = readStartState(f.paths);
      const mirror = new BareMirror(f.paths.mirror, start.origin, async (args) => {
        if (args[2] === "rev-parse") return { exitCode: 0, stdout: Buffer.from(`${sha}\n`), stderr: "" };
        if (args[2] === "show") return { exitCode: 0, stdout: Buffer.from(minimalPlan), stderr: "" };
        return { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" };
      });
      writeFileSync(agentRuntimePaths(f.paths, vendor).complete, `${sha}\n`);
      const after = await f.makeLoop({ mirror }).runTick();
      expect(after.paused).toBe(false);
      expect(after.accepted).toContainEqual(expect.objectContaining({ agent: vendor, stepId: "R2.plan", submissionSha: sha }));
      const journal = readJournal(f.paths);
      const coverage = journal.filter(event => event.actionId === actionId && event.details.kind === "containment-coverage");
      expect(coverage).toMatchObject([{ type: "agent-lifecycle", agent: vendor,
        details: { shim: "unverified", ...(reused ? { hook: "active", reused } : { hook: "unverified" }) } }]);
      expect(f.messages.some(line => line.includes(`WARNING: ${vendor} containment`))).toBe(!reused);
      expect(journal).toContainEqual(expect.objectContaining({
        type: "verify-result", agent: vendor, actionId, submissionSha: sha, details: { ok: true }
      }));
      expect(journal.filter((event) => event.type === "nudged" && event.actionId === actionId)).toHaveLength(1);
    }
  );

  it.each(["cursor", "claude"])("re-holds a still-broken %s after release without needing new hooks", async (vendor) => {
    const f = safetyFixture(vendor);
    await f.tick();
    if (vendor === "cursor") f.ui.dead = true;
    else f.ui.text = "Usage limit reached · continuing automatically at 3:45pm · esc to cancel\n❯";
    const held = await f.tick();
    const reason = vendor === "cursor" ? "harness-gone" : "vendor-wait";
    expect(held.holds[0]?.reason).toBe(reason);
    const lifecycle = readFileSync(f.paths.agentLifecycle, "utf8");
    mutateCursorsState(f.paths, (current) => releaseHold(current, held.holds[0]!.id, false, f.now()));
    const released = readCursorsState(f.paths);
    const reheld = await f.tick();
    expect(reheld.holds[0]?.reason).toBe(reason);
    expect(reheld.holds[0]?.id).not.toBe(held.holds[0]?.id);
    expect(reheld.actionSafety[vendor]?.sends).toBe(held.actionSafety[vendor]?.sends);
    expect(readFileSync(f.paths.agentLifecycle, "utf8")).toBe(lifecycle);
    writeCursorsState(f.paths, released); // a crash during the new hold still reuses that hold
    expect((await f.tick()).holds).toEqual(reheld.holds);
    expect(readJournal(f.paths).filter((event) => event.type === "hold-created")).toHaveLength(2);
  });
});
