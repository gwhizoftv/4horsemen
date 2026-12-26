import { chmodSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import vm from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { workspaceTerminalGroup } from "../src/paths.js";
import { readStartState, type AgentConfig, type OwnerUi } from "../src/state.js";
import { runTmux, TmuxController, type OpenOwnerAgentClientsResult, type TmuxRunner } from "../src/tmux.js";
import { startXtermDaemon, tmuxClientSpawner, type PtyProcess, type PtySpawner, type XtermDaemon, type XtermDaemonOptions } from "../src/xtermDaemon.js";
import {
  callDaemon, daemonDirectory, daemonRecordPath, ensureDaemon, probePty, ptyModulePath, readDaemonRecord, repairSpawnHelper, xtermAppearance,
  xtermPageOpener, xtermThemes, type XtermOpenerDependencies
} from "../src/xtermOwnerUi.js";
import { fixture, roots } from "./support/runLoopFixture.js";

const UI: OwnerUi = { kind: "xterm", fontFamily: "Menlo", fontSize: 15 };
const agentsNamed = (...ids: string[]): AgentConfig[] => ids.map((id) => ({ id, root: `/${id}`, launcher: `start-${id}.sh`, delivery: "both" }));
const pauseFor = (ms: number) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const makeRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), "coord-xterm-"));
  roots.push(root);
  return root;
};

/** One tmux server in memory, with the clients that fake terminals attach to it. */
const fakeTmux = (primary: string, windows: readonly string[]) => {
  type Session = { name: string; id: string; window: string; temporary: boolean };
  const sessions: Session[] = [{ name: primary, id: "$0", window: "control", temporary: false }];
  const clients: { pid: number; tty: string; session: string }[] = [];
  const state = { created: "100", down: false, pane: "ready\n❯ ", next: 1, calls: [] as string[][] };
  const find = (target: string) => sessions.find((item) => [item.name, item.id].includes(target.replace(/^=/, "").replace(/:.*$/, "")));
  const on = (session: Session) => clients.filter((client) => client.session === session.name);
  const row = (session: Session) => `${session.name}:${session.id}:${sessions.length > 1 ? primary : ""}`;
  const run = (command: string[]): string => {
    const target = command[command.indexOf("-t") + 1] ?? "";
    const session = find(target);
    switch (command[0]) {
      case "list-sessions": return sessions.map((item) => `${row(item)}:${on(item).length}\n`).join("");
      case "list-windows": return windows.join("\n");
      case "list-clients": return clients.map((client) => {
        const shown = find(client.session)!;
        const prefix = command.at(-1)!.startsWith("#{client_pid}") ? `${client.pid}:@${windows.indexOf(shown.window) + 1}:` : "";
        return `${prefix}${client.tty}:${row(shown)}:${shown.window}\n`;
      }).join("");
      case "new-session": {
        const id = `$${state.next++}`;
        sessions.push({ name: command[command.indexOf("-s") + 1]!, id, window: "control", temporary: false });
        return `${id}\n`;
      }
      case "display-message": {
        if (command.at(-1)!.includes("socket_path")) return session ? `${session.name}:${session.id}:${state.created}:/private/sock\n` : ":::/private/sock\n";
        if (command.at(-1)!.includes("pane_dead")) return `${primary}:0:${target.split(":=")[1]!.replace(".0", "")}\n`;
        return session ? `${session.id}:${on(session).length}:${session.window}\n` : "";
      }
      case "if-shell": {
        if (session === undefined) return "";
        const select = command.slice(5).find((text) => text.startsWith("select-window"));
        const sole = command[4]!.includes("session_attached_list");
        const clear = sole ? on(session).length === 1 && command[4]!.includes(on(session)[0]!.tty) : on(session).length === 0;
        if (select !== undefined && clear) session.window = select.split(":=")[1]!;
        if (command.some((text) => text.includes("kill-session")) && on(session).length === 0) sessions.splice(sessions.indexOf(session), 1);
        return "";
      }
      case "set-option":
        if (session !== undefined && command.at(-2) === "destroy-unattached") session.temporary = command.at(-1) === "on";
        return "";
      case "capture-pane": return state.pane;
      default: return "";
    }
  };
  const runner: TmuxRunner = async (args) => {
    state.calls.push([...args]);
    if (state.down) return { exitCode: 1, stdout: "", stderr: "tmux is busy" };
    const commands: string[][] = [[]];
    for (const arg of args) {
      if (arg === ";") commands.push([]);
      else commands.at(-1)!.push(arg);
    }
    return { exitCode: 0, stdout: commands.map(run).join(""), stderr: "" };
  };
  const leave = (pid: number): void => {
    const index = clients.findIndex((client) => client.pid === pid);
    if (index < 0) return;
    const session = find(clients.splice(index, 1)[0]!.session);
    if (session?.temporary === true && on(session).length === 0) sessions.splice(sessions.indexOf(session), 1);
  };
  return { runner, sessions, clients, state, find, leave, names: () => sessions.map((item) => item.name) };
};
type FakeTmux = ReturnType<typeof fakeTmux>;

class FakePty implements PtyProcess {
  static next = 5_000;
  readonly pid = FakePty.next++;
  readonly typed: string[] = [];
  readonly sizes: string[] = [];
  gone = false;
  private data: (chunk: Buffer) => void = () => undefined;
  private exit = (): void => undefined;
  constructor(readonly args: readonly string[], size: { cols: number; rows: number }, private readonly tmux: FakeTmux) {
    this.sizes.push(`${size.cols}x${size.rows}`);
  }
  onData(listener: (data: Buffer) => void): void { this.data = listener; }
  onExit(listener: () => void): void { this.exit = listener; }
  write(data: Buffer): void { this.typed.push(data.toString()); }
  resize(cols: number, rows: number): void { this.sizes.push(`${cols}x${rows}`); }
  pause(): void { /* the test browser is never behind */ }
  resume(): void { /* the test browser is never behind */ }
  kill(): void { this.end(); }
  emit(text: string): void { this.data(Buffer.from(text)); }
  attach(): void { this.tmux.clients.push({ pid: this.pid, tty: `/dev/fake${this.pid}`, session: this.args.at(-1)!.slice(1) }); }
  end(): void {
    if (this.gone) return;
    this.gone = true;
    this.tmux.leave(this.pid);
    queueMicrotask(() => this.exit());
  }
}

