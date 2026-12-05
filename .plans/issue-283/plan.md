# Issue 283 Implementation Plan: Codex 0.174.0 Boxed Composer & Deferral Diagnostics

## Exact File List to be changed or deleted

- `src/tmux.ts`
  - Import `redactDiagnostic` from the resource evidence module (see Reuse and Scope) so composer preview text uses the existing redaction and byte-truncation pipeline.
  - Add `CODEX_BORDER_RULE`:
    `const CODEX_BORDER_RULE = /^[┌┍┎┏└┕┖┗├┝┞┟┠┡┢┣╭╰╔╚╠╞╟]?[─━═┄┅┈┉╌╍]+[┐┑┒┓┘┙┚┛┤┥┦┧┨┩┪┫╮╯╗╝╣╡╢]?$/;`
    Matches Unicode box-drawing horizontal border lines (plain `─`, thick `━`, double `═`, dashed `┄┅┈┉╌╍`, with optional box corners or tees) while rejecting ASCII `-`, `=`, and any text-bearing or titled divider line.
  - Generalize `CODEX_FOOTER` to stay tolerant of minor Codex status-bar layout tweaks without matching dialogs or arbitrary prose:
    `const CODEX_FOOTER = /^(?:(?:[^›\n]*?[·•]\s+)?(?:\?\s+for shortcuts\b|Context\s+\d+(?:\.\d+)?%\s+left\b|\d+(?:\.\d+)?%\s+context\s+left\b)|⚠\uFE0F?\s+\d+\s+warnings?(?:\s+[·•]\s+f2\s+to\s+view)?$)/i;`
    Preserves all existing 0.173 and 0.174 footer forms (`? for shortcuts`, `← for agents · ? for shortcuts ...`, `Context 87% left ...`, `100% context left`) and tolerates minor prefix or reordering tweaks (such as model-prefixed context lines, alternate shortcut prefixes, decimal percentages, or a wrapped warning line).
  - Extract `composerVisibleText(rawLine: string, vendor: "codex" | "muse" = "codex"): string` from `composerLineEmpty` so `composerLineEmpty` delegates to `composerVisibleText(rawLine, vendor) === ""` and Codex diagnostics inspect the exact same non-placeholder text without duplicating ANSI SGR parsing.
  - Introduce an internal discriminated-union parser `parseCodexTail(paneText: string)` returning one of:
    - `{ ok: true; composer: PaneLine[]; footer: PaneLine[] }`
    - `{ ok: false; kind: "no-composer"; lastLine: PaneLine | null }`
    - `{ ok: false; kind: "unexpected-footer"; unexpected: PaneLine }`
    Behavior of `parseCodexTail`:
    1. Read trimmed non-empty lines via `paneLines(paneText)` (already strips ANSI and blank padding lines).
    2. Find `composerAt` as the last line whose plain text starts with `›`; if negative, return the `no-composer` variant with the last visible line (or `null`).
    3. Slice `after` from `composerAt` and locate `footerAt` as the first index strictly greater than 0 matching `CODEX_FOOTER` (never treating line 0 itself as a footer).
    4. Slice `rawFooter` from `footerAt` (or empty if absent), strip any consecutive trailing `CODEX_BORDER_RULE` lines from the end of `rawFooter`, and check that every remaining footer line matches `CODEX_FOOTER`. If any line fails (for example, a dialog or unrecognized line below the footer, or a border rule sitting between a draft line and the real footer), fail closed with the `unexpected-footer` variant naming that first unexpected line.
    5. Slice `rawComposer` before `footerAt` (or all of `after` if no footer), then strip consecutive trailing `CODEX_BORDER_RULE` lines while keeping index 0 (`while (composerEnd > 1 && CODEX_BORDER_RULE.test(rawComposer[composerEnd - 1]!.plain)) composerEnd -= 1`). Any non-border text between `›` and the footer (wrapped drafts, ASCII dashes, or dialogs rendered after a border rule) stays in `composer` and fails closed.
    6. Return `{ ok: true, composer, footer }`.
  - Implement `codexTail(paneText)` on top of `parseCodexTail(paneText)` so `codexVimNormal` and `pendingPromptInComposer` automatically read the border-stripped `composer` and `footer` (ensuring `pendingPromptInComposer` detects pending action UUIDs inside a boxed composer without counting trailing `────` rules as text).
  - Export `codexComposerEmpty(paneText: string): boolean`, retaining the strict `tail !== null && tail.composer.length === 1 && composerLineEmpty(tail.composer[0]!.raw)` check on the border-stripped composer.
  - Add `COMPOSER_PREVIEW_MAX_BYTES = 60` and `codexComposerDiagnostic(paneText: string): string` formatting a short, single-line, redacted and truncated preview via `redactDiagnostic` wrapped as a JSON string literal:
    - When `parseCodexTail` returns `no-composer`: `no '›' composer line found` (with `; last line: "<preview>"` when a line exists).
    - When `parseCodexTail` returns `unexpected-footer`: `unexpected line below footer: "<preview>"`.
    - When `parseCodexTail` succeeds and `composerVisibleText` on line 1 is non-empty: `<count> <line or lines> detected; line 1: "<preview>"`.
    - When `parseCodexTail` succeeds with an empty line 1 (such as the dim placeholder) and extra line(s): pick the first non-border line after line 1 (falling back to line 2) and report `<count> <line or lines> detected; line <1-based-index>: "<preview>"`.
  - Update `proofRefusal` in `TmuxController` `nudge` to return `{ reason: PromptBlockedReason; detail?: string } | null`, attaching `detail: codexComposerDiagnostic(text)` when returning `codex-composer-not-ready`, and forward optional `detail` on every refusal return site (initial prompt check, Antigravity recapture, and pre-send recapture) without adding `detail` when undefined.
