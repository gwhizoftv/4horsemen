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

  const failLine = (title: string) => `\x1b[41m\x1b[1m FAIL \x1b[22m\x1b[49m ${title}`;
  const banner = (kind: "Suites" | "Tests", count: number) => `\x1b[31m⎯⎯⎯⎯⎯⎯ Failed ${kind} ${count} ⎯⎯⎯⎯⎯⎯⎯\x1b[39m`;
  const ruler = (at: number, total: number) => `⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[${at}/${total}]⎯`;
  const failedTest = (title: string, message: string, line = 5, code = "expect(value).toBe(2);") =>
    [failLine(`test/a.test.ts > ${title}`), message, ` ❯ test/a.test.ts:${line}:3`, `     ${line}|   ${code}`, "       |   ^"];
  const failedReport = (...tests: string[][]) =>
    [banner("Tests", tests.length), ...tests.flatMap((lines, at) => [...lines, ruler(at + 1, tests.length)])].join("\n");

  /** A submitted finalization of the gate's commits, ready for the tick that runs its final check. */
  const submittedFinalization = (gate: ReturnType<typeof gateFixture>, argv: string[]) => {
    const { paths, seed, consensusSha } = gate;
    const start = { ...readStartState(paths), profile: "solo" as const, origin: "https://github.com/example/project.git",
      prPolicy: "coord-open-unmerged" as const, checks: [{ name: "compile", argv }] };
    writeFileSync(paths.start, JSON.stringify(start));
    const initial = readCursorsState(paths);
    seedPendingPublication(paths, gate.finalSha);
    const state = readCursorsState(paths);
    const agent = "codex", actionId = actionIdFor(agent);
    const path = ".signals/issue-1/finalization-ready-codex.json";
    writeCursorsState(paths, cursorsStateSchema.parse({ ...state, activeRoster: [agent], publication: initial.publication,
      derived: initial.derived, accepted: [{ stepId: "R4.implement", agent, submissionSha: consensusSha, productPin: consensusSha,
        path: ".signals/issue-1/implementation-ready-codex.json", round: null, acceptedAt: state.updatedAt }],
      agents: { ...state.agents, codex: { ...state.agents.codex, actionId, stepId: "R7.finalize",
        evidenceId: "finalization-verified", status: "ordered", submissionMode: "git" } } }));
    const runtime = agentRuntimePaths(paths, agent);
    const submit = (finalSha: string) => {
      mkdirSync(join(seed, ".signals/issue-1"), { recursive: true });
      writeFileSync(join(seed, path), JSON.stringify({ protocolVersion: 1, issue: 1, issueSessionId: start.issueSessionId,
        agent, artifact: "finalization", consensusSha, finalSha, checks: [] }));
      git(seed, "add", path);
      git(seed, "commit", "--allow-empty", "-qm", "publish finalization signal");
      git(seed, "branch", "-f", "issue-1/codex");
      const submissionSha = git(seed, "rev-parse", "HEAD");
      writeFileSync(runtime.complete, submissionSha);
      return submissionSha;
    };
    const cleanUp = () => {
      git(seed, "rm", "-q", path);
      git(seed, "commit", "-qm", "clean up the signal");
      return git(seed, "rev-parse", "HEAD");
    };
    const mirror = new BareMirror(paths.mirror, seed);
    const publish = vi.spyOn(mirror, "publishBranch").mockResolvedValue();
    const open = vi.fn(async () => ({ url: "https://github.com/example/project/pull/1" }));
    const logs: string[] = [];
    /** Each tick is a new coordinator. `output` replaces the check: its text fails, and null passes. */
    const tick = (output?: (baseline: boolean) => string | null) => new CoordinatorRunLoop(paths, { tmux: null, mirror, pullRequestOpener: open,
      log: (message) => { logs.push(message); },
      ...(output ? { processRunner: async (_argv: readonly string[], cwd: string) => {
        const stderr = output(git(cwd, "rev-parse", "HEAD") === start.baselineSha);
        return { exitCode: stderr === null ? 0 : 1, stdout: "", stderr: stderr ?? "" };
      } } : {}) }).runTick();
    const events = (type: string) => readJournal(paths).filter((event) => event.type === type);
    return { start, runtime, submit, cleanUp, publish, open, logs, tick, events };
  };

  const one = (message: string, title = "one") => failedReport(failedTest(title, message));
  const wrong = "AssertionError: expected 1 to be 2";
  const other = "AssertionError: expected 3 to be 4";
  const diff = (value: string) => `AssertionError: expected text to match\n\n- Expected\n+ Received\n\n- never\n+ ${value}`;
  const cut = (shown: string, value: string) => `AssertionError: expected '${shown}…' to be 'none'\n\nExpected: "none"\nReceived: "${value}"`;
  const unfinished = (duration: string, passed: number) => [banner("Tests", 1), ...failedTest("one", wrong),
    " Test Files  1 failed (1)", `      Tests  1 failed | ${passed} passed (${passed + 1})`, "   Start at  10:00:00", `   Duration  ${duration}`].join("\n");
  it.each<[expected: "same" | "different", name: string, approved: string, baseline: string]>([
    ["same", "shifted lines", one(wrong), failedReport(failedTest("one", wrong, 32))],
    ["same", "no last divider and other run totals", unfinished("1.20s", 3), unfinished("981ms", 4)],
    ["same", "a temporary folder", one("AssertionError: /tmp/loop-ygkNg7/a is missing"), one("AssertionError: /tmp/loop-Zq81xB/a is missing")],
    ["same", "a macOS temporary folder", one("AssertionError: /var/folders/h_/x1/T/loop-ygkNg7"), one("AssertionError: /private/var/folders/h_/x1/T/loop-Zq81xB")],
    ["same", "a temporary folder as set and as resolved", one("AssertionError: /work/temp/loop-ygkNg7"), one("AssertionError: /mnt/scratch/loop-Zq81xB")],
    ["same", "a check log name", one(`AssertionError: ${randomUUID()}.log`), one(`AssertionError: ${randomUUID()}.log`)],
    ["same", "a terminal log name", one("AssertionError: run-2026-12-28T10-00-00-000Z.log"), one("AssertionError: run-2026-12-28T11-30-00-512Z.log")],
    ["same", "a reported log path", one("AssertionError: failed (log: /a/first.log)"), one("AssertionError: failed (log: /b/second.log)")],
    ["same", "a full commit ID", one(`AssertionError: ${"a1".repeat(20)}`), one(`AssertionError: ${"b2".repeat(20)}`)],
    ["same", "a short commit ID after its label", one("AssertionError: baseline a1b2c3d4 failed"), one("AssertionError: baseline e5f60718 failed")],
    ["same", "a commit ID cut short", one("AssertionError: expected 'a1b2c3d4e…' to be null"), one("AssertionError: expected 'e5f607182…' to be null")],
    ["same", "a cut value printed in full", one(cut("see /tmp/loop-yg", "see /tmp/loop-ygkNg7")), one(cut("see /tmp/loop-Zq", "see /tmp/loop-Zq81xB"))],
    ["same", "a thrown error's duration", one("Error: gave up after 12ms"), one("Error: gave up after 1.9s")],
    ["same", "another test order", failedReport(failedTest("one", wrong), failedTest("two", other)), failedReport(failedTest("two", other), failedTest("one", wrong))],
    ["same", "one message for two titles", failedReport(failedTest("one", wrong), failedTest("two", wrong)),
      failedReport([failLine("test/a.test.ts > one"), ...failedTest("two", wrong)])],
    ["same", "a temporary folder without a report", "TypeError: no /tmp/loop-ygkNg7", "TypeError: no /tmp/loop-Zq81xB"],
    ["different", "two tests with swapped values", failedReport(failedTest("one", diff("a\n+ x")), failedTest("two", diff("b\n+ y"))),
      failedReport(failedTest("one", diff("b\n+ y")), failedTest("two", diff("a\n+ x")))],
    ["different", "a later line of the error", one("Error: git failed\nhook refused"), one("Error: git failed\nno identity")],
    ["different", "one more case with the same title", failedReport(failedTest("one", wrong), failedTest("one", wrong)), one(wrong)],
    ["different", "a duration in the title", one(wrong, "waits 100ms"), one(wrong, "waits 200ms")],
    ["different", "a value only in the diff", one(diff("a")), one(diff("b"))],
    ["different", "another assertion with the same values", one(wrong), failedReport(failedTest("one", wrong, 5, "expect(count).toBe(2);"))],
    ["different", "a short hex value", one("AssertionError: expected 'a1b2c3d4'"), one("AssertionError: expected 'e5f60718'")],
    ["different", "an asserted duration", one("AssertionError: expected '12ms'"), one("AssertionError: expected '19ms'")],
    ["different", "an asserted timestamp", one("AssertionError: expected '2026-12-28T10:00:00Z'"), one("AssertionError: expected '2026-12-28T11:00:00Z'")],
    ["different", "a fixed folder", one("AssertionError: /tmp/app-source"), one("AssertionError: /tmp/app-target")],
    ["different", "a cut value found only in a later line", one("AssertionError: expected 'alpha…' to be an instance of Map\nCaused by: alpha1 beta1"),
      one("AssertionError: expected 'beta…' to be an instance of Map\nCaused by: alpha1 beta1")],
    ["different", "a duration without a report", "TypeError: gave up after 12ms", "TypeError: gave up after 19ms"]
  ])("reads failures as the %s with %s", (expected, _name, approved, baseline) => {
    const signature = (stderr: string) =>
      failureDiagnostics({ exitCode: 1, stdout: "", stderr }, "/worktree", "/worktree", ["/work/temp", "/mnt/scratch"]).signature;
    expect(signature(approved)).not.toBeNull();
    expect(signature(approved) === signature(baseline) ? "same" : "different").toBe(expected);
  });

  it("pauses at once when the same two tests fail on the baseline with other run details", async () => {
    const gate = gateFixture("local");
    const { runtime, submit, tick, events, publish } = submittedFinalization(gate, ["compile"]);
    submit(gate.finalSha);
    const before = readCursorsState(gate.paths).agents.codex!;
    const interrupt = "loop interrupt > stops a check that is still running";
    const reminder = "loop reminder > names the log in its reminder";
    const paused = await tick((baseline) => {
      const [folder, commit, line] = baseline ? ["Zq81xB", "b2", 2781] : ["ygkNg7", "a1", 2808];
      const tests = [
        failedTest(interrupt, "Error: Test timed out in 15000ms.", line),
        failedTest(reminder, `AssertionError: expected 'check of ${commit.repeat(20)} failed (log: /tmp/loop-${folder}/${randomUUID()}.log)' to be ''`, line + 40)
      ];
      return [`TypeError: printed by a passing test in /tmp/loop-${folder}`, ...(baseline ? ["fatal: printed only on the baseline"] : []),
        failedReport(...(baseline ? tests.reverse() : tests))].join("\n");
    });
    expect(paused).toMatchObject({ paused: true, finalRetry: { finalSha: gate.finalSha } });
    expect(paused.finalRetry!.repeated).toBeUndefined();
    for (const excerpt of [paused.finalRetry!.candidateExcerpt, paused.finalRetry!.baselineExcerpt]) {
      expect(excerpt).toContain(interrupt);
      expect(excerpt).toContain(reminder);
      expect(excerpt).not.toMatch(/printed by a passing test|printed only on the baseline/);
    }
    expect(events("verify-result")).toHaveLength(0);
    expect(paused.agents.codex).toMatchObject({ actionId: before.actionId, attempt: before.attempt });
    expect(existsSync(runtime.action)).toBe(false);
    expect(publish).not.toHaveBeenCalled();
  });

  it("sends an unchanged failing commit back only once, then checks it or a newer one after resume", async () => {
    const gate = gateFixture("local");
    const { start, runtime, submit, cleanUp, tick, events, logs, publish, open } = submittedFinalization(gate, ["compile"]);
    const older = submit(gate.finalSha);
    const finalSha = cleanUp();
    submit(finalSha);
    const shared = [1, 2, 3, 4].map((n) => failedTest(`shared ${n}`, wrong));
    const output = (baseline: boolean) =>
      failedReport(...shared, ...(baseline ? [] : [failedTest("only here", other), failedTest("shared 1", wrong)]));

    const sent = await tick(output);
    expect(sent).toMatchObject({ paused: false, agents: { codex: { status: "ordered" } }, finalFailure: { finalSha } });
    expect(readFileSync(runtime.action, "utf8"))
      .toContain("Failed tests that the baseline does not match: test/a.test.ts > only here; test/a.test.ts > shared 1.");
    expect(logs.join("\n")).toContain("The starting commit fails this check too");
    expect(logs.join("\n")).not.toContain("no owner action needed");

    const submissionSha = submit(finalSha);
    const paused = await tick(output);
    expect(paused).toMatchObject({ paused: true, finalRetry: { submissionSha, finalSha, repeated: { previousLog: sent.finalFailure!.log } } });
    const { candidateLog, baselineLog } = paused.finalRetry!;
    expect(new Set([candidateLog, baselineLog, sent.finalFailure!.log]).size).toBe(3);
    const status = renderIssueReport(start, paused);
    for (const log of [candidateLog, baselineLog!, sent.finalFailure!.log]) expect(status).toContain(log);
    expect(status).toContain("failed again on the approved commit");

    for (const [stale, reason] of [["0".repeat(40), "is not reachable"], [older, "is not newer than the paused submission"]] as const) {
      const checks = events("final-check").length;
      writeFileSync(runtime.complete, stale);
      setOwnerPause(gate.paths, false);
      expect(await tick(output)).toMatchObject({ paused: true, finalRetry: { submissionSha, repeated: {} }, finalFailure: sent.finalFailure });
      expect(events("final-check")).toHaveLength(checks + 1);
      expect(logs.find((line) => line.includes(`not using submission ${stale}`))).toContain(reason);
    }
    expect(events("verify-result")).toHaveLength(1);
    expect(publish).not.toHaveBeenCalled();

    const newer = cleanUp();
    const accepted = submit(newer);
    setOwnerPause(gate.paths, false);
    const done = await tick(() => null);
    expect(done.accepted.find((entry) => entry.stepId === "R7.finalize")).toMatchObject({ submissionSha: accepted, productPin: newer });
    expect(done.finalRetry ?? done.finalFailure).toBeUndefined();
    expect(publish).toHaveBeenCalledExactlyOnceWith(newer, "issue-1/codex-final");
    expect(open).toHaveBeenCalledTimes(1);
  });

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

  it("pauses on a shared missing tool and publishes the original verified pin after owner repair", async () => {
    const gate = gateFixture("local");
    const { paths, finalSha } = gate;
    const tool = join(paths.issueRoot, "project-tool");
    const { start, runtime, submit, publish, open, tick } = submittedFinalization(gate, [tool]);
    const submissionSha = submit(finalSha);
    const paused = await tick();
    expect(paused.finalRetry).toMatchObject({ finalSha, submissionSha, baselineSha: start.baselineSha });
    expect(paused.paused).toBe(true);
    const report = renderIssueReport(start, paused);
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
