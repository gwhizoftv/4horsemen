import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { platform } from "node:os";
import type { Duplex } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { z } from "zod";
import { AttentionEpisodes, pendingQuestion, projectAgent, readIssueEvidence, type AgentAttention, type OwnerQuestion } from "./ownerAttention.js";
import { issueRuntimePaths, workspaceTerminalGroup, type IssueRuntimePaths } from "./paths.js";
import { atomicWriteJson, type AgentConfig } from "./state.js";
import {
  agentClientAttachArgs, agentLinkName, runTmux, TmuxController, type OwnerClient, type OwnerPrimary, type TmuxRunner
} from "./tmux.js";
import {
  daemonRecordPath, readDaemonRecord, registerSchema, removeDaemonRecord, xtermAssets, xtermThemes, XTERM_PROTOCOL, XTERM_READY_MS,
  type DaemonRecord, type RegisterRequest, type RegistrationStatus
} from "./xtermOwnerUi.js";

/**
 * The process behind the browser viewer. It outlives the command that started
 * it, serves one page per issue or manual session on loopback, and runs each
 * tab's own tmux client. It never starts, types into or stops an agent by
 * itself: closing it only detaches viewers.
 */
const CODE_LIFETIME_MS = 60_000;
const MAX_FRAME_BYTES = 1024 * 1024;
/** Pause a terminal while the browser is this far behind, and resume well below it. */
const OUTPUT_HIGH_BYTES = 1024 * 1024;
const OUTPUT_LOW_BYTES = 256 * 1024;
/** Close code for a page that coord revoked, so it stops reconnecting. */
const REVOKED = 4001;

/** The few parts of node-pty used here, so neither the build nor other commands need the optional package. */
export type PtyProcess = {
  readonly pid: number;
  onData(listener: (data: Buffer) => void): unknown;
  onExit(listener: () => void): unknown;
  write(data: Buffer): void;
  resize(cols: number, rows: number): void;
  pause(): void;
  resume(): void;
  kill(signal?: string): void;
};
export type PtySpawner = (args: readonly string[], size: { cols: number; rows: number }) => PtyProcess;

const viewerEnvironment = (): Record<string, string> => {
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
    entry[1] !== undefined && !entry[0].startsWith("TMUX")));
  // tmux draws `_` for every non-ASCII character unless the client's locale is UTF-8.
  if (!/utf-?8/i.test(env.LC_ALL || env.LC_CTYPE || env.LANG || "")) env.LC_ALL = platform() === "darwin" ? "en_US.UTF-8" : "C.UTF-8";
  return { ...env, TERM: "xterm-256color" };
};

export const tmuxClientSpawner = (modulePath = "node-pty"): PtySpawner => (args, size) => {
  const pty = createRequire(import.meta.url)(modulePath) as {
    spawn(file: string, args: string[], options: Record<string, unknown>): PtyProcess;
  };
  return pty.spawn("tmux", [...args], { ...size, name: "xterm-256color", cwd: "/", env: viewerEnvironment(), encoding: null });
};

export type XtermDaemonOptions = {
  spawnPty?: PtySpawner;
  /** Runs tmux on one server. */
  tmux?: (socket: string) => TmuxRunner;
  now?: () => number;
  pollMs?: number;
  heartbeatMs?: number;
  idleMs?: number;
};
export type XtermDaemon = { record: DaemonRecord; close: () => Promise<void>; closed: Promise<void> };

const secret = (): string => randomBytes(32).toString("hex");
const sameSecret = (left: string, right: string): boolean => {
  const [a, b] = [Buffer.from(left), Buffer.from(right)];
  return a.length === b.length && timingSafeEqual(a, b);
};

const resizeSchema = z.object({
  type: z.literal("resize"), cols: z.number().int().min(2).max(1_000), rows: z.number().int().min(1).max(1_000)
}).strict();

type ViewState = "waiting" | "connecting" | "live" | "reconnecting";
type Viewer = { pty: PtyProcess; exited: Promise<void>; gone: boolean; paused: boolean; held: Buffer[] | null; client: OwnerClient | null };

