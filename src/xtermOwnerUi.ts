import { spawn, spawnSync } from "node:child_process";
import { chmodSync, closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { platform } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { coordCliEntry, withoutAmbientTokens } from "./githubAuth.js";
import { resolvesExecutable } from "./hookPolicy.js";
import { assertNoSymlink, containedPath, isPathInside, workspaceTerminalGroup } from "./paths.js";
import { agentLabel, agentOwnerUiDefaults } from "./setupWorkspace.js";
import { agentIdSchema } from "./protocol.js";
import { acquireExclusiveLock, XTERM_THEMES, type AgentConfig, type OwnerUi } from "./state.js";
import { ownerTerminalWindowTitle, resolveTerminalProfile, type OwnerPageOpener, type OwnerPageResult } from "./tmux.js";

/** Coordinator side of the browser viewer: find or start this workspace's daemon and ask it to show a page. */
export const XTERM_PROTOCOL = 1;
export const XTERM_READY_MS = 5_000;
const CONTROL_TIMEOUT_MS = 2_000;
const START_TIMEOUT_MS = 5_000;
const POLL_MS = 100;

const requirePackage = createRequire(import.meta.url);
const templates = resolve(dirname(fileURLToPath(import.meta.url)), "..", "templates", "xterm");
/** Everything a page may load, by served name. Nothing comes from a network. */
export const xtermAssets = (): Record<string, { path: string; type: string }> => ({
  "": { path: join(templates, "index.html"), type: "text/html; charset=utf-8" },
  "client.css": { path: join(templates, "client.css"), type: "text/css; charset=utf-8" },
  "client.js": { path: join(templates, "client.js"), type: "text/javascript; charset=utf-8" },
  "xterm.css": { path: requirePackage.resolve("@xterm/xterm/css/xterm.css"), type: "text/css; charset=utf-8" },
  "xterm.js": { path: requirePackage.resolve("@xterm/xterm/lib/xterm.js"), type: "text/javascript; charset=utf-8" },
  "addon-fit.js": { path: requirePackage.resolve("@xterm/addon-fit/lib/addon-fit.js"), type: "text/javascript; charset=utf-8" }
});
export const xtermThemes = (): Record<string, Record<string, string>> =>
  JSON.parse(readFileSync(join(templates, "themes.json"), "utf8")) as Record<string, Record<string, string>>;

export const daemonRecordSchema = z.object({
  protocol: z.number().int(), instance: z.string().uuid(), pid: z.number().int().positive(),
  port: z.number().int().min(1).max(65_535), token: z.string().regex(/^[a-f0-9]{64}$/)
}).strict();
export type DaemonRecord = z.infer<typeof daemonRecordSchema>;

export const daemonDirectory = (root: string): string => containedPath(root, "owner-ui");
export const daemonRecordPath = (root: string): string => containedPath(root, "owner-ui", "daemon.json");

/** Null unless this user alone can read and replace the record; the token inside controls the owner's terminals. */
export const readDaemonRecord = (root: string): DaemonRecord | null => {
  const path = daemonRecordPath(root);
  try {
    assertNoSymlink(root, path);
    for (const [entry, kind] of [[dirname(path), "isDirectory"], [path, "isFile"]] as const) {
      const stat = lstatSync(entry);
      if (!stat[kind]() || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.()) return null;
    }
    return daemonRecordSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return null;
  }
};

/** Remove the record only while it still names `instance`: a newer daemon may have replaced it. */
export const removeDaemonRecord = (root: string, instance: string): void => {
  if (readDaemonRecord(root)?.instance === instance) rmSync(daemonRecordPath(root), { force: true });
};

export const xtermViewSchema = z.object({
  agentId: agentIdSchema, label: z.string().min(1).max(100), title: z.string().min(1).max(300),
  theme: z.enum(XTERM_THEMES), fontFamily: z.string().min(1).max(500), fontSize: z.number().int().min(6).max(72)
}).strict();
export const registerSchema = z.object({
  key: z.union([z.literal("manual"), z.number().int().positive()]),
  primary: z.object({ name: z.string().min(1), id: z.string().regex(/^\$\d+$/), created: z.string().regex(/^\d+$/), socket: z.string().startsWith("/") }).strict(),
  views: z.array(xtermViewSchema).min(1),
  /** Join a launch that is still in progress instead of issuing another code. */
  coalesce: z.boolean()
}).strict();
export type RegisterRequest = z.infer<typeof registerSchema>;

const registrationSchema = z.object({
  id: z.string().uuid(), created: z.boolean(), page: z.boolean(), launch: z.string().nullable(), launchedAt: z.number().nullable(),
  views: z.array(z.object({ agentId: z.string(), attached: z.boolean(), reason: z.string() }).strict())
}).strict();
export type RegistrationStatus = z.infer<typeof registrationSchema>;

type ControlCall = { path: string; body?: unknown };
/** Errors name the operation only: a URL or token must not reach a log. */
export const callDaemon = async (record: DaemonRecord, { path, body }: ControlCall, timeoutMs = CONTROL_TIMEOUT_MS): Promise<unknown> => {
  let response: Response;
  try {
    response = await fetch(`http://127.0.0.1:${record.port}/control/${path}`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(timeoutMs),
      headers: { authorization: `Bearer ${record.token}`, "content-type": "application/json" }, body: JSON.stringify(body ?? {})
    });
  } catch {
    throw new Error(`the browser daemon did not answer ${path}`);
  }
  if (!response.ok) throw new Error(`the browser daemon refused ${path} (${response.status})`);
  return await response.json() as unknown;
};

