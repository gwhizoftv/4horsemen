import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { issueRuntimePaths } from "./paths.js";
import { atomicWriteJson, resolveAgentXtermAppearance, resolveOwnerUi } from "./state.js";
import { agentOwnerUiDefaults } from "./setupWorkspace.js";
import { agentLinkName, resolveTerminalProfile, runTmux, type TmuxRunner } from "./tmux.js";
import { paneSampleFromCapture, projectOwnerAttention, sampleIssueAttention } from "./ownerAttention.js";
import {
  OWNER_UI_PROTOCOL_VERSION,
  ownerUiPidfilePath,
  ownerUiRoot,
  readOwnerUiPidfile,
  repairNodePtyHelper,
  xtermAssetRoot,
  type OwnerUiPidfile
} from "./xtermOwnerUi.js";

export type PtyHandle = {
  pid: number;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  onData(listener: (data: string) => void): void;
  onExit(listener: (event: { exitCode: number }) => void): void;
};

export type PtyFactory = (
  file: string,
  args: readonly string[],
  options: { cols: number; rows: number; env: NodeJS.ProcessEnv }
) => PtyHandle;

type LaunchCode = { code: string; expiresAt: number; used: boolean; registrationId: string };
type PageCredential = { token: string; registrationId: string; generation: number };
type Viewer = {
  agentId: string;
  generation: number;
  pty: PtyHandle | null;
  tty: string;
  verified: boolean;
  recovering: boolean;
  socket: WebSocket | null;
};
type Registration = {
  id: string;
  generation: number;
  group: string;
  session: string;
  key: number | "manual";
  socketPath: string;
  agents: Array<{ id: string; theme: string; fontFamily: string; fontSize: number }>;
  issueSessionId: string | null;
  createdAt: string | null;
  acknowledged: boolean;
  page: PageCredential | null;
  viewers: Map<string, Viewer>;
};

export type OwnerUiDaemonOptions = {
  runtimeRoot: string;
  ptyFactory?: PtyFactory;
  now?: () => number;
  tmux?: TmuxRunner;
  assetRoot?: string;
};

const randomToken = (bytes = 32): string => randomBytes(bytes).toString("hex");
const safeEqual = (left: string, right: string): boolean => {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
};

const header = (request: IncomingMessage, name: string): string => {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] ?? "" : value ?? "";
};

const send = (response: ServerResponse, status: number, body: string, type = "text/plain; charset=utf-8"): void => {
  response.writeHead(status, {
    "content-type": type,
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'"
  });
  response.end(body);
};

const loadPtyFactory = async (): Promise<PtyFactory> => {
  const specifier = "node-pty";
  const imported = await import(specifier) as {
    spawn: (file: string, args: string[], options: Record<string, unknown>) => {
      pid: number;
      write: (data: string) => void;
      resize: (cols: number, rows: number) => void;
      kill: () => void;
      onData: (listener: (data: string) => void) => void;
      onExit: (listener: (event: { exitCode: number }) => void) => void;
    };
  };
  return (file, args, options) => imported.spawn(file, [...args], options);
};

