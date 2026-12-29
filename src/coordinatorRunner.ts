import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync
} from "node:fs";
import { resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import {
  assertNoSymlink,
  containedPath,
  coordinatorClaimsDir,
  coordinatorLogPaths,
  type IssueRuntimePaths
} from "./paths.js";
import { redactDiagnostic } from "./resourceEvidence.js";
import { atomicWriteJson } from "./state.js";

export const CLAIM_HANDOVER_ENV = "COORD_CLAIM_TOKEN";
export const CONTROL_PANE_ENV = "COORD_CONTROL_PANE";
export const CLAIM_RETRY_TIMEOUT_MS = 5_000;
export const MAX_COORDINATOR_LOG_FILE_BYTES = 1024 * 1024;
export const STOPPED_LOG_MAX_LINES = 40;
export const STOPPED_LOG_MAX_BYTES = 8 * 1024;
export const CALLER_LOG_TAIL_LINES = 100;

const EXIT_TRAILER_PREFIX = "\x1eCOORD_EXIT:";
const CLAIM_FILE_PATTERN = /^(?:workspace|issue-[1-9][0-9]*)-[0-9a-f]{32}\.json$/;

export type ClaimScope = { kind: "issue"; issue: number } | { kind: "workspace" };
export type ClaimPurpose = "start" | "coordinator" | "detach" | "wipe" | "uninstall";

export type ClaimRecord = {
  pid: number;
  command: string;
  token: string;
  purpose: ClaimPurpose;
  owner: boolean;
  pane: string | null;
  issue: number | null;
  createdAt: string;
};

export type ClaimDeps = {
  pid?: number;
  command?: string;
  isPidAlive?: (pid: number) => boolean;
  readCommand?: (pid: number) => string | null;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  onAfterInspectDead?: (record: ClaimRecord) => Promise<void> | void;
};

export const defaultIsPidAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(error instanceof Error && "code" in error && error.code === "ESRCH");
  }
};

export const defaultReadProcessCommand = (pid: number): string | null => {
  const probe = spawnSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], {
    encoding: "utf8",
    timeout: 3_000
  });
  if (probe.error !== undefined || probe.status !== 0) return null;
  return probe.stdout.trim();
};

export const isClaimRecordLive = (record: ClaimRecord, deps: ClaimDeps = {}): boolean => {
  const alive = deps.isPidAlive ?? defaultIsPidAlive;
  if (!alive(record.pid)) return false;
  const readCmd = deps.readCommand ?? defaultReadProcessCommand;
  const actual = readCmd(record.pid);
  if (actual === null) {
    // If ps failed while the pid is still running, treat the running pid as live.
    return alive(record.pid);
  }
  if (record.command === "") return true;
  return actual === record.command;
};

const parseClaimRecord = (raw: string): ClaimRecord | null => {
  try {
    const parsed = JSON.parse(raw) as Partial<ClaimRecord>;
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      typeof parsed.pid !== "number" ||
      !Number.isInteger(parsed.pid) ||
      parsed.pid <= 0 ||
      typeof parsed.command !== "string" ||
      typeof parsed.token !== "string" ||
      !/^[0-9a-f]{32}$/.test(parsed.token) ||
      typeof parsed.purpose !== "string" ||
      typeof parsed.owner !== "boolean" ||
      (parsed.pane !== null && typeof parsed.pane !== "string") ||
      (parsed.issue !== null && (typeof parsed.issue !== "number" || !Number.isInteger(parsed.issue) || parsed.issue < 1)) ||
      typeof parsed.createdAt !== "string"
    ) {
      return null;
    }
    return {
      pid: parsed.pid,
      command: parsed.command,
      token: parsed.token,
      purpose: parsed.purpose as ClaimPurpose,
      owner: parsed.owner,
      pane: parsed.pane,
      issue: parsed.issue,
      createdAt: parsed.createdAt
    };
  } catch {
    return null;
  }
};