/** A browser reduced to what coord can see of it: the launch request, the page socket and one socket per agent. */
const openPage = async (url: string) => {
  const redirect = await fetch(url, { redirect: "manual" });
  if (redirect.status !== 303) return null;
  const origin = new URL(url).origin;
  const path = redirect.headers.get("location")!;
  const messages: { type: string; [key: string]: unknown }[] = [];
  const closed: number[] = [];
  const socket = (name: string) => new WebSocket(`${origin.replace("http", "ws")}${path}${name}`, { origin });
  const ws = socket("status");
  ws.on("message", (data) => {
    const message = JSON.parse(String(data)) as { type: string };
    messages.push(message);
    if (message.type === "page") ws.send(JSON.stringify({ type: "ready" }));
  });
  ws.on("close", (code) => closed.push(code));
  cleanups.push(async () => ws.terminate());
  const view = (id: string) => {
    const seen = { states: [] as string[], reasons: [] as string[], text: "", closed: 0, ws: socket(`view/${id}`) };
    seen.ws.on("message", (data, binary) => {
      if (binary) {
        seen.text += String(data);
        return;
      }
      const { state, reason } = JSON.parse(String(data)) as { state: string; reason: string };
      seen.states.push(state);
      seen.reasons.push(reason);
    });
    seen.ws.on("open", () => seen.ws.send(JSON.stringify({ type: "resize", cols: 90, rows: 30 })));
    seen.ws.on("close", (code) => { seen.closed = code; });
    return Object.assign(seen, { last: () => seen.states.at(-1), type: (text: string) => seen.ws.send(Buffer.from(text)) });
  };
  return { url: `${origin}${path}`, origin, path, messages, closed, view, ws,
    latest: (type: string) => messages.filter((message) => message.type === type).at(-1) };
};
type Page = NonNullable<Awaited<ReturnType<typeof openPage>>>;

const start = async (root: string, options: XtermDaemonOptions): Promise<XtermDaemon> => {
  mkdirSync(daemonDirectory(root), { mode: 0o700, recursive: true });
  const daemon = await startXtermDaemon(root, { pollMs: 25, ...options });
  cleanups.push(() => daemon.close());
  return daemon;
};

/** A manual workspace whose browser the test plays, on a fake tmux server and fake terminals. */
const harness = async (options: { ids?: string[]; spawn?: (pty: FakePty) => void; daemon?: XtermDaemonOptions; deps?: XtermOpenerDependencies } = {}) => {
  const root = makeRoot();
  const agents = agentsNamed(...options.ids ?? ["claude", "codex"]);
  const session = `coord-manual-${workspaceTerminalGroup(root)}`;
  const tmux = fakeTmux(session, ["control", ...agents.map((agent) => agent.id)]);
  const ptys: FakePty[] = [];
  const spawnPty: PtySpawner = (args, size) => {
    const pty = new FakePty(args, size, tmux);
    ptys.push(pty);
    (options.spawn ?? ((made) => made.attach()))(pty);
    return pty;
  };
  const daemon = await start(root, { spawnPty, tmux: () => tmux.runner, ...options.daemon });
  const urls: string[] = [];
  const pages: Page[] = [];
  const views: Record<string, ReturnType<Page["view"]>> = {};
  const browse = async (url: string): Promise<void> => {
    urls.push(url);
    const page = await openPage(url);
    if (page === null) return;
    pages.push(page);
    for (const { id } of agents) views[id] = page.view(id);
  };
  const controllerWith = (ui: OwnerUi, deps: XtermOpenerDependencies = {}) => new TmuxController(tmux.runner, null,
    xtermPageOpener(root, ui, { daemon: async () => daemon.record, open: browse, ...deps }), null, undefined, workspaceTerminalGroup(root), null, null, "xterm");
  const controller = controllerWith(UI, options.deps);
  const attach = (extra: { coalesce?: boolean; assertAuthority?: () => void } = {}): Promise<OpenOwnerAgentClientsResult> =>
    controller.openOwnerAgentClients("manual", agents, extra);
  const link = (id: string) => `${session}-_xterm-${id}`;
  const closeViews = (...ids: string[]) => callDaemon(daemon.record, { path: "close", body: { titles: ids.map((id) => `${session}/${id}`) } });
  return { root, agents, session, tmux, ptys, daemon, urls, pages, views, browse, attach, link, closeViews, controllerWith,
    on: (id: string) => ptys.filter((pty) => pty.args.at(-1) === `=${link(id)}`) };
};

const raw = (port: number, path: string, headers: Record<string, string>, method = "GET", body = ""): Promise<number> =>
  new Promise((resolvePromise, reject) => {
    httpRequest({ host: "127.0.0.1", port, path, method, headers }, (response) => {
      response.resume();
      response.on("end", () => resolvePromise(response.statusCode!));
    }).on("error", reject).end(body);
  });
const upgrade = (url: string, origin?: string): Promise<number> => new Promise((resolvePromise) => {
  const socket = new WebSocket(url, origin === undefined ? {} : { origin });
  socket.on("open", () => { socket.terminate(); resolvePromise(101); });
  socket.on("unexpected-response", (_request, response) => { response.resume(); socket.terminate(); resolvePromise(response.statusCode!); });
  socket.on("error", () => undefined);
});
const launchStatus = async (url: string) => (await fetch(url, { redirect: "manual" })).status;

