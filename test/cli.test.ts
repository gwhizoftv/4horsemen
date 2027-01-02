import { claimRunner, currentRunner, liveRunner, observeRunner, ownsConsole, openRunnerLog, followRunner, stoppedConsole } from "../src/coordinatorRunner.js";
import * as runners from "../src/coordinatorRunner.js";
import { defaultTerminalBackend } from "../src/terminal.js";
import { resolveHookBinding } from "../src/hookPolicy.js";
import { activateCheckAdditions, recordCheckAddition, persistCheckAdditions } from "../src/checkAmendments.js";
import { coordinatorConfigSchema, StateConflictError } from "../src/state.js";
import childProcess, { execFileSync, spawnSync, spawn } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import fs, { chmodSync, copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";

import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { writeAction } from "../src/action.js";
import { automationDigestMaterial, runCli, type CliRunLoop } from "../src/cli.js";
import { remoteRequest, type RemoteOutcome, type RemoteRun } from "../src/remote.js";
import { issueIdentity } from "../src/xtermOwnerUi.js";
import { agentRuntimePaths, coordinatorLog, defaultCompletesRoot, issueRuntimePaths } from "../src/paths.js";
import { buildOrder, CoordinatorRunLoop, computeImplementationSelectionDerived, computePlanSelectionDerived, runArgv, type ProcessRunner } from "../src/runLoop.js";
import { issueCommand } from "../src/issueReport.js";
import type { TerminalInput, TerminalOutput } from "../src/interactive.js";
import {
  cursorsStateSchema,
  readConfig,
  readCursorsState,
  mutateCursorsState,
  readJournal,
  readStartState,
  writeCursorsState
} from "../src/state.js";
import { sha256 } from "../src/hash.js";
import { TmuxController } from "../src/tmux.js";
import { BareMirror } from "../src/mirror.js";
import type { OpenOwnerAgentClientsResult, TerminalAdapter, TerminalBackend } from "../src/terminal.js";
import { DOCTOR_CODES, type doctor, type DoctorReport } from "../src/doctor.js";
import { install, onboard as realOnboard, packageVersion, type onboard } from "../src/install.js";
import { OWNER_WORKSPACE_CONFIG_KEY } from "../src/workspace.js";
import { assertGrokLaunchReady, checkGrokHost } from "../src/grokSandbox.js";
import { observeAgentLifecycle, readAgentLifecycle } from "../src/agentLifecycle.js";
import { syncAgentLifecycleHooks } from "../src/agentHookSync.js";
import { effectOptions, writeAgentLauncher, writeGitWrapper } from "../src/setupWorkspace.js";
import { ingestContainmentProbe } from "../src/shellGuard.js";
import { renderGitHubIssueSnapshot } from "../src/githubIssue.js";
import { localConfigGet } from "../src/gitExec.js";
import { isPathInside } from "../src/paths.js";
import {
  CLAIM_PROBE_TIMEOUT_MS,
  observationToCommand,
  parseLinuxProcessFiles,
  parseMacProcessReply,
  processCommandAsync,
  processCommandSync
} from "../src/processIdentity.js";
import { readCopilotAccess, type CopilotAccessReader } from "../src/copilotAccess.js";
import { createServer } from "node:net";
import { plainClone } from "./support/plainClones.js";
import { addConfig, configuredWorkspace, fakeGit, generatedFiles, gitRepo, localProduct, tempDirectory, tempProject } from "./support/installFixture.js";
import { ensureBuilt, git as fixtureGit, makeLocalProduct, repoRoot, writeDeclaration, type LocalProduct } from "./support/workspaceFixture.js";
import { createHash } from "node:crypto";
import { CLEANUP_TIMEOUT, stopTmuxServers, tmuxServers } from "./support/tmuxServers.js";
import type { AcceptedResponse, BallotBatch } from "../src/state.js";

const roots: string[] = [];
const productFixtures: LocalProduct[] = [];
afterEach(async () => {
  await stopTmuxServers();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  for (const fixture of productFixtures.splice(0)) fixture.cleanup();
}, CLEANUP_TIMEOUT);

const responseDigest = (seed: string): string => createHash("sha256").update(seed, "utf8").digest("hex");
const gitSha = (seed: string): string =>
  createHash("sha256").update(`git:${seed}`, "utf8").digest("hex").slice(0, 40);
const actionIdFor = (agent: string): string => {
  const nibble = (agent.charCodeAt(0) % 10).toString();
  return `10000000-0000-4000-8000-${`${nibble}0`.padStart(12, "0")}`;
};
const acceptedResponseFixture = (input: {
  stepId: AcceptedResponse["stepId"];
  agent: string;
  choice?: string;
  disposition?: AcceptedResponse["disposition"];
  acceptedAt?: string;
  round?: number | null;
}): AcceptedResponse => {
  const actionId = actionIdFor(input.agent);
  return {
    stepId: input.stepId,
    agent: input.agent,
    actionId,
    round: input.round === undefined ? null : input.round,
    responseSha256: responseDigest(input.agent),
    rationale: "fixture rationale",
    path: `/runtime/accepted-responses/${input.agent}/${actionId}.json`,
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
  status?: BallotBatch["status"];
  createdAt?: string;
}): BallotBatch => {
  const now = input.createdAt ?? "2026-08-11T12:00:00.000Z";
  const round = input.round === undefined ? null : input.round;
  return {
    batchId: "20000000-0000-4000-8000-000000000001",
    kind: input.kind,
    round,
    inputSetHash: responseDigest("batch"),
    activeRoster: [...input.activeRoster],
    responses: input.activeRoster.map((agent) => ({
      agent,
      actionId: actionIdFor(agent),
      responseSha256: responseDigest(agent)
    })),
    paths: input.activeRoster.map((agent) =>
      input.kind === "plan-ballot-batch"
        ? `.plans/issue-1/ballot-${agent}.json`
        : input.kind === "comparison-ballot-batch"
          ? `.code-reviews/issue-1/ballot-${agent}.json`
          : `.code-reviews/issue-1/consensus-ballot-${agent}-round-${round ?? 1}.json`
    ),
    branch: "issue-1/coordinator-evidence",
    parentSha: gitSha("a"),
    commitSha: input.commitSha ?? gitSha("b"),
    status: input.status ?? "published",
    attempts: 1,
    error: null,
    supersedes: null,
    createdAt: now,
    updatedAt: now
  };
};

const installFormat4JournalFixture = (journalPath: string): void => {
  const raw = readFileSync(join(process.cwd(), "test", "support", "fixtures", "analytics-journal.jsonl"), "utf8");
  writeFileSync(
    journalPath,
    raw
      .split("\n")
      .map((line) => {
        if (line.trim() === "") return line;
        const value = JSON.parse(line) as { formatVersion?: number };
        return JSON.stringify({
          ...value,
          formatVersion: value.formatVersion === 3 ? 4 : value.formatVersion
        });
      })
      .join("\n")
  );
};

// Most cases here only need a roster, so `setup` gives its Grok seat a one-line
// stub in a folder that is not a clone. Readiness is skipped for that exact stub
// and stays real for every other launcher ("Grok launch preparation" below).
const STUB_LAUNCHER = "#!/usr/bin/env bash\n# coord-grok-launcher-v1\n";
vi.mock("../src/grokSandbox.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/grokSandbox.js")>();
  return { ...actual, assertGrokLaunchReady: (input: Parameters<typeof actual.assertGrokLaunchReady>[0]) => {
    if (readFileSync(join(input.agent.root, input.agent.launcher), "utf8") !== STUB_LAUNCHER) actual.assertGrokLaunchReady(input);
  } };
});

// Nor are those folders repositories, so nothing need start Git to learn that.
vi.mock("../src/gitExec.js", async (importOriginal) =>
  (await import("./support/plainClones.js")).withPlainClones(await importOriginal()));

const setup = () => {
  const root = mkdtempSync(join(tmpdir(), "coord-cli-"));
  roots.push(root);
  for (const agent of ["codex", "claude", "cursor"]) {
    const clone = join(root, `clone-${agent}`);
    mkdirSync(clone);
    writeFileSync(join(clone, `start-${agent}.sh`), STUB_LAUNCHER, { mode: 0o700 });
  }
  const configPath = join(root, "config.json");
  writeFileSync(
    configPath,
    JSON.stringify({
      project: "fixture",
      origin: "https://github.com/example/fixture.git",
      agents: [
        { id: "codex", root: "clone-codex", launcher: "start-codex.sh", delivery: "pull" },
        { id: "claude", root: "clone-claude", launcher: "start-claude.sh", delivery: "pull" },
        { id: "cursor", root: "clone-cursor", launcher: "start-cursor.sh", delivery: "pull" }
      ],
      branch: "issue-{issue}/{agent}",
      baseBranch: "main",
      profile: "consensus",
      maxRevisionRounds: 3,
      prPolicy: "owner-only",
      digestPaths: [],
      checks: [{ name: "check", argv: ["node", "-e", "process.exit(0)"] }],
      pollIntervalMs: 100
    })
  );
  return { root, configPath, runtime: join(root, "runtime") };
};

const fakeLoop = (paths: ReturnType<typeof issueRuntimePaths>): CliRunLoop => ({
  initializeEffects: async () => undefined,
  runTick: async () => readCursorsState(paths),
  run: async () => undefined
});

const pausedSoloIssue = async () => {
  const fixture = setup();
  const args = ["--config", fixture.configPath, "--coord-runtime", fixture.runtime];
  expect(await runCli(["start", "1", "--profile", "solo", ...args], {
    processRunner: successfulStartGit, makeRunLoop: fakeLoop, io: { stdout: () => undefined }
  })).toBe(0);
  const paths = issueRuntimePaths(fixture.runtime, 1);
  const before = readCursorsState(paths);
  writeCursorsState(paths, cursorsStateSchema.parse({ ...before, manualPaused: true, paused: true }));
  return { fixture, paths, args };
};

it.each(["numeric", "start"])("validates the config once and detects edits during a %s claim", async mode => {
  const f = setup();
  const args = [...(mode === "start" ? ["start"] : []), "1", "--config", f.configPath, "--coord-runtime", f.runtime];
  const io = { stdout: vi.fn(), stderr: vi.fn() };
  const processRunner = vi.fn(successfulStartGit);
  const original = runners.claimWorkspace;
  const claim = vi.spyOn(runners, "claimWorkspace").mockImplementationOnce((...params) => {
    const guard = original(...params);
    writeFileSync(f.configPath, readFileSync(f.configPath, "utf8").replace("fixture", "changed"));
    return guard;
  });
  const parse = vi.spyOn(coordinatorConfigSchema, "safeParse");
  try {
    expect(await runCli(args, { io, processRunner, makeRunLoop: fakeLoop })).toBe(2);
    expect(io.stderr).toHaveBeenLastCalledWith(expect.stringContaining("Workspace changed"));
    expect(processRunner).not.toHaveBeenCalled();
    expect(currentRunner(f.runtime, 1)).toBeUndefined();
    expect(parse).toHaveBeenCalledOnce();
    parse.mockClear();
    expect(await runCli(args, { io, processRunner, makeRunLoop: fakeLoop })).toBe(0);
    expect(parse).toHaveBeenCalledOnce();
  } finally { claim.mockRestore(); parse.mockRestore(); }
});

it.each([false, true])("rechecks a waiting join when start activates an adopted check (other edit %s)", async otherEdit => {
  const f = setup();
  const clone = join(f.root, "clone-codex");
  fixtureGit(clone, "init", "-q", "-b", "issue-1/codex");
  fixtureGit(clone, "add", "start-codex.sh");
  fixtureGit(clone, "commit", "-qm", "add check entry point");
  const pin = fixtureGit(clone, "rev-parse", "HEAD");
  const addition = recordCheckAddition(clone, 2, { implementationCommitSha: pin, description: "Check launcher",
    entryPointPaths: ["start-codex.sh"], commands: [{ name: "launcher", argv: ["bash", "-n", "start-codex.sh"] }] });
  persistCheckAdditions(f.configPath, [{ ...addition, activationPins: [pin] }]);
  fixtureGit(clone, "commit", "-qm", "advance baseline", "--allow-empty");
  const baseline = fixtureGit(clone, "rev-parse", "HEAD");
  const processRunner: ProcessRunner = async argv => argv.includes("ls-remote")
    ? { exitCode: 0, stdout: baseline + "\trefs/heads/main\n", stderr: "" } : successfulStartGit(argv);
  const startEffects = vi.fn(async () => {
    if (otherEdit) writeFileSync(f.configPath, JSON.stringify({ ...readConfig(f.configPath), project: "changed" }));
    return { cleanup: async () => undefined };
  });
  const io = { stdout: vi.fn(), stderr: vi.fn() };
  const options = { io, processRunner, startEffects, makeRunLoop: fakeLoop };
  const args = ["1", "--profile", "solo", "--config", f.configPath, "--coord-runtime", f.runtime];
  const result = await Promise.all([runCli(["start", ...args], options), runCli(args, options)]);
  expect(result, JSON.stringify(io.stderr.mock.calls)).toEqual([0, otherEdit ? 2 : 0]);
  if (otherEdit) expect(io.stderr).toHaveBeenLastCalledWith(expect.stringContaining("Workspace changed"));
  expect(readConfig(f.configPath).adoptedChecks?.[0]?.activationPins).toEqual([pin, baseline]);
  expect(startEffects).toHaveBeenCalledOnce();
});

it("rechecks the agent worktree binding under the start claim", async () => {
  const f = setup();
  const cwd = join(f.root, "clone-codex");
  fixtureGit(cwd, "init", "-q");
  mkdirSync(f.runtime);
  const config = readConfig(f.configPath);
  const file = join(f.runtime, "config.json");
  writeFileSync(file, JSON.stringify({ ...config, agents: config.agents.map(a => ({ ...a, root: join(f.root, a.root) })) }));
  fixtureGit(cwd, "config", "coord.workspaceConfig", file);
  fixtureGit(cwd, "config", "consensus.agentId", "codex");
  const original = runners.claimWorkspace;
  const claim = vi.spyOn(runners, "claimWorkspace").mockImplementationOnce((...params) => {
    const guard = original(...params);
    fixtureGit(cwd, "config", "consensus.agentId", "claude");
    return guard;
  });
  const io = { cwd, stdout: vi.fn(), stderr: vi.fn() };
  try {
    expect(await runCli(["start", "1"], { io, makeRunLoop: fakeLoop })).toBe(2);
    expect(io.stderr).toHaveBeenLastCalledWith(expect.stringContaining("different agent/repository"));
    expect(currentRunner(f.runtime, 1)).toBeUndefined();
  } finally { claim.mockRestore(); }
});

it.each(["start 1", "1"])("holds a fresh `coord %s --pause` before anything is ordered", async (command) => {
  const f = setup();
  const args = ["--config", f.configPath, "--coord-runtime", f.runtime, "--pause"];
  const paths = issueRuntimePaths(f.runtime, 1);
  const out: string[] = [], events: string[] = [];
  const io = { stdout: (text: string) => { out.push(text); }, stderr: (text: string) => { out.push(text); } };
  const dependencies = { io, processRunner: successfulStartGit,
    startEffects: async () => { events.push(`launch paused=${readCursorsState(paths).manualPaused}`); return { cleanup: async () => undefined }; },
    makeRunLoop: (runtime: typeof paths): CliRunLoop => ({ ...fakeLoop(runtime), reportStartup: async () => { events.push("report"); },
      runTick: async () => { events.push("tick"); return readCursorsState(runtime); }, run: async () => { events.push("run"); } }) };
  expect(await runCli([...command.split(" "), ...args], dependencies)).toBe(0);
  expect(events).toEqual(["launch paused=true", "report", ...(command === "1" ? ["run"] : [])]);
  expect(readCursorsState(paths)).toMatchObject({ manualPaused: true, paused: true });
  expect(out.join("")).toContain(command === "1" ? "press p or Space in the coord console to begin" : `${issueCommand("resume", 1, f.runtime)} --run`);
  // The flag cannot pause an issue that already exists.
  events.length = 0;
  expect(await runCli([...command.split(" "), ...args], dependencies)).toBe(2);
  expect(out.at(-1)).toContain(issueCommand("pause", 1, f.runtime));
  expect(await runCli(["resume", "--issue", "1", "--coord-runtime", f.runtime, "--run"], dependencies)).toBe(0);
  expect(readCursorsState(paths)).toMatchObject({ manualPaused: false, paused: false });
  expect(events).toEqual(["run"]);
});

it("validates the UI before workspace resolution, probes an empty host and freezes start choices", async () => {
  const fixture = setup();
  const output: string[] = [];
  const io = { cwd: fixture.root, stdout: (s: string) => output.push(s), stderr: (s: string) => output.push(s) };
  for (const command of ["1", "start", "manual", "attach", "onboard", "install"]) {
    expect(await runCli([command, "--owner-ui", "bad"], { io })).toBe(2);
    expect(output.at(-1)).toContain("--owner-ui");
  }
  expect(await runCli(["doctor", "--owner-ui", "xterm"], { io })).toBe(0);
  expect(output.at(-1)).toContain("xterm");
  expect(await runCli(["start", "1", "--profile", "solo", "--config", fixture.configPath, "--coord-runtime", fixture.runtime,
    "--owner-ui", "xterm"], { processRunner: successfulStartGit, makeRunLoop: fakeLoop, io })).toBe(0);
  expect(readStartState(issueRuntimePaths(fixture.runtime, 1)).ownerUi).toMatchObject({ kind: "xterm", fontSize: 16 });
});

const legacyWorkspace = () => {
  const f = setup();
  const workspace = join(f.runtime, "workspaces", "fixture");
  const configPath = join(workspace, "config.json");
  mkdirSync(workspace, { recursive: true });
  const config = readConfig(f.configPath);
  for (const agent of config.agents) agent.root = join(f.root, agent.root);
  writeFileSync(configPath, JSON.stringify(config));
  const paths = issueRuntimePaths(f.runtime, 2);
  mkdirSync(paths.issueRoot);
  writeFileSync(paths.start, JSON.stringify({
    formatVersion: 4, issue: 2, originalRoster: ["codex"], configPath, createdAt: new Date().toISOString()
  }));
  return { workspace, paths, configPath, outer: f.runtime };
};

it("protects a nested workspace and its legacy coordinator through start, wipe and uninstall", async () => {
  const { workspace, paths, configPath, outer } = legacyWorkspace();
  const owner = claimRunner(outer, 2, "coordinator");
  const args = ["--config", configPath];
  const remove = ["uninstall", "--project", "fixture", "--coord-runtime", outer];
  const io = { stdout: vi.fn(), stderr: vi.fn() };
  try {
    for (const command of [
      ["start", "2", ...args], ["wipe-issue", "2", "--force", ...args],
      ["start", "2", ...args, "--coord-runtime", workspace], ["reset-clones", "2", "--force", ...args],
      ["manual", ...args], ["detach", "manual", ...args], remove, [...remove, "--wipe-runtime"]
    ]) {
      expect(await runCli(command, { io })).toBe(2);
      expect(io.stderr).toHaveBeenLastCalledWith(expect.stringContaining("coord detach 2"));
      expect(currentRunner(workspace, 2)).toBeUndefined();
      expect(currentRunner(outer, 2)).toEqual(owner.row);
      expect(existsSync(configPath) && existsSync(paths.start)).toBe(true);
    }
  } finally { owner.release(); }
  expect(await runCli(["start", "2", ...args], { io })).toBe(2);
  expect(io.stderr).toHaveBeenLastCalledWith(expect.stringContaining("Runtime state already exists"));
  expect(existsSync(issueRuntimePaths(workspace, 2).issueRoot)).toBe(false);
});

it("ignores damaged outer siblings during discovery and never expands a claimed uninstall", async () => {
  const { workspace, configPath, outer } = legacyWorkspace();
  const other = join(outer, "workspaces", "other", "config.json");
  mkdirSync(join(outer, "workspaces", "other"));
  writeFileSync(other, "{}");
  const sibling = issueRuntimePaths(outer, 9);
  mkdirSync(sibling.issueRoot);
  writeFileSync(sibling.start, "{bad");
  const mailbox = defaultCompletesRoot(outer);
  mkdirSync(mailbox, { recursive: true });
  const args = ["--config", configPath];
  const io = { stdout: vi.fn(), stderr: vi.fn() };
  const owner = claimRunner(outer, 9, "coordinator");
  try {
    expect(await runCli(["manual", ...args], { io, sessionExists: async () => false,
      manualUi: async () => ({ status: "opened", count: 3 }) })).toBe(0);
    const config = readConfig(configPath);
    for (const agent of config.agents) agent.root += "-missing";
    writeFileSync(configPath, JSON.stringify(config));
    expect(await runCli(["reset-clones", "1", ...args], { io })).toBe(0);
    expect(await runCli(["uninstall", "--project", "fixture", "--coord-runtime", outer, "--wipe-runtime"], {
      io, terminalBackend: { ...defaultTerminalBackend, detachAllOwnerUiSync: () => {
        rmSync(other);
        return { killedSessions: [], closedTerminalTitles: [], terminalClose: "skipped" };
      } }
    })).toBe(0);
    expect(existsSync(workspace)).toBe(false);
    expect(currentRunner(outer, 9)).toEqual(owner.row);
    expect(readFileSync(sibling.start, "utf8")).toBe("{bad");
    expect(existsSync(mailbox)).toBe(true);
  } finally { owner.release(); }
});

it("claims the nested workspace before numeric lookup and hands over the legacy token", async () => {
  const { workspace, configPath, paths, outer } = legacyWorkspace();
  const args = ["--config", configPath];
  const io = { stdout: vi.fn(), stderr: vi.fn() };
  const guard = claimRunner(workspace, 2, "wipe");
  try {
    writeFileSync(paths.start, "{bad");
    expect(await runCli(["2", ...args], { io })).toBe(2);
    expect(io.stderr).toHaveBeenLastCalledWith(expect.stringContaining("Coordinator wipe"));
  } finally { guard.release(); }
  const options = { io, processRunner: successfulStartGit, makeRunLoop: fakeLoop };
  expect(await runCli(["start", "1", "--profile", "solo", ...args, "--coord-runtime", outer], options)).toBe(0);
  let owner: ReturnType<typeof claimRunner> | undefined;
  const terminal = Object.assign(new TmuxController(undefined, null, null, null, undefined, paths.terminalGroup), {
    hostConsole: async (issue: number, argv: string[], env: NodeJS.ProcessEnv) => {
      expect(argv).toContain(outer);
      expect(currentRunner(workspace, issue)?.purpose).toBe("start");
      owner = claimRunner(outer, issue, "coordinator", env.COORD_CLAIM_HANDOVER);
      return "%12";
    },
    remoteLink: async () => "http://localhost/report"
  });
  vi.stubEnv("TMUX_PANE", "%12");
  try {
    expect(await runCli(["1", ...args], { ...options, remoteReply: vi.fn(),
      makeRunLoop: paths => ({ ...fakeLoop(paths), restoreTerminals: async () => {} }),
      terminalBackend: { ...defaultTerminalBackend, create: () => terminal }
    }), JSON.stringify(io.stderr.mock.calls)).toBe(0);
    expect(currentRunner(workspace, 1)).toBeUndefined();
    expect(currentRunner(outer, 1)?.purpose).toBe("coordinator");
  } finally { owner?.release(); vi.unstubAllEnvs(); }
});

it("keeps a missing runtime absent after reset and guards manual detach except in dry-run", async () => {
  const f = setup();
  const config = readConfig(f.configPath);
  for (const agent of config.agents) agent.root += "-missing";
  writeFileSync(f.configPath, JSON.stringify(config));
  const args = ["--config", f.configPath, "--coord-runtime", f.runtime];
  const io = { stdout: vi.fn(), stderr: vi.fn() };
  expect(await runCli(["reset-clones", "1", ...args], { io })).toBe(0);
  expect(existsSync(f.runtime)).toBe(false);
  const detachIssue = vi.fn<TerminalBackend["detachIssue"]>().mockResolvedValue({
    killedSessions: [], closedTerminalTitles: [], terminalClose: "skipped"
  });
  const options = { io, terminalBackend: { ...defaultTerminalBackend, detachIssue } };
  const guard = claimRunner(f.runtime, null, "manual");
  try {
    expect(await runCli(["detach", "manual", ...args], options)).toBe(2);
    expect(io.stderr).toHaveBeenLastCalledWith(expect.stringContaining("Coordinator manual"));
    expect(detachIssue).not.toHaveBeenCalled();
    expect(await runCli(["detach", "manual", "--dry-run", ...args], options)).toBe(0);
    expect(detachIssue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ dryRun: true }));
  } finally { guard.release(); }
});

it("joins a start without touching its clones and guards resume, wipe and uninstall", async () => {
  const f = setup();
  const args = ["1", "--profile", "solo", "--config", f.configPath, "--coord-runtime", f.runtime];
  const paths = issueRuntimePaths(f.runtime, 1);
  const page = vi.fn(async () => "http://127.0.0.1:41234/launch/" + "a".repeat(64));
  const reply = vi.fn();
  let owner: ReturnType<typeof claimRunner> | undefined;
  const hostConsole = vi.fn(async (issue: number, argv: string[], env: NodeJS.ProcessEnv) => {
    expect(argv).toContain("run");
    vi.stubEnv("TMUX_PANE", "%12");
    owner = claimRunner(f.runtime, issue, "coordinator", env.COORD_CLAIM_HANDOVER, token => openRunnerLog(paths, token));
    return "%12";
  });
  const restore = vi.fn(async () => undefined);
  const startEffects = vi.fn(async () => ({ cleanup: async () => undefined }));
  const terminalBackend = { ...defaultTerminalBackend, create: () => Object.assign(new TmuxController(undefined, null, null, null, undefined, paths.terminalGroup), {
    hostConsole, remoteLink: page, openOwnerAgentClients: () => { throw new Error("opened on server"); }
  }) };
  const options = { terminalBackend, remoteReply: reply, startEffects,
    io: { stdout: vi.fn(), stderr: vi.fn() }, processRunner: successfulStartGit,
    makeRunLoop: () => ({ ...fakeLoop(paths), restoreTerminals: restore }) };
  try {
    const [one, two] = await Promise.all([runCli(args, options), runCli(args, options)]);
    expect([one, two], JSON.stringify(options.io.stderr.mock.calls)).toEqual([0, 0]);
    expect(startEffects).toHaveBeenCalledTimes(1);
    expect(hostConsole).toHaveBeenCalledTimes(1);
    expect(reply).toHaveBeenCalledTimes(2);
    expect(restore).toHaveBeenCalledTimes(1);
    expect(currentRunner(f.runtime, 1)).toEqual(owner!.row);
    expect(() => claimRunner(f.runtime, null, "uninstall")).toThrow(/coord detach 1/);
    expect(() => claimRunner(f.runtime, 1, "wipe")).toThrow(/coord detach 1/);
    mutateCursorsState(paths, state => ({ ...state, manualPaused: true, paused: true }));
    expect(await runCli(["resume", "--issue", "1", "--coord-runtime", f.runtime, "--run"], options)).not.toBe(0);
    expect(readCursorsState(paths).manualPaused).toBe(true);
    owner!.release();
    for (const [key, purpose] of [[1, "wipe"], [null, "uninstall"]] as const) {
      const guard = claimRunner(f.runtime, key, purpose);
      try { expect(await runCli(args, options)).not.toBe(0); }
      finally { guard.release(); }
    }
    expect(restore).toHaveBeenCalledTimes(1);
    mutateCursorsState(paths, state => ({ ...state, completed: true }));
    expect(await runCli(args, options)).toBe(0);
    expect(page).toHaveBeenLastCalledWith(1, expect.any(Array), true);
    expect(hostConsole).toHaveBeenCalledTimes(1);
  } finally { owner?.release(); vi.unstubAllEnvs(); }
});

const remoteRejoin = async () => {
  const { paths, args } = await pausedSoloIssue();
  const owner = claimRunner(paths.coordRoot, 1, "coordinator");
  const url = "http://127.0.0.1:41234/launch/" + "a".repeat(64);
  const reply = vi.fn();
  const remoteLink = vi.fn<TmuxController["remoteLink"]>().mockResolvedValue(url);
  const restoreTerminals = vi.fn(async () => {});
  const terminal = Object.assign(new TmuxController(undefined, null, null, null, undefined, paths.terminalGroup), { remoteLink });
  const io = { stdout: vi.fn(), stderr: vi.fn() };
  const rejoin = () => runCli(["1", ...args], {
    io, remoteReply: reply, processRunner: successfulStartGit,
    terminalBackend: { ...defaultTerminalBackend, create: () => terminal },
    makeRunLoop: () => ({ ...fakeLoop(paths), restoreTerminals })
  });
  return { paths, url, reply, remoteLink, restoreTerminals, rejoin, io, release: owner.release };
};

const remoteCompletion = async () => {
  const { paths, args } = await pausedSoloIssue();
  const url = "http://127.0.0.1:41234/launch/" + "a".repeat(64);
  const reply = vi.fn();
  const terminal = new TmuxController(undefined, null, null, null, undefined, paths.terminalGroup);
  const link = vi.spyOn(terminal, "remoteLink").mockResolvedValue(url);
  const host = vi.spyOn(terminal, "hostConsole").mockRejectedValue(new Error("must not restart panes"));
  const detach = vi.fn<TerminalBackend["detachIssue"]>().mockResolvedValue({
    killedSessions: [], closedTerminalTitles: [], terminalClose: "skipped"
  });
  const io = { stdout: vi.fn(), stderr: vi.fn() };
  const hook = vi.fn<ProcessRunner>().mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
  const loop = new CoordinatorRunLoop(paths, { tmux: null, processRunner: hook, log: io.stdout });
  const run = vi.spyOn(loop, "run");
  const rejoin = (local = false, processRunner: ProcessRunner = successfulStartGit) => runCli(["1", ...args], {
    io, ...(local ? {} : { remoteReply: reply }), processRunner, makeRunLoop: () => loop,
    terminalBackend: { ...defaultTerminalBackend, create: () => terminal, detachIssue: detach }
  });
  const finalSha = gitSha("f");
  mutateCursorsState(paths, state => ({ ...state, completed: true, paused: false, manualPaused: false,
    publication: { ...state.publication, status: "completed", url: "https://github.com/example/fixture/pull/1", finalSha } }));
  return { paths, io, rejoin, reply, url, link, host, detach, run, hook, finalSha };
};

it.each(["missing", "pending", "interrupted"])("recovers %s remote completion hooks once under the start claim", async mode => {
  const f = await remoteCompletion();
  const start = readStartState(f.paths);
  const hooks = [{ name: "grade", argv: ["grade"] }, { name: "notify", argv: ["notify"] }];
  writeFileSync(f.paths.start, JSON.stringify({ ...start, postComplete: hooks }));
  if (mode !== "missing") mutateCursorsState(f.paths, s => ({ ...s, postComplete: [
    { name: "grade", status: mode === "pending" ? "succeeded" : "running", exitCode: null, error: null, pid: null, logPath: null },
    { name: "notify", status: "pending", exitCode: null, error: null, pid: null, logPath: null }
  ] }));
  const live = claimRunner(f.paths.coordRoot, 1, "coordinator");
  try {
    expect(await f.rejoin()).toBe(0);
    expect(f.run).not.toHaveBeenCalled();
    expect(f.detach).not.toHaveBeenCalled();
  } finally { live.release(); }
  if (mode === "interrupted") {
    expect(await f.rejoin()).toBe(0);
    expect(f.detach).not.toHaveBeenCalled();
    expect(f.hook).not.toHaveBeenCalled();
    writeFileSync(join(f.paths.issueRoot, "post-complete-1.stopped"), "");
  }
  f.reply.mockClear();
  f.link.mockImplementationOnce(async () => {
    expect(currentRunner(f.paths.coordRoot, 1)?.issue).toBe(1);
    expect(currentRunner(f.paths.coordRoot, 2)).toBeUndefined();
    return f.url;
  });
  f.detach.mockImplementationOnce(async () => {
    expect(currentRunner(f.paths.coordRoot, 1)?.purpose).toBe("start");
    expect(readCursorsState(f.paths).postComplete?.at(-1)?.status).toBe("succeeded");
    expect(f.reply).not.toHaveBeenCalled();
    return { killedSessions: [], closedTerminalTitles: [], terminalClose: "skipped" };
  });
  expect(await f.rejoin(), JSON.stringify(f.io.stderr.mock.calls)).toBe(0);
  expect(f.reply).toHaveBeenCalledExactlyOnceWith(f.url);
  expect(f.link).toHaveBeenLastCalledWith(1, start.agents, true);
  expect(readCursorsState(f.paths).teardown?.exitCode).toBe(0);
  expect(await f.rejoin()).toBe(0);
  expect(f.hook.mock.calls.map(([argv]) => argv[0])).toEqual(mode === "missing" ? ["grade", "notify"] : ["notify"]);
  expect(f.host).not.toHaveBeenCalled();
  expect(f.detach).toHaveBeenCalledOnce();
  expect(currentRunner(f.paths.coordRoot, 1)).toBeUndefined();
});

it("retries a missing remote review comment without repeating finished cleanup", async () => {
  const f = await remoteCompletion();
  const comment = { finalSha: f.finalSha, id: null, warning: "offline" };
  mutateCursorsState(f.paths, s => ({ ...s, teardown: { exitCode: 0 }, finalReview: {
    authority: null, assignment: null, skipped: null, comment
  } }));
  f.run.mockImplementationOnce(async () => {
    mutateCursorsState(f.paths, s => ({ ...s, finalReview: { ...s.finalReview!, comment: { ...comment, id: 21, warning: null } } }));
  });
  expect(await f.rejoin()).toBe(0);
  expect(await f.rejoin()).toBe(0);
  expect(f.run).toHaveBeenCalledOnce();
  expect(f.detach).not.toHaveBeenCalled();
  expect(f.reply).toHaveBeenCalledTimes(2);
});

it("resumes remote teardown after publication without replaying finished work", async () => {
  const f = await remoteCompletion();
  mutateCursorsState(f.paths, s => ({ ...s, teardown: { exitCode: null } }));
  const other = claimRunner(f.paths.coordRoot, 2, "coordinator");
  try {
    expect(await f.rejoin()).toBe(0);
    expect(f.reply).toHaveBeenCalledExactlyOnceWith(f.url);
    expect(f.detach).not.toHaveBeenCalled();
    expect(readCursorsState(f.paths).teardown?.exitCode).toBeNull();
  } finally { other.release(); }
  expect(await f.rejoin()).toBe(0);
  expect(readCursorsState(f.paths).teardown).toEqual({ exitCode: 0, refused: [] });
  expect(await f.rejoin()).toBe(0);
  expect(f.detach).toHaveBeenCalledOnce();
  expect(f.run).not.toHaveBeenCalled();
  expect(f.host).not.toHaveBeenCalled();
});

it("retries a late detach without losing the previous clone refusal", async () => {
  const f = await remoteCompletion();
  const refused = [{ agent: "codex", reason: "unrelated changes" }];
  mutateCursorsState(f.paths, s => ({ ...s, teardown: { exitCode: 2, error: "late detach", refused } }));
  expect(await f.rejoin()).toBe(0);
  expect(readCursorsState(f.paths).teardown).toEqual({ exitCode: 1, refused });
  expect(await f.rejoin()).toBe(0);
  expect(f.detach).toHaveBeenCalledOnce();
});

it.each([true, false])("finishes hooks offline before claiming clones and saves deferred cleanup (local %s)", async local => {
  const f = await remoteCompletion();
  const start = readStartState(f.paths);
  writeFileSync(f.paths.start, JSON.stringify({ ...start, githubAccount: "acct", postComplete: [{ name: "grade", argv: ["grade"] }] }));
  const offline = vi.fn<ProcessRunner>(async argv => {
    if (argv[0] === "gh") throw new Error("offline");
    return successfulStartGit(argv);
  });
  const other = claimRunner(f.paths.coordRoot, 2, "coordinator");
  try {
    expect(await f.rejoin(local, offline), JSON.stringify(f.io.stderr.mock.calls)).toBe(local ? 1 : 0);
    expect(f.hook).toHaveBeenCalledOnce();
    expect(f.detach).not.toHaveBeenCalled();
    expect(readCursorsState(f.paths).teardown?.exitCode).toBeNull();
    expect(f.io.stderr).toHaveBeenLastCalledWith(expect.stringContaining("coord detach 2"));
  } finally { other.release(); }
  f.detach.mockImplementationOnce(async () => {
    expect(currentRunner(f.paths.coordRoot, 2)).toMatchObject({ issue: null, purpose: "start" });
    return { killedSessions: [], closedTerminalTitles: [], terminalClose: "skipped" };
  });
  expect(await f.rejoin(local, offline)).toBe(0);
  expect(await f.rejoin(local, offline)).toBe(0);
  expect(f.hook).toHaveBeenCalledOnce();
  expect(f.detach).toHaveBeenCalledOnce();
  expect(readCursorsState(f.paths).teardown?.exitCode).toBe(0);
  expect(offline.mock.calls.some(([argv]) => argv[0] === "gh")).toBe(false);
  expect(f.reply).toHaveBeenCalledTimes(local ? 0 : 3);
});

it("retries a local review while another issue runs, then preserves the previous clone outcome", async () => {
  const f = await remoteCompletion();
  const comment = { finalSha: f.finalSha, id: null, warning: "offline" };
  const refused = [{ agent: "codex", reason: "keep this result" }];
  mutateCursorsState(f.paths, s => ({ ...s, teardown: { exitCode: 2, refused }, finalReview: {
    authority: null, assignment: null, skipped: null, comment
  } }));
  f.run.mockImplementationOnce(async () => {
    expect(currentRunner(f.paths.coordRoot, 1)?.issue).toBe(1);
    mutateCursorsState(f.paths, s => ({ ...s, finalReview: { ...s.finalReview!, comment: { ...comment, id: 21, warning: null } } }));
  });
  const other = claimRunner(f.paths.coordRoot, 2, "coordinator");
  try {
    expect(await f.rejoin(true)).toBe(1);
    expect(f.run).toHaveBeenCalledOnce();
    expect(f.detach).not.toHaveBeenCalled();
  } finally { other.release(); }
  expect(await f.rejoin(true)).toBe(1);
  expect(readCursorsState(f.paths).teardown).toEqual({ exitCode: 1, refused });
  expect(await f.rejoin(true)).toBe(1);
  expect(f.detach).toHaveBeenCalledOnce();
  expect(f.run).toHaveBeenCalledOnce();
});

it("retries a failed live link only after completion and replies exactly once", async () => {
  const f = await remoteRejoin();
  try {
    f.remoteLink.mockRejectedValueOnce(new Error("viewer unavailable"));
    expect(await f.rejoin()).toBe(2);
    expect(f.io.stderr).toHaveBeenLastCalledWith(expect.stringContaining("viewer unavailable"));
    expect(f.remoteLink).toHaveBeenCalledOnce();
    expect(f.reply).not.toHaveBeenCalled();
    f.remoteLink.mockClear().mockImplementationOnce(async () => {
      mutateCursorsState(f.paths, s => ({ ...s, completed: true }));
      throw new Error("primary disappeared");
    });
    expect(await f.rejoin()).toBe(0);
    expect(f.remoteLink.mock.calls.map(call => call[2])).toEqual([false, true]);
    expect(f.reply).toHaveBeenCalledExactlyOnceWith(f.url);
    f.remoteLink.mockClear().mockRejectedValueOnce(new Error("report unavailable"));
    expect(await f.rejoin()).toBe(2);
    expect(f.remoteLink).toHaveBeenCalledOnce();
    expect(f.reply).toHaveBeenCalledOnce();
  } finally { f.release(); }
});

it.each(["completed", "abandoned", "active", "replaced", "wiped", "corrupt"])(
  "only falls back after remote terminal recovery fails for the same completed run (%s)", async outcome => {
    const f = await remoteRejoin();
    try {
      f.restoreTerminals.mockImplementationOnce(async () => {
        if (outcome === "replaced") {
          writeFileSync(f.paths.start, JSON.stringify({ ...readStartState(f.paths), createdAt: "2020-01-01T00:00:00.000Z" }));
        }
        mutateCursorsState(f.paths, s => ({
          ...s, completed: outcome === "completed" || outcome === "replaced", abandoned: outcome === "abandoned"
        }));
        if (outcome === "wiped") rmSync(f.paths.cursors);
        if (outcome === "corrupt") writeFileSync(f.paths.start, "{bad");
        throw new Error("terminal recovery failed");
      });
      const result = await f.rejoin();
      expect(f.restoreTerminals).toHaveBeenCalledOnce();
      if (outcome === "completed") {
        expect(result).toBe(0);
        expect(f.remoteLink).toHaveBeenCalledExactlyOnceWith(1, readStartState(f.paths).agents, true);
        expect(f.reply).toHaveBeenCalledExactlyOnceWith(f.url);
      } else {
        expect(result).toBe(2);
        expect(f.remoteLink).not.toHaveBeenCalled();
        expect(f.reply).not.toHaveBeenCalled();
        expect(f.io.stderr).toHaveBeenLastCalledWith(expect.stringContaining("terminal recovery failed"));
      }
    } finally { f.release(); }
  }
);

it.each(["ESRCH", "EPERM"])("detaches only if SIGTERM reports the coordinator already gone (%s)", async code => {
  const f = setup();
  const owner = claimRunner(f.runtime, 1, "coordinator");
  const detachIssue = vi.fn<TerminalBackend["detachIssue"]>().mockResolvedValue({
    killedSessions: [], closedTerminalTitles: [], terminalClose: "skipped"
  });
  const kill = vi.spyOn(process, "kill").mockImplementation((_pid, signal) => {
    if (signal === 0) return true;
    if (code === "ESRCH") owner.release();
    throw Object.assign(new Error(code), { code });
  });
  try {
    const result = await runCli(["detach", "1", "--config", f.configPath, "--coord-runtime", f.runtime], {
      terminalBackend: { ...defaultTerminalBackend, detachIssue }, io: { stdout: vi.fn(), stderr: vi.fn() }
    });
    expect(kill).toHaveBeenCalledWith(owner.row.pid, "SIGTERM");
    expect(result).toBe(code === "ESRCH" ? 0 : 2);
    expect(detachIssue).toHaveBeenCalledTimes(code === "ESRCH" ? 1 : 0);
  } finally { kill.mockRestore(); owner.release(); }
});

it("checks command identity even when the PID probe returns EPERM", () => {
  const root = mkdtempSync(join(tmpdir(), "coord-perm-"));
  roots.push(root);
  const owner = claimRunner(root, 1, "coordinator");
  const kill = vi.spyOn(process, "kill").mockImplementation(() => {
    throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
  });
  try {
    expect(liveRunner(owner.row)).toBe(true);
    expect(liveRunner({ ...owner.row, command: "previous coordinator" })).toBe(false);
  } finally { kill.mockRestore(); owner.release(); }
});

it("recognizes a live coordinator across caller locales with non-ASCII arguments", () => {
  const root = mkdtempSync(join(tmpdir(), "coord-josé-"));
  roots.push(root);
  const module = join(ensureBuilt(), "../coordinatorRunner.js");
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { claimRunner, currentRunner, Occupied } from ${JSON.stringify(module)};
    const root = process.argv[1];
    const owner = claimRunner(root, 1, "coordinator");
    process.env.LC_ALL = "C";
    assert.throws(() => claimRunner(root, 1, "wipe"), Occupied);
    assert.equal(currentRunner(root, 1)?.token, owner.row.token);
    owner.release();
  `, root], { env: { ...process.env, LC_ALL: "en_US.UTF-8" }, encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
});

it("identifies a child with UTF-8, tab, newline, and empty arguments, matches ps when available, and returns empty for a vanished PID", async () => {
  const root = mkdtempSync(join(tmpdir(), "coord-proc-id-"));
  roots.push(root);
  const child = spawn(
    process.execPath,
    ["-e", "process.stdin.resume()", "josé", "a\tb", "c\nd", "", "tail"],
    { stdio: ["pipe", "ignore", "ignore"] }
  );
  const exited = new Promise<void>((resolveExit) => child.once("close", () => resolveExit()));
  try {
    const pid = child.pid!;
    const syncCmd = processCommandSync(pid);
    const asyncCmd = await processCommandAsync(pid);
    expect(syncCmd).toBeTruthy();
    expect(asyncCmd).toBe(syncCmd);

    const ps = spawnSync("ps", ["-ww", "-p", String(pid), "-o", "command="], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" }
    });
    if (ps.status === 0) {
      expect(syncCmd).toBe(ps.stdout.trim());
      expect(asyncCmd).toBe(ps.stdout.trim());
    }

    const token = "11111111-2222-4333-8444-555555555555";
    const row = { issue: 1, purpose: "coordinator" as const, owner: true, token, pid, command: syncCmd!, pane: null };
    const coordDir = join(root, "coordinators");
    mkdirSync(coordDir, { recursive: true });
    writeFileSync(join(coordDir, `1-${token}.json`), JSON.stringify(row));
    expect(liveRunner(row)).toBe(true);
    expect(await observeRunner(root, 1)).toEqual(row);

    const wrong = { ...row, command: `${syncCmd} different` };
    writeFileSync(join(coordDir, `1-${token}.json`), JSON.stringify(wrong));
    expect(liveRunner(wrong)).toBe(false);
    expect(await observeRunner(root, 1)).toBeUndefined();

    child.stdin.end();
    await exited;
    expect(processCommandSync(pid)).toBe("");
    expect(await processCommandAsync(pid)).toBe("");
  } finally {
    child.stdin.end();
    await exited;
  }
});

it("distinguishes an invisible PID from an unavailable process reader for claims and observers", async () => {
  const myUid = process.getuid?.() ?? 501;
  const otherUid = myUid + 1;
  const targetPid = 42424;

  // Shared parser coverage (macOS & Linux) under EPERM and alive presence probes.
  expect(observationToCommand(parseMacProcessReply(targetPid, Buffer.from(`PROC ${targetPid} 2 ${otherUid} ${otherUid} ${targetPid} 1.0\n`), { myUid, presence: () => "eperm" }))).toBe("");
  expect(observationToCommand(parseMacProcessReply(targetPid, Buffer.from(`PROC ${targetPid} 5 ${myUid} ${myUid} ${targetPid} 1.0\n`), { myUid, presence: () => "eperm" }))).toBe("");
  expect(observationToCommand(parseMacProcessReply(targetPid, Buffer.from("SHORT 120\n"), { myUid, presence: () => "eperm" }))).toBeNull();
  expect(observationToCommand(parseMacProcessReply(targetPid, Buffer.from(`PROC ${targetPid + 1} 2 ${myUid} ${myUid} ${targetPid + 1} 1.0\n`), { myUid, presence: () => "eperm" }))).toBeNull();
  expect(observationToCommand(parseMacProcessReply(targetPid, Buffer.from(`PROC ${targetPid} 2 ${myUid} ${myUid} ${targetPid} 1.0\nNOARGS 22\n`), { myUid, presence: () => "eperm" }))).toBeNull();
  expect(observationToCommand(parseMacProcessReply(targetPid, Buffer.from("MISSING\n"), { myUid, presence: () => "alive" }))).toBeNull();

  const linuxStat = (pid: number, state: string) =>
    `${pid} (node) ${state} 1 ${pid} ${pid} 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 12345 0 0`;
  const linuxStatus = (uid: number) => `Name:\tnode\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\n`;
  expect(observationToCommand(parseLinuxProcessFiles(targetPid, { stat: linuxStat(targetPid, "S"), status: linuxStatus(otherUid), cmdline: Buffer.from("node\0"), bootId: "boot-1" }, { myUid }))).toBe("");
  expect(observationToCommand(parseLinuxProcessFiles(targetPid, { stat: linuxStat(targetPid, "Z"), status: linuxStatus(myUid), cmdline: null, bootId: "boot-1" }, { myUid }))).toBe("");
  expect(observationToCommand(parseLinuxProcessFiles(targetPid, { stat: "short", status: linuxStatus(myUid), cmdline: Buffer.from("node\0"), bootId: "boot-1" }, { myUid }))).toBeNull();
  expect(observationToCommand(parseLinuxProcessFiles(targetPid, { stat: linuxStat(targetPid + 1, "S"), status: linuxStatus(myUid), cmdline: Buffer.from("node\0"), bootId: "boot-1" }, { myUid }))).toBeNull();
  expect(observationToCommand(parseLinuxProcessFiles(targetPid, { stat: linuxStat(targetPid, "S"), status: linuxStatus(myUid), cmdline: null, bootId: "boot-1" }, { myUid }))).toBeNull();

  if (process.platform !== "darwin") return;

  const { paths, owner } = runnerFixture();
  const root = paths.coordRoot;
  const pid = owner.row.pid;
  const kill = vi.spyOn(process, "kill").mockImplementation(() => {
    throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
  });
  let mode: "other-user" | "zombie" | "short" | "noargs" | "timeout" | "missing" = "other-user";
  const observedSyncTimeouts: Array<number | undefined> = [];
  const observedAsyncTimeouts: Array<number | undefined> = [];
  const origSpawnSync = childProcess.spawnSync;
  const origExecFile = childProcess.execFile;
  const replyFor = (): { error?: NodeJS.ErrnoException; status: number | null; stdout: Buffer } => {
    if (mode === "other-user") return { status: 0, stdout: Buffer.from(`PROC ${pid} 2 ${otherUid} ${otherUid} ${pid} 1.0\n`) };
    if (mode === "zombie") return { status: 0, stdout: Buffer.from(`PROC ${pid} 5 ${myUid} ${myUid} ${pid} 1.0\n`) };
    if (mode === "short") return { status: 0, stdout: Buffer.from("SHORT 64\n") };
    if (mode === "noargs") return { status: 0, stdout: Buffer.from(`PROC ${pid} 2 ${myUid} ${myUid} ${pid} 1.0\nNOARGS 22\n`) };
    if (mode === "timeout") {
      return { error: Object.assign(new Error("timed out"), { code: "ETIMEDOUT", killed: true }), status: null, stdout: Buffer.alloc(0) };
    }
    return { error: Object.assign(new Error("missing perl"), { code: "ENOENT" }), status: null, stdout: Buffer.alloc(0) };
  };
  const spawnSpy = vi.spyOn(childProcess, "spawnSync").mockImplementation(((command: string, args?: readonly string[], options?: Record<string, unknown>) => {
    if (command === "/usr/bin/perl") {
      observedSyncTimeouts.push(options?.timeout as number | undefined);
      const reply = replyFor();
      return { pid: 0, output: [], stderr: Buffer.alloc(0), signal: null, ...reply };
    }
    return origSpawnSync(command, args as string[], options as never);
  }) as typeof childProcess.spawnSync);
  const execSpy = vi.spyOn(childProcess, "execFile").mockImplementation(((command: string, args: unknown, options: unknown, callback?: unknown) => {
    if (command === "/usr/bin/perl") {
      const opts = (typeof options === "function" ? undefined : options) as { timeout?: number } | undefined;
      const cb = (typeof options === "function" ? options : callback) as (err: Error | null, stdout: Buffer, stderr: Buffer) => void;
      observedAsyncTimeouts.push(opts?.timeout);
      const reply = replyFor();
      queueMicrotask(() => cb(reply.error ?? null, reply.stdout, Buffer.alloc(0)));
      return {} as ReturnType<typeof childProcess.execFile>;
    }
    return (origExecFile as (...params: unknown[]) => ReturnType<typeof childProcess.execFile>)(command, args, options, callback);
  }) as typeof childProcess.execFile);
  syncBuiltinESMExports();
  try {
    mode = "other-user";
    expect(liveRunner(owner.row)).toBe(false);
    expect(await observeRunner(root, 1)).toBeUndefined();

    mode = "zombie";
    expect(liveRunner(owner.row)).toBe(false);
    expect(await observeRunner(root, 1)).toBeUndefined();

    for (const keepMode of ["short", "noargs", "timeout", "missing"] as const) {
      mode = keepMode;
      expect(liveRunner(owner.row)).toBe(true);
      expect(await observeRunner(root, 1)).toEqual(owner.row);
    }

    for (const failClaimMode of ["timeout", "missing"] as const) {
      mode = failClaimMode;
      const claimRoot = mkdtempSync(join(tmpdir(), "coord-claim-fail-"));
      roots.push(claimRoot);
      expect(() => claimRunner(claimRoot, 1, "coordinator")).toThrow("Cannot identify the coordinator process.");
    }

    expect(observedSyncTimeouts.length).toBeGreaterThan(0);
    expect(observedAsyncTimeouts.length).toBeGreaterThan(0);
    expect(observedSyncTimeouts.every((timeout) => timeout === CLAIM_PROBE_TIMEOUT_MS)).toBe(true);
    expect(observedAsyncTimeouts.every((timeout) => timeout === CLAIM_PROBE_TIMEOUT_MS)).toBe(true);
  } finally {
    spawnSpy.mockRestore();
    execSpy.mockRestore();
    syncBuiltinESMExports();
    kill.mockRestore();
    owner.release();
  }
});

it("hosts a paused run on an isolated tmux server, follows redirected output and stops on q or explicit detach", async ctx => {
  if (spawnSync("tmux", ["-V"]).status) return ctx.skip();
  const { paths, args, fixture } = await pausedSoloIssue();
  // Give the stub a known foreground program and a prompt, so this test
  // exercises coordinator handover without waiting for a pending launch.
  const start = readStartState(paths);
  const agent = start.agents[0];
  agent.harnessProcess = "cat";
  writeFileSync(paths.start, JSON.stringify(start));
  writeFileSync(join(agent.root, agent.launcher), "#!/bin/sh\nprintf '› \\n'\nexec cat\n");
  const entry = ensureBuilt();
  const servers = tmuxServers();
  const bin = mkdtempSync("/tmp/coord-console-");
  roots.push(bin);
  const env: NodeJS.ProcessEnv = { ...process.env, ...servers.env("main"), PATH: `${bin}:${process.env.PATH}` };
  for (const name of ["VITEST", "COORD_ISSUE", "COORD_MANUAL", "TMUX_PANE"]) Reflect.deleteProperty(env, name);
  // A paused run is checked on GitHub. Keep that off the network.
  writeFileSync(join(bin, "gh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const tmux = (...argv: string[]) => spawnSync("tmux", ["-S", servers.path("main"), "-f", "/dev/null", ...argv], { env, encoding: "utf8" });
  expect(tmux("new-session", "-d", "-s", "sentinel").status).toBe(0);
  await servers.observe("main");
  try {
    for (const mode of ["quit", "quit-close", "detach", "crash", "complete", "abandon"]) {
      if (mode === "abandon") mutateCursorsState(paths, s => ({ ...s, completed: false, teardown: undefined }));
      let output = "";
      const child = spawn(process.execPath, [entry, "1", ...args, "--owner-ui", "none"], { cwd: fixture.root, env });
      child.stdout.on("data", text => { output += text; });
      child.stderr.on("data", text => { output += text; });
      const done = new Promise(resolve => child.once("close", resolve));
      servers.defer(async () => {
        child.kill();
        const force = setTimeout(() => child.kill("SIGKILL"), 1000);
        try { await done; } finally { clearTimeout(force); }
      });
      await expect.poll(() => child.exitCode !== null ? output : currentRunner(paths.coordRoot, 1)?.purpose,
        { timeout: 9000 }).toBe("coordinator");
      await expect.poll(() => tmux("capture-pane", "-p", "-t", "coord-1:control").stdout).toContain("coord [? help]");
      if (mode === "complete") mutateCursorsState(paths, s => ({ ...s, completed: true }));
      else if (mode === "detach") {
        const result = spawnSync(process.execPath, [entry, "detach", "1", ...args], { cwd: fixture.root, env, encoding: "utf8", timeout: 10000 });
        expect(result.status, result.stderr).toBe(0);
      } else if (mode === "crash") process.kill(currentRunner(paths.coordRoot, 1)!.pid, "SIGKILL");
      else if (mode === "abandon") {
        const result = spawnSync(process.execPath, [entry, "abandon", "--issue", "1", "--coord-runtime", paths.coordRoot],
          { cwd: fixture.root, env, encoding: "utf8", timeout: 10000 });
        expect(result.status, result.stderr).toBe(0);
      } else {
        tmux("send-keys", "-t", "coord-1:control", "q");
        await expect.poll(() => tmux("capture-pane", "-p", "-t", "coord-1:control").stdout).toContain("Also close the agents?");
        tmux("send-keys", "-t", "coord-1:control", mode === "quit" ? "Enter" : "y");
      }
      const code = await done;
      // Abandon and the coordinator's own notice of it can finish in either order.
      if (mode === "abandon") expect([0, 143], output).toContain(code);
      else expect(code, output).toBe(mode === "detach" ? 143 : mode === "crash" ? 137 : 0);
      if (mode === "quit") expect(output).toContain("The agents are still running. Close them with coord detach 1 --config");
      if (mode === "crash") {
        const status = spawnSync(process.execPath, [entry, "status", "--issue", "1", "--coord-runtime", paths.coordRoot],
          { cwd: fixture.root, env, encoding: "utf8", timeout: 10000 });
        expect(status.stderr).toContain("did not exit cleanly");
        expect(status.stderr).toContain("Resume: coord 1 --config");
        expect(tmux("has-session", "-t", "=coord-1").status).toBe(0);
        const close = /Close: coord (.*)/.exec(status.stderr)![1];
        expect(spawnSync("sh", ["-c", `'${process.execPath}' '${entry}' ${close}`], { cwd: fixture.root, env }).status).toBe(0);
      }
      if (mode === "complete") expect(output).toContain("Clone readiness:");
      expect(output).toContain("Issue 1");
      expect(currentRunner(paths.coordRoot, 1)).toBeUndefined();
      expect(tmux("has-session", "-t", "=coord-1").status === 0).toBe(mode === "quit");
      expect(tmux("has-session", "-t", "=sentinel").status).toBe(0);
    }
    expect(readCursorsState(paths).abandoned).toBe(true);
  } finally { await servers.stop(); }
}, 45000);

/** Issue 1, stopped with its session still open. Issue 2's solo run would use the same clone. */
const leftoverRun = async (paused = false) => {
  const { fixture, paths, args } = await pausedSoloIssue();
  if (!paused) mutateCursorsState(paths, state => ({ ...state, manualPaused: false, paused: false }));
  const sessions = new Set(["coord-1"]);
  const primary = { session: "coord-1", id: "$1", socket: "/tmp/test", created: "1", server: "2" };
  const detachIssue = vi.fn<TerminalBackend["detachIssue"]>().mockImplementation(async ({ issue }) => {
    const name = `coord-${issue}`;
    return { killedSessions: sessions.delete(name) ? [name] : [], closedTerminalTitles: [], terminalClose: "skipped" };
  });
  const errors: string[] = [], ran: number[] = [], attached: number[] = [];
  const choose = vi.fn<(question: string, choices: readonly string[]) => Promise<string | null>>().mockResolvedValue(null);
  const confirm = vi.fn(async () => false);
  const gh = vi.fn(async (argv: readonly string[]) => argv[1] === "issue" && argv.includes("--jq")
    ? { exitCode: 0, stdout: "CLOSED\t2999-01-01T00:00:00Z\n", stderr: "" } : { exitCode: 1, stdout: "", stderr: "" });
  /** Set when attach finds agents it must relaunch, not only views to reopen. */
  const repair: { needed: boolean; during: (step: "found" | "preflight" | "launch") => Promise<void> } = { needed: false, during: async () => {} };
  // Agent panes set COORD_ISSUE, which turns the offers off.
  const env: NodeJS.ProcessEnv = { ...process.env, COORD_ISSUE: undefined, COORD_MANUAL: undefined };
  const run = (...command: string[]) => runCli(command, {
    choose, confirm, sessionExists: async name => sessions.has(name.replace(/^=/, "")),
    io: { env, stdout: () => {}, stderr: text => errors.push(text) },
    processRunner: async argv => {
      if (argv[0] === "gh" && argv.includes("--jq")) return gh(argv);
      if (argv[0] === "gh" && argv[1] === "auth") await repair.during("preflight");
      return successfulStartGit(argv);
    },
    makeRunLoop: paths => ({ ...fakeLoop(paths), restoreTerminals: async before => {
      if (repair.needed) {
        await repair.during("found");
        await before?.();
        await repair.during("launch");
      }
      attached.push(paths.issue);
    }, run: async () => { ran.push(paths.issue); } }),
    terminalBackend: { ...defaultTerminalBackend, detachIssue, create: workspace =>
      Object.assign(defaultTerminalBackend.create(workspace), { hostConsole: undefined, primaryIdentity: async () => ({ ...primary }) }) }
  });
  const start = (...extra: string[]) => run("start", "2", "--profile", "solo", ...extra, ...args);
  const next = issueRuntimePaths(fixture.runtime, 2);
  return { fixture, paths, args, sessions, primary, detachIssue, errors, ran, attached, repair, choose, confirm, gh, run, start, next };
};
/** Leave a claim behind as a killed process would. */
const deadClaim = (root: string, purpose: "start" | "coordinator") => {
  const claim = claimRunner(root, 1, purpose);
  const file = join(root, "coordinators", `1-${claim.row.token}.json`);
  writeFileSync(file, JSON.stringify({ ...claim.row, command: "killed" }));
};

it("abandons by closing only its own agents and reporting the clones it kept", async () => {
  const f = setup();
  const args = ["--config", f.configPath, "--coord-runtime", f.runtime], paths = issueRuntimePaths(f.runtime, 1);
  expect(await runCli(["start", "1", ...args], { processRunner: successfulStartGit, makeRunLoop: fakeLoop, io: { stdout: () => {} } })).toBe(0);
  const clones = { codex: "issue-1/codex", claude: "issue-9/claude" };
  for (const [agent, branch] of Object.entries(clones)) {
    const clone = join(f.root, `clone-${agent}`);
    fixtureGit(clone, "init", "-q", "-b", branch);
    fixtureGit(clone, "add", ".");
    fixtureGit(clone, "commit", "-q", "-m", "base");
  }
  const dirty = join(f.root, "clone-codex", "work.txt");
  writeFileSync(dirty, "unfinished");
  const detachIssue = vi.fn<TerminalBackend["detachIssue"]>().mockResolvedValue({
    killedSessions: ["coord-1"], closedTerminalTitles: [], terminalClose: "skipped"
  });
  writeFileSync(coordinatorLog(paths), "kept");
  let output = "", errors = "";
  const run = (...command: string[]) => runCli([...command, "--issue", "1", "--coord-runtime", f.runtime],
    { io: { stdout: text => { output += text; }, stderr: text => { errors += text; } }, terminalBackend: { ...defaultTerminalBackend, detachIssue } });
  expect(await run("abandon")).toBe(0);
  expect(detachIssue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ issue: 1, agentIds: ["codex", "claude", "cursor"] }));
  expect(output).toMatch(/codex's clone \S+ is on issue-1\/codex with 1 uncommitted file/);
  expect(output).toMatch(/claude's clone \S+ is on issue-9\/claude\. Its work was kept/);
  expect(output.match(/coord reset-clones 1 --config/g)).toHaveLength(1);
  expect(readFileSync(dirty, "utf8")).toBe("unfinished");
  expect(readFileSync(coordinatorLog(paths), "utf8")).toBe("kept");
  for (const [agent, branch] of Object.entries(clones)) {
    expect(fixtureGit(join(f.root, `clone-${agent}`), "branch", "--show-current")).toBe(branch);
  }
  expect(readCursorsState(paths).abandoned).toBe(true);
  const journal = readJournal(paths);
  expect(await run("abandon")).toBe(0);
  expect(readJournal(paths)).toEqual(journal);
  const id = "20000000-0000-4000-8000-000000000001";
  mutateCursorsState(paths, state => ({ ...state, abandoned: false, ownerQuestion: {
    id, kind: "revision-limit", round: 1, allowedAnswers: ["abandon"], createdAt: state.updatedAt
  } }));
  // Without a coordinator, the detach claim must precede the answer itself.
  const wipe = claimRunner(f.runtime, 1, "wipe");
  try { expect(await run("answer", id, "abandon")).toBe(1); } finally { wipe.release(); }
  expect(errors).toContain(`Nothing closed. Retry coord answer '${id}' abandon --issue 1`);
  expect(readCursorsState(paths)).toMatchObject({ abandoned: false, ownerQuestion: { id } });
  expect(detachIssue).toHaveBeenCalledTimes(2);
  expect(await run("answer", id, "abandon")).toBe(0);
  expect(detachIssue).toHaveBeenCalledTimes(3);
});

it("offers to close or resume a stopped issue before starting another on its clones", async () => {
  const f = await leftoverRun();
  for (const answer of ["Leave it as it is", null]) {
    f.choose.mockResolvedValueOnce(answer);
    f.errors.length = 0;
    expect(await f.start()).toBe(2);
    expect(f.errors.join("")).toMatch(/Issue 1 still has agents open.*stopped[^]*uses the same clones \(codex\).*coord detach 1 --config/);
  }
  expect(f.detachIssue).not.toHaveBeenCalled();
  expect(existsSync(f.next.issueRoot)).toBe(false);
  // A command that is refused anyway does not even look for sessions to offer.
  const look = vi.spyOn(f.sessions, "has");
  for (const command of [["start", "1"], ["1", "--agents", "claude"]]) expect(await f.run(...command, ...f.args)).toBe(2);
  expect(look).not.toHaveBeenCalled();
  look.mockRestore();
  f.choose.mockResolvedValueOnce("Resume issue 1 instead");
  expect(await f.start()).toBe(0);
  expect(f.ran).toEqual([1]);
  expect(existsSync(f.next.issueRoot)).toBe(false);
  // Other clones can run beside it.
  expect(await f.start("--agents", "claude"), f.errors.join("")).toBe(0);
  rmSync(f.next.issueRoot, { recursive: true });
  rmSync(f.next.completesIssueRoot, { recursive: true });
  f.choose.mockResolvedValueOnce("Close its agents");
  expect(await f.start(), f.errors.join("")).toBe(0);
  expect(f.detachIssue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ issue: 1 }));
  expect(existsSync(f.next.start)).toBe(true);
  expect(readCursorsState(f.paths).abandoned).toBe(false);
});

it.each(["resumed", "replaced"])("closes nothing when the run is %s while the owner answers", async change => {
  const f = await leftoverRun();
  let live: ReturnType<typeof claimRunner> | undefined;
  const kill = vi.spyOn(process, "kill");
  f.choose.mockImplementationOnce(async () => {
    if (change === "resumed") live = claimRunner(f.paths.coordRoot, 1, "coordinator");
    else Object.assign(f.primary, { id: "$9", created: "99" });
    return "Close its agents";
  });
  try {
    expect(await f.start()).toBe(2);
    expect(f.detachIssue).not.toHaveBeenCalled();
    expect(kill.mock.calls.filter(([, signal]) => signal !== 0)).toEqual([]);
    expect(f.errors.join("")).toContain(change === "resumed" ? "is running (coordinator, pid" : "session changed while you were answering");
    if (change === "replaced") {
      // The command still does its own work when its offer closed nothing.
      deadClaim(f.paths.coordRoot, "coordinator");
      f.choose.mockImplementationOnce(async () => { f.primary.id = "$10"; return "Close its agents"; });
      expect(await f.run("attach", "1", ...f.args)).toBe(0);
      expect(f.detachIssue).not.toHaveBeenCalled();
      expect(f.attached).toEqual([1]);
    }
  } finally { kill.mockRestore(); live?.release(); }
});

it.each(["the same", "another"])("refuses to start beside a live run from %s config on the same clones, even before it has a session", async config => {
  const f = await leftoverRun();
  f.sessions.clear();
  const own = f.fixture.configPath;
  if (config === "another") {
    // Two configs can share one flat runtime root.
    f.args[1] = join(f.fixture.root, "other.json");
    copyFileSync(own, f.args[1]);
  }
  const live = claimRunner(f.paths.coordRoot, 1, "coordinator");
  try {
    expect(await f.start()).toBe(2);
    expect(f.errors.join("")).toMatch(/Issue 1 is running \(coordinator, pid \d+\) and uses the same clones \(codex\)/);
    expect(f.errors.join("")).toContain(`coord detach 1 --config '${own}'`);
    expect(existsSync(f.next.issueRoot)).toBe(false);
    expect(await f.start("--agents", "claude"), f.errors.join("")).toBe(0);
  } finally { live.release(); }
});

it("refuses to start beside a stopped session from another config on the same clones, and never closes it", async () => {
  const f = await leftoverRun();
  const own = f.fixture.configPath;
  f.args[1] = join(f.fixture.root, "other.json");
  copyFileSync(own, f.args[1]);
  expect(await f.start()).toBe(2);
  expect(f.errors.join("")).toContain("Issue 1 still has agents open (session coord-1) and uses the same clones (codex)");
  expect(f.errors.join("")).toContain(`coord detach 1 --config '${own}'`);
  expect(existsSync(f.next.issueRoot)).toBe(false);
  expect(await f.start("--agents", "claude"), f.errors.join("")).toBe(0);
  expect(f.choose).not.toHaveBeenCalled();
  expect(f.detachIssue).not.toHaveBeenCalled();
});

it.each(["codex", "claude"])("attach relaunches agents only when their clones are free (issue 2 uses %s)", async agent => {
  const f = await leftoverRun();
  f.sessions.clear();
  expect(await f.start("--agents", agent), f.errors.join("")).toBe(0);
  f.sessions.add("coord-2");
  // Reopening views launches nothing, so it is always allowed.
  expect(await f.run("attach", "1", ...f.args), f.errors.join("")).toBe(0);
  f.repair.needed = true;
  expect(await f.run("attach", "1", ...f.args)).toBe(agent === "codex" ? 2 : 0);
  expect(f.attached).toEqual(agent === "codex" ? [1] : [1, 1]);
  if (agent === "codex") expect(f.errors.join("")).toContain("Issue 2 still has agents open (session coord-2) and uses the same clones (codex)");
});

it.each([
  ["preflight", false], ["launch", false], ["launch", true]
] as const)("keeps other starts off the clones while attach relaunches agents (%s, own coordinator stops: %s)", async (step, coordinator) => {
  const f = await leftoverRun();
  f.sessions.clear();
  // Only a run with a saved account reaches GitHub during the preflight.
  if (step === "preflight") writeFileSync(f.paths.start, JSON.stringify({ ...readStartState(f.paths), githubAccount: "acct" }));
  const own = coordinator ? claimRunner(f.paths.coordRoot, 1, "coordinator") : undefined;
  let competing: number | undefined;
  f.repair.needed = true;
  f.repair.during = async at => {
    if (at !== step || competing !== undefined) return;
    own?.release();
    competing = await f.start();
  };
  try {
    // The fixture has no real GitHub access, so that preflight then fails.
    expect(await f.run("attach", "1", ...f.args)).toBe(step === "preflight" ? 2 : 0);
  } finally { own?.release(); }
  expect(competing).toBe(2);
  expect(f.errors.join("")).toMatch(/Issue 1 is running \(attach, pid \d+\) and uses the same clones \(codex\)/);
  expect(existsSync(f.next.issueRoot)).toBe(false);
  // The claim ends with the attach, whether it succeeded or failed.
  expect(await f.start(), f.errors.join("")).toBe(0);
});

it("attach launches nothing if manual mode opened after its first check", async () => {
  const f = await leftoverRun();
  f.sessions.clear();
  f.repair.needed = true;
  f.repair.during = async step => {
    if (step === "found") vi.spyOn(f.sessions, "has").mockImplementation(name => name.startsWith("coord-manual"));
  };
  expect(await f.run("attach", "1", ...f.args)).toBe(2);
  expect(f.errors.join("")).toContain("Manual mode is active for this workspace");
  expect(f.confirm).not.toHaveBeenCalled();
  expect(f.attached).toEqual([]);
});

it("does not abandon a completed run", async () => {
  const f = await leftoverRun();
  mutateCursorsState(f.paths, state => ({ ...state, completed: true }));
  const state = readCursorsState(f.paths), journal = readJournal(f.paths);
  expect(await f.run("abandon", "--issue", "1", "--coord-runtime", f.paths.coordRoot)).toBe(2);
  expect(f.errors.join("")).toMatch(/Issue 1 is already complete[^]*coord detach 1 --config/);
  expect(readCursorsState(f.paths)).toEqual(state);
  expect(readJournal(f.paths)).toEqual(journal);
  expect(f.detachIssue).not.toHaveBeenCalled();
});

it.each<[string, boolean, (paths: ReturnType<typeof issueRuntimePaths>) => void]>([
  ["a logged failure", true, paths => openRunnerLog(paths, "token").finish(2)],
  ["a dead coordinator claim", true, paths => deadClaim(paths.coordRoot, "coordinator")],
  ["a dead start claim", true, paths => deadClaim(paths.coordRoot, "start")],
  ["a logged clean exit", false, paths => openRunnerLog(paths, "token").finish(0)],
  ["a clean start", false, () => {}]
])("tells a crash from a stop: %s", async (_, crashed, leave) => {
  const f = await leftoverRun();
  leave(f.paths);
  expect(await f.run("attach", "1", ...f.args)).toBe(0);
  expect(f.errors.join("").includes("did not exit cleanly")).toBe(crashed);
  expect(f.choose).toHaveBeenCalledTimes(crashed ? 1 : 0);
  f.choose.mockClear();
  // Resuming is never blocked by the crash itself, with or without a terminal.
  expect(await f.run("1", ...f.args), f.errors.join("")).toBe(0);
  expect(f.ran).toEqual([1]);
  expect(f.choose).not.toHaveBeenCalled();
  expect(f.detachIssue).not.toHaveBeenCalled();
});

it("offers to end a paused run whose issue was closed by hand, and never ends it without a yes", async () => {
  const f = await leftoverRun(true);
  const before = readCursorsState(f.paths);
  rmSync(f.paths.agentLifecycle, { force: true });
  expect(await f.run("status", "--issue", "1", "--coord-runtime", f.paths.coordRoot)).toBe(0);
  expect(existsSync(f.paths.agentLifecycle)).toBe(false);
  expect(f.errors.join("")).toMatch(/issue 1 was closed on GitHub[^]*To end it: coord abandon --issue 1/);
  expect(f.confirm).not.toHaveBeenCalled();
  expect(await f.run("attach", "1", ...f.args)).toBe(0);
  expect(f.confirm).toHaveBeenCalledOnce();
  expect(readCursorsState(f.paths)).toEqual(before);
  f.confirm.mockImplementationOnce(async () => {
    mutateCursorsState(f.paths, state => ({ ...state, manualPaused: false, paused: false }));
    return true;
  });
  expect(await f.run("attach", "1", ...f.args)).toBe(0);
  expect(readCursorsState(f.paths).abandoned).toBe(false);
  f.gh.mockClear();
  expect(await f.run("attach", "1", ...f.args)).toBe(0);
  expect(f.gh).not.toHaveBeenCalled();
  expect(f.detachIssue).not.toHaveBeenCalled();
  mutateCursorsState(f.paths, state => ({ ...state, manualPaused: true, paused: true }));
  f.confirm.mockResolvedValueOnce(true);
  expect(await f.run("1", ...f.args)).toBe(0);
  expect(readCursorsState(f.paths).abandoned).toBe(true);
  expect(readJournal(f.paths).at(-1)).toMatchObject({ type: "abandoned", details: { reason: "issue 1 was closed on GitHub" } });
  expect(f.detachIssue).toHaveBeenCalledOnce();
  expect(f.ran).toEqual([]);
});

it.each([false, true])("records the final hosted result after SIGTERM during cleanup (late detach fails %s)", async fails => {
  const { paths } = await pausedSoloIssue();
  const parent = claimRunner(paths.coordRoot, 1, "start");
  const input: TerminalInput = new PassThrough(), output: TerminalOutput = new PassThrough();
  input.isTTY = output.isTTY = true;
  input.setRawMode = raw => { input.isRaw = raw; };
  const before = process.listenerCount("SIGTERM");
  const stopAgents = vi.fn(async () => {
    expect(currentRunner(paths.coordRoot, 1)?.purpose).toBe("coordinator");
    expect(input.isRaw).toBe(false);
    expect(process.listenerCount("SIGTERM")).toBeGreaterThan(before);
    process.emit("SIGTERM", "SIGTERM");
  });
  let attached: Promise<number> | undefined;
  let transcript = "";
  const detachIssue = vi.fn<TerminalBackend["detachIssue"]>().mockImplementation(async () => {
    expect(readFileSync(coordinatorLog(paths), "utf8")).not.toContain("[coord exit");
    mutateCursorsState(paths, s => ({ ...s, manualPaused: false, paused: false }));
    // tmux closes the client before the hosting process sees the result.
    attached = followRunner(paths, currentRunner(paths.coordRoot, 1)!, text => { transcript += text; },
      async () => {}, async () => { throw new Error("no pane"); });
    await new Promise(resolve => setTimeout(resolve, 75));
    if (fails) throw new Error("late teardown failed");
    return { killedSessions: [], closedTerminalTitles: [], terminalClose: "skipped" };
  });
  vi.stubEnv("TMUX_PANE", "%12");
  try {
    const result = runCli(["run", "--issue", "1", "--coord-runtime", paths.coordRoot], {
      terminal: { input, output },
      io: { env: { ...process.env, COORD_CLAIM_HANDOVER: parent.row.token }, stdout: () => {}, stderr: () => {} },
      terminalBackend: { ...defaultTerminalBackend, detachIssue,
        create: workspace => Object.assign(defaultTerminalBackend.create(workspace), { stopAgents }) },
      makeRunLoop: () => ({ ...fakeLoop(paths), run: async () => {
        mutateCursorsState(paths, s => ({ ...s, completed: true }));
      } })
    });
    const record = currentRunner(paths.coordRoot, 1)!;
    parent.release();
    expect(await result).toBe(fails ? 2 : 0);
    expect(currentRunner(paths.coordRoot, 1)).toBeUndefined();
    expect(stopAgents).toHaveBeenCalledOnce();
    expect(detachIssue).toHaveBeenCalledOnce();
    expect(await attached).toBe(fails ? 2 : 0);
    expect(transcript).not.toContain("Coordinator still running");
    const log = readFileSync(coordinatorLog(paths), "utf8");
    expect(log.match(/\[coord exit /g)).toHaveLength(1);
    expect(readCursorsState(paths).manualPaused).toBe(false);
    expect(readCursorsState(paths).teardown).toMatchObject(fails
      ? { exitCode: 2, error: "late teardown failed" } : { exitCode: 0, refused: [] });
    if (fails) {
      expect(transcript).toContain("late teardown failed");
      expect(log).toMatch(/coord: late teardown failed\n\n\[coord exit 2\]\n$/);
      let text = "";
      expect(await followRunner(paths, { ...record, command: "exited" }, value => { text += value; }, undefined,
        async () => { throw new Error("no pane"); })).toBe(2);
      expect(text).toContain("late teardown failed");
    } else expect(log).toMatch(/Clone readiness:[^\n]*\n\n\[coord exit 0\]\n$/);
    expect(process.listenerCount("SIGTERM")).toBe(before);
  } finally { parent.release(); vi.unstubAllEnvs(); }
});

const runnerFixture = () => {
  const root = mkdtempSync(join(tmpdir(), "coord-log-"));
  roots.push(root);
  const paths = issueRuntimePaths(root, 1);
  mkdirSync(paths.issueRoot);
  const owner = claimRunner(root, 1, "coordinator");
  const log = openRunnerLog(paths, owner.row.token);
  const dead = { ...owner.row, command: "different command" };
  return { paths, owner, log, dead };
};

it("reads bounded log suffixes for a stopped page and decodes across rotation", () => {
  const { paths, owner, log } = runnerFixture();
  const file = coordinatorLog(paths);
  log.write("x".repeat(1024 * 1024 - statSync(file).size - 1) + "雪\nBearer secret\n");
  log.finish(17);
  owner.release();
  const reads = vi.spyOn(fs, "readSync");
  const whole = vi.spyOn(fs, "readFileSync");
  syncBuiltinESMExports();
  let stopped;
  try {
    stopped = stoppedConsole(paths);
    expect(whole).not.toHaveBeenCalled();
    expect(reads.mock.calls.map(call => call[1].byteLength)).toEqual([8192, statSync(file).size]);
  } finally {
    reads.mockRestore();
    whole.mockRestore();
    syncBuiltinESMExports();
  }
  expect(stopped).toMatchObject({ stopped: true, exitCode: 17 });
  expect(stopped.output).toContain("雪\nBearer [redacted]");
  expect(stopped.output).not.toMatch(/secret|�|\[coord (log|exit)/);
  rmSync(file + ".1");
  writeFileSync(file, "legacy log\n");
  expect(stoppedConsole(paths)).toEqual({ stopped: true, exitCode: null, output: "legacy log" });
  rmSync(file);
  expect(stoppedConsole(paths)).toEqual({ stopped: false, exitCode: null, output: "" });
});

it("polls and follows without blocking ps, and rechecks the exact claim on each input", async () => {
  const { paths, owner, dead } = runnerFixture();
  const root = paths.coordRoot;
  const sync = vi.spyOn(childProcess, "spawnSync");
  syncBuiltinESMExports();
  try {
    expect(await observeRunner(root, 1)).toEqual(owner.row);
    expect(ownsConsole(root, 1, owner.row)).toBe(true);
    expect(ownsConsole(root, 1, dead)).toBe(false);
    expect(ownsConsole(root, 1, { ...owner.row, token: "stale" })).toBe(false);
    owner.release();
    expect(ownsConsole(root, 1, owner.row)).toBe(false);
    // A reused PID must still fail the asynchronous command check.
    expect(await followRunner(paths, dead, vi.fn(), undefined,
      async () => ({ code: 17, output: "stopped" }))).toBe(17);
    expect(sync.mock.calls.some(([command]) => command === "ps" || command === "/usr/bin/perl")).toBe(false);
  } finally {
    sync.mockRestore();
    syncBuiltinESMExports();
    owner.release();
  }
});

it.each(["attached", "redirected", "attach failed"])("shows redacted pane errors after logged progress (%s)", async mode => {
  const { paths, owner, log, dead } = runnerFixture();
  log.write("controls banner\n");
  owner.release();
  const attach = async () => { if (mode === "attach failed") throw new Error("lost primary"); };
  let text = "";
  const code = await followRunner(paths, dead, value => { text += value; }, mode === "redirected" ? undefined : attach,
    async () => ({ code: 17, output: "controls banner\n\x1b[31mError: uncaught failure\x1b[0m\nBearer private" }));
  expect(code).toBe(17);
  expect(text).toBe("controls banner\nError: uncaught failure\nBearer [redacted]\n");
});

it.each(["late", "attached", "redirected", "split trailer", "twice", "twice with yield", "wipe", "primary gone"])(
  "keeps the PR and UTF-8 across rotation (%s)", async mode => {
    const { paths, owner, log, dead } = runnerFixture();
    const output: string[] = [];
    const file = coordinatorLog(paths);
    const capacity = 1024 * 1024 - statSync(file).size;
    const url = "https://example.org/product/pull/42";
    const finish = async () => {
      // Split a character across two reads, then rotate on the exit line alone.
      const line = "x".repeat(65535) + "雪\n";
      const result = "\n" + url + "\n";
      log.write(line);
      if (mode === "twice with yield") await new Promise(resolve => setTimeout(resolve, 175));
      log.write("y".repeat(capacity - Buffer.byteLength(line + result)));
      log.write(result);
      expect(statSync(file).size).toBe(1024 * 1024);
      if (mode === "split trailer") log.write("z".repeat(65531));
      log.finish(7);
      expect(statSync(file + ".1").size).toBe(1024 * 1024);
      owner.release();
    };
    const redirected = mode === "redirected" || mode === "split trailer";
    const attach = vi.fn(async () => {
      if (mode.startsWith("twice")) log.write("old\n".padEnd(capacity, "a"));
      await finish();
      if (mode === "wipe") rmSync(paths.issueRoot, { recursive: true });
      if (mode === "primary gone" || mode === "late") throw new Error("Missing tmux primary");
    });
    if (mode === "late" || redirected) await finish();
    const code = await followRunner(paths, dead, text => output.push(text), redirected ? undefined : attach,
      async () => { throw new Error("lost log"); });
    expect(code).toBe(7);
    if (mode === "late") expect(attach).not.toHaveBeenCalled();
    const text = output.join("");
    expect(text.split(url)).toHaveLength(2);
    expect(text).toContain("雪");
    expect(text).not.toMatch(/�|\[coord (log|exit)/);
  });

it("streams each byte once when rotation splits a character after an initial read", async () => {
  const { paths, owner, log, dead } = runnerFixture();
  const prefix = "first\n";
  const padding = "x".repeat(1024 * 1024 - statSync(coordinatorLog(paths)).size - prefix.length - 1);
  log.write(prefix);
  let output = "";
  const code = await followRunner(paths, dead, text => { output += text; }, undefined,
    async () => { throw new Error("lost log"); }, async () => {
      expect(output).toBe(prefix);
      log.write(padding + "雪\nlast\n");
      log.finish(7);
      owner.release();
    });
  expect(code).toBe(7);
  expect(output).toBe(prefix + padding + "雪\nlast\n");
});

it.each(["running", "unstarted", "unreadable"])("returns from a voluntary detach with %s hook state", async mode => {
  const { paths } = await pausedSoloIssue();
  const owner = claimRunner(paths.coordRoot, 1, "coordinator");
  const log = openRunnerLog(paths, owner.row.token);
  writeFileSync(paths.start, JSON.stringify({ ...readStartState(paths), postComplete: [{ name: "grade", argv: ["grade"] }] }));
  mutateCursorsState(paths, s => ({ ...s, completed: true, postComplete: mode === "running" ? [
    { name: "grade", status: "running", pid: null, logPath: null, exitCode: null, error: null }
  ] : [] }));
  const output = vi.fn();
  const timeout = setTimeout(() => log.finish(2), 2000);
  try {
    expect(await followRunner(paths, owner.row, output, async () => {
      if (mode === "unreadable") writeFileSync(paths.cursors, "{bad");
    }, async () => { throw new Error("still live"); })).toBe(0);
    expect(output).toHaveBeenCalledWith(expect.stringContaining("Coordinator still running"));
  } finally { clearTimeout(timeout); owner.release(); }
});

it("restores recent output before the live rejoin hint and reports live attachment failures", async () => {
  const { paths, owner, log } = runnerFixture();
  let output = "";
  const write = (s: string) => { output += s; };
  const failed = async () => { throw new Error("Missing tmux primary"); };
  try {
    log.write("old\n" + "progress\n".repeat(99) + "latest\n");
    expect(await followRunner(paths, owner.row, write, async () => {}, failed)).toBe(0);
    expect(output).toBe("progress\n".repeat(99) + "latest\nCoordinator still running. Rejoin with coord 1.\n");
    expect(currentRunner(paths.coordRoot, 1)?.token).toBe(owner.row.token);
    await expect(followRunner(paths, owner.row, write, failed, failed)).rejects.toThrow("Missing tmux primary");
  } finally { owner.release(); }
});

it.each([[true, false], [false, false], [true, true], [false, true]])("never follows a successor during restoration or on first read (finished %s, handoff %s)", async (finished, browser) => {
  const { paths, owner, log, dead } = runnerFixture();
  let output = "";
  const write = (s: string) => { output += s; };
  const attach = vi.fn(async () => {});
  const pane = vi.fn(async () => ({ code: 0, output: "successor" }));
  const message = vi.fn(() => "handed off");
  const handoff = browser ? { message, owned: () => true, completed: () => false } : undefined;
  const replace = async () => {
    log.write("original\n");
    if (finished) log.finish(7);
    owner.release();
    const successor = claimRunner(paths.coordRoot, 1, "coordinator");
    const other = openRunnerLog(paths, successor.row.token);
    other.write("successor\n");
    other.finish(0);
    successor.release();
  };
  expect(await followRunner(paths, dead, write, attach, pane, replace, handoff)).toBe(finished ? 7 : 1);
  expect(output).toBe("original\n");
  for (const client of [attach, undefined])
    await expect(followRunner(paths, dead, write, client, pane, undefined, handoff)).rejects.toThrow("Coordinator changed");
  expect(attach).not.toHaveBeenCalled();
  expect(pane).not.toHaveBeenCalled();
  expect(message).not.toHaveBeenCalled();
  expect(output).not.toContain("successor");
});

const confirmedPage = { status: "opened", count: 1, viewer: "xterm" } as const;
const ttyStreams = (stdin = true, stdout = true) => {
  const input: TerminalInput = new PassThrough(), output: TerminalOutput = new PassThrough();
  input.isTTY = stdin;
  output.isTTY = stdout;
  return { input, output };
};

/** A saved xterm issue whose coordinator is claimed in this process instead of tmux. */
const localBrowser = async () => {
  const { paths, args } = await pausedSoloIssue();
  writeFileSync(paths.start, JSON.stringify({ ...readStartState(paths), ownerUi: "xterm" }));
  let text = "", owner: ReturnType<typeof claimRunner> | undefined, log: ReturnType<typeof openRunnerLog> | undefined;
  const claim = (handover?: string) => {
    vi.stubEnv("TMUX_PANE", "%12");
    owner = claimRunner(paths.coordRoot, 1, "coordinator", handover, token => { log = openRunnerLog(paths, token); });
    log!.write("Controls: q quit\n");
    return "%12";
  };
  const finish = (code: number) => { log!.write("last output\n"); log!.finish(code); owner!.release(); };
  const hostConsole = vi.fn(async (_issue: number, _argv: string[], env: NodeJS.ProcessEnv) => claim(env.COORD_CLAIM_HANDOVER));
  const followConsole = vi.fn<NonNullable<TerminalAdapter["followConsole"]>>().mockResolvedValue();
  const terminal: TerminalAdapter = Object.assign(new TmuxController(undefined, null, null, null, undefined, paths.terminalGroup), {
    hostConsole, followConsole, consoleExit: async () => null
  });
  const restore = vi.fn<NonNullable<CliRunLoop["restoreTerminals"]>>().mockResolvedValue(confirmedPage);
  const run = (argv = ["1", ...args], streams = ttyStreams()) => runCli(argv, {
    terminal: streams, processRunner: successfulStartGit, sessionExists: async () => false,
    io: { stdout: value => { text += value; }, stderr: value => { text += value; } },
    terminalBackend: { ...defaultTerminalBackend, create: () => terminal },
    makeRunLoop: () => ({ ...fakeLoop(paths), restoreTerminals: restore })
  });
  return { paths, args, terminal, hostConsole, followConsole, restore, run, claim, finish,
    release: () => owner!.release(), finishSoon: () => setTimeout(() => finish(7), 300), output: () => text, write: (value: string) => log!.write(value),
    end: () => { owner?.release(); vi.unstubAllEnvs(); } };
};
const handoffLine = "Coordinator running in the browser Coord tab. Stop it with coord detach 1. Reopen the page with coord attach 1.\n";

it("returns a fresh xterm launch to the shell through the default start effects", async () => {
  const f = setup();
  const paths = issueRuntimePaths(f.runtime, 1);
  const terminal = new TmuxController(undefined, null, null, null, undefined, paths.terminalGroup);
  const mirror = vi.spyOn(BareMirror.prototype, "initialize").mockResolvedValue();
  vi.spyOn(terminal, "startSession").mockResolvedValue();
  vi.spyOn(terminal, "confirmLaunch").mockResolvedValue(["codex is slow"]);
  const open = vi.spyOn(terminal, "openOwnerAgentClients").mockResolvedValue(confirmedPage);
  const follow = vi.spyOn(terminal, "followConsole").mockResolvedValue();
  let owner: ReturnType<typeof claimRunner> | undefined;
  vi.spyOn(terminal, "hostConsole").mockImplementation(async (issue, _argv, env) => {
    vi.stubEnv("TMUX_PANE", "%12");
    owner = claimRunner(f.runtime, issue, "coordinator", env.COORD_CLAIM_HANDOVER,
      token => openRunnerLog(paths, token).write("Controls: q quit\n"));
    return "%12";
  });
  let text = "";
  try {
    // Injecting a run loop would also replace the start effects under test.
    expect(await runCli(["1", "--profile", "solo", "--pause", "--owner-ui", "xterm", "--config", f.configPath, "--coord-runtime", f.runtime], {
      terminal: ttyStreams(), processRunner: successfulStartGit, sessionExists: async () => false,
      io: { stdout: value => { text += value; }, stderr: value => { text += value; } },
      terminalBackend: { ...defaultTerminalBackend, create: () => terminal }
    }), text).toBe(0);
    expect(open).toHaveBeenCalledOnce();
    expect(follow).not.toHaveBeenCalled();
    expect(text).toMatch(/codex is slow\n[^]*Coord tab/);
    expect(text.endsWith(handoffLine)).toBe(true);
    expect(text).not.toContain("Controls:");
    expect(currentRunner(f.runtime, 1)?.token).toBe(owner!.row.token);
  } finally { mirror.mockRestore(); owner?.release(); vi.unstubAllEnvs(); }
});

it.each([
  { name: "numeric" },
  { name: "run", argv: ["run", "--issue", "1"] },
  { name: "resume", argv: ["resume", "--issue", "1", "--run"] },
  { name: "rejoin", joined: true },
  { name: "rejoin without a console", joined: true, console: false },
  { name: "xterm from the workspace config", saved: undefined, configured: "xterm" },
  { name: "xterm flag over a saved terminal", saved: "terminal", flag: ["--owner-ui", "xterm"] },
  { name: "rejoin reusing an open page", joined: true, page: { ...confirmedPage, count: 0 } }
])("returns to the shell once the browser is confirmed ($name)", async scenario => {
  const { argv, joined = false, console = true, configured, flag = [], page = confirmedPage } = scenario;
  const f = await localBrowser();
  if ("saved" in scenario) {
    const start = readStartState(f.paths);
    writeFileSync(f.paths.start, JSON.stringify({ ...start, ownerUi: scenario.saved }));
    writeFileSync(start.configPath, JSON.stringify({ ...JSON.parse(readFileSync(start.configPath, "utf8")), ownerUi: configured }));
  }
  f.restore.mockResolvedValue(page);
  if (joined) f.claim();
  if (!console) f.terminal.followConsole = undefined;
  try {
    expect(await f.run(argv ? [...argv, "--coord-runtime", f.paths.coordRoot] : ["1", ...f.args, ...flag]), f.output()).toBe(0);
    expect(f.restore).toHaveBeenCalledOnce();
    expect(f.hostConsole).toHaveBeenCalledTimes(joined ? 0 : 1);
    expect(f.followConsole).not.toHaveBeenCalled();
    expect(f.output().endsWith(handoffLine)).toBe(true);
    expect(f.output()).not.toMatch(/Controls:|still running/);
    expect(currentRunner(f.paths.coordRoot, 1)?.purpose).toBe("coordinator");
  } finally { f.end(); }
});

it.each<{ name: string; page: OpenOwnerAgentClientsResult; flag?: string[] }>([
  { name: "failed", page: { status: "failed", error: "no browser", commands: [] } },
  { name: "unsupported", page: { status: "unsupported", commands: [] } },
  { name: "none", page: { status: "opened", count: 1 }, flag: ["--owner-ui", "none"] },
  { name: "terminal", page: { status: "opened", count: 1 }, flag: ["--owner-ui", "terminal"] }
])("attaches the local console without a confirmed browser ($name)", async ({ page, flag = [] }) => {
  const f = await localBrowser();
  f.restore.mockResolvedValue(page);
  try {
    for (const calls of [1, 2]) {
      expect(await f.run(["1", ...f.args, ...flag]), f.output()).toBe(0);
      expect(f.followConsole).toHaveBeenCalledTimes(calls);
    }
    expect(f.hostConsole).toHaveBeenCalledOnce();
    expect(f.followConsole).toHaveBeenLastCalledWith(1, "%12", expect.any(Function));
    expect(f.output()).not.toContain("Coord tab");
  } finally { f.end(); }
});

it.each([
  { name: "stdin redirected", streams: ttyStreams(false, true) },
  { name: "stdout redirected", streams: ttyStreams(true, false) },
  { name: "no console", streams: ttyStreams(), console: false }
])("follows the xterm log when it cannot hand off or attach ($name)", async ({ streams, console = true }) => {
  const f = await localBrowser();
  f.claim();
  if (!console) {
    f.terminal.followConsole = undefined;
    f.restore.mockResolvedValue({ status: "unsupported", commands: [] });
  }
  const timer = f.finishSoon();
  try {
    expect(await f.run(undefined, streams)).toBe(7);
    expect(f.output()).toBe("Controls: q quit\nlast output\n");
    expect(f.followConsole).not.toHaveBeenCalled();
  } finally { clearTimeout(timer); f.end(); }
});

it("prints a coordinator crash before its claim instead of handing off", async () => {
  const f = await localBrowser();
  f.hostConsole.mockResolvedValue("%12");
  f.terminal.consoleExit = async () => ({ code: 9, output: "bad launcher" });
  try {
    expect(await f.run()).toBe(9);
    expect(f.output()).toContain("Coordinator exited (9).\nbad launcher");
    expect(f.output()).not.toContain("Coord tab");
    expect(f.followConsole).not.toHaveBeenCalled();
  } finally { f.end(); }
});

type LocalBrowser = Awaited<ReturnType<typeof localBrowser>>;
const saveState = (f: LocalBrowser, change: { completed: true } | { abandoned: true }) =>
  mutateCursorsState(f.paths, s => ({ ...s, ...change }));
/** A pending hook keeps a completed coordinator alive and its teardown unfinished. */
const pendingHook = (f: LocalBrowser) =>
  writeFileSync(f.paths.start, JSON.stringify({ ...readStartState(f.paths), postComplete: [{ name: "grade", argv: ["grade"] }] }));

it.each<{ name: string; before?: (f: LocalBrowser) => void; restoring?: (f: LocalBrowser) => void }>([
  { name: "completes, page confirmed", before: pendingHook, restoring: f => { saveState(f, { completed: true }); f.finishSoon(); } },
  { name: "completes, restoration conflicts", before: pendingHook, restoring: f => {
    saveState(f, { completed: true }); f.finishSoon();
    throw new StateConflictError("Issue finished");
  } },
  { name: "completed before the rejoin", before: f => { pendingHook(f); saveState(f, { completed: true }); f.finishSoon(); } },
  { name: "is abandoned", restoring: f => { saveState(f, { abandoned: true }); f.finishSoon(); } },
  { name: "exits", restoring: f => f.finish(7) },
  { name: "is replaced", restoring: f => { f.finish(7); f.claim(); f.write("successor\n"); } },
  // The process stays alive and its log linked, so only the lost claim blocks the handoff.
  { name: "releases its claim before exiting", restoring: f => { f.release(); f.finishSoon(); } }
])("reports the joined run's exit when it ends as the browser opens ($name)", async ({ before, restoring }) => {
  const f = await localBrowser();
  f.claim();
  before?.(f);
  f.restore.mockImplementation(async () => { restoring?.(f); return confirmedPage; });
  try {
    expect(await f.run(), f.output()).toBe(7);
    expect(f.output()).toBe("Controls: q quit\nlast output\n");
    expect(f.restore).toHaveBeenCalledTimes(restoring ? 1 : 0);
    expect(f.followConsole).not.toHaveBeenCalled();
  } finally { f.end(); }
});

it.each<{ name: string; error: Error; hook?: false; restoring?: (f: LocalBrowser) => void }>([
  { name: "roster conflict", error: new StateConflictError("its roster changed") },
  // Completion must not hide an error that it did not cause.
  { name: "other error, hook pending", error: new Error("disk full"), restoring: f => saveState(f, { completed: true }) },
  { name: "other error, no hook pending", error: new Error("disk full"), hook: false, restoring: f => saveState(f, { completed: true }) },
  { name: "conflict after losing the claim", error: new StateConflictError("claim lost"), restoring: f => {
    saveState(f, { completed: true }); f.release();
  } }
])("keeps live xterm restoration errors visible ($name)", async ({ error, hook = true, restoring }) => {
  const f = await localBrowser();
  f.claim();
  if (hook) pendingHook(f);
  // A caller that wrongly follows teardown would report this success.
  let timer: NodeJS.Timeout | undefined;
  f.restore.mockImplementation(async () => {
    restoring?.(f);
    timer = setTimeout(() => f.finish(0), 300);
    throw error;
  });
  try {
    expect(await f.run()).toBe(2);
    expect(f.output()).toContain(error.message);
    expect(f.output()).not.toContain("Coord tab");
    expect(f.followConsole).not.toHaveBeenCalled();
  } finally { clearTimeout(timer); f.end(); }
});

it("stops both manual and numeric launch at a missing pin and rechecks the caller's nvm", async () => {
  const f = setup();
  const args = ["--config", f.configPath, "--coord-runtime", f.runtime];
  writeFileSync(join(f.root, "node-version"), "99.99.99");
  symlinkSync("../node-version", join(f.root, "clone-codex", ".nvmrc"));
  const manualUi = vi.fn(async () => ({ status: "opened" as const, count: 3 }));
  const messages: string[] = [];
  const options = { manualUi, makeRunLoop: fakeLoop, processRunner: successfulStartGit, io: {
    env: { ...process.env, NVM_DIR: f.root }, stdout: vi.fn(), stderr: (s: string) => messages.push(s)
  } };
  for (const key of ["manual", "1"]) {
    expect(await runCli([key, ...args], options)).not.toBe(0);
    expect(messages.at(-1)).toContain("nvm install 99.99.99");
  }
  expect(manualUi).not.toHaveBeenCalled();
  writeFileSync(join(f.root, "nvm.sh"), 'nvm() { test "$1" = use; }\n');
  expect(await runCli(["manual", ...args], options)).toBe(0);
  expect(await runCli(["1", ...args], options)).toBe(0);
});

it("attach repairs terminals for a paused issue without running or releasing it", async () => {
  const { paths, args } = await pausedSoloIssue();
  const bytes = readFileSync(paths.cursors, "utf8");
  let restored = 0;
  expect(await runCli(["attach", "1", ...args], {
    io: { stdout: () => undefined }, sessionExists: async () => false,
    makeRunLoop: () => ({ ...fakeLoop(paths), restoreTerminals: async () => { restored++; },
      run: async () => { throw new Error("attach must not run workflow"); } })
  })).toBe(0);
  expect(restored).toBe(1);
  expect(readFileSync(paths.cursors, "utf8")).toBe(bytes);
});

const baselineSha = "a".repeat(40);
const trustedSourceSha = "d".repeat(40);
const grokVersion = "grok 2.0.25 (d45bc0d81417, public 1.0.116) [unified]";
const issueSnapshot = (issue: number, body = `Body for issue ${issue}`) => ({
  repository: "example/fixture",
  number: issue,
  title: `Issue ${issue}`,
  body,
  url: `https://github.com/example/fixture/issues/${issue}`
});
const successfulStartGit = async (argv: readonly string[]) => {
  if (argv[3] === "coord-agent-maintenance") {
    if (argv[5] === "grok") return { exitCode: 0, stdout: `${grokVersion}\n`, stderr: "" };
    return { exitCode: 0, stdout: argv.at(-1) === "--version" ? `${argv.at(-2)} fixture-version\n` : "", stderr: "" };
  }
  if (argv[0] === "gh") {
    const issue = Number(argv[3]);
    const snapshot = issueSnapshot(issue);
    return {
      exitCode: 0,
      stdout: JSON.stringify({ number: snapshot.number, title: snapshot.title, body: snapshot.body, url: snapshot.url }),
      stderr: ""
    };
  }
  if (argv.includes("ls-remote")) {
    return { exitCode: 0, stdout: `${baselineSha}\trefs/heads/main\n`, stderr: "" };
  }
  if (argv.includes("rev-parse")) return { exitCode: 0, stdout: `${trustedSourceSha}\n`, stderr: "" };
  return { exitCode: 1, stdout: "", stderr: `unexpected command: ${argv.join(" ")}` };
};

describe("issue agent selection", () => {
  it.each([
    { args: ["1", "--agents", "cursor, claude"], expected: ["cursor", "claude"] },
    { args: ["1", "--agents", "grok,claude"], expected: ["cursor", "claude"] },
    { args: ["start", "1", "--profile", "solo", "--agents", "claude"], expected: ["claude"] }
  ])("launches and records only the requested agents for $args", async ({ args, expected }) => {
    const f = setup();
    const config = readFileSync(f.configPath, "utf8");
    const launched: string[] = [];
    expect(await runCli([...args, "--config", f.configPath, "--coord-runtime", f.runtime], {
      processRunner: successfulStartGit, makeRunLoop: fakeLoop, io: { stdout: () => undefined },
      startEffects: async ({ agents }) => {
        launched.push(...agents.map((agent) => agent.id));
        return { cleanup: async () => undefined };
      }
    })).toBe(0);
    const paths = issueRuntimePaths(f.runtime, 1);
    const start = readStartState(paths);
    expect(launched).toEqual(expected);
    expect(start.agents.map(({ id, root }) => [id, root])).toEqual(expected.map((id) => [id, join(f.root, `clone-${id}`)]));
    expect(start.originalRoster).toEqual(expected);
    expect(readCursorsState(paths).activeRoster).toEqual(expected);
    expect(Object.keys(start.agentVersions ?? {}).sort()).toEqual([...expected].sort());
    expect(readFileSync(f.configPath, "utf8")).toBe(config);
  });

  it.each([
    { args: ["1", "--agents", "cursor,missing"], message: "'missing' is not configured" },
    { args: ["start", "1", "--agents", "claude, claude"], message: "'claude' more than once" },
    { args: ["1", "--agents", "cursor,grok"], message: "'grok' more than once" },
    { args: ["1", "--agents", ""], message: "empty agent ID" },
    { args: ["start", "1", "--agents", "codex,,cursor"], message: "empty agent ID" },
    { args: ["1", "--profile", "solo", "--agents", "cursor,claude"], message: "solo profile requires one agent" }
  ])("rejects $args before session cleanup or startup", async ({ args, message }) => {
    const f = setup();
    const errors: string[] = [];
    const sessionExists = vi.fn(async () => true);
    const processRunner = vi.fn(successfulStartGit);
    const startEffects = vi.fn(async () => ({ cleanup: async () => undefined }));
    expect(await runCli([...args, "--config", f.configPath, "--coord-runtime", f.runtime], {
      sessionExists, processRunner, startEffects, makeRunLoop: fakeLoop, io: { stderr: (line) => errors.push(line) }
    })).toBe(2);
    expect(errors.join("")).toContain(message);
    expect(sessionExists).not.toHaveBeenCalled();
    expect(processRunner).not.toHaveBeenCalled();
    expect(startEffects).not.toHaveBeenCalled();
    expect(existsSync(issueRuntimePaths(f.runtime, 1).issueRoot)).toBe(false);
  });

  it("reports the selected workspace's configured IDs before checking who owns an existing issue", async () => {
    const owner = setup();
    const caller = setup();
    const config = readConfig(caller.configPath);
    writeFileSync(caller.configPath, JSON.stringify({ ...config, agents: config.agents.slice(1) }));
    const errors: string[] = [];
    const deps = { makeRunLoop: fakeLoop, processRunner: successfulStartGit,
      io: { stdout: () => undefined, stderr: (line: string) => errors.push(line) } };
    const runtime = ["--coord-runtime", owner.runtime];
    expect(await runCli(["start", "1", "--config", owner.configPath, ...runtime], deps)).toBe(0);
    expect(await runCli(["1", "--agents", "missing", "--config", caller.configPath, ...runtime], deps)).toBe(2);
    expect(errors.join("")).toContain(`'missing' is not configured in ${caller.configPath}. Choose from claude, cursor.`);
  });

  it("resumes the original selection exactly once after a drop and a change to the default profile", async () => {
    const f = setup();
    const workspace = ["--config", f.configPath, "--coord-runtime", f.runtime];
    const io = { stdout: () => undefined };
    const deps = { io, processRunner: successfulStartGit, makeRunLoop: fakeLoop };
    expect(await runCli(["start", "1", "--agents", "cursor,claude", ...workspace], deps)).toBe(0);
    const paths = issueRuntimePaths(f.runtime, 1);
    const before = readFileSync(paths.start, "utf8");
    expect(await runCli(["drop", "claude", "--issue", "1", "--coord-runtime", f.runtime], deps)).toBe(0);
    const config = JSON.parse(readFileSync(f.configPath, "utf8"));
    writeFileSync(f.configPath, JSON.stringify({ ...config, profile: "solo" }));

    const processRunner = vi.fn(successfulStartGit);
    for (const selection of [[], ["--agents", "cursor,claude"], ["--agents", "grok,claude"]]) {
      const run = vi.fn(async () => undefined);
      expect(await runCli(["1", ...selection, ...workspace], {
        io, processRunner, makeRunLoop: (p) => ({ ...fakeLoop(p), run })
      })).toBe(0);
      expect(run).toHaveBeenCalledTimes(1);
    }
    const sessionExists = vi.fn(async () => true);
    const makeRunLoop = vi.fn(fakeLoop);
    for (const list of ["cursor", "claude,cursor"]) {
      const errors: string[] = [];
      expect(await runCli(["1", "--agents", list, ...workspace], {
        sessionExists, processRunner, makeRunLoop, io: { stderr: (line) => errors.push(line) }
      })).toBe(2);
      expect(errors.join("")).toContain("Issue 1 started with agents cursor, claude. Use coord 1 to resume");
    }
    expect(sessionExists).not.toHaveBeenCalled();
    expect(makeRunLoop).not.toHaveBeenCalled();
    expect(processRunner).not.toHaveBeenCalled();
    expect(readCursorsState(paths).activeRoster).toEqual(["cursor"]);
    expect(readFileSync(paths.start, "utf8")).toBe(before);
  });
});

describe("fresh-start agent maintenance", () => {
  it.each(["missing", "Cursor CLI", "Grok 1.x", "Grok 3.x", "not unified", "missing flag", "prose only", "failed version", "timeout",
    "stale launcher", "found as agent", "current"])("checks the Grok host on fresh start (%s)", async (scenario) => {
    const f = setup(), paths = issueRuntimePaths(f.runtime, 1);
    const clone = join(f.root, "clone-cursor"), bin = join(f.root, "vendor bin"), log = join(bin, "log");
    mkdirSync(bin);
    symlinkSync(process.execPath, join(bin, "node"));
    const version = { "Cursor CLI": "2026.12.10-bbb5732", "Grok 1.x": "grok 1.0.4 [unified]", "Grok 3.x": "grok 3.0.0 [unified]",
      "not unified": "grok 2.0.25 (public 1.0.116)" }[scenario] ?? grokVersion;
    const help = scenario === "missing flag" ? "Options: --sandbox <profile>"
      : scenario === "prose only" ? "--model <id>  Not usable with --sandbox yet" : "Options: --sandbox <profile>\n  --model <id>";
    if (scenario !== "missing") {
      writeFileSync(join(bin, scenario === "found as agent" ? "agent" : "grok"), `#!/bin/sh
echo "$1" >> '${log}'
case "$1" in
  --version) echo '${version}'; [ '${scenario}' != 'failed version' ] || exit 3 ;;
  --help) printf '%s\\n' '${help}' ;;
esac
`, { mode: 0o700 });
    }
    if (scenario === "stale launcher") {
      writeFileSync(join(clone, "start-cursor.sh"), '#!/bin/bash\nlauncher_environment "cursor" "agent"\n');
    }
    const env = { ...process.env, HOME: f.root, PATH: `${bin}:/usr/bin:/bin`, COORD_NODE: join(bin, "node") };
    const errors: string[] = [], calls: string[] = [];
    const startEffects = vi.fn(async () => ({ cleanup: async () => undefined }));
    const code = await runCli(["start", "1", "--config", f.configPath, "--coord-runtime", f.runtime], {
      home: null, makeRunLoop: fakeLoop, startEffects, io: { env, stdout: () => undefined, stderr: (text) => errors.push(text) },
      processRunner: async (argv, cwd, options) => {
        if (argv[3] === "coord-agent-maintenance" && argv[5] === "grok") {
          return scenario === "timeout" ? { exitCode: 124, stdout: "", stderr: "Timed out after 45000 ms." } : runArgv(argv, cwd, options);
        }
        calls.push(argv[0]!);
        return successfulStartGit(argv);
      }
    });
    const error = errors.join("");
    // The shared host is only ever probed: never updated, never started.
    const probed = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
    expect(probed.filter((flag) => !["--version", "--help"].includes(flag))).toEqual([]);
    if (scenario === "current" || scenario === "found as agent") {
      expect(code, error).toBe(0);
      expect(startEffects).toHaveBeenCalledOnce();
      expect(readStartState(paths).agentVersions?.cursor).toBe(version);
      return;
    }
    expect(code, error).toBe(2);
    expect(startEffects).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    expect(existsSync(paths.issueRoot)).toBe(false);
    if (scenario === "stale launcher") {
      expect(error).toContain(join(clone, "start-cursor.sh"));
      expect(error).toContain("coord install");
      return;
    }
    expect(error).toContain("Grok compatibility check failed");
    expect(error).toContain({ missing: "none of grok, agent or cursor-agent was found", timeout: "Timed out", "missing flag": "required --model option",
      "prose only": "required --sandbox option", "failed version": "--version failed" }[scenario] ?? "expected a unified Grok 2.x version");
  });

  it.each(["muse", "opencode"])("records %s's version without automatic updates (OpenCode compatibility)", async (id) => {
    const f = setup();
    const clone = join(f.root, `clone-${id}`);
    mkdirSync(clone);
    writeFileSync(join(clone, `start-${id}.sh`), "#!/bin/sh\n# coord-start-settings-v1\n", { mode: 0o700 });
    const config = JSON.parse(readFileSync(f.configPath, "utf8"));
    const model = id === "opencode" ? "openrouter/vendor/model:free" : undefined;
    config.agents.push({ id, root: clone, launcher: `start-${id}.sh`, delivery: "pull", model });
    writeFileSync(f.configPath, JSON.stringify(config));
    const calls: string[] = [], output: string[] = [], errors: string[] = [];
    expect(await runCli(["start", "1", "--config", f.configPath, "--coord-runtime", f.runtime], {
      makeRunLoop: fakeLoop,
      startEffects: async () => {
        const snapshot = readStartState(issueRuntimePaths(f.runtime, 1));
        expect(snapshot.agentVersions?.[id]).toBe(`${id} fixture-version`);
        expect(snapshot.agents.find((agent) => agent.id === id)?.model).toBe(model);
        return { cleanup: async () => undefined };
      },
      io: { stdout: (line) => output.push(line), stderr: (line) => errors.push(line) },
      processRunner: async (argv) => {
        if (argv[3] === "coord-agent-maintenance") calls.push(`${argv.at(-2)} ${argv.at(-1)}`);
        return successfulStartGit(argv);
      }
    })).toBe(0);
    expect(calls).toEqual([
      "grok preflight", "codex update", "claude update",
      "codex --version", "claude --version", "grok preflight", `${id} --version`
    ]);
    expect(output.join("")).toContain(`${id}: skipping automatic update; recording the installed version.`);
    expect(errors.join("")).not.toContain(`WARNING: ${id}`);
  });

  it.each(["start", "numeric"])("awaits updates and records versions before %s launches", async (entry) => {
    const f = setup();
    const config = JSON.parse(readFileSync(f.configPath, "utf8"));
    const agyRoot = join(f.root, "clone-antigravity");
    mkdirSync(agyRoot);
    writeFileSync(join(agyRoot, "start-antigravity.sh"), "#!/bin/sh\n", { mode: 0o700 });
    config.agents.push({ id: "antigravity", root: agyRoot, launcher: "start-antigravity.sh" });
    writeFileSync(f.configPath, JSON.stringify(config));
    const paths = issueRuntimePaths(f.runtime, 1);
    const profile = entry === "start" ? "consensus" : "solo";
    const commands = profile === "solo" ? ["codex"] : ["codex", "claude", "grok", "agy"];
    const ids = profile === "solo" ? ["codex"] : ["codex", "claude", "cursor", "antigravity"];
    const versions = Object.fromEntries(ids.map((id, i) => [id, id === "cursor" ? grokVersion : `${commands[i]} fixture-version`]));
    const preflight = ids.includes("cursor") ? ["grok preflight"] : [];
    const calls: string[] = [], output: string[] = [];
    let release!: () => void, entered!: () => void, launched = false;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const updating = new Promise<void>((resolve) => { entered = resolve; });
    const runner: ProcessRunner = async (argv, cwd, options) => {
      if (argv[3] === "coord-agent-maintenance") {
        const step = argv.at(-1)!;
        calls.push(`${argv.at(-2)} ${step}`);
        expect(cwd).toBe(join(f.root, `clone-${argv[5] === "grok" ? "cursor" : argv[5]}`));
        expect(options?.timeoutMs).toBe(step === "update" ? 180_000 : step === "preflight" ? 45_000 : 5_000);
        if (step === "update" && argv[5] === "codex") { entered(); await gate; }
      }
      return successfulStartGit(argv);
    };
    const pending = runCli([...(entry === "start" ? ["start", "1"] : ["1"]), "--profile", profile,
      "--config", f.configPath, "--coord-runtime", f.runtime], {
      processRunner: runner, makeRunLoop: fakeLoop, io: { stdout: (line) => output.push(line) },
      startEffects: async () => {
        launched = true;
        expect(readStartState(paths).agentVersions).toEqual(versions);
        expect(calls).toEqual([...preflight,
          ...commands.filter((c) => c !== "grok").map((c) => `${c} update`),
          ...commands.map((c) => c === "grok" ? "grok preflight" : `${c} --version`)]);
        for (const id of ids) expect(output.join("")).toContain(`Agent ${id} version: ${versions[id]}`);
        return { cleanup: async () => undefined };
      }
    });
    await updating;
    try {
      expect(launched).toBe(false);
      expect(existsSync(paths.start)).toBe(false);
      expect(calls).toEqual([...preflight, "codex update"]);
    } finally { release(); }
    expect(await pending).toBe(0);
    expect(launched).toBe(true);
  });

  it.each(["exit", "timeout", "missing", "selector"])("warns and continues after %s failures without inventing versions", async (failure) => {
    const f = setup();
    const config = JSON.parse(readFileSync(f.configPath, "utf8"));
    const customRoot = join(f.root, "custom");
    mkdirSync(customRoot);
    writeFileSync(join(customRoot, "custom.sh"), "#!/bin/sh\n", { mode: 0o700 });
    config.agents.push({ id: "gemini", root: customRoot, launcher: "custom.sh" });
    writeFileSync(f.configPath, JSON.stringify(config));
    const rejectedNode = join(customRoot, "node"), vendorLog = join(f.root, "unexpected-vendor");
    if (failure === "selector") {
      writeFileSync(rejectedNode, '#!/bin/sh\necho v16.18.0\n', { mode: 0o700 });
      writeFileSync(join(customRoot, "codex"), `#!/bin/sh\necho ran > '${vendorLog}'\n`, { mode: 0o700 });
    }
    const calls: string[] = [], errors: string[] = [], output: string[] = [];
    expect(await runCli(["start", "1", "--config", f.configPath, "--coord-runtime", f.runtime], {
      makeRunLoop: fakeLoop, io: { stdout: (s) => output.push(s), stderr: (s) => errors.push(s) },
      processRunner: async (argv, cwd, options) => {
        if (argv[3] === "coord-agent-maintenance") {
          calls.push(`${argv.at(-2)} ${argv.at(-1)}`);
          if (argv[5] === "codex") {
            if (failure === "selector") return runArgv(argv, cwd, { ...options,
              env: { ...process.env, COORD_NODE: rejectedNode, PATH: `${customRoot}:/usr/bin:/bin` } });
            if (failure === "missing") throw new Error("spawn ENOENT");
            if (failure === "timeout" && argv.at(-1) === "--version") return { exitCode: 0, stdout: " \n", stderr: "" };
            return { exitCode: failure === "timeout" ? 124 : 1, stdout: "", stderr: failure === "timeout" ? "Timed out" : "offline" };
          }
        }
        return successfulStartGit(argv);
      }
    })).toBe(0);
    expect(readStartState(issueRuntimePaths(f.runtime, 1)).agentVersions).toEqual({
      codex: null, claude: "claude fixture-version", cursor: grokVersion, gemini: null
    });
    expect(calls).toEqual(["grok preflight", "codex update", "claude update",
      "codex --version", "claude --version", "grok preflight"]);
    expect(errors.join("")).toContain("WARNING: codex update:");
    expect(errors.join("")).toContain("WARNING: codex --version:");
    expect(errors.join("")).toContain("gemini update skipped");
    expect(output.join("")).toContain("Agent codex version: unknown");
    if (failure === "selector") {
      expect(errors.join("")).toContain("COORD_NODE is not a supported Node");
      expect(existsSync(vendorLog)).toBe(false);
    }
  });

  it("does not update or replace the version snapshot on attach, resume, run, or numeric continuation", async () => {
    const f = setup();
    expect(await runCli(["start", "1", "--config", f.configPath, "--coord-runtime", f.runtime], {
      processRunner: successfulStartGit, makeRunLoop: fakeLoop, io: { stdout: () => undefined }
    })).toBe(0);
    const paths = issueRuntimePaths(f.runtime, 1);
    const before = readFileSync(paths.start, "utf8");
    const processRunner = vi.fn<ProcessRunner>(async () => { throw new Error("recovery must not run maintenance"); });
    for (const argv of [["attach", "1", "--config", f.configPath], ["resume", "--issue", "1"],
      ["run", "--issue", "1"], ["1", "--config", f.configPath]]) {
      expect(await runCli([...argv, "--coord-runtime", f.runtime], { processRunner,
        makeRunLoop: (p) => ({ ...fakeLoop(p), restoreTerminals: async () => undefined }),
        io: { stdout: () => undefined }
      })).toBe(0);
    }
    expect(processRunner).not.toHaveBeenCalled();
    expect(readFileSync(paths.start, "utf8")).toBe(before);
  });

  it.each([
    { id: "codex", label: "coord", nodeScript: true, pinned: true },
    { id: "claude", label: "home", nodeScript: false, pinned: true, coordClaude: false },
    { id: "claude", label: "home", nodeScript: false, pinned: true },
    { id: "claude", label: "coord", nodeScript: true, pinned: true, nativeClaude: "absent" },
    { id: "claude", label: "coord", nodeScript: true, pinned: true, nativeClaude: "not-executable" },
    { id: "antigravity", label: "home", nodeScript: false, pinned: true },
    { id: "muse", label: "home", nodeScript: false, pinned: true },
    { id: "claude", label: "pinned", nodeScript: true, pinned: true },
    { id: "claude", label: "coord", nodeScript: true, pinned: false, nativeClaude: "absent" }
  ])("updates and launches the same $id installation ($label, product pin: $pinned, case %#)", async ({
    id, label, nodeScript, pinned, nativeClaude = "executable", coordClaude = true
  }) => {
    const f = setup();
    const clone = join(f.root, "clone-codex");
    const home = join(f.root, "home"), nvm = join(home, ".nvm");
    const ownerBin = join(f.root, "owner bin"), pinnedBin = join(f.root, "pinned bin"), localBin = join(home, ".local/bin");
    const coordBin = join(f.root, "coord bin");
    for (const dir of [nvm, ownerBin, pinnedBin, localBin, coordBin]) mkdirSync(dir, { recursive: true });
    const executable = id === "antigravity" ? "agy" : id;
    const log = join(f.root, "vendor.log");
    for (const [dir, candidate] of [[ownerBin, "owner"], [pinnedBin, "pinned"], [localBin, "home"], [coordBin, "coord"]]) {
      // The fallback case has an installation discoverable only after nvm use.
      if (label === "pinned" && candidate !== "pinned") continue;
      if (id === "claude") {
        if (candidate === "coord" && !coordClaude) continue;
        if (candidate === "home" && nativeClaude === "absent") continue;
        if (candidate === "owner" && label === "home") {
          writeFileSync(join(dir!, executable), '#!/bin/sh\necho "Error: claude native binary not installed." >&2\nexit 1\n', { mode: 0o700 });
          continue;
        }
      }
      writeFileSync(join(dir!, executable), (nodeScript ? "#!/usr/bin/env node\n" : "#!/bin/sh\n") +
        `printf '%s|%s|%s|%s|%s\\n' '${candidate}' "$*" "$(node --version)" "\${VENDOR_INTERPRETER:-native}" "\${MUSE_NO_AUTO_UPDATE:-}" >> "$VENDOR_LOG"\n` +
        'case "$1" in update|--version) [ "$(node --version)" = v26.1.0 ] || exit 42 ;; esac\n' +
        `if [ "$1" = --version ]; then printf '%s\\n' '${candidate}-version'; fi\n`, {
        mode: id === "claude" && candidate === "home" && nativeClaude === "not-executable" ? 0o600 : 0o700
      });
    }
    for (const dir of [ownerBin, pinnedBin]) {
      writeFileSync(join(dir, "node"), '#!/bin/sh\nif [ "$1" = --version ]; then echo v16.18.0; else exit 42; fi\n', { mode: 0o700 });
    }
    // No host vendor can shadow these stubs: the real selector resolves this
    // fixture Node, whose interpreter deliberately executes our shell stubs.
    writeFileSync(join(coordBin, "node"), '#!/bin/sh\nif [ "$1" = --version ]; then echo v26.1.0; exit 0; fi\n' +
      'export VENDOR_INTERPRETER=coord\nexec /bin/sh "$@"\n', { mode: 0o700 });
    writeFileSync(join(nvm, "nvm.sh"), 'nvm() { export PATH="$PINNED_BIN:$PATH"; echo "nvm setup noise"; }\n');
    if (pinned) writeFileSync(join(clone, ".nvmrc"), "16\n");
    fakeGit(ownerBin, { "coord.cliEntry": join(repoRoot, "dist/main.js") });
    writeAgentLauncher({ installRoot: repoRoot, clone, agent: id, label: id, baseBranch: "main", options: effectOptions(() => undefined, false) });
    const config = JSON.parse(readFileSync(f.configPath, "utf8"));
    config.agents = [{ id, root: clone, launcher: `start-${id}.sh` }];
    writeFileSync(f.configPath, JSON.stringify(config));
    const env = { ...process.env, HOME: home, NVM_DIR: nvm, PINNED_BIN: pinnedBin,
      PATH: `${ownerBin}:/usr/bin:/bin`, VENDOR_LOG: log, COORD_ISSUE: "", COORD_NODE: join(coordBin, "node"),
      VENDOR_INTERPRETER: undefined, MUSE_NO_AUTO_UPDATE: undefined };
    const before = { ...env };
    const errors: string[] = [];
    const result = await runCli(["start", "1", "--config", f.configPath, "--coord-runtime", f.runtime], {
      makeRunLoop: fakeLoop, io: { env, stdout: () => undefined, stderr: (line) => errors.push(line) },
      processRunner: (argv, cwd, options) => argv[3] === "coord-agent-maintenance" ? runArgv(argv, cwd, options) : successfulStartGit(argv)
    });
    expect(result, errors.join("")).toBe(0);
    expect(errors).toEqual([]);
    execFileSync("/bin/bash", [join(clone, `start-${id}.sh`)], { cwd: clone, env, stdio: "pipe" });
    const lines = readFileSync(log, "utf8").trim().split("\n");
    const runtime = `${nodeScript ? "coord" : "native"}|${id === "muse" ? "1" : ""}`;
    const steps = id === "muse" ? ["--version"] : ["update", "--version"];
    expect(lines.slice(0, -1)).toEqual(steps.map((step) => `${label}|${step}|v26.1.0|${runtime}`));
    expect(lines.at(-1)).toMatch(new RegExp(`^${label}\\|`));
    expect(lines.at(-1)).toContain(`|v16.18.0|${runtime}`);
    if (id === "codex") expect(lines.at(-1)).toContain("-c check_for_update_on_startup=false");
    expect(readStartState(issueRuntimePaths(f.runtime, 1)).agentVersions).toEqual({ [id]: `${label}-version` });
    expect(env).toEqual(before);
  });

  it.each(["env-split", "direct"])("preserves %s Node shebang arguments for maintenance and launch", async (shebang) => {
    const f = setup(), clone = join(f.root, "clone-claude");
    const home = join(f.root, "home"), nvm = join(home, ".nvm"), pinnedBin = join(f.root, "pinned");
    const coordBin = join(f.root, 'coord bin "quoted" $literal \\path');
    for (const dir of [nvm, pinnedBin, coordBin]) mkdirSync(dir, { recursive: true });
    symlinkSync(process.execPath, join(coordBin, "node"));
    writeFileSync(join(pinnedBin, "node"), '#!/bin/sh\nif [ "$1" = --version ]; then echo v16.18.0; else exit 42; fi\n', { mode: 0o700 });
    writeFileSync(join(nvm, "nvm.sh"), 'nvm() { export PATH="$PINNED_BIN:$PATH"; }\n');
    writeFileSync(join(clone, ".nvmrc"), "16\n");
    const preload = join(clone, "preload file.cjs"), log = join(f.root, "vendor.log");
    writeFileSync(preload, "global.fixturePreloaded = true;\n");
    const interpreter = shebang === "env-split"
      ? "/usr/bin/env -S node --expose-gc --require './preload file.cjs'"
      : `${pinnedBin}/node --expose-gc  `;
    writeFileSync(join(coordBin, "claude"), `#!${interpreter}\n` +
      'const { appendFileSync } = require("node:fs");\nconst { execFileSync } = require("node:child_process");\n' +
      'const child = execFileSync("node", ["--version"], { encoding: "utf8" }).trim();\n' +
      'appendFileSync(process.env.VENDOR_LOG, JSON.stringify({ gc: typeof global.gc, preloaded: global.fixturePreloaded === true, child, args: process.argv.slice(2) }) + "\\n");\n' +
      'if (process.argv[2] === "--version") console.log("fixture-version");\n', { mode: 0o700 });
    const bin = join(f.root, "bin");
    fakeGit(bin, { "coord.cliEntry": join(repoRoot, "dist/main.js") });
    writeAgentLauncher({ installRoot: repoRoot, clone, agent: "claude", label: "claude", baseBranch: "main", options: effectOptions(() => undefined, false) });
    const config = JSON.parse(readFileSync(f.configPath, "utf8"));
    config.agents = [{ id: "claude", root: clone, launcher: "start-claude.sh" }];
    writeFileSync(f.configPath, JSON.stringify(config));
    const env = { ...process.env, HOME: home, NVM_DIR: nvm, PINNED_BIN: pinnedBin, COORD_NODE: join(coordBin, "node"),
      PATH: `${bin}:/usr/bin:/bin`, VENDOR_LOG: log, COORD_ISSUE: "" };
    const errors: string[] = [];
    expect(await runCli(["start", "1", "--config", f.configPath, "--coord-runtime", f.runtime], {
      makeRunLoop: fakeLoop, io: { env, stdout: () => undefined, stderr: (line) => errors.push(line) },
      processRunner: (argv, cwd, options) => argv[3] === "coord-agent-maintenance" ? runArgv(argv, cwd, options) : successfulStartGit(argv)
    })).toBe(0);
    expect(errors).toEqual([]);
    execFileSync("/bin/bash", [join(clone, "start-claude.sh")], { cwd: clone, env, stdio: "pipe" });
    const records = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    expect(records).toEqual([
      { gc: "function", preloaded: shebang === "env-split", child: process.version, args: ["update"] },
      { gc: "function", preloaded: shebang === "env-split", child: process.version, args: ["--version"] },
      { gc: "function", preloaded: shebang === "env-split", child: "v16.18.0", args: ["--permission-mode", "auto"] }
    ]);
    expect(readStartState(issueRuntimePaths(f.runtime, 1)).agentVersions).toEqual({ claude: "fixture-version" });
  });
});

describe("CLI version", () => {
  it("never touches the default terminal under Vitest, even when both host streams are TTYs", async () => {
    const f = setup();
    await runCli(["start", "1", "--profile", "solo", "--config", f.configPath, "--coord-runtime", f.runtime], {
      processRunner: successfulStartGit, makeRunLoop: fakeLoop, io: { stdout: () => undefined }
    });
    const input: TerminalInput = new PassThrough(), output: PassThrough & TerminalOutput = new PassThrough();
    input.isTTY = output.isTTY = true;
    input.setRawMode = vi.fn();
    const run = vi.fn(async (_signal?: AbortSignal) => { expect(_signal).toBeInstanceOf(AbortSignal); });
    // Substitute streams at the process boundary so a regression cannot touch
    // the real developer terminal; deliberately do not inject dependencies.terminal.
    const stdin = vi.spyOn(process, "stdin", "get").mockReturnValue(input as typeof process.stdin);
    const stdout = vi.spyOn(process, "stdout", "get").mockReturnValue(output as unknown as typeof process.stdout);
    let code: number;
    try {
      code = await runCli(["run", "--issue", "1", "--coord-runtime", f.runtime], {
        io: { stdout: () => undefined }, makeRunLoop: (paths) => ({ ...fakeLoop(paths), run })
      });
    } finally { stdin.mockRestore(); stdout.mockRestore(); }
    expect(code).toBe(0);
    expect(run).toHaveBeenCalledOnce();
    expect(input.setRawMode).not.toHaveBeenCalled();
    expect(input.listenerCount("data")).toBe(0);
    expect(output.readableLength).toBe(0);
  });

  it.each(["run", "resume"])("routes %s foreground controls through shared state without another tick or quit teardown", async (command) => {
    const f = setup();
    await runCli(["start", "1", "--config", f.configPath, "--coord-runtime", f.runtime], {
      processRunner: successfulStartGit, makeRunLoop: fakeLoop, io: { stdout: () => undefined }
    });
    const paths = issueRuntimePaths(f.runtime, 1);
    const input: TerminalInput = new PassThrough(), output: TerminalOutput = new PassThrough();
    input.isTTY = output.isTTY = true;
    input.setRawMode = (raw) => { input.isRaw = raw; };
    let printed = "";
    output.on("data", (chunk) => { printed += String(chunk); });
    const errors: string[] = [];
    const send = async (key: string) => { input.emit("data", key); await new Promise<void>((resolve) => setImmediate(resolve)); };
    let ticks = 0, runs = 0, reminders = 0;
    const code = await runCli([command, ...(command === "resume" ? ["--run"] : []), "--issue", "1", "--coord-runtime", f.runtime], {
      terminal: { input, output }, io: { stdout: (text) => { printed += text; }, stderr: (text) => errors.push(text) },
      makeRunLoop: () => ({ initializeEffects: async () => {}, runTick: async () => { ticks++; return readCursorsState(paths); },
        reminders: () => [{ label: "codex", request: () => { expect(runs).toBe(1); reminders++; return "Reminder requested"; } }],
        run: async (signal) => {
          runs++;
          await send("n"); await send("1"); await send("\r");
          expect(reminders).toBe(1); expect(ticks).toBe(0);
          await send("s"); await send("p");
          expect(readCursorsState(paths).manualPaused).toBe(true);
          // External resume uses the same operation while this runner stays live.
          await runCli(["resume", "--issue", "1", "--coord-runtime", f.runtime], { io: { stdout: () => undefined } });
          await send("p");
          expect(readCursorsState(paths).manualPaused).toBe(true);
          const current = readCursorsState(paths), actionId = actionIdFor("codex");
          const hold = { id: "20000000-0000-4000-8000-000000000001", agent: "codex", actionId,
            sessionId: null, reason: "nudge-loop", evidenceId: "budget", observedAt: current.updatedAt,
            resetsAt: null, confidence: "unknown", retryOwner: "owner" };
          writeCursorsState(paths, cursorsStateSchema.parse({ ...current,
            agents: { ...current.agents, codex: { ...current.agents.codex, actionId } },
            holds: [hold], actionSafety: { codex: { actionId, sends: 4, lastSendAt: current.updatedAt, activityAt: current.updatedAt } }
          }));
          await send("r"); await send("1"); await send("\r"); await send("n");
          expect(readCursorsState(paths).actionSafety.codex?.sends).toBe(4);
          await send("r"); await send("1"); await send("\r"); await send("y");
          expect(readCursorsState(paths)).toMatchObject({ manualPaused: true, paused: true, holds: [], actionSafety: { codex: { sends: 0 } } });
          await send("/"); await send("steer keep existing helpers"); await send("\r");
          expect(readCursorsState(paths).ownerGuidance!.pending[0]!.text).toBe("keep existing helpers");
          await send("d"); await send("3"); await send("\r"); await send("y");
          expect(readCursorsState(paths).activeRoster).toEqual(["codex", "claude"]);
          // Simulate a last slow tick completing concurrently with quit. Normal
          // completion cleanup would try to reset these deliberately dummy clones.
          writeCursorsState(paths, { ...readCursorsState(paths), completed: true });
          await send("q"); await send("\r");
          expect(signal?.aborted).toBe(true);
        } })
    });
    expect(code).toBe(0);
    expect(errors).toEqual([]);
    expect(runs).toBe(1); expect(ticks).toBe(0);
    expect(printed).toContain("Active step: writing plans (R2.plan)");
    expect(printed).toContain("Active roster: codex, claude, cursor");
    expect(printed).not.toContain("Clone readiness");
    expect(input.isRaw).toBe(false);
    expect(input.listenerCount("data")).toBe(0);
  });

  it("restores the foreground terminal if the runner throws", async () => {
    const f = setup();
    await runCli(["start", "1", "--profile", "solo", "--config", f.configPath, "--coord-runtime", f.runtime], {
      processRunner: successfulStartGit, makeRunLoop: fakeLoop, io: { stdout: () => undefined }
    });
    const input: TerminalInput = new PassThrough(), output: TerminalOutput = new PassThrough();
    input.isTTY = output.isTTY = true;
    input.setRawMode = (raw) => { input.isRaw = raw; };
    const errors: string[] = [];
    expect(await runCli(["run", "--issue", "1", "--coord-runtime", f.runtime], {
      terminal: { input, output }, io: { stderr: (text) => errors.push(text) },
      makeRunLoop: (paths) => ({ ...fakeLoop(paths), run: async () => { throw new Error("runner failed"); } })
    })).toBe(2);
    expect(errors.join("")).toContain("runner failed");
    expect(input.isRaw).toBe(false);
    expect(input.listenerCount("data")).toBe(0);
  });

  it.each(["codex", "claude", "cursor", "antigravity", "grok"])("git-guard %s returns its allow response on malformed or oversized input", async (vendor) => {
    for (const input of ["{broken", "x".repeat(1024 * 1024 + 1), '{"tool_input":{"command":"echo ok"},"command":"echo ok"}']) {
      const output: string[] = [], errors: string[] = [];
      expect(await runCli(["git-guard", "--vendor", vendor, "--clone", "/missing"], {
        io: { stdin: () => input, stdout: (text) => output.push(text), stderr: (text) => errors.push(text) }
      })).toBe(0);
      expect(output.join("")).toBe(vendor === "cursor" ? '{"permission":"allow"}\n' : vendor === "antigravity" ? '{"decision":"allow"}\n' : "");
      if (input.includes("echo ok")) expect(errors).toEqual([]);
      else expect(errors.join("")).toContain("coord git-guard:");
    }
  });

  /** A started issue whose Codex clone has the generated guard and shim, and a live session. */
  const probedClone = async () => {
    const f = setup();
    // Runtime is outside the clones, with its config beside it as installed.
    mkdirSync(f.runtime);
    const configPath = join(f.runtime, "config.json");
    const config = JSON.parse(readFileSync(f.configPath, "utf8")) as { agents: { root: string }[] };
    for (const agent of config.agents) agent.root = join(f.root, agent.root);
    writeFileSync(configPath, JSON.stringify(config));
    expect(await runCli(["start", "1", "--profile", "solo", "--config", configPath, "--coord-runtime", f.runtime], {
      makeRunLoop: fakeLoop, processRunner: successfulStartGit, io: { stdout: () => undefined }
    })).toBe(0);
    const clone = join(f.root, "clone-codex");
    const local = { "consensus.agentId": "codex", "coord.workspaceConfig": configPath };
    plainClone(clone, local);
    const options = effectOptions(() => undefined, false);
    writeGitWrapper({ installRoot: repoRoot, clone, options });
    syncAgentLifecycleHooks({ clone, agent: "codex", cliEntry: join(repoRoot, "dist/main.js"), options });
    const paths = issueRuntimePaths(f.runtime, 1);
    observeAgentLifecycle(paths, "codex", { kind: "session-start", eventName: "SessionStart", sessionId: "tool-session" });
    const env = { ...process.env, COORD_ISSUE: "1", COORD_GIT_DELEGATE: "" };
    const output: string[] = [];
    const io = { cwd: clone, env, stdout: (text: string) => output.push(text), stdin: () => JSON.stringify({
      tool_input: { command: "git status --porcelain" }, cwd: clone, session_id: "tool-session"
    }) };
    return { clone, local, paths, env, output, io };
  };

  it("freezes a coordinator-verified guard at the next fresh start with a clean mailbox", async () => {
    const { clone, paths, io } = await probedClone();
    const saved = join(paths.coordRoot, "verified-guards.json");
    expect(await runCli(["git-guard", "--vendor", "codex", "--clone", clone], { io })).toBe(0);
    expect(await runCli(["containment-probe", "--resolved-git", "/usr/bin/git", "--tool-result", "hook-denied",
      "--vendor-version", "agent-reported", "--issue", "1"], { io })).toBe(0);
    expect(existsSync(saved)).toBe(false);
    ingestContainmentProbe(paths, clone, "codex");
    const record = JSON.parse(readFileSync(saved, "utf8")).codex;
    expect(record).toMatchObject({ issue: 1, version: "codex fixture-version" });

    const next = issueRuntimePaths(paths.coordRoot, 2, paths.completesRoot);
    const errors: string[] = [];
    const startNext = () => runCli(["start", "2", "--profile", "solo", "--config", readStartState(paths).configPath,
      "--coord-runtime", paths.coordRoot], { makeRunLoop: fakeLoop, processRunner: successfulStartGit,
      io: { stdout: () => undefined, stderr: message => errors.push(message) } });
    mkdirSync(next.completesIssueRoot, { recursive: true });
    expect(await startNext()).not.toBe(0);
    expect(errors.join("")).toContain("A completion mailbox already exists");
    fs.rmdirSync(next.completesIssueRoot);
    expect(await startNext()).toBe(0);
    expect(readStartState(next).guardReuse).toEqual({ codex: record });
  });

  it("records no probe for a guard file Git tracks", async () => {
    const { clone, local, output, io } = await probedClone();
    fixtureGit(clone, "init", "-q");
    addConfig(clone, local);
    fixtureGit(clone, "commit", "-q", "--allow-empty", "-m", "base");
    fixtureGit(clone, "add", "-f", ".codex/hooks.json");
    expect(await runCli(["containment-probe", "--resolved-git", "/usr/bin/git", "--tool-result", "executed",
      "--vendor-version", "test-version", "--issue", "1"], { io })).toBe(0);
    expect(JSON.parse(output.join(""))).toMatchObject({ hook: "unverified", shim: "bypassed", pending: false });
    expect(existsSync(join(clone, ".coord/containment-observation.json"))).toBe(false);
  });

  it("records actual-tool probe observations separately from emitted denials and detects changed policy", async () => {
    const { clone, paths, env, output, io } = await probedClone();
    expect(await runCli(["git-guard", "--vendor", "codex", "--clone", clone], { io })).toBe(0);
    expect(output.join("")).toContain('"deny"');
    expect(readAgentLifecycle(paths).agents.codex?.containment?.probe).toBeNull();
    const probe = async (resolved: string, result: string, overrides: NodeJS.ProcessEnv = {}) => {
      output.length = 0;
      const before = readFileSync(paths.agentLifecycle, "utf8");
      expect(await runCli(["containment-probe", "--resolved-git", resolved, "--tool-result", result,
        "--vendor-version", "test-version", "--issue", "1"], { io: { ...io, env: { ...env, ...overrides } } })).toBe(0);
      expect(readFileSync(paths.agentLifecycle, "utf8")).toBe(before);
      ingestContainmentProbe(paths, clone, "codex");
      expect(readAgentLifecycle(paths).agents.codex?.containment?.probe?.toolResult).toBe(result);
      const revision = readAgentLifecycle(paths).stateRevision;
      ingestContainmentProbe(paths, clone, "codex");
      expect(readAgentLifecycle(paths).stateRevision).toBe(revision);
      return JSON.parse(output.join("")) as { hook: string; shim: string };
    };
    expect(await probe(join(clone, ".coord/bin/git"), "executed")).toMatchObject({ hook: "inactive", shim: "bypassed" });
    expect(await probe(join(clone, ".coord/bin/git"), "shim-refused")).toMatchObject({ hook: "inactive", shim: "active" });
    expect(await probe("/usr/bin/git", "hook-denied")).toMatchObject({ hook: "active", shim: "bypassed" });
    expect(await probe(join(clone, ".coord/bin/git"), "unknown", { COORD_ISSUE: "" })).toMatchObject({ hook: "unverified", shim: "bypassed" });
    const shim = join(clone, ".coord/bin/git");
    writeFileSync(shim, `${readFileSync(shim, "utf8")}\n# updated policy\n`);
    expect(await probe("/usr/bin/git", "hook-denied")).toMatchObject({ hook: "unverified" });
    expect(readJournal(paths)).toContainEqual(expect.objectContaining({ type: "agent-lifecycle",
      details: expect.objectContaining({ kind: "containment-guard-denied", sessionId: "tool-session" }) }));
    const journal = JSON.stringify(readJournal(paths));
    expect(journal).not.toContain("git status --porcelain");
    observeAgentLifecycle(paths, "codex", { kind: "session-start", eventName: "SessionStart", sessionId: "new-session" });
    const afterRestart = readFileSync(paths.agentLifecycle, "utf8");
    ingestContainmentProbe(paths, clone, "codex");
    expect(readFileSync(paths.agentLifecycle, "utf8")).toBe(afterRestart);
    writeFileSync(join(clone, ".coord/containment-observation.json"), "x".repeat(16385));
    ingestContainmentProbe(paths, clone, "codex");
    expect(readFileSync(paths.agentLifecycle, "utf8")).toBe(afterRestart);
  });
  it("prints package.json version for --version, -V, and version", async () => {
    // Read the manifest here rather than through `packageVersion`: the CLI prints
    // that helper's return value, so calling it would compare it with itself.
    const expected = (JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as { version: string })
      .version;
    for (const argv of [["--version"], ["-V"], ["version"]] as const) {
      const lines: string[] = [];
      expect(await runCli([...argv], { io: { stdout: (message) => lines.push(message) } })).toBe(0);
      expect(lines.join("").trim()).toBe(expected);
    }
  });
});

describe("CLI GitHub account selection", () => {
  const helperKey = "credential.https://github.com.helper";
  const helper = "!/usr/bin/env node '/coord/dist/main.js' auth git-credential --account acct";
  /** The config coord install would write to wire this clone to `acct`. */
  const wireClone = (clone: string): string =>
    plainClone(clone, { "coord.githubAccount": "acct", [helperKey]: ["", helper] });
  const selectAccount = (configPath: string): void => {
    writeFileSync(configPath, JSON.stringify({ ...JSON.parse(readFileSync(configPath, "utf8")) as object, github: { account: "acct" } }));
  };
  type Call = { argv: readonly string[]; env: NodeJS.ProcessEnv | undefined };
  /** gh answers as `acct` with `tok-acct`, or reports no saved credential when token is null. */
  const accountRunner = (calls: Call[], token: string | null = "tok-acct", api = (argv: readonly string[]) =>
    ({ exitCode: 0, stdout: argv[2] === "user" ? JSON.stringify({ login: "acct", id: 42 }) : "example/fixture\n", stderr: "" })): ProcessRunner =>
    async (argv, _cwd, options) => {
      calls.push({ argv, env: options?.env });
      if (argv[0] === "gh" && argv[1] === "auth" && argv[2] === "token") {
        return token === null ? { exitCode: 1, stdout: "", stderr: "no account" } : { exitCode: 0, stdout: `${token}\n`, stderr: "" };
      }
      if (argv[0] === "gh" && argv[1] === "api") return api(argv);
      return successfulStartGit(argv);
    };
  const start = (fixture: ReturnType<typeof setup>, runner: ProcessRunner, errors: string[], effects: string[]) =>
    runCli(["start", "1", "--profile", "solo", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
      io: { stdout: () => undefined, stderr: (message) => errors.push(message) },
      processRunner: runner,
      startEffects: async (input) => { expect(input.githubProfile).toEqual({ login: "acct", id: 42 }); effects.push(input.githubAccount ?? "none"); return { cleanup: async () => undefined }; },
      makeRunLoop: fakeLoop
    });

  it("refuses to start before any GitHub or runtime effect when the selected account's credential is unavailable", async () => {
    const fixture = setup();
    selectAccount(fixture.configPath);
    const calls: Call[] = [], errors: string[] = [], effects: string[] = [];
    expect(await start(fixture, accountRunner(calls, null), errors, effects)).toBe(2);
    expect(errors.join("")).toContain("GitHub authentication for acct is unavailable.\nRun: coord auth login");
    expect(calls.some((call) => call.argv[1] === "issue" || call.argv.includes("ls-remote"))).toBe(false);
    expect(effects).toEqual([]);
    expect(existsSync(join(fixture.runtime, "issue-1"))).toBe(false);
  });

  it("rejoins a live console offline and checks the saved account before repairing an agent", async () => {
    const { paths, args } = await pausedSoloIssue();
    writeFileSync(paths.start, JSON.stringify({ ...readStartState(paths), githubAccount: "acct" }));
    const owner = claimRunner(paths.coordRoot, 1, "coordinator");
    const calls: Call[] = [];
    const remoteReply = vi.fn();
    const io = { stdout: vi.fn(), stderr: vi.fn() };
    let pane = "live";
    const tmux = new TmuxController(async argv => {
      if (argv.includes("respawn-pane") || argv.includes("new-session")) throw new Error("unexpected repair");
      if (argv[0] === "has-session" && pane === "missing") return { exitCode: 1, stdout: "", stderr: "missing" };
      const stdout = argv[0] === "list-windows" ? "control\ncodex\n"
        : argv[0] === "display-message" ? `${pane === "dead" ? 1 : 0}\tcodex\t0\t0\n` : "";
      return { exitCode: 0, stdout, stderr: "" };
    }, null, null, null, undefined, paths.terminalGroup);
    tmux.remoteLink = async () => "live link";
    const options = { io, remoteReply, processRunner: accountRunner(calls, null),
      terminalBackend: { ...defaultTerminalBackend, create: () => tmux } };
    try {
      expect(await runCli(["1", ...args], options), JSON.stringify(io.stderr.mock.calls)).toBe(0);
      expect(remoteReply).toHaveBeenCalledExactlyOnceWith("live link");
      expect(calls).toEqual([]);
      for (pane of ["dead", "missing"]) {
        calls.length = 0;
        expect(await runCli(["attach", "1", ...args], options)).toBe(2);
        expect(io.stderr).toHaveBeenLastCalledWith(expect.stringContaining("GitHub authentication for acct is unavailable"));
        expect(calls.map(call => call.argv[1])).toEqual(["auth"]);
      }
    } finally { owner.release(); }
  });

  it("binds start's gh and git calls to the account, freezes it, and re-validates it on resume", async () => {
    const fixture = setup();
    selectAccount(fixture.configPath);
    wireClone(join(fixture.root, "clone-codex"));
    const calls: Call[] = [], errors: string[] = [], effects: string[] = [];
    expect(await start(fixture, accountRunner(calls), errors, effects)).toBe(0);
    expect(calls.find((call) => call.argv[1] === "issue")?.env?.GH_TOKEN).toBe("tok-acct");
    const lsRemote = calls.find((call) => call.argv.includes("ls-remote"))!.argv;
    expect(lsRemote.slice(0, 3)).toEqual(["git", "-c", `${helperKey}=`]);
    expect(effects).toEqual(["acct"]);
    expect(readStartState(issueRuntimePaths(fixture.runtime, 1))).toMatchObject({ githubAccount: "acct", githubProfile: { login: "acct", id: 42 } });

    const resumeErrors: string[] = [];
    expect(await runCli(["run", "--issue", "1", "--coord-runtime", fixture.runtime], {
      io: { stdout: () => undefined, stderr: (message) => resumeErrors.push(message) },
      processRunner: accountRunner([], "tok-acct", () => ({ exitCode: 1, stdout: "", stderr: "HTTP 401: Bad credentials" })),
      makeRunLoop: (paths) => ({ ...fakeLoop(paths), run: async () => { throw new Error("resume must not run"); } })
    })).toBe(2);
    expect(resumeErrors.join("")).toContain("GitHub authentication for acct has expired or been revoked.\nRun: coord auth login");
  });

  it("validates only the active roster's clones on resume", async () => {
    const fixture = setup();
    selectAccount(fixture.configPath);
    for (const agent of ["codex", "claude", "cursor"]) wireClone(join(fixture.root, `clone-${agent}`));
    expect(await runCli(["start", "1", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
      io: { stdout: () => undefined }, processRunner: accountRunner([]),
      startEffects: async () => ({ cleanup: async () => undefined }), makeRunLoop: fakeLoop
    })).toBe(0);
    const paths = issueRuntimePaths(fixture.runtime, 1);
    const run = () => runCli(["run", "--issue", "1", "--coord-runtime", fixture.runtime], {
      io: { stdout: () => undefined, stderr: () => undefined }, processRunner: accountRunner([]), makeRunLoop: fakeLoop
    });
    plainClone(join(fixture.root, "clone-cursor"), { [helperKey]: ["", helper] });
    expect(await run()).toBe(2);
    writeCursorsState(paths, cursorsStateSchema.parse({ ...readCursorsState(paths), activeRoster: ["codex", "claude"] }));
    expect(await run()).toBe(0);
  });

  it("reports the workspace account through coord auth status", async () => {
    const fixture = setup();
    const status = async (runner: ProcessRunner) => {
      const out: string[] = [], err: string[] = [];
      const code = await runCli(["auth", "status", "--config", fixture.configPath], {
        io: { stdout: (message) => out.push(message), stderr: (message) => err.push(message) }, processRunner: runner
      });
      return { code, out: out.join(""), err: err.join("") };
    };
    const unselected = await status(accountRunner([]));
    expect(unselected).toMatchObject({ code: 0 });
    expect(unselected.out).toContain("--github-account");

    selectAccount(fixture.configPath);
    for (const agent of ["codex", "claude", "cursor"]) wireClone(join(fixture.root, `clone-${agent}`));
    const healthy = await status(accountRunner([]));
    expect(healthy.code).toBe(0);
    expect(healthy.out).toContain("GitHub account: acct\nRepository: example/fixture\n");
    expect(healthy.out).toContain("Status: authenticated as acct; repository access verified; agent clones wired.");

    const expired = await status(accountRunner([], "tok-acct", () => ({ exitCode: 1, stdout: "", stderr: "HTTP 401: Bad credentials" })));
    expect(expired.code).toBe(1);
    expect(expired.err).toContain("GitHub authentication for acct has expired or been revoked.\nRun: coord auth login");
  });
});

describe("CLI manual mode", () => {
  it("excludes start and uninstall throughout manual launch, even before any issue state exists", async () => {
    const f = setup();
    const args = ["manual", "--config", f.configPath, "--coord-runtime", f.runtime];
    const manualUi = vi.fn(async () => {
      expect(() => claimRunner(f.runtime, 1, "start")).toThrow(/manual .*in progress/);
      expect(() => claimRunner(f.runtime, null, "uninstall")).toThrow(/manual .*in progress/);
      return { status: "opened" as const, count: 3 };
    });
    const io = { stdout: vi.fn(), stderr: vi.fn() };
    const options = { manualUi, io, processRunner: successfulStartGit };
    for (const [key, purpose] of [[1, "start"], [null, "uninstall"]] as const) {
      const guard = claimRunner(f.runtime, key, purpose);
      try {
        expect(await runCli(args, options)).toBe(2);
        expect(io.stderr).toHaveBeenLastCalledWith(expect.stringContaining("Coordinator " + purpose));
        expect(manualUi).not.toHaveBeenCalled();
      } finally { guard.release(); }
    }
    expect(await runCli(args, options)).toBe(0);
    expect(manualUi).toHaveBeenCalledOnce();
    expect(currentRunner(f.runtime, 1)).toBeUndefined();
  });

  it("uses one backend for conflicts, manual launch, issue recovery and scoped detach", async () => {
    const { fixture, paths, args } = await pausedSoloIssue();
    const unexpected = () => { throw new Error("unexpected terminal operation"); };
    const preflight = vi.fn<TerminalAdapter["preflight"]>().mockResolvedValue(undefined);
    const ensureSession = vi.fn<TerminalAdapter["ensureSession"]>().mockResolvedValue(undefined);
    const openOwnerAgentClients = vi.fn<TerminalAdapter["openOwnerAgentClients"]>().mockResolvedValue({
      status: "unsupported", commands: ["alternate attach"]
    });
    const confirmLaunch = vi.fn<NonNullable<TerminalAdapter["confirmLaunch"]>>().mockResolvedValue([]);
    const remoteLink = vi.fn(async () => "http://127.0.0.1:41234/launch/" + "b".repeat(64));
    const create = vi.fn<TerminalBackend["create"]>(() => ({
      confirmLaunch, remoteLink,
      sessionName: (key) => `alternate-${key}`, preflight, ensureSession, openOwnerAgentClients,
      startSession: unexpected, stopSession: unexpected, target: unexpected, inspectPane: unexpected,
      capturePane: unexpected, nudge: unexpected, remind: unexpected
    }));
    let live = true;
    const sessionExists = vi.fn<TerminalBackend["sessionExists"]>(async (name) => live && name === "alternate-1");
    const detachIssue = vi.fn<TerminalBackend["detachIssue"]>().mockResolvedValue({
      killedSessions: ["alternate-1"], closedTerminalTitles: [], terminalClose: "skipped"
    });
    const output: string[] = [];
    const dependencies = {
      terminalBackend: { create, sessionExists, detachIssue, detachAllOwnerUiSync: unexpected },
      processRunner: successfulStartGit,
      io: { cwd: fixture.root, stdout: (line: string) => output.push(line), stderr: (line: string) => output.push(line) }
    };
    const workspace = { namespace: null, terminalGroup: paths.terminalGroup };
    const hostPreflight = vi.spyOn(TmuxController.prototype, "preflight").mockImplementation(unexpected);
    const hostEnsure = vi.spyOn(TmuxController.prototype, "ensureSession").mockImplementation(unexpected);
    try {
      expect(await runCli(["manual", ...args], dependencies)).toBe(2);
      expect(sessionExists).toHaveBeenCalledWith("alternate-1", successfulStartGit, fixture.root);
      expect(preflight).not.toHaveBeenCalled();
      expect(ensureSession).not.toHaveBeenCalled();
      live = false;
      expect(await runCli(["manual", ...args], dependencies)).toBe(0);
      expect(create).toHaveBeenCalledWith(workspace);
      const agents = preflight.mock.calls[0]![0];
      expect(agents.map((agent) => agent.id)).toEqual(["codex", "claude", "cursor"]);
      expect(ensureSession).toHaveBeenCalledWith("manual", agents);
      expect(openOwnerAgentClients).toHaveBeenCalledWith("manual", agents, { onlyMissing: true });
      expect(output.join("")).toContain("Manual mode ready in alternate-manual");
      expect(output.join("")).toContain("alternate attach");

      const reply = vi.fn();
      const headless = { ...dependencies, remoteReply: reply };
      confirmLaunch.mockImplementationOnce(async (_, pending) => {
        pending?.("codex still starting");
        return [];
      });
      for (let i = 0; i < 2; i++) expect(await runCli(["manual", ...args], headless)).toBe(0);
      expect(output.join("")).toContain("codex still starting");
      expect(reply).toHaveBeenCalledTimes(2);
      expect(openOwnerAgentClients).toHaveBeenCalledTimes(1);
      for (const options of [dependencies, headless]) {
        confirmLaunch.mockResolvedValueOnce(["codex exited. Last output: missing tool"]);
        output.length = 0;
        expect(await runCli(["manual", ...args], options)).toBe(1);
        expect(output.join("")).toContain("missing tool");
        expect(output.join("")).not.toContain("Manual mode ready");
      }
      expect(reply).toHaveBeenCalledTimes(2);
      const frozen = readFileSync(paths.start, "utf8");
      expect(await runCli(["attach", "1", ...args, "--owner-ui", "xterm"], dependencies)).toBe(0);
      expect(create).toHaveBeenCalledWith(expect.objectContaining({ root: paths.coordRoot, settings: expect.objectContaining({kind: "xterm"}) }));
      expect(readFileSync(paths.start, "utf8")).toBe(frozen);
      expect(sessionExists).toHaveBeenCalledWith("alternate-manual", successfulStartGit, fixture.root);
      const roster = readStartState(paths).agents;
      expect(ensureSession).toHaveBeenCalledWith(1, roster, expect.any(Function), expect.any(Function),
        expect.objectContaining({ paths: expect.objectContaining({ issue: 1 }) }));
      expect(openOwnerAgentClients).toHaveBeenCalledWith(1, roster, { onlyMissing: true, assertAuthority: expect.any(Function) });
      expect(await runCli(["detach", "1", "--dry-run", ...args], dependencies)).toBe(0);
      expect(detachIssue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        ...workspace, issue: 1, agentIds: ["codex"], dryRun: true
      }));
    } finally {
      hostPreflight.mockRestore();
      hostEnsure.mockRestore();
    }
  });

  it("launches every configured agent without GitHub, runtime, or run-loop effects", async () => {
    const fixture = setup();
    const launches: Array<{ namespace: string | null; group: string; agents: string[] }> = [];
    const output: string[] = [];
    const code = await runCli(["manual", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
      io: { stdout: (message) => output.push(message) },
      processRunner: async (argv) => {
        // The shared Grok host is checked; nothing else runs.
        if (argv[3] === "coord-agent-maintenance" && argv.at(-1) === "preflight") return successfulStartGit(argv);
        throw new Error("manual mode must not query GitHub or git");
      },
      sessionExists: async () => false,
      makeRunLoop: () => {
        throw new Error("manual mode must not construct the run loop");
      },
      manualUi: async (input) => {
        launches.push({
          namespace: input.tmuxNamespace,
          group: input.terminalGroup,
          agents: input.agents.map((agent) => agent.id)
        });
        return { status: "opened", count: input.agents.length };
      }
    });
    expect(code).toBe(0);
    expect(launches).toEqual([
      {
        namespace: null,
        group: expect.stringMatching(/^[a-f0-9]{10}$/),
        agents: ["codex", "claude", "cursor"]
      }
    ]);
    expect(output.join("")).toContain("Manual mode ready in coord-manual-");
    for (const label of ["Codex", "Claude", "Cursor"]) {
      expect(output.join("")).toContain(`You are ${label}. Use ${label.toLowerCase()}/<name>`);
      expect(output.join("")).toContain(`Prefix commits with "${label}: "`);
    }
    expect(existsSync(fixture.runtime)).toBe(false);
  });

  it("is idempotent and reports already-open owner clients", async () => {
    const fixture = setup();
    let launches = 0;
    const output: string[] = [];
    const dependencies = {
      processRunner: successfulStartGit,
      io: { stdout: (message: string) => output.push(message) },
      sessionExists: async () => false,
      manualUi: async () => {
        launches += 1;
        return launches === 1 ? ({ status: "opened", count: 3 } as const) : ({ status: "already-open", count: 3 } as const);
      }
    };
    const argv = ["manual", "--config", fixture.configPath, "--coord-runtime", fixture.runtime];
    expect(await runCli(argv, dependencies)).toBe(0);
    expect(await runCli(argv, dependencies)).toBe(0);
    expect(launches).toBe(2);
    expect(output.join("").match(/Manual mode ready/g)).toHaveLength(2);
  });

  it("rejects manual launch while this workspace has a live issue session", async () => {
    const fixture = setup();
    mkdirSync(issueRuntimePaths(fixture.runtime, 7).issueRoot, { recursive: true });
    const errors: string[] = [];
    let launched = false;
    const code = await runCli(["manual", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
      processRunner: successfulStartGit,
      io: { stderr: (message) => errors.push(message) },
      sessionExists: async (name) => name === "coord-7",
      manualUi: async () => {
        launched = true;
        return { status: "already-open", count: 0 };
      }
    });
    expect(code).toBe(2);
    expect(launched).toBe(false);
    expect(errors.join("")).toContain("coord detach 7");
  });

  it("ignores a live issue session durably owned by another config", async () => {
    const fixture = setup();
    expect(
      await runCli(["start", "7", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
        io: { stdout: () => undefined },
        sessionExists: async () => false,
        processRunner: successfulStartGit,
        makeRunLoop: fakeLoop
      })
    ).toBe(0);
    const paths = issueRuntimePaths(fixture.runtime, 7);
    const start = JSON.parse(readFileSync(paths.start, "utf8")) as Record<string, unknown>;
    writeFileSync(paths.start, JSON.stringify({ ...start, configPath: join(fixture.root, "other-config.json") }));

    let launched = false;
    expect(
      await runCli(["manual", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
        processRunner: successfulStartGit,
        io: { stdout: () => undefined },
        sessionExists: async (name) => name === "coord-7",
        manualUi: async () => {
          launched = true;
          return { status: "already-open", count: 3 };
        }
      })
    ).toBe(0);
    expect(launched).toBe(true);
  });

  it("rejects new and resumed automated entry points while manual UI is live", async () => {
    const fixture = setup();
    const isManual = async (name: string) => name.startsWith("coord-manual-");
    const errors: string[] = [];
    expect(
      await runCli(["start", "7", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
        io: { stderr: (message) => errors.push(message) },
        sessionExists: isManual,
        processRunner: async () => {
          throw new Error("conflict must fail before issue lookup");
        }
      })
    ).toBe(2);
    expect(errors.join("")).toContain("coord detach manual");

    expect(
      await runCli(["start", "8", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
        io: { stdout: () => undefined },
        sessionExists: async () => false,
        processRunner: successfulStartGit,
        makeRunLoop: fakeLoop
      })
    ).toBe(0);
    errors.length = 0;
    let resumed = false;
    expect(
      await runCli(["run", "--issue", "8", "--coord-runtime", fixture.runtime], {
        io: { stderr: (message) => errors.push(message) },
        sessionExists: isManual,
        makeRunLoop: () => ({
          initializeEffects: async () => undefined,
          runTick: async () => readCursorsState(issueRuntimePaths(fixture.runtime, 8)),
          run: async () => {
            resumed = true;
          }
        })
      })
    ).toBe(2);
    expect(resumed).toBe(false);
    expect(errors.join("")).toContain("coord detach manual");

    for (const argv of [
      ["8", "--config", fixture.configPath, "--coord-runtime", fixture.runtime],
      ["attach", "8", "--config", fixture.configPath, "--coord-runtime", fixture.runtime]
    ]) {
      errors.length = 0;
      expect(
        await runCli(argv, {
          io: { stderr: (message) => errors.push(message) },
          sessionExists: isManual,
          makeRunLoop: () => {
            throw new Error("conflict must fail before automated resume");
          }
        })
      ).toBe(2);
      expect(errors.join("")).toContain("coord detach manual");
    }

    // With the owner's consent the leftover manual session is closed (clones
    // checked first) and the issue starts without a separate detach.
    const questions: string[] = [];
    const output: string[] = [];
    const owner = claimRunner(fixture.runtime, 8, "coordinator");
    try {
      errors.length = 0;
      expect(await runCli(["start", "9", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
        io: { stdout: message => output.push(message), stderr: message => errors.push(message) },
        sessionExists: isManual, confirm: async () => true, processRunner: successfulStartGit, makeRunLoop: fakeLoop
      })).toBe(2);
      expect(errors.join("")).toContain("coord detach 8");
      expect(output.join("")).not.toContain("Detached manual mode");
    } finally { owner.release(); }
    expect(
      await runCli(["start", "9", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
        io: { stdout: (message) => output.push(message) },
        sessionExists: isManual,
        confirm: async (question) => { questions.push(question); return true; },
        processRunner: successfulStartGit,
        makeRunLoop: fakeLoop
      })
    ).toBe(0);
    expect(questions).toEqual([expect.stringContaining("Manual mode is still open for this workspace")]);
    expect(output.join("")).toContain("Detached manual mode");
    expect(output.join("")).toContain("Started issue 9");

    // A same-issue session left with no runtime is caught before any effect.
    errors.length = 0;
    expect(
      await runCli(["start", "10", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
        io: { stderr: (message) => errors.push(message) },
        sessionExists: async (name) => name.startsWith("coord-10"),
        processRunner: async (argv) => {
          if (argv.at(-1) === "preflight") return successfulStartGit(argv);
          throw new Error("a leftover session must refuse before issue lookup");
        }
      })
    ).toBe(2);
    expect(errors.join("")).toContain("Run `coord detach 10` first");
    expect(existsSync(issueRuntimePaths(fixture.runtime, 10).issueRoot)).toBe(false);
  });

  it("dispatches exact manual teardown and advertises both manual commands", async () => {
    const fixture = setup();
    const output: string[] = [];
    expect(
      await runCli(["detach", "manual", "--config", fixture.configPath, "--coord-runtime", fixture.runtime, "--dry-run"], {
        io: { stdout: (message) => output.push(message) }
      })
    ).toBe(0);
    expect(output.join("")).toContain("Detached manual mode");
    expect(output.join("")).toContain("Clone readiness:");

    output.length = 0;
    expect(await runCli(["--help"], { io: { stdout: (message) => output.push(message) } })).toBe(0);
    expect(output.join("")).toContain("coord manual");
    expect(output.join("")).toContain("coord detach manual");
    expect(output.join("")).toContain("coord analytics --issue");
  });
});

describe("CLI", () => {
  it("rejects invalid wipe product paths without changing repositories or runtime", async () => {
    const product = gitRepo();
    const { productRoot } = product;
    const { configPath } = configuredWorkspace({ productRoot, coordRoot: product.coordRoot, agents: ["codex"] });
    addConfig(productRoot, { [OWNER_WORKSPACE_CONFIG_KEY]: configPath });
    const paths = issueRuntimePaths(product.coordRoot, 392, join(product.workspaceRoot, "completes"));
    const drop = agentRuntimePaths(paths, "codex");
    mkdirSync(paths.issueRoot, { recursive: true });
    mkdirSync(drop.completeDir, { recursive: true });
    writeFileSync(paths.journal, "runtime sentinel\n");
    writeFileSync(drop.complete, "mailbox sentinel\n");
    fixtureGit(productRoot, "commit", "-q", "--allow-empty", "-m", "base");
    writeFileSync(join(productRoot, "README.md"), "staged work\n");
    fixtureGit(productRoot, "add", "README.md");
    writeFileSync(join(productRoot, "README.md"), "unstaged work\n");
    writeFileSync(join(productRoot, "untracked.txt"), "untracked work\n");
    const files = [configPath, paths.journal, drop.complete, ...[".git/HEAD", ".git/refs/heads/main", ".git/config", ".git/index",
      "README.md", "untracked.txt"].map((path) => join(productRoot, path))];
    const snapshot = () => files.map((path) => readFileSync(path));
    const before = snapshot();
    const missing = join(product.workspaceRoot, "coordinator");
    for (const flags of [["--product", "coordinator"], ["--product", missing], []]) {
      const stdout: string[] = [];
      const stderr: string[] = [];
      expect(await runCli(["wipe-issue", "392", "--force", ...flags], {
        io: { cwd: product.workspaceRoot, stdout: (text) => stdout.push(text), stderr: (text) => stderr.push(text) }
      })).toBe(2);
      expect(stderr.join("")).toContain(flags.length === 0 ? "not a Git worktree" : "working directory does not exist");
      expect(stderr.join("")).toContain(flags.length === 0 ? product.workspaceRoot : missing);
      expect(stderr.join("")).not.toContain("spawnSync");
      expect(stdout).toEqual([]);
      expect(existsSync(missing)).toBe(false);
      expect(snapshot()).toEqual(before);
    }
  });

  it("does not accept COORD_ROOT instead of explicit or worktree context", async () => {
    const fixture = setup();
    const messages: string[] = [];
    const result = await runCli(["start", "1", "--profile", "solo", "--coord-runtime", fixture.runtime], {
      io: { stderr: (message) => messages.push(message) }
    });
    expect(result).toBe(2);
    expect(messages.join("")).toContain("--coord-runtime needs --config");

    messages.length = 0;
    expect(
      await runCli(["run", "--issue", "1"], {
        io: {
          cwd: fixture.root,
          env: { COORD_ROOT: fixture.runtime },
          stderr: (message) => messages.push(message)
        }
      })
    ).toBe(2);
    expect(messages.join("")).toContain("not a Git worktree");
  });

  it("starts from the exact origin baseline and exposes only the caller action", async () => {
    const fixture = setup();
    const output: string[] = [];
    const asked: unknown[] = [];
    const result = await runCli(
      ["start", "1", "--profile", "solo", "--config", fixture.configPath, "--coord-runtime", fixture.runtime],
      {
        io: { cwd: fixture.root, stdout: (message) => output.push(message) },
        processRunner: async (argv, cwd) => {
          if (argv.includes("rev-parse")) asked.push([argv, cwd]);
          return successfulStartGit(argv);
        },
        makeRunLoop: fakeLoop
      }
    );
    expect(result).toBe(0);
    // The commit coord itself runs from, whatever directory the owner is in.
    expect(asked).toEqual([[["git", "rev-parse", "--verify", "HEAD^{commit}"], repoRoot]]);
    const paths = issueRuntimePaths(fixture.runtime, 1);
    expect(readStartState(paths)).toMatchObject({ baselineSha, trustedSourceCommit: trustedSourceSha });
    const start = readStartState(paths);
    const cursors = readCursorsState(paths);
    const runtime = agentRuntimePaths(paths, "codex");
    writeAction(paths.coordRoot, runtime.action, buildOrder(paths, start, cursors, "codex", "R1.join", null));

    output.length = 0;
    expect(
      await runCli(["next", "--issue", "1", "--coord-runtime", fixture.runtime, "--agent", "codex"], {
        io: { stdout: (message) => output.push(message) }
      })
    ).toBe(0);
    const action = output.join("");
    expect(action).toContain("requiredPath: .signals/issue-1/participation-ready-codex.json");
    expect(action).not.toContain("stepId:");
    expect(action).not.toContain("evidence:");
    expect(action).not.toContain("gate-");
    expect(readFileSync(runtime.action, "utf8")).toBe(action);
  });

  it("prints chosen pin and PR fields from coord status", async () => {
    const fixture = setup();
    expect(
      await runCli(
        ["start", "1", "--profile", "solo", "--config", fixture.configPath, "--coord-runtime", fixture.runtime],
        { processRunner: successfulStartGit, makeRunLoop: fakeLoop }
      )
    ).toBe(0);
    const output: string[] = [];
    expect(
      await runCli(["status", "--issue", "1", "--coord-runtime", fixture.runtime], {
        io: { stdout: (message) => output.push(message) }
      })
    ).toBe(0);
    expect(output.join("")).toContain("Issue 1:");
    expect(output.join("")).toContain("Final commit (PR head):");
    expect(output.join("")).toContain("Pull request handling: coordinator opens a draft; you review and merge");
  });

  it("freezes the final reviewer preference at start and skips only an owed review, leaving other pauses alone", async () => {
    const fixture = setup();
    const io = { stdout: (line: string) => output.push(line), stderr: (line: string) => errors.push(line) };
    const output: string[] = [];
    const errors: string[] = [];
    const deps = { processRunner: successfulStartGit, makeRunLoop: fakeLoop, io };
    const begin = (issue: string, ...extra: string[]) =>
      runCli(["start", issue, ...extra, "--config", fixture.configPath, "--coord-runtime", fixture.runtime], deps);
    const saved = (issue: number) => readStartState(issueRuntimePaths(fixture.runtime, issue)).finalReviewer;
    expect(await begin("1")).toBe(0);
    expect(await begin("2", "--profile", "solo")).toBe(0);
    writeFileSync(fixture.configPath, JSON.stringify({ ...JSON.parse(readFileSync(fixture.configPath, "utf8")), finalReviewer: "codex" }));
    expect(await begin("3")).toBe(0);
    expect([saved(1), saved(2), saved(3)]).toEqual(["antigravity", undefined, "codex"]);
    const checked = (issue: number) => readStartState(issueRuntimePaths(fixture.runtime, issue)).reviewVerification;
    expect([checked(1), checked(2)]).toEqual([true, undefined]);

    const skip = (issue: string) => runCli(["skip-final-review", "--issue", issue, "--coord-runtime", fixture.runtime], deps);
    expect(await skip("2")).toBe(2);
    expect(errors.at(-1)).toContain("This issue has no final review");
    expect(await skip("1")).toBe(2);
    expect(errors.at(-1)).toContain("nothing to skip");

    // Antigravity is not in this workspace, so the review falls to codex, which is held on a usage limit.
    const paths = issueRuntimePaths(fixture.runtime, 1);
    const state = readCursorsState(paths);
    const [actionId, now, pin] = [actionIdFor("codex"), state.updatedAt, gitSha("agreed")];
    const consensus = { kind: "consensus", algorithm: "unanimous-active-roster-v1", inputSetHash: "a".repeat(64), activeRoster: state.activeRoster,
      inputs: [{ kind: "revision", agent: "claude", submissionSha: gitSha("revision"), path: ".signals/issue-1/revision-ready-claude-round-1.json", productPin: pin }],
      decisionId: `consensus:${"a".repeat(64)}:r1`, supersedes: null, decidedAt: now, round: 1, consensusPin: pin };
    const hold = (id: string, agent: string, action: string) => ({ id, agent, actionId: action, sessionId: null, reason: "vendor-wait", evidenceId: agent,
      observedAt: now, resetsAt: null, confidence: "unknown", retryOwner: "owner" });
    writeCursorsState(paths, cursorsStateSchema.parse({ ...state, manualPaused: true, paused: true,
      issueCursor: { stepId: "R6.final-review", gateId: "gate-6-consensus", round: 1 },
      agents: { ...state.agents, codex: { ...state.agents.codex, stepId: "R6.final-review", actionId, status: "ordered" } },
      actionSafety: { codex: { actionId, sends: 1, lastSendAt: now, activityAt: now } },
      holds: [hold("20000000-0000-4000-8000-000000000001", "codex", actionId), hold("20000000-0000-4000-8000-000000000002", "claude", actionIdFor("claude"))],
      finalReview: { skipped: null, authority: { consensus, author: "claude", plans: [], verification: null,
        revision: { agent: "claude", commitSha: gitSha("revision"), path: ".signals/issue-1/revision-ready-claude-round-1.json" } },
      assignment: { actionId, agent: "codex", round: 1, targetSha: pin, reservedAt: now, restart: null, sessionId: "new", lostSessionId: null, waiting: null } } }));
    const runtime = agentRuntimePaths(paths, "codex");
    writeFileSync(runtime.action, "the withdrawn review");
    expect(await skip("1")).toBe(0);
    expect(output.at(-1)).toContain("Final review skipped");
    expect(readCursorsState(paths)).toMatchObject({ manualPaused: true, paused: true, holds: [{ agent: "claude" }],
      agents: { codex: { actionId: null, status: "idle" } }, finalReview: { assignment: null, skipped: { by: "owner" } } });
    expect(existsSync(runtime.action)).toBe(false);
    expect(readJournal(paths).filter((event) => ["final-review-skipped", "hold-released", "resumed"].includes(event.type)).map((event) => event.type))
      .toEqual(["hold-released", "final-review-skipped"]);
  });

  it("resumes only the selected hold, audits budget resets, and reports remaining pauses", async () => {
    const fixture = setup();
    expect(await runCli(["start", "1", "--profile", "solo", "--config", fixture.configPath, "--coord-runtime", fixture.runtime],
      { processRunner: successfulStartGit, makeRunLoop: fakeLoop })).toBe(0);
    const paths = issueRuntimePaths(fixture.runtime, 1);
    const current = readCursorsState(paths);
    const actionId = actionIdFor("codex");
    const id = "20000000-0000-4000-8000-000000000001";
    writeCursorsState(paths, cursorsStateSchema.parse({ ...current, manualPaused: true, paused: true,
      agents: { ...current.agents, codex: { ...current.agents.codex, actionId } },
      actionSafety: { codex: { actionId, sends: 4, lastSendAt: current.updatedAt, activityAt: current.updatedAt } },
      holds: [{ id, agent: "codex", actionId, sessionId: null, reason: "nudge-loop", evidenceId: "budget",
        observedAt: current.updatedAt, resetsAt: null, confidence: "unknown", retryOwner: "owner" }] }));
    const output: string[] = [];
    const errors: string[] = [];
    const io = { stdout: (s: string) => output.push(s), stderr: (s: string) => errors.push(s) };
    const args = ["--issue", "1", "--coord-runtime", fixture.runtime];
    // A run refused for its clones keeps its pause, hold and budget.
    expect(await runCli(["start", "2", "--profile", "solo", "--config", fixture.configPath, "--coord-runtime", fixture.runtime],
      { processRunner: successfulStartGit, makeRunLoop: fakeLoop })).toBe(0);
    const held = readCursorsState(paths);
    for (const conflict of ["live", "leftover"]) {
      const live = conflict === "live" ? claimRunner(fixture.runtime, 2, "coordinator") : undefined;
      try {
        for (const release of [[], ["--hold", id, "--reset-nudge-budget"]]) {
          errors.length = 0;
          expect(await runCli(["resume", ...args, "--run", ...release], { io, processRunner: successfulStartGit, makeRunLoop: fakeLoop,
            sessionExists: async name => !live && name === "=coord-2" })).toBe(2);
          expect(errors.join("")).toContain("uses the same clones (codex)");
          expect(readCursorsState(paths)).toEqual(held);
        }
      } finally { live?.release(); }
    }
    expect(await runCli(["resume", ...args], { io })).toBe(0);
    expect(readCursorsState(paths).paused).toBe(true);
    expect(output.join("")).toContain("1 active hold");
    // Journal pause/resume describes effective workflow state for analytics,
    // not the manual flag changing underneath an independent safety hold.
    expect(readJournal(paths).filter((event) => event.type === "resumed")).toHaveLength(0);
    expect(await runCli(["pause", ...args], { io })).toBe(0);
    expect(await runCli(["resume", ...args], { io })).toBe(0);
    expect(readJournal(paths).filter((event) => event.type === "paused" || event.type === "resumed")).toHaveLength(0);
    expect(await runCli(["restart-action", ...args], { io })).toBe(2);
    expect(await runCli(["resume", ...args, "--reset-nudge-budget"], { io })).toBe(2);
    expect(await runCli(["resume", ...args, "--hold", id], { io })).toBe(2);
    expect(await runCli(["resume", ...args, "--hold", id, "--reset-nudge-budget"], { io })).toBe(0);
    expect(readCursorsState(paths)).toMatchObject({ paused: false, holds: [], actionSafety: { codex: { sends: 0 } } });
    expect(readJournal(paths).filter((event) => event.type === "hold-released")).toEqual([
      expect.objectContaining({ details: expect.objectContaining({ hold: id, resetNudgeBudget: true }) })
    ]);
    expect(readJournal(paths).filter((event) => event.type === "resumed")).toHaveLength(1);
    expect(readJournal(paths).slice(-2).map((event) => event.type)).toEqual(["hold-released", "resumed"]);
  });

  it("resolves scoped agent recovery under the lock and runs only on explicit request", async () => {
    const f = setup();
    await runCli(["start", "1", "--config", f.configPath, "--coord-runtime", f.runtime],
      { processRunner: successfulStartGit, makeRunLoop: fakeLoop });
    const paths = issueRuntimePaths(f.runtime, 1);
    const current = readCursorsState(paths);
    const holds = ["codex", "claude"].map((agent, index) => ({
      id: `20000000-0000-4000-8000-00000000000${index + 1}`, agent, actionId: actionIdFor(agent), sessionId: null,
      reason: index === 0 ? "nudge-loop" : "unobservable", evidenceId: agent, observedAt: current.updatedAt,
      resetsAt: null, confidence: "unknown", retryOwner: "owner"
    }));
    const held = cursorsStateSchema.parse({ ...current, paused: true, manualPaused: true, holds,
      agents: { ...current.agents, ...Object.fromEntries(holds.map((hold) =>
        [hold.agent, { ...current.agents[hold.agent], actionId: hold.actionId }])) },
      actionSafety: Object.fromEntries(holds.map((hold) => [hold.agent,
        { actionId: hold.actionId, sends: 4, lastSendAt: current.updatedAt, activityAt: current.updatedAt }])) });
    writeCursorsState(paths, held);
    let runs = 0;
    const errors: string[] = [];
    const deps = { io: { stdout: () => undefined, stderr: (s: string) => errors.push(s) },
      makeRunLoop: () => ({ ...fakeLoop(paths), run: async () => { runs++; } }) };
    const args = ["resume", "--issue", "1", "--coord-runtime", f.runtime];
    const rejectUnchanged = async (flags: string[], sessionExists?: (name: string) => Promise<boolean>) => {
      const before = readFileSync(paths.cursors, "utf8");
      const journal = readFileSync(paths.journal, "utf8");
      expect(await runCli([...args, ...flags], { ...deps, ...(sessionExists ? { sessionExists } : {}) })).toBe(2);
      expect(readFileSync(paths.cursors, "utf8")).toBe(before);
      expect(readFileSync(paths.journal, "utf8")).toBe(journal);
      expect(runs).toBe(0);
    };
    for (const flags of [
      ["--agent", "unknown"], ["--agent", "cursor"],
      ["--agent", "codex", "--hold", holds[0]!.id], ["--agent", "codex"],
      ["--agent", "claude", "--reset-nudge-budget"]
    ]) await rejectUnchanged(flags);

    writeCursorsState(paths, cursorsStateSchema.parse({ ...held,
      holds: [...held.holds, { ...held.holds[0], id: "20000000-0000-4000-8000-000000000003" }] }));
    await rejectUnchanged(["--agent", "codex", "--reset-nudge-budget"]);
    expect(errors.join("")).toContain("2 active holds");
    expect(errors.join("")).toContain("20000000-0000-4000-8000-000000000003");
    writeCursorsState(paths, cursorsStateSchema.parse({ ...held,
      agents: { ...held.agents, codex: { ...held.agents.codex, actionId: "10000000-0000-4000-8000-000000000099" } } }));
    await rejectUnchanged(["--agent", "codex", "--reset-nudge-budget"]);
    expect(errors.join("")).toContain("retired work");
    writeCursorsState(paths, held);
    await rejectUnchanged(["--agent", "codex", "--reset-nudge-budget", "--run"], async () => true);
    expect(errors.join("")).toContain("coord detach manual");

    expect(await runCli([...args, "--agent", "codex", "--reset-nudge-budget"], deps)).toBe(0);
    expect(runs).toBe(0);
    expect(readCursorsState(paths)).toMatchObject({ manualPaused: true, paused: true,
      holds: [expect.objectContaining({ agent: "claude" })], actionSafety: { codex: { sends: 0 } } });
    expect(readJournal(paths).filter((event) => event.type === "hold-released")).toEqual([
      expect.objectContaining({ details: expect.objectContaining({ hold: holds[0]!.id, resetNudgeBudget: true }) })
    ]);
    expect(await runCli([...args, "--agent", "claude", "--run"], deps)).toBe(0);
    expect(runs).toBe(1);
    expect(readCursorsState(paths)).toMatchObject({ manualPaused: true, paused: true, holds: [] });
    expect(await runCli([...args, "--run"], deps)).toBe(0);
    expect(runs).toBe(2);
    expect(readCursorsState(paths)).toMatchObject({ manualPaused: false, paused: false, holds: [] });
  });

  it("prints all four analytics sections, rejects unknown flags, and fails clearly without a journal", async () => {
    const fixture = setup();
    expect(
      await runCli(
        ["start", "1", "--profile", "solo", "--config", fixture.configPath, "--coord-runtime", fixture.runtime],
        { processRunner: successfulStartGit, makeRunLoop: fakeLoop }
      )
    ).toBe(0);
    const paths = issueRuntimePaths(fixture.runtime, 1);
    installFormat4JournalFixture(paths.journal);
    const home = join(fixture.root, "home");
    const transcript = join(
      home,
      ".codex",
      "sessions",
      "2026",
      "08",
      "21",
      "rollout-fixture-session-codex.jsonl"
    );
    mkdirSync(join(transcript, ".."), { recursive: true });
    copyFileSync(join(process.cwd(), "test", "support", "fixtures", "transcript-codex.jsonl"), transcript);

    const output: string[] = [];
    expect(
      await runCli(["analytics", "--issue", "1", "--coord-runtime", fixture.runtime], {
        home,
        io: { stdout: (message) => output.push(message) }
      })
    ).toBe(0);
    expect(output.join("")).toContain("Time\n");
    expect(output.join("")).toContain("Phase count\n");
    expect(output.join("")).toContain("Token count\n");
    expect(output.join("")).toContain("Tool count\n");

    const errors: string[] = [];
    expect(
      await runCli(["analytics", "--issue", "1", "--coord-runtime", fixture.runtime, "--json", "true"], {
        io: { stderr: (message) => errors.push(message) }
      })
    ).toBe(2);
    expect(errors.join("")).toContain("Unknown option --json");

    rmSync(paths.journal);
    errors.length = 0;
    expect(
      await runCli(["analytics", "--issue", "1", "--coord-runtime", fixture.runtime], {
        io: { stderr: (message) => errors.push(message) }
      })
    ).toBe(2);
    expect(errors.join("")).toContain("No journal exists for issue 1");
  });

  it("reports both published format-4 elections in single and summary analytics", async () => {
    const { configPath, runtime } = setup();
    expect(await runCli(["start", "1", "--config", configPath, "--coord-runtime", runtime], {
      processRunner: successfulStartGit, makeRunLoop: fakeLoop, io: { stdout: () => undefined }
    })).toBe(0);
    const paths = issueRuntimePaths(runtime, 1);
    const state = readCursorsState(paths);
    const output: string[] = [];
    const report = async (flag: string) => {
      output.length = 0;
      expect(await runCli(["analytics", flag, "1", "--coord-runtime", runtime], {
        home: null, io: { stdout: (s) => output.push(s) }
      })).toBe(0);
      return output.join("");
    };
    expect(await report("--issue")).toContain("Issue 1  pending");
    writeCursorsState(paths, { ...state, completed: false, abandoned: true });
    const abandoned = await report("--issue");
    expect(abandoned.split("\n").filter((line) => line === "- Issue 1  missing")).toHaveLength(2);
    expect(abandoned).not.toContain("Issue 1  pending");

    const { activeRoster, updatedAt: now } = state;
    for (const stepId of ["R3.plan-ballot", "R5.compare-ballot"] as const) {
      const plan = stepId === "R3.plan-ballot";
      const batch = publishedBallotBatchFixture({ activeRoster, createdAt: now, commitSha: gitSha(stepId),
        kind: plan ? "plan-ballot-batch" : "comparison-ballot-batch" });
      batch.batchId = actionIdFor(plan ? "p" : "i");
      for (const [i, agent] of activeRoster.entries()) {
        state.accepted.push({ agent, round: null, acceptedAt: now, submissionSha: gitSha(stepId + agent),
          stepId: plan ? "R2.plan" : "R4.implement",
          path: plan ? ".plans/issue-1/plan.md" : `.signals/issue-1/implementation-ready-${agent}.json`,
          ...(plan ? {} : { productPin: gitSha(agent) }) });
        const choice = plan || agent === "codex" ? "codex" : "claude";
        const response = { agent, actionId: actionIdFor(String(state.acceptedResponses.length)),
          responseSha256: responseDigest(stepId + agent) };
        batch.responses[i] = response;
        state.acceptedResponses.push({ ...acceptedResponseFixture({ stepId, agent, choice, acceptedAt: now }),
          ...response, path: batch.paths[i] });
      }
      state.ballotBatches.push(batch);
    }
    state.derived.planSelection = computePlanSelectionDerived(state, now);
    state.derived.implementationSelection = computeImplementationSelectionDerived(state, now);
    writeCursorsState(paths, { ...state, completed: true });
    for (const flag of ["--issue", "--issues"]) {
      const text = await report(flag);
      expect(text).toContain("Plan (R3.plan-ballot)\n- Issue 1  selected=codex  unanimous  voters=3");
      expect(text).toContain("Implementation (R5.compare-ballot)\n- Issue 1  selected=claude  majority  voters=3");
      expect(text).not.toContain("fixture rationale");
    }
  });

  it("combines verified historical analytics across roots and separates run and stage exclusions", async () => {
    const { fixture, paths } = await pausedSoloIssue();
    const other = join(fixture.root, "second,root");
    const roster = ["a", "b"];
    const accepted = roster.map((agent) => ({
      agent, choice: agent, path: `ballot-${agent}.json`, stepId: "R3.plan-ballot", round: null, submissionSha: agent.repeat(40)
    }));
    const createdAt = "2026-08-21T00:00:00.000Z";
    const save = (issue: number, formatVersion: 2 | 3, completed: boolean, incomplete = false) => {
      const target = issueRuntimePaths(issue === 2 ? other : fixture.runtime, issue);
      mkdirSync(target.issueRoot, { recursive: true });
      writeFileSync(target.start, JSON.stringify({ formatVersion, issue, originalRoster: roster, createdAt,
        profile: "historical", configPath: fixture.configPath }));
      writeFileSync(target.cursors, JSON.stringify({ formatVersion, completed, abandoned: formatVersion === 3 ? null : undefined,
        activeRoster: roster, accepted,
        derived: { planSelection: {
          kind: "plan-selection", algorithm: "plurality-active-roster-v1", selectedAgents: ["a"], activeRoster: roster,
          inputSetHash: "c".repeat(64), decisionId: `plan-selection:${"c".repeat(64)}`, supersedes: null, decidedAt: createdAt,
          inputs: [
            ...roster.map((agent) => ({ agent, kind: "plan", path: "plan.md", submissionSha: agent.repeat(40) })),
            ...accepted.slice(0, incomplete ? 1 : 2).map(({ agent, path, submissionSha }) =>
              ({ kind: "plan-ballot", agent, path, submissionSha }))
          ]
        } }
      }));
      writeFileSync(target.journal, JSON.stringify({ formatVersion, sequence: 0, type: "started", at: createdAt,
        details: { issue, profile: formatVersion === 2 ? "solo" : "reviewed" } }) + "\n");
      return target;
    };
    const complete = save(2, 3, true);
    save(3, 3, true, true);
    save(4, 3, false);
    save(5, 2, false);
    save(6, 2, true);
    const mismatch = save(7, 3, true);
    copyFileSync(complete.start, mismatch.start);
    const corrupt = save(8, 3, true);
    writeFileSync(corrupt.start, "{");
    writeCursorsState(paths, { ...readCursorsState(paths), completed: true, abandoned: true });
    const bytes = () => [complete.start, complete.cursors, complete.journal].map((file) => readFileSync(file, "utf8"));
    const before = bytes();
    const output: string[] = [];
    const io = { env: { COORD_ISSUE: "42" }, stdout: (s: string) => output.push(s), stderr: (s: string) => output.push(s) };
    const locations = ["--coord-runtime", fixture.runtime, "--coord-runtime", other, "--coord-runtime", other + "/."];
    expect(await runCli(["analytics", "--issues", "9,8,7,6,5,4,3,2,1, 02", ...locations], { io })).toBe(0);
    const text = output.join("");
    expect(text).toContain("Runs requested=9 completed=3 excluded=6");
    for (const [issue, reason] of [[1, "abandoned"], [4, "unfinished"], [5, "unfinished"], [7, "mismatched issue"],
      [8, "unreadable"], [9, "missing"]]) expect(text).toContain(`Issue ${issue} excluded (${reason})`);
    expect(text).toContain("Issue 2  selected=a  tie-break  voters=2  votes [a=1 b=1]");
    expect(text.indexOf("Issue 2 ")).toBeLessThan(text.indexOf("Issue 3 "));
    expect(text).toContain("Elections=1 ballots=2 self=2");
    expect(text).toContain("missing=1 superseded=0 solo=1 outside profile=0");
    expect(text).toContain("missing=0 superseded=0 solo=1 outside profile=2");
    expect(text).not.toContain("Token count");
    output.length = 0;
    expect(await runCli(["analytics", "--issue", "2", "--coord-runtime", other], { io })).toBe(0);
    expect(output.join("")).toContain("runtime format 3 (legacy read-only)");
    expect(output.join("")).toContain("selected=a");
    expect(bytes()).toEqual(before);
    output.length = 0;
    expect(await runCli(["analytics", "--issues", "1,4,9", ...locations], { io })).toBe(0);
    expect(output.join("")).toContain("No completed runs");
    expect(await runCli(["analytics", "--issue", "4", "--coord-runtime", fixture.runtime], { io })).toBe(2);
    expect(output.join("")).toContain("is not completed");

    mkdirSync(issueRuntimePaths(other, 6).issueRoot);
    output.length = 0;
    expect(await runCli(["analytics", "--issues", "2,6", ...locations], { io })).toBe(2);
    expect(output.join("")).toContain("Issue 6 exists in multiple runtime roots.");
    expect(output.join("")).not.toContain("Runs requested=");
    symlinkSync(complete.issueRoot, issueRuntimePaths(other, 10).issueRoot);
    for (const args of [
      ["--issues", "2,10", ...locations],
      ["--issues", "2", ...locations, "--coord-runtime", join(fixture.root, "absent")],
      ["--issues", "2", "--product", fixture.root], ["--issues", "2", "--product", fixture.root, ...locations],
      ["--issue", "2", ...locations], ["--issues", "2", "--issue", "2", ...locations],
      ...["2,,3", "0", "2.0", "2e1", "9007199254740992"].map((list) => ["--issues", list, ...locations])
    ]) {
      output.length = 0;
      expect(await runCli(["analytics", ...args], { io }), args.join(" ")).toBe(2);
      expect(output.join("")).not.toContain("Runs requested=");
    }
  });

  it.each(["journal", "start"] as const)("keeps damaged %s data out of both analytics output streams", async (file) => {
    const { fixture, paths } = await pausedSoloIssue();
    writeFileSync(paths[file], '{"type":"response-accepted","details":{"choice":"secret-vote","x":!}}\n',
      { flag: file === "journal" ? "a" : "w" });
    for (const flag of ["--issue", "--issues"]) {
      const output: string[] = [];
      const capture = (message: string) => output.push(message);
      const code = await runCli(["analytics", flag, "1", "--coord-runtime", fixture.runtime],
        { io: { stdout: capture, stderr: capture } });
      expect(code).toBe(flag === "--issue" ? 2 : 0);
      expect(output.join("")).toContain(flag === "--issue" ? "Cannot read analytics for issue 1." : "excluded (unreadable)");
      expect(output.join("")).not.toMatch(/secret-vote|choice|SyntaxError/);
    }
  });

  it("keeps workspace and path safety guidance for single-run analytics", async () => {
    const { fixture: { root, runtime }, paths } = await pausedSoloIssue();
    const output: string[] = [];
    const capture = (message: string) => output.push(message);
    const io = { cwd: root, stdout: capture, stderr: capture };
    expect(await runCli(["analytics", "--issue", "1", "--product", root], { io })).toBe(2);
    expect(output.join("")).toContain("run from an onboarded repository or pass --product");
    output.length = 0;
    writeFileSync(paths.start, JSON.stringify({ ...readStartState(paths), completesRoot: join(runtime, "secret-vote") }));
    expect(await runCli(["analytics", "--issue", "1", "--coord-runtime", runtime], { io })).toBe(2);
    expect(output.join("")).toContain("overlaps the coordinator runtime");
    expect(output.join("")).not.toContain("secret-vote");
  });

  it("reports completed format-2 analytics read-only while run remains fail-closed", async () => {
    const fixture = setup();
    expect(
      await runCli(
        ["start", "1", "--profile", "solo", "--config", fixture.configPath, "--coord-runtime", fixture.runtime],
        { processRunner: successfulStartGit, makeRunLoop: fakeLoop }
      )
    ).toBe(0);
    const paths = issueRuntimePaths(fixture.runtime, 1);
    writeFileSync(
      paths.start,
      `${JSON.stringify({ ...JSON.parse(readFileSync(paths.start, "utf8")), formatVersion: 2 }, null, 2)}\n`
    );
    writeFileSync(
      paths.cursors,
      `${JSON.stringify({ ...JSON.parse(readFileSync(paths.cursors, "utf8")), formatVersion: 2, completed: true, abandoned: null }, null, 2)}\n`
    );
    copyFileSync(
      join(process.cwd(), "test", "support", "fixtures", "analytics-journal-format2.jsonl"),
      paths.journal
    );

    const output: string[] = [];
    expect(
      await runCli(["analytics", "--issue", "1", "--coord-runtime", fixture.runtime], {
        io: { stdout: (message) => output.push(message) }
      })
    ).toBe(0);
    expect(output.join("")).toContain("Source: runtime format 2 (legacy read-only); skipped journal records=1");
    expect(output.join("")).toContain("elapsed=0.13 min paused=0.02 min unpaused=0.12 min");
    expect(output.join("")).toContain("duration=unavailable");
    expect(output.join("")).not.toContain("Token count");

    const errors: string[] = [];
    expect(
      await runCli(["run", "--issue", "1", "--coord-runtime", fixture.runtime], {
        io: { stderr: (message) => errors.push(message) }
      })
    ).toBe(2);
    expect(errors.join("")).toContain("Runtime format versions 2 and 3 are no longer supported");
  });

  it("binds the digest to the mandatory GitHub issue independently of optional paths", async () => {
    const fixture = setup();
    const config = readConfig(fixture.configPath);
    const issue1 = automationDigestMaterial(
      fixture.configPath,
      config,
      1,
      renderGitHubIssueSnapshot(issueSnapshot(1))
    );
    const issue7 = automationDigestMaterial(
      fixture.configPath,
      config,
      7,
      renderGitHubIssueSnapshot(issueSnapshot(7))
    );
    const editedIssue1 = automationDigestMaterial(
      fixture.configPath,
      config,
      1,
      renderGitHubIssueSnapshot(issueSnapshot(1, "Edited body"))
    );
    expect(issue7.digest).not.toBe(issue1.digest);
    expect(editedIssue1.digest).not.toBe(issue1.digest);
    expect(issue7.sources.map((source) => source.id)).toEqual(["config", "github-issue"]);

    const elsewhere = mkdtempSync(join(tmpdir(), "coord-other-cwd-"));
    roots.push(elsewhere);
    expect(
      await runCli(["start", "7", "--profile", "solo", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
        io: { cwd: elsewhere },
        processRunner: successfulStartGit,
        makeRunLoop: fakeLoop
      })
    ).toBe(0);
    expect(readStartState(issueRuntimePaths(fixture.runtime, 7))).toMatchObject({
      automationDigest: issue7.digest,
      automationDigestScheme: "sha256-length-prefixed-v1"
    });
    expect(JSON.parse(readFileSync(issueRuntimePaths(fixture.runtime, 7).issueSnapshot, "utf8"))).toEqual(issueSnapshot(7));
  });

  it("rejects incompatible PR publication before creating issue state", async () => {
    const fixture = setup();
    const config = JSON.parse(readFileSync(fixture.configPath, "utf8")) as Record<string, unknown>;
    config.prPolicy = "coord-open-unmerged";
    config.origin = join(fixture.root, "not-github.git");
    writeFileSync(fixture.configPath, JSON.stringify(config));
    const errors: string[] = [];
    expect(
      await runCli(["start", "1", "--profile", "solo", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
        io: { stderr: (message) => errors.push(message) },
        processRunner: successfulStartGit,
        makeRunLoop: fakeLoop
      })
    ).toBe(2);
    expect(errors.join("")).toContain("not a supported github.com repository");
    expect(existsSync(join(fixture.runtime, "issue-1"))).toBe(false);
  });

  it("fails an unreadable GitHub issue before runtime or launch effects", async () => {
    const fixture = setup();
    const errors: string[] = [];
    let effectsCalled = false;
    expect(
      await runCli(["start", "999", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
        io: { stderr: (message) => errors.push(message) },
        processRunner: async (argv) => {
          if (argv.at(-1) === "preflight") return successfulStartGit(argv);
          return argv[0] === "gh"
            ? { exitCode: 1, stdout: "", stderr: "issue not found" }
            : { exitCode: 1, stdout: "", stderr: "must not continue after issue lookup" };
        },
        startEffects: async () => {
          effectsCalled = true;
          return { cleanup: async () => undefined };
        },
        makeRunLoop: fakeLoop
      })
    ).toBe(2);
    expect(errors.join("")).toMatch(/Create GitHub issue 999.*gh auth status/);
    expect(effectsCalled).toBe(false);
    expect(existsSync(join(fixture.runtime, "issue-999"))).toBe(false);
  });

  it("fails closed when the running coordinator source commit cannot be resolved", async () => {
    const fixture = setup();
    const errors: string[] = [];
    let effectsCalled = false;
    expect(
      await runCli(["start", "1", "--profile", "solo", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
        io: { stderr: (message) => errors.push(message) },
        processRunner: async (argv) => {
          if (argv[0] === "gh") return successfulStartGit(argv);
          return argv.includes("ls-remote")
            ? { exitCode: 0, stdout: `${baselineSha}\trefs/heads/main\n`, stderr: "" }
            : { exitCode: 128, stdout: "", stderr: "not a Git checkout" };
        },
        startEffects: async () => {
          effectsCalled = true;
          return { cleanup: async () => undefined };
        },
        makeRunLoop: fakeLoop
      })
    ).toBe(2);
    expect(errors.join("")).toContain("Cannot resolve trusted coordinator source commit");
    expect(effectsCalled).toBe(false);
    expect(existsSync(join(fixture.runtime, "issue-1"))).toBe(false);
  });

  it("leaves no active run when startup effects fail", async () => {
    const fixture = setup();
    const errors: string[] = [];
    expect(
      await runCli(["start", "1", "--profile", "solo", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
        io: { stderr: (message) => errors.push(message) },
        processRunner: successfulStartGit,
        startEffects: async () => {
          throw new Error("mirror preflight failed");
        },
        makeRunLoop: fakeLoop
      })
    ).toBe(2);
    expect(errors.join("")).toContain("mirror preflight failed");
    expect(existsSync(join(fixture.runtime, "issue-1"))).toBe(false);
  });

  it("materializes lifecycle state before launching agents and removes it when launch fails", async () => {
    const fixture = setup();
    const paths = issueRuntimePaths(fixture.runtime, 1);
    const errors: string[] = [];
    expect(
      await runCli(["start", "1", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
        io: { stderr: (message) => errors.push(message) },
        processRunner: successfulStartGit,
        startEffects: async () => {
          expect(existsSync(paths.start)).toBe(true);
          expect(existsSync(paths.agentLifecycle)).toBe(true);
          throw new Error("launch after lifecycle handshake failed");
        },
        makeRunLoop: fakeLoop
      })
    ).toBe(2);
    expect(errors.join("")).toContain("launch after lifecycle handshake failed");
    expect(existsSync(paths.issueRoot)).toBe(false);
  });

  it("retains resumable state and launched effects when the first tick fails", async () => {
    const fixture = setup();
    const errors: string[] = [];
    let cleanups = 0;
    expect(
      await runCli(["start", "1", "--profile", "solo", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
        io: { stderr: (message) => errors.push(message) },
        processRunner: successfulStartGit,
        startEffects: async () => ({
          cleanup: async () => {
            cleanups += 1;
          }
        }),
        makeRunLoop: () => ({
          initializeEffects: async () => undefined,
          runTick: async () => {
            throw new Error("initial nudge failed");
          },
          run: async () => undefined
        })
      })
    ).toBe(2);
    const paths = issueRuntimePaths(fixture.runtime, 1);
    expect(readStartState(paths)).toMatchObject({ trustedSourceCommit: trustedSourceSha });
    expect(readCursorsState(paths).abandoned).toBe(false);
    expect(cleanups).toBe(0);
    expect(errors.join("")).toContain("was started durably");
    expect(errors.join("")).toContain("resume with coord run --issue 1 --coord-runtime");
  });

  it("rejects an escaping launcher before startup effects", async () => {
    const fixture = setup();
    const config = JSON.parse(readFileSync(fixture.configPath, "utf8")) as {
      agents: Array<Record<string, unknown>>;
    };
    if (config.agents[0] !== undefined) config.agents[0].launcher = "../outside.sh";
    writeFileSync(fixture.configPath, JSON.stringify(config));
    let effectsCalled = false;
    const errors: string[] = [];
    expect(
      await runCli(["start", "1", "--profile", "solo", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
        io: { stderr: (message) => errors.push(message) },
        processRunner: successfulStartGit,
        startEffects: async () => {
          effectsCalled = true;
          return { cleanup: async () => undefined };
        },
        makeRunLoop: fakeLoop
      })
    ).toBe(2);
    expect(effectsCalled).toBe(false);
    expect(errors.join("")).toContain("outside coordinator root");
    expect(existsSync(join(fixture.runtime, "issue-1"))).toBe(false);
  });

  it("resolves coord next from an agent clone without --coord-runtime", async () => {
    const fixture = setup();
    const runtimeConfig = join(fixture.runtime, "config.json");
    mkdirSync(fixture.runtime, { recursive: true });
    const config = JSON.parse(readFileSync(fixture.configPath, "utf8")) as {
      agents: Array<{ id: string; root: string; launcher: string; delivery: string }>;
    };
    config.agents = config.agents.map((agent) => ({ ...agent, root: join(fixture.root, agent.root) }));
    writeFileSync(runtimeConfig, JSON.stringify(config));
    expect(
      await runCli(["start", "1", "--profile", "solo", "--config", runtimeConfig, "--coord-runtime", fixture.runtime], {
        processRunner: successfulStartGit,
        makeRunLoop: fakeLoop
      })
    ).toBe(0);
    const paths = issueRuntimePaths(fixture.runtime, 1);
    const start = readStartState(paths);
    const cursors = readCursorsState(paths);
    const order = buildOrder(paths, start, cursors, "codex", "R1.join", null);
    writeAction(fixture.runtime, agentRuntimePaths(paths, "codex").action, order);

    const clone = join(fixture.root, "clone-codex");
    plainClone(clone, { "coord.workspaceConfig": runtimeConfig, "consensus.agentId": "codex" });

    const chunks: string[] = [];
    expect(
      await runCli(["next", "--issue", "1"], {
        io: { cwd: clone, stdout: (message) => chunks.push(message) },
        makeRunLoop: fakeLoop
      })
    ).toBe(0);
    expect(chunks.join("")).toContain(order.actionId);
    expect(chunks.join("")).toContain("codex");
  });

  /** A clone with one commit on main, switched to its issue branch. No remote: base falls back to the local main. */
  const onIssueBranch = (clone: string): void => {
    writeFileSync(join(clone, ".gitignore"), "/start-*.sh\n");
    fixtureGit(clone, "init", "-q", "--initial-branch=main");
    fixtureGit(clone, "add", ".gitignore");
    fixtureGit(clone, "commit", "-qm", "initial");
    fixtureGit(clone, "checkout", "-q", "-b", "issue-1/codex");
  };

  it("detaches tmux/Terminal UI after a completed coord N run", async () => {
    const fixture = setup();
    const clone = join(fixture.root, "clone-codex");
    await runCli(["start", "1", "--profile", "solo", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
      processRunner: successfulStartGit,
      makeRunLoop: fakeLoop
    });
    const paths = issueRuntimePaths(fixture.runtime, 1);
    onIssueBranch(clone);
    writeFileSync(join(clone, "published.txt"), "published\n");
    fixtureGit(clone, "add", "published.txt");
    fixtureGit(clone, "commit", "-qm", "Codex: published");
    const commits = fixtureGit(clone, "log", "--all", "--format=%H %D").replace("HEAD -> ", "");
    writeFileSync(join(clone, "published.txt"), "unfinished\n");
    fixtureGit(clone, "add", "published.txt");
    mkdirSync(join(clone, ".plans", "issue-1"), { recursive: true });
    writeFileSync(join(clone, ".plans", "issue-1", "plan.md"), "unfinished\n");
    const current = readCursorsState(paths);
    writeCursorsState(paths, { ...current, completed: true, postComplete: [
      { name: "grade", status: "running", pid: null, logPath: null, exitCode: null, error: null }
    ] });
    const heldOutput: string[] = [];
    expect(await runCli(["1", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
      io: { stdout: line => heldOutput.push(line) }, makeRunLoop: fakeLoop
    })).toBe(0);
    expect(heldOutput.join("")).toContain("teardown deferred");
    expect(readFileSync(join(clone, "published.txt"), "utf8")).toBe("unfinished\n");
    // Finishing the hook keeps the pending cleanup marker from recovery.
    mutateCursorsState(paths, state => ({ ...state, postComplete: [] }));
    const output: string[] = [];
    expect(
      await runCli(["1", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
        io: { stdout: (message) => output.push(message) },
        makeRunLoop: fakeLoop
      })
    ).toBe(0);
    expect(output.join("")).toContain("Issue 1 complete: killed");
    expect(output.join("")).toContain("Clone readiness: cleaned 1");
    expect(output.join("")).not.toContain("Tip: coord attach");
    expect(fixtureGit(clone, "status", "--short", "--branch")).toBe("## main");
    // The issue branch keeps its commit, and cleanup made none.
    expect(fixtureGit(clone, "log", "--all", "--format=%H %D").replace("HEAD -> ", "")).toBe(commits);
    expect(existsSync(join(clone, ".plans"))).toBe(false);

    fixtureGit(clone, "checkout", "-q", "issue-1/codex");
    writeFileSync(join(clone, "new-work.txt"), "after cleanup\n");
    const runOutput: string[] = [];
    expect(
      await runCli(["resume", "--run", "--issue", "1", "--coord-runtime", fixture.runtime], {
        io: { stdout: (message) => runOutput.push(message) },
        makeRunLoop: fakeLoop
      })
    ).toBe(0);
    expect(runOutput.join("")).toContain("Cleanup exited with code 0");
    expect(runOutput.join("")).not.toContain("Clone readiness:");
    expect(fixtureGit(clone, "branch", "--show-current")).toBe("issue-1/codex");
    expect(readFileSync(join(clone, "new-work.txt"), "utf8")).toBe("after cleanup\n");
    rmSync(join(clone, "new-work.txt"));
    fixtureGit(clone, "checkout", "-q", "main");

    // Exercise distinct unfinished teardowns with refusal and checkout failure.
    mutateCursorsState(paths, state => ({ ...state, teardown: { exitCode: null } }));
    writeFileSync(join(clone, "owner.txt"), "keep\n");
    const refusedOutput: string[] = [];
    const refusedErrors: string[] = [];
    expect(
      await runCli(["run", "--issue", "1", "--coord-runtime", fixture.runtime], {
        io: {
          stdout: (message) => refusedOutput.push(message),
          stderr: (message) => refusedErrors.push(message)
        },
        makeRunLoop: fakeLoop
      })
    ).toBe(1);
    expect(refusedOutput.join("")).toContain("refused 1");
    expect(refusedErrors.join("")).toContain("refused codex");
    expect(refusedErrors.join("")).toContain("coord reset-clones 1");
    expect(refusedErrors.join("")).not.toContain("skip-worktree");
    expect(readCursorsState(paths).teardown).toMatchObject({
      exitCode: 1, refused: [{ agent: "codex", reason: expect.stringContaining("HEAD is main") }]
    });
    expect(readFileSync(join(clone, "owner.txt"), "utf8")).toBe("keep\n");
    const journal = readFileSync(paths.journal, "utf8");
    expect(journal).toContain("clone-readiness-refused");

    rmSync(join(clone, "owner.txt"));
    mutateCursorsState(paths, state => ({ ...state, teardown: { exitCode: null } }));
    fixtureGit(clone, "checkout", "-q", "issue-1/codex");
    writeFileSync(join(clone, "late-wip.txt"), "discard before checkout failure\n");
    writeFileSync(
      join(clone, ".git", "hooks", "post-checkout"),
      "#!/bin/sh\necho 'blocked checkout for audit test' >&2\nexit 1\n",
      { mode: 0o700 }
    );
    const failedCheckoutOutput: string[] = [];
    const failedCheckoutErrors: string[] = [];
    expect(
      await runCli(["run", "--issue", "1", "--coord-runtime", fixture.runtime], {
        io: {
          stdout: (message) => failedCheckoutOutput.push(message),
          stderr: (message) => failedCheckoutErrors.push(message)
        },
        makeRunLoop: fakeLoop
      })
    ).toBe(1);
    expect(failedCheckoutOutput.join("")).toContain("discarded 1 path(s)");
    expect(failedCheckoutOutput.join("")).toContain("Clone readiness: cleaned 1");
    expect(failedCheckoutOutput.join("")).toContain("refused 1");
    expect(failedCheckoutErrors.join("")).toContain("coord reset-clones 1");
    expect(existsSync(join(clone, "late-wip.txt"))).toBe(false);
    expect(fixtureGit(clone, "branch", "--show-current")).toBe("main");
  });

  it("reset-clones makes agent clones base-ready without wiping runtime", async () => {
    const fixture = setup();
    const clone = join(fixture.root, "clone-codex");
    await runCli(["start", "1", "--profile", "solo", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
      processRunner: successfulStartGit,
      makeRunLoop: fakeLoop
    });
    const paths = issueRuntimePaths(fixture.runtime, 1);
    onIssueBranch(clone);
    writeFileSync(join(clone, "wip.txt"), "leftover\n");
    const owner = claimRunner(fixture.runtime, 1, "coordinator");
    try {
      const io = { stdout: vi.fn(), stderr: vi.fn() };
      const args = ["--config", fixture.configPath, "--coord-runtime", fixture.runtime];
      for (const options of [["1"], ["1", "--force"], ["2", "--force"]]) {
        expect(await runCli(["reset-clones", ...options, ...args], { io })).toBe(2);
        expect(io.stderr).toHaveBeenLastCalledWith(expect.stringContaining("coord detach 1"));
      }
      expect(await runCli(["reset-clones", "1", "--force", "--dry-run", ...args], { io })).toBe(0);
      expect(fixtureGit(clone, "branch", "--show-current")).toBe("issue-1/codex");
      expect(readFileSync(join(clone, "wip.txt"), "utf8")).toBe("leftover\n");
    } finally { owner.release(); }
    const output: string[] = [];
    expect(
      await runCli(["reset-clones", "1", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
        io: { stdout: (message) => output.push(message) },
        makeRunLoop: fakeLoop
      })
    ).toBe(0);
    expect(output.join("")).toContain("Reset clones for issue 1");
    expect(output.join("")).toContain("Runtime left intact");
    expect(existsSync(paths.issueRoot)).toBe(true);
    expect(existsSync(join(clone, "wip.txt"))).toBe(false);
    expect(fixtureGit(clone, "branch", "--show-current")).toBe("main");
  });

  it("refuses to drop the final active agent", async () => {
    const fixture = setup();
    await runCli(["start", "1", "--profile", "solo", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
      processRunner: successfulStartGit,
      makeRunLoop: fakeLoop
    });
    const errors: string[] = [];
    const result = await runCli(["drop", "codex", "--issue", "1", "--coord-runtime", fixture.runtime], {
      io: { stderr: (message) => errors.push(message) },
      makeRunLoop: fakeLoop
    });
    expect(result).toBe(2);
    expect(errors.join("")).toContain("final active agent");
  });

  it("refuses to silently rebind an authorized reviser on drop", async () => {
    const fixture = setup();
    await runCli(["start", "1", "--profile", "consensus", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
      processRunner: successfulStartGit,
      makeRunLoop: fakeLoop
    });
    const paths = issueRuntimePaths(fixture.runtime, 1);
    const current = readCursorsState(paths);
    const now = "2026-08-11T17:00:00.000Z";
    writeCursorsState(
      paths,
      cursorsStateSchema.parse({
        ...current,
        issueCursor: { stepId: "R6.revise", gateId: "gate-6-consensus", round: 1 },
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
                agent: "cursor",
                submissionSha: "d".repeat(40),
                path: ".signals/issue-1/implementation-ready-cursor.json",
                productPin: "e".repeat(40)
              }
            ],
            decisionId: `implementation-selection:${"b".repeat(64)}`,
            supersedes: null,
            decidedAt: now,
            winner: "cursor",
            implementationPin: "e".repeat(40),
            reviser: "cursor"
          },
          consensus: null
        },
        accepted: [],
        updatedAt: now
      })
    );
    const errors: string[] = [];
    expect(
      await runCli(["drop", "cursor", "--issue", "1", "--coord-runtime", fixture.runtime], {
        io: { stderr: (message) => errors.push(message) },
        makeRunLoop: fakeLoop
      })
    ).toBe(2);
    const after = readCursorsState(paths);
    expect(after.activeRoster).toContain("cursor");
    expect(after.derived.implementationSelection?.reviser).toBe("cursor");
    expect(errors.join("")).toContain("Cannot drop authorized reviser cursor");
  });

  it.each([false, true])("resets to plan-ballot after a drop when evidence roster changes (amendment: %s)", async (amendment) => {
    const fixture = setup();
    await runCli(["start", "1", "--profile", "consensus", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
      processRunner: successfulStartGit,
      makeRunLoop: fakeLoop
    });
    const paths = issueRuntimePaths(fixture.runtime, 1);
    const current = readCursorsState(paths);
    const now = "2026-08-11T17:00:00.000Z";
    const priorDecisionId = `plan-selection:${"f".repeat(64)}`;
    const priorBatch = publishedBallotBatchFixture({
      kind: "plan-ballot-batch",
      activeRoster: current.activeRoster,
      createdAt: now,
      commitSha: "9".repeat(40)
    });
    writeCursorsState(
      paths,
      cursorsStateSchema.parse({
        ...current,
        issueCursor: { stepId: "R4.implement", gateId: "gate-4-implementations", round: null },
        derived: {
          ...current.derived,
          planSelection: {
            kind: "plan-selection",
            algorithm: "plurality-active-roster-v1",
            inputSetHash: "f".repeat(64),
            activeRoster: current.activeRoster,
            inputs: [
              {
                kind: "plan",
                agent: "codex",
                submissionSha: "1".repeat(40),
                path: ".plans/issue-1/plan-codex.md"
              }
            ],
            decisionId: priorDecisionId,
            supersedes: null,
            decidedAt: now,
            selectedAgents: ["codex"]
          }
        },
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
            choice: agent === "claude" ? "claude" : "codex",
            acceptedAt: now
          })
        ),
        ballotBatches: [priorBatch],
        evidence: { branch: "issue-1/coordinator-evidence", tip: "9".repeat(40) },
        updatedAt: now
      })
    );

    mutateCursorsState(paths, (state) => ({
      ...state,
      accepted: [...state.accepted, { stepId: "R3.plan-revise", agent: "codex", round: 1,
        submissionSha: "d".repeat(40), path: ".plans/issue-1/plan.md", acceptedAt: now }],
      acceptedResponses: [...state.acceptedResponses, ...state.activeRoster.map((agent) =>
        acceptedResponseFixture({ stepId: "R3.plan-verify", agent, disposition: "approve", round: 1, acceptedAt: now }))]
    }));
    if (amendment) {
      const prior = readCursorsState(paths);
      const actionId = "10000000-0000-4000-8000-000000000001";
      writeCursorsState(paths, cursorsStateSchema.parse({ ...prior, amendmentSequence: 1,
        issueCursor: { stepId: "R4.amend-ballot", gateId: "gate-4-implementations", round: 1 },
        pendingAmendment: {
          sequence: 1, request: { agent: "codex", commitSha: "d".repeat(40), path: ".signals/issue-1/implementation-ready-codex.json" },
          proposal: { protocolVersion: 1, artifact: "plan-amendment-request", issue: 1, issueSessionId: "fixture",
            agent: "codex", actionId, inputSetHash: "e".repeat(64), scopeHash: "f".repeat(64),
            explanation: "Missing regression", additionalPaths: [{ path: "test/product.test.ts", reason: "Regression" }] },
          plans: [{ agent: "codex", commitSha: "1".repeat(40), path: ".plans/issue-1/plan-codex.md" }],
          activeRoster: prior.activeRoster, resume: { stepId: "R4.implement", round: null }, requestedAt: now
        },
        agents: Object.fromEntries(Object.entries(prior.agents).map(([agent, cursor]) => [agent, { ...cursor, actionId, stepId: "R4.amend-ballot" }]))
      }));
      for (const agent of prior.activeRoster) {
        const runtime = agentRuntimePaths(paths, agent);
        writeFileSync(runtime.action, "retired amendment order");
        writeFileSync(runtime.complete, `response ${actionId}`);
      }
    }
    expect(
      await runCli(["drop", "cursor", "--issue", "1", "--coord-runtime", fixture.runtime], {
        makeRunLoop: fakeLoop
      })
    ).toBe(0);
    const after = readCursorsState(paths);
    expect(after.activeRoster).toEqual(["codex", "claude"]);
    expect(after.issueCursor.stepId).toBe("R3.plan-ballot");
    expect(after.derived.planSelection).toBeNull();
    expect(after.accepted.some((submission) => submission.stepId === "R3.plan-revise")).toBe(false);
    expect(after.acceptedResponses.some((vote) => vote.stepId === "R3.plan-verify")).toBe(false);
    if (amendment) {
      expect(after.pendingAmendment).toBeNull();
      expect(after.amendments?.at(-1)?.outcome).toBe("cancelled");
      for (const agent of current.activeRoster) {
        expect(existsSync(agentRuntimePaths(paths, agent).action)).toBe(false);
        expect(existsSync(agentRuntimePaths(paths, agent).complete)).toBe(false);
      }
    }
    expect(after.ballotBatches).toContainEqual(
      expect.objectContaining({
        batchId: priorBatch.batchId,
        status: "published",
        commitSha: "9".repeat(40)
      })
    );
  });

  it("preserves peer acceptance and pending intent when another agent is dropped", async () => {
    const fixture = setup();
    await runCli(["start", "1", "--profile", "reviewed", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
      processRunner: successfulStartGit,
      makeRunLoop: fakeLoop
    });
    const paths = issueRuntimePaths(fixture.runtime, 1);
    expect(readStartState(paths).reviewVerification).toBeUndefined();
    const now = "2026-08-11T17:00:00.000Z";
    const current = readCursorsState(paths);
    writeCursorsState(
      paths,
      cursorsStateSchema.parse({
        ...current,
        issueCursor: { stepId: "R2.plan", gateId: "gate-2-plans", round: null },
        agents: {
          ...current.agents,
          codex: { ...current.agents.codex, stepId: "R2.plan", status: "waiting-peer", updatedAt: now },
          claude: { ...current.agents.claude, stepId: "R2.plan", status: "ordered", updatedAt: now },
          cursor: { ...current.agents.cursor, stepId: "R2.plan", status: "ordered", updatedAt: now }
        },
        accepted: [
          {
            stepId: "R2.plan",
            agent: "codex",
            round: null,
            submissionSha: "b".repeat(40),
            approvedPaths: ["src/product.ts"],
            path: ".plans/issue-1/plan.md",
            acceptedAt: now
          }
        ],
        updatedAt: now
      })
    );
    const pending = agentRuntimePaths(paths, "claude").complete;
    writeFileSync(pending, `${"c".repeat(40)}\n`);

    expect(
      await runCli(["drop", "cursor", "--issue", "1", "--coord-runtime", fixture.runtime], { makeRunLoop: fakeLoop })
    ).toBe(0);
    const after = readCursorsState(paths);
    expect(after.accepted).toContainEqual(expect.objectContaining({ stepId: "R2.plan", agent: "codex" }));
    expect(after.activeRoster).toEqual(["codex", "claude"]);
    expect(readFileSync(pending, "utf8")).toBe(`${"c".repeat(40)}\n`);
    expect(after.agents.claude?.actionId).toBeNull();
  });

  it("applies typed owner answers durably and idempotently without allowing round four", async () => {
    const fixture = setup();
    await runCli(["start", "1", "--profile", "solo", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
      processRunner: successfulStartGit,
      makeRunLoop: fakeLoop
    });
    const paths = issueRuntimePaths(fixture.runtime, 1);
    const current = readCursorsState(paths);
    const questionId = "10000000-0000-4000-8000-000000000001";
    writeCursorsState(
      paths,
      cursorsStateSchema.parse({
        ...current,
        issueCursor: { stepId: "R6.ballot", gateId: "gate-6-consensus", round: 2 },
        ownerQuestion: {
          id: questionId,
          kind: "ballot-escalation",
          round: 2,
          allowedAnswers: ["retry", "revise", "abandon"],
          createdAt: "2026-08-11T17:00:00.000Z"
        }
      })
    );
    const args = ["answer", questionId, "revise", "--issue", "1", "--coord-runtime", fixture.runtime];
    expect(await runCli(args, { makeRunLoop: fakeLoop })).toBe(0);
    expect(readCursorsState(paths)).toMatchObject({
      issueCursor: { stepId: "R6.revise", round: 3 },
      ownerQuestion: null,
      ownerGuidance: { generation: 1 },
      lastOwnerAnswer: { questionId, answer: "revise" }
    });
    expect(await runCli(args, { makeRunLoop: fakeLoop })).toBe(0);
    expect(readCursorsState(paths).ownerGuidance!.generation).toBe(1);

    const limitQuestion = "10000000-0000-4000-8000-000000000002";
    const atLimit = readCursorsState(paths);
    writeCursorsState(
      paths,
      cursorsStateSchema.parse({
        ...atLimit,
        issueCursor: { stepId: "R6.ballot", gateId: "gate-6-consensus", round: 3 },
        ownerQuestion: {
          id: limitQuestion,
          kind: "revision-limit",
          round: 3,
          allowedAnswers: ["retry", "abandon"],
          createdAt: "2026-08-11T17:01:00.000Z"
        }
      })
    );
    const errors: string[] = [];
    expect(
      await runCli(["answer", limitQuestion, "revise", "--issue", "1", "--coord-runtime", fixture.runtime], {
        io: { stderr: (message) => errors.push(message) },
        makeRunLoop: fakeLoop
      })
    ).toBe(2);
    expect(errors.join("")).toContain("not allowed");
    expect(readCursorsState(paths).issueCursor.round).toBe(3);
  });
});

describe("Grok launch preparation", () => {
  /**
   * An upgraded Cursor participant with a generated launcher, its guard and a started issue.
   * Its clone is a repository only for a case about what Git tracks or checks out.
   */
  const launchFixture = async ({ repository = false } = {}) => {
    ensureBuilt();
    const f = setup();
    const clone = join(f.root, "clone-cursor"), home = join(f.root, "home"), entry = join(repoRoot, "dist/main.js");
    // Runtime and its config beside each other, outside every clone, as installed.
    mkdirSync(f.runtime);
    mkdirSync(join(home, ".grok"), { recursive: true });
    const configPath = join(f.runtime, "config.json");
    const config = JSON.parse(readFileSync(f.configPath, "utf8")) as { agents: { root: string }[] };
    for (const agent of config.agents) agent.root = join(f.root, agent.root);
    writeFileSync(configPath, JSON.stringify(config));
    const local = { "consensus.agentId": "cursor", "coord.workspaceConfig": configPath, "coord.cliEntry": entry };
    let baseline = baselineSha;
    if (repository) {
      fixtureGit(clone, "init", "-q", "-b", "issue-1/cursor");
      addConfig(clone, local);
      fixtureGit(clone, "commit", "-q", "--allow-empty", "-m", "base");
      baseline = fixtureGit(clone, "rev-parse", "HEAD");
      writeFileSync(join(clone, ".git/info/exclude"), ".coord/\n.grok/\nstart-cursor.sh\n");
    } else plainClone(clone, local);
    const options = effectOptions(() => undefined, false);
    rmSync(join(clone, "start-cursor.sh"));
    generatedFiles(clone, "cursor", options);
    syncAgentLifecycleHooks({ clone, agent: "cursor", cliEntry: entry, options });
    const startEffects = vi.fn(async () => ({ cleanup: async () => undefined }));
    const manualUi = vi.fn(async () => { throw new Error("opened manual panes"); });
    const run = async (args: string[], env: NodeJS.ProcessEnv = {}, grokTempRoots: readonly string[] | undefined = []) => {
      const output: string[] = [], errors: string[] = [];
      const code = await runCli(args, { home, ...(grokTempRoots === undefined ? {} : { grokTempRoots }), makeRunLoop: fakeLoop,
        processRunner: async (argv) => argv.includes("ls-remote") ? { exitCode: 0, stdout: `${baseline}\trefs/heads/main\n`, stderr: "" } : successfulStartGit(argv),
        startEffects, manualUi,
        io: { env, stdout: (text) => output.push(text), stderr: (text) => errors.push(text) } });
      return { code, output: output.join(""), error: errors.join("") };
    };
    const start = () => run(["start", "1", "--config", configPath, "--coord-runtime", f.runtime]);
    const launch = (env: NodeJS.ProcessEnv = { COORD_ISSUE: "1" }, temporary?: readonly string[]) =>
      run(["grok-launch", "--clone", clone], env, temporary);
    return { ...f, clone, home, configPath, paths: issueRuntimePaths(f.runtime, 1), profile: join(clone, ".grok/sandbox.toml"), baseline, startEffects, manualUi, run, start, launch };
  };

  it("grants exactly this participant's completion drop and responses, and repeats without rewriting", async () => {
    const f = await launchFixture();
    const config = readConfig(f.configPath);
    const cursor = config.agents.find(agent => agent.id === "cursor")!;
    cursor.effort = "high";
    writeFileSync(f.configPath, JSON.stringify(config));
    expect(await f.start()).toMatchObject({ code: 0 });
    cursor.effort = "low";
    writeFileSync(f.configPath, JSON.stringify(config));
    expect(existsSync(f.profile)).toBe(false); // startup only checks; the launcher writes
    const first = await f.launch();
    expect(first, first.error).toMatchObject({ code: 0 });
    expect(first.output).toMatch(/^profile=coord-issue-1-cursor-[0-9a-f]{10}\neffort=high\n$/);
    const own = agentRuntimePaths(f.paths, "cursor");
    const text = readFileSync(f.profile, "utf8");
    expect(text).toContain(`[profiles.${first.output.split("\n")[0]!.slice("profile=".length)}]\nextends = "workspace"\n`);
    expect(text.split("\n").filter((line) => line.startsWith("read_write"))).toEqual([
      `read_write = [${JSON.stringify(realpathSync(own.completeDir))}, ${JSON.stringify(realpathSync(own.responsesDir))}]`]);
    expect(statSync(f.profile).mode & 0o777).toBe(0o600);
    const supplied = { COORD_ISSUE: "1", COORD_GROK_RUNTIME: f.paths.coordRoot, COORD_GROK_COMPLETE: own.completeDir, COORD_GROK_RESPONSES: own.responsesDir };
    expect((await f.launch(supplied)).output).toBe(first.output);
    expect(readFileSync(f.profile, "utf8")).toBe(text);
    // A profile from another issue is replaced without touching a neighbouring file.
    const older = text.slice(text.indexOf("\n") + 1).replace("coord-issue-1-", "coord-issue-9-"), neighbour = `${f.profile}.${process.pid}.tmp`;
    writeFileSync(f.profile, `# coord-managed-grok-sandbox-v1 sha256=${sha256(older)}\n${older}`);
    writeFileSync(neighbour, "mine");
    expect(await f.launch()).toMatchObject({ code: 0 });
    expect(readFileSync(f.profile, "utf8")).toBe(text);
    expect(readFileSync(neighbour, "utf8")).toBe("mine");
    // A real writer, confined to exactly the generated grants. Grok's own enforcement needs the live run.
    const grants = JSON.parse(/^read_write = (.*)$/m.exec(text)![1]!) as string[];
    const peer = join(realpathSync(agentRuntimePaths(f.paths, "claude").completeDir), "complete");
    writeFileSync(peer, "peer receipt");
    const write = (path: string, allowed: readonly string[]) => spawnSync(process.execPath, ["--permission", "--allow-fs-read=*",
      ...allowed.map((path) => `--allow-fs-write=${path}`), "-e", 'require("node:fs").writeFileSync(process.argv[1], "x")', path], { encoding: "utf8" });
    const receipt = join(grants[0]!, "complete");
    expect(write(receipt, grants.slice(1)).stderr).toContain("ERR_ACCESS_DENIED");
    expect(existsSync(receipt)).toBe(false);
    for (const path of [receipt, join(grants[0]!, "ready"), join(grants[1]!, "ballot.json")]) expect(write(path, grants)).toMatchObject({ status: 0 });
    for (const path of [peer, join(realpathSync(agentRuntimePaths(f.paths, "claude").responsesDir), "x"), join(realpathSync(f.paths.coordRoot), "x")]) {
      expect(write(path, grants).stderr).toContain("ERR_ACCESS_DENIED");
    }
    expect(readFileSync(peer, "utf8")).toBe("peer receipt");
    // Locations that are partial, or a peer's, never fall back to a broader grant.
    expect(await f.launch({ COORD_ISSUE: "1", COORD_GROK_RUNTIME: f.paths.coordRoot })).toMatchObject({ code: 2, output: "" });
    expect(await f.launch({ ...supplied, COORD_GROK_RESPONSES: agentRuntimePaths(f.paths, "claude").responsesDir })).toMatchObject({ code: 2, output: "" });
    expect(await f.launch({})).toMatchObject({ code: 0, output: "manual\neffort=low\n" });
    expect(await f.launch({ COORD_ISSUE: "2" })).toMatchObject({ code: 2, output: "" });
    mutateCursorsState(f.paths, (state) => ({ ...state, abandoned: true }));
    expect(await f.launch()).toMatchObject({ code: 2, output: "", error: expect.stringContaining("no longer active") });
  });

  const refusal = { code: 2, error: expect.stringMatching(/start-cursor\.sh is tracked by Git or was not generated by this coord.*coord install/) };

  it("never starts an issue through a launcher coord did not generate, and leaves it alone", async () => {
    const f = await launchFixture(), launcher = join(f.clone, "start-cursor.sh"), generated = readFileSync(launcher, "utf8");
    const custom = "#!/bin/sh\nexec grok\n";
    writeFileSync(launcher, custom);
    expect(await f.start()).toMatchObject(refusal);
    expect(readFileSync(launcher, "utf8")).toBe(custom);
    expect(existsSync(f.paths.issueRoot)).toBe(false);
    writeFileSync(launcher, generated);
    expect(await f.start()).toMatchObject({ code: 0 });
    // Replaced after the start: terminal repair and the launcher use the same check.
    writeFileSync(launcher, custom);
    expect(await f.launch()).toMatchObject(refusal);
    expect(await f.run(["manual", "--config", f.configPath, "--coord-runtime", f.runtime])).toMatchObject(refusal);
    expect(f.manualUi).not.toHaveBeenCalled();
  });

  it("refuses a launcher Git tracks, now or once the issue branch is checked out", async () => {
    const f = await launchFixture({ repository: true }), launcher = join(f.clone, "start-cursor.sh"), generated = readFileSync(launcher, "utf8");
    // Even one coord generated: a commit could replace it at any time.
    fixtureGit(f.clone, "add", "-f", "start-cursor.sh");
    expect(await f.start()).toMatchObject(refusal);
    expect(fixtureGit(f.clone, "branch", "--show-current")).toBe("issue-1/cursor");
    writeFileSync(launcher, "#!/bin/sh\nexec grok\n");
    fixtureGit(f.clone, "commit", "-qam", "custom launcher");
    fixtureGit(f.clone, "checkout", "-q", "-b", "main", f.baseline);
    writeFileSync(launcher, generated, { mode: 0o755 });
    expect(await f.start()).toMatchObject({ code: 2, error: expect.stringMatching(/start-cursor\.sh is tracked by Git.*coord install/) });
    expect(fixtureGit(f.clone, "branch", "--show-current")).toBe("issue-1/cursor");
    expect(f.startEffects).not.toHaveBeenCalled();
    expect(existsSync(f.paths.issueRoot)).toBe(false);
  });

  it("refuses a guard that cannot run or a missing grant before any pane is repaired", async () => {
    const f = await launchFixture(), shim = join(f.clone, ".coord/bin/git");
    const refusal = expect.stringMatching(/Git guard cannot run .*not executable.*coord install/);
    chmodSync(shim, 0o644);
    expect(await f.start()).toMatchObject({ code: 2, error: refusal });
    // The advice works: reinstalling restores the permission on an otherwise current shim.
    const repairShim = () => writeGitWrapper({ installRoot: repoRoot, clone: f.clone, options: effectOptions(() => undefined, false) });
    repairShim();
    expect(await f.start()).toMatchObject({ code: 0 });

    const agents = readStartState(f.paths).agents.filter(({ id }) => id !== "codex");
    const repair = async () => {
      const started: string[] = [];
      const controller = new TmuxController(async (args) => {
        if (args[0] === "list-windows") return { exitCode: 0, stdout: "claude\ncursor\n", stderr: "" };
        if (args[0] === "display-message") return { exitCode: 0, stdout: "1\t\t0\t0", stderr: "" };
        if (args.includes("respawn-pane")) started.push(args.join(" "));
        return { exitCode: 0, stdout: "", stderr: "" };
      }, null, null, null, async () => undefined);
      const error = await controller.ensureSession(1, agents, undefined, undefined, { paths: f.paths, prepare: async (agent) =>
        assertGrokLaunchReady({ paths: f.paths, agent, host: { env: {}, home: f.home, tempRoots: [] } }) }).then(() => null, (reason: Error) => reason.message);
      return { error, started };
    };
    chmodSync(shim, 0o644);
    expect(await repair()).toEqual({ error: refusal, started: [] });
    repairShim();
    const responses = agentRuntimePaths(f.paths, "cursor").responsesDir;
    rmSync(responses, { recursive: true });
    expect(await repair()).toEqual({ error: expect.stringContaining("does not exist"), started: [] });
    mkdirSync(responses);
    expect((await repair()).started.length).toBeGreaterThan(0);
    expect(existsSync(f.profile)).toBe(false); // still written only by the launcher
  });

  it("tries the product Node's grok when the owner's first one is incompatible", async () => {
    const f = setup(), clone = join(f.root, "clone-cursor"), home = join(f.root, "home"), nvm = join(home, ".nvm");
    const owner = join(f.root, "owner"), pinned = join(f.root, "pinned"), node = join(f.root, "node-bin");
    for (const dir of [nvm, owner, pinned, node]) mkdirSync(dir, { recursive: true });
    symlinkSync(process.execPath, join(node, "node"));
    symlinkSync(process.execPath, join(pinned, "node"));
    writeFileSync(join(nvm, "nvm.sh"), 'nvm() { export PATH="$PINNED_BIN:$PATH"; }\n');
    writeFileSync(join(clone, ".nvmrc"), "26\n");
    const install = (dir: string, version: string) => writeFileSync(join(dir, "grok"),
      `#!/bin/sh\nif [ "$1" = --version ]; then echo '${version}'; else printf '  --sandbox <profile>\\n  --model <id>\\n'; fi\n`, { mode: 0o700 });
    install(owner, "2026.12.10-bbb5732");
    install(pinned, "grok 2.0.26 (x) [unified]");
    const env = { ...process.env, HOME: home, NVM_DIR: nvm, PINNED_BIN: pinned, PATH: `${owner}:/usr/bin:/bin`, COORD_NODE: join(node, "node") };
    expect(await checkGrokHost(clone, runArgv, env)).toBe("grok 2.0.26 (x) [unified]");
    install(owner, "grok 2.0.25 (x) [unified]");
    expect(await checkGrokHost(clone, runArgv, env)).toBe("grok 2.0.25 (x) [unified]");
  });

  it("refuses edited, tracked or redirected paths and a runtime the sandbox would leave writable", async () => {
    const f = await launchFixture();
    expect(await f.start()).toMatchObject({ code: 0 });
    // The fixture itself is under a temporary directory, which Grok may always write.
    expect(await f.launch({ COORD_ISSUE: "1" }, [tmpdir()])).toMatchObject({ code: 2, output: "", error: expect.stringContaining("overlaps") });
    expect(await f.launch()).toMatchObject({ code: 0 });
    const edited = readFileSync(f.profile, "utf8").replace('"workspace"', '"devbox"');
    writeFileSync(f.profile, edited);
    expect(await f.launch()).toMatchObject({ code: 2, output: "", error: expect.stringContaining("was edited") });
    expect(readFileSync(f.profile, "utf8")).toBe(edited);
    rmSync(f.profile);
    symlinkSync(join(f.root, "elsewhere"), f.profile);
    expect(await f.launch()).toMatchObject({ code: 2, output: "" });
    rmSync(f.profile);
    const responses = agentRuntimePaths(f.paths, "cursor").responsesDir;
    rmSync(responses, { recursive: true });
    symlinkSync(agentRuntimePaths(f.paths, "claude").responsesDir, responses);
    expect(await f.launch()).toMatchObject({ code: 2, output: "" });
    expect(existsSync(f.profile)).toBe(false);
  });

  it.each([
    ["config.toml", '[sandbox]\nprofile = "strict"\n', "selects another sandbox profile"],
    ["config.toml", 'sandbox = { profile = "off" }\n', "cannot interpret"],
    ["config.toml", '["sandbox"]\nprofile = "read-only"\n', "cannot interpret"],
    ["requirements.toml", '[sandbox]\nprofile = "workspace"\n', "pins the sandbox profile"],
    ["requirements.toml", "allow_managed_hooks_only = true\n", "Git guard cannot run"],
    ["disabled-hooks", "project/coord.json\n", "disables coord's Git guard"],
    ["trusted_folders.toml", "CLONE", "is not trusted"]
  ])("stops before launch effects when the owner's %s conflicts (%#)", async (name, contents, reason) => {
    const f = await launchFixture();
    const path = join(f.home, ".grok", name);
    const text = contents === "CLONE" ? `[folders.${JSON.stringify(realpathSync(f.clone))}]\ntrusted = false\n` : contents;
    writeFileSync(path, text);
    const result = await f.start();
    expect(result).toMatchObject({ code: 2, error: expect.stringContaining(reason) });
    expect(result.error).toContain(path);
    expect(existsSync(f.paths.issueRoot)).toBe(false);
    expect(readFileSync(path, "utf8")).toBe(text);
    // Compatible owner settings, and trust in this clone, do not block it.
    rmSync(path);
    writeFileSync(join(f.home, ".grok/config.toml"), '[models]\ndefault = "x"\n[sandbox]\nprofile = "workspace" # mine\n');
    writeFileSync(join(f.home, ".grok/trusted_folders.toml"), `[folders.${JSON.stringify(realpathSync(f.clone))}]\ntrusted = true\n`);
    expect(await f.start()).toMatchObject({ code: 0 });
  });

  it("requires the Git guard, and drops the participant by either name", async () => {
    const f = await launchFixture();
    const guard = join(f.clone, ".grok/hooks/coord.json");
    const text = readFileSync(guard, "utf8");
    rmSync(guard);
    expect(await f.start()).toMatchObject({ code: 2, error: expect.stringContaining("Git guard is missing") });
    writeFileSync(guard, text);
    expect(await f.start()).toMatchObject({ code: 0 });
    expect(await f.run(["drop", "grok", "--issue", "1", "--coord-runtime", f.runtime])).toMatchObject({ code: 0 });
    expect(readCursorsState(f.paths).activeRoster).not.toContain("cursor");
    expect(await f.launch()).toMatchObject({ code: 2, output: "", error: expect.stringContaining("no longer active") });
  });
});

describe("CLI — install, doctor, and the hook bridge", () => {
  it.each(["onboard", "install", "start", "run", "doctor", "resume", "status", "manual"])(
    "rejects the removed runtime option before %s can act on a default directory",
    async (command) => {
      const root = mkdtempSync(join(tmpdir(), "coord-option-"));
      roots.push(root);
      const runtime = join(root, "runtime");
      const errors: string[] = [];
      const output: string[] = [];
      expect(await runCli([command, "--coord-root", runtime], {
        io: { cwd: root, stdout: (text) => output.push(text), stderr: (text) => errors.push(text) },
        makeRunLoop: () => { throw new Error("invalid options must not create a runner"); },
        processRunner: async () => { throw new Error("invalid options must not invoke processes"); }
      })).toBe(2);
      expect(errors.join("")).toContain("Unknown option --coord-root");
      expect(output).toEqual([]);
      expect(existsSync(runtime)).toBe(false);
      expect(existsSync(join(root, "coord-runtime"))).toBe(false);
    }
  );

  const defaultBranchRunner: ProcessRunner = async (argv) => {
    expect(argv).toEqual(["gh", "api", "repos/example/myserver"]);
    return { exitCode: 0, stdout: JSON.stringify({ default_branch: "main" }), stderr: "" };
  };

  const origin = "https://github.com/example/myserver.git";
  /** A product as setup first sees it: a folder with an origin, and a declaration to install from. */
  const describedProduct = () => {
    const { workspaceRoot, productRoot } = tempProject();
    plainClone(productRoot, { "remote.origin.url": origin });
    const coordRoot = tempDirectory().workspaceRoot;
    return { productRoot, coordRoot, configPath: join(coordRoot, "config.json"), clone: join(workspaceRoot, "myserver-claude"),
      declarePath: writeDeclaration(workspaceRoot, { checks: [{ name: "test", argv: ["true"] }] }) };
  };
  type SetupCommand = "install" | "onboard";
  const setupArgs = (command: SetupCommand, f: { productRoot: string; coordRoot: string; declarePath: string }): string[] => [
    ...(command === "install" ? ["install", "--product", f.productRoot] : ["onboard", f.productRoot]),
    "--coord-runtime", f.coordRoot, "--agents", "claude", "--profile", "solo", "--declare", f.declarePath
  ];

  /**
   * The workspace install leaves behind, registered in its product and its one clone,
   * for commands that read those settings. Neither folder is a repository.
   */
  const registeredWorkspace = (config: Parameters<typeof configuredWorkspace>[0] = {}) => {
    const { productRoot } = tempProject();
    const workspace = configuredWorkspace({ productRoot, ...config, config: { origin, ...config.config } });
    const clone = workspace.clones[0]!;
    generatedFiles(clone, "claude");
    plainClone(productRoot, { "remote.origin.url": origin, [OWNER_WORKSPACE_CONFIG_KEY]: workspace.configPath });
    plainClone(clone, { "consensus.agentId": "claude", "coord.workspaceConfig": workspace.configPath });
    return { ...workspace, clone };
  };

  const healthy: DoctorReport = { configPath: "/workspace/config.json", findings: [], warnings: [], exitCode: 0 };
  /**
   * Setup and diagnosis that only record what the CLI asked for. The real commands run through
   * the CLI in "accepts the boolean switches" below and in test/onboard.test.ts.
   */
  const recordedCommands = () => ({
    install: vi.fn<typeof install>(() => undefined as never), // The CLI uses nothing it returns.
    onboard: vi.fn<typeof onboard>(() => ({ doctor: healthy }) as ReturnType<typeof onboard>),
    doctor: vi.fn<typeof doctor>(() => healthy)
  });

  it.each(["onboard", "install"] as const)("%s reviews agent settings before setup", async command => {
    const f = describedProduct(), workspaceCommands = recordedCommands();
    const home = tempDirectory().workspaceRoot;
    const codexHome = join(home, ".codex");
    mkdirSync(codexHome);
    const codexQuota = vi.fn(async () => ({ status: "ok" as const, reaped: true as const,
      helper: { userAgent: null, codexHome }, limits: { accountId: "account", buckets: [], ordinaryUsageAllowed: true } }));
    const choose = vi.fn(async () => "Use both");
    const args = setupArgs(command, f).map(value => value === "claude" ? "codex" : value);
    const run = (argv: string[], env = {}) => runCli(argv, { home, processRunner: defaultBranchRunner,
      workspaceCommands, codexQuota, choose: command === "install" ? choose : undefined, io: { env, stdout: () => undefined } });
    const asked = () => workspaceCommands[command].mock.lastCall?.[0].agentSettings;
    expect(await run(args)).toBe(0);
    expect(asked()?.codexQuota).toEqual({ codexHome: realpathSync(codexHome), accountId: "account" });
    expect(await run(args, { CODEX_HOME: home })).toBe(0);
    expect(codexQuota).toHaveBeenLastCalledWith({ codexHome: realpathSync(home) });
    expect(await run(args, { CODEX_HOME: "relative" })).toBe(0);
    expect(await run(setupArgs(command, f))).toBe(0);
    const w = configuredWorkspace({ ...f, agents: ["codex", "muse"], config: { origin, profile: "reviewed" } });
    const noHome = () => runCli(args, { home: null, workspaceCommands, processRunner: defaultBranchRunner,
      codexQuota, io: { env: { CODEX_HOME: home }, stdout: () => undefined } });
    expect(await noHome()).toBe(0);
    w.config.agents[0]!.codexQuota = { codexHome, accountId: "saved" };
    w.config.agents[1]!.delivery = "pull";
    w.save(w.config);
    expect(await noHome()).toBe(0);
    expect(await run([...args, "--no-codex-quota"])).toBe(0);
    expect(asked()?.codexQuota).toBeNull();
    if (command === "install") {
      const both = args.map(v => v === "codex" ? "codex,muse" : v);
      expect(await run([...both, "--no-codex-quota"])).toBe(0);
      expect(asked()?.museDelivery).toBe("both");
      choose.mockClear();
      expect(await run([...both, "--dry-run"])).toBe(0);
      expect(asked()?.codexQuota).toBeUndefined();
      expect(await run([...both, "--dry-run", "--no-codex-quota"])).toBe(0);
      expect(asked()?.codexQuota).toBeNull();
      expect(choose).not.toHaveBeenCalled();
    }
    expect(codexQuota).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      name: "default saved when nothing is configured and mai-code-2 is enabled",
      reader: async () => ({ status: "ok" as const, isAuthenticated: true, authType: "oauth", login: "octocat", models: [{ id: "mai-code-2", policyState: "enabled" }], modelsError: null }),
      expectedModel: "mai-code-2",
      expectedFindings: [] as string[],
      expectedSource: "coord default, saved in"
    },
    {
      name: "saved model beats COPILOT_MODEL and settings.json",
      savedModel: "gpt-5.4",
      env: { COPILOT_MODEL: "env-model" },
      settingsJson: JSON.stringify({ model: "settings-model" }),
      reader: async () => ({ status: "ok" as const, isAuthenticated: true, authType: "oauth", login: "octocat", models: [{ id: "gpt-5.4", policyState: "enabled" }], modelsError: null }),
      expectedModel: undefined,
      expectedFindings: [] as string[],
      expectedSource: "gpt-5.4 ("
    },
    {
      name: "COPILOT_MODEL beats settings.json",
      env: { COPILOT_MODEL: "env-model" },
      settingsJson: JSON.stringify({ model: "settings-model" }),
      reader: async () => ({ status: "ok" as const, isAuthenticated: true, authType: "oauth", login: "octocat", models: [{ id: "env-model", policyState: "enabled" }], modelsError: null }),
      expectedModel: undefined,
      expectedFindings: [] as string[],
      expectedSource: "env-model (COPILOT_MODEL)"
    },
    {
      name: "settings.json model used when env and saved are absent",
      settingsJson: JSON.stringify({ model: "settings-model" }),
      reader: async () => ({ status: "ok" as const, isAuthenticated: true, authType: "oauth", login: "octocat", models: [{ id: "settings-model", policyState: "enabled" }], modelsError: null }),
      expectedModel: undefined,
      expectedFindings: [] as string[],
      expectedSource: "settings-model ("
    },
    {
      name: "auto while signed out emits both model and sign-in findings and marks access unchecked",
      env: { COPILOT_MODEL: "auto" },
      reader: async () => ({ status: "ok" as const, isAuthenticated: false, authType: null, login: null, models: [], modelsError: "JSON-RPC error -32603" }),
      expectedModel: undefined,
      expectedFindings: ["COPILOT_MODEL", "copilot login", "access is unchecked"],
      expectedSource: "auto (COPILOT_MODEL)"
    },
    {
      name: "unreadable settings.json reports file and saves nothing",
      settingsJson: "{not-json",
      reader: async () => ({ status: "ok" as const, isAuthenticated: true, authType: "oauth", login: "octocat", models: [{ id: "mai-code-2", policyState: "enabled" }], modelsError: null }),
      expectedModel: undefined,
      expectedFindings: ["settings.json"],
      expectedSource: "unreadable"
    },
    {
      name: "non-string model in settings.json reports file and saves nothing",
      settingsJson: JSON.stringify({ model: 42 }),
      reader: async () => ({ status: "ok" as const, isAuthenticated: true, authType: "oauth", login: "octocat", models: [{ id: "mai-code-2", policyState: "enabled" }], modelsError: null }),
      expectedModel: undefined,
      expectedFindings: ["settings.json"],
      expectedSource: "unreadable"
    },
    {
      name: "unlisted model lists usable ids and saves nothing",
      reader: async () => ({ status: "ok" as const, isAuthenticated: true, authType: "oauth", login: "octocat", models: [{ id: "gpt-5.4", policyState: "enabled" }, { id: "claude-sonnet-4", policyState: "disabled" }], modelsError: null }),
      expectedModel: undefined,
      expectedFindings: ["unavailable", "gpt-5.4"],
      expectedSource: "coord default, not saved"
    },
    {
      name: "disabled policy state requires enabling first",
      reader: async () => ({ status: "ok" as const, isAuthenticated: true, authType: "oauth", login: "octocat", models: [{ id: "mai-code-2", policyState: "disabled" }], modelsError: null }),
      expectedModel: undefined,
      expectedFindings: ["disabled", "must be enabled"],
      expectedSource: "coord default, not saved"
    },
    {
      name: "unconfigured policy state requires enabling first",
      reader: async () => ({ status: "ok" as const, isAuthenticated: true, authType: "oauth", login: "octocat", models: [{ id: "mai-code-2", policyState: "unconfigured" }], modelsError: null }),
      expectedModel: undefined,
      expectedFindings: ["unconfigured", "must be enabled"],
      expectedSource: "coord default, not saved"
    },
    {
      name: "no usable answer reports reason, unchecked status, and retry command",
      reader: async () => ({ status: "unavailable" as const, reason: "CLI timed out" }),
      expectedModel: undefined,
      expectedFindings: ["CLI timed out", "unchecked", "coord onboard"],
      expectedSource: "coord default, not saved"
    },
    {
      name: "custom provider always blocks even when signed in and enabled",
      env: { COPILOT_PROVIDER_BASE_URL: "http://127.0.0.1:9/v1" },
      reader: async () => ({ status: "ok" as const, isAuthenticated: true, authType: "oauth", login: "octocat", models: [{ id: "mai-code-2", policyState: "enabled" }], modelsError: null }),
      expectedModel: undefined,
      expectedFindings: ["COPILOT_PROVIDER_BASE_URL", "Unset"],
      expectedSource: "coord default, not saved"
    },
    {
      name: "no home without token skips reader and marks unchecked",
      noHome: true,
      reader: async () => ({ status: "ok" as const, isAuthenticated: true, authType: "oauth", login: "octocat", models: [{ id: "mai-code-2", policyState: "enabled" }], modelsError: null }),
      expectedModel: undefined,
      expectedFindings: ["unchecked", "COPILOT_GITHUB_TOKEN"],
      expectedSource: "coord default, not saved"
    }
  ])("onboard Copilot readiness decision: $name", async (row) => {
    const f = describedProduct(), workspaceCommands = recordedCommands();
    const home = row.noHome ? null : tempDirectory().workspaceRoot;
    if (home !== null && row.settingsJson !== undefined) {
      mkdirSync(join(home, ".copilot"), { recursive: true });
      writeFileSync(join(home, ".copilot", "settings.json"), row.settingsJson);
    }
    if (row.savedModel !== undefined) {
      const w = configuredWorkspace({ ...f, agents: ["copilot"], config: { origin } });
      w.config.agents[0]!.model = row.savedModel;
      w.save(w.config);
    }
    const copilotAccess = vi.fn<CopilotAccessReader>(row.reader);
    const out: string[] = [];
    const args = setupArgs("onboard", f).map((v) => (v === "claude" ? "copilot" : v));
    expect(await runCli(args, {
      home,
      processRunner: defaultBranchRunner,
      workspaceCommands,
      copilotAccess,
      io: { env: row.env ?? {}, stdout: (line) => out.push(line), stderr: () => undefined }
    })).toBe(0);
    const call = workspaceCommands.onboard.mock.lastCall?.[0];
    expect(call?.agentSettings?.copilotModel).toBe(row.expectedModel);
    expect(out.join("")).toContain(row.expectedSource);
    const findingsText = (call?.copilotFindings ?? []).map((item) => `${item.message} ${item.remediation}`).join("\n");
    if (row.expectedFindings.length === 0) {
      expect(call?.copilotFindings).toEqual([]);
    } else {
      for (const expected of row.expectedFindings) expect(findingsText).toContain(expected);
      if (row.name.includes("auto while signed out")) expect(findingsText).not.toContain("unavailable");
    }
    if (row.noHome) expect(copilotAccess).not.toHaveBeenCalled();
  });

  it("never calls copilotAccess for rosters without Copilot, and reports model + sign-in remedies for saved auto in flat and nested workspaces", async () => {
    const f = describedProduct(), workspaceCommands = recordedCommands();
    const copilotAccess = vi.fn<CopilotAccessReader>(async () => ({
      status: "ok",
      isAuthenticated: false,
      authType: null,
      login: null,
      models: [],
      modelsError: "JSON-RPC error -32603"
    }));
    expect(await runCli(setupArgs("onboard", f), {
      home: null,
      processRunner: defaultBranchRunner,
      workspaceCommands,
      copilotAccess,
      io: { env: {}, stdout: () => undefined, stderr: () => undefined }
    })).toBe(0);
    expect(copilotAccess).not.toHaveBeenCalled();

    for (const layout of ["flat", "nested"] as const) {
      const fx = describedProduct();
      const cmds = recordedCommands();
      const targetConfig = layout === "flat"
        ? fx.configPath
        : join(fx.coordRoot, "workspaces", "myserver", "config.json");
      const w = configuredWorkspace({ ...fx, configPath: targetConfig, agents: ["copilot"], config: { origin } });
      const raw = JSON.parse(readFileSync(w.configPath, "utf8")) as { agents: Array<Record<string, unknown>> };
      raw.agents[0]!.model = "auto";
      const invalidText = `${JSON.stringify(raw, null, 2)}\n`;
      writeFileSync(w.configPath, invalidText);

      const err: string[] = [];
      const args = setupArgs("onboard", fx).map((v) => (v === "claude" ? "copilot" : v));
      const code = await runCli(args, {
        home: tempDirectory().workspaceRoot,
        processRunner: defaultBranchRunner,
        workspaceCommands: cmds,
        copilotAccess,
        io: { env: {}, stdout: () => undefined, stderr: (line) => err.push(line) }
      });
      expect(code).toBe(2);
      const stderr = err.join("");
      expect(stderr).toContain("concrete model id, not 'auto'");
      expect(stderr).toContain("Choose a concrete model id");
      expect(stderr).toContain("copilot login");
      expect(cmds.onboard).not.toHaveBeenCalled();
      expect(readFileSync(w.configPath, "utf8")).toBe(invalidText);
    }
  });

  it.each(["onboard", "install", "muse"] as const)("rejects stale %s decisions before wiring clones", async mode => {
    const f = describedProduct(), id = mode === "muse" ? "muse" : "codex";
    const w = configuredWorkspace({ ...f, agents: [id], config: { origin } });
    w.config.agents[0]!.delivery = "pull";
    w.save(w.config);
    const edit = () => { w.config.agents[0]!.terminalProfile = "edited"; w.save(w.config); };
    const errors: string[] = [];
    const args = setupArgs(mode === "onboard" ? mode : "install", f).map(v => v === "claude" ? id : v);
    expect(await runCli(args, {
      processRunner: defaultBranchRunner, home: f.coordRoot,
      io: { env: { CODEX_HOME: f.coordRoot }, stdout: () => undefined, stderr: line => errors.push(line) },
      choose: mode === "muse" ? async question => { if (question.includes("Muse")) edit(); return null; } : undefined,
      codexQuota: async () => { edit(); return { status: "failed", error: "offline", reaped: true }; }
    })).toBe(2);
    expect(errors.join("")).toContain("changed during onboarding");
    expect(readFileSync(f.configPath, "utf8")).toContain("edited");
    expect(existsSync(w.clones[0]!)).toBe(false);
  });

  it.each(["onboard", "install"] as const)("%s passes on its Terminal profile choice for this invocation only", async (command) => {
    const f = describedProduct(), workspaceCommands = recordedCommands();
    const terminalProfileHost = { installed: vi.fn(() => new Set<string>()), importProfile: vi.fn(() => ({ status: "installed" as const })) };
    const run = async (...argv: string[]) => {
      expect(await runCli(argv, { home: null, processRunner: defaultBranchRunner, terminalProfileHost, workspaceCommands,
        io: { stdout: () => undefined } })).toBe(0);
    };
    const asked = () => workspaceCommands[command].mock.lastCall?.[0];
    await run(...setupArgs(command, f), "--no-terminal-profiles");
    expect(asked()).toMatchObject({ terminalProfiles: false, terminalProfileHost });
    await run("doctor", "--product", f.productRoot, "--coord-runtime", f.coordRoot);
    expect(workspaceCommands.doctor.mock.lastCall?.[0].terminalProfileHost).toBe(terminalProfileHost);
    if (command === "install") {
      await run(...setupArgs(command, f), "--dry-run");
      expect(asked()).toMatchObject({ terminalProfiles: true, dryRun: true });
    }
    await run(...setupArgs(command, f));
    expect(asked()).toMatchObject({ terminalProfiles: true, terminalProfileHost, ...(command === "install" ? { dryRun: false } : {}) });
  });

  it.each(["onboard", "install"] as const)("%s honors an explicit branch without discovery", async (command) => {
    const f = describedProduct(), workspaceCommands = recordedCommands();
    expect(await runCli([...setupArgs(command, f), "--base-branch", "release"], { home: null, workspaceCommands, io: { stdout: () => undefined },
      processRunner: async () => { throw new Error("explicit branch must skip discovery"); }
    })).toBe(0);
    expect(workspaceCommands[command]).toHaveBeenCalledOnce();
    expect(workspaceCommands[command].mock.lastCall?.[0].baseBranch).toBe("release");
  });

  it.each(["onboard", "install"] as const)("%s leaves setup untouched after a failed lookup", async (command) => {
    const f = describedProduct(), workspaceCommands = recordedCommands();
    const errors: string[] = [];
    const run = (processRunner: ProcessRunner) => runCli(setupArgs(command, f), { home: null, workspaceCommands, processRunner,
      io: { stdout: () => undefined, stderr: (text) => errors.push(text) } });
    const fail: ProcessRunner = async () => ({ exitCode: 124, stdout: "", stderr: "Timed out after 30000 ms" });
    expect(await run(fail)).toBe(2);
    expect(errors.join("")).toContain("Timed out after 30000 ms");
    expect(errors.join("")).toContain("--base-branch");
    expect(existsSync(f.configPath)).toBe(false);
    expect(existsSync(f.clone)).toBe(false);
    // Nor does it touch a workspace that is already installed.
    configuredWorkspace({ productRoot: f.productRoot, coordRoot: f.coordRoot });
    const before = readFileSync(f.configPath, "utf8");
    expect(await run(fail)).toBe(2);
    expect(readFileSync(f.configPath, "utf8")).toBe(before);
    expect(workspaceCommands[command]).not.toHaveBeenCalled();
    expect(await run(defaultBranchRunner)).toBe(0);
    expect(workspaceCommands[command].mock.lastCall?.[0].baseBranch).toBe("main");
  });

  it("uses the saved account and --origin for bounded discovery during a dry-run", async () => {
    const f = describedProduct(), workspaceCommands = recordedCommands();
    configuredWorkspace({ productRoot: f.productRoot, coordRoot: f.coordRoot, config: { origin, githubAccount: "acct" } });
    plainClone(f.productRoot, { "remote.origin.url": "https://github.com/unrelated/local.git" });
    const calls: Array<{ argv: readonly string[]; token: string | undefined; timeout: number | undefined }> = [];
    const gh: ProcessRunner = async (argv, _cwd, options) => {
      calls.push({ argv, token: options?.env?.GH_TOKEN, timeout: options?.timeoutMs });
      return { exitCode: 0, stderr: "", stdout: argv[1] === "auth" ? "selected-token\n" : JSON.stringify({ default_branch: "release/alpha" }) };
    };
    const output: string[] = [];
    vi.stubEnv("GH_TOKEN", "wrong-account-token");
    try {
      expect(await runCli([...setupArgs("install", f), "--dry-run", "--origin", origin], { home: null, processRunner: gh, workspaceCommands,
        io: { stdout: (text) => output.push(text) } })).toBe(0);
    } finally { vi.unstubAllEnvs(); }
    expect(calls).toEqual([
      { argv: ["gh", "auth", "token", "--hostname", "github.com", "--user", "acct"], token: undefined, timeout: 30_000 },
      { argv: ["gh", "api", "repos/example/myserver"], token: "selected-token", timeout: 30_000 }
    ]);
    expect(output.join("")).toContain("Shared branch: release/alpha (GitHub default)");
    expect(workspaceCommands.install.mock.lastCall?.[0]).toMatchObject({ dryRun: true, origin, baseBranch: "release/alpha" });
  });

  it("accepts the boolean switches without swallowing the next option", async () => {
    // The real install, so the CLI's own wiring to it is exercised too.
    const product = localProduct("plain");
    const declarePath = writeDeclaration(product.workspaceRoot, { checks: [{ name: "test", argv: ["true"] }] });
    const [command, ...rest] = setupArgs("install", { ...product, declarePath });
    const out: string[] = [];
    expect(await runCli([command!, "--dry-run", ...rest], {
      home: null, io: { stdout: (message) => out.push(message) },
      processRunner: async () => { throw new Error("a local origin needs no lookup"); }
    })).toBe(0);
    expect(out.join("")).toContain("would clone");
    expect(existsSync(join(product.workspaceRoot, "myserver-claude"))).toBe(false);
    expect(existsSync(join(product.coordRoot, "config.json"))).toBe(false);
  });

  it("verifies a saved GitHub account before a repair install changes anything", async () => {
    const f = describedProduct(), workspaceCommands = recordedCommands();
    configuredWorkspace({ productRoot: f.productRoot, coordRoot: f.coordRoot, config: { origin, githubAccount: "acct" } });
    const gh = (token: string | null): ProcessRunner => async (argv) => {
      if (argv[1] === "auth") return token === null ? { exitCode: 1, stdout: "", stderr: "no account" } : { exitCode: 0, stdout: `${token}\n`, stderr: "" };
      if (argv.length === 3 && argv[1] === "api") return defaultBranchRunner(argv, f.productRoot);
      return { exitCode: 0, stdout: argv[2] === "user" ? JSON.stringify({ login: "acct", id: 42 }) : "example/myserver\n", stderr: "" };
    };
    const errors: string[] = [];
    const repair = (token: string | null) => runCli(setupArgs("install", f), { home: null, workspaceCommands, processRunner: gh(token),
      io: { stdout: () => undefined, stderr: (message) => errors.push(message) } });
    expect(await repair(null)).toBe(2);
    expect(errors.join("")).toContain("GitHub authentication for acct is unavailable.\nRun: coord auth login");
    expect(workspaceCommands.install).not.toHaveBeenCalled();
    expect(await repair("tok")).toBe(0);
    expect(workspaceCommands.install.mock.lastCall?.[0].githubProfile).toEqual({ login: "acct", id: 42 });
  });

  it("emits a config that coord start accepts unchanged", async () => {
    const { coordRoot, configPath } = registeredWorkspace();
    const runtime = join(coordRoot, "runtime");
    const messages: string[] = [];
    const started = await runCli(
      ["start", "1", "--profile", "solo", "--config", configPath, "--coord-runtime", runtime],
      {
        io: { stdout: (message) => messages.push(message), stderr: (message) => messages.push(message) },
        makeRunLoop: fakeLoop,
        processRunner: successfulStartGit
      }
    );
    expect(started).toBe(0);
    expect(messages.join("")).not.toContain("Invalid");
    expect(messages.join("")).not.toContain("Unknown option");
    expect(existsSync(issueRuntimePaths(runtime, 1).issueSnapshot)).toBe(true);

    // The mailbox is frozen into start.json rather than re-read from config on
    // every command: a reinstall that moved it would otherwise leave the
    // coordinator polling a tree no running harness holds a grant to.
    const started1 = readStartState(issueRuntimePaths(runtime, 1));
    const configured = readConfig(configPath).completesRoot as string;
    expect(started1.completesRoot).toBe(configured);
    const paths = issueRuntimePaths(runtime, 1, started1.completesRoot);
    expect(existsSync(agentRuntimePaths(paths, "claude").completeDir)).toBe(true);
    expect(agentRuntimePaths(paths, "claude").complete.startsWith(`${resolve(runtime)}/`)).toBe(false);
  });

  it.each([
    { name: "remote fork, new commit", origin: "https://sentinel-secret@example.com/fork.git", category: "origin", advances: true },
    { name: "local origin, failed clone", origin: "/tmp/4horsemen-src", category: "public default", cloneStatus: 128 },
    { name: "file origin, failed bootstrap", origin: "file:///tmp/4horsemen-src", override: "./sentinel-secret", category: "COORD_SOURCE", bootstrapStatus: 7 },
    { name: "missing origin, no new commit", category: "public default" }
  ])("updates the running installation from a fresh clone ($name)", async ({ origin, override, category, advances = false, cloneStatus = 0, bootstrapStatus = 0 }) => {
    const { workspaceRoot: cwd } = tempDirectory();
    const source = override !== undefined ? join(cwd, override)
      : category === "origin" ? origin : "https://github.com/gwhizoftv/4horsemen.git";
    const old = "a".repeat(40), next = "b".repeat(40);
    const output: string[] = [], steps: string[] = [];
    let head = old, directory = "";
    // Without its own listener, Ctrl-C would end coord before it removes the clone.
    const listeners = process.listenerCount("SIGINT");
    const checkEnv = (env?: NodeJS.ProcessEnv) => {
      expect(env).toMatchObject({ GH_TOKEN: "token", GITHUB_TOKEN: "token" });
      for (const key of ["GIT_DIR", "GIT_CONFIG_COUNT", "CDPATH"]) expect(env).not.toHaveProperty(key);
    };
    const processRunner = vi.fn<ProcessRunner>(async (argv, at, options) => {
      checkEnv(options?.env);
      if (argv[1] === "clone") {
        steps.push("clone");
        directory = at;
        expect(existsSync(directory)).toBe(true);
        expect(process.listenerCount("SIGINT")).toBe(listeners + 1);
        expect(argv).toEqual(["git", "clone", "--branch", "main", "--", source, join(directory, "src")]);
        return { exitCode: cloneStatus, stdout: "", stderr: "fatal: sentinel-secret" };
      }
      expect(at).toBe(repoRoot);
      if (argv[1] === "rev-parse") return { exitCode: 0, stdout: `${head}\n`, stderr: "" };
      expect(argv).toEqual(["git", "config", "--local", "--get", "remote.origin.url"]);
      return { exitCode: origin === undefined ? 1 : 0, stdout: origin ?? "", stderr: "" };
    });
    const interactive = vi.fn(async (argv: readonly string[], at: string, env?: NodeJS.ProcessEnv) => {
      steps.push("bootstrap");
      checkEnv(env);
      expect(at).toBe(directory);
      expect(existsSync(directory)).toBe(true);
      expect(process.listenerCount("SIGINT")).toBe(listeners + 1);
      expect(argv).toEqual(["sh", join(directory, "src/scripts/bootstrap.sh"), "--root", repoRoot,
        "--update-from", join(directory, "src"), "--no-path"]);
      if (advances) head = next;
      return bootstrapStatus;
    });
    const write = (text: string) => { output.push(text); };
    expect(await runCli(["update"], { processRunner, interactive, io: { cwd, stdout: write, stderr: write, env: {
      GH_TOKEN: "token", GITHUB_TOKEN: "token", GIT_DIR: "/elsewhere", GIT_CONFIG_COUNT: "0", CDPATH: "/elsewhere",
      ...(override === undefined ? {} : { COORD_SOURCE: override })
    } } })).toBe(cloneStatus || bootstrapStatus);
    expect(steps).toEqual(cloneStatus === 0 ? ["clone", "bootstrap"] : ["clone"]);
    expect(existsSync(directory)).toBe(false);
    expect(process.listenerCount("SIGINT")).toBe(listeners);
    const text = output.join("");
    expect(text).toContain(category);
    expect(text).not.toContain("sentinel-secret");
    if (cloneStatus !== 0 || bootstrapStatus !== 0) {
      expect(text).toContain(`exited ${cloneStatus || bootstrapStatus}`);
      expect(text).not.toMatch(/Updated coord|up to date/);
    } else {
      expect(text).toContain(advances ? "Updated coord from aaaaaaaa to bbbbbbbb" : "already up to date at aaaaaaaa");
      expect(text).toContain(packageVersion(repoRoot));
    }
  });

  it("rejects update arguments before running anything", async () => {
    const processRunner = vi.fn<ProcessRunner>(), interactive = vi.fn(async () => 0), stderr = vi.fn();
    expect(await runCli(["update", "--root"], { processRunner, interactive, io: { stderr } })).toBe(2);
    expect(stderr.mock.calls.join("")).toContain("coord update takes no arguments");
    expect(processRunner).not.toHaveBeenCalled();
    expect(interactive).not.toHaveBeenCalled();
  });

  it("serves command help outside a repository before validation or effects", async () => {
    const root = mkdtempSync(join(tmpdir(), "coord-help-")); roots.push(root);
    for (const args of [["resume", "--help"], ["help", "restart-action"], ["wipe-issue", "--help"],
      ["resume", "--issue", "161", "--help"], ["resume", "-h", "--issue", "161"],
      ["restart-action", "--unknown-option", "--help"], ["update", "--help"]]) {
      const output: string[] = [];
      expect(await runCli(args, {
        io: { cwd: root, stdout: (text) => output.push(text) },
        makeRunLoop: () => { throw new Error("help must not create a runner"); },
        processRunner: async () => { throw new Error("help must not invoke processes"); }
      })).toBe(0);
      expect(output.join("")).toContain("Example:");
      expect(output.join("")).toContain("repository");
      expect(output.join("")).not.toMatch(/(?<![-\w])product(?![-\w])/);
      expect(output.join("")).toContain("--product");
    }
  });

  it("reuses the diagnosed startup loop for a fresh foreground issue", async () => {
    const fixture = setup();
    const calls: string[] = [];
    const makeRunLoop = vi.fn((paths: ReturnType<typeof issueRuntimePaths>): CliRunLoop => ({
      ...fakeLoop(paths),
      reportStartup: async () => { calls.push("diagnose"); },
      runTick: async () => { calls.push("tick"); return readCursorsState(paths); },
      run: async () => { calls.push("run"); }
    }));
    expect(await runCli(["161", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
      io: { stdout: () => undefined }, processRunner: successfulStartGit, makeRunLoop
    })).toBe(0);
    expect(makeRunLoop).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(["diagnose", "tick", "run"]);
    calls.length = 0;
    expect(await runCli(["start", "162", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
      io: { stdout: () => undefined }, processRunner: successfulStartGit, makeRunLoop
    })).toBe(0);
    expect(calls).toEqual(["diagnose", "tick"]); // start-only still diagnoses before its first tick
  });

  const primary = { socket: "/tmp/coord-test/ssh-tmux", session: "coord-1", id: "$2", created: "100", server: "123" };
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const decode = (line: string, name: string) => {
    expect(line).toMatch(new RegExp("^coord-" + name + ": [\\w-]+\\n$"));
    return JSON.parse(Buffer.from(line.split(" ")[1], "base64url").toString());
  };
  // A closed SSH pipe reports the error asynchronously, even on the last write.
  const lateDisconnect = () => process.nextTick(() => {
    process.stdout.emit("error", Object.assign(new Error("SSH closed"), { code: "EPIPE" }));
  });

  it("binds remote-host to the registered manual, new, live or completed run even across replacement", async () => {
    const product = registeredWorkspace({ agents: ["claude", "codex"] });
    generatedFiles(product.clones[1]!, "codex");
    const settings = { id: "codex", model: "gpt-5.4", effort: "high" };
    Object.assign(product.config.agents[1]!, settings);
    product.save(product.config);
    const paths = issueRuntimePaths(product.coordRoot, 1);
    const link = "http://127.0.0.1:41234/launch/" + "b".repeat(64);
    const terminal = new TmuxController(undefined, null, null, null, undefined, paths.terminalGroup,
      null, null, "xterm", undefined, async () => link);
    const open = vi.spyOn(terminal, "openOwnerAgentClients");
    vi.spyOn(terminal, "preflight").mockResolvedValue();
    const ensure = vi.spyOn(terminal, "ensureSession").mockResolvedValue();
    vi.spyOn(terminal, "primaryIdentity").mockResolvedValue(primary);
    let child: ReturnType<typeof claimRunner> | undefined;
    let disconnected = false;
    const listeners = process.listenerCount("SIGHUP");
    const host = vi.spyOn(terminal, "hostConsole").mockImplementation(async (issue, _args, env) => {
      expect(process.listenerCount("SIGHUP")).toBeGreaterThan(listeners);
      process.emit("SIGHUP", "SIGHUP");
      disconnected = true;
      const closed = Object.assign(new Error("SSH closed"), { code: "EPIPE" });
      process.stdout.emit("error", closed);
      process.stderr.emit("error", closed);
      vi.stubEnv("TMUX_PANE", "%32");
      child = claimRunner(product.coordRoot, issue, "coordinator", env.COORD_CLAIM_HANDOVER, token => openRunnerLog(paths, token));
      return "%32";
    });
    const launch = async (key: string, agents?: string, replace = false) => {
      const output: string[] = [], diagnostics: string[] = [];
      const stdoutListeners = process.stdout.listenerCount("error");
      const word = encode({ key, product: product.productRoot });
      const argv = ["remote-host", word, ...(agents === undefined ? [] : [encode(agents)])];
      const original = replace ? readStartState(paths) : undefined;
      const other = "https://github.com/example/project/pull/100";
      const result = await runCli(argv, {
        terminalBackend: { ...defaultTerminalBackend, create: () => terminal }, processRunner: successfulStartGit,
        makeRunLoop: () => ({ ...fakeLoop(paths), restoreTerminals: async () => undefined }),
        io: { stdout: s => {
          output.push(s);
          if (disconnected) throw Object.assign(new Error("SSH closed"), { code: "EPIPE" });
          if (s.startsWith("coord-outcome:")) lateDisconnect();
          if (original && s.startsWith("coord-link:")) {
            writeFileSync(paths.start, JSON.stringify({ ...original, createdAt: "2020-01-01T00:00:00.000Z" }));
            mutateCursorsState(paths, state => ({ ...state, publication: { ...state.publication, url: other } }));
          }
        }, stderr: s => diagnostics.push(s) }
      });
      expect(result, diagnostics.join("")).toBe(0);
      expect(process.listenerCount("SIGHUP")).toBe(listeners);
      expect(process.stdout.listenerCount("error")).toBe(stdoutListeners);
      expect(output[0]).toBe("coord-link: " + link + "\n");
      const completed = key !== "manual" && readCursorsState(paths).completed;
      expect(decode(output[1], "run")).toEqual({
        start: key === "manual" ? null : issueIdentity(1, original ?? readStartState(paths)),
        primary: completed ? null : primary
      });
      expect(output).toHaveLength(completed ? 3 : 2);
      if (completed) {
        const outcome = decode(output[2], "outcome");
        expect(outcome.code).toBe(replace ? 4 : 0);
        expect(outcome.text).not.toContain(other);
      }
      expect(diagnostics.join("")).not.toMatch(/Could not open owner views|\/launch\//);
    };
    try {
      await launch("manual");
      expect(ensure.mock.lastCall?.[1]).toContainEqual(expect.objectContaining(settings));
      expect(host).not.toHaveBeenCalled();
      await launch("1", "codex");
      expect(readStartState(paths).originalRoster).toEqual(["codex"]);
      expect(readStartState(paths).agents).toMatchObject([settings]);
      expect(disconnected).toBe(true);
      expect(currentRunner(product.coordRoot, 1)?.token).toBe(child!.row.token);
      disconnected = false;
      await launch("1");
      child!.release();
      mutateCursorsState(paths, s => ({ ...s, completed: true }));
      await launch("1");
      await launch("1", undefined, true);
      expect(host).toHaveBeenCalledTimes(1);
      expect(open).not.toHaveBeenCalled();
    } finally { child?.release(); vi.unstubAllEnvs(); }
  });

  const noServer = { exitCode: 1, stdout: "", stderr: "no server running" };
  const watchFixture = async (product = registeredWorkspace()) => {
    product.save({ ...product.config, pollIntervalMs: 100 });
    expect(await runCli(["start", "1", "--config", product.configPath, "--coord-runtime", product.coordRoot], {
      processRunner: successfulStartGit, makeRunLoop: fakeLoop, io: { stdout: () => undefined }
    })).toBe(0);
    const paths = issueRuntimePaths(product.coordRoot, 1);
    const start = issueIdentity(1, readStartState(paths));
    const listing = vi.fn<ProcessRunner>().mockResolvedValue(noServer);
    const watch = async (onWait?: () => void, manual = false) => {
      const request = encode({ key: manual ? "manual" : "1", product: product.productRoot });
      const run: RemoteRun = { start: manual ? null : start, primary };
      const stdoutListeners = process.stdout.listenerCount("error");
      let result: RemoteOutcome | undefined;
      const errors: string[] = [];
      const code = await runCli(["remote-watch", request, encode(run)], {
        processRunner: listing,
        io: { stderr: line => errors.push(line), stdout: line => {
          if (line === "\n") {
            if (!onWait) throw new Error("Unexpected extra poll");
            onWait();
          } else {
            result = decode(line, "outcome");
            lateDisconnect();
          }
        } }
      });
      expect(code, errors.join("")).toBe(0);
      expect(process.stdout.listenerCount("error")).toBe(stdoutListeners);
      return result;
    };
    return { paths, product, listing, watch };
  };

  it("rejects an agent list on remote-watch before looking up the workspace", async () => {
    const errors: string[] = [];
    const request = encode({ key: "1", product: "unused" });
    const run = encode({ start: "issue-1/created", primary });
    expect(await runCli(["remote-watch", request, encode("codex"), run], {
      io: { stderr: line => errors.push(line) }
    })).toBe(2);
    expect(errors.join("")).toContain("Invalid remote watch request");
  });

  it("waits through failed probes and recovery even with the workspace claim listed first", async () => {
    const { paths, product, listing, watch } = await watchFixture();
    const root = paths.coordRoot;
    const url = "https://github.com/example/project/pull/9";
    writeFileSync(paths.start, JSON.stringify({ ...readStartState(paths), postComplete: [{ name: "grade", argv: ["grade"] }] }));
    mutateCursorsState(paths, state => ({ ...state, paused: true, manualPaused: true }));
    let owner = claimRunner(root, 1, "coordinator");
    let workspace: ReturnType<typeof runners.claimWorkspace> | undefined;
    const readdir = fs.readdirSync;
    const spy = vi.spyOn(fs, "readdirSync").mockImplementation((dir, options) => {
      const files = readdir(dir, options);
      return dir === join(root, "coordinators") ? files.sort().reverse() : files;
    });
    syncBuiltinESMExports();
    listing.mockResolvedValueOnce({ exitCode: 0, stdout: "$2:100:123:coord-1\n", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 1, stdout: "", stderr: "Permission denied" });
    let step = 0;
    try {
      const outcome = await watch(() => {
        switch (++step) {
          case 1: owner.release(); break;
          case 2:
            owner = claimRunner(root, 1, "start");
            workspace = runners.claimWorkspace({ ...product, runtimeRoot: root }, null, "start", { held: owner.tokens });
            mutateCursorsState(paths, state => ({ ...state, paused: false, manualPaused: false, completed: true,
              publication: { ...state.publication, url }, teardown: { exitCode: null },
              postComplete: [{ name: "grade", status: "failed", exitCode: 1, error: null, logPath: null, pid: null }] }));
            break;
          case 3: mutateCursorsState(paths, state => ({ ...state, teardown: { exitCode: 2 } })); break;
          case 4:
            mutateCursorsState(paths, state => ({ ...state, teardown: {
              exitCode: 1, refused: [{ agent: "claude", reason: "dirty" }]
            } }));
            owner.release();
            break;
          default: throw new Error("An unrelated workspace claim blocked completion");
        }
      });
      expect(step).toBe(4);
      expect(outcome).toMatchObject({ code: 3, text: expect.stringContaining(url) });
      expect(outcome?.text).toContain("hook 'grade' failed");
      expect(outcome?.text).toContain("Clone reset refused for claude: dirty");
      expect(listing.mock.calls[0][0].slice(0, 5)).toEqual(["tmux", "-u", "-S", primary.socket, "list-sessions"]);
      expect(listing.mock.calls[0][2]).toEqual({ timeoutMs: 2500 });
    } finally {
      spy.mockRestore();
      syncBuiltinESMExports();
      owner.release();
      workspace?.release();
    }
  });

  it("waits across coordinator shutdown on abandon but exits even if closing the session fails", async () => {
    const { paths, listing, watch } = await watchFixture();
    listing.mockResolvedValue({ exitCode: 0, stdout: "$2:100:123:coord-1\n", stderr: "" });
    const owner = claimRunner(paths.coordRoot, 1, "coordinator");
    const waiting = vi.fn(lateDisconnect);
    const stop = vi.spyOn(runners, "stopRunner").mockImplementationOnce(async () => {
      owner.release(); // The coordinator has exited, but stopRunner has not returned yet.
      expect(readCursorsState(paths).abandoned).toBe(true);
      expect(await watch(waiting)).toBeUndefined();
      return true;
    });
    const detachIssue = vi.fn<TerminalBackend["detachIssue"]>().mockRejectedValue(new Error("session still open"));
    try {
      const code = await runCli(["abandon", "--issue", "1", "--coord-runtime", paths.coordRoot], {
        terminalBackend: { ...defaultTerminalBackend, detachIssue }, io: { stdout: vi.fn(), stderr: vi.fn() }
      });
      expect(code).toBe(2);
      expect(waiting).toHaveBeenCalledOnce();
      expect(detachIssue).toHaveBeenCalledOnce();
      expect(await watch()).toMatchObject({ code: 4, text: expect.stringContaining("Abandoned") });
    } finally { stop.mockRestore(); owner.release(); }
  });

  it("waits for both partial legacy state and a wipe claim in the outer runtime", async () => {
    const outer = tempDirectory().workspaceRoot;
    const { paths, watch } = await watchFixture(registeredWorkspace({
      coordRoot: outer, configPath: join(outer, "workspaces", "myserver", "config.json")
    }));
    const start = readStartState(paths);
    rmSync(paths.start);
    let wipe: ReturnType<typeof claimRunner> | undefined;
    const advance = vi.fn(() => {
      if (!wipe) {
        wipe = claimRunner(outer, 1, "wipe");
        rmSync(paths.issueRoot, { recursive: true });
      } else {
        wipe.release();
        // An unrelated flat workspace can reuse the same issue number.
        mkdirSync(paths.issueRoot);
        writeFileSync(paths.start, JSON.stringify({ ...start, configPath: join(outer, "config.json") }));
      }
    });
    try {
      expect(await watch(advance)).toMatchObject({ code: 4, text: expect.stringContaining("removed") });
      expect(advance).toHaveBeenCalledTimes(2);
    } finally { wipe?.release(); }
  });

  it("confirms detach, stalled cleanup, abandonment, replacement and wipe against the original run", async () => {
    const { paths, listing, watch } = await watchFixture();
    const root = paths.coordRoot;
    const reopened = { exitCode: 0, stdout: "$3:110:123:coord-1\n", stderr: "" };
    expect(await watch()).toMatchObject({ code: 4, text: expect.stringContaining("Detached.\nResume with coord 1.") });
    const owner = claimRunner(root, 1, "coordinator");
    try {
      listing.mockResolvedValue(reopened);
      expect(await watch()).toMatchObject({ code: 4, text: expect.stringContaining("Detached.\nA new session is open. Repeat the same coord remote command") });
      listing.mockResolvedValue({ exitCode: 0, stdout: "$4:110:123:coord-10\n", stderr: "" });
      let heartbeats = 0;
      expect(await watch(() => {
        expect(++heartbeats).toBe(1);
        lateDisconnect();
      })).toBeUndefined();
      expect(heartbeats).toBe(1);
    } finally { owner.release(); }
    mutateCursorsState(paths, state => ({ ...state, completed: true, teardown: { exitCode: null } }));
    expect(await watch()).toMatchObject({ code: 3, text: expect.stringContaining("cleanup did not finish") });
    mutateCursorsState(paths, state => ({ ...state, completed: false, abandoned: true }));
    expect(await watch()).toMatchObject({ code: 4, text: expect.stringContaining("Abandoned") });
    writeFileSync(paths.start, JSON.stringify({ ...readStartState(paths), createdAt: "2020-01-01T00:00:00.000Z" }));
    expect(await watch()).toMatchObject({ code: 4, text: expect.stringContaining("replaced") });
    const wipe = claimRunner(root, 1, "wipe");
    rmSync(paths.issueRoot, { recursive: true });
    const releaseWipe = vi.fn(wipe.release);
    expect(await watch(releaseWipe)).toMatchObject({ code: 4, text: expect.stringContaining("removed") });
    expect(releaseWipe).toHaveBeenCalledOnce();
    listing.mockResolvedValue(reopened);
    expect(await watch()).toMatchObject({ code: 4, text: expect.stringContaining("removed") });

    // Detach starts after the first ownership read. Only the confirmation sees it.
    let detach: ReturnType<typeof claimRunner> | undefined;
    listing.mockResolvedValue(noServer).mockImplementationOnce(async () => {
      detach = claimRunner(root, null, "detach");
      return noServer;
    });
    const releaseManual = vi.fn(() => detach!.release());
    try {
      expect(await watch(releaseManual, true)).toMatchObject({ code: 0, text: expect.stringContaining("Manual mode detached") });
      expect(releaseManual).toHaveBeenCalledOnce();
    } finally { detach?.release(); }
    listing.mockResolvedValue(reopened);
    expect(await watch(undefined, true)).toMatchObject({ code: 0, text: expect.stringContaining("A new session is open.") });
  });

  it("resolves saved remotes without desktop HOME stripping and rejects missing or invalid short forms before SSH", async () => {
    const product = registeredWorkspace();
    const sandbox = mkdtempSync(join(tmpdir(), "coord-remote-saved-"));
    roots.push(sandbox);
    const bin = join(sandbox, "bin");
    const logPath = join(sandbox, "ssh.log");
    const desktopHome = join(sandbox, "home");
    mkdirSync(bin);
    mkdirSync(desktopHome);
    writeFileSync(join(bin, "ssh"), `#!/bin/bash
echo "$*" >>${JSON.stringify(logPath)}
case " $* " in
  *" -M "*|*" -O "*) exit 0 ;;
esac
echo "coord-remote-started" >&2
echo "stopped" >&2
exit 1
`, { mode: 0o755 });
    const run = async (argv: string[], cwd = product.productRoot) => {
      const stderr: string[] = [];
      const code = await runCli(argv, {
        io: {
          cwd,
          env: { ...process.env, HOME: desktopHome, PATH: `${bin}:/usr/bin:/bin` },
          stdout: () => undefined,
          stderr: (s) => stderr.push(s)
        }
      });
      return { code, stderr: stderr.join("") };
    };

    const absoluteRepo = join(desktopHome, "srv-app");
    product.save(coordinatorConfigSchema.parse({
      ...readConfig(product.configPath),
      remotes: [
        { name: "aws", host: "my-server", repository: absoluteRepo },
        { name: "tilde", host: "tilde-server", repository: "~/work/app" }
      ]
    }));

    const found = await run(["remote", "aws", "42", "--agents", "codex"]);
    expect(found.code).toBe(1);
    const logged = readFileSync(logPath, "utf8");
    expect(logged).toContain("my-server");
    const match = /coord remote-host ([\w-]+)(?: ([\w-]+))?/.exec(logged);
    expect(match).not.toBeNull();
    expect(remoteRequest(match!.slice(1).filter((v): v is string => v !== undefined))).toEqual({
      key: "42",
      product: absoluteRepo,
      agents: "codex"
    });

    const viaProduct = await run(["remote", "tilde", "42", "--product", product.productRoot], sandbox);
    expect(viaProduct.code).toBe(1);
    const tildeLine = readFileSync(logPath, "utf8").split("\n").find((line) => line.includes("tilde-server") && line.includes("remote-host"));
    expect(tildeLine).toBeDefined();
    const tildeMatch = /coord remote-host ([\w-]+)(?: ([\w-]+))?/.exec(tildeLine!);
    expect(remoteRequest(tildeMatch!.slice(1).filter((v): v is string => v !== undefined))).toEqual({
      key: "42",
      product: "work/app"
    });

    const logBeforeErrors = readFileSync(logPath, "utf8");
    const unknown = await run(["remote", "other", "42"]);
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain('remote "other" is not configured.');

    const manualAgents = await run(["remote", "aws", "manual", "--agents", "claude"]);
    expect(manualAgents.code).toBe(2);
    expect(manualAgents.stderr).toContain("--agents cannot be used with manual.");

    const missingAgents = await run(["remote", "aws", "42", "--agents"]);
    expect(missingAgents.code).toBe(2);
    expect(missingAgents.stderr).toContain("Option --agents requires a value.");

    const missingProduct = await run(["remote", "aws", "42", "--product"]);
    expect(missingProduct.code).toBe(2);
    expect(missingProduct.stderr).toContain("Option --product requires a value.");

    const outside = await run(["remote", "aws", "42"], sandbox);
    expect(outside.code).toBe(2);
    expect(outside.stderr).toContain("not a Git worktree");
    expect(outside.stderr).toContain("Usage: coord remote <ssh-host> <issue|manual> <repository>");

    product.save(coordinatorConfigSchema.parse({ ...readConfig(product.configPath), remotes: [] }));
    const empty = await run(["remote", "aws", "42"]);
    expect(empty.code).toBe(2);
    expect(empty.stderr).toContain('No remotes are configured, so "aws" needs an SSH host and a repository.');
    expect(empty.stderr).toContain("Usage: coord remote <ssh-host> <issue|manual> <repository>");

    expect(readFileSync(logPath, "utf8")).toBe(logBeforeErrors);
  });

  it("infers owner and registered clone context while retaining the frozen mailbox", async () => {
    // Real repositories: Git finds each root from a folder inside it.
    const product = registeredWorkspace({ productRoot: gitRepo().productRoot });
    addConfig(product.productRoot, { [OWNER_WORKSPACE_CONFIG_KEY]: product.configPath });
    expect(await runCli(["start", "89", "--product", product.productRoot], {
      io: { stdout: () => undefined }, processRunner: successfulStartGit, makeRunLoop: fakeLoop
    })).toBe(0);
    const paths = issueRuntimePaths(product.coordRoot, 89);
    const frozen = readStartState(paths).completesRoot;
    const { configPath, clone } = product;
    writeFileSync(configPath, JSON.stringify({ ...readConfig(configPath), completesRoot: join(product.workspaceRoot, "moved-mailbox") }));
    fixtureGit(clone, "init", "-q", "--initial-branch=issue-89/claude");
    fixtureGit(clone, "commit", "-q", "--allow-empty", "-m", "base");
    addConfig(clone, { "consensus.agentId": "claude", "coord.workspaceConfig": configPath });
    for (const root of [product.productRoot, clone]) {
      const cwd = join(root, "nested"); mkdirSync(cwd, { recursive: true });
      const output: string[] = [];
      expect(await runCli(["status", "--issue", "89"], { io: { cwd, stdout: (text) => output.push(text) } })).toBe(0);
      expect(output.join("")).toContain("Issue 89:");
      let runs = 0;
      expect(await runCli(["run", "--issue", "89"], { io: { cwd, stdout: () => undefined }, makeRunLoop: (resolved) => {
        expect(resolved.completesRoot).toBe(frozen);
        runs++;
        return fakeLoop(resolved);
      } })).toBe(0);
      expect(runs).toBe(1);
    }
    // Runtime-requiring commands infer it from an agent clone too, or from --config alone.
    for (const argv of [["reset-clones", "89", "--dry-run"], ["detach", "89", "--dry-run"]]) {
      expect(await runCli(argv, { io: { cwd: clone, stdout: () => undefined } })).toBe(0);
    }
    // An issue with no runtime still detaches only this workspace's UI.
    const scoped: string[] = [];
    expect(await runCli(["detach", "7", "--dry-run"], { io: { cwd: clone, stdout: (text) => scoped.push(text) } })).toBe(0);
    expect(scoped.join("")).toContain(issueRuntimePaths(product.coordRoot, 7).terminalGroup);
    expect(await runCli(["reset-clones", "89", "--dry-run", "--config", configPath],
      { io: { cwd: product.workspaceRoot, stdout: () => undefined } })).toBe(0);
  });

  it("resolves analytics through an onboarded product", async () => {
    const product = registeredWorkspace();
    expect(
      await runCli(["start", "89", "--product", product.productRoot], {
        processRunner: successfulStartGit,
        makeRunLoop: fakeLoop,
        startEffects: async () => ({ cleanup: async () => undefined })
      })
    ).toBe(0);
    const paths = issueRuntimePaths(product.coordRoot, 89);
    installFormat4JournalFixture(paths.journal);
    const home = join(product.workspaceRoot, "analytics-home");
    const transcript = join(home, ".claude", "projects", "fixture", "session-claude.jsonl");
    mkdirSync(join(transcript, ".."), { recursive: true });
    copyFileSync(join(process.cwd(), "test", "support", "fixtures", "transcript-claude.jsonl"), transcript);
    const output: string[] = [];
    expect(
      await runCli(["analytics", "--issue", "89", "--product", product.productRoot], {
        home,
        io: { stdout: (message) => output.push(message) }
      })
    ).toBe(0);
    expect(output.join("")).toContain("Issue 89 analytics");
    expect(output.join("")).toContain("Token count");
    const io = { stdout: (message: string) => output.push(message), stderr: (message: string) => output.push(message) };
    const summary = ["analytics", "--issues", "89,90", "--product", product.productRoot];
    expect(await runCli(summary, { io })).toBe(0);
    expect(output.join("")).toContain("Issue 90 excluded (missing)");
    expect(await runCli(["analytics", "--issue", "90", "--product", product.productRoot], { io })).toBe(2);
    expect(output.join("")).toContain("No runtime state exists for issue 90 and this repository. Run coord 90.");
    writeFileSync(paths.start, JSON.stringify({ ...readStartState(paths), configPath: "/different/config.json" }));
    expect(await runCli(summary, { io })).toBe(2);
    expect(output.join("")).toContain("belongs to a different workspace");
    output.length = 0;
    writeFileSync(paths.start, '{"choice":"secret-vote","x":!}');
    expect(await runCli(["analytics", "--issue", "89", "--product", product.productRoot], { io })).toBe(2);
    expect(output.join("")).toBe("coord: Cannot read analytics for issue 89.\n");
  });

  it("returns doctor's class-specific exit code", async () => {
    const f = registeredWorkspace(), workspaceCommands = recordedCommands();
    const run = async (...argv: string[]) => {
      const output: string[] = [], errors: string[] = [];
      const code = await runCli(argv, { home: null, workspaceCommands, io: { cwd: f.productRoot,
        stdout: (message) => output.push(message), stderr: (message) => errors.push(message) } });
      return { code, output: output.join(""), errors: errors.join("") };
    };
    const doctorArgs = ["doctor", "--coord-runtime", f.coordRoot, "--product", f.productRoot];
    expect(await run(...doctorArgs)).toEqual({ code: 0, output: expect.stringContaining("no findings"), errors: "" });

    workspaceCommands.doctor.mockReturnValue({ ...healthy, exitCode: DOCTOR_CODES.launcher, findings: [
      { class: "launcher", code: DOCTOR_CODES.launcher, subject: "claude", message: "missing", remediation: "coord install" }] });
    const broken = { code: DOCTOR_CODES.launcher, output: "", errors: expect.stringContaining("launcher: claude") };
    expect(await run(...doctorArgs)).toEqual(broken);
    // An installed workspace is diagnosed even when only its viewer was asked about.
    for (const args of [doctorArgs, ["doctor"]]) {
      expect(await run(...args, "--owner-ui", "xterm")).toEqual(broken);
      expect(workspaceCommands.doctor.mock.lastCall?.[0]).toMatchObject({ ownerUi: "xterm", coordRoot: f.coordRoot });
    }
  });

  it("serves the hook bridge from the workspace config", async () => {
    const { productRoot: clone } = gitRepo();
    const { configPath } = configuredWorkspace({ config: { cloneRoot: join(clone, ".."), project: "myserver",
      declared: { checks: [{ name: "test", argv: ["true"] }], verify: { precommit: [{ name: "ok", argv: ["true"] }], prepush: [] },
        workflowCriticalPrefixes: ["cmd/"] },
      proposal: { workflowCriticalPrefixes: ["internal/"], workflowCriticalFiles: ["go.mod", "go.sum"] } } });
    addConfig(clone, { "consensus.agentId": "claude", "coord.workspaceConfig": configPath });

    const scope: string[] = [];
    expect(await runCli(["hook-scope", "--clone", clone], { io: { stdout: (message) => scope.push(message) } })).toBe(0);
    // Declared prefixes replace the proposal's; the files it did not declare
    // keep the proposal's, which is what the emitted config records.
    expect(scope.join("")).toBe("prefix\tcmd/\nfile\tgo.mod\nfile\tgo.sum\n");

    expect(await runCli(["hook-verify", "--clone", clone, "--phase", "precommit"], { io: { stdout: () => undefined } })).toBe(0);
  });

  it("never infers manual permission or interrupt callbacks into a live issue", async () => {
    for (const event of ["Interrupt", "PermissionRequest"]) {
      const output: string[] = [];
      expect(await runCli(["agent-event", "--vendor", "codex", "--event", event], { io: {
        env: { COORD_MANUAL: "1" }, stdin: () => '{"cwd":"/missing"}',
        stdout: s => output.push(s), stderr: s => output.push(s)
      } })).toBe(0);
      expect(output).toEqual(["{}\n"]);
    }
  });

  it("keeps the observational agent-event bridge fail-open", async () => {
    const output: string[] = [];
    const errors: string[] = [];
    expect(
      await runCli(["agent-event", "--vendor", "codex"], {
        io: {
          stdin: () => "not-json",
          stdout: (message) => output.push(message),
          stderr: (message) => errors.push(message)
        }
      })
    ).toBe(0);
    expect(output.join("")).toBe("{}\n");
    expect(errors.join("")).toContain("agent-event");
  });

  it("drops an oversized status-line payload before parsing and still answers the tee", async () => {
    const output: string[] = [];
    const errors: string[] = [];
    const payload = JSON.stringify({ session_id: "s", padding: "x".repeat(1024 * 1024) });
    expect(
      await runCli(["agent-event", "--vendor", "claude", "--event", "status-line"], {
        io: { stdin: () => payload, stdout: (message) => output.push(message), stderr: (message) => errors.push(message) }
      })
    ).toBe(0);
    expect(output.join("")).toBe("{}\n");
    expect(errors.join("")).toContain("exceeds the agent-event bound");
  });

  it("returns a non-continuing response even when an Antigravity Stop observation is rejected", async () => {
    const output: string[] = [];
    expect(
      await runCli(["agent-event", "--vendor", "antigravity", "--event", "Stop"], {
        io: {
          stdin: () => "not-json",
          stdout: (message) => output.push(message),
          stderr: () => undefined
        }
      })
    ).toBe(0);
    expect(JSON.parse(output.join(""))).toEqual({ decision: "allow" });
  });
});

it("activates adopted commands from code evidence, not an old manifest's pathname", () => {
  const fixture = makeLocalProduct("plain"); productFixtures.push(fixture);
  const root = fixture.productRoot;
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: {} }));
  fixtureGit(root, "add", "."); fixtureGit(root, "commit", "-qm", "manifest before tests");
  const baseline = fixtureGit(root, "rev-parse", "HEAD");
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { "test:native": "node native.js" } }));
  fixtureGit(root, "commit", "-qam", "new native entry point");
  const pin = fixtureGit(root, "rev-parse", "HEAD");
  const proposal = { implementationCommitSha: pin, commands: [{ name: "native", argv: ["npm", "run", "test:native"] }], entryPointPaths: ["package.json"], description: "Native suite" };
  const addition = recordCheckAddition(root, 1, proposal);
  const config = coordinatorConfigSchema.parse({ project: "test", origin: "/origin", agents: [{ id: "codex", root, launcher: "start-codex.sh" }], branch: "issue-{issue}/{agent}", checks: [], verify: { precommit: [], prepush: [] }, adoptedChecks: [addition] });
  expect(activateCheckAdditions(root, baseline, config)).toMatchObject({ checks: [], pending: [expect.stringContaining("does not yet prove")] });
  expect(activateCheckAdditions(root, pin, config).checks).toEqual(proposal.commands);
  const dependencyInstall = { argv: ["npm", "ci"], cwd: "." };
  const generated = { name: "install", argv: dependencyInstall.argv, installCwd: "." };
  const approved = { ...config, dependencyInstall };
  expect(activateCheckAdditions(root, baseline, approved).checks).toEqual([]);
  expect(activateCheckAdditions(root, pin, approved).checks).toEqual([generated, ...proposal.commands]);
  const coord = join(fixture.workspaceRoot, "coord-runtime"); mkdirSync(coord);
  const path = join(coord, "config.json");
  const adopted = { name: "install", argv: ["./setup"] };
  const install = recordCheckAddition(root, 1, { ...proposal, commands: [adopted] });
  const withAdopted = { ...approved, checks: [generated, ...proposal.commands], adoptedChecks: [install] };
  expect(activateCheckAdditions(root, baseline, withAdopted).checks).toEqual(withAdopted.checks);
  const activated = activateCheckAdditions(root, pin, withAdopted);
  expect(activated.checks).toEqual([...proposal.commands, adopted]);
  writeFileSync(path, JSON.stringify(withAdopted));
  persistCheckAdditions(path, activated.active);
  expect(readConfig(path).adoptedChecks).toEqual(activated.active);
  writeFileSync(path, JSON.stringify({ ...config, adoptedChecks: [] }));
  persistCheckAdditions(path, [addition]); persistCheckAdditions(path, [addition]);
  expect(readConfig(path).adoptedChecks).toHaveLength(1);
  const changed = { ...readConfig(path), pollIntervalMs: 4321 }; writeFileSync(path, JSON.stringify(changed));
  persistCheckAdditions(path, [addition]); expect(readConfig(path).pollIntervalMs).toBe(4321);
  fixtureGit(root, "checkout", "-qb", "squashed", baseline);
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { "test:native": "node native.js" } }));
  fixtureGit(root, "commit", "-qam", "squashed entrypoint");
  const squash = fixtureGit(root, "rev-parse", "HEAD");
  const witnessed = activateCheckAdditions(root, squash, config);
  expect(witnessed.checks).toEqual(proposal.commands);
  persistCheckAdditions(path, witnessed.active);
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { "test:native": "node native.js", build: "build" } }));
  fixtureGit(root, "commit", "-qam", "later manifest edit");
  expect(activateCheckAdditions(root, fixtureGit(root, "rev-parse", "HEAD"), readConfig(path)).checks).toEqual(proposal.commands);
  fixtureGit(root, "checkout", "-");
  fixtureGit(root, "rm", "package.json"); fixtureGit(root, "commit", "-qm", "remove entrypoint");
  expect(() => activateCheckAdditions(root, fixtureGit(root, "rev-parse", "HEAD"), config)).toThrow(/entry point was removed/);
});

it("freezes local hooks for a running issue when saved settings change", async () => {
  const f = setup();
  const configPath = join(f.runtime, "config.json"); mkdirSync(f.runtime);
  const config = JSON.parse(readFileSync(f.configPath, "utf8"));
  for (const agent of config.agents) agent.root = join(f.root, agent.root);
  const ownerAlias = join(f.root, "agent-alias");
  const registered = config.agents[0].root;
  symlinkSync(f.root, ownerAlias);
  config.agents[0].root = join(ownerAlias, "clone-codex");
  plainClone(registered, { "remote.origin.url": config.origin });
  config.postComplete = [{ name: "grade", argv: ["./grade"] }];
  writeFileSync(configPath, JSON.stringify(config));
  const diagnostics: string[] = [];
  expect(await runCli(["start", "1", "--profile", "solo", "--config", configPath, "--coord-runtime", f.runtime], {
    makeRunLoop: fakeLoop, processRunner: successfulStartGit, io: { cwd: registered, stdout: () => undefined, stderr: line => diagnostics.push(line) }
  })).toBe(2);
  expect(diagnostics.join("")).toContain("needs the owner checkout");
  expect(existsSync(issueRuntimePaths(f.runtime, 1).start)).toBe(false);
  config.agents[0].root = registered;
  config.postComplete = [{ name: "notify", argv: ["true"] }];
  config.verify = { precommit: [{ name: "old", argv: ["true"] }], prepush: [] };
  writeFileSync(configPath, JSON.stringify(config));
  expect(await runCli(["start", "1", "--profile", "solo", "--config", configPath, "--coord-runtime", f.runtime], {
    makeRunLoop: fakeLoop, processRunner: successfulStartGit, io: { stdout: () => undefined }
  })).toBe(0);
  const clone = join(f.root, "clone-codex");
  fixtureGit(clone, "init", "-q", "--initial-branch=issue-1/codex");
  addConfig(clone, { "consensus.agentId": "codex" });
  const frozen = readStartState(issueRuntimePaths(f.runtime, 1));
  expect(frozen.verify).toEqual(config.verify);
  expect(frozen.postComplete).toEqual(config.postComplete);
  expect(frozen.project).toBe(config.project);
  expect(frozen.productRoot).toBeUndefined();
  config.postComplete = [{ name: "later", argv: ["false"] }];
  config.verify = { precommit: [{ name: "new", argv: ["false"] }], prepush: [] };
  writeFileSync(configPath, JSON.stringify(config));
  expect(resolveHookBinding({ clone, configPath, phase: "precommit" })).toMatchObject({ bound: true, kind: "frozen", commands: frozen.verify });
  rmSync(join(clone, ".git"), { recursive: true, force: true });
  expect(await runCli(["start", "2", "--profile", "solo", "--config", configPath, "--coord-runtime", f.runtime], {
    makeRunLoop: fakeLoop, processRunner: successfulStartGit, io: { stdout: () => undefined }
  })).toBe(0);
  expect(readStartState(issueRuntimePaths(f.runtime, 2)).verify).toEqual(config.verify);
  expect(readStartState(issueRuntimePaths(f.runtime, 2)).postComplete).toEqual(config.postComplete);
  expect(readStartState(issueRuntimePaths(f.runtime, 1)).postComplete).toEqual(frozen.postComplete);
});

describe("Copilot CLI startup, copilot-launch, and coord next --protocol", () => {
  const installedCopilotFixture = () => {
    const product = makeLocalProduct("plain");
    productFixtures.push(product);
    fixtureGit(product.productRoot, "update-ref", "refs/remotes/origin/main", "HEAD");
    const coordRoot = join(product.workspaceRoot, "coord-runtime");
    const completesRoot = join(product.workspaceRoot, "completes");
    const home = join(product.workspaceRoot, "home");
    mkdirSync(join(home, ".copilot"), { recursive: true });
    const installed = install({
      home,
      installRoot: repoRoot,
      productRoot: product.productRoot,
      origin: "https://github.com/example/myserver.git",
      coordRoot,
      completesRoot,
      agents: ["copilot"],
      profile: "solo",
      declarePath: writeDeclaration(product.workspaceRoot, {
        checks: [{ name: "fast", argv: ["pnpm", "check:fast"] }, { name: "shell", argv: ["bash", "-c", "true"] }],
        verify: { precommit: [], prepush: [] }
      }, "copilot-cli"),
      writeProduct: false,
      vendor: false,
      bootstrap: false,
      dryRun: false,
      log: () => undefined
    });
    const clone = installed.clones[0]!;
    return { product, coordRoot, completesRoot, home, configPath: installed.configPath, clone };
  };

  it("requires a concrete non-auto Copilot model, records version without running update, freezes model, and validates copilot-launch + next --protocol", async () => {
    const f = installedCopilotFixture();
    const runnerCalls: string[][] = [];
    const copilotStartRunner = (versionExit: number, versionOut: string): ProcessRunner => async (argv) => {
      runnerCalls.push([...argv]);
      if (argv[0] === "bash" && argv[5] === "copilot") {
        expect(argv[7]).toBe("--version"); // Never runs `copilot update`.
        return { exitCode: versionExit, stdout: versionOut, stderr: versionExit === 0 ? "" : "version failed" };
      }
      return successfulStartGit(argv);
    };

    // 1. Missing model stops before creating issue runtime.
    const missingErr: string[] = [];
    expect(await runCli(["start", "1", "--profile", "solo", "--config", f.configPath, "--coord-runtime", f.coordRoot], {
      home: f.home,
      makeRunLoop: fakeLoop,
      processRunner: copilotStartRunner(0, "GitHub Copilot CLI 1.0.129.\n"),
      io: { stdout: () => undefined, stderr: (line) => missingErr.push(line), env: { ...process.env, HOME: f.home, COPILOT_MODEL: "" } }
    })).toBe(2);
    expect(missingErr.join("")).toContain("concrete model");
    expect(existsSync(issueRuntimePaths(f.coordRoot, 1).issueRoot)).toBe(false);

    // 2. "auto" model in $COPILOT_HOME/settings.json is rejected.
    writeFileSync(join(f.home, ".copilot/settings.json"), JSON.stringify({ model: "auto" }));
    const autoErr: string[] = [];
    expect(await runCli(["start", "1", "--profile", "solo", "--config", f.configPath, "--coord-runtime", f.coordRoot], {
      home: f.home,
      makeRunLoop: fakeLoop,
      processRunner: copilotStartRunner(0, "GitHub Copilot CLI 1.0.129.\n"),
      io: { stdout: () => undefined, stderr: (line) => autoErr.push(line), env: { ...process.env, HOME: f.home, COPILOT_MODEL: "" } }
    })).toBe(2);
    expect(autoErr.join("")).toContain("concrete model");

    // 3. Failing `copilot --version` fails fresh start explicitly.
    writeFileSync(join(f.home, ".copilot/settings.json"), JSON.stringify({ model: "gpt-5.4" }));
    const versionErr: string[] = [];
    expect(await runCli(["start", "1", "--profile", "solo", "--config", f.configPath, "--coord-runtime", f.coordRoot], {
      home: f.home,
      makeRunLoop: fakeLoop,
      processRunner: copilotStartRunner(1, ""),
      io: { stdout: () => undefined, stderr: (line) => versionErr.push(line), env: { ...process.env, HOME: f.home, COPILOT_MODEL: "" } }
    })).toBe(2);
    expect(versionErr.join("")).toContain("version check failed");

    // 4. Valid concrete model from $COPILOT_HOME/settings.json freezes into start.json and records version without update.
    const config = readConfig(f.configPath);
    config.agents[0]!.effort = "high";
    writeFileSync(f.configPath, JSON.stringify(config));
    runnerCalls.length = 0;
    expect(await runCli(["start", "1", "--profile", "solo", "--config", f.configPath, "--coord-runtime", f.coordRoot], {
      home: f.home,
      makeRunLoop: fakeLoop,
      processRunner: copilotStartRunner(0, "GitHub Copilot CLI 1.0.129.\n"),
      io: { stdout: () => undefined, stderr: () => undefined, env: { ...process.env, HOME: f.home, COPILOT_MODEL: "" } }
    })).toBe(0);
    const paths = issueRuntimePaths(f.coordRoot, 1, f.completesRoot);
    const frozen = readStartState(paths);
    expect(frozen.agents[0]).toMatchObject({ model: "gpt-5.4", effort: "high" });
    expect(frozen.agentVersions?.copilot).toBe("GitHub Copilot CLI 1.0.129.");
    expect(runnerCalls.some((argv) => argv[5] === "copilot" && argv[7] === "update")).toBe(false);

    // 5. Changing $COPILOT_HOME/settings.json later does not change frozen model returned by copilot-launch.
    const copilotTempBase = join(f.product.workspaceRoot, "copilot-tmp-base");
    mkdirSync(copilotTempBase, { recursive: true });
    writeFileSync(join(f.home, ".copilot/settings.json"), JSON.stringify({ model: "other-model" }));
    config.agents[0]!.effort = "low";
    writeFileSync(f.configPath, JSON.stringify(config));
    const launchOut: string[] = [];
    expect(await runCli(["copilot-launch", "--clone", f.clone], {
      copilotTempBase,
      io: { stdout: (line) => launchOut.push(line), stderr: () => undefined, env: { ...process.env, COORD_ISSUE: "1", COORD_MANUAL: "" } }
    })).toBe(0);
    const lines = launchOut.join("").trim().split("\n");
    expect(lines).toContain("model=gpt-5.4");
    expect(lines).toContain("effort=high");
    expect(lines).toContain("allow_shell=pnpm");
    expect(lines).not.toContain("allow_shell=bash");
    expect(lines.some((line) => line.startsWith("launcher=") && line.endsWith("start-copilot.sh"))).toBe(true);
    const tmpLine = lines.find((line) => line.startsWith("tmp="));
    expect(tmpLine).toBeDefined();
    const preparedTmp = tmpLine!.slice("tmp=".length);
    expect(existsSync(preparedTmp)).toBe(true);
    expect(statSync(preparedTmp).isDirectory()).toBe(true);
    expect(statSync(preparedTmp).mode & 0o777).toBe(0o700);
    expect(isPathInside(realpathSync(f.clone), preparedTmp)).toBe(false);
    expect(isPathInside(realpathSync(copilotTempBase), preparedTmp)).toBe(true);

    // Manual mode copilot-launch prints manual when hook-clean.
    const manualOut: string[] = [];
    expect(await runCli(["copilot-launch", "--clone", f.clone], {
      io: { stdout: (line) => manualOut.push(line), stderr: () => undefined, env: { ...process.env, COORD_ISSUE: "", COORD_MANUAL: "1" } }
    })).toBe(0);
    expect(manualOut.join("").trim()).toBe("manual\neffort=low");

    // 6. copilot-launch refuses in BOTH issue mode AND manual mode when hook conflict exists.
    mkdirSync(join(f.clone, ".claude"), { recursive: true });
    writeFileSync(join(f.clone, ".claude/settings.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "true" }] }] } }));
    const conflictErr: string[] = [];
    expect(await runCli(["copilot-launch", "--clone", f.clone], {
      io: { stdout: () => undefined, stderr: (line) => conflictErr.push(line), env: { ...process.env, COORD_ISSUE: "1", COORD_MANUAL: "" } }
    })).toBe(2);
    expect(conflictErr.join("")).toContain("conflicting");
    const manualConflictErr: string[] = [];
    expect(await runCli(["copilot-launch", "--clone", f.clone], {
      io: { stdout: () => undefined, stderr: (line) => manualConflictErr.push(line), env: { ...process.env, COORD_ISSUE: "", COORD_MANUAL: "1" } }
    })).toBe(2);
    expect(manualConflictErr.join("")).toContain("conflicting");
    const manualCmdErr: string[] = [];
    expect(await runCli(["manual", "--config", f.configPath, "--coord-runtime", f.coordRoot], {
      manualUi: async () => { throw new Error("should not open manual panes on conflict"); },
      io: { stdout: () => undefined, stderr: (line) => manualCmdErr.push(line), env: { ...process.env } }
    })).toBe(2);
    expect(manualCmdErr.join("")).toContain("conflicting");
    rmSync(join(f.clone, ".claude/settings.json"));

    // 6b. Explicit --coord-runtime <separate-root> is carried through copilot-launch via COORD_COPILOT_* env vars.
    const separateRuntime = join(f.product.workspaceRoot, "separate-runtime");
    mkdirSync(separateRuntime, { recursive: true });
    writeFileSync(join(f.home, ".copilot/settings.json"), JSON.stringify({ model: "gpt-5.4" }));
    expect(await runCli(["start", "2", "--profile", "solo", "--config", f.configPath, "--coord-runtime", separateRuntime], {
      home: f.home,
      makeRunLoop: fakeLoop,
      processRunner: copilotStartRunner(0, "GitHub Copilot CLI 1.0.129.\n"),
      io: { stdout: () => undefined, stderr: () => undefined, env: { ...process.env, HOME: f.home, COPILOT_MODEL: "" } }
    })).toBe(0);
    const sepPaths = issueRuntimePaths(separateRuntime, 2, f.completesRoot);
    const sepAgentRuntime = agentRuntimePaths(sepPaths, "copilot");
    const sepOut: string[] = [];
    expect(await runCli(["copilot-launch", "--clone", f.clone], {
      copilotTempBase,
      io: {
        stdout: (line) => sepOut.push(line),
        stderr: () => undefined,
        env: {
          ...process.env,
          COORD_ISSUE: "2",
          COORD_MANUAL: "",
          COORD_COPILOT_RUNTIME: sepPaths.coordRoot,
          COORD_COPILOT_COMPLETE: sepAgentRuntime.completeDir,
          COORD_COPILOT_RESPONSES: sepAgentRuntime.responsesDir
        }
      }
    })).toBe(0);
    expect(sepOut.join("")).toContain(`coord_root=${realpathSync(sepPaths.coordRoot)}`);
    // Partial or mismatched COORD_COPILOT_* locations fail closed.
    expect(await runCli(["copilot-launch", "--clone", f.clone], {
      copilotTempBase,
      io: {
        stdout: () => undefined,
        stderr: () => undefined,
        env: { ...process.env, COORD_ISSUE: "2", COORD_MANUAL: "", COORD_COPILOT_RUNTIME: sepPaths.coordRoot }
      }
    })).toBe(2);

    // 7. coord next --issue 1 emits only action.md; --protocol emits protocol.md without changing default output.
    const runtime = agentRuntimePaths(paths, "copilot");
    const actionBody = `---\nactionId: 11111111-2222-4333-8444-555555555555\nagent: copilot\nsubmissionMode: git\nrequiredPath: .plans/issue-1/plan.md\n---\nACTION BODY\n`;
    writeFileSync(runtime.action, actionBody);
    writeFileSync(runtime.protocol, "PROTOCOL BODY\n");
    const nextDefault: string[] = [];
    expect(await runCli(["next", "--issue", "1", "--coord-runtime", f.coordRoot, "--agent", "copilot"], {
      io: { stdout: (line) => nextDefault.push(line), stderr: () => undefined }
    })).toBe(0);
    expect(nextDefault.join("")).toBe(actionBody);
    expect(nextDefault.join("")).not.toContain("PROTOCOL BODY");

    const nextProto: string[] = [];
    expect(await runCli(["next", "--issue", "1", "--coord-runtime", f.coordRoot, "--agent", "copilot", "--protocol"], {
      io: { stdout: (line) => nextProto.push(line), stderr: () => undefined }
    })).toBe(0);
    expect(nextProto.join("")).toBe("PROTOCOL BODY\n");
    expect(readFileSync(join(repoRoot, "templates/product/AGENTS.protocol.md"), "utf8")).toContain("coord next --issue <n> --protocol");

    // Unknown agent rejected on --protocol as well.
    expect(await runCli(["next", "--issue", "1", "--coord-runtime", f.coordRoot, "--agent", "unknown-agent", "--protocol"], {
      io: { stdout: () => undefined, stderr: () => undefined }
    })).toBe(2);
  });

  const writeCopilotAccessStub = (stubPath: string): void => {
    writeFileSync(
      stubPath,
      `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("GitHub Copilot CLI 1.0.129.\\n");
  process.exit(0);
}
if (process.env.STUB_ENV_OUT) {
  fs.writeFileSync(process.env.STUB_ENV_OUT, JSON.stringify({
    GH_TOKEN: process.env.GH_TOKEN ?? null,
    GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? null,
    GH_ENTERPRISE_TOKEN: process.env.GH_ENTERPRISE_TOKEN ?? null,
    GITHUB_ENTERPRISE_TOKEN: process.env.GITHUB_ENTERPRISE_TOKEN ?? null,
    COPILOT_GITHUB_TOKEN: process.env.COPILOT_GITHUB_TOKEN ?? null,
    HOME: process.env.HOME ?? null,
    COPILOT_HOME: process.env.COPILOT_HOME ?? null,
    GH_CONFIG_DIR: process.env.GH_CONFIG_DIR ?? null
  }));
}
const mode = process.env.STUB_MODE || "ok";
if (mode === "hang") {
  process.stdin.resume();
  return;
}
const frame = (obj) => {
  const body = Buffer.from(JSON.stringify(obj), "utf8");
  return Buffer.concat([Buffer.from("Content-Length: " + body.length + "\\r\\n\\r\\n", "ascii"), body]);
};
let buf = Buffer.alloc(0);
const seen = [];
const respond = () => {
  if (mode === "malformed-secret") {
    const raw = Buffer.from('{"secret":"TOP_SECRET_DO_NOT_ECHO_999" broken', "utf8");
    process.stdout.write(Buffer.concat([Buffer.from("Content-Length: " + raw.length + "\\r\\n\\r\\n", "ascii"), raw]));
    return;
  }
  if (mode === "signed-out") {
    process.stdout.write(frame({ jsonrpc: "2.0", id: 1, result: { isAuthenticated: false } }));
    process.stdout.write(frame({ jsonrpc: "2.0", id: 2, error: { code: -32603, message: "Not authenticated" } }));
    return;
  }
  if (mode === "gh-cli") {
    process.stdout.write(frame({ jsonrpc: "2.0", id: 1, result: { isAuthenticated: true, authType: "gh-cli", login: "octocat" } }));
    process.stdout.write(frame({ jsonrpc: "2.0", id: 2, result: { models: [{ id: "mai-code-2", policy: { state: "enabled" } }] } }));
    return;
  }
  const f2 = frame({
    jsonrpc: "2.0",
    id: 2,
    result: {
      models: [
        { id: "mai-code-2", policy: { state: "enabled" } },
        { id: "gpt-5.4", policy: { state: "enabled" } },
        { id: "beta-model", policy: { state: "unconfigured" } },
        { id: "disabled-model", policy: { state: "disabled" } }
      ]
    }
  });
  const f1 = frame({ jsonrpc: "2.0", id: 1, result: { isAuthenticated: true, authType: "oauth", login: "octocat-josé" } });
  if (mode === "split-out-of-order") {
    const combined = Buffer.concat([f2, f1]);
    const cuts = [7, 25, f2.length - 5, f2.length + 12, combined.length];
    let pos = 0;
    const next = () => {
      if (cuts.length === 0) return;
      const end = cuts.shift();
      process.stdout.write(combined.subarray(pos, end));
      pos = end;
      if (cuts.length > 0) setTimeout(next, 5);
    };
    next();
    return;
  }
  process.stdout.write(f1);
  process.stdout.write(f2);
};
process.stdin.on("data", (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (true) {
    const idx = buf.indexOf("\\r\\n\\r\\n");
    if (idx < 0) break;
    const m = /content-length:\\s*(\\d+)/i.exec(buf.subarray(0, idx).toString("ascii"));
    if (!m) process.exit(1);
    const len = Number(m[1]);
    if (buf.length < idx + 4 + len) break;
    seen.push(JSON.parse(buf.subarray(idx + 4, idx + 4 + len).toString("utf8")));
    buf = buf.subarray(idx + 4 + len);
    if (seen.length === 2) respond();
  }
});
`,
      { mode: 0o755 }
    );
  };

  it("readCopilotAccess handles split/out-of-order frames, signed-out/gh-cli/policy/malformed/timeout, token stripping, and home=null isolation", async () => {
    const dir = mkdtempSync(join(tmpdir(), "coord-copilot-access-test-"));
    roots.push(dir);
    const stubBin = join(dir, "bin");
    const home = join(dir, "home");
    const inheritedCopilotHome = join(dir, "inherited-copilot-home");
    mkdirSync(stubBin, { recursive: true });
    mkdirSync(home, { recursive: true });
    mkdirSync(inheritedCopilotHome, { recursive: true });
    const sentinel = join(inheritedCopilotHome, "sentinel.txt");
    writeFileSync(sentinel, "unchanged-sentinel\n");
    writeCopilotAccessStub(join(stubBin, "copilot"));

    const envOut = join(dir, "stub-env.json");
    const baseEnv: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${stubBin}:${process.env.PATH ?? ""}`,
      HOME: home,
      STUB_ENV_OUT: envOut,
      GH_TOKEN: "repo-gh-token",
      GITHUB_TOKEN: "repo-github-token",
      GH_ENTERPRISE_TOKEN: "repo-ghe-token",
      GITHUB_ENTERPRISE_TOKEN: "repo-githube-token"
    };

    // 1. Split & out-of-order frames, policy state passthrough, repo tokens stripped.
    const splitResult = await readCopilotAccess({
      home,
      installRoot: repoRoot,
      env: { ...baseEnv, STUB_MODE: "split-out-of-order" }
    });
    expect(splitResult).toEqual({
      status: "ok",
      isAuthenticated: true,
      authType: "oauth",
      login: "octocat-josé",
      models: [
        { id: "mai-code-2", policyState: "enabled" },
        { id: "gpt-5.4", policyState: "enabled" },
        { id: "beta-model", policyState: "unconfigured" },
        { id: "disabled-model", policyState: "disabled" }
      ],
      modelsError: null
    });
    const recordedEnv = JSON.parse(readFileSync(envOut, "utf8")) as Record<string, string | null>;
    expect(recordedEnv.GH_TOKEN).toBeNull();
    expect(recordedEnv.GITHUB_TOKEN).toBeNull();
    expect(recordedEnv.GH_ENTERPRISE_TOKEN).toBeNull();
    expect(recordedEnv.GITHUB_ENTERPRISE_TOKEN).toBeNull();

    // 2. Signed-out error and gh-cli fallback.
    const signedOut = await readCopilotAccess({ home, installRoot: repoRoot, env: { ...baseEnv, STUB_MODE: "signed-out" } });
    expect(signedOut).toMatchObject({ status: "ok", isAuthenticated: false, models: [], modelsError: "JSON-RPC error -32603" });

    const ghCli = await readCopilotAccess({ home, installRoot: repoRoot, env: { ...baseEnv, STUB_MODE: "gh-cli" } });
    expect(ghCli).toMatchObject({ status: "ok", isAuthenticated: false, authType: "gh-cli" });

    // 3. Secret inside a malformed reply is kept out of the error message.
    const malformed = await readCopilotAccess({ home, installRoot: repoRoot, env: { ...baseEnv, STUB_MODE: "malformed-secret" } });
    expect(malformed.status).toBe("unavailable");
    if (malformed.status === "unavailable") expect(malformed.reason).not.toContain("TOP_SECRET_DO_NOT_ECHO_999");

    // 4. Hang stopped promptly by a short timeout.
    const hung = await readCopilotAccess({ home, installRoot: repoRoot, timeoutMs: 300, env: { ...baseEnv, STUB_MODE: "hang" } });
    expect(hung.status).toBe("unavailable");

    // 5. home=null with inherited COPILOT_HOME holding a sentinel:
    //    (a) without COPILOT_GITHUB_TOKEN, stub never starts and sign-in is unchecked.
    rmSync(envOut, { force: true });
    const noHomeNoTokEnv: NodeJS.ProcessEnv = { ...baseEnv, COPILOT_HOME: inheritedCopilotHome, STUB_MODE: "ok" };
    delete noHomeNoTokEnv.COPILOT_GITHUB_TOKEN;
    const noHomeNoTok = await readCopilotAccess({ home: null, installRoot: repoRoot, env: noHomeNoTokEnv });
    expect(noHomeNoTok).toMatchObject({ status: "unavailable", noHomeToken: true });
    expect(existsSync(envOut)).toBe(false);

    //    (b) with COPILOT_GITHUB_TOKEN, child sees one private dir as HOME and COPILOT_HOME; inherited dir untouched; private dir deleted afterwards.
    const noHomeWithTok = await readCopilotAccess({
      home: null,
      installRoot: repoRoot,
      env: { ...noHomeNoTokEnv, COPILOT_GITHUB_TOKEN: "tok-explicit" }
    });
    expect(noHomeWithTok).toMatchObject({ status: "ok", isAuthenticated: true });
    const isolatedEnv = JSON.parse(readFileSync(envOut, "utf8")) as Record<string, string | null>;
    expect(isolatedEnv.HOME).toBeTruthy();
    expect(isolatedEnv.COPILOT_HOME).toBe(isolatedEnv.HOME);
    expect(isolatedEnv.COPILOT_HOME).not.toBe(inheritedCopilotHome);
    expect(existsSync(isolatedEnv.HOME!)).toBe(false);
    expect(readFileSync(sentinel, "utf8")).toBe("unchanged-sentinel\n");
  });

  it("verifies real Copilot onboarding end-to-end with redirected GitHub origin, custom-provider block, mai-code-2 default freeze, and env forwarding", async () => {
    const product = makeLocalProduct("plain");
    productFixtures.push(product);
    const bareOrigin = join(product.workspaceRoot, "origin.git");
    const githubOrigin = "https://github.com/example/copilot-onboard.git";
    fixtureGit(product.workspaceRoot, "init", "--bare", "-q", bareOrigin);
    fixtureGit(product.productRoot, "remote", "add", "origin", bareOrigin);
    fixtureGit(product.productRoot, "push", "-q", "-u", "origin", "main");
    fixtureGit(product.productRoot, "remote", "set-url", "origin", githubOrigin);
    fixtureGit(product.productRoot, "update-ref", "refs/remotes/origin/main", "HEAD");

    const home = join(product.workspaceRoot, "home");
    const customCopilotHome = join(product.workspaceRoot, "custom-copilot-home");
    const stubBin = join(product.workspaceRoot, "stub-bin");
    const copilotTempBase = join(product.workspaceRoot, "copilot-tmp-base");
    mkdirSync(home, { recursive: true });
    mkdirSync(customCopilotHome, { recursive: true });
    mkdirSync(stubBin, { recursive: true });
    mkdirSync(copilotTempBase, { recursive: true });
    writeFileSync(join(home, ".gitconfig"), `[url ${JSON.stringify(bareOrigin)}]\n\tinsteadOf = ${githubOrigin}\n`);
    const settingsPath = join(customCopilotHome, "settings.json");
    const initialSettings = `${JSON.stringify({ theme: "dark" }, null, 2)}\n`;
    writeFileSync(settingsPath, initialSettings);
    writeCopilotAccessStub(join(stubBin, "copilot"));

    const coordRoot = join(product.workspaceRoot, "coord-runtime");
    const declarePath = writeDeclaration(product.workspaceRoot, { checks: [], verify: { precommit: [], prepush: [] } }, "copilot-env");
    const unusedPort = await new Promise<number>((resolvePort, rejectPort) => {
      const server = createServer();
      server.once("error", rejectPort);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;
        server.close(() => resolvePort(port));
      });
    });

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: home,
      COPILOT_HOME: customCopilotHome,
      COPILOT_GITHUB_TOKEN: "tok-copilot-env",
      PATH: `${stubBin}:${process.env.PATH ?? ""}`
    };
    delete env.COPILOT_MODEL;
    delete env.COPILOT_PROVIDER_BASE_URL;

    vi.stubEnv("HOME", home);
    try {
      // 1. Direct `onboard()` call without copilotFindings fails closed: blocking finding, no "Onboarded", no registration, no saved model.
      const directLogs: string[] = [];
      const direct = realOnboard({
        installRoot: repoRoot,
        productRoot: product.productRoot,
        coordRoot,
        agents: ["copilot"],
        profile: "solo",
        baseBranch: "main",
        declarePath,
        terminalProfiles: false,
        terminalProfileHost: null,
        home,
        env,
        copilotTempBase,
        log: (line) => directLogs.push(line)
      });
      expect(direct.doctor.exitCode).toBe(DOCTOR_CODES.toolchain);
      expect(direct.doctor.findings).toContainEqual(expect.objectContaining({
        code: DOCTOR_CODES.toolchain,
        subject: "copilot",
        message: expect.stringContaining("not checked")
      }));
      expect(directLogs.join("")).not.toContain("Onboarded ");
      expect(localConfigGet(product.productRoot, OWNER_WORKSPACE_CONFIG_KEY)).toBeNull();
      expect(readConfig(direct.install.configPath).agents[0]!.model).toBeUndefined();

      // 2. Real `coord onboard` with unreachable loopback COPILOT_PROVIDER_BASE_URL fails with ONLY the custom-provider finding.
      const provOut: string[] = [];
      const provErr: string[] = [];
      const provCode = await runCli(
        ["onboard", product.productRoot, "--coord-runtime", coordRoot, "--agents", "copilot", "--profile", "solo", "--base-branch", "main", "--declare", declarePath, "--no-terminal-profiles"],
        {
          home,
          copilotTempBase,
          terminalProfileHost: null,
          io: {
            env: { ...env, COPILOT_PROVIDER_BASE_URL: `http://127.0.0.1:${unusedPort}/v1` },
            stdout: (line) => provOut.push(line),
            stderr: (line) => provErr.push(line)
          }
        }
      );
      expect(provCode).toBe(DOCTOR_CODES.toolchain);
      const provCombined = provOut.join("") + provErr.join("");
      expect(provCombined).toContain("1 finding(s)");
      expect(provCombined).toContain("COPILOT_PROVIDER_BASE_URL");
      expect(provCombined).toContain("Unset COPILOT_PROVIDER_BASE_URL");
      expect(provCombined).not.toContain("Onboarded ");
      expect(localConfigGet(product.productRoot, OWNER_WORKSPACE_CONFIG_KEY)).toBeNull();
      expect(readConfig(direct.install.configPath).agents[0]!.model).toBeUndefined();

      // 3. Unset provider and run `coord onboard` again -> exit 0, saves mai-code-2, leaves settings.json untouched, freezes mai-code-2 on start.
      const okOut: string[] = [];
      const okErr: string[] = [];
      const okCode = await runCli(
        ["onboard", product.productRoot, "--coord-runtime", coordRoot, "--agents", "copilot", "--profile", "solo", "--base-branch", "main", "--declare", declarePath, "--no-terminal-profiles"],
        {
          home,
          copilotTempBase,
          terminalProfileHost: null,
          io: { env, stdout: (line) => okOut.push(line), stderr: (line) => okErr.push(line) }
        }
      );
      const okCombined = okOut.join("") + okErr.join("");
      expect(okCode, okCombined).toBe(0);
      expect(okCombined).toContain("Onboarded ");
      expect(okCombined).toContain("Copilot model: mai-code-2 (coord default, saved in ");
      expect(localConfigGet(product.productRoot, OWNER_WORKSPACE_CONFIG_KEY)).toBe(direct.install.configPath);
      expect(readConfig(direct.install.configPath).agents[0]!.model).toBe("mai-code-2");
      expect(readFileSync(settingsPath, "utf8")).toBe(initialSettings);

      const startRunner: ProcessRunner = async (argv) => {
        if (argv[0] === "bash" && argv[5] === "copilot") {
          return { exitCode: 0, stdout: "GitHub Copilot CLI 1.0.129.\n", stderr: "" };
        }
        return successfulStartGit(argv);
      };
      expect(await runCli(["start", "1", "--profile", "solo", "--config", direct.install.configPath, "--coord-runtime", coordRoot], {
        home,
        makeRunLoop: fakeLoop,
        processRunner: startRunner,
        io: { env, stdout: () => undefined, stderr: () => undefined }
      })).toBe(0);
      expect(readStartState(issueRuntimePaths(coordRoot, 1)).agents[0]!.model).toBe("mai-code-2");

      // 4. Re-onboard with a different saved model and verify it is preserved.
      const editedConfig = readConfig(direct.install.configPath);
      editedConfig.agents[0]!.model = "gpt-5.4";
      writeFileSync(direct.install.configPath, JSON.stringify(editedConfig, null, 2));
      const keepOut: string[] = [];
      const keepCode = await runCli(
        ["onboard", product.productRoot, "--coord-runtime", coordRoot, "--agents", "copilot", "--profile", "solo", "--base-branch", "main", "--declare", declarePath, "--no-terminal-profiles"],
        {
          home,
          copilotTempBase,
          terminalProfileHost: null,
          io: { env, stdout: (line) => keepOut.push(line), stderr: () => undefined }
        }
      );
      expect(keepCode).toBe(0);
      expect(readConfig(direct.install.configPath).agents[0]!.model).toBe("gpt-5.4");
      expect(keepOut.join("")).toContain(`Copilot model: gpt-5.4 (${direct.install.configPath})`);

      // Trust sync + uninstall + install still forward io.env cleanly.
      const trustConfigPath = join(customCopilotHome, "config.json");
      expect(existsSync(trustConfigPath)).toBe(true);
      const trusted = (JSON.parse(readFileSync(trustConfigPath, "utf8")) as { trustedFolders: string[] }).trustedFolders;
      expect(trusted).toHaveLength(1);
      expect(trusted[0]).toContain("copilot");

      const uninstallCode = await runCli(
        ["uninstall", "--product", product.productRoot, "--coord-runtime", coordRoot],
        {
          home,
          copilotTempBase,
          io: { env, stdout: () => undefined, stderr: () => undefined }
        }
      );
      expect(uninstallCode).toBe(0);
      expect((JSON.parse(readFileSync(trustConfigPath, "utf8")) as { trustedFolders: string[] }).trustedFolders).toEqual([]);

      const installCode = await runCli(
        ["install", "--product", product.productRoot, "--coord-runtime", coordRoot, "--agents", "copilot", "--profile", "solo", "--base-branch", "main", "--declare", declarePath, "--no-terminal-profiles"],
        {
          home,
          copilotTempBase,
          terminalProfileHost: null,
          io: { env, stdout: () => undefined, stderr: () => undefined }
        }
      );
      expect(installCode).toBe(0);
      expect((JSON.parse(readFileSync(trustConfigPath, "utf8")) as { trustedFolders: string[] }).trustedFolders).toHaveLength(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
