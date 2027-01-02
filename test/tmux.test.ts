import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { issueRuntimePaths } from "../src/paths.js";
import type { ProcessRunner } from "../src/runLoop.js";
import { ensureBuilt } from "./support/workspaceFixture.js";
import { closeServers, createDirectory, finishRun, reclaimServers, saveRecord } from "./support/reclaimTmuxServers.js";
import { CLEANUP_TIMEOUT, stopTmuxServers, tmuxServers } from "./support/tmuxServers.js";
import { defaultTerminalBackend } from "../src/terminal.js";
import {
  agentClientManualCommand,
  defaultClipboardCommand,
  harnessLooksReady,
  harnessPromptReadiness,
  nudgePreludeKeys,
  ownerPaneFacts,
  paneActivityDigest,
  paneCursor,
  paneHasBusyIndicator,
  pendingPromptInComposer,
  ownerTerminalCloseAppleScript,
  ownerTerminalOpenAppleScript,
  ownerTerminalWindowTitle,
  ownerTerminalTitlesToClose,
  resolveAgentLauncher,
  NUDGE_BEFORE_ANTIGRAVITY_MS,
  openDarwinTerminalWindows,
  renderNudgeText,
  resolveNudgeKeys,
  runTmux,
  scopedCopyCommand,
  TmuxController,
  tmuxSessionExists,
  vimInsertPrelude,
  withCursor,
  type OwnerTerminalLaunch,
  type TmuxResult,
  type TmuxRunner
} from "../src/tmux.js";

const ok = (stdout = ""): TmuxResult => ({ exitCode: 0, stdout, stderr: "" });
const commandsIn = (args: readonly string[]): string[][] => {
  const commands: string[][] = [[]];
  for (const arg of args) {
    if (arg === ";") commands.push([]);
    else commands.at(-1)!.push(arg);
  }
  return commands;
};
const noopSleep = async (): Promise<void> => undefined;
const clipboardAgents = ["codex", "cursor", "claude", "antigravity", "muse", "gemini", "opencode"] as const;
const ownerAgents = (...ids: string[]) => ids.map((id) =>
  ({ id, root: `/${id}`, launcher: `start-${id}.sh`, delivery: "both" as const }));

/** In-memory tmux server holding one primary session, its linked sessions and their clients. */
const fakeOwnerServer = (primary: string, windows: readonly string[]) => {
  type Session = { name: string; id: string; group: string; window: string };
  const sessions: Session[] = [{ name: primary, id: "$0", group: "", window: "control" }];
  const clients: Array<{ tty: string; session: string; id?: string; group?: string; window?: string }> = [];
  const calls: string[][] = [];
  const state: { intercept: (args: readonly string[]) => TmuxResult | Promise<TmuxResult> | undefined } = { intercept: () => undefined };
  let nextId = 1;
  const find = (name: string) => sessions.find((item) => item.name === name || item.id === name);
  const link = (name: string, group = primary): Session => {
    const created = { name, id: `$${nextId++}`, group, window: "control" };
    if (group === primary) sessions[0]!.group = primary;
    sessions.push(created);
    return created;
  };
  const attached = (session: Session) => clients.filter((client) => client.session === session.name).length;
  const run = (command: string[]): string => {
    const target = find(command[command.indexOf("-t") + 1] ?? "");
    switch (command[0]) {
      case "list-sessions": return sessions.map((item) => `${item.name}:${item.id}:${item.group}:${attached(item)}\n`).join("");
      case "list-clients": return clients.map((client) => {
        const session = find(client.session)!;
        return `${client.tty}:${session.name}:${client.id ?? session.id}:${client.group ?? session.group}:${client.window ?? session.window}\n`;
      }).join("");
      case "list-windows": return windows.join("\n");
      case "new-session": return `${link(command[command.indexOf("-s") + 1]!).id}\n`;
      case "display-message": return target === undefined ? "" : `${target.id}:${attached(target)}:${target.window}\n`;
      case "if-shell":
        if (target === undefined) return "";
        if (attached(target) > 0) return command[5]!.startsWith("set-option") ? "attached\n" : "";
        if (command[5]!.startsWith("select-window")) target.window = command[5]!.split(":=")[1]!;
        if (command[6]?.includes("kill-session")) sessions.splice(sessions.indexOf(target), 1);
        return "";
      default: return "";
    }
  };
  const runner: TmuxRunner = async (args) => {
    calls.push([...args]);
    return await state.intercept(args) ?? ok(commandsIn(args).map(run).join(""));
  };
  const names = () => sessions.map((item) => item.name);
  /** Stands in for Terminal.app: the new tab's shell runs the attach command. */
  const attach = async (launch: OwnerTerminalLaunch): Promise<string> => {
    const tty = `/dev/tty-${launch.agentId}-${clients.length}`;
    clients.push({ tty, session: /'=(.+)'/.exec(launch.command)![1]! });
    return tty;
  };
  return { runner, calls, clients, state, link, names, attach, find };
};
const harnessPromptReady = (paneText: string, agentId: string): boolean => harnessPromptReadiness(paneText, agentId).ready;
const esc = "\u001b";
const promptRule = "─".repeat(80);
const CURSOR_OSC_STRIP = new RegExp(`${esc}\\]coord-cursor;[^${String.fromCharCode(0x07)}]*${String.fromCharCode(0x07)}`, "g");
const stripCursor = (screen: string): string => screen.replace(CURSOR_OSC_STRIP, "");
const markMarkerRow = (screen: string, marker: RegExp, cursor: { visible?: boolean; shape?: string } = {}): string => {
  const clean = stripCursor(screen);
  const lines = clean.split("\n");
  const row = lines.map((line) => marker.test(line)).lastIndexOf(true);
  return row < 0 ? clean : withCursor(clean, row, cursor);
};
const boxedCodexPane = (input = `${esc}[2mAsk Codex to do anything${esc}[0m`, shape = "bar") => {
  const rule = `${esc}[38;2;128;128;128m${"─".repeat(80)}`;
  return markMarkerRow([
    rule,
    `${esc}[1m${esc}[39m›${esc}[0m ${input}`,
    rule,
    `${esc}[39m  ${esc}[38;2;242;181;144mContext 87% left${esc}[39m · ${esc}[38;2;233;144;169mweekly 91% left` +
      `${esc}[39m · ${esc}[38;2;242;181;144m258K window${esc}[39m · ${esc}[38;2;242;181;144m37.5K used${esc}[39m · ${esc}[38;2;246;226;183mGPT-6.2-Astra…`,
    `${esc}[39m  ${esc}[1m←${esc}[0m for agents · ${esc}[1m?${esc}[0m for shortcuts                       ⚠ ` +
      `${esc}[38;2;196;167;103m1 warning${esc}[39m · ${esc}[1mf2${esc}[0m to view`
  ].join("\n"), /›/, { shape });
};
/** The live capture from issue 181: an unboxed prompt, whose dim placeholder shows only while it is empty, and two footer rows. */
const unboxedCodexPane = (input = `${esc}[2mAsk Codex to do anything${esc}[0m`,
  footer = "  Context 71% left · weekly 96% left · 258K window · 84.6K used · Vim: Insert\n  ← for agents · ? for shortcuts                       ⚠ 1 warning · f2 to view",
  shape = "bar") =>
  markMarkerRow(`• Explored\n\n${esc}[1m›${esc}[0m ${input}\n\n${footer}`, /›/, { shape });
/** The idle pane from issue 290; only the input, footer and transcript vary. */
const agyPane = (input = ">", below = "coord lifecycle", above = "  Checks run: isolated tmux 3.7b probes reproducing each finding and\n" +
  "  confirming the fixes, plus JSON schema/size validation via node -e.") => `${above}\n\n${promptRule}\n${input}\n${promptRule}\n${below}`;
const claudePane = (input = "", status = "Opus", above = "done") =>
  `${above}\n${promptRule}\n❯\u00a0${input}\n${promptRule}\n  ${status}\n  ⏵⏵ auto mode on (shift+tab to cycle)`;
/** Measured Muse Code 1.4.10 tail: transcript, voice-input rule, composer, rule and status footer. */
const musePane = (above: string, composer = ""): string =>
  `  Muse Code 1.4.10\n${above}── Voice input (alt(option)+v to start) ──────────\n❯${composer === "" ? "" : ` ${composer}`}\n` +
  "──────────────────────────────────────────────────\n  muse-wonder-1.0 · high · /clone · Launch overrides\n";
/** Measured Grok 2.0.25 screen: its composer box, box label and one-line footer. Rows are already-painted text. */
const grokScreen = (rows: readonly string[], above = "") => {
  const line = "\u001b[38;2;80;80;88m";
  return markMarkerRow(`${above}\n  ${line}╭${"─".repeat(94)}╮\u001b[39m\n` + rows.map((row, index) =>
    `  ${line}│\u001b[38;2;225;225;225m ${index === 0 ? "\u001b[38;2;200;200;200m❯ \u001b[38;2;225;225;225m" : "  "}${row}   ${line}│\u001b[39m\n`).join("") +
    `  ${line}╰${"─".repeat(70)} \u001b[38;2;128;128;128mstub\u001b[38;2;88;88;88m · always-approve${line} ─╯\u001b[39m\n\n` +
    "  \u001b[1mCtrl+x\u001b[0m:shortcuts\u001b[2m  │  \u001b[0m[unified]\u001b[39m\n", /❯/, { visible: true, shape: "default" });
};
/** Grok wraps long input at spaces and inside paths. */
const grokPane = (draft: string, above = "") => grokScreen(draft.match(/.{1,80}/g) ?? [""], above);
const GROK_SUGGESTION = "\u001b[3m\u001b[38;2;88;88;88mdone\u001b[0m";
/** Measured on 2.0.25: while the transcript has the keyboard, the cursor is hidden outside the box and an empty box shows a gray hint. */
const unfocused = (screen: string) => {
  const clean = stripCursor(screen).replace("\u001b[1mCtrl+x", "\u001b[1mSpace\u001b[0m:prompt  │  $&");
  const lines = clean.split("\n");
  return withCursor(clean, Math.max(0, lines.length - 1), { visible: false, shape: "default" });
};
const GROK_HINT = "\u001b[38;2;78;78;78mBuild anything";
/** Measured on 2.0.25 at 179 columns: a sidebar and its divider on every row, with the box from before it opened left in the scrollback. */
const besideSidebar = (screen: string, age = "3m") => stripCursor(grokPane("")) + [...screen.trimEnd().split("\n"), ""].map((row, index) => {
  // Three wide characters take six columns, so this row's divider is earlier in the string.
  const cells = row.includes("❯") ? "  日本語 › session".padEnd(36) : (index === 0 ? `  Issue 337 › plan  ${age}` : "").padEnd(39);
  return `${cells}\u001b[38;2;60;60;65m│\u001b[39m${row}\n`;
}).join("");
/** The idle line agents used to print; it is no longer evidence of anything. */
const COORD_IDLE_SENTINEL = "COORD-IDLE: waiting for the next coordinator action file";

it("recognizes watchdog busy chrome without treating drafts, prose, fences or waits as work", () => {
  expect(paneHasBusyIndicator("Thinking…\n> \nAntigravity", "antigravity")).toBe(true);
  expect(paneHasBusyIndicator(grokPane("", "   ⠦ d… 2.8s      3.0s [↓][stop]\n"), "grok")).toBe(true);
  expect(paneHasBusyIndicator("• Working (12s • esc to interrupt)\n› \n? for shortcuts", "codex")).toBe(true);
  expect(paneHasBusyIndicator(musePane("◈ Thinking (3s · esc to interrupt)\n"), "muse")).toBe(true);
  for (const prose of ["- Thinking…", "> Thinking...", "`Thinking…`", "```\nThinking…\n```", "Thinking about the task"]) {
    expect(paneHasBusyIndicator(`${prose}\n> \nAntigravity`, "antigravity")).toBe(false);
  }
  expect(paneHasBusyIndicator("done\n> Thinking…\nWorking (12s)", "antigravity")).toBe(false);
  expect(paneHasBusyIndicator("Usage limit reached\n❯", "claude")).toBe(false);
});

it("reports issue environment wiring without claiming child-process trust", async () => {
  const calls: string[][] = [];
  let environment = "COORD_ISSUE=161\n";
  const tmux = new TmuxController(async (args) => { calls.push([...args]); return ok(environment); });
  expect(await tmux.issueEnvironmentDiagnostic(161)).toContain("existing child processes still need current-issue hook confirmation");
  environment = "COORD_ISSUE=139\n";
  expect(await tmux.issueEnvironmentDiagnostic(161)).toContain("[WARN]");
  environment = "";
  expect(await tmux.issueEnvironmentDiagnostic(161)).toContain("binding is missing or differs");
  expect(calls.every((args) => args[0] === "show-environment")).toBe(true);
});
it("reports per-agent tmux placement and missing Terminal windows read-only", async () => {
  const calls: string[][] = [];
  const panes: Record<string, string> = {
    "coord-7:claude.0": "0\t/clones/claude\n",
    "coord-7:codex.0": "1\t/clones/codex\t\tKILL\t/logs/codex/run-1.log\n",
    "coord-7:cursor.0": "0\t/elsewhere\n",
    "coord-7:antigravity.0": "0\t\n"
  };
  // Claude's view works without a title; Cursor's titled tab never attached.
  let listing = ok("/dev/ttys001:coord-7-claude:$1:coord-7:control\n");
  const runner: TmuxRunner = async (args) => {
    calls.push([...args]);
    if (args[0] === "list-sessions") return ok("coord-7:$0:coord-7:0\ncoord-7-claude:$1:coord-7:1\n");
    if (args[0] === "list-clients") return listing;
    const output = panes[args[3] ?? ""];
    return output === undefined ? { exitCode: 1, stdout: "", stderr: "can't find pane" } : ok(output);
  };
  const agents = ["claude", "codex", "cursor", "antigravity", "gemini"].map((id) =>
    ({ id, root: `/clones/${id}`, launcher: `start-${id}.sh`, delivery: "both" as const }));
  const tmux = new TmuxController(runner, null, null, null, noopSleep, "grp", (titles) => titles.filter((title) => title.includes("cursor")));
  const lines = await tmux.agentPlacementDiagnostics(7, agents);
  expect(lines).toContain("[OK] claude: running in coord-7:claude.0.");
  const exited = lines.find((line) => line.startsWith("[WARN] codex: the pane"));
  expect(exited).toContain("has exited (signal KILL; this alone does not show why)");
  expect(exited).toContain("output log: /logs/codex/run-1.log");
  expect(lines.find((line) => line.startsWith("[WARN] cursor"))).toContain("started in /elsewhere, not its clone /clones/cursor");
  expect(lines).toContain("[OK] antigravity: running in coord-7:antigravity.0 (start directory unknown).");
  expect(lines.find((line) => line.startsWith("[WARN] gemini"))).toContain("no window in tmux session coord-7");
  expect(lines.find((line) => line.startsWith("[WARN] codex: no Terminal window"))).toContain("coord attach 7");
  expect(lines.find((line) => line.startsWith("[WARN] cursor: Terminal window"))).toContain("no attached tmux client; run coord attach 7");
  expect(lines.some((line) => line.startsWith("[WARN] claude"))).toBe(false);
  listing = { exitCode: 1, stdout: "", stderr: "server busy" };
  const unknown = await tmux.agentPlacementDiagnostics(7, agents);
  expect(unknown.at(-1)).toContain("cannot tell whether a Terminal is attached (tmux list-clients failed: server busy)");
  expect(unknown.some((line) => line.includes("Terminal window"))).toBe(false);
  expect(calls.every((args) => ["display-message", "list-sessions", "list-clients"].includes(args[0]!))).toBe(true);
});

const roots: string[] = [];
afterEach(async () => {
  await stopTmuxServers();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
}, CLEANUP_TIMEOUT);

const promptFor = (agentId: string): string => {
  switch (agentId) {
    case "claude":
      return "❯ \nauto mode on\n";
    case "antigravity":
      return "Antigravity CLI\n> \n? for shortcuts accept-edits · Gemini\n";
    case "codex":
      return withCursor("codex ready\n────\n› \n────\n", 2, { shape: "bar" });
    default:
      return "ready\n";
  }
};

const runnerWithPrompt = (
  calls: Array<{ args: readonly string[] }>,
  display = "0\tagy\t0\n",
  prompt = promptFor("antigravity")
): TmuxRunner => {
  return async (args) => {
    calls.push({ args });
    if (args[0] === "display-message") return ok(display);
    if (args[0] === "capture-pane") return ok(prompt);
    return ok();
  };
};

describe("Claude usage-wait veto", () => {
  // Vendor strings: https://code.claude.com/docs/en/interactive-mode#wait-for-a-usage-limit-to-reset
  // and https://code.claude.com/docs/en/errors#youve-hit-your-session-limit.
  // Spinner/box prefixes below are terminal-decoration variants, not vendor prose.
  it.each([
    "Usage limit reached · continuing automatically at 3:45pm · esc to cancel",
    "You've hit your Opus limit · resets 3:45pm",
    "Usage limit reset · continuing automatically",
    "continuing shortly",
    "Your usage limit has reset · press enter to continue",
    "Automatic continue cancelled",
    "Automatic continue stopped after repeated usage-limit hits · /rate-limit-options to try again",
    "⠧ Usage limit reached · continuing automatically at 3:45pm",
    "│ Usage limit reached · continuing automatically at 3:45pm │"
  ])("vetoes %s despite a prompt, mode and idle sentinel", (banner) => {
    expect(harnessPromptReadiness(`${banner}\n❯ auto mode -- INSERT --\n${COORD_IDLE_SENTINEL}`, "claude"))
      .toEqual({ ready: false, reason: "claude-usage-wait" });
  });

  it("does not confuse quoted prose with active chrome", () => {
    expect(harnessPromptReadiness("> Usage limit reached\n- `Continuing automatically`\n❯", "claude").ready).toBe(true);
    expect(harnessPromptReadiness(`Usage limit reached\n${"old history\n".repeat(15)}❯`, "claude").ready).toBe(true);
  });

  it("rechecks usage wait before the batch without reserving a send", async () => {
    const blockedCapture = 2;
    let captures = 0;
    let reservations = 0;
    const keys: string[] = [];
    const tmux = new TmuxController(async (args) => {
      if (args[0] === "display-message") return ok("0\tclaude\t0\t0");
      if (args[0] === "capture-pane") return ok(++captures >= blockedCapture ? "Usage limit reached\n❯" : "❯");
      if (args[0] === "send-keys") keys.push(args.at(-1)!);
      return ok();
    }, undefined, undefined, undefined, noopSleep);
    const result = await tmux.nudge(1, { id: "claude", root: "/clone", launcher: "claude", delivery: "both",
      harnessProcess: "claude", nudgePrelude: [], nudgeSubmit: ["Enter"] }, "/action.md", () => undefined,
    undefined, undefined, () => { reservations++; });
    expect(result).toMatchObject({ status: "busy", reason: "claude-usage-wait", stage: "prompt" });
    expect(keys).not.toContain("Enter");
    expect(reservations).toBe(0);
  });
});