- `src/runLoop.ts`
  - Update the `codex-composer-not-ready` entry in `DEFERRAL_RATIONALE` to `"the Codex composer is not empty or has unexpected content"`.
  - Update `deferralRationale(code: string, detail?: string): string` so that for `codex-composer-not-ready` it formats:
    `the Codex composer is not empty or has unexpected content (<detail>). Clear the draft in the Codex window, or press 'n' to send an owner reminder anyway.`
    (omitting the parenthetical when `detail` is absent or empty), while leaving all other deferral codes returning their exact existing rationale string untouched.
  - Pass the nudge outcome detail to `deferralRationale` at the `status === "busy"` call to `journalDeferral`. Deduplication in `journalDeferral` remains keyed on the deferral code so repeated ticks do not spam logs or journal entries.
- `docs/readiness-policy.md`
  - Update the `codex-composer-not-ready` row in the `PromptBlockedReason` table to reflect border/footer tolerance, the redacted diagnostic preview in `detail`, and the operator recovery hint.
- `test/tmux.test.ts`
  - Add a fixture using the exact Codex 0.174.0 ANSI boxed capture from issue 283 alongside focused unit tests for `codexComposerEmpty`, `pendingPromptInComposer`, and `TmuxController` `nudge` (boxed empty composer, boxed single-line and multi-line drafts, boxed pending prompt submit-only, boxed Vim Normal prelude, border and footer variants, fail-closed dialogs and ASCII dash lines, unboxed 0.173.0 backward compatibility, and redacted/truncated diagnostic `detail` values).
- `test/runLoop.test.ts`
  - Add a focused test exercising `CoordinatorRunLoop` deferral handling when Codex returns `codex-composer-not-ready`, verifying the `[WAIT]` stdout line and `nudge-deferred` journal entry include the redacted preview and recovery hint while preserving deduplication across repeated ticks.

## Exact file list to be created

- None. All production, documentation, and test changes belong in the five existing files listed above.

## Reuse and Scope

