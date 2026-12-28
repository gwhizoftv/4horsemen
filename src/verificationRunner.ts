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

export type FailedTestEntry = { title: string; identity: string };

export type RunVerificationResult =
  | { status: "passed"; results: CheckResult[] }
  | {
      status: "failed"; results: CheckResult[]; failed: CheckResult; failure: string; stderr: string; note: string | null;
      excerpt: string; signature: string | null; failedTests: FailedTestEntry[]; modified: boolean;
      environment: NonNullable<RunVerificationInput["environment"]>;
    }
  /** Another live runner still holds this input's key: re-evaluate later rather than run unlocked. */
  | { status: "waiting"; results: CheckResult[]; waitingFor: string };

type FailedTestGroup = { titles: string[]; message: string; details: string[] };

const FAILED_REPORT_HEADING = /^⎯+\s*Failed (Suites|Tests)\s+\d+\s*⎯+$/;
const FAILED_REPORT_RULER = /^(?:⎯+\[\d+\/\d+\]⎯*|⎯*\[\d+\/\d+\]⎯+)$/;
const FAILED_TEST_TITLE = /^FAIL\s+\S/;
const TEST_TIMEOUT_MESSAGE = /\btimed out in \d+\s*ms\b/i;
const FAILED_REPORT_FOOTER = new RegExp(
  [
    String.raw`^(?:Test Files|Tests)\s+\d+\s+(?:failed|passed|skipped|todo)(?:\s*\|\s*\d+\s+(?:failed|passed|skipped|todo))*\s*\(\d+\)$`,
    String.raw`^Errors\s+\d+\s+errors?$`,
    String.raw`^Start at\s+\d{2}:\d{2}:\d{2}$`,
    String.raw`^Duration\s+\d+(?:\.\d+)?(?:ms|s)\b(?:\s*\(.*\))?$`,
    String.raw`^(?:\u2009?ELIFECYCLE\u2009?\s+Command failed with exit code \d+\.?|npm\s+(?:ERR!|error)\s+.*)$`
  ].join("|")
);

/** Extract the last usable Vitest failure report (at least one titled group with a message) from cleaned stream lines. */
const failedTestGroups = (lines: readonly string[]): FailedTestGroup[] => {
  let kept: FailedTestGroup[] = [];
  let reportKind: "Suites" | "Tests" | null = null;
  let currentReport: FailedTestGroup[] = [];
  let pendingTitles: string[] = [];
  let phase: "outside" | "expect-entry" | "collecting-titles" | "in-body" = "outside";
  let inStack = false;
  let lastSourceLine: string | null = null;

  for (const line of lines) {
    const heading = FAILED_REPORT_HEADING.exec(line);
    if (heading) {
      const kind = heading[1] as "Suites" | "Tests";
      pendingTitles = [];
      inStack = false;
      lastSourceLine = null;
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
      inStack = false;
      lastSourceLine = null;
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
        inStack = false;
        lastSourceLine = null;
        phase = "in-body";
      }
      continue;
    }
    if (FAILED_REPORT_FOOTER.test(line)) {
      reportKind = null;
      inStack = false;
      lastSourceLine = null;
      phase = "outside";
      continue;
    }
    const group = currentReport.at(-1)!;
    if (/^❯(?:\s|$)/.test(line)) {
      inStack = true;
      lastSourceLine = null;
      continue;
    }
    if (inStack) {
      const numbered = /^\d+\s*\|(.*)$/.exec(line);
      if (numbered) {
        lastSourceLine = numbered[1]!.trim();
        continue;
      }
      if (/^\|\s*\^+$/.test(line)) {
        if (lastSourceLine !== null) {
          group.details.push(`^ ${lastSourceLine}`);
          lastSourceLine = null;
        }
        continue;
      }
      if (/^\|$/.test(line)) continue;
      lastSourceLine = null;
      if (/^Caused by:/i.test(line)) inStack = false;
      group.details.push(line);
    } else {
      group.details.push(line);
    }
  }
  return kept;
};

