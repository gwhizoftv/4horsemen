import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync, closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync,
  renameSync, unlinkSync, writeFileSync
} from "node:fs";
import { createRequire } from "node:module";
import { createConnection } from "node:net";
import { basename, dirname, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { coordCliEntry } from "./githubAuth.js";
import { sha256, sha256OfFile } from "./hash.js";
import { resolvesExecutable } from "./hookPolicy.js";
import { assertNoSymlink, containedPath, issueRuntimePaths } from "./paths.js";
import { acquireExclusiveLock, readCursorsState, readStartState, type AgentConfig, type ViewerSettings } from "./state.js";
import type { BrowserBatch, PrimaryIdentity, RemoteLinkBatch, SessionKey } from "./tmux.js";

const require = createRequire(import.meta.url);
const opener = process.platform === "darwin" ? "open" : "xdg-open";
export const secret = () => randomBytes(32).toString("hex");
const recordSchema = z.object({
  version: z.literal(1), pid: z.number().int().positive(), port: z.number().int().min(1).max(65535),
  token: z.string().regex(/^[a-f0-9]{64}$/), instance: z.string().regex(/^[a-f0-9]{64}$/)
}).strict();
export type DaemonRecord = z.infer<typeof recordSchema>;
export type Registration = {
  key: SessionKey; primary: PrimaryIdentity | null; namespace: string | null; group: string;
  agents: readonly AgentConfig[]; settings: ViewerSettings; start?: string;
};
export const startIdentity = (root: string, key: SessionKey) => {
  if (key === "manual") return undefined;
  const { issue, issueSessionId, createdAt } = readStartState(issueRuntimePaths(root, key));
  if (issue !== key) throw new Error("Issue changed");
  return issueSessionId + "/" + createdAt;
};

export const assets = (): Record<string, string> => {
  const dir = resolve(dirname(coordCliEntry()), "../templates/xterm");
  const xterm = require.resolve("@xterm/xterm");
  return {
    "": resolve(dir, "index.html"), "client.js": resolve(dir, "client.js"), "client.css": resolve(dir, "client.css"),
    "themes.json": resolve(dir, "themes.json"), "xterm.js": xterm,
    "xterm.css": resolve(dirname(xterm), "../css/xterm.css"), "fit.js": require.resolve("@xterm/addon-fit")
  };
};

// Capture the running build once at daemon startup. Package versions alone
// miss local rebuilds and fixes installed between releases.
export const daemonBuild = () => {
  const dist = dirname(coordCliEntry());
  const modules = readdirSync(dist).filter(name => name.endsWith(".js")).sort().map(name => resolve(dist, name));
  const files = [resolve(dist, "../package.json"), ...modules, ...Object.values(assets())];
  return sha256(files.map(sha256OfFile).join(""));
};

// node-pty 1.1.0 macOS tarballs can ship a non-executable spawn-helper.
// Replace the local directory entry so pnpm store hardlinks are untouched.
export const repairHelper = (root: string, binding: string) => {
  if (JSON.parse(readFileSync(containedPath(root, "package.json"), "utf8")).version !== "1.1.0")
    throw new Error("Unexpected node-pty version");
  const path = containedPath(root, dirname(binding), "spawn-helper");
  assertNoSymlink(root, path);
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.uid !== process.getuid?.()) throw new Error("Unsafe PTY helper");
  if (stat.mode & 0o100) return;
  const temp = path + "." + secret();
  copyFileSync(path, temp, constants.COPYFILE_EXCL);
  try {
    chmodSync(temp, (stat.mode & 0o777) | 0o100);
    renameSync(temp, path);
  } catch (error) {
    unlinkSync(temp);
    throw error;
  }
};

export type Pty = {
  pid: number; write(data: Buffer): void; resize(cols: number, rows: number): void; kill(signal?: string): void;
  onData(fn: (data: Buffer) => void): void; onExit(fn: (e: {exitCode: number; signal?: number}) => void): void;
};
export type SpawnPty = (file: string, args: string[], options: object) => Pty;
export const nativePty = (repair: boolean): SpawnPty => {
  const name = "node-pty";
  const module = require(name) as { spawn: SpawnPty };
  if (repair && process.platform === "darwin") {
    const root = dirname(dirname(require.resolve(name)));
    const binding = Object.keys(require.cache).find(file => file.startsWith(root + "/") && file.endsWith("/pty.node"));
    if (!binding) throw new Error("Unknown native binding");
    repairHelper(root, binding);
  }
  return module.spawn;
};

