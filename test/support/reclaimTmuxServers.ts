import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { createConnection } from "node:net";
import { userInfo } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const TOKEN_ENV = "COORD_TEST_TMUX_TOKEN";
export const RECORD_FILE = "record.json";
export const DEFAULT_SOCKETS = ["main", "pty"] as const;

const DIR_PATTERN = /^coord-tmux-(\d+)-(\d+)-[^/]+$/;
const SOCKET_NAME_PATTERN = /^[A-Za-z0-9_-]+$/;
const RECORD_TEMP_PATTERN = /^record\.json\.tmp\.[a-f0-9]+$/;

export type ProcessIdentity = {
  pid: number;
  start: string;
};

export type FixtureRecord = {
  token: string;
  sockets: string[];
  observed: Record<string, ProcessIdentity>;
};

export type ProcessRow = {
  pid: number;
  ppid: number;
  stat: string;
  start: string;
  command: string;
};

export type SocketState =
  | { state: "closed" }
  | { state: "open" }
  | { state: "unresolved"; detail: string };

export const pidNamespace = (): string => {
  try {
    const link = readlinkSync("/proc/self/ns/pid");
    const match = /(\d+)/.exec(link);
    return match?.[1] ?? "0";
  } catch {
    return "0";
  }
};

export const canonicalTmpBase = (base = "/tmp"): string => realpathSync(base);

export const writeRecord = (dir: string, record: FixtureRecord): void => {
  const temp = join(dir, `${RECORD_FILE}.tmp.${randomBytes(6).toString("hex")}`);
  writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, join(dir, RECORD_FILE));
};

export const createFixtureDir = (
  options: { base?: string; ownerPid?: number; sockets?: readonly string[] } = {}
): { dir: string; record: FixtureRecord } => {
  const base = canonicalTmpBase(options.base ?? "/tmp");
  const ownerPid = options.ownerPid ?? process.pid;
  const sockets = [...(options.sockets ?? DEFAULT_SOCKETS)];
  for (const name of sockets) {
    if (!SOCKET_NAME_PATTERN.test(name)) {
      throw new Error(`Invalid tmux fixture socket name: ${name}`);
    }
  }
  const dir = mkdtempSync(join(base, `coord-tmux-${pidNamespace()}-${ownerPid}-`));
  chmodSync(dir, 0o700);
  const record: FixtureRecord = {
    token: randomBytes(16).toString("hex"),
    sockets,
    observed: {}
  };
  writeRecord(dir, record);
  return { dir, record };
};

const cleanTmuxEnv = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: "C" };
  delete env.TMUX;
  delete env.TMUX_PANE;
  return env;
};

const runTmuxBrief = async (
  args: readonly string[],
  timeoutMs = 1000
): Promise<{ exitCode: number; stdout: string; stderr: string; timedOut: boolean }> => {
  try {
    const { stdout, stderr } = await execFileAsync("tmux", ["-u", ...args], {
      env: cleanTmuxEnv(),
      encoding: "utf8",
      timeout: timeoutMs,
      killSignal: "SIGKILL"
    });
    return { exitCode: 0, stdout, stderr: stderr.trim(), timedOut: false };
  } catch (error) {
    const err = error as NodeJS.ErrnoException & {
      code?: number | string;
      killed?: boolean;
      signal?: string;
      stdout?: string;
      stderr?: string;
    };
    const timedOut = Boolean(err.killed) || err.signal === "SIGKILL" || err.code === "ETIMEDOUT";
    const exitCode = typeof err.code === "number" ? err.code : 1;
    return {
      exitCode,
      stdout: err.stdout ?? "",
      stderr: (err.stderr ?? err.message ?? "").trim(),
      timedOut
    };
  }
};