const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const envTempRoots = (env: NodeJS.ProcessEnv): string[] => {
  const raw = env.TMPDIR?.trim().replace(/\/+$/, "");
  if (!raw) return [];
  const roots = [raw];
  try {
    const resolved = realpathSync(raw).replace(/\/+$/, "");
    if (resolved && resolved !== raw) roots.push(resolved);
  } catch {
    // Synthetic environments may name a TMPDIR that does not exist locally.
  }
  return roots;
};

const PATH_BOUNDARY = String.raw`(^|[\s'"` + "`" + String.raw`()\[\]{},;:=])`;
const RANDOM_DIR_SEGMENT = String.raw`([^/\s'"` + "`" + String.raw`()\[\]{},;:]*[-_.])([A-Za-z0-9]{6,})(?=[/\s'"` + "`" + String.raw`()\[\]{},;:]|…|$)`;

const replaceTempRootRandomEnding = (text: string, rootPattern: string, canonicalRoot: string): string => {
  const pattern = new RegExp(`${PATH_BOUNDARY}(?:${rootPattern})/${RANDOM_DIR_SEGMENT}`, "g");
  return text.replace(pattern, (match, boundary: string, prefix: string, ending: string) =>
    /[A-Z0-9]/.test(ending) ? `${boundary}${canonicalRoot}/${prefix}{rand}` : match
  );
};

