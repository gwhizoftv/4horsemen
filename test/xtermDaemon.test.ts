import { randomUUID } from "node:crypto";
import { runInNewContext } from "node:vm";
import { spawn as spawnProcess } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync, rmSync, mkdirSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { ensureBuilt } from "./support/workspaceFixture.js";
import { mutateCursorsState, readCursorsState, resolveOwnerUi, StateConflictError } from "../src/state.js";
import { projectOwner } from "../src/ownerAttention.js";
import { fixture } from "./support/runLoopFixture.js";
import { ownerPaneFacts, runTmux, TmuxController, type TmuxRunner } from "../src/tmux.js";
import { appearance, probePty, serve } from "../src/xtermDaemon.js";
import * as ownerUi from "../src/xtermOwnerUi.js";
import { startIdentity, browserBatch, remoteLink, discoverDaemon, viewerControl, daemonAddress, daemonFile, nativePty, readDaemon, type Pty, type SpawnPty } from "../src/xtermOwnerUi.js";
import { acquireCoordinatorClaim, openCoordinatorLogWriter } from "../src/coordinatorRunner.js";

const roots: string[] = [];
beforeAll(() => { ensureBuilt(); }, 30000);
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
  class Notification {
    static permission = "default";
    static async requestPermission() { return this.permission = "granted"; }
    constructor(_title: string, options: {body: string}) { notices.push(options.body); }
  }
  const page = async (key: number | string = 42) => {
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
    const retries: Array<() => void> = [];
    class Socket {
      onmessage!: (event: {data: string}) => void;
      onclose!: (event: {code: number; reason?: string}) => void;
      sent: unknown[] = [];
      readyState = 1;
      bufferedAmount = 0;
      send(payload: unknown) { this.sent.push(payload); }
      close() {}
      constructor(readonly url: string) { sockets.push(this); }
    }
    const focus = vi.fn();
    const terminals: Terminal[] = [];
    class Terminal {
      constructor(readonly options: Record<string, unknown>) { terminals.push(this); }
      loadAddon() {} open() {} onData() {} onBinary() {} onSelectionChange() {} focus = focus;
    }
    runInNewContext(source, {
      document, location: { host: "localhost", pathname: "/" }, navigator: {}, window: { Notification }, Notification,
      sessionStorage: { getItem: (k: string) => storage.get(k), setItem: (k: string, v: string) => storage.set(k, v) },
      fetch: async (path: string) => ({ok: true, json: () => path === "themes.json" ? { Basic: {} } :
        {key, agents: agents.map(a => ({ id: a.id, theme: "Basic" })), generation: "one"}}),
      setTimeout: (fn: () => void) => retries.push(fn), WebSocket: Socket, Terminal, FitAddon: { FitAddon: class {} }, ResizeObserver: class { observe() {} }
    });
    await wait(1);
    const message = (data: object) => sockets[0]!.onmessage({ data: JSON.stringify(data) });
    message({ ready: true, feed: "active" });
    const update = (text: string | null, question?: object) => message({ available: true, question, samples: [
      { id: "codex", status: "working", reasons: [] },
      projectOwner("claude", text === null ? null : ownerPaneFacts(text, "claude"))
    ] });
    return { update, get, document, focus, sockets, retries, terminals };
  };
  const prompt = "❯ ";
  const menu = "Bash command\ncat file\nDo you want to proceed?\n❯ 1. Yes\n  2. No";
  const { update, get, document, focus, terminals } = await page();
  expect(terminals[0]!.options).toMatchObject({ macOptionClickForcesSelection: true, altClickMovesCursor: false });
  update(prompt);
  await get("notify").onclick!();
  const original = get("icon").href;
  update(menu);
  expect(get("count").textContent).toContain("1 needs attention");
  expect(get("icon").href).not.toBe(original);
  expect(document.title).toContain("(1)");
  const calls = focus.mock.calls.length;
  get("attention").children[0]!.onclick!();
  expect(focus.mock.calls.length).toBeGreaterThan(calls);
  update(null); // Failed capture cannot establish clearance.
  update(menu);
  const reload = await page();
  expect(reload.get("notify").textContent).toBe("Disable alerts");
  reload.update(menu);
  expect(notices).toEqual(["claude · blocked-permission"]);
  // Redrawing the prompt leaves the old question in tmux scrollback.
  const cleared = [prompt, menu, prompt].join("\n");
  reload.update(cleared);
  expect(reload.get("count").textContent).toContain("0 need attention");
  reload.update(cleared + "\n" + menu.replace("cat file", "ls"));
  expect(notices).toEqual(["claude · blocked-permission", "claude · blocked-permission"]);
  reload.update("Usage limit reached");
  reload.update(menu);
  expect(notices.at(-1)).toBe("claude · blocked-permission");
  reload.update(prompt, { id: "q1", agent: null });
  reload.update(prompt, { id: "q1", agent: null });
  expect(reload.get("count").textContent).toContain("1 needs attention");
  expect(notices).toHaveLength(5);

  const { sockets, retries } = reload;
  sockets[2]!.onclose({ code: 1006 });
  retries.shift()!();
  expect(sockets).toHaveLength(4);
  expect(sockets[3]!.url).toMatch(/term\/claude$/);
  sockets[3]!.onclose({ code: 4002 });
  expect(reload.get("tabs").children[0]!.textContent).toContain("Coord");
  expect(reload.get("tabs").children[2]!.children[0]!.textContent).toBe("left issue");
  sockets[0]!.onclose({ code: 4001 });
  expect(reload.get("count").textContent).toContain("coord attach 42");
  expect(retries).toHaveLength(0);
  const manual = await page("manual");
  expect(manual.get("tabs").children.map(tab => tab.textContent)).toEqual(["codex", "claude"]);
  manual.sockets[0]!.onclose({ code: 4001 });
  expect(manual.get("count").textContent).toContain("coord manual");
  expect(manual.retries).toHaveLength(0);
  const duplicate = await page();
  duplicate.sockets[0]!.onclose({ code: 4003 });
  expect(duplicate.get("count").textContent).toContain("another tab");
  expect(duplicate.retries).toHaveLength(0);
  expect(duplicate.terminals.every(t => t.options.disableStdin)).toBe(true);
  const movedPage = await page();
  movedPage.sockets[0]!.onclose({ code: 4003, reason: "moved" });
  expect(movedPage.get("count").textContent).toContain("moved to another window");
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

