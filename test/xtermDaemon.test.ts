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
import { claimCoordinator, openCoordinatorLog } from "../src/coordinatorRunner.js";
import { startIdentity, browserBatch, discoverDaemon, viewerControl, daemonAddress, daemonFile, nativePty, readDaemon, type Pty, type SpawnPty } from "../src/xtermOwnerUi.js";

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
  const page = async (key: number | string = 42, control?: object) => {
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
        {key, agents: agents.map(a => ({ id: a.id, theme: "Basic" })), generation: "one", control}}),
      setTimeout: (fn: () => void) => retries.push(fn), WebSocket: Socket, Terminal, FitAddon: { FitAddon: class {} }, ResizeObserver: class { observe() {} }
    });
    await wait(1);
    const message = (data: object) => sockets[0]!.onmessage({ data: JSON.stringify(data) });
    message({ ready: true, feed: "active" });
    const update = (text: string | null, question?: object) => message({ available: true, question, samples: [
      { id: "codex", status: "working", reasons: [] },
      projectOwner("claude", text === null ? null : ownerPaneFacts(text, "claude"))
    ] });
    return { update, get, document, focus, sockets, retries, terminals, message };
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
  expect(reload.get("tabs").children[1]!.children[0]!.textContent).toBe("left issue");
  sockets[0]!.onclose({ code: 4001 });
  expect(reload.get("count").textContent).toContain("coord attach 42");
  expect(retries).toHaveLength(0);
  const manual = await page("manual");
  manual.sockets[0]!.onclose({ code: 4001 });
  expect(manual.get("count").textContent).toContain("coord manual");
  expect(manual.retries).toHaveLength(0);
  const duplicate = await page();
  duplicate.sockets[0]!.onclose({ code: 4003 });
  expect(duplicate.get("count").textContent).toContain("another tab");
  expect(duplicate.retries).toHaveLength(0);
  expect(duplicate.terminals.every(t => t.options.disableStdin)).toBe(true);
  expect(duplicate.get("tabs").children.map(tab => tab.textContent)).toEqual(["codex", "claude"]);

  // The Coord tab: a question opens it, and it says what happened to the coordinator.
  const hosted = await page(42, { id: "control", theme: "Basic" });
  const [tab, panel] = [hosted.get("tabs").children[2]!, hosted.get("panels").children[2]! as unknown as { inert: boolean; children: { children: { tag: string; textContent: string; href: string }[] }[] }];
  const shown = () => { const read = (el: { textContent: string; children: unknown[] }): string => [el.textContent, ...(el.children as typeof el[]).map(read)].join(" "); return read(panel.children[0] as never); };
  expect(tab.textContent).toBe("Coord");
  hosted.message({ available: true, samples: [], console: { state: "live" }, question: { id: "q1", agent: null } });
  expect(hosted.sockets.at(-1)!.url).toMatch(/active\/term\/control$/);
  expect(panel.inert).toBe(true);
  hosted.get("attention").children[0]!.onclick!();
  expect(panel.inert).toBe(false);
  hosted.message({ available: true, samples: [], console: { state: "stopped", code: 1, lines: ["coord: disk full"], resume: "coord run --issue 42" } });
  expect(shown()).toMatch(/stopped \(exit code 1\).*coord run --issue 42.*disk full/);
  hosted.message({ available: true, samples: [], console: { state: "live" } });
  expect(shown().trim()).toBe("");
  hosted.message({ available: true, samples: [], console: { state: "stopped", code: 0, lines: [], resume: "x" },
    result: { report: "Final commit abc", url: "https://github.com/example/fixture/pull/7" } });
  expect(shown()).toMatch(/Issue #42 is complete.*pull\/7.*Final commit abc/);
  expect(hosted.get("count").textContent).toBe("Issue complete");
  hosted.sockets[0]!.onclose({ code: 4003, reason: "moved" });
  expect(hosted.get("count").textContent).toContain("moved to a newer page");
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

it("keeps the open page in charge until a remote link's own page connects", async () => {
  let time = Date.now();
  const { record, stop } = await serve(runtime(), fake, mockRunner, () => time);
  const { control, origin, redeem, connect } = requests(record);
  const remote = async () => (await redeem(`${origin}/launch/${(await (await control("register", { registration, remote: true })).json()).code}`)).headers.get("location")!;
  const feed = async (path: string) => { const socket = connect(path + "status"); await once(socket, "message"); return socket; };
  try {
    const first = await remote();
    let open = await feed(first);
    const reconnects = async () => { const closed = once(open, "close"); open.close(); await closed; open = await feed(first); };
    expect((await (await control("register", { registration, remote: true })).json()).code).toMatch(/^[a-f0-9]{64}$/);
    await reconnects();
    const unused = await remote();
    await reconnects();
    time += 61_000;
    await once(connect(unused + "status"), "error");
    const second = await remote();
    const moved = once(open, "close");
    const next = await feed(second);
    expect((await moved).map(String)).toEqual(["4003", "moved"]);
    await once(connect(first + "status"), "error");
    expect(next.readyState).toBe(WebSocket.OPEN);
    expect(await (await fetch(origin + second + "config")).json()).not.toHaveProperty("control");
  } finally { stop(); }
});

it("shows a coordinator's console, then why it stopped, then the finished result", { timeout: 40000 }, async ctx => {
  let spawn: SpawnPty;
  try { spawn = nativePty(false); } catch { return ctx.skip(); }
  if (await probePty(spawn) !== "node-pty ready") return ctx.skip();
  const { root, paths } = fixture({ roster: ["codex"] });
  mkdirSync(join(root, "owner-ui"), { mode: 0o700 });
  const runner: TmuxRunner = args => runTmux(["-L", "coord-console-" + process.pid, "-f", "/dev/null", ...args]);
  const tmux = new TmuxController(runner, null, null, null, undefined, "test", null, null, "xterm");
  const target = tmux.sessionName(1);
  // The real key parser, recording what it was asked to do.
  const calls = join(root, "calls");
  const script = join(root, "console.mjs");
  writeFileSync(script, `import { appendFileSync } from "node:fs";
import { startInteractiveSession } from ${JSON.stringify(join(ensureBuilt(), "../interactive.js"))};
const call = name => text => { appendFileSync(${JSON.stringify(calls)}, name + ":" + (text ?? "") + "\\n"); return name; };
startInteractiveSession({ input: process.stdin, output: process.stdout, readQuestion: () => null, signal: new AbortController().signal, stop: call("quit"),
  commands: { status: call("status"), togglePause: call("pause"), steer: call("steer"), agents: () => [], holds: () => [] } });
`);
  const called = () => existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [];
  if ((await runner(["new-session", "-d", "-s", target, "-n", "control", process.execPath, script])).exitCode) return ctx.skip();
  const { record, stop } = await serve(root, spawn);
  try {
    await runner(["new-window", "-d", "-t", target, "-n", "codex", "cat"]);
    const pane = (await runner(["display-message", "-p", "-t", `=${target}:=control`, "#{pane_id}"])).stdout.trim();
    await expect.poll(() => tmux.capturePane(`=${target}:=control`)).toContain("coord [? help]");
    const coordinate = () => {
      const result = claimCoordinator(root, 1, "coordinator", { pane });
      if (!("claim" in result)) throw new Error("not claimed");
      return result.claim;
    };
    const { control, redeem, connect } = requests(record);
    const spec = { ...registration, key: 1, agents: agents.slice(0, 1), primary: await tmux.primaryIdentity(1), start: startIdentity(root, 1) };
    let claim = coordinate();
    const path = (await redeem(launchUrl((await (await control("register", { registration: spec })).json()).file))).headers.get("location")!;
    const load = async () => {
      const feed = connect(path + "status");
      const messages: { feed: string; console?: { state: string; lines: string[] }; result?: { report: string; url: string | null } }[] = [];
      feed.on("message", data => messages.push(JSON.parse(String(data))));
      await expect.poll(() => messages.at(-1)?.console, { timeout: 5000 }).toBeTruthy();
      return { feed, id: messages[0]!.feed, latest: () => messages.at(-1)! };
    };
    const reload = async (old: { feed: WebSocket }) => { const closed = once(old.feed, "close"); old.feed.close(); await closed; return load(); };
    const open = async (id: string) => {
      const socket = connect(`${path}${id}/term/control`);
      const verified: boolean[] = [];
      socket.on("message", (data, binary) => { if (!binary) verified.push(JSON.parse(String(data)).verified); });
      await expect.poll(() => verified.at(-1), { timeout: 6000 }).toBe(true);
      return socket;
    };
    let page = await load();
    expect(page.latest().console).toMatchObject({ state: "live" });
    let console = await open(page.id);
    const type = (text: string) => console.send(Buffer.from(text));
    type("s");
    await expect.poll(called).toEqual(["status:"]);
    // A paste arrives whole and is never a command, however large it is.
    type(`\x1b[200~${"x".repeat(200_000)}q\x1b[201~`);
    type("/");
    type(`\x1b[200~steer ${"y".repeat(1500)}q\x1b[201~`);
    type("\r");
    await expect.poll(called, { timeout: 5000 }).toEqual(["status:", `steer:${"y".repeat(1500)}q`]);

    // The same pane, but no longer this coordinator: a key already on its way goes nowhere.
    const gone = once(console, "close");
    claim.release();
    type("p");
    await gone;
    await once(connect(`${path}${page.id}/term/control`), "error");
    openCoordinatorLog(paths).write("Working\ncoord: push failed: https://owner:hunter2@example.com/x.git\n");
    page = await reload(page);
    expect(page.latest().console).toMatchObject({ state: "stopped", code: null, resume: expect.stringContaining("coord run --issue 1") });
    expect(page.latest().console!.lines.join("\n")).toMatch(/Working\ncoord: push failed/);
    expect(JSON.stringify(page.latest())).not.toContain("hunter2");
    claim = coordinate();
    await expect.poll(() => page.latest().console, { timeout: 5000 }).toEqual({ state: "live", token: claim.token });
    console = await open(page.id);
    type("s");
    await expect.poll(called).toHaveLength(3);
    expect(called()).not.toContain("pause:");

    // Completion is saved before the coordinator ends. The page stays, also without its session.
    mutateCursorsState(paths, state => ({ ...state, completed: true }));
    await expect.poll(() => page.latest().result?.report, { timeout: 5000 }).toContain("issue 1");
    expect(page.latest().console).toMatchObject({ state: "live" });
    page = await reload(page);
    expect(page.latest().result?.report).toContain("issue 1");
    claim.release();
    await runner(["kill-session", "-t", "=" + target]);
    const titles = tmux.ownerTerminalTitles(1, ["codex"]);
    await control("finish", { titles });
    page = await reload(page);
    expect(page.latest()).toMatchObject({ console: { state: "stopped" }, result: { report: expect.stringContaining("issue 1") } });
    const closed = once(page.feed, "close");
    await control("close", { titles });
    expect((await closed)[0]).toBe(4001);
    expect((await fetch(daemonAddress(record) + path)).status).toBe(403);
    // It can be opened again later, when nothing of its session is left.
    const later = await (await control("register", { registration: { ...spec, primary: null }, remote: true })).json();
    expect(later.code).toMatch(/^[a-f0-9]{64}$/);
  } finally { stop(); await wait(20); await runner(["kill-server"]); }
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