export const daemonFile = (root: string) => containedPath(root, "owner-ui", "daemon.json");
const checkPrivate = (path: string, dir: boolean) => {
  const info = lstatSync(path);
  if (!(dir ? info.isDirectory() : info.isFile()) || info.uid !== process.getuid?.() ||
      (info.mode & 0o777) !== (dir ? 0o700 : 0o600)) throw new Error("Unsafe viewer runtime");
};
export const readDaemon = (root: string): DaemonRecord | null => {
  const path = daemonFile(root);
  assertNoSymlink(root, path);
  let raw: string;
  try {
    checkPrivate(dirname(path), true);
    checkPrivate(path, false);
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try { return recordSchema.parse(JSON.parse(raw)); }
  catch { return null; }
};

export const daemonAddress = (record: DaemonRecord) => "http://127.0.0.1:" + record.port;

export const LAUNCH_URL_PATTERN = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/launch\/([a-f0-9]{64})$/;

export const parseLaunchUrl = (raw: string): { url: string; port: number; code: string } | null => {
  const trimmed = raw.trim();
  const match = LAUNCH_URL_PATTERN.exec(trimmed);
  if (!match) return null;
  const port = Number(match[1]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { url: trimmed, port, code: match[2]! };
};

export const renderLaunchHtml = (url: string): string => {
  if (!parseLaunchUrl(url)) throw new Error("Invalid loopback launch URL");
  return '<!doctype html><meta name="referrer" content="no-referrer">' +
    '<meta http-equiv="refresh" content="0;url=' + url + '"><title>Opening Coord</title>';
};

// The desktop opener and browser can both expose their argv. Give them only
// an independently named, owner-readable file, never a redeemable URL.
export const writeLaunchFile = (root: string, record: DaemonRecord, code: string) => {
  const dir = dirname(daemonFile(root));
  assertNoSymlink(root, dir);
  checkPrivate(dir, true);
  const file = containedPath(dir, "launch-" + secret() + ".html");
  const url = daemonAddress(record) + "/launch/" + code;
  writeFileSync(file, renderLaunchHtml(url), { flag: "wx", mode: 0o600 });
  return file;
};

type Reply = { instance: string; build?: string; file?: string; url?: string; generation?: string; titles?: string[]; ready?: boolean; verified?: string[] };
const control = async (record: DaemonRecord, op: string, args: object = {}): Promise<Reply> => {
  const res = await fetch(daemonAddress(record) + "/control", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(1500),
    headers: { Authorization: "Bearer " + record.token, "Content-Type": "application/json" },
    body: JSON.stringify({ op, ...args })
  });
  if (!res.ok) throw new Error("Viewer request failed");
  const reply = await res.json() as Reply;
  if (reply.instance !== record.instance) throw new Error("Viewer replaced");
  return reply;
};

const probeDaemon = async (root: string) => {
  const record = readDaemon(root);
  if (!record) return null;
  const reply = await control(record, "health").catch(() => null);
  return reply && { record, current: reply.build === daemonBuild() };
};

export const healthy = async (root: string) => {
  const live = await probeDaemon(root);
  return live?.current ? live.record : null;
};

// Even older daemons acknowledge shutdown before removing their record.
const shutdown = async (root: string, record: DaemonRecord) => {
  await control(record, "shutdown");
  const until = Date.now() + 2000;
  while (readDaemon(root)?.instance === record.instance) {
    if (Date.now() >= until) throw new Error("Viewer shutdown timed out");
    await wait(50);
  }
};

const withStartupLock = async <T>(root: string, run: () => Promise<T>) => {
  const dir = dirname(daemonFile(root));
  const lock = containedPath(dir, "start.lock");
  assertNoSymlink(root, lock);
  checkPrivate(dir, true);
  const fd = acquireExclusiveLock(lock);
  try { return await run(); }
  finally { closeSync(fd); unlinkSync(lock); }
};

const launches = new Map<string, Promise<DaemonRecord>>();
const discover = async (root: string): Promise<DaemonRecord> => {
  const dir = dirname(daemonFile(root));
  assertNoSymlink(root, dir);
  mkdirSync(dir, { mode: 0o700, recursive: true });
  return withStartupLock(root, async () => {
    const live = await probeDaemon(root);
    if (live?.current) return live.record;
    if (live) await shutdown(root, live.record);
    const child = spawn(process.execPath, [coordCliEntry(), "owner-ui", "serve", resolve(root)],
      { detached: true, cwd: dir, stdio: "ignore" });
    let failed = false;
    child.once("error", () => { failed = true; });
    child.unref();
    const deadline = Date.now() + 6500;
    while (!failed && child.exitCode === null && Date.now() < deadline) {
      await wait(75);
      if (readDaemon(root)?.pid !== child.pid) continue;
      const ready = await healthy(root);
      if (ready) return ready;
    }
    if (child.exitCode === null) child.kill();
    throw new Error("Viewer startup failed");
  });
};
export const discoverDaemon = (root: string) => {
  const pending = launches.get(root) ?? discover(root).finally(() => launches.delete(root));
  launches.set(root, pending);
  return pending;
};

const launchBrowser = (url: string): Promise<boolean> => new Promise(resolveLaunch => {
  const child = spawn(opener, [url], { stdio: "ignore", detached: true });
  child.once("error", () => resolveLaunch(false));
  child.once("exit", code => resolveLaunch(code === 0));
  child.unref();
});

export const browserBatch = (root: string, namespace: string | null, group: string, settings: ViewerSettings,
  open = launchBrowser): BrowserBatch => async (key, primary, agents, check, onlyMissing) => {
  const registration: Registration = { key, primary, agents, namespace, group, settings, start: startIdentity(root, key) };
  const daemon = await discoverDaemon(root);
  check();
  const { generation, file } = await control(daemon, "register", { registration, onlyMissing });
  let failed = false;
  let acknowledged = false;
  let deadline = Date.now() + 5000;
  // Reused pages and coalesced launches belong to another attach.
  const cancelLaunch = async () => {
    if (file) await control(daemon, "cancel", { generation, file, pending: true });
  };
  const assertCurrent = async () => {
    try { check(); } catch (error) {
      await cancelLaunch().catch(() => undefined);
      throw error;
    }
  };
  await assertCurrent();
  if (file) void Promise.resolve().then(() => {
    if (dirname(file) !== dirname(daemonFile(root)) || !/^launch-[a-f0-9]{64}\.html$/.test(basename(file))) return false;
    assertNoSymlink(root, file);
    checkPrivate(file, false);
    return open(pathToFileURL(file).href);
  }).then(ok => { failed = !ok; }, () => { failed = true; });
  for (;;) {
    const state = await control(daemon, "status", { generation });
    await assertCurrent();
    if (state.ready && !acknowledged) { acknowledged = true; deadline = Date.now() + 5500; }
    const missing = agents.map(a => a.id).filter(id => !state.verified?.includes(id));
    if (!missing.length || Date.now() >= deadline) return missing;
    if (failed && !state.ready) {
      await cancelLaunch();
      return missing;
    }
    await wait(100);
  }
};

export const remoteLink = async (
  root: string,
  namespace: string | null,
  group: string,
  settings: ViewerSettings,
  key: SessionKey,
  primary: PrimaryIdentity | null,
  agents: readonly AgentConfig[]
): Promise<string> => {
  if (primary === null) {
    if (key === "manual") throw new Error("Manual remote view requires a running tmux session.");
    const cursors = readCursorsState(issueRuntimePaths(root, key));
    if (!cursors.completed || cursors.abandoned) {
      throw new Error(`Issue ${key} has no tmux session and is not completed.`);
    }
  }
  const registration: Registration = {
    key,
    primary,
    agents,
    namespace,
    group,
    settings,
    start: startIdentity(root, key)
  };
  const daemon = await discoverDaemon(root);
  const { url } = await control(daemon, "register", { registration, onlyMissing: false, reopen: true });
  if (!url || !parseLaunchUrl(url)) throw new Error("Viewer did not issue a valid launch URL");
  return url;
};

export const remoteLinkBatch = (
  root: string,
  namespace: string | null,
  group: string,
  settings: ViewerSettings
): RemoteLinkBatch => (key, primary, agents) =>
  remoteLink(root, namespace, group, settings, key, primary, agents);

export type ViewerOperation = "probe" | "close" | "finish" | "shutdown";

// A failed HTTP request alone could be a timeout or an authentication error.
// Confirm refusal on loopback before retiring a record, even for a reused PID.
const portClosed = (port: number) => new Promise<boolean>(resolveClosed => {
  const socket = createConnection({ host: "127.0.0.1", port, signal: AbortSignal.timeout(500) });
  socket.once("connect", () => { socket.destroy(); resolveClosed(false); });
  socket.once("error", error => resolveClosed((error as NodeJS.ErrnoException).code === "ECONNREFUSED"));
});

const controlViewer = async (root: string, op: ViewerOperation, titles: string[]) => {
  const daemon = readDaemon(root);
  if (daemon) {
    try {
      if (op === "shutdown") {
        await shutdown(root, daemon);
        return [];
      }
      const socket = spawnSync("tmux", ["display-message", "-p", "#{socket_path}"],
        { encoding: "utf8", timeout: 1000 }).stdout?.trim();
      return (await control(daemon, op, { titles, socket })).titles ?? [];
    } catch (error) {
      if (op === "probe" || !await portClosed(daemon.port)) throw error;
    }
  }
  // Startup may have published a replacement while the request was in flight.
  // Only teardown may discard a malformed or demonstrably dead record.
  const path = daemonFile(root);
  if (op !== "probe" && existsSync(path)) await withStartupLock(root, async () => {
    if (readDaemon(root)?.instance === daemon?.instance && existsSync(path)) unlinkSync(path);
  });
  return [];
};

export const viewerControl = (root: string, op: ViewerOperation, titles: readonly string[] = []): string[] => {
  if (!existsSync(daemonFile(root))) return [];
  const child = spawnSync(process.execPath, [coordCliEntry(), "owner-ui", "control"], {
    input: JSON.stringify({ root, op, titles }), encoding: "utf8", timeout: 4500, killSignal: "SIGKILL"
  });
  if (child.status !== 0) throw new Error("Browser daemon unavailable");
  return JSON.parse(child.stdout);
};

export const xtermReport = (root?: string, repair = false): string => {
  const problems: string[] = [];
  if (!resolvesExecutable("tmux", process.cwd(), process.env)) problems.push("tmux");
  const hasOpener = resolvesExecutable(opener, process.cwd(), process.env);
  try {
    require.resolve("ws");
    if (![coordCliEntry(), ...Object.values(assets())].every(file => existsSync(file))) problems.push("build or local assets");
  } catch { problems.push("ws or xterm assets"); }
  const child = spawnSync(process.execPath, [coordCliEntry(), "owner-ui", "probe"], {
    input: JSON.stringify({ root, repair }), encoding: "utf8", timeout: 8500, killSignal: "SIGKILL"
  });
  const result = child.status === 0 ? child.stdout.trim() : child.error ? "probe timed out" : "probe unavailable";
  const ok = result.includes("node-pty ready") && result.includes("loopback ready") && !result.includes("unavailable") && !problems.length;
  const remoteNote = ok && !hasOpener
    ? `; no local browser opener (${opener}); use \`coord remote\` from your desktop to open views`
    : "";
  return `${ok ? "OK" : "WARN"} xterm: ${result}${problems.length ? ", missing " + problems.join(", ") : ""}${remoteNote}` +
    (ok ? "" : ". Check tmux, pnpm install and pnpm build. Manual tmux attach and `coord remote` remain available.");
};

/** Private bounded child operations. The runtime secret never goes on argv. */
export const viewerCommand = async (operation?: string, directory?: string): Promise<number> => {
  try {
    if (operation === "serve" && directory) {
      const { serve } = await import("./xtermDaemon.js");
      await serve(directory);
    } else {
      const { op, root, titles, repair } = JSON.parse(readFileSync(0, "utf8"));
      if (operation === "control") {
        process.stdout.write(JSON.stringify(await controlViewer(root, op, titles)));
      } else if (operation === "probe") {
        let status = "unavailable";
        try { status = !root || !existsSync(daemonFile(root)) ? "stopped" : await healthy(root) ? "live" : "stale"; }
        catch { /* unreadable or unsafe record */ }
        const { probeHost } = await import("./xtermDaemon.js");
        process.stdout.write("daemon " + status + ", " + await probeHost(!!repair));
      } else return 2;
    }
    return 0;
  } catch { return 1; }
};