const scopesOverlap = (scope: ClaimScope, record: ClaimRecord): boolean =>
  scope.kind === "workspace" || record.issue === null || record.issue === scope.issue;

const unlinkQuietly = (filePath: string): void => {
  try {
    unlinkSync(filePath);
  } catch {
    // Already removed by its owner or another claimant cleaning dead records.
  }
};

const claimFileName = (scope: ClaimScope, token: string): string =>
  scope.kind === "workspace" ? `workspace-${token}.json` : `issue-${scope.issue}-${token}.json`;

type StoredClaim = { path: string; record: ClaimRecord };

const listOverlappingStoredClaims = (
  workspaceRoot: string,
  scope: ClaimScope,
  ignoreTokens: ReadonlySet<string>
): StoredClaim[] => {
  const root = resolve(workspaceRoot);
  const dir = coordinatorClaimsDir(root);
  if (!existsSync(dir)) return [];
  assertNoSymlink(root, dir);
  const out: StoredClaim[] = [];
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  for (const name of names) {
    if (!CLAIM_FILE_PATTERN.test(name)) continue;
    const filePath = containedPath(dir, name);
    let raw: string;
    try {
      raw = readFileSync(filePath, "utf8");
    } catch {
      continue;
    }
    const record = parseClaimRecord(raw);
    if (!record) continue;
    if (ignoreTokens.has(record.token)) continue;
    if (!scopesOverlap(scope, record)) continue;
    out.push({ path: filePath, record });
  }
  return out;
};

export type ClaimHandle = {
  readonly path: string;
  readonly workspaceRoot: string;
  record: ClaimRecord;
  updatePane: (pane: string | null) => ClaimRecord;
  release: () => void;
};

export type ClaimAttemptResult =
  | { status: "claimed"; handle: ClaimHandle }
  | { status: "occupied"; owner: ClaimRecord; live: ClaimRecord[] }
  | { status: "contended"; live: ClaimRecord[] };

export type AcquireClaimInput = {
  workspaceRoot: string;
  scope: ClaimScope;
  purpose: ClaimPurpose;
  pane?: string | null;
  handoverToken?: string | null;
  timeoutMs?: number;
  deps?: ClaimDeps;
};

const makeHandle = (workspaceRoot: string, path: string, initial: ClaimRecord): ClaimHandle => {
  let released = false;
  const handle: ClaimHandle = {
    path,
    workspaceRoot,
    record: initial,
    updatePane(pane: string | null): ClaimRecord {
      const updated: ClaimRecord = { ...handle.record, pane };
      handle.record = updated;
      if (!released && existsSync(path)) {
        atomicWriteJson(workspaceRoot, path, updated);
      }
      return updated;
    },
    release(): void {
      if (released) return;
      released = true;
      unlinkQuietly(path);
    }
  };
  return handle;
};

const resolveOwnProcessIdentity = (deps: ClaimDeps): { pid: number; command: string } => {
  const pid = deps.pid ?? process.pid;
  const command = deps.command ?? (deps.readCommand ?? defaultReadProcessCommand)(pid) ?? "";
  return { pid, command };
};

const randomRetryDelayMs = (): number => 20 + Math.floor(Math.random() * 60);