export const snapshotProcesses = async (): Promise<Map<number, ProcessRow>> => {
  let stdout: string;
  try {
    const result = await execFileAsync(
      "/bin/ps",
      ["-axww", "-o", "pid=,ppid=,stat=,lstart=,command="],
      {
        env: { LC_ALL: "C", TZ: "UTC" },
        encoding: "utf8",
        timeout: 2000,
        maxBuffer: 16 * 1024 * 1024
      }
    );
    stdout = result.stdout;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Unable to inspect running processes via /bin/ps: ${detail}`);
  }
  const rows = new Map<number, ProcessRow>();
  const linePattern =
    /^\s*(\d+)\s+(\d+)\s+(\S+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d+\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/;
  for (const line of stdout.split("\n")) {
    const match = linePattern.exec(line);
    if (!match) continue;
    const stat = match[3]!;
    if (stat.startsWith("Z")) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    if (!Number.isSafeInteger(pid) || pid <= 0) continue;
    rows.set(pid, {
      pid,
      ppid,
      stat,
      start: match[4]!.replace(/\s+/g, " "),
      command: match[5]!
    });
  }
  return rows;
};

export const classifySocket = (socketPath: string, timeoutMs = 1000): Promise<SocketState> =>
  new Promise((resolveState) => {
    let settled = false;
    const finish = (result: SocketState): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolveState(result);
    };
    const socket = createConnection({ path: socketPath });
    const timer = setTimeout(() => finish({ state: "unresolved", detail: "connect timed out" }), timeoutMs);
    timer.unref();
    socket.once("connect", () => finish({ state: "open" }));
    socket.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ECONNREFUSED") {
        finish({ state: "closed" });
      } else {
        finish({ state: "unresolved", detail: error.code ?? error.message });
      }
    });
  });

const queryServerIdentity = async (
  socketPath: string,
  timeoutMs = 1000
): Promise<{ pid: number; token: string | null } | { error: string; timedOut: boolean }> => {
  const pidResult = await runTmuxBrief(["-S", socketPath, "display-message", "-p", "#{pid}"], timeoutMs);
  if (pidResult.exitCode !== 0) {
    return {
      error: pidResult.timedOut ? "tmux query timed out" : (pidResult.stderr || `exit ${pidResult.exitCode}`),
      timedOut: pidResult.timedOut
    };
  }
  const pid = Number(pidResult.stdout.trim());
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return { error: `unexpected tmux pid output: ${JSON.stringify(pidResult.stdout.trim())}`, timedOut: false };
  }
  const tokenResult = await runTmuxBrief(["-S", socketPath, "show-environment", "-g", TOKEN_ENV], timeoutMs);
  if (tokenResult.timedOut) {
    return { error: "tmux token query timed out", timedOut: true };
  }
  let token: string | null = null;
  if (tokenResult.exitCode === 0) {
    const prefix = `${TOKEN_ENV}=`;
    const line = tokenResult.stdout.trim();
    if (line.startsWith(prefix)) token = line.slice(prefix.length);
  }
  return { pid, token };
};

export const observeServer = async (
  dir: string,
  name: string,
  expectedToken: string,
  record?: FixtureRecord
): Promise<ProcessIdentity | null> => {
  const socketPath = join(dir, name);
  const queried = await queryServerIdentity(socketPath, 1000);
  if ("error" in queried) return null;
  if (queried.token !== expectedToken) return null;
  const procs = await snapshotProcesses();
  const row = procs.get(queried.pid);
  if (!row) return null;
  const identity: ProcessIdentity = { pid: queried.pid, start: row.start };
  if (record) {
    record.observed[name] = identity;
    if (existsSync(dir)) writeRecord(dir, record);
  }
  return identity;
};

const isTmuxProcess = (command: string): boolean => /^(?:.*\/)?tmux(?::|\s|$)/.test(command);

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const commandNamesSocket = (command: string, socketPath: string): boolean =>
  isTmuxProcess(command) && new RegExp(`(?:^|[\\s=])${escapeRegExp(socketPath)}(?:$|[\\s,])`).test(command);

const parseRecord = (dir: string): { record: FixtureRecord } | { error: string } => {
  const recordPath = join(dir, RECORD_FILE);
  let st;
  try {
    st = lstatSync(recordPath);
  } catch (error) {
    return { error: `missing or unreadable ${recordPath}: ${(error as Error).message}` };
  }
  if (!st.isFile() || st.isSymbolicLink()) {
    return { error: `${recordPath} is not a regular file` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(recordPath, "utf8"));
  } catch (error) {
    return { error: `invalid JSON in ${recordPath}: ${(error as Error).message}` };
  }
  if (!parsed || typeof parsed !== "object") return { error: `invalid record in ${recordPath}` };
  const candidate = parsed as Partial<FixtureRecord>;
  if (typeof candidate.token !== "string" || candidate.token.length < 16) {
    return { error: `invalid token in ${recordPath}` };
  }
  if (
    !Array.isArray(candidate.sockets) ||
    candidate.sockets.length === 0 ||
    !candidate.sockets.every((name) => typeof name === "string" && SOCKET_NAME_PATTERN.test(name))
  ) {
    return { error: `invalid socket declarations in ${recordPath}` };
  }
  const observed: Record<string, ProcessIdentity> = {};
  if (candidate.observed !== undefined) {
    if (!candidate.observed || typeof candidate.observed !== "object" || Array.isArray(candidate.observed)) {
      return { error: `invalid observed map in ${recordPath}` };
    }
    for (const [key, value] of Object.entries(candidate.observed)) {
      if (!candidate.sockets.includes(key)) {
        return { error: `undeclared observed socket ${key} in ${recordPath}` };
      }
      if (
        !value ||
        typeof value !== "object" ||
        typeof value.pid !== "number" ||
        !Number.isSafeInteger(value.pid) ||
        value.pid <= 0 ||
        typeof value.start !== "string" ||
        value.start === ""
      ) {
        return { error: `invalid observed identity for ${key} in ${recordPath}` };
      }
      observed[key] = { pid: value.pid, start: value.start };
    }
  }
  return { record: { token: candidate.token, sockets: [...candidate.sockets], observed } };
};

const validateFixtureDir = (dir: string): { record: FixtureRecord; entries: string[] } | { error: string } => {
  const uid = userInfo().uid;
  let st;
  try {
    st = lstatSync(dir);
  } catch (error) {
    return { error: `cannot stat ${dir}: ${(error as Error).message}` };
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    return { error: `${dir} is not a real directory` };
  }
  if (st.uid !== uid) {
    return { error: `${dir} is owned by uid ${st.uid}, expected ${uid}` };
  }
  if ((st.mode & 0o777) !== 0o700) {
    return { error: `${dir} has mode ${(st.mode & 0o777).toString(8)}, expected 700` };
  }
  const parsed = parseRecord(dir);
  if ("error" in parsed) return parsed;
  const declared = new Set(parsed.record.sockets);
  const entries = readdirSync(dir);
  for (const entry of entries) {
    const entryPath = join(dir, entry);
    const entryStat = lstatSync(entryPath);
    if (entryStat.isSymbolicLink()) {
      return { error: `${dir} contains unexpected symlink ${entry}` };
    }
    if (entry === RECORD_FILE || RECORD_TEMP_PATTERN.test(entry)) {
      if (!entryStat.isFile()) return { error: `${entryPath} is not a regular file` };
      continue;
    }
    if (declared.has(entry)) {
      if (!entryStat.isSocket()) return { error: `${entryPath} is not a Unix socket` };
      continue;
    }
    return { error: `${dir} contains unexpected entry ${entry}` };
  }
  return { record: parsed.record, entries };
};

const collectSubtree = (
  procs: Map<number, ProcessRow>,
  rootPid: number,
  socketPath: string,
  tracked: Map<number, { identity: ProcessIdentity; socketPath: string }>
): void => {
  const childrenByParent = new Map<number, number[]>();
  for (const row of procs.values()) {
    const list = childrenByParent.get(row.ppid);
    if (list) list.push(row.pid);
    else childrenByParent.set(row.ppid, [row.pid]);
  }
  const queue = [rootPid];
  const visited = new Set<number>();
  while (queue.length > 0) {
    const pid = queue.shift()!;
    if (visited.has(pid)) continue;
    visited.add(pid);
    const row = procs.get(pid);
    if (!row) continue;
    tracked.set(pid, { identity: { pid, start: row.start }, socketPath });
    for (const child of childrenByParent.get(pid) ?? []) {
      if (!visited.has(child)) queue.push(child);
    }
  }
};

const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
};

const waitUntilGone = async (
  identities: readonly ProcessIdentity[],
  timeoutMs: number
): Promise<ProcessIdentity[]> => {
  if (identities.length === 0) return [];
  const deadline = Date.now() + timeoutMs;
  let remaining = [...identities];
  while (remaining.length > 0) {
    const liveCandidates = remaining.filter((item) => pidAlive(item.pid));
    if (liveCandidates.length === 0) return [];
    const procs = await snapshotProcesses();
    remaining = liveCandidates.filter((item) => procs.get(item.pid)?.start === item.start);
    if (remaining.length === 0) return [];
    const left = deadline - Date.now();
    if (left <= 0) return remaining;
    await delay(Math.min(50, left));
  }
  return remaining;
};

export type CloseServersOptions = {
  inMemoryObserved?: Readonly<Record<string, ProcessIdentity>>;
};

export const closeServers = async (dir: string, options: CloseServersOptions = {}): Promise<void> => {
  if (!existsSync(dir)) {
    const entries = Object.entries(options.inMemoryObserved ?? {});
    if (entries.length === 0) return;
    const procs = await snapshotProcesses();
    const survivors: string[] = [];
    for (const [name, identity] of entries) {
      if (procs.get(identity.pid)?.start === identity.start) {
        survivors.push(`PID ${identity.pid} at ${join(dir, name)} (directory missing)`);
      }
    }
    if (survivors.length > 0) {
      throw new Error(`Owned tmux server(s) still running after directory removal: ${survivors.join("; ")}`);
    }
    return;
  }

  const validated = validateFixtureDir(dir);
  if ("error" in validated) {
    throw new Error(`Refusing to clean tmux fixture directory: ${validated.error}`);
  }
  const { record } = validated;
  const mergedObserved: Record<string, ProcessIdentity> = {
    ...record.observed,
    ...(options.inMemoryObserved ?? {})
  };
  const tracked = new Map<number, { identity: ProcessIdentity; socketPath: string }>();
  for (const [name, identity] of Object.entries(mergedObserved)) {
    tracked.set(identity.pid, { identity, socketPath: join(dir, name) });
  }

  let unverifiedProblems: string[] = [];
  let commandErrors: string[] = [];

  for (let pass = 0; pass < 2; pass += 1) {
    unverifiedProblems = [];
    const procs = await snapshotProcesses();
    const provenServers = new Map<string, { socketPath: string; pid: number; socketState: SocketState }>();

    for (const name of record.sockets) {
      const socketPath = join(dir, name);
      const socketState = await classifySocket(socketPath, 1000);
      const recorded = mergedObserved[name];
      const recordedAlive =
        recorded !== undefined && procs.get(recorded.pid)?.start === recorded.start ? recorded : null;
      const psMatch = [...procs.values()].find((row) => commandNamesSocket(row.command, socketPath));

      if (socketState.state !== "closed") {
        const queried = await queryServerIdentity(socketPath, 1000);
        if (!("error" in queried)) {
          if (queried.token === record.token) {
            provenServers.set(name, { socketPath, pid: queried.pid, socketState });
            const row = procs.get(queried.pid);
            if (row) mergedObserved[name] = { pid: queried.pid, start: row.start };
          } else {
            unverifiedProblems.push(
              `unverified tmux server PID ${queried.pid} at ${socketPath} (token mismatch)`
            );
          }
        } else if (recordedAlive) {
          provenServers.set(name, { socketPath, pid: recordedAlive.pid, socketState });
        } else {
          const pidLabel = psMatch ? `PID ${psMatch.pid}` : "PID unknown";
          const detail = socketState.state === "unresolved" ? socketState.detail : queried.error;
          unverifiedProblems.push(`unverified tmux server ${pidLabel} at ${socketPath} (${detail})`);
        }
      } else if (recordedAlive) {
        provenServers.set(name, { socketPath, pid: recordedAlive.pid, socketState });
      } else if (psMatch) {
        unverifiedProblems.push(`unverified tmux process PID ${psMatch.pid} naming ${socketPath}`);
      }
    }

    for (const { pid, socketPath } of provenServers.values()) {
      collectSubtree(procs, pid, socketPath, tracked);
    }

    if (provenServers.size > 0) {
      const killTargets = [...provenServers.values()].filter((s) => s.socketState.state !== "closed");
      const killResults = await Promise.all(
        killTargets.map(async (server) => {
          const res = await runTmuxBrief(["-S", server.socketPath, "kill-server"], 1000);
          return { server, res };
        })
      );
      for (const { server, res } of killResults) {
        if (res.timedOut) {
          commandErrors.push(`kill-server timed out for PID ${server.pid} at ${server.socketPath}`);
        } else if (
          res.exitCode !== 0 &&
          !/no server running|No such file or directory|Connection refused/i.test(res.stderr)
        ) {
          commandErrors.push(
            `kill-server failed for PID ${server.pid} at ${server.socketPath}: ${res.stderr || `exit ${res.exitCode}`}`
          );
        }
      }

      const allIdentities = [...tracked.values()].map((item) => item.identity);
      const stillAlive = await waitUntilGone(allIdentities, 1000);
      if (stillAlive.length > 0) {
        const beforeKill = await snapshotProcesses();
        for (const item of stillAlive) {
          if (beforeKill.get(item.pid)?.start !== item.start) continue;
          try {
            process.kill(item.pid, "SIGKILL");
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
              commandErrors.push(`SIGKILL failed for PID ${item.pid}: ${(error as Error).message}`);
            }
          }
        }
        await waitUntilGone(stillAlive, 1000);
      }
    }

    const afterProcs = await snapshotProcesses();
    const survivors: string[] = [];

    for (const { identity, socketPath } of tracked.values()) {
      if (afterProcs.get(identity.pid)?.start === identity.start) {
        survivors.push(`PID ${identity.pid} at ${socketPath}`);
      }
    }
    for (const name of record.sockets) {
      const socketPath = join(dir, name);
      const state = await classifySocket(socketPath, 1000);
      const psSurvivor = [...afterProcs.values()].find((row) => commandNamesSocket(row.command, socketPath));
      if (psSurvivor && !tracked.has(psSurvivor.pid)) {
        survivors.push(`PID ${psSurvivor.pid} at ${socketPath}`);
      }
      if (state.state !== "closed") {
        const alreadyListed = survivors.some((line) => line.includes(socketPath));
        if (!alreadyListed) {
          const pidLabel = psSurvivor ? `PID ${psSurvivor.pid}` : "PID unknown";
          const detail = state.state === "unresolved" ? ` (${state.detail})` : " (socket still open)";
          survivors.push(`${pidLabel} at ${socketPath}${detail}`);
        }
      }
    }

    if (survivors.length === 0 && unverifiedProblems.length === 0) {
      const entries = readdirSync(dir);
      for (const entry of entries) {
        const entryPath = join(dir, entry);
        if (entry === RECORD_FILE || RECORD_TEMP_PATTERN.test(entry) || record.sockets.includes(entry)) {
          try {
            unlinkSync(entryPath);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          }
        }
      }
      try {
        rmdirSync(dir);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      return;
    }

    if (pass === 1) {
      const details = [...new Set([...unverifiedProblems, ...survivors])];
      const suffix = commandErrors.length > 0 ? ` [${commandErrors.join("; ")}]` : "";
      throw new Error(`Tmux fixture cleanup failed for ${dir}: ${details.join("; ")}${suffix}`);
    }
    commandErrors = [];
  }
};

export type ReclaimProblem = {
  dir: string;
  message: string;
};

export const reclaimServers = async (base = "/tmp"): Promise<ReclaimProblem[]> => {
  const realBase = canonicalTmpBase(base);
  const currentNs = pidNamespace();
  const uid = userInfo().uid;
  const problems: ReclaimProblem[] = [];

  let entries: string[];
  try {
    entries = readdirSync(realBase);
  } catch (error) {
    return [{ dir: realBase, message: `cannot read ${realBase}: ${(error as Error).message}` }];
  }

  for (const name of entries) {
    const match = DIR_PATTERN.exec(name);
    if (!match) continue;
    const [, ns, ownerPidText] = match;
    if (ns !== currentNs) continue;
    const ownerPid = Number(ownerPidText);
    if (!Number.isSafeInteger(ownerPid) || ownerPid <= 0) continue;
    if (pidAlive(ownerPid)) continue;

    const dir = join(realBase, name);
    let st;
    try {
      st = lstatSync(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      problems.push({ dir, message: (error as Error).message });
      continue;
    }
    if (st.isSymbolicLink() || !st.isDirectory() || st.uid !== uid) continue;

    const recordPath = join(dir, RECORD_FILE);
    if (!existsSync(recordPath)) {
      try {
        if ((st.mode & 0o777) === 0o700 && readdirSync(dir).length === 0) {
          rmdirSync(dir);
        } else {
          problems.push({ dir, message: `fixture directory has no ${RECORD_FILE} and is not an empty 0700 directory` });
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          problems.push({ dir, message: (error as Error).message });
        }
      }
      continue;
    }

    try {
      await closeServers(dir);
    } catch (error) {
      problems.push({ dir, message: error instanceof Error ? error.message : String(error) });
    }
  }

  return problems;
};

export default async function globalSetup(): Promise<() => Promise<void>> {
  const initialProblems = await reclaimServers();
  const initialKeys = new Set(initialProblems.map((p) => p.dir));
  for (const problem of initialProblems) {
    console.warn(`[tmux-reclaim] startup warning for ${problem.dir}: ${problem.message}`);
  }
  return async () => {
    const finalProblems = await reclaimServers();
    const newProblems = finalProblems.filter((p) => !initialKeys.has(p.dir));
    if (newProblems.length > 0) {
      throw new Error(
        `Leftover test tmux servers could not be reclaimed:\n${newProblems.map((p) => `- ${p.dir}: ${p.message}`).join("\n")}`
      );
    }
  };
}

const isDirectExecution = (): boolean => {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(resolve(entry)) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};

if (isDirectExecution()) {
  const baseArg = process.argv[2];
  const problems = await reclaimServers(baseArg ?? "/tmp");
  if (problems.length > 0) {
    for (const problem of problems) {
      console.error(`${problem.dir}: ${problem.message}`);
    }
    process.exitCode = 1;
  }
}