/** One agent's tab: at most one browser socket and one tmux client of its own. */
class View {
  socket: WebSocket | null = null;
  /** A second tab on the same agent, attached when the first one closes. */
  next: WebSocket | null = null;
  size: { cols: number; rows: number } | null = null;
  viewer: Viewer | null = null;
  /** Input may be forwarded: this socket's own client was seen on this agent's window. */
  verified = false;
  /** Counts losses of that proof, so a check started before one cannot release input after it. */
  gates = 0;
  reason = "";
  /** Settles when the previous tmux client has let go of this agent's link. */
  leaving: Promise<void> = Promise.resolve();
  busy = false;
  /** A connection was asked for while another step was still running. */
  again = false;
  input: Buffer[] = [];
  pumping = false;

  constructor(public spec: RegisterRequest["views"][number]) {}
}

class Registration {
  readonly id = randomUUID();
  readonly credential = secret();
  readonly views: Map<string, View>;
  readonly pages = new Set<WebSocket>();
  revoked = false;
  /** The pending launch. Its value goes once a browser has used it. */
  code: { value: string | null; expires: number; launchedAt: number } | null = null;
  private readonly controller: TmuxController;
  private readonly paths: IssueRuntimePaths | null;
  private readonly episodes = new AttentionEpisodes();
  private readonly agents: AgentConfig[];
  private activity: Record<string, string | null> = {};
  private work: Promise<unknown> = Promise.resolve();
  private lastStatus = "";
  private question: OwnerQuestion | null = null;

  constructor(
    readonly request: RegisterRequest, readonly identity: string | null,
    private readonly host: { root: string; tmux: (socket: string) => TmuxRunner; spawnPty: PtySpawner }
  ) {
    this.views = new Map(request.views.map((spec) => [spec.agentId, new View(spec)]));
    this.paths = request.key === "manual" ? null : issueRuntimePaths(host.root, request.key);
    this.controller = controllerFor(host.root, host.tmux(request.primary.socket), async ({ agentId }) => this.openClient(agentId));
    // The controller uses only the ID here: nothing in the daemon launches an agent.
    this.agents = request.views.map(({ agentId }) => ({ id: agentId, root: "/", launcher: "none", delivery: "pull" }));
  }

  status(created: boolean, launch: string | null = null): RegistrationStatus {
    return {
      id: this.id, created, launch, launchedAt: this.code?.launchedAt ?? null, page: this.pages.size > 0,
      views: [...this.views.values()].map((view) => ({ agentId: view.spec.agentId, attached: view.verified, reason: view.reason }))
    };
  }

  /** The page and its appearance. A later attach can change fonts or themes without a new page. */
  describe(): string {
    const themes = xtermThemes();
    return JSON.stringify({
      type: "page", title: this.request.key === "manual" ? "coord manual" : `coord issue ${this.request.key}`,
      agents: [...this.views.values()].map(({ spec: { agentId, label, theme, fontFamily, fontSize } }) =>
        ({ id: agentId, label, theme: themes[theme], fontFamily, fontSize }))
    });
  }

  restyle(views: RegisterRequest["views"]): void {
    for (const spec of views) this.views.get(spec.agentId)!.spec = spec;
    for (const page of this.pages) page.send(this.describe());
  }

  addPage(socket: WebSocket): void {
    socket.on("message", (data, binary) => {
      if (binary || this.revoked || rawBytes(data).toString() !== "{\"type\":\"ready\"}") return;
      this.pages.add(socket);
      // One page is enough: any other code for this registration dies here.
      this.code = null;
      this.lastStatus = "";
      void this.sample();
    });
    socket.on("close", () => this.pages.delete(socket));
    socket.send(this.describe());
  }

