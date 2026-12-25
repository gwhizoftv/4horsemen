import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readAction, renderAction, writeAction } from "../src/action.js";
import { computeInputSetHash } from "../src/evidence.js";
import { git, repoRoot } from "./support/workspaceFixture.js";
import { initialAgentLifecycle, markActionInjected, observeAgentLifecycle, readAgentLifecycle } from "../src/agentLifecycle.js";
import { BareMirror } from "../src/mirror.js";
import { agentResponsePath, agentRuntimePaths, createIssueRuntime, issueRuntimePaths } from "../src/paths.js";
import {
  materializeBoundInputs,
  pruneSupersededWorktrees,
  worktreeLabelsFor
} from "../src/materializedInputs.js";
import {
  buildOrder,
  runArgv,
  computeDerivedInputSetHash,
  computePlanSelectionDerived,
  computeImplementationSelectionDerived,
  computeConsensusDerived,
  deriveBoundInputs,
  CoordinatorRunLoop,
  derivedDecisionJournalDetails,
  deterministicWinner,
  githubRepositoryFromOrigin,
  resolveApprovedPaths,
  resolveChangeScope,
  CHANGE_SCOPE_PATH_LIMIT
} from "../src/runLoop.js";
import {
  cursorsStateSchema,
  appendJournal,
  dropAgent,
  initializeOperationalState,
  mutateCursorsState,
  readCursorsState,
  readJournal,
  readStartState,
  setPaused,
  releaseHold,
  writeCursorsState
} from "../src/state.js";
import { agentClientManualCommand, TmuxController, type OwnerTerminalLaunch } from "../src/tmux.js";
import type { TerminalAdapter } from "../src/terminal.js";
import { renderIssueReport } from "../src/issueReport.js";
import type { CodexQuotaReader, CodexQuotaResult } from "../src/codexQuota.js";
import { readBindingRecord } from "../src/codexQuota.js";
import { parseClaudeRateLimits, parseCodexRateLimits } from "../src/resourceEvidence.js";
import { resourceBindingPaths } from "../src/paths.js";
import type { RunLoopDependencies } from "../src/runLoop.js";
import { writeAgentResponse } from "../src/ballotResponse.js";
import { canonicalBallotPath } from "../src/ballotPublication.js";
import { applyOwnerAnswer, setOwnerPause, dropOwnerAgent, queueOwnerGuidance } from "../src/ownerControls.js";
import type { ConsensusBallotResponse } from "../src/protocol.js";
import type { AcceptedResponse, BallotBatch } from "../src/state.js";
import { decide } from "../src/machine.js";
import { followUpKey } from "../src/githubIssue.js";
import { createHash, randomUUID } from "node:crypto";
import { hookVerificationRecorder, createVerificationIngestor, verificationMeasurement } from "../src/verificationLog.js";
import * as stateModule from "../src/state.js";
import * as hashModule from "../src/hash.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("bounded process runner", () => {
  it("preserves ordinary results and handles bounded output and missing executables", async () => {
    const argv = [process.execPath, "-e", 'process.stdout.write("ok"); process.stderr.write("detail"); process.exitCode=3;'];
    const expected = { exitCode: 3, stdout: "ok", stderr: "detail" };
    expect(await runArgv(argv, process.cwd())).toEqual(expected);
    expect(await runArgv(argv, process.cwd(), { timeoutMs: 2_000 })).toEqual(expected);
    await expect(runArgv(["/nonexistent/coord-test-command"], process.cwd(), { timeoutMs: 50 })).rejects.toThrow();
    const output = await runArgv([process.execPath, "-e",
      'process.stdout.write("a".repeat(200000)); process.stderr.write("b".repeat(200000));'], process.cwd(), { timeoutMs: 2_000 });
    expect(output.exitCode).toBe(0);
    expect(Buffer.byteLength(output.stdout) + Buffer.byteLength(output.stderr)).toBe(64 * 1024);
  });

  it.skipIf(process.platform === "win32").each(["inherited pipes", "closed pipes"])(
    "kills installer descendants before resolving a timeout with %s", async (mode) => {
      const root = mkdtempSync(join(tmpdir(), "coord-process-timeout-"));
      roots.push(root);
      const marker = join(root, "late-write"), pids = join(root, "pids");
      const descendant = `process.on('SIGTERM',()=>{}); setTimeout(()=>require('node:fs').writeFileSync(${JSON.stringify(marker)},'alive'),2200); setInterval(()=>{},1000);`;
      const script = `const {spawn}=require('node:child_process');
        const child=spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{stdio:${JSON.stringify(mode === "inherited pipes" ? "inherit" : "ignore")}});
        require('node:fs').writeFileSync(${JSON.stringify(pids)},JSON.stringify([process.pid,child.pid]));
        ${mode === "inherited pipes" ? "process.on('SIGTERM',()=>{});" : ""}
        setInterval(()=>{},1000);`;
      const cleanup = () => {
        if (!existsSync(pids)) return;
        const [leader, child] = JSON.parse(readFileSync(pids, "utf8")) as number[];
        for (const pid of [-leader!, leader!, child!]) {
          try { process.kill(pid, "SIGKILL"); } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
          }
        }
      };
      const watchdog = setTimeout(cleanup, 5_000);
      const started = Date.now();
      try {
        const result = await runArgv([process.execPath, "-e", script], root, { timeoutMs: 400 });
        expect(result.exitCode).toBe(124);
        expect(result.stderr).toContain("Timed out after 400 ms");
        expect(Date.now() - started).toBeLessThan(3_000);
        await new Promise((resolve) => setTimeout(resolve, Math.max(0, 2_500 - (Date.now() - started))));
        expect(existsSync(marker)).toBe(false);
      } finally {
        clearTimeout(watchdog);
        cleanup();
      }
    }
  );
});

const responseDigestFixture = (seed: string): string =>
  createHash("sha256").update(seed, "utf8").digest("hex");
const gitShaFixture = (seed: string): string =>
  createHash("sha256").update(`git:${seed}`, "utf8").digest("hex").slice(0, 40);
const actionIdFor = (agent: string, index = 0): string => {
  const nibble = (agent.charCodeAt(0) % 10).toString();
  const suffix = `${nibble}${index}`.padStart(12, "0").slice(-12);
  return `10000000-0000-4000-8000-${suffix}`;
};
const acceptedResponseFixture = (input: {
  stepId: AcceptedResponse["stepId"];
  agent: string;
  round?: number | null;
  choice?: string;
  disposition?: AcceptedResponse["disposition"];
  acceptedAt?: string;
  actionId?: string;
  responseSha256?: string;
  rationale?: string;
  path?: string;
}): AcceptedResponse => {
  const actionId = input.actionId ?? actionIdFor(input.agent);
  return {
    stepId: input.stepId,
    agent: input.agent,
    actionId,
    round: input.round === undefined ? null : input.round,
    responseSha256: input.responseSha256 ?? responseDigestFixture(input.agent),
    rationale: input.rationale ?? "fixture rationale",
    path: input.path ?? `/runtime/accepted-responses/${input.agent}/${actionId}.json`,
    acceptedAt: input.acceptedAt ?? "2026-08-11T12:00:00.000Z",
    ...(input.choice === undefined ? {} : { choice: input.choice }),
    ...(input.disposition === undefined ? {} : { disposition: input.disposition })
  };
};
const publishedBallotBatchFixture = (input: {
  kind: BallotBatch["kind"];
  activeRoster: readonly string[];
  round?: number | null;
  commitSha?: string;
  parentSha?: string;
  inputSetHash?: string;
  createdAt?: string;
  status?: BallotBatch["status"];
  batchId?: string;
}): BallotBatch => {
  const now = input.createdAt ?? "2026-08-11T12:00:00.000Z";
  const round = input.round === undefined ? null : input.round;
  return {
    batchId: input.batchId ?? "20000000-0000-4000-8000-000000000001",
    kind: input.kind,
    round,
    inputSetHash: input.inputSetHash ?? responseDigestFixture("batch"),
    activeRoster: [...input.activeRoster],
    responses: input.activeRoster.map((agent) => ({
      agent,
      actionId: actionIdFor(agent),
      responseSha256: responseDigestFixture(agent)
    })),
    paths: input.activeRoster.map((agent) => canonicalBallotPath(input.kind, 1, agent, round)),
    branch: "issue-1/coordinator-evidence",
    parentSha: input.parentSha ?? gitShaFixture("a"),
    commitSha: input.commitSha ?? gitShaFixture("b"),
    status: input.status ?? "published",
    attempts: 1,
    error: null,
    supersedes: null,
    createdAt: now,
    updatedAt: now
  };
};

const fixture = (options: { prPolicy?: "owner-only" | "coord-open-unmerged" | "coord-merged"; origin?: string } = {}) => {
  const workspace = mkdtempSync(join(tmpdir(), "coord-loop-"));
  roots.push(workspace);
  // Coord root and mailbox both inside the fixture's own directory, so the
  // receipts this test writes and clears cannot be seen by a parallel worker
  // and are removed with the rest of the fixture.
  const root = join(workspace, "coord-runtime");
  mkdirSync(root, { recursive: true });
  const paths = issueRuntimePaths(root, 1, join(workspace, "completes"));
  createIssueRuntime(paths, ["claude", "codex"]);
  initializeOperationalState(paths, {
    issue: 1,
    issueSessionId: `issue-1:${"a".repeat(40)}`,
    baselineSha: "a".repeat(40),
    profile: "consensus",
    originalRoster: ["claude", "codex"],
    branchTemplate: "issue-{issue}/{agent}",
    baseBranch: "main",
    maxRevisionRounds: 3,
    prPolicy: options.prPolicy ?? "owner-only",
    automationDigest: "b".repeat(64),
    automationDigestScheme: "sha256-length-prefixed-v1",
    automationDigestSources: [{ id: "config", sha256: "b".repeat(64) }],
    trustedSourceCommit: "c".repeat(40),
    origin: options.origin ?? "/origin.git",
    coordRoot: root,
    configPath: join(root, "config.json"),
    agents: [
      { id: "claude", root: "/clones/claude", launcher: "start-claude.sh", delivery: "pull" },
      { id: "codex", root: "/clones/codex", launcher: "start-codex.sh", delivery: "pull" }
    ],
    checks: [{ name: "check", argv: ["node", "-e", "process.exit(0)"] }],
    pollIntervalMs: 100
  });
  return { root, paths };
};

const lengthPrefixedFixture = (value: string): string => `${Buffer.byteLength(value, "utf8")}:${value}`;
const sha256Fixture = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");
const repositoryHashFixture = (origin: string): string => {
  const repository = githubRepositoryFromOrigin(origin);
  return sha256Fixture(repository === null ? `origin:${origin}` : `github:${repository.toLowerCase()}`);
};
const v2InputSetHashFixture = (origin: string, issue: number, rawHash: string): string =>
  sha256Fixture(["plurality-draw-v2", repositoryHashFixture(origin), String(issue), rawHash].map(lengthPrefixedFixture).join(""));

const selectionFixture = (options: {
  issue?: number;
  origin?: string;
  roster?: readonly string[];
} = {}) => {
  const issue = options.issue ?? 1;
  const roster = [...(options.roster ?? ["claude", "codex"])];
  const origin = options.origin ?? "/origin.git";
  const workspace = mkdtempSync(join(tmpdir(), "coord-loop-"));
  roots.push(workspace);
  const root = join(workspace, "coord-runtime");
  mkdirSync(root, { recursive: true });
  const paths = issueRuntimePaths(root, issue, join(workspace, "completes"));
  createIssueRuntime(paths, roster);
  initializeOperationalState(paths, {
    issue,
    issueSessionId: `issue-${issue}:${"a".repeat(40)}`,
    baselineSha: "a".repeat(40),
    profile: "consensus",
    originalRoster: roster,
    branchTemplate: "issue-{issue}/{agent}",
    baseBranch: "main",
    maxRevisionRounds: 3,
    prPolicy: "owner-only",
    automationDigest: "b".repeat(64),
    automationDigestScheme: "sha256-length-prefixed-v1",
    automationDigestSources: [{ id: "config", sha256: "b".repeat(64) }],
    trustedSourceCommit: "c".repeat(40),
    origin,
    coordRoot: root,
    configPath: join(root, "config.json"),
    agents: roster.map((id) => ({ id, root: `/clones/${id}`, launcher: `start-${id}.sh`, delivery: "pull" as const })),
    checks: [{ name: "check", argv: ["node", "-e", "process.exit(0)"] }],
    pollIntervalMs: 100
  });
  return { root, paths, issue, origin, roster };
};

const seedPlanElection = (
  paths: ReturnType<typeof selectionFixture>["paths"],
  input: {
    roster: readonly string[];
    choices: Readonly<Record<string, string>>;
    rosterOrder?: readonly string[];
    submissionOrder?: readonly string[];
    ballotOrder?: readonly string[];
    commitSha?: string;
    pins?: Readonly<Record<string, string>>;
    responses?: Readonly<Record<string, { actionId?: string; rationale?: string; responseSha256?: string }>>;
    omitBallot?: string;
    unpublished?: boolean;
    staleDigest?: boolean;
  }
) => {
  const now = "2026-08-11T17:00:00.000Z";
  const start = readStartState(paths);
  const current = readCursorsState(paths);
  const roster = [...(input.rosterOrder ?? input.roster)];
  const submissionOrder = [...(input.submissionOrder ?? roster)];
  const ballotOrder = [...(input.ballotOrder ?? roster)].filter((agent) => agent !== input.omitBallot);
  const accepted = submissionOrder.map((agent) => ({
    stepId: "R2.plan" as const,
    agent,
    round: null,
    submissionSha: input.pins?.[agent] ?? gitShaFixture(`plan-${agent}`),
    path: `.plans/issue-${start.issue}/plan-${agent}.md`,
    acceptedAt: now
  }));
  const acceptedResponses = ballotOrder.map((agent) =>
    acceptedResponseFixture({
      stepId: "R3.plan-ballot",
      agent,
      choice: input.choices[agent],
      acceptedAt: now,
      actionId: input.responses?.[agent]?.actionId,
      rationale: input.responses?.[agent]?.rationale,
      responseSha256: input.responses?.[agent]?.responseSha256
    })
  );
  const batch = publishedBallotBatchFixture({
    kind: "plan-ballot-batch",
    activeRoster: roster,
    createdAt: now,
    commitSha: input.commitSha ?? "9".repeat(40),
    status: input.unpublished ? "pending" : "published"
  });
  batch.responses = roster.map((agent) => ({
    agent,
    actionId: input.responses?.[agent]?.actionId ?? actionIdFor(agent),
    responseSha256: input.staleDigest ? "0".repeat(64) : (input.responses?.[agent]?.responseSha256 ?? responseDigestFixture(agent))
  }));
  return cursorsStateSchema.parse({
    ...current,
    activeRoster: roster,
    accepted,
    acceptedResponses,
    ballotBatches: [batch],
    evidence: { branch: `issue-${start.issue}/coordinator-evidence`, tip: batch.commitSha }
  });
};

const seedImplementationElection = (
  paths: ReturnType<typeof selectionFixture>["paths"],
  input: {
    roster: readonly string[];
    choices: Readonly<Record<string, string>>;
    rosterOrder?: readonly string[];
    submissionOrder?: readonly string[];
    ballotOrder?: readonly string[];
    commitSha?: string;
    missingPin?: string;
  }
) => {
  const now = "2026-08-11T17:00:00.000Z";
  const start = readStartState(paths);
  const current = readCursorsState(paths);
  const roster = [...(input.rosterOrder ?? input.roster)];
  const submissionOrder = [...(input.submissionOrder ?? roster)];
  const ballotOrder = [...(input.ballotOrder ?? roster)];
  const accepted = submissionOrder.map((agent) => ({
    stepId: "R4.implement" as const,
    agent,
    round: null,
    submissionSha: gitShaFixture(`impl-${agent}`),
    ...(agent === input.missingPin ? {} : { productPin: gitShaFixture(`pin-${agent}`) }),
    path: `.signals/issue-${start.issue}/implementation-ready-${agent}.json`,
    acceptedAt: now
  }));
  const acceptedResponses = ballotOrder.map((agent) =>
    acceptedResponseFixture({
      stepId: "R5.compare-ballot",
      agent,
      choice: input.choices[agent],
      acceptedAt: now
    })
  );
  const batch = publishedBallotBatchFixture({
    kind: "comparison-ballot-batch",
    activeRoster: roster,
    createdAt: now,
    commitSha: input.commitSha ?? "8".repeat(40)
  });
  return cursorsStateSchema.parse({
    ...current,
    activeRoster: roster,
    accepted,
    acceptedResponses,
    ballotBatches: [batch],
    evidence: { branch: `issue-${start.issue}/coordinator-evidence`, tip: batch.commitSha }
  });
};

/** An idle prompt every vendor check accepts, including an empty Codex composer. */
const IDLE_PANE = "❯ Antigravity Gemini >\n› \n? for shortcuts";
/** Measured Muse Code 1.4.10 idle tail: voice-input rule, empty composer, rule and status footer. */
const MUSE_IDLE_PANE = "── Voice input (alt(option)+v to start) ────\n❯\n────────────────\n  muse-wonder-1.0 · high · /clone · Launch overrides";

/** Measured Grok 2.0.25 composer box and footer. */
const grokBox = (draft: string) => `╭${"─".repeat(40)}╮\n│ ❯ ${draft} │\n╰${"─".repeat(20)} stub · always-approve ─╯\n\n  Shift+Tab:mode  │  Ctrl+x:shortcuts   [unified]`;

const safetyFixture = (vendor = "codex", dependencies: RunLoopDependencies = {}) => {
  const { paths } = fixture();
  let nowMs = Date.parse("2026-09-22T12:00:00.000Z");
  const now = () => new Date(nowMs).toISOString();
  const start = readStartState(paths);
  writeFileSync(paths.start, JSON.stringify({ ...start, profile: "solo", originalRoster: [vendor],
    agents: [{ ...start.agents[0], id: vendor, delivery: "both", harnessProcess: "harness", nudgePrelude: [], nudgeSubmit: ["Enter"] }] }));
  createIssueRuntime(paths, [vendor]);
  const current = readCursorsState(paths);
  writeCursorsState(paths, cursorsStateSchema.parse({ ...current, activeRoster: [vendor], agents: { [vendor]: current.agents.codex } }));
  writeFileSync(paths.agentLifecycle, JSON.stringify(initialAgentLifecycle([vendor], now())));
  // `quiet: false` repaints a line above the composer on every capture, as a working harness does.
  const grok = vendor === "grok" || vendor === "cursor";
  let draft = "";
  const ui = { foreground: grok ? "agent-host-2.0." : "harness", busy: false, dead: false, text: vendor === "muse" ? MUSE_IDLE_PANE : IDLE_PANE, quiet: false, failSubmit: false,
    failInspect: false, failCapture: false, waitAtCapture: Infinity, sends: 0, inspections: 0, captures: 0,
    sentTexts: [] as string[],
    onCapture: undefined as (() => void) | undefined, onSend: undefined as (() => void) | undefined };
  const messages: string[] = [];
  const tmux = new TmuxController(async (args) => {
    if (args[0] === "list-windows") return { exitCode: 0, stdout: `${vendor}\n`, stderr: "" };
    if (args[0] === "display-message") {
      ui.inspections++;
      if (ui.failInspect) throw new Error("inspection unavailable");
      return { exitCode: 0, stdout: `${ui.dead ? 1 : 0}\t${ui.foreground}\t${ui.busy ? 1 : 0}\t0\n`, stderr: "" };
    }
    if (args[0] === "capture-pane") {
      ui.captures++;
      ui.onCapture?.();
      if (ui.failCapture) throw new Error("capture unavailable");
      return { exitCode: 0, stdout: ui.captures >= ui.waitAtCapture ? "Usage limit reset · continuing automatically\n❯"
        : grok ? `${ui.text}\n${grokBox(draft)}` : ui.quiet ? ui.text : `· ${ui.captures}\n${ui.text}`, stderr: "" };
    }
    if (args[0] === "send-keys" && args.includes("-l")) { ui.sends++; draft = args[args.indexOf("-l") + 3]!; ui.sentTexts.push(draft); ui.onSend?.(); }
    if (args[0] === "send-keys" && args.includes("Enter") && ui.sends > 0 && ui.failSubmit) throw new Error("connection lost");
    if (args[0] === "send-keys" && args.includes("Enter")) draft = "";
    return { exitCode: 0, stdout: "", stderr: "" };
  }, undefined, undefined, undefined, async () => undefined);
  // Every tick uses a new coordinator: all protections must be durable.
  const makeLoop = (extra: RunLoopDependencies = {}) => new CoordinatorRunLoop(paths, { tmux, now, log: (message) => messages.push(message), ...dependencies, ...extra });
  const tick = () => makeLoop().runTick();
  let turn = 0;
  const working = () => {
    const action = readAgentLifecycle(paths).agents[vendor]!.action!;
    observeAgentLifecycle(paths, vendor, { kind: "prompt-submitted", eventName: "prompt", sessionId: "session", turnId: `turn-${++turn}`,
      actionId: action.actionId, actionDigest: action.actionDigest }, now());
  };
  const stop = () => observeAgentLifecycle(paths, vendor, { kind: "stopped", eventName: "stop", sessionId: "session",
    turnId: `turn-${turn}` }, now());
  return { paths, ui, messages, now, tick, makeLoop, working, stop, advance: (ms: number) => { nowMs += ms; } };
};