const stableText = (text: string, tempRoots: readonly string[], options: { replaceDurations: boolean }): string => {
  let out = text;
  // Normalize log paths following "log:" before root/UUID replacements.
  out = out.replace(/(?<=\blog:\s*)[^\s'"`()[\]{},;]+\.log\b/gi, "{log}");
  const explicitRoots = [...new Set(
    tempRoots
      .map((root) => root.trim().replace(/\/+$/, ""))
      .filter(Boolean)
      .flatMap((root) => (root.startsWith("/private/") ? [root, root.slice("/private".length)] : [root, `/private${root}`]))
  )].sort((a, b) => b.length - a.length);
  if (explicitRoots.length > 0) {
    out = replaceTempRootRandomEnding(out, explicitRoots.map(escapeRegex).join("|"), "{tmpdir}");
  }
  out = replaceTempRootRandomEnding(
    out,
    String.raw`(?:/private)?/var/folders/[^/\s'"` + "`" + String.raw`()\[\]{},;:]+/[^/\s'"` + "`" + String.raw`()\[\]{},;:]+/T`,
    "{tmpdir}"
  );
  out = replaceTempRootRandomEnding(out, String.raw`(?:/private)?/tmp`, "/tmp");
  out = replaceTempRootRandomEnding(out, String.raw`(?:/private)?/var/tmp`, "/var/tmp");
  // UUIDs and coord terminal timestamps only when they name a .log file.
  out = out.replace(
    /(?<=^|[/\s'"`()[\]{},;:=_-])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\.log\b)/gi,
    "{uuid}"
  );
  out = out.replace(/\brun-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(?:-\d+)?(?=\.log\b)/g, "run-{timestamp}");
  // Full 40-char Git SHAs; shorter or longer hex IDs only after a commit word or cut short by "…".
  out = out.replace(/(?<=\b(?:commit|baseline|revision|approved|pin|sha|head|ref)\s+)[0-9a-f]{7,64}\b/gi, "{sha}");
  out = out.replace(/\b[0-9a-f]{40}\b/gi, "{sha}");
  out = out.replace(/\b[0-9a-f]{7,39}(?=…)/gi, "{sha}");
  if (options.replaceDurations) {
    out = out.replace(/\b\d+(?:\.\d+)?\s*(?:ms|s)\b/g, "{duration}");
  }
  return out;
};

const unquoteLiteral = (value: string): string => {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
    return trimmed.slice(1, -1).replace(/\\(['"\\])/g, "$1");
  }
  return trimmed;
};

const extractExpectedReceivedValues = (details: readonly string[]): string[] => {
  const values: string[] = [];
  let inDiff = false;
  let currentSign: "-" | "+" | null = null;
  let currentBlock: string[] = [];
  const flushBlock = () => {
    if (currentBlock.length > 0) {
      const joined = currentBlock.join("\n");
      values.push(joined, unquoteLiteral(joined));
      currentBlock = [];
    }
    currentSign = null;
  };
  for (const line of details) {
    const inline = /^(?:Expected|Received|Actual):\s*(.+)$/i.exec(line);
    if (inline) {
      flushBlock();
      const raw = inline[1]!.trim();
      values.push(raw, unquoteLiteral(raw));
      continue;
    }
    if (/^[-+]\s*(?:Expected|Received)\b/.test(line)) {
      flushBlock();
      inDiff = true;
      continue;
    }
    if (inDiff) {
      const diffLine = /^([-+])\s*(.+)$/.exec(line);
      if (diffLine) {
        const sign = diffLine[1] as "-" | "+";
        const raw = diffLine[2]!.trim();
        values.push(raw, unquoteLiteral(raw));
        if (currentSign !== sign) flushBlock();
        currentSign = sign;
        currentBlock.push(raw);
      } else {
        flushBlock();
        if (/^\^\s/.test(line) || /^Caused by:/i.test(line)) inDiff = false;
      }
    }
  }
  flushBlock();
  return values;
};

const elideExpandedTruncatedQuotes = (message: string, details: readonly string[]): string => {
  if (!message.includes("…")) return message;
  const fullValues = extractExpectedReceivedValues(details);
  if (fullValues.length === 0) return message;
  const replaceQuoted = (quote: "'" | '"', input: string): string => {
    const pattern = quote === "'" ? /'((?:\\.|[^'\\\n])+)…'/g : /"((?:\\.|[^"\\\n])+)…"/g;
    return input.replace(pattern, (match, visible: string) => {
      const unescaped = visible.replace(/\\n/g, "\n").replace(/\\(['"\\])/g, "$1");
      return fullValues.some((value) => value.startsWith(unescaped)) ? `${quote}{truncated}${quote}` : match;
    });
  };
  return replaceQuoted('"', replaceQuoted("'", message));
};

/** Choose display lines before truncating. Compare the complete evidence, never the excerpt. */
export const failureDiagnostics = (
  result: ProcessResult,
  worktree: string,
  canonicalWorktree: string,
  tempRoots: readonly string[] = []
) => {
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
  let excerpt: string;
  let signature: string | null;
  const failedTests: FailedTestEntry[] = [];
  if (reportStream !== null) {
    const groups = reportStream === "stderr" ? stderrGroups : stdoutGroups;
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
    for (const group of groups) {
      const replaceDurations = !/^AssertionError\b/i.test(group.message);
      const message = stableText(elideExpandedTruncatedQuotes(group.message, group.details), tempRoots, { replaceDurations });
      const details = group.details.map((detail) => stableText(detail, tempRoots, { replaceDurations }));
      for (const title of group.titles) {
        failedTests.push({ title, identity: JSON.stringify([title, message, ...details]) });
      }
    }
    const sorted = failedTests.map((entry) => entry.identity).sort();
    signature = sorted.length > 0 ? JSON.stringify([result.exitCode, sorted]) : null;
  } else {
    excerpt = [...specific, ...fallback.filter(line => !specific.includes(line))].slice(0, 8)
      .map(line => line.slice(0, 512)).join("\n").slice(0, 2048);
    const identity = [
      ...new Set(
        diagnostics.map((lines) =>
          lines.map((line) => stableText(line, tempRoots, { replaceDurations: false })).join("\n")
        )
      )
    ].sort();
    signature = identity.length ? JSON.stringify([result.exitCode, identity]) : null;
  }
  return { excerpt, signature, failedTests };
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
        const runEnv = install ? { ...environment, env: install.env, node: install.node } : environment;
        return { status: "failed", results, failed, failure, stderr: first.result.stderr,
          ...failureDiagnostics(first.result, target, canonicalWorktree, envTempRoots(runEnv.env)),
          modified: first.modified, environment: runEnv,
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