- **Reused production helpers and types:**
  - `redactDiagnostic(value, maxBytes)` from `src/resourceEvidence.ts` (already strips ANSI CSI/OSC and C0/C1 control characters, redacts Bearer tokens, `sk-`/`pk-`/`rk-`/`sess-`/`org-`/`acct-`/`user-` prefixes, email addresses, URL query strings, and 40+ character tokens, collapses whitespace, and enforces a UTF-8 byte cap with `...`). Reusing it avoids duplicating redaction logic; note that `src/resourceEvidence.ts` imports only `zod`, introducing no circular dependency.
  - `stripAnsi`, `paneLines`, `composerLineEmpty` (refactored over `composerVisibleText`), `codexTail`, `codexVimNormal`, `pendingPromptInComposer`, `PromptBlockedReason`, and `NudgeOutcome` (which already carries `detail?: string`) in `src/tmux.ts`.
  - `DEFERRAL_RATIONALE`, `deferralRationale`, and `CoordinatorRunLoop.journalDeferral` (which already accepts `detail?: string`, records `details.detail` and `details.human` in `nudge-deferred`, and deduplicates by `code`) in `src/runLoop.ts`.
- **Reused test helpers and fixtures:**
  - Existing `codexComposer`, `codexFooter`, `codexPane`, `ok`, `commandsIn`, `noopSleep`, and `TmuxController.nudge` helpers in `test/tmux.test.ts`.
  - Existing `fixture()` and `CoordinatorRunLoop` deferral test setup in `test/runLoop.test.ts`.
- **Scope boundaries:**
  - No new files, no new dependencies, and no changes to `src/state.ts` or `src/issueReport.ts`.
  - Muse, Claude, Cursor, Antigravity, and OpenCode readiness checks remain untouched.
  - Non-Codex `DEFERRAL_RATIONALE` strings (such as `foreground-mismatch`) remain unchanged.

## Tests

Every test case below joins an existing test file and fails before this change (either returning `false` / `codex-composer-not-ready` on the 0.174.0 boxed empty capture, counting `────` as composer text, or omitting the preview and recovery hint) and passes after it:

1. In `test/tmux.test.ts`:
   - **Boxed 0.174.0 empty capture & resilience (`codexComposerEmpty`):**
     - Returns `true` on the exact Codex 0.174.0 ANSI boxed capture (gray `────` rules above and below dim `Ask Codex to do anything`, followed by the two ANSI footer lines).
     - Returns `true` on alternative Unicode horizontal border rules (`━`, `═`, `┄`, `╰───╯`), blank padding lines between composer and border, a trailing border rule below the footer, and minor footer tweaks (model-prefixed `Context 87% left`, alternate shortcut prefix before `· ? for shortcuts`, standalone `⚠ 1 warning · f2 to view`).
     - Preserves backward compatibility by returning `true` on older unboxed Codex captures (`codexPane`) and `false` on unboxed drafts.
     - Returns `false` on boxed single-line drafts, wrapped multi-line drafts, ASCII `---` or `===` lines inside the composer, unexpected text between `›` and footer (including a dialog line below `────`), unexpected lines below the footer, and panes with no `›` line.
   - **Boxed pending prompt detection (`pendingPromptInComposer`):**
     - Returns `true` when the current action UUID sits in a single-line or wrapped boxed 0.174.0 composer.
     - Returns `false` when the UUID appears only in already-submitted history above the boxed composer.
     - Returns `false` when checked against the trailing `────` border string, proving border chrome is excluded from composer text.
   - **End-to-end Codex nudge delivery and diagnostic `detail` (`TmuxController` `nudge`):**
     - Sends the prompt and `Enter` on the empty boxed 0.174.0 capture (and sends the `i` prelude only when `Vim: Normal` appears in the boxed footer).
     - Performs submit-only delivery (`detail: "pending-prompt-submitted"`) when this action's prompt is already inside the boxed composer.
     - Returns `codex-composer-not-ready` with a redacted, bounded `detail` preview for: a draft containing an API key prefix (such as sk-live-secret123456) and email (verifying redaction), a long multi-word draft (verifying truncation to the byte cap), an unexpected second line below the dim placeholder (`2 lines detected; line 2: ...`), an unexpected line below the footer (`unexpected line below footer: ...`), and a pane missing `›` (`no '›' composer line found; last line: ...`).