export const acquireCoordinatorClaim = async (input: AcquireClaimInput): Promise<ClaimAttemptResult> => {
  const root = resolve(input.workspaceRoot);
  const deps = input.deps ?? {};
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => wait(ms));
  const deadline = now() + (input.timeoutMs ?? CLAIM_RETRY_TIMEOUT_MS);
  const { pid, command } = resolveOwnProcessIdentity(deps);
  const baseIgnore = new Set<string>(input.handoverToken ? [input.handoverToken] : []);

  for (;;) {
    for (const entry of listOverlappingStoredClaims(root, input.scope, baseIgnore)) {
      if (!isClaimRecordLive(entry.record, deps)) {
        await deps.onAfterInspectDead?.(entry.record);
        unlinkQuietly(entry.path);
      }
    }

    const token = randomBytes(16).toString("hex");
    const dir = coordinatorClaimsDir(root);
    const recordPath = containedPath(dir, claimFileName(input.scope, token));
    const candidate: ClaimRecord = {
      pid,
      command,
      token,
      purpose: input.purpose,
      owner: false,
      pane: input.pane ?? null,
      issue: input.scope.kind === "issue" ? input.scope.issue : null,
      createdAt: new Date(now()).toISOString()
    };
    atomicWriteJson(root, recordPath, candidate);

    const ignore = new Set(baseIgnore);
    ignore.add(token);
    const live: ClaimRecord[] = [];
    for (const entry of listOverlappingStoredClaims(root, input.scope, ignore)) {
      if (isClaimRecordLive(entry.record, deps)) {
        live.push(entry.record);
      } else {
        unlinkQuietly(entry.path);
      }
    }

    if (live.length === 0) {
      const owned: ClaimRecord = { ...candidate, owner: true };
      atomicWriteJson(root, recordPath, owned);
      return { status: "claimed", handle: makeHandle(root, recordPath, owned) };
    }

    unlinkQuietly(recordPath);
    const liveOwner =
      live.find((entry) => entry.owner && entry.purpose === "coordinator") ??
      live.find((entry) => entry.owner);
    if (liveOwner !== undefined) {
      return { status: "occupied", owner: liveOwner, live };
    }
    if (now() >= deadline) {
      return { status: "contended", live };
    }
    await sleep(randomRetryDelayMs());
  }
};

export const acquireCoordinatorClaimSync = (input: Omit<AcquireClaimInput, "deps"> & { deps?: Omit<ClaimDeps, "sleep" | "onAfterInspectDead"> }): ClaimAttemptResult => {
  const root = resolve(input.workspaceRoot);
  const deps = input.deps ?? {};
  const now = deps.now ?? Date.now;
  const deadline = now() + (input.timeoutMs ?? CLAIM_RETRY_TIMEOUT_MS);
  const { pid, command } = resolveOwnProcessIdentity(deps);
  const baseIgnore = new Set<string>(input.handoverToken ? [input.handoverToken] : []);

  for (;;) {
    for (const entry of listOverlappingStoredClaims(root, input.scope, baseIgnore)) {
      if (!isClaimRecordLive(entry.record, deps)) {
        unlinkQuietly(entry.path);
      }
    }

    const token = randomBytes(16).toString("hex");
    const dir = coordinatorClaimsDir(root);
    const recordPath = containedPath(dir, claimFileName(input.scope, token));
    const candidate: ClaimRecord = {
      pid,
      command,
      token,
      purpose: input.purpose,
      owner: false,
      pane: input.pane ?? null,
      issue: input.scope.kind === "issue" ? input.scope.issue : null,
      createdAt: new Date(now()).toISOString()
    };
    atomicWriteJson(root, recordPath, candidate);

    const ignore = new Set(baseIgnore);
    ignore.add(token);
    const live: ClaimRecord[] = [];
    for (const entry of listOverlappingStoredClaims(root, input.scope, ignore)) {
      if (isClaimRecordLive(entry.record, deps)) {
        live.push(entry.record);
      } else {
        unlinkQuietly(entry.path);
      }
    }

    if (live.length === 0) {
      const owned: ClaimRecord = { ...candidate, owner: true };
      atomicWriteJson(root, recordPath, owned);
      return { status: "claimed", handle: makeHandle(root, recordPath, owned) };
    }

    unlinkQuietly(recordPath);
    const liveOwner =
      live.find((entry) => entry.owner && entry.purpose === "coordinator") ??
      live.find((entry) => entry.owner);
    if (liveOwner !== undefined) {
      return { status: "occupied", owner: liveOwner, live };
    }
    if (now() >= deadline) {
      return { status: "contended", live };
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, randomRetryDelayMs());
  }
};