const isHealthy = async (record: DaemonRecord): Promise<boolean> => {
  try {
    return z.object({ instance: z.literal(record.instance), protocol: z.literal(XTERM_PROTOCOL) })
      .safeParse(await callDaemon(record, { path: "health" })).success;
  } catch {
    return false;
  }
};

/** The synchronous teardown interfaces reach the daemon through this child. The token travels on stdin, never in argv. */
const CONTROL_CHILD = `let input="";process.stdin.on("data",(c)=>input+=c).on("end",()=>{const {port,token,path,body,timeout}=JSON.parse(input);
const request=require("node:http").request({host:"127.0.0.1",port,path:"/control/"+path,method:"POST",timeout,
headers:{authorization:"Bearer "+token,"content-type":"application/json"}},(response)=>{let out="";response.on("data",(c)=>out+=c)
.on("end",()=>{process.stdout.write(out);process.exitCode=response.statusCode===200?0:1})});
request.on("timeout",()=>request.destroy()).on("error",()=>{process.exitCode=1});request.end(JSON.stringify(body))})`;

const callDaemonSync = (record: DaemonRecord, path: string, body: unknown): unknown => {
  const result = spawnSync(process.execPath, ["-e", CONTROL_CHILD], {
    input: JSON.stringify({ port: record.port, token: record.token, path, body, timeout: START_TIMEOUT_MS }),
    encoding: "utf8", timeout: START_TIMEOUT_MS + 1_000, killSignal: "SIGKILL"
  });
  if (result.status !== 0) throw new Error(`the browser daemon did not answer ${path}`);
  return JSON.parse(result.stdout) as unknown;
};

const processGone = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ESRCH";
  }
};

/** Revoke the pages that show these titles and end their terminals. Without a daemon there is nothing to close. */
export const closeXtermViews = (root: string, titles: readonly string[]): void => {
  const record = readDaemonRecord(root);
  if (record === null || processGone(record.pid)) return;
  callDaemonSync(record, "close", { titles });
};

/** The titles a connected page shows right now. Any doubt means none. */
export const openXtermTitles = (root: string, titles: readonly string[]): string[] => {
  const record = readDaemonRecord(root);
  if (record === null || processGone(record.pid)) return [];
  try {
    return z.array(z.string()).parse(callDaemonSync(record, "titles", { titles }));
  } catch {
    return [];
  }
};

/** Uninstall: stop this workspace's daemon and remove its files. Never signals a process named only by a stale file. */
export const shutdownXtermDaemon = (root: string, log: (message: string) => void = () => undefined): void => {
  if (!existsSync(daemonDirectory(root))) return;
  const record = readDaemonRecord(root);
  if (record !== null && !processGone(record.pid)) {
    try {
      callDaemonSync(record, "shutdown", {});
    } catch (error) {
      log(`could not stop the browser daemon (${error instanceof Error ? error.message : String(error)}).\n`);
      return;
    }
  }
  try {
    assertNoSymlink(root, daemonDirectory(root));
    rmSync(daemonDirectory(root), { recursive: true, force: true });
  } catch (error) {
    log(`could not remove ${daemonDirectory(root)} (${error instanceof Error ? error.message : String(error)}).\n`);
  }
};

// -------------------------------------------------------------- node-pty ----

/** The only version whose helper layout has been checked. */
const PTY_VERSION = "1.1.0";
const NATIVE_DIRECTORIES = ["build/Release", "build/Debug", `prebuilds/${process.platform}-${process.arch}`];
export const ptyModulePath = (): string | null => {
  try {
    return requirePackage.resolve("node-pty");
  } catch {
    return null;
  }
};

