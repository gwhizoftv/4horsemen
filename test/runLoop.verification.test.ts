import { existsSync, mkdirSync, realpathSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { git } from "./support/workspaceFixture.js";
import { effectiveCheckDigest } from "../src/checkAmendments.js";
import { BareMirror } from "../src/mirror.js";
import { agentRuntimePaths } from "../src/paths.js";
import { buildOrder, CoordinatorRunLoop, decideFinalizationChecks, type DecideFinalizationChecksInput, type ProcessRunner } from "../src/runLoop.js";
import * as verificationRunner from "../src/verificationRunner.js";
import { failureDiagnostics, type RunVerificationResult } from "../src/verificationRunner.js";
import { cursorsStateSchema, readCursorsState, readJournal, readStartState, replaceCursor, setPaused, writeCursorsState } from "../src/state.js";
import type { CheckResult } from "../src/steps.js";
import { renderIssueReport } from "../src/issueReport.js";
import { setOwnerPause } from "../src/ownerControls.js";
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
  const report = (...entries: string[]) => [banner("Tests", entries.length),
    ...entries.flatMap((entry, i) => [entry, ruler(i + 1, entries.length)])].join("\n");
  const entry = (name: string, message: string) => `${failLine(name)}\n${message}`;
  const assertion = (value: string) => report(entry("a", `AssertionError: expected ${value}`));
  const diff = (name: string, value: string) => entry(name, `AssertionError: values differ\n- Expected\n+ Received\n- first\n  common\n+ ${value}`);
  const frame = (n: number, expression: string, mark = "^") => assertion(`true\n ❯ a.ts:${n}:5\n  ${n} | ${expression}\n    |     ${mark}\n  ${n + 1} | next`);
  const noDivider = (n: number) => `${banner("Tests", 1)}\n${entry("a", "Error: failure")}\n Tests  1 failed | ${n} passed\n Duration  ${n}s`;
  const pnpmFooter = (label: string) => `${banner("Tests", 1)}\n${entry("a", "Error: failure")}\n${label} Command failed with exit code 1.`;
  const multiline = (suffix: string, last = "wrong text") => {
    const path = "/tmp/coord-runtime-issue345-session-";
    return assertion(`'${path}${suffix[0]}…' to equal 'none'\n- Expected\n+ Received\n\n- none\n+ ${path}${suffix}/result\n+ ${last}`);
  };
  const quotedPreview = (suffix: string) => assertion(
    `'cannot open\\t\\'/tmp/coord-loop-${suffix.slice(0, 4)}…' to be ''\n- Expected\n+ Received\n\n+ cannot open\t'/tmp/coord-loop-${suffix}/x'`);
  const snapshot = (ms: number) => report(entry("a", `Error: Snapshot 'a' mismatched\n- Expected\n+ Received\n- fast\n+ took ${ms}ms`));
  const logId = "ec27ed83-7ef2-44c1-9b9c-e18781c9c434";
  const otherLogId = "09b21116-169f-4e8b-a95e-5907e69d184b";
  const stamp = "2026-01-02T11-04-02-128Z", later = "2026-01-02T11-04-03-128Z";
  const a = diff("a", "x"), b = diff("b", "y");
  it.each([
    ["shifted frame", frame(3, "expect(a)"), frame(21, "expect(a)"), true],
    ["multi-caret expressions", frame(10, "expect(alpha)", "^^^^^"), frame(20, "expect(bravo)", "^^^^^"), false],
    ["summary without divider", noDivider(8), noDivider(9), true],
    ["pnpm footer without divider", pnpmFooter("[ELIFECYCLE]"), pnpmFooter("\u2009ELIFECYCLE\u2009"), true],
    ["diff after a quoted total", assertion("text\n  Tests  1 failed (1)\n+ one"), assertion("text\n  Tests  1 failed (1)\n+ two"), false],
    ["ELIFECYCLE in error text", assertion("text\nELIFECYCLE is not an allowed variable: a"),
      assertion("text\nELIFECYCLE is not an allowed variable: b"), false],
    ["report order", report(a, b), report(b, a), true],
    ["shared message", report(`${failLine("a")}\n${b}`), report(diff("a", "y"), b), true],
    ["macOS temporary roots", assertion("/var/folders/x/user/T/app-nwyXgn/foo"), assertion("/private/var/folders/x/user/T/app-dN38fd/foo"), true],
    ["symlinked TMPDIR", assertion("/user/tmp/app-xyz12a/a"), assertion("/real/tmp/app-ddgYde/a"), true],
    ["sentence-ending period", "Error: Failed to create /tmp/app-ygkNg7.", "Error: Failed to create /tmp/app-Zq81xB.", true],
    ["backticks", assertion("`/tmp/app-ygkNg7`"), assertion("`/tmp/app-Zq81xB`"), true],
    ["escaped newline", assertion("'/tmp/app-ygkNg7\\n'"), assertion("'/tmp/app-Zq81xB\\n'"), true],
    ["escaped single quotes", assertion("'open \\'/tmp/app-ygkNg7\\''"), assertion("'open \\'/tmp/app-Zq81xB\\''"), true],
    ["escaped double quotes", assertion('object\n+ "err": "open \\"/tmp/app-ygkNg7\\""'),
      assertion('object\n+ "err": "open \\"/tmp/app-Zq81xB\\""'), true],
    ["folders after escapes", assertion("'a\\n/tmp/app-ygkNg7\\t/tmp/b-Zq81xB/x'"), assertion("'a\\n/tmp/app-Zq81xB\\t/tmp/b-ygkNg7/x'"), true],
    ["URL query", assertion("/tmp/app-ygkNg7?x=1"), assertion("/tmp/app-Zq81xB?x=1"), true],
    ["angle brackets", assertion("</tmp/app-ygkNg7>"), assertion("</tmp/app-Zq81xB>"), true],
    ["ellipsis", assertion("/tmp/app-ygkNg7…"), assertion("/tmp/app-Zq81xB…"), true],
    ["file URL", assertion("file:///tmp/app-ygkNg7/a"), assertion("file:///tmp/app-Zq81xB/a"), true],
    ["file extensions", assertion("/tmp/app-ygkNg7.log"), assertion("/tmp/app-Zq81xB.log"), false],
    ["distinct temporary roots", "Missing executable: /tmp/app-123aBc/tool (ENOENT)", "Missing executable: /var/tmp/app-123aBc/tool (ENOENT)", false],
    ["log names", assertion(`logs/${logId}.log`), assertion(`logs/${otherLogId}.log`), true],
    ["terminal logs", assertion(`run-${stamp}.log`), assertion(`run-${later}-1.log`), true],
    ["log paths", assertion("log: /a/first.log"), assertion("log: /b/second.log"), true],
    ["capitalized log paths", assertion("Log: /a/first.log"), assertion("Log: /b/second.log"), true],
    ["commit IDs", assertion(`baseline abc1133… revision ${"c".repeat(64)}`), assertion(`baseline abc4455… revision ${"e".repeat(64)}`), true],
    ["labeled decimal commit ID", assertion("baseline 12345678…"), assertion("baseline 5a01745f…"), true],
    ["truncated numeric values", assertion("12345678…"), assertion("87654321…"), false],
    ["expanded preview", assertion(`'ec27e…'\n- Expected\n+ Received\n+ "${logId}.log"`),
      assertion(`'09b21…'\n- Expected\n+ Received\n+ "${otherLogId}.log"`), true],
    ["separate received line", assertion(`'ec27e…'\n+ Received:\n"${logId}.log"`),
      assertion(`'09b21…'\n+ Received:\n"${otherLogId}.log"`), true],
    ["single-quoted received value", assertion(`'read "ec27e…'\nReceived: 'read "${logId}.log"'`),
      assertion(`'read "09b21…'\nReceived: 'read "${otherLogId}.log"'`), true],
    ["unquoted multiline diff", multiline("ygkNg7"), multiline("Zq81xB"), true],
    ["escaped preview", quotedPreview("ygkNg7"), quotedPreview("Zq81xB"), true],
    ["quoted path in a raw diff", assertion("'\\'/tmp/app-ygk…'\n- Expected\n+ Received\n+ '/tmp/app-ygkNg7/x'"),
      assertion("'\\'/tmp/app-Zq8…'\n- Expected\n+ Received\n+ '/tmp/app-Zq81xB/x'"), true],
    ["changed multiline continuation", multiline("ygkNg7"), multiline("Zq81xB", "another value"), false],
    ["snapshot duration", snapshot(12), snapshot(19), false],
    ["timeout", report(entry("a", "Error: Test timed out in 100ms.")), report(entry("a", "Error: Test timed out in 500ms.")), true],
    ["compiler temp path", "Missing executable: /tmp/coord-ygkNg7/tool", "Missing executable: /tmp/coord-dk1w11/tool", true],
    ["swapped values", report(a, b), report(diff("a", "y"), diff("b", "x")), false],
    ["changed diff", report(a), report(diff("a", "y")), false],
    ["multiline text", assertion("one\n\ntwo"), assertion("one\ntwo"), false],
    ["same values in another assertion", frame(3, "expect(a)"), frame(3, "expect(b)"), false],
    ["later line", assertion("text\nTests 2 failed for x"), assertion("text\nTests 2 failed for y"), false],
    ["nested cause", frame(3, "expect(a)").replace("next", "next\nCaused by: one"), frame(3, "expect(a)").replace("next", "next\nCaused by: two"), false],
    ["extra identical case", report(a), report(a, a), false],
    ["durations in titles", report(entry("after 1ms", "Error: bad")), report(entry("after 2ms", "Error: bad")), false],
    ["short hex", assertion("abc1133"), assertion("abc4455"), false],
    ["digest", assertion("b".repeat(64)), assertion("a".repeat(64)), false],
    ["asserted duration", assertion("100ms"), assertion("500ms"), false],
    ["asserted timestamp", assertion(stamp), assertion(later), false],
    ["asserted UUID", assertion(logId), assertion(otherLogId), false],
    ["fixed paths", assertion("/tmp/app-source"), assertion("/tmp/app-target"), false],
    ["nested paths", assertion("/opt/tmp/app-AAbbcc"), assertion("/opt/tmp/app-DDeeff"), false],
    ["worktree paths", assertion("/tree/tmp/report-Alpha1/x"), assertion("/canonical/tmp/report-Bravo2/x"), false],
    ["home paths", assertion("~/tmp/report-Alpha1/x"), assertion("~/tmp/report-Bravo2/x"), false],
    ["preview without expansion", assertion("'alp…'\nchoices:\n+ 'alpha'\n+ 'beta'"), assertion("'bet…'\nchoices:\n+ 'alpha'\n+ 'beta'"), false]
  ] as const)("compares %s", (_name, left, right, same) => {
    const signature = (stderr: string) => failureDiagnostics({ exitCode: 1, stdout: "", stderr }, "/tree", "/canonical",
      ["/user/tmp/", "/real/tmp"]).signature;
    const first = signature(left), second = signature(right);
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(first === second).toBe(same);
  });

  it("keeps suites and later tests when a failure includes another command's footer", () => {
    const diagnose = (withExtra: boolean) => {
      const total = withExtra ? 3 : 2;
      const stderr = [
        banner("Suites", 1), entry("suite", "Error: child failed\n Duration  1s"), ruler(1, total),
        banner("Tests", total - 1), entry("a", "Error: child failed\n ELIFECYCLE  Command failed with exit code 1."), ruler(2, total),
        ...(withExtra ? [b, ruler(3, total)] : [])
      ].join("\n");
      return failureDiagnostics({ exitCode: 1, stdout: "", stderr }, "/tree", "/canonical");
    };
    const extra = diagnose(true);
    expect(extra.signature).not.toEqual(diagnose(false).signature);
    expect(extra.failedTests.map(test => test.title)).toEqual(["FAIL  suite", "FAIL  a", "FAIL  b"]);
    expect(extra.excerpt).toContain("FAIL  b");
  });

  it("keeps the outer failures when a command quotes a Vitest report", () => {
    const parent = entry("parent", `Error: command failed\n${report(entry("child", "Error: failed"))}\n Tests  1 failed (1)`);
    const diagnose = (...tests: string[]) => failureDiagnostics({ exitCode: 1, stdout: "", stderr: report(...tests) }, "/tree", "/canonical");
    const alone = diagnose(parent);
    expect(alone.failedTests.map(test => test.title)).toEqual(["FAIL  parent"]);
    for (const extra of [diagnose(parent, b), diagnose(b, parent)]) {
      expect(extra.signature).not.toBe(alone.signature);
      expect(extra.failedTests.map(test => test.title).sort()).toEqual(["FAIL  b", "FAIL  parent"]);
      expect(extra.excerpt).toContain("FAIL  b");
      expect(extra.excerpt).not.toContain("FAIL  child");
    }
  });

  it("recognizes the unprefixed macOS path when TMPDIR starts with /private", () => {
    const root = "/private/var/folders/x/user/T";
    const signature = (path: string) => failureDiagnostics({ exitCode: 1, stdout: "", stderr: assertion(path) },
      "/tree", "/canonical", [root]).signature;
    const prefixed = signature(`${root}/app-ygkNg7/tool`);
    expect(prefixed).not.toBeNull();
    expect(prefixed).toEqual(signature("/var/folders/x/user/T/app-Zq81xB/tool"));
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

  const failedResult = (
    stderr: string,
    logPath: string,
    options: {
      name?: string;
      note?: string | null;
      modified?: boolean;
      priorResults?: CheckResult[];
      signature?: string | null;
    } = {}
  ): Extract<RunVerificationResult, { status: "failed" }> => {
    const name = options.name ?? "compile";
    const failed: CheckResult = { name, argv: [name], exitCode: 1, logPath };
    const diagnostics = failureDiagnostics({ exitCode: 1, stdout: "", stderr }, "/tree", "/canonical");
    return {
      status: "failed",
      results: [...(options.priorResults ?? []), failed],
      failed,
      failure: `${name} failed with exit 1`,
      stderr,
      note: options.note ?? null,
      excerpt: diagnostics.excerpt,
      signature: options.signature === undefined ? diagnostics.signature : options.signature,
      failedTests: diagnostics.failedTests,
      modified: options.modified ?? false,
      environment: { platform: "darwin", arch: "arm64", node: "v26.0.0", env: {} }
    };
  };

  describe("decideFinalizationChecks", () => {
    const baselineSha = "1".repeat(40);
    const consensusSha = "2".repeat(40);
    const finalSha = "3".repeat(40);
    const firstSignal = "4".repeat(40);
    const secondSignal = "5".repeat(40);
    const policyDigest = "6".repeat(64);
    const issueSessionId = `issue-1:${baselineSha}`;
    const agent = "codex";
    const actionId = actionIdFor(agent);

    const decisionInput = (
      checked: RunVerificationResult,
      overrides: Partial<Omit<DecideFinalizationChecksInput, "checked">> = {}
    ): DecideFinalizationChecksInput => {
      const resolvedAgent = overrides.agent ?? agent;
      const resolvedActionId = overrides.actionId ?? actionId;
      return {
        observation: overrides.observation ?? {
          agent: resolvedAgent,
          actionId: resolvedActionId,
          submissionSha: firstSignal,
          productPin: finalSha,
          status: "satisfied",
          outstanding: []
        },
        issueSessionId,
        baselineSha,
        agent: resolvedAgent,
        actionId: resolvedActionId,
        consensusSha,
        policyDigest,
        selectedCommandCount: 1,
        checked,
        ...overrides
      };
    };

    it("sends unmatched failures back once, pauses on repeat for the same final commit, and resets when identity changes", () => {
      const common = ["first", "second", "third", "fourth"].map(name => diff(name, "same"));
      const note = "diagnostic retry also failed; the original failure is the outcome";
      const approved1 = failedResult(report(...common, diff("extra", "x"), common[0]), "/logs/candidate-1.log", { note });
      const baseline1 = failedResult(report(...common), "/logs/baseline-1.log");

      const first = decideFinalizationChecks(decisionInput(approved1, { baseline: baseline1 }));
      const expectedSummary1 =
        `finalization check (tier: checks) compile failed with exit 1: ${approved1.excerpt} (log: /logs/candidate-1.log); ${note}`;
      const expectedBaselineReason =
        `Frozen baseline ${baselineSha} did not establish the same failure: compile failed with exit 1.`;
      expect(first).toMatchObject({
        status: "rejected",
        outstanding: [
          expectedSummary1,
          `${expectedBaselineReason} ${baseline1.excerpt} (log: /logs/baseline-1.log)`,
          "Unmatched failures on the approved commit:\nFAIL  extra\nFAIL  first"
        ],
        correction: {
          baselineFailed: true,
          failure: { agent, actionId, finalSha, policyDigest, log: "/logs/candidate-1.log" }
        }
      });
      expect(first.finalRetry).toBeUndefined();

      const approved2 = failedResult(report(...common, diff("extra", "x"), common[0]), "/logs/candidate-2.log");
      const baseline2 = failedResult(report(...common), "/logs/baseline-2.log");
      const repeated = decideFinalizationChecks(decisionInput(approved2, {
        observation: {
          agent,
          actionId,
          submissionSha: secondSignal,
          productPin: finalSha,
          status: "satisfied",
          outstanding: []
        },
        baseline: baseline2,
        previousFailure: first.correction!.failure
      }));
      const expectedSummary2 =
        `finalization check (tier: checks) compile failed with exit 1: ${approved2.excerpt} (log: /logs/candidate-2.log)`;
      expect(repeated).toMatchObject({
        status: "retry",
        outstanding: [expectedSummary2],
        finalRetry: {
          issueSessionId,
          actionId,
          agent,
          submissionSha: secondSignal,
          consensusSha,
          finalSha,
          baselineSha,
          policyDigest,
          command: "compile",
          candidateExcerpt: approved2.excerpt,
          candidateLog: "/logs/candidate-2.log",
          baselineExcerpt: baseline2.excerpt,
          baselineLog: "/logs/baseline-2.log",
          repeated: {
            previousLog: "/logs/candidate-1.log",
            baselineResult: expectedBaselineReason
          }
        }
      });
      expect(repeated.correction).toBeUndefined();

      for (const [label, overrides] of [
        ["finalSha", {
          observation: {
            agent,
            actionId,
            submissionSha: secondSignal,
            productPin: "7".repeat(40),
            status: "satisfied" as const,
            outstanding: []
          }
        }],
        ["actionId", { actionId: actionIdFor(agent, 1) }],
        ["policyDigest", { policyDigest: "8".repeat(64) }],
        ["agent", { agent: "claude" }]
      ] as const) {
        const fresh = decideFinalizationChecks(decisionInput(approved2, {
          baseline: baseline2,
          previousFailure: first.correction!.failure,
          ...overrides
        }));
        expect(fresh.status, label).toBe("rejected");
        expect(fresh.finalRetry, label).toBeUndefined();
        expect(fresh.correction?.failure.log, label).toBe("/logs/candidate-2.log");
      }
    });

    it("accepts passes, defers waiting checks, and pauses shared failures only when unmodified, aligned, and signed", () => {
      const savedFailure = { agent, actionId, finalSha, policyDigest, log: "/logs/older.log" };
      const passedEntry: CheckResult = { name: "compile", argv: ["compile"], exitCode: 0, logPath: "/logs/pass.log" };
      const passed = decideFinalizationChecks(decisionInput({ status: "passed", results: [passedEntry] }, {
        previousFailure: savedFailure
      }));
      expect(passed).toMatchObject({
        status: "satisfied",
        checkResults: [passedEntry],
        policyDigest
      });
      expect(passed.finalRetry).toBeUndefined();
      expect(passed.correction).toBeUndefined();

      const waitingApproved = decideFinalizationChecks(decisionInput(
        { status: "waiting", results: [], waitingFor: "compile" },
        { previousFailure: savedFailure }
      ));
      expect(waitingApproved).toMatchObject({
        status: "retry",
        outstanding: ["waiting for another coordinator's verification of compile for this input; re-evaluating on a later tick"]
      });
      expect(waitingApproved.finalRetry).toBeUndefined();
      expect(waitingApproved.correction).toBeUndefined();

      const sharedCandidate = failedResult(report(diff("shared", "same")), "/logs/shared-candidate.log");
      const waitingBaseline = decideFinalizationChecks(decisionInput(sharedCandidate, {
        baseline: { status: "waiting", results: [], waitingFor: "compile" },
        previousFailure: savedFailure
      }));
      expect(waitingBaseline).toMatchObject({
        status: "retry",
        outstanding: ["waiting for another coordinator's verification of compile for this input; re-evaluating on a later tick"]
      });
      expect(waitingBaseline.finalRetry).toBeUndefined();
      expect(waitingBaseline.correction).toBeUndefined();

      const sharedBaseline = failedResult(report(diff("shared", "same")), "/logs/shared-baseline.log");
      for (const previousFailure of [undefined, savedFailure] as const) {
        const paused = decideFinalizationChecks(decisionInput(sharedCandidate, {
          baseline: sharedBaseline,
          previousFailure
        }));
        expect(paused.status).toBe("retry");
        expect(paused.correction).toBeUndefined();
        expect(paused.finalRetry).toMatchObject({
          finalSha,
          candidateExcerpt: sharedCandidate.excerpt,
          candidateLog: "/logs/shared-candidate.log",
          baselineExcerpt: sharedBaseline.excerpt,
          baselineLog: "/logs/shared-baseline.log"
        });
        expect(paused.finalRetry?.repeated).toBeUndefined();
      }

      const installPass: CheckResult = { name: "install", argv: ["install"], exitCode: 0, logPath: "/logs/install.log" };
      for (const [label, candidate, baseline] of [
        ["modified baseline", sharedCandidate, failedResult(report(diff("shared", "same")), "/logs/mod.log", { modified: true })],
        ["unequal result counts",
          failedResult(report(diff("shared", "same")), "/logs/two.log", { priorResults: [installPass] }),
          sharedBaseline],
        ["absent signature",
          failedResult("plain exit 1", "/logs/nosig-1.log", { signature: null }),
          failedResult("plain exit 1", "/logs/nosig-2.log", { signature: null })]
      ] as const) {
        const rejected = decideFinalizationChecks(decisionInput(candidate, {
          selectedCommandCount: candidate.results.length,
          baseline
        }));
        expect(rejected.status, label).toBe("rejected");
        expect(rejected.finalRetry, label).toBeUndefined();
        expect(rejected.correction?.baselineFailed, label).toBe(true);
      }
    });

    it.each([
      {
        label: "passing baseline",
        checked: () => failedResult(report(diff("only-approved", "x")), "/logs/cand-pass-base.log"),
        selectedCommandCount: 1,
        baseline: {
          status: "passed" as const,
          results: [{ name: "compile", argv: ["compile"], exitCode: 0, logPath: "/logs/base-pass.log" }]
        },
        reason: `Frozen baseline ${baselineSha} passed.`,
        baselineLog: "/logs/base-pass.log"
      },
      {
        label: "approved tracked modifications",
        checked: () => failedResult(report(diff("dirty", "x")), "/logs/cand-dirty.log", { modified: true }),
        selectedCommandCount: 1,
        baseline: undefined,
        reason: "The command or its probes modified tracked inputs.",
        baselineLog: undefined
      },
      {
        label: "issue-added check",
        checked: () => failedResult(report(diff("added", "x")), "/logs/cand-added.log", {
          name: "native",
          priorResults: [{ name: "compile", argv: ["compile"], exitCode: 0, logPath: "/logs/compile-ok.log" }]
        }),
        selectedCommandCount: 1,
        baseline: undefined,
        reason: "Check native was added by this issue and does not apply to the frozen baseline.",
        baselineLog: undefined
      },
      {
        label: "missing baseline commit",
        checked: () => failedResult(report(diff("missing", "x")), "/logs/cand-missing.log"),
        selectedCommandCount: 1,
        baseline: undefined,
        reason: `Frozen baseline ${baselineSha} is unavailable for comparison.`,
        baselineLog: undefined
      },
      {
        label: "modified-and-added precedence",
        checked: () => failedResult(report(diff("both", "x")), "/logs/cand-both.log", {
          name: "native",
          modified: true,
          priorResults: [{ name: "compile", argv: ["compile"], exitCode: 0, logPath: "/logs/compile-ok.log" }]
        }),
        selectedCommandCount: 1,
        baseline: { status: "passed" as const, results: [] },
        reason: "The command or its probes modified tracked inputs.",
        baselineLog: undefined
      }
    ])("routes $label without baseline-failure warning and pauses on repeat", ({ checked, selectedCommandCount, baseline, reason, baselineLog }) => {
      const firstCandidate = checked();
      const first = decideFinalizationChecks(decisionInput(firstCandidate, { selectedCommandCount, baseline }));
      expect(first.status).toBe("rejected");
      expect(first.finalRetry).toBeUndefined();
      expect(first.correction?.baselineFailed).toBe(false);
      expect(first.outstanding).toEqual([
        `finalization check (tier: checks) ${firstCandidate.failure}: ${firstCandidate.excerpt} (log: ${firstCandidate.failed.logPath})`,
        baselineLog ? `${reason} (log: ${baselineLog})` : reason
      ]);

      const secondCandidate = failedResult(firstCandidate.stderr, "/logs/repeat-attempt.log", {
        name: firstCandidate.failed.name,
        modified: firstCandidate.modified,
        priorResults: firstCandidate.results.slice(0, -1)
      });
      const second = decideFinalizationChecks(decisionInput(secondCandidate, {
        selectedCommandCount,
        baseline,
        previousFailure: first.correction!.failure
      }));
      expect(second.status).toBe("retry");
      expect(second.correction).toBeUndefined();
      expect(second.finalRetry).toMatchObject({
        candidateLog: "/logs/repeat-attempt.log",
        baselineLog,
        baselineExcerpt: undefined,
        repeated: {
          previousLog: firstCandidate.failed.logPath,
          baselineResult: reason
        }
      });
    });
  });

  const finalGate = (processRunner?: ProcessRunner, withOlderSignal = false) => {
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
    const { complete: marker, action } = agentRuntimePaths(paths, agent);
    git(seed, "branch", "-m", "issue-1/codex");
    const submit = (pin: string) => {
      mkdirSync(join(seed, ".signals/issue-1"), { recursive: true });
      writeFileSync(join(seed, path), JSON.stringify({ protocolVersion: 1, issue: 1, issueSessionId: start.issueSessionId,
        agent, artifact: "finalization", consensusSha, finalSha: pin, checks: [] }));
      git(seed, "add", path);
      git(seed, "commit", "--allow-empty", "-qm", "publish finalization signal");
      const sha = git(seed, "rev-parse", "HEAD");
      writeFileSync(marker, sha);
      return sha;
    };
    const cleanup = () => {
      git(seed, "rm", "-q", path);
      git(seed, "commit", "-qm", "clean up finalization signal");
      return git(seed, "rev-parse", "HEAD");
    };
    const older = withOlderSignal ? submit(finalSha) : undefined;
    const pin = withOlderSignal ? cleanup() : finalSha;
    const submissionSha = submit(pin);
    const mirror = new BareMirror(paths.mirror, seed);
    const publish = vi.spyOn(mirror, "publishBranch").mockResolvedValue();
    const open = vi.fn(async () => ({ url: "https://github.com/example/project/pull/1" }));
    const messages: string[] = [];
    const tick = () => new CoordinatorRunLoop(paths, { tmux: null, mirror, pullRequestOpener: open, processRunner,
      log: message => messages.push(message) }).runTick();
    return { paths, start, tool, marker, action, publish, open, tick, messages, submit, cleanup, older, submissionSha, consensusSha, finalSha: pin };
  };

  it("pauses for the two shared Vitest failures from #325 despite noisy passing tests", async () => {
    const vendor = "test/vendor.test.ts > leaves a human clone able to commit even with the committed hooks switched on";
    const tmux = "test/tmux.test.ts > copies real drags from all seven agent windows and protects control across window switches";
    const gate = finalGate(async (_argv, cwd) => {
      const baseline = readFileSync(join(cwd, "src/a.ts"), "utf8") === "baseline\n";
      const path = baseline ? `/tmp/app-J0nN3k/${logId}.log` : `/tmp/app-kj5C17/${otherLogId}.log`;
      const line = baseline ? 11 : 42;
      const one = entry(vendor, `AssertionError: unexpected ${path} on ${git(cwd, "rev-parse", "HEAD")}\n ❯ test/vendor.test.ts:${line}:4`);
      const two = entry(tmux, "AssertionError: expected false to be true");
      return { exitCode: 1, stdout: `Missing executable: ${path} (ENOENT)\nTypeError: decoy ${line}`,
        stderr: `compiler error decoy ${line}\n${baseline ? report(one, two) : report(two, one)}` };
    });
    const paused = await gate.tick();
    expect(paused.paused).toBe(true);
    expect(paused.finalRetry?.repeated).toBeUndefined();
    for (const excerpt of [paused.finalRetry!.candidateExcerpt, paused.finalRetry!.baselineExcerpt]) {
      expect(excerpt).toContain(vendor);
      expect(excerpt).toContain(tmux);
      expect(excerpt).not.toMatch(/decoy|Missing executable/);
    }
    expect(readFileSync(gate.marker, "utf8")).toBe(gate.submissionSha);
    expect(readJournal(gate.paths).filter(event => event.type === "verify-result")).toHaveLength(0);
    expect(gate.publish).not.toHaveBeenCalled();
    expect(gate.open).not.toHaveBeenCalled();
  });

  it("corrects extra failures once, pauses on repeat, and publishes a newer cleanup", async () => {
    const common = ["first", "second", "third", "fourth"].map(name => diff(name, "same"));
    const gate = finalGate();
    const { paths, tick, start, finalSha, publish, open } = gate;
    const requests: Array<{ pin: string; execution?: string }> = [];
    let repaired = "";
    let logCount = 0;
    const spy = vi.spyOn(verificationRunner, "runVerification").mockImplementation(async (input) => {
      requests.push({ pin: input.pin, execution: input.execution });
      if (repaired !== "" && input.pin === repaired) {
        return {
          status: "passed",
          results: [{ name: "compile", argv: [gate.tool], exitCode: 0, logPath: `/logs/pass-${++logCount}.log` }]
        };
      }
      if (input.pin === finalSha) {
        return failedResult(report(...common, diff("extra", "x"), common[0]), `/logs/candidate-${++logCount}.log`);
      }
      if (input.pin === start.baselineSha) {
        return failedResult(report(...common), `/logs/baseline-${++logCount}.log`);
      }
      throw new Error(`Unexpected verification pin ${input.pin}`);
    });
    try {
      const corrected = await tick();
      const action = readFileSync(gate.action, "utf8");
      expect(action).toContain("Unmatched failures on the approved commit:\nFAIL  extra\nFAIL  first");
      expect(corrected.finalFailure?.finalSha).toBe(finalSha);
      expect(corrected.paused).toBe(false);
      expect(gate.messages.join("\n")).toContain("starting commit also failed");
      expect(gate.messages.join("\n")).not.toContain("no owner action needed");

      const submissionSha = gate.submit(finalSha);
      expect(submissionSha).not.toBe(gate.submissionSha);
      const paused = await tick();
      expect(paused.paused).toBe(true);
      expect(paused.finalRetry).toMatchObject({ finalSha, submissionSha, repeated: { previousLog: corrected.finalFailure!.log } });
      const status = renderIssueReport(start, paused);
      expect(status).toContain("failed again");
      expect(status).toContain("coord resume");
      for (const log of [corrected.finalFailure!.log, paused.finalRetry!.candidateLog, paused.finalRetry!.baselineLog]) {
        expect(status).toContain(log);
      }
      expect(readJournal(paths).filter(event => event.type === "verify-result")).toHaveLength(1);
      expect(readFileSync(gate.action, "utf8")).toBe(action);
      expect(publish).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();

      repaired = gate.cleanup();
      const replacement = gate.submit(repaired);
      setOwnerPause(paths, false);
      const done = await tick();
      expect(requests).toEqual([
        { pin: finalSha, execution: undefined },
        { pin: start.baselineSha, execution: "baseline" },
        { pin: finalSha, execution: undefined },
        { pin: start.baselineSha, execution: "baseline" },
        { pin: repaired, execution: undefined }
      ]);
      expect(done.finalRetry).toBeUndefined();
      expect(done.finalFailure).toBeUndefined();
      expect(done.accepted.find(a => a.stepId === "R7.finalize")).toMatchObject({ submissionSha: replacement, productPin: repaired });
      expect(publish).toHaveBeenCalledExactlyOnceWith(repaired, "issue-1/codex-final");
      expect(open).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("ignores an unknown commit ID and an older signal on resume and rechecks the paused submission", async () => {
    const gate = finalGate(undefined, true);
    const { paths, start, finalSha, submissionSha, consensusSha, publish, open, tick } = gate;
    const agent = "codex";
    const actionId = actionIdFor(agent);
    const policyDigest = effectiveCheckDigest(start, start.checks);
    const common = [diff("first", "same")];
    const extraReport = report(...common, diff("extra", "x"));
    const baseReport = report(...common);
    const baseDecision = {
      issueSessionId: start.issueSessionId,
      baselineSha: start.baselineSha,
      agent,
      actionId,
      consensusSha,
      policyDigest,
      selectedCommandCount: start.checks.length
    };
    const first = decideFinalizationChecks({
      ...baseDecision,
      observation: { agent, actionId, submissionSha: gate.older!, productPin: finalSha, status: "satisfied", outstanding: [] },
      checked: failedResult(extraReport, "/logs/seed-prev.log"),
      baseline: failedResult(baseReport, "/logs/seed-base-1.log")
    });
    const second = decideFinalizationChecks({
      ...baseDecision,
      observation: { agent, actionId, submissionSha, productPin: finalSha, status: "satisfied", outstanding: [] },
      checked: failedResult(extraReport, "/logs/seed-curr.log"),
      baseline: failedResult(baseReport, "/logs/seed-base-2.log"),
      previousFailure: first.correction!.failure
    });
    const initial = readCursorsState(paths);
    const verifying = replaceCursor(initial, agent, { status: "verifying", submissionSha }, initial.updatedAt);
    writeCursorsState(paths, cursorsStateSchema.parse(setPaused(
      { ...verifying, finalFailure: first.correction!.failure, finalRetry: second.finalRetry },
      true,
      initial.updatedAt
    )));

    const requests: Array<{ pin: string; execution?: string }> = [];
    let logCount = 0;
    const spy = vi.spyOn(verificationRunner, "runVerification").mockImplementation(async (input) => {
      requests.push({ pin: input.pin, execution: input.execution });
      if (input.pin === finalSha) return failedResult(extraReport, `/logs/retry-candidate-${++logCount}.log`);
      if (input.pin === start.baselineSha) return failedResult(baseReport, `/logs/retry-baseline-${++logCount}.log`);
      throw new Error(`Unexpected verification pin ${input.pin}`);
    });
    try {
      for (const [stale, expectedDiagnostic] of [
        ["0".repeat(40), "is not reachable from origin/issue-1/codex"],
        [gate.older!, "The cleanup commit does not follow the paused submission."]
      ] as const) {
        writeFileSync(gate.marker, stale);
        setOwnerPause(paths, false);
        requests.length = 0;
        gate.messages.length = 0;
        const retried = await tick();
        const output = gate.messages.join("\n");
        expect(output).toContain(expectedDiagnostic);
        expect(output).toContain(`Rechecking paused submission ${submissionSha}.`);
        expect(requests).toEqual([
          { pin: finalSha, execution: "fresh" },
          { pin: start.baselineSha, execution: "baseline" }
        ]);
        expect(retried.paused).toBe(true);
        expect(retried.finalRetry?.submissionSha).toBe(submissionSha);
        expect(retried.finalFailure).toEqual(first.correction!.failure);
      }
      expect(readJournal(paths).filter(event => event.type === "verify-result")).toHaveLength(0);
      expect(publish).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("pauses on a shared missing tool and publishes the original verified pin after owner repair", async () => {
    const { paths, start, tool, marker, publish, open, tick, submissionSha, finalSha } = finalGate();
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