export const startOwnerUiDaemon = async (options: OwnerUiDaemonOptions): Promise<{
  port: number;
  pidfile: OwnerUiPidfile;
  close: () => Promise<void>;
}> => {
  const runtimeRoot = resolve(options.runtimeRoot);
  mkdirSync(ownerUiRoot(runtimeRoot), { recursive: true, mode: 0o700 });
  repairNodePtyHelper();
  const now = options.now ?? (() => Date.now());
  const tmux = options.tmux ?? runTmux;
  const assetRoot = options.assetRoot ?? xtermAssetRoot();
  const require = createRequire(import.meta.url);
  const registrations = new Map<string, Registration>();
  const codes = new Map<string, LaunchCode>();
  const instanceId = randomToken(16);
  const controlToken = randomToken(32);
  let ptyFactory = options.ptyFactory;

  const scopedTmux = (socketPath: string): TmuxRunner => (args, input, env, signal) =>
    tmux(["-S", socketPath, ...args], input, env, signal);

  const server = createServer((request, response) => {
    void handleHttp(request, response);
  });
  const sockets = new WebSocketServer({ noServer: true });

  const expectedHost = (): string => `127.0.0.1:${(server.address() as { port: number }).port}`;

  const registrationFor = (token: string): Registration | null => {
    for (const registration of registrations.values()) {
      if (registration.page !== null && safeEqual(registration.page.token, token)) return registration;
    }
    return null;
  };

  const pageTokenFrom = (request: IncomingMessage): string | null => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[0] === "p" && parts[1]) return parts[1];
    const auth = header(request, "authorization");
    if (auth.startsWith("Bearer ")) return auth.slice(7);
    return null;
  };

  const serveAsset = (response: ServerResponse, name: string): void => {
    const allowed: Record<string, { path: string; type: string }> = {
      "index.html": { path: join(assetRoot, "index.html"), type: "text/html; charset=utf-8" },
      "client.js": { path: join(assetRoot, "client.js"), type: "text/javascript; charset=utf-8" },
      "client.css": { path: join(assetRoot, "client.css"), type: "text/css; charset=utf-8" },
      "themes.json": { path: join(assetRoot, "themes.json"), type: "application/json; charset=utf-8" },
      "xterm.js": { path: require.resolve("@xterm/xterm/lib/xterm.js"), type: "text/javascript; charset=utf-8" },
      "xterm.css": { path: require.resolve("@xterm/xterm/css/xterm.css"), type: "text/css; charset=utf-8" },
      "addon-fit.js": { path: require.resolve("@xterm/addon-fit/lib/addon-fit.js"), type: "text/javascript; charset=utf-8" }
    };
    const asset = allowed[name];
    if (asset === undefined || !existsSync(asset.path)) {
      send(response, 404, "not found");
      return;
    }
    send(response, 200, readFileSync(asset.path, "utf8"), asset.type);
  };

  const verifyViewer = async (registration: Registration, viewer: Viewer): Promise<boolean> => {
    if (viewer.pty === null) return false;
    const runner = scopedTmux(registration.socketPath);
    const clients = await runner(["list-clients", "-F", "#{client_pid}:#{client_tty}:#{session_name}:#{session_id}:#{session_group}:#{window_name}"]);
    if (clients.exitCode !== 0) return false;
    const link = agentLinkName(registration.session, viewer.agentId, "xterm");
    const row = clients.stdout.split("\n").map((line) => line.trim()).filter(Boolean)
      .map((line) => line.split(":"))
      .find((parts) => Number(parts[0]) === viewer.pty!.pid);
    if (row === undefined) return false;
    const [, tty = "", session = "", , group = "", window = ""] = row;
    viewer.tty = tty;
    return session === link && group === registration.session && window === viewer.agentId.replace(/[^A-Za-z0-9_-]/g, "-");
  };

  const recoverWindow = async (registration: Registration, viewer: Viewer): Promise<void> => {
    if (viewer.recovering || viewer.pty === null) return;
    viewer.recovering = true;
    viewer.verified = false;
    viewer.socket?.send(JSON.stringify({ type: "reconnecting" }));
    try {
      const runner = scopedTmux(registration.socketPath);
      const link = agentLinkName(registration.session, viewer.agentId, "xterm");
      const clients = await runner(["list-clients", "-F", "#{client_pid}:#{client_tty}:#{session_name}:#{session_attached}"]);
      const occupants = clients.stdout.split("\n").filter((line) => line.includes(`:${link}:`));
      if (occupants.length === 1 && occupants[0]!.startsWith(`${viewer.pty.pid}:`)) {
        const listed = await runner(["list-sessions", "-F", "#{session_name}:#{session_id}:#{session_group}:#{session_attached}"]);
        const row = listed.stdout.split("\n").map((line) => line.trim()).find((line) => line.startsWith(`${link}:`));
        const [, linkId = "", group = "", attached = ""] = (row ?? "").split(":");
        if (linkId !== "" && group === registration.session && attached === "1") {
          const condition = `#{&&:#{==:#{session_id},${linkId}},#{&&:#{==:#{session_group},${registration.session}},#{==:#{session_attached},1}}}`;
          await runner([
            "if-shell", "-F", "-t", linkId, condition,
            `select-window -t ${linkId}:=${viewer.agentId}`
          ]);
        }
        viewer.verified = await verifyViewer(registration, viewer);
      }
      if (!viewer.verified) {
        viewer.pty.kill();
        viewer.pty = null;
        await attachViewer(registration, viewer);
      }
    } finally {
      viewer.recovering = false;
    }
  };

  const attachViewer = async (registration: Registration, viewer: Viewer): Promise<void> => {
    ptyFactory ??= await loadPtyFactory();
    const link = agentLinkName(registration.session, viewer.agentId, "xterm");
    const runner = scopedTmux(registration.socketPath);
    const existing = await runner(["has-session", "-t", `=${link}`]);
    if (existing.exitCode !== 0) {
      const created = await runner(["new-session", "-d", "-s", link, "-t", `=${registration.session}`]);
      if (created.exitCode !== 0) return;
      await runner(["select-window", "-t", `=${link}:=${viewer.agentId}`]);
      await runner(["set-environment", "-t", `=${link}`, "-r", "COORD_COPY_TO_CLIPBOARD"]);
    }
    const env: NodeJS.ProcessEnv = { ...process.env, TERM: "xterm-256color", LANG: process.env.LANG ?? "en_US.UTF-8" };
    delete env.TMUX;
    delete env.TMUX_PANE;
    delete env.COORD_COPY_TO_CLIPBOARD;
    const pty = ptyFactory("tmux", ["-S", registration.socketPath, "attach-session", "-t", `=${link}`], {
      cols: 80, rows: 24, env
    });
    viewer.pty = pty;
    viewer.generation += 1;
    const generation = viewer.generation;
    pty.onData((data) => {
      if (viewer.generation !== generation) return;
      viewer.socket?.send(data);
    });
    pty.onExit(() => {
      if (viewer.generation !== generation) return;
      viewer.verified = false;
      viewer.pty = null;
    });
    viewer.verified = await verifyViewer(registration, viewer);
  };

  const sampleAttention = async (registration: Registration): Promise<unknown> => {
    if (registration.key === "manual") {
      const samples = [];
      for (const agent of registration.agents) {
        const runner = scopedTmux(registration.socketPath);
        const inspected = await runner(["display-message", "-p", "-t", `${registration.session}:${agent.id}.0`, "#{pane_dead}"]);
        const captured = await runner(["capture-pane", "-ep", "-t", `${registration.session}:${agent.id}.0`, "-S", "-40"]);
        samples.push(paneSampleFromCapture(agent.id, captured.stdout, {
          failed: inspected.exitCode !== 0,
          alive: inspected.exitCode === 0 ? inspected.stdout.trim() !== "1" : null
        }));
      }
      return projectOwnerAttention({
        start: { agents: registration.agents } as never,
        cursors: {
          activeRoster: registration.agents.map((agent) => agent.id),
          ownerQuestion: null,
          derived: {},
          agents: {}
        } as never,
        samples,
        lifecycle: {},
        observations: {},
        manual: true
      });
    }
    const paths = issueRuntimePaths(runtimeRoot, registration.key);
    const samples = [];
    for (const agent of registration.agents) {
      const runner = scopedTmux(registration.socketPath);
      const inspected = await runner(["display-message", "-p", "-t", `${registration.session}:${agent.id}.0`, "#{pane_dead}"]);
      const captured = await runner(["capture-pane", "-ep", "-t", `${registration.session}:${agent.id}.0`, "-S", "-40"]);
      samples.push(paneSampleFromCapture(agent.id, captured.stdout, {
        failed: inspected.exitCode !== 0,
        alive: inspected.exitCode === 0 ? inspected.stdout.trim() !== "1" : null
      }));
    }
    try {
      return await sampleIssueAttention({ paths, samples });
    } catch {
      return { chips: [], questionCount: 0, unknownCount: 0 };
    }
  };

  async function handleHttp(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (header(request, "host") !== expectedHost()) {
      send(response, 400, "invalid host");
      return;
    }
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname.startsWith("/control")) {
      if (header(request, "origin") !== "") {
        send(response, 403, "browser control is not allowed");
        return;
      }
      const auth = header(request, "authorization");
      if (!auth.startsWith("Bearer ") || !safeEqual(auth.slice(7), controlToken)) {
        send(response, 401, "unauthorized");
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>;
      send(response, 200, JSON.stringify(await handleControl(body)), "application/json; charset=utf-8");
      return;
    }
    if (url.pathname.startsWith("/launch/")) {
      const code = url.pathname.slice("/launch/".length);
      const launch = codes.get(code);
      if (launch === undefined || launch.used || launch.expiresAt < now()) {
        send(response, 403, "launch code is invalid");
        return;
      }
      launch.used = true;
      const registration = registrations.get(launch.registrationId);
      if (registration === undefined) {
        send(response, 403, "registration is gone");
        return;
      }
      const token = randomToken(24);
      registration.page = { token, registrationId: registration.id, generation: registration.generation };
      response.writeHead(302, { location: `/p/${token}/`, "cache-control": "no-store", "referrer-policy": "no-referrer" });
      response.end();
      return;
    }
    const token = pageTokenFrom(request);
    const registration = token === null ? null : registrationFor(token);
    if (registration === null) {
      send(response, 401, "unauthorized");
      return;
    }
    const rest = url.pathname.split("/").filter(Boolean).slice(2).join("/") || "index.html";
    if (rest === "session") {
      send(response, 200, JSON.stringify({ agents: registration.agents, session: registration.session }), "application/json; charset=utf-8");
      return;
    }
    if (rest === "ack" && request.method === "POST") {
      if (header(request, "origin") !== `http://${expectedHost()}`) {
        send(response, 403, "origin is invalid");
        return;
      }
      registration.acknowledged = true;
      send(response, 204, "");
      return;
    }
    if (rest === "status") {
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-store",
        connection: "keep-alive"
      });
      const push = async (): Promise<void> => {
        for (const viewer of registration.viewers.values()) {
          if (viewer.pty === null || viewer.recovering) continue;
          const runner = scopedTmux(registration.socketPath);
          const link = agentLinkName(registration.session, viewer.agentId, "xterm");
          const current = await runner(["display-message", "-p", "-t", `=${link}:`, "#{window_name}"]);
          if (current.exitCode === 0 && current.stdout.trim() !== viewer.agentId) {
            await recoverWindow(registration, viewer);
          }
        }
        const payload = await sampleAttention(registration);
        response.write(`data: ${JSON.stringify(payload)}\n\n`);
      };
      void push();
      const timer = setInterval(() => { void push(); }, 2_000);
      request.on("close", () => clearInterval(timer));
      return;
    }
    serveAsset(response, rest);
  }

  async function handleControl(body: Record<string, unknown>): Promise<unknown> {
    switch (body.op) {
      case "health":
        return { instanceId, protocolVersion: OWNER_UI_PROTOCOL_VERSION };
      case "register": {
        const id = String(body.id ?? randomToken(8));
        const current = registrations.get(id);
        const generation = (current?.generation ?? 0) + 1;
        const agents = Array.isArray(body.agents) ? body.agents as Registration["agents"] : [];
        const registration: Registration = {
          id,
          generation,
          group: String(body.group ?? ""),
          session: String(body.session ?? ""),
          key: body.key === "manual" ? "manual" : Number(body.key),
          socketPath: String(body.socketPath ?? ""),
          agents,
          issueSessionId: typeof body.issueSessionId === "string" ? body.issueSessionId : null,
          createdAt: typeof body.createdAt === "string" ? body.createdAt : null,
          acknowledged: current?.acknowledged === true && current.generation === generation - 1,
          page: current?.page ?? null,
          viewers: current?.viewers ?? new Map()
        };
        registrations.set(id, registration);
        const code = randomToken(16);
        codes.set(code, { code, expiresAt: now() + 60_000, used: false, registrationId: id });
        for (const [key, launch] of codes) {
          if (launch.registrationId === id && key !== code) codes.delete(key);
        }
        return { id, generation, code, port: (server.address() as { port: number }).port };
      }
      case "ready": {
        const registration = registrations.get(String(body.id ?? ""));
        return { acknowledged: registration?.acknowledged === true };
      }
      case "attach": {
        const registration = registrations.get(String(body.id ?? ""));
        if (registration === undefined) return { ok: false };
        const agentId = String(body.agentId ?? "");
        let viewer = registration.viewers.get(agentId);
        if (viewer === undefined) {
          viewer = { agentId, generation: 0, pty: null, tty: "", verified: false, recovering: false, socket: null };
          registration.viewers.set(agentId, viewer);
        }
        if (viewer.pty === null) await attachViewer(registration, viewer);
        return { ok: viewer.verified, tty: viewer.tty };
      }
      case "probe": {
        const titles = Array.isArray(body.titles) ? body.titles.map(String) : [];
        const open = [...registrations.values()]
          .filter((registration) => registration.acknowledged)
          .flatMap((registration) => registration.agents.map((agent) => `${registration.session}/${agent.id}`))
          .filter((title) => titles.includes(title));
        return { open };
      }
      case "close": {
        for (const [id, registration] of registrations) {
          if (registration.group === body.group && registration.session === body.session) {
            for (const viewer of registration.viewers.values()) viewer.pty?.kill();
            registrations.delete(id);
          }
        }
        return { ok: true };
      }
      case "shutdown": {
        for (const registration of registrations.values()) {
          for (const viewer of registration.viewers.values()) viewer.pty?.kill();
        }
        registrations.clear();
        setTimeout(() => { void close(); }, 10);
        return { ok: true };
      }
      default:
        return { ok: false };
    }
  }

  server.on("upgrade", (request, socket, head) => {
    if (header(request, "host") !== expectedHost()) {
      socket.destroy();
      return;
    }
    const origin = header(request, "origin");
    if (origin !== `http://${expectedHost()}`) {
      socket.destroy();
      return;
    }
    const token = pageTokenFrom(request);
    const registration = token === null ? null : registrationFor(token);
    if (registration === null) {
      socket.destroy();
      return;
    }
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const agentId = url.searchParams.get("agent") ?? "";
    if (!registration.agents.some((agent) => agent.id === agentId)) {
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(request, socket, head, (ws) => {
      let viewer = registration.viewers.get(agentId);
      if (viewer === undefined) {
        viewer = { agentId, generation: 0, pty: null, tty: "", verified: false, recovering: false, socket: ws };
        registration.viewers.set(agentId, viewer);
      } else {
        viewer.socket = ws;
      }
      ws.on("message", (raw) => {
        void (async () => {
          if (viewer!.pty === null) await attachViewer(registration, viewer!);
          if (!viewer!.verified) viewer!.verified = await verifyViewer(registration, viewer!);
          if (!viewer!.verified) {
            await recoverWindow(registration, viewer!);
            return;
          }
          const text = typeof raw === "string" ? raw : raw.toString("utf8");
          try {
            const message = JSON.parse(text) as { type?: string; data?: string; cols?: number; rows?: number };
            if (message.type === "resize" && message.cols && message.rows && message.cols > 0 && message.rows > 0) {
              viewer!.pty?.resize(message.cols, message.rows);
              return;
            }
            if ((message.type === "input" || message.type === "binary") && typeof message.data === "string") {
              const runner = scopedTmux(registration.socketPath);
              const link = agentLinkName(registration.session, agentId, "xterm");
              const current = await runner(["display-message", "-p", "-t", `=${link}:`, "#{window_name}"]);
              if (current.stdout.trim() !== agentId) {
                await recoverWindow(registration, viewer!);
                return;
              }
              viewer!.pty?.write(message.data);
            }
          } catch {
            // Discard unverified or malformed input; never replay it.
          }
        })();
      });
      ws.on("close", () => {
        if (viewer!.socket === ws) {
          viewer!.socket = null;
          viewer!.pty?.kill();
          viewer!.pty = null;
          viewer!.verified = false;
        }
      });
    });
  });

  await new Promise<void>((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolvePromise());
  });
  const port = (server.address() as { port: number }).port;
  const pidfile: OwnerUiPidfile = {
    pid: process.pid,
    port,
    instanceId,
    protocolVersion: OWNER_UI_PROTOCOL_VERSION,
    token: controlToken
  };
  atomicWriteJson(runtimeRoot, ownerUiPidfilePath(runtimeRoot), pidfile);

  const close = async (): Promise<void> => {
    for (const registration of registrations.values()) {
      for (const viewer of registration.viewers.values()) viewer.pty?.kill();
    }
    sockets.close();
    await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
    const current = readOwnerUiPidfile(runtimeRoot);
    if (current?.instanceId === instanceId) {
      try { unlinkSync(ownerUiPidfilePath(runtimeRoot)); } catch { /* already gone */ }
    }
  };

  return { port, pidfile, close };
};

