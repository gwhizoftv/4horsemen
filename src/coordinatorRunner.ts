import { randomUUID } from "node:crypto";
import { execFile, spawnSync, type ExecFileException } from "node:child_process";
import { promisify } from "node:util";
import {
  appendFileSync, closeSync, constants, existsSync, fstatSync, openSync, readFileSync, readSync, readdirSync,
  rmSync, rmdirSync, writeFileSync
} from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { setTimeout as wait } from "node:timers/promises";
import { assertNoSymlink, containedPath, coordinatorDirectory, coordinatorLog, type IssueRuntimePaths } from "./paths.js";
import { sha256 } from "./hash.js";
import { atomicWriteJson, readCursorsState, readStartState, StateConflictError, type CoordinatorConfig } from "./state.js";
import { outstandingHooks } from "./postComplete.js";
import { existingIssueRuntime, legacyRoot, matchingLegacyIssues } from "./workspace.js";
import { redactDiagnostic } from "./resourceEvidence.js";

type Purpose = "start" | "coordinator" | "attach" | "wipe" | "detach" | "uninstall" | "reset-clones" | "manual";
export type RunnerRecord = {
  issue: number | null; purpose: Purpose; owner: boolean; token: string; pid: number; command: string; pane: string | null;
};
// macOS ps escapes non-ASCII arguments differently across caller locales.
const psArgs = (pid: number) => ["-ww", "-o", "command=", "-p", String(pid)];
const psOptions = () => ({ env: { ...process.env, LC_ALL: "C" }, encoding: "utf8" as const, timeout: 2000 });
// An unavailable probe (null) cannot disprove ownership. A completed ps
// with no matching process ("") can, even when kill(0) returned EPERM.
const command = (pid: number) => {
  const result = spawnSync("ps", psArgs(pid), psOptions());
  if (result.error || result.status === null) return null;
  return result.status === 0 ? result.stdout.trim() : "";
};