describe("opening a page", () => {
  it("shows every agent in one page, each on a terminal and link of its own", async () => {
    const h = await harness();
    // Two commands at once share one browser launch.
    const both = await Promise.all([h.attach(), h.attach()]);
    expect(both.map((result) => result.status)).toEqual(["opened", "opened"]);
    expect(h.urls).toHaveLength(1);
    expect(await h.attach()).toEqual({ status: "already-open", count: 2 });
    expect(h.urls).toHaveLength(1);
    expect(h.tmux.names().sort()).toEqual([h.session, h.link("claude"), h.link("codex")].sort());
    expect(h.pages[0]!.latest("page")).toMatchObject({ title: "coord manual", agents: [
      { id: "claude", fontFamily: "Menlo", fontSize: 15 }, { id: "codex", fontFamily: "Menlo", fontSize: 15 }] });

    // Size, output and input belong to one agent.
    h.views.claude!.ws.send(JSON.stringify({ type: "resize", cols: 120, rows: 40 }));
    h.views.claude!.ws.send(JSON.stringify({ type: "resize", cols: 1e9, rows: 40 }));
    h.views.claude!.type("hi");
    h.on("codex")[0]!.emit("from codex");
    await expect.poll(() => [h.on("claude")[0]!.sizes, h.on("claude")[0]!.typed.join(""), h.views.codex!.text])
      .toEqual([["90x30", "120x40"], "hi", "from codex"]);
    expect(h.on("codex")[0]!).toMatchObject({ sizes: ["90x30"], typed: [] });
    expect(h.views.claude!.text).toBe("");

    // Neither the terminals' arguments nor tmux ever carry a credential.
    const secrets = [h.daemon.record.token, new URL(h.urls[0]!).pathname.split("/")[2]!, h.pages[0]!.path.split("/")[2]!];
    const argv = JSON.stringify([h.ptys.map((pty) => pty.args), h.tmux.state.calls]);
    for (const secret of secrets) {
      expect(secret).toMatch(/^[a-f0-9]{64}$/);
      expect(argv).not.toContain(secret);
    }
    expect(h.on("claude")[0]!.args).toEqual(["-S", "/private/sock", "attach-session", "-t", `=${h.link("claude")}`]);

    // Closing the page ends its clients and links, and nothing else. Attaching again opens a fresh one.
    for (const view of Object.values(h.views)) view.ws.close();
    h.pages[0]!.ws.close();
    await expect.poll(() => h.tmux.names()).toEqual([h.session]);
    expect(h.ptys.every((pty) => pty.gone)).toBe(true);
    expect(await h.attach()).toEqual({ status: "opened", count: 2 });
    expect(h.urls).toHaveLength(2);
  });

  it("restyles an open page instead of opening another", async () => {
    const h = await harness();
    await h.attach();
    const themed = h.agents.map((agent) => agent.id === "codex" ? { ...agent, xterm: { theme: "Ocean" as const } } : agent);
    expect(await h.controllerWith({ ...UI, fontSize: 20 }).openOwnerAgentClients("manual", themed)).toEqual({ status: "already-open", count: 2 });
    await expect.poll(() => h.pages[0]!.latest("page")).toMatchObject({ agents: [{ fontSize: 20 }, { fontSize: 20, theme: xtermThemes().Ocean }] });
    expect(h.urls).toHaveLength(1);
  });

  it("reports a slow browser at five seconds, still lets it in, and opens another only when asked", async () => {
    let clock = Date.now();
    const opened: string[] = [];
    const h = await harness({ daemon: { now: () => clock },
      deps: { now: () => clock, sleep: async (ms) => { clock += ms; }, open: async (url) => { opened.push(url); } } });
    const slow = { status: "failed", error: expect.stringContaining("claude, codex: the browser page did not connect within 5 seconds"),
      commands: [expect.stringContaining("_fallback-claude"), expect.stringContaining("_fallback-codex")] };
    const began = clock;
    expect(await h.attach()).toEqual(slow);
    expect(clock - began).toBeLessThan(5_500);
    // An automatic restore waits for the same tab; the owner's own retry opens another.
    expect(await h.attach({ coalesce: true })).toEqual(slow);
    expect(opened).toHaveLength(1);
    expect(await h.attach()).toEqual(slow);
    expect(opened).toHaveLength(2);
    expect(await launchStatus(opened[0]!)).toBe(410);
    // The late page works, once.
    await h.browse(opened[1]!);
    await expect.poll(() => h.views.codex!.last()).toBe("live");
    await expect.poll(() => h.views.claude!.last()).toBe("live");
    expect(await launchStatus(opened[1]!)).toBe(410);
    expect(await h.attach()).toEqual({ status: "already-open", count: 2 });
    // A code nobody used stops working after a minute.
    for (const view of Object.values(h.views)) view.ws.close();
    h.pages[0]!.ws.close();
    await expect.poll(() => h.tmux.names()).toEqual([h.session]);
    await h.attach();
    expect(opened).toHaveLength(3);
    clock += 60_001;
    expect(await launchStatus(opened[2]!)).toBe(410);
  });

  it("withdraws the page when no browser can open it or the command loses its authority", async () => {
    const urls: string[] = [];
    let fails = true;
    const h = await harness({ deps: { open: async (url) => {
      urls.push(url);
      if (fails) throw new Error("xdg-open is not available");
    } } });
    expect(await h.attach()).toMatchObject({ status: "failed", error: "claude, codex: xdg-open is not available", commands: [expect.any(String), expect.any(String)] });
    expect(await launchStatus(urls[0]!)).toBe(410);
    fails = false;
    await expect(h.attach({ assertAuthority: () => { if (urls.length > 1) throw new Error("another coordinator took over"); } })).rejects.toThrow("took over");
    expect(await launchStatus(urls[1]!)).toBe(410);
    expect(h.ptys).toEqual([]);
  });
});

