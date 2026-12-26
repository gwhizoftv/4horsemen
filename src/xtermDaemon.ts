import { readFileSync, unlinkSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { WebSocket, WebSocketServer } from "ws";
import { issueRuntimePaths } from "./paths.js";
import { atomicWriteJson, readCursorsState, themeNames, type AgentConfig, type ViewerSettings } from "./state.js";
import { agentOwnerUiDefaults } from "./setupWorkspace.js";
import { ownerSnapshot } from "./ownerAttention.js";
import { resolveTerminalProfile, TmuxController, runTmux, type TmuxRunner } from "./tmux.js";
import {
  assets, daemonAddress, daemonBuild, daemonFile, nativePty, readDaemon, secret, startIdentity, writeLaunchFile,
  type DaemonRecord, type Pty, type Registration, type SpawnPty
} from "./xtermOwnerUi.js";

const listen = async (server: Server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No loopback port");
  return address.port;
};

export const probePty = async (spawn: SpawnPty, timeout = 5000) => {
  let process: Pty;
  try { process = spawn("/usr/bin/true", [], { name: "xterm-256color" }); }
  catch { return "node-pty spawn failed"; }
  return new Promise<string>(resolve => {
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      try { process.kill("SIGKILL"); } catch { /* already exited */ }
    }, timeout);
    process.onExit(({ exitCode, signal }) => {
      clearTimeout(timer);
      resolve(expired ? "node-pty timeout" : exitCode || signal ? "node-pty exit failed" : "node-pty ready");
    });
  });
};

export const probeHost = async (repair: boolean) => {
  const server = createServer();
  let bind = "loopback unavailable";
  try { await listen(server); bind = "loopback ready"; }
  catch { /* independent PTY probe below */ } finally { server.close(); }
  let result = "node-pty unavailable";
  try { result = await probePty(nativePty(repair)); } catch { /* optional module */ }
  return bind + ", " + result;
};

export const appearance = (agent: AgentConfig, settings: ViewerSettings) => {
  const profile = resolveTerminalProfile(agent);
  return {
    id: agent.id, fontSize: agent.xterm?.fontSize ?? settings.fontSize,
    fontFamily: agent.xterm?.fontFamily ?? settings.fontFamily,
    theme: agent.xterm?.theme ?? themeNames.find(name => name === profile) ?? agentOwnerUiDefaults(agent.id).terminalProfile
  };
};

const MAX_QUEUE = 1024 * 1024;
const send = (socket: WebSocket, value: object) => {
  if (socket.readyState !== WebSocket.OPEN) return;
  if (socket.bufferedAmount > MAX_QUEUE) socket.terminate();
  else socket.send(JSON.stringify(value));
};
const dispose = (pty: Pty) => {
  try { pty.kill("SIGHUP"); } catch { /* already gone */ }
};

// Application close codes distinguish permanent withdrawal from a transport interruption.
const REVOKED = 4001;
const DROPPED = 4002;
const DUPLICATE = 4003;
const closeSocket = (socket: WebSocket, code: number) => {
  socket.close(code);
  setTimeout(() => socket.terminate(), 500).unref();
};

type View = { verified: boolean; check: () => void; pause: () => void; close: (code?: number) => void };
type Page = {
  spec: Registration; generation: string; codes: Map<string, { until: number; file: string }>; credential?: string;
  titles: string[]; panes: Map<string, string>; views: Map<string, View>; feed?: { socket: WebSocket; id: string };
  observer: TmuxController; runner: TmuxRunner; polling?: boolean; lastLaunch: number;
  dropped: Set<string>; uncertain: boolean;
};

const clearLaunches = (page: Page, through = Infinity, onlyFile?: string) => {
  for (const [code, { until, file }] of page.codes) {
    if (until > through || (onlyFile && file !== onlyFile)) continue;
    page.codes.delete(code);
    try { unlinkSync(file); } catch { /* The code is invalid even if cleanup fails. */ }
  }
};

const suspend = (page: Page) => {
  page.uncertain = true;
  for (const view of page.views.values()) view.pause();
  if (page.feed) send(page.feed.socket, { available: false, samples: [] });
};

