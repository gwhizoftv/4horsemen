import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  appendFileSync, closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, readdirSync,
  renameSync, rmSync, rmdirSync, statSync, writeFileSync
} from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { setTimeout as wait } from "node:timers/promises";
import { assertNoSymlink, containedPath, coordinatorDirectory, coordinatorLog, type IssueRuntimePaths } from "./paths.js";
import { atomicWriteJson } from "./state.js";
import { redactDiagnostic } from "./resourceEvidence.js";

type Purpose = "start" | "coordinator" | "wipe" | "detach" | "uninstall";
export type RunnerRecord = {
  issue: number | null; purpose: Purpose; owner: boolean; token: string; pid: number; command: string; pane: string | null;
};
const command = (pid: number) => spawnSync("ps", ["-ww", "-o", "command=", "-p", String(pid)],
  { encoding: "utf8", timeout: 2000 }).stdout?.trim() || null;

export function liveRunner(record: RunnerRecord) {
  try { process.kill(record.pid, 0); }
  catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
  const current = command(record.pid);
  return current === null || record.command === current;
}

const records = (root: string, issue: number | null) => {
  const dir = coordinatorDirectory(root);
  assertNoSymlink(root, dir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap(name => {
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

export class Occupied extends Error {
  constructor(readonly record: RunnerRecord) {
    super(`Coordinator ${record.purpose} (pid ${record.pid}) in progress. ${record.purpose === "coordinator"
      ? `Stop it with coord detach ${record.issue} and retry.` : "Wait for it to finish and retry."}`);
  }
}

// Publish before scanning. Every pair of overlapping contenders sees at least
// one intent. Only discard dead, uniquely named records, never a successor.
export function claimRunner(root: string, issue: number | null, purpose: Purpose, handover?: string, beforePublish?: () => void) {
  const dir = coordinatorDirectory(root);
  assertNoSymlink(root, dir);
  const pid = process.pid;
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
      if (purpose === "uninstall") {
        try { rmdirSync(dir); } catch { /* removed with runtime, or still in use */ }
      }
    };
    atomicWriteJson(root, file, row);
    try {
      let pending = false, parent = false;
      for (const other of records(root, issue)) {
        if (other.row.token === token) continue;
        if (!liveRunner(other.row)) { rmSync(other.file, { force: true }); continue; }
        if (handover && other.row.token === handover && other.row.purpose === "start" && other.row.owner && other.row.issue === issue) {
          parent = true;
          continue;
        }
        if (other.row.owner) throw new Occupied(other.row);
        pending = true;
      }
      if (handover && !parent) throw new Error("Coordinator handover has expired.");
      if (!pending) {
        beforePublish?.();
        atomicWriteJson(root, file, { ...row, owner: true });
        row.owner = true;
        return { row, release };
      }
    } finally {
      if (!row.owner) release();
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15 + Math.random() * 60);
  } while (Date.now() < until);
  throw new Error("Another operation is claiming this workspace. Retry shortly.");
}

// Do not let a short run finish and remove its session before the launcher
// has observed the new owner. A lost launcher cannot strand the coordinator.
export async function awaitHandover(root: string, issue: number, token: string) {
  const until = Date.now() + 5000;
  while (Date.now() < until) {
    const parent = records(root, issue).find(other => other.row.token === token);
    if (!parent || !liveRunner(parent.row)) return;
    await wait(50);
  }
}

export async function waitForStop(record: RunnerRecord, ms: number) {
  const until = Date.now() + ms;
  while (liveRunner(record)) {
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

export function openRunnerLog(paths: IssueRuntimePaths) {
  const file = logPath(paths);
  rmSync(file + ".1", { force: true });
  rmSync(file, { force: true });
  writeFileSync(file, "", { flag: "wx", mode: 0o600 });
  let size = 0, finished = false;
  const write = (text: string) => {
    if (finished) return;
    const data = Buffer.from(text).subarray(-limit);
    if (size + data.length > limit) {
      renameSync(file, file + ".1");
      size = 0;
    }
    appendFileSync(file, data, { mode: 0o600 });
    size += data.length;
  };
  return { write, finish: (code: number) => { write(`\n[coord exit ${code}]\n`); finished = true; } };
}

export const stoppedConsole = (paths: IssueRuntimePaths) => {
  const file = logPath(paths);
  const tail = [file + ".1", file].map(path => existsSync(path) ? readFileSync(path).subarray(-8192).toString() : "").join("");
  const code = exitLine.exec(tail)?.[1];
  const output = tail.replace(exitLine, "").trimEnd().split("\n").slice(-40).map(line => redactDiagnostic(line)).filter(Boolean).join("\n");
  return { stopped: existsSync(file), exitCode: code === undefined ? null : Number(code),
    output: Buffer.from(output).subarray(-8192).toString() };
};

/** Hold the reader open across teardown, even if a wipe follows immediately. */
export async function followRunner(paths: IssueRuntimePaths, record: RunnerRecord, output: (text: string) => void,
  attach: (() => Promise<void>) | undefined, paneExit: () => Promise<{ code: number; output: string }>) {
  const file = logPath(paths);
  const previous = file + ".1";
  const decoder = new StringDecoder("utf8");
  const chunk = Buffer.alloc(65536);
  let fd: number;
  // The exit line alone can have rotated the final result into the previous file.
  try { fd = openSync(previous, "r"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    fd = openSync(file, "r");
  }
  let tail = "", position = 0;
  const readRemaining = () => {
    let text = "";
    for (;;) {
      const length = readSync(fd, chunk, 0, chunk.length, position);
      if (!length) break;
      position += length;
      text += decoder.write(chunk.subarray(0, length));
    }
    if (!text) return;
    // Keep both retained files for the terminal and strip a trailer split across chunks.
    tail = (tail + text).slice(-2 * limit);
    if (!attach) output(text.replace(exitLine, ""));
  };
  const drain = () => {
    for (;;) {
      readRemaining();
      const current = statSync(file, { throwIfNoEntry: false });
      const held = fstatSync(fd).ino;
      if (!current || current.ino === held || exitLine.test(tail)) return;
      // A rotation renames our open file. A restart unlinks it. Only jump over
      // multiple rotations while this runner still owns the log.
      const prior = statSync(previous, { throwIfNoEntry: false });
      const next = prior?.ino === held ? file : previous;
      if (!prior || (next === previous && currentRunner(paths.coordRoot, paths.issue)?.token !== record.token)) return;
      let opened;
      try { opened = openSync(next, "r"); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
      }
      // Pin the successor before checking the rename, then drain the old file to EOF.
      if (fstatSync(opened).ino !== (next === file ? current : prior).ino) { closeSync(opened); continue; }
      try { readRemaining(); }
      finally {
        closeSync(fd);
        fd = opened;
        position = 0;
      }
    }
  };
  const forward = (signal: NodeJS.Signals) => {
    if (!liveRunner(record)) return;
    try { process.kill(record.pid, signal); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
  };
  try {
    const printTail = (fallback = "") =>
      output((tail.replace(exitLine, "").trimEnd().split("\n").slice(-100).join("\n") || fallback) + "\n");
    drain();
    if (attach) {
      await attach();
      drain();
      if (!exitLine.test(tail) && liveRunner(record)) {
        if (tail) printTail();
        output(`Coordinator still running. Rejoin with coord ${record.issue}.\n`);
        return 0;
      }
    } else {
      process.on("SIGTERM", forward);
      process.on("SIGINT", forward);
    }
    while (liveRunner(record)) { drain(); await wait(150); }
    drain();
    const code = exitLine.exec(tail)?.[1];
    const fallback = code === undefined ? await paneExit() : undefined;
    if (attach) printTail(fallback?.output);
    return code === undefined ? fallback?.code ?? 1 : Number(code);
  } finally {
    process.off("SIGTERM", forward);
    process.off("SIGINT", forward);
    closeSync(fd);
  }
}
