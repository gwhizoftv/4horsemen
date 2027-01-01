import { execFile, execFileSync, spawnSync } from "node:child_process";
import { lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmdirSync, unlinkSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

export const namespace = process.platform === "linux" ? readlinkSync("/proc/self/ns/pid").match(/\d+/)![0] : "0";
export const names = ["main", "pty"] as const;
export type Name = typeof names[number];
type Identity = { pid: number; start: string };
export type RecordFile = { token: string; servers: Partial<Record<Name, Identity>> };

function processes() {
  const rows = execFileSync("ps", ["-Aww", "-o", "pid=,ppid=,stat=,lstart=,command="],
    { encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, maxBuffer: 32 << 20 });
  const result = new Map<number, Identity & { parent: number; command: string }>();
  for (const row of rows.trimEnd().split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.{24})\s+(.*)$/.exec(row);
    if (!m) throw new Error("Cannot parse process snapshot");
    if (!m[3].startsWith("Z")) result.set(+m[1], { pid: +m[1], parent: +m[2], start: m[4], command: m[5] });
  }
  return result;
}

function connection(path: string) {
  return new Promise<string>(resolve => {
    const socket = createConnection(path);
    function finish(state: string) { socket.destroy(); resolve(state); }
    socket.once("connect", () => finish("open"));
    socket.setTimeout(1000, () => finish("unresolved"));
    socket.once("error", error => finish(["ENOENT", "ECONNREFUSED"].includes((error as NodeJS.ErrnoException).code!) ? "closed" : "unresolved"));
  });
}

export function identify(path: string, token: string) {
  const query = spawnSync("tmux", ["-S", path, "display-message", "-p", "#{pid}", ";", "show-environment", "-g", "COORD_TEST_TMUX_TOKEN"],
    { encoding: "utf8", timeout: 1000, killSignal: "SIGKILL" });
  const [pid, value] = query.stdout?.trim().split("\n") ?? [];
  if (!Number(pid)) return;
  if (value !== "COORD_TEST_TMUX_TOKEN=" + token) throw new Error("Token mismatch for PID " + pid + " at " + path);
  const proc = processes().get(+pid);
  if (proc) return { pid: proc.pid, start: proc.start };
}

function validate(dir: string) {
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid!() || (stat.mode & 0o777) !== 0o700) throw Error("Unsafe directory " + dir);
  for (const entry of readdirSync(dir)) {
    const file = lstatSync(join(dir, entry));
    if (file.uid !== stat.uid || !(names.some(n => n === entry) ? file.isSocket()
      : ["record.json", "record.tmp"].includes(entry) && file.isFile())) throw Error("Unexpected entry " + join(dir, entry));
  }
}