/**
 * node-pty 1.1.0 ships its macOS `spawn-helper` without the execute bit, so it
 * loads and then fails every launch. Replace that copy with an executable one:
 * pnpm can hard-link the file to its shared store, whose copy must not change.
 */
export const repairSpawnHelper = (modulePath = ptyModulePath(), osPlatform: NodeJS.Platform = platform()): "ok" | "repaired" | "unsafe" => {
  if (osPlatform !== "darwin" || modulePath === null) return "ok";
  let temporary: string | null = null;
  try {
    const root = realpathSync(resolve(dirname(modulePath), ".."));
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { name?: unknown; version?: unknown };
    if (manifest.name !== "node-pty" || manifest.version !== PTY_VERSION) return "ok";
    const native = NATIVE_DIRECTORIES.map((directory) => join(root, directory)).find((directory) => existsSync(join(directory, "pty.node")));
    if (native === undefined) return "ok";
    const helper = join(native, "spawn-helper");
    const stat = lstatSync(helper);
    if ((stat.mode & 0o100) !== 0 && stat.isFile()) return "ok";
    if (!stat.isFile() || stat.uid !== process.getuid?.() || !isPathInside(root, realpathSync(helper))) return "unsafe";
    temporary = join(native, `.spawn-helper.${process.pid}.tmp`);
    copyFileSync(helper, temporary, constants.COPYFILE_EXCL);
    chmodSync(temporary, (stat.mode & 0o777) | 0o100);
    renameSync(temporary, helper);
    return "repaired";
  } catch {
    if (temporary !== null) rmSync(temporary, { force: true });
    return "unsafe";
  }
};

/** Loading the module proves little, so this opens a loopback port and runs a command in a real terminal. */
const PTY_PROBE = `const done=(stage)=>{process.stdout.write(stage);process.exit(0)};let child;
setTimeout(()=>{try{child?.kill("SIGKILL")}catch{}done("timeout")},5000);
const server=require("node:net").createServer().once("error",()=>done("loopback")).listen(0,"127.0.0.1",()=>server.close(()=>{
let pty;try{pty=require(process.argv[1])}catch{return done("import")}
try{child=pty.spawn("/usr/bin/true",[],{cols:80,rows:24})}catch{return done("spawn")}
child.onExit(({exitCode})=>done(exitCode===0?"ok":"exit"))}))`;

export type PtyProbe = "ok" | "missing" | "loopback" | "import" | "spawn" | "exit" | "timeout";
export const probePty = (modulePath = ptyModulePath()): PtyProbe => {
  if (modulePath === null) return "missing";
  const result = spawnSync(process.execPath, ["-e", PTY_PROBE, modulePath], { encoding: "utf8", timeout: 7_000, killSignal: "SIGKILL" });
  const stage = result.stdout as PtyProbe;
  return ["ok", "loopback", "import", "spawn", "exit", "timeout"].includes(stage) ? stage : result.signal === null ? "import" : "timeout";
};

const PTY_PROBLEMS: Record<Exclude<PtyProbe, "ok">, string> = {
  missing: "node-pty is not installed",
  loopback: "cannot listen on 127.0.0.1",
  import: "node-pty cannot be loaded",
  spawn: "node-pty is installed but cannot start a terminal",
  exit: "node-pty started a terminal that failed",
  timeout: "node-pty did not finish starting a terminal within 5 seconds"
};
const PTY_REMEDY = "Run pnpm install --force in the coordination checkout" +
  (process.platform === "linux" ? " after installing python3, make and g++" : "") + ". Until then coord prints commands to attach by hand.";

export type XtermHostOptions = {
  root?: string;
  /** Install and first start may repair the helper; doctor and dry runs only report. */
  repair?: boolean;
  env?: NodeJS.ProcessEnv;
  modulePath?: string | null;
};

export type XtermHostReport = { daemon: "stopped" | "live" | "stale"; warnings: string[] };
export type XtermHostInspector = (options?: XtermHostOptions) => XtermHostReport;