export type IssueClaimInspection = {
  coordinator: ClaimRecord | null;
  owner: ClaimRecord | null;
  starting: ClaimRecord | null;
  live: ClaimRecord[];
};

/** Read-only inspection of live overlapping claims for an issue. */
export const inspectIssueClaims = (
  workspaceRoot: string,
  issue: number,
  deps: ClaimDeps = {}
): IssueClaimInspection => {
  const entries = listOverlappingStoredClaims(workspaceRoot, { kind: "issue", issue }, new Set());
  const live = entries.map((entry) => entry.record).filter((record) => isClaimRecordLive(record, deps));
  const coordinator =
    live.find((record) => record.owner && record.purpose === "coordinator" && record.issue === issue) ?? null;
  const owner = coordinator ?? live.find((record) => record.owner) ?? null;
  const starting =
    live.find(
      (record) =>
        record.issue === issue &&
        (record.purpose === "start" || (record.purpose === "coordinator" && !record.owner))
    ) ?? null;
  return { coordinator, owner, starting, live };
};

export const removeEmptyClaimsDir = (workspaceRoot: string): void => {
  const root = resolve(workspaceRoot);
  const dir = coordinatorClaimsDir(root);
  if (!existsSync(dir)) return;
  assertNoSymlink(root, dir);
  for (const name of readdirSync(dir)) {
    if (!CLAIM_FILE_PATTERN.test(name)) continue;
    const filePath = containedPath(dir, name);
    try {
      const parsed = parseClaimRecord(readFileSync(filePath, "utf8"));
      if (parsed && !isClaimRecordLive(parsed)) unlinkQuietly(filePath);
    } catch {
      // Leave unreadable files untouched.
    }
  }
  try {
    if (readdirSync(dir).length === 0) rmdirSync(dir);
  } catch {
    // Directory still holds active records or was removed concurrently.
  }
};

// ---- Bounded rotating coordinator log (at most two 1 MiB files) --------------

export type CoordinatorLogWriter = {
  write: (text: string) => void;
  writeExit: (exitCode: number) => void;
  close: () => void;
};

const sanitizeLogWrite = (text: string): string => text.replaceAll("\x1e", "");

export const openCoordinatorLogWriter = (paths: IssueRuntimePaths): CoordinatorLogWriter => {
  const logPaths = coordinatorLogPaths(paths);
  assertNoSymlink(paths.coordRoot, paths.issueRoot);
  mkdirSync(paths.issueRoot, { recursive: true, mode: 0o700 });
  assertNoSymlink(paths.coordRoot, logPaths.current);
  assertNoSymlink(paths.coordRoot, logPaths.previous);
  rmSync(logPaths.previous, { force: true });
  rmSync(logPaths.current, { force: true });

  let fd: number | null = openSync(logPaths.current, "w", 0o600);
  let size = 0;
  let endedWithNewline = true;

  const rotate = (): void => {
    if (fd === null) return;
    closeSync(fd);
    fd = null;
    try {
      if (existsSync(logPaths.current)) {
        renameSync(logPaths.current, logPaths.previous);
      }
    } catch {
      // Issue runtime may have been wiped concurrently; ignore rotation failure.
    }
    try {
      if (existsSync(paths.issueRoot)) {
        assertNoSymlink(paths.coordRoot, logPaths.current);
        fd = openSync(logPaths.current, "w", 0o600);
      }
    } catch {
      fd = null;
    }
    size = 0;
  };

  const writeRaw = (raw: string): void => {
    if (fd === null || raw.length === 0) return;
    let buf = Buffer.from(raw, "utf8");
    if (buf.length > MAX_COORDINATOR_LOG_FILE_BYTES) {
      if (size > 0) rotate();
      if (fd === null) return;
      buf = buf.subarray(buf.length - MAX_COORDINATOR_LOG_FILE_BYTES);
    } else if (size > 0 && size + buf.length > MAX_COORDINATOR_LOG_FILE_BYTES) {
      rotate();
      if (fd === null) return;
    }
    try {
      writeSync(fd, buf);
      size += buf.length;
      endedWithNewline = raw.endsWith("\n");
    } catch {
      // Ignore write failures if runtime was removed externally.
    }
  };

  return {
    write(text: string): void {
      writeRaw(sanitizeLogWrite(text));
    },
    writeExit(exitCode: number): void {
      const prefix = endedWithNewline ? "" : "\n";
      writeRaw(`${prefix}${EXIT_TRAILER_PREFIX}${exitCode}\n`);
    },
    close(): void {
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch {
          // Already closed.
        }
        fd = null;
      }
    }
  };
};