it("serves a page only to the browser holding its credential", async () => {
  let clock = Date.now();
  const h = await harness({ daemon: { now: () => clock } });
  await h.attach();
  const { record } = h.daemon;
  const page = h.pages[0]!;
  expect(statSync(daemonRecordPath(h.root)).mode & 0o777).toBe(0o600);
  expect(statSync(daemonDirectory(h.root)).mode & 0o777).toBe(0o700);
  const host = `127.0.0.1:${record.port}`;
  const auth = { host, authorization: `Bearer ${record.token}` };
  const get = (path: string, headers: Record<string, string> = { host }) => raw(record.port, path, headers);
  const post = (path: string, headers: Record<string, string>) => raw(record.port, path, headers, "POST", "{}");
  // Control: the token, a loopback Host and no browser Origin.
  expect(await post("/control/health", auth)).toBe(200);
  expect(await post("/control/health", { host })).toBe(401);
  expect(await post("/control/health", { host, authorization: `Bearer ${"0".repeat(64)}` })).toBe(401);
  expect(await post("/control/health", { ...auth, origin: page.origin })).toBe(403);
  expect(await post("/control/health", { ...auth, host: `evil.example:${record.port}` })).toBe(403);
  expect(await get("/control/health", auth)).toBe(403);
  expect(await post("/control/unknown", auth)).toBe(409);
  // Pages: the credential in the path, by the exact file name.
  const served = await fetch(page.url);
  expect(served.status).toBe(200);
  expect(served.headers.get("content-security-policy")).toMatch(/default-src 'none'; script-src 'self';.*frame-ancestors 'none'/);
  expect(served.headers.get("cache-control")).toBe("no-store");
  expect(served.headers.get("referrer-policy")).toBe("no-referrer");
  for (const file of ["client.js", "client.css", "xterm.js", "xterm.css", "addon-fit.js"]) expect(await get(`${page.path}${file}`), file).toBe(200);
  for (const path of ["/", "/page/", `/page/${"0".repeat(64)}/`, page.path.slice(0, -1), `${page.path}themes.json`, `${page.path}../client.js`,
    `${page.path}constructor`, `${page.path}%2e%2e/package.json`, `${page.path}client.js/x`]) expect(await get(path), path).toBe(404);
  expect(await get(page.path, { host: "localhost" })).toBe(403);
  expect(await post(page.path, { host })).toBe(405);
  for (const path of ["/launch/", "/launch/x", `/launch/${"0".repeat(64)}`]) expect(await get(path), path).toBe(410);
  // Sockets: this page's origin, and only its own agents.
  const ws = `ws://${host}${page.path}`;
  expect(await upgrade(`${ws}status`, page.origin)).toBe(101);
  for (const [url, origin] of [[`${ws}status`, undefined], [`${ws}status`, "http://evil.example"], [`${ws}status`, `http://localhost:${record.port}`],
    [`${ws}view/grok`, page.origin], [`${ws}view/claude/x`, page.origin], [`${ws}view`, page.origin], [`ws://${host}/page/${"0".repeat(64)}/status`, page.origin]] as const) {
    expect(await upgrade(url, origin), url).toBe(403);
  }
  // Revoking closes everything the credential could reach.
  await h.closeViews("claude");
  await expect.poll(() => [page.closed, h.views.claude!.closed, h.views.codex!.closed]).toEqual([[4001], 4001, 4001]);
  expect([await get(page.path), await upgrade(`${ws}status`, page.origin)]).toEqual([404, 403]);
  expect(h.tmux.names()).toEqual([h.session]);
  await expect(callDaemon({ ...record, token: "0".repeat(64) }, { path: "health" })).rejects.toThrow(/^the browser daemon refused health \(401\)$/);
  // With nothing left to show it stops by itself.
  clock += 300_001;
  await h.daemon.closed;
  expect(existsSync(daemonRecordPath(h.root))).toBe(false);
});

describe("a terminal that is not safe to type into", () => {
  it("returns to its own agent after a click on tmux's status bar and never replays what was typed meanwhile", async () => {
    const h = await harness();
    await h.attach();
    const [claude] = h.on("claude");
    h.tmux.find(h.link("claude"))!.window = "codex";
    h.views.claude!.type("lost");
    await expect.poll(() => h.views.claude!.states.slice(-2)).toEqual(["reconnecting", "live"]);
    expect(h.tmux.find(h.link("claude"))!.window).toBe("claude");
    h.views.claude!.type("kept");
    await expect.poll(() => claude!.typed.join("")).toBe("kept");
    // The same client was moved back: nothing was restarted, and the other tab never noticed.
    expect(h.on("claude")).toHaveLength(1);
    expect(h.views.codex!.states.filter((state) => state !== "connecting")).toEqual(["live"]);
    expect(h.on("codex")[0]!.typed).toEqual([]);
  });

  it("leaves a link another client is using alone and takes it back once that client leaves", async () => {
    const h = await harness();
    await h.attach();
    const [first] = h.on("claude");
    h.tmux.clients.push({ pid: 1, tty: "/dev/owner", session: h.link("claude") });
    h.tmux.find(h.link("claude"))!.window = "codex";
    h.views.claude!.type("lost");
    await expect.poll(() => h.views.claude!.reasons.at(-1)).toContain("another tmux client is using this browser link");
    expect(h.tmux.find(h.link("claude"))!.window).toBe("codex");
    expect(first).toMatchObject({ gone: true, typed: [] });
    expect(h.views.codex!.last()).toBe("live");
    h.tmux.leave(1);
    await expect.poll(() => h.views.claude!.last()).toBe("live");
    expect(h.tmux.find(h.link("claude"))!.window).toBe("claude");
    h.views.claude!.type("kept");
    await expect.poll(() => h.on("claude").at(-1)!.typed.join("")).toBe("kept");
  });

  it("replaces a client that ends or shows an error before it is ready, without touching its peer", async () => {
    let failures = 2;
    const h = await harness({ spawn: (pty) => {
      if (pty.args.at(-1)!.endsWith("codex") && failures-- > 0) {
        queueMicrotask(() => { pty.emit("open terminal failed\r\n"); pty.end(); });
      } else pty.attach();
    } });
    expect(await h.attach()).toEqual({ status: "opened", count: 2 });
    expect(h.on("codex")).toHaveLength(3);
    // A failed client's own output never appears as if it were the agent's.
    expect(h.views.codex!.text).toBe("");
    expect(h.views.codex!.reasons.join("\n")).toContain("its tmux client exited before it attached");
    h.on("codex").at(-1)!.end();
    await expect.poll(() => h.on("codex").length).toBe(4);
    await expect.poll(() => h.views.codex!.last()).toBe("live");
    expect(h.on("claude")).toHaveLength(1);
    expect(h.tmux.names().sort()).toEqual([h.session, h.link("claude"), h.link("codex")].sort());
  });

  it("says why a terminal cannot start and prints a command that avoids it", async () => {
    let clock = Date.now();
    const h = await harness({ ids: ["codex"], spawn: () => { throw new Error("posix_spawnp failed."); },
      deps: { now: () => clock, sleep: async (ms) => { clock += ms * 5; await pauseFor(10); } } });
    expect(await h.attach()).toEqual({ status: "failed", error: expect.stringMatching(/^codex: posix_spawnp failed\./), commands: [expect.stringContaining("_fallback-codex")] });
    await h.closeViews("codex");
    expect(h.tmux.names()).toEqual([h.session]);
  });

  it("hands an agent to the second tab when the first one closes", async () => {
    const h = await harness({ ids: ["claude"] });
    await h.attach();
    const second = h.pages[0]!.view("claude");
    await expect.poll(() => second.last()).toBe("waiting");
    second.type("not yet");
    h.views.claude!.ws.close();
    await expect.poll(() => second.last()).toBe("live");
    second.type("now");
    await expect.poll(() => h.on("claude").at(-1)!.typed.join("")).toBe("now");
    expect(h.on("claude").map((pty) => pty.gone)).toEqual([true, false]);
  });

  it("closes the page for a replaced session but not for a tmux call that failed", async () => {
    const h = await harness();
    await h.attach();
    h.tmux.state.down = true;
    h.views.claude!.type("lost");
    await pauseFor(100);
    expect(h.pages[0]!.closed).toEqual([]);
    h.tmux.state.down = false;
    await expect.poll(() => h.views.claude!.last()).toBe("live");
    h.tmux.state.created = "200";
    await expect.poll(() => [h.pages[0]!.closed, h.views.claude!.closed]).toEqual([[4001], 4001]);
    expect(h.ptys.every((pty) => pty.gone)).toBe(true);
    expect(h.ptys.flatMap((pty) => pty.typed)).toEqual([]);
  });

  it("stops a reconnect in progress when the views are closed", async () => {
    let block = false;
    const h = await harness({ ids: ["claude"], spawn: (pty) => { if (!block) pty.attach(); } });
    await h.attach();
    block = true;
    h.on("claude")[0]!.end();
    await expect.poll(() => h.on("claude").length).toBe(2);
    await h.closeViews("claude");
    expect(h.ptys.every((pty) => pty.gone)).toBe(true);
    expect(h.tmux.names()).toEqual([h.session]);
    await pauseFor(100);
    expect(h.on("claude")).toHaveLength(2);
  });
});