  addView(view: View, socket: WebSocket): void {
    socket.on("message", (data, binary) => this.receive(view, socket, rawBytes(data), binary));
    socket.on("close", () => {
      if (view.next === socket) view.next = null;
      if (view.socket !== socket) return;
      view.socket = view.next;
      view.next = null;
      this.detach(view);
      this.connect(view);
    });
    if (view.socket === null) {
      view.socket = socket;
      tell(socket, "connecting");
    } else {
      view.next?.close(1000);
      view.next = socket;
      tell(socket, "waiting", "Open in another tab");
    }
  }

  private receive(view: View, socket: WebSocket, data: Buffer, binary: boolean): void {
    if (this.revoked) return;
    if (!binary) {
      const size = resizeSchema.safeParse(parseJson(data));
      if (!size.success || (view.socket !== socket && view.next !== socket)) return;
      view.size = { cols: size.data.cols, rows: size.data.rows };
      if (view.socket !== socket) return;
      if (view.viewer === null) this.connect(view);
      else if (!view.viewer.gone) attempt(() => view.viewer!.pty.resize(view.size!.cols, view.size!.rows));
      return;
    }
    // Bytes typed while the view is unverified are dropped, never replayed: the owner could not see where they would go.
    if (view.socket !== socket || !view.verified) return;
    view.input.push(data);
    if (view.input.reduce((total, chunk) => total + chunk.length, 0) > MAX_FRAME_BYTES) socket.pause();
    void this.pump(view, socket);
  }

  /** Forward input in order, asking tmux before each batch whether this client still shows its own agent. */
  private async pump(view: View, socket: WebSocket): Promise<void> {
    if (view.pumping) return;
    view.pumping = true;
    try {
      while (view.input.length > 0 && view.verified && view.socket === socket) {
        const viewer = view.viewer!;
        // A click or a prefix key can change the window, so whatever follows one is checked again.
        const special = view.input.findIndex((chunk) => chunk.some((byte) => byte < 0x20 || byte === 0x7f));
        const batch = view.input.splice(0, special === -1 ? view.input.length : Math.max(1, special));
        const { gates } = view;
        const own = await this.showsOwnWindow(view, viewer);
        if (view.gates !== gates || view.socket !== socket) return;
        if (!own) {
          this.recover(view);
          return;
        }
        attempt(() => viewer.pty.write(Buffer.concat(batch)));
      }
    } finally {
      view.pumping = false;
      socket.resume();
      // Another tab may have taken over and typed while this one was still checking.
      if (view.verified && view.input.length > 0 && view.socket !== null && view.socket !== socket) void this.pump(view, view.socket);
    }
  }

  private async showsOwnWindow(view: View, viewer: Viewer): Promise<boolean> {
    if (viewer.gone || viewer.client === null) return false;
    const now = await this.controller.ownerClient(viewer.pty.pid).catch(() => null);
    return now !== null && now.tty === viewer.client.tty && now.id === viewer.client.id && now.session === viewer.client.session &&
      now.windowId === viewer.client.windowId;
  }

  private gate(view: View): void {
    view.verified = false;
    view.gates += 1;
    view.input = [];
  }

  /** End this tab's tmux client. The next one waits for it to leave the link. */
  private detach(view: View): void {
    this.gate(view);
    const viewer = view.viewer;
    view.viewer = null;
    if (viewer !== null) view.leaving = Promise.all([view.leaving, stopViewer(viewer)]).then(() => undefined);
  }

  /** Changes to this session's links happen one at a time. */
  private serialize(view: View, task: (socket: WebSocket) => Promise<void>): void {
    if (this.revoked) return;
    if (view.busy) {
      view.again = true;
      return;
    }
    view.busy = true;
    this.work = this.work.then(async () => {
      if (!this.revoked && view.socket !== null) await task(view.socket);
    }).catch((error: unknown) => {
      view.reason = error instanceof Error ? error.message : String(error);
    }).finally(() => {
      view.busy = false;
      const { again } = view;
      view.again = false;
      if (again && view.viewer === null) this.connect(view);
    });
  }

  /** Wait, but not forever, until no step can still create or hold a link. */
  async settled(): Promise<void> {
    await Promise.race([Promise.all([this.work, ...[...this.views.values()].map((view) => view.leaving)]), delay(3_000)]);
  }

