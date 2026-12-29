import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, fstatSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { z } from "zod";
import { assertNoSymlink, containedPath, coordinatorLogPath, coordinatorsRoot, type IssueRuntimePaths } from "./paths.js";
import { redactDiagnostic } from "./resourceEvidence.js";
import { atomicWriteJson } from "./state.js";

/** One issue, or everything in the workspace. The workspace overlaps every issue. */
export type ClaimScope = number | "workspace";

const claimSchema = z.object({
  pid: z.number().int().positive(),
  /** As `ps` prints it, so a pid reused after a reboot is not mistaken for this process. */
  command: z.string(),
  token: z.string().uuid(),
  purpose: z.enum(["start", "coordinator", "detach", "wipe", "uninstall"]),
  owner: z.boolean(),
  /** The control window's pane, once the coordinator runs there. */
  pane: z.string().regex(/^%\d+$/).nullable()
}).strict();
export type ClaimRecord = z.infer<typeof claimSchema> & { scope: ClaimScope };
export type Claim = {
  token: string;
  /** The same claim, now held by a coordinator running in this process. */
  coordinate(): void;
  release(): void;
};

/** Passes a launcher's claim to the coordinator it starts. */
export const HANDOVER_ENV = "COORD_COORDINATOR_CLAIM";

const claimName = /^(\d+|workspace)-([0-9a-f-]{36})\.json$/;
const claimPath = (root: string, scope: ClaimScope, token: string): string =>
  containedPath(coordinatorsRoot(root), `${scope}-${token}.json`);

const processExists = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
};

/** Null when `ps` cannot tell, which is never proof that a process ended. */
const processCommand = (pid: number): string | null => {
  const listed = spawnSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8", timeout: 2_000 });
  return listed.status === 0 && listed.stdout.trim() !== "" ? listed.stdout.trim() : null;
};

const isLive = ({ pid, command }: Pick<ClaimRecord, "pid" | "command">, inspect: typeof processCommand): boolean => {
  if (!processExists(pid)) return false;
  const running = inspect(pid);
  return running === null || command === "" || running === command;
};