it("tells the page what an issue needs, and withdraws it when the issue is started again", async () => {
  const { root, paths } = fixture();
  const tmux = fakeTmux("coord-1", ["control", "claude", "codex"]);
  const daemon = await start(root, { tmux: () => tmux.runner, spawnPty: (args, size) => {
    const pty = new FakePty(args, size, tmux);
    pty.attach();
    return pty;
  } });
  const pages: Page[] = [];
  const opener = xtermPageOpener(root, UI, { daemon: async () => daemon.record, open: async (url) => {
    const page = (await openPage(url))!;
    pages.push(page);
    for (const id of ["claude", "codex"]) page.view(id);
  } });
  const controller = new TmuxController(tmux.runner, null, opener, null, undefined, null, null, null, "xterm");
  expect(await controller.openOwnerAgentClients(1, agentsNamed("claude", "codex"))).toEqual({ status: "opened", count: 2 });
  await expect.poll(() => pages[0]!.latest("status")).toMatchObject({ entries: [], agents: [{ id: "claude", state: "unknown" }, { id: "codex", state: "unknown" }] });
  tmux.state.pane = "Do you want to proceed?\n❯ 1. Yes\n  2. No\n";
  await expect.poll(() => pages[0]!.latest("status")).toMatchObject({ entries: [{ agent: "claude", reason: "blocked-permission" }, { agent: "codex" }],
    agents: [{ state: "blocked-permission" }, { state: "blocked-permission" }] });
  // Unchanged status is not repeated.
  const sent = pages[0]!.messages.length;
  await pauseFor(100);
  expect(pages[0]!.messages).toHaveLength(sent);
  writeFileSync(paths.start, JSON.stringify({ ...readStartState(paths), createdAt: "2027-01-01T00:00:00.000Z" }));
  await expect.poll(() => pages[0]!.closed).toEqual([4001]);
  await expect.poll(() => tmux.names()).toEqual(["coord-1"]);
});

describe("finding the workspace's daemon", () => {
  const inProcess = (starts: string[]) => (root: string) => {
    starts.push(root);
    void start(root, { tmux: () => fakeTmux("none", []).runner });
    return { failed: new Promise<string>(() => undefined) };
  };

  it("starts one daemon however many commands ask, and reuses it", async () => {
    const root = makeRoot();
    const starts: string[] = [];
    const [one, two] = await Promise.all([ensureDaemon(root, inProcess(starts)), ensureDaemon(root, inProcess(starts))]);
    expect(two).toEqual(one);
    expect(await ensureDaemon(root, inProcess(starts))).toEqual(one);
    expect(starts).toEqual([root]);
    expect(readDaemonRecord(root)).toEqual(one);
    expect(existsSync(join(daemonDirectory(root), "start.lock"))).toBe(false);
  });

  it("replaces a record that names no live daemon and never trusts a shared one", async () => {
    const root = makeRoot();
    const starts: string[] = [];
    const first = await ensureDaemon(root, inProcess(starts));
    const path = daemonRecordPath(root);
    const stale = { ...first, instance: "99999999-9999-4999-8999-999999999999", token: "0".repeat(64) };
    writeFileSync(path, JSON.stringify(stale), { mode: 0o600 });
    // Something else answers on that port, so the record is stale whatever process it names.
    const second = await ensureDaemon(root, inProcess(starts));
    expect(second.instance).not.toBe(stale.instance);
    expect(starts).toHaveLength(2);
    const good = readFileSync(path);
    for (const spoil of [() => chmodSync(path, 0o644), () => chmodSync(daemonDirectory(root), 0o755), () => writeFileSync(path, "{"), () => {
      const real = join(root, "elsewhere.json");
      writeFileSync(real, good, { mode: 0o600 });
      rmSync(path);
      symlinkSync(real, path);
    }]) {
      expect(readDaemonRecord(root)).toEqual(second);
      spoil();
      expect(readDaemonRecord(root)).toBeNull();
      rmSync(path);
      chmodSync(daemonDirectory(root), 0o700);
      writeFileSync(path, good, { mode: 0o600 });
    }
  });

  it("reports a daemon that dies at once and can be started again", async () => {
    const root = makeRoot();
    await expect(ensureDaemon(root, () => ({ failed: Promise.resolve("stopped at startup (exit 1)") }))).rejects.toThrow("the browser daemon stopped at startup (exit 1)");
    expect(existsSync(join(daemonDirectory(root), "start.lock"))).toBe(false);
    expect((await ensureDaemon(root, inProcess([]))).port).toBeGreaterThan(0);
  });
});

it("picks each agent's look from its own setting, its Terminal profile, then its vendor", () => {
  const codex = agentsNamed("codex")[0]!;
  const look = (extra: Partial<AgentConfig>) => xtermAppearance({ ...codex, ...extra }, UI);
  const vendor = look({}).theme;
  expect(Object.keys(xtermThemes())).toContain(vendor);
  expect(look({ terminalProfile: "Ocean" })).toEqual({ theme: "Ocean", fontFamily: "Menlo", fontSize: 15 });
  expect(look({ terminalProfile: "My own profile" }).theme).toBe(vendor);
  expect(look({ terminalProfile: "Ocean", xterm: { theme: "Grass", fontSize: 9 } })).toEqual({ theme: "Grass", fontFamily: "Menlo", fontSize: 9 });
});

