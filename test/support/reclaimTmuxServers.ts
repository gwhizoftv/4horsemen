import { execFile, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

/**
 * Ownership and cleanup of the tmux servers that tests start. This file imports
 * only node: modules, so Vitest's globalSetup and plain `node` can both load it.
 */
export const TOKEN = "COORD_TEST_TMUX_TOKEN";
export const serverNames = ["main", "pty"] as const;
export type ServerName = typeof serverNames[number];
type Identity = { pid: number; started: string };
/** `run` is the Vitest process that started the worker. Identities are added only after the server returned the token. */
export type FixtureRecord = { token: string; run: number; servers: Array<Identity & { name: ServerName }> };

const RECORD = "record.json";
const partialRecord = /^record\.json\.[\w-]+\.tmp$/;
/** tmux holds <socket>.lock while starting. */
const isFixtureFile = (entry: string): boolean =>
  entry === RECORD || partialRecord.test(entry) || serverNames.some((name) => entry === `${name}.lock`);

/** A sandbox can share /tmp but have its own PIDs, where a live owner would look dead. */
const pidNamespace = (): string => {
  try { return /\d+/.exec(readlinkSync("/proc/self/ns/pid"))![0]; }
  catch { return "0"; }
};

export const saveRecord = (dir: string, record: FixtureRecord): void => {
  const partial = join(dir, `${RECORD}.${randomUUID()}.tmp`);
  writeFileSync(partial, JSON.stringify(record), { mode: 0o600 });
  renameSync(partial, join(dir, RECORD));
};

/** The directory name holds the owner, and the record exists before any server can start. */
export const createDirectory = (owner: number, base: string): { dir: string; record: FixtureRecord } => {
  const dir = mkdtempSync(join(realpathSync(base), `coord-tmux-${pidNamespace()}-${owner}-`));
  const record: FixtureRecord = { token: randomUUID(), run: process.ppid, servers: [] };
  saveRecord(dir, record);
  return { dir, record };
};

type Row = Identity & { parent: number; command: string };
const processes = (): Row[] => {
  const result = spawnSync("ps", ["-axww", "-o", "pid=", "-o", "ppid=", "-o", "stat=", "-o", "lstart=", "-o", "command="],
    { encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, timeout: 5000, maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error("Cannot list processes, so tmux server exit is unproven");
  return result.stdout.split("\n").flatMap((line) => {
    const row = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(.*)$/.exec(line);
    return row === null || row[3]!.startsWith("Z") ? [] :
      [{ pid: Number(row[1]), parent: Number(row[2]), started: row[4]!, command: row[5]! }];
  });
};
const same = (a: Identity) => (b: Identity): boolean => a.pid === b.pid && a.started === b.started;

const query = (socket: string, ...args: string[]): Promise<string> => new Promise((resolve) => {
  execFile("tmux", ["-u", "-S", socket, ...args], { timeout: 1000, killSignal: "SIGKILL", encoding: "utf8" },
    (_error, stdout) => resolve(stdout));
});
/** A server without the token still prints its PID. A hung one prints nothing. */
const ask = async (socket: string): Promise<{ pid: number; token: string | undefined } | undefined> => {
  const [pid, token] = (await query(socket, "display-message", "-p", "#{pid}", ";", "show-environment", "-g", TOKEN)).split("\n");
  return Number(pid) > 0 ? { pid: Number(pid), token: token?.slice(TOKEN.length + 1) } : undefined;
};

/** A hung server still accepts a connection, so only a refusal or a missing socket means closed. */
const connection = (socket: string): Promise<"closed" | "open" | "unresolved"> => new Promise((resolve) => {
  const client = connect(socket);
  const done = (state: "closed" | "open" | "unresolved") => { client.destroy(); resolve(state); };
  client.setTimeout(1000, () => done("unresolved"));
  client.once("connect", () => done("open"));
  client.once("error", (error: NodeJS.ErrnoException) =>
    done(error.code === "ENOENT" || error.code === "ECONNREFUSED" ? "closed" : "unresolved"));
});

/** Record the server now on this socket, if it returns the token. */
export const observeServer = async (dir: string, record: FixtureRecord, name: ServerName): Promise<number | undefined> => {
  const answer = await ask(join(dir, name));
  if (answer === undefined || answer.token !== record.token) return undefined;
  if (!record.servers.some((server) => server.name === name && server.pid === answer.pid)) {
    const row = processes().find((item) => item.pid === answer.pid);
    if (row === undefined) return undefined;
    record.servers.push({ name, pid: row.pid, started: row.started });
    saveRecord(dir, record);
  }
  return answer.pid;
};

/** Why this directory must not be touched, or undefined. */
const refusal = (dir: string): string | undefined => {
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (stat === undefined) return undefined;
  if (!stat.isDirectory() || stat.uid !== process.getuid!() || (stat.mode & 0o777) !== 0o700) return `${dir} is not a private directory`;
  const unexpected = readdirSync(dir).find((entry) => {
    const item = lstatSync(join(dir, entry), { throwIfNoEntry: false });
    return item !== undefined && !(isFixtureFile(entry) ? item.isFile() : (serverNames as readonly string[]).includes(entry) && item.isSocket());
  });
  return unexpected === undefined ? undefined : `${dir} holds an unexpected entry: ${unexpected}`;
};

const remove = (dir: string): void => {
  try {
    for (const entry of readdirSync(dir)) {
      if (isFixtureFile(entry) || (serverNames as readonly string[]).includes(entry)) rmSync(join(dir, entry), { force: true });
    }
    rmdirSync(dir);
  }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
};

/**
 * Stop every server proven to belong to this fixture, and remove the directory
 * once all of them have exited. Returns what is left, and never stops a server
 * on the evidence of its command line alone. A recorded identity proves only
 * that process: another server may have replaced it on the same socket.
 */
export const closeServers = async (dir: string, record: FixtureRecord): Promise<string[]> => {
  const tracked: Array<Row & { socket: string }> = [];
  for (let pass = 0; ; pass += 1) {
    const refused = refusal(dir);
    if (refused !== undefined) return [refused];
    const left = new Set<string>();
    const proven: Array<{ pid: number; socket: string; answered: boolean }> = [];
    const states = await Promise.all(serverNames.map(async (name) => {
      const socket = join(dir, name);
      const state = await connection(socket);
      return { name, socket, state, answer: state === "closed" ? undefined : await ask(socket) };
    }));
    const rows = processes();
    for (const { name, socket, state, answer } of states) {
      const recorded = record.servers.filter((server) => server.name === name && rows.some(same(server)));
      const named = rows.filter((row) => /^(\S*\/)?tmux\s/.test(row.command) && `${row.command} `.includes(` ${socket} `));
      const mismatch = answer !== undefined && answer.token !== record.token;
      if (answer !== undefined && !mismatch) proven.push({ pid: answer.pid, socket, answered: true });
      for (const { pid } of recorded) {
        if (pid !== answer?.pid) proven.push({ pid, socket, answered: false });
      }
      const owned = proven.filter((server) => server.socket === socket);
      for (const { pid } of owned) left.add(`tmux server PID ${pid} at ${socket}`);
      // A process just forked by an owned server still shows that server's command line.
      const others = named.filter((row) => !owned.some(({ pid }) => pid === row.pid || pid === row.parent));
      if (mismatch) left.add(`tmux server PID ${answer.pid} at ${socket} (not started by this fixture)`);
      else if (others.length > 0 || (state !== "closed" && owned.length === 0)) {
        left.add(`tmux PID ${others.map((row) => row.pid).join(", ") || "unknown"} at ${socket} (ownership unproven)`);
      }
    }
    // Recorded before shutdown, so a child that outlives its shell is still known.
    const tree = rows.filter((row) => proven.some((server) => server.pid === row.pid))
      .map((row) => ({ ...row, socket: proven.find((server) => server.pid === row.pid)!.socket }));
    for (const item of tree) {
      tree.push(...rows.filter((row) => row.parent === item.pid && !tree.some(same(row))).map((row) => ({ ...row, socket: item.socket })));
    }
    tracked.push(...tree.filter((row) => !tracked.some(same(row))));
    const alive = () => { const now = processes(); return tracked.filter((item) => now.some(same(item))); };
    for (const item of alive()) {
      if (!proven.some((server) => server.pid === item.pid)) left.add(`PID ${item.pid} from ${item.socket}: ${item.command.slice(0, 120)}`);
    }
    if (left.size === 0) { remove(dir); return []; }
    if (pass === 2) return [...left];
    const exited = async (ms: number): Promise<boolean> => {
      const end = performance.now() + ms;
      while (alive().length > 0) {
        if (performance.now() > end) return false;
        await wait(25);
      }
      return true;
    };
    if (tracked.length === 0) { await wait(100); continue; } // Nothing here may be stopped; it may still be leaving.
    // Only a server that returned the token is asked to stop, and it checks its own PID in case it was just replaced.
    const [stopped] = await Promise.all([exited(1000), ...proven.filter((server) => server.answered)
      .map((server) => query(server.socket, "if-shell", "-F", `#{==:#{pid},${server.pid}}`, "kill-server"))]);
    if (stopped) continue;
    for (const { pid } of alive()) {
      try { process.kill(pid, "SIGKILL"); }
      catch { /* It exited first. The next pass checks. */ }
    }
    await exited(1000);
  }
};

const readRecord = (dir: string): FixtureRecord | undefined => {
  let text: string;
  try { text = readFileSync(join(dir, RECORD), "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const record = JSON.parse(text) as FixtureRecord;
  const valid = typeof record?.token === "string" && record.token !== "" && Number.isInteger(record.run) && Array.isArray(record.servers) &&
    record.servers.every((server) => serverNames.includes(server?.name) && Number.isInteger(server.pid) && typeof server.started === "string");
  if (!valid) throw new Error("invalid record");
  return record;
};

const ownerGone = (pid: number): boolean => {
  try { process.kill(pid, 0); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
};

/** Clean up after workers that died. Returns what could not be reclaimed, by directory. */
export const reclaimServers = async (base = "/tmp"): Promise<Map<string, string>> => {
  const problems = new Map<string, string>();
  const root = realpathSync(base);
  for (const entry of readdirSync(root)) {
    const match = /^coord-tmux-(\d+)-(\d+)-\w{6}$/.exec(entry);
    if (match === null || match[1] !== pidNamespace() || !ownerGone(Number(match[2]))) continue;
    const dir = join(root, entry);
    if (lstatSync(dir, { throwIfNoEntry: false })?.uid !== process.getuid!()) continue;
    try {
      const refused = refusal(dir);
      const record = refused === undefined ? readRecord(dir) : undefined;
      if (record !== undefined) {
        const left = await closeServers(dir, record);
        if (left.length > 0) problems.set(dir, left.join("\n"));
      } else if (refused !== undefined) problems.set(dir, refused);
      // No server starts before the record exists, so nothing else can be here.
      else if (readdirSync(dir).every((name) => partialRecord.test(name))) remove(dir);
      else problems.set(dir, `${dir} has no record`);
    } catch (error) {
      if (lstatSync(dir, { throwIfNoEntry: false }) !== undefined) problems.set(dir, `${dir}: ${String(error)}`);
    }
  }
  return problems;
};

const report = (problems: ReadonlyMap<string, string>): string => `Test tmux servers were not reclaimed:\n${[...problems.values()].join("\n")}`;

const startedByThisRun = (dir: string): boolean => {
  try { return readRecord(dir)?.run === process.pid; }
  catch { return false; }
};

/** A concurrent run, perhaps of another branch, must not fail this one. */
export const finishRun = async (base = "/tmp"): Promise<void> => {
  const problems = new Map([...await reclaimServers(base)].filter(([dir]) => startedByThisRun(dir)));
  if (problems.size > 0) throw new Error(report(problems));
};

/** Vitest globalSetup: reclaim what earlier runs left, then what this run's killed workers left. */
export default async (): Promise<() => Promise<void>> => {
  const earlier = await reclaimServers();
  if (earlier.size > 0) console.warn(report(earlier));
  return () => finishRun();
};

if (import.meta.main) {
  const problems = await reclaimServers();
  if (problems.size > 0) {
    console.error(report(problems));
    process.exitCode = 1;
  }
}
