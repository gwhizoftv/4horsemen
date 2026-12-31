import { existsSync, mkdirSync, realpathSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { changePlainClone, plainClone } from "./support/plainClones.js";
import { plainHistory } from "./support/plainHistory.js";
import { git, headOf } from "./support/workspaceFixture.js";
import { BareMirror } from "../src/mirror.js";
import { agentRuntimePaths } from "../src/paths.js";
import { markActionInjected, orderAgentAction } from "../src/agentLifecycle.js";
import { buildOrder, CoordinatorRunLoop, decideFinalizationChecks, type RunLoopDependencies } from "../src/runLoop.js";
import * as checkAmendments from "../src/checkAmendments.js";
import { sha256 } from "../src/hash.js";
import * as verification from "../src/verificationRunner.js";
import { cursorsStateSchema, readCursorsState, readJournal, readStartState, replaceCursor, setPaused, writeCursorsState } from "../src/state.js";
import { renderIssueReport } from "../src/issueReport.js";
import { setOwnerPause } from "../src/ownerControls.js";
import { randomUUID } from "node:crypto";
import { hookVerificationRecorder, createVerificationIngestor, verificationMeasurement } from "../src/verificationLog.js";
import * as stateModule from "../src/state.js";
import { actionIdFor, fixture, seedPendingPublication } from "./support/runLoopFixture.js";

vi.mock("../src/gitExec.js", async (importOriginal) =>
  (await import("./support/plainClones.js")).withPlainClones(await importOriginal()));

const { failureDiagnostics } = verification;

describe("coordinator verification gates", () => {
  const cached = { inputs: "tree-excluding-evidence" as const, env: [], probes: [["probe"]] };
  /** Real commits by default; `plainHistory` where Git's part is covered by a case that keeps them. */
  const gateFixture = (mode: "coordinator" | "local", history?: typeof plainHistory) => {
    const { root, paths } = fixture();
    const seed = join(root, "gate-seed");
    mkdirSync(join(seed, "src"), { recursive: true });
    const plain = history?.(paths.mirror, seed);
    if (!plain) git(seed, "init", "-q");
    const commit = (message: string): string => {
      if (plain) return plain.commit();
      git(seed, "add", ".");
      git(seed, "commit", "-qm", message);
      return headOf(seed);
    };
    writeFileSync(join(seed, "src/a.ts"), "baseline\n");
    const baselineSha = commit("baseline");
    mkdirSync(join(seed, ".signals/issue-1"), { recursive: true });
    writeFileSync(join(seed, "src/a.ts"), "implementation\n");
    writeFileSync(join(seed, ".signals/issue-1/implementation-ready-codex.json"), "{}\n");
    const implementationPin = commit("implementation");
    writeFileSync(join(seed, ".signals/issue-1/revision-ready-codex.json"), "{}\n");
    const consensusSha = commit("evidence only");
    rmSync(join(seed, ".signals"), { recursive: true });
    const finalSha = commit("evidence cleanup");
    if (!plain) git(root, "clone", "--bare", "-q", seed, paths.mirror);
    const dependencies: RunLoopDependencies = { tmux: null, ...(plain ? plain.dependencies : { mirror: new BareMirror(paths.mirror, seed) }) };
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
    const loop = () => new CoordinatorRunLoop(paths, { ...dependencies, processRunner });
    const observe = (stepId: "R4.implement" | "R6.revise" | "R6.final-fix", productPin: string) => {
      const order = buildOrder(paths, readStartState(paths), readCursorsState(paths), "codex", stepId, stepId === "R4.implement" ? null : 1);
      return { order, observation: { agent: "codex", actionId: order.actionId, submissionSha: productPin,
        status: "satisfied" as const, outstanding: [], productPin } };
    };
    return { paths, seed, dependencies, calls, loop, observe, implementationPin, consensusSha, finalSha, fail: (name: string | null) => { failing = name; } };
  };

  const isBaseline = (worktree: string) => readFileSync(join(worktree, "src/a.ts"), "utf8") === "baseline\n";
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
    const { dependencies, paths, consensusSha, finalSha } = gateFixture("local", plainHistory);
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
    const loop = new CoordinatorRunLoop(paths, { ...dependencies,
      log: (message) => { logs.push(message); },
      processRunner: async (_argv, cwd) => {
        const baseline = isBaseline(cwd);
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

  const sharedFailures = ["first", "second", "third", "fourth"].map(name => diff(name, "same"));
  const baselineReport = report(...sharedFailures);
  const approvedReport = report(...sharedFailures, diff("extra", "x"), sharedFailures[0]);
  const failedCompile = (logPath: string, stderr = approvedReport): Extract<verification.RunVerificationResult, { status: "failed" }> => {
    const failed = { name: "compile", argv: ["compile"], exitCode: 1, logPath };
    return {
      status: "failed", failed, results: [failed], stderr, failure: "compile failed with exit 1", note: null,
      ...failureDiagnostics({ exitCode: 1, stdout: "", stderr }, "/tree", "/canonical"),
      modified: false, environment: { platform: "linux", arch: "x64", node: "v26", env: {} }
    };
  };
  const passedCompile = { status: "passed" as const, results: [{ name: "compile", argv: ["compile"], exitCode: 0, logPath: "pass.log" }] };

  describe("final check decisions", () => {
    const order = { agent: "codex", actionId: actionIdFor("codex") };
    const start = { issueSessionId: "issue-1", baselineSha: "a".repeat(40) };
    const observation = { ...order, submissionSha: "b".repeat(40), productPin: "c".repeat(40), status: "satisfied" as const, outstanding: [] };
    const checked = failedCompile("first.log");
    const baseline = failedCompile("baseline.log", baselineReport);
    const input = { start, order, observation, consensusSha: "d".repeat(40), policyDigest: "e".repeat(64),
      selectedCommandCount: 1, checked, baseline };
    const previous = { ...order, finalSha: observation.productPin, policyDigest: input.policyDigest, log: checked.failed.logPath! };

    it("returns the unmatched occurrences once and pauses on a new signal for the same product", () => {
      const result = decideFinalizationChecks({ ...input, checked: { ...checked, note: "diagnostic retry also failed" } });
      expect(result.status).toBe("rejected");
      expect(result.correction).toEqual({ failure: previous, baselineFailed: true });
      expect(result.outstanding).toEqual([
        `finalization check (tier: checks) compile failed with exit 1: ${checked.excerpt} (log: first.log); diagnostic retry also failed`,
        `Frozen baseline ${start.baselineSha} did not establish the same failure: ${baseline.failure}. ${baseline.excerpt} (log: baseline.log)`,
        "Unmatched failures on the approved commit:\nFAIL  extra\nFAIL  first"
      ]);
      const submissionSha = "f".repeat(40);
      const repeat = decideFinalizationChecks({ ...input, observation: { ...observation, submissionSha },
        checked: failedCompile("second.log"), previous: result.correction!.failure });
      expect(repeat.status).toBe("retry");
      expect(repeat.correction).toBeUndefined();
      expect(repeat.outstanding).toEqual([`finalization check (tier: checks) compile failed with exit 1: ${checked.excerpt} (log: second.log)`]);
      expect(repeat.finalRetry).toEqual({
        ...start, ...order, submissionSha, consensusSha: input.consensusSha, finalSha: observation.productPin, policyDigest: input.policyDigest,
        command: "compile", candidateLog: "second.log", candidateExcerpt: checked.excerpt, baselineLog: "baseline.log",
        baselineExcerpt: baseline.excerpt, repeated: { previousLog: "first.log",
          baselineResult: `Frozen baseline ${start.baselineSha} did not establish the same failure: ${baseline.failure}.` }
      });
    });

    it.each([
      { finalSha: "f".repeat(40) }, { actionId: actionIdFor("codex", 1) }, { policyDigest: "f".repeat(64) }, { agent: "claude" }
    ])("starts a new correction when the prior failure differs by %o", changed => {
      const result = decideFinalizationChecks({ ...input, previous: { ...previous, ...changed } });
      expect(result.status).toBe("rejected");
      expect(result.correction?.failure).toEqual(previous);
      expect(result.finalRetry).toBeUndefined();
    });

    it("accepts a pass and waits on either run without pausing, even after a correction", () => {
      const waiting = { status: "waiting" as const, results: [], waitingFor: "compile" };
      expect(decideFinalizationChecks({ ...input, checked: passedCompile, baseline: undefined, previous }))
        .toEqual({ ...observation, checkResults: passedCompile.results, policyDigest: input.policyDigest });
      for (const runs of [{ checked: waiting, baseline: undefined }, { checked, baseline: waiting }]) {
        expect(decideFinalizationChecks({ ...input, ...runs, previous })).toEqual({
          ...observation, status: "retry",
          outstanding: ["waiting for another coordinator's verification of compile for this input; re-evaluating on a later tick"]
        });
      }
    });

    it("pauses for a shared failure before considering any previous correction", () => {
      const shared = failedCompile("shared.log");
      for (const saved of [undefined, previous]) {
        const result = decideFinalizationChecks({ ...input, baseline: shared, previous: saved });
        expect(result.status).toBe("retry");
        expect(result.finalRetry).toMatchObject({ candidateLog: "first.log", baselineLog: "shared.log",
          candidateExcerpt: checked.excerpt, baselineExcerpt: shared.excerpt });
        expect(result.finalRetry?.repeated).toBeUndefined();
      }
      // The baseline can stop at compile even when the approved run reaches test.
      const failedTest = { ...checked.failed, name: "test", argv: ["test"] };
      for (const comparison of [
        { baseline: { ...shared, modified: true } },
        { selectedCommandCount: 2, baseline: shared,
          checked: { ...checked, results: [...passedCompile.results, failedTest], failed: failedTest, failure: "test failed with exit 1" } },
        { checked: { ...checked, signature: null }, baseline: { ...shared, signature: null } }
      ]) {
        const result = decideFinalizationChecks({ ...input, ...comparison });
        expect(result.status).toBe("rejected");
        expect(result.correction).toEqual({ failure: previous, baselineFailed: true });
        expect(result.finalRetry).toBeUndefined();
      }
    });

    const modified = "The command or its probes modified tracked inputs.";
    it.each([
      ["passing baseline", checked, 1, passedCompile, `Frozen baseline ${start.baselineSha} passed.`, "pass.log"],
      ["missing baseline", checked, 1, undefined, `Frozen baseline ${start.baselineSha} is unavailable for comparison.`, undefined],
      ["modified inputs", { ...checked, modified: true }, 1, undefined, modified, undefined],
      ["added check modifying inputs", { ...checked, modified: true }, 0, undefined, modified, undefined],
      ["added check", checked, 0, undefined, "Check compile was added by this issue and does not apply to the frozen baseline.", undefined]
    ] as const)("keeps the %s reason on correction and repeat", (_name, approved, count, comparison, reason, log) => {
      const request = { ...input, checked: approved, selectedCommandCount: count, baseline: comparison };
      const first = decideFinalizationChecks(request);
      expect(first.status).toBe("rejected");
      expect(first.correction).toEqual({ failure: previous, baselineFailed: false });
      expect(first.outstanding[1]).toBe(reason + (log ? ` (log: ${log})` : ""));
      const repeat = decideFinalizationChecks({ ...request, previous });
      expect(repeat.status).toBe("retry");
      expect(repeat.finalRetry?.repeated).toEqual({ previousLog: "first.log", baselineResult: reason });
      expect(repeat.finalRetry?.baselineLog).toBe(log);
      expect(repeat.finalRetry?.baselineExcerpt).toBeUndefined();
    });
  });

  const finalGate = (withOlderSignal = false) => {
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
      const sha = headOf(seed);
      writeFileSync(marker, sha);
      return sha;
    };
    const cleanup = () => {
      git(seed, "rm", "-q", path);
      git(seed, "commit", "-qm", "clean up finalization signal");
      return headOf(seed);
    };
    const older = withOlderSignal ? submit(finalSha) : undefined;
    const pin = withOlderSignal ? cleanup() : finalSha;
    const submissionSha = submit(pin);
    const mirror = new BareMirror(paths.mirror, seed);
    const publish = vi.spyOn(mirror, "publishBranch").mockResolvedValue();
    const open = vi.fn(async () => ({ url: "https://github.com/example/project/pull/1" }));
    const messages: string[] = [];
    const tick = () => new CoordinatorRunLoop(paths, { tmux: null, mirror, pullRequestOpener: open,
      log: message => messages.push(message) }).runTick();
    return { paths, start, tool, marker, action, publish, open, tick, messages, submit, cleanup, older, consensusSha, submissionSha, finalSha: pin };
  };

  it("pauses for the two shared Vitest failures from #325 despite noisy passing tests", async () => {
    const vendor = "test/vendor.test.ts > leaves a human clone able to commit even with the committed hooks switched on";
    const tmux = "test/tmux.test.ts > copies real drags from all seven agent windows and protects control across window switches";
    const { paths, dependencies, consensusSha, finalSha } = gateFixture("local", plainHistory);
    const start = { ...readStartState(paths), checks: [{ name: "compile", argv: ["compile"] }] };
    const cursors = readCursorsState(paths);
    const order = { ...buildOrder(paths, start, cursors, "codex", "R7.finalize", null),
      inputs: [{ agent: "codex", commitSha: consensusSha, path: "signal", kind: "consensus" }] };
    const loop = new CoordinatorRunLoop(paths, { ...dependencies, log: () => undefined, processRunner: async (_argv, cwd) => {
      const baseline = isBaseline(cwd);
      const path = baseline ? `/tmp/app-J0nN3k/${logId}.log` : `/tmp/app-kj5C17/${otherLogId}.log`;
      const line = baseline ? 11 : 42;
      const one = entry(vendor, `AssertionError: unexpected ${path} on ${baseline ? start.baselineSha : finalSha}\n ❯ test/vendor.test.ts:${line}:4`);
      const two = entry(tmux, "AssertionError: expected false to be true");
      return { exitCode: 1, stdout: `Missing executable: ${path} (ENOENT)\nTypeError: decoy ${line}`,
        stderr: `compiler error decoy ${line}\n${baseline ? report(one, two) : report(two, one)}` };
    } });
    const paused = await loop.verifyFinalizationChecks(start, order, { agent: "codex", actionId: order.actionId,
      submissionSha: "e".repeat(40), productPin: finalSha, status: "satisfied", outstanding: [] }, cursors);
    expect(paused.status).toBe("retry");
    expect(paused.finalRetry?.repeated).toBeUndefined();
    for (const excerpt of [paused.finalRetry!.candidateExcerpt, paused.finalRetry!.baselineExcerpt]) {
      expect(excerpt).toContain(vendor);
      expect(excerpt).toContain(tmux);
      expect(excerpt).not.toMatch(/decoy|Missing executable/);
    }
  });

  // Keep the real evidence and ancestry checks, but skip worktrees for synthetic compile results.
  const stubFinalChecks = (gate: ReturnType<typeof finalGate>) => {
    const checks: { requests: [string, verification.RunVerificationInput["execution"]][]; passingPin?: string } = { requests: [] };
    const runner = vi.spyOn(verification, "runVerification").mockImplementation(async ({ pin, execution, commands }) => {
      expect(commands).toEqual(gate.start.checks);
      const attempt = checks.requests.push([pin, execution]);
      if (pin === checks.passingPin) return { status: "passed", results: [{ ...commands[0], exitCode: 0 }] };
      if (pin === gate.finalSha) return failedCompile(`approved-${attempt}.log`);
      if (pin === gate.start.baselineSha) return failedCompile(`baseline-${attempt}.log`, baselineReport);
      throw new Error(`Unexpected verification pin ${pin}`);
    });
    onTestFinished(() => { runner.mockRestore(); });
    return checks;
  };

  it("corrects extra failures once and publishes a newer cleanup after a repeat pause", async () => {
    const gate = finalGate();
    const checks = stubFinalChecks(gate);
    const { paths, tick, start, finalSha, publish, open } = gate;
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
    const repaired = gate.cleanup();
    checks.passingPin = repaired;
    const replacement = gate.submit(repaired);
    setOwnerPause(paths, false);
    const done = await tick();
    expect(checks.requests).toEqual([
      [finalSha, undefined], [start.baselineSha, "baseline"],
      [finalSha, undefined], [start.baselineSha, "baseline"], [repaired, undefined]
    ]);
    expect(done.finalRetry).toBeUndefined();
    expect(done.finalFailure).toBeUndefined();
    expect(done.accepted.find(a => a.stepId === "R7.finalize")).toMatchObject({ submissionSha: replacement, productPin: repaired });
    expect(publish).toHaveBeenCalledExactlyOnceWith(repaired, "issue-1/codex-final");
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("rechecks the paused submission after an unknown commit or older signal", async () => {
    const gate = finalGate(true);
    const { paths, start, consensusSha, submissionSha, finalSha } = gate;
    const { requests } = stubFinalChecks(gate);
    const cursors = readCursorsState(paths);
    const order = { agent: "codex", actionId: cursors.agents.codex!.actionId! };
    const observation = { ...order, submissionSha, productPin: finalSha, status: "satisfied" as const, outstanding: [] };
    const input = { start, order, observation, consensusSha, policyDigest: checkAmendments.effectiveCheckDigest(start, start.checks),
      selectedCommandCount: start.checks.length, baseline: failedCompile("baseline.log", baselineReport) };
    const finalFailure = decideFinalizationChecks({ ...input, checked: failedCompile("first.log") }).correction!.failure;
    const { finalRetry } = decideFinalizationChecks({ ...input, checked: failedCompile("second.log"), previous: finalFailure });
    const verifying = replaceCursor(cursors, order.agent, { status: "verifying", submissionSha });
    writeCursorsState(paths, setPaused({ ...verifying, finalFailure, finalRetry }, true));

    for (const [marker, reason] of [
      ["0".repeat(40), "is not reachable from origin/issue-1/codex"],
      [gate.older!, "The cleanup commit does not follow the paused submission."]
    ]) {
      writeFileSync(gate.marker, marker);
      setOwnerPause(paths, false);
      requests.length = 0;
      const retried = await gate.tick();
      expect(gate.messages.join("\n")).toContain(`${reason} Rechecking paused submission ${submissionSha}.`);
      expect(requests).toEqual([[finalSha, "fresh"], [start.baselineSha, "baseline"]]);
      expect(retried.paused).toBe(true);
      expect(retried.finalRetry?.submissionSha).toBe(submissionSha);
      expect(retried.finalFailure).toEqual(finalFailure);
    }
    expect(readJournal(paths).some(event => event.type === "verify-result")).toBe(false);
    expect(gate.publish).not.toHaveBeenCalled();
    expect(gate.open).not.toHaveBeenCalled();
  });

  it("pauses on a shared missing tool and publishes the original verified pin after owner repair", async () => {
    const { paths, start, tool, marker, publish, open, tick, submissionSha, finalSha } = finalGate();
    const paused = await tick();
    expect(paused.finalRetry).toMatchObject({ finalSha, submissionSha, baselineSha: start.baselineSha });
    expect(paused.paused).toBe(true);
    expect(readFileSync(marker, "utf8")).toBe(submissionSha);
    expect(readJournal(paths).filter(event => event.type === "verify-result")).toHaveLength(0);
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
    // Only the consensus case has a consensus pin after the implementation, so only it needs real ancestry.
    const plain = profile !== "consensus";
    const gate = gateFixture("local", plain ? plainHistory : undefined);
    if (plain) {
      const record = vi.spyOn(checkAmendments, "recordCheckAddition").mockImplementation((_mirror, issue, proposal) =>
        ({ id: sha256(JSON.stringify({ issue, proposal })), issue, proposal, blobs: { "src/a.ts": "b".repeat(40) }, activationPins: [] }));
      onTestFinished(() => { record.mockRestore(); });
    }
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
    let pushes = 0;
    gate.dependencies.mirror!.publishBranch = async () => { pushes++; };
    const publishLoop = () => new CoordinatorRunLoop(gate.paths, { ...gate.dependencies,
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
    const gate = gateFixture("coordinator", plainHistory);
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

  it("runs proposed checks during R6.ballot review and reuses matching receipts across R7 cleanup", async () => {
    const gate = gateFixture("local");
    const proposal = {
      implementationCommitSha: gate.implementationPin,
      commands: [{ name: "extra", argv: ["extra"] }],
      entryPointPaths: ["src/a.ts"],
      description: "Extra regression check"
    };
    const start = { ...readStartState(gate.paths), reviewVerification: true,
      agents: readStartState(gate.paths).agents.slice(0, 2) };
    writeFileSync(gate.paths.start, JSON.stringify(start));
    const now = start.createdAt;
    const base = readCursorsState(gate.paths);
    const activeRoster = ["claude", "codex"];
    const implSub = {
      stepId: "R4.implement" as const, agent: "codex", round: null, submissionSha: gate.implementationPin,
      productPin: gate.implementationPin, path: ".signals/issue-1/implementation-ready-codex.json",
      acceptedAt: now, checkProposal: proposal
    };
    const revSub = {
      stepId: "R6.revise" as const, agent: "codex", round: 1, submissionSha: gate.consensusSha,
      productPin: gate.consensusSha, path: ".signals/issue-1/revision-ready-codex-round-1.json", acceptedAt: now
    };
    writeCursorsState(gate.paths, cursorsStateSchema.parse({
      ...base,
      activeRoster,
      issueCursor: { stepId: "R6.ballot", gateId: "gate-6-consensus", round: 1 },
      derived: {
        ...base.derived,
        implementationSelection: {
          kind: "implementation-selection", algorithm: "plurality-active-roster-v1",
          inputSetHash: "b".repeat(64), activeRoster,
          inputs: [{ kind: "implementation", agent: "codex", submissionSha: implSub.submissionSha, path: implSub.path, productPin: gate.implementationPin }],
          decisionId: `implementation-selection:${"b".repeat(64)}`, supersedes: null, decidedAt: now,
          winner: "codex", implementationPin: gate.implementationPin, reviser: "codex"
        }
      },
      accepted: [implSub, revSub]
    }));

    const afterReview = await gate.loop().runTick();
    expect(gate.calls.filter((call) => call !== "probe")).toEqual(["install", "lint", "build", "e2e", "extra"]);
    const record = afterReview.reviewVerification?.records[0];
    expect(record).toMatchObject({ status: "passed", productPin: gate.consensusSha, exitCode: 0, command: "extra" });
    const projected = JSON.parse(readFileSync(record!.evidencePath, "utf8")) as { status: string; commands: Array<{ name: string; receiptId: string | null }> };
    expect(projected.status).toBe("passed");
    expect(projected.commands.find((c) => c.name === "e2e")?.receiptId).toBeTruthy();

    // Finalization with evidence-only cleanup resolves the same policy digest and reuses lint + e2e receipts.
    const finalOrder = {
      ...buildOrder(gate.paths, start, afterReview, "codex", "R7.finalize", null),
      inputs: [{ agent: "codex", commitSha: gate.consensusSha, path: revSub.path, kind: "consensus" }]
    };
    const finalObs = {
      agent: "codex", actionId: finalOrder.actionId, submissionSha: gate.finalSha,
      status: "satisfied" as const, outstanding: [], productPin: gate.finalSha
    };
    const amended = await gate.loop()["prepareCheckAmendment"](start, finalOrder, finalObs, afterReview);
    expect(amended.checkAmendments?.[0]?.policyDigest).toBe(record!.policyDigest);
    gate.calls.length = 0;
    const final = await gate.loop().verifyFinalizationChecks(start, finalOrder, finalObs, amended);
    expect(final.status).toBe("satisfied");
    expect(final.checkResults?.find((r) => r.name === "lint")).toMatchObject({ reused: true });
    expect(final.checkResults?.find((r) => r.name === "e2e")).toMatchObject({ reused: true });
    expect(gate.calls.filter((call) => call !== "probe")).toEqual(["install", "build", "extra"]);
  });

  it("defers ballot verification until nudge delivery, routes failures to revision, recovers exports, handles waiting, and reuses passes", async () => {
    const { root, paths } = fixture({ roster: ["claude", "codex"] });
    const seed = join(root, "review-seed");
    mkdirSync(join(seed, "src"), { recursive: true });
    const plain = plainHistory(paths.mirror, seed);
    Object.assign(plain.dependencies.mirror!, { readBlob: async () => null, changedPaths: async () => ["src/a.ts"] });
    writeFileSync(join(seed, "src/a.ts"), "baseline\n");
    const baselineSha = plain.commit();
    writeFileSync(join(seed, "src/a.ts"), "rev1\n");
    const pin1 = plain.commit();
    writeFileSync(join(seed, "src/a.ts"), "rev2\n");
    const pin2 = plain.commit();

    const start = {
      ...readStartState(paths),
      baselineSha,
      finalReviewer: "claude",
      reviewVerification: true,
      checks: [{ name: "check", argv: ["check"] }],
      agents: readStartState(paths).agents.map((agent) => ({ ...agent, delivery: "both" as const }))
    };
    writeFileSync(paths.start, JSON.stringify(start));
    const now = start.createdAt;
    const base = readCursorsState(paths);
    const implSub = {
      stepId: "R4.implement" as const, agent: "codex", round: null, submissionSha: pin1,
      productPin: pin1, path: ".signals/issue-1/implementation-ready-codex.json", acceptedAt: now
    };
    const rev1 = {
      stepId: "R6.revise" as const, agent: "codex", round: 1, submissionSha: "1".repeat(40),
      productPin: pin1, path: ".signals/issue-1/revision-ready-codex-round-1.json", acceptedAt: now
    };
    writeCursorsState(paths, cursorsStateSchema.parse({
      ...base,
      issueCursor: { stepId: "R6.ballot", gateId: "gate-6-consensus", round: 1 },
      derived: {
        ...base.derived,
        implementationSelection: {
          kind: "implementation-selection", algorithm: "plurality-active-roster-v1",
          inputSetHash: "b".repeat(64), activeRoster: ["claude", "codex"],
          inputs: [{ kind: "implementation", agent: "codex", submissionSha: implSub.submissionSha, path: implSub.path, productPin: pin1 }],
          decisionId: `implementation-selection:${"b".repeat(64)}`, supersedes: null, decidedAt: now,
          winner: "codex", implementationPin: pin1, reviser: "codex"
        }
      },
      accepted: [implSub, rev1]
    }));

    const runs: string[] = [];
    let outcome: "fail" | "pass" = "fail";
    const processRunner = async (_argv: readonly string[], cwd: string) => {
      const content = readFileSync(join(cwd, "src/a.ts"), "utf8").trim();
      runs.push(content);
      if (content === "baseline") return { exitCode: 0, stdout: "ok", stderr: "" };
      return outcome === "fail"
        ? { exitCode: 1, stdout: "", stderr: "AssertionError: rev1 broken" }
        : { exitCode: 0, stdout: "ok", stderr: "" };
    };
    const deferredTerminal = {
      target: (_issue: number, agent: string) => agent,
      inspectPane: async () => null,
      capturePane: async () => "",
      sendNudge: async () => ({ status: "deferred" as const, reason: "claude-no-prompt" as const, stage: "ready" as const })
    } as unknown as NonNullable<RunLoopDependencies["terminal"]>;
    const makeLoop = (terminal: RunLoopDependencies["terminal"]) =>
      new CoordinatorRunLoop(paths, { ...plain.dependencies, terminal, processRunner, log: () => undefined });

    // Deferred delivery creates orders and pending JSON but delays running checks.
    const deferred = await makeLoop(deferredTerminal).runTick();
    expect(runs).toEqual([]);
    const pendingRecord = deferred.reviewVerification?.records[0];
    expect(pendingRecord?.status).toBe("pending");
    expect(JSON.parse(readFileSync(pendingRecord!.evidencePath, "utf8")).status).toBe("pending");
    expect(readFileSync(agentRuntimePaths(paths, "claude").action, "utf8")).toContain(JSON.stringify(pendingRecord!.evidencePath));

    // Once all nudge/both orders are delivered, verification runs and records the failure.
    for (const agent of ["claude", "codex"]) {
      const cursor = deferred.agents[agent]!;
      orderAgentAction(paths, agent, cursor.actionId!, cursor.actionDigest!, now);
      markActionInjected(paths, agent, cursor.actionId!, cursor.actionDigest!, now);
    }
    const failed = await makeLoop(deferredTerminal).runTick();
    expect(runs).toEqual(["rev1", "baseline"]);
    expect(failed.reviewVerification?.records[0]).toMatchObject({ status: "failed", exitCode: 1 });
    expect(JSON.parse(readFileSync(pendingRecord!.evidencePath, "utf8"))).toMatchObject({ status: "failed", exitCode: 1 });

    // Missing projection file is recovered from cursor state without rerunning checks.
    rmSync(pendingRecord!.evidencePath);
    await makeLoop(deferredTerminal).runTick();
    expect(runs).toEqual(["rev1", "baseline"]);
    expect(existsSync(pendingRecord!.evidencePath)).toBe(true);

    // Unanimous approvals still advance to R6.revise round 2 carrying the failure details and evidence path.
    const responses = ["claude", "codex"].map((agent) => {
      const cursor = failed.agents[agent]!;
      return {
        stepId: "R6.ballot" as const, agent, actionId: cursor.actionId!, round: 1,
        responseSha256: sha256(`approve-${agent}`), disposition: "approve" as const,
        rationale: "Looks fine.", path: `.code-reviews/issue-1/consensus-ballot-${agent}-round-1.json`,
        acceptedAt: now
      };
    });
    writeCursorsState(paths, cursorsStateSchema.parse({
      ...failed,
      acceptedResponses: responses,
      ballotBatches: [{
        batchId: randomUUID(), kind: "consensus-ballot-batch", round: 1, inputSetHash: "c".repeat(64),
        activeRoster: ["claude", "codex"],
        responses: responses.map(({ agent, actionId, responseSha256 }) => ({ agent, actionId, responseSha256 })),
        paths: responses.map(({ path }) => path),
        branch: "issue-1/coordinator-evidence", parentSha: baselineSha, commitSha: pin1,
        status: "published", attempts: 1, error: null, supersedes: null, createdAt: now, updatedAt: now
      }]
    }));
    const revised = await makeLoop(null).runTick();
    expect(revised.issueCursor).toMatchObject({ stepId: "R6.revise", round: 2 });
    const reviseAction = readFileSync(agentRuntimePaths(paths, "codex").action, "utf8");
    expect(reviseAction).toContain("Status: failed");
    expect(reviseAction).toContain("AssertionError: rev1 broken");
    expect(reviseAction).toContain(JSON.stringify(pendingRecord!.evidencePath));

    // Waiting runner leaves pending without duplicate work, then corrected pin2 passes and is reused.
    const rev2 = {
      stepId: "R6.revise" as const, agent: "codex", round: 2, submissionSha: "2".repeat(40),
      productPin: pin2, path: ".signals/issue-1/revision-ready-codex-round-2.json", acceptedAt: now
    };
    writeCursorsState(paths, cursorsStateSchema.parse({
      ...revised,
      issueCursor: { stepId: "R6.ballot", gateId: "gate-6-consensus", round: 2 },
      accepted: [...revised.accepted, rev2],
      agents: {
        claude: { ...revised.agents.claude!, stepId: "R6.ballot", actionId: null, actionDigest: null, status: "idle" },
        codex: { ...revised.agents.codex!, stepId: "R6.ballot", actionId: null, actionDigest: null, status: "idle" }
      }
    }));
    const waitSpy = vi.spyOn(verification, "runVerification").mockResolvedValueOnce({ status: "waiting", results: [], waitingFor: "check" });
    onTestFinished(() => { waitSpy.mockRestore(); });
    const waitingState = await makeLoop(null).runTick();
    expect(waitingState.reviewVerification?.records.find((r) => r.productPin === pin2)?.status).toBe("pending");

    outcome = "pass";
    runs.length = 0;
    const passedState = await makeLoop(null).runTick();
    expect(runs).toEqual(["rev2"]);
    expect(passedState.reviewVerification?.records.find((r) => r.productPin === pin2)?.status).toBe("passed");
    await makeLoop(null).runTick();
    expect(runs).toEqual(["rev2"]);
  });

  it("rejects failing capped revisions and final fixes before acceptance, pauses on shared baseline failure, and records ENOENT as exit 127", async () => {
    const { root, paths } = fixture({ roster: ["claude", "codex"] });
    const seed = join(root, "terminal-seed");
    mkdirSync(join(seed, "src"), { recursive: true });
    const plain = plainHistory(paths.mirror, seed);
    Object.assign(plain.dependencies.mirror!, { readBlob: async () => null, changedPaths: async () => ["src/a.ts"] });
    writeFileSync(join(seed, "src/a.ts"), "baseline\n");
    const baselineSha = plain.commit();
    writeFileSync(join(seed, "src/a.ts"), "bad\n");
    const badPin = plain.commit();
    writeFileSync(join(seed, "src/a.ts"), "good\n");
    const goodPin = plain.commit();

    const start = {
      ...readStartState(paths),
      baselineSha,
      reviewVerification: true,
      checks: [{ name: "check", argv: ["check"] }]
    };
    writeFileSync(paths.start, JSON.stringify(start));
    const loopWith = (processRunner: RunLoopDependencies["processRunner"]) =>
      new CoordinatorRunLoop(paths, { ...plain.dependencies, tmux: null, processRunner, log: () => undefined });

    // 1. Capped R6.revise round 3 fails product check -> rejected & reissued in place; corrected pin passes.
    const r3Order = buildOrder(paths, start, readCursorsState(paths), "codex", "R6.revise", 3);
    const badObs = { agent: "codex", actionId: r3Order.actionId, submissionSha: "3".repeat(40), status: "satisfied" as const, outstanding: [], productPin: badPin };
    const failedPre = await loopWith(async (_argv, cwd) => {
      const text = readFileSync(join(cwd, "src/a.ts"), "utf8").trim();
      return text === "baseline" ? { exitCode: 0, stdout: "", stderr: "" } : { exitCode: 1, stdout: "", stderr: "TypeError: bad capped pin" };
    })["verifyPreAcceptanceFullChecks"](start, r3Order, badObs, readCursorsState(paths));
    expect(failedPre.observation.status).toBe("rejected");
    expect(failedPre.observation.outstanding[0]).toContain("TypeError: bad capped pin");

    const goodObs = { ...badObs, submissionSha: "4".repeat(40), productPin: goodPin };
    const passedPre = await loopWith(async () => ({ exitCode: 0, stdout: "ok", stderr: "" }))["verifyPreAcceptanceFullChecks"](
      start, r3Order, goodObs, readCursorsState(paths)
    );
    expect(passedPre.observation.status).toBe("satisfied");
    expect(passedPre.cursors.reviewVerification?.records.find((r) => r.productPin === goodPin)?.status).toBe("passed");

    // 2. Final fix failing -> rejected before acceptance; unchanged passing pin reuses prior pass with 0 runs.
    const fixOrder = buildOrder(paths, start, passedPre.cursors, "codex", "R6.final-fix", 1);
    const fixFailed = await loopWith(async (_argv, cwd) => {
      const text = readFileSync(join(cwd, "src/a.ts"), "utf8").trim();
      return text === "baseline" ? { exitCode: 0, stdout: "", stderr: "" } : { exitCode: 1, stdout: "", stderr: "TypeError: bad fix" };
    })["verifyPreAcceptanceFullChecks"](start, fixOrder, { ...badObs, actionId: fixOrder.actionId }, passedPre.cursors);
    expect(fixFailed.observation.status).toBe("rejected");

    let calls = 0;
    const fixReused = await loopWith(async () => { calls += 1; return { exitCode: 0, stdout: "", stderr: "" }; })["verifyPreAcceptanceFullChecks"](
      start, fixOrder, { ...goodObs, actionId: fixOrder.actionId }, passedPre.cursors
    );
    expect(fixReused.observation.status).toBe("satisfied");
    expect(calls).toBe(0);

    // 3. Shared baseline failure pauses via setPaused with persisted baseline-failed, then clears after resume.
    const sharedPaused = await loopWith(async () => ({ exitCode: 1, stdout: "", stderr: "TypeError: shared env failure" }))["verifyPreAcceptanceFullChecks"](
      start, r3Order, { ...badObs, submissionSha: "5".repeat(40) }, readCursorsState(paths)
    );
    expect(sharedPaused.pausedCursors?.paused).toBe(true);
    expect(sharedPaused.pausedCursors?.reviewVerification?.records.at(-1)).toMatchObject({
      status: "baseline-failed",
      productPin: badPin,
      baselineExcerpt: "[stderr] TypeError: shared env failure"
    });
    setOwnerPause(paths, false);
    const afterResume = await loopWith(async () => ({ exitCode: 0, stdout: "fixed", stderr: "" }))["verifyPreAcceptanceFullChecks"](
      start, r3Order, { ...badObs, submissionSha: "5".repeat(40) }, readCursorsState(paths)
    );
    expect(afterResume.observation.status).toBe("satisfied");
    expect(afterResume.cursors.reviewVerification?.records.find((r) => r.productPin === badPin)).toMatchObject({
      status: "passed",
      failure: null,
      excerpt: null
    });

    // 4. Missing executable (ENOENT) in review phase records exit 127 without throwing.
    const enoentStart = { ...start, checks: [{ name: "missing", argv: ["missing-tool"] }] };
    writeFileSync(paths.start, JSON.stringify(enoentStart));
    const enoentResult = await loopWith(async () => {
      const error = Object.assign(new Error("spawn missing-tool ENOENT"), { code: "ENOENT", path: "missing-tool" });
      throw error;
    })["verifyPreAcceptanceFullChecks"](enoentStart, r3Order, { ...badObs, submissionSha: "6".repeat(40) }, readCursorsState(paths));
    expect(enoentResult.pausedCursors?.paused).toBe(true);
    expect(enoentResult.pausedCursors?.reviewVerification?.records.at(-1)).toMatchObject({
      status: "baseline-failed",
      exitCode: 127
    });
    expect(readJournal(paths).filter((event) => event.type === "final-check")).toHaveLength(0);
  });
});

describe("advisory verification ingestion", () => {
  const measurementFixture = () => {
    const { root, paths } = fixture();
    const clone = join(root, "measurement-clone");
    mkdirSync(clone);
    plainClone(clone, { "consensus.agentId": "codex" }, { branch: "issue-1/codex" });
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
      { ...row, measurement: { ...measurement, phase: "review" } },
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
    if (kind === "manual") changePlainClone(clone, {}, { branch: "codex/manual" });
    else rmSync(paths.start);
    const record = hookVerificationRecorder(clone, join(root, "config.json"), (message) => warnings.push(message));
    record(measurement);
    expect(warnings.join("")).toContain("no readable matching issue session");
    expect(existsSync(join(clone, ".coord/verification"))).toBe(false);
  });
});
