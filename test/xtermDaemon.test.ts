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
import { claimRunner, openRunnerLog } from "../src/coordinatorRunner.js";
import { projectOwner } from "../src/ownerAttention.js";
import * as issueReport from "../src/issueReport.js";
import { fixture } from "./support/runLoopFixture.js";
import { ownerPaneFacts, runTmux, scopedCopyCommand, TmuxController, type TmuxRunner } from "../src/tmux.js";
import { appearance, probePty, serve } from "../src/xtermDaemon.js";
import * as ownerUi from "../src/xtermOwnerUi.js";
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


/** Run the real page script against a fake browser. */
const browserPage = async (key: number | string = 42, storage = new Map<string, string>(), notices: string[] = [],
  Notification = noticeClass(notices)) => {
  type Handler = (event?: unknown) => void;
  class Element {
    children: Element[] = [];
    textContent = ""; href = ""; style = {}; dataset = {}; disabled = false; clientWidth = 0; onclick?: () => void;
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
  const events = new Map<string, Handler>();
  const addEventListener = (name: string, handler: Handler) => events.set(name, handler);
  const document = { createElement: () => new Element(), getElementById: get, title: "", hidden: false, addEventListener };
  const sockets: Socket[] = [];
  const retries: Array<() => void> = [];
  class Socket {
    static OPEN = 1;
    readyState = 1;
    sent: unknown[] = [];
    onopen!: () => void;
    onmessage!: (event: {data: string}) => void;
    onclose!: (event: {code: number}) => void;
    constructor(readonly url: string) { sockets.push(this); }
    send(data: unknown) { this.sent.push(data); }
  }
  const focus = vi.fn();
  const terminals: Terminal[] = [];
  class Terminal {
    selection = "";
    input!: (text: string) => void;
    selected!: () => void;
    key!: (event: object) => boolean;
    osc!: (data: string) => boolean;
    parser = { registerOscHandler: (code: number, handler: (data: string) => boolean) => {
      expect(code).toBe(52);
      this.osc = handler;
    } };
    constructor(readonly options: Record<string, unknown>) { terminals.push(this); }
    loadAddon() {} open() {} reset() {} onBinary() {} focus = focus;
    onData(handler: (text: string) => void) { this.input = handler; }
    onSelectionChange(handler: () => void) { this.selected = handler; }
    attachCustomKeyEventHandler(handler: (event: object) => boolean) { this.key = handler; }
    hasSelection() { return !!this.selection; }
    getSelection() { return this.selection; }
    select(text: string) { this.selection = text; this.selected(); }
  }
  const clock = { now: 1000 };
  const writeText = vi.fn<(text: string) => Promise<void>>(async () => undefined);
  runInNewContext(readFileSync("templates/xterm/client.js", "utf8"), {
    document, location: { host: "localhost", pathname: "/" }, navigator: { clipboard: { writeText } },
    window: { Notification, addEventListener }, Notification, performance: { now: () => clock.now },
    atob, TextDecoder, TextEncoder,
    sessionStorage: { getItem: (k: string) => storage.get(k), setItem: (k: string, v: string) => storage.set(k, v) },
    fetch: async (path: string) => ({ok: true, json: () => path === "themes.json" ? { Basic: {} } :
      {key, agents: (key === "manual" ? agents : [...agents, { id: "control" }]).map(a => ({ id: a.id, theme: "Basic" })), generation: "one"}}),
    setTimeout: (fn: () => void) => retries.push(fn), clearTimeout: () => undefined,
    WebSocket: Socket, Terminal, FitAddon: { FitAddon: class {} }, ResizeObserver: class { observe() {} }
  });
  await wait(1);
  const message = (data: object) => sockets[0]!.onmessage({ data: JSON.stringify(data) });
  message({ ready: true, feed: "active" });
  const update = (text: string | null, question?: object) => message({ available: true, question, samples: [
    { id: "codex", status: "working", reasons: [] },
    projectOwner("claude", text === null ? null : ownerPaneFacts(text, "claude"))
  ] });
  return { update, get, document, focus, sockets, retries, terminals, message, clock, writeText, events, storage };
};
const noticeClass = (notices: string[]) => class {
  static permission = "default";
  static async requestPermission() { return this.permission = "granted"; }
  constructor(_title: string, options: {body: string}) { notices.push(options.body); }
};
const mouse = (button: number, x = 2, y = 2, end = "M") => `\x1b[<${button};${x};${y}${end}`;

/** A live page, with every terminal verified and the Codex tab selected. */
const copyPage = async () => {
  const page = await browserPage();
  page.message({ available: true, samples: [], coord: { state: "running" } });
  for (const socket of page.sockets.slice(1)) socket.onmessage({ data: '{"verified":true}' });
  const [codex, claude, control] = page.terminals;
  const drag = (terminal = codex!, motions = 1) => {
    terminal.input(mouse(0));
    for (let i = 0; i < motions; i++) terminal.input(mouse(32, 3 + i));
    terminal.input(mouse(0, 9, 2, "m"));
  };
  const osc = (text: string, target = "") => target + ";" + Buffer.from(text).toString("base64");
  const settle = () => wait(1);
  const press = (terminal = codex!, keys: object = { metaKey: true }) =>
    terminal.key({ type: "keydown", key: "c", preventDefault: () => undefined, ...keys });
  const copied = () => page.writeText.mock.calls.map(([text]) => text);
  return { ...page, codex: codex!, claude: claude!, control: control!, drag, osc, settle, press, copied, copy: page.get("copy") };
};

it("copies an owner's drag once, confirms it and keeps it for the button and Command-C", async () => {
  const { codex, claude, control, drag, osc, settle, press, copied, copy, get, retries, clock, sockets, storage } = await copyPage();
  expect(copy.disabled).toBe(true);
  const text = "\ufeffhéllo 🚀\nsecond line";
  drag();
  expect(codex.osc(osc(text))).toBe(true);
  expect(codex.osc(osc("again"))).toBe(true);
  await settle();
  expect(copied()).toEqual([text]);
  expect(copy).toMatchObject({ textContent: "Copied", disabled: false });
  retries.at(-1)!();
  expect(copy.textContent).toBe("Copy selection");
  copy.onclick!();
  expect(press()).toBe(false);
  expect(copied()).toEqual([text, text, text]);

  // The remembered text belongs to its tab, and Coord copies like any other tab.
  get("tabs").children[2]!.onclick!();
  expect(copy.disabled).toBe(true);
  drag(control);
  control.osc(osc("coord text"));
  expect(copied().at(-1)).toBe("coord text");
  get("tabs").children[0]!.onclick!();
  expect(copy.disabled).toBe(false);
  copy.onclick!();
  expect(copied().at(-1)).toBe(text);

  // Each report waits for the daemon, so a long drag's text can arrive seconds later.
  drag(codex, 400);
  clock.now += 4000;
  codex.osc(osc("long"));
  expect(copied().at(-1)).toBe("long");
  clock.now += 1000;
  for (const end of ["M", "m", "M", "m"]) codex.input(mouse(0, 5, 5, end));
  codex.osc(osc("word"));
  expect(copied().at(-1)).toBe("word");

  // A new browser selection wins. A later drag, which clears it in xterm.js, replaces it.
  codex.select("native");
  expect(press()).toBe(true);
  copy.onclick!();
  expect(copied().at(-1)).toBe("native");
  codex.select("");
  expect(copy.disabled).toBe(true);
  drag();
  codex.osc(osc("newer"));
  drag(); // No output: keep the earlier text.
  copy.onclick!();
  expect(copied().at(-1)).toBe("newer");

  const calls = copied().length;
  expect(press(codex, { ctrlKey: true })).toBe(true);
  expect(press(codex, { ctrlKey: true, metaKey: true })).toBe(true);
  expect(press(claude)).toBe(true);
  expect(copied()).toHaveLength(calls);
  expect(JSON.stringify([...storage])).not.toMatch(/newer|coord text/);
  const sent = sockets.flatMap(socket => socket.sent).map(data => typeof data === "string" ? data : Buffer.from(data as Uint8Array).toString());
  expect(sent.every(data => data.startsWith("\x1b[<"))).toBe(true);
});

it("ignores clipboard data that no owner gesture in the live view asked for", async () => {
  const page = await copyPage();
  const { codex, claude, drag, osc, copied, copy, get, clock, document, events, sockets, message } = page;
  const valid = osc("evil");
  const sent = () => sockets.reduce((total, socket) => total + socket.sent.length, 0);
  drag();
  codex.osc(osc("kept"));
  const refuse = (data: string, terminal = codex) => {
    const before = sent();
    expect(terminal.osc(data)).toBe(true);
    expect(sent()).toBe(before);
    expect(copied()).toEqual(["kept"]);
  };
  const settleClick = () => { clock.now += 20000; };
  refuse(valid);
  settleClick();
  for (const end of ["M", "m"]) codex.input(mouse(0, 5, 5, end));
  refuse(valid);
  for (const end of ["M", "m"]) codex.input(mouse(0, 9, 9, end)); // Quick, but another cell.
  refuse(valid);
  codex.input(mouse(32));
  codex.input(mouse(0, 5, 5, "m"));
  refuse(valid);
  drag();
  clock.now += 2051;
  refuse(valid);
  drag(claude); // Not the selected tab.
  refuse(valid, claude);

  drag();
  for (const data of ["c;?", ";?", "?", "", ";", "c;" + valid.slice(1), "p" + valid, "x" + valid, ";" + valid, valid + ";c",
    ";ab*d", valid.slice(0, -1), ";/+8=", ";" + "A".repeat(1048580)]) refuse(data);

  // Leaving the view ends the gesture, even if the owner comes straight back.
  const tab = (index: number) => get("tabs").children[index]!.onclick!();
  const cancels: Record<string, () => void> = {
    switch: () => { tab(1); tab(0); },
    blur: () => events.get("blur")!(),
    hide: () => {
      document.hidden = true;
      events.get("visibilitychange")!();
      document.hidden = false;
    },
    reconnect: () => {
      const socket = sockets.find(item => item.url.endsWith("/codex"))!;
      socket.onmessage({ data: '{"verified":false}' });
      socket.onmessage({ data: '{"verified":true}' });
    },
  };
  for (const cancel of Object.values(cancels)) {
    drag();
    cancel();
    refuse(valid);
  }
  copy.onclick!();
  expect(copied()).toEqual(["kept", "kept"]);
  page.writeText.mockClear();

  drag();
  codex.select("native");
  codex.osc(valid);
  expect(copied()).toEqual([]);
  codex.select("");

  // Only set-clipboard on forwards program output. A named target is refused without using up the
  // gesture. An empty one looks exactly like tmux's: the owner accepted that limit for issue 340.
  drag();
  codex.osc(osc("evil", "c"));
  codex.osc(osc("genuine"));
  expect(copied()).toEqual(["genuine"]);
  drag();
  codex.osc(valid);
  codex.osc(osc("genuine"));
  expect(copied()).toEqual(["genuine", "evil"]);

  drag();
  message({ finished: { report: "Done", url: "" } });
  codex.osc(osc("late"));
  expect(copied()).toEqual(["genuine", "evil"]);
  expect(copy.disabled).toBe(true);
});

it("explains a refused copy, retries it and never relabels another view", async () => {
  const { codex, drag, osc, settle, press, copied, copy, get, retries, writeText, message, sockets } = await copyPage();
  const refuse = () => writeText.mockRejectedValueOnce(new Error("NotAllowedError"));
  refuse();
  drag();
  codex.osc(osc("text"));
  await settle();
  expect(copy).toMatchObject({ textContent: "Copy blocked: click here or press ⌘C", disabled: false });
  expect(press()).toBe(false);
  await settle();
  expect(copy.textContent).toBe("Copied");
  refuse();
  copy.onclick!();
  await settle();
  expect(copy.textContent).toBe("Use system copy");
  retries.at(-1)!();
  expect(copy.textContent).toBe("Copy selection");
  copy.onclick!();
  expect(copied()).toEqual(["text", "text", "text", "text"]);

  refuse();
  drag();
  codex.osc(osc("late"));
  get("tabs").children[1]!.onclick!();
  await settle();
  expect(copy.textContent).toBe("Copy selection");

  // The status feed can report a drop while the terminal socket is still open.
  get("tabs").children[0]!.onclick!();
  drag();
  codex.osc(osc("mine"));
  await settle();
  message({ available: true, samples: [], dropped: ["claude"] });
  expect(copy).toMatchObject({ textContent: "Copied", disabled: false });
  refuse();
  copy.onclick!();
  drag();
  message({ available: true, samples: [], dropped: ["claude", "codex"] });
  const calls = copied().length;
  codex.osc(osc("after drop"));
  await settle();
  expect(copied()).toHaveLength(calls);
  expect(press()).toBe(true);
  expect(copy).toMatchObject({ textContent: "Copy selection", disabled: true });
  expect(sockets.find(socket => socket.url.endsWith("/codex"))!.readyState).toBe(1);
});

it("keeps a hidden terminal's banner and alert across focus, uncertainty and reload", async () => {
  const storage = new Map<string, string>();
  const notices: string[] = [];
  const Notification = noticeClass(notices);
  const page = (key?: number | string) => browserPage(key, storage, notices, Notification);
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
  expect(reload.get("tabs").children[2].textContent).toBe("Coord");
  reload.get("attention").children[0].onclick!();
  expect(reload.focus.mock.instances.at(-1)).toBe(reload.terminals[2]);
  const result = await page();
  result.message({ finished: { report: "Done", url: "https://github.com/example/app/pull/1" } });
  expect(result.get("report").textContent).toBe("Done");
  expect(result.get("pull").href).toMatch(/^https:/);
  result.sockets[0].onclose({ code: 1006 });
  expect(result.get("count").textContent).toBe("Complete");
  result.message({ finished: { status: "Needs attention", report: "Cleanup failed" } });
  expect(result.get("count").textContent).toBe("Needs attention");
  expect(result.get("report").textContent).toBe("Cleanup failed");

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
  expect(manual.terminals).toHaveLength(2);
  manual.sockets[0]!.onclose({ code: 4001 });
  expect(manual.get("count").textContent).toContain("coord manual");
  expect(manual.retries).toHaveLength(0);
  const duplicate = await page();
  duplicate.sockets[0]!.onclose({ code: 4003 });
  expect(duplicate.get("count").textContent).toContain("another tab");
  expect(duplicate.retries).toHaveLength(0);
  expect(duplicate.terminals.every(t => t.options.disableStdin)).toBe(true);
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
it("moves the active credential only when a remote replacement connects its status feed", async () => {
  const { record, stop } = await serve(runtime(), fake, mockRunner);
  const { origin, control, redeem, connect } = requests(record);
  try {
    const link = async () => {
      const { code } = await (await control("register", { registration, reopen: true })).json();
      return origin + "/launch/" + code;
    };
    const path = (await redeem(await link())).headers.get("location")!;
    const first = connect(path + "status");
    await once(first, "message");
    const url = await link();
    expect((await fetch(origin + path)).status).toBe(200);
    const next = (await redeem(url)).headers.get("location")!;
    expect((await redeem(url)).status).toBe(403);
    expect((await fetch(origin + next + "config")).status).toBe(200);
    expect(first.readyState).toBe(WebSocket.OPEN);
    first.close();
    await once(first, "close");
    const again = connect(path + "status");
    await once(again, "message");
    const moved = once(again, "close");
    const replacement = connect(next + "status");
    await once(replacement, "message");
    expect((await moved)[0]).toBe(4003);
    expect((await fetch(origin + path)).status).toBe(403);
    expect(replacement.readyState).toBe(WebSocket.OPEN);
  } finally { stop(); }
});

it("includes the redacted crash from a dead control pane after the stopped log", async () => {
  const { root, paths } = fixture({ roster: ["codex", "claude"] });
  mkdirSync(join(root, "owner-ui"), { mode: 0o700 });
  openRunnerLog(paths, randomUUID()).write("controls banner\n");
  const { record, stop } = await serve(root, fake, async args => {
    if (args.at(-1)?.includes("pane_dead_status")) return { exitCode: 0, stdout: "1:17:", stderr: "" };
    if (args.includes("capture-pane")) return { exitCode: 0, stdout: "controls banner\nError: crash\nBearer private", stderr: "" };
    const result = await mockRunner(args.map(arg => arg.replace("coord-1", primary.session)));
    return { ...result, stdout: result.stdout.replace(primary.session, "coord-1") };
  });
  const { control, redeem, connect } = requests(record);
  try {
    const spec = { ...registration, key: 1, primary: { ...primary, session: "coord-1" }, start: startIdentity(root, 1) };
    const { file } = await (await control("register", { registration: spec })).json();
    const path = (await redeem(launchUrl(file))).headers.get("location")!;
    const status = connect(path + "status");
    let coord: { state: string; exitCode: number; output: string } | undefined;
    status.on("message", data => { coord = JSON.parse(data.toString()).coord; });
    await expect.poll(() => coord).toMatchObject({
      state: "stopped", exitCode: 17, output: "controls banner\nError: crash\nBearer [redacted]"
    });
  } finally { stop(); }
});

it("updates the retained report with hook failures and clone refusals after the primary is gone", async () => {
  const { root, paths } = fixture({ roster: ["codex", "claude"] });
  mkdirSync(join(root, "owner-ui"), { mode: 0o700 });
  const hook = { name: "grade", status: "running" as const, pid: null, error: null, exitCode: null, logPath: "/logs/grade" };
  const url = "https://github.com/example/app/pull/123";
  mutateCursorsState(paths, s => ({ ...s, completed: true, publication: { ...s.publication, url },
    postComplete: [hook], teardown: { exitCode: null } }));
  const { record, stop } = await serve(root, fake, mockRunner);
  const { origin, control, redeem, connect } = requests(record);
  try {
    const spec = { ...registration, key: 1, primary: null, start: startIdentity(root, 1) };
    const { file } = await (await control("register", { registration: spec })).json();
    const path = (await redeem(launchUrl(file))).headers.get("location")!;
    const feed = connect(path + "status");
    let latest: { report: string; status: string; url: string } | undefined;
    feed.on("message", data => { latest = JSON.parse(data.toString()).finished; });
    await expect.poll(() => latest?.status).toBe("Cleanup pending");
    expect(latest?.report).toContain("'grade' running");
    mutateCursorsState(paths, s => ({ ...s, postComplete: [{ ...hook, status: "failed", exitCode: 3, error: "Bearer private" }] }));
    await expect.poll(() => latest?.report, { timeout: 4500 }).toContain("'grade' failed (exit 3)");
    mutateCursorsState(paths, s => ({ ...s, teardown: {
      exitCode: 1, refused: [{ agent: "codex", reason: "unrelated changes" }]
    } }));
    await expect.poll(() => latest?.report, { timeout: 4500 }).toContain("Clone reset refused for codex: unrelated changes");
    expect(latest).toMatchObject({ status: "Needs attention", url });
    expect(latest?.report).toContain("coord reset-clones 1");
    expect(latest?.report).toContain("'grade' failed (exit 3)");
    expect(latest?.report).not.toContain("private");
    expect((await (await fetch(origin + path + "config")).json()).finished).toEqual(latest);
  } finally { stop(); }
});

it.each(["missing", "corrupt"])("serves a cached completion across upgrades with %s lifecycle data", async lifecycle => {
  const { root, paths } = fixture({ roster: ["codex", "claude"] });
  mkdirSync(join(root, "owner-ui"), { mode: 0o700 });
  let gone = false;
  const { record, stop } = await serve(root, fake, async args => {
    if (gone) return { exitCode: 1, stdout: "", stderr: "no server running" };
    const result = await mockRunner(args.map(arg => arg.replace("coord-1", primary.session)));
    return { ...result, stdout: result.stdout.replace(primary.session, "coord-1") };
  });
  const { origin, control, redeem, connect } = requests(record);
  const spec = { ...registration, key: 1, primary: { ...primary, session: "coord-1" }, start: startIdentity(root, 1) };
  const render = vi.spyOn(issueReport, "renderIssueReport");
  try {
    const { file } = await (await control("register", { registration: spec })).json();
    const path = (await redeem(launchUrl(file))).headers.get("location")!;
    const config = async () => (await fetch(origin + path + "config")).json();
    expect((await config()).agents[0].id).toBe("control");
    const url = "https://github.com/example/app/pull/123";
    if (lifecycle === "corrupt") writeFileSync(paths.agentLifecycle, "{bad");
    else rmSync(paths.agentLifecycle, { force: true });
    mutateCursorsState(paths, s => ({ ...s, completed: true, publication: { ...s.publication, url } }));
    gone = true;
    const status = connect(path + "status");
    const [first] = await once(status, "message");
    expect(JSON.parse(first.toString()).finished.url).toBe(url);
    expect((await config()).finished).toMatchObject({ url, report: expect.stringContaining(url) });
    if (lifecycle === "corrupt") expect(readFileSync(paths.agentLifecycle, "utf8")).toBe("{bad");
    else expect(existsSync(paths.agentLifecycle)).toBe(false);
    const titles = new TmuxController(mockRunner, null, null, null, undefined, "test").ownerTerminalTitles(1, ["codex"]);
    await control("finish", { titles });
    expect((await config()).finished.url).toBe(url);
    const { code } = await (await control("register", { registration: { ...spec, primary: null }, reopen: true })).json();
    expect((await redeem(origin + "/launch/" + code)).status).toBe(303);
    expect(render).toHaveBeenCalledOnce();
    mutateCursorsState(paths, s => ({ ...s, publication: { ...s.publication, url: url + "4" } }));
    render.mockImplementationOnce(() => { throw new Error("report unavailable"); });
    expect((await fetch(origin + path + "config")).status).toBe(403);
    expect((await control("health")).status).toBe(200);
    expect((await config()).finished.url).toBe(url + "4");
    expect(render).toHaveBeenCalledTimes(3);
    await control("close", { titles });
    expect((await fetch(origin + path)).status).toBe(403);
  } finally { render.mockRestore(); stop(); }
});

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

const scenarios = ["manual", "console", "drop during input", "drop during registration", "drop during status"] as const;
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
    if (scenario === "console") {
      const command = await runner(["new-window", "-d", "-t", target, "-n", "control", "-P", "-F", "#{pane_id}", "cat"]);
      vi.stubEnv("TMUX_PANE", command.stdout.trim());
      const owner = claimRunner(root, 1, "coordinator");
      const log = openRunnerLog(paths, owner.row.token);
      try {
        const states: string[] = [];
        feed.on("message", data => states.push(data.toString()));
        await expect.poll(() => states.at(-1), { timeout: 5500 }).toContain('"state":"running"');
        const consoleView = await terminal("control");
        consoleView.socket.send(Buffer.from("answer\r"));
        await expect.poll(() => capture("control")).toContain("answer");
        consoleView.socket.send(Buffer.from("\x1b[200~whole\x1btext\x1b[201~"));
        await expect.poll(() => capture("control")).toContain("wholetext");

        // Real drags: tmux's copy must reach the page's clipboard, and never the host's.
        const sink = join(root, "host-clipboard");
        expect((await runner(["set-option", "-g", "mode-keys", "emacs", ";", "set-option", "-s", "copy-command",
          scopedCopyCommand(`cat > '${sink}'`)])).exitCode).toBe(0);
        const page = await copyPage();
        const drag = async (id: string, socket: WebSocket, index: number, from: string, to: string, expected: string) => {
          const pane = tmux.target(key, id);
          const display = async (format: string) => (await runner(["display-message", "-p", "-t", pane, format])).stdout.trim();
          const mode = () => display("#{pane_in_mode}");
          const before = await mode();
          const [scrolled, height] = (await display("#{scroll_position}:#{pane_height}")).split(":").map(Number);
          const shown = (await runner(["capture-pane", "-p", "-S", String(-scrolled!), "-E", String(height! - 1 - scrolled!), "-t", pane])).stdout.split("\n");
          const at = (text: string) => [shown.findIndex(row => row.includes(text)) + 1, shown.find(row => row.includes(text))!.indexOf(text) + 1] as const;
          const [top, left] = at(from);
          const [bottom, column] = at(to);
          const right = column + to.length;
          let output = "";
          const collect = (data: Buffer, binary: boolean) => { if (binary) output += data.toString("latin1"); };
          socket.on("message", collect);
          const reports = [mouse(0, left, top), mouse(32, left + 1, top), mouse(32, right, bottom), mouse(0, right, bottom, "m")];
          for (const report of reports.slice(0, 3)) socket.send(Buffer.from(report));
          // tmux drops the copy if the release arrives before its copy mode is drawn.
          await expect.poll(() => display("#{pane_in_mode}#{selection_present}")).toBe("11");
          await wait(100);
          socket.send(Buffer.from(reports[3]!));
          const sequence = () => {
            const rest = output.split("\x1b]52;")[1];
            return rest?.includes("\x07") ? rest.split("\x07")[0] : undefined;
          };
          await expect.poll(sequence, { timeout: 4000 }).toBeDefined();
          socket.off("message", collect);
          expect(Buffer.from(sequence()!.split(";")[1]!, "base64").toString()).toBe(expected);
          await expect.poll(mode).toBe("0");
          page.get("tabs").children[index]!.onclick!();
          for (const report of reports) page.terminals[index]!.input(report);
          page.terminals[index]!.osc(sequence()!);
          expect(page.copied().at(-1)).toBe(expected);
          return before;
        };
        await drag("control", consoleView.socket, 2, "wholetext", "wholetext", "wholetext");
        const tty = (await runner(["display-message", "-p", "-t", tmux.target(key, "codex"), "#{pane_tty}"])).stdout.trim();
        writeFileSync(tty, Array.from({ length: 60 }, (_, i) => `history-${i}-end\r\n`).join("") + "AA héllo 🚀\r\nsecond ZZ\r\n");
        await expect.poll(() => capture("codex")).toContain("second ZZ");
        expect(await drag("codex", a.socket, 0, "héllo", "second", "héllo 🚀\nsecond")).toBe("0");
        for (let i = 0; i < 5; i++) a.socket.send(Buffer.from(mouse(64, 5, 5)));
        const position = async () => Number((await runner(["display-message", "-p", "-t", tmux.target(key, "codex"), "#{scroll_position}"])).stdout);
        await expect.poll(position).toBeGreaterThan(15);
        expect(await drag("codex", a.socket, 0, "history-20-end", "history-20-end", "history-20-end")).toBe("1");
        expect(existsSync(sink)).toBe(false);
        log.write("launcher died\n");
        log.finish(17);
        owner.release();
        const successor = claimRunner(root, 1, "coordinator");
        try {
          const closed = once(consoleView.socket, "close");
          consoleView.socket.send(Buffer.from("stale\r"));
          await closed;
          expect(await capture("control")).not.toContain("stale");
        } finally { successor.release(); }
        await expect.poll(() => states.at(-1), { timeout: 5500 }).toContain("launcher died");
        expect(states.at(-1)).toContain("coord run --issue 1");
        expect(states.at(-1)).toContain('"exitCode":17');
        expect(states.at(-1)).not.toContain("[coord log ");
      } finally { owner.release(); vi.unstubAllEnvs(); }
      return;
    }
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