  private assertCurrent(view: View, socket: WebSocket): void {
    if (this.revoked) throw new Error("coord closed this page");
    if (view.socket !== socket) throw new Error("the browser tab closed");
  }

  /** Attach a new tmux client through the same preparation and checks as every other owner view. */
  private connect(view: View): void {
    this.serialize(view, async (socket) => {
      if (view.viewer !== null || view.size === null) return;
      await view.leaving;
      const { agentId } = view.spec;
      const agent = this.agents.find((item) => item.id === agentId)!;
      tell(socket, view.reason === "" ? "connecting" : "reconnecting", view.reason);
      const assertAuthority = () => this.assertCurrent(view, socket);
      try {
        if (!await this.stillCurrent(agentId)) return;
        assertAuthority();
        const result = await this.controller.openOwnerAgentClients(this.request.key, [agent], { assertAuthority });
        // TypeScript cannot see that the opener set this during the call above.
        const viewer = view.viewer as Viewer | null;
        if (result.status !== "opened" || viewer === null) {
          throw new Error(result.status === "failed" ? result.error.replace(`${agentId}: `, "")
            : "another tmux client is using this browser link; waiting for it to leave");
        }
        viewer.client = await this.controller.ownerClient(viewer.pty.pid);
        assertAuthority();
        if (viewer.gone || viewer.client?.session !== agentLinkName(this.request.primary.name, agentId, "xterm") ||
          viewer.client.window !== agentId) throw new Error("its tmux client left before it could be checked");
        this.goLive(view, viewer, socket);
      } catch (error) {
        this.detach(view);
        view.reason = error instanceof Error ? error.message : String(error);
        if (view.socket === socket) tell(socket, "reconnecting", view.reason);
      }
    });
  }

  private goLive(view: View, viewer: Viewer, socket: WebSocket): void {
    view.reason = "";
    view.verified = true;
    tell(socket, "live", "", viewer.held !== null);
    // Nothing is drawn before the check, so another agent's screen never shows under this tab.
    for (const chunk of viewer.held?.splice(0) ?? []) this.output(view, viewer, chunk);
    viewer.held = null;
  }

  /** The owner opener for this registration: start the client in a PTY and report the terminal tmux sees it on. */
  private async openClient(agentId: string): Promise<string> {
    const view = this.views.get(agentId)!;
    const browser = view.socket;
    if (browser === null) throw new Error("the browser tab closed");
    this.assertCurrent(view, browser);
    const { name, socket } = this.request.primary;
    const pty = this.host.spawnPty(["-S", socket, ...agentClientAttachArgs(name, agentId, "xterm")], view.size!);
    let exited = (): void => undefined;
    const viewer: Viewer = { pty, gone: false, paused: false, held: [], client: null, exited: new Promise((resolvePromise) => { exited = resolvePromise; }) };
    view.viewer = viewer;
    pty.onData((chunk) => viewer.held === null ? this.output(view, viewer, chunk) : void viewer.held.push(chunk));
    pty.onExit(() => {
      viewer.gone = true;
      exited();
      // While it is being verified, `connect` reports the exit itself.
      if (view.viewer !== viewer || viewer.held !== null) return;
      view.viewer = null;
      this.gate(view);
      view.reason = "its tmux client exited";
      if (view.socket !== null) tell(view.socket, "reconnecting", view.reason);
    });
    const deadline = Date.now() + XTERM_READY_MS;
    while (!viewer.gone && Date.now() < deadline) {
      const client = await this.controller.ownerClient(pty.pid).catch(() => null);
      if (client !== null) return client.tty;
      this.assertCurrent(view, browser);
      await Promise.race([delay(50), viewer.exited]);
    }
    throw new Error(viewer.gone ? "its tmux client exited before it attached" : "its tmux client did not attach within 5 seconds");
  }