const launchUrl = (file: string) => readFileSync(file, "utf8").match(/url=(http:\/\/127\.0\.0\.1:\d+\/launch\/[a-f0-9]{64})"/)![1]!;
const requests = (record: Awaited<ReturnType<typeof serve>>["record"]) => {
  const origin = daemonAddress(record);
  const control = (op: string, data = {}, headers = {}) => fetch(origin + "/control", {
    method: "POST", headers: { Authorization: "Bearer " + record.token, ...headers }, body: JSON.stringify({ op, ...data })
  });
  const redeem = (url: string) => fetch(url, { redirect: "manual" });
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
    expect((await register()).file).toBeUndefined();
    time += 61000;
    expect((await redeem(launchUrl(first.file))).status).toBe(403);
    const { file } = await register();
    const url = launchUrl(file);
    const landing = await redeem(url);
    expect(landing.status).toBe(303);
    expect(existsSync(first.file)).toBe(false);
    expect(existsSync(file)).toBe(false);
    const path = landing.headers.get("location")!;
    expect((await redeem(url)).status).toBe(403);
    expect((await fetch(origin + "/client.js")).status).toBe(403);
    expect((await fetch(origin + path + "client.js")).status).toBe(200);
    expect(await (await fetch(origin + path + "config")).text()).not.toContain(record.token);
    expect((await fetch(origin + path + "daemon.json")).status).toBe(403);
    for (const socket of [connect(path + "status", "http://example.org"), connect(path + "term/other")]) {
      await once(socket, "error");
    }
    const feed = connect(path + "status");
    await once(feed, "message");
    const duplicate = connect(path + "status");
    expect((await once(duplicate, "close"))[0]).toBe(4003);
    expect(feed.readyState).toBe(WebSocket.OPEN);
    const closing = once(feed, "close");
    await control("close", { titles: new TmuxController(undefined, null, null, null, undefined, "test")
      .ownerTerminalTitles("manual", ["claude"]) });
    expect((await closing)[0]).toBe(4001);
    expect((await fetch(origin + path)).status).toBe(403);
  } finally { stop(); }
  expect(existsSync(daemonFile(root))).toBe(false);
});

it.each(["close", "shutdown"] as const)("treats a refused daemon connection as stopped during %s", async op => {
  const root = runtime();
  const { record, stop } = await serve(root, fake, mockRunner);
  stop();
  // The recorded PID still exists, even though its port has closed.
  writeFileSync(daemonFile(root), JSON.stringify(record), { mode: 0o600 });
  expect(viewerControl(root, op, ["coord-1/claude"])).toEqual([]);
  expect(existsSync(daemonFile(root))).toBe(false);
  expect(viewerControl(root, op)).toEqual([]);
});

it.for(["SIGTERM", "SIGINT"] as const)("cleans up a running daemon on %s", async (signal, ctx) => {
  try { if (await probePty(nativePty(false)) !== "node-pty ready") return ctx.skip(); }
  catch { return ctx.skip(); }
  const root = runtime();
  const child = spawnProcess(process.execPath, [ensureBuilt(), "owner-ui", "serve", root], { stdio: "ignore" });
  const exited = once(child, "exit");
  try {
    await expect.poll(() => readDaemon(root)?.pid, { timeout: 5000 }).toBe(child.pid);
    expect(child.kill(signal)).toBe(true);
    expect(await exited).toEqual([0, null]);
    expect(existsSync(daemonFile(root))).toBe(false);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
});

it("coalesces a stale daemon restart and authenticates shutdown without relying on pid ownership", async ctx => {
  try { if (await probePty(nativePty(false)) !== "node-pty ready") return ctx.skip(); }
  catch { return ctx.skip(); }
  const root = runtime();
  writeFileSync(daemonFile(root), JSON.stringify({
    pid: process.pid, version: 1, instance: "0".repeat(64), token: "a".repeat(64), port: 1
  }), { mode: 0o600 });
  try {
    const [first, second] = await Promise.all([discoverDaemon(root), discoverDaemon(root)]);
    expect(first.pid).toBe(second.pid);
    expect(first.token).not.toBe("a".repeat(64));
    expect(first.pid).not.toBe(process.pid);
    expect((await discoverDaemon(root)).instance).toBe(first.instance);
    const invalid = { ...first, token: "b".repeat(64) };
    writeFileSync(daemonFile(root), JSON.stringify(invalid));
    try {
      expect(() => viewerControl(root, "shutdown")).toThrow("Browser daemon unavailable");
      expect(readDaemon(root)).toEqual(invalid);
    } finally { writeFileSync(daemonFile(root), JSON.stringify(first)); }
  } finally {
    viewerControl(root, "shutdown");
  }
  expect(existsSync(daemonFile(root))).toBe(false);
});

it("reports an older live daemon as stale and retires it on attach, leaving tmux alone", async ctx => {
  try { if (await probePty(nativePty(false)) !== "node-pty ready") return ctx.skip(); }
  catch { return ctx.skip(); }
  const root = runtime();
  const build = vi.spyOn(ownerUi, "daemonBuild").mockReturnValueOnce("previous-build");
  const old = await serve(root, fake, mockRunner).finally(() => build.mockRestore());
  try {
    expect(await ownerUi.healthy(root)).toBeNull();
    expect(readDaemon(root)?.instance).toBe(old.record.instance);
    const { control } = requests(old.record);
    const { file } = await (await control("register", { registration })).json();
    expect(existsSync(file)).toBe(true);
    const next = await discoverDaemon(root);
    expect(next.instance).not.toBe(old.record.instance);
    expect(existsSync(file)).toBe(false);
    expect((await ownerUi.healthy(root))?.instance).toBe(next.instance);
  } finally {
    old.stop();
    viewerControl(root, "shutdown");
  }
});

it("cancels an interrupted attach's own launch and leaves a coalesced launch redeemable", async () => {
  const root = runtime();
  const { record, stop } = await serve(root, fake, mockRunner);
  const open = vi.fn(async () => true);
  const attach = browserBatch(root, null, "test", settings, open);
  const interrupt = () => {
    let checks = 0;
    return attach("manual", primary, agents, () => {
      if (++checks === 2) throw new StateConflictError("Roster changed");
    }, true);
  };
  try {
    await expect(interrupt()).rejects.toThrow("Roster changed");
    const { control, redeem } = requests(record);
    const { file } = await (await control("register", {
      registration: { key: "manual", primary, agents, namespace: null, group: "test", settings }
    })).json();
    const url = launchUrl(file);
    await expect(interrupt()).rejects.toThrow("Roster changed");
    expect(open).not.toHaveBeenCalled();
    expect((await redeem(url)).status).toBe(303);
  } finally { stop(); }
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
    const argument = open.mock.calls[0]![0];
    const file = fileURLToPath(argument);
    const url = launchUrl(file);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(file).toMatch(/\/owner-ui\/launch-[a-f0-9]{64}\.html$/);
    expect(argument).not.toContain(record.token);
    expect(argument).not.toContain(url.split("/").at(-1)!);
    expect((await fetch(url, { redirect: "manual" })).status).toBe(303);
    expect(existsSync(file)).toBe(false);
  } finally { stop(); }
});

