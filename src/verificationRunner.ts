import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { stripVTControlCharacters } from "node:util";
import { installContext, installFolder } from "./dependencyInstall.js";
import { verificationEnvironment } from "./verificationEnvironment.js";
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { hermeticGitEnv } from "./mirror.js";
import { assertNoSymlink, containedPath, type IssueRuntimePaths } from "./paths.js";
import type { ProcessResult, ProcessRunner } from "./runLoop.js";
import type { CheckCommand, StartState } from "./state.js";
import type { CheckResult } from "./steps.js";
import { verificationMeasurement, type VerificationMeasurement } from "./verificationLog.js";
import {
  computeInputIdentity,
  dependencyIdentity,
  envDigests,
  readReceipt,
  receiptKey,
  releaseLock,
  runningLockPath,
  slotLockPath,
  tryAcquireLock,
  writeReceipt,
  type Receipt,
  type ReceiptKeyMaterial
} from "./verificationReceipts.js";

/**
 * The one runner behind the coordinator's candidate and final gates. Commands
 * run in a worktree materialized from the mirror at the pin, in declared order,
 * stopping at the first failure. A cacheable command is satisfied by a trusted
 * receipt for equivalent inputs, joins a live runner already producing one, or
 * runs and records a receipt only after a clean exit-0 run that left tracked
 * inputs unchanged. Diagnostic retries never turn a failure green.
 */

export type VerificationJournal = (type: "verification-run" | "baseline-check" | "final-check" | "verification-reused" | "verification-joined",
  details: Record<string, unknown>, at: string) => void;

export type RunVerificationInput = {
  paths: IssueRuntimePaths;
  start: StartState;
  policyDigest?: string;
  mirror: { path: string; materializeWorktree(target: string, sha: string): Promise<void>; removeWorktree(target: string): Promise<void> };
  processRunner: ProcessRunner;
  now: () => string;
  /** Throws when the coordinator lost authority; called between every step. */
  checkpoint: () => void;
  journal: VerificationJournal;
  /** Operator progress only; verification decisions continue to use receipts and checkpoints. */
  progress?: (message: string) => void;
  phase: "candidate" | "finalization";
  /** A baseline is diagnostic only. A resumed final gate must execute afresh. */
  execution?: "baseline" | "fresh";
  pin: string;
  classification: { kind: "coordination" | "documentation" | "product"; reason: string; inputIdentity: string };
  commands: readonly CheckCommand[];
  environment?: { platform: string; arch: string; node: string; env: NodeJS.ProcessEnv };
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  /** How long to wait for another live runner of the same key before running anyway. */
  joinWaitMs?: number;
};

export type RunVerificationResult =
  | { status: "passed"; results: CheckResult[] }
  | {
      status: "failed"; results: CheckResult[]; failed: CheckResult; failure: string; stderr: string; note: string | null;
      excerpt: string; signature: string | null; failedTests: readonly FailedTest[]; modified: boolean;
      environment: NonNullable<RunVerificationInput["environment"]>;
    }
  /** Another live runner still holds this input's key: re-evaluate later rather than run unlocked. */
  | { status: "waiting"; results: CheckResult[]; waitingFor: string };

type FailedTestGroup = { titles: string[]; message: string; details: string[] };

/** One failed test, and the text that must match for another run to have failed the same way. */
export type FailedTest = { title: string; identity: string };

const FAILED_REPORT_HEADING = /^⎯+\s*Failed (Suites|Tests)\s+\d+\s*⎯+$/;
const FAILED_REPORT_RULER = /^(?:⎯+\[\d+\/\d+\]⎯*|⎯*\[\d+\/\d+\]⎯+)$/;
const FAILED_TEST_TITLE = /^FAIL\s+\S/;
const TEST_TIMEOUT_MESSAGE = /\btimed out in \d+\s*ms\b/i;
const STACK_LINE = /^❯\s/;
const SOURCE_LINE = /^\d+\|(.*)$/;
const SOURCE_MARK = /^\|\s*\^$/;
/** Whole lines of the totals Vitest and pnpm print after a report, so an error that starts with "Tests" is kept. */
const RUN_SUMMARY = /^(?:(?:Snapshots|Test Files|Tests)\s+\d+ (?:failed|passed|skipped|todo|written|obsolete)\b|Errors\s+\d+ errors?$|Start at\s+\d\d:\d\d:\d\d$|Duration\s+[\d.]+m?s\b|\[?ELIFECYCLE\]?\s+Command failed\b)/;