export type ParsedCoordinatorLog = {
  text: string;
  lines: string[];
  exitCode: number | null;
};

export const parseCoordinatorLogText = (combined: string): ParsedCoordinatorLog => {
  let exitCode: number | null = null;
  let visible = combined;
  const markerIndex = combined.lastIndexOf(EXIT_TRAILER_PREFIX);
  if (markerIndex !== -1) {
    const after = combined.slice(markerIndex + EXIT_TRAILER_PREFIX.length);
    const match = /^(-?\d+)\r?\n?$/.exec(after);
    if (match) {
      exitCode = Number(match[1]);
      visible = combined.slice(0, markerIndex);
    }
  }
  const normalized = visible.replace(/\r\n/g, "\n");
  const split = normalized.split("\n");
  if (split.at(-1) === "") split.pop();
  return { text: visible, lines: split, exitCode };
};

export const readCoordinatorLog = (paths: IssueRuntimePaths): ParsedCoordinatorLog | null => {
  const logPaths = coordinatorLogPaths(paths);
  const parts: string[] = [];
  for (const filePath of [logPaths.previous, logPaths.current]) {
    if (!existsSync(filePath)) continue;
    try {
      assertNoSymlink(paths.coordRoot, filePath);
      parts.push(readFileSync(filePath, "utf8"));
    } catch {
      // File rotated or removed concurrently.
    }
  }
  if (parts.length === 0) return null;
  return parseCoordinatorLogText(parts.join(""));
};

export const tailCoordinatorLogLines = (lines: readonly string[], maxLines = CALLER_LOG_TAIL_LINES): string => {
  if (lines.length === 0) return "";
  return `${lines.slice(-maxLines).join("\n")}\n`;
};

export const redactStoppedCoordinatorLines = (
  lines: readonly string[],
  maxLines = STOPPED_LOG_MAX_LINES,
  maxBytes = STOPPED_LOG_MAX_BYTES
): string[] => {
  const tail = lines.slice(-maxLines);
  const redacted: string[] = [];
  for (const line of tail) {
    const cleaned = redactDiagnostic(line, maxBytes);
    if (cleaned !== null) redacted.push(cleaned);
  }
  // Keep only the newest lines that fit within maxBytes.
  const kept: string[] = [];
  let bytes = 0;
  for (let index = redacted.length - 1; index >= 0; index -= 1) {
    const line = redacted[index]!;
    const cost = Buffer.byteLength(line, "utf8") + (kept.length > 0 ? 1 : 0);
    if (bytes + cost > maxBytes) break;
    kept.push(line);
    bytes += cost;
  }
  return kept.reverse();
};

export type CoordinatorLogFollower = {
  readonly opened: boolean;
  poll: (onChunk?: (visibleText: string) => void) => { exitCode: number | null };
  snapshot: () => ParsedCoordinatorLog;
  close: () => void;
};

/**
 * Open and hold a file descriptor on the coordinator's active log so rotations
 * are drained in order and a subsequent `wipe-issue` cannot take away the
 * final output or exit code from a waiting caller.
 */