/** What stops the browser viewer from working on this host, and the daemon's state. Changes nothing unless `repair` is set. */
export const inspectXtermHost: XtermHostInspector = ({ root, repair = false, env = process.env, modulePath = ptyModulePath() } = {}) => {
  const warnings: string[] = [];
  if (!existsSync(coordCliEntry())) warnings.push(`Browser daemon: ${coordCliEntry()} is not built. Run pnpm build in the coordination checkout.`);
  try {
    requirePackage.resolve("ws");
    const missing = Object.values(xtermAssets()).map(({ path }) => path).concat(join(templates, "themes.json")).filter((path) => !existsSync(path));
    if (missing.length > 0) warnings.push(`Browser page: missing ${missing.join(", ")}. Restore the coordination checkout.`);
  } catch {
    warnings.push("Browser page: a required package is missing. Run pnpm install in the coordination checkout.");
  }
  const opener = platform() === "darwin" ? "open" : "xdg-open";
  for (const [command, remedy] of [["tmux", "Install tmux."], [opener, `Install ${opener}, or open agent views with the printed commands.`]] as const) {
    if (!resolvesExecutable(command, process.cwd(), env)) warnings.push(`Browser viewer: ${command} is not on PATH. ${remedy}`);
  }
  if (repair && repairSpawnHelper(modulePath) === "unsafe") warnings.push("Browser terminals: node-pty's spawn-helper is not executable and could not be repaired safely.");
  const probe = probePty(modulePath);
  if (probe !== "ok") warnings.push(`Browser terminals: ${PTY_PROBLEMS[probe]}. ${PTY_REMEDY}`);
  const record = root === undefined || !existsSync(daemonRecordPath(root)) ? undefined : readDaemonRecord(root);
  let daemon: XtermHostReport["daemon"] = "stopped";
  if (record !== undefined) {
    daemon = "stale";
    if (record !== null && !processGone(record.pid)) {
      try {
        callDaemonSync(record, "health", {});
        daemon = "live";
      } catch {
        // A process with that ID exists but is not this daemon.
      }
    }
  }
  return { daemon, warnings };
};

// ---------------------------------------------------------------- opening ----

/** Start one daemon per workspace. A second call in this process joins the first, whose lock would otherwise block it. */
const starting = new Map<string, Promise<DaemonRecord>>();
export type DaemonStarter = (root: string) => { failed: Promise<string> };

const spawnDaemon: DaemonStarter = (root) => {
  // Without it every tab would fail, so say so before a browser opens.
  if (ptyModulePath() === null) throw new Error(`${PTY_PROBLEMS.missing}. ${PTY_REMEDY}`);
  if (repairSpawnHelper() === "unsafe") throw new Error("node-pty's spawn-helper is not executable and could not be repaired safely");
  const env = withoutAmbientTokens();
  delete env.TMUX;
  delete env.TMUX_PANE;
  const child = spawn(process.execPath, [coordCliEntry(), "xterm-daemon", "--coord-runtime", root], { detached: true, stdio: "ignore", env, cwd: "/" });
  const failed = new Promise<string>((resolvePromise) => {
    child.once("error", () => resolvePromise("could not start"));
    child.once("exit", (code) => resolvePromise(`stopped at startup (exit ${code ?? "signal"})`));
  });
  child.unref();
  return { failed };
};

export const ensureDaemon = (root: string, start: DaemonStarter = spawnDaemon): Promise<DaemonRecord> => {
  const pending = starting.get(root);
  if (pending !== undefined) return pending;
  const work = (async () => {
    const directory = daemonDirectory(root);
    assertNoSymlink(root, directory);
    mkdirSync(directory, { mode: 0o700, recursive: true });
    chmodSync(directory, 0o700);
    const lockPath = containedPath(directory, "start.lock");
    const lock = acquireExclusiveLock(lockPath);
    try {
      const current = readDaemonRecord(root);
      if (current !== null) {
        if (await isHealthy(current)) return current;
        // An older daemon that still answers must release its pages before a new one takes over.
        await callDaemon(current, { path: "shutdown" }).catch(() => undefined);
      }
      rmSync(daemonRecordPath(root), { force: true });
      const { failed } = start(root);
      const deadline = Date.now() + START_TIMEOUT_MS;
      let failure: string | null = null;
      void failed.then((reason) => { failure = reason; });
      while (Date.now() < deadline && failure === null) {
        const record = readDaemonRecord(root);
        if (record !== null && await isHealthy(record)) return record;
        await delay(POLL_MS / 2);
      }
      throw new Error(`the browser daemon ${failure ?? "did not start in time"}`);
    } finally {
      closeSync(lock);
      if (existsSync(lockPath)) unlinkSync(lockPath);
    }
  })();
  starting.set(root, work);
  return work.finally(() => starting.delete(root));
};