/** Extract the last usable Vitest failure report (at least one titled group with a message) from cleaned stream lines. */
const failedTestGroups = (lines: readonly string[]): FailedTestGroup[] => {
  let kept: FailedTestGroup[] = [];
  let reportKind: "Suites" | "Tests" | null = null;
  let currentReport: FailedTestGroup[] = [];
  let pendingTitles: string[] = [];
  let phase: "outside" | "expect-entry" | "collecting-titles" | "in-body" = "outside";
  let part: "message" | "stack" | "ended" = "message";
  let source = "";

  for (const line of lines) {
    const heading = FAILED_REPORT_HEADING.exec(line);
    if (heading) {
      const kind = heading[1] as "Suites" | "Tests";
      pendingTitles = [];
      if (kind === "Tests" && reportKind === "Suites" && phase !== "outside") {
        reportKind = "Tests";
      } else {
        currentReport = [];
        reportKind = kind;
      }
      phase = "expect-entry";
      continue;
    }
    if (phase === "outside") continue;
    if (FAILED_REPORT_RULER.test(line)) {
      pendingTitles = [];
      phase = "expect-entry";
      continue;
    }
    if (phase === "expect-entry") {
      if (FAILED_TEST_TITLE.test(line)) {
        pendingTitles = [line];
        phase = "collecting-titles";
      } else {
        reportKind = null;
        phase = "outside";
      }
      continue;
    }
    if (phase === "collecting-titles") {
      if (FAILED_TEST_TITLE.test(line)) {
        pendingTitles.push(line);
      } else {
        currentReport.push({ titles: pendingTitles, message: line, details: [] });
        kept = currentReport;
        pendingTitles = [];
        phase = "in-body";
        part = "message";
      }
      continue;
    }
    // Keep what the failure says. Of its stack and source, keep only the marked
    // line, which tells apart two assertions that print the same values.
    const details = currentReport.at(-1)!.details;
    if (RUN_SUMMARY.test(line)) part = "ended";
    if (part === "ended") continue;
    if (STACK_LINE.test(line)) { part = "stack"; continue; }
    const numbered = part === "stack" ? SOURCE_LINE.exec(line) : null;
    if (numbered) source = numbered[1]!.trim();
    else if (part === "stack" && SOURCE_MARK.test(line)) details.push(`at ${source}`);
    else details.push(line);
  }
  return kept;
};