const onServer = (socket: string, runner: TmuxRunner): TmuxRunner => async (args, input, env, signal) => {
  // Preserve pane text, selection glyphs and inspection delimiters even under LC_ALL=C.
  const command = args[0] === "-u" ? args : ["-u", ...args];
  const result = await runner(["-S", socket, ...command], input, env, signal ?? AbortSignal.timeout(2500));
  if (args[0] === "display-message" && (result.exitCode || !result.stdout.trim())) throw new Error("Unavailable pane");
  return result;
};

const samePrimary = async (page: Page) => {
  const expected = page.spec.primary;
  let actual;
  try { actual = await page.observer.primaryIdentity(page.spec.key); }
  catch (error) {
    // display-message can succeed with blank session fields for a missing
    // target. Confirm absence separately so a failed read only pauses input.
    const sessions = await page.runner(["list-sessions", "-F", "#{session_id}:#{session_name}"]);
    const rows = sessions.stdout.trimEnd().split("\n");
    if (!sessions.exitCode && rows.every(row => /^\$\d+:[^:]+$/.test(row)) &&
        !rows.includes(expected.id + ":" + expected.session)) return false;
    if (sessions.exitCode && /no server running|error connecting to .*\((?:No such file or directory|Connection refused)\)/i.test(sessions.stderr)) return false;
    throw error;
  }
  return actual.id === expected.id && actual.created === expected.created && actual.session === expected.session &&
    actual.socket === expected.socket && actual.server === expected.server;
};

const paneId = async (page: Page, id: string) => {
  const target = `=${page.spec.primary.session}:=${id}.0`;
  const result = await page.runner(["display-message", "-p", "-t", target, "#{session_id}:#{window_name}:#{pane_id}"]);
  const [session, window, pane] = result.stdout.trim().split(":");
  if (!pane?.match(/^%\d+$/) || session !== page.spec.primary.id || window !== id) throw new Error("Missing agent pane");
  return pane;
};

/** A socket can only type into its own verified tmux client. No bytes from
 * the browser ever become a tmux command, target, pathname or shell input here. */