describe("owner reminders and advisory diagnostics", () => {
  it("restores and delivers through the selected adapter with one automatic reservation", async () => {
    const f = safetyFixture("codex");
    const paths = agentRuntimePaths(f.paths, "codex");
    const unused = () => { throw new Error("unexpected terminal operation"); };
    const deliveries: unknown[] = [];
    const terminal: TerminalAdapter = {
      sessionName: unused, preflight: unused, startSession: unused, stopSession: unused,
      ensureSession: async (issue, agents, assertAuthority, logs, grok) => {
        assertAuthority!();
        deliveries.push(["ensure", issue, agents.map((agent) => agent.id), logs!("codex")]);
        expect(grok?.paths).toBe(f.paths);
      },
      openOwnerAgentClients: async (issue, agents, options) => {
        options!.assertAuthority!();
        expect(options!.onlyMissing).toBe(true);
        deliveries.push(["restore", issue, agents[0]!.id]);
        return { status: "opened", count: 1 };
      },
      target: (issue, agent) => `alternate/${issue}/${agent}`,
      inspectPane: async () => ({ alive: true, foreground: "harness", ownerTyping: false, inputOff: false }),
      capturePane: async () => IDLE_PANE,
      nudge: async (issue, agent, path, assertAuthority, id, digest, reserve) => {
        assertAuthority!();
        reserve!();
        const safety = readCursorsState(f.paths).actionSafety.codex!;
        deliveries.push(["automatic", issue, agent.id, path, id, digest, safety.sends, safety.reserved]);
        return { status: "sent", reason: "sent", stage: "complete" };
      },
      remind: async (issue, agent, text, assertAuthority, onBegin) => {
        assertAuthority!();
        onBegin!();
        deliveries.push(["owner", issue, agent.id, text]);
        return { status: "sent", reason: "sent", stage: "complete" };
      }
    };
    const loop = f.makeLoop({ terminal });
    await loop.restoreTerminals();
    const initial = await loop.runTick();
    const id = initial.agents.codex!.actionId!;
    const digest = createHash("sha256").update(readFileSync(paths.action)).digest("hex");
    expect(initial.actionSafety.codex).toMatchObject({ sends: 1, reserved: false });
    loop.reminders()[0]!.request();
    const after = await loop.runTick();
    expect(deliveries).toEqual([
      ["ensure", 1, ["codex"], paths.terminalLogs],
      ["restore", 1, "codex"],
      ["automatic", 1, "codex", paths.action, id, digest, 1, true],
      ["owner", 1, "codex", expect.stringContaining(`${id} digest ${digest}`)]
    ]);
    expect(after.actionSafety.codex).toMatchObject({ sends: 1, reserved: false });
    expect(f.ui.sends).toBe(0);
  });

  it("resolves a menu selection against the current action at dispatch", async () => {
    const f = safetyFixture("codex"), loop = f.makeLoop();
    await loop.runTick();
    const selected = loop.reminders()[0]!;
    const path = agentRuntimePaths(f.paths, "codex").action;
    const previous = readCursorsState(f.paths).agents.codex!.actionId!;
    const next = randomUUID();
    mutateCursorsState(f.paths, (state) => ({ ...state,
      agents: { ...state.agents, codex: { ...state.agents.codex!, actionId: next } }
    }));
    writeFileSync(path, readFileSync(path, "utf8").replaceAll(previous, next));
    selected.request();
    await loop.runTick();
    expect(f.ui.sends).toBe(2);
    expect(f.ui.sentTexts.at(-1)).toContain(next);
    expect(f.ui.sentTexts.at(-1)).toContain(createHash("sha256").update(readFileSync(path)).digest("hex"));
    expect(f.ui.sentTexts.at(-1)).not.toContain(previous);
  });

  it.each(["working", "queued", "background", "unknown", "session", "pause", "hold", "budget", "reserved",
    "foreground", "typing", "missing-capture", "new-hook", "observe-only"])(
    "sends an explicit owner reminder despite %s without spending automatic credit", async (scenario) => {
      const f = safetyFixture("codex"), loop = f.makeLoop();
      await loop.runTick(); f.advance(1); f.working();
      f.ui.text = "Working...\n> unfinished draft";
      if (scenario === "queued" || scenario === "background" || scenario === "unknown") observeAgentLifecycle(f.paths, "codex", {
        kind: "tool-start", eventName: "postToolUse", sessionId: "session"
      }, f.now());
      if (scenario === "session") observeAgentLifecycle(f.paths, "codex", { kind: "session-start", eventName: "SessionStart", sessionId: "new-session" }, f.now());
      if (scenario === "pause") mutateCursorsState(f.paths, (state) => setPaused(state, true, f.now()));
      if (scenario === "hold") {
        f.advance(1); f.stop();
        mutateCursorsState(f.paths, (state) => ({ ...state, paused: true, holds: [{
          id: randomUUID(), agent: "codex", actionId: state.agents.codex!.actionId!, sessionId: "session", reason: "nudge-loop",
          evidenceId: "budget", observedAt: f.now(), confidence: "unknown", resetsAt: null, retryOwner: "owner", evidence: null
        }], actionSafety: { ...state.actionSafety, codex: { ...state.actionSafety.codex!, sends: 4 } } }));
      }
      if (scenario === "budget" || scenario === "reserved") mutateCursorsState(f.paths, (state) => ({ ...state,
        actionSafety: { ...state.actionSafety, codex: { ...state.actionSafety.codex!, sends: 4, reserved: scenario === "reserved" } }
      }));
      if (scenario === "foreground") f.ui.foreground = "bash";
      if (scenario === "typing") f.ui.busy = true;
      if (scenario === "missing-capture") f.ui.failCapture = true;
      if (scenario === "new-hook") f.ui.onCapture = () => { f.working(); f.ui.onCapture = undefined; };
      const before = readCursorsState(f.paths);
      const action = readFileSync(agentRuntimePaths(f.paths, "codex").action, "utf8");
      loop.reminders()[0]!.request();
      const after = await loop.runTick({ observeOnly: scenario === "observe-only" });
      expect(f.ui.sends).toBe(2);
      expect(after.actionSafety.codex).toMatchObject({ sends: before.actionSafety.codex!.sends,
        lastSendAt: before.actionSafety.codex!.lastSendAt, reserved: before.actionSafety.codex!.reserved });
      expect(after.holds.map((hold) => hold.id)).toEqual(before.holds.map((hold) => hold.id));
      expect(after.manualPaused).toBe(before.manualPaused);
      expect(after.issueCursor).toEqual(before.issueCursor);
      expect(readFileSync(agentRuntimePaths(f.paths, "codex").action, "utf8")).toBe(action);
      expect(readJournal(f.paths)).toContainEqual(expect.objectContaining({ type: "nudged", agent: "codex",
        details: expect.objectContaining({ owner: true, outcome: "sent", messageKind: "action" }) }));
    });

  it("attempts every deliberate selection without a cooldown or automatic duplicate", async () => {
    const f = safetyFixture("codex"), loop = f.makeLoop();
    await loop.runTick(); f.advance(1); f.working();
    const before = readCursorsState(f.paths).actionSafety.codex;
    loop.reminders()[0]!.request(); loop.reminders()[0]!.request();
    await loop.runTick();
    expect(f.ui.sends).toBe(3);
    expect(readCursorsState(f.paths).actionSafety.codex).toEqual(before);
    const owner = readJournal(f.paths).filter((event) => event.details.owner === true);
    expect(owner).toHaveLength(2);
    expect(new Set(owner.map((event) => event.details.requestId)).size).toBe(2);
    await loop.runTick();
    expect(f.ui.sends).toBe(3);
  });

  it("sends nothing for an owner selection before the first assignment, then delivers it automatically", async () => {
    const f = safetyFixture("claude"), loop = f.makeLoop();
    loop.reminders()[0]!.request();
    await loop.runTick();
    expect(f.ui.sends).toBe(0);
    expect(f.messages).toContain("[OK] claude has no outstanding action; nothing sent.");
    expect(readAgentLifecycle(f.paths).agents.claude).toMatchObject({ action: { delivery: "ordered", injectedAt: null } });
    expect(readCursorsState(f.paths).actionSafety.claude!.sends).toBe(0);
    f.ui.foreground = "bash";
    await f.tick(); // A new runner retries, but still requires automatic pane readiness.
    expect(f.ui.sends).toBe(0);
    f.ui.foreground = "harness";
    await f.tick();
    expect(f.ui.sends).toBe(1);
    expect(f.ui.sentTexts.at(-1)).toContain(readCursorsState(f.paths).agents.claude!.actionId!);
    expect(readCursorsState(f.paths).actionSafety.claude!.sends).toBe(1);
  });

  it("lists every configured agent and types nothing to agents with no outstanding action", async () => {
    const { paths } = fixture();
    mutateCursorsState(paths, (state) => setPaused(dropAgent(state, "claude"), true));
    const sent: string[] = [], messages: string[] = [];
    const tmux = new TmuxController(async (args) => {
      if (args[0] === "display-message") return { exitCode: 0,
        stdout: args.join(" ").includes("codex") ? "1\tbash\t0\t0" : "0\tharness\t0\t0", stderr: "" };
      if (args[0] === "send-keys") sent.push(args.join(" "));
      return { exitCode: 0, stdout: "", stderr: "" };
    }, undefined, undefined, undefined, async () => undefined);
    const loop = new CoordinatorRunLoop(paths, { tmux, log: (message) => messages.push(message) });
    const menu = loop.reminders();
    expect(menu.map((item) => item.label)).toEqual(["claude", "codex"]);
    for (const item of menu) item.request();
    await loop.runTick();
    expect(sent).toHaveLength(0);
    expect(messages).toContain("[OK] claude has no outstanding action; nothing sent.");
    expect(messages).toContain("[OK] codex has no outstanding action; nothing sent.");
    expect(readJournal(paths).filter((event) => event.details.owner === true)).toEqual([
      expect.objectContaining({ type: "nudge-deferred", agent: "claude", details: expect.objectContaining({ code: "no-owed-action", outcome: "skipped" }) }),
      expect.objectContaining({ type: "nudge-deferred", agent: "codex", details: expect.objectContaining({ code: "no-owed-action", outcome: "skipped" }) })
    ]);
    expect(readCursorsState(paths).manualPaused).toBe(true);
  });

  it.each(["missing-action", "accepted", "pending-completion"])(
    "sends nothing to an agent with %s and preserves submitted evidence", async (scenario) => {
      const f = safetyFixture("codex"), loop = f.makeLoop();
      await loop.runTick(); f.advance(1); f.working();
      const runtime = agentRuntimePaths(f.paths, "codex");
      if (scenario === "missing-action") rmSync(runtime.action);
      if (scenario === "pending-completion") writeFileSync(runtime.complete, "d".repeat(40));
      mutateCursorsState(f.paths, (state) => setPaused(scenario === "accepted" ?
        { ...state, agents: { ...state.agents, codex: { ...state.agents.codex!, status: "waiting-peer" } } } : state, true, f.now()));
      const before = readCursorsState(f.paths), lifecycle = readAgentLifecycle(f.paths);
      loop.reminders()[0]!.request(); await loop.runTick();
      expect(f.ui.sends).toBe(1);
      expect(f.messages).toContain("[OK] codex has no outstanding action; nothing sent.");
      expect(readCursorsState(f.paths).agents).toEqual(before.agents);
      expect(readAgentLifecycle(f.paths)).toEqual(lifecycle);
      if (scenario === "pending-completion") expect(readFileSync(runtime.complete, "utf8")).toBe("d".repeat(40));
    });

  it.each(["before", "between-keys", "after-submit"])("reports a task change during owner delivery: %s", async (stage) => {
    const vendor = stage === "between-keys" ? "antigravity" : "codex";
    const f = safetyFixture(vendor), loop = f.makeLoop();
    await loop.runTick(); f.advance(1); f.working();
    const before = readCursorsState(f.paths).actionSafety[vendor];
    const change = () => {
      const runtime = agentRuntimePaths(f.paths, vendor);
      writeFileSync(runtime.action, readFileSync(runtime.action, "utf8") + "\nchanged\n");
    };
    if (stage === "before") f.ui.onCapture = change; else f.ui.onSend = change;
    loop.reminders()[0]!.request(); await loop.runTick();
    expect(f.ui.sends).toBe(stage === "before" ? 1 : 2);
    expect(readCursorsState(f.paths).actionSafety[vendor]).toEqual(before);
    expect(readJournal(f.paths)).toContainEqual(expect.objectContaining({ type: stage === "after-submit" ? "nudged" : "nudge-deferred",
      details: expect.objectContaining({ owner: true, outcome: stage === "before" ? "failed" : stage === "between-keys" ? "uncertain" : "sent",
        detail: expect.stringContaining("The reminder's assignment or submission changed during delivery.") }) }));
    expect(f.messages.join("\n").includes("[OK] Current action resent")).toBe(stage === "after-submit");
  });

  it.each(["completion", "finished"])("preserves owner transport success when %s arrives before tmux returns", async (change) => {
    const f = safetyFixture("codex"), loop = f.makeLoop();
    await loop.runTick(); f.advance(1); f.working();
    mutateCursorsState(f.paths, (state) => setPaused(state, true, f.now()));
    const before = readAgentLifecycle(f.paths);
    f.ui.onSend = () => {
      if (change === "completion") writeFileSync(agentRuntimePaths(f.paths, "codex").complete, "d".repeat(40));
      else mutateCursorsState(f.paths, (state) => ({ ...state, abandoned: true }));
    };
    loop.reminders()[0]!.request(); await loop.runTick();
    expect(f.ui.sends).toBe(2);
    expect(readJournal(f.paths).filter((event) => event.details.owner === true)).toEqual([
      expect.objectContaining({ type: "nudged", details: expect.objectContaining({ outcome: "sent" }) })
    ]);
    expect(readAgentLifecycle(f.paths)).toEqual(before);
    expect(f.messages.join("\n")).toContain("[OK] Current action resent to codex");
  });

  it("records each ambiguous owner attempt without charging or automatically replaying it", async () => {
    const f = safetyFixture("codex"), loop = f.makeLoop();
    await loop.runTick(); f.advance(1); f.working();
    const before = readCursorsState(f.paths).actionSafety.codex;
    f.ui.failSubmit = true;
    loop.reminders()[0]!.request(); await loop.runTick();
    loop.reminders()[0]!.request(); await loop.runTick();
    expect(f.ui.sends).toBe(3);
    expect(readCursorsState(f.paths).actionSafety.codex).toEqual(before);
    expect(readCursorsState(f.paths).holds).toEqual([]);
    expect(readJournal(f.paths).filter((event) => event.details.owner === true)).toEqual([
      expect.objectContaining({ details: expect.objectContaining({ outcome: "uncertain", detail: "connection lost" }) }),
      expect.objectContaining({ details: expect.objectContaining({ outcome: "uncertain", detail: "connection lost" }) })
    ]);
    await loop.runTick();
    expect(f.ui.sends).toBe(3);
  });

  it("keeps startup diagnostics advisory and never warns about missing Stop hooks", async () => {
    const f = safetyFixture("claude"), loop = f.makeLoop();
    await loop.reportStartup();
    await loop.reportStartup(); // the foreground run reuses the already-diagnosed startup instance
    expect(f.messages.join("\n")).toContain("runtime hook trust/activity not yet verified");
    expect(f.messages.filter((message) => message.includes("claude: runtime hook trust/activity not yet verified"))).toHaveLength(1);
    // Per-agent tmux placement is reported once, from the same startup pass.
    expect(f.messages.filter((message) => /^\[(OK|WARN)\] claude: (running in|the pane in) coord-/.test(message))).toHaveLength(1);
    await loop.runTick(); f.advance(1); f.working(); f.advance(1); f.working();
    await loop.runTick(); await loop.runTick();
    expect(f.messages.join("\n")).not.toContain("No Stop hook");
    expect(readCursorsState(f.paths).holds).toEqual([]);
    expect(readAgentLifecycle(f.paths).agents.claude).toMatchObject({ health: "healthy" });
    expect(f.ui.sends).toBe(1);
  });
});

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

/** tmux replies for issue 1's owner views. Each opened tab attaches to its own link. */
const ownerViews = (live: readonly string[] = []) => {
  const links = new Map(live.map((id) => [id, `/dev/ttys-${id}`]));
  const ids = ["claude", "codex"];
  const row = (id: string) => `coord-1-${id}:$${ids.indexOf(id) + 1}:coord-1`;
  return {
    open: async ({ agentId }: OwnerTerminalLaunch): Promise<string> => {
      links.set(agentId, `/dev/ttys-${agentId}`);
      return `/dev/ttys-${agentId}`;
    },
    reply: (args: readonly string[]): string => {
      const id = ids.find((name) => args.some((arg) => arg.includes(`coord-1-${name}`)));
      if (args[0] === "new-session" && id !== undefined) {
        links.set(id, "");
        return `$${ids.indexOf(id) + 1}\n`;
      }
      if (args[0] === "list-windows") return "claude\ncodex\n";
      if (args[0] === "if-shell" && args[5]?.startsWith("select-window")) return `${args[3]}:0:${args[5].split(":=")[1]}\n`;
      if (args[0] === "list-sessions") {
        return ["coord-1:$0:coord-1:0", ...[...links].map(([name, tty]) => `${row(name)}:${tty === "" ? 0 : 1}`)].join("\n");
      }
      return args[0] === "list-clients" ? [...links].filter(([, tty]) => tty !== "").map(([name, tty]) => `${tty}:${row(name)}:${name}`).join("\n") : "";
    }
  };
};