2. In `test/runLoop.test.ts`:
   - **Operator UX `[WAIT]` deferral message and journal entry:**
     - Drives `CoordinatorRunLoop` against a Codex pane returning `codex-composer-not-ready` (unexpected line below empty `›` and a draft containing a secret token) and asserts:
       - stdout `[WAIT]` message and `nudge-deferred` journal `human` contain the redacted preview and the recovery hint (`Clear the draft in the Codex window, or press 'n' to send an owner reminder anyway.`), without leaking the raw secret or falsely claiming `"holds a draft"` alone;
       - journal `detail` stores the redacted preview;
       - repeated ticks remain deduplicated to a single journal entry and console line.

Verification commands (from repository scripts):
- Focused development run: `pnpm vitest run --config vitest.config.ts test/tmux.test.ts test/runLoop.test.ts`
- Mandatory pre-commit check (owned by hook): `pnpm check:fast` (lint, typecheck, fast tests, system tests)
- Full suite (coordinator-owned at approved pin): `pnpm check`

## Alternatives Rejected

- **Filtering border lines anywhere inside `composer` or stopping `composer` at the first `CODEX_BORDER_RULE`:** Rejected because a confirmation dialog or warning rendered below the bottom border and above the footer (such as `Approve? [y/N]`) would be ignored, causing `coord` to fail open and send keys into a modal. Stripping only trailing border rules immediately before the footer preserves fail-closed safety.
- **Treating ASCII `-` or `=` divider lines as TUI borders:** Rejected because an owner can legitimately type markdown separators (`---`, `===`) or CLI flags in a draft; restricting `CODEX_BORDER_RULE` to Unicode box-drawing horizontal characters prevents false empties.
- **Allowing multi-line dim text in `codexComposerEmpty`:** Rejected because dim slash-command popups or secondary hint lines below `›` could be mistaken for a wrapped placeholder and fail open.
- **Appending `detail` to every deferral code in `deferralRationale`:** Rejected because existing tests and operator messages expect exact wording for codes like `foreground-mismatch`; scoping the inline preview and recovery hint to `codex-composer-not-ready` keeps existing behavior stable.
- **Writing a custom redaction and truncation helper in `src/tmux.ts`:** Rejected because `redactDiagnostic` already implements the repository's credential/PII masking and control-character stripping policy; reusing it keeps redaction consistent across logs and journals.

## Risks and Mitigations

- **Future Codex TUI changes beyond horizontal borders (for example, side box frames around `›`, titled dividers, or a brand-new footer format):** Mitigated by keeping parsing fail-closed (never injecting keys into an unknown layout) while surfacing the exact redacted line that failed parsing and the `'n'` recovery hint in the `[WAIT]` log so an operator can immediately distinguish a TUI change from a real draft and unblock delivery.
- **Leaking sensitive draft text or terminal escape sequences into stdout or the journal:** Mitigated by passing every preview fragment through `redactDiagnostic` (which strips CSI/OSC/control chars and masks secrets, emails, query strings, and 40+ character tokens), capping preview length to 60 UTF-8 bytes, and JSON-quoting previews so multi-line or quote-bearing content cannot corrupt single-line logs.
- **A wrapped draft line matching `CODEX_FOOTER`:** Mitigated by searching `footerAt` only at `index > 0`, rejecting any border rule or non-footer line appearing inside the footer slice (so a `────` border between a draft line and the real footer fails closed as `unexpected-footer`), and still checking line 1 via `composerLineEmpty`.
- **Regressing unboxed Codex (0.173.0 and earlier) or Vim Normal key selection:** Mitigated by keeping all existing unboxed fixtures passing and adding explicit boxed `Vim: Normal` and unboxed regression cases in `test/tmux.test.ts`.

## Conclusion

Stripping trailing Unicode box-drawing border rules in `parseCodexTail`, keeping `CODEX_FOOTER` tolerant of minor status-bar tweaks while failing closed on unexpected text, exporting `codexComposerEmpty`, and surfacing redacted/truncated composer diagnostics with an actionable recovery hint in `codex-composer-not-ready` deferral messages resolves the Codex 0.174.0 delivery stall and satisfies all acceptance criteria and operator UX requirements with minimal, focused changes across five existing files.