const scenarios = ["manual", "drop during input", "drop during registration", "drop during status"] as const;
it.for(scenarios)("preserves the original panes and gates real PTY input (%s)", { timeout: 25000 }, async (scenario, ctx) => {
  const key = scenario === "manual" ? "manual" : 1;
  let spawn: SpawnPty;
  try { spawn = nativePty(false); } catch { return ctx.skip(); }
  if (await probePty(spawn) !== "node-pty ready") return ctx.skip();
  const { root, paths } = fixture({ roster: ["codex", "claude"] });
  mkdirSync(join(root, "owner-ui"), { mode: 0o700 });
  const runner: TmuxRunner = args => runTmux(["-L", "coord-view-" + process.pid + "-" + key, "-f", "/dev/null", ...args]);
  const tmux = new TmuxController(runner, null, null, null, undefined, "test", null, null, "xterm");
  const target = tmux.sessionName(key);
  if ((await runner(["new-session", "-d", "-s", target, "-n", "codex", "cat"])).exitCode) return ctx.skip();
  let failPrimary = false;
  let dropDuringCheck = false;
  const { record, stop } = await serve(root, spawn, async (args, ...rest) => {
    if (failPrimary && args.at(-1)?.includes("session_created")) {
      failPrimary = false;
      throw new Error("transient primary read");
    }
    const result = await runTmux(args, ...rest);
    if (dropDuringCheck && args.includes("list-clients") && args.at(-1)?.includes("pane_id")) {
      dropDuringCheck = false;
      mutateCursorsState(paths, state => ({ ...state, activeRoster: ["codex"] }));
    }
    return result;
  });
  try {
    await runner(["new-window", "-t", target, "-n", "claude", "cat"]);
    const { control, redeem, connect } = requests(record);
    const spec = { ...registration, key, primary: await tmux.primaryIdentity(key), start: startIdentity(root, key) };
    const panes = async () => (await runner(["list-panes", "-s", "-t", target, "-F", "#{pane_id}:#{pane_pid}"])).stdout;
    const before = await panes();
    const { file } = await (await control("register", { registration: spec })).json();
    const path = (await redeem(launchUrl(file))).headers.get("location")!;
    const feed = connect(path + "status");
    const feedId = JSON.parse((await once(feed, "message"))[0].toString()).feed;
    const terminal = async (id: string, owner = feedId) => {
      const socket = connect(path + owner + "/term/" + id);
      const verified: boolean[] = [];
      socket.on("message", (data, binary) => { if (!binary) verified.push(JSON.parse(data.toString()).verified); });
      await expect.poll(() => verified.at(-1), { timeout: 6000 }).toBe(true);
      return { socket, verified };
    };
    const a = await terminal("codex");
    const b = await terminal("claude");
    expect((await once(connect(path + "status"), "close"))[0]).toBe(4003);
    expect(feed.readyState).toBe(WebSocket.OPEN);
    const capture = (id: string) => tmux.capturePane(tmux.target(key, id));
    a.socket.send(JSON.stringify({ cols: 95, rows: 31 }));
    b.socket.send(Buffer.from("bravo\r"));
    await expect.poll(() => capture("claude")).toContain("bravo");
    if (scenario === "drop during registration" || scenario === "drop during status") {
      const open = vi.fn(async () => true);
      const attach = browserBatch(root, null, "test", settings, open);
      const dropped = once(b.socket, "close");
      let checks = 0;
      await expect(attach(key, spec.primary, agents, () => {
        // Change the roster after the check preceding the requested operation.
        if (!readCursorsState(paths).activeRoster.includes("claude")) throw new StateConflictError("Roster changed");
        if (++checks === (scenario === "drop during registration" ? 1 : 2)) {
          mutateCursorsState(paths, state => ({ ...state, activeRoster: ["codex"] }));
        }
      }, true)).rejects.toThrow("Roster changed");
      expect(open).not.toHaveBeenCalled();
      a.socket.send(Buffer.from("survivor\r"));
      expect((await dropped)[0]).toBe(4002);
      await expect.poll(() => capture("codex")).toContain("survivor");
      expect(feed.readyState).toBe(WebSocket.OPEN);
      expect(await panes()).toBe(before);
      return;
    }
    if (key === 1) {
      const until = { timeout: 5500 };
      failPrimary = true;
      await expect.poll(() => a.verified.at(-1), until).toBe(false);
      await expect.poll(() => b.verified.at(-1), until).toBe(false);
      a.socket.send(Buffer.from("uncertain\r"));
      await expect.poll(() => a.verified, until).toEqual([true, false, true]);
      await expect.poll(() => b.verified.at(-1), until).toBe(true);
      expect(feed.readyState).toBe(WebSocket.OPEN);
      const saved = readFileSync(paths.cursors);
      writeFileSync(paths.cursors, "{");
      try {
        b.socket.send(Buffer.from("unreadable\r"));
        await expect.poll(() => b.verified.at(-1), until).toBe(false);
      } finally { writeFileSync(paths.cursors, saved); }
      await expect.poll(() => b.verified.at(-1), until).toBe(true);
      await expect.poll(() => a.verified.at(-1), until).toBe(true);
      const dropped = once(b.socket, "close");
      dropDuringCheck = true;
      b.socket.send(Buffer.from("dropped\r"));
      expect((await dropped)[0]).toBe(4002);
      expect((await control("register", { registration: { ...spec, agents: [agents[0]] } })).status).toBe(200);
      expect(feed.readyState).toBe(WebSocket.OPEN);
      await once(connect(path + feedId + "/term/claude"), "error");
      a.socket.send(Buffer.from("survivor\r"));
      await expect.poll(() => capture("codex"), until).toContain("survivor");
      expect(await capture("codex")).not.toMatch(/dropped|uncertain|unreadable/);
      expect(await capture("claude")).not.toMatch(/dropped|uncertain|unreadable|survivor/);
      expect(await panes()).toBe(before);
      const closed = once(feed, "close");
      expect((await runner(["rename-session", "-t", "=" + target, "old"])).exitCode).toBe(0);
      expect((await runner(["new-session", "-d", "-s", target, "-n", "codex", "cat"])).exitCode).toBe(0);
      expect((await closed)[0]).toBe(4001);
      expect((await fetch(daemonAddress(record) + path)).status).toBe(403);
      return;
    }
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
    const reopened = await terminal("codex");
    expect(await panes()).toBe(before);
    // The window ID, session, TTY and client PID survive this change of active pane.
    const other = (await runner(["display-message", "-p", "-t", tmux.target(key, "claude"), "#{pane_id}"])).stdout.trim();
    const gated = once(reopened.socket, "close");
    expect((await runner(["join-pane", "-s", other, "-t", tmux.target(key, "codex")])).exitCode).toBe(0);
    reopened.socket.send(Buffer.from("wrong-pane\r"));
    await gated;
    expect((await runner(["break-pane", "-d", "-s", other, "-n", "claude"])).exitCode).toBe(0);
    await expect.poll(() => tmux.listIssueSessions(key)).not.toContain(link);
    const recovered = await terminal("codex");
    recovered.socket.send(Buffer.from("fresh\r"));
    await expect.poll(() => capture("codex")).toContain("fresh");
    expect(await capture("codex")).not.toContain("wrong-pane");
    expect(await capture("claude")).not.toMatch(/wrong-pane|fresh/);
    const released = once(recovered.socket, "close");
    feed.close();
    await released;
    await expect.poll(() => tmux.listIssueSessions("manual")).toEqual([target]);
    expect(await panes()).toBe(before);
    const replacement = connect(path + "status");
    const nextId = JSON.parse((await once(replacement, "message"))[0].toString()).feed;
    expect(nextId).not.toBe(feedId);
    await once(connect(path + feedId + "/term/codex"), "error");
    const reattached = await terminal("codex", nextId);
    // Restarting a reviewer keeps its window and pane, so this same view reaches the new process.
    writeFileSync(join(root, "start-codex.sh"), "#!/bin/sh\nexec cat\n", { mode: 0o700 });
    const view = tmux.target(key, "codex");
    writeFileSync((await runner(["display-message", "-p", "-t", view, "#{pane_tty}"])).stdout.trim(),
      "\u001b[2J\u001b[Hcodex ready\r\n› \u001b[2mAsk Codex to do anything\u001b[0m\r\n\r\n  ? for shortcuts\r\n");
    const original = (await tmux.identifyPane(view))!;
    expect(await tmux.restartPane(key as unknown as number, { id: "codex", root, launcher: "start-codex.sh", delivery: "both", harnessProcess: "cat" },
      original, randomUUID(), () => undefined)).toEqual({ status: "restarted" });
    const restarted = (await tmux.identifyPane(view))!;
    expect(restarted).toMatchObject({ windowId: original.windowId, paneId: original.paneId });
    expect(restarted.panePid).not.toBe(original.panePid);
    reattached.socket.send(Buffer.from("second-session\r"));
    await expect.poll(() => capture("codex")).toContain("second-session");
    expect(reattached.verified).toEqual([true]);
    const afterRestart = await panes();
    const detached = once(reattached.socket, "close");
    await control("close", { titles: tmux.ownerTerminalTitles("manual", ["codex"]) });
    expect((await detached)[0]).toBe(4001);
    await expect.poll(() => tmux.listIssueSessions("manual")).toEqual([target]);
    expect(await panes()).toBe(afterRestart);
  } finally { stop(); await wait(20); await runner(["kill-server"]); }
});

