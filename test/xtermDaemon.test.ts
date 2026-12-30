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


const clientSource = readFileSync("templates/xterm/client.js", "utf8");

type PageOptions = {
  key?: number | string;
  storage?: Map<string, string>;
  notices?: string[];
  permission?: { value: string };
  clipboard?: { writeText?: (text: string) => Promise<void> } | null;
  finished?: { report: string; url?: string | null; status?: string };
  ready?: boolean;
};

const createBrowserPage = async ({
  key = 42,
  storage = new Map<string, string>(),
  notices = [],
  permission = { value: "default" },
  clipboard = null,
  finished,
  ready = true
}: PageOptions = {}) => {
  class Notification {
    static get permission() { return permission.value; }
    static async requestPermission() { return permission.value = "granted"; }
    constructor(_title: string, options: { body: string }) { notices.push(options.body); }
  }
  class Element {
    children: Element[] = [];
    textContent = "";
    href = "";
    style: Record<string, string> = {};
    dataset: Record<string, string> = {};
    disabled = false;
    hidden = false;
    inert = false;
    className = "";
    id = "";
    clientWidth = 800;
    clientHeight = 400;
    onclick?: () => unknown;
    append(el: Element) { this.children.push(el); }
    replaceChildren() { this.children = []; }
    scrollIntoView() {}
    setAttribute() {}
  }
  const nodes = new Map<string, Element>();
  const get = (name: string) => {
    if (!nodes.has(name)) {
      const el = new Element();
      if (name === "copy") el.textContent = "Copy selection";
      nodes.set(name, el);
    }
    return nodes.get(name)!;
  };
  const docListeners = new Map<string, Array<() => void>>();
  const winListeners = new Map<string, Array<() => void>>();
  const addListener = (map: Map<string, Array<() => void>>) => (type: string, fn: () => void) => {
    const list = map.get(type) ?? [];
    list.push(fn);
    map.set(type, list);
  };
  const emitEvent = (map: Map<string, Array<() => void>>, type: string) => {
    for (const fn of map.get(type) ?? []) fn();
  };
  const document = {
    createElement: () => new Element(),
    getElementById: get,
    title: "",
    hidden: false,
    addEventListener: addListener(docListeners)
  };
  const windowObj = {
    Notification,
    addEventListener: addListener(winListeners)
  };
  const sockets: Socket[] = [];
  class Socket {
    static OPEN = 1;
    readyState = 1;
    bufferedAmount = 0;
    binaryType = "";
    sent: unknown[] = [];
    onopen?: () => void;
    onmessage!: (event: { data: string | ArrayBuffer }) => void;
    onclose!: (event: { code: number; reason?: string }) => void;
    constructor(readonly url: string) { sockets.push(this); }
    send(data: unknown) { this.sent.push(data); }
    close() { this.readyState = 3; }
  }
  let clock = 1000;
  let nextTimerId = 1;
  type TimerEntry = { id: number; fn: () => void; at: number };
  const timers: TimerEntry[] = [];
  const retries: Array<() => void> = [];
  const setTimer = (fn: () => void, ms = 0) => {
    const id = nextTimerId++;
    timers.push({ id, fn, at: clock + ms });
    retries.push(fn);
    return id;
  };
  const clearTimer = (id: number) => {
    const idx = timers.findIndex(entry => entry.id === id);
    if (idx >= 0) {
      const [removed] = timers.splice(idx, 1);
      const retryIdx = retries.indexOf(removed!.fn);
      if (retryIdx >= 0) retries.splice(retryIdx, 1);
    }
  };
  const advance = (ms: number) => {
    clock += ms;
    while (true) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > clock) break;
      timers.shift();
      const retryIdx = retries.indexOf(next.fn);
      if (retryIdx >= 0) retries.splice(retryIdx, 1);
      next.fn();
    }
  };
  const focus = vi.fn();
  const terminals: Terminal[] = [];
  class Terminal {
    cols = 80;
    rows = 24;
    private selection = "";
    private dataListeners: Array<(data: string) => void> = [];
    private selectionListeners: Array<() => void> = [];
    private keyHandler?: (event: {
      type: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean;
      key: string; preventDefault: () => void;
    }) => boolean;
    private oscHandlers = new Map<number, (data: string) => boolean>();
    parser = {
      registerOscHandler: (id: number, cb: (data: string) => boolean) => {
        this.oscHandlers.set(id, cb);
        return { dispose: () => { this.oscHandlers.delete(id); } };
      }
    };
    constructor(readonly options: Record<string, unknown>) { terminals.push(this); }
    loadAddon() {}
    open() {}
    reset() {}
    write() {}
    onData(cb: (data: string) => void) { this.dataListeners.push(cb); }
    onBinary() {}
    onSelectionChange(cb: () => void) { this.selectionListeners.push(cb); }
    attachCustomKeyEventHandler(cb: NonNullable<Terminal["keyHandler"]>) { this.keyHandler = cb; }
    hasSelection() { return this.selection.length > 0; }
    getSelection() { return this.selection; }
    setSelection(text: string) {
      this.selection = text;
      for (const cb of this.selectionListeners) cb();
    }
    emitData(data: string) {
      for (const cb of this.dataListeners) cb(data);
    }
    osc(id: number, data: string) {
      return this.oscHandlers.get(id)?.(data);
    }
    keydown(event: {
      type?: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; key: string;
    }) {
      let prevented = false;
      const result = this.keyHandler ? this.keyHandler({
        type: event.type ?? "keydown",
        metaKey: !!event.metaKey,
        ctrlKey: !!event.ctrlKey,
        altKey: !!event.altKey,
        shiftKey: !!event.shiftKey,
        key: event.key,
        preventDefault: () => { prevented = true; }
      }) : true;
      return { result, prevented };
    }
    focus = focus;
  }
  const navigatorObj = clipboard === null ? {} : { clipboard };
  runInNewContext(clientSource, {
    document,
    location: { host: "localhost", pathname: "/" },
    navigator: navigatorObj,
    window: windowObj,
    Notification,
    sessionStorage: { getItem: (k: string) => storage.get(k), setItem: (k: string, v: string) => storage.set(k, v) },
    fetch: async (path: string) => ({
      ok: true,
      json: () => path === "themes.json"
        ? { Basic: {} }
        : {
          key,
          finished,
          agents: (key === "manual" ? agents : [...agents, { id: "control" }]).map(a => ({ id: a.id, theme: "Basic" })),
          generation: "one"
        }
    }),
    setTimeout: setTimer,
    clearTimeout: clearTimer,
    performance: { now: () => clock },
    atob,
    TextDecoder,
    TextEncoder,
    WebSocket: Socket,
    Terminal,
    FitAddon: { FitAddon: class { fit() {} } },
    ResizeObserver: class { observe() {} }
  });
  await wait(1);
  const message = (data: object) => sockets[0]!.onmessage({ data: JSON.stringify(data) });
  if (ready) message({ ready: true, feed: "active" });
  const update = (text: string | null, question?: object) => message({
    available: true,
    question,
    samples: [
      { id: "codex", status: "working", reasons: [] },
      projectOwner("claude", text === null ? null : ownerPaneFacts(text, "claude"))
    ]
  });
  const verifyTerm = (id: string, ok = true) => {
    const sock = [...sockets].reverse().find(s => s.url.endsWith("/term/" + id));
    sock?.onmessage({ data: JSON.stringify({ verified: ok }) });
    return sock;
  };
  const blur = () => emitEvent(winListeners, "blur");
  const setHidden = (hidden: boolean) => {
    document.hidden = hidden;
    emitEvent(docListeners, "visibilitychange");
  };
  return {
    update, get, document, focus, sockets, retries, terminals, message,
    storage, advance, verifyTerm, blur, setHidden
  };
};

