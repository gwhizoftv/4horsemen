## Comparison

Compared bound implementation pins (inspected directly from the bound worktrees; no additional product test suites were run during comparison):
- **claude:** `0455fe9ba97463b2093438a248322e9d3fb930e2`
- **antigravity:** `c49ad1eb6b9d523988688aabfe25fc5ee0834ef1`
- **codex:** `32d781bc32ec44426d6abef92d8f955ddca03ce7`

### Scope, Reuse, and Test Coverage Summary

All three implementations stay strictly within the five approved product/documentation/test files (`src/tmux.ts`, `src/runLoop.ts`, `docs/readiness-policy.md`, `test/tmux.test.ts`, `test/runLoop.test.ts`), add zero new files or dependencies, preserve `CODEX_FOOTER` unchanged, remove only a single paired bottom frame row immediately before the footer, reuse `paneLines`, `composerLineEmpty`, `NudgeOutcome.detail`, and `journalDeferral`, and avoid persisting owner draft prose.

- **codex (`32d781bc32ec44426d6abef92d8f955ddca03ce7`)** is the cleanest and most fail-closed implementation: it compares unindented column alignment (`stripAnsi(raw).trimEnd()`) between the top and bottom frame edges, parses `codexTail(text)` once per `proofRefusal` call, avoids duplicating rationale wording in `src/runLoop.ts`, and adds focused tests covering the exact 5-line capture at `composerAt === 1`, wrapped pending prompts, `"────"` exclusion from `pendingPromptInComposer`, draft/divider/layout guards, pre-send recapture, and run-loop wait/journal redaction.
- **antigravity (`c49ad1eb6b9d523988688aabfe25fc5ee0834ef1`)** covers all acceptance criteria (including exporting and unit-testing `codexComposerEmpty`, boxed `Vim: Normal`, and `"─".repeat(80)` exclusion from `pendingPromptInComposer`) and updates both sections of `docs/readiness-policy.md`, but compares trimmed `.plain` strings for the frame edges, re-parses `codexTail` on refusal, and duplicates the recovery sentence in `src/runLoop.ts`.
- **claude (`0455fe9ba97463b2093438a248322e9d3fb930e2`)** updates both sections of `docs/readiness-policy.md` cleanly and shares `CODEX_COMPOSER_RECOVERY` in `src/runLoop.ts`, but shares the trimmed `.plain` frame-edge comparison, omits stripping the leading `›` when checking line 1 against `CODEX_RULE`, omits asserting `────` exclusion in `pendingPromptInComposer`, and allows an empty `detail` string to render `(saw )`.

### Findings

#### Claude (`0455fe9ba97463b2093438a248322e9d3fb930e2`)

1. **`src/tmux.ts:176`**
   - **Rule:** Only a vendor-painted box frame edge matching both the visible glyphs and column alignment of the top rule may be stripped; an indented horizontal rule typed by the owner on a composer continuation line must remain composer content.
   - **Failure:** Because `lines[composerAt - 1]?.plain` and `after[footerAt - 1]!.plain` are trimmed via `paneLines`, an unboxed Codex pane with a flush-left 80-column transcript divider (`"─".repeat(80)`) above a blank `›` and an owner-typed 2-space-indented 80-column continuation rule (`"  " + "─".repeat(80)`) below it matches `after[footerAt - 1]!.plain === top`, pops the owner's continuation row, and authorizes an automatic send over the draft.
   - **Illustrative test:**
     ```ts
     expect(await attempt({ body: "─".repeat(80), draft: `\n  ${"─".repeat(80)}` }))
       .toMatchObject({ outcome: { status: "busy", reason: "codex-composer-not-ready" }, keys: [] });
     ```

2. **`src/tmux.ts:199-202`**
   - **Rule:** When the first unexpected row is line 1 (`row === 0`) and its editable content consists solely of allowlisted `CODEX_RULE` glyphs, the sanitized observation should preview up to eight rule glyphs rather than hiding them as ordinary text.
   - **Failure:** `composer[0]!.plain` starts with the `›` prompt marker, so `CODEX_RULE.test(composer[row]?.plain ?? "")` always evaluates to `false` when `row === 0`. A non-dim horizontal rule typed on line 1 (`› ────────────`) is reported as `1 composer line; line 1: text hidden` instead of `1 composer line; line 1: "────────…"`.
   - **Illustrative test:**
     ```ts
     expect(await attempt({ render: boxed(), draft: "─".repeat(12) }))
       .toMatchObject({ outcome: { status: "busy", reason: "codex-composer-not-ready", detail: '1 composer line; line 1: "────────…"' }, keys: [] });
     ```