it.for([true, false])("retires a missing primary (another session remains: %s)", async (other, ctx) => {
  const root = runtime();
  const runner: TmuxRunner = args => runTmux(["-L", "coord-missing-" + process.pid, "-f", "/dev/null", ...args]);
  const tmux = new TmuxController(runner, null, null, null, undefined, "test", null, null, "xterm");
  const target = tmux.sessionName("manual");
  if ((await runner(["new-session", "-d", "-s", target, "-n", "codex", "cat"])).exitCode) return ctx.skip();
  const { record, stop } = await serve(root, fake);
  try {
    const { control, redeem, connect } = requests(record);
    const spec = { ...registration, primary: await tmux.primaryIdentity("manual"), agents: agents.slice(0, 1) };
    const { file } = await (await control("register", { registration: spec })).json();
    const path = (await redeem(launchUrl(file))).headers.get("location")!;
    const feed = connect(path + "status");
    await once(feed, "message");
    // Keep tmux running so display-message reports success with blank fields.
    if (other) expect((await runner(["new-session", "-d", "-s", "unrelated", "cat"])).exitCode).toBe(0);
    const closed = once(feed, "close");
    expect((await runner(["kill-session", "-t", "=" + target])).exitCode).toBe(0);
    expect((await closed)[0]).toBe(4001);
    expect((await fetch(daemonAddress(record) + path)).status).toBe(403);
  } finally { stop(); await wait(20); await runner(["kill-server"]); }
});