export async function closeServers(dir: string, memory?: RecordFile) {
  const tracked = new Map<number, Identity & { path: string }>();
  const errors = new Set<string>();
  const alive = (table = processes()) => {
    return [...tracked.values()].filter(p => table.get(p.pid)?.start === p.start);
  };
  for (let pass = 0; pass <= 2; pass++) {
    errors.clear();
    if (!lstatSync(dir, { throwIfNoEntry: false })) {
      const table = processes();
      for (const name of names) {
        const saved = memory?.servers[name];
        if (saved && table.get(saved.pid)?.start === saved.start) errors.add("PID " + saved.pid + " at " + join(dir, name));
      }
      for (const p of alive(table)) errors.add("PID " + p.pid + " at " + p.path);
      if (errors.size) throw Error([...errors].join("\n"));
      return;
    }
    validate(dir);
    const record: RecordFile = memory ?? JSON.parse(readFileSync(join(dir, "record.json"), "utf8"));
    if (!/^[a-f0-9-]{36}$/.test(record.token) || !record.servers ||
        Object.entries(record.servers).some(([name, entry]) => !names.some(n => n === name) ||
          !Number.isSafeInteger(entry.pid) || entry.pid <= 1 || typeof entry.start !== "string" || entry.start.length !== 24)) {
      throw Error("Invalid record " + dir);
    }
    const targets: string[] = [];
    const states = await Promise.all(names.map(name => connection(join(dir, name))));
    const table = processes();
    for (const [index, name] of names.entries()) {
      const path = join(dir, name);
      const state = states[index];
      const saved = record.servers[name];
      let current;
      try { if (state === "open") current = identify(path, record.token); }
      catch (error) { errors.add(String(error)); continue; }
      const matches = [...table.values()].filter(p => /^(?:\S*\/)?tmux\b/.test(p.command) && p.command.includes(" -S " + path + " "));
      for (const p of matches) errors.add("PID " + p.pid + " at " + path);
      const candidate = saved && table.get(saved.pid);
      const known = candidate && candidate.start === saved?.start ? saved : undefined;
      if (known && !/^(?:\S*\/)?tmux\b/.test(candidate!.command)) {
        errors.add("Unverified PID " + known.pid + " at " + path);
        continue;
      }
      if (state !== "closed") errors.add(state + " socket " + path);
      if (current) record.servers[name] = current;
      for (const server of [current, known]) {
        if (!server) continue;
        const queue = [server];
        for (const proc of queue) {
          tracked.set(proc.pid, { ...proc, path });
          for (const child of table.values()) if (child.parent === proc.pid) queue.push(child);
        }
      }
      // With a hung server only its recorded process is proven, not a replacement socket.
      if (current) targets.push(path);
    }
    const remaining = targets.length ? alive() : alive(table);
    if (!remaining.length && !errors.size) {
      validate(dir);
      for (const file of [...names, "record.tmp", "record.json"]) {
        try { unlinkSync(join(dir, file)); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      }
      rmdirSync(dir);
      return;
    }
    // A server resuming from SIGSTOP may reset a queued connection as it exits.
    // Re-probe once before treating an ambiguous socket as a survivor.
    if (!remaining.length && !targets.length && pass === 0 && states.some(state => state !== "closed")) continue;
    if (pass === 2 || (!remaining.length && !targets.length)) {
      for (const p of remaining) errors.add("PID " + p.pid + " at " + p.path);
      throw Error([...errors].join("\n"));
    }
    await Promise.all(targets.map(path => new Promise<void>(resolve => {
      execFile("tmux", ["-S", path, "kill-server"], { timeout: 1000, killSignal: "SIGKILL" }, () => resolve());
    })));
    for (const force of [false, true]) {
      if (force) for (const p of alive()) {
        try { process.kill(p.pid, "SIGKILL"); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") errors.add(String(error)); }
      }
      const deadline = Date.now() + 1000;
      while (alive().length && Date.now() < deadline) await wait(30);
    }
  }
}

export async function reclaimServers(base = "/tmp") {
  const problems: string[] = [];
  const root = realpathSync(base);
  for (const entry of readdirSync(root)) {
    const match = /^coord-tmux-(\d+)-(\d+)-[a-zA-Z0-9]{6}$/.exec(entry);
    if (!match || match[1] !== namespace) continue;
    try { process.kill(+match[2], 0); continue; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") continue; }
    const dir = join(root, entry);
    try {
      validate(dir);
      if (!readdirSync(dir).length) rmdirSync(dir);
      else await closeServers(dir);
    } catch (error) {
      if (lstatSync(dir, { throwIfNoEntry: false })) problems.push(dir + ": " + error);
    }
  }
  return problems;
}

export default async function setup() {
  const previous = await reclaimServers();
  for (const problem of previous) console.warn(problem);
  return async () => {
    const problems = (await reclaimServers()).filter(p => !previous.includes(p));
    if (problems.length) throw Error(problems.join("\n"));
  };
}

if (import.meta.main) {
  for (const problem of await reclaimServers()) {
    console.error(problem);
    process.exitCode = 1;
  }
}
