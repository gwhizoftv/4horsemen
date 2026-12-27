import { constants, accessSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { platform } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { isGrokSeat, type AgentConfig, type OwnerUiKind } from "./state.js";
import { agentRuntimePaths, assertNoSymlink, containedPath, isPathInside } from "./paths.js";
import { agentHarnessProcess, agentNudgeKeyDefaults, agentOwnerUiDefaults, assertGrokLauncher } from "./setupWorkspace.js";
import { shellQuote } from "./agentHookSync.js";
import { sha256 } from "./hash.js";
import type { ProcessRunner } from "./runLoop.js";
import type {
  GateReason, GrokLaunch, NudgeOutcome, OpenOwnerAgentClientsResult, OwnerReminderOutcome,
  OwnerTerminalCloser, PaneState, PromptBlockedReason, SessionKey, TerminalLogDir, TerminalAdapter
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
    const child = spawn("tmux", [...args], {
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
/** True when the pane looks ready for a short action paste. */
export const harnessLooksReady = (foreground: string, expected?: string): boolean => {
  if (expected === undefined || expected === "") return true;
  // Grok reports its versioned host, which tmux may truncate: `agent-host-2.0.`.
  if (expected === "agent-host") return /^agent-host-2\.[\w.-]*$/.test(foreground);
  if (foreground === expected) return true;
  // Claude Code sometimes reports its version string as the pane command.
  if (expected === "claude" && /^\d+(?:\.\d+)*$/.test(foreground)) return true;
  // Antigravity may show as agy, antigravity, or node (nvm / verify UI).
  if (expected === "agy" && (foreground === "agy" || foreground === "antigravity" || foreground === "node")) {
    return true;
  }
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
 * Codex's live status line, `• Working (12s • esc to interrupt)`, near the
 * bottom of the pane. Anchored like `inFlightStatusLine`, so a quoted or
 * bulleted mention in an agent's own prose does not read as chrome.
 */
const codexTurnChrome = (plain: string): boolean =>
  plain.split("\n").filter((line) => line.trim() !== "").slice(-8)
    .some((line) => /^[\s•⠀-⣿]*Working \(.*esc to interrupt/.test(line));

const CODEX_FOOTER = /^(?:(?:←\s+for agents\s+·\s+)?\?\s+for shortcuts|Context \d+% left|\d+% context left)/;
const CODEX_RULE = /^[─━═┄┅┈┉]+$/;

/**
 * Ignore each vendor's measured placeholder styling: Codex and Claude paint it
 * dim (SGR 2); Antigravity paints its startup hint in color 103 (SGR 38;5;103);
 * Muse uses foreground RGB 103,108,116; Grok paints its suggested reply italic
 * in RGB 88,88,88, and typing replaces it. Other text is an unsent draft, which
 * a nudge must not append to and submit.
 */
const composerLineEmpty = (
  rawLine: string,
  vendor: "codex" | "muse" | "grok" | "claude" | "antigravity" = "codex",
  marker = vendor === "codex" ? "›" : vendor === "antigravity" ? ">" : "❯"
): boolean => {
  const esc = String.fromCharCode(0x1b);
  const markerAt = rawLine.indexOf(marker);
  if (markerAt < 0) return false;
  let dim = false;
  let italic = false;
  let foreground: string | null = null;
  let visible = "";
  for (const part of rawLine.slice(markerAt + marker.length).split(new RegExp(`(${esc}\\[[0-9;]*m)`))) {
    const sgr = new RegExp(`^${esc}\\[([0-9;]*)m$`).exec(part);
    if (sgr === null) {
      const placeholder = vendor === "codex" || vendor === "claude" ? dim
        : vendor === "antigravity" ? foreground === "5;103"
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
      else if (code === "39" || /^(?:3[0-7]|9[0-7])$/.test(code ?? "")) foreground = null;
    }
  }
  return visible.trim() === "";
};

type PaneLine = { raw: string; plain: string };

const paneLines = (paneText: string): PaneLine[] => paneText.split("\n")
  .map((raw) => ({ raw, plain: stripAnsi(raw).trim() }))
  .filter((line) => line.plain !== "");

const stripBoxBorder = (text: string): string =>
  text.trim().replace(/^[│┃]\s*/, "").replace(/\s*[│┃]$/, "").trim();

const lineIndent = (raw: string): number => {
  const plain = stripAnsi(raw);
  const first = plain.search(/\S/);
  return first < 0 ? 0 : first;
};

/** Selection menu row (with optional box borders dropped): cursor followed by text. */
const MENU_CURSOR_ROW = /^[>❯›▶➤→]\s*\S/;

const hasMenuCursorBelow = (rows: readonly PaneLine[]): boolean =>
  rows.some((row) => MENU_CURSOR_ROW.test(stripBoxBorder(row.plain)));

/** Dialog, confirmation, or interactive choice row below a drifted prompt. */
const hasInteractiveRowBelow = (rows: readonly PaneLine[]): boolean =>
  rows.some((row) => {
    const clean = stripBoxBorder(row.plain);
    if (MENU_CURSOR_ROW.test(clean)) return true;
    if (/\?$/.test(clean)) return true;
    if (/^\d+[.)]\s+\S/.test(clean) || /^\[[a-z0-9]\]\s+\S/i.test(clean) || /[[(]\s*y\s*\/\s*n\s*[\])]/i.test(clean)) {
      return true;
    }
    return /^(?:would you like|do you want|allow\b|approve\b|confirm\b|run this command|permission\b|apply (?:these )?changes|press enter\b|unexpected dialog)/i.test(clean) ||
      /\b(?:press\s+enter|enter\s+to\s+(?:confirm|select|continue|submit|approve)|esc\s+to\s+(?:cancel|deny|reject|close|quit)|y\/n)\b/i.test(clean);
  });

const hasEscToInterruptAbove = (rows: readonly PaneLine[]): boolean =>
  rows.slice(-8).some((row) => /esc to interrupt/i.test(row.plain));

/**
 * Shared ruled composer parser for Antigravity (`>`) and Claude (`❯`): takes
 * the last row starting with `marker` directly between two `CODEX_RULE` rows,
 * with wrapped rows indented by two spaces relative to the marker.
 */
const ruledComposer = (
  paneText: string,
  marker: ">" | "❯"
): { above: PaneLine[]; rows: PaneLine[]; below: PaneLine[] } | null => {
  const lines = paneLines(paneText);
  const start = lines.map((line) => line.plain.startsWith(marker)).lastIndexOf(true);
  if (start < 1 || !CODEX_RULE.test(lines[start - 1]!.plain)) return null;
  const end = lines.findIndex((line, index) => index > start && CODEX_RULE.test(line.plain));
  if (end < 0) return null;
  const rawStart = stripAnsi(lines[start]!.raw);
  const indent = rawStart.slice(0, rawStart.indexOf(marker));
  const rows = lines.slice(start, end);
  // Antigravity requires two-space indent on wrapped rows so prose between rules cannot match.
  if (marker === ">" && rows.slice(1).some((row) => !stripAnsi(row.raw).startsWith(`${indent}  `))) {
    return null;
  }
  return { above: lines.slice(0, start - 1), rows, below: lines.slice(end + 1) };
};

/**
 * Live Antigravity turn chrome: any of the last 16 non-blank rows above the
 * composer (or of the pane when unboxed) after the last code fence starting
 * with a non-blank braille spinner glyph + space, or an anchored `Thinking`
 * status line. Quoted and bulleted prose does not match.
 */
const antigravityTurnChrome = (paneText: string): boolean => {
  const box = ruledComposer(paneText, ">");
  let scope: PaneLine[];
  if (box !== null) {
    scope = box.above;
  } else {
    const lines = paneLines(paneText);
    const composerAt = lines.map((line) => COMPOSER_LINE.test(line.plain)).lastIndexOf(true);
    scope = composerAt < 0 ? lines : lines.slice(0, composerAt);
  }
  const fenceAt = scope.map((line) => /^(?:```|~~~)/.test(line.plain)).lastIndexOf(true);
  const afterFence = fenceAt < 0 ? scope : scope.slice(fenceAt + 1);
  return afterFence.slice(-16).some((line) => {
    if (/^[-*>`·•]/.test(line.plain)) return false;
    return /^[\u2801-\u28ff] /.test(line.plain) || inFlightStatusLine(line.plain, "Thinking");
  });
};

/**
 * Antigravity steady-state prompt: a recognized ruled `>` box (with no menu
 * cursor below it), or the legacy unboxed layout (vendor name visible, last
 * `>` row empty/hint-only, next row not indented, no menu cursor below).
 */
const antigravityPrompt = (paneText: string): boolean => {
  const box = ruledComposer(paneText, ">");
  if (box !== null) return !hasMenuCursorBelow(box.below);
  if (!/Antigravity|Gemini|accept-edits/i.test(stripAnsi(paneText))) return false;
  const lines = paneLines(paneText);
  const composerAt = lines.map((line) => line.plain.startsWith(">")).lastIndexOf(true);
  if (composerAt < 0) return false;
  if (!composerLineEmpty(lines[composerAt]!.raw, "antigravity", ">")) return false;
  const markerIndent = lineIndent(lines[composerAt]!.raw);
  const next = lines[composerAt + 1];
  if (next !== undefined && lineIndent(next.raw) > markerIndent) return false;
  return !hasMenuCursorBelow(lines.slice(composerAt + 1));
};

/**
 * Full-prompt match inside parsed composer rows (generalized from Muse for
 * Antigravity): ignores wrap whitespace, requires the complete normal or resend
 * message (path, ID, and digest when supplied).
 */
const composerHoldsPrompt = (
  rows: readonly PaneLine[] | null | undefined,
  marker: string,
  actionPath: string,
  actionId: string,
  actionDigest?: string
): boolean => {
  if (!rows || rows.length === 0) return false;
  const first = rows[0]!.plain;
  if (!first.startsWith(marker)) return false;
  const typed = [first.slice(marker.length), ...rows.slice(1).map((line) => line.plain)].join("").replace(/\s+/g, "");
  return [false, true].some((resend) =>
    renderNudgeText(actionPath, actionId, actionDigest, resend).replace(/\s+/g, "") === typed);
};

/** Rows containing only whitespace or braille animation dots separate unboxed Codex input from its footer. */
const BRAILLE_SEPARATOR = /^[\s\u2800-\u28ff]*$/;

const codexHasDimPlaceholder = (rawLine: string): boolean => {
  if (!composerLineEmpty(rawLine, "codex", "›")) return false;
  const plain = stripAnsi(rawLine);
  const at = plain.indexOf("›");
  return at >= 0 && plain.slice(at + 1).trim() !== "";
};

/**
 * Identify Codex's real input boundary before footer/pending checks:
 * 1. A matching closed rule pair (top rule + same-column/width bottom rule).
 * 2. An unboxed dim placeholder followed by end-of-pane or a blank/braille row.
 * 3. Otherwise (for pending-ID bounding only), stop at the first blank/braille
 *    row so a reworded footer holding the action ID cannot trigger Enter alone.
 */
const codexInput = (paneText: string): {
  above: PaneLine[];
  composer: PaneLine[];
  pendingRows: PaneLine[];
  below: PaneLine[];
  bounded: boolean;
  markerIndent: number;
} | null => {
  const rawLines = paneText.split("\n").map((raw) => {
    const rawPlain = stripAnsi(raw);
    return { raw, rawPlain, plain: rawPlain.trim() };
  });
  const markerAt = rawLines.map((line) => line.plain.startsWith("›")).lastIndexOf(true);
  if (markerAt < 0) return null;
  const above = rawLines.slice(0, markerAt).filter((line) => line.plain !== "").map(({ raw, plain }) => ({ raw, plain }));
  const afterRaw = rawLines.slice(markerAt);
  const markerRaw = afterRaw[0]!.rawPlain;
  const markerIndent = lineIndent(afterRaw[0]!.raw);
  const top = above.at(-1);
  if (top !== undefined && CODEX_RULE.test(top.plain)) {
    const edge = markerRaw.slice(0, markerRaw.indexOf("›")) + top.plain;
    if (stripAnsi(top.raw).trimEnd() === edge) {
      const bottomRuleAt = afterRaw.findIndex((line, index) => index > 0 && line.rawPlain.trimEnd() === edge);
      if (bottomRuleAt > 0) {
        const composer = afterRaw.slice(0, bottomRuleAt).filter((line) => line.plain !== "").map(({ raw, plain }) => ({ raw, plain }));
        const below = afterRaw.slice(bottomRuleAt + 1).filter((line) => line.plain !== "").map(({ raw, plain }) => ({ raw, plain }));
        return { above: above.slice(0, -1), composer, pendingRows: composer, below, bounded: true, markerIndent };
      }
    }
  }
  const sepAt = afterRaw.findIndex((line, index) => index > 0 && BRAILLE_SEPARATOR.test(line.rawPlain));
  if (codexHasDimPlaceholder(afterRaw[0]!.raw) && (afterRaw.length === 1 || sepAt === 1)) {
    const composer = [{ raw: afterRaw[0]!.raw, plain: afterRaw[0]!.plain }];
    const below = afterRaw.slice(sepAt < 0 ? 1 : sepAt + 1)
      .filter((line) => line.plain !== "" && !BRAILLE_SEPARATOR.test(line.rawPlain))
      .map(({ raw, plain }) => ({ raw, plain }));
    return { above, composer, pendingRows: composer, below, bounded: true, markerIndent };
  }
  const allNonBlank = afterRaw.filter((line) => line.plain !== "").map(({ raw, plain }) => ({ raw, plain }));
  const pendingRows = (sepAt > 0 ? afterRaw.slice(0, sepAt) : afterRaw)
    .filter((line) => line.plain !== "")
    .map(({ raw, plain }) => ({ raw, plain }));
  return { above, composer: allNonBlank, pendingRows, below: [], bounded: false, markerIndent };
};

/**
 * Codex's composer (which may wrap) and the known footer lines below it;
 * anything else after the composer — a dialog, a new transcript item — fails
 * closed.
 */
const codexTail = (paneText: string): { composer: PaneLine[]; footer: PaneLine[] } | null => {
  const lines = paneLines(paneText);
  const composerAt = lines.map((line) => line.plain.startsWith("›")).lastIndexOf(true);
  if (composerAt < 0) return null;
  const after = lines.slice(composerAt);
  const footerAt = after.findIndex((line) => CODEX_FOOTER.test(line.plain));
  const composer = footerAt < 0 ? after : after.slice(0, footerAt);
  const footer = footerAt < 0 ? [] : after.slice(footerAt);
  // In the 0.174.0 box, both rules start in the marker's column. Matching
  // only the rules can discard an indented divider typed under an unboxed prompt.
  const top = lines[composerAt - 1];
  if (footerAt > 1 && top && CODEX_RULE.test(top.plain)) {
    const marker = stripAnsi(after[0]!.raw);
    const edge = marker.slice(0, marker.indexOf("›")) + top.plain;
    if (stripAnsi(top.raw).trimEnd() === edge && stripAnsi(composer.at(-1)!.raw).trimEnd() === edge) {
      composer.pop();
    }
  }
  return composer[0]?.plain.startsWith("›") === true && footer.every((line) => CODEX_FOOTER.test(line.plain))
    ? { composer, footer }
    : null;
};

/**
 * Relaxed Codex parser for hook-idle sessions with drifted footer wording:
 * requires a definitive input boundary from `codexInput`, at most two indented
 * non-interactive rows below it, and no `esc to interrupt` in the 8 rows above.
 */
const codexDriftTail = (paneText: string): { composer: PaneLine[]; footer: PaneLine[] } | null => {
  const parsed = codexInput(paneText);
  if (parsed === null || !parsed.bounded) return null;
  if (parsed.below.length > 2) return null;
  if (parsed.below.some((row) => lineIndent(row.raw) <= parsed.markerIndent)) return null;
  if (hasInteractiveRowBelow(parsed.below) || hasEscToInterruptAbove(parsed.above)) return null;
  return { composer: parsed.composer, footer: parsed.below };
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

/** Codex's footer names its vim mode; the `i` prelude is only needed to leave NORMAL. */
const codexVimNormal = (paneText: string, resolved?: { footer: PaneLine[] } | null): boolean =>
  (resolved ?? codexTail(paneText))?.footer.some((line) => /Vim: Normal/.test(line.plain)) === true;

const MUSE_RULE = /^─+$/;
/** The status footer names the model first: `muse-wonder-1.0 · high · <path> · Launch overrides`. */
const MUSE_FOOTER = /^muse-[\w.-]+ · /;

/**
 * Muse's live composer: the last `❯` line and any wrapped input above a pure
 * `─` rule, followed by exactly its one-line status footer. Submitted
 * prompts stay above it as `❯ …` history. Any other tail (splash, menu,
 * dialog, a missing or replaced footer) is unknown and fails closed as `null`.
 */
const museComposer = (paneText: string): PaneLine[] | null => {
  const lines = paneLines(paneText);
  const composerAt = lines.map((line) => line.plain.startsWith("❯")).lastIndexOf(true);
  if (composerAt < 0) return null;
  const ruleAt = lines.findIndex((line, index) => index > composerAt && MUSE_RULE.test(line.plain));
  return ruleAt < 0 || lines.length !== ruleAt + 2 || !MUSE_FOOTER.test(lines[ruleAt + 1]!.plain)
    ? null : lines.slice(composerAt, ruleAt);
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
  const composerAt = lines.map((line) => line.plain.startsWith("❯")).lastIndexOf(true);
  return (composerAt < 0 ? lines : lines.slice(0, composerAt))
    .filter((line) => !line.plain.startsWith("─")).slice(-4)
    .some((line) => /\((?:\d+[hm] )*\d+s(?: ·|$)/.test(line.plain));
};

/**
 * Muse submit-only recovery requires the whole current prompt in the live
 * composer, not just its action ID: an owner draft quoting the ID, or the
 * prompt for an older digest of the same action, must not be submitted.
 */
const musePromptPending = (paneText: string, actionPath: string, actionId: string, actionDigest?: string): boolean =>
  composerHoldsPrompt(museComposer(paneText), "❯", actionPath, actionId, actionDigest);

const GROK_FOOTER = /\[unified\]$|\bCtrl\+x:shortcuts\b/;

/**
 * Grok's live composer: a closed box whose first row starts with `❯`, followed
 * by exactly its one-line footer. Sign-in, trust and permission screens replace
 * the box, and Enter would answer them, so any other tail fails closed.
 */
const grokComposer = (paneText: string): { above: PaneLine[]; rows: PaneLine[] } | null => {
  const lines = paneLines(paneText);
  const start = lines.map((line) => /^│ ❯/.test(line.plain)).lastIndexOf(true);
  if (start < 1 || !/^╭─.*╮$/.test(lines[start - 1]!.plain)) return null;
  const end = lines.findIndex((line, index) => index > start && !/^│.*│$/.test(line.plain));
  if (!/│$/.test(lines[start]!.plain) || end < 0 || !/^╰─.*╯$/.test(lines[end]!.plain)) return null;
  return lines.length === end + 2 && GROK_FOOTER.test(lines[end + 1]!.plain)
    ? { above: lines.slice(0, start - 1), rows: lines.slice(start, end) } : null;
};

/** The box stays visible during a turn; its status row above ends in `[stop]`. */
const grokTurnChrome = (paneText: string): boolean =>
  (grokComposer(paneText)?.above ?? paneLines(paneText)).slice(-8).some((line) => /\[stop\]$/.test(line.plain));

/** Empty, or holding only the measured one-line suggestion. */
const grokComposerEmpty = (paneText: string): boolean => {
  const rows = grokComposer(paneText)?.rows;
  return rows?.length === 1 && composerLineEmpty(rows[0]!.raw.slice(0, rows[0]!.raw.lastIndexOf("│")), "grok");
};

/**
 * The composer holds exactly one of these messages. Grok wraps between words
 * and inside paths, and a wrap may hide one space. Spaces elsewhere count, so
 * a draft naming a different path is never submitted. A blank row is an edit,
 * except the one Grok 2.0.25 adds for its cursor when the text exactly fills
 * the last line, which leaves one space before the border.
 */
const grokComposerHolds = (paneText: string, messages: readonly string[]): boolean => {
  const rows = grokComposer(paneText)?.rows;
  if (rows === undefined || grokComposerEmpty(paneText)) return false;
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

/** Active unquoted terminal lines, not prose discussing a past limit. Fail closed. */
const claudeUsageWait = (plain: string): boolean => {
  const tail = plain.split("\n").slice(-12).join("\n");
  // Keep the line anchor to reject quoted prose, but admit TUI spinners/boxes.
  const prefix = String.raw`${SPINNER_PREFIX}(?:[│┃⏸⏳!⎿●]${SPINNER_PREFIX})*`;
  return new RegExp(String.raw`^${prefix}(?:Usage limit (?:reached|reset)|(?:You've|You’ve|You have) hit your(?: .+)? limit|continuing (?:automatically|shortly)|Your usage limit has reset|Automatic continue (?:cancelled|canceled|stopped)|Wait here, then continue automatically)`, "im").test(tail);
};

/** A composer input line: `❯` (Claude, Muse), `›` (Codex), `>` (Antigravity), `│ ❯` (Grok's box). */
const COMPOSER_LINE = /^(?:[❯›>]|│ ❯)/;

/**
 * True when this action's prompt is still sitting unsent in the composer, so a
 * resend submits it instead of typing it a second time. Codex's composer is
 * parsed; other vendors use the lines from the last composer line down, so
 * already-submitted history above it never counts. Wrapping can split the
 * UUID, so whitespace is ignored.
 */
export const pendingPromptInComposer = (paneText: string, agentId: string, actionId: string): boolean => {
  const lines = paneLines(paneText);
  const composerAt = lines.map((line) => COMPOSER_LINE.test(line.plain)).lastIndexOf(true);
  let composer: PaneLine[];
  if (agentId === "codex") {
    const parsed = codexInput(paneText);
    const strict = codexTail(paneText)?.composer;
    // Use bounded real input rows first so an action ID only in a changed footer never triggers Enter alone.
    composer = parsed !== null ? (parsed.bounded ? parsed.composer : strict ?? parsed.pendingRows) : [];
    // When strict codexTail swallowed a changed footer (no CODEX_FOOTER match), fall back to pendingRows.
    if (parsed !== null && !parsed.bounded && strict !== undefined &&
        strict.length === parsed.composer.length && parsed.pendingRows.length < strict.length) {
      composer = parsed.pendingRows;
    }
  } else if (agentId === "claude") {
    composer = ruledComposer(paneText, "❯")?.rows ?? (composerAt < 0 ? [] : lines.slice(composerAt));
  } else if (agentId === "antigravity") {
    composer = ruledComposer(paneText, ">")?.rows ?? (composerAt < 0 ? [] : lines.slice(composerAt));
  } else {
    composer = composerAt < 0 ? [] : lines.slice(composerAt);
  }
  return composer.map((line) => line.plain).join("").replace(/\s+/g, "").includes(actionId);
};

/**
 * Watchdog activity: a digest of the pane above its last composer line. The
 * owner's draft and the vendor footer/status line below the composer are
 * ignored; spinners and elapsed-time chrome above it still change the digest.
 */
export const paneActivityDigest = (paneText: string): string => {
  const lines = stripAnsi(paneText).split("\n");
  const composerAt = lines.map((line) => COMPOSER_LINE.test(line.trim())).lastIndexOf(true);
  return sha256((composerAt < 0 ? lines : lines.slice(0, composerAt)).join("\n"));
};

/** Watchdog-only evidence; delivery readiness and explicit reminders keep their
 * own authority. Ignore drafts, footers, and fenced/quoted discussion of chrome. */
export const paneHasBusyIndicator = (paneText: string, agentId: string): boolean => {
  const lines = stripAnsi(paneText).split("\n");
  if (isGrokSeat(agentId)) return grokTurnChrome(paneText);
  const composerAt = lines.map((line) => COMPOSER_LINE.test(line.trim())).lastIndexOf(true);
  let fenced = false;
  const live = (composerAt < 0 ? lines : lines.slice(0, composerAt)).filter((line) => {
    if (/^\s*(?:```|~~~)/.test(line)) { fenced = !fenced; return false; }
    return !fenced && !/^\s*[-*>`]/.test(line);
  }).filter((line) => line.trim() !== "").slice(-8).join("\n");
  switch (agentId) {
    case "codex": return codexTurnChrome(live);
    case "muse": return museTurnChrome(live);
    case "antigravity": return antigravityTurnChrome(paneText) || inFlightStatusLine(live, "Generating|Running|Working|Thinking");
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
  if (/trust this folder/i.test(plain) ||
    /^[ \t]*(?:│[ \t]*)?(?:⚠\uFE0F?[ \t]*)?(?:workspace trust required|do you trust the contents of this directory\?|trust this workspace\??)[ \t]*│?[ \t]*$/im.test(plain)) {
    return { ready: false, reason: "trust-dialog" };
  }
  if (isGrokSeat(agentId)) return { ready: false, reason: "grok-no-prompt" };
  switch (agentId) {
    case "claude":
      if (claudeUsageWait(plain)) return { ready: false, reason: "claude-usage-wait" };
      if (/❯|auto mode|-- INSERT --|-- NORMAL --|-- VISUAL/i.test(plain)) return ready();
      return { ready: false, reason: "claude-no-prompt" };
    case "antigravity":
      // Escape cancels an in-flight turn; do not nudge while working.
      if (/esc to cancel/i.test(plain) || inFlightStatusLine(plain, "Generating|Running|Working") ||
          antigravityTurnChrome(paneText)) {
        return { ready: false, reason: "antigravity-turn-chrome" };
      }
      // Account-verify overlay still shows `>` / Accept-edits; keys are discarded.
      if (/Verifying your account|account eligibility|Please try again shortly/i.test(plain)) {
        return { ready: false, reason: "antigravity-verify-overlay" };
      }
      if (antigravityPrompt(paneText)) return ready();
      return { ready: false, reason: "antigravity-no-prompt" };
    case "codex":
      // Codex accepts keys once the process is up; block only on its live turn status.
      if (codexTurnChrome(plain)) return { ready: false, reason: "codex-turn-chrome" };
      return ready();
    case "muse":
      if (museTurnChrome(paneText)) return { ready: false, reason: "muse-turn-chrome" };
      if (museComposer(paneText) === null) return { ready: false, reason: "muse-no-prompt" };
      return ready();
    default:
      return ready();
  }
};

/**
 * Vim-mode TUIs swallow the first nudge character in NORMAL. Enter insert with
 * `a` when INSERT is not visible. Codex keeps its configured `i` prelude.
 * Antigravity, Muse and OpenCode use no vim prelude. Claude needs an explicit Vim setting or a visible mode.
 */
export const vimInsertPrelude = (paneText: string, agentId: string): readonly string[] => {
  if (agentId === "antigravity" || agentId === "codex" || agentId === "muse" || agentId === "opencode") return [];
  const plain = stripAnsi(paneText);
  if (/--\s*INSERT\s*--/i.test(plain) || /Vim:\s*Insert/i.test(plain)) return [];
  if (/--\s*VISUAL(?:\s+LINE)?\s*--/i.test(plain) || (agentId === "claude" && /Vim:\s*Visual\b/i.test(plain))) return ["Escape", "a"];
  return ["a"];
};

const readClaudeEditorMode = (agentRoot: string): unknown => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(agentRoot, ".claude/settings.local.json"), "utf8"));
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as { editorMode?: unknown }).editorMode : undefined;
  } catch {
    return undefined;
  }
};

const claudeNudgePrelude = (root: string, paneText: string): readonly string[] => {
  const mode = readClaudeEditorMode(root);
  if (mode === "normal") return [];
  const visible = /--\s*(?:NORMAL|INSERT|VISUAL(?:\s+LINE)?)\s*--|Vim:\s*(?:Normal|Insert|Visual)\b/i.test(stripAnsi(paneText));
  return mode === "vim" || visible ? vimInsertPrelude(paneText, "claude") : [];
};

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
    : agent.id === "claude" ? claudeNudgePrelude(agent.root, paneText)
      : vimInsertPrelude(paneText, agent.id);
  let rawSubmit = agent.nudgeSubmit ?? defaults.nudgeSubmit;
  if (agent.id === "codex") {
    const legacy = (rawSubmit.length === 2 && rawSubmit[0] === "C-j" && rawSubmit[1] === "C-m") ||
      (rawSubmit.length === 1 && rawSubmit[0] === "C-m");
    return { prelude, submit: legacy ? ["Enter"] : rawSubmit };
  }
  // Escape interrupts a running Muse turn; never send it, even from stale config.
  if (agent.id === "muse") {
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

export type GateOutcome = {
  status: "ok" | "busy" | "gone";
  reason: GateReason;
  detail?: string;
  foreground?: string;
};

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
  const title = /^(?:⚠️?\s*)?(?:would you like to (?:run|make|allow|proceed|continue|grant|send)\b|do you want to (?:proceed|run|allow|make|apply|create|overwrite)\b|run this command\?|allow (?:edit|delete)\?|(?:allow|approve|confirm) (?:this|command|tool|execution)|permission (?:required|request)|(?:bash|edit|write) command|apply (?:these )?changes)[^\n]*$/gim;
  const question = selected && [...tail.slice(0, selected.index).matchAll(title)].at(-1);
  const controls = question && tail.slice(question.index + question[0].length);
  const permission = !!controls &&
    /^(?:[❯›▶➤→>]\s*)?(?:\d+[.)]\s*)?(?:no\b|deny|reject|cancel|don't allow)|esc to (?:cancel|deny|reject)/im.test(controls) &&
    !/^[❯›>](?![ \t]*(?:\d+[.)][ \t]*)?(?:yes|allow|approve|proceed|no\b|deny|reject|accept)\b).*$/im.test(controls);
  const trust = readiness.reason === "trust-dialog" && !/^[❯›>]([ \t]*$|[ \t]+[^\d])/m.test(tail) && /^(?:⚠️?\s*)?(?:workspace trust required|do you trust (?:the contents of this directory|this folder)|trust this (?:workspace|folder))\??$/im.test(tail);
  const quota = tail.split("\n").reverse().find(line =>
    /^(?:[⎿●⚠■]\s*)?(?:usage limit |you(?:'ve|’ve| have) hit your |your usage limit |continuing (?:automatically|shortly)|out of credits|you(?:'re| are) out of credits)/i.test(line));
  return { permission: permission || trust, busy: paneHasBusyIndicator(text, id),
    exhausted: !!quota && /(?:limit reached|hit your .*limit|out of credits)/i.test(quota),
    waiting: readiness.reason === "claude-usage-wait" };
};

/** Resolve macOS Terminal.app profile name for an owner attach window. */
export const resolveTerminalProfile = (agent: AgentConfig): string =>
  agent.terminalProfile ?? agentOwnerUiDefaults(agent.id).terminalProfile;

/** @deprecated Prefer resolveNudgeKeys(agent). */
export const nudgePreludeKeys = (agentId: string): readonly string[] => agentNudgeKeyDefaults(agentId).nudgePrelude;

const COORD_COPY_TO_CLIPBOARD_ENV = "COORD_COPY_TO_CLIPBOARD";
const COORD_COPY_WINDOW_OPTION = "@coord-copy-to-clipboard";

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
  const condition = `#{&&:#{window_active},${agent},#{==:${pending},},${eligible}}`;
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

/** Settings every linked session needs, on first launch and on repair. */
const linkedSessionOptions = (link: string, primary: string, agentId: string, kind: OwnerUiKind, ui = kind): string[][] => [
  ...sessionScrollOptions(link), ...clientWheelOptions(link, agentId), ...manualSelection(link, ui),
  ...(kind === "terminal" ? sessionClipboardSyncOptions(link, primary) : noClipboard(link))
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

/** Timestamp the first byte of each line, flushing even prompts without a newline. */
const pipeToLog = (log: string): string => {
  const stamp = String.raw`$|=1; my $start=1; while (sysread(STDIN, my $chunk, 65536)>0) { for my $part (split(/(?<=\n)/, $chunk)) { if ($start) { my $t=time; print strftime("%Y-%m-%dT%H:%M:%S", gmtime(int($t))), sprintf(".%03dZ ", int(($t-int($t))*1000)); } print $part; $start=substr($part,-1) eq "\n"; } }`;
  // pipe-pane expands both tmux formats and strftime, including in quoted paths.
  return `if command -v perl >/dev/null 2>&1; then exec perl -MPOSIX=strftime -MTime::HiRes=time -e ${shellQuote(stamp)}; else exec cat; fi >> ${shellQuote(log)}`
    .replaceAll("#", "##").replaceAll("%", "%%");
};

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
    private readonly browserBatch?: BrowserBatch
  ) {}

  async primaryIdentity(key: SessionKey): Promise<PrimaryIdentity> {
    const session = this.sessionName(key);
    // Without -u a C-locale tmux client replaces even the field separators with underscores.
    const [id, created, server, name, socket] = (await this.runBounded(["-u", "display-message", "-p", "-t",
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

  /** List the primary issue session and any linked per-agent client sessions. */
  async listIssueSessions(key: SessionKey, agentIds?: readonly string[]): Promise<string[]> {
    const session = this.sessionName(key);
    const listed = await this.runner(["list-sessions", "-F", "#{session_name}"]);
    if (listed.exitCode !== 0) return [];
    const exactManualNames =
      key === "manual" && agentIds !== undefined
        ? new Set([session, ...agentIds.flatMap((agentId) => agentLinks(session, agentId))])
        : null;
    return listed.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter((name) => exactManualNames?.has(name) ?? (name === session || name.startsWith(`${session}-`)));
  }

  async killIssueSessions(key: SessionKey, agentIds?: readonly string[]): Promise<string[]> {
    const names = await this.listIssueSessions(key, agentIds);
    for (const name of names) {
      await this.recordPaneExits(["-s", "-t", name]);
      await this.runner(["kill-session", "-t", name]);
    }
    return names;
  }

  /**
   * Close owner Terminal.app tabs whose custom titles match this issue's unique
   * group ids. Failures are returned so detach/wipe can continue after tmux teardown.
   */
  closeOwnerAgentClients(
    key: SessionKey,
    agentIds: readonly string[]
  ): { status: "closed" | "unsupported" | "failed"; titles: readonly string[]; error?: string } {
    const titles = ownerTerminalTitlesToClose(key, agentIds, this.terminalTitleGroup());
    if (this.ownerTerminalCloser === null) return { status: "unsupported", titles };
    try {
      this.ownerTerminalCloser(titles);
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
    const created = await this.runner(["new-session", "-d", "-s", session, "-n", "control"]);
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
    // and only translate the stock wheel pair, never editing root itself.
    const lines = keys.stdout.trimEnd().split("\n");
    const binding = /^(bind-key\s+(?:-r\s+)?-T )root /;
    const stockUp = 'if-shell -F "#{||:#{alternate_on},#{pane_in_mode},#{mouse_any_flag}}" { send-keys -M } { copy-mode -e }';
    const target = `=${session}:=antigravity`;
    const selectTable = (table: string) => this.configureSessionOptions(session, [
      ["set-option", "-w", "-t", target, COORD_WHEEL_TABLE, table]
    ]);
    const wheelUp = /^bind-key\s+-T root WheelUpPane\s+/;
    if (!lines.every((line) => binding.test(line)) ||
        lines.find((line) => wheelUp.test(line))?.replace(wheelUp, "") !== stockUp ||
        lines.some((line) => /^bind-key\s+(?:-r\s+)?-T root WheelDownPane\s/.test(line))) return selectTable("root");

    // Identical configurations share one table. Removed owner bindings
    // must not linger on the next repair or affect another active session.
    const table = `coord-wheel-${sha256(keys.stdout).slice(0, 16)}`;
    const translate = `#{&&:#{==:#{${COORD_WHEEL_TABLE}},${table}},#{alternate_on},#{!:#{||:#{pane_in_mode},#{mouse_any_flag}}}}`;
    const source = [
      ...lines.filter((line) => !wheelUp.test(line)).map((line) => line.replace(binding, `$1${table} `)),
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
            `${logNote}; inspect it, then restart the agent through coord.`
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
    grok?: GrokLaunch
  ): Promise<void> {
    const session = this.sessionName(key);
    const exists = await this.runner(["has-session", "-t", `=${session}`]);
    assertAuthority();
    if (exists.exitCode !== 0) {
      const survivor = await this.survivingLink(session, agents);
      assertAuthority();
      const created = await this.runner(["new-session", "-d", "-s", session, ...(survivor === null ? ["-n", "control"] : ["-t", `=${survivor}`])]);
      assertAuthority();
      if (created.exitCode !== 0) throw new Error(`tmux session creation failed: ${created.stderr}`);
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
    // A failed Grok check must not leave other agents restarted. A live pane needs none.
    const grokAgent = grok?.prepare && agents.find((agent) => isGrokSeat(agent.id));
    if (grokAgent && !(await this.inspectPane(`${session}:${safeName(grokAgent.id)}`)).alive) {
      assertAuthority();
      resolveAgentLauncher(grokAgent);
      await grok.prepare!(grokAgent);
    }
    assertAuthority();
    for (const agent of agents) {
      const target = `${session}:${safeName(agent.id)}`;
      const present = await this.runner(["list-windows", "-t", session, "-F", "#{window_name}"]);
      assertAuthority();
      if (present.exitCode !== 0) throw new Error(`cannot inspect tmux session ${session}: ${present.stderr}`);
      const windowNames = present.stdout
        .split("\n")
        .map((name) => name.trim())
        .filter((name) => name !== "");
      if (windowNames.includes(safeName(agent.id))) {
        const pane = await this.inspectPane(target);
        assertAuthority();
        if (pane.alive) {
          for (const command of windowScrollOptions(session, agent.id)) {
            const configured = await this.runner(command);
            assertAuthority();
            if (configured.exitCode !== 0) throw new Error(`cannot configure scrolling in ${target}: ${configured.stderr}`);
          }
          continue;
        }
        const launcher = resolveAgentLauncher(agent);
        await this.recordPaneExits(["-t", target]);
        assertAuthority();
        // tmux refuses to pipe a dead pane, so hold it on the placeholder first.
        const held = await this.runner(["respawn-pane", "-k", "-t", target, "-c", resolve(agent.root), LAUNCH_PLACEHOLDER]);
        const respawned = held.exitCode === 0 ? await this.launchAgent(target, agent, launcher, terminalLogDir?.(agent.id), grok) : held;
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
      const created = window.exitCode === 0 ? await this.launchAgent(target, agent, launcher, terminalLogDir?.(agent.id), grok) : window;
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
    const log = logDir === undefined ? null : newTerminalLog(logDir);
    const session = target.slice(0, target.indexOf(":"));
    // Only this pane receives the saved locations; the launcher unsets them again.
    const runtime = grok && isGrokSeat(agent.id) ? agentRuntimePaths(grok.paths, agent.id) : null;
    const context = runtime === null ? [] : ["env", `COORD_GROK_RUNTIME=${grok!.paths.coordRoot}`,
      `COORD_GROK_COMPLETE=${runtime.completeDir}`, `COORD_GROK_RESPONSES=${runtime.responsesDir}`];
    const command = agent.id === "opencode" || isGrokSeat(agent.id)
      ? [...context, launcher, ...(agent.model === undefined ? [] : ["--model", agent.model])].map(shellQuote).join(" ")
      : launcher;
    return this.runner([
      "set-option", "-w", "-t", target, "remain-on-exit", "on",
      ...windowScrollOptions(session, agent.id).flatMap((args) => [";", ...args]),
      ...(log === null ? [] : [
        ";", "set-option", "-w", "-t", target, "@coord-log", log,
        ";", "pipe-pane", "-t", target, pipeToLog(log)
      ]),
      ";", "respawn-pane", "-k", "-t", target, "-c", resolve(agent.root), command
    ]);
  }

  async inspectPane(target: string): Promise<PaneState> {
    const inspected = await this.runner([
      "display-message",
      "-p",
      "-t",
      target,
      "#{pane_dead}\t#{pane_current_command}\t#{pane_in_mode}\t#{pane_input_off}"
    ]);
    if (inspected.exitCode !== 0) {
      return { alive: false, foreground: "", ownerTyping: false, inputOff: false };
    }
    const [dead = "1", foreground = "", inMode = "0", inputOff = "0"] = inspected.stdout.trim().split("\t");
    return {
      alive: dead !== "1",
      foreground,
      ownerTyping: inMode === "1",
      inputOff: inputOff === "1"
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
    if (!pane.alive) return { status: "gone", reason: "pane-dead" };
    if (pane.ownerTyping) return { status: "busy", reason: "owner-typing" };
    if (pane.inputOff) return { status: "busy", reason: "input-off" };
    // An upgraded config can still name the old Cursor process.
    if (!harnessLooksReady(pane.foreground, isGrokSeat(agent.id) ? agentHarnessProcess(agent.id) : agent.harnessProcess)) {
      return { status: "busy", reason: "foreground-mismatch", detail: pane.foreground };
    }
    return { status: "ok", reason: "ok", foreground: pane.foreground };
  }

  async capturePane(target: string): Promise<string> {
    const captured = await this.runner(["capture-pane", "-ep", "-t", target, "-S", "-40"]);
    if (captured.exitCode !== 0) return "";
    return captured.stdout;
  }

  /**
   * The gate, readiness and composer content before each Grok key. `expected`
   * is null before typing, when the composer must be empty, and lists the
   * messages Enter may submit afterwards. Painting can lag the text, so an
   * unfinished composer is read again briefly; any other screen refuses at once.
   */
  private async grokRefusal(
    target: string, agent: AgentConfig, expected: readonly string[] | null, stage: "prompt" | "mid-send", assertAuthority: () => void
  ): Promise<NudgeOutcome | null> {
    for (let attempt = 0; ; attempt += 1) {
      const gate = await this.injectionGate(target, agent, assertAuthority);
      if (gate.status !== "ok") return { status: gate.status, reason: gate.reason,
        stage: stage === "prompt" ? "gate" : stage, ...(gate.detail === undefined ? {} : { detail: gate.detail }) };
      const text = await this.capturePane(target);
      assertAuthority();
      if (stripAnsi(text).trim() === "") return { status: "busy", reason: "pane-capture-unavailable", stage };
      const readiness = harnessPromptReadiness(text, agent.id);
      if (!readiness.ready) return { status: "busy", reason: readiness.reason, stage };
      if (expected === null ? grokComposerEmpty(text) : grokComposerHolds(text, expected)) return null;
      if (stage === "prompt" || attempt === 5) return { status: "busy", reason: "grok-composer-not-ready", stage };
      await this.sleep(NUDGE_AFTER_TEXT_MS);
      assertAuthority();
    }
  }

  /** One guarded Grok delivery: type into an empty composer, or submit the same message already there. */
  private async deliverGrok(
    target: string, agent: AgentConfig, message: string, accepts: readonly string[], assertAuthority: () => void, onBegin: () => void
  ): Promise<NudgeOutcome> {
    const submitOnly = grokComposerHolds(await this.capturePane(target), accepts);
    assertAuthority();
    let began = false;
    const refused = await this.typeAndSubmit(target, agent, submitOnly ? null : message, [], ["Enter"], async (args) => {
      const refusal = await this.grokRefusal(target, agent, submitOnly ? accepts : began ? [message] : null,
        began ? "mid-send" : "prompt", assertAuthority);
      if (refusal !== null) return refusal;
      if (!began) { onBegin(); began = true; }
      const result = await this.runner(args);
      assertAuthority();
      if (result.exitCode !== 0) throw new Error(`tmux send-keys failed: ${result.stderr}`);
      return null;
    }, assertAuthority);
    return refused ?? { status: "sent", reason: "sent", stage: "complete", ...(submitOnly ? { detail: "pending-prompt-submitted" } : {}) };
  }

  /**
   * An explicit owner instruction uses the transport without automatic readiness
   * policy, except for Grok, where Enter can approve a permission prompt.
   */
  async remind(
    issue: number, agent: AgentConfig, text: string,
    assertAuthority: () => void = () => undefined,
    onBegin: () => void = () => undefined
  ): Promise<OwnerReminderOutcome> {
    let began = false;
    try {
      const target = this.target(issue, agent.id);
      assertAuthority();
      if (isGrokSeat(agent.id)) {
        const outcome = await this.deliverGrok(target, agent, text, [text], assertAuthority, () => { onBegin(); began = true; });
        if (outcome.status === "sent") return { status: "sent", reason: "sent", stage: "complete" };
        return { status: began ? "uncertain" : "failed", reason: outcome.reason, stage: began ? "mid-send" : "gate",
          ...(outcome.detail === undefined ? {} : { detail: outcome.detail }) };
      }
      const pane = await this.inspectPane(target);
      assertAuthority();
      if (!pane.alive) return { status: "failed", reason: "pane-dead", stage: "gate" };
      if (pane.ownerTyping) {
        const cancelled = await this.runner(["send-keys", "-t", target, "-X", "cancel"]);
        assertAuthority();
        if (cancelled.exitCode !== 0) throw new Error(`tmux copy-mode exit failed: ${cancelled.stderr}`);
      }
      // Capture is only a hint for vim key selection, never permission to send.
      let paneText = "";
      try { paneText = await this.capturePane(target); } catch { /* Use configured keys. */ }
      assertAuthority();
      const { prelude, submit } = resolveNudgeKeys(agent, paneText);
      const preludeKeys = agent.id === "codex" && !codexVimNormal(paneText) ? [] : prelude;
      await this.typeAndSubmit(target, agent, text, preludeKeys, submit, async (args) => {
        assertAuthority();
        if (!began) { onBegin(); began = true; }
        const result = await this.runner(args);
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
    options: { resend?: boolean; hookIdle?: () => boolean } = {}
  ): Promise<NudgeOutcome> {
    if (agent.delivery !== "nudge" && agent.delivery !== "both") {
      return { status: "disabled", reason: "delivery-disabled", stage: "config" };
    }
    const target = this.target(issue, agent.id);
    const initial = await this.injectionGate(target, agent, assertAuthority);
    if (initial.status !== "ok") {
      return { status: initial.status, reason: initial.reason, stage: "gate", ...(initial.detail === undefined ? {} : { detail: initial.detail }) };
    }
    if (isGrokSeat(agent.id)) {
      const messages = [false, true].map((resend) => renderNudgeText(actionPath, actionId, actionDigest, resend));
      return this.deliverGrok(target, agent, messages[options.resend === true ? 1 : 0]!, actionId === undefined ? [] : messages,
        assertAuthority, reserveSend);
    }
    let lastForeground = initial.foreground ?? "";
    const relaxExpectedProcess = agent.harnessProcess || agentHarnessProcess(agent.id);
    const hookIdleAllowed = (): boolean =>
      options.hookIdle !== undefined &&
      relaxExpectedProcess !== undefined &&
      relaxExpectedProcess !== "" &&
      harnessLooksReady(lastForeground, relaxExpectedProcess) &&
      options.hookIdle();

    const relaxedMarkerReady = (text: string, vendor: "antigravity" | "claude"): boolean => {
      if (stripAnsi(text).trim() === "") return false;
      const lines = paneLines(text);
      const composerAt = lines.map((line) => /^[❯›>]/.test(line.plain)).lastIndexOf(true);
      if (composerAt < 0) return false;
      const row = lines[composerAt]!;
      const marker = row.plain[0]!;
      if (!composerLineEmpty(row.raw, vendor, marker)) return false;
      const markerIndent = lineIndent(row.raw);
      const next = lines[composerAt + 1];
      if (next !== undefined && lineIndent(next.raw) > markerIndent) return false;
      const below = lines.slice(composerAt + 1);
      const above = lines.slice(0, composerAt);
      return !hasInteractiveRowBelow(below) && !hasEscToInterruptAbove(above);
    };

    const promptPending = (text: string): boolean => {
      if (actionId === undefined) return false;
      if (agent.id === "muse") return musePromptPending(text, actionPath, actionId, actionDigest);
      if (agent.id === "antigravity") {
        const box = ruledComposer(text, ">");
        return box !== null && composerHoldsPrompt(box.rows, ">", actionPath, actionId, actionDigest);
      }
      return pendingPromptInComposer(text, agent.id, actionId);
    };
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
    let usedHookIdle = false;
    let strictFallbackRefusal: NudgeOutcome | null = null;
    let resolvedCodexTail: { composer: PaneLine[]; footer: PaneLine[] } | null = null;
    const proofRefusal = (text: string, stage: "prompt" | "antigravity-recapture" | "mid-send"): NudgeOutcome | null => {
      const readiness = readinessFor(text);
      if (!readiness.ready) {
        const strict: NudgeOutcome = { status: "busy", reason: readiness.reason, stage };
        if (
          stage !== "mid-send" &&
          (readiness.reason === "antigravity-no-prompt" || readiness.reason === "claude-no-prompt") &&
          (agent.id === "antigravity" || agent.id === "claude") &&
          hookIdleAllowed() &&
          relaxedMarkerReady(text, agent.id)
        ) {
          usedHookIdle = true;
          strictFallbackRefusal = strict;
          return null;
        }
        return strict;
      }
      if (stage === "mid-send") return null;
      if (agent.id === "codex") {
        const strict = codexTail(text);
        resolvedCodexTail = strict;
        if (!codexComposerEmpty(strict?.composer) && !promptPending(text)) {
          const strictRefusal: NudgeOutcome = {
            status: "busy", reason: "codex-composer-not-ready", stage, detail: codexComposerDetail(strict?.composer)
          };
          const drift = codexDriftTail(text);
          if (drift !== null && hookIdleAllowed()) {
            resolvedCodexTail = drift;
            if (codexComposerEmpty(drift.composer) || promptPending(text)) {
              usedHookIdle = true;
              strictFallbackRefusal = strictRefusal;
              return null;
            }
          }
          return strictRefusal;
        }
      }
      if (agent.id === "antigravity") {
        const box = ruledComposer(text, ">");
        if (box !== null) {
          const empty = box.rows.length === 1 && composerLineEmpty(box.rows[0]!.raw, "antigravity", ">");
          if (!empty && !promptPending(text)) {
            return { status: "busy", reason: "antigravity-composer-not-ready", stage };
          }
        }
      }
      if (agent.id === "claude") {
        const box = ruledComposer(text, "❯");
        if (box !== null) {
          const empty = box.rows.length === 1 && composerLineEmpty(box.rows[0]!.raw, "claude", "❯");
          if (!empty && !promptPending(text)) {
            return { status: "busy", reason: "claude-composer-not-ready", stage };
          }
        }
      }
      if (agent.id === "muse" && !museComposerEmpty(text) && !promptPending(text)) {
        return { status: "busy", reason: "muse-composer-not-ready", stage };
      }
      return null;
    };
    let paneText = await this.capturePane(target);
    assertAuthority();
    const refused = proofRefusal(paneText, "prompt");
    if (refused !== null) return refused;
    if (agent.id === "antigravity") {
      await this.sleep(NUDGE_BEFORE_ANTIGRAVITY_MS);
      assertAuthority();
      usedHookIdle = false;
      strictFallbackRefusal = null;
      paneText = await this.capturePane(target);
      assertAuthority();
      const refused = proofRefusal(paneText, "antigravity-recapture");
      if (refused !== null) return refused;
    }
    // A prompt still sitting in the composer is submitted, not typed again.
    const submitOnly = promptPending(paneText);
    const text = submitOnly ? null : renderNudgeText(actionPath, actionId, actionDigest, options.resend === true);
    const { prelude, submit } = resolveNudgeKeys(agent, paneText);
    const preludeKeys = submitOnly || (agent.id === "codex" && !codexVimNormal(paneText, resolvedCodexTail)) ? [] : prelude;
    let began = false;
    const send = async (args: readonly string[]): Promise<NudgeOutcome | null> => {
      const gate = await this.injectionGate(target, agent, assertAuthority);
      if (gate.status !== "ok") return { status: gate.status, reason: gate.reason,
        stage: began ? "mid-send" : "gate", ...(gate.detail === undefined ? {} : { detail: gate.detail }) };
      lastForeground = gate.foreground ?? "";
      if (agent.id === "claude" || agent.id === "codex" || agent.id === "muse") {
        const latest = await this.capturePane(target);
        assertAuthority();
        if (!began) { usedHookIdle = false; strictFallbackRefusal = null; }
        const refused = proofRefusal(latest, began ? "mid-send" : "prompt");
        if (refused !== null) return refused;
        // The batch was chosen from the first capture. A prompt that appeared or was
        // submitted since would be typed twice or answered with a bare Enter: defer
        // before spending credit and choose again on the next poll.
        if (agent.id === "muse" && !began && promptPending(latest) !== submitOnly) {
          return { status: "busy", reason: "muse-composer-not-ready", stage: "prompt" };
        }
        if (agent.id === "claude" && !began && ruledComposer(latest, "❯") !== null && promptPending(latest) !== submitOnly) {
          return { status: "busy", reason: "claude-composer-not-ready", stage: "prompt" };
        }
      }
      if (!began) {
        if (usedHookIdle && !hookIdleAllowed()) {
          return strictFallbackRefusal ?? { status: "busy", reason: "antigravity-no-prompt", stage: "prompt" };
        }
        reserveSend();
        began = true;
      }
      const result = await this.runner(args);
      assertAuthority();
      if (result.exitCode !== 0) throw new Error(`tmux send-keys failed: ${result.stderr}`);
      return null;
    };
    const refusedDuringSend = await this.typeAndSubmit(target, agent, text, preludeKeys, submit, send, assertAuthority);
    if (refusedDuringSend !== null) return refusedDuringSend;
    // This is transport success only. A matching vendor prompt-submit hook
    // acknowledges acceptance, even if it arrives after this method returns.
    const detail = submitOnly ? "pending-prompt-submitted" : usedHookIdle ? "hook-idle" : undefined;
    return { status: "sent", reason: "sent", stage: "complete", ...(detail === undefined ? {} : { detail }) };
  }

  /** Share vendor key layout and text/key timing between automatic and owner delivery. */
  private async typeAndSubmit(
    target: string, agent: AgentConfig, text: string | null, preludeKeys: readonly string[], submit: readonly string[],
    send: (args: readonly string[]) => Promise<NudgeOutcome | null>, assertAuthority: () => void
  ): Promise<NudgeOutcome | null> {
    if (agent.id === "antigravity" || isGrokSeat(agent.id)) {
      // Preserve AGY's working delivery, which has no prompt-submit callback.
      // Grok is split too: its screen is checked again between text and Enter.
      for (const key of preludeKeys) {
        const refused = await send(["send-keys", "-t", target, key]);
        if (refused !== null) return refused;
      }
      if (text !== null) {
        const refused = await send(["send-keys", "-l", "-t", target, text]);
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
        ...(text === null ? [] : [["send-keys", "-l", "-t", target, preludeKeys.length > 0 ? ` ${text}` : text]]),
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