const runClientHarness = async (origin: string, pagePath: string) => {
  const source = readFileSync("templates/xterm/client.js", "utf8");
  class Element {
    children: Element[] = [];
    textContent = "";
    href = "";
    target = "";
    rel = "";
    className = "";
    id = "";
    hidden = false;
    inert = false;
    disabled = false;
    style: Record<string, unknown> = {};
    dataset: Record<string, string> = {};
    attrs = new Map<string, string>();
    onclick?: () => void;
    clientWidth = 800;
    clientHeight = 500;
    append(el: Element) { this.children.push(el); }
    replaceChildren() { this.children = []; }
    scrollIntoView() {}
    setAttribute(k: string, v: string) { this.attrs.set(k, v); }
  }
  const nodes = new Map<string, Element>();
  const get = (name: string) => {
    if (!nodes.has(name)) nodes.set(name, new Element());
    return nodes.get(name)!;
  };
  const document = { createElement: () => new Element(), getElementById: get, title: "" };
  const sockets: WebSocket[] = [];
  const timers: Array<ReturnType<typeof setTimeout>> = [];
  class BrowserSocket {
    onmessage?: (ev: { data: string | ArrayBuffer }) => void;
    onclose?: (ev: { code: number; reason: string }) => void;
    onopen?: () => void;
    binaryType = "arraybuffer";
    ws: WebSocket;
    constructor(url: string) {
      this.ws = new WebSocket(url, { origin });
      sockets.push(this.ws);
      this.ws.on("open", () => this.onopen?.());
      this.ws.on("message", (data, binary) => {
        if (binary) {
          const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
          this.onmessage?.({ data: new Uint8Array(buf).buffer });
        } else {
          this.onmessage?.({ data: data.toString() });
        }
      });
      this.ws.on("close", (code, reason) => this.onclose?.({ code, reason: reason.toString() }));
      this.ws.on("error", () => undefined);
    }
    get readyState() { return this.ws.readyState; }
    get bufferedAmount() { return this.ws.bufferedAmount; }
    send(payload: string | Uint8Array) { this.ws.send(payload); }
    close() { this.ws.close(); }
  }
  (BrowserSocket as unknown as { OPEN: number }).OPEN = WebSocket.OPEN;

  const terminals: Array<{
    options: Record<string, unknown>;
    output: string;
    typeText: (t: string) => void;
    focused: number;
  }> = [];
  class Terminal {
    cols = 100;
    rows = 30;
    output = "";
    focused = 0;
    private dataCb?: (t: string) => void;
    constructor(readonly options: Record<string, unknown>) {
      const readOutput = () => this.output;
      const readFocused = () => this.focused;
      terminals.push({
        options,
        get output() { return readOutput(); },
        typeText: (t: string) => this.dataCb?.(t),
        get focused() { return readFocused(); }
      });
    }
    loadAddon() {}
    open() {}
    reset() {}
    write(bytes: Uint8Array) { this.output += Buffer.from(bytes).toString("utf8"); }
    onData(cb: (t: string) => void) { this.dataCb = cb; }
    onBinary() {}
    onSelectionChange() {}
    hasSelection() { return false; }
    focus() { this.focused += 1; }
  }

  const host = new URL(origin).host;
  runInNewContext(source, {
    document,
    location: { host, pathname: pagePath },
    navigator: {},
    window: {},
    TextEncoder,
    Uint8Array,
    sessionStorage: { getItem: () => null, setItem: () => undefined },
    fetch: (rel: string) => fetch(origin + pagePath + rel),
    setTimeout: (fn: () => void, ms: number) => {
      const t = setTimeout(fn, ms);
      t.unref();
      timers.push(t);
      return t;
    },
    WebSocket: BrowserSocket,
    Terminal,
    FitAddon: { FitAddon: class { fit() {} } },
    ResizeObserver: class { observe() {} }
  });

  const cleanup = () => {
    for (const t of timers) clearTimeout(t);
    for (const s of sockets) {
      try { s.terminate(); } catch { /* ignore */ }
    }
  };
  return { get, document, terminals, sockets, cleanup };
};

