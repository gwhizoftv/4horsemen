import { existsSync, mkdirSync, realpathSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { git } from "./support/workspaceFixture.js";
import { BareMirror } from "../src/mirror.js";
import { agentRuntimePaths } from "../src/paths.js";
import { buildOrder, CoordinatorRunLoop } from "../src/runLoop.js";
import { cursorsStateSchema, readCursorsState, readJournal, readStartState, writeCursorsState } from "../src/state.js";
import { renderIssueReport } from "../src/issueReport.js";
import { setOwnerPause } from "../src/ownerControls.js";
import { failureDiagnostics } from "../src/verificationRunner.js";
import { readAction } from "../src/action.js";
import { randomUUID } from "node:crypto";
import { hookVerificationRecorder, createVerificationIngestor, verificationMeasurement } from "../src/verificationLog.js";
import * as stateModule from "../src/state.js";
import { actionIdFor, fixture, seedPendingPublication } from "./support/runLoopFixture.js";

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
    const observe = (stepId: "R4.implement" | "R6.revise" | "R6.final-fix", productPin: string) => {
      const order = buildOrder(paths, readStartState(paths), readCursorsState(paths), "codex", stepId, stepId === "R4.implement" ? null : 1);
      return { order, observation: { agent: "codex", actionId: order.actionId, submissionSha: productPin,
        status: "satisfied" as const, outstanding: [], productPin } };
    };
    return { paths, seed, calls, loop, observe, implementationPin, consensusSha, finalSha, fail: (name: string | null) => { failing = name; } };
  };

  it.each(["pass", "different", "generic", "details", "shared", "runner"] as const)("keeps the actionable final diagnostic and routes %s baseline evidence", async mode => {
    const { seed, paths, consensusSha, finalSha } = gateFixture("local");
    const start = { ...readStartState(paths), checks: [{ name: "compile", argv: ["compile"] }] };
    const cursors = readCursorsState(paths);
    const order = { ...buildOrder(paths, start, cursors, "codex", "R7.finalize", null),
      inputs: [{ agent: "codex", commitSha: consensusSha, path: "signal", kind: "consensus" }] };
    const progress = "progress 50%\n".repeat(500);
    const logs: string[] = [];
    const decoys = [
      "[2/4] compiler error A",
      "Missing executable: /tmp/coord-loop-123/project-tool (ENOENT)",
      "ERR_PNPM_NO_SCRIPT Missing script: test:new",
      "TypeError: decoy 4 failed",
      "SyntaxError: decoy 5 failed",
      "Permission denied: decoy 6 (EACCES)",
      "Cannot find module decoy-7",
      "panic: decoy 8 unexpected state",
      "TS2304: Cannot find name decoy9"
    ];
    const timedOutPrimary = "test/prepareAgentBranch.test.ts > makeManualClonesBaseReady > refuses the whole batch on unpushed commits, dirt or a local base ahead, changing nothing";
    const timedOutSibling = "test/prepareAgentBranch.test.ts > makeManualClonesBaseReady > returns clean, published clones to base and keeps branch refs and base instructions";
    const failLine = (title: string) => `\x1b[41m\x1b[1m FAIL \x1b[22m\x1b[49m ${title}`;
    const banner = (kind: "Suites" | "Tests", count: number) => `\x1b[31m⎯⎯⎯⎯⎯⎯ Failed ${kind} ${count} ⎯⎯⎯⎯⎯⎯⎯\x1b[39m`;
    const ruler = (at: number, total: number) => `⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[${at}/${total}]⎯`;
    const runnerStdout = [
      progress,
      ...decoys,
      "⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯",
      " FAIL  test/simulated-stdout.test.ts > simulated stdout failure",
      "Error: Test timed out in 1ms.",
      ruler(1, 1)
    ].join("\n");
    const runnerStderr = [
      banner("Tests", 1),
      failLine("test/simulated-stderr.test.ts > simulated stderr failure"),
      "Error: Test timed out in 1ms.",
      ruler(1, 1),
      "ordinary stderr output between reports",
      banner("Suites", 4),
      ...[1, 2, 3, 4].flatMap((n) => [
        failLine(`test/suite-${n}.test.ts [ test/suite-${n}.test.ts ]`),
        `Error: suite ${n} failed to load`,
        ...(n < 4 ? [ruler(n, 7)] : [])
      ]),
      banner("Tests", 3),
      failLine("test/diff.test.ts > assertion with blank diff line"),
      "AssertionError: expected text to match",
      "- Expected",
      "+ Received",
      "-",
      "FAIL  test/quoted-diff.test.ts > quoted in diff",
      "Error: Test timed out in 10ms.",
      "+ extra line",
      ruler(5, 7),
      failLine(timedOutPrimary),
      failLine(timedOutSibling),
      "\x1b[31mError: Test timed out in 15000ms.\x1b[39m",
      ruler(6, 7),
      "build failed",
      banner("Tests", 1),
      failLine("test/incomplete.test.ts > incomplete trailing title"),
      ruler(1, 1)
    ].join("\r\n");
    const loop = new CoordinatorRunLoop(paths, { tmux: null, mirror: new BareMirror(paths.mirror, seed),
      log: (message) => { logs.push(message); },
      processRunner: async (_argv, cwd) => {
        const baseline = git(cwd, "rev-parse", "HEAD") === start.baselineSha;
        if (mode === "runner") {
          return baseline
            ? { exitCode: 0, stdout: " ✓ test/prepareAgentBranch.test.ts (25 tests) 2100ms\n", stderr: "" }
            : { exitCode: 1, stdout: runnerStdout, stderr: runnerStderr };
        }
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
    if (mode === "runner") {
      const ownerSummary = logs.find((line) => line.startsWith("[ACTION]")) ?? "";
      const reissuedTask = buildOrder(paths, start, cursors, "codex", "R7.finalize", null, order.actionId, result.outstanding).task;
      const expectedTimeout = `[stderr] FAIL  ${timedOutPrimary}\n[stderr] FAIL  ${timedOutSibling}\n[stderr] Error: Test timed out in 15000ms.`;
      const expectedSuite = "[stderr] FAIL  test/suite-1.test.ts [ test/suite-1.test.ts ]\n[stderr] Error: suite 1 failed to load";
      for (const surface of [ownerSummary, result.outstanding[0]!, reissuedTask]) {
        expect(surface).toContain(`${expectedTimeout}\n${expectedSuite}`);
        for (const decoy of decoys) expect(surface).not.toContain(decoy);
        expect(surface).not.toMatch(/simulated-stdout|simulated-stderr|quoted-diff|incomplete/);
      }
    } else if (mode === "shared") expect(result.finalRetry?.candidateExcerpt).toContain("TypeError: items is not iterable at {worktree}/compile.js");
    else if (mode !== "generic") expect(result.outstanding[0]).toContain("compiler error A");
    if (mode === "different") expect(result.outstanding[1]).toContain("compiler error B");
    const log = /\(log: (.*?)\)/.exec(result.outstanding[0]!)![1]!;
    expect(readFileSync(log, "utf8")).toContain(progress);
    expect(readFileSync(log, "utf8")).toContain("build failed");
    expect(readJournal(paths).filter(e => e.type === "baseline-check")).toHaveLength(1);
  });

  const finalizationTickFixture = (checks: Array<{ name: string; argv: string[] }>) => {
    const { paths, seed, consensusSha, finalSha } = gateFixture("local");
    const start = { ...readStartState(paths), profile: "solo" as const, origin: "https://github.com/example/project.git",
      prPolicy: "coord-open-unmerged" as const, checks };
    writeFileSync(paths.start, JSON.stringify(start));
    const initial = readCursorsState(paths);
    seedPendingPublication(paths, finalSha);
    const state = readCursorsState(paths);
    const agent = "codex", actionId = actionIdFor(agent);
    const signalPath = ".signals/issue-1/finalization-ready-codex.json";
    writeCursorsState(paths, cursorsStateSchema.parse({ ...state, activeRoster: [agent], publication: initial.publication,
      derived: initial.derived, accepted: [{ stepId: "R4.implement", agent, submissionSha: consensusSha, productPin: consensusSha,
        path: ".signals/issue-1/implementation-ready-codex.json", round: null, acceptedAt: state.updatedAt }],
      agents: { ...state.agents, codex: { ...state.agents.codex, actionId, stepId: "R7.finalize",
        evidenceId: "finalization-verified", status: "ordered", submissionMode: "git" } } }));
    const writeSignal = (pin: string, pretty = false) => {
      mkdirSync(join(seed, ".signals/issue-1"), { recursive: true });
      const payload = { protocolVersion: 1, issue: 1, issueSessionId: start.issueSessionId,
        agent, artifact: "finalization", consensusSha, finalSha: pin, checks: [] };
      writeFileSync(join(seed, signalPath), pretty ? `${JSON.stringify(payload, null, 2)}\n` : JSON.stringify(payload));
      git(seed, "add", signalPath);
      git(seed, "commit", "-qm", `publish finalization signal for ${pin.slice(0, 8)}`);
      return git(seed, "rev-parse", "HEAD");
    };
    const submissionSha = writeSignal(finalSha);
    git(seed, "branch", "-f", "issue-1/codex");
    const runtime = agentRuntimePaths(paths, agent);
    writeFileSync(runtime.complete, submissionSha);
    const mirror = new BareMirror(paths.mirror, seed);
    const publish = vi.spyOn(mirror, "publishBranch").mockResolvedValue();
    const open = vi.fn(async () => ({ url: "https://github.com/example/project/pull/1" }));
    return { paths, seed, start, agent, actionId, consensusSha, finalSha, submissionSha, runtime, mirror, publish, open, writeSignal };
  };

  it("pauses on a shared missing tool and publishes the original verified pin after owner repair", async () => {
    const { paths, start, finalSha, submissionSha, runtime, mirror, publish, open } = finalizationTickFixture([]);
    const tool = join(paths.issueRoot, "project-tool");
    const updatedStart = { ...start, checks: [{ name: "compile", argv: [tool] }] };
    writeFileSync(paths.start, JSON.stringify(updatedStart));
    const tick = () => new CoordinatorRunLoop(paths, { tmux: null, mirror, pullRequestOpener: open }).runTick();
    const paused = await tick();
    expect(paused.finalRetry).toMatchObject({ finalSha, submissionSha, baselineSha: updatedStart.baselineSha });
    expect(paused.paused).toBe(true);
    const report = renderIssueReport(updatedStart, paused);
    expect(report).toContain(paused.finalRetry!.baselineLog);
    expect(report).toContain(paused.finalRetry!.candidateLog);
    expect(report).toContain("coord resume");
    writeFileSync(runtime.complete, "0".repeat(40));
    await tick();
    expect(readJournal(paths).filter(e => e.type === "baseline-check")).toHaveLength(1);
    expect(publish).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    writeFileSync(tool, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    setOwnerPause(paths, false);
    const resumed = readCursorsState(paths);
    const pending = renderIssueReport(updatedStart, resumed);
    expect(pending).toContain(paused.finalRetry!.candidateLog);
    expect(pending).toContain(paused.finalRetry!.baselineLog);
    expect(pending).toContain(finalSha);
    expect(pending).toContain("verification of the approved commit is pending");
    expect(pending).not.toContain("Repair the shared failure");
    expect(renderIssueReport(updatedStart, { ...resumed, finalRetry: { ...paused.finalRetry!, actionId: actionIdFor("retired") } }))
      .not.toContain(paused.finalRetry!.candidateLog);
    const done = await tick();
    expect(done.finalRetry).toBeUndefined();
    expect(done.accepted.find(a => a.stepId === "R7.finalize")).toMatchObject({ submissionSha, productPin: finalSha });
    expect(readJournal(paths).filter(e => e.type === "final-check").map(e => e.details.exitCode)).toEqual([127, 0]);
    expect(publish).toHaveBeenCalledExactlyOnceWith(finalSha, "issue-1/codex-final");
    expect(open).toHaveBeenCalledTimes(1);
  });

  describe("Vitest failure comparison rules", () => {
    const vitestReport = (entries: Array<{ titles: string[]; body: string[] }>, footer = "", omitLastRuler = false): string => {
      const lines = [`⎯⎯⎯⎯⎯⎯ Failed Tests ${entries.reduce((n, e) => n + e.titles.length, 0)} ⎯⎯⎯⎯⎯⎯⎯`];
      entries.forEach((entry, index) => {
        for (const title of entry.titles) lines.push(` FAIL  ${title}`);
        lines.push(...entry.body);
        if (!omitLastRuler || index < entries.length - 1) {
          lines.push(`⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[${index + 1}/${entries.length}]⎯`);
        }
      });
      if (footer) lines.push(footer);
      return lines.join("\n");
    };

    const sample = (stderr: string, stdout = "", tempRoots: readonly string[] = []) =>
      failureDiagnostics({ exitCode: 1, stdout, stderr }, "/wt-a", "/wt-a", tempRoots);

    it.each([
      // Fails today, should be the same:
      {
        name: "lines shifted in stack and code frame",
        same: true,
        a: vitestReport([{
          titles: ["test/tmux.test.ts > protects control"],
          body: [
            "AssertionError: expected 1 to be 0",
            " ❯ test/tmux.test.ts:2781:24",
            "  2780|   const res = run();",
            "  2781|   expect(res.code).toBe(0);",
            "      |                    ^",
            "  2782| });"
          ]
        }]),
        b: vitestReport([{
          titles: ["test/tmux.test.ts > protects control"],
          body: [
            "AssertionError: expected 1 to be 0",
            " ❯ test/tmux.test.ts:2808:24",
            "  2807|   const other = setup();",
            "  2808|   expect(res.code).toBe(0);",
            "      |                    ^",
            "  2809| });"
          ]
        }])
      },
      {
        name: "last divider missing with different Vitest footer totals and durations",
        same: true,
        a: vitestReport(
          [{ titles: ["test/a.test.ts > case"], body: ["AssertionError: expected 1 to be 0"] }],
          " Test Files  1 failed | 10 passed (11)\n Tests  1 failed | 90 passed (91)\n Start at  11:30:12\n Duration  12.34s (tests 9.1s)\n ELIFECYCLE  Command failed with exit code 1.",
          true
        ),
        b: vitestReport(
          [{ titles: ["test/a.test.ts > case"], body: ["AssertionError: expected 1 to be 0"] }],
          " Test Files  1 failed | 12 passed (13)\n Tests  1 failed | 99 passed (100)\n Start at  11:45:01\n Duration  18.90s (tests 14.2s)\n ELIFECYCLE  Command failed with exit code 1.",
          true
        )
      },
      {
        name: "temporary folder under /tmp with changing random ending",
        same: true,
        a: vitestReport([{ titles: ["test/a.test.ts > tmp"], body: ["AssertionError: Missing /tmp/coord-loop-ygkNg7/repo/file"] }]),
        b: vitestReport([{ titles: ["test/a.test.ts > tmp"], body: ["AssertionError: Missing /tmp/coord-loop-Ab1234/repo/file"] }])
      },
      {
        name: "macOS per-user temporary folder with and without /private",
        same: true,
        a: vitestReport([{ titles: ["test/a.test.ts > mac"], body: ["AssertionError: Missing /var/folders/ab/cd1234/T/coord-loop-ygkNg7/repo"] }]),
        b: vitestReport([{ titles: ["test/a.test.ts > mac"], body: ["AssertionError: Missing /private/var/folders/xy/zz9876/T/coord-loop-Ab1234/repo"] }])
      },
      {
        name: "symlinked temporary folder printed as set vs resolved",
        same: true,
        tempRoots: ["/work/temp", "/mnt/scratch"],
        a: vitestReport([{ titles: ["test/a.test.ts > link"], body: ["AssertionError: Missing /work/temp/coord-loop-ygkNg7/repo"] }]),
        b: vitestReport([{ titles: ["test/a.test.ts > link"], body: ["AssertionError: Missing /mnt/scratch/coord-loop-Ab1234/repo"] }])
      },
      {
        name: "UUID log name, terminal timestamp log name, and log: path",
        same: true,
        a: vitestReport([{
          titles: ["test/a.test.ts > logs"],
          body: [
            "AssertionError: failed verification-logs/550e8400-e29b-41d4-a716-446655440000.log and run-2026-12-28T19-52-04-681Z.log (log: /tmp/coord-loop-ygkNg7/a.log)"
          ]
        }]),
        b: vitestReport([{
          titles: ["test/a.test.ts > logs"],
          body: [
            "AssertionError: failed verification-logs/660e8400-e29b-41d4-a716-446655440001.log and run-2026-12-28T20-01-11-123Z-2.log (log: /tmp/coord-loop-Ab1234/b.log)"
          ]
        }])
      },
      {
        name: "full 40-char commit ID, contextual short ID, and truncated ID",
        same: true,
        a: vitestReport([{
          titles: ["test/a.test.ts > sha"],
          body: [`AssertionError: commit ${"a".repeat(40)} baseline 52e4516d and 52e4516d9a1b… failed`]
        }]),
        b: vitestReport([{
          titles: ["test/a.test.ts > sha"],
          body: [`AssertionError: commit ${"b".repeat(40)} baseline 9f8e7d6c and 9f8e7d6c1234… failed`]
        }])
      },
      {
        name: "cut-off quoted value whose full value is printed under Expected/Received",
        same: true,
        a: vitestReport([{
          titles: ["test/a.test.ts > trunc"],
          body: [
            "AssertionError: expected '/tmp/coord-loop-ygk…' to be 'ok'",
            "- Expected",
            "+ Received",
            "- ok",
            "+ /tmp/coord-loop-ygkNg7/verification-logs/550e8400-e29b-41d4-a716-446655440000.log"
          ]
        }]),
        b: vitestReport([{
          titles: ["test/a.test.ts > trunc"],
          body: [
            "AssertionError: expected '/tmp/coord-loop-Ab1…' to be 'ok'",
            "- Expected",
            "+ Received",
            "- ok",
            "+ /tmp/coord-loop-Ab1234/verification-logs/660e8400-e29b-41d4-a716-446655440001.log"
          ]
        }])
      },
      {
        name: "duration in thrown non-assertion error",
        same: true,
        a: vitestReport([{ titles: ["test/a.test.ts > slow"], body: ["Error: Test timed out in 15000ms."] }]),
        b: vitestReport([{ titles: ["test/a.test.ts > slow"], body: ["Error: Test timed out in 30000ms."] }])
      },
      // Fails today, should be different:
      {
        name: "two tests swapping multi-line received values",
        same: false,
        a: vitestReport([
          { titles: ["test/a.test.ts > first"], body: ["AssertionError: expected text to match", "- Expected", "+ Received", "- ok", "+ alpha"] },
          { titles: ["test/a.test.ts > second"], body: ["AssertionError: expected text to match", "- Expected", "+ Received", "- ok", "+ beta"] }
        ]),
        b: vitestReport([
          { titles: ["test/a.test.ts > first"], body: ["AssertionError: expected text to match", "- Expected", "+ Received", "- ok", "+ beta"] },
          { titles: ["test/a.test.ts > second"], body: ["AssertionError: expected text to match", "- Expected", "+ Received", "- ok", "+ alpha"] }
        ])
      },
      {
        name: "changed later line of a multi-line error",
        same: false,
        a: vitestReport([{ titles: ["test/a.test.ts > multi"], body: ["Error: command failed", "detail: hook denied push"] }]),
        b: vitestReport([{ titles: ["test/a.test.ts > multi"], body: ["Error: command failed", "detail: permission error"] }])
      },
      {
        name: "one more parameterized case with the same title and assertion",
        same: false,
        a: vitestReport([{ titles: ["test/a.test.ts > case"], body: ["AssertionError: expected 1 to be 0"] }]),
        b: vitestReport([
          { titles: ["test/a.test.ts > case"], body: ["AssertionError: expected 1 to be 0"] },
          { titles: ["test/a.test.ts > case"], body: ["AssertionError: expected 1 to be 0"] }
        ])
      },
      {
        name: "two test titles differing only in a duration",
        same: false,
        a: vitestReport([{ titles: ["test/a.test.ts > waits 100ms"], body: ["Error: failed"] }]),
        b: vitestReport([{ titles: ["test/a.test.ts > waits 200ms"], body: ["Error: failed"] }])
      },
      // Guards (already pass today):
      {
        name: "failing tests in another order",
        same: true,
        a: vitestReport([
          { titles: ["test/a.test.ts > one"], body: ["AssertionError: expected 1 to be 0"] },
          { titles: ["test/b.test.ts > two"], body: ["AssertionError: expected 'a' to be 'b'"] }
        ]),
        b: vitestReport([
          { titles: ["test/b.test.ts > two"], body: ["AssertionError: expected 'a' to be 'b'"] },
          { titles: ["test/a.test.ts > one"], body: ["AssertionError: expected 1 to be 0"] }
        ])
      },
      {
        name: "one shared message across two titles vs printed twice",
        same: true,
        a: vitestReport([{ titles: ["test/a.test.ts > one", "test/a.test.ts > two"], body: ["Error: boom"] }]),
        b: vitestReport([
          { titles: ["test/a.test.ts > one"], body: ["Error: boom"] },
          { titles: ["test/a.test.ts > two"], body: ["Error: boom"] }
        ])
      },
      {
        name: "value changing only in the diff",
        same: false,
        a: vitestReport([{ titles: ["test/a.test.ts > diff"], body: ["AssertionError: expected text to match", "- Expected", "+ Received", "- foo", "+ bar"] }]),
        b: vitestReport([{ titles: ["test/a.test.ts > diff"], body: ["AssertionError: expected text to match", "- Expected", "+ Received", "- foo", "+ baz"] }])
      },
      {
        name: "another caret-marked source line with the same values",
        same: false,
        a: vitestReport([{
          titles: ["test/a.test.ts > two assertions"],
          body: [
            "AssertionError: expected 1 to be 0",
            " ❯ test/a.test.ts:10:5",
            "   10|   expect(first.status).toBe(0);",
            "     |                        ^"
          ]
        }]),
        b: vitestReport([{
          titles: ["test/a.test.ts > two assertions"],
          body: [
            "AssertionError: expected 1 to be 0",
            " ❯ test/a.test.ts:20:5",
            "   20|   expect(second.status).toBe(0);",
            "     |                         ^"
          ]
        }])
      },
      {
        name: "look-alike short hex values in assertion",
        same: false,
        a: vitestReport([{ titles: ["test/a.test.ts > hex"], body: ["AssertionError: expected 'abc1234' to be '0000000'"] }]),
        b: vitestReport([{ titles: ["test/a.test.ts > hex"], body: ["AssertionError: expected 'def5678' to be '0000000'"] }])
      },
      {
        name: "look-alike asserted duration",
        same: false,
        a: vitestReport([{ titles: ["test/a.test.ts > dur"], body: ["AssertionError: expected 'Timed out after 15000ms.' to match /50ms/"] }]),
        b: vitestReport([{ titles: ["test/a.test.ts > dur"], body: ["AssertionError: expected 'Timed out after 30000ms.' to match /50ms/"] }])
      },
      {
        name: "look-alike asserted timestamp",
        same: false,
        a: vitestReport([{ titles: ["test/a.test.ts > ts"], body: ["AssertionError: expected '2026-12-28T10:00:00.000Z' to be 'now'"] }]),
        b: vitestReport([{ titles: ["test/a.test.ts > ts"], body: ["AssertionError: expected '2026-12-28T11:00:00.000Z' to be 'now'"] }])
      },
      {
        name: "look-alike fixed folder names /tmp/app-source vs /tmp/app-target",
        same: false,
        a: vitestReport([{ titles: ["test/a.test.ts > fixed"], body: ["AssertionError: expected '/tmp/app-source/x' to equal '/tmp/out'"] }]),
        b: vitestReport([{ titles: ["test/a.test.ts > fixed"], body: ["AssertionError: expected '/tmp/app-target/x' to equal '/tmp/out'"] }])
      },
      {
        name: "cut-off quoted value with no Expected/Received full value even when later line lists both",
        same: false,
        a: vitestReport([{ titles: ["test/a.test.ts > nofull"], body: ["AssertionError: expected 'alpha…' not to be 'ok'", "context: valid values are alpha and beta"] }]),
        b: vitestReport([{ titles: ["test/a.test.ts > nofull"], body: ["AssertionError: expected 'beta…' not to be 'ok'", "context: valid values are alpha and beta"] }])
      }
    ])("$name (same=$same)", ({ same, a, b, tempRoots }) => {
      const left = sample(a, "", tempRoots);
      const right = sample(b, "", tempRoots);
      expect(left.signature).not.toBeNull();
      expect(right.signature).not.toBeNull();
      expect(left.signature === right.signature).toBe(same);
    });
  });

  it("pauses on the first tick when the same two Vitest tests fail with changing values and passing-test noise", async () => {
    const { paths, start, finalSha, submissionSha, runtime, mirror, publish, open } =
      finalizationTickFixture([{ name: "check", argv: ["pnpm", "run", "check"] }]);
    writeFileSync(runtime.action, "original action\n");
    const vendorTitle = "test/vendor.test.ts > leaves a human clone able to commit even with the committed hooks switched on";
    const tmuxTitle = "test/tmux.test.ts > copies real drags from all seven agent windows and protects control across window switches";
    const processRunner = async (_argv: readonly string[], cwd: string) => {
      const isBaseline = git(cwd, "rev-parse", "HEAD") === start.baselineSha;
      const tmp = isBaseline ? "/tmp/coord-loop-ygkNg7" : "/tmp/coord-loop-Ab1234";
      const sha = isBaseline ? "52e4516d".repeat(5) : "9f8e7d6c".repeat(5);
      const logUuid = isBaseline ? "550e8400-e29b-41d4-a716-446655440000" : "660e8400-e29b-41d4-a716-446655440001";
      const stdout = [
        ` ✓ test/runLoop.verification.test.ts (12 tests) ${isBaseline ? "410ms" : "530ms"}`,
        `Frozen baseline ${sha.slice(0, 8)}… did not establish the same failure: compile failed with exit 1.`,
        `Missing executable: ${tmp}/coord-runtime/issue-1/project-tool (ENOENT)`
      ].join("\n");
      const vendorEntry = [
        ` FAIL  ${vendorTitle}`,
        `AssertionError: expected commit ${sha} in ${tmp}/clone (log: ${tmp}/verification-logs/${logUuid}.log) to succeed`,
        "- Expected",
        "+ Received",
        "- 0",
        "+ 1",
        ` ❯ test/vendor.test.ts:${isBaseline ? 120 : 128}:24`,
        `  ${isBaseline ? 120 : 128}|   expect(res.status).toBe(0);`,
        "     |                      ^"
      ];
      const tmuxEntry = [
        ` FAIL  ${tmuxTitle}`,
        "AssertionError: expected 'wrong' to be 'ok'",
        ` ❯ test/tmux.test.ts:${isBaseline ? 2781 : 2808}:18`,
        `  ${isBaseline ? 2781 : 2808}|   expect(drag).toBe('ok');`,
        "     |                ^"
      ];
      const entries = isBaseline ? [tmuxEntry, vendorEntry] : [vendorEntry, tmuxEntry];
      const stderr = [
        "⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯",
        ...entries[0]!,
        "⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯",
        ...entries[1]!,
        "⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯"
      ].join("\n");
      return { exitCode: 1, stdout, stderr };
    };
    const paused = await new CoordinatorRunLoop(paths, { tmux: null, mirror, processRunner, pullRequestOpener: open }).runTick();
    expect(paused.paused).toBe(true);
    expect(paused.finalRetry).toMatchObject({ finalSha, submissionSha, baselineSha: start.baselineSha });
    expect(paused.finalRetry?.repeated).toBeUndefined();
    expect(readJournal(paths).filter((event) => event.type === "verify-result")).toHaveLength(0);
    expect(readFileSync(runtime.action, "utf8")).toBe("original action\n");
    expect(publish).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    for (const excerpt of [paused.finalRetry!.candidateExcerpt, paused.finalRetry!.baselineExcerpt!]) {
      expect(excerpt).toContain(vendorTitle);
      expect(excerpt).toContain(tmuxTitle);
      expect(excerpt).not.toContain("Missing executable");
      expect(excerpt).not.toContain("Frozen baseline");
    }
  });

  it("sends an extra failing test back once without misleading reassurance, pauses on unchanged repeat, and accepts a newer cleanup on resume", async () => {
    const { paths, seed, start, consensusSha, runtime, mirror, publish, open, writeSignal } =
      finalizationTickFixture([{ name: "check", argv: ["pnpm", "run", "check"] }]);
    // Build a linear branch containing an older valid cleanup/signal, the current cleanup/signal,
    // a re-signaled commit for the same final commit, and a genuine newer cleanup/signal.
    git(seed, "checkout", "-q", consensusSha);
    rmSync(join(seed, ".signals/issue-1/implementation-ready-codex.json"));
    git(seed, "add", "-u");
    git(seed, "commit", "-qm", "older partial cleanup");
    const olderFinalSha = git(seed, "rev-parse", "HEAD");
    const olderSubmissionSha = writeSignal(olderFinalSha);
    rmSync(join(seed, ".signals"), { recursive: true });
    git(seed, "add", "-u");
    git(seed, "commit", "-qm", "current cleanup");
    const currentFinalSha = git(seed, "rev-parse", "HEAD");
    const firstSubmissionSha = writeSignal(currentFinalSha);
    const secondSubmissionSha = writeSignal(currentFinalSha, true);
    rmSync(join(seed, ".signals"), { recursive: true });
    git(seed, "add", "-u");
    git(seed, "commit", "-qm", "newer cleanup");
    const newerFinalSha = git(seed, "rev-parse", "HEAD");
    const newerSubmissionSha = writeSignal(newerFinalSha);
    git(seed, "branch", "-f", "issue-1/codex", newerSubmissionSha);
    writeFileSync(runtime.complete, firstSubmissionSha);

    const makeReport = (titles: string[]) => [
      `⎯⎯⎯⎯⎯⎯ Failed Tests ${titles.length} ⎯⎯⎯⎯⎯⎯⎯`,
      ...titles.flatMap((title, index) => [
        ` FAIL  ${title}`,
        "AssertionError: expected 1 to be 0",
        `⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[${index + 1}/${titles.length}]⎯`
      ])
    ].join("\n");
    const baselineTitles = [
      "test/base-1.test.ts > shared 1",
      "test/base-2.test.ts > shared 2",
      "test/base-3.test.ts > shared 3",
      "test/base-4.test.ts > shared 4"
    ];
    const extraTitle = "test/extra-5.test.ts > approved regression";
    const duplicateTitle = "test/base-1.test.ts > shared 1";
    const logs: string[] = [];
    const processRunner = async (_argv: readonly string[], cwd: string) => {
      const head = git(cwd, "rev-parse", "HEAD");
      if (head === newerFinalSha) return { exitCode: 0, stdout: "ok\n", stderr: "" };
      if (head === start.baselineSha) return { exitCode: 1, stdout: "", stderr: makeReport(baselineTitles) };
      return { exitCode: 1, stdout: "", stderr: makeReport([...baselineTitles, extraTitle, duplicateTitle]) };
    };
    const tick = () => new CoordinatorRunLoop(paths, {
      tmux: null, mirror, processRunner, pullRequestOpener: open, log: (message) => { logs.push(message); }
    }).runTick();

    // First tick: approved fails 2 more cases beyond the 8-line excerpt; reissues once without "no owner action needed".
    const first = await tick();
    expect(first.paused).toBe(false);
    expect(first.finalFailure).toMatchObject({ agent: "codex", finalSha: currentFinalSha });
    expect(readJournal(paths).filter((event) => event.type === "verify-result")).toHaveLength(1);
    const reissuedBody = readAction(runtime.action).body;
    expect(reissuedBody).toContain(extraTitle);
    expect(reissuedBody).toContain(duplicateTitle);
    expect(logs.join("\n")).not.toContain("no owner action needed");
    expect(logs.join("\n")).toContain("starting commit fails this check too");
    const previousLog = first.finalFailure!.log;

    // Second tick on a new loop instance with a fresh signal commit for the SAME finalSha: pauses with all three logs.
    writeFileSync(runtime.complete, secondSubmissionSha);
    const paused = await tick();
    expect(paused.paused).toBe(true);
    expect(paused.finalRetry).toMatchObject({
      finalSha: currentFinalSha,
      submissionSha: secondSubmissionSha,
      repeated: { previousLog }
    });
    expect(readJournal(paths).filter((event) => event.type === "verify-result")).toHaveLength(1);
    const report = renderIssueReport(start, paused);
    expect(report).toContain(paused.finalRetry!.candidateLog);
    expect(report).toContain(previousLog);
    expect(report).toContain(paused.finalRetry!.baselineLog!);

    // Resume with forty zeroes, then with an older reachable valid signal: each keeps the pause record and rechecks paused pin.
    for (const staleMarker of ["0".repeat(40), olderSubmissionSha]) {
      writeFileSync(runtime.complete, staleMarker);
      setOwnerPause(paths, false);
      const stillPaused = await tick();
      expect(stillPaused.paused).toBe(true);
      expect(stillPaused.finalRetry?.submissionSha).toBe(secondSubmissionSha);
      expect(stillPaused.finalRetry?.repeated?.previousLog).toBe(previousLog);
      expect(readJournal(paths).filter((event) => event.type === "verify-result")).toHaveLength(1);
      expect(publish).not.toHaveBeenCalled();
    }

    // Resume with a genuinely newer cleanup commit descending from the paused submission that passes: accepted and published once.
    writeFileSync(runtime.complete, newerSubmissionSha);
    setOwnerPause(paths, false);
    const done = await tick();
    expect(done.paused).toBe(false);
    expect(done.finalRetry).toBeUndefined();
    expect(done.finalFailure).toBeUndefined();
    expect(done.accepted.find((entry) => entry.stepId === "R7.finalize")).toMatchObject({
      submissionSha: newerSubmissionSha,
      productPin: newerFinalSha
    });
    expect(publish).toHaveBeenCalledExactlyOnceWith(newerFinalSha, "issue-1/codex-final");
    expect(open).toHaveBeenCalledTimes(1);
  });

  it.each(["solo", "reviewed", "consensus"] as const)("adopts checks and retries saving before publication in %s", async (profile) => {
    const gate = gateFixture("local");
    const dependencyInstall = profile === "solo" ? { argv: ["setup"], cwd: "src" } : undefined;
    const start = { ...readStartState(gate.paths), profile, checks: [], dependencyInstall, origin: "https://github.com/example/project.git" };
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
    const commands = dependencyInstall
      ? [{ name: "install", argv: ["setup"], installCwd: "src" }, ...proposal.commands] : proposal.commands;
    expect(cursors.checkAmendments![0]!.commands).toEqual(commands);
    expect(readFileSync(gate.paths.start, "utf8")).toBe(frozenBytes);
    expect(await gate.loop()["prepareCheckAmendment"](start, order, observation, cursors)).toEqual(cursors);
    gate.fail("native");
    const failedCheck = await loop.verifyFinalizationChecks(start, order, observation, cursors);
    expect(gate.calls).toEqual(commands.map(command => command.argv[0]));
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

  it.each(["R4.implement", "R6.final-fix"] as const)("rejects a failing %s candidate with its command and log, and fails again after a restart", async (stepId) => {
    const gate = gateFixture("coordinator");
    gate.fail("lint");
    const { order, observation } = gate.observe(stepId, gate.implementationPin);
    const rejected = await gate.loop().verifyCandidateChecks(readStartState(gate.paths), order, observation, readCursorsState(gate.paths));
    expect(rejected.status).toBe("rejected");
    const logPath = /\(log: (.+?)\)/.exec(rejected.outstanding[0]!)?.[1];
    expect(rejected.outstanding[0]).toContain("candidate check lint failed with exit 1: [stderr] lint broke");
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
    const { paths } = fixture();
    const start = readStartState(paths);
    const initial = readCursorsState(paths);
    const order = buildOrder(paths, start, initial, "codex", "R4.implement", null);
    const implementationPin = "d".repeat(40);
    const observation = { agent: "codex", actionId: order.actionId, submissionSha: implementationPin,
      status: "satisfied" as const, outstanding: [], productPin: implementationPin };
    const processRunner = vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" }));
    const loop = new CoordinatorRunLoop(paths, { tmux: null, processRunner });
    expect(await loop.verifyCandidateChecks(start, order, observation, initial)).toBe(observation);
    expect(processRunner).not.toHaveBeenCalled();

    const result = { name: "lint", argv: ["lint"], exitCode: 0, reused: true, receiptId: "f".repeat(64), logPath: "/logs/lint.log" };
    const cursors = { ...readCursorsState(paths), accepted: [{ stepId: "R4.implement" as const, agent: "codex", round: null,
      submissionSha: "e".repeat(40), productPin: implementationPin, path: ".signals/issue-1/implementation-ready-codex.json",
      acceptedAt: new Date().toISOString(), checkResults: [result] }] };
    const compare = buildOrder(paths, readStartState(paths), cursors, "claude", "R5.compare", null);
    expect(compare.candidateResults).toEqual([{ agent: "codex", commitSha: implementationPin, results: [result] }]);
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