export const openCoordinatorLogFollower = (paths: IssueRuntimePaths): CoordinatorLogFollower => {
  const logPaths = coordinatorLogPaths(paths);
  let fd: number | null = null;
  let ino: number | null = null;
  let offset = 0;
  let retained = "";
  let pendingControl = "";
  let exitCode: number | null = null;

  if (existsSync(logPaths.previous)) {
    try {
      assertNoSymlink(paths.coordRoot, logPaths.previous);
      retained = readFileSync(logPaths.previous, "utf8");
    } catch {
      retained = "";
    }
  }

  const tryOpenCurrent = (): boolean => {
    if (fd !== null) return true;
    if (!existsSync(logPaths.current)) return false;
    try {
      assertNoSymlink(paths.coordRoot, logPaths.current);
      fd = openSync(logPaths.current, "r");
      ino = fstatSync(fd).ino;
      offset = 0;
      return true;
    } catch {
      fd = null;
      ino = null;
      return false;
    }
  };

  const openedInitially = tryOpenCurrent();

  const appendRetained = (chunk: string, onChunk?: (visibleText: string) => void): void => {
    retained += chunk;
    const cap = MAX_COORDINATOR_LOG_FILE_BYTES * 2;
    if (retained.length > cap) {
      retained = retained.slice(retained.length - cap);
    }
    const combined = pendingControl + chunk;
    const markerStart = combined.indexOf("\x1e");
    if (markerStart === -1) {
      pendingControl = "";
      if (combined.length > 0) onChunk?.(combined);
      return;
    }
    const before = combined.slice(0, markerStart);
    if (before.length > 0) onChunk?.(before);
    const tail = combined.slice(markerStart);
    const newline = tail.indexOf("\n");
    if (newline === -1) {
      pendingControl = tail;
      return;
    }
    pendingControl = "";
    const line = tail.slice(0, newline);
    if (line.startsWith("\x1eCOORD_EXIT:")) {
      const match = /^(-?\d+)\r?$/.exec(line.slice("\x1eCOORD_EXIT:".length));
      if (match) exitCode = Number(match[1]);
    }
    const rest = tail.slice(newline + 1);
    if (rest.length > 0) appendRetained(rest, onChunk);
  };

  const drainOpenFd = (onChunk?: (visibleText: string) => void): void => {
    if (fd === null) return;
    for (;;) {
      let totalSize: number;
      try {
        totalSize = fstatSync(fd).size;
      } catch {
        break;
      }
      if (totalSize <= offset) break;
      const toRead = Math.min(64 * 1024, totalSize - offset);
      const buffer = Buffer.alloc(toRead);
      let bytesRead = 0;
      try {
        bytesRead = readSync(fd, buffer, 0, toRead, offset);
      } catch {
        break;
      }
      if (bytesRead <= 0) break;
      offset += bytesRead;
      appendRetained(buffer.subarray(0, bytesRead).toString("utf8"), onChunk);
    }
  };

  return {
    get opened(): boolean {
      return openedInitially || fd !== null;
    },
    poll(onChunk?: (visibleText: string) => void): { exitCode: number | null } {
      if (fd === null) {
        tryOpenCurrent();
      }
      drainOpenFd(onChunk);
      if (fd !== null && existsSync(logPaths.current)) {
        try {
          assertNoSymlink(paths.coordRoot, logPaths.current);
          const nextStat = statSync(logPaths.current);
          if (ino !== null && nextStat.ino !== ino) {
            // Drain the old file to EOF before opening the rotated successor.
            drainOpenFd(onChunk);
            closeSync(fd);
            fd = openSync(logPaths.current, "r");
            ino = fstatSync(fd).ino;
            offset = 0;
            drainOpenFd(onChunk);
          }
        } catch {
          // Runtime may have been wiped after open; keep reading our open fd.
        }
      }
      if (exitCode === null) {
        const parsed = parseCoordinatorLogText(retained);
        if (parsed.exitCode !== null) exitCode = parsed.exitCode;
      }
      return { exitCode };
    },
    snapshot(): ParsedCoordinatorLog {
      this.poll();
      return parseCoordinatorLogText(retained);
    },
    close(): void {
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch {
          // Ignore close errors.
        }
        fd = null;
      }
    }
  };
};