function pidPresent(record: RunnerRecord) {
  try { process.kill(record.pid, 0); }
  catch (error) {
    // EPERM proves the PID exists, but it may have been reused by another user.
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
  return true;
}

export function liveRunner(record: RunnerRecord) {
  if (!pidPresent(record)) return false;
  const current = command(record.pid);
  return current === null || record.command === current;
}

// Only observers may reuse an identity check. Claims and signals always
// check immediately. Keep the cache local to one wait on one runner.
const inspect = promisify(execFile);
async function inspectRunner(record: RunnerRecord) {
  if (!pidPresent(record)) return false;
  const current = await inspect("ps", psArgs(record.pid), psOptions()).then(
    r => r.stdout.trim(),
    (error: ExecFileException) =>
      typeof error.code === "number" && !error.killed ? "" : null
  );
  return (current === null || current === record.command) && pidPresent(record);
}

function watchRunner(record: RunnerRecord) {
  let next = 0;
  return async () => {
    if (performance.now() < next) return pidPresent(record);
    if (!await inspectRunner(record)) return false;
    next = performance.now() + 2000;
    return true;
  };
}

const records = (root: string, issue: number | null) => {
  const dir = coordinatorDirectory(root);
  assertNoSymlink(root, dir);
  if (!existsSync(dir)) return [];
  // Numbered claims sort before "all". A waiter and the caller it blocked
  // must both see the issue's own claim during workspace-wide recovery.
  return readdirSync(dir).sort().flatMap(name => {
    const match = /^(all|\d+)-([a-f0-9-]{36})\.json$/.exec(name);
    if (!match || (issue !== null && match[1] !== "all" && match[1] !== String(issue))) return [];
    const file = containedPath(dir, name);
    assertNoSymlink(root, file);
    try {
      const row: RunnerRecord = JSON.parse(readFileSync(file, "utf8"));
      if (row.token !== match[2] || (row.issue ?? "all").toString() !== match[1] ||
          !Number.isSafeInteger(row.pid) || row.pid <= 0) throw new Error("Invalid coordinator record");
      return [{ row, file }];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  });
};

export function currentRunner(root: string, issue: number): RunnerRecord | undefined {
  const owners = records(root, issue).map(r => r.row).filter(r => r.owner && liveRunner(r));
  return owners.find(r => r.purpose === "coordinator") ?? owners[0];
}

export async function observeRunner(root: string, issue: number) {
  const owners = records(root, issue).map(r => r.row).filter(r => r.owner);
  const live = await Promise.all(owners.map(inspectRunner));
  return owners.find((row, i) => live[i] && row.purpose === "coordinator") ?? owners.find((_, i) => live[i]);
}

const owned = (root: string) => records(root, null).map(r => r.row).filter(r => r.owner);

/** Every live claim, including a start that has no issue directory yet. */
export const liveRunners = (root: string) => owned(root).filter(liveRunner);

/** Issues whose coordinator, or the start launching it, died without releasing its claim. */
export const deadRunners = (root: string): number[] => owned(root).flatMap(row =>
  row.issue !== null && (row.purpose === "start" || row.purpose === "coordinator") && !liveRunner(row) ? [row.issue] : []);

export async function observeLiveRunners(root: string) {
  const rows = owned(root);
  const live = await Promise.all(rows.map(inspectRunner));
  return rows.filter((_, i) => live[i]);
}

// Check the exact claim verified by the latest poll again at the point of
// input. A new coordinator can reuse the same pane, even in the same PID.
export function ownsConsole(root: string, issue: number, expected: RunnerRecord) {
  return pidPresent(expected) && records(root, issue).some(({ row }) =>
    row.owner && row.purpose === "coordinator" && row.token === expected.token &&
    row.pid === expected.pid && row.command === expected.command && row.pane === expected.pane);
}

export class Occupied extends Error {
  constructor(readonly record: RunnerRecord, readonly root: string) {
    super(`Coordinator ${record.purpose} (pid ${record.pid}) in progress. ${record.purpose === "coordinator"
      ? `Stop it with coord detach ${record.issue} and retry.` : "Wait for it to finish and retry."}`);
  }
}

export function claimRunner(root: string, issue: number | null, purpose: Purpose, handover?: string, beforePublish?: (token: string) => void) {
  return publishClaim(root, issue, purpose, { handover, beforePublish });
}

/**
 * Keep the issue claimed while its sessions change, even if the coordinator
 * exits partway through an attach, detach or abandon.
 */
export function claimSessionChange(root: string, issue: number, purpose: "attach" | "detach") {
  return publishClaim(root, issue, purpose, { besideCoordinator: true });
}

// Publish before scanning. Every pair of overlapping contenders sees at least
// one intent. Only discard dead, uniquely named records, never a successor.
function publishClaim(root: string, issue: number | null, purpose: Purpose,
  { handover, beforePublish, held, besideCoordinator }: { handover?: string; beforePublish?: (token: string) => void;
    held?: readonly string[]; besideCoordinator?: boolean }) {
  const dir = coordinatorDirectory(root);
  assertNoSymlink(root, dir);
  const pid = process.pid;
  const temporaryRoot = issue === null && !existsSync(root);
  const cmd = command(pid);
  if (!cmd) throw new Error("Cannot identify the coordinator process with ps.");
  const until = Date.now() + 5000;
  do {
    const token = randomUUID();
    const file = containedPath(dir, `${issue ?? "all"}-${token}.json`);
    const row: RunnerRecord = { issue, purpose, pid, token, owner: false, command: cmd,
      pane: purpose === "coordinator" ? process.env.TMUX_PANE ?? null : null };
    const release = () => {
      rmSync(file, { force: true });
      if (purpose === "uninstall" || temporaryRoot) {
        try { rmdirSync(dir); } catch { /* removed with runtime, or still in use */ }
        if (temporaryRoot) {
          try { rmdirSync(root); } catch { /* another operation created state */ }
        }
      }
    };
    atomicWriteJson(root, file, row);
    try {
      let pending = false, parent = false;
      for (const other of records(root, issue)) {
        // A command can take a broader claim while keeping its issue locked.
        // Exempt only its own exact tokens, never other callers in this PID.
        if (other.row.token === token || (other.row.pid === pid && held?.includes(other.row.token))) continue;
        if (!liveRunner(other.row)) { rmSync(other.file, { force: true }); continue; }
        if (handover && other.row.token === handover && other.row.purpose === "start" && other.row.owner && other.row.issue === issue) {
          parent = true;
          continue;
        }
        if (besideCoordinator && other.row.owner && other.row.purpose === "coordinator") continue;
        if (other.row.owner) throw new Occupied(other.row, root);
        pending = true;
      }
      if (handover && !parent) throw new Error("Coordinator handover has expired.");
      if (!pending) {
        beforePublish?.(token);
        atomicWriteJson(root, file, { ...row, owner: true });
        row.owner = true;
        return { row, release, tokens: [token] };
      }
    } finally {
      if (!row.owner) release();
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15 + Math.random() * 60);
  } while (Date.now() < until);
  throw new Error("Another operation is claiming this workspace. Retry shortly.");
}

// Hold the workspace claim as well as any matching legacy claims. A new start
// must not slip through when a wipe removes the legacy start.json.
export function claimWorkspace(resolution: { runtimeRoot: string; configPath: string; config: CoordinatorConfig },
  issue: number | null, purpose: Purpose, options: { wipeOuter?: boolean; held?: readonly string[] } = {}) {
  const { runtimeRoot, configPath, config } = resolution;
  const take = (root: string, number: number | null) => publishClaim(root, number, purpose, { held: options.held });
  const primary = take(runtimeRoot, issue);
  let row = primary.row;
  const claims = [primary];
  const release = () => { while (claims.length) claims.pop()!.release(); };
  try {
    const existing = issue === null ? null : existingIssueRuntime(resolution, issue);
    const outer = legacyRoot(runtimeRoot, configPath, config.project);
    if (outer) {
      if (options.wipeOuter) claims.push(take(outer, null));
      else if (issue !== null) {
        if (existing?.coordRoot === outer) {
          // The hosted child redeems its token in the actual issue directory.
          const legacy = take(outer, issue);
          claims.push(legacy);
          row = legacy.row;
        }
      } else {
        for (const number of matchingLegacyIssues(outer, configPath)) claims.push(take(outer, number));
      }
    }
    return { row, release, existing, tokens: claims.flatMap(c => c.tokens) };
  } catch (error) { release(); throw error; }
}

// Do not let a short run finish and remove its session before the launcher
// has observed the new owner. A lost launcher cannot strand the coordinator.
export async function awaitHandover(root: string, issue: number, token: string) {
  const until = Date.now() + 5000;
  while (Date.now() < until) {
    const parent = records(root, issue).find(other => other.row.token === token);
    if (!parent || !await inspectRunner(parent.row)) return;
    await wait(50);
  }
}

export async function stopRunner(record: RunnerRecord, ms: number) {
  try { process.kill(record.pid, "SIGTERM"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return true;
    throw error;
  }
  const until = Date.now() + ms;
  const alive = watchRunner(record);
  while (await alive()) {
    if (Date.now() >= until) return false;
    await wait(100);
  }
  return true;
}

const limit = 1024 * 1024;
const exitLine = /\n\[coord exit (\d+)\]\n$/;
function logPath(paths: IssueRuntimePaths) {
  const file = coordinatorLog(paths);
  assertNoSymlink(paths.coordRoot, file);
  assertNoSymlink(paths.coordRoot, file + ".1");
  return file;
}

// A run owns the same two inodes until it ends. Copy before truncating on
// rotation so even a follower blocked in tmux can read both after a wipe.
// The header identifies the run without exposing its claim token. Its offset
// lets a redirected reader skip bytes it already saw before a rotation.
const logHeader = (id: string, start: number) => `[coord log ${id} ${String(start).padStart(16, "0")}]\n`;
const headerPattern = /^\[coord log ([a-f0-9]{64}) (\d{16})\]\n$/;
const headerSize = logHeader("0".repeat(64), 0).length;
const capacity = limit - headerSize;

export function openRunnerLog(paths: IssueRuntimePaths, token: string) {
  const file = logPath(paths);
  const id = sha256(token);
  for (const path of [file + ".1", file]) {
    rmSync(path, { force: true });
    writeFileSync(path, logHeader(id, 0), { flag: "wx", mode: 0o600 });
  }
  let start = 0, size = 0, finished = false;
  const rotate = () => {
    logPath(paths);
    writeFileSync(file + ".1", readFileSync(file));
    start += size;
    writeFileSync(file, logHeader(id, start));
    size = 0;
  };
  const write = (text: string) => {
    if (finished) return;
    let data = Buffer.from(text).subarray(-limit);
    while (data.length) {
      if (size === capacity) rotate();
      const part = data.subarray(0, capacity - size);
      appendFileSync(file, part);
      size += part.length;
      data = data.subarray(part.length);
    }
  };
  const finish = (code: number) => {
    if (finished) return;
    const trailer = `\n[coord exit ${code}]\n`;
    if (size + trailer.length > capacity) rotate();
    write(trailer);
    finished = true;
  };
  return { write, finish };
}

const diagnosticLines = (text: string) => text.trimEnd().split("\n").slice(-40)
  .map(line => redactDiagnostic(line)).filter(Boolean);

// A crash can write straight to the pane's stderr after the last logged
// message. Skip any progress already printed at the end of the log.
export function paneDiagnostic(log: string, pane: string) {
  const lines = diagnosticLines(pane);
  const previous = diagnosticLines(log.slice(-8192));
  let overlap = Math.min(lines.length, previous.length);
  while (overlap && !previous.slice(-overlap).every((line, i) => line === lines[i])) overlap--;
  return lines.slice(overlap).join("\n");
}

const tailSize = 8192;
function readLogTail(path: string) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile()) return Buffer.alloc(0);
    // Only a short log can have its header inside the requested suffix.
    // Read from zero in that case so legacy headerless logs work too.
    const offset = stat.size > tailSize + headerSize ? stat.size - tailSize : 0;
    const bytes = Buffer.alloc(stat.size - offset);
    let used = 0;
    while (used < bytes.length) {
      const n = readSync(fd, bytes, used, bytes.length - used, offset + used);
      if (!n) break;
      used += n;
    }
    const data = bytes.subarray(0, used);
    const header = !offset && headerPattern.test(data.subarray(0, headerSize).toString());
    return data.subarray(header ? headerSize : 0).subarray(-tailSize);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return Buffer.alloc(0);
    throw error;
  } finally { if (fd !== undefined) closeSync(fd); }
}