const pythonExecPty: SpawnPty = (file, args, options: { cols?: number; rows?: number; cwd?: string; env?: NodeJS.ProcessEnv; name?: string } = {}) => {
  const script = [
    "import fcntl, os, pty, select, struct, sys, termios",
    "cols, rows = int(sys.argv[1]), int(sys.argv[2])",
    "cmd = sys.argv[3:]",
    "master, slave = pty.openpty()",
    'fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))',
    "stdin_fd, stdout_fd = os.dup(0), os.dup(1)",
    "pid = os.fork()",
    "if pid == 0:",
    "    os.close(slave)",
    "    try:",
    "        while True:",
    "            r, _, _ = select.select([stdin_fd, master], [], [])",
    "            if stdin_fd in r:",
    "                d = os.read(stdin_fd, 4096)",
    "                if not d: break",
    "                os.write(master, d)",
    "            if master in r:",
    "                try: d = os.read(master, 4096)",
    "                except OSError: break",
    "                if not d: break",
    "                os.write(stdout_fd, d)",
    "    finally:",
    "        try: os.close(master)",
    "        except OSError: pass",
    "        os._exit(0)",
    "for fd in (master, stdin_fd, stdout_fd): os.close(fd)",
    "os.setsid()",
    "fcntl.ioctl(slave, termios.TIOCSCTTY, 0)",
    "for fd in (0, 1, 2): os.dup2(slave, fd)",
    "if slave > 2: os.close(slave)",
    "os.execvp(cmd[0], cmd)"
  ].join("\n");
  const child = spawnProcess(
    "python3",
    ["-c", script, String(options.cols ?? 80), String(options.rows ?? 24), file, ...args],
    {
      stdio: ["pipe", "pipe", "ignore"],
      cwd: options.cwd,
      env: { ...(options.env ?? process.env), TERM: options.name ?? "xterm-256color" }
    }
  );
  return {
    pid: child.pid ?? 0,
    write: (data: Buffer) => { try { child.stdin.write(data); } catch { /* closed */ } },
    resize: () => undefined,
    kill: (sig?: string) => { try { child.kill((sig as NodeJS.Signals | undefined) ?? "SIGHUP"); } catch { /* exited */ } },
    onData: (fn: (data: Buffer) => void) => { child.stdout.on("data", fn); },
    onExit: (fn: (e: { exitCode: number; signal?: number }) => void) => {
      child.on("close", (code, sig) => {
        try { child.stdin.end(); } catch { /* ignore */ }
        fn({ exitCode: code ?? 0, ...(sig ? { signal: 1 } : {}) });
      });
    }
  };
};

const resolveRealPty = async (): Promise<SpawnPty | null> => {
  try {
    const candidate = nativePty(false);
    if (await probePty(candidate) === "node-pty ready") return candidate;
  } catch { /* try python3 real PTY fallback */ }
  if (await probePty(pythonExecPty) === "node-pty ready") return pythonExecPty;
  return null;
};