describe("runner waiting and initialization", () => {
  it.each(["missing", "dead", "live"])("restores %s terminals during a hold without resuming workflow", async (pane) => {
    const { paths } = fixture();
    const start = readStartState(paths);
    const agents = start.agents.map((agent) => {
      const root = join(paths.coordRoot, "..", agent.id);
      mkdirSync(root);
      writeFileSync(join(root, agent.launcher), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      return { ...agent, root };
    });
    writeFileSync(paths.start, JSON.stringify({ ...start, agents }));
    await new CoordinatorRunLoop(paths, { tmux: null, log: () => undefined }).runTick();
    mutateCursorsState(paths, (current) => cursorsStateSchema.parse({ ...current, paused: true,
      manualPaused: pane === "missing", holds: [{
        id: "20000000-0000-4000-8000-000000000001", agent: "claude", actionId: current.agents.claude!.actionId,
        sessionId: null, reason: "delivery-uncertain", evidenceId: "fixture", observedAt: current.updatedAt,
        resetsAt: null, confidence: "unknown", retryOwner: "owner"
      }] }));
    const cursors = readFileSync(paths.cursors, "utf8");
    const actions = agents.map((agent) => readFileSync(agentRuntimePaths(paths, agent.id).action, "utf8"));
    const calls: string[][] = [];
    const opened: string[] = [];
    const views = ownerViews();
    const tmux = new TmuxController(async (args) => {
      calls.push([...args]);
      if (args[0] === "has-session") return { exitCode: pane === "missing" ? 1 : 0, stdout: "", stderr: "" };
      if (args[0] === "list-windows" && pane === "missing") {
        return { exitCode: 0, stdout: calls.filter((call) => call[0] === "new-window").map((call) => call[call.indexOf("-n") + 1]).join("\n"), stderr: "" };
      }
      if (args[0] === "display-message") return { exitCode: 0, stdout: `${pane === "dead" ? 1 : 0}\tclaude\t0\t0\n`, stderr: "" };
      return { exitCode: 0, stdout: views.reply(args), stderr: "" };
    }, null, async (launch) => { opened.push(launch.agentId); return views.open(launch); }, null, async () => undefined, null, () => []);
    const controller = new AbortController();
    const loop = new CoordinatorRunLoop(paths, { tmux, log: () => undefined, sleep: async () => { controller.abort(); } });
    const initialize = vi.spyOn(loop, "initializeEffects");
    await loop.run(controller.signal);
    expect(initialize).not.toHaveBeenCalled();
    expect(opened).toEqual(["claude", "codex"]);
    expect(calls.filter((args) => args[0] === "new-window")).toHaveLength(pane === "missing" ? 2 : 0);
    expect(calls.filter((args) => args[0] === "respawn-pane")).toHaveLength(pane === "dead" ? 2 : 0);
    expect(calls.some((args) => args[0] === "send-keys")).toBe(false);
    expect(readFileSync(paths.cursors, "utf8")).toBe(cursors);
    expect(agents.map((agent) => readFileSync(agentRuntimePaths(paths, agent.id).action, "utf8"))).toEqual(actions);
  });

  it.each(["abandoned", "completed", "dropped"])("stops terminal recovery when the issue is %s during inspection", async (change) => {
    const { paths } = fixture();
    const calls: string[] = [];
    const tmux = new TmuxController(async (args) => {
      calls.push(args[0]!);
      mutateCursorsState(paths, (state) => change === "dropped"
        ? { ...state, activeRoster: state.activeRoster.filter((agent) => agent !== "claude") }
        : { ...state, [change]: true });
      return { exitCode: 1, stdout: "", stderr: "" };
    }, null, null, null);
    const loop = new CoordinatorRunLoop(paths, { tmux, log: () => undefined });
    await expect(loop.restoreTerminals()).rejects.toThrow("Issue finished or its roster changed");
    expect(calls).toEqual(["has-session"]);
    if (change !== "dropped") {
      await expect(loop.restoreTerminals()).rejects.toThrow(change === "completed" ? "complete" : "abandoned");
      expect(calls).toEqual(["has-session"]);
    }
  });

  it.each(["unsupported", "failed", "unlisted", "already-open"])("keeps restoring during routine state changes and reports %s owner terminals", async (status) => {
    const { paths } = fixture();
    const before = readCursorsState(paths).stateRevision;
    const views = ownerViews(status === "already-open" ? ["claude", "codex"] : []);
    const tmux = new TmuxController(async (args) => {
      mutateCursorsState(paths, (state) => state);
      if (args[0] === "display-message") return { exitCode: 0, stdout: "0\tclaude\t0\t0\n", stderr: "" };
      if (args[0] === "list-clients" && status === "unlisted") return { exitCode: 1, stdout: "", stderr: "busy" };
      return { exitCode: 0, stdout: views.reply(args), stderr: "" };
    }, null, status === "unsupported" ? null : async () => { throw new Error("Terminal refused"); }, null, async () => undefined);
    const messages: string[] = [];
    const loop = new CoordinatorRunLoop(paths, { tmux, log: (message) => messages.push(message) });
    await expect(loop.restoreTerminals()).resolves.toBeUndefined();
    expect(readCursorsState(paths).stateRevision).toBeGreaterThan(before);
    if (status === "already-open") expect(messages.join("\n")).toContain("already open");
    else if (status === "unlisted") {
      expect(messages.join("\n")).toContain("cannot tell which views are open");
      expect(messages.join("\n")).not.toContain("Attach manually");
    } else {
      expect(messages.join("\n")).toContain(status === "failed" ? "Terminal refused" : "unavailable on this platform");
      for (const agent of ["claude", "codex"]) {
        if (status === "failed") expect(messages.join("\n")).toContain(`${agent}: Terminal refused`);
        expect(messages.join("\n")).toContain(agentClientManualCommand("coord-1", agent));
      }
    }
  });

  it("opens no more views when the issue finishes while one is being prepared", async () => {
    const { paths } = fixture();
    const views = ownerViews();
    const opened: string[] = [];
    const calls: string[][] = [];
    const tmux = new TmuxController(async (args) => {
      calls.push([...args]);
      if (args[0] === "display-message") return { exitCode: 0, stdout: "0\tclaude\t0\t0\n", stderr: "" };
      const stdout = views.reply(args);
      if (args[0] === "new-session") mutateCursorsState(paths, (state) => ({ ...state, completed: true }));
      return { exitCode: 0, stdout, stderr: "" };
    }, null, async (launch) => { opened.push(launch.agentId); return views.open(launch); }, null, async () => undefined);
    await expect(new CoordinatorRunLoop(paths, { tmux, log: () => undefined }).restoreTerminals()).rejects.toThrow("Issue finished");
    expect(opened).toEqual([]);
    // Only the link this attempt created is removed, and only while unused.
    expect(calls.at(-1)).toEqual(["if-shell", "-F", "-t", "$1", "#{&&:#{==:#{session_id},$1},#{!=:#{session_attached},0}}",
      "set-option -t $1 destroy-unattached on ; display-message -p attached", "if-shell -F -t $1 '#{&&:#{==:#{session_id},$1},#{==:#{session_attached},0}}' 'kill-session -t $1'"]);
  });

  it("freezes advice before the first recipient and keeps it across partial preparation, restart and reissue", async () => {
    const { paths } = fixture();
    queueOwnerGuidance(paths, "Cohort advice");
    const mirror = new BareMirror(paths.mirror, "/origin.git", async () => ({ exitCode: 0, stdout: Buffer.alloc(0), stderr: "" }));
    let count = 0;
    const loop = new CoordinatorRunLoop(paths, { mirror, tmux: null, log: () => undefined, actionId: () => {
      if (++count === 2) queueOwnerGuidance(paths, "Next cohort only");
      return `10000000-0000-4000-8000-${String(count).padStart(12, "0")}`;
    } });
    await loop.runTick(); // concurrent advice invalidates the second preparation's CAS
    expect(readCursorsState(paths).agents.codex!.actionId).toBeNull();
    const restarted = new CoordinatorRunLoop(paths, { mirror, tmux: null, log: () => undefined });
    await restarted.runTick();
    for (const agent of ["claude", "codex"]) {
      const text = readFileSync(agentRuntimePaths(paths, agent).action, "utf8");
      expect(text).toContain("- Cohort advice");
      expect(text).not.toContain("Next cohort only");
    }
    const actionId = readCursorsState(paths).agents.codex!.actionId;
    writeFileSync(agentRuntimePaths(paths, "codex").complete, "malformed\n");
    await restarted.runTick();
    expect(readCursorsState(paths).agents.codex!.actionId).toBe(actionId);
    expect(readFileSync(agentRuntimePaths(paths, "codex").action, "utf8")).toContain("- Cohort advice");
    expect(readCursorsState(paths).ownerGuidance!.pending.map((entry) => entry.text)).toEqual(["Next cohort only"]);
    expect(readJournal(paths).filter((entry) => entry.type === "owner-guidance-bound")).toHaveLength(1);
    expect(readJournal(paths).filter((entry) => entry.type === "owner-guidance-queued")).toHaveLength(2);
    mutateCursorsState(paths, (current) => cursorsStateSchema.parse({ ...current,
      accepted: current.activeRoster.map((agent) => ({ stepId: "R1.join", agent, round: null,
        submissionSha: "c".repeat(40), path: `.signals/issue-1/participation-ready-${agent}.json`, acceptedAt: current.updatedAt })),
      agents: Object.fromEntries(current.activeRoster.map((agent) => [agent,
        { ...current.agents[agent], status: "waiting-peer", actionId: null, submissionSha: null, outstanding: [] }]))
    }));
    await restarted.runTick();
    expect(readCursorsState(paths).issueCursor.stepId).toBe("R2.plan");
    for (const agent of ["claude", "codex"]) {
      const text = readFileSync(agentRuntimePaths(paths, agent).action, "utf8");
      expect(text).toContain("- Next cohort only");
      expect(text).not.toContain("- Cohort advice");
    }
    expect(readCursorsState(paths).ownerGuidance!.pending).toEqual([]);
  });

  it("does not tick after an abort during slow initialization", async () => {
    const { paths } = fixture();
    const controller = new AbortController();
    const mirror = new BareMirror(paths.mirror, "/origin.git", async () => ({ exitCode: 0, stdout: Buffer.alloc(0), stderr: "" }));
    const loop = new CoordinatorRunLoop(paths, { mirror, tmux: null, log: () => undefined });
    loop.initializeEffects = async () => { controller.abort(); };
    const tick = vi.spyOn(loop, "runTick");
    await loop.run(controller.signal);
    expect(tick).not.toHaveBeenCalled();
  });

  it.each([false, true])("cancels poll waiting immediately with injected sleep=%s and never starts another tick", async (injected) => {
    vi.useFakeTimers();
    try {
      const { paths } = fixture();
      mutateCursorsState(paths, (current) => setPaused(current, true));
      const controller = new AbortController();
      const loop = new CoordinatorRunLoop(paths, { tmux: null, log: () => undefined,
        ...(injected ? { sleep: () => new Promise<void>(() => {}) } : {}) });
      const tick = vi.spyOn(loop, "runTick");
      const running = loop.run(controller.signal);
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(injected ? 0 : 1);
      controller.abort();
      await running;
      expect(vi.getTimerCount()).toBe(0);
      expect(tick).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it.each(["manual", "hold"])("waits through a %s pause and continues in the same runner after release", async (kind) => {
    const f = safetyFixture("claude");
    await f.tick();
    mutateCursorsState(f.paths, (current) => kind === "manual" ? setPaused(current, true, f.now()) :
      cursorsStateSchema.parse({ ...current, paused: true, holds: [{
        id: "20000000-0000-4000-8000-000000000001", agent: "claude", actionId: current.agents.claude!.actionId,
        sessionId: null, reason: "unobservable", evidenceId: "legacy", observedAt: f.now(), resetsAt: null,
        confidence: "unknown", retryOwner: "owner"
      }] }));
    const journal = readFileSync(f.paths.journal, "utf8");
    let initializations = 0;
    let sleeps = 0;
    const mirror = new BareMirror(f.paths.mirror, "/origin.git", async (args) => {
      if (args[0] === "init") initializations++;
      return { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" };
    });
    await f.makeLoop({ tmux: null, mirror, sleep: async (ms) => {
      expect(ms).toBe(readStartState(f.paths).pollIntervalMs);
      sleeps++;
      if (sleeps <= 2) {
        expect(initializations).toBe(0);
        expect(f.ui.sends).toBe(1);
        expect(readFileSync(f.paths.journal, "utf8")).toBe(journal);
      }
      if (sleeps === 2) mutateCursorsState(f.paths, (current) => kind === "manual"
        ? setPaused(current, false, f.now()) : releaseHold(current, current.holds[0]!.id, false, f.now()));
      if (sleeps === 3) {
        expect(initializations).toBe(1);
        expect(readCursorsState(f.paths).paused).toBe(false);
        mutateCursorsState(f.paths, (current) => cursorsStateSchema.parse({ ...current,
          ...(kind === "manual" ? { completed: true } : { abandoned: true }) }));
      }
      if (sleeps > 3) throw new Error("runner did not stop at terminal state");
    } }).run();
    expect(sleeps).toBe(3);
    expect(initializations).toBe(1);
    expect(f.messages.filter((message) => message.includes("Issue 1: paused"))).toHaveLength(1);
  });

  it("defers workflow effects when an owner resumes between the initialization check and the tick", async () => {
    const { paths } = fixture();
    mutateCursorsState(paths, (current) => setPaused(current, true));
    let initializations = 0;
    let sleeps = 0;
    let ticks = 0;
    const mirror = new BareMirror(paths.mirror, "/origin.git", async (args) => {
      if (args[0] === "init") initializations++;
      return { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" };
    });
    const loop = new CoordinatorRunLoop(paths, { mirror, tmux: null, log: () => undefined, sleep: async () => {
      sleeps++;
      expect(readCursorsState(paths).paused).toBe(false);
      expect(initializations).toBe(sleeps === 1 ? 0 : 1);
      for (const agent of ["claude", "codex"]) {
        expect(existsSync(agentRuntimePaths(paths, agent).action)).toBe(sleeps !== 1);
        if (sleeps === 1) expect(readCursorsState(paths).agents[agent]!.actionId).toBeNull();
        else expect(readCursorsState(paths).agents[agent]!.actionId).not.toBeNull();
      }
      if (sleeps === 2) mutateCursorsState(paths, (current) => cursorsStateSchema.parse({ ...current, abandoned: true }));
      if (sleeps > 2) throw new Error("runner did not stop at terminal state");
    } });
    const runTick = loop.runTick.bind(loop);
    loop.runTick = async (...args) => {
      // Model another process releasing the pause after run() decides not to
      // initialize, but before the real tick reads the latest durable state.
      if (++ticks === 1) mutateCursorsState(paths, (current) => setPaused(current, false));
      return runTick(...args);
    };
    await loop.run();
    expect(sleeps).toBe(2);
    expect(ticks).toBe(2);
  });

  it.each([true, false])("reobserves initialization conflicts with paused=%s without hiding other errors", async (pauseOnConflict) => {
    const { paths } = fixture();
    let initializations = 0;
    let sleeps = 0;
    const mirror = new BareMirror(paths.mirror, "/origin.git", async (args) => {
      if (args[0] === "init" && ++initializations === 1) {
        mutateCursorsState(paths, (current) => setPaused(current, pauseOnConflict));
      }
      return { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" };
    });
    const loop = new CoordinatorRunLoop(paths, { mirror, tmux: null, log: () => undefined, sleep: async () => {
      sleeps++;
      if (sleeps === 1) {
        expect(readCursorsState(paths).paused).toBe(pauseOnConflict);
        for (const agent of ["claude", "codex"]) {
          expect(readCursorsState(paths).agents[agent]!.actionId).toBeNull();
          expect(existsSync(agentRuntimePaths(paths, agent).action)).toBe(false);
        }
        mutateCursorsState(paths, (current) => setPaused(current, false));
      } else {
        expect(initializations).toBe(2);
        expect(readCursorsState(paths).agents.codex!.actionId).not.toBeNull();
        mutateCursorsState(paths, (current) => cursorsStateSchema.parse({ ...current, abandoned: true }));
      }
    } });
    await loop.run();
    expect(sleeps).toBe(2);
    mutateCursorsState(paths, (current) => cursorsStateSchema.parse({ ...current, abandoned: false }));
    const failedMirror = new BareMirror(paths.mirror, "/origin.git", async () => { throw new Error("fatal mirror error"); });
    await expect(new CoordinatorRunLoop(paths, { mirror: failedMirror, tmux: null, log: () => undefined }).run())
      .rejects.toThrow("fatal mirror error");
  });
});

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
  ])("sends %s to the owner as an account hold without further reads", async (_label, result) => {
    const f = quotaFixture([result]);
    await f.tick();
    const held = await f.tick();
    expect(held.holds[0]).toMatchObject({ reason: "vendor-failure", evidence: { failureClass: "auth-account" } });
    for (let i = 0; i < 500; i++) { f.advance(600_000); await f.tick(); }
    expect(f.reads).toHaveLength(1);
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
      await f.tick(); f.advance(1); f.working();
      const actionId = readCursorsState(f.paths).agents[vendor]!.actionId!;
      for (const wait of [300_000, 60_000]) { f.advance(wait); await f.tick(); }
      f.advance(delay - 360_000);
      const sha = "d".repeat(40);
      const start = readStartState(f.paths);
      const mirror = new BareMirror(f.paths.mirror, start.origin, async (args) => {
        if (args[2] === "rev-parse") return { exitCode: 0, stdout: Buffer.from(`${sha}\n`), stderr: "" };
        if (args[2] === "show") return { exitCode: 0, stdout: Buffer.from(JSON.stringify({
          protocolVersion: 1, artifact: "participation-ready", issue: start.issue, issueSessionId: start.issueSessionId,
          agent: vendor, baselineSha: start.baselineSha, automationDigest: start.automationDigest
        })), stderr: "" };
        return { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" };
      });
      writeFileSync(agentRuntimePaths(f.paths, vendor).complete, `${sha}\n`);
      const after = await f.makeLoop({ mirror }).runTick();
      expect(after.paused).toBe(false);
      expect(after.accepted).toContainEqual(expect.objectContaining({ agent: vendor, stepId: "R1.join", submissionSha: sha }));
      expect(readJournal(f.paths)).toContainEqual(expect.objectContaining({ type: "agent-lifecycle", agent: vendor,
        details: expect.objectContaining({ kind: "containment-coverage", hook: "unverified", shim: "unverified" }) }));
      expect(f.messages.join("\n")).toContain(`WARNING: ${vendor} containment hook=unverified shim=unverified`);
      expect(readJournal(f.paths)).toContainEqual(expect.objectContaining({
        type: "verify-result", agent: vendor, actionId, submissionSha: sha, details: { ok: true }
      }));
      expect(readJournal(f.paths).filter((event) => event.type === "nudged" && event.actionId === actionId)).toHaveLength(1);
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

const seedPendingPublication = (paths: ReturnType<typeof fixture>["paths"], finalSha = "f".repeat(40)) => {
  const now = "2026-08-11T17:00:00.000Z";
  writeFileSync(
    paths.issueSnapshot,
    `${JSON.stringify(
      {
        repository: "example/project",
        number: 1,
        title: "Improve coordinator PR text",
        body: "Make the PR useful.",
        url: "https://github.com/example/project/issues/1"
      },
      null,
      2
    )}\n`
  );
  const current = readCursorsState(paths);
  writeCursorsState(
    paths,
    cursorsStateSchema.parse({
      ...current,
      issueCursor: { stepId: "R7.finalize", gateId: "gate-7-finalized", round: null },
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
              productPin: "e".repeat(40)
            }
          ],
          decisionId: `implementation-selection:${"b".repeat(64)}`,
          supersedes: null,
          decidedAt: now,
          winner: "codex",
          implementationPin: "e".repeat(40),
          reviser: "codex"
        },
        consensus: null
      },
      accepted: [
        {
          stepId: "R7.finalize",
          agent: "codex",
          round: null,
          submissionSha: "e".repeat(40),
          productPin: finalSha,
          checkResults: [{ name: "check", argv: ["pnpm", "check"], exitCode: 0 }],
          path: ".signals/issue-1/finalization-ready-codex.json",
          acceptedAt: now
        }
      ],
      publication: {
        status: "pending",
        finalSha,
        branch: "issue-1/codex-final",
        url: null,
        error: null,
        attempts: 0
      },
      updatedAt: now
    })
  );
  return { finalSha, now };
};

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

  it("derives an explicit GitHub PR target from supported origin forms", () => {
    expect(githubRepositoryFromOrigin("https://github.com/example/project.git")).toBe("example/project");
    expect(githubRepositoryFromOrigin("git@github.com:example/project.git")).toBe("example/project");
    expect(githubRepositoryFromOrigin("/tmp/origin.git")).toBeNull();
  });

  const githubOrigin = "https://github.com/example/project.git";
  const selfVotes = (roster: readonly string[]): Record<string, string> =>
    Object.fromEntries(roster.map((agent) => [agent, agent]));
  const reversed = (roster: readonly string[]): string[] => [...roster].reverse();

  it.each([
    { issue: 1, roster: ["claude", "codex"], plan: "codex", implementation: "claude" },
    { issue: 1, roster: ["claude", "codex", "cursor"], plan: "codex", implementation: "claude" },
    { issue: 4, roster: ["claude", "codex"], plan: "codex", implementation: "claude" },
    { issue: 4, roster: ["claude", "codex", "cursor"], plan: "cursor", implementation: "cursor" },
    { issue: 7, roster: ["claude", "codex"], plan: "claude", implementation: "codex" },
    { issue: 7, roster: ["claude", "codex", "cursor"], plan: "claude", implementation: "codex" }
  ])("draws GitHub issue $issue tied leaders independently of order ($roster)", ({ issue, roster, plan, implementation }) => {
    const { paths } = selectionFixture({ issue, origin: githubOrigin, roster });
    const now = "2026-08-11T17:00:00.000Z";
    const permutations = [
      {},
      { rosterOrder: reversed(roster) },
      { submissionOrder: reversed(roster) },
      { ballotOrder: reversed(roster) }
    ];
    for (const permutation of permutations) {
      const planState = seedPlanElection(paths, { roster, choices: selfVotes(roster), ...permutation });
      const planDecision = computePlanSelectionDerived(planState, now);
      expect(planDecision?.tiedAgents).toEqual([...roster].sort());
      expect(planDecision?.selectedAgents).toEqual([plan]);
      expect(deterministicWinner(planState, "R3.plan-ballot", roster)).toBe(plan);
      const implementationState = seedImplementationElection(paths, { roster, choices: selfVotes(roster), ...permutation });
      const implementationDecision = computeImplementationSelectionDerived(implementationState, now);
      expect(implementationDecision?.tiedAgents).toEqual([...roster].sort());
      expect(implementationDecision?.winner).toBe(implementation);
      expect(implementationDecision?.reviser).toBe(implementation);
      expect(implementationDecision?.implementationPin).toBe(gitShaFixture(`pin-${implementation}`));
    }
  });

  it.each(["plan", "implementation"] as const)("selects only a 2-2-1 leader at the %s stage", (stage) => {
    const roster = ["claude", "codex", "cursor", "antigravity", "opencode"];
    const { paths } = selectionFixture({ issue: 4, origin: githubOrigin, roster });
    const now = "2026-08-11T17:00:00.000Z";
    const choices = { claude: "claude", codex: "codex", cursor: "cursor", antigravity: "claude", opencode: "codex" };
    if (stage === "plan") {
      const decision = computePlanSelectionDerived(seedPlanElection(paths, { roster, choices }), now);
      expect(decision?.tiedAgents).toEqual(["claude", "codex"]);
      expect(decision?.selectedAgents).toEqual(["codex"]);
    } else {
      const decision = computeImplementationSelectionDerived(seedImplementationElection(paths, { roster, choices }), now);
      expect(decision?.tiedAgents).toEqual(["claude", "codex"]);
      expect(decision?.winner).toBe("claude");
    }
  });

  it.each(["plan", "implementation"] as const)("keeps a unique 2-1-1 leader at the %s stage", (stage) => {
    const roster = ["claude", "codex", "cursor", "antigravity"];
    const { paths } = selectionFixture({ issue: 4, origin: githubOrigin, roster });
    const now = "2026-08-11T17:00:00.000Z";
    const choices = { claude: "claude", codex: "codex", cursor: "cursor", antigravity: "cursor" };
    if (stage === "plan") {
      const decision = computePlanSelectionDerived(seedPlanElection(paths, { roster, choices }), now);
      expect(decision?.tiedAgents).toEqual([]);
      expect(decision?.selectedAgents).toEqual(["cursor"]);
    } else {
      const decision = computeImplementationSelectionDerived(seedImplementationElection(paths, { roster, choices }), now);
      expect(decision?.tiedAgents).toEqual([]);
      expect(decision?.winner).toBe("cursor");
    }
  });

  it("ignores ineligible choices and refuses incomplete or unpublished selection evidence", () => {
    const roster = ["claude", "codex"];
    const { paths } = selectionFixture({ origin: githubOrigin, roster });
    const now = "2026-08-11T17:00:00.000Z";
    const ignored = seedPlanElection(paths, { roster, choices: { claude: "cursor", codex: "codex" } });
    expect(computePlanSelectionDerived(ignored, now)?.selectedAgents).toEqual(["codex"]);
    expect(computePlanSelectionDerived(ignored, now)?.tiedAgents).toEqual([]);
    expect(computePlanSelectionDerived(seedPlanElection(paths, { roster, choices: { claude: "nobody", codex: "nobody" } }), now)).toBeNull();
    expect(computePlanSelectionDerived(seedPlanElection(paths, { roster, choices: selfVotes(roster), omitBallot: "codex" }), now)).toBeNull();
    expect(computePlanSelectionDerived(seedPlanElection(paths, { roster, choices: selfVotes(roster), unpublished: true }), now)).toBeNull();
    expect(computePlanSelectionDerived(seedPlanElection(paths, { roster, choices: selfVotes(roster), staleDigest: true }), now)).toBeNull();
    expect(computeImplementationSelectionDerived(
      seedImplementationElection(paths, { roster, choices: selfVotes(roster), missingPin: "claude" }),
      now
    )).toBeNull();
  });

  it("binds the winning implementation pin and reviser into the journal, inputs, and machine", () => {
    const roster = ["claude", "codex"];
    const { paths } = selectionFixture({ origin: githubOrigin, roster });
    const start = readStartState(paths);
    const now = "2026-08-11T17:00:00.000Z";
    const state = seedImplementationElection(paths, { roster, choices: selfVotes(roster) });
    const decision = computeImplementationSelectionDerived(state, now);
    expect(decision?.winner).toBe("claude");
    expect(decision?.reviser).toBe("claude");
    expect(decision?.implementationPin).toBe(gitShaFixture("pin-claude"));
    expect(derivedDecisionJournalDetails(decision!)).toMatchObject({
      winner: "claude",
      reviser: "claude",
      implementationPin: gitShaFixture("pin-claude"),
      tiedAgents: ["claude", "codex"]
    });
    state.derived.implementationSelection = decision;
    state.issueCursor = { stepId: "R6.revise", gateId: "gate-6-consensus", round: 1 };
    expect(deriveBoundInputs(start, state, "R6.revise", 1)[0]).toMatchObject({
      kind: "implementation",
      agent: "claude",
      commitSha: gitShaFixture("pin-claude")
    });
    expect(decide({ start, cursors: { ...state, issueCursor: { stepId: "R6.revise", gateId: "gate-6-consensus", round: 1 } } }))
      .toEqual(expect.arrayContaining([expect.objectContaining({ type: "prepare-action", agent: "claude", stepId: "R6.revise" })]));
  });

  it("redraws only colliding minima and still records every original tied ID", () => {
    const roster = ["claude", "codex", "cursor"];
    const { paths } = selectionFixture({ origin: githubOrigin, roster });
    const now = "2026-08-11T17:00:00.000Z";
    const state = seedPlanElection(paths, { roster, choices: selfVotes(roster) });
    const realSha256 = hashModule.sha256;
    const scoring: string[] = [];
    const spy = vi.spyOn(hashModule, "sha256").mockImplementation((input) => {
      if (typeof input === "string" && input.includes(lengthPrefixedFixture("R3.plan-ballot"))) {
        scoring.push(input);
        const roundOne = input.endsWith(lengthPrefixedFixture("1"));
        if (!roundOne && (input.endsWith(lengthPrefixedFixture("claude")) || input.endsWith(lengthPrefixedFixture("cursor")))) {
          return "0".repeat(64);
        }
        if (!roundOne && input.endsWith(lengthPrefixedFixture("codex"))) return "f".repeat(64);
        if (roundOne && input.endsWith(`${lengthPrefixedFixture("cursor")}${lengthPrefixedFixture("1")}`)) return "0".repeat(64);
        if (roundOne && input.endsWith(`${lengthPrefixedFixture("claude")}${lengthPrefixedFixture("1")}`)) return "1".repeat(64);
      }
      return realSha256(input);
    });
    try {
      const decision = computePlanSelectionDerived(state, now);
      expect(decision?.selectedAgents).toEqual(["cursor"]);
      expect(decision?.tiedAgents).toEqual(["claude", "codex", "cursor"]);
      expect(scoring.filter((input) => !input.endsWith(lengthPrefixedFixture("1")))).toHaveLength(3);
      expect(scoring.filter((input) => input.endsWith(lengthPrefixedFixture("1"))).map((input) =>
        input.includes(lengthPrefixedFixture("claude")) ? "claude" : "cursor"
      ).sort()).toEqual(["claude", "cursor"]);
    } finally {
      spy.mockRestore();
    }
  });

  it("hashes the decision policy, roster, and exact accepted plan citations", () => {
    const { paths } = fixture();
    const start = readStartState(paths);
    const roster = ["claude", "codex"];
    const now = "2026-08-11T17:00:00.000Z";
    const state = seedPlanElection(paths, { roster, choices: selfVotes(roster) });
    const decision = computePlanSelectionDerived(state, now);
    expect(decision?.inputs.map((input) => input.kind)).toEqual([
      "plan",
      "plan",
      "plan-ballot",
      "plan-ballot"
    ]);
    expect(decision?.selectedAgents).toEqual(["claude"]);
    expect(decision?.tiedAgents).toEqual(["claude", "codex"]);
    const raw = computeDerivedInputSetHash("plan-selection", state.activeRoster, decision?.inputs ?? []);
    expect(computeDerivedInputSetHash("plan-selection", [...state.activeRoster].reverse(), decision?.inputs ?? [])).not.toBe(raw);
    expect(computeDerivedInputSetHash("implementation-selection", state.activeRoster, decision?.inputs ?? [])).not.toBe(raw);
    expect(decision?.inputSetHash).toBe(v2InputSetHashFixture(start.origin, start.issue, raw));
    expect(decision?.inputSetHash).not.toBe(raw);

    const baselineId = decision!.decisionId;
    const variants = [
      seedPlanElection(paths, { roster, choices: selfVotes(roster), rosterOrder: reversed(roster) }),
      seedPlanElection(paths, { roster, choices: selfVotes(roster), pins: { claude: gitShaFixture("plan-claude-b"), codex: gitShaFixture("plan-codex") } }),
      seedPlanElection(paths, {
        roster,
        choices: selfVotes(roster),
        responses: { claude: { actionId: actionIdFor("claude", 1), rationale: "changed prose", responseSha256: responseDigestFixture("claude-b") } }
      }),
      seedPlanElection(paths, { roster, choices: selfVotes(roster), commitSha: "7".repeat(40) })
    ];
    for (const variant of variants) {
      const next = computePlanSelectionDerived(variant, now);
      expect(next?.tiedAgents).toEqual(["claude", "codex"]);
      expect(next?.selectedAgents).toEqual(["claude"]);
      expect(next?.decisionId).not.toBe(baselineId);
    }
  });

  it("deduplicates a derived journal append left durable before cursor replacement", async () => {
    const { paths } = fixture();
    const now = "2026-08-11T17:00:00.000Z";
    mutateCursorsState(paths, (current) =>
      cursorsStateSchema.parse({
        ...current,
        issueCursor: { stepId: "R3.plan-ballot", gateId: "gate-3-selection", round: null },
        accepted: current.activeRoster.map((agent, index) => ({
          stepId: "R2.plan" as const,
          agent,
          round: null,
          submissionSha: String(index + 1).repeat(40),
          path: `.plans/issue-1/plan-${agent}.md`,
          acceptedAt: now
        })),
        acceptedResponses: current.activeRoster.map((agent) =>
          acceptedResponseFixture({
            stepId: "R3.plan-ballot",
            agent,
            choice: "codex",
            acceptedAt: now
          })
        ),
        ballotBatches: [
          publishedBallotBatchFixture({
            kind: "plan-ballot-batch",
            activeRoster: current.activeRoster,
            createdAt: now,
            commitSha: "9".repeat(40)
          })
        ],
        evidence: { branch: "issue-1/coordinator-evidence", tip: "9".repeat(40) }
      })
    );
    const record = computePlanSelectionDerived(readCursorsState(paths), now);
    expect(record).not.toBeNull();
    appendJournal(paths, { type: "decision-derived", details: derivedDecisionJournalDetails(record!) }, now);

    const after = await new CoordinatorRunLoop(paths, { tmux: null, now: () => now }).runTick();
    expect(after.issueCursor).toMatchObject({ stepId: "R3.plan-revise", round: 1 });
    expect(after.derived.planSelection?.decidedAt).toBe(now);
    expect(readJournal(paths).filter((event) => event.type === "decision-derived")).toHaveLength(1);
  });

  it("replays a journaled v2 plan draw after a crash and keeps a legacy v1 run unchanged", async () => {
    const roster = ["claude", "codex"];
    const now = "2026-08-11T17:00:00.000Z";
    const later = "2026-08-11T18:00:00.000Z";
    const github = selectionFixture({ origin: githubOrigin, roster });
    const githubState = seedPlanElection(github.paths, { roster, choices: selfVotes(roster) });
    writeCursorsState(github.paths, cursorsStateSchema.parse({
      ...githubState,
      issueCursor: { stepId: "R3.plan-ballot", gateId: "gate-3-selection", round: null }
    }));
    const githubRecord = computePlanSelectionDerived(readCursorsState(github.paths), now);
    expect(githubRecord?.selectedAgents).toEqual(["codex"]);
    expect(githubRecord?.algorithm).toBe("plurality-draw-v2");
    appendJournal(github.paths, { type: "decision-derived", details: derivedDecisionJournalDetails(githubRecord!) }, now);
    const replayed = await new CoordinatorRunLoop(github.paths, { tmux: null, now: () => later }).runTick();
    expect(replayed.derived.planSelection).toMatchObject({
      decidedAt: now,
      decisionId: githubRecord!.decisionId,
      algorithm: "plurality-draw-v2",
      tiedAgents: ["claude", "codex"],
      selectedAgents: ["codex"]
    });
    expect(readJournal(github.paths).filter((event) => event.type === "decision-derived")).toHaveLength(1);

    const legacy = selectionFixture({ origin: githubOrigin, roster });
    const legacyState = seedPlanElection(legacy.paths, { roster, choices: selfVotes(roster) });
    const stripped = { ...legacyState, issueCursor: { stepId: "R3.plan-ballot" as const, gateId: "gate-3-selection", round: null } };
    delete stripped.selectionPolicy;
    writeCursorsState(legacy.paths, cursorsStateSchema.parse(stripped));
    const legacyRecord = computePlanSelectionDerived(readCursorsState(legacy.paths), now);
    const raw = computeDerivedInputSetHash("plan-selection", roster, legacyRecord?.inputs ?? []);
    expect(legacyRecord).toMatchObject({
      algorithm: "plurality-active-roster-v1",
      selectedAgents: ["claude"],
      inputSetHash: raw
    });
    expect(legacyRecord?.tiedAgents).toBeUndefined();
    appendJournal(legacy.paths, { type: "decision-derived", details: derivedDecisionJournalDetails(legacyRecord!) }, now);
    const legacyAfter = await new CoordinatorRunLoop(legacy.paths, { tmux: null, now: () => later }).runTick();
    expect(legacyAfter.selectionPolicy).toBeUndefined();
    expect(legacyAfter.derived.planSelection).toMatchObject({
      decidedAt: now,
      algorithm: "plurality-active-roster-v1",
      selectedAgents: ["claude"],
      inputSetHash: raw
    });
    expect(legacyAfter.derived.planSelection?.tiedAgents).toBeUndefined();
    expect(readJournal(legacy.paths).filter((event) => event.type === "decision-derived")[0]?.details).not.toHaveProperty("tiedAgents");

    const implementation = seedImplementationElection(legacy.paths, { roster, choices: selfVotes(roster) });
    const withoutPolicy = { ...implementation };
    delete withoutPolicy.selectionPolicy;
    const implementationRecord = computeImplementationSelectionDerived(cursorsStateSchema.parse(withoutPolicy), now);
    expect(implementationRecord).toMatchObject({
      algorithm: "plurality-active-roster-v1",
      winner: "claude",
      inputSetHash: computeDerivedInputSetHash("implementation-selection", roster, implementationRecord?.inputs ?? [])
    });
    expect(implementationRecord?.tiedAgents).toBeUndefined();
  });

  it.each(["codex", "cursor"] as const)("reopens a three-way plan tie after dropping %s", async (dropped) => {
    const roster = ["cursor", "claude", "codex"];
    const { paths } = selectionFixture({ origin: githubOrigin, roster });
    const now = "2026-08-11T17:00:00.000Z";
    const later = "2026-08-11T18:00:00.000Z";
    const elected = seedPlanElection(paths, { roster, choices: selfVotes(roster) });
    const first = computePlanSelectionDerived(elected, now);
    expect(first?.selectedAgents).toEqual(["codex"]);
    writeCursorsState(paths, cursorsStateSchema.parse({
      ...elected,
      issueCursor: { stepId: "R3.plan-revise", gateId: "gate-3-selection", round: 1 },
      derived: { ...elected.derived, planSelection: first }
    }));
    appendJournal(paths, { type: "decision-derived", details: derivedDecisionJournalDetails(first!) }, now);
    const afterDrop = dropOwnerAgent(paths, dropped, later);
    expect(afterDrop.issueCursor.stepId).toBe("R3.plan-ballot");
    expect(afterDrop.derived.planSelection).toBeNull();
    expect(afterDrop.selectionPolicy).toEqual(elected.selectionPolicy);
    expect(computePlanSelectionDerived(afterDrop, later)).toBeNull();
    const survivors = afterDrop.activeRoster;
    const reduced = seedPlanElection(paths, { roster: survivors, choices: selfVotes(survivors) });
    writeCursorsState(paths, cursorsStateSchema.parse({
      ...afterDrop,
      accepted: reduced.accepted,
      acceptedResponses: reduced.acceptedResponses,
      ballotBatches: [...afterDrop.ballotBatches, ...reduced.ballotBatches]
    }));
    const reopened = await new CoordinatorRunLoop(paths, { tmux: null, now: () => later }).runTick();
    expect(reopened.derived.planSelection?.tiedAgents).toEqual([...survivors].sort());
    expect(reopened.derived.planSelection?.selectedAgents).toEqual([dropped === "codex" ? "claude" : "codex"]);
    expect(reopened.derived.planSelection?.supersedes).toBe(first!.decisionId);
    expect(reopened.selectionPolicy).toEqual(afterDrop.selectionPolicy);
    const events = readJournal(paths).filter((event) => event.type === "decision-derived");
    expect(events).toHaveLength(2);
    expect(events[0]?.details.decisionId).toBe(first!.decisionId);
    expect(afterDrop.ballotBatches.some((batch) => batch.commitSha === elected.ballotBatches[0]?.commitSha)).toBe(true);
  });

  it.each(["rejected", "published", "advanced"])("binds only a published approved revision after dropping to its author (%s)", async (stage) => {
    const approved = stage !== "rejected";
    const { paths } = fixture();
    const start = readStartState(paths);
    const current = readCursorsState(paths);
    const { activeRoster, updatedAt: now } = current;
    const plan = { agent: "codex", path: ".plans/issue-1/plan.md", acceptedAt: now };
    const original = { ...plan, stepId: "R2.plan" as const, round: null, submissionSha: "1".repeat(40), approvedPaths: ["old.ts"] };
    const draft = { ...plan, stepId: "R3.plan-revise" as const, round: 1, submissionSha: "2".repeat(40), approvedPaths: ["draft.ts"] };
    const final = { ...draft, round: 2, submissionSha: "3".repeat(40), approvedPaths: ["new.ts"] };
    const state = cursorsStateSchema.parse({
      ...current,
      issueCursor: { stepId: "R3.plan-verify", gateId: "gate-3-selection", round: 2 },
      accepted: [original, { ...original, agent: "claude" }, draft, final],
      acceptedResponses: activeRoster.flatMap((agent) => [
        acceptedResponseFixture({ stepId: "R3.plan-ballot", agent, choice: "codex" }),
        acceptedResponseFixture({ stepId: "R3.plan-verify", agent, round: 1, disposition: "revise" }),
        acceptedResponseFixture({ stepId: "R3.plan-verify", agent, round: 2,
          disposition: approved || agent === "codex" ? "approve" : "revise" })
      ]),
      ballotBatches: [publishedBallotBatchFixture({ kind: "plan-ballot-batch", activeRoster }),
        ...[1, 2].map((round) => publishedBallotBatchFixture({ kind: "plan-verify-ballot-batch", activeRoster, round }))]
    });
    state.derived.planSelection = computePlanSelectionDerived(state, now);
    expect(state.derived.planSelection?.selectedAgents).toEqual(["codex"]);
    writeCursorsState(paths, state);
    const bound = (step: "R4.implement" | "R6.revise") =>
      buildOrder(paths, start, state, "codex", step, step === "R6.revise" ? 1 : null, actionIdFor("codex"));
    if (approved) {
      expect(bound("R4.implement").approvedPaths).toEqual(["new.ts"]);
      expect(bound("R6.revise").scopeHash).toBe(bound("R4.implement").scopeHash);
      const legacy = { ...state, accepted: [original] };
      const prior = buildOrder(paths, start, legacy, "codex", "R4.implement", null, actionIdFor("codex"));
      expect(prior.scopeHash).not.toBe(bound("R4.implement").scopeHash);
      expect(prior.inputs[0]?.commitSha).toBe(original.submissionSha);
      for (const step of ["R4.implement", "R6.revise"] as const) {
        expect(await resolveApprovedPaths({ readBlob: async (sha) => {
          expect(sha).toBe(final.submissionSha);
          return "`new.ts`";
        } }, state, step)).toEqual(["new.ts"]);
      }
      expect(deriveBoundInputs(start, { ...state, ballotBatches: [] }, "R4.implement", null)).toEqual([]);
    } else {
      expect(bound("R4.implement").inputs).toEqual([]);
    }
    if (stage === "advanced") {
      // Replay before the cursor write, then approve the same plan in a fresh batch.
      const loop = new CoordinatorRunLoop(paths, { tmux: null, log: () => undefined });
      const batch = state.ballotBatches.find((item) => item.round === 2)!;
      for (const pin of ["4", "5"]) {
        batch.commitSha = pin.repeat(40);
        batch.batchId = randomUUID();
        for (const entry of batch.responses) {
          entry.actionId = randomUUID();
          const vote = state.acceptedResponses.find((item) => item.round === 2 && item.agent === entry.agent)!;
          vote.actionId = entry.actionId;
        }
        for (let attempt = 0; attempt < 2; attempt++) {
          writeCursorsState(paths, state);
          await loop["applyDecisions"](start, state, decide({ start, cursors: state }));
        }
      }
      const approvals = readJournal(paths).filter((event) => event.type === "gate-advanced" &&
        event.details.approvedPlanSha === final.submissionSha);
      expect(approvals).toHaveLength(2);
    }
    const dropped = dropOwnerAgent(paths, "claude");
    expect(dropped.issueCursor.stepId).toBe("R4.implement");
    expect(deriveBoundInputs(start, dropped, "R4.implement", null)).toEqual([{
      kind: "selected-plan", agent: "codex", path: plan.path, commitSha: approved ? final.submissionSha : original.submissionSha
    }]);
  });

  it.each(["retry", "revise"] as const)("routes owner %s back into plan verification", (answer) => {
    const { paths } = fixture();
    const round = answer === "retry" ? 3 : 2;
    const questionId = actionIdFor("codex");
    mutateCursorsState(paths, (current) => ({ ...current,
      issueCursor: { stepId: "R3.plan-verify", gateId: "gate-3-selection", round },
      acceptedResponses: [1, round].map((r) => acceptedResponseFixture({
        stepId: "R3.plan-verify", round: r, agent: "codex", disposition: "escalate"
      })),
      ownerQuestion: { id: questionId, kind: "plan-ballot-escalation", round,
        allowedAnswers: round === 3 ? ["retry", "abandon"] : ["retry", "revise", "abandon"], createdAt: current.updatedAt }
    }));
    applyOwnerAnswer(paths, questionId, answer);
    const after = readCursorsState(paths);
    expect(after.issueCursor).toEqual({ gateId: "gate-3-selection", round: 3,
      stepId: answer === "retry" ? "R3.plan-verify" : "R3.plan-revise" });
    expect(after.acceptedResponses.map((vote) => vote.round)).toEqual(answer === "retry" ? [1] : [1, 2]);
  });

  it("re-extracts brace-expanded plan paths when binding implement actions", async () => {
    const { paths } = fixture();
    const plan = `# Plan
## Exact File Map
- \`scripts/setup_{claude,codex}.sh\`
- \`src/product.ts\`
`;
    const now = "2026-08-11T17:00:00.000Z";
    mutateCursorsState(paths, (current) =>
      cursorsStateSchema.parse({
        ...current,
        issueCursor: { stepId: "R4.implement", gateId: "gate-4-implementations", round: null },
        derived: {
          ...current.derived,
          planSelection: {
            kind: "plan-selection",
            algorithm: "plurality-active-roster-v1",
            inputSetHash: "e".repeat(64),
            activeRoster: current.activeRoster,
            inputs: [
              {
                kind: "plan",
                agent: "codex",
                submissionSha: "b".repeat(40),
                path: ".plans/issue-1/plan.md"
              }
            ],
            decisionId: `plan-selection:${"e".repeat(64)}`,
            supersedes: null,
            decidedAt: now,
            selectedAgents: ["codex"]
          }
        },
        accepted: [
          {
            stepId: "R2.plan",
            agent: "codex",
            round: null,
            submissionSha: "c".repeat(40),
            path: ".plans/issue-1/plan.md",
            approvedPaths: ["src/product.ts"],
            acceptedAt: now
          }
        ]
      })
    );
    const cursors = readCursorsState(paths);
    const approved = await resolveApprovedPaths({ readBlob: async () => plan }, cursors, "R4.implement");
    expect(approved).toEqual(["scripts/setup_claude.sh", "scripts/setup_codex.sh", "src/product.ts"]);
    const order = buildOrder(paths, readStartState(paths), cursors, "codex", "R4.implement", null, undefined, [], approved);
    expect(order.approvedPaths).toEqual(approved);
    const amended = cursorsStateSchema.parse({ ...cursors, amendmentSequence: 1, amendments: [{
      sequence: 1, request: { agent: "codex", commitSha: "d".repeat(40), path: ".signals/issue-1/implementation-ready-codex.json" },
      proposal: { protocolVersion: 1, artifact: "plan-amendment-request", issue: 1, issueSessionId: readStartState(paths).issueSessionId,
        agent: "codex", actionId: actionIdFor("codex"), inputSetHash: responseDigestFixture("input"), scopeHash: order.scopeHash,
        explanation: "Necessary regression", additionalPaths: [{ path: "test/product.test.ts", reason: "Regression" }] },
      plans: [{ agent: "codex", commitSha: "c".repeat(40), path: ".plans/issue-1/plan.md" }],
      activeRoster: cursors.activeRoster, resume: { stepId: "R4.implement", round: null }, requestedAt: now,
      outcome: "approved", evidenceSha: "e".repeat(40),
      ballots: [{ agent: "codex", commitSha: "e".repeat(40), path: ".plans/issue-1/amendment-ballot-codex-1.json" }],
      rationale: "", decidedAt: now
    }] });
    const effective = await resolveApprovedPaths({ readBlob: async () => plan }, amended, "R4.implement");
    expect(effective).toEqual([...approved, "test/product.test.ts"]);
    const amendedOrder = buildOrder(paths, readStartState(paths), amended, "codex", "R4.implement", null, undefined, [], effective);
    expect(amendedOrder.scopeHash).not.toBe(order.scopeHash);
    expect(amendedOrder.scopeRequired).toBe(true);
    expect(amendedOrder.exactApprovedPaths).toEqual(["test/product.test.ts"]);
    expect(amendedOrder.scopeInputs).toHaveLength(2);
    // Even a replacement plan with identical text is a different authority.
    const replaced = cursorsStateSchema.parse({ ...amended, accepted: amended.accepted.map((entry) => ({ ...entry, submissionSha: "f".repeat(40) })) });
    expect(await resolveApprovedPaths({ readBlob: async () => plan }, replaced, "R4.implement")).toEqual(approved);
    expect(buildOrder(paths, readStartState(paths), replaced, "codex", "R4.implement", null).scopeInputs).toEqual([]);
  });

  it.each([true, false])("binds only a matching accepted amendment request (matches=%s) and records ready", async (matches) => {
    const { paths } = fixture();
    const start = readStartState(paths);
    const base = readCursorsState(paths);
    const id = actionIdFor("codex");
    const sha = "d".repeat(40);
    const planSha = "c".repeat(40);
    const seeded = cursorsStateSchema.parse({ ...base, activeRoster: ["codex"],
      issueCursor: { stepId: "R4.implement", gateId: "gate-4-implementations", round: null },
      agents: { ...base.agents, codex: { ...base.agents.codex, actionId: id, status: "ordered", stepId: "R4.implement",
        evidenceId: "implementation-pinned", submissionMode: "git" } },
      accepted: [{ stepId: "R2.plan", agent: "codex", round: null, submissionSha: planSha,
        path: ".plans/issue-1/plan.md", approvedPaths: ["src/product.ts"], acceptedAt: start.createdAt }]
    });
    writeCursorsState(paths, seeded);
    const order = buildOrder(paths, start, seeded, "codex", "R4.implement", null, id);
    const request = { protocolVersion: 1, issue: 1, issueSessionId: start.issueSessionId, agent: "codex",
      artifact: "plan-amendment-request", actionId: matches ? id : actionIdFor("codex", 1), inputSetHash: computeInputSetHash(order.inputs), scopeHash: order.scopeHash,
      explanation: "Regression coverage omitted", additionalPaths: [{ path: "test/product.test.ts", reason: "Regression" }] };
    const runtime = agentRuntimePaths(paths, "codex");
    writeAction(paths.coordRoot, runtime.action, order);
    writeFileSync(runtime.complete, sha);
    writeFileSync(runtime.ready, `ready ${id}`);
    const mirror = new BareMirror(paths.mirror, start.origin, async (args) => {
      if (args[2] === "rev-parse") return { exitCode: 0, stdout: Buffer.from(`${sha}\n`), stderr: "" };
      if (args[2] === "show") return { exitCode: 0, stdout: Buffer.from(args.at(-1)?.includes(".plans/")
        ? "## Exact File Map\n`src/product.ts`\n" : JSON.stringify(request)), stderr: "" };
      return { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" };
    });
    const at = (seconds: number) => new Date(Date.parse(start.createdAt) + seconds * 1000).toISOString();
    appendJournal(paths, { type: "gate-advanced", details: { from: "R3.plan-ballot", to: "R4.implement", round: null } }, at(10));
    const messages: string[] = [];
    let now = at(30);
    const loop = new CoordinatorRunLoop(paths, { tmux: null, mirror, now: () => now,
      log: (message) => messages.push(message) });
    const after = await loop.runTick();
    if (!matches) {
      expect(after.pendingAmendment).toBeNull();
      expect(after.agents.codex.lastAcceptedActionId).toBeNull();
      expect(after.agents.codex.outstanding).toContain("amendment request actionId does not match the current action");
      expect(existsSync(runtime.ready)).toBe(false);
      expect(readAgentLifecycle(paths).agents.codex.ready?.actionId).toBe(id);
      return;
    }
    expect(after.pendingAmendment?.proposal.actionId).toBe(id);
    expect(after.agents.codex.lastAcceptedActionId).toBe(id);
    expect(after.agents.claude.lastAcceptedActionId).toBeNull();
    expect(existsSync(runtime.ready)).toBe(false);
    expect(readAgentLifecycle(paths).agents.codex.ready?.actionId).toBe(id);
    expect(messages).toContain(`Issue 1: R4.implement → R4.amend-ballot (round 1); R4.implement took 20.000s; started at ${at(30)}`);
    const voted = mutateCursorsState(paths, (current) => ({ ...current,
      acceptedResponses: [acceptedResponseFixture({ stepId: "R4.amend-ballot", agent: "codex", round: 1, disposition: "approve",
        path: ".plans/issue-1/amendment-ballot-codex-1.json" })],
      ballotBatches: [publishedBallotBatchFixture({ kind: "amendment-ballot-batch", activeRoster: ["codex"], round: 1 })]
    })).state;
    now = at(40);
    const resumed = await loop["applyDecisions"](start, voted, [{ type: "resolve-amendment", approved: true }]);
    now = at(45);
    await loop["applyDecisions"](start, resumed, [{ type: "advance-step", from: "R4.implement", to: "R5.compare", round: null }]);
    expect(messages.slice(-2)).toEqual([
      `Issue 1: R4.amend-ballot (round 1) → R4.implement; R4.amend-ballot (round 1) took 10.000s; started at ${at(40)}`,
      `Issue 1: R4.implement → R5.compare; R4.implement took 5.000s; started at ${at(45)}`
    ]);
  });

  it("recovers durable amendment retirements before preparing votes and refuses delayed old markers", async () => {
    const { paths } = fixture();
    const base = readCursorsState(paths);
    const start = readStartState(paths);
    const actionId = actionIdFor("codex");
    const now = start.createdAt;
    const pending = {
      sequence: 1, request: { agent: "codex", commitSha: "d".repeat(40), path: ".signals/issue-1/implementation-ready-codex.json" },
      proposal: { protocolVersion: 1, artifact: "plan-amendment-request", issue: 1, issueSessionId: start.issueSessionId,
        agent: "codex", actionId, inputSetHash: "e".repeat(64), scopeHash: "f".repeat(64),
        explanation: "Necessary regression", additionalPaths: [{ path: "test/product.test.ts", reason: "Regression" }] },
      plans: [{ agent: "codex", commitSha: "c".repeat(40), path: ".plans/issue-1/plan.md" }],
      activeRoster: base.activeRoster, resume: { stepId: "R4.implement", round: null }, requestedAt: now
    };
    writeCursorsState(paths, cursorsStateSchema.parse({ ...base, paused: true, manualPaused: true,
      issueCursor: { stepId: "R4.amend-ballot", gateId: "gate-4-implementations", round: 1 },
      amendmentSequence: 1, pendingAmendment: pending, amendmentRetirements: [{ agent: "codex", actionId }]
    }));
    const runtime = agentRuntimePaths(paths, "codex");
    writeFileSync(runtime.action, "old action");
    writeFileSync(runtime.complete, "d".repeat(40));
    const responsePath = agentResponsePath(paths, "codex", actionId);
    writeAgentResponse(responsePath, paths.issueRoot, { actionId, disposition: "approve", rationale: "old vote" });
    const mirror = new BareMirror(paths.mirror, "/origin.git");
    mirror.readBlob = async () => "bound document";
    let loop = new CoordinatorRunLoop(paths, { tmux: null, mirror });
    await loop.runTick();
    expect(existsSync(runtime.complete)).toBe(true); // pause blocks even retirement effects
    mutateCursorsState(paths, (current) => setPaused(current, false));
    loop = new CoordinatorRunLoop(paths, { tmux: null, mirror });
    await loop.runTick();
    const fresh = readAction(runtime.action);
    expect(fresh.actionId).not.toBe(actionId);
    expect(fresh.submissionMode).toBe("response");
    expect(existsSync(runtime.complete)).toBe(false);
    expect(existsSync(responsePath)).toBe(false);
    expect(readCursorsState(paths).amendmentRetirements).toEqual([]);
    writeFileSync(runtime.complete, `response ${actionId}`);
    await loop.runTick();
    expect(readCursorsState(paths).acceptedResponses).toEqual([]);
    expect(readAction(runtime.action).actionId).toBe(fresh.actionId);
    expect(readAction(runtime.action).body).toContain("does not match ordered action");
    expect(readCursorsState(paths).amendments).toEqual([]);
  });

  it("refreshes in-flight approved paths and sends the refreshed action to a fresh session", async () => {
    const { paths } = fixture();
    const plan = `# Plan
## Exact File Map
- \`scripts/setup_{claude,codex}.sh\`
- \`src/product.ts\`
`;
    const now = "2026-08-11T17:00:00.000Z";
    const actionId = "10000000-0000-4000-8000-000000000001";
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
    mutateCursorsState(paths, (current) =>
      cursorsStateSchema.parse({
        ...current,
        issueCursor: { stepId: "R4.implement", gateId: "gate-4-implementations", round: null },
        derived: {
          ...current.derived,
          planSelection: {
            kind: "plan-selection",
            algorithm: "plurality-active-roster-v1",
            inputSetHash: "e".repeat(64),
            activeRoster: current.activeRoster,
            inputs: [
              {
                kind: "plan",
                agent: "codex",
                submissionSha: "b".repeat(40),
                path: ".plans/issue-1/plan.md"
              }
            ],
            decisionId: `plan-selection:${"e".repeat(64)}`,
            supersedes: null,
            decidedAt: now,
            selectedAgents: ["codex"]
          }
        },
        agents: {
          ...current.agents,
          claude: {
            ...current.agents.claude!,
            stepId: "R4.implement",
            evidenceId: "implementation-pinned",
            actionId: null,
            status: "waiting-peer",
            attempt: 1,
            submissionSha: null,
            outstanding: [],
            updatedAt: now
          },
          codex: {
            ...current.agents.codex!,
            stepId: "R4.implement",
            evidenceId: "implementation-pinned",
            actionId,
            status: "ordered",
            attempt: 1,
            submissionSha: null,
            outstanding: ["implementation changes paths outside the approved file map: scripts/setup_codex.sh"],
            updatedAt: now
          }
        },
        accepted: [
          {
            stepId: "R2.plan",
            agent: "codex",
            round: null,
            submissionSha: "c".repeat(40),
            path: ".plans/issue-1/plan.md",
            approvedPaths: ["src/product.ts"],
            acceptedAt: now
          }
        ]
      })
    );
    const stale = buildOrder(
      paths,
      readStartState(paths),
      readCursorsState(paths),
      "codex",
      "R4.implement",
      null,
      actionId,
      ["implementation changes paths outside the approved file map: scripts/setup_codex.sh"],
      ["src/product.ts"]
    );
    writeAction(paths.coordRoot, agentRuntimePaths(paths, "codex").action, stale);
    expect(readAction(agentRuntimePaths(paths, "codex").action).body).toMatch(
      /"approvedPaths": \[\s*"src\/product\.ts"\s*\]/
    );
    observeAgentLifecycle(paths, "codex", {
      kind: "session-start",
      eventName: "SessionStart",
      sessionId: "session-1"
    });

    const mirror = {
      path: paths.mirror,
      async initialize() {},
      async fetchBranch() {
        return { ok: false as const, details: "unused" };
      },
      async readBlob() {
        return plan;
      },
      async changedPaths() {
        return [];
      },
      async materializeWorktree() {},
      async removeWorktree() {},
      async publishBranch() {}
    };
    let literalNudges = 0;
    const tmux = new TmuxController(async (args) => {
      if (args[0] === "display-message") return { exitCode: 0, stdout: "0\tcodex\t0\n", stderr: "" };
      if (args[0] === "capture-pane") return { exitCode: 0, stdout: "› \n? for shortcuts\n", stderr: "" };
      if (args[0] === "send-keys" && args.includes("-l")) literalNudges += 1;
      return { exitCode: 0, stdout: "", stderr: "" };
    });
    const loop = new CoordinatorRunLoop(paths, { tmux, mirror: mirror as never });
    await loop.runTick();
    const body = readAction(agentRuntimePaths(paths, "codex").action).body;
    expect(body).toContain("scripts/setup_claude.sh");
    expect(body).toContain("scripts/setup_codex.sh");
    expect(literalNudges).toBeGreaterThan(0);
  });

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

  it("reopens missing Terminal windows without disturbing same-branch agent WIP", async () => {
    const { paths } = fixture();
    const clone = join(paths.coordRoot, "..", "clone-claude");
    mkdirSync(clone);
    git(clone, "init", "-q", "--initial-branch=issue-1/claude");
    git(clone, "config", "user.name", "Fixture");
    git(clone, "config", "user.email", "fixture@example.com");
    writeFileSync(join(clone, "AGENTS.md"), "# product\n");
    git(clone, "add", "AGENTS.md");
    git(clone, "commit", "-qm", "initial");
    const tip = git(clone, "rev-parse", "HEAD");
    writeFileSync(join(clone, "AGENTS.md"), "# local work\n");
    writeFileSync(join(clone, "plan.md"), "unfinished plan\n");
    const start = readStartState(paths);
    writeFileSync(paths.start, JSON.stringify({ ...start,
      agents: start.agents.map((agent) => agent.id === "claude" ? { ...agent, root: clone } : agent) }));
    const launched: string[] = [];
    const messages: string[] = [];
    const views = ownerViews();
    const tmux = new TmuxController(
      async (args) => {
        if (args[0] === "display-message") return { exitCode: 0, stdout: "0\tclaude\t0\n", stderr: "" };
        return { exitCode: 0, stdout: views.reply(args), stderr: "" };
      },
      null,
      async (launch) => {
        launched.push(launch.agentId);
        return views.open(launch);
      },
      null,
      async () => undefined,
      null,
      () => []
    );
    await new CoordinatorRunLoop(paths, { tmux, log: (message) => messages.push(message) }).initializeEffects();
    expect(launched).toEqual(["claude", "codex"]);
    expect(messages.join("\n")).toContain("Opened 2 Terminal window(s)");
    expect(readFileSync(join(clone, "plan.md"), "utf8")).toBe("unfinished plan\n");
    expect(git(clone, "rev-parse", "HEAD")).toBe(tip);
    expect(git(clone, "ls-files", "-v", "--", "AGENTS.md")).toMatch(/^H /);
    expect(readFileSync(join(clone, "AGENTS.md"), "utf8")).toBe("# local work\n");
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
    f.ui.text = "❯ ready"; // The action UUID has scrolled out of the captured viewport.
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
      expect(progress.join("\n")).toContain("codex has no outstanding action; nothing sent.");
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
    const loop = new CoordinatorRunLoop(paths, { tmux: null, log: (message) => progress.push(message) });
    loop.reminders().find((item) => item.label === "claude")!.request();
    const after = await loop.runTick();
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

  it.each([false, true])("publishes durable R7 outbox after restart (revision limit: %s)", async (capped) => {
    const { paths } = fixture({ prPolicy: "coord-open-unmerged", origin: "https://github.com/example/project.git" });
    const now = "2026-08-11T17:00:00.000Z";
    const finalSha = "f".repeat(40);
    writeFileSync(
      paths.issueSnapshot,
      `${JSON.stringify(
        {
          repository: "example/project",
          number: 1,
          title: "Improve coordinator PR text",
          body: "Make the PR useful.",
          url: "https://github.com/example/project/issues/1"
        },
        null,
        2
      )}\n`
    );
    const current = readCursorsState(paths);
    writeCursorsState(
      paths,
      cursorsStateSchema.parse({
        ...current,
        issueCursor: { stepId: "R7.finalize", gateId: "gate-7-finalized", round: null },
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
                productPin: "e".repeat(40)
              }
            ],
            decisionId: `implementation-selection:${"b".repeat(64)}`,
            supersedes: null,
            decidedAt: now,
            winner: "codex",
            implementationPin: "e".repeat(40),
            reviser: "codex"
          },
          consensus: capped ? {
            kind: "consensus", algorithm: "revision-limit-active-roster-v1", objectors: ["claude"], round: 3,
            activeRoster: current.activeRoster, inputSetHash: "c".repeat(64), decisionId: `consensus:${"c".repeat(64)}:r3`,
            inputs: [{ kind: "revision", agent: "codex", submissionSha: "d".repeat(40), productPin: "e".repeat(40), path: ".signals/issue-1/revision.json" }],
            consensusPin: "e".repeat(40), decidedAt: now, supersedes: null
          } : null
        },
        accepted: [
          ...(capped ? [{ stepId: "R6.follow-up", agent: "claude", round: 3, submissionSha: "a".repeat(40),
            path: ".signals/issue-1/follow-up-ready-claude-round-3.json", acceptedAt: now,
            followUp: { number: 2, url: "https://github.com/example/project/issues/2", revisionCommitSha: "e".repeat(40) } }] : []),
          {
            stepId: "R7.finalize",
            agent: "codex",
            round: null,
            submissionSha: "e".repeat(40),
            productPin: finalSha,
            checkResults: [{ name: "check", argv: ["pnpm", "check"], exitCode: 0 }],
            path: ".signals/issue-1/finalization-ready-codex.json",
            acceptedAt: now
          }
        ],
        publication: {
          status: "pending",
          finalSha,
          branch: "issue-1/codex-final",
          url: null,
          error: null,
          attempts: 0
        },
        updatedAt: now
      })
    );
    const progress: string[] = [];
    let pushes = 0;
    const mirror = new BareMirror(paths.mirror, "https://github.com/example/project.git", async (args) => {
      if (args[2] === "push") {
        expect(progress.at(-1)).toContain("[WAIT] Pushing final branch");
        pushes += 1;
      }
      return { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" };
    });
    let opens = 0;
    const failing = new CoordinatorRunLoop(paths, {
      tmux: null,
      mirror,
      log: (message) => progress.push(message),
      pullRequestOpener: async () => {
        expect(progress.at(-1)).toBe("[WAIT] Opening the pull request...");
        opens += 1;
        expect(readCursorsState(paths).accepted.some((submission) => submission.stepId === "R7.finalize")).toBe(true);
        throw new Error("GitHub unavailable");
      }
    });
    const failed = await failing.runTick();
    expect(failed.publication).toMatchObject({ status: "failed", error: "GitHub unavailable", attempts: 1 });
    expect(failed.accepted.some((submission) => submission.stepId === "R7.finalize")).toBe(true);

    const recovered = await new CoordinatorRunLoop(paths, {
      tmux: null,
      mirror,
      log: (message) => progress.push(message),
      pullRequestOpener: async (input) => {
        expect(progress.at(-1)).toBe("[WAIT] Opening the pull request...");
        expect(input.body).toContain(`Final pin: ${finalSha}`);
        expect(input.draft).toBe(true);
        expect(input.body).toContain("Closes #1");
        expect(input.body.includes("not unanimous approval")).toBe(capped);
        expect(input.body.includes("https://github.com/example/project/issues/2")).toBe(capped);
        opens += 1;
        return { url: "https://github.com/example/project/pull/1" };
      }
    }).runTick();
    expect(recovered.publication).toMatchObject({
      status: "completed",
      url: "https://github.com/example/project/pull/1",
      attempts: 2
    });
    expect(recovered.completed).toBe(true);
    expect(pushes).toBe(2);
    expect(opens).toBe(2);
    expect(readJournal(paths).filter((event) => event.type === "pr-created")).toHaveLength(1);
  });

  it("streams owner hooks after durable publication, isolates failures and keeps results on restart", async () => {
    const { paths, root } = fixture({ prPolicy: "coord-merged", origin: "https://github.com/example/project.git" });
    const { finalSha } = seedPendingPublication(paths);
    const start = readStartState(paths);
    const current = readCursorsState(paths);
    const implementation = { ...current.accepted[0]!, stepId: "R4.implement" as const, productPin: "e".repeat(40) };
    writeCursorsState(paths, { ...current, accepted: [implementation, ...current.accepted] });
    const literal = "$(not-a-shell) *";
    const script = `const fs = require('node:fs');
      const e = process.env;
      const c = JSON.parse(fs.readFileSync(e.COORD_ISSUE_DIR + '/cursors.json'));
      console.log(JSON.stringify([process.argv[1], c.completed, c.publication.status,
        e.COORD_ISSUE, e.COORD_PROJECT, e.COORD_RUNTIME_ROOT, e.COORD_ISSUE_DIR, e.COORD_PRODUCT_ROOT,
        e.COORD_MIRROR_PATH, e.COORD_FINAL_SHA, e.COORD_CONSENSUS_SHA, e.COORD_PR_URL, e.COORD_FINAL_BRANCH, e.COORD_OUTCOME]));
      console.log('x'.repeat(64000));
      console.error('owner-only diagnostic'); process.exitCode = 3;`;
    const postComplete = [
      { name: "grade", argv: [process.execPath, "-e", script, literal] },
      { name: "timeout", argv: [process.execPath, "-e", "setInterval(() => {}, 500)"], timeoutMs: 50 },
      { name: "missing", argv: [join(root, "unavailable")] },
      { name: "notify", argv: [process.execPath, "-e", "console.log('sent')"] }
    ];
    writeFileSync(paths.start, JSON.stringify({ ...start, project: "product", productRoot: root, postComplete }));
    const mirror = new BareMirror(paths.mirror, start.origin, async () => ({ exitCode: 0, stdout: Buffer.alloc(0), stderr: "" }));
    const url = "https://github.com/example/project/pull/12";
    const messages: string[] = [];
    const dependencies = { mirror, tmux: null, log: (line: string) => messages.push(line),
      pullRequestOpener: async () => ({ url }), pullRequestMerger: vi.fn().mockRejectedValueOnce(new Error("merge failed")).mockResolvedValue(undefined) };
    const failed = await new CoordinatorRunLoop(paths, dependencies).runTick();
    expect(failed.publication.status).toBe("failed");
    expect(failed.postComplete).toBeUndefined();
    writeCursorsState(paths, { ...failed, postComplete: [] });

    const result = await new CoordinatorRunLoop(paths, dependencies).runTick();
    expect(result.completed).toBe(true);
    expect(result.publication).toMatchObject({ status: "completed", finalSha, url });
    expect(result.postComplete?.map(row => [row.status, row.exitCode])).toEqual([
      ["failed", 3], ["failed", 124], ["failed", null], ["succeeded", 0]
    ]);
    const log = readFileSync(result.postComplete![0]!.logPath!, "utf8");
    expect(JSON.parse(log.split("\n")[0]!)).toEqual([literal, true, "completed", "1", "product", root, paths.issueRoot,
      root, paths.mirror, finalSha, implementation.productPin, url, result.publication.branch, "completed"]);
    expect(log).toContain("x".repeat(64000));
    expect(log).toContain("owner-only diagnostic");
    expect(readFileSync(result.postComplete![2]!.logPath!, "utf8")).toContain("ENOENT");
    expect(messages.join("\n")).toMatch(/WARN.*grade.*code 3/);
    expect(messages.join("\n")).toMatch(/WARN.*timeout.*Timed out after 50 ms/);
    expect(result.postComplete![1]!.error).toBe("Timed out after 50 ms.");
    expect(existsSync(agentRuntimePaths(paths, "codex").action)).toBe(false);
    const events = readJournal(paths).filter(event => event.type === "post-complete-hook");
    expect(events).toHaveLength(12);
    await new CoordinatorRunLoop(paths, { ...dependencies, processRunner: () => { throw new Error("unexpected replay"); } }).run();
    expect(readCursorsState(paths)).toEqual(result);
    expect(readJournal(paths).filter(event => event.type === "post-complete-hook")).toEqual(events);
    writeCursorsState(paths, { ...result, postComplete: result.postComplete!.slice(0, 1) });
    await new CoordinatorRunLoop(paths, { ...dependencies, processRunner: vi.fn(() => { throw new Error("unexpected replay"); }) }).run();
    expect(readCursorsState(paths).postComplete).toEqual(result.postComplete);
    expect(readJournal(paths).filter(event => event.type === "post-complete-hook")).toEqual(events);
  });

  it("keeps relative graders out of the fallback directory if the owner checkout disappears", async () => {
    const { root, paths } = fixture();
    const { finalSha } = seedPendingPublication(paths);
    const current = readCursorsState(paths);
    writeCursorsState(paths, { ...current, completed: true, publication: { ...current.publication, status: "completed", finalSha } });
    writeFileSync(join(root, "grade"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    const postComplete = [{ name: "relative", argv: ["./grade"] }, { name: "absolute", argv: [process.execPath, "-e", "console.log('sent')"] }];
    writeFileSync(paths.start, JSON.stringify({ ...readStartState(paths), productRoot: join(root, "gone"), postComplete }));
    const result = await new CoordinatorRunLoop(paths, { tmux: null, log: () => undefined }).runTick();
    expect(result.postComplete).toMatchObject([
      { status: "failed", exitCode: null, error: expect.stringContaining("needs the frozen owner checkout") },
      { status: "succeeded", exitCode: 0 }
    ]);
  });

  it("waits for a live hook owner, merges an unrelated cursor update and recovers the journaled result", async () => {
    const { paths } = fixture({ origin: "https://github.com/example/project.git" });
    seedPendingPublication(paths);
    const start = readStartState(paths);
    writeFileSync(paths.start, JSON.stringify({ ...start, postComplete: [{ name: "audit", argv: ["audit"] }] }));
    const mirror = new BareMirror(paths.mirror, start.origin, async () => ({ exitCode: 0, stdout: Buffer.alloc(0), stderr: "" }));
    let finish!: () => void;
    const child = new Promise<void>(resolve => { finish = resolve; });
    const processRunner = vi.fn(async () => { await child; return { exitCode: 0, stdout: "once", stderr: "" }; });
    const makeLoop = () => new CoordinatorRunLoop(paths, { mirror, tmux: null, processRunner, log: () => undefined,
      pullRequestOpener: async () => ({ url: "https://github.com/example/project/pull/1" }) });
    const first = makeLoop().runTick();
    await vi.waitFor(() => expect(processRunner).toHaveBeenCalledTimes(1));
    const running = readCursorsState(paths);
    expect(running.postComplete![0]!.status).toBe("running");
    expect((await makeLoop().runTick()).postComplete).toEqual(running.postComplete);
    const second = makeLoop().run();
    const controller = new AbortController();
    const interruptedWait = new CoordinatorRunLoop(paths, { tmux: null, log: () => undefined,
      sleep: () => new Promise<void>(() => undefined) }).run(controller.signal);
    controller.abort();
    await interruptedWait;
    setOwnerPause(paths, true);
    finish();
    await Promise.all([first, second]);
    const saved = readCursorsState(paths);
    expect(saved.paused).toBe(true);
    expect(saved.postComplete![0]!.exitCode).toBe(0);
    // Restore the cursor as if the final journal append survived a crash before cursor replacement.
    writeCursorsState(paths, { ...saved, postComplete: running.postComplete });
    await makeLoop().run();
    expect(readCursorsState(paths).postComplete).toEqual(saved.postComplete);
    expect(processRunner).toHaveBeenCalledTimes(1);
    expect(readJournal(paths).filter(e => e.type === "post-complete-hook")).toHaveLength(3);
  });

  it.skipIf(process.platform === "win32").each(["exits", "times out"])("resumes pending hooks only after an interrupted process group %s", async (outcome) => {
    const { paths } = fixture();
    const start = readStartState(paths);
    const hooks = [{ name: "grade", argv: ["grade"], timeoutMs: outcome === "exits" ? 30_000 : 200 }, { name: "notify", argv: ["notify"] }];
    writeFileSync(paths.start, JSON.stringify({ ...start, postComplete: hooks }));
    const { finalSha } = seedPendingPublication(paths);
    const current = readCursorsState(paths);
    const child = spawn(process.execPath, ["-e", "process.stdin.resume()"], { detached: true, stdio: ["pipe", "ignore", "ignore"] });
    const exited = new Promise<void>(resolve => child.once("close", () => resolve()));
    try {
      const pid = child.pid!;
      // Capture the real cursor and journal at PID registration, then restore
      // those bytes to simulate losing the coordinator before the runner returns.
      let claimed!: ReturnType<typeof readCursorsState>;
      let journal!: string;
      writeCursorsState(paths, { ...current, completed: true, publication: { ...current.publication, status: "completed", finalSha } });
      await new CoordinatorRunLoop(paths, { tmux: null, log: () => undefined, processRunner: async (argv, _cwd, options) => {
        if (argv[0] === "grade") {
          options?.onSpawn?.(pid);
          claimed = readCursorsState(paths);
          journal = readFileSync(paths.journal, "utf8");
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      } }).runTick();
      writeCursorsState(paths, claimed);
      writeFileSync(paths.journal, journal);
      expect(claimed.postComplete![0]).toMatchObject({ pid, deadlineAt: expect.any(String) });
      const canInspect = spawnSync("/bin/ps", ["-p", String(pid), "-o", "pid="]).status === 0;
      expect(claimed.postComplete![0]!.processIdentity !== undefined).toBe(canInspect);
      const log = vi.fn();
      const runner = vi.fn(async () => ({ exitCode: 0, stdout: "notified", stderr: "" }));
      const loop = new CoordinatorRunLoop(paths, { tmux: null, log, processRunner: runner });
      const pass = loop.run();
      await vi.waitFor(() => expect(log).toHaveBeenCalledWith(expect.stringContaining("live process group")));
      expect(runner).not.toHaveBeenCalled();
      if (outcome === "exits") child.stdin.end();
      await pass;
      const identified = claimed.postComplete![0]!.processIdentity !== undefined;
      if (outcome === "times out" && !identified) {
        // Restricted hosts may deny process inspection. Leave the child and
        // pending cleanup alone until the owner can establish it has stopped.
        expect(log).toHaveBeenCalledWith(expect.stringContaining("could not be verified as stopped"));
        expect(runner).not.toHaveBeenCalled();
        child.stdin.end();
        await exited;
        await loop.run();
      }
      expect(runner).toHaveBeenCalledTimes(1);
      expect(readCursorsState(paths).postComplete).toMatchObject([
        { name: "grade", status: "failed", exitCode: outcome === "times out" && identified ? 124 : null }, { name: "notify", status: "succeeded", exitCode: 0 }
      ]);
    } finally {
      child.stdin.end();
      await exited;
    }
  });

  it("requires a completed issue and a frozen pin before recovering an interrupted hook", async () => {
    const { paths } = fixture({ prPolicy: "owner-only" });
    const start = readStartState(paths);
    writeFileSync(paths.start, JSON.stringify({ ...start, postComplete: [{ name: "grade", argv: ["grade"] }] }));
    const initial = readCursorsState(paths);
    const processRunner = vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" }));
    const loop = new CoordinatorRunLoop(paths, { tmux: null, processRunner, log: () => undefined });
    writeCursorsState(paths, { ...initial, completed: true }); // No accepted finalization.
    expect((await loop.runTick()).postComplete).toBeUndefined();
    seedPendingPublication(paths);
    const accepted = { ...readCursorsState(paths), completed: true, publication: initial.publication };
    writeCursorsState(paths, { ...accepted, abandoned: true });
    expect((await loop.runTick()).postComplete).toBeUndefined();
    const row = { name: "grade", status: "running" as const, exitCode: null, pid: null, logPath: null, error: null };
    writeCursorsState(paths, { ...accepted, postComplete: [row] });
    expect((await loop.runTick()).postComplete).toEqual([row]);
    await loop.run();
    writeFileSync(join(paths.issueRoot, "post-complete-1.stopped"), "");
    expect((await loop.runTick()).postComplete).toMatchObject([{ status: "failed", exitCode: null }]);
    expect(processRunner).not.toHaveBeenCalled();
  });

  it("opens a draft PR under legacy owner-only", async () => {
    const { paths } = fixture({ prPolicy: "owner-only", origin: "https://github.com/example/project.git" });
    seedPendingPublication(paths);
    const mirror = new BareMirror(paths.mirror, "https://github.com/example/project.git", async () => ({
      exitCode: 0,
      stdout: Buffer.alloc(0),
      stderr: ""
    }));
    const opened: Array<{ draft: boolean; title: string; body: string }> = [];
    const result = await new CoordinatorRunLoop(paths, {
      tmux: null,
      mirror,
      pullRequestOpener: async (input) => {
        opened.push({ draft: input.draft, title: input.title, body: input.body });
        return { url: "https://github.com/example/project/pull/2" };
      }
    }).runTick();
    expect(opened).toEqual([
      {
        draft: true,
        title: "Issue 1: Improve coordinator PR text",
        body: "Closes #1\n\nDraft PR for issue 1. Owner merges. Final pin: ffffffffffffffffffffffffffffffffffffffff."
      }
    ]);
    expect(result.publication).toMatchObject({
      status: "completed",
      url: "https://github.com/example/project/pull/2",
      branch: "issue-1/codex-final"
    });
  });

  it("opens a ready PR and merges it under coord-merged", async () => {
    const { paths } = fixture({ prPolicy: "coord-merged", origin: "https://github.com/example/project.git" });
    seedPendingPublication(paths);
    const mirror = new BareMirror(paths.mirror, "https://github.com/example/project.git", async () => ({
      exitCode: 0,
      stdout: Buffer.alloc(0),
      stderr: ""
    }));
    let merges = 0;
    const result = await new CoordinatorRunLoop(paths, {
      tmux: null,
      mirror,
      pullRequestOpener: async (input) => {
        expect(input.draft).toBe(false);
        expect(input.title).toBe("Issue 1: Improve coordinator PR text");
        expect(input.body).toContain("Closes #1");
        expect(input.body).toContain("Coordinator merges");
        return { url: "https://github.com/example/project/pull/3" };
      },
      pullRequestMerger: async (input) => {
        expect(input.url).toBe("https://github.com/example/project/pull/3");
        merges += 1;
      }
    }).runTick();
    expect(merges).toBe(1);
    expect(result.publication.status).toBe("completed");
    expect(readJournal(paths).map((event) => event.type)).toEqual(
      expect.arrayContaining(["pr-created", "pr-merged"])
    );
  });

  it("keeps the PR URL when coord-merged merge fails so the owner can finish it", async () => {
    const { paths } = fixture({ prPolicy: "coord-merged", origin: "https://github.com/example/project.git" });
    seedPendingPublication(paths);
    const mirror = new BareMirror(paths.mirror, "https://github.com/example/project.git", async () => ({
      exitCode: 0,
      stdout: Buffer.alloc(0),
      stderr: ""
    }));
    const result = await new CoordinatorRunLoop(paths, {
      tmux: null,
      mirror,
      pullRequestOpener: async () => ({ url: "https://github.com/example/project/pull/4" }),
      pullRequestMerger: async () => {
        throw new Error("protected branch");
      }
    }).runTick();
    expect(result.publication).toMatchObject({
      status: "failed",
      url: "https://github.com/example/project/pull/4",
      error: "protected branch"
    });
  });

  it("records an invalid persisted publication origin as a retryable failure", async () => {
    const { paths } = fixture({ prPolicy: "coord-open-unmerged", origin: "/unsupported/origin.git" });
    const finalSha = "f".repeat(40);
    const current = readCursorsState(paths);
    writeCursorsState(
      paths,
      cursorsStateSchema.parse({
        ...current,
        issueCursor: { stepId: "R7.finalize", gateId: "gate-7-finalized", round: null },
        publication: {
          status: "pending",
          finalSha,
          branch: "issue-1/codex-final",
          url: null,
          error: null,
          attempts: 0
        }
      })
    );
    let pushes = 0;
    const mirror = new BareMirror(paths.mirror, "/unsupported/origin.git");
    mirror.publishBranch = async () => {
      pushes += 1;
    };
    const messages: string[] = [];
    const result = await new CoordinatorRunLoop(paths, {
      tmux: null,
      mirror,
      log: (message) => messages.push(message)
    }).runTick();
    expect(result.publication).toMatchObject({
      status: "failed",
      finalSha,
      branch: "issue-1/codex-final",
      error: "Cannot derive a GitHub repository from origin /unsupported/origin.git.",
      attempts: 1
    });
    expect(pushes).toBe(0);
    expect(messages.join(" ")).toContain("Owner action required: finalization publication failed");
    expect(readJournal(paths).at(-1)?.type).toBe("publication-failed");
  });

  it.each(["README.md", "source.ts", "missing-history"])("selects the final profile from the entire pinned issue range: %s", async (change) => {
    const { root, paths } = fixture();
    const seed = join(root, "profile-seed");
    mkdirSync(seed);
    git(seed, "init", "-q");
    writeFileSync(join(seed, "README.md"), "initial docs\n");
    writeFileSync(join(seed, "source.ts"), "initial product\n");
    git(seed, "add", ".");
    git(seed, "commit", "-qm", "baseline");
    const baselineSha = git(seed, "rev-parse", "HEAD");
    mkdirSync(join(seed, ".signals/issue-1"), { recursive: true });
    writeFileSync(join(seed, ".signals/issue-1/ready.json"), "{}\n");
    writeFileSync(join(seed, change === "missing-history" ? "README.md" : change), "changed\n");
    git(seed, "add", ".");
    git(seed, "commit", "-qm", "implementation and evidence");
    const consensusSha = git(seed, "rev-parse", "HEAD");
    rmSync(join(seed, ".signals"), { recursive: true });
    git(seed, "add", "-u");
    git(seed, "commit", "-qm", "only evidence cleanup");
    const finalSha = git(seed, "rev-parse", "HEAD");
    git(root, "clone", "--bare", "-q", seed, paths.mirror);
    writeFileSync(paths.start, JSON.stringify({ ...readStartState(paths),
      baselineSha: change === "missing-history" ? "f".repeat(40) : baselineSha,
      documentation: { paths: ["README.md"], verify: { precommit: [], prepush: [] },
        checks: [{ name: "docs", argv: ["docs-check"] }] }
    }));
    const start = readStartState(paths);
    const cursors = readCursorsState(paths);
    const order = { ...buildOrder(paths, start, cursors, "codex", "R7.finalize", null),
      inputs: [{ agent: "codex", commitSha: consensusSha, path: ".signals/issue-1/ready.json", kind: "consensus" }] };
    const observation = { agent: "codex", actionId: order.actionId, submissionSha: finalSha,
      status: "satisfied" as const, outstanding: [], productPin: finalSha };
    const calls: string[][] = [];
    const dependencies = { tmux: null, mirror: new BareMirror(paths.mirror, seed),
      processRunner: async (argv: readonly string[]) => { calls.push([...argv]); return { exitCode: 1, stdout: "", stderr: "failed" }; } };
    const failed = await new CoordinatorRunLoop(paths, dependencies).verifyFinalizationChecks(start, order, observation, cursors);
    expect(failed.status).toBe("rejected");
    expect(readCursorsState(paths).publication.status).toBe("not-required");
    // A restart cannot turn a failure or an advisory record into successful verification.
    const retried = await new CoordinatorRunLoop(paths, dependencies).verifyFinalizationChecks(readStartState(paths), order, observation, cursors);
    expect(retried.status).toBe("rejected");
    expect(calls).toHaveLength(change === "missing-history" ? 2 : 4);
    expect(calls[0]).toEqual(change === "README.md" ? ["docs-check"] : start.checks[0]!.argv);
    const passed = await new CoordinatorRunLoop(paths, { ...dependencies,
      processRunner: async () => ({ exitCode: 0, stdout: "", stderr: "" }) }).verifyFinalizationChecks(start, order, observation, cursors);
    expect(passed.status).toBe("satisfied");
    expect(readJournal(paths).filter((event) => event.type === "verification-run").map((event) => event.details.exitCode)).toEqual([1, 1, 0]);
    if (change === "README.md") {
      const launchError = new Error("spawn docs-check ENOENT");
      const before = readCursorsState(paths);
      for (let attempt = 0; attempt < 2; attempt++) {
        const restarted = new CoordinatorRunLoop(paths, { ...dependencies,
          processRunner: async () => { throw launchError; } });
        await expect(restarted.verifyFinalizationChecks(start, order, observation, cursors)).rejects.toBe(launchError);
      }
      expect(readCursorsState(paths)).toEqual(before);
      expect(readJournal(paths).filter((event) => event.type === "final-check")).toHaveLength(3);
      expect(readJournal(paths).filter((event) => event.type === "verification-run").slice(-2))
        .toEqual([expect.objectContaining({ details: expect.objectContaining({ error: String(launchError) }) }),
          expect.objectContaining({ details: expect.objectContaining({ error: String(launchError) }) })]);
      expect(readdirSync(paths.issueRoot).some((name) => name.startsWith(".verification-"))).toBe(false);
    }
  });

  it("keeps failed final checks in verification and performs no publication effect", async () => {
    const { root, paths } = fixture({ prPolicy: "coord-open-unmerged", origin: "https://github.com/example/project.git" });
    const seed = join(root, "final-seed");
    execFileSync("git", ["init", "-q", seed]);
    mkdirSync(join(seed, ".signals/issue-1"), { recursive: true });
    writeFileSync(join(seed, ".signals/issue-1/revision-ready-codex.json"), "{}\n");
    execFileSync("git", ["-C", seed, "add", "."]);
    execFileSync("git", ["-C", seed, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "revision"]);
    const revisionSha = execFileSync("git", ["-C", seed, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    rmSync(join(seed, ".signals/issue-1"), { recursive: true });
    execFileSync("git", ["-C", seed, "add", "-A"]);
    execFileSync("git", ["-C", seed, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "cleanup"]);
    const finalSha = execFileSync("git", ["-C", seed, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    execFileSync("git", ["clone", "--bare", "-q", seed, paths.mirror]);
    const mirror = new BareMirror(paths.mirror, "https://github.com/example/project.git");
    let pushes = 0;
    mirror.publishBranch = async () => {
      pushes += 1;
    };
    let opens = 0;
    let checkNowMs = Date.parse("2026-08-21T00:00:00.000Z");
    const loop = new CoordinatorRunLoop(paths, {
      tmux: null,
      mirror,
      now: () => {
        const value = new Date(checkNowMs).toISOString();
        checkNowMs += 2500;
        return value;
      },
      processRunner: async () => ({ exitCode: 1, stdout: "", stderr: "test failed" }),
      pullRequestOpener: async () => {
        opens += 1;
        return { url: "https://github.com/example/project/pull/1" };
      }
    });
    const start = readStartState(paths);
    const cursors = readCursorsState(paths);
    const baseOrder = buildOrder(paths, start, cursors, "codex", "R7.finalize", null);
    const order = {
      ...baseOrder,
      inputs: [
        {
          agent: "codex",
          commitSha: revisionSha,
          path: ".signals/issue-1/revision-ready-codex.json",
          kind: "consensus"
        }
      ]
    };
    const observation = await loop.verifyFinalizationChecks(
      start,
      order,
      {
        agent: "codex",
        actionId: order.actionId,
        submissionSha: "e".repeat(40),
        status: "satisfied",
        outstanding: [],
        productPin: finalSha
      },
      cursors
    );
    expect(observation.status).toBe("rejected");
    expect(observation.outstanding.join(" ")).toContain("finalization check (tier: checks) check failed");
    // Which tier failed must be legible in the journal: the agent's own clone
    // runs the declared `verify` before a commit exists, and only the hermetic
    // `checks` at the approved commit reach here.
    const finalCheck = readJournal(paths).find((event) => event.type === "final-check");
    expect(finalCheck?.details).toMatchObject({ tier: "checks", name: "check", exitCode: 1, durationMs: 2500 });
    expect(readJournal(paths).find((event) => event.type === "verification-run")?.details.durationMs).toBe(2500);
    expect(pushes).toBe(0);
    expect(opens).toBe(0);
    expect(readCursorsState(paths).publication.status).toBe("not-required");
  });
});

describe("coordinator verification gates", () => {
  const cached = { inputs: "tree-excluding-evidence" as const, env: [], probes: [["probe"]] };
  const gateFixture = (mode: "coordinator" | "local") => {
    const { root, paths } = fixture();
    const seed = join(root, "gate-seed");
    mkdirSync(join(seed, "src"), { recursive: true });
    git(seed, "init", "-q");
    writeFileSync(join(seed, "src/a.ts"), "baseline\n");
    git(seed, "add", ".");
    git(seed, "commit", "-qm", "baseline");
    const baselineSha = git(seed, "rev-parse", "HEAD");
    mkdirSync(join(seed, ".signals/issue-1"), { recursive: true });
    writeFileSync(join(seed, "src/a.ts"), "implementation\n");
    writeFileSync(join(seed, ".signals/issue-1/implementation-ready-codex.json"), "{}\n");
    git(seed, "add", ".");
    git(seed, "commit", "-qm", "implementation");
    const implementationPin = git(seed, "rev-parse", "HEAD");
    writeFileSync(join(seed, ".signals/issue-1/revision-ready-codex.json"), "{}\n");
    git(seed, "add", ".");
    git(seed, "commit", "-qm", "evidence only");
    const consensusSha = git(seed, "rev-parse", "HEAD");
    rmSync(join(seed, ".signals"), { recursive: true });
    git(seed, "add", "-u");
    git(seed, "commit", "-qm", "evidence cleanup");
    const finalSha = git(seed, "rev-parse", "HEAD");
    git(root, "clone", "--bare", "-q", seed, paths.mirror);
    const checks = [
      { name: "install", argv: ["install"] },
      { name: "lint", argv: ["lint"], cache: cached },
      { name: "build", argv: ["build"] },
      { name: "e2e", argv: ["e2e"], cache: cached, expensive: true }
    ];
    writeFileSync(paths.start, JSON.stringify({ ...readStartState(paths), baselineSha, checks,
      ...(mode === "local" ? {} : {
        verificationDigest: "d".repeat(64),
        verification: { mode: "coordinator", maxConcurrentExpensive: 1,
          coordinated: { precommit: [], prepush: [] },
          candidate: { checks: checks.slice(0, 2), covers: { prefixes: ["src/"], files: [] }, rules: [] } }
      }) }));
    const calls: string[] = [];
    let failing: string | null = null;
    const processRunner = async (argv: readonly string[], cwd: string) => {
      if (argv[0] === "native") expect(cwd).not.toBe(seed);
      calls.push(argv[0]!);
      if (argv[0] === "probe") return { exitCode: 0, stdout: "probe 1.0\n", stderr: "" };
      return argv[0] === failing ? { exitCode: 1, stdout: "", stderr: failing === "native" ? "ERR_PNPM_NO_SCRIPT Missing script: test:new" : `${argv[0]} broke` } : { exitCode: 0, stdout: "ok", stderr: "" };
    };
    const loop = () => new CoordinatorRunLoop(paths, { tmux: null, mirror: new BareMirror(paths.mirror, seed), processRunner });
    const observe = (stepId: "R4.implement" | "R6.revise", productPin: string) => {
      const order = buildOrder(paths, readStartState(paths), readCursorsState(paths), "codex", stepId, stepId === "R6.revise" ? 1 : null);
      return { order, observation: { agent: "codex", actionId: order.actionId, submissionSha: productPin,
        status: "satisfied" as const, outstanding: [], productPin } };
    };
    return { paths, seed, calls, loop, observe, implementationPin, consensusSha, finalSha, fail: (name: string | null) => { failing = name; } };
  };

  it.each(["pass", "different", "generic", "details", "shared"] as const)("keeps the actionable final diagnostic and routes %s baseline evidence", async mode => {
    const { seed, paths, consensusSha, finalSha } = gateFixture("local");
    const start = { ...readStartState(paths), checks: [{ name: "compile", argv: ["compile"] }] };
    const cursors = readCursorsState(paths);
    const order = { ...buildOrder(paths, start, cursors, "codex", "R7.finalize", null),
      inputs: [{ agent: "codex", commitSha: consensusSha, path: "signal", kind: "consensus" }] };
    const progress = "progress 50%\n".repeat(500);
    const loop = new CoordinatorRunLoop(paths, { tmux: null, mirror: new BareMirror(paths.mirror, seed),
      processRunner: async (_argv, cwd) => {
        const baseline = git(cwd, "rev-parse", "HEAD") === start.baselineSha;
        const diagnostic = mode === "generic" ? "An unexpected error occurred"
          : mode === "details" ? `compiler error A\n  expected ${baseline ? "B" : "A"}`
          : mode === "shared" ? `TypeError: items is not iterable at ${baseline ? realpathSync(cwd) : cwd}/compile.js`
          : `compiler error ${baseline ? "B" : "A"}`;
        const noise = baseline ? " ✓ test/a.test.ts (2 tests) 9ms" : " ✓ test/a.test.ts (3 tests) 12ms";
        const prefix = baseline ? "[12:30:16] [3/4]" : "[12:30:12] [2/4]";
        return { exitCode: baseline && mode === "pass" ? 0 : 1, stderr: "build failed",
          stdout: `${progress}${noise}\n${prefix} ${diagnostic}\r${progress}` };
      } });
    const result = await loop.verifyFinalizationChecks(start, order, { agent: "codex", actionId: order.actionId,
      submissionSha: "e".repeat(40), productPin: finalSha, status: "satisfied", outstanding: [] }, cursors);
    expect(result.status).toBe(mode === "shared" ? "retry" : "rejected");
    expect(result.outstanding[0]!.length).toBeLessThan(2500);
    if (mode === "shared") expect(result.finalRetry?.candidateExcerpt).toContain("TypeError: items is not iterable at {worktree}/compile.js");
    else if (mode !== "generic") expect(result.outstanding[0]).toContain("compiler error A");
    if (mode === "different") expect(result.outstanding[1]).toContain("compiler error B");
    const log = /\(log: (.*?)\)/.exec(result.outstanding[0]!)![1]!;
    expect(readFileSync(log, "utf8")).toContain(progress);
    expect(readFileSync(log, "utf8")).toContain("build failed");
    expect(readJournal(paths).filter(e => e.type === "baseline-check")).toHaveLength(1);
  });

  it("pauses on a shared missing tool and publishes the original verified pin after owner repair", async () => {
    const { paths, seed, consensusSha, finalSha } = gateFixture("local");
    const tool = join(paths.issueRoot, "project-tool");
    const start = { ...readStartState(paths), profile: "solo" as const, origin: "https://github.com/example/project.git",
      prPolicy: "coord-open-unmerged" as const, checks: [{ name: "compile", argv: [tool] }] };
    writeFileSync(paths.start, JSON.stringify(start));
    const initial = readCursorsState(paths);
    seedPendingPublication(paths, finalSha);
    const state = readCursorsState(paths);
    const agent = "codex", actionId = actionIdFor(agent);
    const path = ".signals/issue-1/finalization-ready-codex.json";
    writeCursorsState(paths, cursorsStateSchema.parse({ ...state, activeRoster: [agent], publication: initial.publication,
      derived: initial.derived, accepted: [{ stepId: "R4.implement", agent, submissionSha: consensusSha, productPin: consensusSha,
        path: ".signals/issue-1/implementation-ready-codex.json", round: null, acceptedAt: state.updatedAt }],
      agents: { ...state.agents, codex: { ...state.agents.codex, actionId, stepId: "R7.finalize",
        evidenceId: "finalization-verified", status: "ordered", submissionMode: "git" } } }));
    mkdirSync(join(seed, ".signals/issue-1"), { recursive: true });
    writeFileSync(join(seed, path), JSON.stringify({ protocolVersion: 1, issue: 1, issueSessionId: start.issueSessionId,
      agent, artifact: "finalization", consensusSha, finalSha, checks: [] }));
    git(seed, "add", path);
    git(seed, "commit", "-qm", "publish finalization signal");
    git(seed, "branch", "issue-1/codex");
    const submissionSha = git(seed, "rev-parse", "HEAD");
    const marker = agentRuntimePaths(paths, agent).complete;
    writeFileSync(marker, submissionSha);
    const mirror = new BareMirror(paths.mirror, seed);
    const publish = vi.spyOn(mirror, "publishBranch").mockResolvedValue();
    const open = vi.fn(async () => ({ url: "https://github.com/example/project/pull/1" }));
    const tick = () => new CoordinatorRunLoop(paths, { tmux: null, mirror, pullRequestOpener: open }).runTick();
    const paused = await tick();
    expect(paused.finalRetry).toMatchObject({ finalSha, submissionSha, baselineSha: start.baselineSha });
    expect(paused.paused).toBe(true);
    const report = renderIssueReport(start, paused);
    expect(report).toContain(paused.finalRetry!.baselineLog);
    expect(report).toContain(paused.finalRetry!.candidateLog);
    expect(report).toContain("coord resume");
    writeFileSync(marker, "0".repeat(40));
    await tick();
    expect(readJournal(paths).filter(e => e.type === "baseline-check")).toHaveLength(1);
    expect(publish).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    writeFileSync(tool, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    setOwnerPause(paths, false);
    const resumed = readCursorsState(paths);
    const pending = renderIssueReport(start, resumed);
    expect(pending).toContain(paused.finalRetry!.candidateLog);
    expect(pending).toContain(paused.finalRetry!.baselineLog);
    expect(pending).toContain(finalSha);
    expect(pending).toContain("verification of the approved commit is pending");
    expect(pending).not.toContain("Repair the shared failure");
    expect(renderIssueReport(start, { ...resumed, finalRetry: { ...paused.finalRetry!, actionId: actionIdFor("retired") } }))
      .not.toContain(paused.finalRetry!.candidateLog);
    const done = await tick();
    expect(done.finalRetry).toBeUndefined();
    expect(done.accepted.find(a => a.stepId === "R7.finalize")).toMatchObject({ submissionSha, productPin: finalSha });
    expect(readJournal(paths).filter(e => e.type === "final-check").map(e => e.details.exitCode)).toEqual([127, 0]);
    expect(publish).toHaveBeenCalledExactlyOnceWith(finalSha, "issue-1/codex-final");
    expect(open).toHaveBeenCalledTimes(1);
  });

  it.each(["solo", "reviewed", "consensus"] as const)("adopts checks and retries saving before publication in %s", async (profile) => {
    const gate = gateFixture("local");
    const start = { ...readStartState(gate.paths), profile, checks: [], origin: "https://github.com/example/project.git" };
    writeFileSync(gate.paths.start, JSON.stringify(start));
    seedPendingPublication(gate.paths, gate.finalSha);
    let cursors = readCursorsState(gate.paths);
    cursors.activeRoster = profile === "solo" ? ["codex"] : ["claude", "codex"];
    cursors.derived.implementationSelection!.implementationPin = gate.implementationPin;
    const proposal = { implementationCommitSha: gate.implementationPin, commands: [{ name: "native", argv: ["native"] }], entryPointPaths: ["src/a.ts"], description: "Native regression" };
    cursors.accepted = [
      { stepId: "R4.implement", agent: "claude", round: null, submissionSha: gate.implementationPin, productPin: gate.implementationPin, path: ".signals/issue-1/implementation-ready-claude.json", acceptedAt: cursors.updatedAt, checkProposal: { ...proposal, commands: [{ name: "losing", argv: ["must-not-run"] }] } },
      { stepId: "R4.implement", agent: "codex", round: null, submissionSha: gate.implementationPin, productPin: gate.implementationPin,
        path: ".signals/issue-1/implementation-ready-codex.json", acceptedAt: cursors.updatedAt, checkProposal: proposal },
      ...cursors.accepted];
    const common = { inputSetHash: "b".repeat(64), activeRoster: cursors.activeRoster, supersedes: null, decidedAt: cursors.updatedAt };
    if (profile === "consensus") {
      const revision = { stepId: "R6.revise" as const, agent: "codex", round: 1, submissionSha: gate.consensusSha, productPin: gate.consensusSha,
        path: ".signals/issue-1/revision-ready-codex.json", acceptedAt: cursors.updatedAt };
      cursors.accepted.push(revision);
      cursors.derived.consensus = { ...common, kind: "consensus", algorithm: "unanimous-active-roster-v1", round: 1,
        decisionId: `consensus:${common.inputSetHash}:r1`, consensusPin: gate.consensusSha,
        inputs: [{ kind: "revision", agent: revision.agent, submissionSha: revision.submissionSha, productPin: revision.productPin, path: revision.path }] };
    } else {
      cursors.derived.implementationSelection = null;
      if (profile === "reviewed") cursors.derived.planSelection = { ...common, kind: "plan-selection", algorithm: "plurality-active-roster-v1",
        decisionId: `plan-selection:${common.inputSetHash}`, selectedAgents: ["codex"],
        inputs: [{ kind: "plan", agent: "codex", submissionSha: gate.implementationPin, path: ".plans/issue-1/plan.md" }] };
    }
    writeCursorsState(gate.paths, cursors);
    const order = buildOrder(gate.paths, start, cursors, "codex", "R7.finalize", null);
    expect(order.inputs.find((input) => input.kind === "consensus")?.commitSha)
      .toBe(profile === "consensus" ? gate.consensusSha : gate.implementationPin);
    const observation = { agent: "codex", actionId: order.actionId, submissionSha: gate.finalSha, productPin: gate.finalSha, status: "satisfied" as const, outstanding: [] };
    const frozenBytes = readFileSync(gate.paths.start, "utf8");
    const loop = gate.loop();
    cursors = await loop["prepareCheckAmendment"](start, order, observation, cursors);
    expect(cursors.checkAmendments).toHaveLength(1);
    expect(cursors.checkAmendments![0]!.commands).toEqual(proposal.commands);
    expect(readFileSync(gate.paths.start, "utf8")).toBe(frozenBytes);
    expect(await gate.loop()["prepareCheckAmendment"](start, order, observation, cursors)).toEqual(cursors);
    gate.fail("native");
    const failedCheck = await loop.verifyFinalizationChecks(start, order, observation, cursors);
    expect(failedCheck.status).toBe("rejected");
    expect(failedCheck.outstanding.join(" ")).toContain("Missing script: test:new");
    expect(readJournal(gate.paths).filter(event => event.type === "baseline-check")).toHaveLength(0);
    gate.fail(null);
    const verified = await gate.loop().verifyFinalizationChecks(start, order, observation, cursors);
    expect(verified).toMatchObject({ status: "satisfied", policyDigest: cursors.checkAmendments![0]!.policyDigest });
    const final = cursors.accepted.find((entry) => entry.stepId === "R7.finalize")!;
    final.policyDigest = verified.policyDigest;
    final.checkResults = verified.checkResults?.map((result) => ({ ...result, argv: [...result.argv] }));
    writeCursorsState(gate.paths, cursors);
    const mirror = new BareMirror(gate.paths.mirror, start.origin);
    let pushes = 0;
    mirror.publishBranch = async () => { pushes++; };
    const publishLoop = () => new CoordinatorRunLoop(gate.paths, { tmux: null, mirror,
      pullRequestOpener: async () => ({ url: "https://github.com/example/project/pull/1" }) });
    // Missing config must leave a reachable retry; no branch or PR is published.
    const failed = await publishLoop().runTick();
    expect(failed.publication).toMatchObject({ status: "failed", error: expect.stringContaining("config missing") });
    expect(pushes).toBe(0);
    writeFileSync(start.configPath, JSON.stringify({ project: "fixture", origin: start.origin, agents: start.agents,
      branch: start.branchTemplate, checks: [], verify: { precommit: [], prepush: [] }, pollIntervalMs: 4321 }));
    const completed = await publishLoop().runTick();
    expect(completed.publication.status).toBe("completed");
    expect(pushes).toBe(1);
    expect(stateModule.readConfig(start.configPath)).toMatchObject({ pollIntervalMs: 4321, checks: [], adoptedChecks: [expect.objectContaining({ proposal })] });
  });

  it("rejects a failing candidate with its command and log, and fails again after a restart", async () => {
    const gate = gateFixture("coordinator");
    gate.fail("lint");
    const { order, observation } = gate.observe("R4.implement", gate.implementationPin);
    const rejected = await gate.loop().verifyCandidateChecks(readStartState(gate.paths), order, observation, readCursorsState(gate.paths));
    expect(rejected.status).toBe("rejected");
    const logPath = /\(log: (.+?)\)/.exec(rejected.outstanding[0]!)?.[1];
    expect(rejected.outstanding[0]).toContain("candidate check lint failed with exit 1");
    expect(readFileSync(logPath!, "utf8")).toContain("lint broke");
    expect(readJournal(gate.paths).filter((event) => event.type === "candidate-check").at(-1)?.details).toMatchObject({ outcome: "failed" });
    // No receipt exists for a failure: a restarted coordinator runs it again and fails again.
    const restarted = await gate.loop().verifyCandidateChecks(readStartState(gate.paths), order, observation, readCursorsState(gate.paths));
    expect(restarted.status).toBe("rejected");
    expect(gate.calls.filter((call) => call === "lint")).toHaveLength(2);
  });

  it("shares one execution across equivalent pins and finalization runs only what no receipt covers", async () => {
    const gate = gateFixture("coordinator");
    const implemented = gate.observe("R4.implement", gate.implementationPin);
    const passed = await gate.loop().verifyCandidateChecks(readStartState(gate.paths), implemented.order, implemented.observation,
      readCursorsState(gate.paths));
    expect(passed.status).toBe("satisfied");
    expect(passed.checkResults?.map((result) => [result.name, result.receiptId === undefined])).toEqual([["install", true], ["lint", false]]);
    expect(gate.calls.filter((call) => call !== "probe")).toEqual(["install", "lint"]);

    // A revision pin differing only by coordination evidence reuses the lint receipt.
    gate.calls.length = 0;
    const revised = gate.observe("R6.revise", gate.consensusSha);
    const reused = await gate.loop().verifyCandidateChecks(readStartState(gate.paths), revised.order, revised.observation,
      readCursorsState(gate.paths));
    expect(reused.checkResults?.find((result) => result.name === "lint")).toMatchObject({ reused: true });
    expect(gate.calls.filter((call) => call !== "probe")).toEqual(["install"]);
    expect(readJournal(gate.paths).filter((event) => event.type === "verification-reused")).toHaveLength(1);

    const finalOrder = { ...buildOrder(gate.paths, readStartState(gate.paths), readCursorsState(gate.paths), "codex", "R7.finalize", null),
      inputs: [{ agent: "codex", commitSha: gate.consensusSha, path: ".signals/issue-1/revision-ready-codex.json", kind: "consensus" }] };
    const finalObservation = { agent: "codex", actionId: finalOrder.actionId, submissionSha: gate.finalSha,
      status: "satisfied" as const, outstanding: [], productPin: gate.finalSha };
    gate.calls.length = 0;
    const final = await gate.loop().verifyFinalizationChecks(readStartState(gate.paths), finalOrder, finalObservation,
      readCursorsState(gate.paths));
    expect(final.status).toBe("satisfied");
    expect(gate.calls.filter((call) => call !== "probe")).toEqual(["install", "build", "e2e"]);
    expect(readJournal(gate.paths).filter((event) => event.type === "final-check").map((event) => event.details.name))
      .toEqual(["install", "build", "e2e"]);

    // Without receipts the full declared gate runs.
    rmSync(join(gate.paths.coordRoot, "verification"), { recursive: true });
    gate.calls.length = 0;
    await gate.loop().verifyFinalizationChecks(readStartState(gate.paths), finalOrder, finalObservation, readCursorsState(gate.paths));
    expect(gate.calls.filter((call) => call !== "probe")).toEqual(["install", "lint", "build", "e2e"]);
  });

  it("leaves local-mode submissions to the hooks and binds recorded results into later actions", async () => {
    const gate = gateFixture("local");
    const { order, observation } = gate.observe("R4.implement", gate.implementationPin);
    expect(await gate.loop().verifyCandidateChecks(readStartState(gate.paths), order, observation, readCursorsState(gate.paths)))
      .toBe(observation);
    expect(gate.calls).toEqual([]);

    const result = { name: "lint", argv: ["lint"], exitCode: 0, reused: true, receiptId: "f".repeat(64), logPath: "/logs/lint.log" };
    const cursors = { ...readCursorsState(gate.paths), accepted: [{ stepId: "R4.implement" as const, agent: "codex", round: null,
      submissionSha: "e".repeat(40), productPin: gate.implementationPin, path: ".signals/issue-1/implementation-ready-codex.json",
      acceptedAt: new Date().toISOString(), checkResults: [result] }] };
    const compare = buildOrder(gate.paths, readStartState(gate.paths), cursors, "claude", "R5.compare", null);
    expect(compare.candidateResults).toEqual([{ agent: "codex", commitSha: gate.implementationPin, results: [result] }]);
  });
});

describe("advisory verification ingestion", () => {
  const measurementFixture = () => {
    const { root, paths } = fixture();
    const clone = join(root, "measurement-clone");
    mkdirSync(clone);
    git(clone, "init", "-q", "--initial-branch=issue-1/codex");
    git(clone, "config", "consensus.agentId", "codex");
    writeFileSync(paths.start, JSON.stringify({ ...readStartState(paths),
      agents: [{ id: "codex", root: clone, launcher: "start-codex.sh", delivery: "pull" }] }));
    writeFileSync(join(root, "config.json"), JSON.stringify({ project: "fixture", origin: "/origin.git",
      agents: readStartState(paths).agents, branch: "issue-{issue}/{agent}", checks: [{ name: "test", argv: ["true"] }] }));
    const warnings: string[] = [];
    const record = hookVerificationRecorder(clone, join(root, "config.json"), (message) => warnings.push(message));
    const measurement = verificationMeasurement({ trigger: "hook", phase: "precommit", inputIdentity: "index:abc",
      classification: "coordination", reason: "evidence only", command: null, exitCode: 0,
      skipReason: "coordination evidence only", startedAt: readStartState(paths).createdAt, completedAt: readStartState(paths).createdAt });
    const start = readStartState(paths);
    const now = new Date(Date.parse(start.createdAt) + 1000).toISOString();
    return { root, paths, clone, record, warnings, measurement, start, now };
  };

  it("deduplicates across ticks and restart without rescanning per record, and changes no gates", () => {
    const { paths, clone, record, warnings, measurement, start, now } = measurementFixture();
    record(measurement);
    expect(warnings).toEqual([]);
    const mailbox = join(clone, ".coord/verification");
    const recordPath = join(mailbox, readdirSync(mailbox)[0]!);
    const bytes = readFileSync(recordPath, "utf8");
    const before = readCursorsState(paths);
    const ingest = createVerificationIngestor();
    const reads = vi.spyOn(stateModule, "readJournal");
    ingest(paths, clone, "codex", start, now);
    expect(existsSync(recordPath)).toBe(false);
    writeFileSync(recordPath, bytes);
    record(verificationMeasurement({ ...measurement }));
    ingest(paths, clone, "codex", start, now);
    expect(reads).toHaveBeenCalledTimes(1);
    writeFileSync(recordPath, bytes); // Append-before-unlink crash replay after restart.
    createVerificationIngestor()(paths, clone, "codex", start, now);
    expect(reads).toHaveBeenCalledTimes(2);
    reads.mockRestore();
    writeFileSync(recordPath, bytes.replace(readStartState(paths).issueSessionId, "stale-session"));
    ingest(paths, clone, "codex", start, now);
    expect(existsSync(recordPath)).toBe(false);
    const events = readJournal(paths).filter((event) => event.type === "verification-run");
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ at: now, details: { completedAt: measurement.completedAt } });
    expect(readCursorsState(paths)).toEqual(before);
  });

  it("bounds draining and discards invalid, stale, oversized, symlinked and skewed records", () => {
    const { root, paths, clone, record, measurement, start, now } = measurementFixture();
    record(measurement);
    const mailbox = join(clone, ".coord/verification");
    const recordPath = join(mailbox, `${measurement.measurementId}.json`);
    const row = JSON.parse(readFileSync(recordPath, "utf8"));
    const ingest = createVerificationIngestor();
    for (const changed of [
      { ...row, issueSessionId: null }, { ...row, issueSessionId: "stale" },
      { ...row, measurement: { ...measurement, trigger: "coordinator" } },
      { ...row, measurement: { ...measurement, startedAt: "2000-01-01T00:00:00.000Z", completedAt: "2000-01-01T00:00:00.000Z" } },
      { ...row, measurement: { ...measurement, startedAt: "2099-01-01T00:00:00.000Z", completedAt: "2099-01-01T00:00:00.000Z" } },
      { ...row, measurement: { ...measurement, startedAt: now } },
      { ...row, measurement: { ...measurement, durationMs: 999 } }
    ]) {
      writeFileSync(recordPath, JSON.stringify(changed));
      ingest(paths, clone, "codex", start, now);
      expect(existsSync(recordPath)).toBe(false);
    }
    writeFileSync(recordPath, "x".repeat(65537));
    ingest(paths, clone, "codex", start, now);
    expect(existsSync(recordPath)).toBe(false);
    const target = join(root, "untouched.json");
    writeFileSync(target, "do not follow");
    symlinkSync(target, recordPath);
    ingest(paths, clone, "codex", start, now);
    expect(readFileSync(target, "utf8")).toBe("do not follow");
    expect(readdirSync(mailbox)).toEqual([]);
    for (let index = 0; index < 129; index++) writeFileSync(join(mailbox, `${randomUUID()}.json`), "invalid JSON");
    ingest(paths, clone, "codex", start, now);
    expect(readdirSync(mailbox)).toHaveLength(1);
    ingest(paths, clone, "codex", start, now);
    expect(readdirSync(mailbox)).toEqual([]);
    expect(readJournal(paths).filter((event) => event.type === "verification-run")).toEqual([]);
  });

  it.each(["manual", "unreadable session"])("does not accumulate unattributed %s observations", (kind) => {
    const { root, paths, clone, warnings, measurement } = measurementFixture();
    if (kind === "manual") git(clone, "symbolic-ref", "HEAD", "refs/heads/codex/manual");
    else rmSync(paths.start);
    const record = hookVerificationRecorder(clone, join(root, "config.json"), (message) => warnings.push(message));
    record(measurement);
    expect(warnings.join("")).toContain("no readable matching issue session");
    expect(existsSync(join(clone, ".coord/verification"))).toBe(false);
  });
});

/**
 * The coordinator already holds every bound artifact in its mirror. Exporting
 * them once per issue is what lets an agent read a peer's plan or browse a
 * peer's implementation as ordinary files, instead of each of N agents fetching
 * and `git show`-ing the same blobs.
 */
describe("materialized bound inputs", () => {
  const documents = (pins: readonly [string, string, string][]) =>
    pins.map(([agent, commitSha, kind]) => ({
      agent,
      commitSha,
      path: `.plans/issue-1/${kind === "review" ? "review" : "plan"}.md`,
      kind
    }));

  const readingMirror = (contents: Record<string, string> = {}) => {
    const calls: string[] = [];
    return {
      calls,
      readBlob: async (sha: string, path: string) => {
        calls.push(`${sha}:${path}`);
        return contents[`${sha}:${path}`] ?? `body of ${sha}:${path}\n`;
      },
      materializeWorktree: async () => undefined,
      removeWorktree: async () => undefined
    };
  };

  it("writes one content-addressed packet with a manifest that matches the files", async () => {
    const { paths } = fixture();
    const ballot = { kind: "consensus-ballot", agent: "codex", commitSha: "4".repeat(40),
      path: ".code-reviews/issue-1/consensus-ballot-codex-round-1.json" };
    const ballotJson = JSON.stringify({ disposition: "revise", rationale: "Preserve the authorized product parent." });
    const mirror = readingMirror({ [`${ballot.commitSha}:${ballot.path}`]: ballotJson });
    const inputs = [...documents([
      ["claude", "1".repeat(40), "plan"],
      ["codex", "2".repeat(40), "plan"],
      ["codex", "3".repeat(40), "review"]
    ]), ballot];

    const result = await materializeBoundInputs({ mirror, paths, inputs });

    expect(result.inputSetHash).toMatch(/^[0-9a-f]{64}$/);
    expect(result.packetDir).toBe(join(paths.issueInputsRoot, result.inputSetHash as string));
    expect(result.entries).toHaveLength(4);
    expect(result.omitted).toEqual([]);

    for (const entry of result.entries) {
      // Every path the action will list has to exist, and hold exactly the
      // bytes the cited pin holds.
      const onDisk = readFileSync(entry.localPath, "utf8");
      expect(onDisk).toBe(entry.kind === "consensus-ballot" ? ballotJson : `body of ${entry.commitSha}:${entry.path}\n`);
      expect(entry.sha256).toBe(createHash("sha256").update(onDisk).digest("hex"));
    }

    const manifest = JSON.parse(readFileSync(result.manifestPath as string, "utf8")) as {
      inputSetHash: string;
      entries: { commitSha: string; localPath: string; sha256: string }[];
    };
    expect(manifest.inputSetHash).toBe(result.inputSetHash);
    expect(manifest.entries.map((entry) => entry.localPath).sort()).toEqual(
      result.entries.map((entry) => entry.localPath).sort()
    );
  });

  /**
   * A packet is immutable and named by what it holds, so re-preparing the same
   * action must cost nothing. Re-reading the blobs would move the very
   * per-read cost this change removes from the agents onto the coordinator,
   * once per action rather than once per issue.
   */
  it("reuses an existing packet without reading the mirror again", async () => {
    const { paths } = fixture();
    const inputs = documents([["claude", "4".repeat(40), "plan"]]);

    const first = readingMirror();
    const before = await materializeBoundInputs({ mirror: first, paths, inputs });
    expect(first.calls).toHaveLength(1);

    const second = readingMirror();
    const after = await materializeBoundInputs({ mirror: second, paths, inputs });
    expect(second.calls).toEqual([]);
    expect(after.packetDir).toBe(before.packetDir);
    expect(after.entries.map((entry) => entry.localPath)).toEqual(
      before.entries.map((entry) => entry.localPath)
    );
  });

  /**
   * Convenience state must never be able to stall an issue: the action still
   * cites the pin, and the pinned `git show` fallback still reaches it.
   */
  it("omits an unreadable document instead of failing preparation", async () => {
    const { paths } = fixture();
    const mirror = {
      readBlob: async () => null,
      materializeWorktree: async () => undefined,
      removeWorktree: async () => undefined
    };
    const result = await materializeBoundInputs({
      mirror,
      paths,
      inputs: documents([["claude", "5".repeat(40), "plan"]])
    });
    expect(result.entries).toEqual([]);
    expect(result.omitted).toHaveLength(1);
    expect(result.omitted[0]).toContain("unreadable");
  });

  it("materializes one worktree per distinct pin and prunes superseded ones", async () => {
    const { paths } = fixture();
    const created: [string, string][] = [];
    const removed: string[] = [];
    const shared = "6".repeat(40);
    const mirror = {
      readBlob: async () => null,
      materializeWorktree: async (target: string, sha: string) => {
        created.push([target, sha]);
        mkdirSync(target, { recursive: true });
        writeFileSync(join(target, "marker"), sha);
      },
      removeWorktree: async (target: string) => {
        removed.push(target);
      }
    };
    const pins = [
      { agent: "claude", commitSha: shared, path: ".signals/x.json", kind: "implementation" },
      { agent: "codex", commitSha: shared, path: ".signals/y.json", kind: "implementation" },
      { agent: "codex", commitSha: "7".repeat(40), path: ".signals/z.json", kind: "implementation" }
    ];

    const result = await materializeBoundInputs({ mirror, paths, inputs: pins });

    // Two distinct pins, three inputs: the shared pin is checked out once.
    expect(created).toHaveLength(2);
    expect(created.map(([, sha]) => sha)).toEqual([shared, "7".repeat(40)]);
    expect(result.worktrees).toHaveLength(2);
    expect(result.worktrees[0]?.localPath).toBe(join(paths.issueWorktreesRoot, `claude-${shared.slice(0, 8)}`));

    // A later action binding only the second pin retires the first.
    const keep = worktreeLabelsFor(paths, [pins[2] as (typeof pins)[number]]);
    const pruned = await pruneSupersededWorktrees({ mirror, paths, keep });
    expect(pruned).toEqual([join(paths.issueWorktreesRoot, `claude-${shared.slice(0, 8)}`)]);
    // Unregistered through the mirror before the directory goes: pruning a
    // registration whose directory still exists collects nothing.
    expect(removed).toEqual(pruned);
    expect(existsSync(join(paths.issueWorktreesRoot, `claude-${shared.slice(0, 8)}`))).toBe(false);
    expect(existsSync(join(paths.issueWorktreesRoot, `codex-${"7".repeat(8)}`))).toBe(true);
  });

  /**
   * The wiring, not just the module: an action that names a file must not be
   * published before that file exists, or the first agent to read it is worse
   * off than before.
   */
  it("publishes an action whose listed bound-input paths already exist", async () => {
    const { paths } = fixture();
    const now = "2026-08-11T17:00:00.000Z";
    mutateCursorsState(paths, (current) =>
      cursorsStateSchema.parse({
        ...current,
        issueCursor: { stepId: "R3.review", gateId: "gate-3-selection", round: null },
        accepted: current.activeRoster.map((agent, index) => ({
          stepId: "R2.plan" as const,
          agent,
          round: null,
          submissionSha: String(index + 1).repeat(40),
          path: `.plans/issue-1/plan.md`,
          acceptedAt: now
        })),
        agents: Object.fromEntries(
          current.activeRoster.map((agent) => [
            agent,
            { ...current.agents[agent], stepId: "R3.review", status: "idle", actionId: null }
          ])
        ),
        updatedAt: now
      })
    );

    const mirror = new BareMirror(paths.mirror, "/origin.git", async (args) => {
      const command = args[2] ?? "";
      if (command === "show") {
        return { exitCode: 0, stdout: Buffer.from(`# plan for ${args[3] ?? ""}\n`), stderr: "" };
      }
      if (command === "rev-parse") return { exitCode: 0, stdout: Buffer.from(`${"d".repeat(40)}\n`), stderr: "" };
      return { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" };
    });
    await new CoordinatorRunLoop(paths, { mirror, tmux: null }).runTick();

    const body = readFileSync(agentRuntimePaths(paths, "claude").action, "utf8");
    expect(body).toContain("## Bound input files");
    const listed = [...body.matchAll(/: "([^"]+)"$/gm)].map((match) => match[1] as string);
    expect(listed.length).toBeGreaterThan(0);
    for (const path of listed) {
      expect(existsSync(path), path).toBe(true);
      expect(path.startsWith(paths.issueInputsRoot) || path.startsWith(paths.issueWorktreesRoot)).toBe(true);
    }
  });

  /**
   * A rejected artifact is re-issued as the same action with corrections. That
   * is the worst moment to lose the exported paths: the agent is being asked to
   * fix something, and the shim still refuses the reads the files replaced.
   */
  it.each(["R3.review", "R3.plan-ballot"] as const)("keeps the bound-input paths when %s is re-issued without leaking private corrections", async (stepId) => {
    const { paths } = fixture();
    const now = "2026-08-11T17:00:00.000Z";
    mutateCursorsState(paths, (current) =>
      cursorsStateSchema.parse({
        ...current,
        issueCursor: { stepId, gateId: "gate-3-selection", round: null },
        accepted: current.activeRoster.map((agent, index) => ({
          stepId: "R2.plan" as const,
          agent,
          round: null,
          submissionSha: String(index + 1).repeat(40),
          path: ".plans/issue-1/plan.md",
          acceptedAt: now
        })),
        agents: Object.fromEntries(
          current.activeRoster.map((agent) => [
            agent,
            { ...current.agents[agent], stepId, status: "idle", actionId: null }
          ])
        ),
        updatedAt: now
      })
    );
    const mirror = new BareMirror(paths.mirror, "/origin.git", async (args) => {
      const command = args[2] ?? "";
      if (command === "show") return { exitCode: 0, stdout: Buffer.from("# a plan\n"), stderr: "" };
      if (command === "rev-parse") return { exitCode: 0, stdout: Buffer.from(`${"d".repeat(40)}\n`), stderr: "" };
      return { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" };
    });
    const messages: string[] = [], verbose: string[] = [];
    const loop = new CoordinatorRunLoop(paths, { mirror, tmux: null,
      log: (message) => messages.push(message), verbose: (message) => verbose.push(message) });
    await loop.runTick();

    const actionPath = agentRuntimePaths(paths, "claude").action;
    const first = readFileSync(actionPath, "utf8");
    expect(first).toContain("## Bound input files");

    // Private parse failures can contain ballot values, unlike public Git corrections.
    if (stepId === "R3.plan-ballot") {
      const actionId = readCursorsState(paths).agents.claude!.actionId!;
      writeAgentResponse(agentResponsePath(paths, "claude", actionId), paths.issueRoot,
        { actionId, choice: "private-choice", rationale: "Private rationale." });
      writeFileSync(agentRuntimePaths(paths, "claude").complete, `response ${actionId}\n`);
    } else {
      writeFileSync(agentRuntimePaths(paths, "claude").complete, "not-a-sha\n");
    }
    await loop.runTick();

    const reissued = readFileSync(actionPath, "utf8");
    expect(reissued).toContain("Correct these outstanding items");
    expect(reissued).toContain("## Bound input files");
    if (stepId === "R3.plan-ballot") {
      expect(reissued).toContain("choice private-choice is not eligible");
      expect(verbose.join("\n")).toContain("1 validation finding(s); see its task file");
      expect([...messages, ...verbose].join("\n")).not.toMatch(/private-choice|Private rationale/);
    }
    const boundPaths = [...reissued.matchAll(/^- .*: "([^"]+)"$/gm)].map((match) => match[1] as string);
    expect(boundPaths.length).toBeGreaterThan(0);
    for (const path of boundPaths) {
      expect(existsSync(path), path).toBe(true);
    }
  });

  /**
   * A packet is content-addressed and handed to every agent on the step as
   * verified peer input. Checking only that a file is present would let one
   * whose bytes were replaced be served under a pin that still looks right.
   */
  it("rebuilds a packet whose recorded digest no longer matches its bytes", async () => {
    const { paths } = fixture();
    const inputs = [
      { agent: "claude", commitSha: "8".repeat(40), path: ".plans/issue-1/plan.md", kind: "plan" }
    ];
    const mirror = {
      readBlob: async () => "the real plan\n",
      materializeWorktree: async () => undefined,
      removeWorktree: async () => undefined
    };

    const first = await materializeBoundInputs({ mirror, paths, inputs });
    const entry = first.entries[0] as { localPath: string; sha256: string };

    // Tamper: same path, different bytes.
    chmodSync(entry.localPath, 0o600);
    writeFileSync(entry.localPath, "substituted\n");

    const second = await materializeBoundInputs({ mirror, paths, inputs });
    expect(second.omitted.join(" ")).toContain("failed validation and was rebuilt");
    expect(readFileSync(entry.localPath, "utf8")).toBe("the real plan\n");
    expect(second.entries[0]?.sha256).toBe(entry.sha256);
  });

  /**
   * `<agent>-<sha8>` is not a unique function of the pin. Reusing on the path
   * alone lets an action cite one commit and point every reader at another
   * tree, with nothing in the action looking wrong.
   */
  it("replaces a worktree whose checkout does not match the bound pin", async () => {
    const { paths } = fixture();
    const pin = "9".repeat(40);
    const created: string[] = [];
    const removed: string[] = [];
    const mirror = {
      readBlob: async () => null,
      materializeWorktree: async (target: string, sha: string) => {
        created.push(sha);
        mkdirSync(target, { recursive: true });
        execFileSync("git", ["init", "-q", target]);
        writeFileSync(join(target, "marker"), sha);
      },
      removeWorktree: async (target: string) => {
        removed.push(target);
      }
    };
    const inputs = [{ agent: "claude", commitSha: pin, path: ".signals/x.json", kind: "implementation" }];

    const first = await materializeBoundInputs({ mirror, paths, inputs });
    const localPath = first.worktrees[0]?.localPath as string;
    expect(existsSync(localPath)).toBe(true);
    // The stub tree's HEAD is not the pin, which is exactly the collision shape:
    // the directory exists and holds the wrong commit.
    const second = await materializeBoundInputs({ mirror, paths, inputs });
    expect(removed).toEqual([localPath]);
    expect(created).toEqual([pin, pin]);
    expect(second.worktrees[0]?.localPath).toBe(localPath);
  });

  it("leaves nothing to materialize for a step that binds no artifacts", async () => {
    const { paths } = fixture();
    const mirror = readingMirror();
    const result = await materializeBoundInputs({ mirror, paths, inputs: [] });
    expect(result).toMatchObject({ inputSetHash: null, packetDir: null, entries: [], worktrees: [] });
    expect(mirror.calls).toEqual([]);
  });
});

describe("coordinator-resolved change scope", () => {
  const pinnedInputs = (pins: readonly [string, string][]) =>
    pins.map(([agent, commitSha]) => ({
      agent,
      commitSha,
      path: `.signals/issue-1/implementation-ready-${agent}.json`,
      kind: "implementation"
    }));

  const countingMirror = (paths: readonly string[]) => {
    const calls: string[] = [];
    return {
      calls,
      changedPaths: async (base: string, tip: string) => {
        calls.push(`${base}..${tip}`);
        return [...paths];
      }
    };
  };

  it("resolves one entry per pinned input", async () => {
    const { paths } = fixture();
    const start = readStartState(paths);
    const mirror = countingMirror(["src/b.ts", "src/a.ts"]);
    const scope = await resolveChangeScope(
      mirror,
      start,
      pinnedInputs([
        ["claude", "1".repeat(40)],
        ["codex", "2".repeat(40)]
      ])
    );
    expect(scope.map((entry) => entry.agent)).toEqual(["claude", "codex"]);
    expect(scope[0]?.paths).toEqual(["src/a.ts", "src/b.ts"]);
    expect(scope[0]?.truncated).toBe(false);
  });

  /**
   * The whole point of resolving centrally: four agents comparing the same pins
   * must cost one diff per pin, not one per agent per pin.
   */
  it("reads each distinct pin once even when several inputs share it", async () => {
    const { paths } = fixture();
    const start = readStartState(paths);
    const mirror = countingMirror(["src/a.ts"]);
    const shared = "3".repeat(40);
    await resolveChangeScope(
      mirror,
      start,
      pinnedInputs([
        ["claude", shared],
        ["codex", shared],
        ["cursor", "4".repeat(40)]
      ])
    );
    expect(mirror.calls).toEqual([`${start.baselineSha}..${shared}`, `${start.baselineSha}..${"4".repeat(40)}`]);
  });

  it("does no git work for a step with no pinned inputs", async () => {
    const { paths } = fixture();
    const mirror = countingMirror(["src/a.ts"]);
    const scope = await resolveChangeScope(mirror, readStartState(paths), [
      { agent: "claude", commitSha: "5".repeat(40), path: ".plans/issue-1/plan.md", kind: "plan" }
    ]);
    expect(scope).toEqual([]);
    expect(mirror.calls).toEqual([]);
  });

  it("caps a large diff and marks it truncated", async () => {
    const { paths } = fixture();
    const many = Array.from({ length: CHANGE_SCOPE_PATH_LIMIT + 5 }, (_, index) =>
      `src/f${String(index).padStart(4, "0")}.ts`
    );
    const scope = await resolveChangeScope(countingMirror(many), readStartState(paths), pinnedInputs([["claude", "6".repeat(40)]]));
    expect(scope[0]?.paths).toHaveLength(CHANGE_SCOPE_PATH_LIMIT);
    expect(scope[0]?.truncated).toBe(true);
  });

  /**
   * Advisory scope must never be able to stall a step: an unreadable pin is
   * omitted, and the action is still prepared.
   */
  it("omits a pin whose diff cannot be read rather than failing preparation", async () => {
    const { paths } = fixture();
    const failing = {
      changedPaths: async () => {
        throw new Error("unknown revision");
      }
    };
    const scope = await resolveChangeScope(failing, readStartState(paths), pinnedInputs([["claude", "7".repeat(40)]]));
    expect(scope).toEqual([]);
  });

  /**
   * The memoisation guarantee has to hold on the failure path too. Caching only
   * successes meant four agents bound to one unreadable pin produced four
   * failing git invocations per tick — the exact per-agent repetition this
   * feature exists to remove, surviving in the branch no test covered.
   */
  it("attempts an unreadable pin once per tick, not once per input", async () => {
    const { paths } = fixture();
    let attempts = 0;
    const failing = {
      changedPaths: async () => {
        attempts += 1;
        throw new Error("unknown revision");
      }
    };
    const broken = "8".repeat(40);
    const scope = await resolveChangeScope(
      failing,
      readStartState(paths),
      pinnedInputs([
        ["claude", broken],
        ["codex", broken],
        ["cursor", broken]
      ])
    );
    expect(scope).toEqual([]);
    expect(attempts).toBe(1);
  });

  // The branch is prepared before any agent starts, but an agent that compacts
  // or restarts only has the action in front of it. It used to be told once, on
  // the first action of the run.
  it("tells every action that the branch is already checked out", () => {
    const { paths } = fixture();
    const start = readStartState(paths);
    const cursors = readCursorsState(paths);
    for (const stepId of ["R1.join", "R2.plan", "R4.implement", "R7.finalize"] as const) {
      const order = buildOrder(paths, start, cursors, "claude", stepId, null);
      const raw = renderAction(order);
      expect(raw.split("Stay on the prepared branch").length - 1, stepId).toBe(1);
      expect(raw).toContain(order.branch);
      expect(order.task.includes("Containment check"), stepId).toBe(stepId === "R1.join");
    }
    for (const [id, prefix] of [["opencode", "OpenCode: "], ["custom", "Custom: "]] as const) {
      expect(buildOrder(paths, start, cursors, id, "R2.plan", null).commitPrefix).toBe(prefix);
    }
    // A restarted agent still has complete probe instructions in the protocol,
    // without making action content depend on asynchronous lifecycle evidence.
    const protocol = readFileSync(join(repoRoot, "templates/product/AGENTS.protocol.md"), "utf8");
    expect(protocol).toContain("after a restart/configuration change");
    expect(protocol).toContain("coord containment-probe --issue");
    expect(protocol).toContain("Do not repeat for every action");
  });

  it("carries configured context paths from start state into every order", () => {
    const { paths } = fixture();
    const start = { ...readStartState(paths), contextPaths: ["docs/repo-map.md"] };
    const order = buildOrder(paths, start, readCursorsState(paths), "claude", "R2.plan", null);
    expect(order.contextPaths).toEqual(["docs/repo-map.md"]);
    expect(order.changeScope).toEqual([]);
  });
});


describe("third revision closeout", () => {
  const terminalFixture = (disposition: "revise" | "escalate" | "approve" = "revise") => {
    const { paths } = fixture({ origin: "https://github.com/acme/app.git" });
    const start = readStartState(paths);
    const base = readCursorsState(paths);
    const now = base.updatedAt;
    const revision = { stepId: "R6.revise", agent: "codex", round: 3, submissionSha: "d".repeat(40),
      productPin: "e".repeat(40), path: ".signals/issue-1/revision-ready-codex-round-3.json", acceptedAt: now };
    const cursors = cursorsStateSchema.parse({ ...base,
      issueCursor: { stepId: "R6.ballot", gateId: "gate-6-consensus", round: 3 },
      accepted: [revision],
      derived: { ...base.derived, implementationSelection: {
        kind: "implementation-selection", algorithm: "plurality-active-roster-v1", inputSetHash: "b".repeat(64),
        activeRoster: base.activeRoster, inputs: [{ kind: "implementation", agent: "codex", submissionSha: "c".repeat(40),
          path: ".signals/issue-1/implementation-ready-codex.json", productPin: "f".repeat(40) }],
        decisionId: `implementation-selection:${"b".repeat(64)}`, supersedes: null, decidedAt: now,
        winner: "codex", reviser: "codex", implementationPin: "f".repeat(40)
      } },
      acceptedResponses: base.activeRoster.map((agent) => acceptedResponseFixture({ stepId: "R6.ballot", agent, round: 3,
        disposition: agent === "claude" ? disposition : "approve" })),
      ballotBatches: [publishedBallotBatchFixture({ kind: "consensus-ballot-batch", activeRoster: base.activeRoster, round: 3 })]
    });
    writeCursorsState(paths, cursors);
    const mirror = new BareMirror(paths.mirror, start.origin, async () => ({ exitCode: 0, stdout: Buffer.alloc(0), stderr: "" }));
    return { paths, start, cursors, mirror, now, revision };
  };

  it("binds comparison ballots and comparisons on revision round 1", () => {
    const { paths, start, cursors, revision, now } = terminalFixture();
    const implementation = { ...revision, stepId: "R4.implement", round: null,
      submissionSha: "c".repeat(40), productPin: "f".repeat(40), path: ".signals/issue-1/implementation-ready-codex.json" };
    const comparisons = cursors.activeRoster.map((agent) => ({ stepId: "R5.compare" as const, agent, round: null,
      submissionSha: gitShaFixture(`comparison-${agent}`), path: ".code-reviews/issue-1/comparison.md", acceptedAt: now }));
    const batch = publishedBallotBatchFixture({ kind: "comparison-ballot-batch", activeRoster: cursors.activeRoster });
    const seeded = cursorsStateSchema.parse({ ...cursors,
      accepted: [implementation, ...comparisons, { ...comparisons[0], agent: "dropped" }],
      acceptedResponses: cursors.activeRoster.map((agent) => acceptedResponseFixture({
        stepId: "R5.compare-ballot", agent, choice: "codex"
      })),
      ballotBatches: [batch]
    });
    const productInput = { kind: "implementation", agent: implementation.agent,
      commitSha: implementation.productPin, path: implementation.path };
    const reviews = comparisons.map((comparison) => ({ kind: "review", agent: comparison.agent,
      commitSha: comparison.submissionSha, path: comparison.path }));
    const expected = [productInput, ...batch.responses.map((response, index) => ({
      kind: "consensus-ballot", agent: response.agent, commitSha: batch.commitSha, path: batch.paths[index]
    })), ...reviews];
    expect(buildOrder(paths, start, seeded, "codex", "R6.revise", 1).inputs).toEqual(expected);
    expect(deriveBoundInputs(start, seeded, "R6.revise", null)).toEqual(expected);
    expect(deriveBoundInputs(start, { ...seeded, ballotBatches: [] }, "R6.revise", 1)).toEqual([productInput, ...reviews]);
    expect(deriveBoundInputs(start, { ...seeded, accepted: comparisons }, "R6.revise", 1)).toEqual([]);
  });

  it.each([2, 3])("binds the previous published ballots for revision round %s", (round) => {
    const { paths, start, cursors, revision } = terminalFixture();
    const priorRevision = { ...revision, round: round - 1,
      path: `.signals/issue-1/revision-ready-codex-round-${round - 1}.json` };
    const implementation = { ...revision, stepId: "R4.implement", round: null,
      submissionSha: "c".repeat(40), productPin: "f".repeat(40), path: ".signals/issue-1/implementation-ready-codex.json" };
    const batch = publishedBallotBatchFixture({ kind: "consensus-ballot-batch", activeRoster: cursors.activeRoster,
      round: round - 1 });
    const seeded = cursorsStateSchema.parse({ ...cursors,
      accepted: [implementation, priorRevision],
      acceptedResponses: cursors.acceptedResponses.map((response) => ({ ...response, round: round - 1 })),
      ballotBatches: [...cursors.ballotBatches, batch]
    });
    const priorInput = { kind: "prior-revision", agent: priorRevision.agent,
      commitSha: priorRevision.productPin, path: priorRevision.path };
    const order = buildOrder(paths, start, seeded, "codex", "R6.revise", round);
    expect(order.inputs).toEqual([priorInput, ...batch.responses.map((response, index) => ({
      kind: "consensus-ballot", agent: response.agent, commitSha: batch.commitSha, path: batch.paths[index]
    }))]);
    expect(deriveBoundInputs(start, { ...seeded, ballotBatches: [] }, "R6.revise", round)).toEqual([priorInput]);
    expect(deriveBoundInputs(start, seeded, "R6.revise", 1)).toEqual([{
      kind: "implementation", agent: implementation.agent, commitSha: implementation.productPin, path: implementation.path
    }]);
  });

  it.each(["revise", "escalate", "approve"] as const)("derives exact published terminal evidence for %s", (disposition) => {
    const { cursors, now, revision } = terminalFixture(disposition);
    const derived = computeConsensusDerived(cursors, 3, now)!;
    expect(derived.consensusPin).toBe(revision.productPin);
    expect(derived.algorithm).toBe(disposition === "approve" ? "unanimous-active-roster-v1" : "revision-limit-active-roster-v1");
    expect(derived.objectors).toEqual(disposition === "approve" ? undefined : ["claude"]);
    expect(computeConsensusDerived({ ...cursors, ballotBatches: [] }, 3, now)).toBeNull();
    expect(computeConsensusDerived({ ...cursors, acceptedResponses: cursors.acceptedResponses.slice(1) }, 3, now)).toBeNull();
    expect(computeConsensusDerived({ ...cursors, accepted: [] }, 3, now)).toBeNull();
    const wrongReviser = { ...cursors, accepted: [{ ...cursors.accepted[0]!, agent: "claude" }] };
    expect(computeConsensusDerived(wrongReviser, 3, now)).toBeNull();
    const staleBatch = { ...cursors, ballotBatches: [{ ...cursors.ballotBatches[0]!, responses: [] }] };
    expect(computeConsensusDerived(staleBatch, 3, now)).toBeNull();
    const earlier = cursorsStateSchema.parse({ ...cursors,
      accepted: [{ ...revision, round: 2 }],
      acceptedResponses: cursors.acceptedResponses.map((entry) => ({ ...entry, round: 2 })),
      ballotBatches: [publishedBallotBatchFixture({ kind: "consensus-ballot-batch", activeRoster: cursors.activeRoster, round: 2 })] });
    expect(computeConsensusDerived(earlier, 2, now)?.algorithm ?? null)
      .toBe(disposition === "approve" ? "unanimous-active-roster-v1" : null);
  });

  it.each(["revision-limit", "ballot-escalation"] as const)("retires a legacy %s question once without recording a human answer", async (kind) => {
    const { paths, cursors, mirror, revision } = terminalFixture("escalate");
    const question = { id: actionIdFor("codex"), kind, round: 3, allowedAnswers: ["retry", "abandon"], createdAt: cursors.updatedAt };
    writeCursorsState(paths, cursorsStateSchema.parse({ ...cursors, ownerQuestion: question }));
    expect(() => applyOwnerAnswer(paths, question.id, "retry")).toThrow(/retry cannot discard/);
    const loop = () => new CoordinatorRunLoop(paths, { mirror, tmux: null, log: () => undefined });
    const after = await loop().runTick();
    expect(after.ownerQuestion).toBeNull();
    expect(after.lastOwnerAnswer).toBeNull();
    expect(after.acceptedResponses).toEqual(cursors.acceptedResponses);
    expect(after.derived.consensus).toMatchObject({ algorithm: "revision-limit-active-roster-v1", consensusPin: revision.productPin });
    expect(after.issueCursor.stepId).toBe("R6.follow-up");
    await loop().runTick();
    expect(readJournal(paths).filter((entry) => entry.type === "owner-question-retired")).toHaveLength(1);
    expect(readJournal(paths).filter((entry) => entry.type === "owner-answer")).toHaveLength(0);
    expect(readJournal(paths).filter((entry) => entry.type === "decision-derived")).toHaveLength(1);
  });

  it("recovers journal-before-state closeout without erasing receipts or bypassing a pause", async () => {
    const { paths, cursors, mirror, now, revision } = terminalFixture();
    const record = computeConsensusDerived(cursors, 3, now)!;
    appendJournal(paths, { type: "decision-derived", details: derivedDecisionJournalDetails(record) }, now);
    const receipt = { stepId: "R6.follow-up", agent: "claude", round: 3, submissionSha: "a".repeat(40),
      path: ".signals/issue-1/follow-up-ready-claude-round-3.json", acceptedAt: now,
      followUp: { number: 2, url: "https://github.com/acme/app/issues/2", revisionCommitSha: revision.productPin } };
    writeCursorsState(paths, cursorsStateSchema.parse({ ...cursors, manualPaused: true, paused: true, accepted: [...cursors.accepted, receipt] }));
    const loop = () => new CoordinatorRunLoop(paths, { mirror, tmux: null, log: () => undefined });
    const paused = await loop().runTick();
    expect(paused.derived.consensus).toBeNull();
    mutateCursorsState(paths, (current) => setPaused(current, false));
    const recovered = await loop().runTick();
    expect(recovered.derived.consensus?.decisionId).toBe(record.decisionId);
    expect(recovered.derived.consensus?.decidedAt).toBe(now);
    expect(recovered.accepted).toContainEqual(receipt);
    expect(recovered.issueCursor.stepId).toBe("R7.finalize");
    expect(readJournal(paths).filter((entry) => entry.type === "decision-derived")).toHaveLength(1);
  });

  it("verifies follow-up issues as the GitHub account frozen into start state", async () => {
    const { paths } = fixture({ origin: "https://github.com/acme/app.git" });
    writeFileSync(paths.start, JSON.stringify({ ...readStartState(paths), githubAccount: "acct" }));
    const start = readStartState(paths);
    const calls: { argv: readonly string[]; env: NodeJS.ProcessEnv | undefined }[] = [];
    const loop = new CoordinatorRunLoop(paths, { tmux: null, log: () => undefined,
      mirror: new BareMirror(paths.mirror, start.origin, async () => ({ exitCode: 0, stdout: Buffer.alloc(0), stderr: "" })),
      processRunner: async (argv, _cwd, options) => {
        calls.push({ argv, env: options?.env });
        return argv[2] === "token" ? { exitCode: 0, stdout: "tok-acct\n", stderr: "" }
          : { exitCode: 1, stdout: "", stderr: "HTTP 401: Bad credentials" };
      } });
    type FollowUpOrder = Parameters<CoordinatorRunLoop["verifyFollowUpIssue"]>[1];
    type Observation = Parameters<CoordinatorRunLoop["verifyFollowUpIssue"]>[2];
    const observed = await loop.verifyFollowUpIssue(start, { stepId: "R6.follow-up", agent: "claude" } as FollowUpOrder, {
      agent: "claude", actionId: randomUUID(), submissionSha: "a".repeat(40), status: "satisfied", outstanding: [],
      followUpRequest: { revisionCommitSha: "e".repeat(40), followUpIssueUrl: "https://github.com/acme/app/issues/2" } as Observation["followUpRequest"]
    });
    const view = calls.find((call) => call.argv[1] === "issue")!;
    expect(view.argv.slice(0, 3)).toEqual(["gh", "issue", "view"]);
    expect(view.env?.GH_TOKEN).toBe("tok-acct");
    expect(observed.status).toBe("retry");
    expect(observed.outstanding.join("\n")).toContain("GitHub authentication for acct has expired or been revoked.\nRun: coord auth login");
  });

  it.each(["outage", "pause"] as const)("preserves a receipt through %s and restart, then finalizes the same revision", async (interruption) => {
    const { paths, start, mirror, revision } = terminalFixture();
    await new CoordinatorRunLoop(paths, { mirror, tmux: null, log: () => undefined }).runTick();
    const before = readCursorsState(paths);
    const actionId = before.agents.claude!.actionId!;
    const order = buildOrder(paths, start, before, "claude", "R6.follow-up", 3, actionId);
    expect(order.inputs.filter((input) => input.kind === "consensus-ballot")).toHaveLength(2);
    const receipt = { protocolVersion: 1, issue: 1, issueSessionId: start.issueSessionId, agent: "claude", artifact: "follow-up-ready",
      actionId, inputSetHash: computeInputSetHash(order.inputs), round: 3, revisionCommitSha: revision.productPin,
      followUpIssueUrl: "https://github.com/acme/app/issues/2" };
    vi.spyOn(mirror, "fetchBranch").mockResolvedValue({ ok: true, ref: "refs/remotes/origin/issue-1/claude", tip: "a".repeat(40) });
    vi.spyOn(mirror, "isReachable").mockResolvedValue(true);
    vi.spyOn(mirror, "readBlob").mockImplementation(async (_sha, path) => path === order.requiredPath ? JSON.stringify(receipt) : null);
    const runtime = agentRuntimePaths(paths, "claude");
    writeFileSync(runtime.complete, "a".repeat(40));
    const unavailable = new CoordinatorRunLoop(paths, { mirror, tmux: null, log: () => undefined,
      processRunner: async () => {
        if (interruption === "pause") mutateCursorsState(paths, (current) => setPaused(current, true));
        return { exitCode: 1, stdout: "", stderr: "network timeout" };
      } });
    await unavailable.runTick();
    expect(readCursorsState(paths).agents.claude!.actionId).toBe(actionId);
    expect(readCursorsState(paths).accepted.filter((entry) => entry.stepId === "R6.follow-up")).toHaveLength(0);
    expect(existsSync(runtime.complete)).toBe(true);
    if (interruption === "pause") {
      expect(readCursorsState(paths).manualPaused).toBe(true);
      mutateCursorsState(paths, (current) => setPaused(current, false));
    }
    const calls: string[][] = [];
    const restored = new CoordinatorRunLoop(paths, { mirror, tmux: null, log: () => undefined,
      processRunner: async (argv) => {
        calls.push([...argv]);
        return { exitCode: 0, stderr: "", stdout: JSON.stringify({ number: 2, title: "Remaining objections", url: receipt.followUpIssueUrl,
          body: ["All remaining objections", "Related to https://github.com/acme/app/issues/1", `Revision: ${revision.productPin}`,
            `Tracking key: ${followUpKey(start.issueSessionId, "claude", revision.productPin)}`].join("\n") }) };
      } });
    const after = await restored.runTick();
    expect(after.accepted.find((entry) => entry.stepId === "R6.follow-up")?.followUp).toEqual({
      number: 2, url: receipt.followUpIssueUrl, revisionCommitSha: revision.productPin
    });
    expect(after.issueCursor.stepId).toBe("R7.finalize");
    expect(deriveBoundInputs(start, after, "R7.finalize", null)[0]?.commitSha).toBe(revision.productPin);
    expect(existsSync(runtime.complete)).toBe(false);
    await restored.runTick();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.slice(0, 3)).toEqual(["gh", "issue", "view"]);
  });

  it("drops only a late non-reviser, republishes the reduced final batch and preserves the revision with one survivor", () => {
    const { paths, start, cursors, now, revision } = terminalFixture();
    const conclusion = computeConsensusDerived(cursors, 3, now)!;
    writeCursorsState(paths, cursorsStateSchema.parse({ ...cursors,
      issueCursor: { stepId: "R6.follow-up", gateId: "gate-6-consensus", round: 3 },
      derived: { ...cursors.derived, consensus: conclusion } }));
    expect(() => dropOwnerAgent(paths, "codex")).toThrow(/authorized reviser/);
    const dropped = dropOwnerAgent(paths, "claude");
    expect(dropped.activeRoster).toEqual(["codex"]);
    expect(dropped.acceptedResponses).toEqual(cursors.acceptedResponses);
    expect(dropped.derived.implementationSelection).toEqual(cursors.derived.implementationSelection);
    expect(decide({ start, cursors: dropped })).toEqual([{ type: "publish-ballot-batch", stepId: "R6.ballot", round: 3 }]);
    const republished = { ...dropped, ballotBatches: [...dropped.ballotBatches,
      publishedBallotBatchFixture({ kind: "consensus-ballot-batch", activeRoster: ["codex"], round: 3, commitSha: "9".repeat(40) })] };
    const successor = computeConsensusDerived(republished, 3, now)!;
    expect(successor.consensusPin).toBe(revision.productPin);
    expect(successor.supersedes).toBe(conclusion.decisionId);
    expect(successor.algorithm).toBe("unanimous-active-roster-v1");
    const final = { ...republished, derived: { ...republished.derived, consensus: successor } };
    expect(decide({ start, cursors: final })).toEqual([{ type: "advance-step", from: "R6.ballot", to: "R7.finalize", round: null }]);
    expect(deriveBoundInputs(start, final, "R7.finalize", null)[0]?.commitSha).toBe(revision.productPin);
  });

  it.each([null, "https://github.com/acme/app/pull/4"])(
    "preserves checked finalization across a late drop and retries publication with stored URL %s", async (url) => {
      const { paths, start, cursors, mirror, now, revision } = terminalFixture();
      writeFileSync(paths.start, JSON.stringify({ ...start, prPolicy: "coord-merged" }));
      writeFileSync(paths.issueSnapshot, JSON.stringify({ repository: "acme/app", number: 1,
        title: "Conclude development", body: "", url: "https://github.com/acme/app/issues/1" }));
      const finalSha = "9".repeat(40);
      const finalization = { stepId: "R7.finalize", agent: "codex", round: null, submissionSha: "8".repeat(40),
        productPin: finalSha, path: ".signals/issue-1/finalization-ready-codex.json", acceptedAt: now,
        checkResults: [{ name: "check", argv: ["pnpm", "check"], exitCode: 0 }] };
      const publication = { status: "failed", finalSha, branch: "issue-1/codex-final", url,
        error: url === null ? "GitHub unavailable" : "protected branch", attempts: 1 };
      writeCursorsState(paths, cursorsStateSchema.parse({ ...cursors,
        issueCursor: { stepId: "R7.finalize", gateId: "gate-7-finalized", round: null },
        derived: { ...cursors.derived, consensus: computeConsensusDerived(cursors, 3, now) },
        accepted: [...cursors.accepted, finalization, { stepId: "R6.follow-up", agent: "claude", round: 3,
          submissionSha: "7".repeat(40), path: ".signals/issue-1/follow-up-ready-claude-round-3.json", acceptedAt: now,
          followUp: { number: 2, url: "https://github.com/acme/app/issues/2", revisionCommitSha: revision.productPin } }],
        publication }));
      const dropped = dropOwnerAgent(paths, "claude");
      expect(dropped.publication).toEqual(publication);
      expect(dropped.accepted).toContainEqual(finalization);
      const batch = publishedBallotBatchFixture({ kind: "consensus-ballot-batch", activeRoster: ["codex"], round: 3,
        commitSha: "6".repeat(40), batchId: randomUUID(), status: "pending" });
      writeCursorsState(paths, cursorsStateSchema.parse({ ...dropped, ballotBatches: [...dropped.ballotBatches, batch] }));
      const fetch = vi.spyOn(mirror, "fetchBranch").mockRejectedValue(new Error("network timeout"));
      const publish = vi.spyOn(mirror, "publishBranch").mockResolvedValue(undefined);
      const opener = vi.fn(async (input: { body: string }) => {
        expect(input.body).toContain("Remaining active agents unanimously approved revision 3");
        expect(input.body).toContain("Dropped agents: claude");
        expect(input.body).toContain("https://github.com/acme/app/issues/2");
        expect(input.body).not.toContain("not unanimous approval");
        return { url: "https://github.com/acme/app/pull/4" };
      });
      const merger = vi.fn(async () => undefined);
      const loop = () => new CoordinatorRunLoop(paths, { mirror, tmux: null, log: () => undefined,
        pullRequestOpener: opener, pullRequestMerger: merger });
      const waiting = await loop().runTick();
      expect(waiting.issueCursor.stepId).toBe("R6.ballot");
      expect(waiting.publication).toEqual(publication);
      expect(publish).not.toHaveBeenCalled();
      expect(opener).not.toHaveBeenCalled();
      expect(merger).not.toHaveBeenCalled();
      fetch.mockResolvedValue({ ok: true, ref: "refs/remotes/origin/issue-1/coordinator-evidence", tip: batch.commitSha });
      const recovered = await loop().runTick();
      expect(recovered.derived.consensus).toMatchObject({ algorithm: "unanimous-active-roster-v1", consensusPin: revision.productPin });
      expect(recovered.accepted).toContainEqual(finalization);
      expect(recovered.publication).toMatchObject({ status: "completed", finalSha, url: "https://github.com/acme/app/pull/4", attempts: 2 });
      expect(recovered.completed).toBe(true);
      expect(publish).toHaveBeenCalledExactlyOnceWith(finalSha, publication.branch);
      expect(opener).toHaveBeenCalledTimes(url === null ? 1 : 0);
      expect(merger).toHaveBeenCalledExactlyOnceWith({ url: "https://github.com/acme/app/pull/4" });
      expect(recovered.agents.codex?.actionId).toBeNull();
    }
  );
});

describe("ready-driven delivery and stall watchdog", () => {
  const editingFixture = () => {
    const f = safetyFixture("antigravity");
    f.ui.quiet = true;
    const root = mkdtempSync(join(tmpdir(), "coord-watch-clone-"));
    roots.push(root);
    git(root, "init", "-q");
    writeFileSync(join(root, "work.txt"), "base\n");
    writeFileSync(join(root, ".gitignore"), ".coord/\nignored/\n");
    git(root, "add", "work.txt", ".gitignore");
    git(root, "commit", "-qm", "baseline");
    const start = readStartState(f.paths);
    writeFileSync(f.paths.start, JSON.stringify({ ...start, agents: [{ ...start.agents[0], root }] }));
    return { ...f, root };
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
    for (let index = 0; index < 1_200; index++) {
      const dir = join(f.root, "src", "components", `module-${String(index).padStart(4, "0")}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "index.ts"), "export {};\n");
    }
    git(f.root, "add", "src");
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
    const f = editingFixture();
    const processRunner: RunLoopDependencies["processRunner"] = async (argv, cwd, options) => argv[1] === "ls-files"
      ? { exitCode: kind === "failed" ? 124 : 0, stdout: kind === "truncated" ? "x".repeat(32 * 1024 - 1) + "\0" : "", stderr: "unavailable" }
      : runArgv(argv, cwd, options);
    await f.makeLoop({ processRunner }).runTick();
    for (let minute = 0; minute < 3; minute++) { f.advance(60_000); await f.makeLoop({ processRunner }).runTick(); }
    expect(f.ui.sends).toBe(1);
    expect(readJournal(f.paths).some((event) => event.details.code === "stalled")).toBe(false);
    f.advance(60_000); await f.tick(); // complete observation establishes a new baseline
    expect(f.ui.sends).toBe(1);
    f.advance(60_000); await f.tick();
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

  it.each([
    { vendor: "codex", chrome: "• Working (3m 2s • esc to interrupt)\n› \n? for shortcuts" }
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
    f.ui.text = `• done\n› ${f.ui.sentTexts[0]}\n? for shortcuts`;
    for (let check = 0; check < 3; check++) { f.advance(60_000); await loop.runTick(); }
    expect(f.ui.sends).toBe(1);
    expect(readAgentLifecycle(f.paths).agents.codex!.action!.resentAt).not.toBeNull();
    expect(readJournal(f.paths)).toContainEqual(expect.objectContaining({ type: "nudged",
      details: expect.objectContaining({ resend: true, readiness: "pending-prompt-submitted" }) }));
  });
});
