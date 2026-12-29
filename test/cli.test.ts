import { resolveHookBinding } from "../src/hookPolicy.js";
import { activateCheckAdditions, recordCheckAddition, persistCheckAdditions } from "../src/checkAmendments.js";
import { coordinatorConfigSchema } from "../src/state.js";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";

import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { writeAction } from "../src/action.js";
import { automationDigestMaterial, runCli, type CliRunLoop } from "../src/cli.js";
import { agentRuntimePaths, coordinatorClaimsDir, issueRuntimePaths } from "../src/paths.js";
import { acquireCoordinatorClaim, inspectIssueClaims, type ClaimDeps } from "../src/coordinatorRunner.js";
import { buildOrder, computeImplementationSelectionDerived, computePlanSelectionDerived, runArgv, type ProcessRunner } from "../src/runLoop.js";
import type { TerminalInput, TerminalOutput } from "../src/interactive.js";
import {
  atomicWriteJson,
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
import type { TerminalAdapter, TerminalBackend } from "../src/terminal.js";
import { DOCTOR_CODES } from "../src/doctor.js";
import { OWNER_WORKSPACE_CONFIG_KEY } from "../src/workspace.js";
import { assertGrokLaunchReady, checkGrokHost } from "../src/grokSandbox.js";
import { observeAgentLifecycle, readAgentLifecycle } from "../src/agentLifecycle.js";
import { syncAgentLifecycleHooks } from "../src/agentHookSync.js";
import { effectOptions, writeAgentLauncher, writeGitWrapper } from "../src/setupWorkspace.js";
import { ingestContainmentProbe } from "../src/shellGuard.js";
import { renderGitHubIssueSnapshot } from "../src/githubIssue.js";
import { ensureBuilt, git as fixtureGit, makeProduct, makeLocalProduct, seedTrackingRef, repoRoot, writeDeclaration, type LocalProduct } from "./support/workspaceFixture.js";
import { createHash } from "node:crypto";
import type { AcceptedResponse, BallotBatch } from "../src/state.js";

const roots: string[] = [];
const productFixtures: LocalProduct[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  for (const fixture of productFixtures.splice(0)) fixture.cleanup();
});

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
const resolvableStartGit = async (argv: readonly string[], cwd: string) => {
  // Only Git may reach the real executable fallback; never update host vendors.
  if (argv[0] !== "git") return successfulStartGit(argv);
  if (argv.includes("ls-remote")) {
    return { exitCode: 0, stdout: `${baselineSha}\trefs/heads/main\n`, stderr: "" };
  }
  const [command, ...args] = argv;
  if (command === undefined) return { exitCode: 1, stdout: "", stderr: "empty command" };
  return { exitCode: 0, stdout: execFileSync(command, args, { cwd, encoding: "utf8" }), stderr: "" };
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
    if (scenario === "current" || scenario === "found as agent" || scenario === "stale launcher") {
      fixtureGit(clone, "init", "-q", "-b", "issue-1/cursor");
      fixtureGit(clone, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-q", "--allow-empty", "-m", "base");
    }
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
    writeFileSync(join(clone, `start-${id}.sh`), "#!/bin/sh\n", { mode: 0o700 });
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
    fixtureGit(clone, "init", "-q", "-b", `issue-1/${id}`);
    fixtureGit(clone, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-q", "--allow-empty", "-m", "base");
    fixtureGit(clone, "config", "coord.cliEntry", join(repoRoot, "dist/main.js"));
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
    fixtureGit(clone, "init", "-q", "-b", "issue-1/claude");
    fixtureGit(clone, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-q", "--allow-empty", "-m", "base");
    fixtureGit(clone, "config", "coord.cliEntry", join(repoRoot, "dist/main.js"));
    writeAgentLauncher({ installRoot: repoRoot, clone, agent: "claude", label: "claude", baseBranch: "main", options: effectOptions(() => undefined, false) });
    const config = JSON.parse(readFileSync(f.configPath, "utf8"));
    config.agents = [{ id: "claude", root: clone, launcher: "start-claude.sh" }];
    writeFileSync(f.configPath, JSON.stringify(config));
    const env = { ...process.env, HOME: home, NVM_DIR: nvm, PINNED_BIN: pinnedBin, COORD_NODE: join(coordBin, "node"),
      PATH: "/usr/bin:/bin", VENDOR_LOG: log, COORD_ISSUE: "" };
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
          await send("q");
          expect(signal?.aborted).toBe(true);
        } })
    });
    expect(code).toBe(0);
    expect(errors).toEqual([]);
    expect(runs).toBe(1); expect(ticks).toBe(0);
    expect(printed).toContain("Active step: checking agent readiness (R1.join)");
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

  it("records actual-tool probe observations separately from emitted denials and detects changed policy", async () => {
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
    fixtureGit(clone, "init", "-q");
    fixtureGit(clone, "config", "consensus.agentId", "codex");
    fixtureGit(clone, "config", "coord.workspaceConfig", configPath);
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
    fixtureGit(clone, "add", "-f", ".codex/hooks.json");
    expect(await runCli(["containment-probe", "--resolved-git", "/usr/bin/git", "--tool-result", "executed",
      "--vendor-version", "test-version", "--issue", "1"], { io })).toBe(0);
    expect(JSON.parse(output.join(""))).toMatchObject({ hook: "unverified", shim: "bypassed", pending: false });
    expect(existsSync(join(clone, ".coord/containment-observation.json"))).toBe(false);
    output.length = 0;
    fixtureGit(clone, "rm", "--cached", ".codex/hooks.json");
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
  /** A real clone already on its issue branch, wired to `account` as coord install would wire it. */
  const wireClone = (clone: string, branch: string, account = "acct"): void => {
    execFileSync("git", ["init", "-q", "-b", branch, clone]);
    execFileSync("git", ["-C", clone, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "base"]);
    execFileSync("git", ["-C", clone, "config", "--local", "coord.githubAccount", account]);
    execFileSync("git", ["-C", clone, "config", "--local", "--add", helperKey, ""]);
    execFileSync("git", ["-C", clone, "config", "--local", "--add", helperKey, `!/usr/bin/env node '/coord/dist/main.js' auth git-credential --account ${account}`]);
  };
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
    wireClone(join(fixture.root, "clone-codex"), "issue-1/codex");
    const calls: Call[] = [], errors: string[] = [], effects: string[] = [];
    expect(await start(fixture, accountRunner(calls, null), errors, effects)).toBe(2);
    expect(errors.join("")).toContain("GitHub authentication for acct is unavailable.\nRun: coord auth login");
    expect(calls.some((call) => call.argv[1] === "issue" || call.argv.includes("ls-remote"))).toBe(false);
    expect(effects).toEqual([]);
    expect(existsSync(join(fixture.runtime, "issue-1"))).toBe(false);
  });

  it("binds start's gh and git calls to the account, freezes it, and re-validates it on resume", async () => {
    const fixture = setup();
    selectAccount(fixture.configPath);
    wireClone(join(fixture.root, "clone-codex"), "issue-1/codex");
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
    for (const agent of ["codex", "claude", "cursor"]) wireClone(join(fixture.root, `clone-${agent}`), `issue-1/${agent}`);
    expect(await runCli(["start", "1", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
      io: { stdout: () => undefined }, processRunner: accountRunner([]),
      startEffects: async () => ({ cleanup: async () => undefined }), makeRunLoop: fakeLoop
    })).toBe(0);
    const paths = issueRuntimePaths(fixture.runtime, 1);
    const run = () => runCli(["run", "--issue", "1", "--coord-runtime", fixture.runtime], {
      io: { stdout: () => undefined, stderr: () => undefined }, processRunner: accountRunner([]), makeRunLoop: fakeLoop
    });
    execFileSync("git", ["-C", join(fixture.root, "clone-cursor"), "config", "--local", "--unset", "coord.githubAccount"]);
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
    for (const agent of ["codex", "claude", "cursor"]) wireClone(join(fixture.root, `clone-${agent}`), "main");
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
  it("uses one backend for conflicts, manual launch, issue recovery and scoped detach", async () => {
    const { fixture, paths, args } = await pausedSoloIssue();
    const unexpected = () => { throw new Error("unexpected terminal operation"); };
    const preflight = vi.fn<TerminalAdapter["preflight"]>().mockResolvedValue(undefined);
    const ensureSession = vi.fn<TerminalAdapter["ensureSession"]>().mockResolvedValue(undefined);
    const openOwnerAgentClients = vi.fn<TerminalAdapter["openOwnerAgentClients"]>().mockResolvedValue({
      status: "unsupported", commands: ["alternate attach"]
    });
    const create = vi.fn<TerminalBackend["create"]>(() => ({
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
    const product = makeProduct("plain");
    productFixtures.push(product);
    const clone = join(product.workspaceRoot, "clone-codex");
    fixtureGit(product.workspaceRoot, "clone", "-q", product.originPath, clone);
    fixtureGit(clone, "checkout", "-q", "-b", "issue-392/codex", "origin/main");
    const configPath = join(product.coordRoot, "config.json");
    writeFileSync(configPath, JSON.stringify({
      project: "myserver", origin: product.originPath,
      agents: [{ id: "codex", root: clone, launcher: "start-codex.sh" }],
      checks: [{ name: "ok", argv: ["true"] }]
    }));
    fixtureGit(product.productRoot, "config", "--local", "coord.ownerWorkspaceConfig", configPath);
    const paths = issueRuntimePaths(product.coordRoot, 392, join(product.workspaceRoot, "completes"));
    const drop = agentRuntimePaths(paths, "codex");
    mkdirSync(paths.issueRoot, { recursive: true });
    mkdirSync(drop.completeDir, { recursive: true });
    writeFileSync(paths.journal, "runtime sentinel\n");
    writeFileSync(drop.complete, "mailbox sentinel\n");
    const files = [configPath, paths.journal, drop.complete];
    for (const repo of [product.productRoot, clone]) {
      writeFileSync(join(repo, "README.md"), "staged work\n");
      fixtureGit(repo, "add", "README.md");
      writeFileSync(join(repo, "README.md"), "unstaged work\n");
      writeFileSync(join(repo, "untracked.txt"), "untracked work\n");
      files.push(...[".git/HEAD", ".git/config", ".git/index", "README.md", "untracked.txt"].map((path) => join(repo, path)));
    }
    const snapshot = () => ({
      files: files.map((path) => readFileSync(path)),
      refs: [product.productRoot, clone, product.originPath].map((repo) => fixtureGit(repo, "show-ref"))
    });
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
    const result = await runCli(
      ["start", "1", "--profile", "solo", "--config", fixture.configPath, "--coord-runtime", fixture.runtime],
      {
        io: { cwd: process.cwd(), stdout: (message) => output.push(message) },
        processRunner: resolvableStartGit,
        makeRunLoop: fakeLoop
      }
    );
    expect(result).toBe(0);
    const paths = issueRuntimePaths(fixture.runtime, 1);
    const trustedSourceCommit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    expect(readStartState(paths)).toMatchObject({ baselineSha, trustedSourceCommit });
    expect(() => execFileSync("git", ["cat-file", "-e", `${trustedSourceCommit}^{commit}`])).not.toThrow();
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
        { processRunner: resolvableStartGit, makeRunLoop: fakeLoop }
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
      { processRunner: resolvableStartGit, makeRunLoop: fakeLoop })).toBe(0);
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
      { processRunner: resolvableStartGit, makeRunLoop: fakeLoop });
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
        { processRunner: resolvableStartGit, makeRunLoop: fakeLoop }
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
        { processRunner: resolvableStartGit, makeRunLoop: fakeLoop }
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
    execFileSync("git", ["init", "-q"], { cwd: clone });
    execFileSync("git", ["config", "coord.workspaceConfig", runtimeConfig], { cwd: clone });
    execFileSync("git", ["config", "consensus.agentId", "codex"], { cwd: clone });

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

  it("detaches tmux/Terminal UI after a completed coord N run", async () => {
    const fixture = setup();
    const product = join(fixture.root, "product");
    const origin = join(fixture.root, "origin.git");
    const clone = join(fixture.root, "clone-codex");
    rmSync(clone, { recursive: true, force: true });
    mkdirSync(product);
    execFileSync("git", ["init", "-q", "--initial-branch=main"], { cwd: product });
    execFileSync("git", ["config", "user.name", "Fixture"], { cwd: product });
    execFileSync("git", ["config", "user.email", "fixture@example.com"], { cwd: product });
    writeFileSync(join(product, ".gitignore"), "/start-*.sh\n");
    writeFileSync(join(product, "AGENTS.md"), "# product\n");
    writeFileSync(join(product, "base.txt"), "base\n");
    execFileSync("git", ["add", "."], { cwd: product });
    execFileSync("git", ["commit", "-qm", "initial"], { cwd: product });
    execFileSync("git", ["init", "-q", "--bare", origin]);
    execFileSync("git", ["remote", "add", "origin", origin], { cwd: product });
    execFileSync("git", ["push", "-q", "origin", "main"], { cwd: product });
    execFileSync("git", ["clone", "-q", origin, clone]);
    execFileSync("git", ["config", "user.name", "Fixture"], { cwd: clone });
    execFileSync("git", ["config", "user.email", "fixture@example.com"], { cwd: clone });
    writeFileSync(join(clone, "start-codex.sh"), "#!/usr/bin/env bash\n", { mode: 0o700 });

    await runCli(["start", "1", "--profile", "solo", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
      processRunner: successfulStartGit,
      makeRunLoop: fakeLoop
    });
    const paths = issueRuntimePaths(fixture.runtime, 1);
    writeFileSync(join(clone, "published.txt"), "published\n");
    execFileSync("git", ["add", "published.txt"], { cwd: clone });
    execFileSync("git", ["commit", "-qm", "Codex: published"], { cwd: clone });
    execFileSync("git", ["push", "-q", "-u", "origin", "issue-1/codex"], { cwd: clone });
    const issueTip = execFileSync("git", ["rev-parse", "HEAD"], { cwd: clone, encoding: "utf8" }).trim();
    const commitCount = execFileSync("git", ["rev-list", "--all", "--count"], {
      cwd: clone,
      encoding: "utf8"
    }).trim();
    writeFileSync(join(clone, "published.txt"), "unfinished\n");
    execFileSync("git", ["add", "published.txt"], { cwd: clone });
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
    writeCursorsState(paths, cursorsStateSchema.parse({ ...current, completed: true }));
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
    expect(execFileSync("git", ["status", "--porcelain"], { cwd: clone, encoding: "utf8" }).trim()).toBe("");
    expect(execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: clone, encoding: "utf8" }).trim()).toBe(
      "main"
    );
    expect(execFileSync("git", ["rev-parse", "issue-1/codex"], { cwd: clone, encoding: "utf8" }).trim()).toBe(
      issueTip
    );
    expect(execFileSync("git", ["rev-list", "--all", "--count"], { cwd: clone, encoding: "utf8" }).trim()).toBe(
      commitCount
    );
    expect(existsSync(join(clone, ".plans"))).toBe(false);
    expect(
      execFileSync("git", ["ls-remote", "origin", "refs/heads/issue-1/codex"], { cwd: clone, encoding: "utf8" })
    ).toContain(issueTip);

    const runOutput: string[] = [];
    expect(
      await runCli(["resume", "--run", "--issue", "1", "--coord-runtime", fixture.runtime], {
        io: { stdout: (message) => runOutput.push(message) },
        makeRunLoop: fakeLoop
      })
    ).toBe(0);
    expect(runOutput.join("")).toContain("already base 1");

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
    expect(readFileSync(join(clone, "owner.txt"), "utf8")).toBe("keep\n");
    const journal = readFileSync(paths.journal, "utf8");
    expect(journal).toContain("clone-readiness-refused");

    rmSync(join(clone, "owner.txt"));
    execFileSync("git", ["checkout", "-q", "issue-1/codex"], { cwd: clone });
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
    expect(execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: clone, encoding: "utf8" }).trim()).toBe(
      "main"
    );
  });

  it("reset-clones makes agent clones base-ready without wiping runtime", async () => {
    const fixture = setup();
    const product = join(fixture.root, "product");
    const origin = join(fixture.root, "origin.git");
    const clone = join(fixture.root, "clone-codex");
    rmSync(clone, { recursive: true, force: true });
    mkdirSync(product);
    execFileSync("git", ["init", "-q", "--initial-branch=main"], { cwd: product });
    execFileSync("git", ["config", "user.name", "Fixture"], { cwd: product });
    execFileSync("git", ["config", "user.email", "fixture@example.com"], { cwd: product });
    writeFileSync(join(product, ".gitignore"), "/start-*.sh\n");
    writeFileSync(join(product, "AGENTS.md"), "# product\n");
    writeFileSync(join(product, "base.txt"), "base\n");
    execFileSync("git", ["add", "."], { cwd: product });
    execFileSync("git", ["commit", "-qm", "initial"], { cwd: product });
    execFileSync("git", ["init", "-q", "--bare", origin]);
    execFileSync("git", ["remote", "add", "origin", origin], { cwd: product });
    execFileSync("git", ["push", "-q", "origin", "main"], { cwd: product });
    execFileSync("git", ["clone", "-q", origin, clone]);
    execFileSync("git", ["config", "user.name", "Fixture"], { cwd: clone });
    execFileSync("git", ["config", "user.email", "fixture@example.com"], { cwd: clone });
    writeFileSync(join(clone, "start-codex.sh"), "#!/usr/bin/env bash\n", { mode: 0o700 });

    await runCli(["start", "1", "--profile", "solo", "--config", fixture.configPath, "--coord-runtime", fixture.runtime], {
      processRunner: successfulStartGit,
      makeRunLoop: fakeLoop
    });
    const paths = issueRuntimePaths(fixture.runtime, 1);
    writeFileSync(join(clone, "wip.txt"), "leftover\n");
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
    expect(execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: clone, encoding: "utf8" }).trim()).toBe(
      "main"
    );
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
  /** An upgraded Cursor participant with a generated launcher, its guard and a started issue. */
  const launchFixture = async () => {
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
    fixtureGit(clone, "init", "-q", "-b", "issue-1/cursor");
    fixtureGit(clone, "config", "consensus.agentId", "cursor");
    fixtureGit(clone, "config", "coord.workspaceConfig", configPath);
    fixtureGit(clone, "config", "coord.cliEntry", entry);
    const options = effectOptions(() => undefined, false);
    rmSync(join(clone, "start-cursor.sh"));
    writeAgentLauncher({ installRoot: repoRoot, clone, agent: "cursor", label: "Cursor", baseBranch: "main", options });
    fixtureGit(clone, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-q", "--allow-empty", "-m", "base");
    const baseline = fixtureGit(clone, "rev-parse", "HEAD");
    writeFileSync(join(clone, ".git/info/exclude"), ".coord/\n.grok/\nstart-cursor.sh\n");
    writeGitWrapper({ installRoot: repoRoot, clone, options });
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
    expect(await f.start()).toMatchObject({ code: 0 });
    expect(existsSync(f.profile)).toBe(false); // startup only checks; the launcher writes
    const first = await f.launch();
    expect(first, first.error).toMatchObject({ code: 0 });
    expect(first.output).toMatch(/^profile=coord-issue-1-cursor-[0-9a-f]{10}\n$/);
    const own = agentRuntimePaths(f.paths, "cursor");
    const text = readFileSync(f.profile, "utf8");
    expect(text).toContain(`[profiles.${first.output.trim().slice("profile=".length)}]\nextends = "workspace"\n`);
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
    expect(await f.launch({})).toMatchObject({ code: 0, output: "manual\n" });
    expect(await f.launch({ COORD_ISSUE: "2" })).toMatchObject({ code: 2, output: "" });
    mutateCursorsState(f.paths, (state) => ({ ...state, abandoned: true }));
    expect(await f.launch()).toMatchObject({ code: 2, output: "", error: expect.stringContaining("no longer active") });
  });

  it("never starts an issue through a launcher coord did not generate, and leaves it alone", async () => {
    const f = await launchFixture(), launcher = join(f.clone, "start-cursor.sh"), generated = readFileSync(launcher, "utf8");
    const refusal = { code: 2, error: expect.stringMatching(/start-cursor\.sh is tracked by Git or was not generated by this coord.*coord install/) };
    const custom = "#!/bin/sh\nexec grok\n";
    writeFileSync(launcher, custom);
    expect(await f.start()).toMatchObject(refusal);
    expect(readFileSync(launcher, "utf8")).toBe(custom);
    writeFileSync(launcher, generated);
    fixtureGit(f.clone, "add", "-f", "start-cursor.sh");
    expect(await f.start()).toMatchObject(refusal);
    expect(existsSync(f.paths.issueRoot)).toBe(false);
    expect(fixtureGit(f.clone, "branch", "--show-current")).toBe("issue-1/cursor");
    fixtureGit(f.clone, "rm", "-q", "--cached", "start-cursor.sh");
    expect(await f.start()).toMatchObject({ code: 0 });
    // Replaced after the start: terminal repair and the launcher use the same check.
    writeFileSync(launcher, custom);
    expect(await f.launch()).toMatchObject(refusal);
    expect(await f.run(["manual", "--config", f.configPath, "--coord-runtime", f.runtime])).toMatchObject(refusal);
    expect(f.manualUi).not.toHaveBeenCalled();
  });

  it("checks the launcher again after the issue branch replaced it", async () => {
    const f = await launchFixture(), launcher = join(f.clone, "start-cursor.sh"), generated = readFileSync(launcher, "utf8");
    writeFileSync(launcher, "#!/bin/sh\nexec grok\n");
    fixtureGit(f.clone, "add", "-f", "start-cursor.sh");
    fixtureGit(f.clone, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "custom launcher");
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

  const installedWorkspace = () => {
    ensureBuilt();
    const product = seedTrackingRef(makeLocalProduct(), "https://github.com/example/myserver.git");
    productFixtures.push(product);
    const declarePath = writeDeclaration(product.workspaceRoot, {
      checks: [{ name: "test", argv: ["true"] }],
      verify: { precommit: [{ name: "ok", argv: ["true"] }], prepush: [] },
      workflowCriticalPrefixes: ["cmd/"]
    });
    return { product, declarePath };
  };

  const installArgs = (product: LocalProduct, declarePath: string): string[] => [
    "install",
    "--product",
    product.productRoot,
    "--coord-runtime",
    product.coordRoot,
    "--agents",
    "claude",
    "--profile",
    "solo",
    "--declare",
    declarePath
  ];

  it.each(["onboard", "install"])("%s provisions Terminal profiles unless opted out or dry-running", async (command) => {
    const { product, declarePath } = installedWorkspace();
    const args = command === "install" ? installArgs(product, declarePath) : [
      "onboard", product.productRoot, "--coord-runtime", product.coordRoot,
      "--agents", "claude", "--profile", "solo", "--declare", declarePath
    ];
    const messages: string[] = [];
    const terminalProfileHost = {
      installed: vi.fn(() => new Set<string>()),
      importProfile: vi.fn(() => ({ status: "installed" as const }))
    };
    const dependencies = {
      home: null, processRunner: defaultBranchRunner, terminalProfileHost,
      io: { stdout: (message: string) => messages.push(message) }
    };
    const run = (...extra: string[]) => runCli([...args, ...extra], dependencies);
    expect(await run("--no-terminal-profiles")).toBe(0);
    expect(terminalProfileHost.installed).not.toHaveBeenCalled();
    // The opt-out applies to setup, including onboard's own doctor, for this invocation only.
    expect(await runCli(["doctor", "--product", product.productRoot, "--coord-runtime", product.coordRoot], dependencies)).toBe(0);
    expect(terminalProfileHost.installed).toHaveBeenCalledTimes(1);
    expect(messages.join("")).toContain('Missing Terminal profiles: "Claude 1"');
    if (command === "install") {
      expect(await run("--dry-run")).toBe(0);
      expect(messages.join("")).toContain('Would install "Claude 1"');
    }
    expect(terminalProfileHost.importProfile).not.toHaveBeenCalled();
    expect(await run()).toBe(0);
    expect(terminalProfileHost.importProfile).toHaveBeenCalledExactlyOnceWith("Claude 1", expect.any(String));
  });

  it.each(["onboard", "install"])("%s succeeds when Terminal denies access", async (command) => {
    const { product, declarePath } = installedWorkspace();
    const args = command === "install" ? installArgs(product, declarePath) : [
      "onboard", product.productRoot, "--coord-runtime", product.coordRoot,
      "--agents", "claude", "--profile", "solo", "--declare", declarePath
    ];
    const messages: string[] = [];
    expect(await runCli(args, {
      home: null, processRunner: defaultBranchRunner, io: { stdout: (text) => messages.push(text) },
      terminalProfileHost: { installed: () => new Set(), importProfile: () => ({ status: "skipped", reason: "Automation denied" }) }
    })).toBe(0);
    expect(messages.join("")).toMatch(/Warning: .*Automation denied/);
    if (command === "onboard") {
      expect(fixtureGit(product.productRoot, "config", "--local", "--get", OWNER_WORKSPACE_CONFIG_KEY))
        .toBe(join(product.coordRoot, "config.json"));
    }
  });

  it.each(["onboard", "install"])("%s honors an explicit branch without discovery", async (command) => {
    const { product, declarePath } = installedWorkspace();
    const argv = command === "install" ? installArgs(product, declarePath) : [
      "onboard", product.productRoot, "--coord-runtime", product.coordRoot,
      "--agents", "claude", "--profile", "solo", "--declare", declarePath
    ];
    expect(await runCli([...argv, "--base-branch", "main"], { home: null, io: { stdout: () => undefined },
      processRunner: async () => { throw new Error("explicit branch must skip discovery"); }
    })).toBe(0);
    expect(readConfig(join(product.coordRoot, "config.json")).baseBranch).toBe("main");
    expect(fixtureGit(join(product.workspaceRoot, "myserver-claude"), "config", "consensus.sharedBranch")).toBe("main");
  });

  it.each(["onboard", "install"])("%s leaves setup untouched after a failed lookup", async (command) => {
    const { product, declarePath } = installedWorkspace();
    const argv = command === "install" ? installArgs(product, declarePath) : [
      "onboard", product.productRoot, "--coord-runtime", product.coordRoot,
      "--agents", "claude", "--profile", "solo", "--declare", declarePath
    ];
    const errors: string[] = [];
    const fail: ProcessRunner = async () => ({ exitCode: 124, stdout: "", stderr: "Timed out after 30000 ms" });
    const quiet = { home: null, io: { stdout: () => undefined, stderr: (text: string) => errors.push(text) } };
    expect(await runCli(argv, { ...quiet, processRunner: fail })).toBe(2);
    const configPath = join(product.coordRoot, "config.json");
    const clone = join(product.workspaceRoot, "myserver-claude");
    expect(existsSync(configPath)).toBe(false);
    expect(existsSync(clone)).toBe(false);
    expect(errors.join("")).toContain("Timed out after 30000 ms");
    expect(errors.join("")).toContain("--base-branch");
    expect(await runCli(argv, { ...quiet, processRunner: defaultBranchRunner })).toBe(0);
    const before = [configPath, join(clone, ".git/config"), join(clone, "start-claude.sh")].map((path) => readFileSync(path, "utf8"));
    expect(await runCli(argv, { ...quiet, processRunner: fail })).toBe(2);
    expect([configPath, join(clone, ".git/config"), join(clone, "start-claude.sh")].map((path) => readFileSync(path, "utf8"))).toEqual(before);
  });

  it("uses the saved account and --origin for bounded discovery during a read-only dry-run", async () => {
    const { product, declarePath } = installedWorkspace();
    const calls: Array<{ argv: readonly string[]; token: string | undefined; timeout: number | undefined }> = [];
    let branch = "main";
    const gh: ProcessRunner = async (argv, _cwd, options) => {
      calls.push({ argv, token: options?.env?.GH_TOKEN, timeout: options?.timeoutMs });
      if (argv[1] === "auth") return { exitCode: 0, stdout: "selected-token\n", stderr: "" };
      return { exitCode: 0, stderr: "", stdout: argv.length === 3 ? JSON.stringify({ default_branch: branch }) :
        argv[2] === "user" ? JSON.stringify({ login: "acct", id: 42 }) : "example/myserver\n" };
    };
    const output: string[] = [];
    const dependencies = { home: null, processRunner: gh, io: { stdout: (text: string) => output.push(text) } };
    expect(await runCli([...installArgs(product, declarePath), "--github-account", "acct"], dependencies)).toBe(0);
    const configPath = join(product.coordRoot, "config.json");
    const clone = join(product.workspaceRoot, "myserver-claude");
    const configBefore = readFileSync(configPath, "utf8");
    const cloneConfigBefore = readFileSync(join(clone, ".git/config"), "utf8");
    fixtureGit(product.productRoot, "remote", "set-url", "origin", "https://github.com/unrelated/local.git");
    fixtureGit(product.productRoot, "update-ref", "refs/remotes/origin/release/alpha", "HEAD");
    branch = "release/alpha";
    calls.length = 0;
    const ambient = process.env.GH_TOKEN;
    try {
      process.env.GH_TOKEN = "wrong-account-token";
      expect(await runCli([...installArgs(product, declarePath), "--dry-run", "--origin", "https://github.com/example/myserver.git"], dependencies)).toBe(0);
    } finally {
      if (ambient === undefined) delete process.env.GH_TOKEN;
      else process.env.GH_TOKEN = ambient;
    }
    expect(calls).toEqual([
      { argv: ["gh", "auth", "token", "--hostname", "github.com", "--user", "acct"], token: undefined, timeout: 30_000 },
      { argv: ["gh", "api", "repos/example/myserver"], token: "selected-token", timeout: 30_000 }
    ]);
    expect(output.join("")).toContain("Shared branch: release/alpha (GitHub default)");
    expect(readFileSync(configPath, "utf8")).toBe(configBefore);
    expect(readFileSync(join(clone, ".git/config"), "utf8")).toBe(cloneConfigBefore);
  });

  it("accepts the boolean switches without swallowing the next option", async () => {
    const { product, declarePath } = installedWorkspace();
    const out: string[] = [];
    const code = await runCli([...installArgs(product, declarePath), "--dry-run"], {
      processRunner: defaultBranchRunner,
      io: { stdout: (message) => out.push(message) }
    });
    expect(code).toBe(0);
    expect(out.join("")).toContain("would clone");
    expect(existsSync(join(product.coordRoot, "workspaces"))).toBe(false);
  });

  it("verifies a saved GitHub account before a repair install changes anything", async () => {
    const { product, declarePath } = installedWorkspace();
    const gh = (token: string | null): ProcessRunner => async (argv) => {
      if (argv[1] === "auth") return token === null ? { exitCode: 1, stdout: "", stderr: "no account" } : { exitCode: 0, stdout: `${token}\n`, stderr: "" };
      if (argv.length === 3 && argv[1] === "api") return defaultBranchRunner(argv, product.productRoot);
      return { exitCode: 0, stdout: argv[2] === "user" ? JSON.stringify({ login: "acct", id: 42 }) : "example/myserver\n", stderr: "" };
    };
    expect(await runCli([...installArgs(product, declarePath), "--github-account", "acct"], {
      home: null, io: { stdout: () => undefined }, processRunner: gh("tok")
    })).toBe(0);
    const out: string[] = [], errors: string[] = [];
    expect(await runCli(installArgs(product, declarePath), {
      home: null, io: { stdout: (message) => out.push(message), stderr: (message) => errors.push(message) }, processRunner: gh(null)
    })).toBe(2);
    expect(errors.join("")).toContain("GitHub authentication for acct is unavailable.\nRun: coord auth login");
    expect(out.join("")).not.toContain("clone already present");
  });

  it("emits a config that coord start accepts unchanged", async () => {
    const { product, declarePath } = installedWorkspace();
    expect(await runCli(installArgs(product, declarePath), { home: null, processRunner: defaultBranchRunner, io: { stdout: () => undefined } })).toBe(0);

    const configPath = join(product.coordRoot, "config.json");
    const runtime = join(product.coordRoot, "runtime");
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

  it("serves command help outside a repository before validation or effects", async () => {
    const root = mkdtempSync(join(tmpdir(), "coord-help-")); roots.push(root);
    for (const args of [["resume", "--help"], ["help", "restart-action"], ["wipe-issue", "--help"],
      ["resume", "--issue", "161", "--help"], ["resume", "-h", "--issue", "161"],
      ["restart-action", "--unknown-option", "--help"]]) {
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

  it("infers owner and registered clone context while retaining the frozen mailbox", async () => {
    const { product, declarePath } = installedWorkspace();
    expect(await runCli(installArgs(product, declarePath), { home: null, processRunner: defaultBranchRunner, io: { stdout: () => undefined } })).toBe(0);
    execFileSync("git", ["config", "--local", "coord.ownerWorkspaceConfig", join(product.coordRoot, "config.json")], { cwd: product.productRoot });
    expect(await runCli(["start", "89", "--product", product.productRoot], {
      io: { stdout: () => undefined }, processRunner: successfulStartGit, makeRunLoop: fakeLoop
    })).toBe(0);
    const paths = issueRuntimePaths(product.coordRoot, 89);
    const frozen = readStartState(paths).completesRoot;
    const configPath = join(product.coordRoot, "config.json");
    writeFileSync(configPath, JSON.stringify({ ...readConfig(configPath), completesRoot: join(product.workspaceRoot, "moved-mailbox") }));
    for (const root of [product.productRoot, join(product.workspaceRoot, "myserver-claude")]) {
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
    const clone = join(product.workspaceRoot, "myserver-claude");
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
    const { product, declarePath } = installedWorkspace();
    expect(await runCli(installArgs(product, declarePath), { home: null, processRunner: defaultBranchRunner, io: { stdout: () => undefined } })).toBe(0);
    execFileSync(
      "git",
      ["config", "--local", "coord.ownerWorkspaceConfig", join(product.coordRoot, "config.json")],
      { cwd: product.productRoot }
    );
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
    const { product, declarePath } = installedWorkspace();
    expect(await runCli(installArgs(product, declarePath), { home: null, processRunner: defaultBranchRunner, io: { stdout: () => undefined } })).toBe(0);

    const doctorArgs = ["doctor", "--coord-runtime", product.coordRoot, "--product", product.productRoot];
    expect(await runCli(doctorArgs, { home: null, io: { stdout: () => undefined } })).toBe(0);

    rmSync(join(product.workspaceRoot, "myserver-claude", "start-claude.sh"));
    const errors: string[] = [];
    expect(await runCli(doctorArgs, { home: null, io: { stderr: (message) => errors.push(message) } })).toBe(DOCTOR_CODES.launcher);
    expect(errors.join("")).toContain("launcher");
    fixtureGit(product.productRoot, "config", "--local", OWNER_WORKSPACE_CONFIG_KEY, join(product.coordRoot, "config.json"));
    for (const args of [doctorArgs, ["doctor"]]) {
      const output: string[] = [];
      expect(await runCli([...args, "--owner-ui", "xterm"], { home: null, io: {
        cwd: product.productRoot, stderr: message => output.push(message)
      } })).toBe(DOCTOR_CODES.launcher);
      expect(output.join("")).toContain("launcher");
      expect(output.join("")).toContain("xterm:");
    }
  });

  it("serves the hook bridge from the workspace config", async () => {
    const { product, declarePath } = installedWorkspace();
    expect(await runCli(installArgs(product, declarePath), { home: null, processRunner: defaultBranchRunner, io: { stdout: () => undefined } })).toBe(0);
    const clone = join(product.workspaceRoot, "myserver-claude");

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
  fixtureGit(registered, "init", "-q", "--initial-branch=main");
  fixtureGit(registered, "remote", "add", "origin", config.origin);
  config.postComplete = [{ name: "grade", argv: ["./grade"] }];
  writeFileSync(configPath, JSON.stringify(config));
  const diagnostics: string[] = [];
  expect(await runCli(["start", "1", "--profile", "solo", "--config", configPath, "--coord-runtime", f.runtime], {
    makeRunLoop: fakeLoop, processRunner: successfulStartGit, io: { cwd: registered, stdout: () => undefined, stderr: line => diagnostics.push(line) }
  })).toBe(2);
  expect(diagnostics.join("")).toContain("needs the owner checkout");
  expect(existsSync(issueRuntimePaths(f.runtime, 1).start)).toBe(false);
  rmSync(join(registered, ".git"), { recursive: true, force: true });
  config.agents[0].root = registered;
  config.postComplete = [{ name: "notify", argv: ["true"] }];
  config.verify = { precommit: [{ name: "old", argv: ["true"] }], prepush: [] };
  writeFileSync(configPath, JSON.stringify(config));
  expect(await runCli(["start", "1", "--profile", "solo", "--config", configPath, "--coord-runtime", f.runtime], {
    makeRunLoop: fakeLoop, processRunner: successfulStartGit, io: { stdout: () => undefined }
  })).toBe(0);
  const clone = join(f.root, "clone-codex");
  fixtureGit(clone, "init", "-q", "--initial-branch=issue-1/codex");
  fixtureGit(clone, "config", "consensus.agentId", "codex");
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

describe("issue 335 — claims, hosted console, detach, wipe/uninstall exclusion, remote-host, and preflight", () => {
  const createHostedHarness = () => {
    const liveProcesses = new Map<number, { command: string; onSignal?: (sig: NodeJS.Signals) => void }>();
    let nextPid = 50_000;
    const allocPid = (command = "coord-proc", onSignal?: (sig: NodeJS.Signals) => void): number => {
      const pid = ++nextPid;
      liveProcesses.set(pid, { command, onSignal });
      return pid;
    };
    const depsFor = (pid: number, command = "coord-proc", extra: Partial<ClaimDeps> = {}): ClaimDeps => ({
      pid,
      command,
      isPidAlive: (p) => liveProcesses.has(p),
      readCommand: (p) => liveProcesses.get(p)?.command ?? null,
      sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 10))),
      ...extra
    });
    const signalProcess = (pid: number, sig: NodeJS.Signals) => {
      liveProcesses.get(pid)?.onSignal?.(sig);
    };

    const sessions = new Map<string, Set<string>>();
    const agentLaunches = new Map<string, number>();
    const openViewsCalls: Array<{ key: number | "manual"; agents: string[] }> = [];
    const detachCalls: Array<{ issue: number | "manual"; finish?: boolean; dryRun?: boolean }> = [];
    const remoteLinkCalls: Array<{ key: number | "manual"; agents: string[]; completed?: boolean }> = [];
    const events: string[] = [];
    const controlExitCodes = new Map<number, number | null>();
    const hostedRuns: Array<{ pid: number; issue: number; promise: Promise<number> }> = [];

    let onConfirmLaunch:
      | ((key: number | "manual", agents: readonly { id: string }[]) => Array<{
          agentId: string;
          status: "running" | "exited" | "unconfirmed";
          exitDescription?: string;
          lastOutput: string;
        }>)
      | undefined;
    let onStopAgents: ((issue: number, agents: readonly { id: string; root: string }[]) => Promise<void> | void) | undefined;
    let onDetachIssue: ((input: { issue: number | "manual"; finish?: boolean; dryRun?: boolean }) => Promise<void> | void) | undefined;
    let onDetachAllSync: (() => void) | undefined;
    let onFollowConsole: ((issue: number) => Promise<{ status: "detached" | "session-gone"; exitCode: number | null }>) | undefined;
    let hostedLoopFactory: ((paths: ReturnType<typeof issueRuntimePaths>, coordPid: number, options?: { openViewsOnRestore?: boolean }) => CliRunLoop) | undefined;
    let ignoreHostedSigterm = false;

    const sessionNameFor = (key: number | "manual") => (key === "manual" ? "coord-manual-grp" : `coord-${key}`);

    const makeAdapter = (): TerminalAdapter => ({
      sessionName: sessionNameFor,
      target: (key, agent) => `${sessionNameFor(key)}:${agent}.0`,
      preflight: async () => undefined,
      startSession: async (issue, agents) => {
        const s = sessionNameFor(issue);
        const wins = new Set<string>(["control"]);
        for (const agent of agents) {
          wins.add(agent.id);
          agentLaunches.set(`${s}:${agent.id}`, (agentLaunches.get(`${s}:${agent.id}`) ?? 0) + 1);
        }
        sessions.set(s, wins);
        controlExitCodes.set(issue, null);
      },
      stopSession: async (key) => {
        sessions.delete(sessionNameFor(key));
      },
      stopAgents: async (issue, agents) => {
        await onStopAgents?.(issue, agents);
        const wins = sessions.get(sessionNameFor(issue));
        if (wins) {
          for (const agent of agents) wins.delete(agent.id);
        }
      },
      ensureSession: async (key, agents) => {
        const s = sessionNameFor(key);
        let wins = sessions.get(s);
        if (!wins) {
          wins = new Set<string>(key === "manual" ? [] : ["control"]);
          sessions.set(s, wins);
          events.push(`create-session:${s}`);
        } else if (key !== "manual" && !wins.has("control")) {
          wins.add("control");
          events.push(`repair-control:${s}`);
        }
        for (const agent of agents) {
          if (!wins.has(agent.id)) {
            wins.add(agent.id);
            agentLaunches.set(`${s}:${agent.id}`, (agentLaunches.get(`${s}:${agent.id}`) ?? 0) + 1);
          }
        }
      },
      openOwnerAgentClients: async (key, agents) => {
        openViewsCalls.push({ key, agents: agents.map((a) => a.id) });
        return { status: "opened", count: agents.length };
      },
      confirmLaunch: async (key, agents) =>
        onConfirmLaunch
          ? onConfirmLaunch(key, agents)
          : agents.map((a) => ({ agentId: a.id, status: "running" as const, lastOutput: "" })),
      hostConsole: async ({ issue, argv, cwd, env }) => {
        const s = sessionNameFor(issue);
        const wins = sessions.get(s);
        if (!wins || !wins.has("control")) {
          throw new Error(`tmux session ${s} has no control window`);
        }
        controlExitCodes.set(issue, null);
        let abortHosted: (() => void) | undefined;
        const coordPid = allocPid("coord-hosted", (sig) => {
          if ((sig === "SIGTERM" || sig === "SIGINT") && !ignoreHostedSigterm) {
            abortHosted?.();
          }
        });
        const hostedArgs = argv.slice(2);
        const promise = runCli(hostedArgs, {
          io: {
            cwd,
            env: { ...env, COORD_CONTROL_PANE: "%1" },
            stdout: () => undefined,
            stderr: () => undefined
          },
          terminalBackend: backend,
          claimDeps: depsFor(coordPid, "coord-hosted"),
          signalProcess,
          makeRunLoop: (paths, opts) => {
            const inner = hostedLoopFactory
              ? hostedLoopFactory(paths, coordPid, opts)
              : {
                  ...fakeLoop(paths),
                  restoreTerminals: async (restoreOpts?: { openViews?: boolean }) => {
                    const start = readStartState(paths);
                    const snap = readCursorsState(paths);
                    const active = start.agents.filter((a) => snap.activeRoster.includes(a.id));
                    const ad = makeAdapter();
                    await ad.ensureSession(paths.issue, active);
                    if (restoreOpts?.openViews ?? opts?.openViewsOnRestore ?? true) {
                      await ad.openOwnerAgentClients(paths.issue, active);
                    }
                  }
                };
            return {
              ...inner,
              run: async (signal?: AbortSignal) => {
                const sub = new AbortController();
                const forward = () => sub.abort();
                signal?.addEventListener("abort", forward, { once: true });
                abortHosted = () => sub.abort();
                try {
                  return await inner.run(sub.signal);
                } finally {
                  signal?.removeEventListener("abort", forward);
                }
              }
            };
          }
        }).then(
          (code) => {
            controlExitCodes.set(issue, code);
            liveProcesses.delete(coordPid);
            return code;
          },
          (err) => {
            controlExitCodes.set(issue, 2);
            liveProcesses.delete(coordPid);
            throw err;
          }
        );
        hostedRuns.push({ pid: coordPid, issue, promise });
        return { paneId: "%1", target: `=${s}:=control.0` };
      },
      followConsole: async ({ issue }) => {
        if (onFollowConsole) return await onFollowConsole(issue);
        const latest = [...hostedRuns].reverse().find((r) => r.issue === issue);
        if (latest) await latest.promise;
        return { status: "detached", exitCode: 0 };
      },
      controlPaneExitCode: async (issue) => controlExitCodes.get(issue) ?? null,
      remoteLink: async (key, agents, opts) => {
        remoteLinkCalls.push({ key, agents: agents.map((a) => a.id), completed: opts?.completed });
        return `http://127.0.0.1:43123/launch/${"b".repeat(64)}`;
      },
      inspectPane: async () => ({ alive: true, foreground: "claude", ownerTyping: false, inputOff: false }),
      capturePane: async () => "",
      nudge: async () => ({ status: "sent", reason: "sent", stage: "complete" }),
      remind: async () => ({ status: "sent", reason: "sent", stage: "complete" })
    });

    const backend: TerminalBackend = {
      create: () => makeAdapter(),
      sessionExists: async (name) => sessions.has(name),
      detachIssue: async (input) => {
        await onDetachIssue?.(input);
        detachCalls.push({ issue: input.issue, finish: input.finish, dryRun: input.dryRun });
        const s = sessionNameFor(input.issue);
        const existed = sessions.has(s);
        if (!input.dryRun) sessions.delete(s);
        return {
          killedSessions: existed ? [s] : [],
          closedTerminalTitles: [],
          terminalClose: "closed"
        };
      },
      detachAllOwnerUiSync: () => {
        onDetachAllSync?.();
        sessions.clear();
        return {
          killedSessions: [],
          closedTerminalTitles: [],
          terminalClose: "closed"
        };
      }
    };

    const makeDefaultStartEffects = () => async (input: {
      issue: number;
      agents: Array<{ id: string; root: string; launcher: string; delivery: "pull" | "nudge" | "both" }>;
      openViews?: boolean;
      warn?: (msg: string) => void;
    }) => {
      const ad = makeAdapter();
      await ad.startSession(input.issue, input.agents);
      if (input.openViews !== false) {
        await ad.openOwnerAgentClients(input.issue, input.agents);
      }
      const checked = await ad.confirmLaunch!(input.issue, input.agents);
      for (const c of checked) {
        if (c.status !== "running") input.warn?.(`coord: agent ${c.agentId} ${c.status}.\n`);
      }
      return { cleanup: () => ad.stopSession(input.issue) };
    };

    const makeRestoreLoop = (paths: ReturnType<typeof issueRuntimePaths>, opts?: { openViewsOnRestore?: boolean }): CliRunLoop => ({
      ...fakeLoop(paths),
      restoreTerminals: async (restoreOpts?: { openViews?: boolean }) => {
        const start = readStartState(paths);
        const snap = readCursorsState(paths);
        const active = start.agents.filter((a) => snap.activeRoster.includes(a.id));
        const ad = makeAdapter();
        await ad.ensureSession(paths.issue, active);
        if (restoreOpts?.openViews ?? opts?.openViewsOnRestore ?? true) {
          await ad.openOwnerAgentClients(paths.issue, active);
        }
      }
    });

    return {
      liveProcesses,
      allocPid,
      depsFor,
      signalProcess,
      sessions,
      agentLaunches,
      openViewsCalls,
      detachCalls,
      remoteLinkCalls,
      events,
      hostedRuns,
      backend,
      makeDefaultStartEffects,
      makeRestoreLoop,
      setOnConfirmLaunch: (fn: typeof onConfirmLaunch) => { onConfirmLaunch = fn; },
      setOnStopAgents: (fn: typeof onStopAgents) => { onStopAgents = fn; },
      setOnDetachIssue: (fn: typeof onDetachIssue) => { onDetachIssue = fn; },
      setOnDetachAllSync: (fn: typeof onDetachAllSync) => { onDetachAllSync = fn; },
      setOnFollowConsole: (fn: typeof onFollowConsole) => { onFollowConsole = fn; },
      setHostedLoopFactory: (fn: typeof hostedLoopFactory) => { hostedLoopFactory = fn; },
      setIgnoreHostedSigterm: (val: boolean) => { ignoreHostedSigterm = val; }
    };
  };

  // Test 1: Two overlapping first starts, the first held before clone preparation.
  it("serializes two overlapping first starts so one prepares and hosts while the second joins", async () => {
    const f = setup();
    const h = createHostedHarness();
    let preparations = 0;
    let enteredFirstFetch!: () => void;
    const firstFetchReached = new Promise<void>((r) => { enteredFirstFetch = r; });
    let releaseFirstFetch!: () => void;
    const firstFetchGate = new Promise<void>((r) => { releaseFirstFetch = r; });
    let finishCoordinator!: () => void;
    const coordinatorGate = new Promise<void>((r) => { finishCoordinator = r; });

    h.setHostedLoopFactory((paths) => ({
      ...h.makeRestoreLoop(paths, { openViewsOnRestore: false }),
      run: async (signal?: AbortSignal) => {
        await Promise.race([
          coordinatorGate,
          new Promise<void>((r) => signal?.addEventListener("abort", () => r(), { once: true }))
        ]);
      }
    }));

    const pid1 = h.allocPid("coord-start-1");
    const pid2 = h.allocPid("coord-start-2");

    const startArgs = ["1", "--profile", "solo", "--agents", "claude", "--config", f.configPath, "--coord-runtime", f.runtime];
    const firstRunner: ProcessRunner = async (argv) => {
      if (argv[0] === "gh") {
        enteredFirstFetch();
        await firstFetchGate;
      }
      return successfulStartGit(argv);
    };

    const firstStart = runCli(startArgs, {
      io: { stdout: () => undefined, stderr: () => undefined },
      terminalBackend: h.backend,
      claimDeps: h.depsFor(pid1, "coord-start-1"),
      signalProcess: h.signalProcess,
      processRunner: firstRunner,
      startEffects: async (input) => {
        preparations += 1;
        return h.makeDefaultStartEffects()(input);
      },
      makeRunLoop: h.makeRestoreLoop
    });

    await firstFetchReached;

    // Launch the second overlapping `coord 1` while the first is held before clone preparation.
    let secondPrepared = 0;
    let secondFollowReleased!: () => void;
    const secondFollowGate = new Promise<void>((r) => { secondFollowReleased = r; });
    let followCount = 0;
    h.setOnFollowConsole(async () => {
      followCount += 1;
      await secondFollowGate;
      return { status: "detached", exitCode: 0 };
    });

    const ttyIn = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => undefined });
    const ttyOut = Object.assign(new PassThrough(), { isTTY: true, columns: 80 });

    const secondStart = runCli(startArgs, {
      io: { stdout: () => undefined, stderr: () => undefined },
      terminal: { input: ttyIn, output: ttyOut },
      terminalBackend: h.backend,
      claimDeps: h.depsFor(pid2, "coord-start-2"),
      signalProcess: h.signalProcess,
      processRunner: async () => {
        throw new Error("second start must join, never fetch or prepare");
      },
      startEffects: async () => {
        secondPrepared += 1;
        return { cleanup: async () => undefined };
      },
      makeRunLoop: h.makeRestoreLoop
    });

    // Give secondStart a moment to observe pid1's start claim and wait behind it.
    await new Promise((r) => setTimeout(r, 40));
    expect(preparations).toBe(0);
    expect(secondPrepared).toBe(0);

    // Release the first start so it prepares once and hands over to one hosted coordinator.
    releaseFirstFetch();
    await expect.poll(() => h.hostedRuns.length, { timeout: 4000 }).toBe(1);
    await expect.poll(() => followCount, { timeout: 4000 }).toBe(1); // secondStart joined via followConsole!

    const paths = issueRuntimePaths(f.runtime, 1);
    const savedStartBeforeSecondEnds = readFileSync(paths.start, "utf8");
    const savedCursorsBeforeSecondEnds = readFileSync(paths.cursors, "utf8");

    // End the second caller first: winner's state and single live coordinator stay completely intact.
    secondFollowReleased();
    expect(await secondStart).toBe(0);
    h.liveProcesses.delete(pid2);

    expect(preparations).toBe(1);
    expect(secondPrepared).toBe(0);
    expect(h.hostedRuns).toHaveLength(1);
    expect(inspectIssueClaims(f.runtime, 1, h.depsFor(pid1)).coordinator?.pid).toBe(h.hostedRuns[0]!.pid);
    expect(readFileSync(paths.start, "utf8")).toBe(savedStartBeforeSecondEnds);
    expect(readFileSync(paths.cursors, "utf8")).toBe(savedCursorsBeforeSecondEnds);

    finishCoordinator();
    expect(await firstStart).toBe(0);
    h.liveProcesses.delete(pid1);
  });

  // Test 2: Claims race over a dead record, reused PID with different command, and resume --run beside live coordinator.
  it("preserves a successor's live claim across a delayed claimant, ignores a reused PID running another command, and guards resume --run", async () => {
    const workspaceRoot = mkdtempSync(join(tmpdir(), "coord-claims-test-"));
    roots.push(workspaceRoot);
    const claimsDir = coordinatorClaimsDir(workspaceRoot);
    mkdirSync(claimsDir, { recursive: true, mode: 0o700 });

    // Seed a dead record for issue 1.
    const deadRecordPath = join(claimsDir, `issue-1-${"0".repeat(32)}.json`);
    atomicWriteJson(claimsDir, deadRecordPath, {
      version: 1,
      scope: "issue",
      issue: 1,
      pid: 91_001,
      command: "node coord run --issue 1",
      token: "0".repeat(32),
      purpose: "coordinator",
      owner: true,
      pane: "%0",
      createdAt: "2026-08-11T12:00:00.000Z"
    });

    const live = new Map<number, string>([
      [91_002, "node coord start 1 (delayed)"],
      [91_003, "node coord start 1 (winner)"]
    ]);
    let pausedReached!: () => void;
    const pausedPromise = new Promise<void>((r) => { pausedReached = r; });
    let releaseDelayed!: () => void;
    const delayedGate = new Promise<void>((r) => { releaseDelayed = r; });
    let pausedOnce = false;

    // Delayed claimant reads the dead record and pauses before unlinking or finalizing ownership.
    const delayedAttempt = acquireCoordinatorClaim({
      workspaceRoot,
      scope: { kind: "issue", issue: 1 },
      purpose: "start",
      deps: {
        pid: 91_002,
        command: live.get(91_002)!,
        isPidAlive: (p) => live.has(p),
        readCommand: (p) => live.get(p) ?? null,
        sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))),
        onAfterInspectDead: async () => {
          if (!pausedOnce) {
            pausedOnce = true;
            pausedReached();
            await delayedGate;
          }
        }
      }
    });

    await pausedPromise;

    // Meanwhile, another start removes the dead record and becomes the live owner.
    const winner = await acquireCoordinatorClaim({
      workspaceRoot,
      scope: { kind: "issue", issue: 1 },
      purpose: "coordinator",
      pane: "%5",
      deps: {
        pid: 91_003,
        command: live.get(91_003)!,
        isPidAlive: (p) => live.has(p),
        readCommand: (p) => live.get(p) ?? null
      }
    });
    expect(winner.status).toBe("claimed");
    if (winner.status !== "claimed") throw new Error("expected winner to claim");

    // Resume the delayed claimant: it withdraws, removes its own record, and leaves the winner's live record intact!
    releaseDelayed();
    const delayedOutcome = await delayedAttempt;
    expect(delayedOutcome.status).toBe("occupied");
    if (delayedOutcome.status === "occupied") {
      expect(delayedOutcome.owner.pid).toBe(91_003);
      expect(delayedOutcome.owner.token).toBe(winner.handle.record.token);
    }
    expect(existsSync(winner.handle.path)).toBe(true);
    expect(readdirSync(claimsDir)).toEqual([winner.handle.path.split("/").at(-1)!]);
    winner.handle.release();

    // A live PID running a different command (e.g. reused after reboot) does not block.
    const reusedRecordPath = join(claimsDir, `issue-1-${"f".repeat(32)}.json`);
    atomicWriteJson(claimsDir, reusedRecordPath, {
      version: 1,
      scope: "issue",
      issue: 1,
      pid: 91_004,
      command: "node coord run --issue 1",
      token: "f".repeat(32),
      purpose: "coordinator",
      owner: true,
      pane: "%1",
      createdAt: "2026-08-11T12:00:00.000Z"
    });
    live.set(91_004, "/usr/sbin/syslogd -n");
    live.set(91_005, "node coord run --issue 1");

    const afterReboot = await acquireCoordinatorClaim({
      workspaceRoot,
      scope: { kind: "issue", issue: 1 },
      purpose: "coordinator",
      deps: {
        pid: 91_005,
        command: live.get(91_005)!,
        isPidAlive: (p) => live.has(p),
        readCommand: (p) => live.get(p) ?? null
      }
    });
    expect(afterReboot.status).toBe("claimed");
    if (afterReboot.status === "claimed") afterReboot.handle.release();

    // `coord resume --run` beside a live coordinator changes no pause or hold.
    const { fixture: soloFix, paths, args } = await pausedSoloIssue();
    mutateCursorsState(paths, (current) =>
      cursorsStateSchema.parse({
        ...current,
        paused: true,
        manualPaused: true,
        holds: [
          {
            id: "40000000-0000-4000-8000-000000000001",
            agent: "codex",
            actionId: actionIdFor("codex"),
            sessionId: null,
            reason: "delivery-uncertain",
            evidenceId: "ev-1",
            observedAt: current.updatedAt,
            resetsAt: null,
            confidence: "unknown",
            retryOwner: "owner"
          }
        ]
      })
    );
    const savedCursors = readFileSync(paths.cursors, "utf8");
    const liveCoord = await acquireCoordinatorClaim({
      workspaceRoot: soloFix.runtime,
      scope: { kind: "issue", issue: 1 },
      purpose: "coordinator",
      pane: "%2",
      deps: {
        pid: 91_006,
        command: "coord-live",
        isPidAlive: (p) => p === 91_006 || p === 91_007,
        readCommand: (p) => (p === 91_006 ? "coord-live" : "coord-resume")
      }
    });
    expect(liveCoord.status).toBe("claimed");
    try {
      const errs: string[] = [];
      const code = await runCli(["resume", "--issue", "1", "--coord-runtime", args[3]!, "--hold", "40000000-0000-4000-8000-000000000001", "--run"], {
        io: { stdout: () => undefined, stderr: (m) => errs.push(m) },
        claimDeps: {
          pid: 91_007,
          command: "coord-resume",
          isPidAlive: (p) => p === 91_006 || p === 91_007,
          readCommand: (p) => (p === 91_006 ? "coord-live" : "coord-resume")
        }
      });
      expect(code).toBe(2);
      expect(errs.join("")).toContain("without `--run`");
      expect(readFileSync(paths.cursors, "utf8")).toBe(savedCursors);
    } finally {
      if (liveCoord.status === "claimed") liveCoord.handle.release();
    }
  });

  // Test 3: Owner UI none (with and without terminal) returns exit code, streams log when redirected,
  //         cleans in exact order (stopAgents -> clones -> detachIssue finish:true), and cleans nothing on abandon.
  it("runs hosted under owner-ui none with or without a TTY, streams the log, tears down in order on completion, and cleans nothing on abandon", async () => {
    const product = seedTrackingRef(makeLocalProduct(), "https://github.com/example/myserver.git");
    productFixtures.push(product);
    const declarePath = writeDeclaration(product.workspaceRoot, {
      ownerUi: "none",
      checks: [{ name: "test", argv: ["true"] }],
      verify: { precommit: [{ name: "ok", argv: ["true"] }], prepush: [] }
    });
    expect(
      await runCli(
        [
          "install",
          "--product", product.productRoot,
          "--coord-runtime", product.coordRoot,
          "--agents", "claude",
          "--profile", "solo",
          "--base-branch", "main",
          "--declare", declarePath
        ],
        { home: null, processRunner: resolvableStartGit, io: { stdout: () => undefined } }
      )
    ).toBe(0);
    const clone = join(product.workspaceRoot, "myserver-claude");
    const wsRoot = product.coordRoot;
    const configPath = join(wsRoot, "config.json");
    const realHead = fixtureGit(product.productRoot, "rev-parse", "HEAD");
    const productRunner: ProcessRunner = async (argv, cwd) =>
      argv.includes("ls-remote")
        ? { exitCode: 0, stdout: `${realHead}\trefs/heads/main\n`, stderr: "" }
        : resolvableStartGit(argv, cwd);

    // 1. Redirected run (no TTY) completing cleanly: streams log to stdout, returns 0,
    //    and runs stopAgents -> makeAgentClonesBaseReady -> detachIssue(finish: true) in that exact order!
    const h1 = createHostedHarness();
    const order: string[] = [];
    h1.setOnStopAgents((_issue, agents) => {
      const branch = fixtureGit(agents[0]!.root, "rev-parse", "--abbrev-ref", "HEAD");
      order.push(`stopAgents:${branch}`);
    });
    h1.setOnDetachIssue((input) => {
      const branch = fixtureGit(clone, "rev-parse", "--abbrev-ref", "HEAD");
      order.push(`detachIssue:${branch}:finish=${String(input.finish)}`);
    });
    h1.setHostedLoopFactory((paths) => ({
      ...h1.makeRestoreLoop(paths, { openViewsOnRestore: false }),
      run: async () => {
        mutateCursorsState(paths, (c) => cursorsStateSchema.parse({ ...c, completed: true }));
      }
    }));

    const redirectedOut: string[] = [];
    const callerPid1 = h1.allocPid("caller-1");
    const code1 = await runCli(["1", "--owner-ui", "none", "--config", configPath, "--coord-runtime", wsRoot], {
      io: { stdout: (m) => redirectedOut.push(m), stderr: () => undefined },
      terminalBackend: h1.backend,
      claimDeps: h1.depsFor(callerPid1, "caller-1"),
      signalProcess: h1.signalProcess,
      processRunner: productRunner,
      startEffects: h1.makeDefaultStartEffects(),
      makeRunLoop: h1.makeRestoreLoop
    });
    h1.liveProcesses.delete(callerPid1);
    expect(code1).toBe(0);
    expect(redirectedOut.join("")).toContain("Clone readiness:");
    expect(redirectedOut.join("")).toContain("Issue 1 complete.");
    expect(order).toEqual([
      "stopAgents:issue-1/claude",
      "detachIssue:main:finish=true"
    ]);

    // 2. TTY run under owner-ui none where clone readiness refuses (unrelated untracked dirty file on another branch)
    //    returns exit code 1, and an abandoned issue (issue 3) cleans nothing!
    const h2 = createHostedHarness();
    h2.setHostedLoopFactory((paths) => ({
      ...h2.makeRestoreLoop(paths, { openViewsOnRestore: false }),
      run: async () => {
        // Put unrelated branch + dirty file in clone so clone readiness refuses with exit code 1.
        fixtureGit(clone, "checkout", "-qb", "claude/scratch-wip");
        writeFileSync(join(clone, "wip.txt"), "uncommitted scratch\n");
        mutateCursorsState(paths, (c) => cursorsStateSchema.parse({ ...c, completed: true }));
      }
    }));
    const ttyIn = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => undefined });
    const ttyOut = Object.assign(new PassThrough(), { isTTY: true, columns: 80 });
    const ttyPrinted: string[] = [];
    const callerPid2 = h2.allocPid("caller-2");
    const code2 = await runCli(["2", "--owner-ui", "none", "--config", configPath, "--coord-runtime", wsRoot], {
      io: { stdout: (m) => ttyPrinted.push(m), stderr: () => undefined },
      terminal: { input: ttyIn, output: ttyOut },
      terminalBackend: h2.backend,
      claimDeps: h2.depsFor(callerPid2, "caller-2"),
      signalProcess: h2.signalProcess,
      processRunner: productRunner,
      startEffects: h2.makeDefaultStartEffects(),
      makeRunLoop: h2.makeRestoreLoop
    });
    h2.liveProcesses.delete(callerPid2);
    expect(code2).toBe(1);
    expect(ttyPrinted.join("")).toContain("Issue 2 complete.");

    // Reset clone back to main before testing abandon on issue 3.
    rmSync(join(clone, "wip.txt"), { force: true });
    fixtureGit(clone, "checkout", "-q", "main");

    const h3 = createHostedHarness();
    let stopCalledOnAbandon = false;
    h3.setOnStopAgents(() => { stopCalledOnAbandon = true; });
    h3.setHostedLoopFactory((paths) => ({
      ...h3.makeRestoreLoop(paths, { openViewsOnRestore: false }),
      run: async () => {
        mutateCursorsState(paths, (c) => cursorsStateSchema.parse({ ...c, abandoned: true }));
      }
    }));
    const callerPid3 = h3.allocPid("caller-3");
    const code3 = await runCli(["3", "--owner-ui", "none", "--config", configPath, "--coord-runtime", wsRoot], {
      io: { stdout: () => undefined, stderr: () => undefined },
      terminalBackend: h3.backend,
      claimDeps: h3.depsFor(callerPid3, "caller-3"),
      signalProcess: h3.signalProcess,
      processRunner: productRunner,
      startEffects: h3.makeDefaultStartEffects(),
      makeRunLoop: h3.makeRestoreLoop
    });
    h3.liveProcesses.delete(callerPid3);
    expect(code3).toBe(0);
    expect(stopCalledOnAbandon).toBe(false);
    expect(h3.detachCalls).toEqual([]);
    expect(fixtureGit(clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("issue-3/claude");
  });

  // Test 4: detach during run (slow timeout vs clean stop), missing session / missing control window resume,
  //         and detach after completion vs automatic completion finish flag.
  it("detaches a live or completed issue without finish, refuses when slow to stop, and recreates or repairs missing control/session once", async () => {
    const f = setup();
    const h = createHostedHarness();
    let finishLoop!: () => void;
    let loopGate = new Promise<void>((r) => { finishLoop = r; });

    h.setHostedLoopFactory((paths) => ({
      ...h.makeRestoreLoop(paths, { openViewsOnRestore: false }),
      run: async (signal?: AbortSignal) => {
        await Promise.race([
          loopGate,
          new Promise<void>((r) => signal?.addEventListener("abort", () => r(), { once: true }))
        ]);
      }
    }));

    // Let caller detach as soon as the hosted coordinator is live.
    h.setOnFollowConsole(async () => ({ status: "detached", exitCode: 0 }));
    const ttyIn = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => undefined });
    const ttyOut = Object.assign(new PassThrough(), { isTTY: true, columns: 80 });
    const commonArgs = ["--config", f.configPath, "--coord-runtime", f.runtime];

    const startPid = h.allocPid("coord-1");
    expect(
      await runCli(["1", ...commonArgs], {
        io: { stdout: () => undefined, stderr: () => undefined },
        terminal: { input: ttyIn, output: ttyOut },
        terminalBackend: h.backend,
        claimDeps: h.depsFor(startPid, "coord-1"),
        signalProcess: h.signalProcess,
        processRunner: successfulStartGit,
        startEffects: h.makeDefaultStartEffects(),
        makeRunLoop: h.makeRestoreLoop
      })
    ).toBe(0);
    h.liveProcesses.delete(startPid);
    expect(h.hostedRuns).toHaveLength(1);
    const firstCoordPid = h.hostedRuns[0]!.pid;
    expect(h.openViewsCalls).toHaveLength(1);

    // 1. Slow coordinator that ignores SIGTERM across detachTimeoutMs: detach closes nothing and returns 1.
    h.setIgnoreHostedSigterm(true);
    const slowErrs: string[] = [];
    const detachSlowPid = h.allocPid("detach-slow");
    expect(
      await runCli(["detach", "1", ...commonArgs], {
        io: { stdout: () => undefined, stderr: (m) => slowErrs.push(m) },
        terminalBackend: h.backend,
        claimDeps: h.depsFor(detachSlowPid, "detach-slow"),
        signalProcess: h.signalProcess,
        detachTimeoutMs: 60
      })
    ).toBe(1);
    h.liveProcesses.delete(detachSlowPid);
    expect(slowErrs.join("")).toContain(String(firstCoordPid));
    expect(slowErrs.join("")).toContain("Nothing was closed");
    expect(h.detachCalls).toEqual([]);
    expect(h.sessions.has("coord-1")).toBe(true);

    // 2. Clean detach during run: sends SIGTERM, stops coordinator, removes session, and passes no `finish`.
    h.setIgnoreHostedSigterm(false);
    const detachPid = h.allocPid("detach-ok");
    expect(
      await runCli(["detach", "1", ...commonArgs], {
        io: { stdout: () => undefined, stderr: () => undefined },
        terminalBackend: h.backend,
        claimDeps: h.depsFor(detachPid, "detach-ok"),
        signalProcess: h.signalProcess,
        detachTimeoutMs: 2_000
      })
    ).toBe(0);
    h.liveProcesses.delete(detachPid);
    expect(h.sessions.has("coord-1")).toBe(false);
    expect(h.detachCalls).toEqual([{ issue: 1, finish: undefined, dryRun: false }]);

    // Drop `cursor` from saved activeRoster so resume must use only saved activeRoster (`["codex", "claude"]`).
    const paths = issueRuntimePaths(f.runtime, 1);
    mutateCursorsState(paths, (c) =>
      cursorsStateSchema.parse({ ...c, activeRoster: ["codex", "claude"], droppedAgents: ["cursor"] })
    );

    // 3. Resume when session is completely missing from fake backend: recreates with activeRoster, opens views ONCE, leaves 1 coordinator.
    h.openViewsCalls.length = 0;
    loopGate = new Promise<void>((r) => { finishLoop = r; });
    const resumePid1 = h.allocPid("resume-1");
    expect(
      await runCli(["1", ...commonArgs], {
        io: { stdout: () => undefined, stderr: () => undefined },
        terminal: { input: ttyIn, output: ttyOut },
        terminalBackend: h.backend,
        claimDeps: h.depsFor(resumePid1, "resume-1"),
        signalProcess: h.signalProcess,
        makeRunLoop: h.makeRestoreLoop
      })
    ).toBe(0);
    h.liveProcesses.delete(resumePid1);
    expect(h.sessions.get("coord-1")).toEqual(new Set(["control", "codex", "claude"]));
    expect(h.openViewsCalls).toEqual([{ key: 1, agents: ["codex", "claude"] }]);
    expect(inspectIssueClaims(f.runtime, 1, h.depsFor(resumePid1)).coordinator).not.toBeNull();

    // 4. Stop that coordinator and remove ONLY the `control` window while `codex` and `claude` survive:
    //    `coord 1` repairs `control`, opens views once, and hosts one coordinator!
    finishLoop();
    await h.hostedRuns.at(-1)!.promise;
    h.sessions.get("coord-1")!.delete("control");
    h.openViewsCalls.length = 0;
    h.events.length = 0;

    let completeOnRun = false;
    h.setHostedLoopFactory((p) => ({
      ...h.makeRestoreLoop(p, { openViewsOnRestore: false }),
      run: async () => {
        if (completeOnRun) {
          mutateCursorsState(p, (c) => cursorsStateSchema.parse({ ...c, completed: true }));
        }
      }
    }));
    // Wait for coordinator completion on this run so automatic completion calls `detachIssue({ finish: true })`.
    h.setOnFollowConsole(undefined);
    completeOnRun = true;

    const resumePid2 = h.allocPid("resume-no-control");
    expect(
      await runCli(["1", ...commonArgs], {
        io: { stdout: () => undefined, stderr: () => undefined },
        terminalBackend: h.backend,
        claimDeps: h.depsFor(resumePid2, "resume-no-control"),
        signalProcess: h.signalProcess,
        makeRunLoop: h.makeRestoreLoop
      })
    ).toBe(0);
    h.liveProcesses.delete(resumePid2);
    expect(h.events).toContain("repair-control:coord-1");
    expect(h.openViewsCalls).toEqual([{ key: 1, agents: ["codex", "claude"] }]);
    expect(h.detachCalls.at(-1)).toEqual({ issue: 1, finish: true, dryRun: undefined });

    // 5. Explicit `detach` AFTER completion still revokes without `finish`.
    const postCompleteDetachPid = h.allocPid("detach-after-complete");
    expect(
      await runCli(["detach", "1", ...commonArgs], {
        io: { stdout: () => undefined, stderr: () => undefined },
        terminalBackend: h.backend,
        claimDeps: h.depsFor(postCompleteDetachPid, "detach-after-complete"),
        signalProcess: h.signalProcess
      })
    ).toBe(0);
    h.liveProcesses.delete(postCompleteDetachPid);
    expect(h.detachCalls.at(-1)).toEqual({ issue: 1, finish: undefined, dryRun: false });
  });

  // Test 5: wipe-issue and uninstall claim exclusion, refusal beside a live coordinator (even mid-teardown),
  //         open log fd surviving an immediate post-exit wipe, and dry-run taking no claim.
  it("excludes starts during wipe-issue and uninstall, refuses beside a live coordinator, keeps caller log across immediate wipe, and leaves dry-runs side-effect-free", async () => {
    ensureBuilt();
    const product = seedTrackingRef(makeLocalProduct(), "https://github.com/example/myserver.git");
    productFixtures.push(product);
    const declarePath = writeDeclaration(product.workspaceRoot, {
      ownerUi: "none",
      checks: [{ name: "test", argv: ["true"] }],
      verify: { precommit: [{ name: "ok", argv: ["true"] }], prepush: [] }
    });
    expect(
      await runCli(
        [
          "install",
          "--product", product.productRoot,
          "--coord-runtime", product.coordRoot,
          "--agents", "claude",
          "--profile", "solo",
          "--base-branch", "main",
          "--declare", declarePath
        ],
        { home: null, processRunner: resolvableStartGit, io: { stdout: () => undefined } }
      )
    ).toBe(0);
    const clone = join(product.workspaceRoot, "myserver-claude");
    const wsRoot = product.coordRoot;
    const configPath = join(wsRoot, "config.json");
    const realHead = fixtureGit(product.productRoot, "rev-parse", "HEAD");
    const productRunner: ProcessRunner = async (argv, cwd) =>
      argv.includes("ls-remote")
        ? { exitCode: 0, stdout: `${realHead}\trefs/heads/main\n`, stderr: "" }
        : resolvableStartGit(argv, cwd);

    // 1. Hold `wipe-issue` right after it acquires its claim (inside `detachIssue`):
    //    competing `coord 1` is refused and changes no clone; teardown leaves no claim record behind.
    const hw = createHostedHarness();
    let enteredWipeDetach!: () => void;
    const wipeHeld = new Promise<void>((r) => { enteredWipeDetach = r; });
    let releaseWipeDetach!: () => void;
    const wipeGate = new Promise<void>((r) => { releaseWipeDetach = r; });
    hw.setOnDetachIssue(async () => {
      enteredWipeDetach();
      await wipeGate;
    });

    const wipePid = hw.allocPid("wipe-1");
    const wipePromise = runCli(["wipe-issue", "1", "--config", configPath, "--coord-runtime", wsRoot], {
      io: { stdout: () => undefined, stderr: () => undefined },
      terminalBackend: hw.backend,
      claimDeps: hw.depsFor(wipePid, "wipe-1")
    });
    await wipeHeld;

    const competingErrs: string[] = [];
    const competingPid = hw.allocPid("competing-start");
    const competingCode = await runCli(["1", "--config", configPath, "--coord-runtime", wsRoot], {
      io: { stdout: () => undefined, stderr: (m) => competingErrs.push(m) },
      terminalBackend: hw.backend,
      claimDeps: hw.depsFor(competingPid, "competing-start"),
      processRunner: async () => {
        throw new Error("competing start must not prepare clones");
      }
    });
    hw.liveProcesses.delete(competingPid);
    expect(competingCode).toBe(2);
    expect(competingErrs.join("")).toContain("is busy (wipe");
    expect(fixtureGit(clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");

    releaseWipeDetach();
    expect(await wipePromise).toBe(0);
    hw.liveProcesses.delete(wipePid);
    const claimsDir = coordinatorClaimsDir(wsRoot);
    expect(!existsSync(claimsDir) || readdirSync(claimsDir).length === 0).toBe(true);

    // 2. Start a live coordinator and hold it AFTER writing its completion result & exit code to the log,
    //    BEFORE removing the session (`onDetachIssue`): both `wipe-issue` and `uninstall` refuse naming
    //    `coord detach 1` while its claim survives; dry-run changes nothing; and once it exits, an immediate
    //    `wipe-issue` before the caller's next follower poll still lets the caller read the result and exit 0!
    const hc = createHostedHarness();
    let enteredTeardownDetach!: () => void;
    const teardownHeld = new Promise<void>((r) => { enteredTeardownDetach = r; });
    let releaseTeardownDetach!: () => void;
    const teardownGate = new Promise<void>((r) => { releaseTeardownDetach = r; });
    let pauseTeardown = true;
    hc.setOnDetachIssue(async (input) => {
      if (pauseTeardown && input.finish) {
        pauseTeardown = false;
        enteredTeardownDetach();
        await teardownGate;
      }
    });
    hc.setHostedLoopFactory((p) => ({
      ...hc.makeRestoreLoop(p, { openViewsOnRestore: false }),
      run: async () => {
        mutateCursorsState(p, (c) => cursorsStateSchema.parse({ ...c, completed: true }));
      }
    }));

    // Slow the caller's follower poll slightly after teardown releases so `wipe-issue` runs first!
    let delayFollowerAfterExit = false;
    let releaseFollowerAfterWipe!: () => void;
    const followerAfterWipeGate = new Promise<void>((r) => { releaseFollowerAfterWipe = r; });
    const callerPid = hc.allocPid("caller-follow");
    const callerDeps: ClaimDeps = {
      ...hc.depsFor(callerPid, "caller-follow"),
      sleep: async (ms) => {
        if (delayFollowerAfterExit) {
          await followerAfterWipeGate;
          return;
        }
        await new Promise((r) => setTimeout(r, Math.min(ms, 15)));
      }
    };

    const callerOut: string[] = [];
    const callerPromise = runCli(["1", "--owner-ui", "none", "--config", configPath, "--coord-runtime", wsRoot], {
      io: { stdout: (m) => callerOut.push(m), stderr: () => undefined },
      terminalBackend: hc.backend,
      claimDeps: callerDeps,
      signalProcess: hc.signalProcess,
      processRunner: productRunner,
      startEffects: hc.makeDefaultStartEffects(),
      makeRunLoop: hc.makeRestoreLoop
    });

    await teardownHeld;
    const coordClaimBefore = inspectIssueClaims(wsRoot, 1, hc.depsFor(callerPid)).coordinator;
    expect(coordClaimBefore).not.toBeNull();

    // Both `wipe-issue` and `uninstall` refuse while the coordinator has written its result but not exited!
    const refuseWipeErr: string[] = [];
    const rwPid = hc.allocPid("refuse-wipe");
    expect(
      await runCli(["wipe-issue", "1", "--config", configPath, "--coord-runtime", wsRoot], {
        io: { stdout: () => undefined, stderr: (m) => refuseWipeErr.push(m) },
        terminalBackend: hc.backend,
        claimDeps: hc.depsFor(rwPid, "refuse-wipe")
      })
    ).toBe(2);
    hc.liveProcesses.delete(rwPid);
    expect(refuseWipeErr.join("")).toContain("coord detach 1");

    const refuseUninstErr: string[] = [];
    const ruPid = hc.allocPid("refuse-uninst");
    expect(
      await runCli(["uninstall", "--product", product.productRoot, "--coord-runtime", product.coordRoot], {
        io: { stdout: () => undefined, stderr: (m) => refuseUninstErr.push(m) },
        terminalBackend: hc.backend,
        claimDeps: hc.depsFor(ruPid, "refuse-uninst")
      })
    ).toBe(2);
    hc.liveProcesses.delete(ruPid);
    expect(refuseUninstErr.join("")).toContain("coord detach 1");
    expect(existsSync(join(claimsDir, `issue-1-${coordClaimBefore!.token}.json`))).toBe(true);

    // Dry runs take no claim and change nothing even while live!
    expect(
      await runCli(["wipe-issue", "1", "--dry-run", "--config", configPath, "--coord-runtime", wsRoot], {
        io: { stdout: () => undefined, stderr: () => undefined },
        terminalBackend: hc.backend,
        claimDeps: hc.depsFor(rwPid, "dry-wipe")
      })
    ).toBe(0);
    expect(
      await runCli(["uninstall", "--dry-run", "--product", product.productRoot, "--coord-runtime", product.coordRoot], {
        io: { stdout: () => undefined, stderr: () => undefined },
        terminalBackend: hc.backend,
        claimDeps: hc.depsFor(ruPid, "dry-uninst")
      })
    ).toBe(0);
    expect(existsSync(configPath)).toBe(true);

    // Hold the caller's follower loop, let the coordinator finish exiting, and run `wipe-issue` IMMEDIATELY
    // (removing `issue-1/` and `coordinator.log` from disk before the caller reads the end of the log!).
    delayFollowerAfterExit = true;
    releaseTeardownDetach();
    await hc.hostedRuns[0]!.promise;

    const afterWipePid = hc.allocPid("wipe-after");
    expect(
      await runCli(["wipe-issue", "1", "--config", configPath, "--coord-runtime", wsRoot], {
        io: { stdout: () => undefined, stderr: () => undefined },
        terminalBackend: hc.backend,
        claimDeps: hc.depsFor(afterWipePid, "wipe-after")
      })
    ).toBe(0);
    hc.liveProcesses.delete(afterWipePid);
    expect(existsSync(issueRuntimePaths(wsRoot, 1).issueRoot)).toBe(false);

    // Release the waiting caller: its already-open log file descriptor still reads the result and exit code 0!
    delayFollowerAfterExit = false;
    releaseFollowerAfterWipe();
    expect(await callerPromise).toBe(0);
    hc.liveProcesses.delete(callerPid);
    expect(callerOut.join("")).toContain("Issue 1 complete.");

    // 3. `uninstall` held after taking its workspace claim refuses a competing real `coord 1` start,
    //    deletes config before releasing, and leaves no claim record or `coordinators/` directory behind.
    let competingSubprocessResult: { status: number | null; stderr: string } | null = null;
    const hu = createHostedHarness();
    hu.setOnDetachAllSync(() => {
      const spawned = spawnSync(
        process.execPath,
        [join(repoRoot, "dist/main.js"), "1", "--config", configPath, "--coord-runtime", wsRoot],
        { encoding: "utf8" }
      );
      competingSubprocessResult = { status: spawned.status, stderr: spawned.stderr };
    });
    expect(
      await runCli(["uninstall", "--product", product.productRoot, "--coord-runtime", product.coordRoot], {
        io: { stdout: () => undefined, stderr: () => undefined },
        terminalBackend: hu.backend
      })
    ).toBe(0);
    expect(competingSubprocessResult).not.toBeNull();
    expect(competingSubprocessResult!.status).toBe(2);
    expect(competingSubprocessResult!.stderr).toContain("this workspace is busy (uninstall");
    expect(fixtureGit(clone, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(existsSync(configPath)).toBe(false);
    expect(existsSync(claimsDir)).toBe(false);
  });

  // Test 6: remote-host for new, running, detached, surviving-without-control, completed, SIGHUP/closed output, and manual.
  it("runs remote-host across new, running, detached, control-less, completed, SIGHUP, and manual states without opening local views", async () => {
    const product = seedTrackingRef(makeLocalProduct(), "https://github.com/example/myserver.git");
    productFixtures.push(product);
    const declarePath = writeDeclaration(product.workspaceRoot, {
      ownerUi: "none",
      checks: [{ name: "test", argv: ["true"] }],
      verify: { precommit: [{ name: "ok", argv: ["true"] }], prepush: [] }
    });
    expect(
      await runCli(
        [
          "install",
          "--product", product.productRoot,
          "--coord-runtime", product.coordRoot,
          "--agents", "claude",
          "--profile", "solo",
          "--base-branch", "main",
          "--declare", declarePath
        ],
        { home: null, processRunner: resolvableStartGit, io: { stdout: () => undefined } }
      )
    ).toBe(0);
    const wsRoot = product.coordRoot;
    const configPath = join(wsRoot, "config.json");
    const realHead = fixtureGit(product.productRoot, "rev-parse", "HEAD");
    const productRunner: ProcessRunner = async (argv, cwd) =>
      argv.includes("ls-remote")
        ? { exitCode: 0, stdout: `${realHead}\trefs/heads/main\n`, stderr: "" }
        : resolvableStartGit(argv, cwd);
    fixtureGit(product.productRoot, "config", "--local", OWNER_WORKSPACE_CONFIG_KEY, configPath);

    const h = createHostedHarness();
    const gates = new Map<number, () => void>();
    h.setHostedLoopFactory((paths) => ({
      ...h.makeRestoreLoop(paths, { openViewsOnRestore: false }),
      run: async (signal?: AbortSignal) => {
        await new Promise<void>((resolveRun) => {
          gates.set(paths.issue, resolveRun);
          signal?.addEventListener("abort", () => resolveRun(), { once: true });
        });
      }
    }));

    const encodePayload = (key: string) =>
      Buffer.from(JSON.stringify({ key, repository: product.productRoot }), "utf8").toString("base64url");

    const invokeRemoteHost = async (key: string, throwAndHup = false) => {
      let stdout = "";
      let stderr = "";
      let firedHup = false;
      const callerPid = h.allocPid(`rh-${key}`);
      try {
        const code = await runCli(["remote-host", encodePayload(key)], {
          io: {
            env: { ...process.env, HOME: product.workspaceRoot },
            cwd: product.workspaceRoot,
            stdout: (m) => { stdout += m; },
            stderr: (m) => {
              if (throwAndHup) {
                if (!firedHup) {
                  firedHup = true;
                  process.emit("SIGHUP", "SIGHUP");
                }
                throw new Error("EPIPE: broken ssh pipe");
              }
              stderr += m;
            }
          },
          terminalBackend: h.backend,
          claimDeps: h.depsFor(callerPid, `rh-${key}`),
          signalProcess: h.signalProcess,
          processRunner: productRunner,
          startEffects: h.makeDefaultStartEffects(),
          makeRunLoop: h.makeRestoreLoop
        });
        return { code, stdout, stderr };
      } finally {
        h.liveProcesses.delete(callerPid);
      }
    };

    const linkRegex = /^coord-link: http:\/\/127\.0\.0\.1:\d+\/launch\/[0-9a-f]{64}\n$/;

    // 1. New issue: prints one link line, opens 0 local views, no "Could not open owner views", 1 live coordinator.
    const rNew = await invokeRemoteHost("1");
    expect(rNew.code).toBe(0);
    expect(rNew.stdout).toMatch(linkRegex);
    expect(rNew.stderr).not.toContain("Could not open owner views");
    expect(h.openViewsCalls).toEqual([]);
    expect(h.hostedRuns.filter((r) => r.issue === 1)).toHaveLength(1);
    const launchesAfterNew = h.agentLaunches.get("coord-1:claude");
    expect(launchesAfterNew).toBe(1);

    // 2. Running issue: joins without starting a second coordinator or relaunching live claude.
    const rRunning = await invokeRemoteHost("1");
    expect(rRunning.code).toBe(0);
    expect(rRunning.stdout).toMatch(linkRegex);
    expect(rRunning.stderr).not.toContain("Could not open owner views");
    expect(h.hostedRuns.filter((r) => r.issue === 1)).toHaveLength(1);
    expect(h.agentLaunches.get("coord-1:claude")).toBe(1);

    // 3. Detached issue (stop coordinator + remove session): recreates session & coordinator, prints one link.
    gates.get(1)?.();
    await h.hostedRuns.at(-1)!.promise;
    h.sessions.delete("coord-1");
    const rDetached = await invokeRemoteHost("1");
    expect(rDetached.code).toBe(0);
    expect(rDetached.stdout).toMatch(linkRegex);
    expect(h.hostedRuns.filter((r) => r.issue === 1)).toHaveLength(2);
    expect(h.agentLaunches.get("coord-1:claude")).toBe(2);

    // 4. Surviving session with live `claude` agent and NO `control` window: repairs `control`, does NOT relaunch `claude`!
    gates.get(1)?.();
    await h.hostedRuns.at(-1)!.promise;
    h.sessions.get("coord-1")!.delete("control");
    expect(h.sessions.get("coord-1")!.has("claude")).toBe(true);
    const rNoControl = await invokeRemoteHost("1");
    expect(rNoControl.code).toBe(0);
    expect(rNoControl.stdout).toMatch(linkRegex);
    expect(h.sessions.get("coord-1")!.has("control")).toBe(true);
    expect(h.agentLaunches.get("coord-1:claude")).toBe(2); // NOT relaunched!

    // 5. Completed issue (with session gone): prints one link with `completed: true` and starts no coordinator.
    gates.get(1)?.();
    await h.hostedRuns.at(-1)!.promise;
    const paths1 = issueRuntimePaths(wsRoot, 1);
    mutateCursorsState(paths1, (c) => cursorsStateSchema.parse({ ...c, completed: true }));
    h.sessions.delete("coord-1");
    const runsBeforeCompleted = h.hostedRuns.length;
    const rCompleted = await invokeRemoteHost("1");
    expect(rCompleted.code).toBe(0);
    expect(rCompleted.stdout).toMatch(linkRegex);
    expect(h.hostedRuns).toHaveLength(runsBeforeCompleted);
    expect(h.remoteLinkCalls.at(-1)).toMatchObject({ key: 1, completed: true });

    // 6. SIGHUP and closed/throwing output before handover on issue 2: coordinator still starts!
    const rHup = await invokeRemoteHost("2", true);
    expect(rHup.code).toBe(0);
    expect(inspectIssueClaims(wsRoot, 2, h.depsFor(99_999)).coordinator).not.toBeNull();
    gates.get(2)?.();
    await h.hostedRuns.at(-1)!.promise;
    h.sessions.delete("coord-2");

    // 7. Manual mode via `remote-host`: first and second runs each print 1 link, start no coordinator, and call no browser opener.
    const runsBeforeManual = h.hostedRuns.length;
    const rManual1 = await invokeRemoteHost("manual");
    expect(rManual1.code).toBe(0);
    expect(rManual1.stdout).toMatch(linkRegex);
    const manualLaunches1 = h.agentLaunches.get("coord-manual-grp:claude");
    expect(manualLaunches1).toBe(1);

    const rManual2 = await invokeRemoteHost("manual");
    expect(rManual2.code).toBe(0);
    expect(rManual2.stdout).toMatch(linkRegex);
    expect(h.agentLaunches.get("coord-manual-grp:claude")).toBe(1); // live agent not relaunched
    expect(h.hostedRuns).toHaveLength(runsBeforeManual);
    expect(h.openViewsCalls).toEqual([]);

    // Exited manual agent prints last output to stderr, no link on stdout, and returns 1.
    h.setOnConfirmLaunch(() => [
      { agentId: "claude", status: "exited", exitDescription: "status 1", lastOutput: "FATAL_MANUAL_AUTH_MISSING" }
    ]);
    const rManualFail = await invokeRemoteHost("manual");
    expect(rManualFail.code).toBe(1);
    expect(rManualFail.stdout).toBe("");
    expect(rManualFail.stderr).toContain("FATAL_MANUAL_AUTH_MISSING");
  });

  // Test 7: manual launch exit/unconfirmed returns 1 without "ready", and missing .nvmrc pin stops manual & coord N
  //         before launch using io.env.NVM_DIR (with zero caching across calls once installed).
  it("returns 1 without ready when a manual agent exits or is unconfirmed, and enforces .nvmrc via io.env.NVM_DIR without caching", async () => {
    const f = setup();
    const h = createHostedHarness();
    const commonArgs = ["--config", f.configPath, "--coord-runtime", f.runtime];

    for (const badStatus of ["exited", "unconfirmed"] as const) {
      h.setOnConfirmLaunch((_key, agents) =>
        agents.map((a, idx) =>
          idx === 0
            ? {
                agentId: a.id,
                status: badStatus,
                ...(badStatus === "exited" ? { exitDescription: "status 1" } : {}),
                lastOutput: `${badStatus}-diagnostic-line`
              }
            : { agentId: a.id, status: "running", lastOutput: "" }
        )
      );
      let out = "";
      let err = "";
      const code = await runCli(["manual", ...commonArgs], {
        io: { stdout: (m) => { out += m; }, stderr: (m) => { err += m; } },
        terminalBackend: h.backend
      });
      expect(code).toBe(1);
      expect(out).not.toContain("Manual mode ready");
      expect(err).toContain(`${badStatus}-diagnostic-line`);
      h.sessions.clear();
    }
    h.setOnConfirmLaunch(undefined);

    // Pin Node 24.9.0 in clone-codex and configure a private NVM_DIR in io.env.
    const codexClone = join(f.root, "clone-codex");
    writeFileSync(join(codexClone, ".nvmrc"), "24.9.0\n");
    const customNvm = join(f.root, "custom-nvm");
    mkdirSync(customNvm, { recursive: true });
    const installedMarker = join(customNvm, "installed-24.9.0");
    writeFileSync(
      join(customNvm, "nvm.sh"),
      `nvm() {
  if [ "$1" = "use" ]; then
    [ -f "${installedMarker}" ] && return 0
    return 3
  fi
}
`
    );
    const envWithNvm = { ...process.env, NVM_DIR: customNvm };

    // Missing pin stops `coord manual` BEFORE launching any session.
    let manualErr = "";
    expect(
      await runCli(["manual", ...commonArgs], {
        io: { env: envWithNvm, stdout: () => undefined, stderr: (m) => { manualErr += m; } },
        terminalBackend: h.backend
      })
    ).toBe(2);
    expect(manualErr).toContain("nvm install 24.9.0");
    expect(h.sessions.size).toBe(0);

    // Missing pin stops `coord 1` BEFORE fetching or preparing any clone.
    let startErr = "";
    const pidA = h.allocPid("pin-check-1");
    expect(
      await runCli(["1", ...commonArgs], {
        io: { env: envWithNvm, stdout: () => undefined, stderr: (m) => { startErr += m; } },
        terminalBackend: h.backend,
        claimDeps: h.depsFor(pidA, "pin-check-1"),
        processRunner: async () => {
          throw new Error("must fail before fetching issue");
        }
      })
    ).toBe(2);
    h.liveProcesses.delete(pidA);
    expect(startErr).toContain("nvm install 24.9.0");
    expect(existsSync(issueRuntimePaths(f.runtime, 1).issueRoot)).toBe(false);

    // Install 24.9.0 in customNvm: the very next `coord manual` and `coord 1` calls succeed!
    writeFileSync(installedMarker, "ok\n");
    let manualOut = "";
    expect(
      await runCli(["manual", ...commonArgs], {
        io: { env: envWithNvm, stdout: (m) => { manualOut += m; }, stderr: () => undefined },
        terminalBackend: h.backend
      })
    ).toBe(0);
    expect(manualOut).toContain("Manual mode ready");
    h.sessions.clear();

    h.setHostedLoopFactory((paths) => ({
      ...h.makeRestoreLoop(paths, { openViewsOnRestore: false }),
      run: async () => undefined
    }));
    const pidB = h.allocPid("pin-ok-1");
    expect(
      await runCli(["1", ...commonArgs], {
        io: { env: envWithNvm, stdout: () => undefined, stderr: () => undefined },
        terminalBackend: h.backend,
        claimDeps: h.depsFor(pidB, "pin-ok-1"),
        signalProcess: h.signalProcess,
        processRunner: successfulStartGit,
        startEffects: h.makeDefaultStartEffects(),
        makeRunLoop: h.makeRestoreLoop
      })
    ).toBe(0);
    h.liveProcesses.delete(pidB);
  });
});
