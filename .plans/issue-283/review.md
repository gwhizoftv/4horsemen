# Plan Review — Issue 283

Reviewed bound plans:
- **Codex** (`9b5f445b2edb911425eae5280ab8654705a7d84c`)
- **Claude** (`00d4b49274df3e7f598dc5545232b8599bd6911a`)
- **Antigravity** (`6621b86686ad200745b7d27e311d4a7908b4c247`)

## Findings

### Codex plan (`9b5f445b2edb911425eae5280ab8654705a7d84c`)

1. **Plan claim/section:** *Reuse and Scope* item 1 and *Risks and Mitigations* — requires a standalone horizontal rule `^[─━═┄┅┈┉]+$` immediately above `›` in order to exclude a single horizontal rule immediately before a recognized footer, and leaves `CODEX_FOOTER` unchanged.
   - **Rule that must hold:** Codex composer parsing must ignore decorative Unicode box-drawing border rules (including bottom-only separators, cornered box edges, or multiple trailing borders) between composer input and footer and tolerate minor status-bar layout tweaks while still failing closed on unexpected text or dialogs.
   - **Concrete failure:** If Codex renders a labeled top rule (like `── Voice input ──`), omits the top rule, switches to rounded/square box borders (`╰───╯` / `└───┘`), clips the footer off a short capture (`footerAt < 0`), wraps `⚠ 1 warning · f2 to view` onto its own footer line on a narrow pane, or moves the model name ahead of `Context 87% left`, `codexTail()` either leaves the bottom border in `composer` or returns `null`, stalling delivery again with `codex-composer-not-ready`.
   - **Smallest correction:** Strip consecutive trailing Unicode horizontal border rules (including optional box corners/tees) from the composer regardless of the line above `›`, and widen `CODEX_FOOTER` for minor prefix/warning-line layout shifts while keeping `footer.every(...)` fail-closed on arbitrary text.

2. **Plan claim/section:** *Reuse and Scope* item 3 — replaces all ordinary or mixed text in `NudgeOutcome.detail` with a fixed redaction string (previewing only pure horizontal-rule glyphs) via a new local formatter rather than reusing `redactDiagnostic`.
   - **Rule that must hold:** The operator UX diagnostic must provide a short redacted/truncated preview of unexpected composer content so the operator can tell a real typed draft apart from a vendor TUI layout change, and should reuse existing redaction infrastructure (`redactDiagnostic` in `src/resourceEvidence.ts`) instead of adding a parallel sanitizer.
   - **Concrete failure:** If a future Codex update changes placeholder styling from SGR dim to an RGB color (`› Ask Codex to do anything` no longer dim) or adds a non-rule UI hint/banner line between `›` and the footer, the formatter hides all text behind a fixed redaction token, leaving the operator unable to distinguish a real draft from a vendor UI change.
   - **Smallest correction:** Reuse `redactDiagnostic(text, 60)` (which strips ANSI/control characters and masks credentials, emails, URL query strings, and 40+ character tokens while keeping short diagnostic words readable) to format the preview line.

3. **Plan claim/section:** *Exact File List to be changed or deleted* and *Tests* — omits `docs/readiness-policy.md`, backticks `TmuxController.nudge` outside *Reuse and Scope*, does not export or directly unit-test `codexComposerEmpty()`, and does not test that `pendingPromptInComposer()` excludes the trailing `────` rule text.
   - **Rule that must hold:** Changing `DEFERRAL_RATIONALE["codex-composer-not-ready"]` and Codex composer border handling must keep `docs/readiness-policy.md` (lines 81–82 and 158) consistent, avoid non-file dotted tokens in `extractApprovedPaths` scope, and verify the acceptance criteria directly (including `codexComposerEmpty()` and excluding `────` from `pendingPromptInComposer()`).
   - **Concrete failure:** `docs/readiness-policy.md` continues documenting the obsolete `"holds a draft that is not this action's message"` wording; `extractApprovedPaths` records bogus path `TmuxController.nudge`; and no test fails if `codexTail()` leaves `────` concatenated into `pendingPromptInComposer()`'s text.
   - **Smallest correction:** Add `docs/readiness-policy.md` to the file list, remove backticks around `TmuxController.nudge` outside *Reuse and Scope*, export and directly unit-test `codexComposerEmpty()`, and assert `pendingPromptInComposer(..., "codex", "────")` is `false`.