/** Runs the platform opener without a shell. A clean exit does not prove that a browser showed the page. */
export type BrowserOpener = (url: string) => Promise<void>;
const openBrowser: BrowserOpener = (url) => new Promise((resolvePromise, reject) => {
  const command = platform() === "darwin" ? "open" : "xdg-open";
  const child = spawn(command, [url], { stdio: "ignore", detached: true });
  child.once("error", () => reject(new Error(`${command} is not available`)));
  child.once("exit", (code) => code === 0 ? resolvePromise() : reject(new Error(`${command} could not open a browser`)));
  child.unref();
});

/** Theme: this agent's own, a bundled palette named like its Terminal profile, then the vendor default. */
export const xtermAppearance = (agent: AgentConfig, ui: OwnerUi): Pick<z.infer<typeof xtermViewSchema>, "theme" | "fontFamily" | "fontSize"> => {
  const bundled = (name: string) => XTERM_THEMES.find((theme) => theme === name);
  return {
    theme: agent.xterm?.theme ?? bundled(resolveTerminalProfile(agent)) ?? bundled(agentOwnerUiDefaults(agent.id).terminalProfile) ?? "Basic",
    fontFamily: agent.xterm?.fontFamily ?? ui.fontFamily, fontSize: agent.xterm?.fontSize ?? ui.fontSize
  };
};

export type XtermOpenerDependencies = {
  daemon?: (root: string) => Promise<DaemonRecord>;
  open?: BrowserOpener;
  sleep?: (ms: number) => Promise<unknown>;
  now?: () => number;
};

/** Null under Vitest unless a test supplies its own daemon and browser, so tests never open the owner's. */
export const xtermPageOpener = (root: string, ui: OwnerUi, dependencies?: XtermOpenerDependencies): OwnerPageOpener | null => {
  if (dependencies === undefined && process.env.VITEST !== undefined) return null;
  const { daemon = ensureDaemon, open = openBrowser, sleep = delay, now = Date.now } = dependencies ?? {};
  return {
    openPage: async ({ key, primary, agents, coalesce }, assertAuthority): Promise<OwnerPageResult> => {
      const group = workspaceTerminalGroup(root);
      const record = await daemon(root);
      assertAuthority();
      const registration = registrationSchema.parse(await callDaemon(record, { path: "register", body: {
        key, primary, coalesce,
        views: agents.map((agent) => ({ agentId: agent.id, label: agentLabel(agent.id),
          title: ownerTerminalWindowTitle(key, agent.id, group), ...xtermAppearance(agent, ui) }))
      } satisfies RegisterRequest }));
      const release = () => callDaemon(record, { path: "release", body: { id: registration.id } }).catch(() => undefined);
      const everyone = (reason: string): OwnerPageResult => ({ opened: 0, failed: agents.map((agent) => ({ agentId: agent.id, reason })) });
      const attachedBefore = new Set(registration.views.filter((view) => view.attached).map((view) => view.agentId));
      let status = registration;
      let refused = "";
      /** Poll until `done` or the deadline; authority is checked again after every wait. */
      const poll = async (deadline: number, done: () => boolean): Promise<boolean> => {
        while (!done() && refused === "" && now() < deadline) {
          await sleep(POLL_MS);
          assertAuthority();
          status = registrationSchema.parse(await callDaemon(record, { path: "status", body: { id: registration.id } }));
          assertAuthority();
        }
        return done();
      };
      try {
        assertAuthority();
        if (registration.launch !== null) {
          // The opener can keep running while the page connects, so only its failure matters here.
          void open(`http://127.0.0.1:${record.port}/launch/${registration.launch}`).catch((error: unknown) => {
            refused = error instanceof Error ? error.message : "the browser could not be opened";
          });
        }
        if (!await poll((registration.launchedAt ?? now()) + XTERM_READY_MS, () => status.page)) {
          if (refused !== "") {
            await release();
            return everyone(refused);
          }
          // The code outlives this wait, so a slow browser still connects.
          return everyone("the browser page did not connect within 5 seconds; it will still attach if it opens shortly");
        }
        refused = "";
        await poll(now() + XTERM_READY_MS, () => status.views.every((view) => view.attached));
      } catch (error) {
        try {
          assertAuthority();
        } catch (revoked) {
          if (registration.created) await release();
          throw revoked;
        }
        throw error;
      }
      return {
        opened: status.views.filter((view) => view.attached && !attachedBefore.has(view.agentId)).length,
        failed: status.views.filter((view) => !view.attached)
          .map(({ agentId, reason }) => ({ agentId, reason: reason || "its browser tab did not attach within 5 seconds" }))
      };
    }
  };
};