describe("tmux boundary", () => {
  it.each([
    ["1::kill", 137], ["1::SIGTERM", 143], ["1::9", 137], ["1::unknown", 1],
    ["1:0:", 0], ["1:bad:", 1], ["1::", 1]
  ] as const)("returns a valid exit code for the dead console %s", async (fields, code) => {
    const tmux = new TmuxController(async args => ok(args[0] === "display-message" ? fields : "output"));
    expect(await tmux.consoleExit(9)).toMatchObject({ code });
  });

  it("probes the selected session through the CLI runner and suppresses host probes under Vitest", async () => {
    const runner = vi.fn<ProcessRunner>().mockResolvedValueOnce(ok()).mockResolvedValueOnce({
      exitCode: 1, stdout: "", stderr: "missing"
    });
    const name = "coord-42-a1b2c3";
    expect(await defaultTerminalBackend.sessionExists(name, runner, "/work")).toBe(false);
    expect(runner).not.toHaveBeenCalled();
    expect(await tmuxSessionExists(name, runner, "/work")).toBe(true);
    expect(await tmuxSessionExists(name, runner, "/work")).toBe(false);
    expect(runner.mock.calls).toEqual([
      [["tmux", "has-session", "-t", name], "/work"],
      [["tmux", "has-session", "-t", name], "/work"]
    ]);
  });

  it("keeps flat session names stable and namespaces nested workspaces", () => {
    const runner: TmuxRunner = async () => ok();
    expect(new TmuxController(runner).sessionName(42)).toBe("coord-42");
    expect(new TmuxController(runner, "a1b2c3").sessionName(42)).toBe("coord-42-a1b2c3");
  });

  it("always scopes manual session names and Terminal titles by workspace group", () => {
    const runner: TmuxRunner = async () => ok();
    const first = new TmuxController(runner, null, null, null, noopSleep, "a1b2c3d4e5");
    const second = new TmuxController(runner, null, null, null, noopSleep, "f6e7d8c9b0");
    expect(first.sessionName("manual")).toBe("coord-manual-a1b2c3d4e5");
    expect(second.sessionName("manual")).toBe("coord-manual-f6e7d8c9b0");
    expect(first.sessionName(42)).toBe("coord-42");
    expect(ownerTerminalWindowTitle("manual", "claude", "a1b2c3d4e5")).toBe(
      "coord-manual-a1b2c3d4e5/claude"
    );
    expect(ownerTerminalTitlesToClose("manual", ["claude", "codex"], "a1b2c3d4e5")).toEqual([
      "coord-manual-a1b2c3d4e5/claude",
      "coord-manual-a1b2c3d4e5/codex"
    ]);
    expect(() => new TmuxController(runner).sessionName("manual")).toThrow("workspace group id");
    expect(() => ownerTerminalWindowTitle("manual", "claude")).toThrow("workspace group id");
  });

  it.each(["claude"])("submits %s vim INSERT with gaps after text and Escape in one batch", async (id) => {
    const root = mkdtempSync(join(tmpdir(), "coord-vim-nudge-"));
    roots.push(root);
    const calls: Array<{ args: readonly string[] }> = [];
    const controller = new TmuxController(
      runnerWithPrompt(calls, "0\tclaude\t0\t0\n", "❯\n-- INSERT --\n"),
      null,
      null,
      null,
      noopSleep
    );
    expect(
      await controller.nudge(
        1,
        { id, root, launcher: `start-${id}.sh`, delivery: "both", harnessProcess: "claude" },
        "/runtime/action.md"
      )
    ).toMatchObject({ status: "sent" });
    const sent = calls.filter((call) => call.args[0] === "send-keys");
    expect(sent).toHaveLength(1);
    expect(commandsIn(sent[0]!.args)).toEqual([
      ["send-keys", "-l", "-t", `coord-1:${id}.0`, "Read and execute your current coordinator action at /runtime/action.md"],
      ["run-shell", "sleep 0.3"],
      ["send-keys", "-t", `coord-1:${id}.0`, "Escape"],
      ["run-shell", "sleep 0.15"],
      ["send-keys", "-t", `coord-1:${id}.0`, "Enter"]
    ]);
    expect(calls.at(-1)).toBe(sent[0]);
    expect(sent.some((call) => call.args.includes("a"))).toBe(false);
  });

  it.each(["cursor", "grok"])("never sends %s a vim key or Escape, whatever its saved config says", (id) => {
    const agent = { id, root: "/g", launcher: `start-${id}.sh`, delivery: "both" as const };
    for (const saved of [{}, { nudgePrelude: ["a"], nudgeSubmit: ["Escape", "Enter"] }]) {
      expect(resolveNudgeKeys({ ...agent, ...saved }, "-- NORMAL --")).toEqual({ prelude: [], submit: ["Enter"] });
    }
  });

  it("keeps Muse nudges and owner reminders free of vim preludes and Escape", () => {
    const agent = { id: "muse", root: "/m", launcher: "start-muse.sh", delivery: "both" as const };
    expect(vimInsertPrelude("> ", "muse")).toEqual([]);
    expect(resolveNudgeKeys(agent, "> ")).toEqual({ prelude: [], submit: ["Enter"] });
    expect(resolveNudgeKeys({ ...agent, nudgePrelude: [], nudgeSubmit: ["Enter"] }, "> "))
      .toEqual({ prelude: [], submit: ["Enter"] });
    // Escape interrupts a Muse turn, so stale or hand-written config never sends it.
    expect(resolveNudgeKeys({ ...agent, nudgePrelude: ["Escape"], nudgeSubmit: ["Escape", "Enter"] }, "> "))
      .toEqual({ prelude: [], submit: ["Enter"] });
  });

  it("uses per-agent nudgePrelude and nudgeSubmit for Codex vim", async () => {
    expect(nudgePreludeKeys("claude")).toEqual([]);
    expect(nudgePreludeKeys("codex")).toEqual(["i"]);
    expect(nudgePreludeKeys("antigravity")).toEqual([]);
    expect(vimInsertPrelude("❯\n-- NORMAL --", "claude")).toEqual([]);
    expect(vimInsertPrelude("❯\n-- INSERT --", "claude")).toEqual([]);
    expect(vimInsertPrelude("❯\n-- VISUAL --", "claude")).toEqual([]);
    expect(vimInsertPrelude("❯ auto mode", "claude")).toEqual([]);
    expect(vimInsertPrelude("", "claude", "vim")).toEqual(["Escape", "i"]);
    expect(vimInsertPrelude("", "claude", "normal")).toEqual([]);
    expect(vimInsertPrelude(">", "antigravity")).toEqual([]);
    expect(vimInsertPrelude("Vim: Normal", "codex")).toEqual([]);
    expect(resolveNudgeKeys({ id: "claude", root: "/c", launcher: "x", delivery: "both" }, "❯").prelude).toEqual([]);
    expect(
      resolveNudgeKeys({ id: "claude", root: "/c", launcher: "x", delivery: "both" }, "❯\n-- INSERT --").prelude
    ).toEqual([]);
    expect(resolveNudgeKeys({ id: "antigravity", root: "/a", launcher: "x", delivery: "both" }, ">").prelude).toEqual(
      []
    );
    expect(resolveNudgeKeys({ id: "claude", root: "/c", launcher: "x", delivery: "both" }).submit).toEqual([
      "Escape",
      "Enter"
    ]);
    expect(resolveNudgeKeys({ id: "claude", root: "/c", launcher: "x", delivery: "both", nudgeSubmit: ["C-m"] }).submit).toEqual([
      "Escape",
      "Enter"
    ]);
    const calls: Array<{ args: readonly string[] }> = [];
    const controller = new TmuxController(
      runnerWithPrompt(calls, "0\tcodex\t0\n", promptFor("codex")),
      null,
      null,
      null,
      noopSleep
    );
    expect(
      await controller.nudge(
        1,
        {
          id: "codex",
          root: "/clone",
          launcher: "start-codex.sh",
          delivery: "both",
          harnessProcess: "codex",
          nudgePrelude: ["i"],
          nudgeSubmit: ["C-j", "C-m"],
          terminalProfile: "Grass"
        },
        "/runtime/action.md"
      )
    ).toMatchObject({ status: "sent" });
    const batches = calls.filter((call) => call.args[0] === "send-keys");
    expect(batches).toHaveLength(1);
    expect(commandsIn(batches[0]!.args).map((args) => args.at(-1))).toEqual([
      "Read and execute your current coordinator action at /runtime/action.md", "sleep 0.3", "Enter"
    ]);
    for (const nudgeSubmit of [["Enter"], ["C-m"], ["C-j", "C-m"]]) {
      expect(resolveNudgeKeys({ id: "codex", root: "/c", launcher: "x", delivery: "both", nudgeSubmit }).submit).toEqual(["Enter"]);
    }
  });

  it("honors explicit empty prelude over Codex defaults", async () => {
    const calls: Array<{ args: readonly string[] }> = [];
    const controller = new TmuxController(
      runnerWithPrompt(calls, "0\tcodex\t0\n", promptFor("codex")),
      null,
      null,
      null,
      noopSleep
    );
    await controller.nudge(
      1,
      {
        id: "codex",
        root: "/clone",
        launcher: "start-codex.sh",
        delivery: "both",
        nudgePrelude: [],
        nudgeSubmit: ["C-j", "C-m"]
      },
      "/a"
    );
    const batches = calls.filter((call) => call.args[0] === "send-keys");
    expect(batches).toHaveLength(1);
    expect(commandsIn(batches[0]!.args)).toEqual([
      ["send-keys", "-l", "-t", "coord-1:codex.0", "Read and execute your current coordinator action at /a"],
      ["run-shell", "sleep 0.3"],
      ["send-keys", "-t", "coord-1:codex.0", "Enter"]
    ]);
  });

  it("uses Claude's installed editor mode without typing a literal prelude in normal mode", async () => {
    const root = mkdtempSync(join(tmpdir(), "coord-claude-editor-"));
    roots.push(root);
    const agent = { id: "claude", root, launcher: "start-claude.sh", delivery: "both" as const };
    const path = join(root, ".claude/settings.local.json");
    expect(resolveNudgeKeys(agent, "❯").prelude).toEqual([]);
    mkdirSync(join(root, ".claude"));
    writeFileSync(path, JSON.stringify({ editorMode: "normal" }));
    expect(resolveNudgeKeys(agent, "❯")).toEqual({ prelude: [], submit: ["Escape", "Enter"] });
    expect(resolveNudgeKeys({ ...agent, nudgePrelude: ["Escape"] }, "❯").prelude).toEqual(["Escape"]);
    writeFileSync(path, JSON.stringify({ editorMode: "vim" }));
    expect(resolveNudgeKeys(agent, "❯").prelude).toEqual(["Escape", "i"]);
    expect(resolveNudgeKeys(agent, "❯\n-- INSERT --").prelude).toEqual(["Escape", "i"]);
    // Vim mode rules out the Space suggestion probe regardless of footer text.
    const calls: Array<{ args: readonly string[] }> = [];
    const runner = runnerWithPrompt(calls, "0\tclaude\t0\t0", claudePane("Try this", "custom status"));
    expect(await new TmuxController(runner, null, null, null, noopSleep).nudge(1, agent, "/a"))
      .toMatchObject({ reason: "claude-composer-not-ready" });
    expect(calls.some(({ args }) => args.includes("send-keys"))).toBe(false);
    writeFileSync(path, "invalid json");
    expect(resolveNudgeKeys(agent, "❯").prelude).toEqual([]);
    writeFileSync(path, JSON.stringify({ note: "coord-managed-agent-lifecycle-v1" }));
    expect(resolveNudgeKeys(agent, "❯").prelude).toEqual([]);
    expect(resolveNudgeKeys(agent, "❯\n-- NORMAL --").prelude).toEqual([]);
    expect(resolveNudgeKeys(agent, "❯\n-- VISUAL --").prelude).toEqual([]);
    expect(resolveNudgeKeys(agent, "❯\nVim: Visual").prelude).toEqual([]);
  });

  it("builds one attach command per agent window with terminal profiles", () => {
    const controller = new TmuxController(async () => ok(), null, async () => "/dev/ttys001");
    expect(controller.agentAttachLaunches(7, [
      { id: "claude", root: "/c", launcher: "start-claude.sh", delivery: "both", terminalProfile: "Pro" },
      { id: "codex", root: "/x", launcher: "start-codex.sh", delivery: "both", terminalProfile: "Grass" }
    ])).toEqual([
      {
        agentId: "claude",
        command: "tmux attach-session -t '=coord-7-claude'",
        terminalProfile: "Pro",
        windowTitle: "coord-7/claude"
      },
      {
        agentId: "codex",
        command: "tmux attach-session -t '=coord-7-codex'",
        terminalProfile: "Grass",
        windowTitle: "coord-7/codex"
      }
    ]);
    for (const id of clipboardAgents) {
      const client = `coord-7-${id}`;
      const command = agentClientManualCommand("coord-7", id);
      expect(command).toContain(`tmux 'new-session' '-A' '-s' '${client}' '-t' '=coord-7' ';' 'select-window' '-t' '=${client}:=${id}' ';' 'set-option' 'destroy-unattached' 'on'`);
      expect(command).toContain(`'set-option' '-t' '=${client}:' 'history-limit' '50000' ';' 'set-option' '-t' '=${client}:' 'mouse' 'on'`);
      expect(command).toContain(`'set-option' '-w' '-t' '=${client}:=${id}' '@coord-copy-to-clipboard' '1'`);
      expect(command.includes("'pane-scrollbars' 'on'")).toBe(id === "claude" || id === "cursor");
      expect(command.includes("@coord-wheel-table")).toBe(id === "antigravity");
      for (const hook of ["session-window-changed", "after-select-window", "after-copy-mode", "after-send-keys"]) {
        expect(command).toContain(`'set-hook' '-t' '=${client}:' '${hook}[`);
      }
      expect(command).toContain(`'if-shell' '-F' '-t' '=${client}:'`);
      expect(command).toMatch(new RegExp(`^if tmux has-session -t '=coord-7' && .*'=${client}'.*; then tmux 'new-session'`));
      expect(command).not.toMatch(/bind-key|'-g'|';' 'set-environment'/);
    }
  });

  it("configures every link through tmux before typing only a short attach command", async () => {
    const server = fakeOwnerServer("coord-7", clipboardAgents);
    let opened = 0;
    const controller = new TmuxController(server.runner, null, async (launch) => {
      opened += 1;
      const link = `coord-7-${launch.agentId}`;
      expect(launch.command).toBe(`tmux attach-session -t '=${link}'`);
      const flat = server.calls.flatMap(commandsIn);
      expect(flat).toContainEqual(["set-option", "-t", `=${link}:`, "destroy-unattached", "off"]);
      expect(flat).toContainEqual(["set-option", "-t", `=${link}:`, "mouse", "on"]);
      expect(flat.filter((cmd) => cmd[0] === "set-hook" && cmd[2] === `=${link}:`)).toHaveLength(4);
      expect(flat.some((cmd) => cmd[3] === `=${link}:=antigravity`)).toBe(launch.agentId === "antigravity");
      expect(flat).not.toContainEqual(["set-option", "-t", server.find(link)!.id, "destroy-unattached", "on"]);
      return server.attach(launch);
    }, null, noopSleep);
    expect(await controller.openOwnerAgentClients(7, ownerAgents(...clipboardAgents))).toEqual({ status: "opened", count: clipboardAgents.length });
    expect(opened).toBe(clipboardAgents.length);
    for (const id of clipboardAgents) {
      const link = server.find(`coord-7-${id}`)!;
      expect(link.window).toBe(id);
      expect(server.calls).toContainEqual(["set-option", "-t", link.id, "destroy-unattached", "on"]);
    }
  });

  it("types identical Terminal input when the clipboard hooks grow", async () => {
    const root = mkdtempSync(join(tmpdir(), "coord-osascript-"));
    roots.push(root);
    const recorded = join(root, "script");
    writeFileSync(join(root, "osascript"), `#!/bin/sh\nprintf '%s' "$2" > '${recorded}'\necho /dev/ttys042\n`, { mode: 0o700 });
    const previousPath = process.env.PATH;
    process.env.PATH = `${root}:${previousPath ?? ""}`;
    try {
      // Both name the link coord-7-workspace1-codex, but only the second primary's name is long.
      const launch = async (namespace: string | null, agentId: string, primary: string) => {
        const server = fakeOwnerServer(primary, [agentId]);
        const controller = new TmuxController(server.runner, namespace, async (view) => {
          const tty = await openDarwinTerminalWindows(view);
          server.clients.push({ tty, session: "coord-7-workspace1-codex" });
          return tty;
        }, null, noopSleep, "grp");
        expect(await controller.openOwnerAgentClients(7, ownerAgents(agentId))).toEqual({ status: "opened", count: 1 });
        const hooks = server.calls.flatMap(commandsIn).filter((cmd) => cmd[0] === "set-hook").flat().join("");
        const script = readFileSync(recorded, "utf8");
        expect(script).toContain(`set custom title of newTab to "coord-7-grp/${agentId}"`);
        expect(script).toContain("set current settings of newTab to settings set");
        expect(script).toContain("return tty of newTab as text");
        return { hooks: Buffer.byteLength(hooks), input: /do script (.*)/.exec(script)![1] };
      };
      const short = await launch(null, "workspace1-codex", "coord-7");
      const long = await launch("workspace1", "codex", "coord-7-workspace1");
      expect(long.hooks).toBeGreaterThan(short.hooks);
      expect(short.input).toBe('"tmux attach-session -t \'=coord-7-workspace1-codex\'"');
      expect(long.input).toBe(short.input);
    } finally {
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
    }
  });

  it.each([["issue", 1, "coord-1"], ["manual", "manual", "coord-manual-grp"]] as const)(
    "recovers a titled tab without a client and leaves a renamed %s view alone", async (_label, key, primary) => {
      const server = fakeOwnerServer(primary, ["claude", "cursor"]);
      // Claude's owner attached from another terminal, without our title, and moved to control.
      server.link(`${primary}-claude`);
      server.clients.push({ tty: "/dev/ttys900", session: `${primary}-claude` });
      const launched: string[] = [];
      const controller = new TmuxController(server.runner, null, async (launch) => {
        launched.push(launch.agentId);
        return server.attach(launch);
      }, null, noopSleep, "grp", (titles) => [...titles]);
      const agents = ownerAgents("claude", "cursor");
      expect(await controller.openOwnerAgentClients(key, agents, { onlyMissing: true })).toEqual({ status: "opened", count: 1 });
      expect(await controller.openOwnerAgentClients(key, agents, { onlyMissing: true })).toEqual({ status: "already-open", count: 2 });
      expect(launched).toEqual(["cursor"]);
      expect(server.find(`${primary}-claude`)!.window).toBe("control");
      expect(server.calls.flat().some((arg) => arg.includes(`=${primary}-claude`))).toBe(false);
      // The stale tab still has its title, but the agent now has a working view.
      expect((await controller.agentPlacementDiagnostics(key, agents)).some((line) => line.includes("Terminal"))).toBe(false);
    });

  it("changes nothing when the open views cannot be listed", async () => {
    const server = fakeOwnerServer("coord-1", ["claude", "cursor"]);
    server.link("coord-1-claude");
    server.clients.push({ tty: "/dev/ttys900", session: "coord-1-claude" });
    let opened = 0;
    const controller = new TmuxController(server.runner, null, async () => { opened += 1; return "/dev/ttys901"; }, null, noopSleep);
    const open = () => controller.openOwnerAgentClients(1, ownerAgents("claude", "cursor"), { onlyMissing: true });
    server.state.intercept = (args) => args[0] === "list-clients" ? { exitCode: 1, stdout: "", stderr: "server busy" } : undefined;
    expect(await open()).toMatchObject({ status: "failed", error: expect.stringMatching(/^claude, cursor: .*server busy/), commands: [] });
    for (const [command, listing, reason] of [
      ["list-clients", "garbage", "unreadable"],
      ["list-clients", "/dev/ttys900:coord-1-claude::coord-1:claude", "unreadable"],
      ["list-clients", "/dev/ttys900:coord-1-claude:1:coord-1:claude", "unreadable"],
      ["list-clients", "/dev/ttys900:coord-1-claude:$99:coord-1:claude", "changed while it was being inspected"],
      ["list-clients", "/dev/ttys900:coord-1-claude:$1::claude", "changed while it was being inspected"],
      ["list-sessions", "coord-1:$0:coord-1:0\ncoord-1-claude::coord-1:1", "unreadable"],
      ["list-sessions", "coord-1:$0:coord-1:0\ncoord-1-claude:$1:coord-1:", "unreadable"]
    ] as const) {
      server.state.intercept = (args) => args[0] === command ? ok(`${listing}\n`) : undefined;
      expect(await open()).toMatchObject({ status: "failed", error: expect.stringMatching(new RegExp(`^claude, cursor: .*${reason}`)), commands: [] });
      const probed = new TmuxController(server.runner, null, null, null, noopSleep, null, (titles) => [...titles]);
      expect((await probed.agentPlacementDiagnostics(1, ownerAgents("claude", "cursor"))).at(-1)).toContain("cannot tell whether a Terminal is attached");
    }
    // A tmux client that never answers must not hold up recovery.
    vi.useFakeTimers();
    try {
      server.state.intercept = (args) => args[0] === "list-clients" ? new Promise<TmuxResult>(() => undefined) : undefined;
      const stalled = open();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await stalled).toMatchObject({ status: "failed", error: expect.stringContaining("timed out") });
    } finally {
      vi.useRealTimers();
    }
    expect(opened).toBe(0);
    expect(server.calls.every((args) => ["list-sessions", "list-clients", "display-message"].includes(args[0]!))).toBe(true);
  });

  const link = "coord-1-claude";
  type Server = ReturnType<typeof fakeOwnerServer>;
  const tabOn = (server: Server, client: Partial<Server["clients"][number]>) => {
    server.clients.push({ tty: "/dev/ttys1", session: link, ...client });
    return "/dev/ttys1";
  };
  it.each<[string, string, { open?: (server: Server) => string; arrange?: (server: Server) => void; keeps?: boolean; offers?: boolean }]>([
    ["the opener fails", "Terminal refused", { open: () => { throw new Error("Terminal refused"); } }],
    ["the opener fails after its tab attached", "Terminal refused", { open: (server) => { tabOn(server, {}); throw new Error("Terminal refused"); }, keeps: true, offers: false }],
    ["Terminal reports no TTY", "did not report a TTY", { open: () => " \n" }],
    ["no client attaches", "no tmux client attached", { open: () => "/dev/ttys1" }],
    ["only another TTY attaches", "no tmux client attached", { open: (server) => { tabOn(server, { tty: "/dev/ttys2" }); return "/dev/ttys1"; }, keeps: true, offers: false }],
    ["the tab attaches elsewhere", "attached to coord-1 instead", { open: (server) => tabOn(server, { session: "coord-1" }) }],
    ["the client has another session ID", "instead of", { open: (server) => tabOn(server, { id: "$99" }), keeps: true, offers: false }],
    ["the client has another group", "instead of", { open: (server) => tabOn(server, { group: "other" }), keeps: true, offers: false }],
    ["the tab shows another window", "opened on window control", { open: (server) => tabOn(server, { window: "control" }), keeps: true, offers: false }],
    ["tmux fails while setting the link's lifetime", "cannot set the lifetime of coord-1-claude: connection lost", { arrange: (server) => {
      server.state.intercept = (args) => args[0] === "set-option" && args[2] === server.find(link)?.id ? Promise.reject(new Error("connection lost")) : undefined;
    }, keeps: true, offers: false }],
    ["selection fails after creation", "cannot select claude", { arrange: (server) => {
      server.state.intercept = (args) => args[5]?.startsWith("select-window -t $1:=claude") ? { exitCode: 1, stdout: "", stderr: "gone" } : undefined;
    } }],
    ["creation fails after returning an ID", "cannot create", { arrange: (server) => {
      server.state.intercept = (args) => args[0] === "new-session" && args.includes(link)
        ? { exitCode: 1, stdout: `${server.link(link).id}\n`, stderr: "bad option" } : undefined;
    } }],
    ["the name belongs to an unrelated session", "is not linked to coord-1", { arrange: (server) => { server.link(link, "other"); }, keeps: true, offers: false }],
    ["an existing unused link gets no client", "no tmux client attached", { arrange: (server) => { server.link(link); }, open: () => "/dev/ttys1", keeps: true }]
  ])("reports one agent and keeps its sibling when %s", async (label, reason, { open, arrange, keeps = false, offers = true }) => {
    const server = fakeOwnerServer("coord-1", ["claude", "codex"]);
    arrange?.(server);
    const controller = new TmuxController(server.runner, null, async (launch) =>
      launch.agentId === "codex" || open === undefined ? server.attach(launch) : open(server), null, noopSleep);
    const result = await controller.openOwnerAgentClients(1, ownerAgents("claude", "codex"));
    expect(result).toEqual({
      status: "failed", error: expect.stringMatching(new RegExp(`^claude: .*${reason}`)),
      commands: offers ? [agentClientManualCommand("coord-1", "claude")] : []
    });
    expect(server.names().includes(link)).toBe(keeps);
    expect(server.names()).toEqual(expect.arrayContaining(["coord-1", "coord-1-codex"]));
    expect(server.calls).toContainEqual(["set-option", "-t", server.find("coord-1-codex")!.id, "destroy-unattached", "on"]);
    if (label.includes("unrelated")) expect(server.calls.flat().some((arg) => arg.includes(`=${link}`))).toBe(false);
  });

  it.each(["reused", "new"])("leaves a %s link alone when its owner attaches just before selection", async (kind) => {
    const server = fakeOwnerServer("coord-1", ["claude"]);
    if (kind === "reused") server.link(link);
    server.state.intercept = (args) => {
      if (args[5]?.startsWith("select-window")) tabOn(server, {});
      return undefined;
    };
    const opener = vi.fn(server.attach);
    const controller = new TmuxController(server.runner, null, opener, null, noopSleep);
    expect(await controller.openOwnerAgentClients(1, ownerAgents("claude"))).toEqual({ status: "already-open", count: 1 });
    expect(opener).not.toHaveBeenCalled();
    expect(server.find(link)!.window).toBe("control");
    // A link this call created still has to disappear with its tab.
    expect(server.calls.some((args) => args.join(" ") === `set-option -t ${server.find(link)!.id} destroy-unattached on`)).toBe(kind === "new");
  });

  it("does not accept a window that only shares the agent's prefix", async () => {
    const server = fakeOwnerServer("coord-1", ["codex-plus"]);
    const controller = new TmuxController(server.runner, null, server.attach, null, noopSleep);
    expect(await controller.openOwnerAgentClients(1, ownerAgents("codex"))).toMatchObject({ status: "failed", error: expect.stringContaining("no codex window") });
    expect(server.names()).toEqual(["coord-1"]);
  });

  it("waits for a slow tab, reuses an idle link and gives it the normal lifetime", async () => {
    const server = fakeOwnerServer("coord-1", ["claude"]);
    const { id } = server.link(link);
    let polls = 0;
    // One failed query while the tab is still starting must not end the wait.
    server.state.intercept = (args) => args[0] === "list-clients" && polls === 1 ? { exitCode: 1, stdout: "", stderr: "busy" } : undefined;
    const controller = new TmuxController(server.runner, null, async () => "/dev/ttys1", null, async () => {
      if (++polls === 3) tabOn(server, {});
    });
    expect(await controller.openOwnerAgentClients(1, ownerAgents("claude"))).toEqual({ status: "opened", count: 1 });
    expect(polls).toBe(3);
    expect(server.calls.some((args) => args[0] === "new-session")).toBe(false);
    expect(server.calls.at(-1)).toEqual(["set-option", "-t", id, "destroy-unattached", "on"]);
  });

  it.each([["new-session", "tmux new-session timed out"], ["list-clients", "no tmux client attached .*timed out"]])(
    "gives up on a stalled %s after five seconds and keeps the sibling's view", async (command, reason) => {
      const server = fakeOwnerServer("coord-1", ["claude", "codex"]);
      let listings = 0;
      server.state.intercept = (args) =>
        args[0] === command && (command === "new-session" ? args.includes(link) : ++listings > 1) ? new Promise<TmuxResult>(() => undefined) : undefined;
      vi.useFakeTimers();
      try {
        const controller = new TmuxController(server.runner, null, async (launch) =>
          launch.agentId === "codex" ? server.attach(launch) : "/dev/ttys1");
        const settled = vi.fn((result: unknown) => result);
        const opening = controller.openOwnerAgentClients(1, ownerAgents("claude", "codex")).then(settled);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(settled).toHaveBeenCalledOnce();
        expect(await opening).toMatchObject({ status: "failed", error: expect.stringMatching(new RegExp(`^claude: ${reason}`)) });
      } finally {
        vi.useRealTimers();
      }
      expect(server.calls).toContainEqual(["set-option", "-t", server.find("coord-1-codex")!.id, "destroy-unattached", "on"]);
    });

  it("prints self-contained commands without touching tmux when no opener is configured", async () => {
    const server = fakeOwnerServer("coord-1", ["claude"]);
    // The default opener is off under Vitest, so tests cannot open the owner's Terminal.
    for (const controller of [new TmuxController(server.runner, null, null), new TmuxController(server.runner)]) {
      expect(await controller.openOwnerAgentClients(1, ownerAgents("claude")))
        .toEqual({ status: "unsupported", commands: [agentClientManualCommand("coord-1", "claude")] });
    }
    expect(server.calls).toEqual([]);
  });

  it("ensureSession recreates missing agent windows and respawns a dead pane", async () => {
    const root = mkdtempSync(join(tmpdir(), "coord-ensure-"));
    roots.push(root);
    const clone = join(root, "clone");
    mkdirSync(clone);
    writeFileSync(join(clone, "start-claude.sh"), "#!/bin/sh\n", { mode: 0o700 });
    const calls: string[][] = [];
    let windows = "";
    let paneDead = "1";
    const runner: TmuxRunner = async (args) => {
      calls.push([...args]);
      if (args[0] === "has-session") return { exitCode: 0, stdout: "", stderr: "" };
      if (args[0] === "list-windows") return ok("control\n" + windows);
      // The second session only shares an agent's link name, so repair must skip it.
      if (args[0] === "list-sessions") return ok("coord-3:$0:coord-3:0\ncoord-3-claude:$1:coord-3:1\ncoord-3-codex:$2:other:1\n");
      if (args[0] === "display-message") return ok(`${paneDead}\tclaude\t0\t0\n`);
      if (args[0] === "new-window") {
        windows = "claude";
        return ok();
      }
      if (args[0] === "respawn-pane") {
        paneDead = "0";
        return ok();
      }
      return ok();
    };
    const controller = new TmuxController(runner, null, null, null);
    const agent = { id: "claude", root: clone, launcher: "start-claude.sh", delivery: "both" as const };
    await controller.ensureSession(3, [agent]);
    expect(calls.some((args) => args[0] === "new-window")).toBe(true);
    // The window starts on a silent placeholder; the agent replaces it only after retention is set.
    expect(calls.find((args) => args[0] === "new-window")!.at(-1)).toBe("sleep 60");
    const launch = commandsIn(calls.find((args) => args.includes("respawn-pane"))!);
    expect(launch[0]).toEqual(["set-option", "-w", "-t", "coord-3:claude", "remain-on-exit", "on"]);
    expect(launch).toContainEqual(["set-option", "-w", "-t", "=coord-3:=claude", "@coord-copy-to-clipboard", "1"]);
    expect(launch).toContainEqual(["set-option", "-w", "-q", "-t", "=coord-3:=claude", "pane-scrollbars", "on"]);
    expect(launch.at(-1)).toEqual(["respawn-pane", "-k", "-t", "coord-3:claude", "-c", clone, join(clone, "start-claude.sh")]);
    expect(calls).toContainEqual(["set-environment", "-t", "coord-3", "COORD_ISSUE", "3"]);
    // A COORD_MANUAL=1 leaked from the tmux server would disarm the git shim.
    expect(calls).toContainEqual(["set-environment", "-r", "-t", "coord-3", "COORD_MANUAL"]);
    const fresh: string[][] = [];
    await new TmuxController(async (args) => {
      fresh.push([...args]);
      return args[0] === "has-session" ? { exitCode: 1, stdout: "", stderr: "missing" } : ok();
    }, null, null, null).startSession(4, [agent]);
    expect(fresh).toContainEqual(["set-environment", "-r", "-t", "coord-4", "COORD_MANUAL"]);
    expect(fresh.findIndex((args) => args.includes("history-limit"))).toBeLessThan(fresh.findIndex((args) => args[0] === "new-window"));
    expect(fresh.flatMap(commandsIn)).toContainEqual(["set-option", "-t", "=coord-4:", "history-limit", "50000"]);
    calls.length = 0;
    await controller.ensureSession(3, [agent]);
    // Exit details are read before the dead pane is held on the placeholder, then relaunched.
    expect(calls.filter((args) => ["list-panes", "respawn-pane"].includes(args[0]!) || args.includes("remain-on-exit")).map((args) => args[0]))
      .toEqual(["list-panes", "respawn-pane", "set-option"]);
    expect(calls.find((args) => args[0] === "respawn-pane")!.at(-1)).toBe("sleep 60");
    calls.length = 0;
    windows = "claude\ncodex";
    await controller.ensureSession(3, [agent, { ...agent, id: "codex" }]);
    expect(calls.some((args) => args[0] === "new-window" || args[0] === "respawn-pane")).toBe(false);
    expect(calls.flat().some((arg) => arg.includes("coord-3-codex"))).toBe(false);
    expect(calls.flatMap(commandsIn)).toEqual(expect.arrayContaining([
      ["set-option", "-t", "=coord-3:", "history-limit", "50000"],
      ["set-option", "-t", "=coord-3:", "mouse", "on"],
      ["set-option", "-t", "=coord-3-claude:", "history-limit", "50000"],
      ["set-option", "-t", "=coord-3-claude:", "mouse", "on"],
      ["set-option", "-w", "-t", "=coord-3:=claude", "@coord-copy-to-clipboard", "1"],
      ["set-option", "-w", "-q", "-t", "=coord-3:=claude", "pane-scrollbars", "on"]
    ]));
    expect(calls.flatMap(commandsIn)).not.toContainEqual(["set-environment", "-t", "coord-3", "COORD_COPY_TO_CLIPBOARD", "1"]);
    expect(calls.some((args) => args.includes("-g") || args[0] === "bind-key")).toBe(false);
  });

  it.each([
    "#{||:#{pane_in_mode},#{mouse_any_flag}}",
    "#{||:#{alternate_on},#{pane_in_mode},#{mouse_any_flag}}"
  ])("uses portable clipboard and wheel conditions with stock WheelUpPane %s", async (stockTest) => {
    const root = mkdtempSync(join(tmpdir(), "coord-wheel-"));
    roots.push(root);
    const launcher = "start-antigravity.sh";
    writeFileSync(join(root, launcher), "#!/bin/sh\n", { mode: 0o700 });
    const stockUp = `if-shell -F "${stockTest}" { send-keys -M } { copy-mode -e }`;
    const commands: string[][] = [];
    let source = "";
    const controller = new TmuxController(async (args, input) => {
      commands.push(...commandsIn(args));
      if (args[0] === "has-session") return { exitCode: 1, stdout: "", stderr: "missing" };
      if (args[0] === "list-keys") return ok(`bind-key -T root WheelUpPane    ${stockUp}\n`);
      if (args[0] === "source-file") source = input ?? "";
      return ok();
    }, null, null, null, noopSleep);
    await controller.startSession(3, [{ id: "antigravity", root, launcher, delivery: "both" }]);

    const grants = commands.filter(cmd => cmd.some(arg => arg.includes("COORD_COPY_TO_CLIPBOARD 1")));
    expect(grants.map(cmd => cmd[0])).toEqual(["set-hook", "set-hook", "set-hook", "set-hook", "if-shell"]);
    // The stock fallback may itself use a three-operand OR. Preserve it verbatim.
    const wheels = [...source.matchAll(/Wheel(Up|Down)Pane if-shell -F -t = "([^"]+)" \{ send-keys -t = \1 \} \{ (.+) \}$/gm)];
    expect(wheels.map(([, key, , fallback]) => [key, fallback])).toEqual([["Up", stockUp], ["Down", "send-keys -M"]]);
    for (let text of [...grants.map(cmd => cmd[4]), ...wheels.map(match => match[2])]) {
      expect(text).toContain("#{&&:");
      expect(text).not.toContain("#{!");
      // Collapse inner formats so only the current operator's commas count.
      while (text.includes("#{")) {
        const outer = text.replace(/#\{([^{}]*)\}/g, (_, body: string) => {
          if (/^(&&|\|\|):/.test(body)) expect(body.split(","), body).toHaveLength(2);
          return "x";
        });
        expect(outer).not.toBe(text);
        text = outer;
      }
    }
  });

  it("configures scoped tmux copy-command across all supported agents without overwriting owner config", async () => {
    expect(defaultClipboardCommand("darwin")).toBe("/usr/bin/pbcopy");
    expect(defaultClipboardCommand("linux")).toBeNull();
    const expectedCopyCommand = scopedCopyCommand("/usr/bin/pbcopy");
    const root = mkdtempSync(join(tmpdir(), "coord-copy-opt-"));
    roots.push(root);
    const allAgents = clipboardAgents.map((id) => {
      writeFileSync(join(root, `start-${id}.sh`), "#!/bin/sh\n# coord-grok-launcher-v1\n", { mode: 0o700 });
      return { id, root, launcher: `start-${id}.sh`, delivery: "both" as const };
    });

    const runSession = async (
      mode: "start" | "ensure",
      copyCommandResult: TmuxResult,
      clipboardCommand: string | null = "/usr/bin/pbcopy",
      assertAuthority?: () => void
    ) => {
      const calls: string[][] = [];
      const controller = new TmuxController(async (args) => {
        calls.push([...args]);
        if (args[0] === "has-session") return mode === "start" ? { exitCode: 1, stdout: "", stderr: "missing" } : ok();
        if (args[0] === "show-options" && args.includes("copy-command")) return copyCommandResult;
        if (args[0] === "list-sessions" && mode === "ensure") {
          return ok(["coord-3", ...allAgents.map((agent) => `coord-3-${agent.id}`)].map((name, index) => `${name}:$${index}:coord-3:0\n`).join(""));
        }
        if (args[0] === "list-windows") return ok(allAgents.map((agent) => agent.id).join("\n"));
        if (args[0] === "display-message") return ok("0\tagent\t0\t0\n");
        return ok();
      }, null, null, null, noopSleep, null, null, clipboardCommand);
      if (mode === "start") await controller.startSession(3, allAgents);
      else await controller.ensureSession(3, allAgents, assertAuthority);
      return calls;
    };

    const configured = await runSession("ensure", ok("\n"));
    const flattened = configured.flatMap(commandsIn);
    expect(flattened).toContainEqual(["show-options", "-sv", "copy-command"]);
    expect(flattened).toContainEqual(["set-option", "-s", "-q", "copy-command", expectedCopyCommand]);
    const markers = flattened.filter((cmd) => cmd.includes("@coord-copy-to-clipboard"));
    expect(markers).toEqual(clipboardAgents.map((id) =>
      ["set-option", "-w", "-t", `=coord-3:=${id}`, "@coord-copy-to-clipboard", "1"]));
    expect(flattened.indexOf(markers.at(-1)!)).toBeLessThan(flattened.findIndex(([cmd]) => cmd === "set-hook"));
    for (const session of ["coord-3", ...clipboardAgents.map((id) => `coord-3-${id}`)]) {
      expect(flattened).toContainEqual(["set-option", "-t", `=${session}:`, "history-limit", "50000"]);
      expect(flattened).toContainEqual(["set-option", "-t", `=${session}:`, "mouse", "on"]);
      const hooks = flattened.filter((cmd) => cmd[0] === "set-hook" && cmd[2] === `=${session}:`);
      expect(hooks.map((cmd) => cmd[3].split("[")[0]))
        .toEqual(["session-window-changed", "after-select-window", "after-copy-mode", "after-send-keys"]);
      expect(flattened).toContainEqual([
        "if-shell", "-F", "-t", `=${session}:`, expect.stringContaining("#{@coord-copy-to-clipboard}"),
        `set-environment -t =${session} COORD_COPY_TO_CLIPBOARD 1`, `set-environment -r -t =${session} COORD_COPY_TO_CLIPBOARD`
      ]);
    }
    expect(flattened.some((cmd) => cmd.includes("COORD_COPY_TO_CLIPBOARD") || cmd.includes("-g") || cmd[0] === "bind-key")).toBe(false);

    // Both startSession and ensureSession set an empty copy-command, preserve owner config,
    // tolerate older tmux lacking copy-command, and skip when clipboardCommand is null or blank.
    for (const mode of ["start", "ensure"] as const) {
      expect((await runSession(mode, ok("\n"))).flatMap(commandsIn))
        .toContainEqual(["set-option", "-s", "-q", "copy-command", expectedCopyCommand]);
      const preserved = await runSession(mode, ok("owner-custom-pbcopy\n"));
      expect(preserved.some((args) => args[0] === "set-option" && args.includes("copy-command"))).toBe(false);
      const unsupported = await runSession(mode, { exitCode: 1, stdout: "", stderr: "invalid option: copy-command" });
      expect(unsupported.some((args) => args[0] === "set-option" && args.includes("copy-command"))).toBe(false);
      for (const disabled of [null, "   "]) {
        const skipped = await runSession(mode, ok("\n"), disabled);
        expect(skipped.some((args) => args.includes("copy-command"))).toBe(false);
      }
    }

    // Losing authority after inspecting copy-command aborts before mutating the server option.
    let sawShowOptions = false;
    const lostAuthorityCalls: string[][] = [];
    const authorityController = new TmuxController(async (args) => {
      lostAuthorityCalls.push([...args]);
      if (args[0] === "show-options" && args.includes("copy-command")) {
        sawShowOptions = true;
        return ok("\n");
      }
      return ok();
    }, null, null, null, noopSleep, null, null, "/usr/bin/pbcopy");
    await expect(authorityController.ensureSession(3, allAgents, () => {
      if (sawShowOptions) throw new Error("authority lost");
    })).rejects.toThrow("authority lost");
    expect(lostAuthorityCalls.some((args) => args[0] === "set-option" && args.includes("copy-command"))).toBe(false);
  });

  it("ignores unavailable scrollbars but fails required scrolling options", async () => {
    const root = mkdtempSync(join(tmpdir(), "coord-scroll-"));
    roots.push(root);
    writeFileSync(join(root, "start-claude.sh"), "#!/bin/sh\n", { mode: 0o700 });
    const agent = { id: "claude", root, launcher: "start-claude.sh", delivery: "both" as const };
    const calls: string[][] = [];
    let failHistory = false;
    const controller = new TmuxController(async (args) => {
      calls.push([...args]);
      if (args[0] === "has-session") return { exitCode: 1, stdout: "", stderr: "missing" };
      if (args.includes("history-limit") && failHistory) return { exitCode: 1, stdout: "", stderr: "cannot set history" };
      for (const command of commandsIn(args)) {
        if (command.includes("pane-scrollbars") && !command.includes("-q")) return { exitCode: 1, stdout: "", stderr: "invalid option" };
      }
      return ok();
    }, null, null, null);
    await controller.startSession(4, [agent]);
    expect(calls.some((args) => args.includes("respawn-pane"))).toBe(true);
    calls.length = 0;
    failHistory = true;
    await expect(controller.startSession(5, [agent])).rejects.toThrow("cannot set history");
    expect(calls).toContainEqual(["kill-session", "-t", "coord-5"]);
    expect(calls.some((args) => args[0] === "new-window")).toBe(false);
  });

  it.each(["node", "codex", "bash", "ready", "wrong pane"])("observes startup before reporting a %s launch", async mode => {
    const root = mkdtempSync(join(tmpdir(), "coord-confirm-"));
    roots.push(root);
    const agent = { ...ownerAgents("codex")[0]!, root };
    writeFileSync(join(root, agent.launcher), "#!/bin/sh\n", { mode: 0o700 });
    const server = fakeOwnerServer("coord-manual-grp", ["control"]);
    let elapsed = 0;
    const controller = new TmuxController(server.runner, null, null, null, async ms => { elapsed += ms; }, "grp");
    await controller.ensureSession("manual", [agent]);
    server.state.intercept = args => {
      if (args[0] === "capture-pane") return ok(mode === "ready" ? boxedCodexPane() : "startup output");
      if (args[0] !== "display-message") return;
      if (mode === "wrong pane") return ok("coord-manual-grp\tother\t0\tcodex\t\t\t\n");
      const failed = (mode === "node" || mode === "codex") && elapsed >= 4500;
      return ok(`coord-manual-grp\tcodex\t${failed ? 1 : 0}\t${mode === "ready" ? "codex" : mode}\t${failed ? 7 : ""}\t\t\n`);
    };
    const pending = vi.fn();
    const failures = await controller.confirmLaunch("manual", pending);
    if (mode === "bash" || mode === "ready") {
      expect(failures).toEqual([]);
      expect(pending).toHaveBeenCalledTimes(mode === "bash" ? 1 : 0);
      expect(elapsed).toBe(mode === "bash" ? 11_000 : 3000);
    } else {
      expect(failures.join("")).toContain(mode === "wrong pane" ? "launch not confirmed" : "exited (status 7). Last output: startup output");
      expect(pending).not.toHaveBeenCalled();
    }
    expect(await controller.confirmLaunch("manual")).toEqual([]);
  });

  it.each([
    ["cursor", "agent-host-2.0."],
    ["grok", "agent-host-2.0."],
    ["grok", "bwrap"]
  ])("confirms an upgraded %s launcher with %s in the foreground", async (id, foreground) => {
    const root = mkdtempSync(join(tmpdir(), "coord-confirm-grok-"));
    roots.push(root);
    const agent = { ...ownerAgents(id)[0]!, root, harnessProcess: "agent" };
    writeFileSync(join(root, agent.launcher), "#!/bin/bash\n# coord-grok-launcher-v1\n", { mode: 0o700 });
    const server = fakeOwnerServer("coord-manual-grp", ["control"]);
    let elapsed = 0;
    const controller = new TmuxController(server.runner, null, null, null, async ms => { elapsed += ms; }, "grp");
    await controller.ensureSession("manual", [agent]);
    server.state.intercept = args => {
      if (args[0] === "display-message") return ok(`coord-manual-grp\t${id}\t0\t${foreground}\t\t\t\n`);
      if (args[0] === "capture-pane") return ok(grokPane(""));
    };
    const pending = vi.fn();
    expect(await controller.confirmLaunch("manual", pending)).toEqual([]);
    expect(pending).not.toHaveBeenCalled();
    expect(elapsed).toBe(3000);
  });

  it("creates and repairs manual sessions without exposing COORD_ISSUE", async () => {
    const root = mkdtempSync(join(tmpdir(), "coord-manual-ensure-"));
    roots.push(root);
    const clone = join(root, "clone");
    mkdirSync(clone);
    writeFileSync(join(clone, "start-claude.sh"), "#!/bin/sh\n", { mode: 0o700 });
    const calls: string[][] = [];
    let sessionPresent = false;
    let windowPresent = false;
    let paneDead = "0";
    const runner: TmuxRunner = async (args) => {
      calls.push([...args]);
      if (args[0] === "has-session") return sessionPresent ? ok() : { exitCode: 1, stdout: "", stderr: "missing" };
      if (args[0] === "new-session") {
        sessionPresent = true;
        return ok();
      }
      if (args[0] === "list-windows") return ok(windowPresent ? "claude\n" : "");
      if (args[0] === "display-message") return ok(`${paneDead}\tclaude\t0\t0\n`);
      if (args[0] === "new-window") windowPresent = true;
      if (args[0] === "respawn-pane") paneDead = "0";
      return ok();
    };
    const controller = new TmuxController(runner, null, null, null, noopSleep, "abc12def00");
    const agent = { id: "claude", root: clone, launcher: "start-claude.sh", delivery: "both" as const };
    await controller.ensureSession("manual", [agent]);
    expect(calls.flatMap(commandsIn)).toContainEqual(["set-option", "-t", "=coord-manual-abc12def00:", "history-limit", "50000"]);
    expect(calls).toContainEqual([
      "set-environment",
      "-r",
      "-t",
      "coord-manual-abc12def00",
      "COORD_ISSUE"
    ]);
    expect(calls).toContainEqual([
      "set-environment",
      "-t",
      "coord-manual-abc12def00",
      "COORD_MANUAL",
      "1"
    ]);
    expect(calls.some((args) => args.includes("COORD_ISSUE") && !args.includes("-r"))).toBe(false);
    expect(calls.some((args) => args.includes("COORD_MANUAL") && args.includes("-r"))).toBe(false);
    expect(calls.filter((args) => args[0] === "new-window")).toHaveLength(1);
    // Manual sessions have no issue runtime: panes are retained but not piped.
    const manualLaunch = commandsIn(calls.find((args) => args.includes("respawn-pane"))!);
    expect(manualLaunch).toContainEqual(["set-option", "-w", "-t", "coord-manual-abc12def00:claude", "remain-on-exit", "on"]);
    expect(manualLaunch.some((command) => command[0] === "pipe-pane")).toBe(false);

    calls.length = 0;
    paneDead = "1";
    await controller.ensureSession("manual", [agent]);
    expect(calls.filter((args) => args[0] === "respawn-pane")).toHaveLength(1);
    expect(calls.some((args) => args[0] === "new-window")).toBe(false);
  });

  it("lists only the configured linked clients for manual teardown", async () => {
    const runner: TmuxRunner = async (args) =>
      args[0] === "list-sessions"
        ? ok(
            "coord-manual-abc12def00\n" +
              "coord-manual-abc12def00-claude\n" +
              "coord-manual-abc12def00-stale\n" +
              "coord-manual-def34abc00\n"
          )
        : ok();
    const controller = new TmuxController(runner, null, null, null, noopSleep, "abc12def00");
    await expect(controller.listIssueSessions("manual", ["claude"])).resolves.toEqual([
      "coord-manual-abc12def00",
      "coord-manual-abc12def00-claude"
    ]);
  });

  it("lists and kills primary plus linked issue sessions", async () => {
    const calls: string[][] = [];
    const runner: TmuxRunner = async (args) => {
      calls.push([...args]);
      if (args[0] === "list-sessions") {
        return ok("coord-3\ncoord-3-claude\ncoord-3-codex\ncoord-9\n");
      }
      return ok();
    };
    const controller = new TmuxController(runner, null, null, null);
    expect(await controller.listIssueSessions(3)).toEqual(["coord-3", "coord-3-claude", "coord-3-codex"]);
    expect(await controller.killIssueSessions(3)).toEqual(["coord-3", "coord-3-claude", "coord-3-codex"]);
    expect(calls.filter((args) => args[0] === "kill-session").map((args) => args[2])).toEqual([
      "coord-3",
      "coord-3-claude",
      "coord-3-codex"
    ]);
  });

  it("waits only for its own control placeholder and refuses a busy or replaced pane", async () => {
    const sleep = vi.fn(noopSleep);
    const launch = vi.fn();
    const startup = "%1:control:0:sh:1:412:/bin/sh -c : coord-control";
    let panes: string[] = [];
    const tmux = new TmuxController(async args => {
      if (args[0] === "display-message") return ok(panes.shift() ?? "%1:control:0:sleep:1:412:");
      launch(args);
      return ok();
    }, null, null, null, sleep);
    const host = (env = {}) => tmux.hostConsole(1, ["coord"], env, "/");
    panes = ["%1:control:0:node:1:412:/bin/zsh:"];
    await expect(host({ TMUX: "/tmp/server,412,0", TMUX_PANE: "%1" })).rejects.toThrow("Run coord 1 from another terminal");
    expect(sleep).not.toHaveBeenCalled();
    panes = [startup, "%1:control:1::1:412:"];
    expect(await host({ TMUX: "/tmp/other,413,0", TMUX_PANE: "%1" })).toBe("%1");
    expect(sleep).toHaveBeenCalledTimes(1);
    panes = [startup, "%2:control:1::1:412:"];
    await expect(host()).rejects.toThrow(/control/);
    await expect(host()).rejects.toThrow(/sleep/);
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it("explains how to preserve an unrecognized shell in a legacy control window", async () => {
    const tmux = new TmuxController(async () => ok("%1:control:0:nu:1:412:"), null, null, null);
    await expect(tmux.hostConsole(1, ["coord"], {}, "/")).rejects.toThrow(
      /coord-1:control \(nu\).*tmux rename-window -t '=coord-1:=control' saved-control and retry\.$/
    );
  });

  it("closes owner Terminal windows by issue title via injected closer", () => {
    const closed: string[] = [];
    const controller = new TmuxController(async () => ok(), null, null, (titles) => {
      closed.push(...titles);
    });
    expect(controller.closeOwnerAgentClients(4, ["claude", "cursor"])).toEqual({
      status: "closed",
      titles: ["coord-4/claude", "coord-4/cursor"]
    });
    expect(closed).toEqual(["coord-4/claude", "coord-4/cursor"]);
  });

  it("closes only this issue's Terminal titles before removing agent links and leaves control alive", async () => {
    const calls: string[] = [];
    const controller = new TmuxController(async args => {
      calls.push(args.join(" "));
      return ok(args[0] === "list-windows" ? "control\n" : "");
    }, null, null, titles => calls.push(...titles), undefined, "grp");
    await controller.stopAgents(4, ["claude"]);
    expect(calls[0]).toBe("coord-4-grp/claude");
    expect(calls.filter(call => call.startsWith("coord-"))).toEqual(["coord-4-grp/claude"]);
    expect(calls).toContain("kill-session -t =coord-4-claude");
    expect(calls).toContain("kill-window -t =coord-4:=claude");
    expect(calls.join(" ")).not.toContain("control");
  });

  it("closeOwnerAgentClients uses the unique group ids when titleGroup is set", () => {
    const closed: string[] = [];
    const controller = new TmuxController(
      async () => ok(),
      null,
      null,
      (titles) => {
        closed.push(...titles);
      },
      async () => undefined,
      "abc12def00"
    );
    expect(controller.closeOwnerAgentClients(4, ["claude", "cursor"])).toEqual({
      status: "closed",
      titles: ["coord-4-abc12def00/claude", "coord-4-abc12def00/cursor"]
    });
    expect(closed).toEqual(["coord-4-abc12def00/claude", "coord-4-abc12def00/cursor"]);
  });

  it("scopes Terminal titles with workspace group id and closes only those exact ids", () => {
    expect(ownerTerminalTitlesToClose(1, ["claude", "antigravity"], "abc12def00")).toEqual([
      "coord-1-abc12def00/claude",
      "coord-1-abc12def00/antigravity"
    ]);
    // Ungrouped / bare names must never be in the close list when a group is set.
    expect(ownerTerminalTitlesToClose(1, ["claude"], "abc12def00")).not.toContain("coord-1/claude");
    expect(ownerTerminalTitlesToClose(1, ["claude"], "abc12def00")).not.toContain("claude");
    const nested = new TmuxController(async () => ok(), "abc12def00", async () => "/dev/ttys001");
    expect(nested.agentAttachLaunches(7, [
      { id: "claude", root: "/c", launcher: "start-claude.sh", delivery: "both", terminalProfile: "Pro" }
    ])[0]?.windowTitle).toBe("coord-7-abc12def00/claude");
    const flatGrouped = new TmuxController(
      async () => ok(),
      null,
      async () => "/dev/ttys001",
      null,
      async () => undefined,
      "flatgroup01"
    );
    expect(flatGrouped.sessionName(1)).toBe("coord-1");
    expect(flatGrouped.agentAttachLaunches(1, [
      { id: "claude", root: "/c", launcher: "start-claude.sh", delivery: "both", terminalProfile: "Pro" }
    ])[0]?.windowTitle).toBe("coord-1-flatgroup01/claude");
    expect(flatGrouped.ownerTerminalTitles(1, ["claude", "cursor"])).toEqual([
      "coord-1-flatgroup01/claude",
      "coord-1-flatgroup01/cursor"
    ]);
  });

  it("builds Terminal open AppleScript that titles the new tab with the unique id", () => {
    const script = ownerTerminalOpenAppleScript({
      agentId: "claude",
      command: "tmux attach-session -t '=coord-1-claude'",
      terminalProfile: "Pro",
      windowTitle: "coord-1-abc12def00/claude"
    });
    expect(script).toContain('set newTab to do script "tmux attach-session -t \'=coord-1-claude\'"');
    expect(script).toContain('set custom title of newTab to "coord-1-abc12def00/claude"');
    expect(script).not.toContain("make new window");
    expect(script).not.toContain("front window");
    expect(script).not.toContain("window of newTab");
  });

  it("builds Terminal close AppleScript that closes matching windows by id", () => {
    const titles = ownerTerminalTitlesToClose(1, ["claude", "cursor"], "abc12def00");
    const script = ownerTerminalCloseAppleScript(titles);
    expect(script).toContain('set wanted to {"coord-1-abc12def00/claude", "coord-1-abc12def00/cursor"}');
    expect(script).toContain("set t to custom title of tb as text");
    expect(script).toContain("if wname contains (titleText as text) then set shouldClose to true");
    expect(script).toContain("set end of windowIds to wid");
    expect(script).toContain("close (first window whose id is wid)");
    expect(script).not.toContain("close tb");
    expect(script).not.toContain('"claude"');
    expect(script).not.toContain("coord-1/claude");
    expect(script).not.toContain("front window");
  });

  it("treats pull-only agents as nudge-disabled", async () => {
    let called = false;
    const controller = new TmuxController(async () => {
      called = true;
      return ok();
    });
    expect(
      await controller.nudge(1, { id: "codex", root: "/clone", launcher: "start-codex.sh", delivery: "pull" }, "/a")
    ).toMatchObject({ status: "disabled", reason: "delivery-disabled" });
    expect(called).toBe(false);
  });

  it("accepts vendor version strings and Antigravity node as ready harnesses", () => {
    expect(harnessLooksReady("2.1.228", "claude")).toBe(true);
    expect(harnessLooksReady("claude", "claude")).toBe(true);
    expect(harnessLooksReady("node", "claude")).toBe(false);
    // tmux truncates the versioned Grok host name.
    for (const name of ["agent-host-2.0.", "agent-host-2.0.25"]) expect(harnessLooksReady(name, "agent-host")).toBe(true);
    for (const name of ["agent-host", "agent-host-3.0.1", "node", "agent", "bash"]) expect(harnessLooksReady(name, "agent-host")).toBe(false);
    for (const name of ["grok", "bwrap"]) {
      expect(harnessLooksReady(name, "agent-host")).toBe(false);
      expect(harnessLooksReady(name, "agent-host", "codex")).toBe(false);
    }
    expect(harnessLooksReady("node", "agy")).toBe(true);
    expect(harnessLooksReady("antigravity", "agy")).toBe(true);
    expect(harnessLooksReady("agy", "agy")).toBe(true);
    expect(harnessLooksReady("muse-bin-1.4.10", "muse")).toBe(true);
    expect(harnessLooksReady("muse-bin-1.4.7-R6101.1", "muse")).toBe(true);
    expect(harnessLooksReady("node", "muse")).toBe(false);
    expect(harnessLooksReady("bash", "muse")).toBe(false);
  });

  it("reads measured Muse panes: a running turn keeps its composer but is not ready", () => {
    expect(harnessPromptReadiness(musePane(""), "muse")).toEqual({ ready: true, reason: "vendor-prompt" });
    expect(harnessPromptReady(musePane("❯ earlier prompt\n◆ Ran command · Sleep · ✓ · 20s · ctrl+o\n◆ done\n"), "muse")).toBe(true);
    for (const chrome of ["◈ Thinking (0s · esc to interrupt)\n",
      "◇ Running command · Sleep for twenty seconds — running (7s · esc to interrupt)\n└ (ctrl+alt(option)+b to send to background)\n"]) {
      expect(harnessPromptReadiness(musePane(`❯ earlier prompt\n${chrome}`), "muse")).toEqual({ ready: false, reason: "muse-turn-chrome" });
    }
    expect(harnessPromptReadiness("  Muse Code 1.4.10\nLoading…\n", "muse")).toEqual({ ready: false, reason: "muse-no-prompt" });
    // Anything below the status footer, such as a menu, is an unknown tail.
    expect(harnessPromptReadiness(`${musePane("")}/help   Show help\n/model  Switch model\n`, "muse"))
      .toEqual({ ready: false, reason: "muse-no-prompt" });
    // A hidden or custom status footer passes, while a confirmation dialog still fails closed.
    const tail = "── Voice input (alt(option)+v to start) ──\n❯\n──────────────────────────────\n";
    expect(harnessPromptReadiness(`  Muse Code 1.4.10\n${tail}`, "muse")).toEqual({ ready: true, reason: "vendor-prompt" });
    expect(harnessPromptReadiness(`  Muse Code 1.4.10\n${tail}  custom status\n`, "muse")).toEqual({ ready: true, reason: "vendor-prompt" });
    expect(harnessPromptReadiness(`  Muse Code 1.4.10\n${tail}Press Enter to confirm deletion\n`, "muse"))
      .toEqual({ ready: false, reason: "muse-no-prompt" });
  });

  it("reads Muse's shortened and clipped busy lines in a measured 30-column pane", () => {
    const narrow = (above: string): string => `❯ Run exactly: sleep 12 ; then\n  reply ok.\n${above}── Voice input (alt(option)+…\n` +
      "❯\n──────────────────────────────\n  muse-wonder-1.0 · high · na…\n";
    expect(harnessPromptReadiness(narrow("◆ done\n"), "muse")).toEqual({ ready: true, reason: "vendor-prompt" });
    for (const busy of ["◇ Thinking (0s · esc to interr\n", "runn… (24s · esc to interrupt)\n└ (ctrl+b to send to backgrou…\n",
      "◇ Thinking (1m 04s · esc to interrupt)\n"]) {
      expect(harnessPromptReadiness(narrow(busy), "muse")).toEqual({ ready: false, reason: "muse-turn-chrome" });
    }
  });

  it("does not read prose about in-flight chrome as in-flight chrome", () => {
    // A1: the coordinator's own agents write these words while planning.
    expect(harnessPromptReady("Gemini\nI am thinking about the alternatives and their stats\n> \n", "antigravity")).toBe(true);
    expect(harnessPromptReady("Gemini\nstatus/thinking/stats\n> \n? for shortcuts", "antigravity")).toBe(true);
    // Markdown quoting is prose, and an ellipsis alone does not make it chrome.
    expect(harnessPromptReady("Gemini\n- `Thinking…` is the chrome we match\n> \n? for shortcuts", "antigravity")).toBe(true);
    expect(harnessPromptReady("Gemini\n> Thinking... appears while a turn runs\n> \n? for shortcuts", "antigravity")).toBe(true);
    expect(harnessPromptReady("Gemini\n* Working... is vendor chrome\n> \n? for shortcuts", "antigravity")).toBe(true);
    expect(harnessPromptReady("Gemini\nplans mention `Running...` a lot\n> \n? for shortcuts", "antigravity")).toBe(true);
    // A middle dot starts an ordinary markdown bullet, not a spinner frame.
    expect(harnessPromptReady("Gemini\n· Thinking… in a bulleted note\n> \n? for shortcuts", "antigravity")).toBe(true);
    expect(harnessPromptReady("Gemini\n• Working... in a bulleted note\n> \n? for shortcuts", "antigravity")).toBe(true);
    // Real chrome still blocks, anchored or with the interrupt hint.
    expect(harnessPromptReady("Thinking…\nesc to cancel", "antigravity")).toBe(false);
    expect(harnessPromptReady("Thinking...", "antigravity")).toBe(false);
    expect(harnessPromptReady("⠋ Generating...", "antigravity")).toBe(false);
    expect(harnessPromptReady("  Working... (12s)", "antigravity")).toBe(false);
    // Elapsed-timer forms are live chrome too: reading them as ready would type
    // into a running turn, which costs more than deferring one tick.
    expect(harnessPromptReady("Thinking for 12s", "antigravity")).toBe(false);
    expect(harnessPromptReady("⠹ Working for 3s · esc to interrupt", "antigravity")).toBe(false);
    expect(harnessPromptReady("Working (12s)", "antigravity")).toBe(false);
    expect(harnessPromptReady("Generating (3s)", "antigravity")).toBe(false);
    // ...but a sentence that merely opens with the word is still prose.
    expect(harnessPromptReady("Gemini\nThinking about the timer forms for this issue\n> \n", "antigravity")).toBe(true);
    // A finished Muse reply that mentions the interrupt hint is prose; only the live timer is chrome.
    expect(harnessPromptReady(musePane("◆ Completed the review; use esc to interrupt a running turn\n"), "muse")).toBe(true);
    expect(harnessPromptReady(musePane("◆ Muse paints `esc to interrupt` while a turn runs\n"), "muse")).toBe(true);
    expect(harnessPromptReady(musePane("◇ Thinking (0s\n"), "muse")).toBe(false);
  });

  it("names the predicate that refused a prompt", () => {
    expect(harnessPromptReadiness(`Workspace Trust Required\nDo you trust the contents of this directory?\n` +
      `a Trust this workspace\nq Quit\n${COORD_IDLE_SENTINEL}`, "cursor"))
      .toEqual({ ready: false, reason: "trust-dialog" });
    // Some CLIs render a rounded box, a warning icon, and keyed options.
    expect(harnessPromptReadiness(`  │  ⚠ Workspace Trust Required  │\n` +
      `  │  Do you trust the contents of this directory?  │\n  │  ▶ [a] Trust this workspace  │\n` +
      `  │    [q] Quit  │\n${COORD_IDLE_SENTINEL}`, "cursor"))
      .toEqual({ ready: false, reason: "trust-dialog" });
    expect(harnessPromptReadiness("Do you trust this folder?", "claude")).toEqual({
      ready: false,
      reason: "trust-dialog"
    });
    // An idle agent that quoted the dialog in prose is not on the dialog.
    expect(harnessPromptReadiness("The tmux check now matches workspace trust required screens.\n" +
      `> \n${COORD_IDLE_SENTINEL}`, "claude").reason).not.toBe("trust-dialog");
    expect(
      harnessPromptReadiness(
        "⚠ Verifying your account...\n> Accept-edits mode: file edits auto-approved · Gemini",
        "antigravity"
      )
    ).toEqual({ ready: false, reason: "antigravity-verify-overlay" });
    expect(harnessPromptReadiness("Antigravity CLI\nnvm use…", "antigravity")).toEqual({
      ready: false,
      reason: "antigravity-no-prompt"
    });
    expect(harnessPromptReadiness("some output", "claude")).toEqual({
      ready: false,
      reason: "claude-no-prompt"
    });
    expect(harnessPromptReadiness("❯ \nauto mode on", "claude")).toEqual({
      ready: true,
      reason: "vendor-prompt"
    });
  });

  it("no longer treats the retired idle line as evidence of a prompt", () => {
    const action = "11111111-2222-3333-4444-555555555555";
    expect(harnessPromptReadiness(`working on ${action}\n${COORD_IDLE_SENTINEL}`, "claude")).toEqual({
      ready: false,
      reason: "claude-no-prompt"
    });
    expect(harnessPromptReadiness(`Antigravity CLI\n${COORD_IDLE_SENTINEL}`, "antigravity")).toEqual({
      ready: false,
      reason: "antigravity-no-prompt"
    });
  });

  it("digests only the pane above the composer, so drafts and footers are not activity", () => {
    const pane = (spinner: string, draft: string, footer: string) =>
      `⏺ Reviewing the plan\n${spinner}\n────\n❯ ${draft}\n────\n  ${footer}`;
    const base = paneActivityDigest(pane("✻ Thinking… (45s)", "", "? for shortcuts"));
    expect(paneActivityDigest(pane("✻ Thinking… (45s)", "owner draft", "12:01 · context 40%"))).toBe(base);
    expect(paneActivityDigest(`${esc}[2m${pane("✻ Thinking… (45s)", "", "? for shortcuts")}${esc}[0m`)).toBe(base);
    expect(paneActivityDigest(pane("✻ Thinking… (46s)", "", "? for shortcuts"))).not.toBe(base);
    expect(paneActivityDigest("no composer\nline")).not.toBe(paneActivityDigest("no composer\nline 2"));
    const grok = (above: string, draft: string, age: string) => paneActivityDigest(besideSidebar(grokPane(draft, above), age));
    expect(grok("◈ Explored 2 files", "owner draft", "4m")).toBe(grok("◈ Explored 2 files", "", "3m"));
    expect(grok("◈ Explored 3 files", "", "3m")).not.toBe(grok("◈ Explored 2 files", "", "3m"));
  });

  it("finds this action's unsent prompt in the Codex composer or the pane tail", () => {
    const action = "11111111-2222-3333-4444-555555555555";
    const prompt = `Read and execute coordinator action ${action} digest ${"a".repeat(64)} at /a`;
    expect(pendingPromptInComposer(codexPane("• done", prompt), "codex", action)).toBe(true);
    expect(pendingPromptInComposer(codexPane("• done", "owner draft"), "codex", action)).toBe(false);
    // An action mentioned only above the composer was already submitted.
    expect(pendingPromptInComposer(codexPane(`› ${prompt}\n• Working on it`, ""), "codex", action)).toBe(false);
    // A narrow pane wraps the prompt across lines, splitting the UUID.
    expect(pendingPromptInComposer(`Gemini\n> Read and execute coordinator action 11111111-2222-\n  3333-4444-555555555555 at /a\n? for shortcuts`,
      "antigravity", action)).toBe(true);
    expect(pendingPromptInComposer(`${prompt}\n1\n2\n3\n4\n5\n6`, "antigravity", action)).toBe(false);
    // An already-submitted prompt above an empty composer is history, not a pending prompt.
    expect(pendingPromptInComposer(`❯ ${prompt}\n⎿ API Error: overloaded\n❯ \n  ? for shortcuts`, "claude", action)).toBe(false);
  });

  // Modelled on the live Codex capture in issue 181: dim placeholder composer, two footer lines.
  const codexComposer = (draft: string) =>
    `${esc}[1m›${esc}[0m${esc}[48;2;30;158;159m ${draft === "" ? `${esc}[2mAsk Codex to do anything${esc}[0m` : draft}`;
  const codexFooter =
    "  Context 71% left · weekly 96% left · 258K window · 84.6K used · Vim: Insert\n" +
    "  ← for agents · ? for shortcuts                       ⚠ 1 warning · f2 to view";
  const turnSummary = "  Worked for 5m 21s • 5:42 AM";
  const codexPane = (body: string, draft = "", vim = "Insert") =>
    markMarkerRow(`• Explored\n  └ Read action.md\n\n${body}\n\n${codexComposer(draft)}\n\n${codexFooter.replace("Vim: Insert", `Vim: ${vim}`)}`, /›/, { shape: vim === "Normal" ? "block" : "bar" });

  // Codex 0.174.0 capture from issue 283. Only the editable text varies.

  it("sends once for an empty boxed Codex composer and submits a wrapped pending prompt with Enter alone", async () => {
    const action = "11111111-2222-3333-4444-555555555555";
    const prompt = renderNudgeText("/a", action);
    const wrapped = boxedCodexPane(prompt.replace("2222-3333", "2222-\n  3333"));
    expect(pendingPromptInComposer(wrapped, "codex", action)).toBe(true);
    expect(pendingPromptInComposer(`› ${prompt}\n${boxedCodexPane()} · ${action}`, "codex", action)).toBe(false);
    expect(pendingPromptInComposer(boxedCodexPane(), "codex", "────")).toBe(false);
    for (const [pane, keys] of [
      [boxedCodexPane(), [prompt, "Enter"]],
      [markMarkerRow(stripCursor(boxedCodexPane()).replaceAll("─", "═").replaceAll("\n", "\n  \n"), /›/, { shape: "bar" }), [prompt, "Enter"]],
      [markMarkerRow(stripCursor(boxedCodexPane()).replace(/^/gm, "  "), /›/, { shape: "bar" }), [prompt, "Enter"]],
      [boxedCodexPane(undefined, "block"), ["i", ` ${prompt}`, "Enter"]],
      [wrapped, ["Enter"]]
    ] as const) {
      const calls: Array<{ args: readonly string[] }> = [];
      const controller = new TmuxController(runnerWithPrompt(calls, "0\tcodex\t0\t0", pane), null, null, null, noopSleep);
      expect(await controller.nudge(1, { id: "codex", root: "/clone", launcher: "codex", delivery: "both" }, "/a", undefined, action))
        .toMatchObject({ status: "sent" });
      expect(calls.flatMap(({ args }) => commandsIn(args)).filter((args) => args[0] === "send-keys").map((args) => args.at(-1))).toEqual(keys);
    }
  });

  it.each([
    [boxedCodexPane("Ask Codex to do anything"), "1 composer line, line 1 [text redacted]", ["Space"]],
    [boxedCodexPane("first draft row\n  wrapped row"), "2 composer lines, line 1 [text redacted]", ["Space"]],
    [boxedCodexPane("\n  private continuation"), "2 composer lines, line 2 [text redacted]"],
    [boxedCodexPane("\n  ────────────"), "2 composer lines, line 2 ────────…"],
    [codexPane("─".repeat(80), "\n  ───"), "2 composer lines, line 2 ───"],
    // A typed divider can match the transcript divider's width, or both its width and indentation.
    [codexPane("────────────", "\n  ────────────"), "2 composer lines, line 2 ────────…"],
    [codexPane("  ────────────", "\n  ────────────"), "2 composer lines, line 2 ────────…"],
    [boxedCodexPane() + "\nPress Enter to confirm", "unrecognized Codex prompt box layout"]
  ] as [string, string, string[]?][])("protects drafts and unknown layouts (case %#)", async (pane, detail, keys = []) => {
    const calls: Array<{ args: readonly string[] }> = [];
    const controller = new TmuxController(runnerWithPrompt(calls, "0\tcodex\t0\t0", pane), null, null, null, noopSleep);
    expect(await controller.nudge(1, { id: "codex", root: "/clone", launcher: "codex", delivery: "both" }, "/a"))
      .toEqual({ status: "busy", stage: "prompt", reason: "codex-composer-not-ready", detail });
    expect(calls.filter(({ args }) => args.includes("send-keys")).map(({ args }) => args.at(-1))).toEqual(keys);
  });

  it("vetoes a live Codex turn but not prose about one, and ignores the retired idle line", () => {
    expect(harnessPromptReadiness(codexPane("• Working (2m 27s • esc to interrupt)\n  └ Tip: run ! commands"), "codex"))
      .toEqual({ ready: false, reason: "codex-turn-chrome" });
    expect(harnessPromptReadiness(codexPane("• I saw `Working (2s • esc to interrupt)` earlier."), "codex"))
      .toEqual({ ready: true, reason: "vendor-prompt" });
    expect(harnessPromptReadiness(codexPane(`• ${COORD_IDLE_SENTINEL}\n\n${turnSummary}`), "codex"))
      .toEqual({ ready: true, reason: "vendor-prompt" });
    expect(harnessPromptReadiness(codexPane(`• ${COORD_IDLE_SENTINEL}\n\n  Worked for 3s\n• Working (1s • esc to interrupt)`), "codex"))
      .toEqual({ ready: false, reason: "codex-turn-chrome" });
  });

  it("sends a Codex nudge only while keystroke safety holds before its batch", async () => {
    const agent = { id: "codex", root: "/clone", launcher: "start-codex.sh", delivery: "both" as const, harnessProcess: "codex" };
    const action = "11111111-2222-3333-4444-555555555555";
    // A minimal Codex: typed text lands in the composer; `onCapture` lets a test change the pane between keys.
    const attempt = async (options: {
      body?: string; draft?: string; vim?: string; gate?: string; resend?: boolean;
      onCapture?: (index: number, pane: { body: string; draft: string }) => void;
    } = {}) => {
      const pane = { body: options.body ?? "• done", draft: options.draft ?? "" };
      const keys: string[] = [];
      let captures = 0;
      const controller = new TmuxController(async (args) => {
        if (args[0] === "display-message") return ok(options.gate ?? "0\tcodex\t0\t0\n");
        if (args[0] === "capture-pane") {
          options.onCapture?.(captures++, pane);
          return ok(codexPane(pane.body, pane.draft, options.vim));
        }
        if (args.includes("send-keys")) {
          for (const command of commandsIn(args)) {
            if (command[0] === "send-keys") keys.push(command.at(-1)!);
          }
        }
        return ok();
      }, null, null, null, noopSleep);
      const outcome = await controller.nudge(1, agent, "/a", undefined, action, "a".repeat(64), undefined, { resend: options.resend });
      return { outcome, keys };
    };
    const prompt = `Read and execute coordinator action ${action} digest ${"a".repeat(64)} at /a`;
    expect(await attempt({ draft: "Owner draft" })).toMatchObject({ outcome: { status: "busy", reason: "codex-composer-not-ready" }, keys: ["Space"] });
    expect(await attempt({ body: "Trust this folder?" })).toMatchObject({ outcome: { status: "busy", reason: "trust-dialog" }, keys: [] });
    for (const [gate, reason] of [["0\tbash\t0\t0\n", "foreground-mismatch"], ["0\tcodex\t1\t0\n", "owner-typing"], ["0\tcodex\t0\t1\n", "input-off"]]) {
      expect(await attempt({ gate })).toMatchObject({ outcome: { status: "busy", reason }, keys: [] });
    }
    // Codex queues a prompt typed mid-turn: its Enter-only submit is sent despite live turn chrome.
    expect(await attempt({ onCapture: (index, pane) => { if (index === 1) pane.body = "• Working (1s • esc to interrupt)"; } }))
      .toMatchObject({ outcome: { status: "sent" }, keys: [prompt, "Enter"] });
    // The owner starts a draft before the first key: nothing is typed.
    expect(await attempt({ onCapture: (index, pane) => { if (index === 1) pane.draft = "owner draft"; } }))
      .toMatchObject({ outcome: { status: "busy", reason: "codex-composer-not-ready", stage: "prompt", detail: "1 composer line, line 1 [text redacted]" }, keys: [] });
    expect(await attempt()).toMatchObject({ outcome: { status: "sent" }, keys: [prompt, "Enter"] });
    expect((await attempt()).outcome).not.toHaveProperty("detail");
    // A vim prelude key that lands in the composer anyway stays apart from the prompt.
    expect(await attempt({ vim: "Normal" })).toMatchObject({ outcome: { status: "sent" }, keys: ["i", ` ${prompt}`, "Enter"] });
    // A resend names the shortcut; a prompt still in the composer is submitted, never typed twice.
    expect((await attempt({ resend: true })).keys[0]).toBe(`If you already wrote complete for this action, only write its ready file. ${prompt}`);
    expect(await attempt({ draft: prompt, vim: "Normal", resend: true }))
      .toMatchObject({ outcome: { status: "sent", detail: "pending-prompt-submitted" }, keys: ["Enter"] });
  });

  it.each(["Insert", "Normal"])("sends Codex text and Enter once in %s mode without waiting for paint", async (vim) => {
    const calls: string[][] = [];
    const sleeps: number[] = [];
    const controller = new TmuxController(async (args) => {
      calls.push([...args]);
      if (args[0] === "display-message") return ok("0\tcodex\t0\t0");
      if (args[0] === "capture-pane") return ok(codexPane("done", "", vim));
      return ok();
    }, null, null, null, async (ms) => { sleeps.push(ms); });
    expect(await controller.nudge(1, { id: "codex", root: "/clone", launcher: "codex", delivery: "both" }, "/a"))
      .toMatchObject({ status: "sent" });
    const sends = calls.filter((args) => args[0] === "send-keys");
    expect(sends).toHaveLength(1);
    expect(commandsIn(sends[0]!).map((args) => args.includes("-l") ? "-l" : args.at(-1)))
      .toEqual(vim === "Normal" ? ["i", "sleep 0.15", "-l", "sleep 0.3", "Enter"] : ["-l", "sleep 0.3", "Enter"]);
    expect(calls.at(-1)).toBe(sends[0]);
    expect(sleeps).toEqual([]);
  });

  it.each(["claude"])("types a %s resend when its earlier prompt is only history above an empty composer", async (id) => {
    const action = "11111111-2222-3333-4444-555555555555";
    const sent: string[] = [];
    const controller = new TmuxController(async (args) => {
      if (args[0] === "display-message") return ok(`0\t${id}\t0\t0`);
      if (args[0] === "capture-pane") return ok(`❯ Read and execute coordinator action ${action} at /a\nRequest failed\n${promptFor(id)}❯ \n`);
      if (args.includes("send-keys")) sent.push(...commandsIn(args).filter((command) => command.includes("-l")).map((command) => command.at(-1)!));
      return ok();
    }, null, null, null, noopSleep);
    expect(await controller.nudge(1, { id, root: "/clone", launcher: id, delivery: "both", nudgePrelude: [] },
      "/a", undefined, action, undefined, undefined, { resend: true })).toMatchObject({ status: "sent" });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(`coordinator action ${action}`);
  });

  describe.each(["grok", "cursor"])("Grok delivery under the saved id %s", (id) => {
    const action = "11111111-2222-3333-4444-555555555555";
    const digest = "f".repeat(64);
    const path = "/Volumes/a long volume/coord-runtime/issue-301/agents/grok/action.md";
    const message = (resend = false) => renderNudgeText(path, action, digest, resend);
    // An upgraded config still names the old Cursor process and vim keys.
    const agent = { id, root: "/clone", launcher: `start-${id}.sh`, delivery: "both" as const, harnessProcess: "agent",
      nudgePrelude: ["a"], nudgeSubmit: ["Escape", "Enter"] };
    /** A pane that shows what was typed; `screen` may replace any later capture. */
    const grokDelivery = (options: { draft?: string; onSpace?: () => string; screen?: (state: { typed: boolean; focused: boolean }) => string | undefined;
      foreground?: string; resend?: boolean; remind?: string; authority?: (keys: string[]) => void } = {}) => {
      let draft = options.draft ?? "";
      let typed = false;
      let reserved = 0;
      const keys: string[] = [];
      const controller = new TmuxController(async (args) => {
        if (args[0] === "display-message") return ok(`0\t${options.foreground ?? "agent-host-2.0."}\t0\t0`);
        if (args[0] === "capture-pane") return ok(options.screen?.({ typed, focused: keys.includes("Space") }) ?? grokPane(draft));
        for (const command of commandsIn(args)) {
          if (command[0] !== "send-keys") continue;
          keys.push(command.at(-1)!);
          if (command.includes("-l")) { draft += command.at(-1)!; typed = true; }
          else if (command.at(-1) === "Enter") draft = "";
          else if (command.at(-1) === "Space") draft = options.onSpace?.() ?? (draft ? draft + " " : "");
        }
        return ok();
      }, null, null, null, noopSleep);
      const authority = () => options.authority?.(keys);
      const poll = async (id = action) => {
        const outcome = options.remind === undefined
          ? await controller.nudge(1, agent, path, authority, id, digest, () => { reserved++; }, { resend: options.resend ?? false })
          : await controller.remind(1, agent, options.remind, authority, () => { reserved++; });
        return { outcome, keys, reserved };
      };
      return { poll, show: (input: string) => { draft = input; } };
    };
    const deliver = (options?: Parameters<typeof grokDelivery>[0]) => grokDelivery(options).poll();

    it("tests the same suggestion again after delivery, whether Grok keeps the Space or swallows it", async () => {
      const suggestion = "Explain the latest changes";
      let retained = " ";
      const pane = grokDelivery({ draft: suggestion, onSpace: () => retained });
      const sent = ["Space", message(), "Enter"];
      expect(await pane.poll()).toMatchObject({ outcome: { status: "sent" }, keys: sent, reserved: 1 });
      retained = "";
      pane.show(suggestion);
      expect(await pane.poll()).toMatchObject({ outcome: { status: "sent" }, keys: [...sent, ...sent], reserved: 2 });
    });

    it("tests a framed draft once and never credits its Space to a later delivery", async () => {
      const pane = grokDelivery({ draft: "my draft" });
      const blocked = { outcome: { reason: "grok-composer-not-ready", stage: "prompt" }, keys: ["Space"], reserved: 0 };
      expect(await pane.poll()).toMatchObject(blocked);
      expect(await pane.poll()).toMatchObject(blocked);
      pane.show(" ");
      const next = "99999999-2222-3333-4444-555555555555";
      expect(await pane.poll(next)).toMatchObject({ outcome: { reason: "grok-composer-not-ready", stage: "mid-send" },
        keys: ["Space", renderNudgeText(path, next, digest)], reserved: 1 });
    });

    it("types into an empty or suggested composer, checks the wrapped text, then presses Enter once", async () => {
      expect(await deliver()).toEqual({ outcome: { status: "sent", reason: "sent", stage: "complete" }, keys: [message(), "Enter"], reserved: 1 });
      expect(await deliver({ screen: ({ typed }) => typed ? undefined : grokScreen([GROK_SUGGESTION]) }))
        .toMatchObject({ outcome: { status: "sent" }, keys: [message(), "Enter"] });
    });

    it.each(["grok", "bwrap"])("delivers once with %s in the foreground", async foreground => {
      expect(await deliver({ foreground })).toEqual({
        outcome: { status: "sent", reason: "sent", stage: "complete" }, keys: [message(), "Enter"], reserved: 1
      });
    });

    it("requires a Grok prompt even when Bubblewrap is in the foreground", async () => {
      expect(await deliver({ foreground: "bwrap", screen: () => "user@host:~$ " })).toMatchObject({
        outcome: { status: "busy", reason: "grok-no-prompt" }, keys: [], reserved: 0
      });
    });

    it("delivers beside the sidebar that Grok opens on wide terminals", async () => {
      for (const idle of ["", GROK_SUGGESTION]) {
        expect(await deliver({ screen: ({ typed }) => besideSidebar(typed ? grokPane(message()) : grokScreen([idle])) }))
          .toMatchObject({ outcome: { status: "sent" }, keys: [message(), "Enter"] });
      }
      expect(await deliver({ screen: () => besideSidebar(grokPane(message())) }))
        .toMatchObject({ outcome: { status: "sent", detail: "pending-prompt-submitted" }, keys: ["Enter"] });
    });

    it("presses Space to focus an empty composer, and types only once it is focused", async () => {
      const waiting = besideSidebar(unfocused(grokScreen([GROK_HINT])));
      expect(await deliver({ screen: ({ focused }) => focused ? undefined : waiting }))
        .toMatchObject({ outcome: { status: "sent" }, keys: ["Space", message(), "Enter"], reserved: 1 });
      expect(await deliver({ screen: () => waiting }))
        .toMatchObject({ outcome: { status: "busy", reason: "grok-composer-not-ready", stage: "prompt" }, keys: ["Space"], reserved: 0 });
    });

    it("submits the same message already waiting in the composer without typing it again", async () => {
      for (const resend of [false, true]) {
        expect(await deliver({ draft: message(), resend })).toMatchObject({
          outcome: { status: "sent", detail: "pending-prompt-submitted" }, keys: ["Enter"] });
      }
    });

    it("submits a waiting owner reminder with Enter alone, but only when every space matches", async () => {
      const remind = `Continue with ${path} and then ${"check each file ".repeat(6)}please`;
      expect(await deliver({ draft: remind, remind })).toMatchObject({ outcome: { status: "sent" }, keys: ["Enter"], reserved: 1 });
      const edited = (text: string) => text.replace("/a long volume/", "/along volume/");
      expect((await deliver({ draft: edited(remind), remind })).keys).toEqual([remind, "Enter"]);
      expect(await deliver({ draft: edited(message()) })).toMatchObject({ outcome: { status: "busy", reason: "grok-composer-not-ready" }, keys: ["Space"], reserved: 0 });
    });

    it("treats a blank row as an edit, except Grok's cursor row after a completely full line", async () => {
      const line = "\u001b[38;2;80;80;88m│\u001b[39m";
      const screen = (rows: readonly string[]) => markMarkerRow(stripCursor(grokScreen(["ROWS"])).replace(/^.*ROWS.*$/m,
        rows.map((row, index) => `  ${line} ${index === 0 ? "❯ " : "  "}${row.padEnd(91)}${line}`).join("\n")), /❯/, { visible: true, shape: "default" });
      const wrapped = (text: string) => text.match(/.{1,90}/g)!;
      const rows = wrapped(message()), blankInside = screen([...rows.slice(0, -1), "", rows.at(-1)!]);
      const remind = "x".repeat(180);
      for (const [shown, text] of [[blankInside, undefined], [screen([...rows, ""]), undefined],
        [screen([...wrapped(remind.slice(0, 90)), "", remind.slice(90)]), remind]] as const) {
        expect((await deliver({ screen: () => shown, ...(text === undefined ? {} : { remind: text }) })).keys).toEqual(text === undefined ? ["Space"] : [text, "Enter"]);
      }
      expect((await deliver({ screen: ({ typed }) => typed ? blankInside : undefined })).keys).toEqual([message()]);
      // Measured on 2.0.25: 90 characters fill this box and the cursor moves to a new row.
      expect(await deliver({ screen: () => screen(rows) })).toMatchObject({ keys: ["Enter"] });
      expect(await deliver({ screen: () => screen([...wrapped(remind), ""]), remind })).toMatchObject({ outcome: { status: "sent" }, keys: ["Enter"] });
    });

    it("ignores an earlier mention of a trust prompt above an idle composer", async () => {
      expect(await deliver({ screen: ({ typed }) => grokPane(typed ? message() : "", "Do you trust this folder? I trust this folder.\n") }))
        .toMatchObject({ outcome: { status: "sent" }, keys: [message(), "Enter"] });
    });

    it.each([
      ["an unclosed box cut off before its bottom border", grokPane("").slice(0, grokPane("").lastIndexOf("╰")), "grok-no-prompt"],
      ["an owner draft", grokPane("owner draft"), "grok-composer-not-ready", ["Space"]],
      ["another action", grokPane(renderNudgeText(path, "99999999-2222-3333-4444-555555555555", digest)), "grok-composer-not-ready", ["Space"]],
      ["this action with owner text added", grokPane(`${message()} and more`), "grok-composer-not-ready", ["Space"]],
      ["a running turn", grokPane("", "   ⠦ d… 2.8s      3.0s [↓][stop]\n"), "grok-turn-chrome"],
      ["a sign-in screen", "Welcome to Grok\n❯ Sign in with your browser\n  Use an API key\n[unified]", "grok-no-prompt"],
      ["a permission prompt below the transcript", `${grokPane("")}Run this command?\n❯ 1. Yes\n  2. No\n`, "grok-no-prompt"],
      ["a running turn beside the sidebar", besideSidebar(grokPane("", "   ⠦ d… 2.8s      3.0s [↓][stop]\n")), "grok-turn-chrome"],
      ["an owner draft beside the sidebar", besideSidebar(grokPane("owner draft")), "grok-composer-not-ready", ["Space"]],
      ["a running turn while the transcript has the keyboard", unfocused(grokScreen([GROK_HINT], "   ⠦ d… 2.8s      3.0s [stop]\n")), "grok-turn-chrome"],
      ["an owner draft while the transcript has the keyboard", unfocused(grokPane("owner draft")), "grok-composer-not-ready"],
      ["a permission prompt beside the sidebar", besideSidebar(`${grokPane("")}Run this command?\n❯ 1. Yes\n  2. No\n`), "grok-no-prompt"],
      ["a permission prompt across the sidebar", `${besideSidebar(grokPane(""))}Run this command?\n❯ 1. Yes\n  2. No\n`, "grok-no-prompt"],
      ["a trust prompt", "Do you trust the contents of this directory?\n❯ Yes\n  No\n", "trust-dialog"],
      ["a blank screen", "", "pane-capture-unavailable"]
    ] as [string, string, string, string[]?][])("withholds the message at %s unless the owner forces it", async (_name, screen, reason, keys = []) => {
      expect(await deliver({ screen: () => screen })).toEqual({ outcome: expect.objectContaining({ status: "busy", reason }), keys, reserved: 0 });
      expect(await deliver({ screen: () => screen, remind: "owner text" })).toMatchObject({ outcome: { status: "sent" }, keys: ["owner text", "Enter"], reserved: 1 });
    });

    it("withholds Enter when a prompt, a draft or a changed task appears after the text", async () => {
      const permission = "Run this command?\n❯ 1. Yes\n  2. No\n";
      const unclosed = grokPane(message()).slice(0, grokPane(message()).lastIndexOf("╰"));
      for (const [screen, reason] of [[permission, "grok-no-prompt"], [unclosed, "grok-no-prompt"], [grokPane(`${message()}x`), "grok-composer-not-ready"],
        [unfocused(grokPane(message())), "grok-composer-not-ready"]] as const) {
        expect(await deliver({ screen: ({ typed }) => typed ? screen : undefined }))
          .toMatchObject({ outcome: { status: "busy", reason, stage: "mid-send" }, keys: [message()], reserved: 1 });
      }
      const typedKeys: string[][] = [];
      await deliver({ authority: (keys) => { typedKeys.push([...keys]); if (keys.length > 0) throw new Error("task changed"); } }).catch(() => undefined);
      expect(typedKeys.at(-1)).toEqual([message()]);
    });

    it("sends owner text exactly, and nothing when another program owns the pane", async () => {
      expect(await deliver({ remind: "owner text" })).toMatchObject({ outcome: { status: "sent" }, keys: ["owner text", "Enter"] });
      const waiting = unfocused(grokScreen([GROK_HINT]));
      expect((await deliver({ remind: "owner text", screen: ({ focused }) => focused ? undefined : waiting })).keys).toEqual(["Space", "owner text", "Enter"]);
      for (const foreground of ["bash", "node", "agent", "bwrap-helper", "grok-old"]) {
        expect(await deliver({ foreground })).toMatchObject({ outcome: { reason: "foreground-mismatch" }, keys: [], reserved: 0 });
      }
    });
  });

  it.each(["claude"])("submits a %s prompt still sitting in the pane tail without typing it again", async (id) => {
    const action = "11111111-2222-3333-4444-555555555555";
    const calls: string[][] = [];
    const controller = new TmuxController(async (args) => {
      calls.push([...args]);
      if (args[0] === "display-message") return ok(`0\t${id}\t0\t0`);
      if (args[0] === "capture-pane") return ok(`${promptFor(id)}❯ Read and execute coordinator action ${action} at /a\n`);
      return ok();
    }, null, null, null, noopSleep);
    expect(await controller.nudge(1, { id, root: "/clone", launcher: id, delivery: "both", nudgePrelude: [] },
      "/a", undefined, action, undefined, undefined, { resend: true }))
      .toMatchObject({ status: "sent", detail: "pending-prompt-submitted" });
    // A submit-only batch begins with its pre-submit sleep.
    const keys = calls.filter((args) => args.includes("send-keys")).flatMap(commandsIn).filter((command) => command[0] === "send-keys");
    expect(keys.some((command) => command.includes("-l"))).toBe(false);
    expect(keys.at(-1)?.at(-1)).toBe("Enter");
  });

  describe("Muse automatic delivery", () => {
    const action = "11111111-2222-3333-4444-555555555555";
    const digest = "f".repeat(64);
    const current = renderNudgeText("/a", action, digest);
    const hint = "Ask to monitor a running build or log and get pinged on changes";
    const placeholder = `${esc}[38;2;103;108;116m${hint}${esc}[39m`;
    const placeholderPane = musePane("", placeholder).replace("❯ ", `${esc}[0m${esc}[38;2;90;160;255m❯ `);
    /** Later captures repeat the last one; the second is the final pre-send recapture. */
    const museNudge = async (...captures: string[]) => {
      const calls: string[][] = [];
      const controller = new TmuxController(async (args) => {
        calls.push([...args]);
        if (args[0] === "display-message") return ok("0\tmuse-bin-1.4.10\t0\t0");
        if (args[0] === "capture-pane") return ok(captures.length > 1 ? captures.shift()! : captures[0]!);
        return ok();
      }, null, null, null, noopSleep);
      const outcome = await controller.nudge(1, { id: "muse", root: "/clone", launcher: "start-muse.sh", delivery: "both",
        harnessProcess: "muse", nudgePrelude: [], nudgeSubmit: ["Enter"] }, "/a", undefined, action, digest);
      return { outcome, keys: calls.filter((args) => args.includes("send-keys")).flatMap(commandsIn),
        captures: calls.filter((args) => args[0] === "capture-pane").length };
    };

    it.each([
      { state: "an empty composer", pane: musePane("❯ earlier prompt\n◆ done\n") },
      { state: "the measured placeholder", pane: placeholderPane },
      { state: "a wrapped placeholder", pane: placeholderPane.replace("build or log", "build\n  or log") },
      { state: "a placeholder with background and underline colors", pane: placeholderPane.replace(hint,
        `${esc}[48;2;0;2;0m${esc}[58;5;0m${hint}`) }
    ])("types the action and Enter over $state, with no prelude or Escape", async ({ pane }) => {
      const { outcome, keys } = await museNudge(pane);
      expect(outcome).toMatchObject({ status: "sent", reason: "sent" });
      expect(keys.map((args) => args.includes("-l") ? "-l" : args.at(-1))).toEqual(["-l", "sleep 0.3", "Enter"]);
      expect(keys.find((args) => args.includes("-l"))?.at(-1)).toBe(current);
    });

    it.each([
      { style: "normal foreground", sgr: "38;2;204;211;219" },
      { style: "no ANSI", sgr: null },
      { style: "dim only", sgr: "2" },
      { style: "an unmeasured gray", sgr: "38;2;104;108;116" },
      { style: "placeholder RGB as background", sgr: "48;2;103;108;116" },
      { style: "placeholder RGB as underline color", sgr: "58;2;103;108;116" }
    ])("protects the same hint typed with $style", async ({ sgr }) => {
      const draft = sgr === null ? hint : `${esc}[${sgr}m${hint}${esc}[0m`;
      const { outcome, keys } = await museNudge(musePane("", draft));
      expect(outcome).toMatchObject({ status: "busy", reason: "muse-composer-not-ready" });
      expect(keys.map((args) => args.at(-1))).toEqual(["Space"]);
    });

    it.each(["39", "0", "", "37", "97", "38;5;2", "38;2;204;211;219", "38;2;0;2;0"])(
      "protects a draft after a placeholder and SGR %s", async (sgr) => {
        const pane = placeholderPane.replace(`${esc}[39m`, `\n  ${esc}[${sgr}mowner draft text`);
        const { outcome, keys } = await museNudge(pane);
        expect(outcome).toMatchObject({ status: "busy", reason: "muse-composer-not-ready" });
        expect(keys).toEqual([]);
      }
    );

    it("recognizes the wrapped placeholder when it replaces a suggestion after Space", async () => {
      const { outcome, keys } = await museNudge(musePane("", "Try this"), placeholderPane.replace("build or log", "build\n  or log"));
      expect(outcome.status).toBe("sent");
      expect(keys.map((args) => args.at(-1))).toEqual(["Space", current, "sleep 0.3", "Enter"]);
    });

    it("recaptures the placeholder before sending and protects a replacement draft", async () => {
      const { outcome, keys, captures } = await museNudge(placeholderPane, musePane("", "owner draft text"));
      expect(captures).toBe(2);
      expect(outcome).toMatchObject({ status: "busy", reason: "muse-composer-not-ready", stage: "prompt" });
      expect(keys).toEqual([]);
    });

    it.each([
      { state: "an owner draft", pane: musePane("", "owner draft text"), reason: "muse-composer-not-ready" },
      { state: "a draft before placeholder-colored text", pane: musePane("", `owner draft text ${placeholder}`),
        reason: "muse-composer-not-ready" },
      { state: "a draft quoting the action id", pane: musePane("", `please look at ${action} later`), reason: "muse-composer-not-ready" },
      { state: "this action's prompt for an older digest", pane: musePane("", renderNudgeText("/a", action, "0".repeat(64))),
        reason: "muse-composer-not-ready" },
      { state: "a running turn", pane: musePane("◈ Thinking (2s · esc to interrupt)\n"), reason: "muse-turn-chrome" },
      { state: "a running turn with a placeholder", pane: musePane("◈ Thinking (2s · esc to interrupt)\n", placeholder),
        reason: "muse-turn-chrome" },
      { state: "a draft typed before the final recapture", pane: [musePane(""), musePane("", "owner draft text")],
        reason: "muse-composer-not-ready" },
      { state: "a turn started before the final recapture", pane: [musePane(""), musePane("◈ Thinking (0s · esc to interrupt)\n")],
        reason: "muse-turn-chrome" },
      // The batch chosen from the first capture would retype the prompt, or press a bare Enter.
      { state: "this action's prompt typed before the final recapture", pane: [musePane(""), musePane("", current)],
        reason: "muse-composer-not-ready" },
      { state: "a pending prompt submitted before the final recapture", pane: [musePane("", current), musePane("")],
        reason: "muse-composer-not-ready" }
    ])("withholds the message over $state", async ({ pane, reason }) => {
      const { outcome, keys } = await museNudge(...(Array.isArray(pane) ? pane : [pane]));
      expect(outcome).toMatchObject({ status: "busy", reason });
      expect(keys.map((args) => args.at(-1))).toEqual(!Array.isArray(pane) && reason === "muse-composer-not-ready" ? ["Space"] : []);
    });

    it.each([false, true])("submits this action's pending prompt without retyping it (wrapped=%s)", async (wrapped) => {
      const pending = wrapped ? current.replace(" digest ", "\n  digest ") : current;
      const { outcome, keys } = await museNudge(musePane("", pending));
      expect(outcome).toMatchObject({ status: "sent", detail: "pending-prompt-submitted" });
      expect(keys.some((args) => args.includes("-l"))).toBe(false);
      expect(keys.at(-1)?.at(-1)).toBe("Enter");
    });
  });

  describe("ruled prompt boxes and hook-idle drift (issue 294)", () => {
    const action = "11111111-2222-3333-4444-555555555555";
    const digest = "f".repeat(64);
    const path = "/clones/antigravity/action.md";
    const rule = "─".repeat(80);
    const dim = (text: string) => `${esc}[2m${text}${esc}[0m`;
    const wrapped = (text: string) => `${text.slice(0, 70)}\n  ${text.slice(70, 140)}\n  ${text.slice(140)}`;
    const own = wrapped(renderNudgeText(path, action, digest));
    const suggestion = dim('Try "how do I log an error?"');
    const hint = "Accept-edits mode: file edits auto-approved (shift+tab to cycle)";
    const startupHint = `${esc}[38;5;111m>${esc}[39m ${esc}[38;5;103m${hint}${esc}[39m`;
    /** Measured on CLI 1.6.5. */
    const newerHint = `${esc}[94m>${esc}[m ${esc}[90m${hint}${esc}[m`;
    const drifted = "done\n========\n>\n========\nnew footer";
    const tasks = "● [10:01:02] grep -rn enter src ... running\n● Agent(research: Auditor)  Does Enter submit twice? · 4m2s";
    const choices = "│ Allow this command? │\n│ 1. Yes │\n│ 2. No │";
    const readyReason = (pane: string) => harnessPromptReadiness(pane, "antigravity").reason;

    const FULL = { reason: "sent", keys: ["text", "Enter"], charges: 1 };
    const ENTER_ONLY = { reason: "sent", keys: ["Enter"], charges: 1 };
    const CLAUDE_FULL = { ...FULL, keys: ["text", "Escape", "Enter"] };
    const CLAUDE_ENTER_ONLY = { ...FULL, keys: ["Escape", "Enter"] };
    const refused = (reason: string) => ({ reason, keys: [] as string[], charges: 0 });
    const probed = (id: string) => ({ ...refused(`${id}-composer-not-ready`), keys: ["Space"] });
    const tested = probed("antigravity");
    const idle = () => true;
    /** The whole screen moved two columns right. */
    const inset = (pane: string) => pane.replace(/^(?=.)/gm, "  ");
    /** Later captures repeat the last pane. */
    const nudgePoll = (id: string, panes: string | string[], options: { resend?: boolean; hookIdle?: () => boolean } = {},
      foreground = id === "antigravity" ? "agy" : id, harnessProcess: string | undefined = foreground) => {
      const captures = [panes].flat();
      const calls: string[][] = [];
      let charges = 0;
      const controller = new TmuxController(async (args) => {
        calls.push([...args]);
        if (args[0] === "display-message") return ok(`0\t${foreground}\t0\t0`);
        if (args[0] === "capture-pane") return ok(captures.length > 1 ? captures.shift()! : captures[0]!);
        return ok();
      }, null, null, null, noopSleep);
      return async () => {
        const { reason } = await controller.nudge(1, { id, root: "/clone", launcher: "x", delivery: "both",
          ...(harnessProcess === "" ? {} : { harnessProcess }) }, path, undefined, action, digest, () => { charges++; }, options);
        return { reason, charges, keys: calls.flatMap(commandsIn).filter((args) => args[0] === "send-keys")
          .map((args) => args.at(-1)!).map((key) => key.includes("coordinator action") ? "text" : key) };
      };
    };
    const nudge = (...args: Parameters<typeof nudgePoll>) => nudgePoll(...args)();

    it.each([
      ["the exact issue 290 pane", agyPane()],
      ["another footer", agyPane(">", "my status 42%")],
      ["no footer", agyPane(">", "")],
      ["heavier rules", agyPane().replaceAll("─", "━")],
      ["background-task rows", agyPane(">", `● [10:01:02] pnpm test ... running\n${rule}\ncoord lifecycle`)],
      ["task rows that quote dialog words", agyPane(">", `${tasks}\n${rule}\ncoord lifecycle`)],
      ["quoted chrome", agyPane(">", "coord lifecycle", "```\n⣷ Reading file...\nThinking…\n```\n- ⣷ Reading file...")]
    ])("reads an idle Antigravity box with %s as ready", (_name, pane) => {
      expect(harnessPromptReadiness(pane, "antigravity")).toEqual({ ready: true, reason: "vendor-prompt" });
      expect(paneHasBusyIndicator(pane, "antigravity")).toBe(false);
    });

    it.each([
      ["any spinner text", "/x/antigravity/ready\n⣷ Reading file...\n└ Tip: Use /model"],
      ["a thought summary", "/x/antigravity/ready\n⡿ Protocol demands re-evaluating state"],
      ["a spinner above its steps", `/x/antigravity/ready\n⣻ 5/7 steps · Editing\n${"  ✓ step\n".repeat(7)}`],
      ["Thinking…", "Thinking…"],
      ["Working…", "Working…"]
    ])("blocks a running Antigravity turn whose box is still painted: %s", async (_name, above, below = "coord lifecycle") => {
      const running = agyPane(">", below, above);
      expect(readyReason(running)).toBe("antigravity-turn-chrome");
      expect(paneHasBusyIndicator(running, "antigravity")).toBe(true);
      for (const panes of [running, [agyPane(), running]]) {
        expect(await nudge("antigravity", panes, { hookIdle: idle })).toEqual(refused("antigravity-turn-chrome"));
      }
    });

    it("keeps the other Antigravity vetoes when the box is painted", () => {
      expect(readyReason(agyPane(">", "", "esc to cancel"))).toBe("antigravity-turn-chrome");
      expect(readyReason(agyPane(">", "esc to cancel"))).toBe("antigravity-no-prompt");
      expect(readyReason(agyPane(">", "", "Verifying your account"))).toBe("antigravity-verify-overlay");
      expect(readyReason(agyPane(">", "", "Do you trust the contents of this directory?"))).toBe("trust-dialog");
    });

    it.each([
      ["launcher output", "Found '/w/4horsemen-antigravity/.nvmrc' with version <26.12.1>"],
      ["the measured quota menu", agyPane(">", "● Usage\n> Upgrade to AI Ultra\n  Not now\nKeyboard: ↑/↓ Navigate  enter Select", "/x/antigravity")],
      ["a ▶ menu", agyPane(">", "Allow this command?\n▶ 1. Yes\n  2. No", "/x/antigravity")],
      ["a ❯ menu", agyPane(">", "Allow this command?\n❯ 1. Yes\n  2. No", "/x/antigravity")],
      ["a framed menu", agyPane(">", "│ Allow this command? │\n│ ▶ 1. Yes │\n│   2. No │", "/x/antigravity")],
      ["framed choices without a cursor", agyPane(">", choices)],
      ["a plain question", agyPane(">", "Continue? (y/n)")],
      ["choices under task rows", agyPane(">", `${tasks}\n${choices}`)],
      // A visible vendor name selects the older layout, which has no box to end the input.
      ["a question under a changed box", drifted.replace("done", "Gemini").replace("new footer", "Continue? (y/n)")],
      ["choices under a changed box", drifted.replace("done", "/x/antigravity/ready").replace("new footer", choices)]
    ])("never types into %s, with or without hook evidence", async (_name, pane) => {
      for (const panes of [pane, [agyPane(), pane]]) {
        expect(await nudge("antigravity", panes)).toEqual(refused("antigravity-no-prompt"));
        expect(await nudge("antigravity", panes, { hookIdle: idle })).toEqual(refused("antigravity-no-prompt"));
      }
    });

    it.each([
      ["an empty box above a status line showing the ID", agyPane(">", action), FULL],
      ["the startup hint", agyPane(startupHint), FULL],
      ["the startup hint in its newer color", agyPane(newerHint), FULL],
      ["this action's wrapped prompt", agyPane(`> ${own}`), ENTER_ONLY],
      ["this action's prompt wrapped without an indent", agyPane(`> ${own.replaceAll("\n  ", "\n")}`), ENTER_ONLY],
      ["this action's resend prompt", agyPane(`> ${wrapped(renderNudgeText(path, action, digest, true))}`), ENTER_ONLY],
      ["a draft", agyPane("> my private draft", action), tested],
      ["a draft quoting the ID", agyPane(`> check ${action} later`), tested],
      ["the prompt for an older digest", agyPane(`> ${wrapped(renderNudgeText(path, action, "b".repeat(64)))}`), tested],
      ["the hint's words typed", agyPane(`> ${hint}`), tested],
      ["typed text after the hint", agyPane(`${startupHint} and mine`), tested],
      ["typed text after the newer hint", agyPane(`${newerHint} and mine`), tested]
    ])("handles an Antigravity box holding %s", async (_name, pane, expected) => {
      expect(await nudge("antigravity", pane)).toEqual(expected);
    });

    const sample = "Try asking about your code";
    const overwrite = "Overwrite existing file?\n  Overwrite\n  Cancel";
    it.each([
      // Allow one delayed repaint on the original Antigravity path.
      ["antigravity", [agyPane(`> ${sample}`), agyPane(`> ${sample}`), agyPane()], FULL],
      ["claude", [claudePane(sample, "ctx 175.9k↑ 354↓"), claudePane()], CLAUDE_FULL],
      ["muse", [musePane("", sample), musePane("")], FULL],
      ["codex", [boxedCodexPane(sample), boxedCodexPane()], FULL],
      ["codex", [unboxedCodexPane("What should we build?"), unboxedCodexPane()], FULL]
    ] as [string, string[], typeof FULL][])("sends when one Space clears an unknown %s suggestion (case %#)", async (id, screens, sent) => {
      expect(await nudge(id, screens)).toEqual({ ...sent, keys: ["Space", ...sent.keys] });
    });

    it.each([
      ["claude", claudePane(sample, "Enter to confirm · Esc to cancel")],
      ["claude", claudePane(sample, overwrite)],
      ["claude", claudePane(sample, "Run this command?\nRun once\nSkip\nEnter to run")],
      ["claude", claudePane(sample, "Run this command?\nRun once\nSkip\nCtrl+Enter to confirm")],
      ["claude", claudePane(sample, "Enter to close")],
      ["claude", claudePane(sample, "Press Enter.")],
      ["claude", claudePane(sample, "Opus", "✻ Thinking… (3s · esc to interrupt)")],
      ["muse", musePane("", "\n  owner draft")],
      ["codex", codexPane("• Working (2s • esc to interrupt)", sample)],
      ["codex", "Choose one\n› 1. Yes\n  2. No\n↑/↓ Navigate  enter Select"],
      ["codex", "Choose one\n› 1. Yes\n  ? for shortcuts"],
      ["codex", "Choose one\n› Yes\n  No\n  ? for shortcuts"],
      ["codex", boxedCodexPane("Reply y/n.")],
      ["codex", boxedCodexPane("Press Ctrl+C.")],
      ["codex", unboxedCodexPane(sample, "  ? for shortcuts · Enter to select")],
      ["codex", "Choose one\n› Choice\n  2. No\n  ? for shortcuts"],
      ["codex", codexPane("done", sample, "Normal")]
    ])("keeps Space out of a %s turn, command mode, continuation or menu (case %#)", async (id, pane) => {
      expect(await nudge(id, pane)).toEqual(refused(`${id}-composer-not-ready`));
    });

    it.each([
      ["claude", claudePane, false, CLAUDE_ENTER_ONLY],
      ["claude", claudePane, true, CLAUDE_ENTER_ONLY],
      ["codex", boxedCodexPane, true, ENTER_ONLY]
    ] as const)("protects a %s draft that gains the ID after Space, including on retry (case %#)", async (id, pane, cleared, submit) => {
      const draft = pane(`my notes on ${action}`);
      const poll = nudgePoll(id, [pane(sample), ...(cleared ? [pane()] : []), draft, draft, pane(own)], { hookIdle: idle });
      expect(await poll()).toEqual(probed(id));
      expect(await poll()).toEqual(probed(id));
      // A genuine pending message can still be submitted without retyping.
      expect(await poll()).toEqual({ ...submit, keys: ["Space", ...submit.keys] });
    });

    it("does not probe again when the cursor was inside the draft", async () => {
      const poll = nudgePoll("claude", [claudePane("editing"), claudePane("edit ing")]);
      expect(await poll()).toEqual(probed("claude"));
      expect(await poll()).toEqual(probed("claude"));
    });

    it.each([
      ["claude", claudePane(sample), claudePane(), claudePane("", overwrite)],
      ["codex", unboxedCodexPane(sample), unboxedCodexPane(), unboxedCodexPane(undefined, "  ? for shortcuts · Enter to select")]
    ])("withholds keys from a %s dialog on the last capture and the next poll", async (id, hint, empty, dialog) => {
      const poll = nudgePoll(id, [hint, empty, dialog], { hookIdle: idle });
      expect(await poll()).toEqual(probed(id));
      expect(await poll()).toEqual(probed(id));
    });

    it("tests a suggestion again after it cleared and a temporary dialog stopped delivery", async () => {
      const hint = claudePane(sample);
      const poll = nudgePoll("claude", [hint, claudePane(), claudePane("", overwrite), hint, claudePane()]);
      expect(await poll()).toEqual(probed("claude"));
      expect(await poll()).toEqual({ ...CLAUDE_FULL, keys: ["Space", "Space", ...CLAUDE_FULL.keys] });
    });

    it("checks the last capture again if a dialog disappears and returns during the retry", async () => {
      const dialog = claudePane("", overwrite);
      const poll = nudgePoll("claude", [claudePane(sample), claudePane(), dialog, claudePane(), dialog]);
      expect(await poll()).toEqual(probed("claude"));
      expect(await poll()).toEqual(probed("claude"));
    });

    it("reports the verification overlay that appears after Space cleared the suggestion", async () => {
      const verify = agyPane(">", "", "Verifying your account");
      expect(await nudge("antigravity", [agyPane(`> ${sample}`), agyPane(), verify]))
        .toEqual({ ...tested, reason: "antigravity-verify-overlay" });
    });

    it("tests an unchanged Antigravity draft once across polls, and never edits it", async () => {
      let shown = "> my draft", mode = 0;
      let onSpace = () => { shown += " "; };
      const keys: string[] = [];
      const controller = new TmuxController(async (args) => {
        if (args[0] === "display-message") return ok(`0\tagy\t${mode}\t0`);
        if (args[0] === "capture-pane") { const pane = agyPane(shown); if (gateCloses) mode = 1; return ok(pane); }
        if (args[0] === "send-keys") { keys.push(args.at(-1)!); onSpace(); }
        return ok();
      }, null, null, null, noopSleep);
      let gateCloses = true;
      const reserve = vi.fn();
      const poll = () => controller.nudge(1, { id: "antigravity", root: "/clone", launcher: "x", delivery: "both", harnessProcess: "agy" },
        path, undefined, action, digest, reserve);
      // A pane that enters copy mode first gets no key, and its text still counts as untested.
      expect(await poll()).toEqual({ status: "busy", reason: "owner-typing", stage: "gate" });
      expect(keys).toEqual([]);
      gateCloses = false; mode = 0;
      for (let polls = 0; polls < 2; polls += 1) expect(await poll()).toMatchObject({ reason: "antigravity-composer-not-ready" });
      expect(keys).toEqual(["Space"]);
      // The owner types right after the next test: nothing removes what they wrote.
      shown = "> another draft";
      onSpace = () => { shown += " more"; };
      expect(await poll()).toMatchObject({ reason: "antigravity-composer-not-ready" });
      expect(keys).toEqual(["Space", "Space"]);
      expect(reserve).not.toHaveBeenCalled();
    });

    // The status line can show the current action, which is not typed text.
    it.each(["Opus", `Opus · ${action}`])("protects a draft in Claude's box but not its dim suggestion (status line: %s)", async (status) => {
      for (const input of ["", suggestion]) expect(await nudge("claude", claudePane(input, status))).toEqual(CLAUDE_FULL);
      expect(await nudge("claude", claudePane(own, status))).toEqual(CLAUDE_ENTER_ONLY);
      for (const input of ["my draft", `my draft ${suggestion}`, "\n  second row", `${suggestion}\n  second row`]) {
        expect(await nudge("claude", claudePane(input, status))).toEqual(input.startsWith("my draft") ? probed("claude") : refused("claude-composer-not-ready"));
      }
      expect(await nudge("claude", [claudePane("", status), claudePane("my draft", status)])).toEqual(refused("claude-composer-not-ready"));
    });

    // A typed divider or marker is indented under the first row, so neither ends the box nor starts another.
    it.each([
      ["antigravity", "a divider", "", agyPane(">\n  ────────────\n  do not send")],
      ["antigravity", "a quoted row", "", agyPane("> my draft\n  > quoted")],
      ["antigravity", "a lone marker", "Gemini\n", agyPane("> my draft\n  >")],
      ["claude", "a divider", "", claudePane("\n  ────────────\n  do not send")],
      ["claude", "a lone marker", "", claudePane("my draft\n  ❯")],
      ["claude", "a typed box", "", claudePane("my draft\n  ────\n  ❯\n  ────")],
      ["claude", "a lone marker in an inset box", "", inset(claudePane("my draft\n  ❯"))],
      ["claude", "text above a status line with a marker", "", claudePane("my draft", "repo\n  ❯ main")],
      // Rows after the first can also start in the first column.
      ["antigravity", "an unindented row", "", agyPane(">\ndo not send this draft")],
      ["antigravity", "an unindented row under a visible vendor name", "Gemini\n", agyPane(">\ndo not send this draft")],
      ["antigravity", "an unindented row under the startup hint", "", agyPane(`${startupHint}\ndo not send this draft`)],
      ["antigravity", "an unindented lone marker", "", agyPane("> my draft\n>")],
      ["claude", "an unindented row", "", claudePane("\ndo not send this draft")],
      ["claude", "an unindented row under a blank one", "", claudePane("\n\ndo not send this draft")],
      ["claude", "an unindented row under the suggestion", "", claudePane(`${suggestion}\ndo not send this draft`)],
      ["claude", "an unindented lone marker", "", claudePane("my draft\n❯")]
    ])("keeps the whole %s draft when it contains %s", async (id, _name, brand, draft) => {
      const empty = id === "claude" ? claudePane() : agyPane();
      const spaced = draft.includes("my draft") && !draft.includes("❯ main");
      for (const hookIdle of [undefined, idle]) {
        expect(await nudge(id, brand + draft, { hookIdle })).toEqual(spaced ? probed(id) : refused(`${id}-composer-not-ready`));
        expect(await nudge(id, [empty, brand + draft], { hookIdle })).toEqual(refused(`${id}-composer-not-ready`));
      }
    });

    it.each([["shorter", "─".repeat(79)], ["wider", "─".repeat(90)], ["missing", ""]])("still checks Claude's box for a draft when its closing rule is %s", async (_name, closing) => {
      for (const status of ["Opus", action]) {
        const pane = (input: string) => `done\n${rule}\n❯ ${input}\n${closing}\n  ${status}`;
        for (const hookIdle of [undefined, idle]) {
          for (const draft of ["my draft", "\nmy draft", "my draft\n❯", "my draft\n\n  ❯ quoted"]) {
            for (const panes of [pane(draft), [claudePane(), pane(draft)]]) {
              expect(await nudge("claude", panes, { hookIdle })).toEqual(refused("claude-composer-not-ready"));
            }
          }
          if (closing !== "") {
            for (const empty of [pane(""), inset(pane(""))]) expect(await nudge("claude", empty, { hookIdle })).toEqual(CLAUDE_FULL);
          }
        }
      }
    });

    // The live screen moved right under older rows that did not. A blank row or
    // unindented prose separates them, so the older prompt or box is history.
    const codexPlaceholder = dim("Ask Codex to do anything");
    const codexInset = (input: string) => markMarkerRow(inset(`› ${input}\n\n  ? for shortcuts`), /›/, { shape: "bar" });
    const codexInsetBox = (input: string) => markMarkerRow(inset(`${rule}\n› ${input}\n${rule}\n  Context 87% left · ? for shortcuts`), /›/, { shape: "bar" });
    const codexTurn = "› old prompt\n\n  Worked for 5m 21s • 5:42 AM\n\n";
    const codexQuote = `${rule}\n› ${codexPlaceholder}\n${rule}\n`;
    const claudeQuote = `Box:\n${rule}\n❯\n${rule}\nLooks good.\n`;
    it.each([
      ["codex", "an empty box under an old turn", codexTurn + codexInsetBox(codexPlaceholder), FULL],
      ["codex", "an empty prompt under an old turn", codexTurn + codexInset(codexPlaceholder), FULL],
      ["codex", "its own pending prompt under an old turn", codexTurn + codexInset(own), ENTER_ONLY],
      ["codex", "an empty prompt under a quoted box and prose", `${codexQuote}Looks good.\n${codexInset(codexPlaceholder)}`, FULL],
      ["codex", "an empty prompt under a quoted box and a turn summary", `${codexQuote}\n  Worked for 3s\n\n${codexInset(codexPlaceholder)}`, FULL],
      ["codex", "a boxed draft under an old turn", codexTurn + codexInsetBox("my draft"), probed("codex")],
      ["codex", "a draft ending in a lone marker under an old turn", codexTurn + codexInset("my draft\n  ›"), probed("codex")],
      ["claude", "an empty box under an old turn", `❯ old prompt\n\n  Done.\n${inset(claudePane())}`, CLAUDE_FULL],
      ["claude", "a boxed draft under an old turn", `❯ old prompt\n\n  Done.\n${inset(claudePane("my draft"))}`, probed("claude")],
      ["claude", "an unclosed draft under a quoted box and prose", `${claudeQuote}  ${"─".repeat(78)}\n  ❯ my draft\n  ${"─".repeat(70)}\n    Opus`,
        refused("claude-composer-not-ready")]
    ])("reads the live %s input when an inset screen shows %s", async (id, _name, pane, expected) => {
      for (const hookIdle of [undefined, idle]) expect(await nudge(id, pane, { hookIdle })).toEqual(expected);
    });

    const labelled = (width: number) => `${"─".repeat(width - 14)} my-session ──`;
    it.each([
      ["a labelled rule", labelled(80)], ["a labelled rule of another width", labelled(74)], ["no rule", "  Done."]
    ])("types into Claude's prompt under %s only when it is empty", async (_name, top) => {
      for (const status of ["Opus", `Opus · ${action}`, "repo\n  ❯ main"]) {
        const pane = (input: string) => `❯ old prompt\n\n● reply\n\n${top}\n❯ ${input}\n${rule}\n  ${status}\n  ⏵⏵ auto mode on (shift+tab to cycle)`;
        for (const hookIdle of [undefined, idle]) {
          // Only a recognized box separates an empty prompt from a marker in the status line.
          if (top === labelled(80) || !status.includes("❯")) {
            for (const input of ["", suggestion]) expect(await nudge("claude", pane(input), { hookIdle })).toEqual(CLAUDE_FULL);
            expect(await nudge("claude", pane(own), { hookIdle })).toEqual(CLAUDE_ENTER_ONLY);
          }
          for (const draft of ["my draft", `my draft ${suggestion}`, "\n  my draft", "my draft\n  ❯", "my draft\n\n  second paragraph"]) {
            for (const panes of [pane(draft), [pane(""), pane(draft)], [claudePane(), pane(draft)]]) {
              const probe = typeof panes === "string" && top === labelled(80) && !status.includes("❯") && draft.startsWith("my draft");
              expect(await nudge("claude", panes, { hookIdle })).toEqual(probe ? probed("claude") : refused("claude-composer-not-ready"));
            }
          }
        }
      }
    });

    it.each([
      ["a permission menu", "Do you want to proceed?\n❯ 1. Yes\n  2. No\n  auto mode on", "claude-composer-not-ready"],
      ["a draft after another marker", `done\n${rule}\n> my draft\n${rule}\n  auto mode on`, "claude-no-prompt"],
      ["a shell command", `done\n${rule}\n! rm notes\n${rule}\n  auto mode on`, "claude-no-prompt"],
      ["no input row", "done\n  auto mode on", "claude-no-prompt"],
      ["an unindented draft under a labelled rule", `done\n${labelled(74)}\n❯\nmy draft\n${rule}\n  auto mode on`, "claude-composer-not-ready"],
      ["a draft that mentions this action", `done\n❯ check ${action} later\n${rule}\n  auto mode on`, "claude-composer-not-ready"]
    ])("sends Claude nothing over %s", async (_name, pane, reason) => {
      for (const hookIdle of [undefined, idle]) {
        for (const panes of [pane, [claudePane(), pane]]) {
          expect(await nudge("claude", panes, { hookIdle })).toEqual(refused(reason));
        }
      }
    });

    it("defers without a charge when the last capture no longer fits the chosen keys", async () => {
      const codexBoxed = (input: string, shape = "bar") => markMarkerRow(`done\n${rule}\n› ${input}\n${rule}\n  ? for shortcuts`, /›/, { shape });
      const [insert, normal] = ["bar", "block"].map((shape) => codexBoxed("", shape)) as [string, string];
      for (const [id, first, last] of [
        ["claude", claudePane(), claudePane(own)], ["claude", claudePane(own), claudePane()],
        ["codex", codexBoxed(""), codexBoxed(own)], ["codex", codexBoxed(own), codexBoxed("")],
        ["codex", insert, normal], ["codex", normal, insert]
      ] as const) {
        expect(await nudge(id, [first, last], { hookIdle: idle })).toEqual(refused(`${id}-composer-not-ready`));
      }
    });

    it.each([
      ["antigravity", drifted],
      ["antigravity", drifted.replace("new footer", "plan mode on (shift+tab to cycle)")],
      ["antigravity", drifted.replace("new footer", tasks)],
      ["claude", "done\n>\nfooter"],
      ["claude", `done\n> ${suggestion}\nfooter`],
      ["claude", `done\n>\n${action}`]
    ])("sends to an empty drifted %s prompt only with hook evidence", async (id, pane) => {
      expect(await nudge(id, pane, { hookIdle: () => false })).toEqual(refused(`${id}-no-prompt`));
      expect(await nudge(id, pane, { hookIdle: idle, resend: true })).toEqual(refused(`${id}-no-prompt`));
      expect(await nudge(id, pane, { hookIdle: idle })).toEqual(id === "claude" ? CLAUDE_FULL : FULL);
    });

    it.each([
      ["antigravity", "an indented draft", "done\n====\n>\n  private continuation\n===="],
      ["antigravity", "an indented draft under a vendor banner", "Gemini\n====\n>\n  private continuation\n===="],
      ["antigravity", "an unindented draft", "done\n====\n>\nprivate continuation\n===="],
      ["antigravity", "an unindented draft in an unclosed box", `done\n${rule}\n>\nprivate continuation\n${"─".repeat(79)}`],
      ["antigravity", "a draft ending in an unindented lone marker", "done\n====\n> draft\n>\n===="],
      ["antigravity", "a menu", "done\n>\n====\n│ ▶ 1. Yes │"],
      ["antigravity", "a question", "done\n>\n====\nContinue? (y/n)"],
      ["antigravity", "a draft", "done\n> draft\n===="],
      ["antigravity", "a draft ending in a lone marker", "done\n====\n> draft\n  >\n===="],
      ["antigravity", "another vendor's marker", "done\n❯\nfooter"],
      ["antigravity", "another vendor's framed marker", "done\n│ ❯\nfooter"],
      ["antigravity", "no marker", "done\nfooter"],
      ["claude", "a draft with a dim suggestion", `done\n> draft ${suggestion}\nfooter`],
      ["claude", "a draft wrapped under a suggestion", `done\n> ${suggestion}\n  wrapped draft\nfooter`],
      ["claude", "a live turn", "✻ Reading (3s · esc to interrupt)\n>\nfooter"]
    ])("still refuses a drifted %s pane showing %s", async (id, _name, pane) => {
      expect(await nudge(id, pane, { hookIdle: idle })).toEqual(refused(`${id}-no-prompt`));
      if (id === "antigravity") expect(await nudge(id, [drifted, pane], { hookIdle: idle })).toEqual(refused("antigravity-no-prompt"));
    });

    it("relaxes only while the evidence holds and the vendor's process is confirmed", async () => {
      for (const readings of [1, 2]) { // Lost during the 2.5-second wait, then just before the reservation.
        let reading = 0;
        expect(await nudge("antigravity", drifted, { hookIdle: () => reading++ < readings })).toEqual(refused("antigravity-no-prompt"));
      }
      expect(await nudge("antigravity", drifted, { hookIdle: idle }, "bash", "")).toEqual(refused("antigravity-no-prompt"));
      expect(await nudge("antigravity", drifted, { hookIdle: idle }, "agy", "")).toEqual(FULL);
    });

    describe("a reworded Codex footer", () => {
      const placeholder = dim("Ask Codex to do anything");
      const reworded = "  87% window remaining · Vim: Insert\n  ? for help";
      const boxed = (input: string, footer = reworded, shape = "bar") =>
        markMarkerRow(`done\n${rule}\n› ${input}\n${rule}\n${footer}`, /›/, { shape });
      const unboxed = (input: string, footer = reworded, shape = "bar") =>
        markMarkerRow(`done\n\n› ${input}\n\n${footer}`, /^›/, { shape });
      const notReady = refused("codex-composer-not-ready");
      const withId = `  87% window remaining · ${action}`;

      it.each([
        ["boxed", boxed(placeholder)], ["blank boxed", boxed("")], ["unboxed", unboxed(placeholder)], ["boxed with the ID in its footer", boxed(placeholder, withId)],
        ["animated", markMarkerRow(stripCursor(unboxed(placeholder)).replace(`${placeholder}\n\n`, `${placeholder}\n   ⠠      ⢀\n`), /›/, { shape: "bar" })],
        ["inset", `› old prompt\n\n• answer\n${markMarkerRow(inset(stripCursor(boxed(placeholder))), /›/, { shape: "bar" })}`],
        ["unindented custom row", `${boxed(placeholder)}\nmy custom status`]
      ])("accepts an empty %s prompt even without hook evidence", async (_name, pane) => {
        expect(await nudge("codex", pane)).toEqual(FULL);
        expect(await nudge("codex", pane, { hookIdle: idle })).toEqual(FULL);
      });

      it("leaves Vim Normal mode by cursor shape and submits its own pending prompt with Enter alone", async () => {
        expect(await nudge("codex", boxed(placeholder, reworded, "block")))
          .toEqual({ ...FULL, keys: ["i", ...FULL.keys] });
        for (const pane of [boxed(own), boxed(own, withId), unboxed(own, withId), unboxed(own, "  ? for shortcuts\n  87% window remaining")]) {
          expect(await nudge("codex", pane)).toEqual(ENTER_ONLY);
          expect(await nudge("codex", pane, { hookIdle: idle })).toEqual(ENTER_ONLY);
        }
      });

      it.each(["  │ 1. Yes │\n  │ 2. No │", "  Continue? (y/n)"])("does not press Enter for its pending prompt above a dialog: %j", async (dialog) => {
        for (const pane of [boxed(own, dialog), unboxed(own, dialog)]) {
          for (const panes of [pane, [boxed(own), pane]]) {
            expect(await nudge("codex", panes)).toEqual(notReady);
            expect(await nudge("codex", panes, { hookIdle: idle })).toEqual(notReady);
          }
        }
      });

      it.each([
        ["a wrapped draft", boxed("draft\n  wrapped"), true],
        ["a draft under a blank first row", boxed("\n  private"), false],
        ["an unboxed draft", unboxed("draft"), true],
        ["a boxed draft above a footer with the ID", boxed("draft", withId), true],
        ["an unboxed draft above a footer with the ID", unboxed("draft", withId), true],
        // Codex's startup animation scatters braille dots over the row above the footer.
        ["that draft during the startup animation", markMarkerRow(stripCursor(unboxed("draft", withId)).replace("draft\n\n", "draft\n   ⠠      ⢀\n"), /›/, { shape: "bar" }), true],
        ["a draft directly under the placeholder", markMarkerRow(`done\n› ${placeholder}\n  private\n\n  87% window remaining`, /›/, { shape: "bar" }), false],
        ["a footer ID directly under the placeholder", markMarkerRow(`done\n› ${placeholder}\n${withId}`, /›/, { shape: "bar" }), false],
        ["a draft between the placeholder and a footer ID", markMarkerRow(`done\n› ${placeholder}\n  private\n${withId}`, /›/, { shape: "bar" }), false],
        ["a lone marker in an unboxed draft", unboxed("draft\n  ›", "  ? for shortcuts"), true],
        ["an unindented lone marker in an unboxed draft", unboxed("draft\n›", "  ? for shortcuts"), true],
        ["a lone marker after a blank row in an unboxed draft", unboxed("draft\n\n  ›", "  ? for shortcuts"), true],
        ["a typed box in an unboxed draft", unboxed("draft\n  ────\n  ›\n  ────", "  ? for shortcuts"), true],
        ...["Continue? (y/n)", "Proceed (y/n)", "Proceed [Y/n]", "Continue? (yes/no)", "Approve this command", "Press any key to continue"]
          .map((question): [string, string, boolean] => [question, boxed(placeholder, `  87% window remaining\n  ${question}`), false]),
        ["numbered choices", boxed(placeholder, "  1. Yes\n  2. No"), false],
        ["framed choices", boxed(placeholder, "  │ 1. Yes │\n  │ 2. No │"), false],
        ["a menu", boxed(placeholder, "  Allow?\n  ▶ Yes"), false],
        ["a draft during a live turn", `• Working (2m 39s • esc to interrupt)\n${boxed("draft")}`, false]
      ])("still refuses %s", async (_name, pane, probes) => {
        for (const panes of [pane, [unboxed(placeholder, "  ? for shortcuts"), pane]]) {
          const expected = typeof panes === "string" && probes ? probed("codex") : notReady;
          expect(await nudge("codex", panes)).toEqual(expected);
          expect(await nudge("codex", panes, { hookIdle: idle })).toEqual(expected);
        }
      });
    });
  });

  it("reports which pane predicate deferred a delivery", async () => {
    const gate = async (fields: string) => {
      const controller = new TmuxController(async (args) => {
        if (args[0] === "display-message") return { exitCode: 0, stdout: fields, stderr: "" };
        if (args[0] === "capture-pane") return { exitCode: 0, stdout: "❯ ", stderr: "" };
        return { exitCode: 0, stdout: "", stderr: "" };
      });
      return controller.nudge(
        1,
        { id: "codex", root: "/clone", launcher: "x", delivery: "both", harnessProcess: "codex" },
        "/a"
      );
    };
    expect(await gate("0\tbash\t0\t0\n")).toMatchObject({
      status: "busy",
      reason: "foreground-mismatch",
      stage: "gate",
      detail: "bash"
    });
    expect(await gate("0\tcodex\t0\t1\n")).toMatchObject({ status: "busy", reason: "input-off" });
    expect(await gate("0\tcodex\t1\t0\n")).toMatchObject({ status: "busy", reason: "owner-typing" });
    expect(await gate("1\tcodex\t0\t0\n")).toMatchObject({ status: "gone", reason: "pane-dead" });
    // A failed or cut-off answer is not evidence of an exit.
    for (const fields of ["", "1\n", "1\tcodex"]) expect(await gate(fields)).toMatchObject({ status: "busy", reason: "pane-unknown", stage: "gate" });
  });

  it("defers nudge until the TUI shows an idle prompt", () => {
    expect(harnessPromptReady("❯ \nauto mode on", "claude")).toBe(true);
    expect(harnessPromptReady("Do you trust this folder?\n❯ 1. Yes", "claude")).toBe(false);
    expect(harnessPromptReady("❯\n-- NORMAL --", "claude")).toBe(true);
    expect(harnessPromptReady("Antigravity CLI\nnvm use…", "antigravity")).toBe(false);
    expect(harnessPromptReady("Antigravity CLI\n> \n? for shortcuts · Gemini", "antigravity")).toBe(true);
    expect(
      harnessPromptReady(
        "Antigravity CLI\n> \nGenerating...\nesc to cancel · Gemini",
        "antigravity"
      )
    ).toBe(false);
    expect(
      harnessPromptReady("Antigravity CLI\n> \nWorking...\nesc to cancel · Gemini", "antigravity")
    ).toBe(false);
    expect(
      harnessPromptReady("Antigravity CLI\n> \nRunning...\nesc to cancel · Gemini", "antigravity")
    ).toBe(false);
    expect(
      harnessPromptReady(
        "⚠ Verifying your account...\nWe're finishing verifying your account eligibility.\nThis usually takes a moment. Please try again shortly.\n> Accept-edits mode: file edits auto-approved",
        "antigravity"
      )
    ).toBe(false);
    expect(resolveNudgeKeys({ id: "antigravity", root: "/a", launcher: "x", delivery: "both" }).submit).toEqual([
      "Enter"
    ]);
    expect(
      resolveNudgeKeys({
        id: "antigravity",
        root: "/a",
        launcher: "x",
        delivery: "both",
        nudgeSubmit: ["Escape", "Enter"]
      }).submit
    ).toEqual(["Enter"]);
    expect(
      resolveNudgeKeys({
        id: "antigravity",
        root: "/a",
        launcher: "x",
        delivery: "both",
        nudgeSubmit: ["C-m"]
      }).submit
    ).toEqual(["Enter"]);
    expect(
      resolveNudgeKeys(
        { id: "cursor", root: "/c", launcher: "x", delivery: "both", nudgeSubmit: ["Escape", "Enter"] },
        "any composer placeholder"
      )
    ).toEqual({ prelude: [], submit: ["Enter"] });
  });

  it("submits Antigravity nudges with Enter only", async () => {
    const calls: Array<{ args: readonly string[] }> = [];
    const slept: number[] = [];
    const controller = new TmuxController(
      runnerWithPrompt(calls, "0\tagy\t0\n", promptFor("antigravity")),
      null,
      null,
      null,
      async (ms) => {
        slept.push(ms);
      }
    );
    expect(
      await controller.nudge(
        1,
        {
          id: "antigravity",
          root: "/clone",
          launcher: "start-antigravity.sh",
          delivery: "both",
          harnessProcess: "agy",
          nudgeSubmit: ["Escape", "Enter"]
        },
        "/runtime/action.md"
      )
    ).toMatchObject({ status: "sent" });
    expect(slept[0]).toBe(NUDGE_BEFORE_ANTIGRAVITY_MS);
    expect(calls.map((call) => call.args[0])).toEqual([
      "display-message",
      "capture-pane",
      "capture-pane",
      "display-message",
      "send-keys",
      "display-message",
      "send-keys"
    ]);
    expect(calls[4]?.args).toEqual([
      "send-keys",
      "-l",
      "-t",
      "coord-1:antigravity.0",
      expect.stringContaining("/runtime/action.md")
    ]);
    expect(calls[6]?.args.slice(-1)).toEqual(["Enter"]);
  });

  it("returns busy when Antigravity verify overlay appears during the pre-nudge wait", async () => {
    const calls: Array<{ args: readonly string[] }> = [];
    const slept: number[] = [];
    let captures = 0;
    const runner: TmuxRunner = async (args) => {
      calls.push({ args });
      if (args[0] === "display-message") return ok("0\tagy\t0\n");
      if (args[0] === "capture-pane") {
        captures += 1;
        if (captures === 1) return ok(promptFor("antigravity"));
        return ok(
          "⚠ Verifying your account...\nWe're finishing verifying your account eligibility.\nPlease try again shortly.\n> Accept-edits mode: file edits auto-approved\n"
        );
      }
      return ok();
    };
    const controller = new TmuxController(runner, null, null, null, async (ms) => {
      slept.push(ms);
    });
    expect(
      await controller.nudge(
        1,
        { id: "antigravity", root: "/clone", launcher: "start-antigravity.sh", delivery: "both", harnessProcess: "agy" },
        "/runtime/action.md"
      )
    ).toMatchObject({ status: "busy" });
    expect(slept).toEqual([NUDGE_BEFORE_ANTIGRAVITY_MS]);
    expect(calls.map((call) => call.args[0])).toEqual(["display-message", "capture-pane", "capture-pane"]);
  });

  it("returns busy when Antigravity process is up but splash has no prompt yet", async () => {
    const calls: Array<{ args: readonly string[] }> = [];
    const controller = new TmuxController(
      runnerWithPrompt(calls, "0\tagy\t0\n", "Antigravity CLI\nnvm…\n"),
      null,
      null,
      null,
      noopSleep
    );
    expect(
      await controller.nudge(
        1,
        { id: "antigravity", root: "/clone", launcher: "start-antigravity.sh", delivery: "both", harnessProcess: "agy" },
        "/runtime/action.md"
      )
    ).toMatchObject({ status: "busy" });
    expect(calls.map((call) => call.args[0])).toEqual(["display-message", "capture-pane"]);
  });

  it("returns busy while Antigravity is verifying the account", async () => {
    const calls: Array<{ args: readonly string[] }> = [];
    const controller = new TmuxController(
      runnerWithPrompt(
        calls,
        "0\tagy\t0\n",
        "⚠ Verifying your account...\nWe're finishing verifying your account eligibility.\nPlease try again shortly.\n> Accept-edits mode: file edits auto-approved\n"
      ),
      null,
      null,
      null,
      noopSleep
    );
    expect(
      await controller.nudge(
        1,
        { id: "antigravity", root: "/clone", launcher: "start-antigravity.sh", delivery: "both", harnessProcess: "agy" },
        "/runtime/action.md"
      )
    ).toMatchObject({ status: "busy" });
    expect(calls.map((call) => call.args[0])).toEqual(["display-message", "capture-pane"]);
  });

  it("returns busy while Antigravity shows esc to cancel", async () => {
    const calls: Array<{ args: readonly string[] }> = [];
    const controller = new TmuxController(
      runnerWithPrompt(
        calls,
        "0\tagy\t0\n",
        "Antigravity CLI\n> \nGenerating...\nesc to cancel · Gemini\n"
      ),
      null,
      null,
      null,
      noopSleep
    );
    expect(
      await controller.nudge(
        1,
        { id: "antigravity", root: "/clone", launcher: "start-antigravity.sh", delivery: "both", harnessProcess: "agy" },
        "/runtime/action.md"
      )
    ).toMatchObject({ status: "busy" });
    expect(calls.map((call) => call.args[0])).toEqual(["display-message", "capture-pane"]);
  });

  it("does not insert while the owner is in pane mode or the pane cannot be read", async () => {
    const busy = new TmuxController(async () => ok("0\tclaude\t1\n"), null, null, null, noopSleep);
    expect(
      await busy.nudge(
        1,
        { id: "claude", root: "/clone", launcher: "start-claude.sh", delivery: "nudge", harnessProcess: "claude" },
        "/a"
      )
    ).toMatchObject({ status: "busy" });
    const missing = new TmuxController(async () => ({ exitCode: 1, stdout: "", stderr: "missing" }), null, null, null, noopSleep);
    expect(
      await missing.nudge(1, { id: "claude", root: "/clone", launcher: "start-claude.sh", delivery: "nudge" }, "/a")
    ).toMatchObject({ status: "busy", reason: "pane-unknown" });
  });

  it("does not inject when pane_input_off is set", async () => {
    const calls: Array<{ args: readonly string[] }> = [];
    const controller = new TmuxController(async (args) => {
      calls.push({ args });
      if (args[0] === "display-message") return ok("0\tclaude\t0\t1\n");
      return ok();
    }, null, null, null, noopSleep);
    expect(
      await controller.nudge(
        1,
        { id: "claude", root: "/clone", launcher: "start-claude.sh", delivery: "both", harnessProcess: "claude" },
        "/a"
      )
    ).toMatchObject({ status: "busy" });
    expect(calls.some((call) => call.args[0] === "send-keys")).toBe(false);
  });

  it("rechecks pane mode before the batch and stops if it changes", async () => {
    const calls: Array<{ args: readonly string[] }> = [];
    let inspects = 0;
    const controller = new TmuxController(
      async (args) => {
        calls.push({ args });
        if (args[0] === "display-message") {
          inspects += 1;
          // Copy-mode appears between initial readiness and the batch.
          if (inspects >= 2) return ok("0\tclaude\t1\t0\n");
          return ok("0\tclaude\t0\t0\n");
        }
        if (args[0] === "capture-pane") return ok(promptFor("claude"));
        return ok();
      },
      null,
      null,
      null,
      noopSleep
    );
    expect(
      await controller.nudge(
        1,
        { id: "claude", root: "/clone", launcher: "start-claude.sh", delivery: "both", harnessProcess: "claude" },
        "/runtime/action.md"
      )
    ).toMatchObject({ status: "busy" });
    const sent = calls.filter((call) => call.args[0] === "send-keys");
    expect(sent).toHaveLength(0);
  });

  it("refuses a launcher generated for the retired Cursor CLI, and passes issue locations to the Grok pane only", async () => {
    const root = mkdtempSync(join(tmpdir(), "coord-grok-launcher-"));
    roots.push(root);
    const paths = issueRuntimePaths(join(root, "runtime"), 1, join(root, "completes"));
    const agents = ["claude", "cursor"].map((id) => ({ id, root: join(root, id), launcher: `start-${id}.sh`, delivery: "both" as const,
      ...(id === "cursor" ? { model: "grok-build" } : {}) }));
    for (const agent of agents) { mkdirSync(agent.root); writeFileSync(join(agent.root, agent.launcher), "#!/bin/sh\n", { mode: 0o700 }); }
    const stale = join(agents[1]!.root, "start-cursor.sh");
    writeFileSync(stale, '#!/bin/bash\nlauncher_environment "cursor" "agent"\n');
    expect(() => resolveAgentLauncher(agents[1]!)).toThrow(/Outdated Grok launcher .*coord install/);
    writeFileSync(stale, "#!/bin/bash\n# coord-grok-launcher-v1\n");
    const calls: string[] = [];
    const prepared: string[] = [];
    const controller = new TmuxController(async (args) => {
      calls.push(args.join(" "));
      return args[0] === "has-session" ? { exitCode: 1, stdout: "", stderr: "" } : ok();
    }, null, null, null, noopSleep);
    await controller.startSession(1, agents, undefined, { paths, prepare: async (agent) => { prepared.push(agent.id); } }).catch(() => undefined);
    const launches = calls.filter((call) => call.includes("start-claude.sh") || call.includes("start-cursor.sh"));
    expect(launches.filter((call) => call.includes("COORD_GROK_"))).toEqual([expect.stringContaining("start-cursor.sh")]);
    const grok = launches.find((call) => call.includes("start-cursor.sh"))!;
    expect(grok).toContain(`COORD_GROK_RUNTIME=${paths.coordRoot}`);
    expect(grok).toContain(`COORD_GROK_COMPLETE=${join(paths.completesIssueRoot, "cursor")}`);
    expect(grok).toMatch(/--model'? '?grok-build/);
  });

  it("checks a missing or dead Grok pane before restarting any other agent, and leaves a live one alone", async () => {
    const root = mkdtempSync(join(tmpdir(), "coord-grok-repair-"));
    roots.push(root);
    const paths = issueRuntimePaths(join(root, "runtime"), 1, join(root, "completes"));
    const agents = ["claude", "grok"].map((id) => ({ id, root: join(root, id), launcher: `start-${id}.sh`, delivery: "both" as const }));
    for (const agent of agents) { mkdirSync(agent.root); writeFileSync(join(agent.root, agent.launcher), "#!/bin/sh\n# coord-grok-launcher-v1\n", { mode: 0o700 }); }
    const repair = async (grokPaneState: string | null) => {
      const started: string[] = [];
      const prepare = vi.fn(async () => { throw new Error("Grok host missing"); });
      const controller = new TmuxController(async (args) => {
        if (args[0] === "has-session" && grokPaneState === null) return { exitCode: 1, stdout: "", stderr: "missing" };
        if (args[0] === "list-windows") return ok(grokPaneState === null ? "control\n" : "control\nclaude\ngrok\n");
        if (args[0] === "display-message") return ok(args.join(" ").includes(":grok") ? grokPaneState ?? "" : "1\t\t0\t0");
        for (const command of commandsIn(args)) {
          if (["respawn-pane", "new-window", "new-session"].includes(command[0]!)) started.push(command.join(" "));
        }
        return ok();
      }, null, null, null, noopSleep);
      const error = await controller.ensureSession(1, agents, undefined, undefined, { paths, prepare }).then(() => null, (reason: Error) => reason.message);
      return { error, started, prepared: prepare.mock.calls.length };
    };
    expect(await repair(null)).toEqual({ error: "Grok host missing", started: [], prepared: 1 });
    expect(await repair("1\t\t0\t0")).toEqual({ error: "Grok host missing", started: [], prepared: 1 });
    const live = await repair("0\tagent-host-2.0.\t0\t0");
    expect(live.prepared).toBe(0);
    expect(live.started.some((command) => command.includes("start-claude.sh"))).toBe(true);
    expect(live.started.some((command) => command.includes("start-grok.sh"))).toBe(false);
  });

  it("confines executable launchers to the real agent clone", () => {
    const root = mkdtempSync(join(tmpdir(), "coord-launcher-"));
    roots.push(root);
    const clone = join(root, "clone");
    mkdirSync(clone);
    const launcher = join(clone, "start-codex.sh");
    writeFileSync(launcher, "#!/bin/sh\n", { mode: 0o700 });
    const base = { id: "codex", root: clone, launcher: "start-codex.sh", delivery: "pull" as const };
    expect(resolveAgentLauncher(base)).toBe(launcher);
    expect(() => resolveAgentLauncher({ ...base, launcher: "../outside.sh" })).toThrow("outside coordinator root");
    expect(() => resolveAgentLauncher({ ...base, launcher })).toThrow("must be relative");
    const outside = join(root, "outside.sh");
    writeFileSync(outside, "#!/bin/sh\n", { mode: 0o700 });
    symlinkSync(outside, join(clone, "linked.sh"));
    expect(() => resolveAgentLauncher({ ...base, launcher: "linked.sh" })).toThrow("symlink");
    const notExecutable = join(clone, "not-executable.sh");
    writeFileSync(notExecutable, "#!/bin/sh\n");
    chmodSync(notExecutable, 0o600);
    expect(() => resolveAgentLauncher({ ...base, launcher: "not-executable.sh" })).toThrow("non-executable");
  });
});

const tmuxInstalled = spawnSync("tmux", ["-V"]).status === 0;

it.each(["start", "manual", "dead-pane"])("passes OpenCode model arguments literally on %s", async (mode) => {
  const root = mkdtempSync(join(tmpdir(), "coord-opencode's launch-"));
  roots.push(root);
  const capture = join(root, "args");
  writeFileSync(join(root, "start-opencode.sh"), '#!/bin/sh\nfor arg do printf \'%s\\0\' "$arg"; done > "$CAPTURE"\n', { mode: 0o700 });
  for (const model of [undefined, "openrouter/vendor/model:free'$(touch${IFS}injected)\""]) {
    let command = "";
    const controller = new TmuxController(async (args) => {
      if (args[0] === "has-session") return { exitCode: 1, stdout: "", stderr: "" };
      if (args[0] === "list-windows") return ok(mode === "dead-pane" ? "opencode\n" : "");
      if (args[0] === "display-message") return ok("1\topencode\t0\t0");
      for (const part of commandsIn(args)) {
        if (part[0] === "respawn-pane" && part.at(-1) !== "sleep 60") command = part.at(-1)!;
      }
      return ok();
    }, "opencode-test", null, null, noopSleep);
    const agent = { id: "opencode", root, launcher: "start-opencode.sh", delivery: "pull" as const, model };
    if (mode === "start") await controller.startSession(3, [agent]);
    else await controller.ensureSession(mode === "manual" ? "manual" : 3, [agent]);
    expect(command).not.toBe("");
    const run = spawnSync("/bin/sh", ["-c", command], { cwd: root, encoding: "utf8", env: { ...process.env, CAPTURE: capture } });
    expect(run.status, run.stderr).toBe(0);
    expect(readFileSync(capture, "utf8")).toBe(model === undefined ? "" : `--model\0${model}\0`);
    expect(existsSync(join(root, "injected"))).toBe(false);
  }
});

describe("restarting a final reviewer in place", () => {
  const idle = claudePane();
  const seen = { windowId: "@1", paneId: "%1", panePid: 100, dead: false, token: null };
  const reviewer = (harnessProcess = "claude", script = "#!/bin/sh\n", id = "claude") => {
    const root = mkdtempSync(join(tmpdir(), "coord-tmux-review-"));
    roots.push(root);
    writeFileSync(join(root, "start-claude.sh"), script, { mode: 0o700 });
    return { id, root, launcher: "start-claude.sh", delivery: "both" as const, harnessProcess };
  };
  const PROCESS = { claude: "claude", antigravity: "agy", codex: "codex" };
  type Vendor = keyof typeof PROCESS;
  /** Restart over scripted captures; `replaced` is true only if the process would have been killed. */
  const over = async (id: Vendor, screens: string[]) => {
    const captures = [...screens];
    let replaced = false;
    const controller = new TmuxController(async (args) => {
      if (args[0] === "display-message") return ok(`0\t${PROCESS[id]}\t0\t0\n`);
      if (args[0] === "capture-pane") return ok(captures.length > 1 ? captures.shift() : captures[0]);
      if (args.join(" ").includes("respawn-pane")) replaced = true;
      return ok("coord-restarted\n");
    }, null, null, null, noopSleep);
    const begin = vi.fn();
    const outcome = await controller.restartPane(1, reviewer(PROCESS[id], undefined, id), seen, randomUUID(), begin);
    return { ...outcome, replaced, begun: begin.mock.calls.length };
  };
  const olderAgy = (rows: string) => `Antigravity CLI\n${rows}`;
  const quoted = "⏺ Its status row reads `✻ Thinking… (3s · esc to interrupt)`:\n  ✻ Thinking… (3s · esc to interrupt)\n  Press esc to interrupt a turn.\n\n✻ Baked for 41s\n";

  it.each([
    ["claude", "a boxed prompt", claudePane()],
    ["claude", "the issue 354 status line", [
      "────────────────────────────────────────",
      "❯ ",
      "────────────────────────────────────────",
      "  Opus 5.6 · 4horsemen-claude · issue-354/claude",
      "  ctx ████░░░░░░ 44%  175.9k↑ 354↓  $12.78",
      "  5h ░░░░░░░░░░ 2% (4h53m)  7d █████░░░░░ 50% (2d14h)",
      "  ⏵⏵ auto mode on (shift+tab to cycle)"
    ].join("\n")],
    ["claude", "a question mark and branch names", claudePane("", "ready?\n  fix-enter-key · issue-1/esc · press-release · main ↑1 ↓2")],
    ["claude", "resource counts", claudePane("", "disk space: 120GB free\ntab: 3 of 5\n↓2 ↑1 main")],
    ["claude", "key names in paths", claudePane("", "feat/esc: 3 files\nfeat/enter = 1\nfeat.return: 2\nrepo · feature/y/n · main")],
    ["claude", "file extensions after key and choice names", claudePane("", "y/n.txt · press enter.log")],
    ["claude", "status rows starting with action words", claudePane("", "approve/login-flow\nallow/cors-fix\nconfirm · Opus")],
    ["claude", "a boxed prompt under an answer that quotes its status row", claudePane("", "Opus", quoted)],
    ["claude", "an unboxed dim suggestion with no row below it", `❯ ${esc}[2mTry asking${esc}[0m\n`],
    ["claude", "a boxed prompt with hidden footer", `${promptRule}\n❯ \n${promptRule}\n`],
    ["claude", "a boxed prompt with a three-row custom status", claudePane("", "/workspace   main ↑1 ↓2 · ready?\n  Thinking… 3 jobs · 42%\n  my own text")],
    ["antigravity", "a boxed prompt", agyPane()],
    ["antigravity", "a boxed prompt with hidden footer", agyPane(">", "")],
    ["antigravity", "a boxed prompt with a three-row custom status", agyPane(">", "/workspace   main ↑1 ↓2 · ready?\nThinking… 3 jobs · 42%\nmy own text")],
    ["antigravity", "its startup hint in a boxed prompt", agyPane("\u001b[94m>\u001b[m \u001b[90mAccept-edits mode: file edits auto-approved (shift+tab to cycle)\u001b[m")],
    ["codex", "a boxed prompt", boxedCodexPane()],
    ["codex", "a boxed prompt with hidden footer", markMarkerRow(`${promptRule}\n› \n${promptRule}\n`, /›/, { shape: "bar" })],
    ["codex", "a boxed prompt with a three-row custom status", markMarkerRow(`${promptRule}\n› \n${promptRule}\n/workspace   main ↑1 ↓2 · ready?\nThinking… 3 jobs · 42%\nmy own text`, /›/, { shape: "bar" })],
    ["codex", "a prompt without a box", unboxedCodexPane()]
  ] as [Vendor, string, string][])("replaces an idle %s showing %s", async (id, _name, screen) => {
    expect(await over(id, [screen])).toEqual({ status: "restarted", replaced: true, begun: 1 });
  });

  it.each([
    ["claude", "a draft in its box", claudePane("my draft")],
    ["claude", "a navigation hint", claudePane("", "↑/↓ Navigate  enter Select")],
    ["claude", "a permission question", claudePane("", "Do you want to proceed?")],
    ["claude", "bracketed keys", claudePane("", "[Enter] Accept  [Esc] Reject")],
    ["claude", "assigned keys", claudePane("", "Enter = accept, Esc = reject")],
    ["claude", "arrows followed by a key", claudePane("", "Use ↑/↓ then Enter")],
    ["claude", "plain answers", claudePane("", "Continue?\n  Yes\n  No")],
    ...[
      "Continue?\nYes, continue\nNo, go back", "Delete it?\nNo, keep it", "Continue?\nYes   No", "Continue?\nCancel. Go back",
      "Run this command?\nRun once\nSkip\nEnter to run", "Enter to close", "Return to retry", "Space to toggle",
      "Run this command?\nRun once\nSkip\nCtrl+Enter to confirm", "Shift+Enter to confirm",
      "Press Enter.", "To confirm, press Esc.", "Press Ctrl+C.", "Reply y/n.", "Answer yes/no. Then wait.",
      "Press ctrl+c to cancel", "↓/↑ to move", "↑/↓ to pick", "Approve", "Allow once", "y/n", "yes/no"
    ].map((dialog) => ["claude", dialog, claudePane("", dialog)]),
    ["claude", "an unmarked action and cancel", claudePane("", "Overwrite existing file?\n  Overwrite\n  Cancel")],
    ["claude", "a draft under a blank row in its box", claudePane("\nmy draft")],
    ["claude", "a draft under a blank row without a box", "❯ \nmy draft\n"],
    ["claude", "that draft above a footer", "❯ \nmy draft\n-- INSERT --\n"],
    ["claude", "a draft that continues after a footer", "❯ \n-- INSERT --\nmy draft\n"],
    ["claude", "a draft ending in a lone marker", "❯ \nmy draft\n❯ \n-- INSERT --\n", 'its prompt holds text on line 2: "my draft"'],
    ["claude", "a blank prompt without a box", "❯ \n-- INSERT --\n"],
    ["claude", "an unboxed dim suggestion with a row below it", `❯ ${esc}[2mTry asking${esc}[0m\n  custom status\n`],
    ["claude", "a running turn above its box", claudePane("", "Opus", "✻ Thinking… (3s · esc to interrupt)\n  ⎿ Tip: use /clear"), "its screen shows a running turn"],
    ["claude", "a key instruction in its footer", claudePane("", "Opus · esc to interrupt")],
    ["claude", "a running turn that shows only its timer", "✽ Reading files (12s · 1.2k tokens)\n\n❯ \n-- INSERT --\n", "its screen shows a running turn"],
    ["antigravity", "a blank prompt without a box", promptFor("antigravity")],
    ["antigravity", "a draft in its box", agyPane("> my draft")],
    ["antigravity", "a draft under a blank row in its box", agyPane(">\nmy draft")],
    ["antigravity", "a running turn", agyPane(">", undefined, "⣷ Reading file...")],
    ["antigravity", "a dialog", agyPane(">", "Allow this command? (y/n)")],
    ["antigravity", "a draft in the older layout", olderAgy("> my draft\n? for shortcuts · Gemini\n")],
    ["antigravity", "a draft under a blank row in the older layout", olderAgy("> \nmy draft\n? for shortcuts · Gemini\n")],
    ["antigravity", "a draft after the older footer", olderAgy("> \n? for shortcuts · Gemini\nmy draft\n")],
    ["antigravity", "a dialog in the older layout", olderAgy("> \n? for shortcuts · Gemini\nAllow this command? (y/n)\n")],
    ["antigravity", "a running turn in the older layout", "⣷ Reading file...\n> \n? for shortcuts · Gemini\n"],
    ["codex", "a draft in its box", boxedCodexPane("my draft")],
    ["claude", "a question below its box", claudePane("", "Allow this command? (y/n)")],
    ["claude", "a choice below its box", claudePane("", "Enter to confirm · Esc to cancel")],
    ["claude", "a draft that equals a footer", "❯ \n-- INSERT --\n-- INSERT --\n"],
    ["antigravity", "a draft that equals the older footer", olderAgy("> \n? for shortcuts · Gemini\n? for shortcuts · Gemini\n")],
    ["antigravity", "a draft that starts like the older footer", olderAgy("> \n? for shortcuts · Gemini should be faster\n? for shortcuts · Gemini\n")],
    ["codex", "a draft under a blank row", unboxedCodexPane("\nmy draft")],
    ["codex", "a draft that starts like a footer", unboxedCodexPane("\n  Context 87% left in the source, add this to my report")],
    ["codex", "a draft that starts like the other footer", unboxedCodexPane("\n  ? for shortcuts should be documented")],
    ["codex", "a draft that equals a footer", unboxedCodexPane("\n  ? for shortcuts")],
    ["codex", "a boxed draft that starts like a footer", boxedCodexPane("\n  Context 87% left in the source")],
    ["codex", "a dialog below an unboxed prompt", `${unboxedCodexPane()}\nPress Enter to confirm`],
    ["codex", "a dialog below its box", `${boxedCodexPane()}\n  Allow this command? (y/n)`],
    ["codex", "a running turn", `• Working (2s • esc to interrupt)\n${boxedCodexPane()}`]
  ] as [Vendor, string, string, string?][])("keeps a %s process showing %s, on either look", async (id, _name, screen, reason) => {
    const empty = { claude: claudePane(), antigravity: agyPane(), codex: boxedCodexPane() }[id];
    for (const screens of [[screen], [empty, screen]]) {
      expect(await over(id, screens)).toEqual({ status: "deferred", reason: reason ?? expect.any(String), replaced: false, begun: 0 });
    }
  });

  it.each([
    ["claude", claudePane("", `${esc}[1m↑/↓ Navigate  enter Select${esc}[0m`), '"↑/↓ Navigate  enter Select"'],
    ["claude", claudePane(`Bearer\t${"a".repeat(60)}`), 'line 1: "❯ Bearer [redacted]"'],
    ["claude", claudePane(`\n  my secret ${"a".repeat(60)}`), 'line 2: "my secret [redacted]"'],
    ["claude", claudePane("\n  foo\u0007bar"), 'line 2: "foo bar"'],
    ["claude", claudePane(`\n  ${"a".repeat(39)}🚀tail`), `line 2: "${"a".repeat(39)}🚀"`],
    ["claude", claudePane("", `Enter to run ${"x ".repeat(53)}🚀tail`), `"Enter to run ${"x ".repeat(53)}🚀"`],
    ["claude", claudePane("\n  next row"), 'line 2: "next row"'],
    ["claude", claudePane(`\n  ${"x ".repeat(30)}`), `line 2: "${"x ".repeat(20)}"`],
    ["claude", claudePane("", "Opus", "Workspace Trust Required"), 'trust-dialog): "Workspace Trust Required"'],
    ["claude", claudePane("", "Opus", "Usage limit reached · please wait"), '"Usage limit reached · please wait"'],
    ["antigravity", agyPane(">", "Allow this command? (y/n)"), '"Allow this command? (y/n)"'],
    ["antigravity", olderAgy("> my draft\n? for shortcuts · Gemini\n"), 'line 1: "> my draft"'],
    ["antigravity", olderAgy("> \nmy draft\n> \n? for shortcuts · Gemini\n"), 'line 2: "my draft"'],
    ["antigravity", agyPane(">", undefined, "Verifying your account"), 'antigravity-verify-overlay): "Verifying your account"'],
    ["codex", boxedCodexPane() + "\nAllow this command? (y/n)", '"Allow this command? (y/n)"']
  ] as [Vendor, string, string][])("quotes the blocking %s row on either capture (case %#)", async (id, screen, quote) => {
    const empty = { claude: claudePane(), antigravity: agyPane(), codex: boxedCodexPane() }[id];
    for (const screens of [[screen], [empty, screen]]) {
      expect(await over(id, screens)).toEqual({ status: "deferred", reason: expect.stringContaining(quote), replaced: false, begun: 0 });
    }
  });

  it.each([
    ["an owner prompt between captures", { screens: [idle, "❯ wait, one question\nauto mode on\n"] }],
    ["a multiline draft", { screens: ["❯ first line\n  second line\nauto mode on\n"] }],
    ["a running turn", { screens: ["✻ Thinking… (3s · esc to interrupt)\n❯ \nauto mode on\n"] }],
    ["an unreadable screen", { screens: [""] }],
    ["copy mode", { display: ok("0\tclaude\t1\t0\n") }],
    ["copy mode under another mode", { display: ok("0\tclaude\t2\t0\n") }],
    ["a truncated inspection", { display: ok("0\tclaude") }],
    ["an inspection without its last field", { display: ok("0\tclaude\t0\n") }],
    ["a malformed inspection", { display: ok("0\tclaude\t\t0\n") }],
    ["another foreground program", { display: ok("0\tvim\t0\t0\n") }],
    ["a failed inspection", { display: { exitCode: 1, stdout: "", stderr: "no server" } }]
  ] as [string, { screens?: string[]; display?: TmuxResult }][])("does not touch the process during %s", async (_name, { screens = [idle], display = ok("0\tclaude\t0\t0\n") }) => {
    const calls: string[][] = [];
    const captures = [...screens];
    const controller = new TmuxController(async (args) => {
      calls.push([...args]);
      if (args[0] === "display-message") return display;
      return ok(args[0] === "capture-pane" ? captures.length > 1 ? captures.shift() : captures[0] : "");
    }, null, null, null, noopSleep);
    const begin = vi.fn();
    expect(await controller.restartPane(1, reviewer(), seen, randomUUID(), begin)).toMatchObject({ status: "deferred" });
    expect(begin).not.toHaveBeenCalled();
    expect(calls.map((args) => args[0]).filter((name) => name !== "display-message" && name !== "capture-pane")).toEqual([]);
  });

  it.each([
    ["fails", { exitCode: 1, stdout: "", stderr: "lost server" }], ["reports an incomplete exit", ok("1\tclaude")], ["reports only an exit", ok("1\n")]
  ])("leaves a pane alone when an inspection %s and the next one finds it alive", async (_name, first) => {
    const calls: string[][] = [];
    let failed = false;
    const controller = new TmuxController(async (args) => {
      calls.push([...args]);
      if (args[0] === "list-windows") return ok("claude\n");
      if (args[0] !== "display-message") return ok();
      if (failed) return ok("0\tclaude\t0\t0\n");
      failed = true;
      return first;
    }, null, null, null, noopSleep);
    await controller.ensureSession(1, [reviewer()]);
    expect(calls.flat()).not.toContain("respawn-pane");
  });

  it.each(["owner draft", "unknown suggestion", "different process", "changed input", "complete"])("checks Antigravity's launch and prompt at each review key (%s)", async (change) => {
    const token = randomUUID();
    const action = randomUUID();
    const digest = "d".repeat(64);
    const message = renderNudgeText("/action", action, digest);
    const keys: string[] = [];
    const controller = new TmuxController(async (args) => {
      if (args[0] === "display-message") {
        const pid = keys.length && change === "different process" ? 102 : 101;
        return ok(args.includes("-p") && args.at(-1)?.includes("@coord-launch")
          ? `0:${pid}:@1:%1:${token}.101:${args[args.indexOf("-t") + 1]}\n` : "0\tagy\t0\t0\n");
      }
      if (args[0] === "capture-pane") return ok(agyPane(change === "owner draft" ? "> draft"
        : change === "unknown suggestion" && keys.length < 2 ? keys.length ? ">" : "> Try asking about your code"
        : keys.length ? `> ${message}${change === "changed input" ? " extra" : ""}` : ">"));
      if (args[0] === "if-shell") {
        expect(args[4]).toContain(token);
        keys.push(args.at(-1)!.includes(message) ? "text" : args.at(-1)!.includes("Space") ? "Space" : "Enter");
        return ok("coord-sent");
      }
      throw new Error("unguarded send");
    }, null, null, null, noopSleep);
    const reserve = vi.fn();
    const result = await controller.nudge(1, reviewer("agy", undefined, "antigravity"), "/action", undefined,
      action, digest, reserve, { review: { ...seen, token } });
    expect(keys).toEqual(change === "complete" ? ["text", "Enter"] : change === "owner draft" ? ["Space"]
      : change === "unknown suggestion" ? ["Space", "text", "Enter"] : ["text"]);
    expect(result.stage).toBe(change === "complete" || change === "unknown suggestion" ? "complete" : change === "owner draft" ? "prompt" : "mid-send");
    expect(reserve).toHaveBeenCalledTimes(change === "owner draft" ? 0 : 1);
  });

  it.each([["pane-unknown", "prompt"], ["foreground-mismatch", "gate"]])("reports %s without a charge when a review pane changes before the Space test", async (reason, stage) => {
    let keys = 0;
    const controller = new TmuxController(async (args) => {
      if (args[0] === "display-message") return ok(`0\t${reason === "pane-unknown" ? "agy" : "bash"}\t0\t0\n`);
      if (args[0] === "capture-pane") return ok(agyPane("> Try asking about your code"));
      if (args[0] !== "if-shell") throw new Error("unguarded send");
      keys += 1;
      return ok(); // tmux found another pane and typed nothing.
    }, null, null, null, noopSleep);
    const reserve = vi.fn();
    // With no process configured, only the review requires the vendor's own.
    const agent = { ...reviewer("agy", undefined, "antigravity"), harnessProcess: undefined };
    for (let polls = 1; polls <= 2; polls += 1) {
      expect(await controller.nudge(1, agent, "/action", undefined, randomUUID(), "d".repeat(64), reserve,
        { review: { ...seen, token: randomUUID() } })).toMatchObject({ status: "busy", reason, stage });
      // The text was not tested, so the next poll tries again.
      expect(keys).toBe(reason === "pane-unknown" ? polls : 0);
    }
    expect(reserve).not.toHaveBeenCalled();
  });

  it.skipIf(!tmuxInstalled)("types owner text exactly, through tmux's option and command parsing", async () => {
    const root = mkdtempSync(join(tmpdir(), "coord-literal-"));
    const servers = tmuxServers();
    const runner = servers.runner("main");
    const controller = new TmuxController(runner, null, null, null, noopSleep);
    const texts = ["-foo", "foo;", "- both\\;", ";"];
    try {
      // Muse is sent as one tmux batch, Antigravity key by key, and a reviewer through a guarded command string.
      for (const [id, reviewed] of [["muse", false], ["antigravity", false], ["antigravity", true]] as const) {
        const target = controller.target(1, id), got = join(root, `${id}-${reviewed}`);
        const [session, window] = target.split(":") as [string, string];
        expect((await runner(["new-session", "-d", "-s", session, "-n", window.replace(/\.\d+$/, ""), `cat > '${got}'`])).exitCode).toBe(0);
        await expect.poll(() => existsSync(got)).toBe(true);
        let review: { windowId: string; paneId: string; panePid: number; dead: boolean; token: string } | undefined;
        if (reviewed) {
          const pane = (await controller.identifyPane(target))!, token = randomUUID();
          await runner(["set-option", "-p", "-t", target, "@coord-launch", `${token}.${pane.panePid}`]);
          review = { ...pane, token };
        }
        for (const text of texts) {
          expect(await controller.remind(1, { id, root, launcher: "x", delivery: "both" }, text, undefined, undefined, review)).toMatchObject({ status: "sent" });
        }
        await expect.poll(() => readFileSync(got, "utf8")).toBe(texts.map((text) => `${text}\n`).join(""));
        await runner(["kill-session", "-t", session]);
      }
    } finally { await servers.stop(); rmSync(root, { recursive: true, force: true }); }
  });

  it.skipIf(!tmuxInstalled)("scopes Antigravity's review token to the respawned process, even in the same pane", async () => {
    const agent = reviewer("sleep", "#!/bin/sh\nprintf '────────\\n> \\n────────\\n\\033[2;3H'\nprintf '%s' \"$COORD_REVIEW_LAUNCH\" > launch\nexec sleep 60\n", "antigravity");
    const servers = tmuxServers();
    const runner = servers.runner("main");
    const controller = new TmuxController(runner, null, null, null, noopSleep, "grp", null);
    const target = controller.target(3, agent.id);
    const launch = join(agent.root, "launch");
    const token = randomUUID();
    try {
      await controller.startSession(3, [agent]);
      await expect.poll(() => existsSync(launch) && readFileSync(launch, "utf8")).toBe("");
      const first = (await controller.identifyPane(target))!;
      expect(await controller.restartPane(3, agent, first, token, () => undefined)).toEqual({ status: "restarted" });
      await expect.poll(() => readFileSync(launch, "utf8")).toBe(token);
      expect(await controller.identifyPane(target)).toMatchObject({ token });
      expect((await runner(["respawn-pane", "-k", "-t", target, join(agent.root, agent.launcher)])).exitCode).toBe(0);
      await expect.poll(() => readFileSync(launch, "utf8")).toBe("");
      expect(await controller.identifyPane(target)).toMatchObject({ token: null });
    } finally { await servers.stop(); }
  });

  it.skipIf(!tmuxInstalled)("replaces exactly the process it saw, live or dead, in the same pane with a new log", async () => {
    const agent = reviewer("sleep", "#!/bin/sh\nprintf '────────\\n❯ \\n────────\\nauto mode on\\n\\033[2;3H'\nexec sleep 60\n");
    const servers = tmuxServers();
    const main = servers.runner("main");
    let failLaunch = false;
    const runner: TmuxRunner = (args, input) => {
      const sent = failLaunch && args[0] === "if-shell" ? args.map((arg) => {
        // Only the final respawn names a missing window; tmux has already run what precedes it.
        const at = arg.lastIndexOf("respawn-pane");
        return at < 0 ? arg : arg.slice(0, at) + arg.slice(at).replace(target, `${target}-missing`);
      }) : args;
      return main(sent, input);
    };
    const controller = new TmuxController(runner, null, null, null, undefined, "grp", null);
    const logs = join(agent.root, "logs");
    const target = controller.target(3, agent.id);
    const pane = async () => (await controller.identifyPane(target))!;
    const shown = () => expect.poll(async () => (await controller.capturePane(target)).includes("auto mode on") &&
      (await controller.inspectPane(target)).foreground === "sleep", { timeout: 5000 }).toBe(true);
    const restart = (from: Awaited<ReturnType<typeof pane>>, token: string) => controller.restartPane(3, agent, from, token, () => undefined, logs);
    try {
      await controller.startSession(3, [agent], () => logs);
      await shown();
      const first = await pane();
      // A launch that fails part-way leaves no mark, so recovery can tell that nothing was replaced.
      failLaunch = true;
      expect(await restart(first, randomUUID())).toMatchObject({ status: "deferred", reason: expect.stringContaining("refused the restart") });
      failLaunch = false;
      expect(await pane()).toEqual(first);
      const token = randomUUID();
      expect(await restart(first, token)).toEqual({ status: "restarted" });
      const second = await pane();
      expect(second).toMatchObject({ windowId: first.windowId, paneId: first.paneId, dead: false, token });
      expect(second.panePid).not.toBe(first.panePid);
      await shown();
      // What was seen before is gone, so the same request changes nothing.
      expect(await restart(first, randomUUID())).toMatchObject({ status: "deferred", reason: "its terminal process changed during the restart" });
      expect(await pane()).toEqual(second);
      process.kill(second.panePid, "SIGKILL");
      await expect.poll(async () => (await pane()).dead, { timeout: 5000 }).toBe(true);
      expect(await restart(await pane(), randomUUID())).toEqual({ status: "restarted" });
      expect(await pane()).toMatchObject({ windowId: first.windowId, paneId: first.paneId, dead: false });
      // Three launches, and the failed one, which had already opened its log.
      expect(readdirSync(logs).filter((name) => name.endsWith(".log"))).toHaveLength(4);
      expect(await controller.identifyPane(controller.target(3, "missing"))).toBeNull();
    } finally { await servers.stop(); }
  });
});

it("flushes partial terminal chunks and keeps bytes ordered between timestamp prefixes", async () => {
  const root = mkdtempSync(join(tmpdir(), "coord-log-chunks-"));
  roots.push(root);
  writeFileSync(join(root, "start-claude.sh"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  let pipe = "";
  const controller = new TmuxController(async (args) => {
    if (args[0] === "has-session") return { exitCode: 1, stdout: "", stderr: "" };
    for (const command of commandsIn(args)) {
      if (command[0] === "pipe-pane") pipe = command.at(-1)!;
    }
    return ok();
  }, null, null, null, noopSleep);
  const logs = join(root, "logs");
  await controller.startSession(3, [{ id: "claude", root, launcher: "start-claude.sh", delivery: "both" }], () => logs);
  // Exercise the actual recorder command after tmux's quoting expansion. The
  // isolated tmux test below checks that expansion through the real server.
  const child = spawn("/bin/sh", ["-c", pipe.replaceAll("%%", "%").replaceAll("##", "#")]);
  const closed = new Promise<number | null>((resolveClose) => child.on("close", resolveClose));
  const output = () => readFileSync(join(logs, readdirSync(logs)[0]!), "utf8");
  try {
    child.stdin.write("prompt without newline");
    await expect.poll(output).toMatch(/\.\d{3}Z prompt without newline$/);
    child.stdin.write(" continued\r\nnext\n\n\u001b[2J");
    child.stdin.end();
    expect(await closed).toBe(0);
    const recorded = output();
    const stamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z /gm;
    expect(recorded.match(stamp)).toHaveLength(4);
    expect(recorded.replace(stamp, "")).toBe("prompt without newline continued\r\nnext\n\n\u001b[2J");
  } finally {
    child.kill();
  }
});

const pause = (ms: number) => new Promise<void>((resolvePause) => setTimeout(resolvePause, ms));

/**
 * Terminal.app stand-in: one PTY per tab on a second tmux server. The text from
 * the real AppleScript is typed before the tab's shell starts reading, which is
 * when the terminal driver truncates long lines.
 */
const slowShellTabs = (root: string, socket: string, terminal: TmuxRunner) => {
  const bin = join(root, "bin");
  mkdirSync(bin);
  const tmux = spawnSync("/bin/sh", ["-c", "command -v tmux"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(join(bin, "tmux"), `#!/bin/sh\nexec '${tmux}' -S '${socket}' -f /dev/null "$@"\n`, { mode: 0o700 });
  let tabs = 0;
  /** Run a printed command the way an owner's ready shell would. */
  const paste = async (command: string): Promise<string> => {
    const tab = `paste-${++tabs}`;
    await terminal(["new-session", "-d", "-x", "80", "-y", "24", "-s", tab,
      "env", "-u", "TMUX", "-u", "TMUX_PANE", "TERM=xterm-256color", `PATH=${bin}:${process.env.PATH ?? ""}`, "/bin/sh", "-c", command]);
    return tab;
  };
  const open = async (launch: OwnerTerminalLaunch, type = true): Promise<string> => {
    const typed = /do script "(.*)"$/m.exec(ownerTerminalOpenAppleScript(launch))![1]!.replace(/\\(.)/g, "$1");
    const tab = `${launch.agentId}-${++tabs}`;
    // The shell starts only after the whole line is typed, however slow this machine is.
    const typedGate = join(root, `typed-${tabs}`);
    const opened = await terminal(["new-session", "-d", "-x", "80", "-y", "24", "-s", tab, "-P", "-F", "#{pane_tty}",
      `while [ ! -f '${typedGate}' ]; do sleep 0.02; done; exec env -u TMUX -u TMUX_PANE TERM=xterm-256color PATH='${bin}':"$PATH" /bin/sh -i`]);
    expect(opened.exitCode, opened.stderr).toBe(0);
    if (type) await terminal(["send-keys", "-l", "-t", `=${tab}:`, typed, ";", "send-keys", "-t", `=${tab}:`, "Enter"]);
    writeFileSync(typedGate, "");
    return opened.stdout.trim();
  };
  return { open, paste };
};

/** Isolated servers for real owner views: coord's own and the one that stands in for Terminal.app. */
const realOwnerViews = (locale: NodeJS.ProcessEnv = {}) => {
  const root = mkdtempSync(join(tmpdir(), "coord-tmux-open-"));
  roots.push(root);
  const env: NodeJS.ProcessEnv = { ...process.env, ...locale };
  delete env.TMUX;
  delete env.TMUX_PANE;
  const servers = tmuxServers();
  const runner = servers.runner("main", env);
  const terminal = servers.runner("pty", env);
  const agents = ["claude", "antigravity"].map((id) => {
    writeFileSync(join(root, `start-${id}.sh`), "#!/bin/sh\nexec sleep 60\n", { mode: 0o700 });
    return { id, root, launcher: `start-${id}.sh`, delivery: "both" as const };
  });
  const lines = async (...args: string[]) => (await runner(args)).stdout.trim().split("\n").sort();
  return {
    runner, terminal, agents, lines, tabs: slowShellTabs(root, servers.path("main"), terminal),
    clients: () => lines("list-clients", "-F", "#{client_tty} #{session_name} #{window_name}"),
    panes: (session: string) => lines("list-panes", "-s", "-t", `=${session}:`, "-F", "#{pane_id} #{pane_pid}"),
    stop: servers.stop
  };
};

it("keeps browser fallback on the selected socket with its own unprivileged link", () => {
  const command = agentClientManualCommand("coord-9", "codex", "xterm", "/private/tmp/one server");
  expect(command).toContain("coord-9-_fallback-codex");
  expect(command).not.toMatch(/_xterm|pbcopy|COORD_COPY_TO_CLIPBOARD 1/);
  expect(command.match(/tmux -S '\/private\/tmp\/one server'/g)).toHaveLength(5);
  expect(command).toContain("'set-environment' '-r'");
});

describe.skipIf(!tmuxInstalled)("isolated tmux exit diagnostics", () => {
  it("identifies the browser target and prints socket-bound fallback commands under LC_ALL=C", async () => {
    const { runner, agents, stop } = realOwnerViews({ LC_ALL: "C" });
    const batch = vi.fn(async () => agents.map(agent => agent.id));
    const browser = new TmuxController(runner, null, null, null, noopSleep, "grp", null, null, "xterm", batch);
    try {
      await browser.ensureSession(9, agents);
      expect(await browser.confirmLaunch(9)).toEqual([]);
      const pane = await browser.inspectPane("coord-9:claude");
      expect(pane.alive).toBe(true);
      expect(pane.unknown).toBeUndefined();
      const result = await browser.openOwnerAgentClients(9, agents);
      expect(batch).toHaveBeenCalledOnce();
      const primary = await browser.primaryIdentity(9);
      expect(primary).toMatchObject({ session: "coord-9", id: expect.stringMatching(/^\$\d+$/),
        created: expect.stringMatching(/^\d+$/), server: expect.stringMatching(/^\d+$/), socket: expect.stringMatching(/^\//) });
      expect(result).toMatchObject({ status: "failed",
        commands: agents.map(agent => agentClientManualCommand("coord-9", agent.id, "xterm", primary.socket)) });
    } finally { await stop(); }
  });

  it("handles colons in window names and stops recovery if another client attaches", async () => {
    const { runner, agents, tabs, clients, stop } = realOwnerViews();
    const claude = agents.slice(0, 1);
    const link = "=coord-9-_xterm-claude:";
    let attachDuringRestore = false;
    const browser = new TmuxController(async (args, ...rest) => {
      if (args[0] === "if-shell") {
        expect(args.join(" ")).not.toContain("#{L:"); // Unavailable on tmux 3.2 and 3.3.
        if (attachDuringRestore) {
          await tabs.open(browser.agentAttachLaunches(9, claude)[0]!);
          await expect.poll(clients).toHaveLength(2);
        }
      }
      return runner(args, ...rest);
    }, null, launch => tabs.open(launch), null, pause, "grp", null, null, "xterm");
    try {
      await browser.ensureSession(9, claude);
      expect(await browser.openOwnerAgentClients(9, claude)).toEqual({ status: "opened", count: 1 });
      const primary = await browser.primaryIdentity(9);
      const pid = Number((await runner(["list-clients", "-F", "#{client_pid}"])).stdout);
      const pane = (await runner(["display-message", "-p", "-t", link, "#{pane_id}"])).stdout.trim();
      const check = (restore: boolean) => browser.checkBrowserView(primary, pid, pane, restore, () => undefined);
      expect((await runner(["new-window", "-t", link, "-n", "claude:logs", "cat"])).exitCode).toBe(0);
      expect(await check(false)).toBe(false);
      await expect(browser.checkBrowserView(primary, pid + 1, pane, true, () => undefined)).rejects.toThrow("Viewer changed");
      expect(await check(true)).toBe(true);
      expect(await check(false)).toBe(true);

      expect((await runner(["select-window", "-t", link + "=control"])).exitCode).toBe(0);
      attachDuringRestore = true;
      await expect(check(true)).rejects.toThrow("Viewer changed");
      expect(await clients()).toEqual([expect.stringMatching(/ control$/), expect.stringMatching(/ control$/)]);
    } finally { await stop(); }
  });

  it("keeps Terminal and browser selections independent, even across primary repair", async () => {
    const { runner, terminal: screen, agents, tabs, clients, stop } = realOwnerViews();
    const terminal = new TmuxController(runner, null, launch => tabs.open(launch, true), null, pause, "grp", null, null);
    const browser = new TmuxController(runner, null, launch => tabs.open(launch, true), null, pause, "grp", null, null, "xterm");
    try {
      await terminal.ensureSession(9, agents);
      expect((await terminal.openOwnerAgentClients(9, agents)).status).toBe("opened");
      await runner(["select-window", "-t", "=coord-9-claude:=antigravity"]);
      await browser.ensureSession(9, agents);
      // A pane's default title is the machine name; a long one would push windows out of the ordinary bar.
      for (const { id } of agents) {
        expect((await runner(["select-pane", "-t", `=coord-9:=${id}`, "-T", "Task title"])).exitCode).toBe(0);
      }
      expect((await browser.openOwnerAgentClients(9, agents)).status).toBe("opened");

      const host = (await runner(["display-message", "-p", "#{host_short}"])).stdout.trim();
      const bar = async (tab: string) =>
        (await screen(["capture-pane", "-p", "-t", `=${tab}:`])).stdout.trimEnd().split("\n").at(-1);
      const expectBrowserBars = async () => {
        // slowShellTabs numbers the two Terminal tabs first, then the browser tabs.
        for (const tab of ["claude-3", "antigravity-4"]) {
          await expect.poll(async () => (await bar(tab))?.match(/^(\S+) \d{2}:\d{2} \d{2}-\S+-\d{2}$/)?.[1],
            { timeout: 4000 }).toBe(host);
        }
      };
      await expectBrowserBars();
      await terminal.ensureSession(9, agents);
      expect(await clients()).toEqual(expect.arrayContaining([expect.stringContaining("coord-9-claude antigravity"),
        expect.stringContaining("coord-9-_xterm-claude claude")]));
      const { socket } = await browser.primaryIdentity(9);
      const fallback = await tabs.paste(agentClientManualCommand("coord-9", "claude", "xterm", socket));
      await expect.poll(clients).toEqual(expect.arrayContaining([expect.stringContaining("coord-9-_fallback-claude claude")]));
      const hooks = async (link: string) => (await runner(["show-hooks", "-t", "=" + link + ":"])).stdout;
      expect(await hooks("coord-9-_fallback-claude")).not.toContain("after-select-window[275]");
      expect(await hooks("coord-9-claude")).toContain("after-select-window[275]");
      expect(await hooks("coord-9-_xterm-claude")).not.toContain("after-select-window[275]");
      expect((await runner(["show-environment", "-t", "=coord-9-_xterm-claude", "COORD_COPY_TO_CLIPBOARD"])).stdout.trim())
        .toBe("-COORD_COPY_TO_CLIPBOARD");

      // Simulate an attached browser link created before the upgrade.
      expect((await runner(["set-option", "-u", "-t", "=coord-9-_xterm-claude:", "status-format"])).exitCode).toBe(0);
      await expect.poll(() => bar("claude-3"), { timeout: 4000 }).toContain("Task title");
      await browser.ensureSession(9, agents);
      await expectBrowserBars();
      for (const tab of ["claude-1", fallback]) {
        await expect.poll(() => bar(tab), { timeout: 4000 }).toMatch(/^\[coord-9.*0:control/);
      }
      for (const link of ["coord-9", "coord-9-claude", "coord-9-_fallback-claude"]) {
        const options = await runner(["show-options", "-t", `=${link}:`]);
        expect(options.exitCode).toBe(0);
        expect(options.stdout).not.toContain("status-format");
      }
    } finally { await stop(); }
  });
  it.each([["issue", 9, "coord-9"], ["manual", "manual", "coord-manual-grp"]] as const)(
    "attaches and recovers real %s views typed into shells that are still starting", async (kind, key, primary) => {
      // The manual case also runs without a UTF-8 locale, where tmux rewrites control characters in listings.
      const { runner, terminal, agents, lines, tabs, clients, panes: panesOf, stop } =
        realOwnerViews(kind === "manual" ? { LC_ALL: "C" } : {});
      const opened: Array<{ agentId: string; tty: string }> = [];
      // On the first issue launch, Antigravity's tab opens but never runs its command.
      let broken = kind === "issue";
      const controller = new TmuxController(runner, null, async (launch) => {
        const tty = await tabs.open(launch, !(broken && launch.agentId === "antigravity"));
        opened.push({ agentId: launch.agentId, tty });
        return tty;
      }, null, pause, "grp", (titles) => [...titles], null);
      const panes = () => panesOf(primary);
      const open = () => controller.openOwnerAgentClients(key, agents, { onlyMissing: true });
      const view = (index: number, window = opened[index]!.agentId) =>
        `${opened[index]!.tty} ${primary}-${opened[index]!.agentId} ${window}`;
      try {
        await controller.ensureSession(key, agents);
        const before = await panes();
        if (broken) {
          expect(await open()).toMatchObject({ status: "failed", error: expect.stringMatching(/^antigravity: no tmux client attached/) });
          expect(await clients()).toEqual([view(0)]);
          expect(await lines("list-sessions", "-F", "#{session_name}")).toEqual([primary, `${primary}-claude`]);
          expect((await controller.agentPlacementDiagnostics(key, agents)).at(-1)).toContain("antigravity: Terminal window");
          broken = false;
        } else {
          expect(await open()).toEqual({ status: "opened", count: 2 });
          expect(await clients()).toEqual([view(0), view(1)].sort());
          await terminal(["kill-session", "-t", "=antigravity-2"]);
          // Closing a tab removes its link.
          await expect.poll(() => lines("list-sessions", "-F", "#{session_name}")).toEqual([primary, `${primary}-claude`]);
        }
        await runner(["select-window", "-t", `=${primary}-claude:=control`]);
        await controller.ensureSession(key, agents);
        expect(await open()).toEqual({ status: "opened", count: 1 });
        expect(opened.map((tab) => tab.agentId)).toEqual(["claude", "antigravity", "antigravity"]);
        expect(await clients()).toEqual([view(0, "control"), view(2)].sort());
        expect(await open()).toEqual({ status: "already-open", count: 2 });
        const link = `=${primary}-antigravity:`;
        expect((await runner(["display-message", "-p", "-t", link, "#{mouse} #{history_limit} #{key-table}"])).stdout)
          .toMatch(/^1 50000 coord-wheel-/);
        expect((await runner(["show-hooks", "-t", link])).stdout).toContain("after-select-window[275]");
        expect(await panes()).toEqual(before);
      } finally {
        await stop();
      }
    });

  it("starts and repairs only the exact session, and never a second set of agents", async () => {
    const { runner, agents, lines, tabs, clients, panes, stop } = realOwnerViews();
    const controller = new TmuxController(runner, null, (launch) => tabs.open(launch), null, pause, null, null, null);
    const sibling = async () => [await lines("show-options", "-t", "=coord-70:"), await lines("show-environment", "-t", "=coord-70"),
      await lines("show-options", "-w", "-t", "=coord-70:=claude"), await panes("coord-70")];
    try {
      await runner(["new-session", "-d", "-s", "coord-70", "-n", "claude"]);
      const before = await sibling();
      await controller.startSession(7, agents);
      await runner(["kill-session", "-t", "=coord-7"]);
      await controller.ensureSession(7, agents);
      expect(await lines("list-sessions", "-F", "#{session_name}")).toEqual(["coord-7", "coord-70"]);
      expect(await lines("show-environment", "-t", "=coord-7", "COORD_ISSUE")).toEqual(["COORD_ISSUE=7"]);
      expect(await sibling()).toEqual(before);

      // With no agent views, the console link alone still holds all windows.
      const original = await panes("coord-7");
      await runner(["new-session", "-d", "-s", "coord-7-control", "-t", "=coord-7"]);
      await runner(["kill-session", "-t", "=coord-7"]);
      await expect(controller.startSession(7, agents)).rejects.toThrow("already exists");
      await controller.ensureSession(7, agents);
      expect(await panes("coord-7")).toEqual(original);
      await runner(["kill-session", "-t", "=coord-7-control"]);

      // A view can outlive the primary. Its windows still run every agent.
      const claude = agents.slice(0, 1);
      expect(await controller.openOwnerAgentClients(7, claude)).toEqual({ status: "opened", count: 1 });
      const [running, views] = [await panes("coord-7"), await clients()];
      await runner(["kill-session", "-t", "=coord-7"]);
      await expect(controller.startSession(7, agents)).rejects.toThrow("already exists");
      await controller.ensureSession(7, agents);
      expect(await panes("coord-7")).toEqual(running);
      expect(await controller.openOwnerAgentClients(7, claude, { onlyMissing: true })).toEqual({ status: "already-open", count: 1 });
      expect(await clients()).toEqual(views);
    } finally {
      await stop();
    }
  });

  it("runs the printed command only for a view that is missing or idle", async () => {
    const { runner, terminal, agents, lines, tabs, clients, stop } = realOwnerViews();
    const link = "coord-9-claude";
    // The link is replaced under the same name while its tab is opening, and the tab then fails.
    const controller = new TmuxController(runner, null, async () => {
      await runner(["kill-session", "-t", `=${link}`]);
      await runner(["new-session", "-d", "-s", link, "-t", "=coord-9"]);
      throw new Error("Terminal refused");
    }, null, pause, null, null, null);
    const command = agentClientManualCommand("coord-9", "claude");
    const state = () => lines("list-sessions", "-F", "#{session_name} #{session_id} #{session_attached} #{window_name} #{destroy-unattached}");
    const attaches = async () => {
      const tab = await tabs.paste(command);
      await expect.poll(async () => (await clients()).map((line) => line.split(" ").slice(1).join(" "))).toEqual([`${link} claude`]);
      expect(await lines("show-options", "-v", "-t", `=${link}:`, "destroy-unattached")).toEqual(["on"]);
      expect((await runner(["show-hooks", "-t", `=${link}:`])).stdout).toContain("after-send-keys[275]");
      return tab;
    };
    const refuses = async () => {
      const before = await state();
      const tab = await tabs.paste(`${command}; exit`);
      await expect.poll(async () => (await terminal(["has-session", "-t", `=${tab}`])).exitCode).toBe(1);
      expect(await state()).toEqual(before);
    };
    try {
      // Keeps both servers up between the cases.
      await terminal(["new-session", "-d", "-s", "holder"]);
      await controller.ensureSession(9, agents);
      // Absent, then occupied on another window.
      const tab = await attaches();
      await runner(["select-window", "-t", `=${link}:=control`]);
      await refuses();
      await terminal(["kill-session", "-t", `=${tab}`]);
      await expect.poll(() => lines("list-sessions", "-F", "#{session_name}")).toEqual(["coord-9"]);

      // For a missing ID tmux falls back to another session, so keep an unrelated live view open.
      const sibling = await tabs.paste("tmux new-session -s sibling -n shell");
      await expect.poll(async () => (await clients()).join()).toContain(" sibling shell");
      const refused = { status: "failed", commands: [command] };
      // Cleanup acts on the link it created, not on the replacement.
      expect(await controller.openOwnerAgentClients(9, agents.slice(0, 1))).toEqual({ ...refused, error: "claude: Terminal refused" });
      expect(await lines("list-sessions", "-F", "#{session_name}")).toEqual(["coord-9", link, "sibling"]);
      // That replacement is idle. If it goes away before selection, it was not attached.
      const opener = vi.fn(async () => "/dev/ttys1");
      const vanishing = new TmuxController(async (args, ...rest) => {
        if (args[5]?.startsWith("select-window")) await runner(["kill-session", "-t", `=${link}`]);
        return runner(args, ...rest);
      }, null, opener, null, pause);
      expect(await vanishing.openOwnerAgentClients(9, agents.slice(0, 1)))
        .toEqual({ ...refused, error: `claude: tmux session ${link} disappeared while it was being prepared` });
      expect(opener).not.toHaveBeenCalled();
      expect(await lines("show-options", "-t", "=sibling:")).toEqual([""]);
      await terminal(["kill-session", "-t", `=${sibling}`]);
      await runner(["kill-session", "-t", "=sibling"]);

      // An idle link in the group can be reused.
      await runner(["new-session", "-d", "-s", link, "-t", "=coord-9"]);
      await terminal(["kill-session", "-t", `=${await attaches()}`]);
      await expect.poll(() => lines("list-sessions", "-F", "#{session_name}")).toEqual(["coord-9"]);

      // An unrelated session with the link's name, then no primary at all.
      await runner(["new-session", "-d", "-s", link, "-n", "control"]);
      await runner(["new-window", "-d", "-t", `=${link}:`, "-n", "claude"]);
      await refuses();
      await runner(["kill-session", "-t", "=coord-9"]);
      await refuses();
    } finally {
      await stop();
    }
  });

  it("reserves control independently of default-command and refuses an explicit live shell", async () => {
    const { runner, agents, stop } = realOwnerViews();
    const tmux = new TmuxController(runner, null, null, null);
    const host = () => tmux.hostConsole(9, ["sleep", "60"], {}, agents[0].root);
    try {
      await runner(["new-session", "-d", "-s", "anchor"]);
      expect((await runner(["set-option", "-g", "default-command", "exec /bin/sh -i"])).exitCode).toBe(0);
      await tmux.ensureSession(9, []);
      const pane = await host();
      expect(pane).toMatch(/^%\d+$/);
      expect((await runner(["respawn-pane", "-k", "-t", pane, "/bin/sh"])).exitCode).toBe(0);
      await expect(host()).rejects.toThrow(/control/);
    } finally { await stop(); }
  });

  it.each(["read", "script"])("leaves an existing shell running a %s in control untouched", async kind => {
    const { runner, agents, stop } = realOwnerViews();
    const tmux = new TmuxController(runner, null, null, null);
    const root = agents[0].root;
    const script = join(root, "busy.sh");
    const work = 'echo ready > ready; read -r answer; echo "$answer" > answer';
    writeFileSync(script, work);
    try {
      await runner(["new-session", "-d", "-s", "anchor"]);
      await runner(["set-option", "-g", "default-command", "exec /bin/bash --norc -i"]);
      await runner(["new-session", "-d", "-s", "coord-9", "-n", "control", "-c", root]);
      const send = (text: string) => runner(["send-keys", "-t", "coord-9:control", text, "Enter"]);
      await send(kind === "read" ? work : "bash busy.sh");
      await expect.poll(() => existsSync(join(root, "ready"))).toBe(true);
      await expect(tmux.hostConsole(9, ["false"], {}, root)).rejects.toThrow(/control/);
      await send("still-alive");
      // Shell redirection creates the file before echo writes the answer.
      const answer = join(root, "answer");
      await expect.poll(() => existsSync(answer) && readFileSync(answer, "utf8").trim()).toBe("still-alive");
    } finally { await stop(); }
  });

  it("cannot replace a pane revived between inspection and respawn", async () => {
    const { runner, agents, stop } = realOwnerViews();
    let id = "", before = "";
    const inspect = async () => (await runner(["display-message", "-p", "-t", id,
      "#{history_size}:#{remain-on-exit}:#{automatic-rename}:#{pane_current_command}"])).stdout.trim();
    const tmux = new TmuxController(async (args, input) => {
      if (args[0] === "source-file" && input?.includes("respawn-pane")) {
        id = (await runner(["display-message", "-p", "-t", "coord-9:control", "#{pane_id}"])).stdout.trim();
        expect((await runner(["respawn-pane", "-t", id, "/bin/sh", "-c", "i=0; while [ $i -lt 100 ]; do echo work; i=$((i+1)); done; exec /bin/cat"])).exitCode).toBe(0);
        await runner(["set-option", "-w", "-t", id, "remain-on-exit", "off"]);
        await runner(["set-option", "-w", "-t", id, "automatic-rename", "on"]);
        await expect.poll(inspect).toMatch(/^[1-9]\d*:.*:cat$/);
        before = await inspect();
      }
      return runner(args, input);
    }, null, null, null);
    try {
      await tmux.ensureSession(9, []);
      await expect(tmux.hostConsole(9, ["false"], {}, agents[0].root)).rejects.toThrow(/control/);
      expect(before).not.toBe("");
      expect(await inspect()).toBe(before);
    } finally { await stop(); }
  });

  it("repairs control without restarting agents and isolates the following terminal from the primary", async () => {
    const { runner, terminal, agents, clients, stop } = realOwnerViews();
    const tmux = new TmuxController(runner, null, null, null, pause, "grp", null);
    const root = agents[0].root;
    const gate = join(root, "exit");
    const input = "space 'quote' \"$HOME\" \\ #\n    line two\tend\r";
    try {
      await tmux.ensureSession(9, agents);
      const pid = async () => (await runner(["display-message", "-p", "-t", "coord-9:claude", "#{pane_pid}"])).stdout;
      const before = await pid();
      const login = join(root, "tcsh");
      if (!existsSync("/bin/tcsh")) symlinkSync("/bin/sh", login);
      expect((await runner(["set-option", "-t", "coord-9", "default-shell", existsSync("/bin/tcsh") ? "/bin/tcsh" : login])).exitCode).toBe(0);
      await runner(["kill-window", "-t", "coord-9:control"]);
      await tmux.ensureSession(9, agents);
      expect(await pid()).toBe(before);
      const script = 'require("fs").writeFileSync("received",JSON.stringify([process.env.VALUE,process.argv[1],process.env.COORD_COPY_TO_CLIPBOARD]));' +
        'setInterval(()=>{if(require("fs").existsSync("exit")) process.exit(7)},50)';
      const pane = await tmux.hostConsole(9, [process.execPath, "-e", script, input], { VALUE: input, COORD_COPY_TO_CLIPBOARD: "1" }, root);
      await expect.poll(() => existsSync(join(root, "received"))).toBe(true);
      expect(JSON.parse(readFileSync(join(root, "received"), "utf8"))).toEqual([input, input, null]);
      await expect(tmux.hostConsole(9, ["false"], {}, root)).rejects.toThrow(/control/);
      const { socket } = await tmux.primaryIdentity(9);
      const file = join(root, "follow.mjs");
      const module = join(ensureBuilt(), "../tmux.js");
      writeFileSync(file, `import { TmuxController, runTmux } from ${JSON.stringify(module)};
        const controller = new TmuxController(args => runTmux(["-S", ${JSON.stringify(socket)}, ...args]));
        await controller.followConsole(9, ${JSON.stringify(pane)});
        console.log("follower done");`);
      await terminal(["new-session", "-d", "-s", "caller", `TERM=xterm-256color '${process.execPath}' '${file}'; sleep 15`]);
      await terminal(["new-session", "-d", "-s", "primary", "env", "-u", "TMUX", "-u", "TMUX_PANE",
        "TERM=xterm-256color", "tmux", "-S", socket, "attach-session", "-t", "coord-9"]);
      await expect.poll(async () => (await clients()).length).toBe(2);
      // A delayed caller for a previous run must leave the current client alone.
      await tmux.followConsole(9, pane, () => false);
      await runner(["select-window", "-t", "coord-9:claude"]);
      expect((await clients()).join("\n")).toContain("coord-9-control control");
      writeFileSync(gate, "");
      await expect.poll(async () => (await terminal(["capture-pane", "-p", "-t", "caller"])).stdout).toContain("follower done");
      expect(await clients()).toEqual([expect.stringContaining("coord-9 claude")]);
      expect(await tmux.consoleExit(9)).toMatchObject({ code: 7 });
    } finally { await stop(); }
  });

  it("resets a lost caller's paste only when no other terminal is showing control", async () => {
    const { runner, terminal, agents, clients, stop } = realOwnerViews();
    const root = agents[0].root;
    const tmux = new TmuxController(runner, null, null, null, pause, "grp", null);
    const dist = join(ensureBuilt(), "..");
    const events = join(root, "events");
    const read = () => existsSync(events) ? readFileSync(events, "utf8") : "";
    const record = (event: string) => read().split(event).length - 1;
    try {
      await tmux.ensureSession(9, []);
      const run = join(root, "run.mjs");
      writeFileSync(run, `import { appendFileSync } from "node:fs";
        import { startInteractiveSession } from "${dist}/interactive.js";
        const log = value => appendFileSync("events", value);
        process.stdin.on("data", bytes => log(bytes));
        startInteractiveSession({input:process.stdin,output:process.stdout,signal:new AbortController().signal,
          readQuestion:()=>null, commands:{status:()=>{log("STATUS");return "ok"}},stop:()=>log("STOP")});
        log("READY");`);
      const pane = await tmux.hostConsole(9, [process.execPath, run], {}, root);
      await expect.poll(read).toContain("READY");
      const { socket } = await tmux.primaryIdentity(9);
      const follow = join(root, "follow.mjs");
      writeFileSync(follow, `import { TmuxController, runTmux } from "${dist}/tmux.js";
        const controller = new TmuxController(args => runTmux(["-S", ${JSON.stringify(socket)}, ...args]));
        await controller.followConsole(9, ${JSON.stringify(pane)});`);
      const see = async (name: string) => (await clients()).some(line => line.includes(" " + name + " control"));
      const joinConsole = async () => {
        await terminal(["new-session", "-d", "-s", "caller", `TERM=xterm-256color '${process.execPath}' '${follow}'`]);
        await expect.poll(() => see("coord-9-control")).toBe(true);
      };
      const send = async (text: string) => runner(["send-keys", "-t", pane, "-l", text]);
      const reset = "\x1b[335;0~";
      await joinConsole();
      await send("\x1b[200~partial");
      await expect.poll(read).toContain("partial");
      const before = record(reset);
      await terminal(["kill-session", "-t", "caller"]);
      await expect.poll(() => record(reset)).toBe(before + 1);
      await send("s");
      await expect.poll(read).toContain("STATUS");
      await terminal(["new-session", "-d", "-s", "plain", "env", "-u", "TMUX", "-u", "TMUX_PANE",
        "TERM=xterm-256color", "tmux", "-S", socket, "attach-session", "-t", "coord-9"]);
      await expect.poll(() => see("coord-9")).toBe(true);
      await joinConsole();
      await send("\x1b[200~outer");
      await expect.poll(read).toContain("outer");
      await terminal(["kill-session", "-t", "caller"]);
      await expect.poll(() => see("coord-9-control")).toBe(false);
      await pause(150);
      expect(record(reset)).toBe(before + 1);
      await send("q");
      await pause(50);
      await send("\x1b[201~");
      await pause(50);
      await send("s");
      await expect.poll(() => record("STATUS")).toBe(2);
      expect(read()).not.toContain("STOP");
    } finally { await stop(); }
  });

  it("keeps cleared startup output and exit details across relaunch and teardown", async () => {
    const root = mkdtempSync(join(tmpdir(), "coord-tmux-diag-"));
    roots.push(root);
    const clone = join(root, "clone");
    // A legal directory name that tmux would expand as a format if it reached pipe-pane unescaped.
    const logs = join(root, "terminal-#{pane_id}-%Y");
    mkdirSync(clone);
    const servers = tmuxServers();
    const runner = servers.runner("main", { ...process.env, LC_ALL: "C" });
    const controller = new TmuxController(runner, null, null, null, noopSleep, "grp", null);
    const agent = { id: "claude", root: clone, launcher: "start-claude.sh", delivery: "both" as const };
    const logDir = () => logs;
    const run = async (name: string, exit: string, launch: () => Promise<void>): Promise<void> => {
      // Print a startup dialogue, then wipe it from the screen the way a TUI does before exiting.
      writeFileSync(
        join(clone, "start-claude.sh"),
        `#!/bin/sh\nexec /bin/sh -c 'printf "${name} startup dialogue"; while [ ! -f "${root}/${name}.continue" ]; do sleep 0.05; done; printf "\\n\\033[?1049h\\033[2J\\033[H"; ${exit}'\n`,
        { mode: 0o700 }
      );
      await launch();
      // A live prompt must reach the log before a newline or process exit.
      await expect.poll(() => readFileSync(runLog(name), "utf8"), { timeout: 4000 })
        .toMatch(new RegExp(`\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z ${name} startup dialogue$`));
      writeFileSync(join(root, `${name}.continue`), "");
      for (let attempt = 0; attempt < 100; attempt += 1) {
        if (!(await controller.inspectPane(controller.target(3, agent.id))).alive) return;
        await pause(50);
      }
      throw new Error(`${name} run did not exit`);
    };
    const runLog = (name: string): string => {
      const file = readdirSync(logs).find((entry) => entry.endsWith(".log") && readFileSync(join(logs, entry), "utf8").includes(`${name} startup dialogue`));
      if (file === undefined) throw new Error(`no log for the ${name} run`);
      return join(logs, file);
    };
    let advertisedLog = "";
    const exitOf = (name: string) => JSON.parse(readFileSync(runLog(name).replace(/\.log$/, ".exit.json"), "utf8")) as { status: number | null; signal: string | null };
    try {
      // An inherited hook that blocks the command queue must not let a fast agent escape recording.
      await runner(["new-session", "-d", "-s", "hook-holder"]);
      const unrelated = ["display-message", "-p", "-t", "hook-holder", "#{mouse} #{history_limit} #{pane-scrollbars}"];
      const unrelatedBefore = await runner(unrelated);
      await runner(["set-hook", "-g", "after-new-window", "run-shell 'sleep 0.2'"]);
      await run("first", "exit 0", () => controller.startSession(3, [agent], logDir));
      expect((await runner(["display-message", "-p", "-t", "coord-3:claude", "#{mouse} #{history_limit}"])).stdout.trim()).toBe("1 50000");
      // A pre-upgrade linked client stays open during resume and must be repaired too.
      await runner(["new-session", "-d", "-s", "coord-3-claude", "-t", "coord-3"]);
      await runner(["set-option", "-t", "coord-3-claude", "mouse", "off"]);
      await run("second", "exit 3", () => controller.ensureSession(3, [agent], undefined, logDir));
      expect((await runner(["show-options", "-v", "-t", "coord-3-claude", "mouse"])).stdout.trim()).toBe("on");
      expect((await runner(["show-options", "-v", "-t", "coord-3-claude", "history-limit"])).stdout.trim()).toBe("50000");
      const scrollbar = await runner(["show-options", "-wqv", "-t", "=coord-3:=claude", "pane-scrollbars"]);
      if (scrollbar.stdout.trim() !== "") expect(scrollbar.stdout.trim()).toBe("on");
      expect(await runner(unrelated)).toEqual(unrelatedBefore);
      await run("third", "kill -KILL $$", () => controller.ensureSession(3, [agent], undefined, logDir));
      const advertised = (await controller.agentPlacementDiagnostics(3, [agent])).join("\n").match(/output log: (.+?\.log);/)?.[1];
      expect(advertised).toBe(join(logs, advertised!.slice(logs.length + 1)));
      advertisedLog = advertised!;
      expect((await controller.confirmLaunch(3)).join("")).toContain("third startup dialogue");
      await controller.killIssueSessions(3);
      writeFileSync(join(clone, agent.launcher), "#!/bin/sh\nprintf '%080000d' 1; printf 'last failure\\033[2J\\033[H'; exit 9\n");
      controller.beginManualCapture();
      try {
        await controller.ensureSession("manual", [agent]);
        await expect.poll(async () => (await controller.inspectPane(controller.target("manual", agent.id))).alive).toBe(false);
        await pause(100);
        expect((await controller.confirmLaunch("manual")).join("")).toContain("last failure");
        expect(await controller.confirmLaunch("manual")).toEqual([]);
      } finally { await controller.closeCapture(); }
      // The recorder drains each pipe asynchronously; wait for all three runs.
      for (let attempt = 0; attempt < 40; attempt += 1) {
        try {
          ["first", "second", "third"].forEach(runLog);
          break;
        } catch {
          await pause(50);
        }
      }
    } finally {
      await servers.stop();
    }
    expect(readdirSync(logs).filter((entry) => entry.endsWith(".log"))).toHaveLength(3);
    // Each relaunch wrote a new log; the earlier runs keep their dialogue and the clear that followed it.
    for (const name of ["first", "second", "third"]) {
      const contents = readFileSync(runLog(name), "utf8");
      expect(contents).toContain("\u001b[2J");
      for (const line of contents.split("\n").filter(Boolean)) {
        expect(line).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z /);
      }
    }
    expect(readFileSync(advertisedLog, "utf8")).toContain("third startup dialogue");
    expect(exitOf("first")).toMatchObject({ status: 0, signal: null });
    expect(exitOf("second")).toMatchObject({ status: 3, signal: null });
    expect(exitOf("third")).toMatchObject({ status: null, signal: expect.any(String) });
  });

  it("copies real drags from all seven agent windows and protects control across window switches", async () => {
    const root = mkdtempSync(join(tmpdir(), "coord-tmux-copy-"));
    roots.push(root);
    const clone = join(root, "clone");
    mkdirSync(clone);
    const clipFile = join(root, "clipboard.txt");
    const servers = tmuxServers();
    const cleanEnv: NodeJS.ProcessEnv = { ...process.env, VISUAL: "emacs", EDITOR: "emacs" };
    delete cleanEnv.TMUX;
    delete cleanEnv.TMUX_PANE;
    delete cleanEnv.COORD_COPY_TO_CLIPBOARD;
    const runner = servers.runner("main", cleanEnv);
    // A second isolated tmux server supplies the PTY and renders the real
    // client's screen. Keep raw mouse bytes out of the inner command channel.
    const terminal = servers.runner("pty", cleanEnv);
    const agents = clipboardAgents.map((id) => {
      const prefix = id === "codex"
        ? "printf 'codex-scrollback-history\\n'; i=0; while [ $i -lt 40 ]; do echo filler-$i; i=$((i+1)); done\n"
        : id === "antigravity" ? "stty raw -echo; printf '\\033[?1049h'\n" : "";
      const command = id === "antigravity" ? "cat > wheel-input" : "sleep 60";
      const script = `#!/bin/sh\n# coord-grok-launcher-v1\n${prefix}printf 'AA ${id}-drag-selection ZZ\\n'\nexec ${command}\n`;
      writeFileSync(join(clone, `start-${id}.sh`), script, { mode: 0o700 });
      return { id, root: clone, launcher: `start-${id}.sh`, delivery: "both" as const };
    });
    const sink = `cat > '${clipFile.replaceAll("'", "'\\''")}'`;
    const controller = new TmuxController(runner, null, slowShellTabs(root, servers.path("main"), terminal).open, null, pause, "grp", null, sink);
    const run = async (tmux: TmuxRunner, ...args: string[]): Promise<string> => {
      const result = await tmux(args);
      expect(result.exitCode, `${args[0]}: ${result.stderr}`).toBe(0);
      return result.stdout;
    };
    const display = async (target: string, format: string) =>
      (await run(runner, "display-message", "-p", "-t", target, format)).trim();
    const input = (bytes: string) => run(terminal, "send-keys", "-t", "=muse-1:", "-l", "--", bytes);
    let nextPress = 0;
    const drag = async (text: string, suffix = "") => {
      let x = 0;
      let y = 0;
      await expect.poll(async () => {
        const lines = (await run(terminal, "capture-pane", "-p", "-t", "=muse-1:")).split("\n");
        y = lines.findIndex((line) => line.includes(text)) + 1;
        x = y ? lines[y - 1].indexOf(text) + 1 : 0;
        return y;
      }, { timeout: 4000 }).toBeGreaterThan(0);
      // tmux 3.4 counts presses within 300 ms as a double click even across panes.
      const wait = nextPress - performance.now();
      if (wait > 0) await pause(wait);
      const end = x + text.length; // emacs mode excludes the last column
      await input(`\x1b[<0;${x};${y}M\x1b[<32;${x + 1};${y}M\x1b[<32;${end};${y}M\x1b[<0;${end};${y}m${suffix}`);
      nextPress = performance.now() + 350;
    };
    const expectDrag = async (session: string, text: string) => {
      writeFileSync(clipFile, "before-copy");
      await drag(text);
      await expect.poll(() => readFileSync(clipFile, "utf8"), { timeout: 4000 }).toBe(text);
      expect(await display(session, "#{pane_in_mode}")).toBe("0");
    };
    const markLine = (target: string, motion: string) => [
      "send-keys", "-t", target, "-X", motion,
      ";", "send-keys", "-t", target, "-X", "begin-selection",
      ";", "send-keys", "-t", target, "-X", "end-of-line"
    ];
    const selectLine = (target: string, motion = "top-line") => ["copy-mode", "-t", target, ";", ...markLine(target, motion)];
    const release = (target: string) => ["send-keys", "-t", target, "-X", "copy-pipe-and-cancel"];
    const copyLine = (target: string) => run(runner, ...selectLine(target), ";", ...release(target));
    try {
      await run(runner, "new-session", "-d", "-s", "hook-holder", "printf 'unrelated-session-text\\n'; exec sleep 60");
      // The drag release and Ctrl-B l must arrive together without triggering paste detection.
      await run(runner, "set-option", "-g", "assume-paste-time", "0");
      await run(runner, "bind-key", "-T", "root", "F2", "set-option -t coord-9-antigravity @owner-shortcut ran");
      const originalKeys = () => run(runner, "list-keys", "-T", "root", ";", "list-keys", "-T", "prefix",
        ";", "list-keys", "-T", "copy-mode", ";", "list-keys", "-T", "copy-mode-vi");
      const initialKeys = await originalKeys();
      await controller.startSession(9, agents);
      await controller.hostConsole(9, ["/bin/sh", "-c",
        "i=0; while [ $i -lt 60 ]; do echo filler-$i; i=$((i+1)); done; exec sleep 60"], {}, clone);
      // Simulate pre-upgrade links, including one parked on control with a stale grant.
      for (const id of clipboardAgents) {
        if (id === "muse") continue;
        const client = `coord-9-${id}`;
        await run(runner, "new-session", "-d", "-s", client, "-t", "coord-9",
          ";", "select-window", "-t", `${client}:${id === "gemini" ? "control" : id}`,
          ";", "set-environment", "-t", client, "COORD_COPY_TO_CLIPBOARD", "1");
      }
      await run(runner, "set-hook", "-t", "coord-9-gemini:", "after-copy-mode[42]", "set-option -t coord-9-gemini @owner ran");
      await controller.ensureSession(9, agents);
      expect((await run(runner, "show-environment", "-t", "coord-9-gemini", "COORD_COPY_TO_CLIPBOARD")).trim())
        .toBe("-COORD_COPY_TO_CLIPBOARD");
      expect(await run(runner, "show-hooks", "-t", "coord-9-gemini:")).toContain("after-copy-mode[42]");
      await run(runner, "select-window", "-t", "coord-9-gemini:gemini");

      // Open the one missing view the way production does.
      const muse = "coord-9-muse";
      expect(await controller.openOwnerAgentClients(9, agents.filter((agent) => agent.id === "muse"))).toEqual({ status: "opened", count: 1 });
      await expectDrag(muse, "muse-drag-selection");
      expect(await display(muse, "#{mouse} #{history_limit}")).toBe("1 50000");
      expect(await originalKeys()).toBe(initialKeys);
      // An ordinary whole-line copy from the agent needs no prior selection.
      await run(runner, "copy-mode", "-t", muse, ";", "send-keys", "-t", muse, "-X", "top-line",
        ";", "send-keys", "-t", muse, "-X", "copy-pipe-line-and-cancel");
      await expect.poll(() => readFileSync(clipFile, "utf8")).toBe("AA muse-drag-selection ZZ");
      expect((await run(runner, "show-environment", "-t", "coord-9-gemini", "COORD_COPY_TO_CLIPBOARD")).trim())
        .toBe("COORD_COPY_TO_CLIPBOARD=1");

      // Wait for each delayed copy job, even when it should only drain stdin.
      // tmux 3.4 escapes the shell variable's dollar sign in show-options output.
      const installedCopy = scopedCopyCommand(sink);
      const assertNoClipboardWrite = async (name: string, expected: string, copy: () => Promise<unknown>) => {
        const doneFile = join(root, name);
        await run(runner, "set-option", "-s", "copy-command",
          `sleep 0.2; ${installedCopy}; printf done > '${doneFile.replaceAll("'", "'\\''")}'`);
        writeFileSync(clipFile, "sentinel-untouched");
        await copy();
        await expect.poll(() => existsSync(doneFile), { timeout: 4000 }).toBe(true);
        expect(readFileSync(clipFile, "utf8")).toBe("sentinel-untouched");
        expect(await run(runner, "show-buffer")).toBe(expected);
      };
      // A whole-line command needs no prior selection. Switching back to Muse
      // must not authorize a copy from the now inactive control history.
      const control = `${muse}:control`;
      await run(runner, "select-window", "-t", control, ";", "copy-mode", "-u", "-t", control,
        ";", "send-keys", "-t", control, "-X", "history-top");
      await run(runner, "select-window", "-t", `${muse}:muse`);
      expect(await display(control, "#{window_active} #{selection_present}")).toBe("0 0");
      await assertNoClipboardWrite("whole-line", "filler-0", () =>
        run(runner, "send-keys", "-t", control, "-X", "copy-pipe-line-and-cancel"));

      // A fresh agent drag still works while another client reads control
      // history, and its grant must end before a targeted copy from history.
      await run(runner, "set-option", "-s", "copy-command", installedCopy);
      await run(runner, "copy-mode", "-u", "-t", "coord-9:control");
      expect(await display("coord-9:control", "#{selection_present} #{scroll_position}")).toMatch(/^0 [1-9]/);
      expect((await run(runner, "show-environment", "-t", "coord-9-gemini", "COORD_COPY_TO_CLIPBOARD")).trim())
        .toBe("-COORD_COPY_TO_CLIPBOARD");
      await expectDrag(muse, "muse-drag-selection");
      await run(runner, "send-keys", "-t", "coord-9:control", "-X", "history-top");
      await assertNoClipboardWrite("after-drag", "filler-0", () =>
        run(runner, "send-keys", "-t", control, "-X", "copy-pipe-end-of-line"));
      // Start a selection within that scrollback and finish through another link.
      await assertNoClipboardWrite("shared", "filler-0", () => run(runner,
        ...markLine("coord-9:control", "history-top"), ";", ...release("coord-9-gemini:control")));
      await run(runner, "respawn-pane", "-k", "-t", "coord-9:control", "printf 'control-window-text\\n'; exec sleep 60");
      await run(runner, "select-window", "-t", `${muse}:control`);
      await assertNoClipboardWrite("drag", "control-window-text", () => drag("control-window-text", "\x02l"));
      expect(await display(muse, "#{window_name}")).toBe("muse");
      await assertNoClipboardWrite("switch", "control-window-text", () => run(runner,
        "select-window", "-t", `${muse}:control`, ";", ...selectLine(muse), ";", ...release(muse),
        ";", "select-window", "-t", `${muse}:muse`));
      expect(await display(muse, "#{window_name}")).toBe("muse");
      await assertNoClipboardWrite("inactive", "control-window-text", () => copyLine(`${muse}:control`));
      // A targeted copy can also finish a pending selection after switching away.
      await run(runner, "select-window", "-t", `${muse}:control`, ";", ...selectLine(muse));
      await run(runner, "select-window", "-t", `${muse}:muse`);
      await assertNoClipboardWrite("pending", "control-window-text", () => run(runner, ...release(`${muse}:control`)));
      // Starting copy mode in an inactive agent must not authorize the pending control selection.
      await run(runner, "select-window", "-t", `${muse}:control`);
      await assertNoClipboardWrite("overlap", "control-window-text", () => run(runner,
        ...selectLine(muse), ";", "copy-mode", "-t", `${muse}:muse`, ";", ...release(muse),
        ";", "select-window", "-t", `${muse}:muse`, ";", "send-keys", "-t", muse, "-X", "cancel"));
      await run(runner, "set-environment", "-g", "COORD_COPY_TO_CLIPBOARD", "1");
      await assertNoClipboardWrite("primary", "control-window-text", () => copyLine("coord-9:control"));
      await run(runner, "set-environment", "-gu", "COORD_COPY_TO_CLIPBOARD");
      await assertNoClipboardWrite("other", "unrelated-session-text", () => copyLine("hook-holder"));
      await run(runner, "set-option", "-s", "copy-command", installedCopy);
      await expectDrag(muse, "muse-drag-selection");

      // Switch this PTY to each repaired link. Leaving Muse destroys its fresh client session.
      const tty = (await run(runner, "list-clients", "-F", "#{client_name}")).trim();
      const wheel = "\x1b[<64;5;5M\x1b[<65;5;5M";
      for (const id of clipboardAgents) {
        if (id === "muse") continue;
        const session = `coord-9-${id}`;
        await run(runner, "switch-client", "-c", tty, "-t", session);
        expect(await display(session, "#{mouse} #{history_limit}")).toBe("1 50000");
        if (id === "antigravity") {
          expect(await display(session, "#{alternate_on} #{mouse_any_flag}")).toBe("1 0");
          await input(wheel);
          await expect.poll(() => readFileSync(join(clone, "wheel-input"), "utf8")).toBe("\x1b[A\x1b[B");
          await run(terminal, "send-keys", "-t", "=muse-1:", "F2");
          await expect.poll(() => display(session, "#{@owner-shortcut}")).toBe("ran");
        } else {
          expect(await display(session, "#{key-table}")).toBe("root");
        }
        await expectDrag(session, `${id}-drag-selection`);
        if (id === "claude" || id === "antigravity") {
          // A mouse-tracking app owns the wheel. Enter tmux copy mode to
          // select its output without changing the app's mouse bindings.
          await run(runner, "respawn-pane", "-k", "-t", session, "-c", clone,
            `stty raw -echo; printf '\\033[?1049h\\033[?1002h\\033[?1006hAA tracking-selection ZZ'; exec cat > ${id}-input`);
          await expect.poll(() => display(session, "#{mouse_any_flag}")).toBe("1");
          await input(wheel);
          await expect.poll(() => readFileSync(join(clone, `${id}-input`), "utf8")).toBe(wheel);
          await input("\x02[");
          await expect.poll(() => display(session, "#{pane_in_mode}")).toBe("1");
          await expectDrag(session, "tracking-selection");
        }
        if (id === "codex") {
          const wheelUp = "\x1b[<64;5;5M";
          await input(wheelUp.repeat(10));
          await expect.poll(() => display(session, "#{pane_in_mode} #{scroll_position}")).toMatch(/^1 [1-9]/);
          await expectDrag(session, "codex-scrollback-history");
          await input(wheelUp);
          await expect.poll(() => display(session, "#{pane_in_mode}")).toBe("1");
          await input("\x1b[<65;5;5M".repeat(10));
          await expect.poll(() => display(session, "#{pane_in_mode}")).toBe("0");
          // Bare copies still use the agent selection even if the next command switches away.
          writeFileSync(clipFile, "before-copy");
          await run(runner, ...selectLine(session, "history-top"), ";", ...release(session),
            ";", "select-window", "-t", `${session}:control`);
          await expect.poll(() => readFileSync(clipFile, "utf8")).toBe("codex-scrollback-history");
        }
      }

      // Owner wheel bindings and copy-command take precedence on repair.
      await run(runner, "bind-key", "-T", "root", "WheelUpPane", "display-message owner-wheel");
      const ownerKeys = await originalKeys();
      await run(runner, "set-option", "-s", "copy-command", "owner-custom-copy");
      await controller.ensureSession(9, agents);
      expect(await display("coord-9-antigravity", "#{key-table}")).toBe("root");
      expect(await originalKeys()).toBe(ownerKeys);
      expect((await run(runner, "show-options", "-sv", "copy-command")).trim()).toBe("owner-custom-copy");
    } finally {
      await servers.stop();
    }
  });
});

describe.skipIf(!tmuxInstalled)("tmux servers owned by a test", () => {
  /** An exited process that its parent has not reaped is not running. */
  const running = (pid: number): boolean => {
    const { error, status, stdout, stderr } = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
    if (error !== undefined || stderr !== "" || (status !== 0 && status !== 1)) throw new Error(`Cannot inspect PID ${pid}: ${stderr}`, { cause: error });
    return status === 0 && !stdout.trim().startsWith("Z");
  };
  const start = async (runner: TmuxRunner, command = "sleep 300"): Promise<[server: number, pane: number]> => {
    expect((await runner(["new-session", "-d", "-s", "owned", command])).exitCode).toBe(0);
    const [server, pane] = (await runner(["display-message", "-p", "#{pid} #{pane_pid}"])).stdout.trim().split(" ").map(Number);
    return [server!, pane!];
  };

  it("stops both servers and their processes after a setup failure and a timeout", async () => {
    const root = mkdtempSync("/tmp/coord-nested-");
    roots.push(root);
    const seen = join(root, "seen");
    const helper = join(import.meta.dirname, "support/tmuxServers.ts");
    // Vitest must really time out, so these tests run in their own process. They never call stop().
    writeFileSync(join(root, "vitest.config.mjs"), 'export default { test: { globals: true, include: ["nested.test.ts"] } };');
    writeFileSync(join(root, "nested.test.ts"), `
      import { appendFileSync, existsSync, readFileSync } from "node:fs";
      import { tmuxServers } from ${JSON.stringify(helper)};
      const start = async (title) => {
        const servers = tmuxServers();
        const child = ${JSON.stringify(root)} + "/child-" + title;
        // The child ignores SIGHUP, so it outlives its shell.
        await servers.runner("main")(["new-session", "-d", "(trap '' HUP; exec sh -c 'echo $$ > " + child + "; exec sleep 300') & wait"]);
        await servers.runner("pty")(["new-session", "-d", "sleep 300"]);
        await expect.poll(() => existsSync(child) && readFileSync(child, "utf8").trim(), { timeout: 5000 }).toBeTruthy();
        const pids = [Number(readFileSync(child, "utf8"))];
        for (const name of ["main", "pty"]) {
          pids.push(...(await servers.runner(name)(["display-message", "-p", "#{pid} #{pane_pid}"])).stdout.trim().split(" ").map(Number));
        }
        appendFileSync(${JSON.stringify(seen)}, JSON.stringify({ title, dir: servers.dir, pids }) + "\\n");
      };
      it("throws", async () => { await start("throws"); throw new Error("intended setup failure"); });
      it("hangs", async () => { await start("hangs"); await new Promise(() => undefined); }, 3000);
    `);
    const child = spawn(process.execPath, [join(import.meta.dirname, "../node_modules/vitest/vitest.mjs"), "run", "--root", root],
      { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, NO_COLOR: "1" } });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (chunk: string) => { output += chunk; });
    try {
      expect(await new Promise((resolveClose) => child.once("close", resolveClose)), output).toBe(1);
    } finally { child.kill("SIGKILL"); }
    expect(output).toContain("Error: intended setup failure");
    expect(output).toContain("Error: Test timed out in 3000ms");
    expect(output).not.toContain("cleanup failed");
    const fixtures = readFileSync(seen, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { title: string; dir: string; pids: number[] });
    expect(fixtures.map(({ title }) => title)).toEqual(["throws", "hangs"]);
    for (const { dir, pids } of fixtures) {
      expect(pids).toHaveLength(5);
      expect(pids.every((pid) => pid > 0)).toBe(true);
      expect(pids.filter(running)).toEqual([]);
      expect(existsSync(dir)).toBe(false);
    }
  }, 30_000);

  it("stops the other server when one cannot be stopped, and reports the survivor", async () => {
    const unrelated = tmuxServers();
    const other = await start(unrelated.runner("main"));
    const servers = tmuxServers();
    const [hung] = await start(servers.runner("main"));
    const healthy = await start(servers.runner("pty"));
    process.kill(hung, "SIGSTOP"); // kill-server cannot be answered.
    const kill = process.kill.bind(process);
    const spy = vi.spyOn(process, "kill").mockImplementation((pid, signal) => pid === hung && signal === "SIGKILL" ? true : kill(pid, signal));
    try {
      expect(await closeServers(servers.dir, servers.record)).toEqual([`tmux server PID ${hung} at ${servers.path("main")}`]);
    } finally { spy.mockRestore(); }
    expect(running(hung)).toBe(true);
    expect(healthy.filter(running)).toEqual([]);
    // The healthy server has exited but left its socket, which now counts as already stopped.
    expect([servers.path("main"), servers.path("pty")].map((path) => existsSync(path))).toEqual([true, true]);
    expect(await closeServers(servers.dir, servers.record)).toEqual([]);
    expect(running(hung)).toBe(false);
    expect(existsSync(servers.dir)).toBe(false);
    expect(other.every(running)).toBe(true);
    expect((await unrelated.runner("main")(["has-session", "-t", "=owned"])).exitCode).toBe(0);
  }, 30_000);

  it("reclaims only the proven servers of a worker that died", async () => {
    const base = mkdtempSync("/tmp/coord-reclaim-"); // Other runs never look here.
    onTestFinished(() => rmdirSync(base)); // Runs last. Never removes the socket of a server that survived.
    const live = tmuxServers(process.pid, base);
    const current = await start(live.runner("main"));
    const worker = spawn("sleep", ["300"]);
    live.defer(() => { worker.kill("SIGKILL"); });
    const orphan = tmuxServers(worker.pid!, base);
    const abandoned = await start(orphan.runner("main"));
    writeFileSync(join(orphan.dir, "main.lock"), ""); // Left by a tmux client killed while starting.
    const foreign = tmuxServers(worker.pid!, base);
    const plain: TmuxRunner = (args) => runTmux(["-S", foreign.path("main"), "-f", "/dev/null", ...args]);
    foreign.defer(async () => { await plain(["kill-server"]); });
    const [stranger] = await start(plain);

    expect([...(await reclaimServers(base)).keys()]).toEqual([]);
    expect([...current, ...abandoned, stranger].every(running)).toBe(true);

    const exited = new Promise((resolveExit) => worker.once("exit", resolveExit));
    worker.kill("SIGKILL");
    await exited;
    const expectForeignKept = async (reason: string) => {
      const problems = await reclaimServers(base);
      expect([...problems.keys()]).toEqual([foreign.dir]);
      expect(problems.get(foreign.dir)).toContain(reason);
      expect(problems.get(foreign.dir)).toContain(`PID ${stranger}`);
      expect(running(stranger)).toBe(true);
      expect([foreign.path("main"), join(foreign.dir, "record.json")].every((path) => existsSync(path))).toBe(true);
    };
    process.kill(stranger, "SIGSTOP"); // Its command line names the socket, but it cannot answer.
    try { await expectForeignKept("ownership unproven"); }
    finally { process.kill(stranger, "SIGCONT"); }
    await expectForeignKept("not started by this fixture");
    expect(abandoned.filter(running)).toEqual([]);
    expect(existsSync(orphan.dir)).toBe(false);
    expect(current.every(running)).toBe(true);
  }, 30_000);

  it("stops a recorded server without stopping the one that replaced it on its socket", async () => {
    const servers = tmuxServers();
    const socket = servers.path("main");
    const original = await start(servers.runner("main"));
    rmSync(socket); // The original keeps running, and its recorded PID still lets cleanup stop it.
    const plain: TmuxRunner = (args) => runTmux(["-S", socket, "-f", "/dev/null", ...args]);
    servers.defer(async () => { await plain(["kill-server"]); });
    const replacement = await start(plain);
    process.kill(replacement[0], "SIGSTOP");
    // It misses the one-second ownership query, then could run any shutdown command already sent to it.
    const resume = setTimeout(() => process.kill(replacement[0], "SIGCONT"), 1350);
    try {
      expect(await closeServers(servers.dir, servers.record)).toEqual([`tmux server PID ${replacement[0]} at ${socket} (not started by this fixture)`]);
    } finally {
      clearTimeout(resume);
      if (running(replacement[0])) process.kill(replacement[0], "SIGCONT");
    }
    expect(original.filter(running)).toEqual([]);
    expect(replacement.every(running)).toBe(true);
    expect((await plain(["has-session", "-t", "=owned"])).exitCode).toBe(0);
  }, 30_000);

  it("waits for cleanup that is added while it is stopping", async () => {
    const servers = tmuxServers();
    let finished = false;
    servers.defer(async () => {
      await pause(1);
      servers.defer(async () => { await pause(500); finished = true; });
    });
    await servers.stop();
    expect(finished).toBe(true);
  });

  it("fails a run only for directories that the run created", async () => {
    const base = mkdtempSync("/tmp/coord-finish-");
    roots.push(base);
    const { dir, record } = createDirectory(spawnSync("true").pid, base);
    writeFileSync(join(dir, "unexpected"), ""); // Cleanup must refuse this directory.
    saveRecord(dir, { ...record, run: process.pid });
    await expect(finishRun(base)).rejects.toThrow("unexpected entry: unexpected");
    saveRecord(dir, { ...record, run: process.ppid });
    await finishRun(base);
    expect(existsSync(dir)).toBe(true);
  });
});

describe("runTmux", () => {
  it("resolves when tmux exits before reading stdin", async () => {
    const root = mkdtempSync(join(tmpdir(), "coord-tmux-epipe-"));
    roots.push(root);
    writeFileSync(join(root, "tmux"), "#!/bin/sh\nexit 3\n", { mode: 0o700 });
    const previousPath = process.env.PATH;
    process.env.PATH = `${root}${previousPath === undefined ? "" : `:${previousPath}`}`;
    try {
      const result = await runTmux(["-V"], "x".repeat(4 * 1024 * 1024));
      expect(result.exitCode).toBe(3);
      expect(result.stderr).toContain("EPIPE");
    } finally {
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
    }
  });
});

describe("explicit owner reminder transport", () => {
  it.each(["", "bar", "block"] as const)("sends Codex's insert key only with cursor shape block (%j)", async (shape) => {
    const calls: Array<{ args: readonly string[] }> = [];
    const pane = withCursor("────\n› \n────\n", 1, { shape });
    const controller = new TmuxController(runnerWithPrompt(calls, "0\tcodex\t0\t0\n", pane), null, null, null, noopSleep);
    const agent = { id: "codex", root: "/clone", launcher: "start-codex.sh", delivery: "both" as const };
    expect(await controller.remind(1, agent, "owner reminder")).toMatchObject({ status: "sent" });
    const keys = calls.filter((call) => call.args[0] === "send-keys").flatMap((call) => commandsIn(call.args));
    expect(keys.some((args) => args.at(-1) === "i")).toBe(shape === "block");
    expect(keys.find((args) => args.includes("-l"))?.at(-1)).toBe(shape === "block" ? " owner reminder" : "owner reminder");
  });

  it.each(["claude", "codex", "antigravity", "opencode"])("sends to %s despite automatic configuration and pane vetoes (OpenCode compatibility)", async (id) => {
    const calls: string[][] = [];
    const controller = new TmuxController(async (args) => {
      calls.push([...args]);
      if (args[0] === "display-message") return ok("0\tbash\t1\t1");
      if (args[0] === "capture-pane") return ok("trust this folder\nWorking... esc to cancel\nVerifying your account\n› unfinished draft");
      return ok();
    }, undefined, undefined, undefined, noopSleep);
    const agent = { id, root: "/clone", launcher: id, delivery: "pull" as const, harnessProcess: id, nudgePrelude: [] };
    expect(await controller.nudge(1, agent, "/action.md")).toMatchObject({ status: "disabled" });
    const text = "The operator requested this literal reminder.";
    expect(await controller.remind(1, agent, text)).toEqual({ status: "sent", reason: "sent", stage: "complete" });
    const keys = calls.filter((args) => args[0] === "send-keys").flatMap(commandsIn);
    expect(keys[0]?.slice(-2)).toEqual(["-X", "cancel"]);
    expect(keys.filter((args) => args.includes("-l"))).toHaveLength(1);
    expect(keys.find((args) => args.includes("-l"))?.at(-1)).toBe(text);
    expect(keys.at(-1)?.at(-1)).toBe("Enter");
    if (id === "opencode") {
      expect(keys.filter((args) => args[0] === "send-keys" && !args.includes("-l") && !args.includes("-X")))
        .toEqual([["send-keys", "-t", "coord-1:opencode.0", "Enter"]]);
      expect(vimInsertPrelude("", id)).toEqual([]);
      expect(resolveNudgeKeys({ ...agent, nudgePrelude: ["C-a"], nudgeSubmit: ["C-s"] }))
        .toEqual({ prelude: ["C-a"], submit: ["C-s"] });
    }
    if (id !== "antigravity") expect(keys).toContainEqual(["run-shell", "sleep 0.3"]);
  });

  it("uses configured keys when capture is unavailable", async () => {
    const calls: string[][] = [];
    const controller = new TmuxController(async (args) => {
      calls.push([...args]);
      if (args[0] === "display-message") return ok("0\tnode\t0\t0");
      if (args[0] === "capture-pane") throw new Error("capture unavailable");
      return ok();
    }, undefined, undefined, undefined, noopSleep);
    expect(await controller.remind(1, { id: "claude", root: "/clone", launcher: "agent", delivery: "both", nudgePrelude: ["a"] }, "owner reminder"))
      .toMatchObject({ status: "sent" });
    const keys = calls.filter((args) => args[0] === "send-keys").flatMap(commandsIn);
    expect(keys[0]?.at(-1)).toBe("a");
    expect(keys.map((args) => args.at(-1))).toEqual(["a", "sleep 0.15", " owner reminder", "sleep 0.3", "Escape", "sleep 0.15", "Enter"]);
  });

  it.each(["dead", "inspection-error", "send-error", "authority-change"])("reports %s without claiming acceptance", async (failure) => {
    let began = false;
    const controller = new TmuxController(async (args) => {
      if (args[0] === "display-message") {
        if (failure === "inspection-error") throw new Error("inspection unavailable");
        return ok(`${failure === "dead" ? 1 : 0}\tnode\t0\t0`);
      }
      if (args[0] === "send-keys" && failure === "send-error") return { exitCode: 1, stdout: "", stderr: "target disappeared" };
      return ok();
    }, undefined, undefined, undefined, noopSleep);
    const result = await controller.remind(1, { id: failure === "authority-change" ? "antigravity" : "codex", root: "/clone", launcher: "agent", delivery: "both" }, "owner reminder",
      () => { if (failure === "authority-change" && began) throw new Error("task changed"); }, () => { began = true; });
    expect(result.status).toBe(["send-error", "authority-change"].includes(failure) ? "uncertain" : "failed");
    expect(result.reason).toBe(failure === "dead" ? "pane-dead" : "delivery-error");
    if (failure === "inspection-error") expect(result.detail).toBe("inspection unavailable");
    if (failure === "send-error") expect(result.detail).toContain("target disappeared");
    if (failure === "authority-change") expect(result.detail).toBe("task changed");
  });
});

describe("Copilot CLI terminal adapter", () => {
  const rule = "─".repeat(60);
  const footer = "← open sidebar · Interactive · Manual Approval · / commands · ? help     gpt-5.4";
  const copilotPane = (content = "", above = "") => `${above ? `${above}\n` : ""}${rule}\n❯${content ? ` ${content}` : ""}\n${rule}\n${footer}\n`;
  const actionId = "11111111-2222-4333-8444-555555555555";
  const digest = "a".repeat(64);
  const actionPath = "/runtime/issue-338/agents/copilot/action.md";
  const fullPrompt = renderNudgeText(actionPath, actionId, digest);
  const copilotAgent = {
    id: "copilot",
    root: "/clone-copilot",
    launcher: "start-copilot.sh",
    delivery: "both" as const,
    harnessProcess: "copilot",
    model: "gpt-5.4"
  };

  it("delivers via split send when idle and empty, never sends Escape, and rechecks before Enter", async () => {
    const calls: string[][] = [];
    let pasted = false;
    const controller = new TmuxController(async (args) => {
      calls.push([...args]);
      if (args[0] === "display-message") return ok("0\tcopilot\t0\t0\n");
      if (args[0] === "capture-pane") return ok(pasted ? copilotPane(fullPrompt) : copilotPane());
      if (args[0] === "send-keys" && args.includes("-l")) pasted = true;
      return ok();
    }, null, null, null, noopSleep);

    expect(resolveNudgeKeys({ ...copilotAgent, nudgePrelude: ["Escape", "i"], nudgeSubmit: ["Escape", "Enter"] }))
      .toEqual({ prelude: ["i"], submit: ["Enter"] });
    expect(vimInsertPrelude("", "copilot")).toEqual([]);

    const outcome = await controller.nudge(338, copilotAgent, actionPath, () => undefined, actionId, digest);
    expect(outcome).toEqual({ status: "sent", reason: "sent", stage: "complete" });
    const sendCalls = calls.filter((args) => args[0] === "send-keys");
    expect(sendCalls).toHaveLength(2);
    expect(sendCalls[0]).toContain("-l");
    expect(sendCalls[1]).toEqual(["send-keys", "-t", "coord-338:copilot.0", "Enter"]);
    expect(sendCalls.flat()).not.toContain("Escape");

    // Replay measured 110-column Copilot 1.0.129 idle-to-typed footer transition with physically wrapped prompt.
    const rule110 = "─".repeat(110);
    const idle110 = `${rule110}\n❯\n${rule110}\n← open sidebar · Interactive · Manual Approval · / commands · ? help · tab next tab                    test\n`;
    const typed110 = [
      rule110,
      `❯ Read and execute coordinator action ${actionId} digest`,
      `  ${digest} at`,
      `  ${actionPath}`,
      rule110,
      "Interactive · Manual Approval · @ files/sessions · # issues",
      ""
    ].join("\n");
    const replayCalls: string[][] = [];
    let replayTyped = false;
    const replayController = new TmuxController(async (args) => {
      replayCalls.push([...args]);
      if (args[0] === "display-message") return ok("0\tcopilot\t0\t0\n");
      if (args[0] === "capture-pane") return ok(replayTyped ? typed110 : idle110);
      if (args[0] === "send-keys" && args.includes("-l")) replayTyped = true;
      return ok();
    }, null, null, null, noopSleep);
    expect(await replayController.nudge(338, copilotAgent, actionPath, () => undefined, actionId, digest))
      .toEqual({ status: "sent", reason: "sent", stage: "complete" });
    expect(replayCalls.filter((args) => args[0] === "send-keys")).toEqual([
      ["send-keys", "-l", "-t", "coord-338:copilot.0", fullPrompt],
      ["send-keys", "-t", "coord-338:copilot.0", "Enter"]
    ]);

    expect(harnessLooksReady("copilot", "copilot", "copilot")).toBe(true);
    expect(harnessLooksReady("node", "copilot", "copilot")).toBe(true);
    expect(harnessLooksReady("bash", "copilot", "copilot")).toBe(false);

    // Measured Copilot 1.0.129 footer variants (effort/multiplier suffix, use sidebar, Assisted Approval).
    for (const variantFooter of [
      "← use sidebar · Interactive · Assisted Approval     gpt-5.4 (high)",
      "← open sidebar · Interactive · Manual Approval · / commands · ? help     claude-opus-4.6 · 3x",
      "Interactive · Assisted Approval     claude-opus-4.6 (high) · 3x"
    ]) {
      const variantPane = `${rule}\n❯\n${rule}\n${variantFooter}\n`;
      expect(harnessPromptReadiness(variantPane, "copilot"), variantFooter).toEqual({ ready: true, reason: "vendor-prompt" });
    }

    // 80-column prompt wrapping a long actionPath after `/` (and 68-column prompt wrapping UUID after `-`) submits cleanly without stranding.
    const rule80 = "─".repeat(80);
    const longActionPath = "/Volumes/4TB-SOURCE/REPOS/workspace-long-name/coord-runtime/issue-338-long-directory/agents/copilot/action.md";
    const longPrompt = renderNudgeText(longActionPath, actionId, digest);
    const wrappedPath80 = [
      rule80,
      `❯ Read and execute coordinator action ${actionId}`,
      `  digest ${digest} at`,
      "  /Volumes/4TB-SOURCE/REPOS/workspace-long-name/coord-runtime/",
      "  issue-338-long-directory/agents/copilot/action.md",
      rule80,
      "Interactive · Assisted Approval     gpt-5.4 (high)",
      ""
    ].join("\n");
    const wrapCalls: string[][] = [];
    let wrapTyped = false;
    const wrapController = new TmuxController(async (args) => {
      wrapCalls.push([...args]);
      if (args[0] === "display-message") return ok("0\tnode\t0\t0\n");
      if (args[0] === "capture-pane") return ok(wrapTyped ? wrappedPath80 : `${rule80}\n❯\n${rule80}\n← use sidebar · Interactive · Assisted Approval     gpt-5.4 (high)\n`);
      if (args[0] === "send-keys" && args.includes("-l")) wrapTyped = true;
      return ok();
    }, null, null, null, noopSleep);
    expect(await wrapController.nudge(338, copilotAgent, longActionPath, () => undefined, actionId, digest))
      .toEqual({ status: "sent", reason: "sent", stage: "complete" });
    expect(wrapCalls.filter((args) => args[0] === "send-keys")).toEqual([
      ["send-keys", "-l", "-t", "coord-338:copilot.0", longPrompt],
      ["send-keys", "-t", "coord-338:copilot.0", "Enter"]
    ]);

    const rule68 = "─".repeat(68);
    const wrappedUuid68 = [
      rule68,
      `❯ Read and execute coordinator action ${actionId.slice(0, 24)}`,
      `  ${actionId.slice(24)} digest`,
      `  ${digest}`,
      `  at ${actionPath}`,
      rule68,
      "Interactive · Manual Approval     claude-opus-4.6 · 3x",
      ""
    ].join("\n");
    const uuidCalls: string[][] = [];
    let uuidTyped = false;
    const uuidController = new TmuxController(async (args) => {
      uuidCalls.push([...args]);
      if (args[0] === "display-message") return ok("0\tcopilot\t0\t0\n");
      if (args[0] === "capture-pane") return ok(uuidTyped ? wrappedUuid68 : `${rule68}\n❯\n${rule68}\nInteractive · Manual Approval     claude-opus-4.6 · 3x\n`);
      if (args[0] === "send-keys" && args.includes("-l")) uuidTyped = true;
      return ok();
    }, null, null, null, noopSleep);
    expect(await uuidController.nudge(338, copilotAgent, actionPath, () => undefined, actionId, digest))
      .toEqual({ status: "sent", reason: "sent", stage: "complete" });
    expect(uuidCalls.filter((args) => args[0] === "send-keys")).toEqual([
      ["send-keys", "-l", "-t", "coord-338:copilot.0", fullPrompt],
      ["send-keys", "-t", "coord-338:copilot.0", "Enter"]
    ]);

    // Exact pending wrapped prompt on the measured typed footer submits with Enter alone.
    const pendingCalls: string[][] = [];
    const pendingController = new TmuxController(async (args) => {
      pendingCalls.push([...args]);
      if (args[0] === "display-message") return ok("0\tcopilot\t0\t0\n");
      if (args[0] === "capture-pane") return ok(typed110);
      return ok();
    }, null, null, null, noopSleep);
    expect(await pendingController.nudge(338, copilotAgent, actionPath, () => undefined, actionId, digest))
      .toEqual({ status: "sent", reason: "sent", stage: "complete", detail: "pending-prompt-submitted" });
    expect(pendingCalls.filter((args) => args[0] === "send-keys")).toEqual([
      ["send-keys", "-t", "coord-338:copilot.0", "Enter"]
    ]);
  });

  it("refuses owner draft, edited action path, ambiguous newline edits, dialog footers, folder trust, permission prompt, busy chrome, and unrecognized layouts even when hookIdle is true", async () => {
    const editedPathPrompt = renderNudgeText("/run time/action.md", actionId, digest);
    const customFooterPane = (content: string, customFooter: string, boxRule = rule) =>
      `${boxRule}\n❯${content ? ` ${content}` : ""}\n${boxRule}\n${customFooter}\n`;
    const shortLineBreak = `${"─".repeat(20)}\n❯ Read\n  ${fullPrompt.slice("Read ".length)}\n${"─".repeat(20)}\nInteractive · Manual Approval\n`;
    const wideMidWordBreak = `${"─".repeat(160)}\n❯ Read and execute coordinator action ${actionId} digest ${digest} at /run\n  time/action.md\n${"─".repeat(160)}\nInteractive · Manual Approval\n`;
    const cases: Array<[string, string, string, string[]?]> = [
      ["owner draft", copilotPane("owner typing a draft"), "copilot-composer-not-ready", ["Space"]],
      ["edited action path", copilotPane(editedPathPrompt), "copilot-composer-not-ready", ["Space"]],
      ["short-row newline edit", shortLineBreak, "copilot-composer-not-ready", ["Space"]],
      ["non-edge mid-word break", wideMidWordBreak, "copilot-composer-not-ready", ["Space"]],
      ["dialog key instruction below box", customFooterPane("", "Enter to confirm · Esc to cancel"), "copilot-no-prompt"],
      ["folder trust", "Confirm folder trust\nDo you trust the files in this folder?\n❯ 1. Yes, proceed\n", "trust-dialog"],
      ["permission prompt", "Do you want to run bash?\n❯ 1. Yes\n  2. Yes, and don't ask again\n  3. No, and tell Copilot what to do differently\n↑/↓ to navigate · enter to select · esc to cancel\n", "copilot-no-prompt"],
      ["busy turn chrome", `${rule}\n⠋ Thinking... (esc to cancel)\n${rule}\n❯\n${rule}\nInteractive · Manual Approval\n`, "copilot-turn-chrome"],
      ["busy turn chrome after scrolled-off opening fence", "```\n⠋ Thinking... (esc to cancel)\n" + `${rule}\n❯\n${rule}\nInteractive · Manual Approval\n`, "copilot-turn-chrome"],
      ["unrecognized layout", "Some brand new Copilot UI without a composer\n", "copilot-no-prompt"]
    ];
    for (const [label, screen, expectedReason, expectedKeys = []] of cases) {
      const calls: string[][] = [];
      let typed = false;
      let reserved = 0;
      const controller = new TmuxController(async (args) => {
        calls.push([...args]);
        if (args[0] === "display-message") return ok("0\tcopilot\t0\t0\n");
        if (args[0] === "capture-pane") return ok(typed ? screen.replace("\n❯\n", `\n❯ ${fullPrompt}\n`) : screen);
        if (args[0] === "send-keys" && args.includes("-l")) typed = true;
        return ok();
      }, null, null, null, noopSleep);
      const outcome = await controller.nudge(338, copilotAgent, actionPath, () => undefined, actionId, digest, () => { reserved += 1; }, {
        hookIdle: () => true
      });
      expect(outcome, label).toMatchObject({ status: "busy", reason: expectedReason });
      expect(reserved, label).toBe(0);
      expect(calls.filter((args) => args[0] === "send-keys").map((args) => args.at(-1)), label).toEqual(expectedKeys);
      // Repeating on unchanged text never probes with Space a second time.
      if (expectedKeys.length > 0) {
        calls.length = 0;
        const repeat = await controller.nudge(338, copilotAgent, actionPath, () => undefined, actionId, digest, () => { reserved += 1; }, {
          hookIdle: () => true
        });
        expect(repeat, `${label} repeat`).toMatchObject({ status: "busy", reason: expectedReason });
        expect(reserved, `${label} repeat`).toBe(0);
        expect(calls.some((args) => args[0] === "send-keys"), `${label} repeat`).toBe(false);
      }
    }

    // A Copilot startup suggestion that clears on Space allows delivery, even if Space stays before the typed message.
    for (const retainedSpace of [false, true]) {
      const probeCalls: string[][] = [];
      let screen = copilotPane("Try asking about this repo");
      const probeController = new TmuxController(async (args) => {
        probeCalls.push([...args]);
        if (args[0] === "display-message") return ok("0\tcopilot\t0\t0\n");
        if (args[0] === "capture-pane") return ok(screen);
        if (args[0] === "send-keys" && args.at(-1) === "Space") screen = copilotPane("");
        if (args[0] === "send-keys" && args.includes("-l")) {
          screen = copilotPane(retainedSpace ? ` ${fullPrompt}` : fullPrompt);
        }
        return ok();
      }, null, null, null, noopSleep);
      expect(await probeController.nudge(338, copilotAgent, actionPath, () => undefined, actionId, digest))
        .toEqual({ status: "sent", reason: "sent", stage: "complete" });
      expect(probeCalls.filter((args) => args[0] === "send-keys").map((args) => args.at(-1)))
        .toEqual(["Space", fullPrompt, "Enter"]);
    }

    // Balanced fenced block quoting a spinner followed by idle prose does not block delivery.
    const quotedSpinnerPane = copilotPane("", "```\n⠋ Thinking... (esc to cancel)\n```\nDone.");
    expect(harnessPromptReadiness(quotedSpinnerPane, "copilot")).toEqual({ ready: true, reason: "vendor-prompt" });
  });

  it("aborts mid-send without Enter if a permission prompt, draft edit, edited path, newline edit, or key-instruction dialog intervenes after typing", async () => {
    const editedPathPrompt = renderNudgeText("/run time/action.md", actionId, digest);
    const shortLineBreak = `${"─".repeat(20)}\n❯ Read\n  ${fullPrompt.slice("Read ".length)}\n${"─".repeat(20)}\nInteractive · Manual Approval\n`;
    const badFooter = (customFooter: string) => `${rule}\n❯ ${fullPrompt}\n${rule}\n${customFooter}\n`;
    for (const intervened of [
      "Do you want to run bash?\n❯ 1. Yes\n  2. No, and tell Copilot what to do differently\n",
      copilotPane("owner changed the text"),
      copilotPane(editedPathPrompt),
      shortLineBreak,
      badFooter("Enter to confirm · Esc to cancel")
    ]) {
      const calls: string[][] = [];
      let typed = false;
      const controller = new TmuxController(async (args) => {
        calls.push([...args]);
        if (args[0] === "display-message") return ok("0\tcopilot\t0\t0\n");
        if (args[0] === "capture-pane") return ok(typed ? intervened : copilotPane());
        if (args[0] === "send-keys" && args.includes("-l")) typed = true;
        return ok();
      }, null, null, null, noopSleep);
      const outcome = await controller.nudge(338, copilotAgent, actionPath, () => undefined, actionId, digest);
      expect(outcome.status).toBe("busy");
      expect(outcome.stage).toBe("mid-send");
      const sendCalls = calls.filter((args) => args[0] === "send-keys");
      expect(sendCalls).toHaveLength(1);
      expect(sendCalls[0]).toContain("-l");
    }
  });

  it("submits pending exact and physically wrapped prompts without re-typing, accepts valid 2-line footers, and keeps remind() bypassing screen vetoes", async () => {
    // 60-column box: every line break is physically forced by the 60-column width
    // (row 0 = 37 cols + 1 + 36-char UUID > 60; row 1 = 45 cols + 1 + 64-char digest > 60;
    //  row 2 = 60 cols fills width and wraps mid-word onto row 3).
    const wrapped60 = [
      rule,
      "❯ Read and execute coordinator action",
      `  ${actionId} digest`,
      `  ${digest.slice(0, 58)}`,
      `  ${digest.slice(58)} at ${actionPath}`,
      rule,
      "~/repo [main]",
      "Interactive · Manual Approval",
      ""
    ].join("\n");
    // 154-column box: row 0 fills all 154 columns ending at "/run", forcing a mid-word wrap to "time/action.md".
    const midWordPath = "/runtime/action.md";
    const midWordRow0 = `❯ Read and execute coordinator action ${actionId} digest ${digest} at /run`;
    const midWordRule = "─".repeat(midWordRow0.length);
    const wrappedMidWord = `${midWordRule}\n${midWordRow0}\n  time/action.md\n${midWordRule}\nPlan · Manual Approval\n`;
    for (const [screen, targetPath] of [
      [copilotPane(fullPrompt), actionPath],
      [wrapped60, actionPath],
      [wrappedMidWord, midWordPath]
    ] as const) {
      const calls: string[][] = [];
      const controller = new TmuxController(async (args) => {
        calls.push([...args]);
        if (args[0] === "display-message") return ok("0\tcopilot\t0\t0\n");
        if (args[0] === "capture-pane") return ok(screen);
        return ok();
      }, null, null, null, noopSleep);
      const pending = await controller.nudge(338, copilotAgent, targetPath, () => undefined, actionId, digest);
      expect(pending).toEqual({ status: "sent", reason: "sent", stage: "complete", detail: "pending-prompt-submitted" });
      expect(calls.filter((args) => args[0] === "send-keys")).toEqual([["send-keys", "-t", "coord-338:copilot.0", "Enter"]]);
    }

    // remind() bypasses draft/dialog vetoes.
    const remindCalls: string[][] = [];
    const remindController = new TmuxController(async (args) => {
      remindCalls.push([...args]);
      if (args[0] === "display-message") return ok("0\tbash\t0\t0\n");
      if (args[0] === "capture-pane") return ok("Confirm folder trust\n❯ owner draft\n");
      return ok();
    }, null, null, null, noopSleep);
    expect(await remindController.remind(338, copilotAgent, "owner steering message")).toEqual({
      status: "sent",
      reason: "sent",
      stage: "complete"
    });
    expect(remindCalls.filter((args) => args[0] === "send-keys")).toHaveLength(2);
  });

  it("passes frozen --model literally and runs recovery.prepare(copilot) before dead-pane respawn", async () => {
    const root = mkdtempSync(join(tmpdir(), "coord-tmux-copilot-"));
    try {
      const launcher = join(root, "start-copilot.sh");
      writeFileSync(launcher, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      const agent = { ...copilotAgent, root };
      const prepared: string[] = [];
      const calls: string[][] = [];
      const controller = new TmuxController(async (args) => {
        calls.push([...args]);
        if (args[0] === "has-session") return ok();
        if (args[0] === "list-windows") return ok("control\ncopilot\n");
        if (args[0] === "display-message") return ok("1\tcopilot\t0\t0\n");
        return ok();
      }, null, null, null, noopSleep);

      const paths = issueRuntimePaths(join(root, "runtime"), 338);
      await controller.ensureSession(338, [agent], () => undefined, undefined, {
        paths,
        prepare: async (candidate) => { prepared.push(candidate.id); }
      });
      expect(prepared).toEqual(["copilot"]);
      const respawn = calls.find((args) => args.includes("respawn-pane") && args.some((part) => part.includes("--model")));
      expect(respawn?.join(" ")).toContain("--model");
      expect(respawn?.join(" ")).toContain("gpt-5.4");
      expect(respawn?.join(" ")).toContain(`COORD_COPILOT_RUNTIME=${paths.coordRoot}`);
      expect(respawn?.join(" ")).toContain("COORD_COPILOT_COMPLETE=");
      expect(respawn?.join(" ")).toContain("COORD_COPILOT_RESPONSES=");

      // startSession also carries the explicit runtime through to Copilot's launcher.
      const startCalls: string[][] = [];
      const startController = new TmuxController(async (args) => {
        startCalls.push([...args]);
        if (args[0] === "has-session") return { exitCode: 1, stdout: "", stderr: "" };
        if (args[0] === "list-sessions") return ok("");
        return ok();
      }, null, null, null, noopSleep);
      await startController.startSession(338, [agent], undefined, { paths });
      const startRespawn = startCalls.find((args) => args.includes("respawn-pane") && args.some((part) => part.includes("--model")));
      expect(startRespawn?.join(" ")).toContain(`COORD_COPILOT_RUNTIME=${paths.coordRoot}`);
      expect(startRespawn?.join(" ")).toContain("COORD_COPILOT_COMPLETE=");
      expect(startRespawn?.join(" ")).toContain("COORD_COPILOT_RESPONSES=");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("extracts ownerPaneFacts for Copilot permission prompt, trust dialog, busy chrome, and usage limits", () => {
    expect(ownerPaneFacts(
      "Allow Copilot to run this command?\n  npm test\n❯ 1. Yes\n  2. Yes, and don't ask again\n  3. No, and tell Copilot what to do differently\n↑/↓ to navigate · enter to select · esc to cancel\n",
      "copilot"
    ).permission).toBe(true);
    expect(ownerPaneFacts("Confirm folder trust\nDo you trust the files in this folder?\n", "copilot").permission).toBe(true);
    expect(ownerPaneFacts(
      "Confirm folder trust\nDo you trust the files in this folder?\n❯ Yes\n  Yes, and remember this folder for future sessions\n  No\n",
      "copilot"
    ).permission).toBe(true);
    expect(ownerPaneFacts(
      "Confirm folder trust\nDo you trust the files in this folder?\n❯ \n",
      "copilot"
    ).permission).toBe(false);
    expect(ownerPaneFacts(
      "Confirm folder trust\nDo you trust the files in this folder?\n❯ owner draft\n",
      "copilot"
    ).permission).toBe(false);
    expect(ownerPaneFacts(copilotPane("", "⠋ Thinking..."), "copilot").busy).toBe(true);
    expect(ownerPaneFacts(copilotPane("", "```\n⠋ Thinking... (esc to cancel)"), "copilot").busy).toBe(true);
    for (const line of [
      "Plan: 100% used",
      "You've hit the rate limit for this model.",
      "You've hit your session rate limit.",
      "You've reached your weekly rate limit.",
      "Session limit reached"
    ]) {
      expect(ownerPaneFacts(`${line}\n`, "copilot").exhausted, line).toBe(true);
    }
    expect(ownerPaneFacts("Plan: 100% used for the migration\n", "copilot").exhausted).toBe(false);
    expect(ownerPaneFacts("Plan: 100% used for the migration\n", "codex").exhausted).toBe(false);
    expect(ownerPaneFacts("Plan: 100% used\n", "codex").exhausted).toBe(false);
  });
});


describe("status-area-free readiness and cursor tracking (issue 403)", () => {
  const actionId = "11111111-2222-4333-8444-555555555555";
  const digest = "c".repeat(64);
  const actionPath = "/runtime/issue-403/agents/test/action.md";
  const fullPrompt = renderNudgeText(actionPath, actionId, digest);
  const rule = "─".repeat(80);
  const threeRowCustomStatus = [
    "/workspace   main ↑1 ↓2 · ready?",
    "Thinking… 3 jobs · 42%",
    `my own text · ${actionId}`
  ].join("\n");

  const foregroundFor = (id: string): string =>
    id === "antigravity" ? "agy" : id === "grok" ? "agent-host-2.0." : id === "muse" ? "muse-bin-1.4.10" : id;

  const vendorBox = (id: string, input: string, footer: string): string => {
    const tail = footer === "" ? "" : `${footer}\n`;
    switch (id) {
      case "claude":
        return markMarkerRow(`done\n${rule}\n❯ ${input}\n${rule}\n${tail}`, /^❯/, { shape: "default" });
      case "antigravity":
        return markMarkerRow(`done\n${rule}\n>${input === "" ? "" : ` ${input}`}\n${rule}\n${tail}`, /^>/, { shape: "default" });
      case "codex":
        return markMarkerRow(`done\n${rule}\n› ${input}\n${rule}\n${tail}`, /^›/, { shape: "bar" });
      case "muse":
        return markMarkerRow(`  Muse Code 1.5.5\n── Voice input (alt(option)+v to start) ──────────\n❯${input === "" ? "" : ` ${input}`}\n${rule}\n${tail}`, /^❯/, { shape: "default" });
      case "copilot":
        return markMarkerRow(`done\n${rule}\n❯${input === "" ? "" : ` ${input}`}\n${rule}\n${tail}`, /^❯/, { shape: "default" });
      case "grok":
        return markMarkerRow(
          `done\n  ╭${"─".repeat(94)}╮\n  │ ❯ ${input}   │\n  ╰${"─".repeat(94)}╯\n${tail}`,
          /│ ❯/,
          { visible: true, shape: "default" }
        );
      default:
        throw new Error(`unknown vendor ${id}`);
    }
  };

  it.each(["claude", "antigravity", "codex", "grok", "muse", "copilot"] as const)(
    "delivers once over hidden and three-row custom status areas for %s without misreading drafts or footer action IDs",
    async (id) => {
      for (const footer of ["", threeRowCustomStatus]) {
        const emptyScreen = vendorBox(id, "", footer);
        const draftScreen = vendorBox(id, "owner draft", footer);
        expect(harnessPromptReadiness(emptyScreen, id)).toEqual({ ready: true, reason: "vendor-prompt" });
        expect(pendingPromptInComposer(emptyScreen, id, actionId)).toBe(false);

        let pasted = false;
        let reserved = 0;
        const keys: string[] = [];
        const controller = new TmuxController(async (args) => {
          if (args[0] === "display-message") return ok(`0\t${foregroundFor(id)}\t0\t0\n`);
          if (args[0] === "capture-pane") {
            return ok(pasted ? vendorBox(id, fullPrompt, footer) : emptyScreen);
          }
          for (const cmd of commandsIn(args)) {
            if (cmd[0] !== "send-keys") continue;
            keys.push(cmd.at(-1)!);
            if (cmd.includes("-l")) pasted = true;
          }
          return ok();
        }, null, null, null, noopSleep);
        const agent = { id, root: "/clone", launcher: `start-${id}.sh`, delivery: "both" as const, harnessProcess: foregroundFor(id) };
        const sent = await controller.nudge(403, agent, actionPath, () => undefined, actionId, digest, () => { reserved += 1; });
        expect(sent).toMatchObject({ status: "sent", reason: "sent" });
        expect(reserved).toBe(1);
        expect(keys.filter((key) => key === fullPrompt)).toHaveLength(1);

        // An owner draft still never receives the action message.
        let draftReserved = 0;
        const draftKeys: string[] = [];
        const draftController = new TmuxController(async (args) => {
          if (args[0] === "display-message") return ok(`0\t${foregroundFor(id)}\t0\t0\n`);
          if (args[0] === "capture-pane") return ok(draftScreen);
          for (const cmd of commandsIn(args)) {
            if (cmd[0] === "send-keys") draftKeys.push(cmd.at(-1)!);
          }
          return ok();
        }, null, null, null, noopSleep);
        const blocked = await draftController.nudge(403, agent, actionPath, () => undefined, actionId, digest, () => { draftReserved += 1; });
        expect(blocked).toMatchObject({ status: "busy", reason: `${id}-composer-not-ready` });
        expect(draftReserved).toBe(0);
        expect(draftKeys.some((key) => key.includes("coordinator action"))).toBe(false);
      }
    }
  );

  it("refuses unboxed Antigravity for first review paste", async () => {
    const token = randomUUID();
    const keys: string[] = [];
    const controller = new TmuxController(async (args) => {
      if (args[0] === "display-message") {
        return ok(args.at(-1)?.includes("@coord-launch")
          ? `0:101:@1:%1:${token}.101:${args[args.indexOf("-t") + 1]}\n`
          : "0\tagy\t0\t0\n");
      }
      if (args[0] === "capture-pane") return ok("Antigravity CLI\n> \n? for shortcuts · Gemini\n");
      if (args[0] === "if-shell") keys.push(args.at(-1)!);
      return ok("coord-sent");
    }, null, null, null, noopSleep);
    const reserve = vi.fn();
    const outcome = await controller.nudge(
      403,
      { id: "antigravity", root: "/clone", launcher: "start-antigravity.sh", delivery: "both", harnessProcess: "agy" },
      actionPath,
      undefined,
      actionId,
      digest,
      reserve,
      { review: { windowId: "@1", paneId: "%1", token } }
    );
    expect(outcome).toMatchObject({ status: "busy", reason: "antigravity-composer-not-ready" });
    expect(keys).toEqual([]);
    expect(reserve).not.toHaveBeenCalled();
  });

  it("blocks Codex, Muse, Copilot, and Grok when the cursor is hidden or outside the input, and refuses Grok Enter on missing or malformed cursor", async () => {
    for (const id of ["codex", "muse", "copilot", "grok"] as const) {
      const base = stripCursor(vendorBox(id, "", threeRowCustomStatus));
      const lines = base.split("\n");
      const hidden = markMarkerRow(base, id === "codex" ? /^›/ : id === "grok" ? /│ ❯/ : /^❯/, { visible: false, shape: id === "codex" ? "bar" : "default" });
      const outside = withCursor(base, lines.length - 2, { visible: true, shape: id === "codex" ? "bar" : "default" });
      for (const screen of [hidden, outside]) {
        const keys: string[] = [];
        const controller = new TmuxController(async (args) => {
          if (args[0] === "display-message") return ok(`0\t${foregroundFor(id)}\t0\t0\n`);
          if (args[0] === "capture-pane") return ok(screen);
          if (args[0] === "send-keys") keys.push(args.at(-1)!);
          return ok();
        }, null, null, null, noopSleep);
        const agent = { id, root: "/clone", launcher: `start-${id}.sh`, delivery: "both" as const, harnessProcess: foregroundFor(id) };
        const outcome = await controller.nudge(403, agent, actionPath, () => undefined, actionId, digest);
        expect(outcome.status, `${id}`).toBe("busy");
        expect(keys, `${id}`).toEqual([]);
      }
    }

    // Grok holding this action's pending message gets no Enter without focus, with missing cursor, or with malformed cursor line.
    const pendingPlain = stripCursor(vendorBox("grok", fullPrompt, threeRowCustomStatus));
    const pendingHidden = markMarkerRow(pendingPlain, /│ ❯/, { visible: false, shape: "default" });
    const pendingMalformed = `${pendingPlain}\ncoord-cursor:bad\n`;
    for (const [label, screen, expectedReason] of [
      ["hidden cursor", pendingHidden, "grok-composer-not-ready"],
      ["missing cursor", pendingPlain, "grok-composer-not-ready"],
      ["malformed cursor line", pendingMalformed, "pane-capture-unavailable"]
    ] as const) {
      const keys: string[] = [];
      let reserved = 0;
      const controller = new TmuxController(async (args) => {
        if (args[0] === "display-message") return ok("0\tagent-host-2.0.\t0\t0\n");
        if (args[0] === "capture-pane") return ok(screen);
        if (args[0] === "send-keys") keys.push(args.at(-1)!);
        return ok();
      }, null, null, null, noopSleep);
      const outcome = await controller.nudge(
        403,
        { id: "grok", root: "/clone", launcher: "start-grok.sh", delivery: "both", harnessProcess: "agent-host" },
        actionPath,
        () => undefined,
        actionId,
        digest,
        () => { reserved += 1; }
      );
      expect(outcome, label).toMatchObject({ status: "busy", reason: expectedReason });
      expect(keys, label).toEqual([]);
      expect(reserved, label).toBe(0);
    }
  });

  it("blocks explicit confirmations even with a focused cursor while keeping Claude ❯ main working when focused", async () => {
    // Grok pending message above Press Enter to confirm gets no Enter even with cursor inside box.
    const grokDialog = vendorBox("grok", fullPrompt, "Press Enter to confirm");
    const grokKeys: string[] = [];
    const grokController = new TmuxController(async (args) => {
      if (args[0] === "display-message") return ok("0\tagent-host-2.0.\t0\t0\n");
      if (args[0] === "capture-pane") return ok(grokDialog);
      if (args[0] === "send-keys") grokKeys.push(args.at(-1)!);
      return ok();
    }, null, null, null, noopSleep);
    expect(await grokController.nudge(
      403,
      { id: "grok", root: "/clone", launcher: "start-grok.sh", delivery: "both", harnessProcess: "agent-host" },
      actionPath,
      () => undefined,
      actionId,
      digest
    )).toMatchObject({ status: "busy", reason: "grok-no-prompt" });
    expect(grokKeys).toEqual([]);

    // Claude pending message above Enter to confirm gets no key and no reservation even with cursor inside box.
    const claudeDialog = vendorBox("claude", fullPrompt, "Enter to confirm");
    const claudeKeys: string[] = [];
    let claudeReserved = 0;
    const claudeController = new TmuxController(async (args) => {
      if (args[0] === "display-message") return ok("0\tclaude\t0\t0\n");
      if (args[0] === "capture-pane") return ok(claudeDialog);
      if (args[0] === "send-keys") claudeKeys.push(args.at(-1)!);
      return ok();
    }, null, null, null, noopSleep);
    const claudeAgent = { id: "claude", root: "/clone", launcher: "start-claude.sh", delivery: "both" as const, harnessProcess: "claude" };
    expect(await claudeController.nudge(403, claudeAgent, actionPath, () => undefined, actionId, digest, () => { claudeReserved += 1; }))
      .toMatchObject({ status: "busy", reason: "claude-composer-not-ready" });
    expect(claudeKeys).toEqual([]);
    expect(claudeReserved).toBe(0);

    // Claude repo + ❯ main passes with cursor in box, and blocks with cursor hidden.
    const claudeMainFocused = vendorBox("claude", "", "repo\n  ❯ main");
    const claudeMainHidden = markMarkerRow(stripCursor(claudeMainFocused), /^❯/, { visible: false, shape: "default" });
    const runClaude = async (screen: string) => {
      const keys: string[] = [];
      const ctrl = new TmuxController(async (args) => {
        if (args[0] === "display-message") return ok("0\tclaude\t0\t0\n");
        if (args[0] === "capture-pane") return ok(screen);
        if (args[0] === "send-keys") keys.push(args.at(-1)!);
        return ok();
      }, null, null, null, noopSleep);
      return { outcome: await ctrl.nudge(403, claudeAgent, actionPath, () => undefined, actionId, digest), keys };
    };
    expect((await runClaude(claudeMainFocused)).outcome).toMatchObject({ status: "sent" });
    expect(await runClaude(claudeMainHidden)).toMatchObject({ outcome: { status: "busy", reason: "claude-composer-not-ready" }, keys: [] });

    // Single /workspace   main row passes on Muse, while two adjacent slash-menu rows still block.
    expect(harnessPromptReadiness(vendorBox("muse", "", "/workspace   main"), "muse")).toEqual({ ready: true, reason: "vendor-prompt" });
    expect(harnessPromptReadiness(vendorBox("muse", "", "/help   Show help\n/model  Switch model"), "muse"))
      .toEqual({ ready: false, reason: "muse-no-prompt" });
  });

  it("accepts a full-width custom status row below Grok's wide sidebar while still blocking a full-width dialog", async () => {
    const grokAgent = { id: "grok", root: "/clone", launcher: "start-grok.sh", delivery: "both" as const, harnessProcess: "agent-host" };
    let pasted = false;
    const controller = new TmuxController(async (args) => {
      if (args[0] === "display-message") return ok("0\tagent-host-2.0.\t0\t0\n");
      if (args[0] === "capture-pane") {
        return ok(`${besideSidebar(grokPane(pasted ? fullPrompt : ""))}full-width status line without divider\n`);
      }
      if (args[0] === "send-keys" && args.includes("-l")) pasted = true;
      return ok();
    }, null, null, null, noopSleep);
    expect(await controller.nudge(403, grokAgent, actionPath, () => undefined, actionId, digest))
      .toMatchObject({ status: "sent", reason: "sent" });

    const dialogController = new TmuxController(async (args) => {
      if (args[0] === "display-message") return ok("0\tagent-host-2.0.\t0\t0\n");
      if (args[0] === "capture-pane") return ok(`${besideSidebar(grokPane(""))}Press Enter to confirm │ details\n`);
      return ok();
    }, null, null, null, noopSleep);
    expect(await dialogController.nudge(403, grokAgent, actionPath, () => undefined, actionId, digest))
      .toMatchObject({ status: "busy", reason: "grok-no-prompt" });
  });

  it("protects unboxed Codex blank-leading-row drafts and Muse indented dividers / history rows", async () => {
    // Unboxed Codex draft with two blank leading rows and visible cursor on row 0: no key, no reservation.
    const blankLeadDraft = withCursor("done\n› \n\n  private multiline draft\n", 1, { visible: true, shape: "bar" });
    const codexKeys: string[] = [];
    let codexReserved = 0;
    const codexCtrl = new TmuxController(async (args) => {
      if (args[0] === "display-message") return ok("0\tcodex\t0\t0\n");
      if (args[0] === "capture-pane") return ok(blankLeadDraft);
      if (args[0] === "send-keys") codexKeys.push(args.at(-1)!);
      return ok();
    }, null, null, null, noopSleep);
    expect(await codexCtrl.nudge(
      403,
      { id: "codex", root: "/clone", launcher: "start-codex.sh", delivery: "both", harnessProcess: "codex" },
      actionPath,
      () => undefined,
      actionId,
      digest,
      () => { codexReserved += 1; }
    )).toMatchObject({ status: "busy", reason: "codex-composer-not-ready" });
    expect(codexKeys).toEqual([]);
    expect(codexReserved).toBe(0);

    // Muse draft containing an indented divider stays inside the draft.
    const museIndentedDivider = vendorBox("muse", "\n  ──────────\n  draft below divider", "custom status");
    expect(harnessPromptReadiness(museIndentedDivider, "muse")).toEqual({ ready: true, reason: "vendor-prompt" });
    const museKeys: string[] = [];
    const museCtrl = new TmuxController(async (args) => {
      if (args[0] === "display-message") return ok("0\tmuse-bin-1.4.10\t0\t0\n");
      if (args[0] === "capture-pane") return ok(museIndentedDivider);
      if (args[0] === "send-keys") museKeys.push(args.at(-1)!);
      return ok();
    }, null, null, null, noopSleep);
    expect(await museCtrl.nudge(
      403,
      { id: "muse", root: "/clone", launcher: "start-muse.sh", delivery: "both", harnessProcess: "muse" },
      actionPath,
      () => undefined,
      actionId,
      digest
    )).toMatchObject({ status: "busy", reason: "muse-composer-not-ready" });
    expect(museKeys).toEqual([]);

    // A ❯ history row above a divider (without a Muse top rule) is not Muse's live composer.
    expect(harnessPromptReadiness(`  Muse Code 1.5.5\n❯ earlier submitted prompt\n${rule}\n  custom status\n`, "muse"))
      .toEqual({ ready: false, reason: "muse-no-prompt" });
  });

  it("uses Codex cursor_shape regardless of footer wording and defers text/Space when shape is empty even with a generated launcher", async () => {
    const root = mkdtempSync(join(tmpdir(), "coord-codex-shape-"));
    roots.push(root);
    writeFileSync(join(root, "start-codex.sh"), "#!/bin/sh\nexec codex -c tui.vim_mode_default=false\n", { mode: 0o700 });
    const agent = { id: "codex", root, launcher: "start-codex.sh", delivery: "both" as const, harnessProcess: "codex" };

    const runCodex = async (screen: string) => {
      const keys: string[] = [];
      let reserved = 0;
      const ctrl = new TmuxController(async (args) => {
        if (args[0] === "display-message") return ok("0\tcodex\t0\t0\n");
        if (args[0] === "capture-pane") return ok(screen);
        for (const cmd of commandsIn(args)) {
          if (cmd[0] === "send-keys") keys.push(cmd.at(-1)!);
        }
        return ok();
      }, null, null, null, noopSleep);
      const outcome = await ctrl.nudge(403, agent, actionPath, () => undefined, actionId, digest, () => { reserved += 1; });
      return { outcome, keys, reserved };
    };

    // block sends i even when footer claims INSERT; bar sends no i even when footer claims Vim: Normal / NORMAL.
    const blockWithInsertFooter = markMarkerRow(`done\n${rule}\n› \n${rule}\n  INSERT · custom`, /^›/, { shape: "block" });
    expect(await runCodex(blockWithInsertFooter)).toMatchObject({
      outcome: { status: "sent" },
      keys: ["i", ` ${fullPrompt}`, "Enter"],
      reserved: 1
    });
    const barWithNormalFooter = markMarkerRow(`done\n${rule}\n› \n${rule}\n  Vim: Normal · NORMAL`, /^›/, { shape: "bar" });
    expect(await runCodex(barWithNormalFooter)).toMatchObject({
      outcome: { status: "sent" },
      keys: [fullPrompt, "Enter"],
      reserved: 1
    });

    // Empty cursor shape defers both empty prompt and unknown suggestion (no text, no Space, no reservation).
    const emptyShapeEmpty = markMarkerRow(`done\n${rule}\n› \n${rule}\n  custom`, /^›/, { shape: "" });
    expect(await runCodex(emptyShapeEmpty)).toEqual({
      outcome: { status: "busy", reason: "codex-composer-not-ready", stage: "prompt", detail: "tmux reports no cursor shape" },
      keys: [],
      reserved: 0
    });
    const emptyShapeSuggestion = markMarkerRow(`done\n${rule}\n› Try asking something\n${rule}\n  custom`, /^›/, { shape: "" });
    expect(await runCodex(emptyShapeSuggestion)).toMatchObject({
      outcome: { status: "busy", reason: "codex-composer-not-ready", stage: "prompt" },
      keys: [],
      reserved: 0
    });

    // A complete pending message still gets Enter when shape is empty.
    const emptyShapePending = markMarkerRow(`done\n${rule}\n› ${fullPrompt}\n${rule}\n  custom`, /^›/, { shape: "" });
    expect(await runCodex(emptyShapePending)).toEqual({
      outcome: { status: "sent", reason: "sent", stage: "complete", detail: "pending-prompt-submitted" },
      keys: ["Enter"],
      reserved: 1
    });
  });

  it("handles Claude and Copilot editorMode vim with Escape then i when idle, never Space or mid-turn, and stops Copilot on post-Escape dialog without reservation", async () => {
    const root = mkdtempSync(join(tmpdir(), "coord-vim-both-"));
    roots.push(root);
    mkdirSync(join(root, ".claude"), { recursive: true });
    mkdirSync(join(root, ".github/copilot"), { recursive: true });
    writeFileSync(join(root, ".claude/settings.local.json"), JSON.stringify({ editorMode: "vim" }));
    writeFileSync(join(root, ".github/copilot/settings.local.json"), JSON.stringify({ editorMode: "vim" }));

    const claudeAgent = { id: "claude", root, launcher: "start-claude.sh", delivery: "both" as const, harnessProcess: "claude" };
    const copilotAgent = { id: "copilot", root, launcher: "start-copilot.sh", delivery: "both" as const, harnessProcess: "copilot" };

    // Claude Vim idle -> Escape, i, text, Escape, Enter.
    const claudeKeys: string[] = [];
    const claudeCtrl = new TmuxController(async (args) => {
      if (args[0] === "display-message") return ok("0\tclaude\t0\t0\n");
      if (args[0] === "capture-pane") return ok(vendorBox("claude", "", threeRowCustomStatus));
      for (const cmd of commandsIn(args)) if (cmd[0] === "send-keys") claudeKeys.push(cmd.at(-1)!);
      return ok();
    }, null, null, null, noopSleep);
    expect(await claudeCtrl.nudge(403, claudeAgent, actionPath, () => undefined, actionId, digest)).toMatchObject({ status: "sent" });
    expect(claudeKeys).toEqual(["Escape", "i", ` ${fullPrompt}`, "Escape", "Enter"]);

    // Claude Vim mid-turn -> no Escape or keys.
    const claudeBusyKeys: string[] = [];
    const claudeBusyCtrl = new TmuxController(async (args) => {
      if (args[0] === "display-message") return ok("0\tclaude\t0\t0\n");
      if (args[0] === "capture-pane") return ok(markMarkerRow(`✻ Thinking… (3s · esc to interrupt)\n${rule}\n❯ \n${rule}\n  custom\n`, /^❯/, { shape: "default" }));
      if (args[0] === "send-keys") claudeBusyKeys.push(args.at(-1)!);
      return ok();
    }, null, null, null, noopSleep);
    expect(await claudeBusyCtrl.nudge(403, claudeAgent, actionPath, () => undefined, actionId, digest))
      .toMatchObject({ status: "busy", reason: "claude-composer-not-ready" });
    expect(claudeBusyKeys).toEqual([]);

    // Copilot Vim idle -> Escape, i, text, Enter; never Space on draft; never Escape mid-turn.
    let copilotTyped = false;
    const copilotKeys: string[] = [];
    const copilotSleeps: number[] = [];
    let copilotReserved = 0;
    const copilotCtrl = new TmuxController(async (args) => {
      if (args[0] === "display-message") return ok("0\tcopilot\t0\t0\n");
      if (args[0] === "capture-pane") return ok(vendorBox("copilot", copilotTyped ? fullPrompt : "", threeRowCustomStatus));
      if (args[0] === "send-keys") {
        copilotKeys.push(args.at(-1)!);
        if (args.includes("-l")) copilotTyped = true;
      }
      return ok();
    }, null, null, null, async (ms) => { copilotSleeps.push(ms); });
    expect(await copilotCtrl.nudge(403, copilotAgent, actionPath, () => undefined, actionId, digest, () => { copilotReserved += 1; }))
      .toEqual({ status: "sent", reason: "sent", stage: "complete" });
    expect(copilotKeys).toEqual(["Escape", "i", fullPrompt, "Enter"]);
    expect(copilotReserved).toBe(1);
    expect(copilotSleeps).toEqual([150, 150, 300]);

    // Copilot Vim never sends Space on suggestion text and never sends Escape mid-turn.
    for (const [label, screen, expectedReason] of [
      ["suggestion text", vendorBox("copilot", "Try asking about this repo", threeRowCustomStatus), "copilot-composer-not-ready"],
      ["running turn", markMarkerRow(`⠋ Thinking... (esc to cancel)\n${rule}\n❯\n${rule}\n  custom\n`, /^❯/, { shape: "default" }), "copilot-turn-chrome"]
    ] as const) {
      const keys: string[] = [];
      const ctrl = new TmuxController(async (args) => {
        if (args[0] === "display-message") return ok("0\tcopilot\t0\t0\n");
        if (args[0] === "capture-pane") return ok(screen);
        if (args[0] === "send-keys") keys.push(args.at(-1)!);
        return ok();
      }, null, null, null, noopSleep);
      expect(await ctrl.nudge(403, copilotAgent, actionPath, () => undefined, actionId, digest), label)
        .toMatchObject({ status: "busy", reason: expectedReason });
      expect(keys, label).toEqual([]);
    }

    // Copilot dialog appearing after Escape stops delivery at stage "prompt" with 0 reservations.
    let sawEscape = false;
    let interruptedReserved = 0;
    const interruptedKeys: string[] = [];
    const interruptedCtrl = new TmuxController(async (args) => {
      if (args[0] === "display-message") return ok("0\tcopilot\t0\t0\n");
      if (args[0] === "capture-pane") {
        return ok(sawEscape ? vendorBox("copilot", "", "Enter to confirm · Esc to cancel") : vendorBox("copilot", "", threeRowCustomStatus));
      }
      if (args[0] === "send-keys") {
        interruptedKeys.push(args.at(-1)!);
        if (args.at(-1) === "Escape") sawEscape = true;
      }
      return ok();
    }, null, null, null, noopSleep);
    expect(await interruptedCtrl.nudge(403, copilotAgent, actionPath, () => undefined, actionId, digest, () => { interruptedReserved += 1; }))
      .toMatchObject({ status: "busy", reason: "copilot-no-prompt", stage: "prompt" });
    expect(interruptedKeys).toEqual(["Escape"]);
    expect(interruptedReserved).toBe(0);
  });

  it.skipIf(!tmuxInstalled)("marks the exact captured cursor row and DECSCUSR shape on a real tmux pane with >40 scrollback lines", async () => {
    const servers = tmuxServers();
    const runner = servers.runner("main");
    const controller = new TmuxController(runner, null, null, null, noopSleep);
    const session = "coord-cursor-probe";
    const target = `${session}:0.0`;
    try {
      // Print 48 lines (pushing >40 into scrollback), place a marker at row 4 of the 8-row viewport, and set DECSCUSR block (2).
      const created = await runner([
        "new-session", "-d", "-s", session, "-x", "60", "-y", "8",
        "sh", "-c", "i=1; while [ $i -le 48 ]; do printf 'hist-%02d\\n' $i; i=$((i+1)); done; printf '\\033[4;1H› LIVE_PROMPT\\033[4;3H\\033[2 q'; exec sleep 10"
      ]);
      expect(created.exitCode).toBe(0);
      await expect.poll(async () => {
        const captured = await controller.capturePane(target);
        const cursor = paneCursor(captured);
        const line = cursor === null ? "" : captured.split("\n")[cursor.row] ?? "";
        return { visible: cursor?.visible ?? false, shape: cursor?.shape ?? "", hasMarker: line.includes("› LIVE_PROMPT") };
      }, { timeout: 5000 }).toEqual({ visible: true, shape: "block", hasMarker: true });
    } finally {
      await servers.stop();
    }
  });
});