- **Scope, reuse, new files, and tests assessment (Codex):** Stays within issue 283 and creates no new files; reuses `paneLines`, `composerLineEmpty`, `journalDeferral`, and existing test harnesses in `test/tmux.test.ts` and `test/runLoop.test.ts`, but misses reusing `redactDiagnostic` in `src/resourceEvidence.ts` and misses `docs/readiness-policy.md`. Proposed tests are focused, though missing direct `codexComposerEmpty()` and border-exclusion assertions.

---

### Claude plan (`00d4b49274df3e7f598dc5545232b8599bd6911a`)

1. **Plan claim/section:** *Exact File List to be changed or deleted* item 1 and *Alternatives Rejected* — filters every `CODEX_RULE` (`^[─━═┄┅┈┉]+$`) line out of `after` before splitting composer from footer (`lines.slice(composerAt).filter((line) => !CODEX_RULE.test(line.plain))`).
   - **Rule that must hold:** Composer border stripping must remove only decorative border chrome adjacent to the composer/footer boundary and must fail closed when a real draft contains lines matching footer text separated from the real footer by the composer's bottom border.
   - **Concrete failure:** If an owner's composer contains an empty first line followed by a pasted status line (e.g., `Context 87% left`) above the composer's bottom `────` rule and the real footer (`Context 87% left · weekly 91% left`), stripping `────` before the footer split merges the pasted line into the footer slice, making `composer` equal `[›]` so `codexComposerEmpty()` fails open (`true`) and injects/submits the action over the owner's draft. Additionally, `^[─━═┄┅┈┉]+$` fails closed on standard cornered box borders (`╰───╯` / `└───┘`), and dropping all rule lines erases standalone rule lines pasted inside a draft.
   - **Smallest correction:** Split `after` at `footerAt` (searching `index > 0`) first, reject any `CODEX_BORDER_RULE` line appearing *between* footer lines as unexpected, and strip only consecutive trailing border-rule lines (including optional box corners/tees) from the end of `rawComposer` and `rawFooter`.

2. **Plan claim/section:** *Reuse and Scope* lines 102–104, *Alternatives Rejected* lines 184–191, and *Tests* lines 164–167 — explicitly omits the redacted/truncated preview of unexpected composer lines requested in the owner's UX comment and adds zero tests for the deferral message in `test/runLoop.test.ts`.
   - **Rule that must hold:** Issue 283's owner UX comment specifically asks for both a short redacted/truncated preview of what `coord` parsed as unexpected composer content and an actionable recovery hint in the `[WAIT]` deferral message, verified by focused tests. Existing infrastructure (`redactDiagnostic` in `src/resourceEvidence.ts`, `NudgeOutcome.detail`, and `journalDeferral(..., detail)`) already supports this with minimal change.
   - **Concrete failure:** On any future Codex layout shift (e.g., changed placeholder styling, new hint line, or unrecognized footer line), the operator sees only static wording (`"an unsent draft, or terminal UI coord does not recognize"`) with no line count and no preview of what line caused the stall, leaving the operator guessing. Moreover, no test in `test/runLoop.test.ts` guards the updated `[WAIT]` message or journal entry against regressions.
   - **Smallest correction:** Return `{ reason, detail }` from the local `proofRefusal` closure in `TmuxController.nudge`, format a bounded redacted preview with `redactDiagnostic`, include it in `deferralRationale("codex-composer-not-ready", detail)`, and add a focused deferral-logging test in `test/runLoop.test.ts`.

3. **Plan claim/section:** *Exact File List to be changed or deleted* item 1 (lines 40–41) and *Tests* (lines 145–157) — leaves `CODEX_FOOTER` unchanged, keeps `codexComposerEmpty` unexported, and adds pending-prompt tests that admittedly already pass at baseline.
   - **Rule that must hold:** Issue 283 calls for keeping `CODEX_FOOTER` tolerant of minor status-bar tweaks, verifying `codexComposerEmpty()` on boxed/unboxed captures, and ensuring `pendingPromptInComposer()` does not count the trailing `────` rule as composer text.
   - **Concrete failure:** Minor footer shifts (such as a wrapped `⚠ 1 warning · f2 to view` line on a narrow pane or a model prefix before `Context 87% left`) still stall delivery; and because all proposed Case 3 assertions pass at baseline, they would not fail if `────` were left in `tail.composer`.
   - **Smallest correction:** Generalize `CODEX_FOOTER` for minor status-bar tweaks while staying fail-closed on arbitrary text, export and unit-test `codexComposerEmpty()`, and assert `pendingPromptInComposer(..., "codex", "────")` returns `false`.