export const runOwnerUiDaemonCli = async (runtimeRoot: string): Promise<number> => {
  await startOwnerUiDaemon({ runtimeRoot });
  return await new Promise(() => 0);
};

export const runOwnerUiControlCli = async (runtimeRoot: string, payload: string, token = ""): Promise<number> => {
  const record = readOwnerUiPidfile(runtimeRoot);
  if (record === null) return 1;
  let body = payload;
  let bearer = token;
  try {
    const parsed = JSON.parse(payload) as { token?: string; body?: unknown };
    if (typeof parsed.token === "string" && parsed.body !== undefined) {
      bearer = parsed.token;
      body = JSON.stringify(parsed.body);
    }
  } catch {
    // A raw control body remains valid when a caller already authenticated.
  }
  const response = await fetch(`http://127.0.0.1:${record.port}/control`, {
    method: "POST",
    headers: { authorization: `Bearer ${bearer}`, host: `127.0.0.1:${record.port}` },
    body
  });
  process.stdout.write(await response.text());
  return response.ok ? 0 : 1;
};

export const runOwnerUiProbeCli = async (): Promise<number> => {
  try {
    const specifier = "node-pty";
    const pty = await import(specifier) as { spawn: (file: string, args: string[], options: Record<string, unknown>) => { kill: () => void; onExit: (listener: (event: { exitCode: number }) => void) => void } };
    const child = pty.spawn("/usr/bin/true", [], { cols: 80, rows: 24, env: process.env });
    const exited = await new Promise<boolean>((resolvePromise) => {
      const timer = setTimeout(() => {
        child.kill();
        resolvePromise(false);
      }, 5_000);
      child.onExit(() => {
        clearTimeout(timer);
        resolvePromise(true);
      });
    });
    return exited ? 0 : 1;
  } catch (error) {
    process.stderr.write(error instanceof Error ? error.message : String(error));
    return 1;
  }
};

export const appearanceForAgents = (
  agents: ReadonlyArray<{ id: string; terminalProfile?: string; xterm?: { theme?: string; fontFamily?: string; fontSize?: number } }>,
  workspace = resolveOwnerUi()
) => agents.map((agent) => ({
  id: agent.id,
  ...resolveAgentXtermAppearance(agent, workspace, resolveTerminalProfile(agent as never), agentOwnerUiDefaults(agent.id).terminalProfile)
}));