  private output(view: View, viewer: Viewer, chunk: Buffer): void {
    const { socket } = view;
    if (socket === null || view.viewer !== viewer) return;
    socket.send(chunk, { binary: true }, () => {
      if (!viewer.paused || viewer.gone || socket.bufferedAmount >= OUTPUT_LOW_BYTES) return;
      viewer.paused = false;
      attempt(() => viewer.pty.resume());
    });
    if (viewer.paused || viewer.gone || socket.bufferedAmount <= OUTPUT_HIGH_BYTES) return;
    viewer.paused = true;
    attempt(() => viewer.pty.pause());
  }

  /** The browser's own client shows another window, usually after a click on tmux's status bar. */
  private recover(view: View): void {
    this.gate(view);
    if (view.socket !== null) tell(view.socket, "reconnecting", "Returning to this agent");
    this.serialize(view, async (socket) => {
      const viewer = view.viewer;
      if (viewer === null) return;
      if (viewer.client !== null && !viewer.gone && await this.stillCurrent(view.spec.agentId)) {
        const moved = await this.controller.ownerClient(viewer.pty.pid).catch(() => null);
        this.assertCurrent(view, socket);
        if (moved !== null && moved.tty === viewer.client.tty && moved.id === viewer.client.id) {
          await this.controller.reselectOwnWindow(this.request.primary, view.spec.agentId, moved).catch(() => null);
          if (view.socket === socket && view.viewer === viewer && !this.revoked && await this.showsOwnWindow(view, viewer) &&
            view.socket === socket && view.viewer === viewer && !this.revoked) {
            this.goLive(view, viewer, socket);
            return;
          }
        }
      }
      // It cannot be moved back safely, so replace only this client.
      if (view.viewer !== viewer) return;
      view.reason = "its tmux client moved to another window";
      this.detach(view);
      view.again = true;
    });
  }

  /** Whether this is still the session, issue and roster the page was opened for. Revokes the page when it is not. */
  private async stillCurrent(agentId?: string): Promise<boolean> {
    const { primary } = this.request;
    const now = await this.controller.ownerPrimary(primary.name);
    const evidence = this.paths === null ? undefined : readIssueEvidence(this.paths);
    if (!samePrimary(primary, now) || (evidence != null && startIdentity(evidence.start) !== this.identity)) {
      await this.revoke();
      return false;
    }
    if (evidence === null) throw new Error("coord's state for this issue cannot be read");
    if (agentId !== undefined && evidence !== undefined && !evidence.cursors.activeRoster.includes(agentId)) {
      throw new Error("this agent is no longer in the issue");
    }
    return true;
  }

  private sampling: Promise<void> | null = null;
  /** One poll: is the session still there, does each tab show its own agent, and what needs the owner. */
  sample(): Promise<void> {
    this.sampling ??= this.poll().catch(() => undefined).finally(() => { this.sampling = null; });
    return this.sampling;
  }

  private async poll(): Promise<void> {
    // A tmux call that failed proves nothing, so only a definite answer revokes the page.
    if (!await this.stillCurrent().catch(() => true) || this.revoked) return;
    for (const view of this.views.values()) {
      if (view.socket === null || view.busy) continue;
      if (view.viewer === null) this.connect(view);
      else if (!await this.showsOwnWindow(view, view.viewer) || !view.verified) this.recover(view);
    }
    if (this.pages.size === 0) return;
    const evidence = this.paths === null ? undefined : readIssueEvidence(this.paths);
    const agents: Record<string, AgentAttention> = {};
    await Promise.all([...this.views.keys()].map(async (agent) => {
      agents[agent] = projectAgent({
        agent, evidence, previousActivity: this.activity[agent] ?? null,
        pane: await this.controller.observePane(this.request.key, agent)
      });
    }));
    this.activity = Object.fromEntries(Object.entries(agents).map(([agent, seen]) => [agent, seen.activity]));
    // An unreadable state file does not mean the question was answered.
    if (evidence != null) this.question = pendingQuestion(evidence);
    const entries = this.episodes.update(agents, this.question);
    const message = JSON.stringify({
      type: "status", entries, agents: [...this.views.keys()].map((id) => ({ id, state: agents[id]!.state, reasons: agents[id]!.reasons }))
    });
    if (message === this.lastStatus || this.revoked) return;
    this.lastStatus = message;
    for (const page of this.pages) page.send(message);
  }