export const stoppedConsole = (paths: IssueRuntimePaths) => {
  const file = logPath(paths);
  // A UTF-8 sequence can span the rotation boundary.
  const tail = Buffer.concat([readLogTail(file + ".1"), readLogTail(file)]).toString();
  const code = exitLine.exec(tail)?.[1];
  const output = diagnosticLines(tail.replace(exitLine, "")).join("\n");
  return { stopped: existsSync(file), exitCode: code === undefined ? null : Number(code),
    output: Buffer.from(output).subarray(-tailSize).toString() };
};

/** Lets a caller leave a live run once another view is confirmed to be showing it. */
export type RunnerHandoff = {
  /** The line to leave behind, or undefined when no other view is confirmed. */
  message: () => string | undefined;
  /** Whether this exact run still holds its claim. */
  owned: () => boolean;
  /** Whether this run's issue is saved as completed, even with hooks outstanding. */
  completed: () => boolean;
};

/** Hold the reader open across teardown, even if a wipe follows immediately. */
export async function followRunner(paths: IssueRuntimePaths, record: RunnerRecord, output: (text: string) => void,
  attach: (() => Promise<void>) | undefined, paneExit: () => Promise<{ code: number; output: string }>,
  restore?: () => Promise<void>, handoff?: RunnerHandoff) {
  const file = logPath(paths);
  const id = sha256(record.token);
  const current = openSync(file, "r");
  let previous: number;
  try { previous = openSync(file + ".1", "r"); }
  catch (error) { closeSync(current); throw error; }
  const header = Buffer.alloc(headerSize);
  const offset = (fd: number) => {
    // A concurrent rotation can briefly leave an empty file.
    if (readSync(fd, header, 0, headerSize, 0) !== headerSize) return undefined;
    const match = headerPattern.exec(header.toString());
    if (!match || match[1] !== id) throw new Error("Coordinator changed before this caller could join. Retry the command.");
    return Number(match[2]);
  };
  const decoder = new StringDecoder("utf8");
  const chunk = Buffer.alloc(65536);
  let tail = "", position = 0;
  let buffered = !!(attach || handoff);
  const readRemaining = (fd: number, start: number | undefined) => {
    if (start === undefined) return;
    let text = "";
    for (;;) {
      const pos = Math.max(position, start);
      const length = readSync(fd, chunk, 0, chunk.length, headerSize + pos - start);
      // Discard bytes from a concurrent rewrite. The next drain picks up
      // the unread suffix from the retained copy at the same absolute offset.
      if (!length || offset(fd) !== start) break;
      position = pos + length;
      text += decoder.write(chunk.subarray(0, length));
    }
    if (!text) return;
    tail = (tail + text).slice(-2 * limit);
    if (!buffered) output(text.replace(exitLine, ""));
  };
  const drain = () => {
    const start = offset(current);
    if (start === undefined || position < start) readRemaining(previous, offset(previous));
    readRemaining(current, start);
  };
  const forward = (signal: NodeJS.Signals) => {
    if (!liveRunner(record)) return;
    try { process.kill(record.pid, signal); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
  };
  try {
    const printTail = () => output(tail.replace(exitLine, "").trimEnd().split("\n").slice(-100).join("\n") + "\n");
    const alive = watchRunner(record);
    // Killing the hosting session disconnects tmux before the coordinator
    // can log its result. This is not a voluntary detach from a live issue.
    const completing = () => {
      if (!fstatSync(current).nlink) return false;
      try {
        const state = readCursorsState(paths);
        return state.completed && !state.abandoned && !outstandingHooks(readStartState(paths), state);
      } catch {
        // A wipe can remove state while we still hold the log descriptors.
        return false;
      }
    };
    const ended = () => exitLine.test(tail) || !fstatSync(current).nlink;
    // The saved state is unreadable once the issue is abandoned or replaced.
    const savedCompletion = (unreadable: boolean) => {
      try { return handoff!.completed(); }
      catch { return unreadable; }
    };
    const completedConflict = (error: unknown) =>
      !!handoff && error instanceof StateConflictError && handoff.owned() && savedCompletion(false);
    const join = async (step?: () => Promise<void>) => {
      if (!step || ended()) return true;
      try { await step(); }
      catch (error) {
        drain();
        // Before a handoff, completion excuses only the conflict it causes in restoration.
        const finishing = () => handoff && step === restore ? completedConflict(error) : completing();
        if (!exitLine.test(tail) && await alive() && !finishing()) {
          // The run may have logged its exit and released its claim meanwhile.
          drain();
          if (!exitLine.test(tail)) throw error;
        }
        return false;
      }
      drain();
      return true;
    };
    drain();
    let joinable = await join(restore);
    if (handoff) {
      const running = await alive();
      drain();
      if (!running || ended() || !handoff.owned()) joinable = false;
      else {
        const completed = savedCompletion(true);
        const message = completed ? undefined : handoff.message();
        if (message !== undefined) {
          output(message);
          return 0;
        }
        if (completed || !attach) {
          // Follow the log from here, starting with the text held back so far.
          joinable = buffered = false;
          if (tail) output(tail.replace(exitLine, ""));
        }
      }
    }
    if (joinable) await join(attach);
    if (buffered) {
      if ((joinable || !handoff) && !exitLine.test(tail) && await alive() && !completing()) {
        if (tail) printTail();
        output(`Coordinator still running. Rejoin with coord ${record.issue}.\n`);
        return 0;
      }
    } else {
      process.on("SIGTERM", forward);
      process.on("SIGINT", forward);
    }
    while (!exitLine.test(tail) && await alive()) { await wait(150); drain(); }
    drain();
    const code = exitLine.exec(tail)?.[1];
    let fallback;
    if (code === undefined && fstatSync(current).nlink) {
      const pane = await paneExit();
      if (fstatSync(current).nlink) fallback = pane;
    }
    if (buffered && tail) printTail();
    if (fallback?.output) {
      const crash = paneDiagnostic(tail, fallback.output);
      if (crash) output((!buffered && tail && !tail.endsWith("\n") ? "\n" : "") + crash + "\n");
    }
    return code === undefined ? fallback?.code ?? 1 : Number(code);
  } finally {
    process.off("SIGTERM", forward);
    process.off("SIGINT", forward);
    closeSync(previous);
    closeSync(current);
  }
}