3. **`test/tmux.test.ts:1053-1057`**
   - **Rule:** Acceptance criterion 3 requires verifying that `pendingPromptInComposer()` does not count the trailing `────` frame rule as composer text.
   - **Failure:** The three boxed `pendingPromptInComposer` assertions check only the action UUID (wrapped, above composer, and in footer), all of which already passed at baseline when the trailing `────` rule remained concatenated into `composer`; none of them would fail if the bottom rule were still included in `pendingPromptInComposer`'s joined text.
   - **Illustrative test:**
     ```ts
     expect(pendingPromptInComposer(codexBoxedPane("• done", ""), "codex", "────")).toBe(false);
     ```

4. **`src/runLoop.ts:981-983`**
   - **Rule:** Omitting or passing an empty `detail` string for `codex-composer-not-ready` should fall back to the observation-free rationale rather than emitting a malformed parenthetical.
   - **Failure:** Checking only `detail !== undefined` renders `coord could not confirm an empty Codex prompt (saw ); ...` if a caller supplies `detail: ""`.
   - **Fix sketch:** Guard with `detail !== undefined && detail !== ""`.

#### Antigravity (`c49ad1eb6b9d523988688aabfe25fc5ee0834ef1`)

1. **`src/tmux.ts:177-179`**
   - **Rule:** Only a vendor-painted box frame edge matching both the visible glyphs and column alignment of the top rule may be stripped; an indented horizontal rule typed by the owner on a composer continuation line must remain composer content.
   - **Failure:** Comparing trimmed `lines[composerAt - 1]!.plain` against `rawComposer.at(-1)!.plain` ignores leading indentation, so an unboxed pane with a flush-left 80-column transcript divider above a blank `›` and a 2-space-indented 80-column continuation rule (`"  " + "─".repeat(80)`) below it is falsely treated as a boxed frame and stripped, failing open on the draft.
   - **Illustrative test:**
     ```ts
     expect(codexComposerEmpty(codexPane("─".repeat(80), `\n  ${"─".repeat(80)}`))).toBe(false);
     ```

2. **`src/runLoop.ts:970, 977-982`**
   - **Rule:** Avoid duplicating operator-facing wording across `DEFERRAL_RATIONALE` and `deferralRationale` so the two cannot drift.
   - **Failure:** The full `codex-composer-not-ready` recovery sentence is written twice (at line 970 and again at line 980), so editing one leaves the other out of sync.
   - **Fix sketch:** Compose `deferralRationale` from `DEFERRAL_RATIONALE["codex-composer-not-ready"]` (as Codex does at `src/runLoop.ts:977-982`) or a shared constant (as Claude does at `src/runLoop.ts:952-953`).

#### Codex (`32d781bc32ec44426d6abef92d8f955ddca03ce7`)

1. **`docs/readiness-policy.md:81-82, 158`**
   - **Rule:** Keep the Keystroke safety bullet consistent with the new boxed-composer rule and keep the `PromptBlockedReason` table's "What was observed" column aligned with neighboring rows' concise observation style.
   - **Failure:** Lines 81–82 still omit any note that Codex's matched bottom box-frame edge is ignored (which both Claude and Antigravity documented), and line 158 puts full multi-sentence recovery instructions in the "What was observed" column while every other row describes only what was observed.
   - **Fix sketch:** Add a brief clause to lines 81–82 noting that only a matched footer-adjacent box frame edge is ignored, and tighten line 158 to match the concise observation style of the table.

2. **`test/tmux.test.ts:1080-1112`**
   - **Rule:** Unit tests for boxed Codex 0.174.0 captures should also pin `Vim: Normal` prelude selection and a wrapped multi-line draft with non-empty line 1.
   - **Failure:** `boxedCodexPane` tests cover `Vim: Insert` (default footer), single-line draft, and continuation below an empty marker (`"\n  private continuation"`), but do not exercise `Vim: Normal` or a two-line draft where line 1 is non-empty on a boxed layout; a regression dropping `footer` parsing on boxed `Vim: Normal` panes would go uncaught by the boxed cases.
   - **Illustrative test:**
     ```ts
     expect(await controller.nudge(1, { id: "codex", root: "/clone", launcher: "codex", delivery: "both" }, "/a", undefined, action))
       // against boxedCodexPane().replace("GPT-6.2-Astra…", "Vim: Normal") -> keys include "i" prelude
     ```

### Verdict

Prefer **codex (`32d781bc32ec44426d6abef92d8f955ddca03ce7`)**: it is the only implementation whose frame check preserves column alignment (`stripAnsi(raw).trimEnd()`) and therefore avoids the indented continuation-rule fail-open present in both `claude` (`0455fe9ba97463b2093438a248322e9d3fb930e2`) and `antigravity` (`c49ad1eb6b9d523988688aabfe25fc5ee0834ef1`), parses `codexTail` once per refusal, handles line-1 rule observations accurately, avoids rationale duplication, and tests `"────"` exclusion from `pendingPromptInComposer`. Its only gaps are minor doc polish in `docs/readiness-policy.md` and adding a boxed `Vim: Normal` test case in `test/tmux.test.ts`.