  /** Withdraw the page, its codes and its terminals. The agents and their session are untouched. */
  async revoke(): Promise<void> {
    this.revoked = true;
    this.code = null;
    for (const view of this.views.values()) {
      this.detach(view);
      const open = [view.socket, view.next];
      view.socket = view.next = null;
      for (const socket of open) socket?.close(REVOKED);
    }
    for (const page of this.pages) page.close(REVOKED);
    this.pages.clear();
    await Promise.all([...this.views.values()].map((view) => view.leaving));
  }
}

const samePrimary = (left: OwnerPrimary, right: OwnerPrimary | null): boolean =>
  right !== null && left.name === right.name && left.id === right.id && left.created === right.created && left.socket === right.socket;

const startIdentity = (start: { issueSessionId?: string | undefined; createdAt: string }): string =>
  `${start.issueSessionId ?? ""}\n${start.createdAt}`;

const controllerFor = (root: string, runner: TmuxRunner, opener: ConstructorParameters<typeof TmuxController>[2]): TmuxController => {
  // Any issue number gives this workspace's namespace.
  const { tmuxNamespace } = issueRuntimePaths(root, 1);
  return new TmuxController(runner, tmuxNamespace, opener, null, undefined, workspaceTerminalGroup(root), null, null, "xterm");
};

const attempt = (action: () => void): void => {
  try {
    action();
  } catch {
    // The PTY exited first; its exit handler reports that.
  }
};

/** End one tmux client and wait until it is gone, so the next one finds the link free. */
const stopViewer = async (viewer: Viewer | null): Promise<void> => {
  if (viewer === null || viewer.gone) return;
  attempt(() => viewer.pty.kill());
  await Promise.race([viewer.exited, delay(1_000)]);
  if (viewer.gone) return;
  attempt(() => viewer.pty.kill("SIGKILL"));
  await Promise.race([viewer.exited, delay(1_000)]);
};

const rawBytes = (data: RawData): Buffer =>
  Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data);
const parseJson = (data: Buffer): unknown => {
  try {
    return JSON.parse(data.toString("utf8"));
  } catch {
    return null;
  }
};
/** `fresh` clears the browser's screen for a new tmux client, which redraws all of it. */
const tell = (socket: WebSocket, state: ViewState, reason = "", fresh = false): void =>
  socket.send(JSON.stringify({ type: "state", state, reason, fresh }));

const readBody = async (request: IncomingMessage): Promise<unknown> => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_FRAME_BYTES) throw new Error("request too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
};

