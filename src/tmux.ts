import { mkdtempSync, openSync, readSync, closeSync, rmSync, fstatSync, constants, accessSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { constants as osConstants, platform, tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { isGrokSeat, type AgentConfig, type OwnerUiKind } from "./state.js";
import { agentRuntimePaths, assertNoSymlink, containedPath, isPathInside } from "./paths.js";
import { agentHarnessProcess, agentNudgeKeyDefaults, agentOwnerUiDefaults, assertGrokLauncher, hasTerminalDeliveryAdapter } from "./setupWorkspace.js";
import { shellQuote } from "./agentHookSync.js";
import { sha256 } from "./hash.js";
import { redactDiagnostic } from "./resourceEvidence.js";
import type { ProcessRunner } from "./runLoop.js";
import type {
  GateReason, GrokLaunch, NudgeOutcome, OpenOwnerAgentClientsResult, OwnerReminderOutcome,
  OwnerTerminalCloser, PaneIdentity, PaneRestartOutcome, PaneState, PromptBlockedReason, ReviewPane, SessionKey, TerminalLogDir, TerminalAdapter, TerminalRecovery
} from "./terminal.js";

export type {
  GateReason, GrokLaunch, NudgeOutcome, OpenOwnerAgentClientsResult, OwnerReminderOutcome,
  OwnerTerminalCloser, PaneState, PromptBlockedReason, SessionKey, TerminalLogDir
} from "./terminal.js";

export type TmuxResult = { exitCode: number; stdout: string; stderr: string };
export type TmuxRunner = (
  args: readonly string[], input?: string, env?: NodeJS.ProcessEnv, signal?: AbortSignal
) => Promise<TmuxResult>;

export const tmuxSessionExists = async (name: string, runner: ProcessRunner, cwd: string): Promise<boolean> =>
  (await runner(["tmux", "has-session", "-t", name], cwd)).exitCode === 0;

export const runTmux: TmuxRunner = (args, input, env, signal) =>
  new Promise((resolvePromise, reject) => {
    // A C-locale client otherwise replaces even tab field separators with underscores.
    const child = spawn("tmux", ["-u", ...args], {
      stdio: ["pipe", "pipe", "pipe"],
      ...(env === undefined ? {} : { env }),
      ...(signal === undefined ? {} : { signal })
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.once("error", reject);
    child.once("close", (code) => resolvePromise({ exitCode: code ?? 1, stdout, stderr: stderr.trim() }));
    child.stdin.once("error", (error: NodeJS.ErrnoException) => {
      stderr += `${stderr === "" ? "" : "\n"}${error.code ?? error.message}`;
    });
    child.stdin.end(input ?? "");
  });

const safeName = (value: string): string => value.replace(/[^A-Za-z0-9_-]/g, "-");

/** Strip CSI / OSC sequences so readiness checks can match visible TUI text. */
export const stripAnsi = (text: string): string => {
  const esc = String.fromCharCode(0x1b);
  const bel = String.fromCharCode(0x07);
  return text
    .replace(new RegExp(`${esc}\\[[0-9;?]*[ -/]*[@-~]`, "g"), "")
    .replace(new RegExp(`${esc}\\][^${bel}${esc}]*(?:${bel}|${esc}\\\\)`, "g"), "")
    .replace(new RegExp(`${esc}.`, "g"), "");
};

export type PaneCursor = { row: number; top: number; visible: boolean; shape: string };

const CURSOR_CAPTURE_PREFIX = "coord-cursor:";
const CURSOR_CAPTURE_FORMAT = `${CURSOR_CAPTURE_PREFIX}#{history_size}:#{cursor_y}:#{cursor_flag}:#{cursor_shape}`;
const CURSOR_OSC_PREFIX = `${String.fromCharCode(0x1b)}]coord-cursor;`;
const CURSOR_OSC_PATTERN = new RegExp(`${String.fromCharCode(0x1b)}\\]coord-cursor;(\\d+);([01]);([^${String.fromCharCode(0x07)}${String.fromCharCode(0x1b)}]*)${String.fromCharCode(0x07)}`);

/** Mark a 0-indexed row of captured pane text with an in-band tmux cursor OSC sequence. */
export const withCursor = (
  text: string,
  row: number,
  cursor: { y?: number; visible?: boolean; shape?: string } = {}
): string => {
  const lines = text.split("\n");
  if (!Number.isInteger(row) || row < 0 || row >= lines.length) {
    throw new RangeError(`cursor row ${row} is outside 0..${lines.length - 1}`);
  }
  const y = cursor.y ?? row;
  const visible = cursor.visible ?? true;
  const shape = cursor.shape ?? "bar";
  lines[row] += `${CURSOR_OSC_PREFIX}${y};${visible ? 1 : 0};${shape}${String.fromCharCode(0x07)}`;
  return lines.join("\n");
};

/** Read the in-band cursor marker attached by `capturePane` or `withCursor`, if present. */
export const paneCursor = (text: string): PaneCursor | null => {
  const lines = text.split("\n");
  for (let row = 0; row < lines.length; row += 1) {
    const match = CURSOR_OSC_PATTERN.exec(lines[row]!);
    if (match === null) continue;
    const y = Number(match[1]);
    return { row, top: row - y, visible: match[2] === "1", shape: match[3] ?? "" };
  }
  return null;
};

/** Parse the trailing `display-message` cursor line emitted atomically after `capture-pane -ep -S -40`. */
const attachCapturedCursor = (stdout: string): string => {
  const withoutTrailing = stdout.endsWith("\n") ? stdout.slice(0, -1) : stdout;
  const lastNewline = withoutTrailing.lastIndexOf("\n");
  const trailer = lastNewline < 0 ? withoutTrailing : withoutTrailing.slice(lastNewline + 1);
  if (!trailer.startsWith(CURSOR_CAPTURE_PREFIX)) return stdout;
  const match = /^coord-cursor:(\d+):(\d+):([01]):([^:\n]*)$/.exec(trailer);
  if (match === null) return "";
  const body = lastNewline < 0 ? "" : withoutTrailing.slice(0, lastNewline);
  const lines = body.split("\n");
  const history = Number(match[1]);
  const y = Number(match[2]);
  const row = Math.min(40, history) + y;
  if (row < 0 || row >= lines.length) return "";
  if (stripAnsi(body).trim() === "") return `${body}\n`;
  lines[row] += `${CURSOR_OSC_PREFIX}${y};${match[3]};${match[4] ?? ""}${String.fromCharCode(0x07)}`;
  return `${lines.join("\n")}\n`;
};
// Upgraded Grok seats can still name the retired Cursor process in config.
const configuredHarness = (agent: AgentConfig) => isGrokSeat(agent.id) ? agentHarnessProcess(agent.id) : agent.harnessProcess;

/** Checks the foreground command. Prompt readiness is checked separately. */
export const harnessLooksReady = (foreground: string, expected?: string, agentId?: string): boolean => {
  if (expected === undefined || expected === "") return true;
  if (expected === "agent-host") {
    // tmux may show the truncated 2.x host, Grok itself or its Linux Bubblewrap wrapper.
    return /^agent-host-2\.[\w.-]*$/.test(foreground) ||
      (agentId !== undefined && isGrokSeat(agentId) && (foreground === "grok" || foreground === "bwrap"));
  }
  if (foreground === expected) return true;
  // Claude Code sometimes reports its version string as the pane command.
  if (expected === "claude" && /^\d+(?:\.\d+)*$/.test(foreground)) return true;
  // Antigravity may show as agy, antigravity, or node (nvm / verify UI).
  if (expected === "agy" && (foreground === "agy" || foreground === "antigravity" || foreground === "node")) {
    return true;
  }
  // Copilot CLI installed via npm (`@github/copilot`) may show `node` as foreground command.
  if (expected === "copilot" && foreground === "node") return true;
  // Muse reports its versioned binary: `muse-bin-1.4.10`, or `muse-bin-1.4.7-R6101.1`.
  if (expected === "muse" && /^muse-bin-\d[\w.-]*$/.test(foreground)) return true;
  return false;
};

export type PromptReadiness =
  | { ready: true; reason: "vendor-prompt" }
  | { ready: false; reason: PromptBlockedReason };

/**
 * In-flight status chrome, as opposed to prose that merely contains the word.
 *
 * Requiring only an ellipsis is not enough: agents on this workflow routinely
 * render `Thinking…` and `Working...` inside their own plans and reviews, so
 * the match is anchored to a line that *starts* with the status word. A quoted
 * or bulleted line (`- \`Thinking…\``, `> Thinking...`, `* Thinking...`) is
 * prose and must not match, which is why the anchor admits only whitespace and
 * the braille spinner frames a TUI actually paints — never `-`, `*`, `>`, a
 * backtick, or a middle dot, each of which starts an ordinary markdown bullet.
 *
 * The suffix covers every live form the vendors render: an ellipsis, and the
 * elapsed-timer variants `Thinking for 12s` and `Working (12s)`. Matching only
 * the ellipsis would read a running timer line as an idle prompt and type into
 * the turn — a false ready, which costs more than a false busy.
 */
const SPINNER_PREFIX = String.raw`[\s\u2800-\u28ff]*`;
const STATUS_SUFFIX = String.raw`(?:\.\.\.|\u2026|\s+for\s+\d|\s*\(\d)`;

const inFlightStatusLine = (plain: string, words: string): boolean =>
  new RegExp(String.raw`^${SPINNER_PREFIX}(?:${words})${STATUS_SUFFIX}`, "im").test(plain);

/**
 * Codex's live status line, `• Working (12s • esc to interrupt)`, above its
 * live composer. Anchored like `inFlightStatusLine`, so a quoted or bulleted
 * mention in an agent's own prose does not read as chrome, and rows in a tall
 * custom status area below the composer never push it out of the window.
 */
const codexTurnChrome = (paneText: string): boolean => {
  const lines = paneLines(paneText);
  const at = inputRow(lines, "›", paneCursor(paneText));
  return (at < 0 ? lines : lines.slice(0, at)).slice(-8)
    .some((line) => /^[\s•⠀-⣿]*Working \(.*esc to interrupt/.test(line.plain));
};

const CODEX_RULE = /^[─━═┄┅┈┉]+$/;

/**
 * Ignore each vendor's measured placeholder styling: Codex and Claude paint it
 * dim (SGR 2); Antigravity's startup hint uses palette color 103, or bright
 * black (SGR 90) from CLI 1.6.5; Muse uses
 * foreground RGB 103,108,116; Grok paints its suggested reply italic in RGB
 * 88,88,88, and typing replaces it. Other text is an unsent draft, which a
 * nudge must not append to and submit.
 */
const composerLineEmpty = (rawLine: string, vendor: "codex" | "claude" | "antigravity" | "muse" | "grok" | "copilot" = "codex"): boolean => {
  const esc = String.fromCharCode(0x1b);
  let dim = false;
  let italic = false;
  let foreground: string | null = null;
  let visible = "";
  for (const part of rawLine.slice(rawLine.search(/[❯›>]/) + 1).split(new RegExp(`(${esc}\\[[0-9;]*m)`))) {
    const sgr = new RegExp(`^${esc}\\[([0-9;]*)m$`).exec(part);
    if (sgr === null) {
      const placeholder = vendor === "codex" || vendor === "claude" || vendor === "copilot" ? dim
        : vendor === "antigravity" ? foreground === "5;103" || foreground === "90"
          : vendor === "muse" ? foreground === "2;103;108;116"
            : italic && foreground === "2;88;88;88";
      if (!placeholder) visible += stripAnsi(part);
      continue;
    }
    const codes = sgr[1] === "" ? ["0"] : sgr[1]!.split(";");
    for (let index = 0; index < codes.length; index += 1) {
      const code = codes[index];
      // Extended colours carry operands (`38;2;r;g;b`, `38;5;n`) that are not attributes.
      if (code === "38" || code === "48" || code === "58") {
        const operands = codes[index + 1] === "5" ? 2 : 4;
        if (code === "38") foreground = codes.slice(index + 1, index + operands + 1).join(";");
        index += operands;
      } else if (code === "2") dim = true;
      else if (code === "3") italic = true;
      else if (code === "23") italic = false;
      else if (code === "0") { dim = false; italic = false; foreground = null; }
      else if (code === "22") dim = false;
      else if (code === "90") foreground = code;
      else if (code === "39" || /^(?:3[0-7]|9[0-7])$/.test(code ?? "")) foreground = null;
    }
  }
  return visible.trim() === "";
};

/** `row` is the position on the screen, so blank rows still count after they are filtered out. */
type PaneLine = { raw: string; plain: string; row: number };

const paneRows = (paneText: string): PaneLine[] => paneText.split("\n").map((raw, row) => ({ raw, plain: stripAnsi(raw).trim(), row }));
const paneLines = (paneText: string): PaneLine[] => paneRows(paneText).filter((line) => line.plain !== "");
const startColumn = (line: PaneLine): number => stripAnsi(line.raw).search(/\S/);
/** A rule with text in it, such as `──── name ──`. */
const LABELLED_RULE = /^[─━═┄┅┈┉]{2,} .* [─━═┄┅┈┉]{2,}$/;
/** A box edge: a rule, or one repeated symbol in a changed box, such as `====`. */
const isEdge = (line: PaneLine | undefined): boolean => line !== undefined &&
  (CODEX_RULE.test(line.plain) || LABELLED_RULE.test(line.plain) || /^([\p{P}\p{S}])\1{3,}$/u.test(line.plain));

/** How the lines after `from`, up to `to`, relate to it: all further right than `column`, and with no blank row anywhere. */
const span = (lines: readonly PaneLine[], from: number, to: number, column: number): { indented: boolean; unbroken: boolean } => ({
  indented: lines.slice(from + 1, to + 1).every((line) => startColumn(line) > column),
  unbroken: lines[to]!.row - lines[from]!.row === to - from
});

/**
 * Index in `rows`, which starts at the input row, of the rule that closes its
 * box: the same column and width as the rule above it, which in Claude can hold
 * a label. An indented divider was typed, so it stays in the draft.
 */
const closingRule = (top: PaneLine | undefined, rows: readonly PaneLine[], marker: string): number => {
  const labelled = marker === "❯" && top !== undefined && LABELLED_RULE.test(top.plain);
  if (top === undefined || !(labelled || CODEX_RULE.test(top.plain))) return -1;
  const first = stripAnsi(rows[0]!.raw);
  const indent = first.slice(0, first.indexOf(marker));
  const edge = indent + (labelled ? top.plain.charAt(0).repeat(top.plain.length) : top.plain);
  return stripAnsi(top.raw).trimEnd() === indent + top.plain
    ? rows.findIndex((line, index) => index > 0 && stripAnsi(line.raw).trimEnd() === edge) : -1;
};

/**
 * Index of the live input row: the last one that starts with `marker` (ignoring
 * markers below a visible cursor so status lines such as `❯ main` cannot hijack
 * the live composer), unless an earlier input row owns it as draft or status
 * text. Antigravity's marker is always in the first column.
 */
const inputRow = (lines: readonly PaneLine[], marker: string, cursor: PaneCursor | null = null): number => {
  const columns = lines.map((line) =>
    line.plain.startsWith(marker) &&
    (marker !== ">" || startColumn(line) === 0) &&
    !(cursor?.visible && line.row > cursor.row)
      ? startColumn(line) : -1
  );
  const owns = (row: number, at: number): boolean => {
    const closed = row + closingRule(lines[row - 1], lines.slice(row), marker);
    const belowBox = closed > row && closed < at;
    const { indented, unbroken } = span(lines, belowBox ? closed : row, at, columns[row]!);
    if (closed > at) return indented || unbroken;
    // An edge above it, or in Codex any text, shows that the later row can be an
    // input of its own. Then a blank row between them means the earlier one is history.
    const separate = isEdge(lines[at - 1]) || (marker === "›" && lines[at]!.plain !== marker);
    if (belowBox) return indented && !isEdge(lines[at - 1]) && (unbroken || !separate);
    if (indented) return unbroken || !separate;
    // Without an edge above it, only a Codex row can own one that is not indented.
    return unbroken && !separate && (marker === "›" || isEdge(lines[row - 1]));
  };
  let at = columns.map((column) => column >= 0).lastIndexOf(true);
  for (let row = at - 1; row >= 0; row -= 1) {
    if (columns[row]! >= 0 && columns[row]! <= columns[at]! && owns(row, at)) at = row;
  }
  return at;
};

/** Dialog rows can be framed, so borders are dropped before these tests, as `ownerPaneFacts` does. */
const unframed = (line: PaneLine): string => line.plain.replace(/^[│┃]\s*|\s*[│┃]$/g, "");
/** A selected menu entry. Below an input row it means Enter would answer a menu. */
const selectedEntry = (line: PaneLine): boolean => /^[❯›▶➤→>]\s*\S/.test(unframed(line));
const withoutSelection = (text: string): string => text.replace(/^[❯›▶➤→>]\s*/, "");
/** Antigravity's background-task and subagent rows, `● [10:01:02] <command>` and `● Agent(…)`, quote free text. */
const TASK_ROW = /^● (?:\[\d|\w+\()/;
/** Two or more adjacent rows shaped like `/help   Show help` indicate a slash-command menu. */
const SLASH_MENU_ROW = /^\/[a-z][\w-]*\s{2,}\S/;
/** A row that asks something, offers choices or says what to press belongs to a dialog, not a status line. */
const DIALOG_ROW = /\?$|\by(?:es)?\s*\/\s*no?\b|^\[?\d+[.)\]]\s|^(?:allow|approve|confirm|deny|reject)\b|\b(?:enter|esc(?:ape)?|press)\b|[↑↓]/i;
const dialogRow = (rows: readonly PaneLine[], pattern = DIALOG_ROW): PaneLine | undefined =>
  rows.find((line) => selectedEntry(line) || (!TASK_ROW.test(line.plain) && pattern.test(unframed(line))));
const dialogBelow = (rows: readonly PaneLine[]): boolean => dialogRow(rows) !== undefined;

// Owners put token arrows, questions and branch names in custom footers.
// Look for recognizable choices and instructions to press a key.
const COMMAND_KEY = "(?:enter|return|esc(?:ape)?)";
const KEY_NAME = `(?:${COMMAND_KEY}|space|tab)`;
const KEY_ACTION = String.raw`(?:to\s+\w+|accept|allow|apply|approve|cancel|choose|confirm|continue|decline|deny|dismiss|exit|go back|move|navigate|proceed|reject|select|submit|toggle)`;
const CHOICE_OR_KEY = new RegExp([
  // A period can end an instruction, but "y/n.txt" and "press enter.log" are paths.
  String.raw`^\[?\d+[.)\]]\s|(?<![\w./-])y(?:es)?\s*\/\s*no?(?!\.?[\w/-])`,
  String.raw`^(?:allow|approve|confirm|deny|reject)(?:$|\s+\w)`,
  String.raw`^(?:do you want|do you trust|would you like|are you sure)\b.*\?$`,
  String.raw`(?<![\w./-])press\s+(?:any|[yn]|ctrl[+-]\w+|${KEY_NAME})(?!\.?[\w/-])`,
  String.raw`\[\s*${KEY_NAME}\s*\]|(?<![\w./-])${COMMAND_KEY}\s*[=:]`,
  // Modified keys are instructions too, except Claude/Antigravity/Copilot's ordinary mode switch.
  String.raw`(?<![\w./-])${KEY_NAME}\s+${KEY_ACTION}\b(?<!shift\+tab\s+to\s+(?:cycle|switch))`,
  String.raw`(?:↑\s*\/?\s*↓|↓\s*\/?\s*↑)\s+(?:then\s+)?(?:${KEY_NAME}|${KEY_ACTION})\b`
].join("|"), "i");

/**
 * Negative-only dialog/menu detector for rows below a composer. Allows custom
 * status lines (including `↑1 ↓2`, `ready?`, `feature/y/n`, single `/workspace   main`),
 * while blocking explicit confirmations, choices, key instructions, multi-row
 * slash-command menus, and (unless `ignoreIsolatedSelection` is set) selected entries.
 */
const statusDialogRow = (
  rows: readonly PaneLine[],
  options: { ignoreIsolatedSelection?: boolean } = {}
): PaneLine | undefined => {
  let question: PaneLine | undefined;
  let prevSlash: PaneLine | undefined;
  for (const row of rows) {
    if (TASK_ROW.test(row.plain)) { prevSlash = undefined; continue; }
    const plain = unframed(row);
    const body = withoutSelection(plain);
    if (SLASH_MENU_ROW.test(plain)) {
      if (prevSlash !== undefined && row.row === prevSlash.row + 1) return prevSlash;
      prevSlash = row;
    } else {
      prevSlash = undefined;
    }
    if (question && /^(?:[•●○*-]\s*)?(?:yes|no|cancel)(?:[,.]|(?:\s+(?:yes|no|cancel))*$)/i.test(body)) return question;
    if (body.endsWith("?")) question = row;
  }
  return rows.find((line) => {
    if (!options.ignoreIsolatedSelection && selectedEntry(line)) return true;
    if (TASK_ROW.test(line.plain)) return false;
    return CHOICE_OR_KEY.test(withoutSelection(unframed(line)));
  });
};

/** A live status row just above the input row, whatever text it starts with. */
const turnHintAbove = (rows: readonly PaneLine[]): boolean => rows.slice(-8).some((line) => /esc to interrupt/i.test(line.plain));

/** A blank row, or one that Codex's startup animation has dotted. */
const CODEX_GAP = /^[\s\u2800-\u28ff]*$/;

/**
 * Codex's input rows whatever its footer says: up to the closing rule, or up to
 * the first gap when there is no box. `empty` needs proof that nothing is typed:
 * a box, or the dim placeholder that Codex paints only then. `typed` leaves out
 * the rows under that placeholder, which cannot hold a sent message.
 */
const codexInput = (paneText: string): {
  above: PaneLine[]; rows: PaneLine[]; typed: PaneLine[]; below: PaneLine[]; indent: string;
  empty: boolean; cursorOk: boolean;
} | null => {
  const cursor = paneCursor(paneText);
  const all = paneRows(paneText);
  const lines = all.filter((line) => line.plain !== "");
  const live = lines[inputRow(lines, "›", cursor)];
  if (live === undefined) return null;
  const at = all.indexOf(live);
  const above = lines.slice(0, lines.indexOf(live));
  const rest = all.slice(at);
  const marker = stripAnsi(rest[0]!.raw);
  const closed = closingRule(above.at(-1), rest, "›");
  const gap = rest.findIndex((line, index) => index > 0 && CODEX_GAP.test(line.plain));
  const end = closed > 0 ? closed : gap > 0 ? gap : rest.length;
  const rows = rest.slice(0, end).filter((line) => line.plain !== "");
  const placeholder = live.plain !== "›" && composerLineEmpty(live.raw);
  const endExclusive = closed > 0 ? rest[closed]!.row : gap > 0 ? rest[gap]!.row + 1 : rest.at(-1)!.row + 1;
  const cursorOk = cursor === null || (cursor.visible && cursor.row >= live.row && cursor.row < endExclusive);
  return {
    above,
    rows,
    typed: placeholder ? [] : rows,
    below: rest.slice(closed > 0 ? end + 1 : end).filter((line) => !CODEX_GAP.test(line.plain)),
    indent: marker.slice(0, marker.indexOf("›")),
    empty: codexComposerEmpty(rows) && (closed > 0 || placeholder),
    cursorOk
  };
};

/** An empty Codex composer: an owner draft would be submitted with the prompt. */
const codexComposerEmpty = (composer: PaneLine[] | undefined): boolean =>
  composer?.length === 1 && composerLineEmpty(composer[0]!.raw);

/** This observation is journalled. Only allowlisted divider glyphs can be echoed. */
const codexComposerDetail = (composer: PaneLine[] | undefined): string => {
  if (!composer) return "unrecognized Codex prompt box layout";
  const first = composer[0]!;
  const continuation = composer.length > 1 && composerLineEmpty(first.raw);
  const content = continuation ? composer[1]!.plain : first.plain.slice(1).trim();
  const preview = CODEX_RULE.test(content)
    ? content.slice(0, 8) + (content.length > 8 ? "…" : "")
    : "[text redacted]";
  return `${composer.length} composer line${composer.length === 1 ? "" : "s"}, line ${continuation ? 2 : 1} ${preview}`;
};

const CODEX_NO_CURSOR_SHAPE = "tmux reports no cursor shape";

/** Codex sets DECSCUSR cursor shape: `block` in Vim NORMAL, `bar` in INSERT. */
const codexShapeKnown = (paneText: string): boolean => {
  const shape = paneCursor(paneText)?.shape ?? "";
  return shape !== "";
};

const codexVimNormal = (paneText: string): boolean => paneCursor(paneText)?.shape === "block";

const codexComposerReady = (paneText: string): boolean => {
  const input = codexInput(paneText);
  return input !== null && input.cursorOk && statusDialogRow(input.below) === undefined;
};

/** Muse's narrow 30-column voice-input top rule clips on the right with `…`. */
const MUSE_CLIPPED_RULE = /^[─━═]{2,}\s+\S.*(?:[─━═]{2,}|…)$/;
const isMuseTopRule = (line: PaneLine | undefined, column: number): boolean =>
  line !== undefined && startColumn(line) === column &&
  (CODEX_RULE.test(line.plain) || LABELLED_RULE.test(line.plain) || MUSE_CLIPPED_RULE.test(line.plain));

/**
 * Muse's live composer: the live `❯` line and any wrapped input bounded by a
 * matching-column top rule (plain, labelled or clipped) and closing bottom rule,
 * with no dialog/menu below and a valid cursor when cursor metadata is present.
 * Indented dividers stay inside the draft. Any footer text is ignored unless it
 * looks like a dialog or multi-row slash menu.
 */
const museComposer = (paneText: string): PaneLine[] | null => {
  const cursor = paneCursor(paneText);
  const lines = paneLines(paneText);
  const composerAt = inputRow(lines, "❯", cursor);
  if (composerAt < 1) return null;
  const column = startColumn(lines[composerAt]!);
  if (!isMuseTopRule(lines[composerAt - 1], column)) return null;
  const ruleAt = lines.findIndex((line, index) => index > composerAt && CODEX_RULE.test(line.plain) && startColumn(line) === column);
  if (ruleAt < 0) return null;
  if (cursor !== null && !(cursor.visible && cursor.row >= lines[composerAt]!.row && cursor.row < lines[ruleAt]!.row)) return null;
  if (statusDialogRow(lines.slice(ruleAt + 1)) !== undefined) return null;
  return lines.slice(composerAt, ruleAt);
};

const museComposerEmpty = (paneText: string): boolean => {
  const composer = museComposer(paneText);
  return composer !== null && composerLineEmpty(composer.map((line) => line.raw).join("\n"), "muse");
};

/**
 * Muse keeps an empty composer painted during a turn; its status line just
 * above it (`◈ Thinking (3s · esc to interrupt)`) is the busy signal. Enter
 * would steer that turn, so this blocks every key. Narrow panes shorten that
 * line (`runn… (24s · esc to interrupt)`) or clip it (`◇ Thinking (0s · esc to
 * interr`), so the elapsed timer `(3s ·` is matched, not the glyph or the
 * suffix; a reply that merely mentions "esc to interrupt" is prose. Finished
 * items show their duration without the parenthesis (`· 20s · ctrl+o`).
 */
const museTurnChrome = (paneText: string): boolean => {
  const lines = paneLines(paneText);
  const composerAt = inputRow(lines, "❯", paneCursor(paneText));
  return (composerAt < 0 ? lines : lines.slice(0, composerAt))
    .filter((line) => !line.plain.startsWith("─")).slice(-4)
    .some((line) => /\((?:\d+[hm] )*\d+s(?: ·|$)/.test(line.plain));
};

/**
 * Match composer rows against expected prompts while preserving interior
 * whitespace. When `wrapBounds` is provided (from a ruled box's top/bottom
 * border width), joining rows requires physical soft-wrap evidence:
 * - word-boundary wrap: adding `" " + nextWord` to the previous row would exceed `width`
 * - delimiter soft-wrap: breaking at `/`, `-`, etc. where the next segment would overflow `width`
 * - mid-word wrap: the previous row filled the box (`prevCols >= width - 1`)
 * - wrapped rows stay within `width` and continuation lines use standard indent (0 or 2).
 */
const delimWrapOverflow = (prevRaw: string, rest: string, prevCols: number, width: number): boolean => {
  if (/[/\\\-_.:]$/.test(prevRaw)) {
    const delim = prevRaw.slice(-1);
    const nextSeg = delim === "/" || delim === "\\"
      ? (rest.match(/^[^\s/\\]+[/\\]?/)?.[0] ?? "")
      : (rest.match(/^[^\s/\\\-_.:]+[/\\\-_.:]?/)?.[0] ?? "");
    return nextSeg !== "" && prevCols + nextSeg.length >= width - 2;
  }
  if (/^[/\\\-_.:]/.test(rest)) {
    const delim = rest.slice(0, 1);
    const nextSeg = delim === "/" || delim === "\\"
      ? (rest.match(/^[/\\][^\s/\\]*/)?.[0] ?? "")
      : (rest.match(/^[/\\\-_.:][^\s/\\\-_.:]*/)?.[0] ?? "");
    return nextSeg !== "" && prevCols + nextSeg.length >= width - 2;
  }
  return false;
};

const rowsHoldPrompt = (
  rows: readonly PaneLine[] | undefined,
  messages: readonly string[],
  wrapBounds?: { width: number; indent: number }
): boolean => {
  if (!rows || rows.length === 0) return false;
  return messages.some((message) => {
    let rest = message;
    for (const [index, row] of rows.entries()) {
      const raw = stripAnsi(row.raw).trimEnd();
      const text = index === 0 ? raw.replace(/^\s*[❯>] ?/, "") : row.plain;
      if (text === "") return false;
      if (index > 0) {
        const consumedSpace = /^\s/.test(rest) && !rest.startsWith(text);
        if (wrapBounds !== undefined) {
          const prevRaw = stripAnsi(rows[index - 1]!.raw).trimEnd();
          const prevCols = prevRaw.length - wrapBounds.indent;
          const contIndent = startColumn(row) - wrapBounds.indent;
          if (contIndent !== 0 && contIndent !== 2) return false;
          if (consumedSpace) {
            const nextWord = rest.slice(1).match(/^\S+/)?.[0] ?? "";
            if (nextWord === "" || prevCols + 1 + nextWord.length <= wrapBounds.width) return false;
          } else if (prevCols < wrapBounds.width - 1 && !delimWrapOverflow(prevRaw, rest, prevCols, wrapBounds.width)) {
            return false;
          }
        }
        if (consumedSpace) rest = rest.slice(1);
      }
      if (!rest.startsWith(text)) return false;
      if (wrapBounds !== undefined && rows.length > 1 && raw.length - wrapBounds.indent > wrapBounds.width) return false;
      rest = rest.slice(text.length);
    }
    return rest.trimEnd() === "";
  });
};

/**
 * Require the whole current prompt for Muse, Antigravity and after probing a
 * draft. Owner notes quoting the action ID do not authorize a submit.
 */
const wholePromptPending = (rows: PaneLine[] | undefined, actionPath: string, actionId: string, actionDigest?: string): boolean => {
  const typed = rows?.map((line) => line.plain).join("").replace(/^[❯›>]/, "").replace(/\s+/g, "");
  return typed !== undefined && [false, true].some((resend) =>
    renderNudgeText(actionPath, actionId, actionDigest, resend).replace(/\s+/g, "") === typed);
};

/**
 * Antigravity's, Claude's or Copilot's input box: the live input row and the
 * rest of its text between two matching rules. Unindented rows with a blank row
 * among them are a transcript between dividers instead. The box stays painted
 * during a turn, so it is not evidence of idleness. Status and task rows can
 * follow it.
 */
const ruledComposer = (
  paneText: string,
  marker: ">" | "❯",
  cursor: PaneCursor | null = paneCursor(paneText)
): { above: PaneLine[]; rows: PaneLine[]; below: PaneLine[]; width: number; indent: number; bottomRow: number } | null => {
  const lines = paneLines(paneText);
  const at = inputRow(lines, marker, cursor);
  if (at < 1) return null;
  const top = lines[at - 1]!;
  const end = closingRule(top, lines.slice(at), marker);
  if (end < 0) return null;
  const { indented, unbroken } = span(lines, at, at + end - 1, startColumn(lines[at]!));
  return indented || unbroken
    ? {
        above: lines.slice(0, at - 1),
        rows: lines.slice(at, at + end),
        below: lines.slice(at + end + 1),
        width: top.plain.length,
        indent: startColumn(top),
        bottomRow: lines[at + end]!.row
      }
    : null;
};

/**
 * Nothing typed on this input row or under it, and no menu open below. Under a
 * box edge, only the other edge can follow an empty row; other text is a draft.
 */
const emptyInputAt = (lines: readonly PaneLine[], at: number, vendor: "antigravity" | "claude"): boolean => {
  const next = lines[at + 1];
  return composerLineEmpty(lines[at]!.raw, vendor) && !lines.slice(at + 1).some(selectedEntry) && (next === undefined ||
    (startColumn(next) <= startColumn(lines[at]!) && (!isEdge(lines[at - 1]) || isEdge(next))));
};

/**
 * A running Antigravity turn paints a braille spinner row above the box, with
 * any text after it (`⣷ Reading file...`), up to nine rows up when it lists its
 * steps. Rows before the last code fence are quoted output, not live chrome.
 */
const antigravityTurnChrome = (paneText: string): boolean => {
  const box = ruledComposer(paneText, ">");
  const rows = box?.above ?? paneLines(paneText);
  const fence = rows.map((line) => /^(?:```|~~~)/.test(line.plain)).lastIndexOf(true);
  return rows.slice(fence + 1).slice(-16)
    .some((line) => /^[\u2801-\u28ff]\s/.test(line.plain) || inFlightStatusLine(line.plain, "Thinking"));
};

/** A visible input row with no dialog open below it. Older layouts have no box but name the vendor above the input. */
const antigravityPrompt = (paneText: string): boolean => {
  const cursor = paneCursor(paneText);
  const box = ruledComposer(paneText, ">", cursor);
  if (box !== null) {
    if (cursor !== null && !(cursor.visible && cursor.row >= box.rows[0]!.row && cursor.row < box.bottomRow)) return false;
    return statusDialogRow(box.below) === undefined;
  }
  const lines = paneLines(paneText);
  const at = inputRow(lines, ">", cursor);
  if (at < 0) return false;
  if (cursor !== null && !(cursor.visible && cursor.row === lines[at]!.row)) return false;
  return lines.slice(0, at).some((line) => /Antigravity|Gemini/i.test(line.plain)) &&
    emptyInputAt(lines, at, "antigravity") &&
    statusDialogRow(lines.slice(at + 1)) === undefined;
};

/**
 * On terminals of 140 columns or more, Grok 2.0.25 opens a sidebar to the left
 * of the conversation, with a `│` after it on every row of the framed box.
 * Require the divider only on the box's own rows; keep full-width rows below
 * the box whole so custom status lines pass and full-width dialogs still block.
 */
const withoutGrokSidebar = (paneText: string): string => {
  const rows = paneText.split("\n");
  const plain = rows.map(stripAnsi);
  const cursor = paneCursor(paneText);
  const at = plain.map((line, index) => line.includes("│ ❯") && !(cursor?.visible && index > cursor.row)).lastIndexOf(true);
  if (at < 1 || !/^[^│]*│\s+│ ❯/.test(plain[at]!) || !/^[^│]*│\s+╭─/.test(plain[at - 1]!)) return paneText;
  let end = -1;
  for (let index = at + 1; index < plain.length; index += 1) {
    if (/^[^│]*│\s+╰─.*╯\s*$/.test(plain[index]!)) { end = index; break; }
    if (!/^[^│]*│\s+│.*│\s*$/.test(plain[index]!)) return paneText;
  }
  if (end < 0) return paneText;
  const sidebarWidth = plain[at - 1]!.indexOf("│");
  return rows.map((row, index) => {
    if (index <= end) return row.includes("│") ? row.slice(row.indexOf("│") + 1) : row;
    const bar = plain[index]!.indexOf("│");
    if (bar < 0) return row;
    const prefix = plain[index]!.slice(0, bar);
    return prefix.trim() === "" || prefix.length === sidebarWidth ? row.slice(row.indexOf("│") + 1) : row;
  }).join("\n");
};

/**
 * Grok's live composer: a closed box whose first row starts with `❯`, inside
 * the visible viewport, with no dialog below it. Focus requires a known, visible
 * tmux cursor inside the box rows. Sign-in, trust and permission screens replace
 * the box, and Enter would answer them, so any other screen fails closed.
 */
const grokComposer = (paneText: string): { above: PaneLine[]; rows: PaneLine[]; focused: boolean } | null => {
  const cursor = paneCursor(paneText);
  const lines = paneLines(withoutGrokSidebar(paneText));
  const start = lines.map((line) => /^│ ❯/.test(line.plain) && !(cursor?.visible && line.row > cursor.row)).lastIndexOf(true);
  if (start < 1 || !/^╭─.*╮$/.test(lines[start - 1]!.plain)) return null;
  const end = lines.findIndex((line, index) => index > start && !/^│.*│$/.test(line.plain));
  if (!/│$/.test(lines[start]!.plain) || end < 0 || !/^╰─.*╯$/.test(lines[end]!.plain)) return null;
  if (cursor !== null && lines[start - 1]!.row < cursor.top) return null;
  if (statusDialogRow(lines.slice(end + 1)) !== undefined) return null;
  const focused = cursor !== null && cursor.visible && cursor.row >= lines[start]!.row && cursor.row < lines[end]!.row;
  return { above: lines.slice(0, start - 1), rows: lines.slice(start, end), focused };
};

/** The box stays visible during a turn; its status row above ends in `[stop]`. */
const grokTurnChrome = (paneText: string): boolean =>
  (grokComposer(paneText)?.above ?? paneLines(paneText)).slice(-8).some((line) => /\[stop\]$/.test(line.plain));

/** Idle and empty, with a known cursor outside the box: Grok 2.0.25 shows this hint in the box. */
const grokAwaitsFocus = (paneText: string): boolean => {
  if (paneCursor(paneText) === null) return false;
  const composer = grokComposer(paneText);
  return composer?.focused === false && /^│ ❯ Build anything\s*│$/.test(composer.rows.map((line) => line.plain).join("\n")) &&
    !grokTurnChrome(paneText);
};

/** Focused, and empty or holding only the measured one-line suggestion. */
const grokComposerEmpty = (paneText: string): boolean => {
  const { rows, focused } = grokComposer(paneText) ?? {};
  return focused === true && rows?.length === 1 && composerLineEmpty(rows[0]!.raw.slice(0, rows[0]!.raw.lastIndexOf("│")), "grok");
};

/**
 * The focused composer holds exactly one of these messages; without focus, Enter
 * would act on the transcript. Grok wraps between words and inside paths, and a
 * wrap may hide one space. Spaces elsewhere count, so a draft naming a different
 * path is never submitted. A blank row is an edit, except the one Grok 2.0.25
 * adds for its cursor when the text exactly fills the last line, which leaves
 * one space before the border.
 */
const grokComposerHolds = (paneText: string, messages: readonly string[]): boolean => {
  const { rows, focused } = grokComposer(paneText) ?? {};
  if (rows === undefined || !focused || grokComposerEmpty(paneText)) return false;
  return messages.some((message) => {
    let rest = message;
    for (const [index, row] of rows.entries()) {
      const text = row.plain.slice(4, -1).trimEnd();
      if (text === "") return rest === "" && index === rows.length - 1 && /\S │$/.test(rows[index - 1]?.plain ?? "");
      if (index > 0 && /^\s/.test(rest) && !rest.startsWith(text)) rest = rest.slice(1);
      if (!rest.startsWith(text)) return false;
      rest = rest.slice(text.length);
    }
    return rest.trimEnd() === "";
  });
};

const copilotComposer = (paneText: string): ReturnType<typeof ruledComposer> => {
  const cursor = paneCursor(paneText);
  const box = ruledComposer(paneText, "❯", cursor);
  if (box === null) return null;
  if (cursor !== null && !(cursor.visible && cursor.row >= box.rows[0]!.row && cursor.row < box.bottomRow)) return null;
  if (statusDialogRow(box.below) !== undefined) return null;
  return box;
};

const copilotComposerEmpty = (paneText: string): boolean => {
  const box = copilotComposer(paneText);
  return box !== null && box.rows.length === 1 && composerLineEmpty(box.rows[0]!.raw, "copilot");
};

const copilotComposerHolds = (paneText: string, messages: readonly string[]): boolean => {
  const box = copilotComposer(paneText);
  if (box === null || copilotComposerEmpty(paneText)) return false;
  return rowsHoldPrompt(box.rows, messages, { width: box.width, indent: box.indent });
};

const copilotTurnChrome = (paneText: string): boolean => {
  const lines = stripAnsi(paneText).split("\n");
  const box = copilotComposer(paneText);
  const cutoff = box !== null && box.rows[0] !== undefined
    ? Math.max(0, box.rows[0].row - 1)
    : lines.length;
  // A pane capture can begin mid-code-block when the opening fence scrolled offscreen.
  // Live turn chrome always renders below the last visible fence.
  const beforeComposer = lines.slice(0, cutoff);
  const lastFence = beforeComposer.map((line) => /^\s*(?:```|~~~)/.test(line)).lastIndexOf(true);
  const live = beforeComposer
    .slice(lastFence + 1)
    .filter((line) => !/^\s*[-*>`]/.test(line) && line.trim() !== "")
    .slice(-8);
  const liveText = live.join("\n");
  const nonMenuText = live.filter((line) => !/(?:to navigate|enter to select|to confirm)/i.test(line)).join("\n");
  return /esc to (?:cancel|interrupt)/i.test(nonMenuText) ||
    inFlightStatusLine(liveText, "Thinking|Working|Running|Generating|Compacting|Retrying") ||
    /^[ \t]*[\u2800-\u28ff][ \t]+\S/m.test(liveText);
};

const TRUST_DIALOG = /trust this folder|^[ \t]*(?:│[ \t]*)?(?:⚠\uFE0F?[ \t]*)?(?:workspace trust required|confirm folder trust|do you trust the (?:contents of this directory|files in this folder)\?|trust this workspace\??)[ \t]*│?[ \t]*$/im;
const VERIFY_OVERLAY = /Verifying your account|account eligibility|Please try again shortly/i;

/** Active unquoted terminal lines, not prose discussing a past limit. Fail closed. */
const claudeUsageRow = (plain: string): string | undefined => {
  // Keep the line anchor to reject quoted prose, but admit TUI spinners/boxes.
  const prefix = String.raw`${SPINNER_PREFIX}(?:[│┃⏸⏳!⎿●]${SPINNER_PREFIX})*`;
  const usage = new RegExp(String.raw`^${prefix}(?:Usage limit (?:reached|reset)|(?:You've|You’ve|You have) hit your(?: .+)? limit|continuing (?:automatically|shortly)|Your usage limit has reset|Automatic continue (?:cancelled|canceled|stopped)|Wait here, then continue automatically)`, "im");
  return plain.trimEnd().split("\n").slice(-12).find((row) => usage.test(row));
};

/** A composer input line: `❯` (Claude, Muse), `›` (Codex), `>` (Antigravity), `│ ❯` (Grok's box). */
const COMPOSER_LINE = /^(?:[❯›>]|│ ❯)/;

/** Last composer line index, ignoring markers below a visible tmux cursor. */
const composerLineIndex = (plainLines: readonly string[], cursor: PaneCursor | null): number =>
  plainLines.map((line, index) => COMPOSER_LINE.test(line.trim()) && !(cursor?.visible && index > cursor.row)).lastIndexOf(true);

/**
 * An empty input marker with no draft, menu or dialog below it. Used solely for a
 * session whose hooks report idle, when branding, rules or status text changed.
 * Another vendor's marker, or an indented one, does not show where to type.
 */
const bareInputMarker = (paneText: string, vendor: "antigravity" | "claude"): boolean => {
  const cursor = paneCursor(paneText);
  const lines = paneLines(paneText);
  const at = lines.map((line) => COMPOSER_LINE.test(line.plain) && !(cursor?.visible && line.row > cursor.row)).lastIndexOf(true);
  return at >= 0 && (vendor === "claude" ? /^[>›]/ : /^>/).test(stripAnsi(lines[at]!.raw)) &&
    inputRow(lines, lines[at]!.plain.charAt(0), cursor) === at && emptyInputAt(lines, at, vendor) &&
    !turnHintAbove(lines.slice(0, at)) && statusDialogRow(lines.slice(at + 1)) === undefined;
};

const holdsActionId = (rows: readonly PaneLine[] | undefined, actionId: string): boolean =>
  (rows ?? []).map((line) => line.plain).join("").replace(/\s+/g, "").includes(actionId);

const startsWithActionPrompt = (rows: readonly PaneLine[], actionId: string): boolean => {
  const typed = rows.map((line) => line.plain).join("").slice(1).replace(/\s+/g, "");
  return ["", RESEND_PREFIX].some((prefix) =>
    typed.startsWith(`${prefix}Read and execute coordinator action ${actionId}`.replace(/\s+/g, "")));
};

/**
 * Claude's input. Explicit confirmations below the input always block ordinary
 * delivery; an isolated selection marker such as `❯ main` blocks only when a
 * known cursor is hidden or outside the closed box. Outside a closed box, where
 * text ends is unknown, so it is empty only if its row and the next one show
 * that, and it holds this action's message only if it starts with it.
 */
const claudeInput = (paneText: string): { empty: boolean; holds: (actionId: string) => boolean } => {
  const cursor = paneCursor(paneText);
  const box = ruledComposer(paneText, "❯", cursor);
  if (box !== null) {
    const cursorOutside = cursor !== null && !(cursor.visible && cursor.row >= box.rows[0]!.row && cursor.row < box.bottomRow);
    const blocked = statusDialogRow(box.below, { ignoreIsolatedSelection: !cursorOutside }) !== undefined;
    return {
      empty: !blocked && box.rows.length === 1 && composerLineEmpty(box.rows[0]!.raw, "claude"),
      holds: (actionId) => !blocked && holdsActionId(box.rows, actionId)
    };
  }
  const lines = paneLines(paneText);
  const live = inputRow(lines, "❯", cursor);
  const at = live < 0
    ? lines.map((line) => COMPOSER_LINE.test(line.plain) && !(cursor?.visible && line.row > cursor.row)).lastIndexOf(true)
    : live;
  const cursorOutside = at >= 0 && cursor !== null && !(cursor.visible && cursor.row >= lines[at]!.row);
  const blocked = at >= 0 && statusDialogRow(lines.slice(at + 1), { ignoreIsolatedSelection: !cursorOutside }) !== undefined;
  return {
    empty: !blocked && (live < 0 ? bareInputMarker(paneText, "claude") : emptyInputAt(lines, live, "claude")),
    holds: (actionId) => !blocked && at >= 0 && startsWithActionPrompt(lines.slice(at), actionId)
  };
};

/**
 * True when this action's prompt is still sitting unsent in the composer, so a
 * resend submits it instead of typing it a second time. Reads only each
 * vendor's bounded input rows (never status rows below the composer). Without a
 * closed box, the input must start with this action's message. Wrapping can
 * split the UUID, so whitespace is ignored.
 */
export const pendingPromptInComposer = (paneText: string, agentId: string, actionId: string): boolean => {
  if (agentId === "claude") return claudeInput(paneText).holds(actionId);
  if (agentId === "codex") {
    const input = codexInput(paneText);
    return input !== null && input.cursorOk && statusDialogRow(input.below) === undefined && holdsActionId(input.typed, actionId);
  }
  if (isGrokSeat(agentId)) {
    const box = grokComposer(paneText);
    return box?.focused === true && holdsActionId(box.rows, actionId);
  }
  if (agentId === "muse") {
    const rows = museComposer(paneText);
    return rows !== null && holdsActionId(rows, actionId);
  }
  if (agentId === "copilot") {
    const box = copilotComposer(paneText);
    return box !== null && holdsActionId(box.rows, actionId);
  }
  if (agentId === "antigravity") {
    const cursor = paneCursor(paneText);
    const box = ruledComposer(paneText, ">", cursor);
    if (box !== null) {
      if (cursor !== null && !(cursor.visible && cursor.row >= box.rows[0]!.row && cursor.row < box.bottomRow)) return false;
      return statusDialogRow(box.below) === undefined && holdsActionId(box.rows, actionId);
    }
    const lines = paneLines(paneText);
    const at = inputRow(lines, ">", cursor);
    return at >= 0 && startsWithActionPrompt(lines.slice(at), actionId);
  }
  const lines = paneLines(paneText);
  const composerAt = lines.map((line) => COMPOSER_LINE.test(line.plain)).lastIndexOf(true);
  return composerAt >= 0 && startsWithActionPrompt(lines.slice(composerAt), actionId);
};

/**
 * Watchdog activity: a digest of the pane above its live composer line. The
 * owner's draft and the vendor footer/status line below the composer are
 * ignored; spinners and elapsed-time chrome above it still change the digest.
 */
export const paneActivityDigest = (paneText: string): string => {
  const cursor = paneCursor(paneText);
  const lines = stripAnsi(withoutGrokSidebar(paneText)).split("\n");
  const composerAt = composerLineIndex(lines, cursor);
  return sha256((composerAt < 0 ? lines : lines.slice(0, composerAt)).join("\n"));
};

/** Watchdog-only evidence; delivery readiness and explicit reminders keep their
 * own authority. Ignore drafts, footers, and fenced/quoted discussion of chrome. */
export const paneHasBusyIndicator = (paneText: string, agentId: string): boolean => {
  if (isGrokSeat(agentId)) return grokTurnChrome(paneText);
  const cursor = paneCursor(paneText);
  const lines = stripAnsi(paneText).split("\n");
  const composerAt = composerLineIndex(lines, cursor);
  let fenced = false;
  const live = (composerAt < 0 ? lines : lines.slice(0, composerAt)).filter((line) => {
    if (/^\s*(?:```|~~~)/.test(line)) { fenced = !fenced; return false; }
    return !fenced && !/^\s*[-*>`]/.test(line);
  }).filter((line) => line.trim() !== "").slice(-8).join("\n");
  switch (agentId) {
    case "codex": return codexTurnChrome(live);
    case "muse": return museTurnChrome(live);
    case "antigravity": return inFlightStatusLine(live, "Generating|Running|Working|Thinking") || antigravityTurnChrome(paneText);
    case "copilot": return copilotTurnChrome(paneText);
    default: return false;
  }
};

/**
 * Whether the TUI has an idle prompt that can accept typed input, and why not.
 *
 * Process-name readiness alone is not enough: Antigravity/`agy` can be
 * foreground during splash while keys are discarded; Claude may still be on the
 * trust dialog. These are keystroke-safety checks, not idle detection.
 */
export const harnessPromptReadiness = (
  paneText: string,
  agentId: string
): PromptReadiness => {
  const plain = stripAnsi(paneText);
  const ready = (): PromptReadiness => ({ ready: true, reason: "vendor-prompt" });
  // Grok needs positive evidence of its own composer, whatever the transcript says.
  if (isGrokSeat(agentId) && grokComposer(paneText) !== null) {
    return grokTurnChrome(paneText) ? { ready: false, reason: "grok-turn-chrome" } : ready();
  }
  // Match a dialog's own lines (including its box and warning icon), not
  // phrases quoted in prose above an idle prompt.
  if (TRUST_DIALOG.test(plain)) {
    return { ready: false, reason: "trust-dialog" };
  }
  if (isGrokSeat(agentId)) return { ready: false, reason: "grok-no-prompt" };
  switch (agentId) {
    case "claude":
      if (claudeUsageRow(plain) !== undefined) return { ready: false, reason: "claude-usage-wait" };
      if (inputRow(paneLines(paneText), "❯", paneCursor(paneText)) >= 0) return ready();
      return { ready: false, reason: "claude-no-prompt" };
    case "antigravity": {
      // Escape cancels an in-flight turn; do not nudge while working.
      // For a closed box, scan turn chrome strictly above the box.
      const box = ruledComposer(paneText, ">");
      const turnText = box === null ? plain : (() => {
        const fence = box.above.map((line) => /^(?:```|~~~)/.test(line.plain)).lastIndexOf(true);
        return box.above.slice(fence + 1).map((line) => line.plain).join("\n");
      })();
      if (/esc to cancel/i.test(turnText) || inFlightStatusLine(turnText, "Generating|Running|Working") || antigravityTurnChrome(paneText)) {
        return { ready: false, reason: "antigravity-turn-chrome" };
      }
      // Account-verify overlay still shows `>` / Accept-edits; keys are discarded.
      if (VERIFY_OVERLAY.test(plain)) {
        return { ready: false, reason: "antigravity-verify-overlay" };
      }
      return antigravityPrompt(paneText) ? ready() : { ready: false, reason: "antigravity-no-prompt" };
    }
    case "codex":
      // Codex accepts keys once the process is up; block only on its live turn status.
      if (codexTurnChrome(paneText)) return { ready: false, reason: "codex-turn-chrome" };
      return ready();
    case "muse":
      if (museTurnChrome(paneText)) return { ready: false, reason: "muse-turn-chrome" };
      if (museComposer(paneText) === null) return { ready: false, reason: "muse-no-prompt" };
      return ready();
    case "copilot":
      if (copilotTurnChrome(paneText)) return { ready: false, reason: "copilot-turn-chrome" };
      if (copilotComposer(paneText) === null) return { ready: false, reason: "copilot-no-prompt" };
      return ready();
    default:
      return ready();
  }
};

/**
 * Automatic Vim prelude without reading footer text. Claude uses an idempotent
 * `Escape` then `i` only when `editorMode: "vim"` is explicitly configured;
 * Codex uses `cursor_shape` (`block`), Copilot uses a guarded idle prelude in
 * `deliverSplitPrompt`, and all other agents take no automatic prelude.
 */
export const vimInsertPrelude = (_paneText: string, agentId: string, editorMode?: unknown): readonly string[] =>
  agentId === "claude" && editorMode === "vim" ? ["Escape", "i"] : [];

const readEditorMode = (agentRoot: string, vendor: "claude" | "copilot"): unknown => {
  const rel = vendor === "claude" ? ".claude/settings.local.json" : ".github/copilot/settings.local.json";
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(agentRoot, rel), "utf8"));
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as { editorMode?: unknown }).editorMode : undefined;
  } catch {
    return undefined;
  }
};

const claudeNudgePrelude = (root: string): readonly string[] =>
  vimInsertPrelude("", "claude", readEditorMode(root, "claude"));

/** Resolve configured or default prelude/submit keys for an agent nudge. */
export const resolveNudgeKeys = (
  agent: AgentConfig,
  paneText = ""
): { prelude: readonly string[]; submit: readonly string[] } => {
  // Pull delivery still permits owner reminders. OpenCode has no vim prelude;
  // Escape interrupts, and its Enter must not take the legacy submit repair.
  if (agent.id === "opencode") {
    const defaults = agentOwnerUiDefaults(agent.id);
    return { prelude: agent.nudgePrelude ?? defaults.nudgePrelude, submit: agent.nudgeSubmit ?? defaults.nudgeSubmit };
  }
  // Saved Cursor vim keys must not reach Grok: Escape interrupts its turn.
  if (isGrokSeat(agent.id)) return { prelude: [], submit: ["Enter"] };
  const defaults = agentOwnerUiDefaults(agent.id);
  const configuredPrelude = agent.nudgePrelude ?? defaults.nudgePrelude;
  const prelude = configuredPrelude.length > 0 ? configuredPrelude
    : agent.id === "claude" ? claudeNudgePrelude(agent.root)
      : vimInsertPrelude(paneText, agent.id);
  let rawSubmit = agent.nudgeSubmit ?? defaults.nudgeSubmit;
  if (agent.id === "codex") {
    const legacy = (rawSubmit.length === 2 && rawSubmit[0] === "C-j" && rawSubmit[1] === "C-m") ||
      (rawSubmit.length === 1 && rawSubmit[0] === "C-m");
    return { prelude, submit: legacy ? ["Enter"] : rawSubmit };
  }
  // Escape interrupts a running Muse or Copilot turn; never send it, even from stale config.
  if (agent.id === "muse" || agent.id === "copilot") {
    const submit = rawSubmit.filter((key) => key !== "Escape");
    return { prelude: prelude.filter((key) => key !== "Escape"), submit: submit.length > 0 ? submit : defaults.nudgeSubmit };
  }
  // #28 applied Escape+Enter to Antigravity; there Escape cancels.
  if (
    agent.id === "antigravity" &&
    rawSubmit.length === 2 &&
    rawSubmit[0] === "Escape" &&
    rawSubmit[1] === "Enter"
  ) {
    rawSubmit = defaults.nudgeSubmit;
  }
  // #26/#27 left many Claude runtimes on bare Enter/C-m.
  // Antigravity wants bare Enter; only upgrade stale C-m there.
  const staleBareSubmit =
    rawSubmit.length === 1 &&
    (agent.id === "antigravity"
      ? rawSubmit[0] === "C-m"
      : rawSubmit[0] === "Enter" || rawSubmit[0] === "C-m");
  const submit = staleBareSubmit ? defaults.nudgeSubmit : rawSubmit;
  return { prelude, submit };
};

/** Let the TUI finish recognizing pasted text before its first submit key. */
export const NUDGE_AFTER_TEXT_MS = 300;
/** Keep Escape and Enter separate so the TUI does not interpret Alt+Enter. */
export const NUDGE_BETWEEN_SUBMIT_MS = 150;
/** Let a vim mode key (`i`, `a`, Escape) land as its own event before the next key or text. */
export const NUDGE_AFTER_PRELUDE_MS = 150;
/**
 * Antigravity under tmux often paints `⚠ Verifying your account...` a beat after
 * the idle `>` prompt. Typing then discards the nudge. Wait, then recapture.
 */
export const NUDGE_BEFORE_ANTIGRAVITY_MS = 2500;

/** The resend prefix precedes the identity: the prompt parser reads `at <path>` to end of line. */
export const RESEND_PREFIX = "If you already wrote complete for this action, only write its ready file. ";

export const renderNudgeText = (actionPath: string, actionId?: string, actionDigest?: string, resend = false): string =>
  (resend ? RESEND_PREFIX : "") + (actionId === undefined
    ? `Read and execute your current coordinator action at ${actionPath}`
    : actionDigest === undefined
      ? `Read and execute coordinator action ${actionId} at ${actionPath}`
      : `Read and execute coordinator action ${actionId} digest ${actionDigest} at ${actionPath}`);

/** Owner `n` when no order is verifiably owed. It names no file, because a leftover action.md may be withdrawn work. */
export const WAKE_UP_TEXT = "Owner check-in from the coordinator: there is no action for you to start now. " +
  "Do not start or repeat an earlier action. Wait for the next coordinator assignment.";

export type GateOutcome = {
  status: "ok" | "busy" | "gone";
  reason: GateReason;
  detail?: string;
};

const vendorForeground = (gate: GateOutcome, agent: AgentConfig): boolean =>
  harnessLooksReady(gate.detail ?? "", agent.harnessProcess || agentHarnessProcess(agent.id));

/** An agent's usage-limit message, as a whole line. An explanation of one runs on, so further
 * text counts only where the vendor itself adds it: after a "·", or after a full first sentence. */
const LIMIT_LINES = [
  /^(?:[⎿⚠■·✢✳✶✻✽\u2800-\u28ff]\ufe0f?\s*)?(?:usage limit reached(?: again)?|you(?:'ve|’ve| have) hit your (?:[\w'’-]+ ){0,3}limit|(?:you(?:'re|’re| are) )?out of credits)(?:\.(?:\s+see usage in settings\b.*)?|\s+·\s.*)?$/i,
  /^■\s*(?:you(?:'ve|’ve| have) hit your usage limit(?: for \S+)?|your workspace is out of credits|you hit your spend cap set (?:in|by the owner of) your workspace)\.(?:\s|$)/i,
  /^quota limit reached\s+\([^)]+\)$/i
];
/** Copilot-specific allowance lines, matched as complete evidence lines and scoped strictly to Copilot. */
const COPILOT_LIMIT_LINES = [
  /^plan:\s*100%\s*used\.?$/i,
  /^(?:[⎿⚠■·✢✳✶✻✽\u2800-\u28ff]\ufe0f?\s*)?(?:you(?:'ve|’ve| have) (?:hit (?:the rate limit for this model|your (?:session )?rate limit)|reached your weekly rate limit)|session limit reached)\.?$/i
];
/** Below a limit message, these show that it no longer applies: a reset or resume notice, newer agent output, or a
 * running spinner, by its "…" or its "(3s" timer. Claude's "✻ Cooked for 5m" only closes the turn that hit the limit. */
const LIMIT_OVER = /^(?:[⎿⚠■\u2800-\u28ff]\ufe0f?\s*)?(?:usage limit reset|your usage limit has reset|continuing (?:automatically|shortly))|^[●⏺•]|^[·✢✳✶✻✽\u2800-\u28ff]\s.*(?:…|\.\.\.|\(\d+[smh]\b)/i;

/** Observation only. A selection cursor and a current question must coexist
 * at the screen tail. This classifier never grants permission to type. */
export const ownerPaneFacts = (text: string, id: string) => {
  // A capture can start halfway through a code block. A live menu must
  // follow the last fence, regardless of how many earlier fences scrolled off.
  const tail = stripAnsi(text).trimEnd().split("\n").slice(-16)
    .map(line => line.trim().replace(/^[│┃]\s*/, "").replace(/\s*[│┃]$/, "")).join("\n")
    .split(/^(?:```|~~~).*$/m).at(-1)!;
  const readiness = harnessPromptReadiness(text, id);
  // Look above the last selected choice. Options below it can also start with "Allow this".
  const selected = [...tail.matchAll(/^[❯›▶➤→>][ \t]*(?:\d+[.)][ \t]*)?(?:yes|allow|approve|proceed|no|deny|reject|accept)\b/gim)].at(-1);
  const title = /^(?:⚠️?\s*)?(?:would you like to (?:run|make|allow|proceed|continue|grant|send)\b|do you want to (?:proceed|run|allow|make|apply|create|overwrite)\b|run this command\?|allow (?:edit|delete)\?|allow copilot to (?:run|edit|read|write|execute|use)\b|(?:allow|approve|confirm) (?:this|command|tool|execution)|permission (?:required|request)|(?:bash|edit|write) command|apply (?:these )?changes)[^\n]*$/gim;
  const question = selected && [...tail.slice(0, selected.index).matchAll(title)].at(-1);
  const controls = question && tail.slice(question.index + question[0].length);
  const permission = !!controls &&
    /^(?:[❯›▶➤→>]\s*)?(?:\d+[.)]\s*)?(?:no\b|deny|reject|cancel|don't allow)|esc to (?:cancel|deny|reject)|no,\s+and tell copilot what to do differently/im.test(controls) &&
    !/^[❯›>](?![ \t]*(?:\d+[.)][ \t]*)?(?:yes|allow|approve|proceed|no\b|deny|reject|accept)\b).*$/im.test(controls);
  const copilotPermission = id === "copilot" && selected !== undefined &&
    /(?:yes,\s+and don't ask again|no,\s+and tell copilot what to do differently|enter to select\s*·\s*esc to cancel)/i.test(tail) &&
    !/^[❯›>](?![ \t]*(?:\d+[.)][ \t]*)?(?:yes|allow|approve|proceed|no\b|deny|reject|accept)\b).*$/im.test(tail.slice(selected.index));
  const trust = readiness.reason === "trust-dialog" && !/^[❯›>](?:[ \t]*$|[ \t]+(?!(?:\d+[.)]?(?:[ \t]|$)|(?:yes|no)\b)))/im.test(tail) && /^(?:⚠️?\s*)?(?:workspace trust required|confirm folder trust|do you trust (?:the contents of this directory|the files in this folder|this folder)|trust this (?:workspace|folder))\??$/im.test(tail);
  const isLimit = (line: string) =>
    LIMIT_LINES.some(pattern => pattern.test(line)) ||
    (id === "copilot" && COPILOT_LIMIT_LINES.some(pattern => pattern.test(line)));
  const latest = tail.split("\n").reverse().find(line => isLimit(line) || LIMIT_OVER.test(line));
  return { permission: permission || copilotPermission || trust, busy: paneHasBusyIndicator(text, id),
    exhausted: latest !== undefined && isLimit(latest),
    waiting: readiness.reason === "claude-usage-wait" };
};

/** Resolve macOS Terminal.app profile name for an owner attach window. */
export const resolveTerminalProfile = (agent: AgentConfig): string =>
  agent.terminalProfile ?? agentOwnerUiDefaults(agent.id).terminalProfile;

/** @deprecated Prefer resolveNudgeKeys(agent). */
export const nudgePreludeKeys = (agentId: string): readonly string[] => agentNudgeKeyDefaults(agentId).nudgePrelude;

const COORD_COPY_TO_CLIPBOARD_ENV = "COORD_COPY_TO_CLIPBOARD";
const COORD_COPY_WINDOW_OPTION = "@coord-copy-to-clipboard";

// Before tmux 3.6, && and || take exactly two operands and ! is unavailable.
const allOf = (...tests: string[]): string => tests.reduce((all, test) => `#{&&:${all},${test}}`);

/** System clipboard sink for tmux copy-mode on macOS, where Terminal.app ignores OSC 52. */
export const defaultClipboardCommand = (osPlatform: NodeJS.Platform = platform()): string | null =>
  osPlatform === "darwin" ? "/usr/bin/pbcopy" : null;

/**
 * tmux snapshots the session environment when starting the copy job. Looking
 * up the current window from the shell would race the user's next switch.
 */
export const scopedCopyCommand = (clipboardCommand: string): string =>
  `if [ "\${${COORD_COPY_TO_CLIPBOARD_ENV}:-}" = 1 ]; then ${clipboardCommand}; else cat >/dev/null; fi`;

const sessionScrollOptions = (session: string): string[][] => [
  ["set-option", "-t", `=${session}:`, "history-limit", "50000"],
  ["set-option", "-t", `=${session}:`, "mouse", "on"]
];

// Terminal.app normally sends arrows to Antigravity's alternate screen.
// With mouse on, stock tmux drops wheel events there. Use a private table
// only in this link and leave any custom session key table in place.
const COORD_WHEEL_TABLE = "@coord-wheel-table";
const clientWheelOptions = (client: string, agentId: string): string[][] => {
  if (agentId !== "antigravity") return [];
  const target = `=${client}:=antigravity`;
  return [[
    "if-shell", "-F", "-t", target,
    `#{&&:#{${COORD_WHEEL_TABLE}},#{||:#{==:#{key-table},root},#{m/r:^coord-wheel-[0-9a-f]+$,#{key-table}}}}`,
    `set-option -F -t ${target} key-table '#{${COORD_WHEEL_TABLE}}'`
  ]];
};

/** Exact target: a bare window name can also match another window's prefix. */
const agentWindowTarget = (session: string, agentId: string): string => `=${session}:=${safeName(agentId)}`;

const windowScrollOptions = (session: string, agentId: string): string[][] => {
  const target = agentWindowTarget(session, agentId);
  return [
    ["set-option", "-w", "-t", target, COORD_COPY_WINDOW_OPTION, "1"],
    // Older tmux lacks scrollbars; -q ignores only unknown/ambiguous options.
    ...(agentId === "claude" || isGrokSeat(agentId)
      ? [["set-option", "-w", "-q", "-t", target, "pane-scrollbars", "on"]] : [])
  ];
};

// send-keys -t can copy a whole line from inactive control history without
// first selecting it. While that history is open, a window switch alone
// cannot grant access. Require a selection in the active agent pane.
const sessionClipboardSyncOptions = (session: string, primary = session): string[][] => {
  const target = `=${session}:`;
  const agent = `#{==:#{${COORD_COPY_WINDOW_OPTION}},1}`;
  const selection = "#{||:#{selection_active},#{selection_present}}";
  const unmarked = (test: string) => `#{W:#{?${agent},,#{P:#{?${test},1,}}}}`;
  const pending = unmarked(selection);
  const history = unmarked("#{==:#{pane_mode},copy-mode}");
  const eligible = `#{||:${selection},#{==:${history},}}`;
  const condition = allOf("#{window_active}", agent, `#{==:${pending},}`, eligible);
  const allow = `set-environment -t =${session} ${COORD_COPY_TO_CLIPBOARD_ENV} 1`;
  const revoke = (id: string) => `set-environment -r -t ${id} ${COORD_COPY_TO_CLIPBOARD_ENV}`;
  const deny = revoke(`=${session}`);
  const sync = `if-shell -F "${condition}" "${allow}" "${deny}"`;
  // The same pane can be selected through one link and copied through another.
  // Revoke in all managed links synchronously. -C runs tmux commands using
  // server-assigned session IDs, without passing names or text to a shell.
  const group = "@coord-copy-group";
  const revokeGroup = `#{S:#{?#{==:#{${group}},${primary}},${revoke("#{session_id}")} ; ,}}`;
  const revokeAll = `'run-shell -C "${revokeGroup}"'`;
  // A fixed slot makes repair idempotent without replacing the owner's hook array.
  return [
    ["set-option", "-t", target, group, primary],
    ...["session-window-changed", "after-select-window"].map((hook) =>
      ["set-hook", "-t", target, `${hook}[275]`, sync]),
    ["set-hook", "-t", target, "after-copy-mode[275]", `if-shell -F "${agent}" { ${sync} } ${revokeAll}`],
    // In scrollback a selection can start and finish without re-entering copy mode.
    ["set-hook", "-t", target, "after-send-keys[275]", `if-shell -F "${pending}" ${revokeAll} { ${sync} }`],
    ["if-shell", "-F", "-t", target, condition, allow, deny]
  ];
};

/** Linked session that gives one agent's owner view its own current window. */
export const agentLinkName = (session: string, agentId: string, kind: OwnerUiKind = "terminal"): string =>
  `${session}-${kind === "xterm" ? "_xterm-" : kind === "none" ? "_fallback-" : ""}${safeName(agentId)}`;

export const agentLinks = (session: string, agent: string): string[] =>
  (["terminal", "xterm", "none"] as const).map((kind) => agentLinkName(session, agent, kind));

const manualSelection = (session: string, kind: OwnerUiKind): string[][] =>
  session.startsWith("coord-manual-") ? [["set-option", "-t", `=${session}:`, "@coord-owner-ui", kind]] : [];

const noClipboard = (session: string): string[][] => [
  ["set-environment", "-r", "-t", `=${session}`, COORD_COPY_TO_CLIPBOARD_ENV],
  ...["session-window-changed", "after-select-window", "after-copy-mode", "after-send-keys"].map((hook) =>
    ["set-hook", "-u", "-t", `=${session}:`, `${hook}[275]`])
];

const BROWSER_STATUS_FORMAT = "#{host_short} %H:%M %d-%b-%y";

/** Settings every linked session needs, on first launch and on repair. */
const linkedSessionOptions = (link: string, primary: string, agentId: string, kind: OwnerUiKind, ui = kind): string[][] => [
  ...sessionScrollOptions(link), ...clientWheelOptions(link, agentId), ...manualSelection(link, ui),
  ...(kind === "terminal" ? sessionClipboardSyncOptions(link, primary) : noClipboard(link)),
  ...(kind === "xterm" ? [["set-option", "-t", `=${link}:`, "status-format[0]", BROWSER_STATUS_FORMAT]] : [])
];

/**
 * Startup command typed into a new Terminal tab. Its login shell may not be
 * reading yet, and the terminal driver then drops everything past a short line
 * limit, so coord configures the link itself and types only this attach.
 */
const attachArgs = (session: string, agentId: string, kind: OwnerUiKind) =>
  ["attach-session", "-t", `=${agentLinkName(session, agentId, kind)}`];

export const agentClientAttachCommand = (session: string, agentId: string, kind: OwnerUiKind = "terminal"): string =>
  `tmux attach-session -t ${shellQuote(attachArgs(session, agentId, kind)[2]!)}`;

/**
 * Printed for the owner to paste into a running shell; never typed by coord.
 * Self-contained, because the linked session may not exist. Semicolons are
 * quoted so the shell passes them to tmux instead of splitting the command. It
 * may be pasted much later, so it first checks that the primary still exists and
 * that the link is absent, or idle and in the primary's group.
 */
export const agentClientManualCommand = (
  session: string, agentId: string, ui: OwnerUiKind = "terminal", socket?: string
): string => {
  const kind = ui === "terminal" ? "terminal" : "none";
  const link = agentLinkName(session, agentId, kind);
  const tmux = socket ? `tmux -S ${shellQuote(socket)}` : "tmux";
  // Quote exact targets (= is special to zsh), hook indices, formats and command strings.
  const attach = tmux + " " + [
    ["new-session", "-A", "-s", link, "-t", `=${session}`],
    ["select-window", "-t", agentWindowTarget(link, agentId)],
    ["set-option", "destroy-unattached", "on"],
    ...windowScrollOptions(link, agentId),
    ...linkedSessionOptions(link, session, agentId, kind, ui)
  ].map((args) => args.map(shellQuote).join(" ")).join(" ';' ");
  // A name cannot contain `:`, so an ungrouped link can never equal the primary's group.
  const usable = `[ "$(${tmux} display-message -p -t '=${link}:' '#{session_attached}:#{?session_group,#{session_group},:}')" = ` +
    `"0:$(${tmux} display-message -p -t '=${session}:' '#{session_group}')" ]`;
  return `if ${tmux} has-session -t '=${session}' && { ! ${tmux} has-session -t '=${link}' 2>/dev/null || ${usable}; }; ` +
    `then ${attach}; else echo 'coord: ${link} is already open, or is not part of a running ${session}; nothing was changed.' >&2; fi`;
};

export type PrimaryIdentity = { socket: string; session: string; id: string; created: string; server: string };
export const noTmuxServer = /no server running|error connecting to .*\((?:No such file or directory|Connection refused)\)/i;

/** A failed lookup alone cannot distinguish a detached session from an inaccessible server. */
export async function primaryState(primary: PrimaryIdentity, runner: ProcessRunner, cwd: string) {
  const result = await runner(["tmux", "-u", "-S", primary.socket, "list-sessions", "-F",
    "#{session_id}:#{session_created}:#{pid}:#{session_name}"], cwd, { timeoutMs: 2500 });
  if (result.exitCode !== 0) {
    if (result.exitCode === 1 && noTmuxServer.test(result.stderr)) return "gone";
    throw new Error("Cannot read tmux sessions");
  }
  // Timed process reads keep only the last 32 KiB. Never infer absence from a partial listing.
  const rows = result.stdout.trimEnd().split("\n");
  if (Buffer.byteLength(result.stdout) >= 32768 || !rows.every(row => /^\$\d+:\d+:\d+:[^:]+$/.test(row)))
    throw new Error("Invalid tmux session listing");
  const match = rows.find(row => row.endsWith(":" + primary.session));
  if (!match) return "gone";
  return match === [primary.id, primary.created, primary.server, primary.session].join(":") ? "open" : "reopened";
}
export type BrowserBatch = (
  key: SessionKey, primary: PrimaryIdentity, agents: readonly AgentConfig[], assertAuthority: () => void, onlyMissing: boolean
) => Promise<string[]>;

export type OwnerTerminalLaunch = {
  attach?: string[];
  agentId: string;
  command: string;
  terminalProfile: string;
  /**
   * Unique tab custom title including workspace group id
   * (`coord-N-<group>/<agent>`). Close scans only for these exact strings.
   */
  windowTitle: string;
};
/** Open one tab and return its TTY, which identifies the tmux client it should start. */
export type OwnerTerminalOpener = (launch: OwnerTerminalLaunch) => Promise<string>;

const appleScriptString = (value: string): string => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/**
 * Stable Terminal.app custom title for an issue's owner agent tab.
 * Always pass `group` (= workspace terminalGroup) so titles are unique across
 * products; close must match these exact strings only.
 */
export const ownerTerminalWindowTitle = (
  key: SessionKey,
  agentId: string,
  group: string | null = null
): string => {
  if (key === "manual" && (group === null || group === "")) {
    throw new Error("Manual Terminal titles require a workspace group id.");
  }
  const session = key === "manual"
    ? `coord-manual-${safeName(group as string)}`
    : group === null || group === ""
      ? `coord-${key}`
      : `coord-${key}-${safeName(group)}`;
  return `${session}/${safeName(agentId)}`;
};

/**
 * Exact titles to close for an issue. Only the unique grouped form when `group`
 * is set — never bare agent names and never ungrouped `coord-N/<agent>`
 * (those collide across products).
 */
export const ownerTerminalTitlesToClose = (
  key: SessionKey,
  agentIds: readonly string[],
  group: string | null = null
): string[] => {
  const titles: string[] = [];
  const seen = new Set<string>();
  const add = (title: string): void => {
    if (seen.has(title)) return;
    seen.add(title);
    titles.push(title);
  };
  for (const agentId of agentIds) {
    add(ownerTerminalWindowTitle(key, agentId, group));
  }
  return titles;
};

/**
 * Open one attach tab via `do script` and set that tab's custom title to the
 * unique group id title. Returns the tab's TTY. Does not use `make new window` (-10000),
 * `window of newTab` (-10006), or `front window`.
 */
export const ownerTerminalOpenAppleScript = (launch: OwnerTerminalLaunch): string => {
  const title = launch.windowTitle.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const profile = launch.terminalProfile.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return [
    'tell application "Terminal"',
    `  set newTab to do script ${appleScriptString(launch.command)}`,
    `  set custom title of newTab to "${title}"`,
    "  try",
    `    set current settings of newTab to settings set "${profile}"`,
    "  end try",
    "  return tty of newTab as text",
    "end tell"
  ].join("\n");
};

export const openDarwinTerminalWindows: OwnerTerminalOpener = async (launch) => {
  const script = ownerTerminalOpenAppleScript(launch);
  const result = await new Promise<TmuxResult>((resolvePromise, reject) => {
    const child = spawn("osascript", ["-e", script], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.once("error", reject);
    child.once("close", (code) => resolvePromise({ exitCode: code ?? 1, stdout, stderr: stderr.trim() }));
  });
  if (result.exitCode !== 0) throw new Error(`osascript failed: ${result.stderr || `exit ${result.exitCode}`}`);
  return result.stdout.trim();
};

/**
 * Close whole Terminal windows that own our unique titles.
 *
 * Matching only `custom title of tab` + `close tb` is unreliable: after the
 * attached tmux client exits, Terminal keeps an idle shell and often clears or
 * ignores the custom title while the window name still shows
 * `coord-N-<group>/<agent>`. Closing the window by id (after collecting matches)
 * tears down that leftover shell. Never matches bare agent names.
 */
export const ownerTerminalCloseAppleScript = (titles: readonly string[]): string => {
  const list = titles.map((title) => appleScriptString(title)).join(", ");
  return [
    'tell application "Terminal"',
    `  set wanted to {${list}}`,
    "  set windowIds to {}",
    "  repeat with w in windows",
    "    try",
    "      set wid to id of w",
    "      set wname to name of w as text",
    "      set shouldClose to false",
    "      repeat with tb in tabs of w",
    "        try",
    "          set t to custom title of tb as text",
    "          if wanted contains t then set shouldClose to true",
    "        end try",
    "      end repeat",
    "      if shouldClose is false then",
    "        repeat with titleText in wanted",
    "          if wname contains (titleText as text) then set shouldClose to true",
    "        end repeat",
    "      end if",
    "      if shouldClose then set end of windowIds to wid",
    "    end try",
    "  end repeat",
    "  repeat with wid in windowIds",
    "    try",
    "      close (first window whose id is wid)",
    "    end try",
    "  end repeat",
    "end tell"
  ].join("\n");
};

export const closeDarwinTerminalWindows: OwnerTerminalCloser = (titles) => {
  if (titles.length === 0) return;
  const script = ownerTerminalCloseAppleScript(titles);
  const result = spawnSync("osascript", ["-e", script], { encoding: "utf8" });
  if ((result.status ?? 1) !== 0) {
    throw new Error(`osascript failed to close Terminal tabs: ${(result.stderr ?? "").trim() || `exit ${result.status}`}`);
  }
};

export const ownerTerminalListOpenAppleScript = (titles: readonly string[]): string => {
  const list = titles.map((title) => appleScriptString(title)).join(", ");
  return [
    'tell application "Terminal"',
    `  set wanted to {${list}}`,
    "  set found to {}",
    "  repeat with w in windows",
    "    try",
    "      set wname to name of w as text",
    "      repeat with tb in tabs of w",
    "        try",
    "          set t to custom title of tb as text",
    "          if wanted contains t then set end of found to t",
    "        end try",
    "      end repeat",
    "      repeat with titleText in wanted",
    "        if wname contains (titleText as text) then set end of found to (titleText as text)",
    "      end repeat",
    "    end try",
    "  end repeat",
    "  set AppleScript's text item delimiters to linefeed",
    "  return found as text",
    "end tell"
  ].join("\n");
};

export const listOpenDarwinTerminalTitles: OwnerTerminalTitleProbe = (titles) => {
  if (titles.length === 0) return [];
  const result = spawnSync("osascript", ["-e", ownerTerminalListOpenAppleScript(titles)], { encoding: "utf8" });
  if ((result.status ?? 1) !== 0) return [];
  return result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((title) => title !== "" && titles.includes(title));
};

/** Host Terminal.app access. Tests must inject their own, so they never touch the owner's windows. */
const hostTerminal = <T>(implementation: T): T | null =>
  process.env.VITEST === undefined && platform() === "darwin" ? implementation : null;

/** Return the subset of `titles` that currently exist as Terminal.app windows/tabs. */
export type OwnerTerminalTitleProbe = (titles: readonly string[]) => string[];

export const resolveAgentLauncher = (agent: AgentConfig): string => {
  const root = resolve(agent.root);
  if (isAbsolute(agent.launcher)) throw new Error(`Launcher for ${agent.id} must be relative to its agent clone.`);
  const launcher = containedPath(root, agent.launcher);
  assertNoSymlink(root, launcher);
  let realLauncher: string;
  try {
    if (!lstatSync(launcher).isFile()) throw new Error("launcher is not a regular file");
    accessSync(launcher, constants.X_OK);
    realLauncher = realpathSync(launcher);
  } catch (error) {
    throw new Error(
      `Missing or non-executable launcher for ${agent.id}: ${launcher}${
        error instanceof Error && error.message !== "" ? ` (${error.message})` : ""
      }`
    );
  }
  if (!isPathInside(realpathSync(root), realLauncher)) {
    throw new Error(`Launcher for ${agent.id} escapes agent root: ${launcher}`);
  }
  if (isGrokSeat(agent.id)) assertGrokLauncher(root, launcher);
  return launcher;
};

/** A fresh log path per run, so a relaunch can never overwrite earlier evidence. */
const newTerminalLog = (dir: string): string => {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  for (let suffix = 0; ; suffix += 1) {
    const log = join(dir, `run-${stamp}${suffix === 0 ? "" : `-${suffix}`}.log`);
    if (!existsSync(log)) return log;
  }
};

/**
 * Holds a new or dead pane, silently, while coord configures it. Bounded so a
 * launch interrupted before the agent replaces it leaves a pane that exits and
 * is relaunched by the next recovery.
 */
const LAUNCH_PLACEHOLDER = "sleep 60";

// Reserve an exited control pane in the same command queue as its creation.
// A live shell at a prompt is indistinguishable from one running a builtin.
const controlPlaceholder = ["/bin/sh", "-c", ":", "coord-control"];
const controlWindow = (session: string) => [
  "-n", "control", ...controlPlaceholder,
  ";", "set-option", "-w", "-t", `=${session}:=control`, "remain-on-exit", "on"
];

/** Timestamp the first byte of each line, flushing even prompts without a newline. */
const pipeToLog = (log: string): string => {
  const stamp = String.raw`$|=1; my $start=1; while (sysread(STDIN, my $chunk, 65536)>0) { for my $part (split(/(?<=\n)/, $chunk)) { if ($start) { my $t=time; print strftime("%Y-%m-%dT%H:%M:%S", gmtime(int($t))), sprintf(".%03dZ ", int(($t-int($t))*1000)); } print $part; $start=substr($part,-1) eq "\n"; } }`;
  // pipe-pane expands both tmux formats and strftime, including in quoted paths.
  return `if command -v perl >/dev/null 2>&1; then exec perl -MPOSIX=strftime -MTime::HiRes=time -e ${shellQuote(stamp)}; else exec cat; fi >> ${shellQuote(log)}`
    .replaceAll("#", "##").replaceAll("%", "%%");
};

const cleanOutput = (text: string) => stripAnsi(text).replace(/\p{Cc}/gu, c => c === "\n" ? c : "").trim().slice(-4000);

const logTail = (log: string) => {
  if (!log || !/\/run-[\dTZ-]+\.log$/.test(log)) return "";
  let fd;
  try {
    fd = openSync(log, constants.O_NOFOLLOW | constants.O_RDONLY | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile()) return "";
    const chunk = Buffer.alloc(65536);
    const n = readSync(fd, chunk, 0, chunk.length, Math.max(0, stat.size - chunk.length));
    return cleanOutput(chunk.subarray(0, n).toString());
  } catch { return ""; }
  finally { if (fd !== undefined) closeSync(fd); }
};

// A FIFO keeps manual work off disk. The writer also loses its reader if
// this process is killed before it can cancel pipe-pane.
function startupPipe() {
  const dir = mkdtempSync(join(tmpdir(), "coord-launch-"));
  const path = join(dir, "startup");
  let fd: number;
  try {
    if (spawnSync("mkfifo", [path]).status !== 0) throw new Error("Cannot create startup pipe");
    fd = openSync(path, constants.O_RDWR | constants.O_NONBLOCK);
  } catch (error) { rmSync(dir, { recursive: true }); throw error; }
  const chunk = Buffer.alloc(65536);
  let tail = Buffer.alloc(0);
  const drain = () => {
    for (let i = 0; i < 32; i++) {
      let n;
      try { n = readSync(fd, chunk); } catch { break; }
      if (!n) break;
      tail = Buffer.concat([tail, chunk.subarray(0, n)]).subarray(-chunk.length);
    }
  };
  const timer = setInterval(drain, 10);
  const close = () => {
    process.off("exit", close);
    clearInterval(timer);
    closeSync(fd);
    rmSync(dir, { recursive: true, force: true });
  };
  process.once("exit", close);
  return { path, tail: () => { drain(); return cleanOutput(tail.toString()); }, close };
}

const describeExit = (status: string, signal: string): string =>
  signal !== "" ? `signal ${signal}` : status !== "" ? `status ${status}` : "exit details unavailable";

/** Bounds each inspection, and the shared wait for newly opened tabs to attach. */
const OWNER_ATTACH_TIMEOUT_MS = 5_000;
const OWNER_ATTACH_POLL_MS = 100;

const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error);

type TmuxSession = { name: string; id: string; group: string };
type TmuxClient = { tty: string; session: string; id: string; group: string; window: string };

/**
 * tmux forbids `:` in session names, and prints control characters such as tabs
 * as `_` outside a UTF-8 locale. A window name may contain `:`, so it goes last.
 */
const SESSION_FORMAT = "#{session_name}:#{session_id}:#{session_group}:#{session_attached}";
const CLIENT_FORMAT = "#{client_tty}:#{session_name}:#{session_id}:#{session_group}:#{window_name}";
const BROWSER_CLIENT_FORMAT = "#{client_pid}:#{pane_id}:" + CLIENT_FORMAT;

/** Every row must have this shape: a listing that cannot be trusted proves nothing about any view. */
const outputRows = (stdout: string, shape: RegExp): string[][] =>
  stdout.split("\n").filter((line) => line !== "").map((line) => {
    const row = shape.exec(line);
    if (row === null) throw new Error("tmux returned an unreadable listing");
    return row.slice(1);
  });

const parseSessions = (stdout: string): TmuxSession[] => outputRows(stdout, /^([^:]+):(\$\d+):([^:]*):\d+$/)
  .map(([name = "", id = "", group = ""]) => ({ name, id, group }));

const parseClients = (stdout: string): TmuxClient[] => outputRows(stdout, /^([^:]*):([^:]+):(\$\d+):([^:]*):(.*)$/)
  .map(([tty = "", session = "", id = "", group = "", window = ""]) => ({ tty, session, id, group, window }));

/**
 * True only for this exact session. For an ID that is gone, tmux evaluates the
 * format against some other session, such as one with a client attached.
 */
const sessionIs = (id: string, attached: boolean): string =>
  `#{&&:#{==:#{session_id},${id}},#{${attached ? "!=" : "=="}:#{session_attached},0}}`;

/** `send-keys` reads a leading `-` as an option, and a final `;` in any tmux argument ends the command. */
const typeText = (target: string, text: string): string[] =>
  ["send-keys", "-l", "-t", target, ...(text.startsWith("-") ? ["--"] : []), text.replace(/;$/, "\\;")];

const REVIEW_PANE_CHANGED = "Review pane changed during delivery";

/** Quote one word for tmux's own command parser, which joins adjacent quoted parts as a shell does. */
const commandString = (commands: readonly string[][]): string =>
  commands.map((args) => args.map(shellQuote).join(" ")).join(" ; ");

const PANE_IDENTITY_FORMAT = "#{pane_dead}:#{pane_pid}:#{window_id}:#{pane_id}:#{@coord-launch}:#{session_name}:#{window_name}.#{pane_index}";

/**
 * Claude's live status row, such as `✻ Reading (3s · esc to interrupt)`, above
 * its input. The row starts no further right than the input. Answers and
 * earlier prompts, which can quote it, are indented or start with their own
 * marker. Rows below the input belong to the user's status area and are ignored.
 */
const claudeTurnChrome = (paneText: string): boolean => {
  const lines = paneLines(paneText);
  const at = inputRow(lines, "❯", paneCursor(paneText));
  const above = at < 0 ? lines : lines.slice(0, at);
  return above.slice(-16).some((line) => (at < 0 || startColumn(line) <= startColumn(lines[at]!)) && !/^[⏺●❯>]/.test(line.plain) &&
    (/esc to interr/i.test(line.plain) || /^[^\p{L}\p{N}] .*(?:…|\.{3}|\(\d)/u.test(line.plain)));
};

/** A Space needs a focused composer even when ordinary delivery could queue a message.
 * Reuse this same proof on each capture after the key. */
const idleInput = (text: string, agent: AgentConfig): { text: string; empty: boolean } | null => {
  if (!harnessPromptReadiness(text, agent.id).ready) return null;
  const cursor = paneCursor(text);
  const vendor = isGrokSeat(agent.id) ? "grok" : agent.id;
  let rows: string[];
  if (vendor === "claude" || vendor === "antigravity") {
    const box = ruledComposer(text, vendor === "claude" ? "❯" : ">", cursor);
    if (!box) return null;
    if (cursor !== null && !(cursor.visible && cursor.row >= box.rows[0]!.row && cursor.row < box.bottomRow)) return null;
    if (vendor === "claude") {
      if (claudeTurnChrome(text) || statusDialogRow(box.below) || resolveNudgeKeys(agent, text).prelude.length > 0) return null;
    } else if (statusDialogRow(box.below)) return null;
    rows = box.rows.map((line) => line.raw);
  } else if (vendor === "codex") {
    const input = codexInput(text);
    if (!input || !input.cursorOk || !codexShapeKnown(text) || codexVimNormal(text)) return null;
    // The prompt's own marker looks like a selected menu entry.
    const first = input.rows[0]!;
    const content = first.plain.slice(1).trim();
    if (/^(?:yes|no|cancel)(?:[,.]|$)/i.test(content) || dialogRow([{ ...first, plain: content }], CHOICE_OR_KEY) ||
        dialogBelow(input.rows.slice(1)) || statusDialogRow(input.below) !== undefined) return null;
    rows = input.rows.map((line) => line.raw);
  } else if (vendor === "muse") {
    const composer = museComposer(text);
    if (!composer) return null;
    rows = composer.map((line) => line.raw);
    // Muse's placeholder styling can span multiple rows, but a draft may follow it.
    if (rows.length > 1 && composerLineEmpty(rows.join("\n"), "muse")) return { text: "", empty: true };
  } else if (vendor === "grok") {
    const box = grokComposer(text);
    if (!box?.focused) return null;
    rows = box.rows.map(({ raw }) => raw.slice(0, raw.lastIndexOf("│")));
  } else if (vendor === "copilot") {
    if (readEditorMode(agent.root, "copilot") === "vim") return null;
    const box = copilotComposer(text);
    if (!box) return null;
    rows = box.rows.map((line) => line.raw);
  } else return null;
  const firstEmpty = composerLineEmpty(rows[0]!, vendor);
  // Text only under an empty first row is a continuation, never a suggestion.
  if (firstEmpty && rows.length > 1) return null;
  // Unboxed Codex without a dim placeholder is not provably empty and must not be probed with Space.
  if (vendor === "codex" && firstEmpty && !codexInput(text)?.empty) return null;
  const empty = vendor === "codex" ? codexInput(text)?.empty === true : firstEmpty;
  return { text: rows.map((row) => stripAnsi(row).trimEnd()).join("\n"), empty };
};

// A Space inserted at the cursor can first appear on a later poll. Trailing
// spaces are already trimmed by idleInput.
const sameTestedInput = (before: string | null | undefined, current: string): boolean => {
  if (before === current) return true;
  if (typeof before !== "string" || current.length !== before.length + 1) return false;
  let at = 0;
  while (at < before.length && current[at] === before[at]) at++;
  return current[at] === " " && current.slice(at + 1) === before.slice(at);
};

// These reasons are displayed and saved in local state. Mask before shortening,
// preserving the original spacing when the diagnostic needed no redaction.
const quoteRow = (row: string, limit = 120): string => {
  const plain = stripAnsi(row).replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ").trim();
  const masked = redactDiagnostic(plain);
  const text = masked === plain.replace(/\s+/g, " ") ? plain : masked ?? "";
  return JSON.stringify(Array.from(text).slice(0, limit).join(""));
};
const UNKNOWN_PROMPT = "its prompt is not provably empty, or a dialog is open";
const draftProblem = (line: PaneLine, first: PaneLine): string =>
  `its prompt holds text on line ${line.row - first.row + 1}: ${quoteRow(line.plain, 40)}`;
const belowProblem = (line: PaneLine): string => `a row below its prompt may be a dialog or a draft: ${quoteRow(line.plain)}`;

/** Nothing typed, shown by the closed box or by the placeholder that only an empty prompt has, with no dialog below. */
const codexPromptProblem = (paneText: string): string | null => {
  const input = codexInput(paneText);
  if (!input || !input.cursorOk) return UNKNOWN_PROMPT;
  const first = input.rows[0]!;
  if (!composerLineEmpty(first.raw)) return draftProblem(first, first);
  if (input.rows[1]) return draftProblem(input.rows[1], first);
  const blocked = statusDialogRow(input.below);
  if (blocked) return belowProblem(blocked);
  return input.empty ? null : UNKNOWN_PROMPT;
};

/**
 * Proof that nothing is typed, strict enough to end the process. A closed box
 * shows where the input ends, and no dialog may be open below it. Without a
 * box, Antigravity refuses restarts, and Claude requires its dim suggestion
 * with no nonblank rows below it.
 */
const promptProblem = (paneText: string, vendor: "antigravity" | "claude"): string | null => {
  const cursor = paneCursor(paneText);
  const marker = vendor === "claude" ? "❯" : ">";
  const box = ruledComposer(paneText, marker, cursor);
  if (box !== null) {
    if (cursor !== null && !(cursor.visible && cursor.row >= box.rows[0]!.row && cursor.row < box.bottomRow)) return UNKNOWN_PROMPT;
    const first = box.rows[0]!;
    if (!composerLineEmpty(first.raw, vendor)) return draftProblem(first, first);
    if (box.rows[1]) return draftProblem(box.rows[1], first);
    const blocked = statusDialogRow(box.below);
    return blocked ? belowProblem(blocked) : null;
  }
  const lines = paneLines(paneText);
  const at = inputRow(lines, marker, cursor);
  const first = lines[at];
  if (!first) return UNKNOWN_PROMPT;
  if (!composerLineEmpty(first.raw, vendor)) return draftProblem(first, first);
  const earlier = lines.findIndex((line, index) => index < at && line.plain.startsWith(marker) && first.row - line.row === at - index);
  if (earlier >= 0) {
    // A trailing marker can belong to a draft whose first row is empty.
    const draft = lines.slice(earlier, at).find((line) => !line.plain.startsWith(marker) || !composerLineEmpty(line.raw, vendor));
    return draft ? draftProblem(draft, lines[earlier]!) : UNKNOWN_PROMPT;
  }
  if (vendor === "antigravity") return UNKNOWN_PROMPT;
  if (lines[at + 1]) return belowProblem(lines[at + 1]!);
  if (cursor !== null && !(cursor.visible && cursor.row === first.row)) return UNKNOWN_PROMPT;
  return first.plain !== "❯" ? null : UNKNOWN_PROMPT;
};

/** An idle vendor screen with a visibly empty prompt. Anything unrecognized is a reason not to replace it. */
const idleScreenProblem = (text: string, agentId: string): string | null => {
  if (stripAnsi(text).trim() === "") return "its screen cannot be read";
  const readiness = harnessPromptReadiness(text, agentId);
  if (!readiness.ready) {
    const reason = `its screen does not show an idle prompt (${readiness.reason})`;
    if (readiness.reason === "antigravity-no-prompt") {
      const problem = promptProblem(text, "antigravity");
      return problem && problem !== UNKNOWN_PROMPT ? `${reason}: ${problem}` : reason;
    }
    const plain = stripAnsi(text);
    const row = readiness.reason === "trust-dialog" ? plain.split("\n").find((line) => TRUST_DIALOG.test(line))
      : readiness.reason === "claude-usage-wait" ? claudeUsageRow(plain)
        : readiness.reason === "antigravity-verify-overlay" ? plain.split("\n").find((line) => VERIFY_OVERLAY.test(line)) : undefined;
    return row ? `${reason}: ${quoteRow(row)}` : reason;
  }
  // Claude's own readiness check does not read its status line.
  if (paneHasBusyIndicator(text, agentId) || (agentId === "claude" && claudeTurnChrome(text))) return "its screen shows a running turn";
  if (agentId === "codex") return codexPromptProblem(text);
  if (agentId === "copilot") {
    const box = copilotComposer(text);
    if (!box) return UNKNOWN_PROMPT;
    const first = box.rows[0]!;
    if (!composerLineEmpty(first.raw, "copilot")) return draftProblem(first, first);
    return box.rows[1] ? draftProblem(box.rows[1], first) : null;
  }
  return agentId === "claude" || agentId === "antigravity" ? promptProblem(text, agentId) : UNKNOWN_PROMPT;
};

const joinCommands = (commands: readonly string[][]): string[] =>
  commands.flatMap((args, index) => index === 0 ? args : [";", ...args]);

/** Two ungrouped sessions share an empty group name but no windows. */
const sameGroup = (primary: TmuxSession | undefined, other: { group: string }): boolean =>
  primary !== undefined && primary.group !== "" && other.group === primary.group;

/** One agent's view while this call prepares, opens and verifies it. */
type OwnerView = {
  launch: OwnerTerminalLaunch;
  link: string;
  window: string;
  id: string;
  group: string;
  /** This call created the link, so it may remove it again while unused. */
  created: boolean;
  tty: string;
  state: "pending" | "attached" | "failed";
  reason: string;
  /** Whether the printed fallback is safe: no client is attached and the name is ours. */
  offerCommand: boolean;
};

export class TmuxController implements TerminalAdapter {
  constructor(
    private readonly runner: TmuxRunner = runTmux,
    private readonly namespace: string | null = null,
    private readonly ownerTerminalOpener: OwnerTerminalOpener | null =
      hostTerminal(openDarwinTerminalWindows),
    private readonly ownerTerminalCloser: OwnerTerminalCloser | null =
      hostTerminal(closeDarwinTerminalWindows),
    private readonly sleep: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolvePromise) => setTimeout(resolvePromise, ms)),
    /** Workspace fingerprint for Terminal titles; defaults to tmux namespace. */
    private readonly titleGroup: string | null = null,
    private readonly titleProbe: OwnerTerminalTitleProbe | null = hostTerminal(listOpenDarwinTerminalTitles),
    private readonly clipboardCommand: string | null = defaultClipboardCommand(),
    private readonly kind: OwnerUiKind = "terminal",
    private readonly browserBatch?: BrowserBatch,
    private readonly headless?: (key: SessionKey, primary: PrimaryIdentity | null, agents: readonly AgentConfig[]) => Promise<string>
  ) {}

  private readonly launched = new Map<string, AgentConfig>();
  private readonly captures = new Map<string, ReturnType<typeof startupPipe>>();
  private manualCapture = false;

  private readonly endCapture = (signal: NodeJS.Signals) => {
    this.releasePipes();
    if (!process.listenerCount(signal)) process.kill(process.pid, signal);
  };
  private readonly captureSignals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  beginManualCapture() {
    this.manualCapture = true;
    for (const signal of this.captureSignals) process.once(signal, this.endCapture);
  }
  private releasePipes() {
    for (const signal of this.captureSignals) process.off(signal, this.endCapture);
    for (const pipe of this.captures.values()) pipe.close();
    this.captures.clear();
    this.manualCapture = false;
  }

  async closeCapture() {
    const targets = [...this.captures.keys()];
    this.releasePipes();
    for (const target of targets) await this.runner(["pipe-pane", "-t", target]).catch(() => undefined);
  }

  async confirmLaunch(key: SessionKey, pending?: (message: string) => void) {
    const session = this.sessionName(key);
    const targets = [...this.launched.keys()].filter(t => t.startsWith(session + ":"));
    if (!targets.length) return [];
    const sample = async (target: string) => {
      const result = await this.runner(["display-message", "-p", "-t", target,
        "#{session_name}\t#{window_name}\t#{pane_dead}\t#{pane_current_command}\t#{pane_dead_status}\t#{pane_dead_signal}\t#{@coord-log}"]);
      const [name, window, dead, program = "", status = "", signal = "", log = ""] = result.stdout.replace(/\n$/, "").split("\t");
      const valid = !result.exitCode && name + ":" + window === target;
      const alive = valid && dead === "0";
      const agent = this.launched.get(target)!;
      let ready = false;
      // A process name alone can be a launcher, or a CLI about to exit.
      // Only a recognizable prompt may shorten the observation period.
      if (alive && hasTerminalDeliveryAdapter(agent.id) &&
          harnessLooksReady(program, configuredHarness(agent) || agentHarnessProcess(agent.id), agent.id)) {
        const screen = await this.capturePane(target).catch(() => "");
        ready = harnessPromptReadiness(screen, agent.id).ready &&
          (agent.id !== "codex" || codexComposerReady(screen));
      }
      return { target, log, status, signal, exited: valid && dead === "1", alive, ready };
    };
    try {
      // Even a prompt can appear briefly before a startup error. Observe
      // healthy launches for at least two seconds before the final recheck.
      for (let elapsed = 0; elapsed < 10_000; elapsed += 250) {
        const panes = await Promise.all(targets.map(sample));
        if (panes.every(p => p.exited) || (elapsed >= 2000 && panes.every(p => p.exited || p.ready))) break;
        await this.sleep(250);
      }
      await this.sleep(1000);
      const problems: string[] = [];
      for (const p of await Promise.all(targets.map(sample))) {
        this.launched.delete(p.target);
        if (p.ready) continue;
        if (p.alive) {
          pending?.(`[WARN] ${p.target}: pane is live but the agent prompt is not confirmed yet. Check the terminal for startup progress.`);
          continue;
        }
        const tail = this.captures.get(p.target)?.tail() || logTail(p.log) || cleanOutput(await this.capturePane(p.target).catch(() => ""));
        const reason = p.exited ? `exited (${describeExit(p.status, p.signal)})` : "launch not confirmed";
        problems.push(`[WARN] ${p.target}: ${reason}. Last output: ${tail || "(unavailable)"}. Check the launcher and retry.`);
      }
      return problems;
    } finally { await this.closeCapture(); }
  }

  async remoteLink(key: SessionKey, agents: readonly AgentConfig[], completed = false,
    registered?: (primary: PrimaryIdentity) => void) {
    if (!this.headless) throw new Error("The browser viewer is unavailable.");
    const primary = completed ? null : await this.primaryIdentity(key);
    const url = await this.headless(key, primary, agents);
    if (primary) registered?.(primary);
    return url;
  }

  async hostConsole(issue: number, argv: string[], env: NodeJS.ProcessEnv, cwd: string) {
    const session = this.sessionName(issue);
    const target = `=${session}:=control.0`;
    const deadline = Date.now() + OWNER_ATTACH_TIMEOUT_MS;
    let id = "";
    for (;;) {
      const pane = await this.boundedResult(["display-message", "-p", "-t", target,
        "#{pane_id}:#{window_name}:#{pane_dead}:#{pane_current_command}:#{window_panes}:#{pid}:#{pane_start_command}"], deadline);
      const [observed = "", name, dead, program = "", count, server, ...start] = pane.stdout.trimEnd().split(":");
      const refusal = () => new Error(`Cannot host coordinator in ${session}:control (${program || "missing"}). ` +
        `Coord needs one exited pane. To keep this window, run tmux rename-window -t '=${session}:=control' saved-control and retry.`);
      if (pane.exitCode || name !== "control" || !/^%\d+$/.test(observed) || count !== "1" || (id && id !== observed)) throw refusal();
      id = observed;
      if (dead === "1") break;
      if (env.TMUX_PANE === id && server && env.TMUX?.split(",").at(-2) === server) {
        throw new Error(`The coordinator needs this control pane. Run coord ${issue} from another terminal.`);
      }
      if (start.join(":") !== controlPlaceholder.join(" ") || Date.now() + OWNER_ATTACH_POLL_MS >= deadline) throw refusal();
      await this.sleep(OWNER_ATTACH_POLL_MS);
    }
    const link = agentLinkName(session, "control");
    // A primary session may already carry its own clipboard permission.
    const wrapper = "unset COORD_COPY_TO_CLIPBOARD COORD_MANUAL TERM_PROGRAM TERM_PROGRAM_VERSION ITERM_SESSION_ID LC_TERMINAL LC_TERMINAL_VERSION; " +
      argv.map(shellQuote).join(" ") +
      `; code=$?; tmux detach-client -s =${link} 2>/dev/null; exit "$code"`;
    // The source script goes over stdin. Per-pane -e avoids leaking coordinator
    // credentials to later agent windows through the session environment.
    const variables = Object.entries(env).flatMap(([k, v]) => v !== undefined &&
      /^[A-Za-z_]\w*$/.test(k) && !/^(TMUX|TMUX_PANE|TERM|TERM_.*|COLORTERM|ITERM_.*|LC_TERMINAL.*|WINDOWID|STY|COLUMNS|LINES|PWD|OLDPWD|SHLVL|_|COORD_MANUAL|COORD_COPY_TO_CLIPBOARD)$/.test(k)
      ? ["-e", k + "=" + v] : []);
    // A literal newline in source-file strips indentation from the next line, even inside single quotes.
    const quote = (word: string) => '"' + word.replace(/[\\"$]/g, "\\$&")
      .replaceAll("\n", "\\n").replaceAll("\r", "\\r").replaceAll("\t", "\\t") + '"';
    // One command sequence stops at the first error. Separate source-file
    // lines would still change a revived pane after respawn refused it.
    const script = [
      ["respawn-pane", "-t", id, "-c", cwd, ...variables, "/bin/sh", "-c", wrapper],
      ["set-option", "-w", "-t", id, "remain-on-exit", "on"],
      ["set-option", "-w", "-t", id, "automatic-rename", "off"],
      ["clear-history", "-t", id]
    ].map(args => args.map(quote).join(" ")).join(" ; ") + "\n";
    const result = await this.runner(["source-file", "-"], script);
    if (result.exitCode) throw new Error(`Cannot launch coordinator in ${session}:control. Check tmux and retry.`);
    return id;
  }

  async consoleExit(issue: number) {
    const target = this.target(issue, "control");
    const pane = await this.runner(["display-message", "-p", "-t", target, "#{pane_dead}:#{pane_dead_status}:#{pane_dead_signal}"]);
    const [dead, status, signal] = pane.stdout.trim().split(":");
    if (pane.exitCode || dead !== "1") return null;
    // tmux can report either a number or a platform signal name (e.g. "kill" on macOS).
    const name = "SIG" + (signal ?? "").toUpperCase().replace(/^SIG/, "");
    const number = Number(signal) || osConstants.signals[name as NodeJS.Signals];
    const code = signal ? 128 + number : Number(status || 1);
    return { code: Number.isInteger(code) && code >= 0 && code <= 255 ? code : 1,
      output: cleanOutput(await this.capturePane(target)) };
  }

  async followConsole(issue: number, pane: string, isCurrent: () => boolean = () => true) {
    const primary = await this.primaryIdentity(issue);
    const link = agentLinkName(primary.session, "control");
    const page = agentLinkName(primary.session, "control", "xterm");
    const deadline = Date.now() + OWNER_ATTACH_TIMEOUT_MS;
    const sessions = await this.listSessions(deadline);
    const existing = sessions.find(s => s.name === link);
    if (!isCurrent()) return;
    if (existing) {
      if (!sameGroup(sessions.find(s => s.name === primary.session), existing)) throw new Error(`Unrelated session ${link}`);
      await this.runBounded(["kill-session", "-t", existing.id], deadline);
    }
    const reset = async () => {
      const clients = await this.runner(["list-clients", "-F", "#{session_name}:#{pane_id}"]);
      if (clients.exitCode || clients.stdout.split("\n").some(row => row.endsWith(":" + pane) && !row.startsWith(page + ":"))) return;
      const current = await this.runner(["display-message", "-p", "-t", pane, "#{window_name}:#{pane_dead}"]);
      if (current.stdout.trim() === "control:0" && isCurrent()) await this.runner(["send-keys", "-t", pane, "-l", "\x1b[335;0~"]);
    };
    await reset();
    if (!isCurrent()) return;
    const id = (await this.runBounded(["new-session", "-d", "-P", "-F", "#{session_id}", "-s", link, "-t", "=" + primary.session,
      ";", "set-environment", "-r", "-t", "=" + link, COORD_COPY_TO_CLIPBOARD_ENV,
      ";", "select-window", "-t", `=${link}:=control`], deadline)).trim();
    if (!/^\$\d+$/.test(id)) throw new Error("Cannot identify the console client session");
    const env = { ...process.env };
    delete env.TMUX;
    delete env.TMUX_PANE;
    const hangup = () => { /* clean up this link after the client exits */ };
    process.on("SIGHUP", hangup);
    try {
      if (!isCurrent()) return;
      await new Promise<void>((resolveClient, reject) => {
        const client = spawn("tmux", ["-S", primary.socket, "attach-session", "-t", id], { env, stdio: "inherit" });
        client.on("error", reject);
        client.on("close", () => resolveClient());
      });
    } finally {
      process.off("SIGHUP", hangup);
      await this.runner(["kill-session", "-t", id]);
      await reset();
    }
  }

  async stopAgents(issue: number, agents: string[], finish?: OwnerTerminalCloser | null) {
    const session = this.sessionName(issue);
    // Removing a link can clear the title that identifies its Terminal.app window.
    const closed = this.closeOwnerAgentClients(issue, agents, finish);
    await this.recordPaneExits(["-s", "-t", session]);
    for (const agent of agents) {
      for (const link of agentLinks(session, agent)) await this.runner(["kill-session", "-t", "=" + link]);
      await this.runner(["kill-window", "-t", `=${session}:=${safeName(agent)}`]);
    }
    const remaining = await this.runner(["list-windows", "-t", "=" + session + ":", "-F", "#{window_name}"]);
    if (remaining.exitCode || remaining.stdout.split("\n").some(window => agents.includes(window)))
      throw new Error("Cannot confirm agent shutdown. Clone cleanup was skipped.");
    return closed.error;
  }

  async primaryIdentity(key: SessionKey): Promise<PrimaryIdentity> {
    const session = this.sessionName(key);
    const [id, created, server, name, socket] = (await this.runBounded(["display-message", "-p", "-t",
      `=${session}:`, "#{session_id}\t#{session_created}\t#{pid}\t#{session_name}\t#{socket_path}"],
    Date.now() + OWNER_ATTACH_TIMEOUT_MS)).replace(/\n$/, "").split("\t");
    if (!socket || !isAbsolute(socket) || !id || !/^\$\d+$/.test(id) || !created || !server || name !== session)
      throw new Error("Missing tmux primary");
    return { session, socket, id, created, server };
  }

  // A daemon controller owns exactly one verified client. Never reuse a name
  // or an unrelated occupant's TTY as evidence that input is safe.
  private browserView?: OwnerView;

  async checkBrowserView(primary: PrimaryIdentity, pid: number, pane: string, restore: boolean,
    assertAuthority: () => void): Promise<boolean> {
    const view = this.browserView;
    if (!view || this.kind !== "xterm" || !/^\/dev\/[\w/.-]+$/.test(view.tty)) throw new Error("No verified viewer");
    const deadline = Date.now() + OWNER_ATTACH_TIMEOUT_MS;
    const clients = await this.runBounded(["list-clients", "-t", view.id, "-F", BROWSER_CLIENT_FORMAT], deadline);
    assertAuthority();
    const occupants = clients.split("\n").filter(Boolean);
    const [client, current, tty, link, id, group, ...window] = (occupants[0] ?? "").split(":");
    if (occupants.length !== 1 || client !== String(pid) || tty !== view.tty || link !== view.link ||
        id !== view.id || group !== view.group || group !== primary.session || !current?.match(/^%\d+$/) ||
        !window.length) throw new Error("Viewer changed");
    if (window.join(":") === view.window) {
      if (current !== pane) throw new Error("Pane replaced");
      return true;
    }
    if (!restore) return false;
    // tmux 3.2/3.3 have session_attached_list but no client loop. Check
    // the sole TTY atomically with selection and verify the PID on both sides.
    const expected = `${primary.server}:${view.link}:${view.id}:${view.group}:1:${view.tty}`;
    const guard = `#{==:#{pid}:${SESSION_FORMAT}:#{session_attached_list},${expected}}`;
    await this.runBounded(["if-shell", "-F", "-t", view.id, guard,
      `select-window -t ${view.id}:=${view.window}`], deadline);
    assertAuthority();
    return this.checkBrowserView(primary, pid, pane, false, assertAuthority);
  }

  /** Group id embedded in Terminal custom titles for this workspace. */
  private terminalTitleGroup(): string | null {
    return this.titleGroup ?? this.namespace;
  }

  sessionName(key: SessionKey): string {
    if (key === "manual") {
      const group = this.terminalTitleGroup();
      if (group === null || group === "") throw new Error("Manual tmux sessions require a workspace group id.");
      return `coord-manual-${safeName(group)}`;
    }
    return `coord-${key}${this.namespace === null ? "" : `-${safeName(this.namespace)}`}`;
  }

  target(key: SessionKey, agent: string): string {
    return `${this.sessionName(key)}:${safeName(agent)}.0`;
  }

  agentAttachLaunches(key: SessionKey, agents: readonly AgentConfig[]): OwnerTerminalLaunch[] {
    const session = this.sessionName(key);
    const group = this.terminalTitleGroup();
    return agents.map((agent) => ({
      agentId: agent.id,
      command: agentClientAttachCommand(session, agent.id, this.kind),
      ...(this.kind === "xterm" && { attach: attachArgs(session, agent.id, this.kind) }),
      terminalProfile: resolveTerminalProfile(agent),
      windowTitle: ownerTerminalWindowTitle(key, agent.id, group)
    }));
  }

  ownerTerminalTitles(key: SessionKey, agentIds: readonly string[]): string[] {
    return ownerTerminalTitlesToClose(key, agentIds, this.terminalTitleGroup());
  }

  /** List the primary issue session and its linked client sessions: only these windows' links when given, else any by prefix. */
  async listIssueSessions(key: SessionKey, agentIds?: readonly string[]): Promise<string[]> {
    const session = this.sessionName(key);
    const listed = await this.runner(["list-sessions", "-F", "#{session_name}"]);
    if (listed.exitCode !== 0) return [];
    const exactNames =
      agentIds !== undefined
        ? new Set([session, ...agentIds.flatMap((agentId) => agentLinks(session, agentId))])
        : null;
    return listed.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter((name) => exactNames?.has(name) ?? (name === session || name.startsWith(`${session}-`)));
  }

  async killIssueSessions(key: SessionKey, agentIds?: readonly string[]): Promise<string[]> {
    const names = await this.listIssueSessions(key, agentIds);
    for (const name of names) {
      // A session can vanish after the listing. Its bare name would then match another workspace's by prefix.
      const target = agentIds === undefined ? name : "=" + name;
      await this.recordPaneExits(["-s", "-t", target]);
      await this.runner(["kill-session", "-t", target]);
    }
    return names;
  }

  /**
   * Close owner Terminal.app tabs whose custom titles match this issue's unique
   * group ids. Failures are returned so detach/wipe can continue after tmux teardown.
   */
  closeOwnerAgentClients(
    key: SessionKey,
    agentIds: readonly string[],
    closer: OwnerTerminalCloser | null = this.ownerTerminalCloser
  ): { status: "closed" | "unsupported" | "failed"; titles: readonly string[]; error?: string } {
    const titles = this.ownerTerminalTitles(key, agentIds);
    if (closer === null) return { status: "unsupported", titles };
    try {
      closer(titles);
      return { status: "closed", titles };
    } catch (error) {
      return {
        status: "failed",
        titles,
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }

  /** Run a tmux command that cannot outlast `deadline`, even if tmux never answers. */
  private async boundedResult(args: readonly string[], deadline: number): Promise<TmuxResult> {
    const abort = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`tmux ${args[0]} timed out`));
        abort.abort();
      }, Math.max(0, deadline - Date.now()));
    });
    try {
      return await Promise.race([this.runner(args, undefined, undefined, abort.signal), expired]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async runBounded(args: readonly string[], deadline: number): Promise<string> {
    const result = await this.boundedResult(args, deadline);
    if (result.exitCode !== 0) throw new Error(`tmux ${args[0]} failed: ${result.stderr || `exit ${result.exitCode}`}`);
    return result.stdout;
  }

  private async listSessions(deadline = Date.now() + OWNER_ATTACH_TIMEOUT_MS): Promise<TmuxSession[]> {
    return parseSessions(await this.runBounded(["list-sessions", "-F", SESSION_FORMAT], deadline));
  }

  private async listClients(deadline: number): Promise<TmuxClient[]> {
    return parseClients(await this.runBounded(["list-clients", "-F", CLIENT_FORMAT], deadline));
  }

  /** Links in this primary's group with a live client, whatever its terminal, title or current window. */
  private async attachedLinks(session: string): Promise<Set<string>> {
    const deadline = Date.now() + OWNER_ATTACH_TIMEOUT_MS;
    const sessions = await this.listSessions(deadline);
    const primary = sessions.find((item) => item.name === session);
    const live = new Set<string>();
    for (const client of await this.listClients(deadline)) {
      const listed = sessions.find((item) => item.name === client.session);
      if (!sameGroup(primary, listed ?? client)) continue;
      // A name alone may belong to a session that replaced the listed one.
      if (listed?.id !== client.id || listed.group !== client.group) {
        throw new Error(`tmux session ${client.session} changed while it was being inspected`);
      }
      live.add(client.session);
    }
    return live;
  }

  /**
   * A link that outlived its primary. It still holds every agent window, so a
   * primary created from scratch would start a second set of agents.
   */
  private async survivingLink(session: string, agents: readonly AgentConfig[]): Promise<string | null> {
    const listed = await this.boundedResult(["list-sessions", "-F", SESSION_FORMAT], Date.now() + OWNER_ATTACH_TIMEOUT_MS);
    if (listed.exitCode !== 0) return null; // No server is running yet.
    const links = agents.flatMap((agent) => agentLinks(session, agent.id));
    if (!session.startsWith("coord-manual-")) links.push(...agentLinks(session, "control"));
    // tmux names a group after the primary it was first linked to.
    return parseSessions(listed.stdout).find((item) => links.includes(item.name) && item.group === session)?.name ?? null;
  }

  /** Create or reuse the view's link, show its agent window and configure it, without a shell. */
  private async prepareView(session: string, view: OwnerView, assertAuthority: () => void): Promise<void> {
    const { link, window } = view;
    const agentId = view.launch.agentId;
    const deadline = Date.now() + OWNER_ATTACH_TIMEOUT_MS;
    let sessions = await this.listSessions(deadline);
    assertAuthority();
    if (!sessions.some((item) => item.name === session)) throw new Error(`tmux session ${session} does not exist`);
    const windows = await this.runBounded(["list-windows", "-t", `=${session}:`, "-F", "#{window_name}"], deadline);
    assertAuthority();
    if (!windows.split("\n").includes(window)) {
      throw new Error(`tmux session ${session} has no ${window} window`);
    }
    let existing = sessions.find((item) => item.name === link);
    if (existing === undefined) {
      // Without this, an owner's global destroy-unattached could remove the link before Terminal attaches.
      const created = await this.boundedResult([
        "new-session", "-d", "-P", "-F", "#{session_id}", "-s", link, "-t", `=${session}`,
        ";", "set-option", "-t", `=${link}:`, "destroy-unattached", "off"
      ], deadline);
      // tmux can create the session and still fail; keep its ID so cleanup finds it.
      const id = created.stdout.trim();
      if (/^\$\d+$/.test(id)) Object.assign(view, { id, created: true });
      assertAuthority();
      if (created.exitCode !== 0 || !view.created) throw new Error(`cannot create tmux session ${link}: ${created.stderr}`);
      sessions = await this.listSessions(deadline);
      assertAuthority();
      existing = sessions.find((item) => item.id === id);
    }
    if (existing === undefined || existing.name !== link || !sameGroup(sessions.find((item) => item.name === session), existing)) {
      view.offerCommand = false;
      throw new Error(`tmux session ${link} is not linked to ${session}`);
    }
    Object.assign(view, { id: existing.id, group: existing.group });
    // Check occupancy and select in one step, so an owner who just attached keeps their window.
    const selected = await this.boundedResult([
      "if-shell", "-F", "-t", view.id, sessionIs(view.id, false), `select-window -t ${view.id}:=${window}`,
      ";", "display-message", "-p", "-t", view.id, "#{session_id}:#{session_attached}:#{window_name}"
    ], deadline);
    assertAuthority();
    if (selected.exitCode !== 0) throw new Error(`cannot select ${window} in ${link}: ${selected.stderr}`);
    const [shown, attached, ...current] = selected.stdout.trim().split(":");
    if (shown !== view.id) throw new Error(`tmux session ${link} disappeared while it was being prepared`);
    if (attached !== "0") {
      if (view.created) await this.expireWithClient(view.id, deadline);
      view.state = "attached";
      return;
    }
    if (current.join(":") !== window) throw new Error(`cannot select ${window} in ${link}`);
    await this.runBounded(joinCommands(linkedSessionOptions(link, session, agentId, this.kind)), deadline);
    assertAuthority();
  }

  /** Let closing the tab remove its link. tmux removes an unattached session at once, so only call this when attached. */
  private async expireWithClient(id: string, deadline: number): Promise<void> {
    await this.runBounded(["set-option", "-t", id, "destroy-unattached", "on"], deadline);
  }

  /** Wait for each opened tab's own client. A tab title or a clean osascript exit proves neither. */
  private async verifyViews(session: string, views: readonly OwnerView[], assertAuthority: () => void): Promise<number> {
    const deadline = Date.now() + OWNER_ATTACH_TIMEOUT_MS;
    let attached = 0;
    let inspection = "";
    const pending = () => views.filter((view) => view.state === "pending");
    for (let attempt = 0; attempt < OWNER_ATTACH_TIMEOUT_MS / OWNER_ATTACH_POLL_MS && pending().length > 0; attempt += 1) {
      if (attempt > 0 && Date.now() < deadline) await this.sleep(Math.min(OWNER_ATTACH_POLL_MS, deadline - Date.now()));
      assertAuthority();
      if (Date.now() >= deadline) break;
      let clients: TmuxClient[] = [];
      try {
        clients = await this.listClients(deadline);
        inspection = "";
      } catch (error) {
        inspection = `; ${errorMessage(error)}`;
      }
      assertAuthority();
      for (const view of pending()) {
        const client = clients.find((item) => item.tty === view.tty);
        if (client === undefined) continue;
        if (client.session !== view.link || client.id !== view.id || client.group !== view.group) {
          view.reason = `its Terminal tab attached to ${client.session} instead of ${view.link}`;
          continue;
        }
        view.offerCommand = false;
        try {
          await this.expireWithClient(view.id, Date.now() + OWNER_ATTACH_TIMEOUT_MS);
          if (client.window === view.window) {
            view.state = "attached";
            attached += 1;
            if (this.kind === "xterm") this.browserView = view;
          } else {
            Object.assign(view, { state: "failed", reason: `its Terminal tab opened on window ${client.window}` });
          }
        } catch (error) {
          Object.assign(view, { state: "failed", reason: `cannot set the lifetime of ${view.link}: ${errorMessage(error)}` });
        }
        assertAuthority();
      }
    }
    for (const view of pending()) {
      view.state = "failed";
      view.reason ||= `no tmux client attached to ${view.link} from its Terminal tab${inspection}`;
    }
    return attached;
  }

  /**
   * Remove links this call created and nobody uses, and return any problems. One
   * tmux command checks and acts, so a tab that attaches late keeps its link and
   * gets the normal lifetime; its working view must not be offered a command. A
   * link that is already gone needs nothing, even if its name was used again.
   */
  private async removeUnusedLinks(views: readonly OwnerView[]): Promise<string[]> {
    const deadline = Date.now() + OWNER_ATTACH_TIMEOUT_MS;
    const problems: string[] = [];
    for (const view of views.filter((item) => item.id !== "" && item.state !== "attached")) {
      const { id } = view;
      try {
        const kept = await this.runBounded([
          "if-shell", "-F", "-t", id, sessionIs(id, true),
          `set-option -t ${id} destroy-unattached on ; display-message -p attached`,
          ...(view.created ? [`if-shell -F -t ${id} '${sessionIs(id, false)}' 'kill-session -t ${id}'`] : [])
        ], deadline);
        if (kept.trim() !== "") view.offerCommand = false;
      } catch (error) {
        problems.push(`cannot clean up ${view.link}: ${errorMessage(error)}`);
      }
    }
    return problems;
  }

  /**
   * Open one owner OS terminal per agent and confirm that each attached to that
   * agent's window. Failures are returned (not thrown) so issue startup can
   * continue detached; only lost authority is rethrown. `onlyMissing` leaves
   * every live view alone so resume neither duplicates nor moves it.
   */
  async openOwnerAgentClients(
    key: SessionKey,
    agents: readonly AgentConfig[],
    options: { onlyMissing?: boolean; assertAuthority?: () => void } = {}
  ): Promise<OpenOwnerAgentClientsResult> {
    const session = this.sessionName(key);
    let launches = this.agentAttachLaunches(key, agents);
    const opener = this.ownerTerminalOpener;
    if (this.browserBatch) {
      const check = options.assertAuthority ?? (() => undefined);
      check();
      let primary: PrimaryIdentity;
      try { primary = await this.primaryIdentity(key); }
      catch {
        check();
        return { status: "failed", error: "Cannot identify tmux server. Retry attach in the original server context.", commands: [] };
      }
      check();
      let failed: string[];
      try { failed = await this.browserBatch(key, primary, agents, check, !!options.onlyMissing); }
      catch { failed = agents.map(a => a.id); }
      check();
      if (!failed.length) return { status: "opened", count: agents.length, viewer: "xterm" };
      const current = await this.primaryIdentity(key).catch(() => null);
      check();
      if (!current || current.socket !== primary.socket || current.server !== primary.server ||
          current.id !== primary.id || current.created !== primary.created) {
        return { status: "failed", error: "The tmux session changed. Retry attach from the original server.", commands: [] };
      }
      return { status: "failed", error: "Browser unavailable or viewer unverified. Retry attach or use the commands below.",
        commands: failed.map(id => agentClientManualCommand(session, id, "xterm", primary.socket)) };
    }
    if (opener === null) {
      return { status: "unsupported", commands: launches.map((launch) => agentClientManualCommand(session, launch.agentId, this.kind)) };
    }
    let revoked = false;
    const assertAuthority = (): void => {
      try {
        options.assertAuthority?.();
      } catch (error) {
        revoked = true;
        throw error;
      }
    };
    if (options.onlyMissing === true) {
      let live: Set<string>;
      try {
        live = await this.attachedLinks(session);
      } catch (error) {
        assertAuthority();
        // Unknown is not missing: opening now could duplicate or move a working view.
        return {
          status: "failed",
          error: `${launches.map((launch) => launch.agentId).join(", ")}: cannot tell which views are open (${errorMessage(error)}); nothing was changed`,
          commands: []
        };
      }
      assertAuthority();
      launches = launches.filter((launch) => !live.has(agentLinkName(session, launch.agentId, this.kind)));
    }
    const views = launches.map((launch): OwnerView => ({
      launch, link: agentLinkName(session, launch.agentId, this.kind), window: safeName(launch.agentId),
      id: "", group: "", created: false, tty: "", state: "pending", reason: "", offerCommand: true
    }));
    let opened: number;
    try {
      for (const view of views) {
        try {
          await this.prepareView(session, view, assertAuthority);
          if (view.state === "attached") continue;
          view.tty = (await opener(view.launch)).trim();
          assertAuthority();
          if (view.tty === "") throw new Error("Terminal did not report a TTY for its new tab");
        } catch (error) {
          if (revoked) throw error;
          Object.assign(view, { state: "failed", reason: errorMessage(error) });
        }
      }
      opened = await this.verifyViews(session, views, assertAuthority);
    } catch (error) {
      const problems = await this.removeUnusedLinks(views.filter((view) => view.created));
      if (error instanceof Error && problems.length > 0) error.message += ` (${problems.join("; ")})`;
      throw error;
    }
    const problems = await this.removeUnusedLinks(views);
    const failed = views.filter((view) => view.state === "failed");
    if (failed.length > 0) {
      return {
        status: "failed",
        error: [...failed.map((view) => `${view.launch.agentId}: ${view.reason}`), ...problems].join("; "),
        commands: failed.filter((view) => view.offerCommand).map((view) => agentClientManualCommand(session, view.launch.agentId))
      };
    }
    return opened > 0 ? { status: "opened", count: opened } : { status: "already-open", count: agents.length };
  }

  async preflight(agents: readonly AgentConfig[]): Promise<void> {
    for (const agent of agents) resolveAgentLauncher(agent);
    const available = await this.runner(["-V"]);
    if (available.exitCode !== 0) throw new Error(`tmux is unavailable: ${available.stderr}`);
  }

  async issueEnvironmentDiagnostic(issue: number): Promise<string> {
    const result = await this.runner(["show-environment", "-t", this.sessionName(issue), "COORD_ISSUE"])
      .catch(() => ({ exitCode: 1, stdout: "", stderr: "" }));
    return result.exitCode === 0 && result.stdout.trim() === `COORD_ISSUE=${issue}`
      ? `[WAIT] Terminal session targets issue ${issue}; existing child processes still need current-issue hook confirmation.`
      : `[WARN] Terminal session issue binding is missing or differs from ${issue}; inspect/restart the agent terminals through coord before retrying work.`;
  }

  async startSession(issue: number, agents: readonly AgentConfig[], terminalLogDir?: TerminalLogDir, grok?: GrokLaunch): Promise<void> {
    await this.preflight(agents);
    const session = this.sessionName(issue);
    const exists = await this.runner(["has-session", "-t", `=${session}`]);
    if (exists.exitCode === 0 || await this.survivingLink(session, agents) !== null) throw new Error(`tmux session ${session} already exists; resume or remove it explicitly.`);
    const created = await this.runner(["new-session", "-d", "-s", session, ...controlWindow(session)]);
    if (created.exitCode !== 0) throw new Error(`tmux session creation failed: ${created.stderr}`);
    try {
      await this.configureSessionOptions(session, sessionScrollOptions(session));
      await this.configureServerCopyCommand();
      const environment = await this.runner(["set-environment", "-t", session, "COORD_ISSUE", String(issue)]);
      if (environment.exitCode !== 0) {
        throw new Error(`cannot set coordinator issue environment in ${session}: ${environment.stderr}`);
      }
      await this.removeInheritedMode(session, "COORD_MANUAL");
      for (const agent of agents) {
        const launcher = resolveAgentLauncher(agent);
        const target = `${session}:${safeName(agent.id)}`;
        const window = await this.runner([
          "new-window",
          "-d",
          "-t",
          session,
          "-n",
          safeName(agent.id),
          "-c",
          resolve(agent.root),
          LAUNCH_PLACEHOLDER
        ]);
        const launched = window.exitCode === 0 ? await this.launchAgent(target, agent, launcher, terminalLogDir?.(agent.id), grok) : window;
        if (launched.exitCode !== 0) throw new Error(`cannot launch ${agent.id} in ${target}: ${launched.stderr}`);
      }
      await this.configureAntigravityWheel(session, agents);
      await this.configureSessionOptions(session, [
        ...manualSelection(session, this.kind),
        ...(this.kind === "terminal" ? sessionClipboardSyncOptions(session) : noClipboard(session))
      ]);
    } catch (error) {
      await this.runner(["kill-session", "-t", session]);
      throw error;
    }
  }

  private async configureSessionOptions(session: string, commands: string[][]): Promise<void> {
    const result = await this.runner(joinCommands(commands));
    if (result.exitCode !== 0) throw new Error(`cannot configure tmux session ${session}: ${result.stderr}`);
  }

  private async configureAntigravityWheel(
    session: string, agents: readonly AgentConfig[], assertAuthority: () => void = () => undefined
  ): Promise<void> {
    if (!agents.some((agent) => agent.id === "antigravity")) return;
    const keys = await this.runner(["list-keys", "-T", "root"]);
    assertAuthority();
    if (keys.exitCode !== 0 || keys.stdout.trim() === "") return;
    // A custom table has no fallback to root. Retain the owner's bindings
    // and only translate the stock wheel pair and drag, never editing root itself.
    const lines = keys.stdout.trimEnd().split("\n");
    const binding = /^(bind-key\s+(?:-r\s+)?-T )root /;
    const target = `=${session}:=antigravity`;
    const selectTable = (table: string) => this.configureSessionOptions(session, [
      ["set-option", "-w", "-t", target, COORD_WHEEL_TABLE, table]
    ]);
    const wheelUp = /^bind-key\s+-T root WheelUpPane\s+/;
    // Stock tmux added alternate_on in 3.6. Keep the server's own fallback.
    const stockUp = lines.find((line) => wheelUp.test(line))?.replace(wheelUp, "");
    if (!lines.every((line) => binding.test(line)) ||
        (stockUp !== 'if-shell -F "#{||:#{pane_in_mode},#{mouse_any_flag}}" { send-keys -M } { copy-mode -e }' &&
         stockUp !== 'if-shell -F "#{||:#{alternate_on},#{pane_in_mode},#{mouse_any_flag}}" { send-keys -M } { copy-mode -e }') ||
        lines.some((line) => /^bind-key\s+(?:-r\s+)?-T root WheelDownPane\s/.test(line))) return selectTable("root");

    // Identical configurations share one table. Removed owner bindings
    // must not linger on the next repair or affect another active session.
    const table = `coord-wheel-${sha256(keys.stdout).slice(0, 16)}`;
    const translate = allOf(`#{==:#{${COORD_WHEEL_TABLE}},${table}}`, "#{alternate_on}",
      "#{?#{||:#{pane_in_mode},#{mouse_any_flag}},,1}");
    // Stock 3.6 also stopped a drag from selecting text on the alternate screen.
    // Restore the earlier condition, and leave an owner's own drag binding alone.
    const stockDrag = /^(bind-key\s+-T root MouseDrag1Pane\s+if-shell -F "#\{\|\|:)#\{alternate_on\},(#\{pane_in_mode\},#\{mouse_any_flag\}\}" \{ send-keys -M \} \{ copy-mode -M \})$/;
    const source = [
      ...lines.filter((line) => !wheelUp.test(line)).map((line) => line.replace(stockDrag, "$1$2").replace(binding, `$1${table} `)),
      `bind-key -T ${table} WheelUpPane if-shell -F -t = "${translate}" { send-keys -t = Up } { ${stockUp} }`,
      `bind-key -T ${table} WheelDownPane if-shell -F -t = "${translate}" { send-keys -t = Down } { send-keys -M }`
    ];
    const installed = await this.runner(["source-file", "-"], source.join("\n") + "\n");
    assertAuthority();
    if (installed.exitCode !== 0) throw new Error(`cannot configure tmux wheel input for ${target}: ${installed.stderr}`);
    await selectTable(table);
  }

  /**
   * Configure tmux's server-level `copy-command` when unset so copy-mode drags
   * in coord's linked agent clients reach the macOS pasteboard without
   * overwriting owner `~/.tmux.conf` settings or affecting unrelated sessions.
   */
  private async configureServerCopyCommand(assertAuthority: () => void = () => undefined): Promise<void> {
    if (this.clipboardCommand === null || this.clipboardCommand.trim() === "") return;
    const existing = await this.runner(["show-options", "-sv", "copy-command"]);
    assertAuthority();
    // Older tmux (< 3.2) lacks `copy-command`; skip without failing startup.
    if (existing.exitCode !== 0 || existing.stdout.trim() !== "") return;
    const configured = await this.runner([
      "set-option", "-s", "-q", "copy-command", scopedCopyCommand(this.clipboardCommand)
    ]);
    assertAuthority();
    if (configured.exitCode !== 0) throw new Error(`cannot configure clipboard copy in tmux: ${configured.stderr}`);
  }

  /** The git shim disarms on COORD_MANUAL=1, so an automated session must never pass one on. */
  private async removeInheritedMode(session: string, name: string): Promise<void> {
    const removed = await this.runner(["set-environment", "-r", "-t", session, name]);
    if (removed.exitCode !== 0) throw new Error(`cannot remove ${name} from ${session}: ${removed.stderr}`);
  }

  /**
   * Read-only startup check that each agent window exists, is alive, and was
   * started in its own clone. The start path is fixed at creation, unlike the
   * foreground command, so a slow harness start cannot make it look wrong; an
   * empty value (older tmux) is reported as unknown rather than a mismatch.
   */
  async agentPlacementDiagnostics(key: SessionKey, agents: readonly AgentConfig[]): Promise<string[]> {
    const session = this.sessionName(key);
    const lines: string[] = [];
    for (const agent of agents) {
      const target = this.target(key, agent.id);
      const result = await this.runner([
        "display-message",
        "-p",
        "-t",
        target,
        "#{pane_dead}\t#{pane_start_path}\t#{pane_dead_status}\t#{pane_dead_signal}\t#{@coord-log}"
      ]).catch(() => ({ exitCode: 1, stdout: "", stderr: "" }));
      const [dead = "1", startPath = "", status = "", signal = "", log = ""] = result.stdout.replace(/\n$/, "").split("\t");
      const logNote = log === "" ? "" : `; output log: ${log}`;
      if (result.exitCode !== 0 || result.stdout.trim() === "") {
        lines.push(`[WARN] ${agent.id}: no window in tmux session ${session}; run coord attach or restart the agent through coord.`);
      } else if (dead === "1") {
        lines.push(
          `[WARN] ${agent.id}: the pane in ${target} has exited (${describeExit(status, signal)}; this alone does not show why)` +
            `${logNote}; inspect it, then restart the agent through coord. ${logTail(log)}`
        );
      } else if (startPath !== "" && resolve(startPath) !== resolve(agent.root)) {
        lines.push(`[WARN] ${agent.id}: the pane in ${target} started in ${startPath}, not its clone ${resolve(agent.root)}.`);
      } else {
        lines.push(`[OK] ${agent.id}: running in ${target}${startPath === "" ? " (start directory unknown)" : ""}${logNote}.`);
      }
    }
    if (this.titleProbe !== null) {
      let live: Set<string>;
      try {
        live = await this.attachedLinks(session);
      } catch (error) {
        lines.push(`[WARN] ${agents.map((agent) => agent.id).join(", ")}: cannot tell whether a Terminal is attached (${errorMessage(error)}).`);
        return lines;
      }
      const launches = this.agentAttachLaunches(key, agents);
      let verified: string[] | null = null;
      if (this.browserBatch) {
        try { verified = this.titleProbe(launches.map(l => l.windowTitle)); }
        catch { verified = []; }
      }
      const missing = launches.filter(launch => !live.has(agentLinkName(session, launch.agentId, this.kind)) ||
        (verified && !verified.includes(launch.windowTitle)));
      const titled = verified ?? (missing.length === 0 ? [] : this.titleProbe(missing.map((launch) => launch.windowTitle)));
      const reopen = key === "manual" ? "coord manual" : `coord attach ${key}`;
      for (const launch of missing) {
        if (verified) lines.push(`[WARN] ${launch.agentId}: no verified browser viewer. Run ${reopen} to reconnect.`);
        else lines.push(titled.includes(launch.windowTitle)
          ? `[WARN] ${launch.agentId}: Terminal window ${launch.windowTitle} has no attached tmux client; run ${reopen} to open a working one.`
          : `[WARN] ${launch.agentId}: no Terminal window titled ${launch.windowTitle}; run ${reopen} to reopen it.`);
      }
    }
    return lines;
  }

  async stopSession(key: SessionKey): Promise<void> {
    await this.recordPaneExits(["-s", "-t", this.sessionName(key)]);
    await this.runner(["kill-session", "-t", this.sessionName(key)]);
  }

  /**
   * Save tmux's exit status and signal beside each dead pane's run log before
   * the pane is respawned or destroyed. Best effort: a diagnostics failure must
   * never block recovery, and an existing record is never overwritten.
   */
  private async recordPaneExits(scope: readonly string[]): Promise<void> {
    const listed = await this.runner([
      "list-panes",
      ...scope,
      "-F",
      "#{pane_dead}\t#{pane_dead_status}\t#{pane_dead_signal}\t#{pane_dead_time}\t#{@coord-log}"
    ]).catch(() => ({ exitCode: 1, stdout: "", stderr: "" }));
    if (listed.exitCode !== 0) return;
    for (const line of listed.stdout.split("\n")) {
      const [dead, status = "", signal = "", time = "", log = ""] = line.split("\t");
      if (dead !== "1" || !log.endsWith(".log")) continue;
      const record = {
        status: status === "" ? null : Number(status),
        signal: signal === "" ? null : signal,
        deadAt: /^\d+$/.test(time) ? new Date(Number(time) * 1000).toISOString() : null,
        recordedAt: new Date().toISOString(),
        note: "tmux exit details only; they do not show why the agent exited. Read the output log."
      };
      try {
        writeFileSync(`${log.slice(0, -".log".length)}.exit.json`, `${JSON.stringify(record, null, 2)}\n`, { flag: "wx", mode: 0o600 });
      } catch {
        // Already recorded, or the runtime is gone; never block the respawn or teardown.
      }
    }
  }

  async ensureSession(
    key: SessionKey,
    agents: readonly AgentConfig[],
    assertAuthority: () => void = () => undefined,
    terminalLogDir?: TerminalLogDir,
    recovery?: TerminalRecovery
  ): Promise<void> {
    const session = this.sessionName(key);
    const prepareRepairs = async (repairs: readonly AgentConfig[]) => {
      if (!repairs.length) return;
      await recovery?.beforeRepair?.(repairs);
      assertAuthority();
      if (recovery?.prepare) {
        for (const agent of repairs) {
          if (!isGrokSeat(agent.id) && agent.id !== "copilot") continue;
          resolveAgentLauncher(agent);
          await recovery.prepare(agent);
          assertAuthority();
        }
      }
    };
    const exists = await this.runner(["has-session", "-t", `=${session}`]);
    assertAuthority();
    let preparedAll = false;
    if (exists.exitCode !== 0) {
      const survivor = await this.survivingLink(session, agents);
      assertAuthority();
      // With no shared windows every agent needs a launch. A failed check
      // must not leave a control-only session blocking manual mode.
      if (survivor === null) {
        await prepareRepairs(agents);
        assertAuthority();
        preparedAll = true;
      }
      const created = await this.runner(["new-session", "-d", "-s", session, ...(survivor !== null
        ? ["-t", `=${survivor}`] : key === "manual" ? ["-n", "control"] : controlWindow(session))]);
      assertAuthority();
      if (created.exitCode !== 0) throw new Error(`tmux session creation failed: ${created.stderr}`);
    }
    if (key !== "manual") {
      const windows = await this.runner(["list-windows", "-t", session, "-F", "#{window_name}"]);
      assertAuthority();
      if (windows.exitCode) throw new Error(`Cannot inspect ${session}: ${windows.stderr}`);
      if (!windows.stdout.split("\n").includes("control")) {
        const created = await this.runner(["new-window", "-d", "-t", session, ...controlWindow(session)]);
        assertAuthority();
        if (created.exitCode) throw new Error(`Cannot restore control in ${session}: ${created.stderr}`);
      }
    }
    // Set history before creating agent panes; repair existing sessions on resume too.
    await this.configureSessionOptions(session, sessionScrollOptions(session));
    assertAuthority();
    await this.configureServerCopyCommand(assertAuthority);
    // `-r` removes the variable from every process the session starts, even one
    // the tmux server's global environment still carries; `-u` would only drop
    // the session value and let that global value through.
    const environment =
      key === "manual"
        ? await this.runner(["set-environment", "-r", "-t", session, "COORD_ISSUE"])
        : await this.runner(["set-environment", "-t", session, "COORD_ISSUE", String(key)]);
    assertAuthority();
    if (environment.exitCode !== 0) {
      throw new Error(
        `${key === "manual" ? "cannot clear coordinator issue environment" : "cannot set coordinator issue environment"} ` +
          `in ${session}: ${environment.stderr}`
      );
    }
    if (key !== "manual") {
      await this.removeInheritedMode(session, "COORD_MANUAL");
      assertAuthority();
    }
    if (key === "manual") {
      const manualEnvironment = await this.runner(["set-environment", "-t", session, "COORD_MANUAL", "1"]);
      assertAuthority();
      if (manualEnvironment.exitCode !== 0) {
        throw new Error(`cannot set manual environment in ${session}: ${manualEnvironment.stderr}`);
      }
    }
    const windowNames = async () => {
      const present = await this.runner(["list-windows", "-t", session, "-F", "#{window_name}"]);
      assertAuthority();
      if (present.exitCode !== 0) throw new Error(`cannot inspect tmux session ${session}: ${present.stderr}`);
      return new Set(present.stdout.split("\n").map(name => name.trim()));
    };
    const windows = await windowNames();
    const repairs: AgentConfig[] = [];
    for (const agent of agents) {
      const target = `${session}:${safeName(agent.id)}`;
      if (windows.has(safeName(agent.id))) {
        const pane = await this.inspectPane(target);
        assertAuthority();
        // A failed inspection is not an exit; replacing the pane could kill a running agent.
        if (pane.unknown) continue;
        if (pane.alive) {
          for (const command of windowScrollOptions(session, agent.id)) {
            const configured = await this.runner(command);
            assertAuthority();
            if (configured.exitCode !== 0) throw new Error(`cannot configure scrolling in ${target}: ${configured.stderr}`);
          }
          continue;
        }
      }
      repairs.push(agent);
    }
    if (!preparedAll) await prepareRepairs(repairs);
    for (const agent of repairs) {
      const target = `${session}:${safeName(agent.id)}`;
      // The preflight may have waited on another process. Recheck before
      // creating a window, and never force a revived pane off its process.
      if ((await windowNames()).has(safeName(agent.id))) {
        const pane = await this.inspectPane(target);
        assertAuthority();
        if (pane.unknown || pane.alive) continue;
        const launcher = resolveAgentLauncher(agent);
        await this.recordPaneExits(["-t", target]);
        assertAuthority();
        // tmux refuses to pipe a dead pane, so hold it on the placeholder first.
        const held = await this.runner(["respawn-pane", "-t", target, "-c", resolve(agent.root), LAUNCH_PLACEHOLDER]);
        const respawned = held.exitCode === 0 ? await this.launchAgent(target, agent, launcher, terminalLogDir?.(agent.id), recovery) : held;
        assertAuthority();
        if (respawned.exitCode !== 0) throw new Error(`cannot relaunch ${agent.id} in ${target}: ${respawned.stderr}`);
        continue;
      }
      const launcher = resolveAgentLauncher(agent);
      const window = await this.runner([
        "new-window",
        "-d",
        "-t",
        session,
        "-n",
        safeName(agent.id),
        "-c",
        resolve(agent.root),
        LAUNCH_PLACEHOLDER
      ]);
      const created = window.exitCode === 0 ? await this.launchAgent(target, agent, launcher, terminalLogDir?.(agent.id), recovery) : window;
      assertAuthority();
      if (created.exitCode !== 0) throw new Error(`cannot launch ${agent.id} in ${target}: ${created.stderr}`);
    }
    // A surviving client may be looking at any of the shared windows. Mark
    // them all before replacing the old unconditional per-client grant.
    await this.configureAntigravityWheel(session, agents, assertAuthority);
    assertAuthority();
    await this.configureSessionOptions(session, [
        ...manualSelection(session, this.kind),
        ...(this.kind === "terminal" ? sessionClipboardSyncOptions(session) : noClipboard(session))
      ]);
    assertAuthority();
    const sessions = await this.listSessions();
    assertAuthority();
    const primary = sessions.find((item) => item.name === session);
    for (const agent of agents) {
      for (const kind of ["terminal", "xterm", "none"] as const) {
        if (kind === "terminal" && this.kind !== "terminal") continue;
        const link = agentLinkName(session, agent.id, kind);
        // A session that only shares the name is not ours to configure.
        if (!sessions.some((item) => item.name === link && sameGroup(primary, item))) continue;
        await this.configureSessionOptions(link, linkedSessionOptions(link, session, agent.id, kind, this.kind));
        assertAuthority();
      }
    }
  }

  /**
   * Replace the placeholder running in `target` with the agent. Retention and
   * recording are set on the placeholder first and `respawn-pane` keeps the
   * pipe, so nothing the tmux configuration runs (a hook may block the command
   * queue) can let the agent print or exit before both are in place.
   */
  private async launchAgent(
    target: string, agent: AgentConfig, launcher: string, logDir: string | undefined, grok?: GrokLaunch
  ): Promise<TmuxResult> {
    const commands = this.launchCommands(target, agent, launcher, logDir, grok);
    if (this.manualCapture) {
      const pipe = startupPipe();
      this.captures.set(target, pipe);
      commands.splice(-1, 0, ["pipe-pane", "-t", target,
        ("exec cat > " + shellQuote(pipe.path)).replaceAll("#", "##").replaceAll("%", "%%")]);
    }
    this.launched.set(target, agent);
    return this.runner(joinCommands(commands));
  }

  private launchCommands(
    target: string, agent: AgentConfig, launcher: string, logDir: string | undefined, grok?: GrokLaunch, reviewToken?: string
  ): string[][] {
    const log = logDir === undefined ? null : newTerminalLog(logDir);
    const session = target.slice(0, target.indexOf(":"));
    // Only this pane receives the saved locations; the launcher unsets them again.
    const runtime = grok && (isGrokSeat(agent.id) || agent.id === "copilot") ? agentRuntimePaths(grok.paths, agent.id) : null;
    const context = runtime === null ? [] : isGrokSeat(agent.id)
      ? ["env", `COORD_GROK_RUNTIME=${grok!.paths.coordRoot}`,
          `COORD_GROK_COMPLETE=${runtime.completeDir}`, `COORD_GROK_RESPONSES=${runtime.responsesDir}`]
      : ["env", `COORD_COPILOT_RUNTIME=${grok!.paths.coordRoot}`,
          `COORD_COPILOT_COMPLETE=${runtime.completeDir}`, `COORD_COPILOT_RESPONSES=${runtime.responsesDir}`];
    const command = agent.id === "opencode" || isGrokSeat(agent.id) || agent.id === "copilot"
      ? [...context, launcher, ...(agent.model === undefined ? [] : ["--model", agent.model])].map(shellQuote).join(" ")
      : launcher;
    return [
      ["set-option", "-w", "-t", target, "remain-on-exit", "on"],
      ...windowScrollOptions(session, agent.id),
      ...(log === null ? [] : [
        ["set-option", "-w", "-t", target, "@coord-log", log],
        ["pipe-pane", "-t", target, pipeToLog(log)]
      ]),
      ["respawn-pane", "-k", "-t", target, "-c", resolve(agent.root),
        ...(reviewToken ? ["-e", `COORD_REVIEW_LAUNCH=${reviewToken}`] : []), command]
    ];
  }

  async identifyPane(target: string): Promise<PaneIdentity | null> {
    const inspected = await this.runner(["display-message", "-p", "-t", target, PANE_IDENTITY_FORMAT])
      .catch(() => ({ exitCode: 1, stdout: "", stderr: "" }));
    const row = inspected.exitCode !== 0 ? null
      : /^([01]):(\d+):(@\d+):(%\d+):([0-9a-f-]*)(?:\.(\d+))?:([^:]+:.+)$/.exec(inspected.stdout.trim());
    // tmux answers for some other window when this one is gone, so match the name too.
    if (row === null || row[7] !== target) return null;
    // Window options survive respawn. A bare legacy mark proves no process identity for Antigravity.
    const matches = row[6] === undefined ? !target.endsWith(":antigravity.0") : row[6] === row[2];
    return { dead: row[1] === "1", panePid: Number(row[2]), windowId: row[3]!, paneId: row[4]!, token: matches && row[5] ? row[5] : null };
  }

  async restartPane(
    issue: number, agent: AgentConfig, pane: PaneIdentity, token: string, begin: () => void, logDir?: string
  ): Promise<PaneRestartOutcome> {
    const target = this.target(issue, agent.id);
    const launcher = resolveAgentLauncher(agent);
    if (pane.dead) await this.recordPaneExits(["-t", target]);
    else {
      for (let capture = 0; capture < 2; capture += 1) {
        if (capture > 0) await this.sleep(NUDGE_BEFORE_ANTIGRAVITY_MS);
        const state = await this.inspectPane(target);
        const problem = state.unknown || !state.alive ? "its terminal state cannot be read"
          : state.ownerTyping || state.inputOff ? "its terminal is in copy mode or its input is off"
            : !harnessLooksReady(state.foreground, agent.harnessProcess || agentHarnessProcess(agent.id)) ? "its own CLI is not the foreground process"
              : idleScreenProblem(await this.capturePane(target), agent.id);
        if (problem !== null) return { status: "deferred", reason: problem };
      }
    }
    begin();
    // One tmux command queue: the process is compared and replaced with nothing in between.
    const same = allOf(`#{==:#{pane_id},${pane.paneId}}`, `#{==:#{window_id},${pane.windowId}}`,
      `#{==:#{pane_pid},${pane.panePid}}`, `#{==:#{pane_dead},${pane.dead ? 1 : 0}}`);
    const agy = agent.id === "antigravity";
    const replaced = await this.runner(["if-shell", "-F", "-t", target, same, commandString([
      // tmux refuses to pipe a dead pane, so hold it on the placeholder first.
      ...(pane.dead ? [["respawn-pane", "-k", "-t", target, "-c", resolve(agent.root), LAUNCH_PLACEHOLDER]] : []),
      ...this.launchCommands(target, agent, launcher, logDir, undefined, agy ? token : undefined),
      // tmux drops the rest of the queue at the first failure, so this mark proves the launch above it happened.
      ["set-option", "-w", ...(agy ? ["-F"] : []), "-t", target, "@coord-launch", agy ? `${token}.#{pane_pid}` : token],
      ["display-message", "-p", "-t", target, "coord-restarted"]
    ]), commandString([["display-message", "-p", "-t", target, "coord-unchanged"]])]);
    return replaced.exitCode === 0 && replaced.stdout.includes("coord-restarted") ? { status: "restarted" }
      : { status: "deferred", reason: replaced.exitCode === 0 ? "its terminal process changed during the restart"
        : `its terminal refused the restart: ${replaced.stderr}` };
  }

  async inspectPane(target: string): Promise<PaneState> {
    const inspected = await this.runner([
      "display-message",
      "-p",
      "-t",
      target,
      "#{pane_dead}\t#{pane_current_command}\t#{pane_in_mode}\t#{pane_input_off}"
    ]);
    if (inspected.exitCode !== 0 || inspected.stdout.trim() === "") {
      return { alive: false, foreground: "", ownerTyping: false, inputOff: false, unknown: true };
    }
    const [dead = "1", foreground = "", inMode = "0", inputOff = "0"] = inspected.stdout.trim().split("\t");
    return {
      alive: dead !== "1",
      foreground,
      // tmux counts open modes, so copy mode under another one reads 2.
      ownerTyping: Number(inMode) > 0,
      inputOff: inputOff === "1",
      // Delivery tolerates a short row; ending or relaunching a process does not.
      ...(/^[01]\t[^\t]*\t\d+\t[01]$/.test(inspected.stdout.trimEnd()) ? {} : { unknown: true as const })
    };
  }

  /**
   * tmux copy-mode / disabled input can appear after the original readiness
   * check. Re-read before every send-keys so we never inject into a pane that
   * will drop or mis-route the key.
   */
  private async injectionGate(
    target: string,
    agent: AgentConfig,
    assertAuthority: () => void
  ): Promise<GateOutcome> {
    const pane = await this.inspectPane(target);
    assertAuthority();
    if (!pane.alive) return pane.unknown ? { status: "busy", reason: "pane-unknown" } : { status: "gone", reason: "pane-dead" };
    if (pane.ownerTyping) return { status: "busy", reason: "owner-typing" };
    if (pane.inputOff) return { status: "busy", reason: "input-off" };
    if (!harnessLooksReady(pane.foreground, configuredHarness(agent), agent.id)) {
      return { status: "busy", reason: "foreground-mismatch", detail: pane.foreground };
    }
    return { status: "ok", reason: "ok", detail: pane.foreground };
  }

  async capturePane(target: string): Promise<string> {
    const captured = await this.runner([
      "capture-pane", "-ep", "-t", target, "-S", "-40",
      ";", "display-message", "-p", "-t", target, CURSOR_CAPTURE_FORMAT
    ]);
    if (captured.exitCode !== 0) return "";
    return attachCapturedCursor(captured.stdout);
  }

  /**
   * Shared gate, readiness, and composer check before each Grok or Copilot key.
   * `expected` is null before typing (composer must be empty) and lists the
   * exact messages Enter may submit afterwards. Painting can lag the text, so
   * an unfinished composer is read again briefly; any other screen refuses at once.
   */
  private async splitSendRefusal(
    target: string, agent: AgentConfig, expected: readonly string[] | null, stage: "prompt" | "mid-send", assertAuthority: () => void
  ): Promise<NudgeOutcome | null> {
    const isCopilot = agent.id === "copilot";
    for (let attempt = 0; ; attempt += 1) {
      const gate = await this.injectionGate(target, agent, assertAuthority);
      if (gate.status !== "ok") return { status: gate.status, reason: gate.reason,
        stage: stage === "prompt" ? "gate" : stage, ...(gate.detail === undefined ? {} : { detail: gate.detail }) };
      const text = await this.capturePane(target);
      assertAuthority();
      if (stripAnsi(text).trim() === "") return { status: "busy", reason: "pane-capture-unavailable", stage };
      const readiness = harnessPromptReadiness(text, agent.id);
      if (!readiness.ready) return { status: "busy", reason: readiness.reason, stage };
      const okComposer = expected === null
        ? (isCopilot ? copilotComposerEmpty(text) : grokComposerEmpty(text))
        : (isCopilot ? copilotComposerHolds(text, expected) : grokComposerHolds(text, expected));
      if (okComposer) return null;
      if (stage === "prompt" || attempt === 5) {
        return { status: "busy", reason: isCopilot ? "copilot-composer-not-ready" : "grok-composer-not-ready", stage };
      }
      await this.sleep(NUDGE_AFTER_TEXT_MS);
      assertAuthority();
    }
  }

  /** Presence requires whole-message recovery. A null value means the input
   * cleared, so the same suggestion can be tested if it reappears. */
  private readonly spaceTested = new Map<string, string | null>();

  /** A suggestion disappears on Space. Never undo the key in a draft, since the
   * owner may have typed since. Only a fresh, empty input permits delivery. */
  private async testSuggestion(
    target: string, agent: AgentConfig, text: string, refused: NudgeOutcome, assertAuthority: () => void, review?: ReviewPane
  ): Promise<string | NudgeOutcome> {
    const before = idleInput(text, agent);
    if (!before || before.empty || sameTestedInput(this.spaceTested.get(target), before.text)) return refused;
    const gate = await this.injectionGate(target, agent, assertAuthority);
    if (gate.status !== "ok") return { status: gate.status, reason: gate.reason, stage: "gate", ...(gate.detail === undefined ? {} : { detail: gate.detail }) };
    if (review && !vendorForeground(gate, agent)) return { status: "busy", reason: "foreground-mismatch", stage: "gate" };
    let pressed: TmuxResult;
    try {
      pressed = await this.sendKey(target, ["send-keys", "-t", target, "Space"], review);
    } catch (error) {
      if (error instanceof Error && error.message === REVIEW_PANE_CHANGED) return { status: "busy", reason: "pane-unknown", stage: "prompt" };
      throw error;
    }
    assertAuthority();
    if (pressed.exitCode !== 0) throw new Error(`tmux send-keys failed: ${pressed.stderr}`);
    this.spaceTested.set(target, before.text);
    // Allow the usual three reads for a delayed repaint, only while the same text is still visible.
    for (let attempt = 0; attempt < 3; attempt++) {
      await this.sleep(NUDGE_AFTER_TEXT_MS);
      assertAuthority();
      const screen = await this.capturePane(target);
      assertAuthority();
      const after = idleInput(screen, agent);
      if (after?.empty) {
        this.spaceTested.set(target, null);
        return screen;
      }
      if (!after) {
        const readiness = harnessPromptReadiness(screen, agent.id);
        if (!readiness.ready) return { status: "busy", reason: readiness.reason, stage: "prompt" };
      }
      if (after?.text !== before.text) break;
    }
    return refused;
  }

  /** One guarded Grok or Copilot delivery: type into an empty composer, or submit the same message already there. */
  private async deliverSplitPrompt(
    target: string, agent: AgentConfig, message: string, accepts: readonly string[], assertAuthority: () => void, onBegin: () => void
  ): Promise<NudgeOutcome> {
    const isCopilot = agent.id === "copilot";
    // Space only moves the keyboard to the box for Grok. The checks below still decide what is typed.
    let screen = await this.capturePane(target);
    assertAuthority();
    if (!isCopilot && grokAwaitsFocus(screen) && (await this.injectionGate(target, agent, assertAuthority)).status === "ok") {
      const focused = await this.runner(["send-keys", "-t", target, "Space"]);
      assertAuthority();
      if (focused.exitCode !== 0) throw new Error(`tmux send-keys failed: ${focused.stderr}`);
      await this.sleep(NUDGE_AFTER_TEXT_MS);
      assertAuthority();
      screen = await this.capturePane(target);
      assertAuthority();
    }
    const submitOnly = isCopilot ? copilotComposerHolds(screen, accepts) : grokComposerHolds(screen, accepts);
    const isEmpty = isCopilot ? copilotComposerEmpty(screen) : grokComposerEmpty(screen);
    const expected = [message];
    if (submitOnly || isEmpty) this.spaceTested.delete(target);
    else if ((isCopilot ? copilotComposer(screen) !== null : grokComposer(screen)?.focused) && harnessPromptReadiness(screen, agent.id).ready) {
      const result = await this.testSuggestion(target, agent, screen,
        { status: "busy", reason: isCopilot ? "copilot-composer-not-ready" : "grok-composer-not-ready", stage: "prompt" }, assertAuthority);
      if (typeof result !== "string") return result;
      screen = result;
      this.spaceTested.delete(target);
      // Only this successful test can account for a retained space before the typed message.
      expected.push(` ${message}`);
    }
    const submit = isCopilot ? resolveNudgeKeys(agent, screen).submit : ["Enter"];
    const copilotVim = isCopilot && readEditorMode(agent.root, "copilot") === "vim";
    const prelude = copilotVim && !submitOnly ? ["Escape", "i"] : [];
    let began = false;
    let typed = false;
    const refused = await this.typeAndSubmit(target, agent, submitOnly ? null : message, prelude, submit, async (args) => {
      const isPrelude = !submitOnly && !typed && !args.includes("-l");
      const refusal = await this.splitSendRefusal(target, agent, submitOnly ? accepts : typed ? expected : null,
        typed ? "mid-send" : "prompt", assertAuthority);
      if (refusal !== null) return refusal;
      if (!began && !isPrelude) { onBegin(); began = true; }
      const result = await this.runner(args);
      if (args.includes("-l")) typed = true;
      assertAuthority();
      if (result.exitCode !== 0) throw new Error(`tmux send-keys failed: ${result.stderr}`);
      return null;
    }, assertAuthority);
    return refused ?? { status: "sent", reason: "sent", stage: "complete", ...(submitOnly ? { detail: "pending-prompt-submitted" } : {}) };
  }

  /** The first review copy starts in an empty closed composer. Only its own complete paste can be submitted. */
  private async reviewComposerReady(
    target: string, pasted: boolean, path: string, id: string | undefined, digest: string | undefined, assertAuthority: () => void,
    tested: boolean
  ): Promise<boolean> {
    for (let attempt = 0; ; attempt++) {
      const screen = await this.capturePane(target);
      assertAuthority();
      const box = ruledComposer(screen, ">");
      if (!pasted) return box !== null && (!tested || box !== null) && idleScreenProblem(screen, "antigravity") === null;
      const ready = harnessPromptReadiness(screen, "antigravity");
      if (!ready.ready || box === null) return false;
      if (id && wholePromptPending(box.rows, path, id, digest)) return true;
      if (attempt >= 3) return false;
      await this.sleep(NUDGE_AFTER_TEXT_MS);
      assertAuthority();
    }
  }

  /** Compare and send in one tmux command queue, even across Antigravity's paste/Enter delay. */
  private async sendKey(target: string, args: readonly string[], review?: ReviewPane): Promise<TmuxResult> {
    if (!review) return this.runner(args);
    const same = allOf(`#{==:#{pane_id},${review.paneId}}`, `#{==:#{window_id},${review.windowId}}`,
      `#{==:#{@coord-launch},${review.token}.#{pane_pid}}`, "#{==:#{pane_dead},0}", "#{==:#{pane_in_mode},0}", "#{==:#{pane_input_off},0}");
    const result = await this.runner(["if-shell", "-F", "-t", target, same,
      // Quoting already protects a final `;` here, so its escape would be typed.
      commandString([args.map((arg) => arg.replace(/\\;$/, ";")), ["display-message", "-p", "-t", target, "coord-sent"]])]);
    if (result.exitCode === 0 && !result.stdout.includes("coord-sent")) throw new Error(REVIEW_PANE_CHANGED);
    return result;
  }

  /** An explicit owner instruction uses the transport without automatic readiness policy. */
  async remind(
    issue: number, agent: AgentConfig, text: string,
    assertAuthority: () => void = () => undefined,
    onBegin: () => void = () => undefined, review?: ReviewPane
  ): Promise<OwnerReminderOutcome> {
    let began = false;
    try {
      const target = this.target(issue, agent.id);
      assertAuthority();
      const pane = await this.inspectPane(target);
      assertAuthority();
      if (!pane.alive) return { status: "failed", reason: "pane-dead", stage: "gate" };
      if (pane.ownerTyping) {
        const cancelled = await this.runner(["send-keys", "-t", target, "-X", "cancel"]);
        assertAuthority();
        if (cancelled.exitCode !== 0) throw new Error(`tmux copy-mode exit failed: ${cancelled.stderr}`);
      }
      // Capture is only a hint for key selection, never permission to send.
      let paneText = "";
      try { paneText = await this.capturePane(target); } catch { /* Use configured keys. */ }
      assertAuthority();
      if (isGrokSeat(agent.id) && grokAwaitsFocus(paneText)) {
        const focused = await this.runner(["send-keys", "-t", target, "Space"]);
        if (focused.exitCode !== 0) throw new Error(`tmux send-keys failed: ${focused.stderr}`);
        await this.sleep(NUDGE_AFTER_TEXT_MS);
        assertAuthority();
        try { paneText = await this.capturePane(target); } catch { /* Type the message. */ }
        assertAuthority();
      }
      // The same message already waiting in Grok's box needs only Enter.
      const submitOnly = isGrokSeat(agent.id) && grokComposerHolds(paneText, [text]);
      const { prelude, submit } = resolveNudgeKeys(agent, paneText);
      const preludeKeys = agent.id === "codex" && !codexVimNormal(paneText) ? [] : prelude;
      await this.typeAndSubmit(target, agent, submitOnly ? null : text, preludeKeys, submit, async (args) => {
        assertAuthority();
        if (!began) { onBegin(); began = true; }
        const result = await this.sendKey(target, args, review);
        // Recheck before any remaining key, not after the final successful
        // submit: a completion racing the return does not undo terminal delivery.
        if (result.exitCode !== 0) throw new Error(`tmux send-keys failed: ${result.stderr}`);
        return null;
      }, assertAuthority);
      return { status: "sent", reason: "sent", stage: "complete" };
    } catch (error) {
      return { status: began ? "uncertain" : "failed", reason: "delivery-error",
        stage: began ? "mid-send" : "gate", detail: error instanceof Error ? error.message : String(error) };
    }
  }

  async nudge(
    issue: number,
    agent: AgentConfig,
    actionPath: string,
    assertAuthority: () => void = () => undefined,
    actionId?: string,
    actionDigest?: string,
    reserveSend: () => void = () => undefined,
    options: { resend?: boolean; hookIdle?: () => boolean; review?: ReviewPane } = {}
  ): Promise<NudgeOutcome> {
    if (agent.delivery !== "nudge" && agent.delivery !== "both") {
      return { status: "disabled", reason: "delivery-disabled", stage: "config" };
    }
    const target = this.target(issue, agent.id);
    const initial = await this.injectionGate(target, agent, assertAuthority);
    if (initial.status !== "ok") {
      return { status: initial.status, reason: initial.reason, stage: "gate", ...(initial.detail === undefined ? {} : { detail: initial.detail }) };
    }
    if (isGrokSeat(agent.id) || agent.id === "copilot") {
      const messages = [false, true].map((resend) => renderNudgeText(actionPath, actionId, actionDigest, resend));
      return this.deliverSplitPrompt(target, agent, messages[options.resend === true ? 1 : 0]!, actionId === undefined ? [] : messages,
        assertAuthority, reserveSend);
    }
    // Hook evidence may excuse changed status text only while the vendor's own
    // process is confirmed in the foreground, even if the config names none.
    let confirmed = vendorForeground(initial, agent);
    const firstReview = options.review && !options.review.correction;
    const hookIdle = (): boolean => !firstReview && confirmed && options.resend !== true && options.hookIdle?.() === true;
    // Describes the latest capture's refusal that hook evidence overrode.
    let overridden: NudgeOutcome | null = null;
    const promptPending = (text: string): boolean => actionId !== undefined && (
      agent.id === "muse" ? wholePromptPending(museComposer(text) ?? undefined, actionPath, actionId, actionDigest)
        : agent.id === "antigravity" ? wholePromptPending(ruledComposer(text, ">")?.rows, actionPath, actionId, actionDigest)
          : agent.id === "codex" && !codexShapeKnown(text)
            ? (() => {
                const input = codexInput(text);
                return input !== null && input.cursorOk && statusDialogRow(input.below) === undefined &&
                  wholePromptPending(input.typed, actionPath, actionId, actionDigest);
              })()
            : pendingPromptInComposer(text, agent.id, actionId));
    // Keystroke safety only. Codex queues a prompt typed mid-turn, so its
    // turn chrome vetoes only keys that include Escape, which cancels a turn.
    // Muse is not among them: Enter steers its running turn.
    const readinessFor = (text: string): PromptReadiness => {
      if (stripAnsi(text).trim() === "") return { ready: false, reason: "pane-capture-unavailable" };
      const readiness = harnessPromptReadiness(text, agent.id);
      const { prelude, submit } = resolveNudgeKeys(agent, text);
      return !readiness.ready && readiness.reason === "codex-turn-chrome" &&
        ![...prelude, ...submit].includes("Escape") ? { ready: true, reason: "vendor-prompt" } : readiness;
    };
    const strictRefusal = (text: string, stage: "prompt" | "antigravity-recapture" | "mid-send"): NudgeOutcome | null => {
      const readiness = readinessFor(text);
      if (!readiness.ready) return { status: "busy", reason: readiness.reason, stage };
      if (stage === "mid-send") return null;
      if (firstReview && idleScreenProblem(text, agent.id) !== null) {
        return { status: "busy", reason: "antigravity-composer-not-ready", stage };
      }
      if (agent.id === "codex") {
        const input = codexInput(text);
        const valid = input !== null && input.cursorOk && statusDialogRow(input.below) === undefined;
        if (!valid) {
          return { status: "busy", reason: "codex-composer-not-ready", stage, detail: codexComposerDetail(undefined) };
        }
        if (!promptPending(text)) {
          if (!input.empty) {
            return { status: "busy", reason: "codex-composer-not-ready", stage, detail: codexComposerDetail(input.rows) };
          }
          if (!codexShapeKnown(text)) {
            return { status: "busy", reason: "codex-composer-not-ready", stage, detail: CODEX_NO_CURSOR_SHAPE };
          }
        }
      }
      if (agent.id === "antigravity" && !promptPending(text)) {
        const rows = ruledComposer(text, ">")?.rows;
        if (rows !== undefined && !(rows.length === 1 && composerLineEmpty(rows[0]!.raw, "antigravity"))) {
          return { status: "busy", reason: "antigravity-composer-not-ready", stage };
        }
      }
      if (agent.id === "claude") {
        const keys = resolveNudgeKeys(agent, text);
        if (claudeTurnChrome(text) && keys.prelude.includes("Escape")) {
          return { status: "busy", reason: "claude-composer-not-ready", stage };
        }
        // A layout that is not recognized is refused too: the prompt must be seen to be empty.
        if (!claudeInput(text).empty && !promptPending(text)) {
          return { status: "busy", reason: "claude-composer-not-ready", stage };
        }
      }
      if (agent.id === "muse" && !museComposerEmpty(text) && !promptPending(text)) {
        return { status: "busy", reason: "muse-composer-not-ready", stage };
      }
      return null;
    };
    let tested: NudgeOutcome | null = null;
    const proofRefusal = (text: string, stage: "prompt" | "antigravity-recapture" | "mid-send"): NudgeOutcome | null => {
      overridden = null;
      const refused = strictRefusal(text, stage);
      if (stage === "mid-send") return refused;
      // Every fresh capture after a successful probe must still show an idle, empty input.
      if (tested) return refused ?? (idleInput(text, agent)?.empty && !promptPending(text) ? null : { ...tested, stage });
      if (refused !== null) {
        if (!hookIdle()) return refused;
        if (!(refused.reason === "antigravity-no-prompt" && bareInputMarker(text, "antigravity")) &&
          !(refused.reason === "claude-no-prompt" && bareInputMarker(text, "claude"))) return refused;
        overridden = refused;
      }
      // On retry a dialog can still own the keys, even if hooks report idle.
      // An edit during the probe can also have acquired the action ID.
      if (this.spaceTested.has(target) && (agent.id === "claude" || agent.id === "codex")) {
        const busy: NudgeOutcome = { status: "busy", reason: `${agent.id}-composer-not-ready`, stage };
        const box = agent.id === "claude" ? ruledComposer(text, "❯") : null;
        const dialog = agent.id === "claude" ? statusDialogRow(box?.below ?? []) : statusDialogRow(codexInput(text)?.below ?? []);
        if (dialog) return busy;
        if (actionId !== undefined && promptPending(text)) {
          const rows = agent.id === "claude" ? box?.rows : codexInput(text)?.typed;
          if (!wholePromptPending(rows, actionPath, actionId, actionDigest)) return busy;
        }
      }
      return null;
    };
    let paneText = await this.capturePane(target);
    assertAuthority();
    const refused = proofRefusal(paneText, "prompt");
    if (refused !== null) {
      if (!refused.reason.endsWith("-composer-not-ready") || promptPending(paneText)) return refused;
      const result = await this.testSuggestion(target, agent, paneText, refused, assertAuthority, options.review);
      if (typeof result !== "string") return result;
      paneText = result;
      // testSuggestion already proved this capture empty. Keep the ordinary
      // readiness and pending-message checks before choosing the key batch.
      const blocked = strictRefusal(paneText, "prompt");
      if (blocked || promptPending(paneText)) return blocked ?? refused;
      tested = refused;
    } else if (this.spaceTested.has(target) && !promptPending(paneText)) {
      this.spaceTested.set(target, null);
    }
    if (agent.id === "antigravity") {
      await this.sleep(NUDGE_BEFORE_ANTIGRAVITY_MS);
      assertAuthority();
      paneText = await this.capturePane(target);
      assertAuthority();
      const refused = proofRefusal(paneText, "antigravity-recapture");
      if (refused !== null) return refused;
    }
    // A prompt still sitting in the composer is submitted, not typed again.
    const submitOnly = promptPending(paneText);
    const text = submitOnly ? null : renderNudgeText(actionPath, actionId, actionDigest, options.resend === true);
    const { prelude, submit } = resolveNudgeKeys(agent, paneText);
    const vimNormal = (text: string): boolean => agent.id === "codex" && codexVimNormal(text);
    const normal = vimNormal(paneText);
    const preludeKeys = submitOnly || (agent.id === "codex" && !normal) ? [] : prelude;
    let began = false;
    let pasted = false;
    const send = async (args: readonly string[]): Promise<NudgeOutcome | null> => {
      if (options.review) {
        const pane = await this.identifyPane(target);
        assertAuthority();
        const stage = began ? "mid-send" : "prompt";
        if (!pane || pane.dead || pane.token !== options.review.token || pane.windowId !== options.review.windowId ||
            pane.paneId !== options.review.paneId) return { status: "busy", reason: "pane-unknown", stage };
        if (firstReview && !await this.reviewComposerReady(target, pasted, actionPath, actionId, actionDigest, assertAuthority, tested !== null)) {
          return { status: "busy", reason: "antigravity-composer-not-ready", stage };
        }
      }
      const gate = await this.injectionGate(target, agent, assertAuthority);
      if (gate.status !== "ok") return { status: gate.status, reason: gate.reason,
        stage: began ? "mid-send" : "gate", ...(gate.detail === undefined ? {} : { detail: gate.detail }) };
      confirmed = vendorForeground(gate, agent);
      if (options.review && !confirmed) return { status: "busy", reason: "foreground-mismatch", stage: began ? "mid-send" : "gate" };
      if (agent.id === "claude" || agent.id === "codex" || agent.id === "muse") {
        const latest = await this.capturePane(target);
        assertAuthority();
        const refused = proofRefusal(latest, began ? "mid-send" : "prompt");
        if (refused !== null) return refused;
        // The batch was chosen from the first capture. A prompt that appeared or was
        // submitted since would be typed twice or answered with a bare Enter, and
        // Codex would type a stale Vim `i`: defer before spending credit and choose
        // again on the next poll.
        if (!began && (promptPending(latest) !== submitOnly || (!submitOnly && vimNormal(latest) !== normal))) {
          return { status: "busy", reason: `${agent.id}-composer-not-ready`, stage: "prompt" };
        }
      }
      // Nothing runs between this reading and the reservation.
      if (!began && overridden !== null && !hookIdle()) return overridden;
      if (!began) {
        reserveSend();
        began = true;
        this.spaceTested.delete(target);
      }
      const result = await this.sendKey(target, args, options.review);
      if (args.includes("-l")) pasted = true;
      assertAuthority();
      if (result.exitCode !== 0) throw new Error(`tmux send-keys failed: ${result.stderr}`);
      return null;
    };
    const refusedDuringSend = await this.typeAndSubmit(target, agent, text, preludeKeys, submit, send, assertAuthority);
    if (refusedDuringSend !== null) return refusedDuringSend;
    // This is transport success only. A matching vendor prompt-submit hook
    // acknowledges acceptance, even if it arrives after this method returns.
    return { status: "sent", reason: "sent", stage: "complete", ...(submitOnly ? { detail: "pending-prompt-submitted" } : overridden !== null ? { detail: "hook-idle" } : {}) };
  }

  /** Share vendor key layout and text/key timing between automatic and owner delivery. */
  private async typeAndSubmit(
    target: string, agent: AgentConfig, text: string | null, preludeKeys: readonly string[], submit: readonly string[],
    send: (args: readonly string[]) => Promise<NudgeOutcome | null>, assertAuthority: () => void
  ): Promise<NudgeOutcome | null> {
    if (agent.id === "antigravity" || isGrokSeat(agent.id) || agent.id === "copilot") {
      // Preserve AGY's working delivery, which has no prompt-submit callback.
      // Grok is split too: its screen is checked again between text and Enter.
      for (const key of preludeKeys) {
        const refused = await send(["send-keys", "-t", target, key]);
        if (refused !== null) return refused;
        await this.sleep(NUDGE_AFTER_PRELUDE_MS);
        assertAuthority();
      }
      if (text !== null) {
        const refused = await send(typeText(target, text));
        if (refused !== null) return refused;
      }
      await this.sleep(NUDGE_AFTER_TEXT_MS);
      assertAuthority();
      for (const [index, key] of submit.entries()) {
        if (index > 0) { await this.sleep(NUDGE_BETWEEN_SUBMIT_MS); assertAuthority(); }
        const refused = await send(["send-keys", "-t", target, key]);
        if (refused !== null) return refused;
      }
    } else {
      // Blocking run-shell commands keep the TUI's text/key gaps inside one
      // tmux operation. Without them, a vim prelude key joins the text burst
      // and INSERT is missed (issue 206), Enter can join the paste as a newline,
      // or Escape+Enter can become Alt+Enter. Never use run-shell -b here.
      const commands = [
        ...preludeKeys.flatMap((key) => [
          ["send-keys", "-t", target, key],
          ["run-shell", `sleep ${NUDGE_AFTER_PRELUDE_MS / 1000}`]
        ]),
        // If a prelude key lands in the composer anyway, keep it apart from the prompt.
        ...(text === null ? [] : [typeText(target, preludeKeys.length > 0 ? ` ${text}` : text)]),
        ...submit.flatMap((key, index) => [
          ["run-shell", `sleep ${(index === 0 ? NUDGE_AFTER_TEXT_MS : NUDGE_BETWEEN_SUBMIT_MS) / 1000}`],
          ["send-keys", "-t", target, key]
        ])
      ];
      const refused = await send(commands.flatMap((command, index) => index === 0 ? command : [";", ...command]));
      if (refused !== null) return refused;
    }
    return null;
  }
}