const connectView = (page: Page, agent: AgentConfig, socket: WebSocket, spawn: SpawnPty,
  authorized: () => boolean): View => {
  const { key, primary, group, namespace } = page.spec;
  const pane = page.panes.get(agent.id)!;
  let pty: Pty | undefined;
  let attached = false;
  let stopped = false;
  let pending = 0;
  let epoch = 0;
  let queue = Promise.resolve();
  const view: View = {
    verified: false,
    check: () => { if (attached && !pending) enqueue(); },
    pause: () => setVerified(false),
    close: (code = 1012) => {
      if (stopped) return;
      stopped = true;
      view.verified = false;
      if (page.views.get(agent.id) === view) page.views.delete(agent.id);
      if (pty) dispose(pty);
      closeSocket(socket, code);
    }
  };
  const check = () => {
    if (stopped || socket.readyState !== WebSocket.OPEN || page.views.get(agent.id) !== view || page.uncertain)
      throw new Error("Viewer revoked");
  };
  // Nested tmux checks use the live in-memory gate. Reread issue authority at
  // the point of use, after awaiting tmux and immediately before side effects.
  const authorize = () => {
    if (!authorized()) throw new Error("Inactive issue");
    check();
  };
  const verify = async () => {
    check();
    const same = await samePrimary(page).catch(() => { suspend(page); return false; });
    if (!same || await paneId(page, agent.id) !== pane) throw new Error("Stale target");
    check();
  };
  const controller = new TmuxController(page.runner, namespace, async launch => {
    await verify();
    authorize();
    const env = { ...process.env, LANG: "en_US.UTF-8", LC_ALL: process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8" };
    for (const name of ["TMUX", "TMUX_PANE", "COORD_COPY_TO_CLIPBOARD"]) Reflect.deleteProperty(env, name);
    pty = spawn("tmux", ["-S", primary.socket, ...launch.attach!],
      { name: "xterm-256color", env, encoding: null, cols: 100, rows: 30 });
    pty.onExit(() => view.close());
    pty.onData(data => {
      if (socket.bufferedAmount > MAX_QUEUE) view.close();
      else if (socket.readyState === WebSocket.OPEN) socket.send(data, { binary: true });
    });
    const until = Date.now() + 4000;
    do {
      check();
      const clients = await page.runner(["list-clients", "-F", "#{client_pid}:#{client_tty}"]);
      for (const row of clients.stdout.split("\n")) {
        const [pid, tty] = row.split(":");
        if (!clients.exitCode && Number(pid) === pty.pid && tty) return tty;
      }
      await wait(50);
    } while (Date.now() < until);
    throw new Error("No viewer TTY");
  }, null, undefined, group, null, null, "xterm");

  const setVerified = (verified: boolean) => {
    view.verified = verified;
    if (!verified) epoch++;
    send(socket, { verified });
  };
  // Serialize polling, resize, whole pastes and ordinary key events. Invalidating
  // the epoch discards even queued input after a status-bar window switch.
  function enqueue(data?: Buffer, size?: [number, number]) {
    const mine = epoch;
    const length = (data?.length ?? 0) + 1;
    pending += length;
    if (pending > MAX_QUEUE) return view.close();
    queue = queue.then(async () => {
      if (stopped || mine !== epoch || !pty) return;
      await verify();
      const own = await controller.checkBrowserView(primary, pty.pid, pane, false, check);
      if (mine !== epoch) return;
      if (!own) {
        setVerified(false);
        const restoring = epoch;
        await verify();
        authorize();
        if (!await controller.checkBrowserView(primary, pty.pid, pane, true, check)) throw new Error("Cannot restore");
        await verify();
        authorize();
        if (epoch === restoring) setVerified(true);
        return;
      }
      authorize();
      if (!view.verified) return setVerified(true);
      if (data) pty.write(data);
      if (size) pty.resize(...size);
    }).catch(() => {
      if (!page.uncertain) view.close();
    }).finally(() => { pending -= length; });
  }
  socket.on("message", (data, binary) => {
    if (!view.verified || stopped || !Buffer.isBuffer(data)) return;
    if (binary) return enqueue(data);
    try {
      const { cols, rows } = JSON.parse(data.toString());
      if ([cols, rows].every(n => Number.isInteger(n) && n > 0 && n <= 1000)) enqueue(undefined, [cols, rows]);
    } catch { /* Ignore invalid dimensions. */ }
  });
  socket.once("close", () => view.close());
  socket.once("error", () => view.close());
  page.views.set(agent.id, view);
  void (async () => {
    await verify();
    const opened = await controller.openOwnerAgentClients(key, [agent], { assertAuthority: check });
    await verify();
    if (opened.status !== "opened" || !pty || !await controller.checkBrowserView(primary, pty.pid, pane, false, check))
      throw new Error("Unverified viewer");
    authorize();
    attached = true;
    setVerified(true);
  })().catch(() => view.close());
  return view;
};

export const serve = async (root: string, spawn = nativePty(true), runner = runTmux, now = Date.now) => {
  const files = assets();
  const build = daemonBuild();
  if (await probePty(spawn) !== "node-pty ready") throw new Error("PTY not available");
  const pages = new Map<string, Page>();
  // Fence a registration still resolving panes while a detach is in progress.
  let closeSequence = 0;
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_QUEUE });
  const server = createServer();
  const record: DaemonRecord = { port: await listen(server), pid: process.pid, version: 1, instance: secret(), token: secret() };
  const origin = daemonAddress(record);
  const host = new URL(origin).host;
  const revoke = (page: Page) => {
    pages.delete(page.generation);
    clearLaunches(page);
    if (page.feed) closeSocket(page.feed.socket, REVOKED);
    for (const view of page.views.values()) view.close(REVOKED);
  };
  const current = (page: Page) => {
    if (pages.get(page.generation) !== page) return false;
    const { key, agents, start } = page.spec;
    if (key === "manual") return true;
    let state;
    let identity;
    try {
      state = readCursorsState(issueRuntimePaths(root, key));
      identity = startIdentity(root, key);
    } catch {
      suspend(page);
      return false;
    }
    const active = state.activeRoster;
    if (identity !== start || state.abandoned || state.completed || !active.length ||
        active.some(id => !page.panes.has(id) || page.dropped.has(id))) {
      revoke(page);
      return false;
    }
    for (const { id } of agents) {
      if (!active.includes(id) && !page.dropped.has(id)) {
        page.dropped.add(id);
        page.views.get(id)?.close(DROPPED);
      }
    }
    return true;
  };
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    closeSequence++;
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
    clearInterval(timer);
    for (const page of pages.values()) revoke(page);
    for (const socket of sockets.clients) if (socket.readyState === WebSocket.OPEN) closeSocket(socket, REVOKED);
    sockets.close();
    server.close();
    try { if (readDaemon(root)?.instance === record.instance) unlinkSync(daemonFile(root)); } catch { /* replaced */ }
  };
  const verified = (page: Page) => page.spec.agents.filter(a => page.views.get(a.id)?.verified).map(a => a.id);
  const poll = async (page: Page) => {
    if (page.polling) return;
    page.polling = true;
    try {
      clearLaunches(page, now());
      const { key, agents } = page.spec;
      if (!await samePrimary(page)) return revoke(page);
      if (!current(page)) return;
      page.uncertain = false;
      if (!page.feed) return;
      for (const view of page.views.values()) view.check();
      const snapshot = await ownerSnapshot(page.observer, key,
        agents.filter(a => !page.dropped.has(a.id)).map(a => ({ id: a.id, bound: !!a.codexQuota })),
        key === "manual" ? undefined : issueRuntimePaths(root, key));
      if (!snapshot.available) return suspend(page);
      if (current(page) && !page.uncertain && page.feed) send(page.feed.socket, { ...snapshot, dropped: [...page.dropped] });
    } catch {
      suspend(page);
    } finally { page.polling = false; }
  };
  const beats = new WeakMap<WebSocket, number>();
  const timer = setInterval(() => {
    for (const page of pages.values()) void poll(page);
    for (const socket of sockets.clients) {
      if (now() - (beats.get(socket) ?? 0) > 15000) socket.terminate();
      else if (socket.readyState === WebSocket.OPEN) socket.ping();
    }
  }, 2000);
  const register = async (spec: Registration, onlyMissing: boolean) => {
    const sequence = closeSequence;
    const { primary, namespace, group, key, agents } = spec;
    const bound = onServer(primary.socket, runner);
    const observer = new TmuxController(bound, namespace, null, null, undefined, group, null, null, "xterm");
    const candidate: Page = {
      generation: secret(), codes: new Map(), lastLaunch: 0, observer, spec, runner: bound, views: new Map(), panes: new Map(),
      dropped: new Set(), uncertain: false,
      titles: observer.agentAttachLaunches(key, agents).map(a => a.windowTitle)
    };
    if (!await samePrimary(candidate)) throw new Error("Wrong server");
    for (const agent of agents) candidate.panes.set(agent.id, await paneId(candidate, agent.id));
    if (sequence !== closeSequence) throw new Error("Viewer closed");
    let page = candidate;
    for (const old of pages.values()) {
      if (old.spec.group !== group || old.spec.key !== key || old.spec.primary.socket !== primary.socket) continue;
      if (!current(old)) {
        if (old.uncertain) throw new Error("Issue unavailable");
        continue;
      }
      // A drop can happen while resolving panes. Compare both rosters at
      // the same point in time so the stale request keeps the surviving PTYs.
      const retained = old.spec.agents.filter(a => !old.dropped.has(a.id));
      const requested = agents.filter(a => !old.dropped.has(a.id));
      if (isDeepStrictEqual({ ...old.spec, agents: retained }, { ...spec, agents: requested }) &&
          requested.every(a => old.panes.get(a.id) === candidate.panes.get(a.id))) page = old;
      else revoke(old);
    }
    pages.set(page.generation, page);
    if (!current(page)) {
      if (page === candidate) revoke(page);
      throw new Error("Inactive");
    }
    const generation = page.generation;
    if (page.feed || (page.lastLaunch && now() - page.lastLaunch < (onlyMissing ? 5500 : 5000))) return { generation };
    const code = secret();
    const file = writeLaunchFile(root, record, code);
    page.lastLaunch = now();
    page.codes.set(code, { until: now() + 60000, file });
    return { generation, file };
  };
  const control = async (input: {
    op: string; socket?: string; generation: string; registration: Registration; titles: string[]; onlyMissing: boolean; file?: string
  }) => {
    if (stopped) throw new Error("Viewer stopped");
    if (input.op === "health") return { build };
    if (input.op === "shutdown") { stop(); return {}; }
    if (input.op === "register") return register(input.registration, input.onlyMissing);
    if (input.op === "probe" || input.op === "close") {
      if (input.op === "close") closeSequence++;
      const titles: string[] = [];
      for (const page of pages.values()) {
        if (input.socket && input.socket !== page.spec.primary.socket) continue;
        if (!page.titles.some(title => input.titles.includes(title))) continue;
        if (input.op === "close") revoke(page);
        else if (current(page) && page.feed && await samePrimary(page)) {
          for (const [index, agent] of page.spec.agents.entries())
            if (page.views.get(agent.id)?.verified) titles.push(page.titles[index]!);
        }
      }
      return { titles };
    }
    const page = pages.get(input.generation);
    if (!page) throw new Error("Stale page");
    if (input.op === "cancel") {
      // A stale attach owns only its pending launch. A redeemed page can
      // still be in use even when its feed is momentarily disconnected.
      if (input.file) clearLaunches(page, Infinity, input.file);
      if (!page.codes.size && !page.credential) revoke(page);
      return {};
    }
    if (input.op === "status" && current(page)) return { ready: !!page.feed, verified: verified(page) };
    throw new Error("No operation");
  };
  const resolvePage = (url: string) => {
    const match = /^\/p\/([a-f0-9]{64})\/([a-zA-Z0-9._/-]*)$/.exec(url);
    if (!match) return;
    const page = [...pages.values()].find(p => p.credential === match[1]);
    if (page && current(page)) return { page, path: match[2]! };
  };
  server.on("request", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src data:; connect-src 'self' ws://${host}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`);
    const deny = () => res.writeHead(403).end();
    if (req.headers.host !== host || req.headers.origin !== undefined && req.headers.origin !== origin) return deny();
    const url = req.url ?? "";
    void (async () => {
      if (req.method === "POST" && url === "/control" && req.headers.origin === undefined &&
          req.headers.authorization === "Bearer " + record.token) {
        let body = "";
        for await (const chunk of req.setEncoding("utf8")) {
          body += chunk;
          if (body.length > MAX_QUEUE) return deny();
        }
        const result = await control(JSON.parse(body));
        return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ...result, instance: record.instance }));
      }
      if (req.method !== "GET") return deny();
      if (url.startsWith("/launch/")) {
        const code = url.slice(8);
        for (const page of pages.values()) {
          if ((page.codes.get(code)?.until ?? 0) <= now() || !current(page) || page.feed) continue;
          clearLaunches(page);
          page.credential = secret();
          return res.writeHead(303, { Location: "/p/" + page.credential + "/" }).end();
        }
      }
      const scoped = resolvePage(url);
      if (!scoped) return deny();
      const { path, page } = scoped;
      if (path === "config") {
        const { key, agents, settings } = page.spec;
        return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
          key, generation: page.generation, agents: agents.map(a => appearance(a, settings))
        }));
      }
      if (!Object.hasOwn(files, path)) return deny();
      const type = !path ? "text/html" : path.endsWith(".css") ? "text/css" :
        path.endsWith(".js") ? "text/javascript" : "application/json";
      return res.writeHead(200, { "Content-Type": type + "; charset=utf-8" }).end(readFileSync(files[path]!));
    })().catch(deny);
  });
  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => socket.destroy());
    const scoped = resolvePage(req.url ?? "");
    if (!scoped || req.headers.host !== host || req.headers.origin !== origin) return socket.destroy();
    const { page, path } = scoped;
    const agent = page.spec.agents.find(a => path === page.feed?.id + "/term/" + a.id);
    if (path !== "status" && (!agent || page.uncertain || page.dropped.has(agent.id) || page.views.has(agent.id) || !page.feed)) return socket.destroy();
    sockets.handleUpgrade(req, socket, head, ws => {
      const beat = () => beats.set(ws, now());
      beat();
      ws.on("pong", beat);
      ws.on("error", () => ws.terminate());
      if (agent) {
        connectView(page, agent, ws, spawn, () => current(page));
      } else if (page.feed) {
        // The first live page keeps its PTYs. A second page must not enter
        // the transport retry loop and keep displacing the active viewer.
        closeSocket(ws, DUPLICATE);
      } else {
        clearLaunches(page);
        page.feed = { socket: ws, id: secret() };
        page.lastLaunch = 0;
        ws.on("close", () => {
          if (page.feed?.socket !== ws) return;
          page.feed = undefined;
          for (const view of page.views.values()) view.close();
        });
        send(ws, { ready: true, feed: page.feed.id, dropped: [...page.dropped] });
        void poll(page);
      }
    });
  });
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  try { atomicWriteJson(root, daemonFile(root), record); }
  catch (error) { stop(); throw error; }
  return { record, stop };
};