export const startXtermDaemon = async (root: string, options: XtermDaemonOptions = {}): Promise<XtermDaemon> => {
  const { now = Date.now, pollMs = 2_000, heartbeatMs = 15_000, idleMs = 300_000 } = options;
  const tmux = options.tmux ?? ((socket: string): TmuxRunner => (args, input, env, signal) => runTmux(["-S", socket, ...args], input, env, signal));
  const host = { root, tmux, spawnPty: options.spawnPty ?? tmuxClientSpawner() };
  const assets = Object.fromEntries(Object.entries(xtermAssets()).map(([name, { path, type }]) => [name, { body: readFileSync(path), type }]));
  const registrations = new Map<string, Registration>();
  const token = secret();
  let origin = "";
  let idleSince = now();

  const find = (id: unknown): Registration | undefined => [...registrations.values()].find((item) => item.id === id);
  const revoke = async (registration: Registration): Promise<void> => {
    const key = String(registration.request.key);
    if (registrations.get(key) === registration) registrations.delete(key);
    await registration.revoke();
    await registration.settled();
  };

  const register = async (request: RegisterRequest): Promise<RegistrationStatus | null> => {
    const controller = controllerFor(root, tmux(request.primary.socket), null);
    if (controller.sessionName(request.key) !== request.primary.name ||
      !samePrimary(request.primary, await controller.ownerPrimary(request.primary.name))) return null;
    let identity: string | null = null;
    if (request.key !== "manual") {
      const evidence = readIssueEvidence(issueRuntimePaths(root, request.key));
      if (evidence === null) return null;
      identity = startIdentity(evidence.start);
    }
    const key = String(request.key);
    let current = registrations.get(key);
    const roster = (views: RegisterRequest["views"]) => views.map((view) => view.agentId).join();
    if (current !== undefined && (current.revoked || current.identity !== identity ||
      !samePrimary(current.request.primary, request.primary) || roster(current.request.views) !== roster(request.views))) {
      await revoke(current);
      current = undefined;
    }
    const created = current === undefined;
    if (current === undefined) {
      current = new Registration(request, identity, host);
      registrations.set(key, current);
    } else current.restyle(request.views);
    if (current.pages.size > 0) return current.status(created);
    // Requests made together share one launch; an automatic restore waits for a slow browser instead of opening a second tab.
    const { code } = current;
    const joined = code !== null && now() < Math.min(code.expires, code.launchedAt + (request.coalesce ? CODE_LIFETIME_MS : XTERM_READY_MS));
    if (joined) return current.status(created);
    current.code = { value: secret(), expires: now() + CODE_LIFETIME_MS, launchedAt: now() };
    return current.status(created, current.code.value);
  };

  const titled = (titles: unknown): { registration: Registration; view: View }[] => {
    const wanted = new Set(z.array(z.string()).parse(titles));
    return [...registrations.values()].flatMap((registration) => [...registration.views.values()]
      .filter((view) => wanted.has(view.spec.title)).map((view) => ({ registration, view })));
  };

  const control = async (path: string, body: unknown): Promise<unknown> => {
    const fields = z.record(z.string(), z.unknown()).parse(body);
    switch (path) {
      case "health": return { instance: record.instance, protocol: XTERM_PROTOCOL };
      case "register": return await register(registerSchema.parse(body));
      case "status": return find(fields.id)?.status(false) ?? null;
      case "release": {
        const registration = find(fields.id);
        if (registration !== undefined) await revoke(registration);
        return {};
      }
      case "titles": return titled(fields.titles).filter(({ view }) => view.verified).map(({ view }) => view.spec.title);
      case "close": {
        await Promise.all([...new Set(titled(fields.titles).map(({ registration }) => registration))].map(revoke));
        return {};
      }
      case "shutdown": {
        await Promise.all([...registrations.values()].map(revoke));
        setImmediate(() => void close());
        return {};
      }
      default: return null;
    }
  };

  const reply = (response: ServerResponse, status: number, type: string, body: string | Buffer, headers: Record<string, string> = {}): void => {
    response.writeHead(status, {
      "content-type": type, "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff",
      // xterm.js positions its rows with inline styles; no inline script is allowed.
      "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src data:; " +
        `connect-src 'self' ${origin.replace("http", "ws")}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      ...headers
    }).end(body);
  };
  const refuse = (response: ServerResponse, status: number): void => reply(response, status, "text/plain; charset=utf-8", "Not available\n");
  const page = (credential: string): Registration | undefined =>
    [...registrations.values()].find((item) => !item.revoked && sameSecret(item.credential, credential));

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    if (request.headers.host !== origin.slice("http://".length)) return refuse(response, 403);
    const [, area = "", name = "", file, ...rest] = (request.url ?? "").split("/");
    if (area === "control") {
      // Browsers always name an origin on a POST, and no page may use these routes.
      if (request.method !== "POST" || request.headers.origin !== undefined || file !== undefined) return refuse(response, 403);
      if (!sameSecret(request.headers.authorization ?? "", `Bearer ${token}`)) return refuse(response, 401);
      const result = await control(name, await readBody(request));
      return result === null ? refuse(response, 409) : reply(response, 200, "application/json", JSON.stringify(result));
    }
    if (request.method !== "GET") return refuse(response, 405);
    if (area === "launch" && file === undefined) {
      const registration = [...registrations.values()].find((item) =>
        item.code?.value != null && now() < item.code.expires && sameSecret(item.code.value, name));
      if (registration === undefined) return refuse(response, 410);
      registration.code!.value = null;
      return reply(response, 303, "text/plain; charset=utf-8", "", { location: `/page/${registration.credential}/` });
    }
    const asset = area === "page" && rest.length === 0 && file !== undefined && page(name) !== undefined && Object.hasOwn(assets, file)
      ? assets[file] : undefined;
    return asset === undefined ? refuse(response, 404) : reply(response, 200, asset.type, asset.body);
  };

  const server = createServer((request, response) => {
    // The error could quote the request, so it goes nowhere.
    handle(request, response).catch(() => response.headersSent ? response.destroy() : refuse(response, 400));
  });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES, perMessageDeflate: false });
  const alive = new WeakSet<WebSocket>();
  server.on("upgrade", (request: IncomingMessage, stream: Duplex, head: Buffer) => {
    const [, area, credential = "", kind, agentId, ...rest] = (request.url ?? "").split("/");
    const registration = area === "page" && request.headers.host === origin.slice("http://".length) && request.headers.origin === origin
      ? page(credential) : undefined;
    const view = kind === "view" && agentId !== undefined && rest.length === 0 ? registration?.views.get(agentId) : undefined;
    if (registration === undefined || (view === undefined && (kind !== "status" || agentId !== undefined))) {
      stream.on("error", () => stream.destroy());
      stream.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    sockets.handleUpgrade(request, stream, head, (socket) => {
      alive.add(socket);
      socket.on("pong", () => alive.add(socket)).on("error", () => socket.terminate());
      if (view === undefined) registration.addPage(socket);
      else registration.addView(view, socket);
    });
  });

  await new Promise<void>((resolvePromise, reject) => {
    server.once("error", reject).listen(0, "127.0.0.1", resolvePromise);
  });
  const { port } = server.address() as AddressInfo;
  origin = `http://127.0.0.1:${port}`;
  const record: DaemonRecord = { protocol: XTERM_PROTOCOL, instance: randomUUID(), pid: process.pid, port, token };

  const heartbeat = setInterval(() => {
    for (const socket of sockets.clients) {
      if (!alive.has(socket)) socket.terminate();
      else {
        alive.delete(socket);
        socket.ping();
      }
    }
  }, heartbeatMs);
  let ticks = 0;
  const poll = setInterval(() => {
    ticks += 1;
    // Without a page there is nothing to show, only the end of the session to notice.
    const occasional = ticks % 15 === 0;
    for (const [key, registration] of registrations) {
      if (registration.revoked) registrations.delete(key);
      else if (occasional || registration.pages.size > 0) void registration.sample();
    }
    if (registrations.size > 0) idleSince = now();
    // Another daemon owns this workspace, its files are gone, or nobody needs a viewer.
    if (now() - idleSince >= idleMs || (occasional && readDaemonRecord(root)?.instance !== record.instance)) void close();
  }, pollMs);

  let finish = (): void => undefined;
  const closed = new Promise<void>((resolvePromise) => { finish = resolvePromise; });
  let closing: Promise<void> | null = null;
  const close = (): Promise<void> => closing ??= (async () => {
    clearInterval(heartbeat);
    clearInterval(poll);
    removeDaemonRecord(root, record.instance);
    await Promise.all([...registrations.values()].map(revoke));
    for (const socket of sockets.clients) socket.terminate();
    server.close();
    server.closeAllConnections();
    finish();
  })();
  try {
    atomicWriteJson(root, daemonRecordPath(root), record);
  } catch (error) {
    await close();
    throw error;
  }
  return { record, close, closed };
};

/** Entry point of the hidden `coord xterm-daemon` command. Runs until shut down, replaced or idle. */
export const runXtermDaemon = async (root: string): Promise<void> => {
  const daemon = await startXtermDaemon(root);
  for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => void daemon.close());
  await daemon.closed;
};