4. **Plan claim/section:** *Exact File List* / *Tests* / *Alternatives Rejected* — backticked non-file tokens (`PaneLine.plain`, `runLoop.test.ts`, `journal.jsonl`) appear outside *Reuse and Scope*.
   - **Rule that must hold:** Single-token backticked strings with dots outside *Reuse and Scope* are extracted by `extractApprovedPaths` (`src/evidence.ts`) into the plan's approved file map and must name only actual repository files intended for change.
   - **Concrete failure:** `extractApprovedPaths` pollutes `approvedPaths` and `scopeHash` with nonexistent root paths (`PaneLine.plain`, `runLoop.test.ts`, `journal.jsonl`).
   - **Smallest correction:** Avoid backticking dotted non-path tokens outside *Reuse and Scope*.

- **Scope, reuse, new files, and tests assessment (Claude):** Stays within issue 283, justifies zero new files, and correctly includes `docs/readiness-policy.md` (including lines 81–82), but omits half of the owner's UX requirement (the redacted preview), misses reusing `redactDiagnostic`, and skips `test/runLoop.test.ts` coverage.

---

### Antigravity plan (`6621b86686ad200745b7d27e311d4a7908b4c247`)

1. **Plan claim/section:** *Exact File List to be changed or deleted* — `src/tmux.ts` `CODEX_FOOTER` regex allows `⚠\uFE0F?\s+\d+\s+warnings?(?:\s+[·•]\s+f2\s+to\s+view)?$` with the `· f2 to view` suffix optional, and `docs/readiness-policy.md` specifies updating only the line 158 table row (not the lines 81–82 keystroke-safety bullet).
   - **Rule that must hold:** `CODEX_FOOTER` should remain as tight as practical against matching generic warning lines (requiring the Codex-specific `f2 to view` suffix on standalone warning lines), and `docs/readiness-policy.md` lines 81–82 should remain aligned with line 158.
   - **Concrete failure:** A non-footer warning line reading simply `⚠ 2 warnings` below the composer could be misclassified as a valid `CODEX_FOOTER` line instead of failing closed; and `docs/readiness-policy.md` lines 81–82 would still omit mentioning ignored Codex composer border rules.
   - **Smallest correction:** Require the `· f2 to view` suffix on standalone warning footer lines (`⚠\uFE0F?\s+\d+\s+warnings?\s+[·•]\s+f2\s+to\s+view$`), and also update the Codex bullet at `docs/readiness-policy.md` lines 81–82 (already an approved file in the plan).

- **Scope, reuse, new files, and tests assessment (Antigravity):** Stays tightly within issue 283 and the owner's UX comment, creates zero new files, keeps `extractApprovedPaths` clean to the exact five product/doc/test files, reuses `redactDiagnostic` (`src/resourceEvidence.ts`), `paneLines`, `composerLineEmpty` (via `composerVisibleText`), `NudgeOutcome.detail`, `journalDeferral`, and existing test helpers, and proposes focused tests across `test/tmux.test.ts` and `test/runLoop.test.ts` covering all five acceptance criteria plus the redacted preview and recovery hint.

## Conclusion

- **Antigravity's plan (`6621b86686ad200745b7d27e311d4a7908b4c247`)** is the strongest and most complete candidate: it fixes the Codex 0.174.0 boxed composer stall safely (stripping only trailing Unicode horizontal border rules while keeping dialogs and fake-footer drafts fail-closed), keeps `CODEX_FOOTER` resilient to minor status-bar tweaks, exports and directly tests `codexComposerEmpty()` plus `pendingPromptInComposer()` border exclusion, implements both halves of the owner's UX note by reusing `redactDiagnostic`, updates `docs/readiness-policy.md`, and keeps `extractApprovedPaths` free of spurious tokens. Only two minor implementation refinements are needed (requiring `f2 to view` on standalone warning footer lines and also updating `docs/readiness-policy.md` lines 81–82).
- **Codex's plan (`9b5f445b2edb911425eae5280ab8654705a7d84c`)** is well-structured and covers `test/runLoop.test.ts`, but its top-and-bottom rule pairing is brittle against minor TUI variants, its fixed-string redaction hides vendor UI text changes from operators instead of reusing `redactDiagnostic`, `CODEX_FOOTER` remains rigid, and `docs/readiness-policy.md` and direct `codexComposerEmpty()` tests are omitted.
- **Claude's plan (`00d4b49274df3e7f598dc5545232b8599bd6911a`)** is minimal and catches `docs/readiness-policy.md` lines 81–82, but filtering all `CODEX_RULE` lines before splitting composer and footer can fail open on pasted footer text inside a draft, it deliberately omits the owner-requested diagnostic preview and `test/runLoop.test.ts` coverage, leaves `CODEX_FOOTER` rigid, and introduces bogus dotted tokens into `extractApprovedPaths`.