/** The value under "Expected" or "Received": beside the label, on the next line, or as the first changed line of a diff. */
const printedValue = (details: readonly string[], side: "Expected" | "Received"): string | null => {
  const label = new RegExp(`^(?:[-+] )?${side}(?::\\s*(.*))?$`);
  const at = details.findIndex((line) => label.test(line));
  if (at < 0) return null;
  const beside = label.exec(details[at]!)![1];
  const change = side === "Expected" ? "- " : "+ ";
  const value = beside === undefined ? details.slice(at + 1).find((line) => line.startsWith(change))?.slice(change.length)
    : beside === "" ? details[at + 1] : beside;
  return value === undefined ? null : value.replace(/^\s*"/, "");
};

/** The run's temporary folder as set and as resolved: tests print either one. */
const tempRoots = (folder: string | undefined): string[] => {
  const root = folder?.replace(/\/+$/, "");
  if (!root?.startsWith("/")) return [];
  try { return [...new Set([root, realpathSync(root)])]; } catch { return [root]; }
};

/** Replace only what a rerun changes by itself. Every other value may be what a test asserts, so it stays as printed. */
const stableText = (roots: readonly string[]): ((text: string) => string) => {
  const pathStart = "(?<=^|[\\s'\"`(\\[{<>=:,;|&]|file://)(?:/private)?";
  const randomEnding = "/((?:[^/\\s'\"`]*[-_.]))(?=[A-Za-z0-9]*[A-Z0-9])[A-Za-z0-9]{6,}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9])";
  const own = [...roots].sort((a, b) => b.length - a.length).map((root) => root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const ownTemp = own === "" ? null : new RegExp(`${pathStart}(?:${own})${randomEnding}`, "g");
  const sharedTemp = new RegExp(`${pathStart}(/var/folders/[^/\\s]+/[^/\\s]+/T|/var/tmp|/tmp)${randomEnding}`, "g");
  const mixedHex = "(?=[0-9a-f]*[0-9])(?=[0-9a-f]*[a-f])[0-9a-f]";
  const namedCommit = new RegExp(`\\b((?:commit|baseline|revision|sha|head|pin):?\\s+)${mixedHex}{7,64}\\b`, "gi");
  const cutCommit = new RegExp(`\\b${mixedHex}{7,39}(?=…)`, "g");
  return (text) => (ownTemp === null ? text : text.replace(ownTemp, "{temp}/$1{random}"))
    .replace(sharedTemp, "$1/$2{random}")
    .replace(/(\blog:\s*)[^\s'"`()]+\.log\b/g, "$1{log}")
    .replace(/\b(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|run-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z(?:-\d+)?)\.log\b/g, "{log}")
    .replace(/\b[0-9a-f]{40}\b/g, "{commit}")
    .replace(namedCommit, "$1{commit}")
    .replace(cutCommit, "{commit}");
};

/** One entry per failed test, in a stable order. Repeated entries stay, so an extra case with the same title counts. */
const comparableTests = (groups: readonly FailedTestGroup[], stable: (text: string) => string): FailedTest[] =>
  groups.flatMap(({ titles, message, details }) => {
    const expected = printedValue(details, "Expected");
    const received = printedValue(details, "Received");
    // A value cut short with "…" can end inside a random name. Its full text is compared where it is printed.
    const whole = message.replace(/'([^']+)…'/g, (cut, visible: string) =>
      received?.startsWith(visible) ? "{received}" : expected?.startsWith(visible) ? "{expected}" : cut);
    const asserts = message.startsWith("AssertionError") || expected !== null || received !== null;
    const compared = [whole, ...details].map((line) =>
      stable(asserts ? line : line.replace(/\b\d+(?:\.\d+)?\s?m?s\b/g, "{duration}")));
    return titles.map((title) => ({ title: title.replace(/^FAIL\s+/, ""), identity: JSON.stringify([title, ...compared]) }));
  }).sort((a, b) => a.identity < b.identity ? -1 : a.identity > b.identity ? 1 : 0);

/**
 * Choose display lines before truncating. Compare the complete evidence, never the excerpt:
 * the failed tests when Vitest reported them, because passing tests print errors too.
 */
export const failureDiagnostics = (
  result: ProcessResult, worktree: string, canonicalWorktree: string, runTempRoots: readonly string[]
): { excerpt: string; signature: string | null; failedTests: FailedTest[] } => {
  const roots = [...new Set([worktree, canonicalWorktree])].sort((a, b) => b.length - a.length);
  const specific: string[] = [];
  const diagnostics: string[][] = [];
  const fallback: string[] = [];
  const cleaned: Record<"stdout" | "stderr", string[]> = { stdout: [], stderr: [] };
  for (const stream of ["stdout", "stderr"] as const) {
    let current: string[] | undefined;
    for (const raw of stripVTControlCharacters(result[stream]).split(/[\r\n]+/)) {
      let line = raw.trim();
      for (const root of roots) line = line.replaceAll(root, "{worktree}");
      if (!line) continue;
      cleaned[stream].push(line);
      const tagged = `[${stream}] ${line}`;
      if (fallback.length < 8) fallback.push(tagged);
      // Strip presentation prefixes before classifying the remaining payload.
      const payload = line.replace(/^\[?(?:\d{4}-\d\d-\d\d[T ])?\d\d:\d\d:\d\d(?:\.\d+)?Z?\]?\s+/, "")
        .replace(/^(?:(?:progress\s*:?\s*)?(?:\[\d+\/\d+\]|\d+%)\s*)+/i, "");
      const message = payload.replace(/^(?:npm\s+)?(?:\[?(?:error|fatal)\]?:?)(?:\s+|$)/i, "");
      if (!message || /^[✓✔]|^progress\b|\bELIFECYCLE\b/i.test(message) ||
          /^(?:(?:an? |unknown |unexpected |fatal |internal )*error(?: occurred)?|something went wrong|operation failed)[.!:]?$/i.test(message) ||
          /^(?:(?:build|test|check|command|script|compilation)\s+)?(?:failed|failure|error)(?:[.!:]| with exit code \d+[.!]?)?$/i.test(message) ||
          /^(?:(?:command|process) (?:exited|terminated|completed) with (?:exit )?)?code \d+\.?$/i.test(message)) {
        current = undefined;
        continue;
      }
      if (/\b(?:[a-z]*error|fatal|exception|panic|missing|cannot|denied|ENOENT|EACCES|TS\d+)\b|not found|no such file/i.test(payload)) {
        if (specific.length < 8) specific.push(tagged);
        current = [payload];
        diagnostics.push(current);
      } else if (current && (/^\s/.test(raw) || /^[+-]|^(?:expected|received|actual)\b/i.test(payload))) {
        // Keep continuation values attached to the diagnostic they explain.
        current.push(payload);
      } else {
        current = undefined;
      }
    }
  }
  const stderrGroups = failedTestGroups(cleaned.stderr);
  const stdoutGroups = stderrGroups.length > 0 ? [] : failedTestGroups(cleaned.stdout);
  const reportStream: "stderr" | "stdout" | null = stderrGroups.length > 0 ? "stderr" : stdoutGroups.length > 0 ? "stdout" : null;
  const groups = reportStream === "stderr" ? stderrGroups : stdoutGroups;
  let excerpt: string;
  if (reportStream !== null) {
    const ordered = [
      ...groups.filter((group) => TEST_TIMEOUT_MESSAGE.test(group.message)),
      ...groups.filter((group) => !TEST_TIMEOUT_MESSAGE.test(group.message))
    ];
    const selected: string[] = [];
    for (const group of ordered) {
      const remaining = 8 - selected.length;
      if (remaining < 2) break;
      for (const title of group.titles.slice(0, remaining - 1)) selected.push(`[${reportStream}] ${title}`);
      selected.push(`[${reportStream}] ${group.message}`);
    }
    excerpt = selected.map((line) => line.slice(0, 255)).join("\n");
  } else {
    excerpt = [...specific, ...fallback.filter(line => !specific.includes(line))].slice(0, 8)
      .map(line => line.slice(0, 512)).join("\n").slice(0, 2048);
  }
  const stable = stableText(runTempRoots);
  const failedTests = comparableTests(groups, stable);
  const identity = failedTests.length > 0 ? failedTests.map((test) => test.identity)
    : [...new Set(diagnostics.map((lines) => lines.map(stable).join("\n")))].sort();
  return { excerpt, signature: identity.length ? JSON.stringify([result.exitCode, identity]) : null, failedTests };
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Tracked files in the worktree still match the pin. Untracked and ignored
 * outputs (dependencies, build products) are not checked-in inputs. */
const trackedInputsClean = (worktree: string): boolean => {
  const status = spawnSync("git", ["status", "--porcelain=v1", "-z", "--untracked-files=no"],
    { cwd: worktree, encoding: "buffer", env: hermeticGitEnv() });
  return status.status === 0 && status.stdout.length === 0;
};

export const runVerification = async (input: RunVerificationInput): Promise<RunVerificationResult> => {
  const { paths, start, checkpoint } = input;
  const progress = input.progress ?? (() => undefined);
  const sleep = input.sleep ?? defaultSleep;
  const pollMs = input.pollMs ?? 1_000;
  const joinWaitMs = input.joinWaitMs ?? 30 * 60_000;
  let environment = input.environment ?? { platform: process.platform, arch: process.arch, node: process.version, env: process.env };
  const inherited = environment.env;
  const results: CheckResult[] = [];
  if (input.commands.length === 0) return { status: "passed", results };

  const journal: VerificationJournal = (type, details, at) => { checkpoint(); input.journal(type, details, at); };
  const target = containedPath(paths.issueRoot, `.verification-${randomUUID()}`);
  const identities = new Map<string, string>();
  const probes = new Map<string, ProcessResult>();
  const held: Array<[string, string]> = [];
  const release = (path: string) => {
    const index = held.findIndex(([heldPath]) => heldPath === path);
    if (index >= 0) { releaseLock(path, held[index]![1]); held.splice(index, 1); }
  };
  /** Claim the per-key running lock, or wait for its live owner and return the
   * receipt that owner wrote. A failed or interrupted owner leaves no receipt,
   * so the waiter then claims the lock and runs the command itself. A live
   * owner that never finishes cannot hold this tick past `joinWaitMs`: the
   * waiter then runs the command itself without the lock. */
  const claim = async (key: string): Promise<{ receipt: Receipt; how: "reused" | "joined" } | "claimed" | "timed-out"> => {
    const path = runningLockPath(paths.coordRoot, key);
    const deadline = Date.parse(input.now()) + joinWaitMs;
    for (let polls = 0; ; polls++) {
      checkpoint();
      const token = tryAcquireLock(paths.coordRoot, path);
      if (token !== null) {
        held.push([path, token]);
        // The previous owner may have finished between the first read and this claim.
        const after = readReceipt(paths.coordRoot, key);
        if (after.status !== "hit") return "claimed";
        release(path);
        return { receipt: after.receipt, how: polls === 0 ? "reused" : "joined" };
      }
      if (Date.parse(input.now()) >= deadline) return "timed-out";
      if (polls === 0) progress("[WAIT] Waiting for another coordinator's verification of the same inputs...");
      await sleep(pollMs);
      const again = readReceipt(paths.coordRoot, key);
      if (again.status === "hit") return { receipt: again.receipt, how: "joined" };
    }
  };

  /** Key material, or the reason this command cannot be cached right now. */
  const keyFor = async (command: CheckCommand): Promise<ReceiptKeyMaterial | string> => {
    if (input.execution) return `not cached: ${input.execution} verification`;
    if (command.cache === undefined) return "not cached: no cache declaration";
    if ((input.policyDigest ?? start.verificationDigest) === undefined) return "not cached: no frozen verification policy";
    const mode = command.cache.inputs;
    let identity = identities.get(mode);
    if (identity === undefined) {
      try { identity = computeInputIdentity(input.mirror.path, input.pin, mode); }
      catch (error) { return `not cached: ${error instanceof Error ? error.message : String(error)}`; }
      identities.set(mode, identity);
    }
    const probeResults: ReceiptKeyMaterial["probes"] = [];
    for (const argv of command.cache.probes) {
      const id = JSON.stringify(argv);
      let probe = probes.get(id);
      if (probe === undefined) {
        try { probe = await input.processRunner(argv, target, { env: environment.env }); }
        catch { return `not cached: probe ${argv.join(" ")} could not run`; }
        probes.set(id, probe);
      }
      if (probe.exitCode !== 0) return `not cached: probe ${argv.join(" ")} exited ${probe.exitCode}`;
      probeResults.push({ argv: [...argv], stdout: probe.stdout.trim() });
    }
    // Hashed now, after the commands before this one prepared the worktree.
    let dependencies: string;
    try { dependencies = dependencyIdentity(target, command.cache.dependencies, command.cache.dependencyExcludes); }
    catch (error) { return `not cached: ${error instanceof Error ? error.message : String(error)}`; }
    return {
      v: 2, origin: start.origin, inputsMode: mode, inputIdentity: identity, argv: [...command.argv],
      policyDigest: (input.policyDigest ?? start.verificationDigest)!, platform: environment.platform, arch: environment.arch,
      node: environment.node, probes: probeResults, env: envDigests(command.cache.env, environment.env), dependencies
    };
  };

  const satisfiedBy = (command: CheckCommand, receipt: Receipt, how: "reused" | "joined"): CheckResult => {
    progress(`[OK] ${command.name}: trusted success ${how}, not rerun (log: ${receipt.logPath}).`);
    journal(how === "reused" ? "verification-reused" : "verification-joined", {
      phase: input.phase, name: command.name, argv: command.argv, pin: input.pin, receiptId: receipt.key,
      inputIdentity: receipt.material.inputIdentity, originalDurationMs: receipt.durationMs, logPath: receipt.logPath
    }, input.now());
    return { name: command.name, argv: [...command.argv], exitCode: 0, [how]: true, receiptId: receipt.key, logPath: receipt.logPath };
  };

  try {
    checkpoint();
    progress(`[WAIT] Preparing verification for commit ${input.pin.slice(0, 12)}...`);
    await input.mirror.materializeWorktree(target, input.pin);
    checkpoint();
    // Every command below must leave tracked files as the pin has them, so a
    // later command, and any receipt it reuses or writes, always sees the pin.
    const canonicalWorktree = realpathSync(target);
    if (!trackedInputsClean(target)) throw new Error(`Verification worktree for ${input.pin} does not match its pin.`);
    // A generated install resolves its own pin (including root fallback). Resolve
    // the ordinary environment once, before the first ordinary check or probe.
    let needRootEnv = input.execution !== "baseline" && (!input.environment || existsSync(containedPath(target, ".nvmrc")));
    const logs = containedPath(paths.issueRoot, "verification-logs");
    mkdirSync(logs, { recursive: true, mode: 0o700 });
    assertNoSymlink(paths.issueRoot, logs);

    for (const command of input.commands) {
      checkpoint();
      if (needRootEnv && !command.installCwd) {
        environment = { ...environment, ...verificationEnvironment(target, inherited) };
        needRootEnv = false;
      }
      const material = await keyFor(command);
      // Every command already left tracked files as the pin has them, so a
      // change here came from this command's probes: never reuse or run on it.
      if (!trackedInputsClean(target)) {
        const logPath = containedPath(logs, `${randomUUID()}.log`);
        const probeList = (command.cache?.probes ?? []).map((argv) => argv.join(" ")).join(", ");
        writeFileSync(logPath, `coord: probes for ${command.name} (${probeList}) modified tracked files, so the pin's bytes are no longer what would be checked.\n`,
          { mode: 0o600 });
        const failed: CheckResult = { name: command.name, argv: [...command.argv], exitCode: 1, logPath };
        results.push(failed);
        return { status: "failed", results, failed, failure: `probes for ${command.name} modified tracked files`, stderr: "", excerpt: "", signature: null, failedTests: [], modified: true, environment, note: null };
      }
      const key = typeof material === "string" ? null : receiptKey(material);
      let cacheReason = typeof material === "string" ? material : "miss: no receipt";
      if (key !== null) {
        const read = readReceipt(paths.coordRoot, key);
        if (read.status === "hit") { results.push(satisfiedBy(command, read.receipt, "reused")); continue; }
        cacheReason = `miss: ${read.reason}`;
        const shared = await claim(key);
        if (shared === "timed-out") return { status: "waiting", results, waitingFor: command.name };
        if (shared !== "claimed") { results.push(satisfiedBy(command, shared.receipt, shared.how)); continue; }
      }

      let queueWaitMs = 0;
      let slot: string | null = null;
      if (command.expensive === true) {
        const queuedAt = Date.parse(input.now());
        const slots = Array.from({ length: start.verification?.maxConcurrentExpensive ?? 1 }, (_, index) => slotLockPath(paths.coordRoot, index));
        let announced = false;
        for (;;) {
          checkpoint();
          for (const candidate of slots) {
            const token = tryAcquireLock(paths.coordRoot, candidate);
            if (token !== null) { held.push([candidate, token]); slot = candidate; break; }
          }
          if (slot !== null) break;
          if (!announced) { progress(`[WAIT] ${command.name}: waiting for a verification slot...`); announced = true; }
          await sleep(pollMs);
        }
        queueWaitMs = Math.max(0, Date.parse(input.now()) - queuedAt);
      }

      const argv = command.installCwd ? [...command.argv] : command.argv.map((argument) => argument.replaceAll("{worktree}", target));
      let install: Pick<ReturnType<typeof installContext>, "cwd" | "env" | "node"> | undefined;
      let preparationError: string | undefined;
      if (command.installCwd) {
        try {
          // Compare against the failing run's Node, even when the baseline pins another version.
          install = input.execution === "baseline"
            ? { cwd: installFolder(target, command.installCwd), env: hermeticGitEnv(environment.env), node: environment.node }
            : installContext(target, command.installCwd, inherited);
        }
        catch (error) {
          preparationError = `Cannot prepare ${command.name} in ${command.installCwd}: ${error instanceof Error ? error.message : error}`;
        }
      }
      if (install) progress(`[WAIT] Installing dependencies in ${install.cwd} (Node ${install.node})...`);
      const attempts = preparationError || input.execution === "baseline" ? 1 : 1 + (command.retry ?? 0);
      let original: { result: ProcessResult; logPath: string; measurement: Pick<VerificationMeasurement, "durationMs" | "completedAt">; modified: boolean } | null = null;
      let retryNote: string | null = null;
      let ran = 0;
      for (let attempt = 1; attempt <= attempts; attempt++) {
        ran = attempt;
        checkpoint();
        const logPath = containedPath(logs, `${randomUUID()}.log`);
        const startedAt = input.now();
        const record = (exitCode: number, error?: string) => {
          const completedAt = input.now();
          if (input.execution === "baseline") {
            const durationMs = Date.parse(completedAt) - Date.parse(startedAt);
            journal("baseline-check", { pin: input.pin, name: command.name, argv, exitCode, durationMs, logPath, error }, completedAt);
            return { durationMs, completedAt };
          }
          const measurement = verificationMeasurement({ trigger: "coordinator", phase: input.phase,
            inputIdentity: input.classification.inputIdentity, classification: input.classification.kind,
            reason: input.classification.reason, command: { name: command.name, argv }, startedAt, completedAt,
            exitCode, skipReason: null, cacheReason, attempt, logPath,
            ...(attempt === 1 && command.expensive === true ? { queueWaitMs } : {}),
            ...(key === null ? {} : { receiptId: key }), ...(error === undefined ? {} : { error }) });
          journal("verification-run", measurement, measurement.completedAt);
          return measurement;
        };
        let result: ProcessResult;
        if (!preparationError) progress(`[WAIT] Running ${command.name}${attempt > 1 ? ` (diagnostic retry ${attempt - 1}; original failure remains)` : ""}...`);
        try {
          result = preparationError
            ? { exitCode: 1, stdout: "", stderr: preparationError }
            : await input.processRunner(argv, install?.cwd ?? target, { env: install?.env ?? environment.env });
        } catch (error) {
          const launch = error as NodeJS.ErrnoException & { path?: string };
          if (input.phase === "finalization" && launch?.code === "ENOENT" && launch.path === argv[0] && existsSync(target)) {
            result = { exitCode: 127, stdout: "", stderr: `Missing executable: ${argv[0]} (ENOENT)` };
          } else {
            writeFileSync(logPath, `$ ${argv.join(" ")}\n${String(error)}\n`, { mode: 0o600 });
            record(1, String(error));
            progress(`[ACTION] ${command.name}: could not start/finish (log: ${logPath}).`);
            // A coordinator launch failure is not a rejected agent submission.
            throw error;
          }
        }
        const modified = !trackedInputsClean(target);
        progress(`${result.exitCode === 0 && !modified ? "[OK]" : "[ACTION]"} ${command.name}: ${result.exitCode === 0 && !modified ? "passed" : "failed"}${attempt > 1 ? "; diagnostic only, original failure remains" : ""} (log: ${logPath}).`);
        writeFileSync(logPath, `$ ${argv.join(" ")}\n--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}\nexit ${result.exitCode}\n` +
          (modified ? "coord: this command modified tracked files, so the pin's bytes are not what was checked.\n" : ""), { mode: 0o600 });
        const measurement = record(result.exitCode, preparationError);
        if (input.phase === "finalization" && input.execution !== "baseline") {
          journal("final-check", { tier: "checks", name: command.name, argv, exitCode: result.exitCode,
            durationMs: measurement.durationMs, logPath, attempt, cacheReason, ...(key === null ? {} : { receiptId: key }) },
          measurement.completedAt);
        }
        // Never retry in a tree that no longer matches the pin.
        if (original === null) {
          original = { result, logPath, measurement, modified };
          if (result.exitCode === 0 || modified) break;
        } else {
          retryNote = `diagnostic retry ${result.exitCode === 0 && !modified ? "passed" : "also failed"}; the original failure is the outcome`;
          if (result.exitCode === 0 || modified) break;
        }
      }
      if (slot !== null) release(slot);
      const first = original!;
      if (first.result.exitCode !== 0 || first.modified) {
        const failed: CheckResult = { name: command.name, argv, exitCode: first.result.exitCode, logPath: first.logPath, attempts: ran };
        results.push(failed);
        const failure = preparationError ?? (first.result.exitCode !== 0 ? `${command.name} failed with exit ${first.result.exitCode}`
          : `${command.name} exited 0 but modified tracked files`);
        progress(`[ACTION] Verification failed: ${failure} (log: ${first.logPath}).`);
        const notes = [first.result.exitCode !== 0 && first.modified ? "it also modified tracked files" : null, retryNote]
          .filter((entry): entry is string => entry !== null);
        return { status: "failed", results, failed, failure, stderr: first.result.stderr, ...failureDiagnostics(first.result, target, canonicalWorktree, tempRoots(environment.env.TMPDIR)),
          modified: first.modified, environment: install ? { ...environment, env: install.env, node: install.node } : environment,
          note: notes.length === 0 ? null : notes.join("; ") };
      }
      // A receipt certifies the inputs the command actually ran against: the
      // declared dependencies must still be what the key recorded.
      let receiptId: string | undefined;
      if (key !== null && typeof material !== "string") {
        let unchanged = false;
        try {
          unchanged = dependencyIdentity(target, command.cache!.dependencies, command.cache!.dependencyExcludes) === material.dependencies;
        } catch { unchanged = false; }
        if (unchanged) {
          writeReceipt(paths.coordRoot, {
            formatVersion: 1, key, material, name: command.name, exitCode: 0,
            durationMs: first.measurement.durationMs ?? 0, issue: start.issue, issueSessionId: start.issueSessionId,
            productPin: input.pin, logPath: first.logPath, completedAt: first.measurement.completedAt
          });
          receiptId = key;
        }
      }
      if (key !== null) release(runningLockPath(paths.coordRoot, key));
      results.push({ name: command.name, argv, exitCode: 0, logPath: first.logPath, attempts: 1,
        ...(receiptId === undefined ? {} : { receiptId }) });
    }
    return { status: "passed", results };
  } finally {
    for (const [path, token] of held.splice(0)) releaseLock(path, token);
    await input.mirror.removeWorktree(target);
    rmSync(target, { recursive: true, force: true });
  }
};