describe("node-pty's helper", () => {
  const packageWith = (mode: number, version = "1.1.0") => {
    const root = makeRoot();
    const native = join(root, "node-pty", "prebuilds", `${process.platform}-${process.arch}`);
    const module = join(root, "node-pty", "lib", "index.js");
    const helper = join(native, "spawn-helper");
    mkdirSync(native, { recursive: true });
    mkdirSync(dirname(module));
    writeFileSync(join(root, "node-pty", "package.json"), JSON.stringify({ name: "node-pty", version }));
    writeFileSync(module, "");
    writeFileSync(join(native, "pty.node"), "");
    writeFileSync(helper, "helper", { mode });
    return { helper, root, module };
  };

  it("makes only this checkout's copy executable", () => {
    const { helper, root, module } = packageWith(0o644);
    linkSync(helper, join(root, "shared-store-copy"));
    expect(repairSpawnHelper(module, "linux")).toBe("ok");
    expect(statSync(helper).mode & 0o111).toBe(0);
    expect(repairSpawnHelper(module, "darwin")).toBe("repaired");
    expect(statSync(helper).mode & 0o777).toBe(0o744);
    expect(readFileSync(helper, "utf8")).toBe("helper");
    // pnpm's store holds the same file, and other projects use it.
    expect(statSync(join(root, "shared-store-copy")).mode & 0o777).toBe(0o644);
    expect(repairSpawnHelper(module, "darwin")).toBe("ok");
  });

  it("leaves an unknown version and an unexpected file alone", () => {
    const other = packageWith(0o644, "1.2.0");
    expect(repairSpawnHelper(other.module, "darwin")).toBe("ok");
    expect(statSync(other.helper).mode & 0o111).toBe(0);
    const linked = packageWith(0o644);
    rmSync(linked.helper);
    symlinkSync("/usr/bin/true", linked.helper);
    expect(repairSpawnHelper(linked.module, "darwin")).toBe("unsafe");
    expect(repairSpawnHelper(null, "darwin")).toBe("ok");
  });

  it("tells a package that is absent, broken or unable to start a terminal from one that works", () => {
    expect(probePty(null)).toBe("missing");
    const fake = (body: string) => {
      const { module } = packageWith(0o755);
      writeFileSync(module, body);
      return probePty(module);
    };
    expect(fake("throw new Error('wrong ABI')")).toBe("import");
    expect(fake("exports.spawn=()=>{throw new Error('posix_spawnp failed.')}")).toBe("spawn");
    expect(fake("exports.spawn=()=>({onExit:(f)=>f({exitCode:1})})")).toBe("exit");
    expect(fake("exports.spawn=()=>({onExit:(f)=>f({exitCode:0})})")).toBe("ok");
  });
});

/** The installed node-pty, copied so that repairing its helper cannot change this checkout. */
const privatePty = (): string | null => {
  const installed = ptyModulePath();
  if (installed === null) return null;
  const copy = mkdtempSync(join(tmpdir(), "coord-node-pty-"));
  process.once("exit", () => rmSync(copy, { recursive: true, force: true }));
  const source = realpathSync(dirname(dirname(installed)));
  for (const part of ["package.json", "lib", "build", `prebuilds/${process.platform}-${process.arch}`]) {
    if (existsSync(join(source, part))) cpSync(join(source, part), join(copy, part), { recursive: true });
  }
  const module = join(copy, "lib", "index.js");
  repairSpawnHelper(module);
  return module;
};
const ptyModule = privatePty();
const tmuxInstalled = await runTmux(["-V"]).then((result) => result.exitCode === 0, () => false);

describe.skipIf(!tmuxInstalled || probePty(ptyModule) !== "ok")("a real terminal on a private tmux server", () => {
  it("types only into the agent it shows, survives a window switch, and leaves the agents running", async () => {
    const root = makeRoot();
    const env = { ...process.env };
    delete env.TMUX;
    delete env.TMUX_PANE;
    // A short path, because the name of a Unix socket has a small limit.
    const socket = join(mkdtempSync("/tmp/coord-x-"), "s");
    roots.push(dirname(socket));
    const runner: TmuxRunner = (args, input, _env, signal) => runTmux(["-S", socket, "-f", "/dev/null", ...args], input, env, signal);
    cleanups.push(() => runner(["kill-server"]));
    const agents = ["claude", "codex"].map((id): AgentConfig => {
      writeFileSync(join(root, `start-${id}.sh`), `#!/bin/sh\necho "this is ${id}"\nexec cat > '${join(root, `${id}.in`)}'\n`, { mode: 0o700 });
      return { id, root, launcher: `start-${id}.sh`, delivery: "both" };
    });
    const daemon = await start(root, { spawnPty: tmuxClientSpawner(ptyModule!), pollMs: 100 });
    const views: Record<string, ReturnType<Page["view"]>> = {};
    const pages: Page[] = [];
    const controller = new TmuxController(runner, null, xtermPageOpener(root, UI, { daemon: async () => daemon.record, open: async (url) => {
      const page = (await openPage(url))!;
      pages.push(page);
      for (const { id } of agents) views[id] = page.view(id);
    } }), null, undefined, workspaceTerminalGroup(root), null, null, "xterm");
    await controller.ensureSession("manual", agents);
    const session = controller.sessionName("manual");
    const lines = async (...args: string[]) => (await runner(args)).stdout.trim().split("\n").sort();
    const panes = () => lines("list-panes", "-s", "-t", `=${session}:`, "-F", "#{pane_id} #{pane_pid} #{pane_dead}");
    const before = await panes();
    const input = (id: string) => existsSync(join(root, `${id}.in`)) ? readFileSync(join(root, `${id}.in`), "utf8") : "";
    expect(await controller.openOwnerAgentClients("manual", agents)).toEqual({ status: "opened", count: 2 });
    await expect.poll(() => views.claude!.text).toContain("this is claude");
    expect(views.claude!.text).not.toContain("this is codex");
    views.claude!.type("héllo\r");
    await expect.poll(() => input("claude")).toBe("héllo\n");

    await runner(["select-window", "-t", `=${session}-_xterm-claude:=codex`]);
    views.claude!.type("lost\r");
    await expect.poll(() => views.claude!.states.slice(-2)).toEqual(["reconnecting", "live"]);
    expect(await lines("list-clients", "-F", "#{session_name} #{window_name}"))
      .toEqual([`${session}-_xterm-claude claude`, `${session}-_xterm-codex codex`]);
    views.claude!.type("again\r");
    await expect.poll(() => input("claude")).toBe("héllo\nagain\n");
    expect(input("codex")).toBe("");

    await daemon.close();
    expect(await lines("list-sessions", "-F", "#{session_name}")).toEqual([session]);
    expect(await panes()).toEqual(before);
    await expect.poll(() => pages[0]!.closed).toEqual([4001]);
  });
});