it("attaches the Coord tab only to a claimed coordinator pane, drops stale-token keys, and shows redacted crash details until resumed", { timeout: 30000 }, async ctx => {
  const spawn = await resolveRealPty();
  if (!spawn) return ctx.skip();

  const { root, paths } = fixture({ roster: ["codex"] });
  mkdirSync(join(root, "owner-ui"), { mode: 0o700 });
  // Issue started with ownerUi "none".
  const savedStart = JSON.parse(readFileSync(paths.start, "utf8"));
  writeFileSync(paths.start, JSON.stringify({ ...savedStart, ownerUi: "none" }, null, 2));

  const sockName = `coord-tab-${process.pid}-${Date.now()}`;
  const runner: TmuxRunner = (args, input) => runTmux(["-L", sockName, "-f", "/dev/null", ...args], input);
  const tmux = new TmuxController(runner, null, null, null, undefined, "test", null, null, "xterm");
  const session = tmux.sessionName(1);
  if ((await runner(["new-session", "-d", "-s", session, "-n", "control", "cat"])).exitCode) return ctx.skip();

  const { record, stop } = await serve(root, spawn, runTmux);
  const harnesses: Array<{ cleanup: () => void }> = [];
  let claim1: Awaited<ReturnType<typeof acquireCoordinatorClaim>> | null = null;
  let claim2: Awaited<ReturnType<typeof acquireCoordinatorClaim>> | null = null;
  let claim3: Awaited<ReturnType<typeof acquireCoordinatorClaim>> | null = null;

  try {
    await runner(["new-window", "-d", "-t", session, "-n", "codex", "cat"]);
    const controlPane = (await runner(["display-message", "-p", "-t", `=${session}:=control.0`, "#{pane_id}"])).stdout.trim();
    claim1 = await acquireCoordinatorClaim({
      workspaceRoot: root,
      scope: { kind: "issue", issue: 1 },
      purpose: "coordinator",
      pane: controlPane
    });
    expect(claim1.status).toBe("claimed");
    if (claim1.status !== "claimed") throw new Error("expected claim1");

    // Set a pending owner question so the header offers to open the Coord tab.
    mutateCursorsState(paths, state => ({
      ...state,
      ownerQuestion: {
        id: randomUUID(),
        kind: "revision-limit",
        round: 1,
        allowedAnswers: ["retry", "abandon"],
        createdAt: state.updatedAt
      }
    }));

    // Issue started with owner UI none gets a page later.
    const primaryId = await tmux.primaryIdentity(1);
    const { control, redeem, connect } = requests(record);
    const spec = {
      key: 1 as const,
      group: "test",
      namespace: null,
      settings,
      primary: primaryId,
      agents: agents.slice(0, 1),
      start: startIdentity(root, 1)
    };
    const { file } = await (await control("register", { registration: spec })).json();
    const landing = await redeem(launchUrl(file));
    expect(landing.status).toBe(303);
    const pagePath = landing.headers.get("location")!;
    const origin = daemonAddress(record);

    const h1 = await runClientHarness(origin, pagePath);
    harnesses.push(h1);
    // Select the codex tab first, then click the pending question in #attention to open Coord.
    await expect.poll(() => h1.get("attention").children.length, { timeout: 6000 }).toBeGreaterThan(0);
    h1.get("tabs").children[1]!.onclick!();
    expect(h1.get("tabs").children[1]!.attrs.get("aria-selected")).toBe("true");
    h1.get("attention").children[0]!.onclick!();
    expect(h1.get("tabs").children[0]!.attrs.get("aria-selected")).toBe("true");

    // Wait until the Coord terminal is verified and type an answer key there.
    await expect.poll(() => h1.terminals[0]!.options.disableStdin, { timeout: 6000 }).toBe(false);
    h1.terminals[0]!.typeText("1\r");
    await expect.poll(() => tmux.capturePane(`${session}:control.0`), { timeout: 5000 }).toContain("1");

    // Replace the coordinator in the same pane: a key carrying the old token must be dropped.
    const firstControlWs = [...h1.sockets].reverse().find(ws => ws.url.endsWith("/term/control") && ws.readyState === WebSocket.OPEN)!;
    const oldToken = claim1.handle.record.token;
    claim1.handle.release();
    claim2 = await acquireCoordinatorClaim({
      workspaceRoot: root,
      scope: { kind: "issue", issue: 1 },
      purpose: "coordinator",
      pane: controlPane
    });
    expect(claim2.status).toBe("claimed");
    if (claim2.status !== "claimed") throw new Error("expected claim2");

    // Even a key queued on the previous socket before the next status poll is dropped at write time.
    firstControlWs.send(JSON.stringify({ token: oldToken, key: "STALE_INFLIGHT\r" }));

    // Wait for status poll to reconnect control view under claim2's token, then send a message with oldToken directly.
    await expect.poll(() => {
      const ws = [...h1.sockets].reverse().find(s => s.url.endsWith("/term/control") && s !== firstControlWs && s.readyState === WebSocket.OPEN);
      return Boolean(ws) && !h1.terminals[0]!.options.disableStdin;
    }, { timeout: 8000 }).toBe(true);
    const controlWs = [...h1.sockets].reverse().find(ws => ws.url.endsWith("/term/control") && ws !== firstControlWs && ws.readyState === WebSocket.OPEN)!;
    controlWs.send(JSON.stringify({ token: oldToken, key: "STALE_KEY\r" }));
    controlWs.send(JSON.stringify({ token: claim2.handle.record.token, key: "FRESH_KEY\r" }));
    await expect.poll(() => tmux.capturePane(`${session}:control.0`), { timeout: 5000 }).toContain("FRESH_KEY");
    const capturedAfterSwap = await tmux.capturePane(`${session}:control.0`);
    expect(capturedAfterSwap).not.toContain("STALE_INFLIGHT");
    expect(capturedAfterSwap).not.toContain("STALE_KEY");

    // Release claim2 so the pane is now an unclaimed idle/reused program, and record a crash log with secrets.
    claim2.handle.release();
    const crashLog = openCoordinatorLogWriter(paths);
    crashLog.write("Fatal failure: Bearer secret-oauth-token-999 and sk-secretapikey12345678\n");
    crashLog.writeExit(2);
    crashLog.close();

    // Verify an unclaimed pane cannot be attached directly.
    const activeFeed = h1.sockets.find(ws => ws.url.endsWith("/status") && ws.readyState === WebSocket.OPEN);
    expect(activeFeed).toBeDefined();
    await expect.poll(() => h1.get("tabs").children[0]!.children[0]!.textContent, { timeout: 6000 }).toContain("stopped (2)");
    h1.cleanup();

    // Reload the page: verify stopped state, redacted log, and resume command.
    const h2 = await runClientHarness(origin, pagePath);
    harnesses.push(h2);
    await expect.poll(() => h2.get("tabs").children[0]!.children[0]!.textContent, { timeout: 6000 }).toContain("stopped (2)");
    const statePanel = h2.get("panels").children[0]!.children[1]!;
    const renderedCrash = JSON.stringify(statePanel.children.map(c => c.textContent + c.children.map(gc => gc.textContent).join("")));
    expect(renderedCrash).toContain("Bearer [redacted]");
    expect(renderedCrash).not.toContain("secret-oauth-token-999");
    expect(renderedCrash).not.toContain("sk-secretapikey12345678");
    expect(renderedCrash).toContain("coord run --issue 1");
    // Unclaimed pane still refuses a direct terminal upgrade.
    const probeTerm = connect(pagePath + "invalid/term/control");
    await once(probeTerm, "error");

    // Resume a new coordinator: stopped crash reason disappears and live Coord terminal returns.
    const resumedLog = openCoordinatorLogWriter(paths);
    resumedLog.write("Resumed cleanly\n");
    claim3 = await acquireCoordinatorClaim({
      workspaceRoot: root,
      scope: { kind: "issue", issue: 1 },
      purpose: "coordinator",
      pane: controlPane
    });
    expect(claim3.status).toBe("claimed");
    await expect.poll(() => h2.get("tabs").children[0]!.children[0]!.textContent, { timeout: 6000 }).toBe("running");
    expect(statePanel.hidden).toBe(true);
    resumedLog.close();
  } finally {
    if (claim1?.status === "claimed") claim1.handle.release();
    if (claim2?.status === "claimed") claim2.handle.release();
    if (claim3?.status === "claimed") claim3.handle.release();
    for (const h of harnesses) h.cleanup();
    stop();
    await wait(20);
    await runner(["kill-server"]);
  }
});