/** Records that overlap `scope`. A record that vanished or cannot be read claims nothing. */
const readClaims = (root: string, scope: ClaimScope): ClaimRecord[] => {
  const dir = coordinatorsRoot(root);
  assertNoSymlink(root, dir);
  let names: string[];
  try { names = readdirSync(dir); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return names.flatMap((name) => {
    const match = claimName.exec(name);
    if (match === null) return [];
    const owned: ClaimScope = match[1] === "workspace" ? "workspace" : Number(match[1]);
    if (owned !== scope && owned !== "workspace" && scope !== "workspace") return [];
    try {
      const record = claimSchema.parse(JSON.parse(readFileSync(containedPath(dir, name), "utf8")));
      return record.token === match[2] ? [{ ...record, scope: owned }] : [];
    } catch { return []; }
  });
};

/**
 * Claim an issue or the workspace, or report the live process that has it.
 *
 * Publish first, then read the others: of two claimants the later one always
 * sees the earlier. Nobody removes another process's live record, and a name is
 * never used twice, so a delayed claimant can only remove a record that is dead.
 */
export const claimCoordinator = (
  root: string, scope: ClaimScope, purpose: ClaimRecord["purpose"],
  options: { handover?: string; pane?: string | null; waitMs?: number; inspect?: typeof processCommand } = {}
): { claim: Claim } | { holder: ClaimRecord } => {
  const inspect = options.inspect ?? processCommand;
  const deadline = Date.now() + (options.waitMs ?? 5_000);
  const command = processCommand(process.pid) ?? "";
  for (;;) {
    const token = randomUUID();
    const path = claimPath(root, scope, token);
    const publish = (owner: boolean, held = purpose): void =>
      atomicWriteJson(root, path, { pid: process.pid, command, token, purpose: held, owner, pane: options.pane ?? null });
    const release = (): void => rmSync(path, { force: true });
    publish(false);
    let holder: ClaimRecord | undefined;
    try {
      for (const record of readClaims(root, scope)) {
        if (record.token === token || record.token === options.handover) continue;
        if (!isLive(record, inspect)) rmSync(claimPath(root, record.scope, record.token), { force: true });
        else if (holder?.owner !== true) holder = record;
      }
      if (holder === undefined) {
        publish(true);
        return { claim: { token, coordinate: () => publish(true, "coordinator"), release } };
      }
    } catch (error) { release(); throw error; }
    release();
    if (holder.owner || Date.now() >= deadline) return { holder };
    // Neither is the owner yet: step back for a moment that the other will not also choose.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 + Math.random() * 80);
  }
};

/** Why a command that needs the issue or workspace to itself cannot go on. */
export const describeHolder = ({ scope, purpose, pid }: ClaimRecord): string => {
  const issue = scope === "workspace" ? "This workspace" : `Issue ${scope}`;
  switch (purpose) {
    case "coordinator": return `${issue}'s coordinator is running (pid ${pid}). Run coord detach ${scope} first.`;
    case "start": return `${issue} is being started or resumed by another coord command (pid ${pid}). Wait for it, or run coord detach ${scope} once it has started.`;
    case "detach": return `${issue} is being detached by another coord command (pid ${pid}). Retry when it has finished.`;
    case "wipe": return `${issue} is being wiped by another coord command (pid ${pid}). Retry when it has finished.`;
    case "uninstall": return `${issue} is being uninstalled by another coord command (pid ${pid}).`;
  }
};

/** Hold the issue or workspace for a whole teardown, or refuse before it changes anything. */
export const claimForTeardown = (root: string, scope: ClaimScope, purpose: "wipe" | "uninstall"): Claim => {
  const result = claimCoordinator(root, scope, purpose);
  if ("claim" in result) return result.claim;
  throw new Error(`${describeHolder(result.holder)} Nothing has been changed.`);
};

/** Who holds this issue now, without claiming it or changing any record. */
export const currentClaim = (root: string, issue: number): ClaimRecord | null => {
  const live = readClaims(root, issue).filter((record) => record.scope === issue && isLive(record, processCommand));
  return live.find((record) => record.purpose === "coordinator" && record.owner) ?? live[0] ?? null;
};

/** Cheap enough to repeat before every key: this very claim still stands and its process still runs. */
export const claimStands = (root: string, { scope, token, pid }: Pick<ClaimRecord, "scope" | "token" | "pid">): boolean => {
  try { statSync(claimPath(root, scope, token)); } catch { return false; }
  return processExists(pid);
};

const LOG_LIMIT = 1024 * 1024;
const EXIT_LINE = /(?:^|\n)coord exit (\d+)\n?$/;

/** A run's output and, when the coordinator got to write one, its exit code. */
export const splitExit = (text: string): { text: string; code: number | null } => {
  const exit = EXIT_LINE.exec(text);
  return exit === null ? { text, code: null } : { text: text.slice(0, exit.index + (text[exit.index] === "\n" ? 1 : 0)), code: Number(exit[1]) };
};

export const clearCoordinatorLog = (paths: IssueRuntimePaths): string => {
  const file = coordinatorLogPath(paths);
  assertNoSymlink(paths.coordRoot, file);
  for (const old of [`${file}.1`, file]) rmSync(old, { force: true });
  return file;
};

export type CoordinatorLog = { write(text: string): void; end(code: number): void };

/** A new log for a new run: at most two files, the full one replacing the older. */
export const openCoordinatorLog = (paths: IssueRuntimePaths): CoordinatorLog => {
  const file = clearCoordinatorLog(paths);
  let fd = openSync(file, "wx", 0o600);
  let size = 0;
  let midLine = false;
  let ended = false;
  const write = (text: string): void => {
    if (text === "" || ended) return;
    const bytes = Buffer.from(text).subarray(-LOG_LIMIT);
    // A full disk or a wiped issue must not stop the coordinator.
    try {
      if (size > 0 && size + bytes.length > LOG_LIMIT) {
        closeSync(fd);
        renameSync(file, `${file}.1`);
        fd = openSync(file, "wx", 0o600);
        size = 0;
      }
      size += writeSync(fd, bytes);
      midLine = !text.endsWith("\n");
    } catch { /* The terminal still shows this output. */ }
  };
  return { write, end: (code) => { write(`${midLine ? "\n" : ""}coord exit ${code}\n`); ended = true; } };
};

/** Reads on from one open file, so a log that was wiped can still be finished. */
export const readCoordinatorLog = (paths: IssueRuntimePaths): { read(): string; close(): void } => {
  const file = coordinatorLogPath(paths);
  const decoder = new StringDecoder("utf8");
  const chunk = Buffer.alloc(65_536);
  const open = (path: string): number | null => { try { return openSync(path, "r"); } catch { return null; } };
  let fd = open(`${file}.1`) ?? open(file);
  const rest = (): string => {
    let text = "";
    for (let count: number; fd !== null && (count = readSync(fd, chunk, 0, chunk.length, null)) > 0;) text += decoder.write(chunk.subarray(0, count));
    return text;
  };
  const close = (): void => { if (fd !== null) closeSync(fd); fd = null; };
  return {
    read: () => {
      fd ??= open(file);
      let text = rest();
      if (fd !== null && statSync(file, { throwIfNoEntry: false })?.ino !== fstatSync(fd).ino) {
        const next = open(file);
        if (next === null) return text;
        // The writer renames a full log and never writes to it again.
        text += rest();
        close();
        fd = next;
        text += rest();
      }
      return text;
    },
    close
  };
};

/** The last `bytes` of a file, or nothing when it cannot be read. */
export const fileEnd = (path: string, bytes: number): string => {
  let fd: number;
  try { fd = openSync(path, "r"); } catch { return ""; }
  try {
    const buffer = Buffer.alloc(bytes);
    const { size } = fstatSync(fd);
    return buffer.toString("utf8", 0, readSync(fd, buffer, 0, bytes, Math.max(0, size - bytes)));
  } finally { closeSync(fd); }
};

/** The end of the last run for a page: few, short lines without credentials. */
export const lastCoordinatorOutput = (paths: IssueRuntimePaths): { lines: string[]; code: number | null } | null => {
  const file = coordinatorLogPath(paths);
  assertNoSymlink(paths.coordRoot, file);
  const recent = fileEnd(file, 32_768);
  const output = recent.length < 8_192 ? fileEnd(`${file}.1`, 32_768) + recent : recent;
  if (output === "") return null;
  const { text, code } = splitExit(output);
  const lines: string[] = [];
  let size = 0;
  for (const line of text.split("\n").reverse()) {
    const shown = redactDiagnostic(line, 1_024);
    if (shown === null) continue;
    size += Buffer.byteLength(shown) + 1;
    if (lines.length === 40 || size > 8_192) break;
    lines.unshift(shown);
  }
  return { lines, code };
};