/** Just enough of a browser to run the served script. Markup is never parsed, so a label cannot become an element. */
const fakeBrowser = (stored = new Map<string, string>()) => {
  class Node {
    [key: string]: unknown;
    children: (Node | string)[] = [];
    attributes: Record<string, string> = {};
    dataset: Record<string, string> = {};
    style: Record<string, string> = {};
    listeners: Record<string, (event: object) => void> = {};
    hidden = false;
    textContent = "";
    constructor(readonly tag: string) {}
    append(...nodes: (Node | string)[]): void { this.children.push(...nodes); }
    replaceChildren(...nodes: (Node | string)[]): void { this.children = nodes; }
    setAttribute(name: string, value: string): void { this.attributes[name] = value; }
    addEventListener(name: string, listener: (event: object) => void): void { this.listeners[name] = listener; }
    focus(): void { page.focused = this; }
    set innerHTML(_value: string) { throw new Error("the page must not parse markup"); }
    /** What a reader sees. */
    get text(): string { return this.textContent + this.children.map((child) => typeof child === "string" ? child : child.text).join(" "); }
  }
  class Socket {
    static all: Socket[] = [];
    sent: unknown[] = [];
    binaryType = "";
    onopen = (): void => undefined;
    onmessage: (event: { data: unknown }) => void = () => undefined;
    onclose: (event: { code: number }) => void = () => undefined;
    readonly name: string;
    constructor(readonly url: string) { this.name = url.split("/page/x/")[1]!; Socket.all.push(this); }
    send(data: unknown): void { this.sent.push(data); }
    receive(message: object): void { this.onmessage({ data: JSON.stringify(message) }); }
  }
  class Terminal {
    static all: Terminal[] = [];
    written: string[] = [];
    resets = 0;
    selection = "";
    cols = 80;
    rows = 24;
    data: (text: string) => void = () => undefined;
    binary: (text: string) => void = () => undefined;
    key: (event: object) => boolean = () => true;
    constructor(readonly options: Record<string, unknown>) { Terminal.all.push(this); }
    loadAddon(): void { /* the fake fit addon needs no terminal */ }
    open(): void { /* nothing is drawn */ }
    focus(): void { page.focused = this; }
    reset(): void { this.resets += 1; }
    write(bytes: Uint8Array): void { this.written.push(Buffer.from(bytes).toString()); }
    onData(listener: (text: string) => void): void { this.data = listener; }
    onBinary(listener: (text: string) => void): void { this.binary = listener; }
    attachCustomKeyEventHandler(listener: (event: object) => boolean): void { this.key = listener; }
    hasSelection(): boolean { return this.selection !== ""; }
    getSelection(): string { return this.selection; }
  }
  class Notification {
    static permission = "default";
    static answer = "granted";
    static shown: { title: string; body: string; tag: string; onclick?: () => void }[] = [];
    static async requestPermission(): Promise<string> { return Notification.permission = Notification.answer; }
    constructor(title: string, { body, tag }: { body: string; tag: string }) {
      const alert = { title, body, tag };
      Notification.shown.push(alert);
      return alert as unknown as Notification;
    }
  }
  const nodes = new Map<string, Node>();
  const timers: { run: () => void; ms: number }[] = [];
  const page = { focused: null as unknown, copied: "", Notification, Terminal, timers };
  const get = (id: string) => nodes.get(id) ?? nodes.set(id, new Node(id)).get(id)!;
  const document = { title: "", getElementById: get, createElement: (tag: string) => new Node(tag) };
  vm.runInNewContext(readFileSync(new URL("../templates/xterm/client.js", import.meta.url), "utf8"), {
    document, Terminal, Notification, WebSocket: Socket, TextEncoder, Uint8Array, console,
    FitAddon: { FitAddon: class { proposeDimensions() { return { cols: 80, rows: 24 }; } fit(): void { /* already fits */ } } },
    ResizeObserver: class { observe(): void { /* never resized */ } },
    location: { host: "127.0.0.1:1", pathname: "/page/x/" },
    navigator: { clipboard: { writeText: async (text: string) => { page.copied = text; } } },
    sessionStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) },
    window: { focus: () => undefined },
    setTimeout: (run: () => void, ms: number) => timers.push({ run, ms }), clearTimeout: () => undefined
  });
  const socket = (name: string) => Socket.all.filter((item) => item.name === name).at(-1)!;
  const agents = ["claude", "codex"].map((id) => ({ id, label: id === "claude" ? "Claude" : "<b>Codex</b>", theme: { background: "#000" }, fontFamily: "Menlo", fontSize: 15 }));
  const show = () => {
    socket("status").onopen();
    socket("status").receive({ type: "page", title: "coord issue 7", agents });
    for (const { id } of agents) socket(`view/${id}`).onopen();
  };
  const status = (entries: { id: string; agent: string | null; text: string }[], states: Record<string, string> = {}) =>
    socket("status").receive({ type: "status", entries, agents: agents.map(({ id }) => ({ id, state: states[id] ?? "working" })) });
  const tab = (id: string) => get("tabs").children[agents.findIndex((agent) => agent.id === id)] as Node;
  const selected = () => agents.filter(({ id }) => tab(id).attributes["aria-selected"] === "true").map(({ id }) => id);
  return { ...page, page, document, get, socket, show, status, tab, selected, stored, sockets: Socket.all, terminals: Terminal.all,
    entries: () => get("entries").children.map((child) => (child as Node).children[0] as Node) };
};