it("keeps a hidden terminal's banner and alert across focus, uncertainty and reload", async () => {
  const storage = new Map<string, string>();
  const notices: string[] = [];
  const permission = { value: "default" };
  const page = (key: number | string = 42) => createBrowserPage({ key, storage, notices, permission });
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

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");
const flushMicrotasks = async () => { await Promise.resolve(); await Promise.resolve(); };

const createVerifiedCopyPage = async () => {
  let writeImpl: (text: string) => Promise<void> = async () => undefined;
  const writeText = vi.fn((text: string) => writeImpl(text));
  const p = await createBrowserPage({ clipboard: { writeText } });
  const codex = p.terminals[0]!;
  const claude = p.terminals[1]!;
  const coord = p.terminals[2]!;
  const copyBtn = p.get("copy");
  const tabs = p.get("tabs").children;
  p.message({ available: true, samples: [], coord: { state: "running" } });
  const codexSock = p.verifyTerm("codex")!;
  p.verifyTerm("claude");
  p.verifyTerm("control");
  const drag = (term: typeof codex, motions = 1) => {
    term.emitData("\x1b[<0;1;1M");
    for (let i = 1; i <= motions; i++) term.emitData(`\x1b[<32;${i + 1};1M`);
    term.emitData(`\x1b[<0;${motions + 1};1m`);
  };
  return {
    ...p, codex, claude, coord, copyBtn, tabs, codexSock, writeText, drag,
    setWriteImpl: (fn: (text: string) => Promise<void>) => { writeImpl = fn; }
  };
};

it("copies accepted OSC 52 drags, supports ⌘C and button retries, and respects selection priority", async () => {
  const { codex, coord, copyBtn, tabs, writeText, drag, advance, storage } = await createVerifiedCopyPage();

  // Multi-line UTF-8 with leading U+FEFF, é and 🚀 in agent and Coord tabs.
  const unicode = "\uFEFFline 1 é\nline 2 🚀";
  drag(codex, 2);
  expect(codex.osc(52, ";" + b64(unicode))).toBe(true);
  await flushMicrotasks();
  expect(writeText).toHaveBeenCalledTimes(1);
  expect(writeText).toHaveBeenLastCalledWith(unicode);
  expect(copyBtn.disabled).toBe(false);
  expect(copyBtn.textContent).toBe("Copied");
  advance(2000);
  expect(copyBtn.textContent).toBe("Copy selection");
  expect(copyBtn.disabled).toBe(false);
  expect([...storage.values()].join("")).not.toContain(unicode);

  // ⌘C and button each copy the remembered text again.
  expect(codex.keydown({ metaKey: true, key: "c" })).toEqual({ result: false, prevented: true });
  await flushMicrotasks();
  expect(writeText).toHaveBeenCalledTimes(2);
  expect(writeText).toHaveBeenLastCalledWith(unicode);
  expect(copyBtn.textContent).toBe("Copied");
  advance(2000);
  expect(copyBtn.textContent).toBe("Copy selection");

  await copyBtn.onclick!();
  expect(writeText).toHaveBeenCalledTimes(3);
  expect(writeText).toHaveBeenLastCalledWith(unicode);
  expect(copyBtn.textContent).toBe("Copied");
  advance(2000);

  // 400-motion drag accepted 4 seconds after release.
  drag(codex, 400);
  advance(4000);
  expect(codex.osc(52, ";" + b64("long-drag"))).toBe(true);
  await flushMicrotasks();
  expect(writeText).toHaveBeenLastCalledWith("long-drag");
  advance(2000);

  // Double-click in the same cell is accepted.
  codex.emitData("\x1b[<0;4;5M");
  codex.emitData("\x1b[<0;4;5m");
  advance(200);
  codex.emitData("\x1b[<0;4;5M");
  codex.emitData("\x1b[<0;4;5m");
  expect(codex.osc(52, ";" + b64("word"))).toBe(true);
  await flushMicrotasks();
  expect(writeText).toHaveBeenLastCalledWith("word");
  advance(2000);

  // Coord tab drag works the same way and keeps per-tab memory independent.
  tabs[2]!.onclick!();
  expect(copyBtn.disabled).toBe(true);
  drag(coord, 2);
  expect(coord.osc(52, ";" + b64("coord-copy"))).toBe(true);
  await flushMicrotasks();
  expect(writeText).toHaveBeenLastCalledWith("coord-copy");
  expect(copyBtn.textContent).toBe("Copied");
  tabs[0]!.onclick!();
  expect(copyBtn.textContent).toBe("Copy selection");
  expect(copyBtn.disabled).toBe(false);

  // Priority and keys: xterm selection beats and clears remembered text; Ctrl+C untouched; no-output drag keeps memory.
  codex.setSelection("option-sel");
  expect(codex.keydown({ metaKey: true, key: "c" })).toEqual({ result: true, prevented: false });
  await copyBtn.onclick!();
  expect(writeText).toHaveBeenLastCalledWith("option-sel");
  codex.setSelection("");
  expect(copyBtn.disabled).toBe(true);

  codex.setSelection("stale-opt");
  codex.setSelection("");
  drag(codex, 1);
  codex.osc(52, ";" + b64("fresh-drag"));
  await flushMicrotasks();
  expect(writeText).toHaveBeenLastCalledWith("fresh-drag");
  advance(2000);

  drag(codex, 1);
  advance(2500);
  await copyBtn.onclick!();
  expect(writeText).toHaveBeenLastCalledWith("fresh-drag");
  advance(2000);

  const writesBeforeCtrlC = writeText.mock.calls.length;
  expect(codex.keydown({ ctrlKey: true, key: "c" })).toEqual({ result: true, prevented: false });
  expect(writeText.mock.calls.length).toBe(writesBeforeCtrlC);
});

it("ignores unsolicited, malformed, and cancelled OSC 52 sequences without replying", async () => {
  const { codex, coord, copyBtn, tabs, codexSock, sockets, writeText, drag, advance, blur, setHidden, verifyTerm, message } =
    await createVerifiedCopyPage();

  drag(codex, 1);
  codex.osc(52, ";" + b64("kept"));
  await flushMicrotasks();
  advance(2000);

  const ignoredCases: Array<{ name: string; setup?: () => void; data: string }> = [
    { name: "no gesture", data: ";" + b64("unsolicited") },
    {
      name: "plain click",
      setup: () => { codex.emitData("\x1b[<0;2;2M"); codex.emitData("\x1b[<0;2;2m"); },
      data: ";" + b64("click")
    },
    {
      name: "two quick clicks in different cells",
      setup: () => {
        codex.emitData("\x1b[<0;2;2M"); codex.emitData("\x1b[<0;2;2m");
        advance(100);
        codex.emitData("\x1b[<0;3;2M"); codex.emitData("\x1b[<0;3;2m");
      },
      data: ";" + b64("diff-cell")
    },
    {
      name: "release without press",
      setup: () => { codex.emitData("\x1b[<0;5;5m"); },
      data: ";" + b64("release-only")
    },
    {
      name: "expired gate",
      setup: () => { drag(codex, 1); advance(2100); },
      data: ";" + b64("late")
    },
    {
      name: "second sequence after one-shot",
      setup: () => { drag(codex, 1); codex.osc(52, ";" + b64("kept")); },
      data: ";" + b64("second")
    },
    { name: "c target", setup: () => drag(codex, 1), data: "c;" + b64("from-app") },
    { name: "other target", setup: () => drag(codex, 1), data: "p;" + b64("primary") },
    { name: "extra field", setup: () => drag(codex, 1), data: ";extra;" + b64("bad") },
    { name: "read query empty target", setup: () => drag(codex, 1), data: ";?" },
    { name: "read query c target", setup: () => drag(codex, 1), data: "c;?" },
    { name: "empty payload", setup: () => drag(codex, 1), data: ";" },
    { name: "bad base64", setup: () => drag(codex, 1), data: ";not!base" },
    { name: "truncated base64", setup: () => drag(codex, 1), data: ";YWJ" },
    { name: "invalid utf8", setup: () => drag(codex, 1), data: ";/+8=" },
    { name: "oversized", setup: () => drag(codex, 1), data: ";" + "A".repeat(1048580) }
  ];
  for (const item of ignoredCases) {
    item.setup?.();
    await flushMicrotasks();
    const writesBefore = writeText.mock.calls.length;
    const sentBefore = codexSock.sent.length;
    expect(codex.osc(52, item.data), item.name).toBe(true);
    await flushMicrotasks();
    expect(writeText.mock.calls.length, item.name).toBe(writesBefore);
    expect(codexSock.sent.length, item.name).toBe(sentBefore);
  }
  await copyBtn.onclick!();
  expect(writeText).toHaveBeenLastCalledWith("kept");
  advance(2000);

  // Program output during an open gate: c target refused without closing gate; empty target accepted once.
  drag(codex, 1);
  const beforeProg = writeText.mock.calls.length;
  expect(codex.osc(52, "c;" + b64("forged-c"))).toBe(true);
  await flushMicrotasks();
  expect(writeText.mock.calls.length).toBe(beforeProg);
  expect(codex.osc(52, ";" + b64("genuine"))).toBe(true);
  await flushMicrotasks();
  expect(writeText).toHaveBeenLastCalledWith("genuine");
  advance(2000);

  // Known owner-accepted limit: empty-target spoof inside open gate consumes the one-shot gate.
  drag(codex, 1);
  expect(codex.osc(52, ";" + b64("spoofed-empty"))).toBe(true);
  await flushMicrotasks();
  expect(writeText).toHaveBeenLastCalledWith("spoofed-empty");
  const afterSpoof = writeText.mock.calls.length;
  expect(codex.osc(52, ";" + b64("second-empty"))).toBe(true);
  await flushMicrotasks();
  expect(writeText.mock.calls.length).toBe(afterSpoof);
  advance(2000);

  // Cancellation on tab switch, blur, hidden, reconnect, feed close, new selection, and finish.
  const expectCancelled = async (label: string, cancel: () => void) => {
    drag(codex, 1);
    cancel();
    const before = writeText.mock.calls.length;
    expect(codex.osc(52, ";" + b64("after-" + label)), label).toBe(true);
    await flushMicrotasks();
    expect(writeText.mock.calls.length, label).toBe(before);
  };
  await expectCancelled("switch", () => { tabs[1]!.onclick!(); tabs[0]!.onclick!(); });
  await expectCancelled("blur", () => blur());
  await expectCancelled("hidden", () => { setHidden(true); setHidden(false); });
  await expectCancelled("verify-loss", () => { verifyTerm("codex", false); verifyTerm("codex", true); });
  await expectCancelled("selection", () => { codex.setSelection("local"); codex.setSelection(""); });
  await expectCancelled("feed-close", () => {
    sockets[0]!.onclose({ code: 1006 });
    advance(2000);
    sockets.at(-1)!.onmessage({ data: JSON.stringify({ ready: true, feed: "next" }) });
    verifyTerm("codex", true);
  });

  tabs[2]!.onclick!();
  drag(coord, 1);
  message({ finished: { report: "Done" } });
  const beforeFinishLate = writeText.mock.calls.length;
  expect(coord.osc(52, ";" + b64("after-finish"))).toBe(true);
  await flushMicrotasks();
  expect(writeText.mock.calls.length).toBe(beforeFinishLate);
  expect(copyBtn.disabled).toBe(true);
  expect(copyBtn.textContent).toBe("Copy selection");
});

it("handles refused writes, pending label resets, selection cancellation, and feed-only drops", async () => {
  const { codex, claude, copyBtn, tabs, writeText, drag, advance, message, setWriteImpl } =
    await createVerifiedCopyPage();

  // Automatic refusal vs manual click refusal labels and timeouts.
  setWriteImpl(async () => { throw new Error("NotAllowedError"); });
  drag(codex, 1);
  codex.osc(52, ";" + b64("blocked-text"));
  await flushMicrotasks();
  expect(copyBtn.textContent).toBe("Copy blocked: click here or press ⌘C");
  expect(copyBtn.disabled).toBe(false);
  advance(8000);
  expect(copyBtn.textContent).toBe("Copy selection");

  await copyBtn.onclick!();
  expect(copyBtn.textContent).toBe("Use system copy");
  advance(8000);
  expect(copyBtn.textContent).toBe("Copy selection");

  // Retry via ⌘C succeeds once browser allows gesture write.
  setWriteImpl(async () => undefined);
  expect(codex.keydown({ metaKey: true, key: "c" })).toEqual({ result: false, prevented: true });
  await flushMicrotasks();
  expect(writeText).toHaveBeenLastCalledWith("blocked-text");
  expect(copyBtn.textContent).toBe("Copied");

  // Starting a second unresolved write clears prior "Copied" immediately instead of leaving it past expiry.
  let resolveSecond!: () => void;
  setWriteImpl(() => new Promise<void>(resolve => { resolveSecond = resolve; }));
  drag(codex, 1);
  codex.osc(52, ";" + b64("second-pending"));
  expect(copyBtn.textContent).toBe("Copy selection");
  advance(3000);
  expect(copyBtn.textContent).toBe("Copy selection");
  resolveSecond();
  await flushMicrotasks();
  expect(copyBtn.textContent).toBe("Copied");
  advance(2000);
  expect(copyBtn.textContent).toBe("Copy selection");

  // Starting a new non-empty xterm.js selection cancels pending feedback so a late refusal cannot mislabel it.
  let rejectBeforeSelection!: (err: Error) => void;
  setWriteImpl(() => new Promise<void>((_, reject) => { rejectBeforeSelection = reject; }));
  drag(codex, 1);
  codex.osc(52, ";" + b64("old-copy"));
  codex.setSelection("new-browser-selection");
  rejectBeforeSelection(new Error("denied"));
  await flushMicrotasks();
  expect(copyBtn.textContent).toBe("Copy selection");
  expect(copyBtn.disabled).toBe(false);
  codex.setSelection("");

  // Stale refusal arriving after a tab switch changes no label.
  let rejectPending!: (err: Error) => void;
  setWriteImpl(() => new Promise<void>((_, reject) => { rejectPending = reject; }));
  drag(codex, 1);
  codex.osc(52, ";" + b64("pending-switch"));
  tabs[1]!.onclick!();
  rejectPending(new Error("denied"));
  await flushMicrotasks();
  expect(copyBtn.textContent).toBe("Copy selection");

  // Feed-only drop (socket still open): unselected drop leaves selected view alone; selected drop clears text, gate, and stale refusal.
  setWriteImpl(async () => undefined);
  tabs[0]!.onclick!();
  drag(codex, 1);
  codex.osc(52, ";" + b64("keep-selected"));
  await flushMicrotasks();
  expect(copyBtn.textContent).toBe("Copied");
  message({ available: true, samples: [], dropped: ["claude"] });
  expect(copyBtn.textContent).toBe("Copied");
  expect(copyBtn.disabled).toBe(false);
  expect(claude.osc(52, ";" + b64("dropped-other"))).toBe(true);

  let rejectDropWrite!: (err: Error) => void;
  setWriteImpl(() => new Promise<void>((_, reject) => { rejectDropWrite = reject; }));
  drag(codex, 1);
  codex.osc(52, ";" + b64("drop-pending"));
  drag(codex, 1);
  message({ available: true, samples: [], dropped: ["claude", "codex"] });
  expect(copyBtn.disabled).toBe(true);
  expect(copyBtn.textContent).toBe("Copy selection");
  const beforeDropLate = writeText.mock.calls.length;
  expect(codex.osc(52, ";" + b64("late-after-drop"))).toBe(true);
  rejectDropWrite(new Error("denied"));
  await flushMicrotasks();
  expect(writeText.mock.calls.length).toBe(beforeDropLate);
  expect(copyBtn.textContent).toBe("Copy selection");
  expect(copyBtn.disabled).toBe(true);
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

        // Real drags through the served PTYs: Codex multi-line Unicode, scrollback, and Coord tab.
        const clipFile = join(root, "pbcopy-sentinel");
        expect((await runner([
          "set-option", "-g", "mode-keys", "emacs", ";",
          "set-option", "-s", "copy-command", scopedCopyCommand(`cat > '${clipFile.replaceAll("'", "'\\''")}'`)
        ])).exitCode).toBe(0);
        const rawOut = new Map<WebSocket, string>([[a.socket, ""], [consoleView.socket, ""]]);
        const onBinary = (sock: WebSocket) => (data: Buffer, binary: boolean) => {
          if (binary) rawOut.set(sock, (rawOut.get(sock) ?? "") + data.toString("utf8"));
        };
        const aListener = onBinary(a.socket);
        const cListener = onBinary(consoleView.socket);
        a.socket.on("message", aListener);
        consoleView.socket.on("message", cListener);
        const osc52Matches = (sock: WebSocket) => {
          const text = rawOut.get(sock) ?? "";
          const out: string[] = [];
          for (let i = 0; ;) {
            const start = text.indexOf("\x1b]52;", i);
            if (start < 0) break;
            const body = start + 5;
            const bel = text.indexOf("\x07", body);
            const st = text.indexOf("\x1b\\", body);
            const end = bel < 0 ? st : st < 0 ? bel : Math.min(bel, st);
            if (end < 0) break;
            out.push(text.slice(body, end));
            i = end + (end === st ? 2 : 1);
          }
          return out;
        };
        const paneMode = async (id: string) =>
          (await runner(["display-message", "-p", "-t", tmux.target(key, id), "#{pane_in_mode}"])).stdout.trim();
        const visibleLines = async (id: string) => {
          const [scrollText, heightText] = (await runner([
            "display-message", "-p", "-t", tmux.target(key, id), "#{scroll_position}:#{pane_height}"
          ])).stdout.trim().split(":");
          const scroll = Number(scrollText || 0);
          const height = Number(heightText || 30);
          const range = scroll > 0 ? ["-S", String(-scroll), "-E", String(height - 1 - scroll)] : [];
          return (await runner(["capture-pane", "-p", "-t", tmux.target(key, id), ...range])).stdout.split("\n");
        };
        const realDrag = async (
          id: string, sock: WebSocket, from: { x: number; y: number }, to: { x: number; y: number }
        ) => {
          const beforeCount = osc52Matches(sock).length;
          const reports = [
            `\x1b[<0;${from.x};${from.y}M`,
            `\x1b[<32;${to.x};${to.y}M`,
            `\x1b[<0;${to.x};${to.y}m`
          ];
          sock.send(Buffer.from(reports[0]!));
          sock.send(Buffer.from(reports[1]!));
          await expect.poll(async () =>
            (await runner(["display-message", "-p", "-t", tmux.target(key, id), "#{pane_in_mode}#{selection_present}"])).stdout.trim(),
            { timeout: 4000 }).toBe("11");
          sock.send(Buffer.from(reports[2]!));
          await expect.poll(() => osc52Matches(sock).length, { timeout: 4000 }).toBe(beforeCount + 1);
          await expect.poll(() => paneMode(id), { timeout: 4000 }).toBe("0");
          expect(osc52Matches(sock).length).toBe(beforeCount + 1);
          return { data: osc52Matches(sock).at(-1)!, reports };
        };
        try {
          const codexTty = (await runner(["display-message", "-p", "-t", tmux.target(key, "codex"), "#{pane_tty}"])).stdout.trim();
          const filler = Array.from({ length: 40 }, (_, i) => `filler-${i}`).join("\r\n");
          writeFileSync(codexTty, `scroll-target-42\r\n${filler}\r\nAA héllo🚀\r\nBB next-é\r\n`);
          await expect.poll(async () => (await visibleLines("codex")).join("\n"), { timeout: 4000 }).toContain("BB next-é");
          const lines = await visibleLines("codex");
          const y1 = lines.findIndex(line => line.includes("AA héllo🚀")) + 1;
          const y2 = lines.findIndex(line => line.includes("BB next-é")) + 1;
          expect(y1).toBeGreaterThan(0);
          expect(y2).toBe(y1 + 1);
          const multi = await realDrag("codex", a.socket, { x: 1, y: y1 }, { x: 1 + "BB next-é".length, y: y2 });
          expect(multi.data.startsWith(";")).toBe(true);
          expect(Buffer.from(multi.data.slice(1), "base64").toString("utf8")).toBe("AA héllo🚀\nBB next-é");

          // Scrollback drag in Codex.
          await expect.poll(async () => {
            a.socket.send(Buffer.from("\x1b[<64;5;5M"));
            return (await visibleLines("codex")).join("\n");
          }, { timeout: 6000, interval: 100 }).toContain("scroll-target-42");
          const scrollLines = await visibleLines("codex");
          const sy = scrollLines.findIndex(line => line.includes("scroll-target-42")) + 1;
          const sx = scrollLines[sy - 1]!.indexOf("scroll-target-42") + 1;
          const scrollDrag = await realDrag("codex", a.socket, { x: sx, y: sy }, { x: sx + "scroll-target-42".length, y: sy });
          expect(Buffer.from(scrollDrag.data.slice(1), "base64").toString("utf8")).toBe("scroll-target-42");

          // Drag in the Coord (control) tab.
          const ctrlLines = await visibleLines("control");
          const cy = ctrlLines.findIndex(line => line.includes("wholetext")) + 1;
          const cx = ctrlLines[cy - 1]!.indexOf("wholetext") + 1;
          expect(cy).toBeGreaterThan(0);
          const coordDrag = await realDrag("control", consoleView.socket, { x: cx, y: cy }, { x: cx + "wholetext".length, y: cy });
          expect(Buffer.from(coordDrag.data.slice(1), "base64").toString("utf8")).toBe("wholetext");

          // Feed each captured OSC 52 through the page fake after its matching SGR mouse reports.
          const clipboardWrites: string[] = [];
          const browser = await createBrowserPage({
            clipboard: { writeText: async text => { clipboardWrites.push(text); } }
          });
          browser.message({ available: true, samples: [], coord: { state: "running" } });
          browser.verifyTerm("codex");
          browser.verifyTerm("control");
          for (const dragResult of [multi, scrollDrag]) {
            for (const report of dragResult.reports) browser.terminals[0]!.emitData(report);
            browser.terminals[0]!.osc(52, dragResult.data);
          }
          browser.get("tabs").children[2]!.onclick!();
          for (const report of coordDrag.reports) browser.terminals[2]!.emitData(report);
          browser.terminals[2]!.osc(52, coordDrag.data);
          await flushMicrotasks();
          expect(clipboardWrites).toEqual(["AA héllo🚀\nBB next-é", "scroll-target-42", "wholetext"]);
          expect(existsSync(clipFile)).toBe(false);
        } finally {
          a.socket.off("message", aListener);
          consoleView.socket.off("message", cListener);
        }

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

it("renders step labels, stop reasons, usage-limit alerts, problem list, manual tabs and round headings", async () => {
  const notices: string[] = [];
  const permission = { value: "granted" };
  const storage = new Map<string, string>();
  const page = await createBrowserPage({ storage, notices, permission });
  await page.get("notify").onclick!();
  page.verifyTerm("codex", true);
  page.verifyTerm("claude", true);

  const chip = (index: number) => page.get("tabs").children[index]!.children[0]!;
  const headerTexts = () => page.get("attention").children.map(el => el.textContent);

  // Seed baseline working & idle tabs and verify heading updates without reload (and browser tab title omits round).
  page.message({
    available: true,
    heading: "Round 4: implementing",
    samples: [
      { id: "codex", status: "working", step: "coding", reasons: [], cleared: [] },
      { id: "claude", status: "idle", step: null, reasons: [], cleared: [] }
    ]
  });
  expect(page.get("title").textContent).toBe("Issue #42 · Round 4: implementing");
  expect(page.document.title).toBe("Issue #42 · Coord");
  expect(chip(0).textContent).toBe("coding");
  expect(chip(0).className).toBe("working");
  expect(chip(1).textContent).toBe("idle");
  expect(headerTexts()).toEqual([]);
  expect(decodeURIComponent(page.get("icon").href)).toContain("#74dfb8");

  // Alert-first with step, and checking / not-started stay out of header, (?) and gray icon.
  page.message({
    available: true,
    heading: "Round 3: revising the plan (pass 2)",
    samples: [
      { id: "codex", status: "not-started", step: "plan", reasons: [], cleared: [] },
      { id: "claude", status: "checking", step: "finishing", reasons: [], cleared: [] }
    ]
  });
  expect(page.get("title").textContent).toBe("Issue #42 · Round 3: revising the plan (pass 2)");
  expect(chip(0).textContent).toBe("plan · not started");
  expect(chip(1).textContent).toBe("finishing · checking");
  expect(headerTexts()).toEqual([]);
  expect(page.document.title).toBe("Issue #42 · Coord");
  expect(decodeURIComponent(page.get("icon").href)).toContain("#74dfb8");

  // Four non-alert problem states appear in header with (?) and gray icon, never notify, and never show "unknown".
  page.message({
    available: true,
    heading: "Round 4: implementing",
    samples: [
      { id: "codex", status: "quiet", step: "coding", reasons: [], cleared: [] },
      { id: "claude", status: "stopped", step: "coding", reason: "billing", reasons: [], cleared: [] }
    ]
  });
  expect(chip(0).textContent).toBe("coding · quiet");
  expect(chip(1).textContent).toBe("coding · stopped: billing");
  expect(headerTexts()).toEqual(["codex · quiet", "claude · stopped: billing"]);
  expect(page.get("count").textContent).toBe("0 need attention");
  expect(page.document.title).toBe("(?) Issue #42 · Coord");
  expect(decodeURIComponent(page.get("icon").href)).toContain("#9caec2");
  expect(notices).toEqual([]);

  page.message({
    available: true,
    heading: "Round 4: implementing",
    samples: [
      { id: "codex", status: "on-hold", step: "coding", reasons: [], cleared: [] },
      { id: "claude", status: "no-data", step: null, reasons: [], cleared: [] }
    ]
  });
  expect(chip(0).textContent).toBe("coding · on hold");
  expect(chip(1).textContent).toBe("no data");
  expect(headerTexts()).toEqual(["codex · on hold", "claude · no data"]);
  expect([chip(0).textContent, chip(1).textContent, ...headerTexts()].join(" ").toLowerCase()).not.toContain("unknown");

  // Permission alert with step, plus usage limit gaining a reset time later and surviving checking notifies only once.
  const resetIso = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
  page.message({
    available: true,
    heading: "Round 4: implementing",
    samples: [
      { id: "codex", status: "blocked-permission", step: "coding", reasons: ["blocked-permission"], cleared: [] },
      { id: "claude", status: "stopped", step: "coding", reason: "usage limit", reasons: ["out-of-allowance"], cleared: [] }
    ]
  });
  expect(chip(0).textContent).toBe("blocked-permission · coding");
  expect(chip(1).textContent).toBe("coding · stopped: usage limit");
  expect(chip(1).textContent).not.toContain("resets");
  expect(page.get("count").textContent).toBe("2 need attention");
  expect(notices).toEqual(["codex · blocked-permission", "claude · usage limit"]);

  // Reset time arrives on the same episode, then hidden during checking without clearance, then returns -> still one notification.
  page.message({
    available: true,
    heading: "Round 4: implementing",
    samples: [
      { id: "codex", status: "out-of-allowance", step: "coding", reason: "usage limit", resetsAt: resetIso, reasons: ["out-of-allowance"], cleared: ["blocked-permission"] },
      { id: "claude", status: "stopped", step: "coding", reason: "usage limit", resetsAt: resetIso, reasons: ["out-of-allowance"], cleared: [] }
    ]
  });
  expect(chip(0).textContent).toMatch(/^usage limit, resets .+ · coding$/);
  expect(chip(1).textContent).toMatch(/^coding · stopped: usage limit, resets .+$/);
  expect(notices.filter(n => n.startsWith("claude · "))).toHaveLength(1);

  page.message({
    available: true,
    heading: "Round 4: implementing",
    samples: [
      { id: "codex", status: "working", step: "coding", reasons: [], cleared: ["out-of-allowance"] },
      { id: "claude", status: "checking", step: "coding", reasons: [], cleared: [] }
    ]
  });
  expect(chip(1).textContent).toBe("coding · checking");
  page.message({
    available: true,
    heading: "Round 4: implementing",
    samples: [
      { id: "codex", status: "working", step: "coding", reasons: [], cleared: [] },
      { id: "claude", status: "stopped", step: "coding", reason: "usage limit", resetsAt: resetIso, reasons: ["out-of-allowance"], cleared: [] }
    ]
  });
  expect(notices.filter(n => n.startsWith("claude · "))).toHaveLength(1);

  // Unreadable state and lost connection drop the round heading and show "no data".
  page.message({ available: false, samples: [] });
  expect(page.get("title").textContent).toBe("Issue #42");
  expect(chip(0).textContent).toBe("no data");
  expect(chip(1).textContent).toBe("no data");

  page.message({ available: true, heading: "Round 7: finalizing", samples: [{ id: "codex", status: "working", step: "finishing", reasons: [], cleared: [] }] });
  expect(page.get("title").textContent).toBe("Issue #42 · Round 7: finalizing");
  page.sockets[0]!.onclose({ code: 1006 });
  expect(page.get("title").textContent).toBe("Issue #42");

  // Finished page via live feed: shows "finished", drops it on unavailable or disconnect while keeping report, restores on valid update/reconnect.
  const liveFinished = await createBrowserPage();
  liveFinished.message({ available: true, samples: [], finished: { report: "All checks passed", url: "https://github.com/example/app/pull/2" } });
  expect(liveFinished.get("title").textContent).toBe("Issue #42 · finished");
  expect(liveFinished.get("report").textContent).toBe("All checks passed");
  liveFinished.message({ available: false, samples: [] });
  expect(liveFinished.get("title").textContent).toBe("Issue #42");
  expect(liveFinished.get("report").textContent).toBe("All checks passed");
  liveFinished.message({ available: true, samples: [], finished: { report: "All checks passed", url: "https://github.com/example/app/pull/2" } });
  expect(liveFinished.get("title").textContent).toBe("Issue #42 · finished");
  liveFinished.sockets[0]!.onclose({ code: 1006 });
  expect(liveFinished.get("title").textContent).toBe("Issue #42");
  expect(liveFinished.get("report").textContent).toBe("All checks passed");
  liveFinished.retries.shift()!();
  liveFinished.sockets.at(-1)!.onmessage({ data: JSON.stringify({ ready: true, feed: "resumed" }) });
  expect(liveFinished.get("title").textContent).toBe("Issue #42 · finished");
  liveFinished.sockets.at(-1)!.onclose({ code: 4001 });
  expect(liveFinished.get("title").textContent).toBe("Issue #42");

  // Reload starting with finished in config shows "finished" once feed is ready.
  const reloadedFinished = await createBrowserPage({ finished: { report: "Reloaded report", status: "Complete" }, ready: false });
  expect(reloadedFinished.get("title").textContent).toBe("Issue #42");
  expect(reloadedFinished.get("report").textContent).toBe("Reloaded report");
  reloadedFinished.message({ ready: true, feed: "reloaded" });
  expect(reloadedFinished.get("title").textContent).toBe("Issue #42 · finished");

  // Manual mode stays "Manual", shows "working" when busy and empty/hidden chip otherwise.
  const manual = await createBrowserPage({ key: "manual" });
  manual.verifyTerm("codex", true);
  manual.verifyTerm("claude", true);
  manual.message({
    available: true,
    samples: [
      { id: "codex", status: "working", step: null, reasons: [], cleared: [] },
      { id: "claude", status: "none", step: null, reasons: [], cleared: [] }
    ]
  });
  expect(manual.get("title").textContent).toBe("Manual");
  expect(manual.get("tabs").children[0]!.children[0]!.textContent).toBe("working");
  expect(manual.get("tabs").children[1]!.children[0]!.textContent).toBe("");
  expect(manual.get("tabs").children[1]!.children[0]!.hidden).toBe(true);
});
