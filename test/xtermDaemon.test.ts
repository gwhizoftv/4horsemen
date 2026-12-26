import { runInNewContext } from "node:vm";
import { readFileSync, writeFileSync, mkdtempSync, rmSync, mkdirSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { ensureBuilt } from "./support/workspaceFixture.js";
import { resolveOwnerUi } from "../src/state.js";
import { runTmux, TmuxController, type TmuxRunner } from "../src/tmux.js";
import { appearance, probePty, serve } from "../src/xtermDaemon.js";
import { browserBatch, discoverDaemon, viewerControl, daemonAddress, daemonFile, nativePty, readDaemon, type Pty, type SpawnPty } from "../src/xtermOwnerUi.js";

const roots: string[] = [];
const runtime = () => {
  const root = mkdtempSync(join(tmpdir(), "coord-view-"));
  roots.push(root);
  mkdirSync(join(root, "owner-ui"), { mode: 0o700 });
  return root;
};
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const settings = resolveOwnerUi({ kind: "xterm", fontSize: 17, fontFamily: "SF Mono" });
const agents = ["codex", "claude"].map(id => ({ id, root: "/", launcher: "foo", delivery: "both" as const }));
const primary = { session: "coord-manual-test", id: "$0", socket: "/tmp/test", created: "1", server: "2" };
const registration = { key: "manual", group: "test", namespace: null, settings, primary, agents };
const fake: SpawnPty = () => ({
  pid: 1, resize: vi.fn(), write: vi.fn(), kill: vi.fn(), onData: vi.fn(),
  onExit: (callback: (e: { exitCode: number }) => void) => setImmediate(() => callback({exitCode: 0}))
} as Pty);
const mockRunner: TmuxRunner = async args => {
  expect(args.slice(0, 2)).toEqual(["-S", primary.socket]);
  return { exitCode: 0, stderr: "", stdout: args.at(-1)?.includes("socket_path") ?
    "$0\t1\t2\tcoord-manual-test\t/tmp/test\n" : args.includes("=coord-manual-test:=codex.0") ?
      "$0:codex:%0\n" : "$0:claude:%1\n" };
};


it("keeps a hidden terminal's banner and alert across focus, uncertainty and reload", async () => {
  const source = readFileSync("templates/xterm/client.js", "utf8");
  const storage = new Map<string, string>();
  const notices: string[] = [];
  const page = async () => {
    class Element {
      children: Element[] = [];
      textContent = ""; href = ""; style = {}; dataset = {}; onclick?: () => void;
      append(el: Element) { this.children.push(el); }
      replaceChildren() { this.children = []; }
      scrollIntoView() {}
      setAttribute() {}
    }
    const nodes = new Map<string, Element>();
    const get = (name: string) => {
      if (!nodes.has(name)) nodes.set(name, new Element());
      return nodes.get(name)!;
    };
    const document = { createElement: () => new Element(), getElementById: get, title: "" };
    const sockets: Socket[] = [];
    class Socket {
      onmessage!: (event: {data: string}) => void;
      constructor(url: string) { if (url.endsWith("status")) sockets.push(this); }
    }
    const focus = vi.fn();
    class Terminal {
      loadAddon() {} open() {} onData() {} onBinary() {} onSelectionChange() {} focus = focus;
    }
    class Notification {
      static permission = "default";
      static async requestPermission() { return this.permission = "granted"; }
      constructor(_title: string, options: {body: string}) { notices.push(options.body); }
    }
    runInNewContext(source, {
      document, location: { host: "localhost", pathname: "/" }, navigator: {}, window: { Notification }, Notification,
      sessionStorage: { getItem: (k: string) => storage.get(k), setItem: (k: string, v: string) => storage.set(k, v) },
      fetch: async (path: string) => ({ok: true, json: () => path === "themes.json" ? { Basic: {} } :
        {key: 42, agents: agents.map(a => ({ id: a.id, theme: "Basic" })), generation: "one"}}),
      WebSocket: Socket, Terminal, FitAddon: { FitAddon: class {} }, ResizeObserver: class { observe() {} }
    });
    await wait(1);
    const message = (data: object) => sockets[0]!.onmessage({ data: JSON.stringify(data) });
    message({ ready: true });
    const update = (status: string, question?: object) => message({ available: true, question, samples: [
      { id: "codex", status: "working", reasons: [] },
      { id: "claude", status, reasons: status === "blocked-permission" ? [status] : [] }
    ] });
    return { update, get, document, focus };
  };
  const { update, get, document, focus } = await page();
  update("idle");
  await get("notify").onclick!();
  const original = get("icon").href;
  update("blocked-permission");
  expect(get("count").textContent).toContain("1 needs attention");
  expect(get("icon").href).not.toBe(original);
  expect(document.title).toContain("(1)");
  const calls = focus.mock.calls.length;
  get("attention").children[0]!.onclick!();
  expect(focus.mock.calls.length).toBeGreaterThan(calls);
  update("unknown");
  update("blocked-permission");
  const reload = await page();
  reload.update("blocked-permission");
  expect(notices).toEqual(["claude · blocked-permission"]);
  update("idle");
  update("blocked-permission");
  update("idle", { id: "q1", agent: null });
  update("idle", { id: "q1", agent: null });
  expect(get("attention").children).toHaveLength(1);
  expect(notices).toHaveLength(3);
});

it("resolves fonts independently and keeps custom Apple profiles out of browser themes", () => {
  expect(appearance({ ...agents[0]!, terminalProfile: "private", xterm: { fontSize: 21 } }, settings))
    .toEqual({ id: "codex", theme: "Codex 1", fontFamily: "SF Mono", fontSize: 21 });
  expect(appearance({ ...agents[1]!, terminalProfile: "Grass" }, settings).theme).toBe("Grass");
});

it("distinguishes failed spawn and timeout and waits for PTY exit", async () => {
  expect(await probePty(() => { throw new Error("test"); })).toContain("spawn failed");
  let exit: Parameters<Pty["onExit"]>[0];
  const kill = vi.fn(() => exit({exitCode: 1}));
  expect(await probePty(() => ({ ...fake("", [], {}), onExit: cb => { exit = cb; }, kill }), 1)).toContain("timeout");
  expect(kill).toHaveBeenCalledWith("SIGKILL");
});

const requests = (record: Awaited<ReturnType<typeof serve>>["record"]) => {
  const origin = daemonAddress(record);
  const control = (op: string, data = {}, headers = {}) => fetch(origin + "/control", {
    method: "POST", headers: { Authorization: "Bearer " + record.token, ...headers }, body: JSON.stringify({ op, ...data })
  });
  const redeem = (code: string) => fetch(origin + "/launch/" + code, { redirect: "manual" });
  const connect = (path: string, from = origin) => new WebSocket(origin.replace("http:", "ws:") + path, { origin: from });
  return { origin, control, redeem, connect };
};
it("scopes single-use codes, assets, control and upgrades to one live registration", async () => {
  const root = runtime();
  let time = Date.now();
  const { record, stop } = await serve(root, fake, mockRunner, () => time);
  const { origin, control, redeem, connect } = requests(record);
  try {
    expect(readDaemon(root)).toEqual(record);
    expect(statSync(daemonFile(root)).mode & 0o777).toBe(0o600);
    expect((await control("health", {}, { Authorization: "Bearer invalid" })).status).toBe(403);
    expect((await control("health", {}, { Origin: origin })).status).toBe(403);
    const register = async () => (await control("register", { registration })).json();
    const first = await register();
    expect((await register()).code).toBeUndefined();
    time += 61000;
    expect((await redeem(first.code)).status).toBe(403);
    const { code } = await register();
    const landing = await redeem(code);
    expect(landing.status).toBe(303);
    const path = landing.headers.get("location")!;
    expect((await redeem(code)).status).toBe(403);
    expect((await fetch(origin + "/client.js")).status).toBe(403);
    expect((await fetch(origin + path + "client.js")).status).toBe(200);
    expect(await (await fetch(origin + path + "config")).text()).not.toContain(record.token);
    expect((await fetch(origin + path + "daemon.json")).status).toBe(403);
    for (const socket of [connect(path + "status", "http://example.org"), connect(path + "term/other")]) {
      await once(socket, "error");
    }
    const feed = connect(path + "status");
    await once(feed, "message");
    const closing = once(feed, "close");
    await control("close", { titles: new TmuxController(undefined, null, null, null, undefined, "test")
      .ownerTerminalTitles("manual", ["claude"]) });
    await closing;
    expect((await fetch(origin + path)).status).toBe(403);
  } finally { stop(); }
  expect(existsSync(daemonFile(root))).toBe(false);
});

it("coalesces a stale daemon restart and authenticates shutdown without relying on pid ownership", async ctx => {
  try { if (await probePty(nativePty(false)) !== "node-pty ready") return ctx.skip(); }
  catch { return ctx.skip(); }
  const root = runtime();
  ensureBuilt();
  writeFileSync(daemonFile(root), JSON.stringify({
    pid: process.pid, version: 1, instance: "0".repeat(64), token: "a".repeat(64), port: 1
  }), { mode: 0o600 });
  try {
    const [first, second] = await Promise.all([discoverDaemon(root), discoverDaemon(root)]);
    expect(first.pid).toBe(second.pid);
    expect(first.token).not.toBe("a".repeat(64));
    expect(first.pid).not.toBe(process.pid);
  } finally {
    viewerControl(root, "shutdown");
  }
  await expect.poll(() => existsSync(daemonFile(root))).toBe(false);
});

it("keeps a slow launch redeemable but reports the missing browser after five seconds", async () => {
  const root = runtime();
  const { record, stop } = await serve(root, fake, mockRunner);
  const open = vi.fn(async (url: string) => !url.includes(record.token));
  try {
    const request = browserBatch(root, null, "test", settings, open);
    const [a, b] = await Promise.all([false, true].map(onlyMissing =>
      request("manual", primary, agents, () => undefined, onlyMissing)));
    expect(a).toEqual(["codex", "claude"]);
    expect(b).toEqual(a);
    expect(open).toHaveBeenCalledTimes(1);
    const url = open.mock.calls[0]![0];
    expect(url).not.toContain(record.token);
    expect((await fetch(url, { redirect: "manual" })).status).toBe(303);
  } finally { stop(); }
});

it("keeps two real PTYs on the private server, rejects switched input and reattaches to the original panes", async ctx => {
  let spawn: SpawnPty;
  try { spawn = nativePty(false); } catch { return ctx.skip(); }
  if (await probePty(spawn) !== "node-pty ready") return ctx.skip();
  const root = runtime();
  const runner: TmuxRunner = args => runTmux(["-L", "coord-view-" + process.pid, "-f", "/dev/null", ...args]);
  const tmux = new TmuxController(runner, null, null, null, undefined, "test", null, null, "xterm");
  const target = primary.session;
  if ((await runner(["new-session", "-d", "-s", target, "-n", "codex", "cat"])).exitCode) return ctx.skip();
  const { record, stop } = await serve(root, spawn);
  try {
    await runner(["new-window", "-t", target, "-n", "claude", "cat"]);
    const { control, redeem, connect } = requests(record);
    const spec = { ...registration, primary: await tmux.primaryIdentity("manual") };
    const panes = async () => (await runner(["list-panes", "-s", "-t", target, "-F", "#{pane_id}:#{pane_pid}"])).stdout;
    const before = await panes();
    const { code } = await (await control("register", { registration: spec })).json();
    const path = (await redeem(code)).headers.get("location")!;
    const feed = connect(path + "status");
    await once(feed, "message");
    const terminal = async (id: string) => {
      const socket = connect(path + "term/" + id);
      const verified: boolean[] = [];
      socket.on("message", (data, binary) => { if (!binary) verified.push(JSON.parse(data.toString()).verified); });
      await expect.poll(() => verified.at(-1), { timeout: 6000 }).toBe(true);
      return { socket, verified };
    };
    const a = await terminal("codex");
    const b = await terminal("claude");
    const capture = (id: string) => tmux.capturePane(tmux.target("manual", id));
    a.socket.send(JSON.stringify({ cols: 95, rows: 31 }));
    b.socket.send(Buffer.from("bravo\r"));
    await expect.poll(() => capture("claude")).toContain("bravo");
    const link = target + "-_xterm-codex";
    expect((await runner(["select-window", "-t", "=" + link + ":=claude"])).exitCode).toBe(0);
    a.socket.send(Buffer.from("discard\r"));
    await expect.poll(() => a.verified, { timeout: 5500 }).toEqual([true, false, true]);
    a.socket.send(Buffer.from("alpha\r"));
    await expect.poll(() => capture("codex")).toContain("alpha");
    expect(await capture("claude")).not.toMatch(/alpha|discard/);
    expect(await capture("codex")).not.toMatch(/bravo|discard/);
    a.socket.close();
    await expect.poll(() => tmux.listIssueSessions("manual")).not.toContain(link);
    await terminal("codex");
    expect(await panes()).toBe(before);
    await control("close", { titles: tmux.ownerTerminalTitles("manual", ["codex"]) });
    await expect.poll(() => tmux.listIssueSessions("manual")).toEqual([target]);
    expect(await panes()).toBe(before);
  } finally { stop(); await wait(20); await runner(["kill-server"]); }
}, 25000);