describe("the page", () => {
  const permission = (id: string, agent = "codex") => ({ id, agent, text: "is waiting for your permission" });

  it("shows a hidden agent that needs the owner in the banner, its tab, the title and the icon", async () => {
    const b = fakeBrowser();
    b.show();
    expect(b.selected()).toEqual(["claude"]);
    expect(b.socket("status").sent).toEqual([JSON.stringify({ type: "ready" })]);
    b.status([]);
    expect([b.get("summary").textContent, b.document.title, b.get("unknown").hidden]).toEqual(["Nothing needs you", "coord issue 7", true]);
    const calm = b.get("favicon").href;

    b.status([permission("one")], { codex: "blocked-permission" });
    expect([b.get("summary").textContent, b.document.title, b.get("attention").className]).toEqual(["1 thing needs you", "(1) coord issue 7", "waiting"]);
    expect(b.tab("codex").text).toContain("Needs permission");
    expect(b.get("favicon").href).not.toBe(calm);
    // A label is text, whatever it contains, and choosing the entry shows that agent.
    expect(b.entries()[0]!.textContent).toBe("<b>Codex</b>: is waiting for your permission");
    (b.entries()[0]!.onclick as () => void)();
    expect(b.selected()).toEqual(["codex"]);
    expect(b.page.focused).toBe(b.terminals[1]);

    // Doubt is named instead of being shown as calm, and a lost connection makes everything doubtful.
    b.status([], { codex: "unknown" });
    expect([b.get("summary").textContent, b.get("unknown").textContent]).toEqual(["Nothing is known to need you", "Status unknown: <b>Codex</b>"]);
    b.socket("status").onclose({ code: 1006 });
    expect(b.get("summary").textContent).toContain("Disconnected. Last known:");
    expect(b.tab("claude").text).toContain("Unknown");
  });

  it("notifies once per episode, only after the owner asked, and never for what was already there", async () => {
    const b = fakeBrowser();
    b.show();
    b.status([permission("old")]);
    b.status([permission("old"), permission("before-opt-in", "claude")]);
    expect(b.Notification.shown).toEqual([]);
    await (b.get("notify").onclick as () => Promise<void>)();
    expect(b.get("notify").hidden).toBe(true);
    b.status([permission("old"), permission("new")]);
    b.status([permission("old"), permission("new")]);
    expect(b.Notification.shown.map((alert) => [alert.title, alert.tag])).toEqual([["coord issue 7", "new"]]);
    b.Notification.shown[0]!.onclick!();
    expect(b.selected()).toEqual(["codex"]);
    // Reconnecting repeats the list, not the alert. A later episode has a new name.
    b.socket("status").onclose({ code: 1006 });
    b.timers.at(-1)!.run();
    b.show();
    b.status([permission("new")]);
    expect(b.Notification.shown).toHaveLength(1);
    b.status([]);
    b.status([permission("newer")]);
    expect(b.Notification.shown).toHaveLength(2);
    // A question that belongs to nobody in particular is one item, one alert, and picks no agent.
    b.status([{ id: "question:1", agent: null, text: "coord needs your decision" }]);
    expect(b.document.title).toBe("(1) coord issue 7");
    expect(b.entries()[0]).toMatchObject({ tag: "span", tabIndex: 0, textContent: "coord needs your decision" });
    expect(b.Notification.shown.at(-1)).toMatchObject({ tag: "question:1" });
    b.Notification.shown.at(-1)!.onclick!();
    expect(b.selected()).toEqual(["codex"]);

    // The same tab after a reload still knows what it announced.
    const reloaded = fakeBrowser(b.stored);
    reloaded.Notification.permission = "granted";
    reloaded.show();
    reloaded.status([{ id: "question:1", agent: null, text: "coord needs your decision" }, permission("latest")]);
    expect(reloaded.Notification.shown.map((alert) => alert.tag)).toEqual(["latest"]);
  });

  it("keeps the banner when the browser blocks notifications", async () => {
    const b = fakeBrowser();
    b.Notification.answer = "denied";
    b.show();
    b.status([]);
    await (b.get("notify").onclick as () => Promise<void>)();
    expect(b.get("notify")).toMatchObject({ hidden: false, disabled: true, textContent: "Notifications are blocked in this browser" });
    b.status([permission("one")]);
    expect(b.Notification.shown).toEqual([]);
    expect(b.get("summary").textContent).toBe("1 thing needs you");
  });

  it("sends keys only while coord says the terminal is live", () => {
    const b = fakeBrowser();
    b.show();
    const [terminal] = b.terminals as [InstanceType<typeof b.Terminal>];
    const view = b.socket("view/claude");
    const typed = () => view.sent.filter((data) => typeof data !== "string").map((data) => Buffer.from(data as Uint8Array).toString("latin1"));
    const notice = () => (b.get("panes").children[0] as { children: { textContent: string; hidden: boolean }[] }).children[0]!;
    expect(JSON.parse(view.sent[0] as string)).toEqual({ type: "resize", cols: 80, rows: 24 });
    terminal.data("early");
    expect(terminal.options.disableStdin).toBe(true);
    view.receive({ type: "state", state: "live", reason: "", fresh: true });
    expect([terminal.resets, terminal.options.disableStdin, notice().hidden]).toEqual([1, false, true]);
    terminal.data("é");
    terminal.binary("\xe9");
    terminal.data("x".repeat(1024 * 1024 + 1));
    expect(typed()).toEqual(["\xc3\xa9", "\xe9"]);
    expect(notice().textContent).toContain("nothing was sent");
    view.receive({ type: "state", state: "reconnecting", reason: "its tmux client exited", fresh: false });
    terminal.data("late");
    expect(typed()).toHaveLength(2);
    expect(notice().textContent).toBe("Reconnecting… its tmux client exited");
    view.onmessage({ data: new TextEncoder().encode("output").buffer });
    expect(terminal.written).toEqual(["output"]);

    // Ctrl+Shift+C copies a selection; without one, and for plain Ctrl+C, the key goes to the agent.
    const copy = { type: "keydown", ctrlKey: true, shiftKey: true, code: "KeyC", preventDefault: () => undefined };
    expect(terminal.key(copy)).toBe(true);
    terminal.selection = "text";
    expect(terminal.key({ ...copy, shiftKey: false })).toBe(true);
    expect(terminal.key(copy)).toBe(false);
    expect(b.page.copied).toBe("text");
    // Arrow keys move between tabs and stay out of the terminals.
    b.get("tabs").listeners.keydown!({ key: "ArrowLeft" });
    expect(b.selected()).toEqual(["codex"]);
    expect(b.page.focused).toBe(b.tab("codex"));
  });

  it("reconnects after an interruption, waiting longer each time, and stops when coord closes the page", () => {
    const b = fakeBrowser();
    b.show();
    const before = b.sockets.length;
    b.socket("view/claude").onclose({ code: 1006 });
    b.timers.at(-1)!.run();
    b.socket("view/claude").onclose({ code: 1006 });
    expect(b.timers.slice(-2).map((timer) => timer.ms)).toEqual([500, 1000]);
    expect(b.sockets).toHaveLength(before + 1);
    b.timers.length = 0;
    b.socket("status").onclose({ code: 4001 });
    b.socket("view/codex").onclose({ code: 4001 });
    expect(b.timers).toEqual([]);
    expect(b.get("summary").textContent).toBe("This page was closed by coord");
  });
});