it("transitions a completed issue to a read-only report on poll/reload before finish, survives tmux removal, and revokes on explicit close", async () => {
  const { root, paths } = fixture({ roster: ["codex", "claude"] });
  mkdirSync(join(root, "owner-ui"), { mode: 0o700 });
  let sessionAlive = true;
  const issuePrimary = { session: "coord-1", id: "$0", socket: "/tmp/issue1", created: "1", server: "2" };
  const issueRunner: TmuxRunner = async args => {
    if (!sessionAlive) {
      return { exitCode: 1, stdout: "", stderr: "no server running on /tmp/issue1" };
    }
    if (args.at(-1)?.includes("socket_path")) return { exitCode: 0, stderr: "", stdout: "$0\t1\t2\tcoord-1\t/tmp/issue1\n" };
    if (args.includes("=coord-1:=codex.0")) return { exitCode: 0, stderr: "", stdout: "$0:codex:%0\n" };
    if (args.includes("=coord-1:=claude.0")) return { exitCode: 0, stderr: "", stdout: "$0:claude:%1\n" };
    if (args.includes("=coord-1:=control.0")) return { exitCode: 0, stderr: "", stdout: "$0:control:%2\n" };
    return { exitCode: 0, stderr: "", stdout: "" };
  };

  const { record, stop } = await serve(root, fake, issueRunner);
  const harnesses: Array<{ cleanup: () => void }> = [];
  try {
    const { origin, control, redeem } = requests(record);
    const spec = {
      key: 1 as const,
      group: "test",
      namespace: null,
      settings,
      primary: issuePrimary,
      agents,
      start: startIdentity(root, 1)
    };
    const { file } = await (await control("register", { registration: spec })).json();
    const pagePath = (await redeem(launchUrl(file))).headers.get("location")!;

    const h1 = await runClientHarness(origin, pagePath);
    harnesses.push(h1);
    await expect.poll(() => h1.get("tabs").children.length, { timeout: 4000 }).toBe(3);

    // Mark completed in cursors.json BEFORE sending `finish`: poll and reload must NOT revoke!
    const prUrl = "https://github.com/example/fixture/pull/335";
    mutateCursorsState(paths, state => ({
      ...state,
      completed: true,
      publication: {
        status: "completed",
        finalSha: "f".repeat(40),
        branch: "issue-1/codex-final",
        url: prUrl,
        error: null,
        attempts: 1
      }
    }));

    // Wait for the daemon poll (before `finish`) to transition h1 to read-only finished report.
    await expect.poll(() => h1.get("finished").hidden, { timeout: 5000 }).toBe(false);
    expect(h1.get("count").textContent).toContain("Issue #1 complete");
    h1.cleanup();

    // Reload in between `completed: true` and `finish`: page stays alive and renders report + https PR link.
    const hBetween = await runClientHarness(origin, pagePath);
    harnesses.push(hBetween);
    await expect.poll(() => hBetween.get("finished").children.length, { timeout: 4000 }).toBeGreaterThan(0);
    const findLink = (el: { href?: string; attrs?: Map<string, string>; children: unknown[] }): { href: string; rel: string } | null => {
      if (el.href) return { href: el.href, rel: el.attrs?.get("rel") ?? "" };
      for (const child of el.children as Array<typeof el>) {
        const hit = findLink(child);
        if (hit) return hit;
      }
      return null;
    };
    expect(findLink(hBetween.get("finished"))).toEqual({ href: prUrl, rel: "noopener noreferrer" });
    hBetween.cleanup();

    // Now `finish` arrives and the tmux session disappears: reload STILL works!
    const titles = new TmuxController(undefined, null, null, null, undefined, "test").ownerTerminalTitles(1, ["codex", "claude"]);
    expect((await control("finish", { titles })).status).toBe(200);
    sessionAlive = false;

    const hAfter = await runClientHarness(origin, pagePath);
    harnesses.push(hAfter);
    await expect.poll(() => hAfter.get("finished").children.length, { timeout: 4000 }).toBeGreaterThan(0);
    expect(findLink(hAfter.get("finished"))?.href).toBe(prUrl);

    // Completed issue can also get a fresh remote link without tmux, and an explicit close revokes it.
    const completedSpec = { ...spec, primary: null };
    const reopened = await (await control("register", { registration: completedSpec, reopen: true })).json();
    expect(reopened.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/launch\/[a-f0-9]{64}$/);
    void remoteLink;

    expect((await control("close", { titles })).status).toBe(200);
    await expect.poll(() => hAfter.get("count").textContent, { timeout: 4000 }).toContain("Coord closed this page");
    expect((await fetch(origin + pagePath)).status).toBe(403);
  } finally {
    for (const h of harnesses) h.cleanup();
    stop();
  }
});

it("keeps the first page working across unused or half-loaded takeover links and moves the feed only when the new page connects", async () => {
  const root = runtime();
  let time = Date.now();
  const { record, stop } = await serve(root, fake, mockRunner, () => time);
  const { origin, control, redeem, connect } = requests(record);
  try {
    const firstReg = await (await control("register", { registration })).json();
    const firstPath = (await redeem(launchUrl(firstReg.file))).headers.get("location")!;
    let feed1 = connect(firstPath + "status");
    await once(feed1, "message");

    // 1. Unused takeover link: first page can disconnect and reconnect freely.
    const unusedTakeover = await (await control("register", { registration, reopen: true })).json();
    expect(unusedTakeover.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/launch\/[a-f0-9]{64}$/);
    feed1.close();
    await once(feed1, "close");
    feed1 = connect(firstPath + "status");
    await once(feed1, "message");
    expect(feed1.readyState).toBe(WebSocket.OPEN);

    // 2. Redeemed takeover link whose page has NOT connected `/status` yet: first page can still reconnect,
    // and the pending credential expires after 60s.
    const halfTakeover = await (await control("register", { registration, reopen: true })).json();
    const halfRedeem = await redeem(halfTakeover.url);
    expect(halfRedeem.status).toBe(303);
    const halfPath = halfRedeem.headers.get("location")!;
    expect((await fetch(origin + halfPath + "config")).status).toBe(200);

    feed1.close();
    await once(feed1, "close");
    feed1 = connect(firstPath + "status");
    await once(feed1, "message");
    expect(feed1.readyState).toBe(WebSocket.OPEN);

    time += 61_000;
    expect((await fetch(origin + halfPath + "config")).status).toBe(403);
    expect((await fetch(origin + firstPath + "config")).status).toBe(200);

    // 3. Connected takeover page replaces the credential and closes the first feed with DUPLICATE + "moved".
    const liveTakeover = await (await control("register", { registration, reopen: true })).json();
    const livePath = (await redeem(liveTakeover.url)).headers.get("location")!;
    const oldClosed = once(feed1, "close");
    const feed2 = connect(livePath + "status");
    const ready2 = JSON.parse((await once(feed2, "message"))[0].toString());
    expect(ready2.ready).toBe(true);

    const [closeCode, closeReason] = await oldClosed;
    expect(closeCode).toBe(4003);
    expect(closeReason.toString()).toBe("moved");
    expect((await fetch(origin + firstPath + "config")).status).toBe(403);
    expect((await fetch(origin + livePath + "config")).status).toBe(200);
    feed2.close();
  } finally {
    stop();
  }
});
