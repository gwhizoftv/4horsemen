# Issue #403 Plan Review

Reviewed bound peer plans against Issue #403 requirements and the codebase:
- Codex plan: `7a8e52c0d7362c89008935385ce77ca6fc258219` (`.plans/issue-403/plan.md`)
- Claude plan: `29ef6d56fe4c335e2265ec305479f6cbb3dc15e3` (`.plans/issue-403/plan.md`)
- (Self plan reference: `c48449e8fcf981ad94487b14e485e3a36077875f`)

## Findings

### Codex plan (`7a8e52c0d7362c89008935385ce77ca6fc258219`)

1. **Missing test files in the file map for inline Codex fixtures**
   - **Plan claim/section**: `## Exact File List to be changed or deleted` lists only `src/tmux.ts`, `docs/readiness-policy.md`, `test/tmux.test.ts`, and `test/support/runLoopFixture.ts`.
   - **Rule that must hold**: The approved file map must include every test file whose inline fixtures depend on `CODEX_FOOTER` or a bare unboxed `›` prompt once those are removed.
   - **Concrete failure**: Removing `CODEX_FOOTER` and requiring a closed box or dim placeholder for unboxed Codex breaks existing synthetic captures in three unlisted files: `test/runLoop.workflow.test.ts:429` (`›\n  ${draft}\n? for shortcuts` reports 3 composer lines instead of 2) and `:632` (`${body}\n\n› ${draft}\n\n  ? for shortcuts` with empty `draft`), `test/runLoop.decisions.test.ts:837` (`"› \n? for shortcuts\n"`), and `test/integration.test.ts:761` (`"› \n? for shortcuts\n"`). Implementation cannot update those fixtures without a plan amendment or failing `pnpm check:fast` / `pnpm check`.
   - **Smallest correction**: Add `test/runLoop.workflow.test.ts`, `test/runLoop.decisions.test.ts`, and `test/integration.test.ts` to the changed file list and to the `## Tests` verification command.

2. **Removing Codex's automatic mid-turn queuing bypass violates working-mechanism preservation**
   - **Plan claim/section**: `## Reuse and Scope`, item 3: "Remove whole-pane mode and busy matches and the Codex automatic mid-turn bypass."
   - **Rule that must hold**: Preserve existing working mechanisms unless an explicit issue requirement or baseline failure proves they cannot work. Codex's Enter-only mid-turn queuing (`src/tmux.ts:3113-3118`) does not depend on footer text.
   - **Concrete failure**: Deleting the `codex-turn-chrome` Enter-only bypass breaks `test/tmux.test.ts:1539` ("Codex queues a prompt typed mid-turn: its Enter-only submit is sent despite live turn chrome") and regresses established Codex delivery behavior outside Issue #403's scope.
   - **Smallest correction**: Keep the existing `codex-turn-chrome` Enter-only bypass in `nudge()` while scoping `codexTurnChrome` strictly to rows above Codex's live composer.

3. **Deferred Vim and cursor-shape design fails to satisfy Codex/Claude/Copilot Vim requirements**
   - **Plan claim/section**: `## Reuse and Scope`, item 4 & `## Risks and Mitigations`: fetches only `cursor_flag`, `cursor_x`, `cursor_y`, and `pane_height` (omitting `cursor_shape`), defers focus/mode discrimination to fresh live capture comparisons, refuses idempotent `Escape` → `i` on confirmed-idle empty composers, and proposes deferring automatic delivery when states coincide.
   - **Rule that must hold**: The plan must be mechanically complete against Issue #403's keystroke-safety requirements and empirical measurements rather than leaving Vim handling unresolved or permanently stalling `editorMode: "vim"` users.
   - **Concrete failure**: (a) Omitting `#{cursor_shape}` discards the empirically verified Codex Vim NORMAL discriminator (`cursor_shape === "block"` vs `"bar"`), leaving Codex Vim NORMAL either unhandled or blocked. (b) Issue #403's empirical table already confirmed that neither Claude nor Copilot sets `cursor_shape` or alters `(cursor_x, cursor_y)` on an empty prompt in NORMAL vs INSERT, so refusing to issue an idempotent `Escape` → `i` prelude on confirmed-idle empty composers guarantees states coincide and permanently blocks delivery whenever an owner enables `editorMode: "vim"`.
   - **Smallest correction**: Include `#{cursor_shape}` in the atomic snapshot for Codex (`shape === "block"`), and specify config-driven `editorMode: "vim"` handling (idempotent `Escape` → `i` strictly on confirmed-idle empty Claude and Copilot composers, never sending `Escape` mid-turn).

4. **Missing companion documentation updates that directly reference removed footer rules**
   - **Plan claim/section**: `## Exact File List to be changed or deleted` updates only `docs/readiness-policy.md`.
   - **Rule that must hold**: Shipped docs that explicitly describe the removed footer rules should stay consistent with the implementation.
   - **Concrete failure**: `docs/coord-driver.md:759` still documents Codex's `i` prelude as "sent only when its footer shows `Vim: Normal`", and `docs/setup-workspace.md:604,620` still documents Muse as requiring "exactly one status footer that starts with the model (`muse-wonder-1.0 · high · …`)" and failing closed on a missing or replaced footer.
   - **Smallest correction**: Add `docs/coord-driver.md` and `docs/setup-workspace.md` to the file list to update those two passages.

5. **Scope, reuse, new files, and tests assessment (Codex)**
   - Creates no new files and reuses `TmuxController`, existing parsers, and existing test fixtures well. Tests stay focused without unnecessary loops or clones. Scope is clean except for the unjustified removal of Codex's mid-turn bypass (Finding 2) and the omitted test/doc files (Findings 1 and 4).

---

### Claude plan (`29ef6d56fe4c335e2265ec305479f6cbb3dc15e3`)

1. **Typing into Copilot Vim NORMAL mode corrupts the composer and causes `delivery-uncertain` holds**
   - **Plan claim/section**: `## Approach`, section 3 (`Copilot Vim`): "Nothing new is sent, because Escape interrupts Copilot. If NORMAL swallows the text, the existing check before Enter does not find the exact message and withholds Enter."
   - **Rule that must hold**: Automatic delivery must preserve keystroke safety in Vim NORMAL mode without corrupting the composer, burning send credit, or permanently wedging delivery (Issue #403 Goal 3 and live findings on Copilot `editorMode: "vim"`).
   - **Concrete failure**: Sending literal `"Read and execute coordinator action ..."` into Copilot in Vim NORMAL executes `R` (Replace mode) and types `"ead and execute coordinator action ..."` into the composer; a resend (`"If you already..."`) executes `I` (Insert mode) and types `"f you already..."`. Because `deliverSplitPrompt` calls `reserveSend()` before typing, the pre-Enter exact-match failure returns `stage: "mid-send"`, raising a durable `delivery-uncertain` hold and leaving corrupted draft text in the composer that blocks all future polls. Additionally, `idleInput` still sends `Space` into Copilot Vim NORMAL when unknown suggestion text is shown.
   - **Smallest correction**: Read `<agentRoot>/.github/copilot/settings.local.json` for `editorMode: "vim"`; disable `Space` probing in `idleInput` when Vim is configured; keep `resolveNudgeKeys` and `remind()` stripping `Escape`; and in `deliverSplitPrompt` only, send guarded idempotent `["Escape", "i"]` (with `NUDGE_AFTER_PRELUDE_MS` gaps, verifying `!copilotTurnChrome`, empty closed box, and cursor-in-box before each key) and call `onBegin()` right before typing literal text so a pre-type interruption never creates a false `delivery-uncertain` hold.

2. **Treating an unboxed blank Codex `›` row with visible cursor as empty can submit an owner's multiline draft**
   - **Plan claim/section**: `## Approach`, section 3 (`Codex emptiness`): "`empty`: `proven`, or a blank marker row that holds the visible cursor. This is enough for typing."
   - **Rule that must hold**: An unboxed Codex prompt must not be treated as empty unless nothing can exist below a blank gap (only a closed box or Codex's dim placeholder proves emptiness, per `src/tmux.ts:311-314`).
   - **Concrete failure**: If an owner types a multiline draft in an unboxed Codex composer starting with a blank line (`› \n\n  my private draft`) or moves the cursor back up to an empty first line above a blank gap, `codexInput` terminates `rows` at the blank gap, puts `my private draft` into `below`, and observes a blank `› ` row holding the visible cursor. Classifying that as `empty: true` causes `nudge()` to type the coordinator prompt and press `Enter`, submitting the owner's private draft.
   - **Smallest correction**: Require `proven` (either a closed box or Codex's dim placeholder) for `empty` in both typing and restart paths, and update synthetic test fixtures (`IDLE_PANE` and inline Codex panes) to use a closed box or dim placeholder.

3. **Slash-command popups below Muse are not rejected by `statusDialogRow`, and Muse drops its top-rule requirement**
   - **Plan claim/section**: `## Approach`, section 2 (`Dialogs below a box`: rename `claudeDialogRow` to `statusDialogRow`) and section 3 (`Muse`: "The input is the last `❯` row with a closing `─` rule in the marker's own column").
   - **Rule that must hold**: Boxed composer detection must fail closed on slash-command completion menus below the composer (`test/tmux.test.ts:1316`) and must not misclassify a non-composer `❯` line above a horizontal divider as Muse's live composer.
   - **Concrete failure**: (a) `claudeDialogRow` / `CHOICE_OR_KEY` does not match `/help   Show help\n/model  Switch model`, so Muse's slash-command menu below the composer passes `statusDialogRow` (breaking `test/tmux.test.ts:1316` and risking `Enter` into a completion menu). (b) Dropping any top-border check above `❯` lets an earlier prompt or modal selection `❯ …` above a `────` divider match as Muse's composer whenever cursor metadata is absent.
   - **Smallest correction**: Add a slash-command popup check (e.g., `/^\/[a-z][\w-]*\s{2,}\S/` on `unframed(line)`) to `statusDialogRow`, and require Muse's matching-column top rule (`CODEX_RULE`, `LABELLED_RULE`, or clipped narrow `/^[─━═]{2,}\s+\S.*(?:[─━═]{2,}|…)$/`) directly above `❯`.

4. **Excluding Grok from `statusDialogRow` allows non-cursor dialogs below Grok's box**
   - **Plan claim/section**: `## Approach`, section 2 ("use [`statusDialogRow`] for every boxed vendor except Grok") and section 3 (`Grok`: "A selected entry below the box still returns null").
   - **Rule that must hold**: Negative dialog detection below every closed composer box must block confirmation/permission dialogs even when no `❯`/`▶` cursor prefix appears on a line.
   - **Concrete failure**: A confirmation prompt below Grok's box without a selection marker (e.g. `Allow this command? (y/n)`, `1. Yes / 2. No`, or `Enter to confirm · Esc to cancel`) passes `grokComposer` when cursor metadata is absent (or in live tmux if Grok keeps the cursor visible in the box while showing a confirmation line below).
   - **Smallest correction**: Run `statusDialogRow` over Grok's below-box rows just as for all other boxed vendors.

5. **`pendingPromptInComposer` still reads below-composer status rows and uses broad `dialogBelow`**
   - **Plan claim/section**: `## Approach`, section 3 deletes `codexTail` and introduces `statusDialogRow`, but does not address `pendingPromptInComposer` (`src/tmux.ts:726-738`).
   - **Rule that must hold**: Pending-prompt detection must ignore status/footer rows below the composer and tolerate arbitrary custom status bars across all agents (Issue #403 Requirement #1).
   - **Concrete failure**: (a) For `antigravity`, `muse`, `copilot`, and `grok`, `pendingPromptInComposer` currently evaluates `lines.slice(composerAt)` all the way to the pane bottom, so a custom status line echoing `actionId` causes a false `true`. (b) For `codex`, retaining `dialogBelow(input.below)` (`DIALOG_ROW`) causes custom status lines with `↑`/`↓` or `?` to falsely reject a real pending Codex prompt.
   - **Smallest correction**: Scope `pendingPromptInComposer` to each vendor's bounded composer rows (excluding `below`) and use `statusDialogRow` instead of `dialogBelow`.

6. **Allowing unboxed Claude final-review restarts on dim suggestion risks destroying a multiline draft**
   - **Plan claim/section**: `## Approach`, section 3 (`Final-review restarts`): "Claude needs a closed box or its dim suggestion."
   - **Rule that must hold**: Final-review restarts (`promptProblem`) must never kill a live CLI when trailing rows below an unboxed `❯` could belong to an owner draft.
   - **Concrete failure**: Without a closing rule, an unboxed Claude prompt showing a dim suggestion on line 1 followed by continuation draft text below it (`❯ <dim suggestion>\n  wrapped draft`, cf. `test/tmux.test.ts:2148,2270`) has no structural boundary distinguishing draft rows from custom footer rows, so accepting it on restart can destroy an unsent draft.
   - **Smallest correction**: Require a closed box for Claude (and Antigravity) final-review restarts whenever any non-empty row follows the input line, permitting unboxed restarts only when nothing follows the prompt row.

7. **Scope, reuse, new files, and tests assessment (Claude)**
   - Stays cleanly within Issue #403, creates no new files, reuses existing parsers/delivery paths/test fixtures effectively, includes the companion docs (`docs/coord-driver.md`, `docs/setup-workspace.md`) and all affected run-loop/integration test files in its file map, and proposes focused tests with one well-justified real-tmux case.

## Conclusion

Neither peer plan is ready for implementation as written; both need targeted revisions before approval:

- **Codex (`7a8e52c0d7362c89008935385ce77ca6fc258219`)** must add the three broken test files (`test/runLoop.workflow.test.ts`, `test/runLoop.decisions.test.ts`, `test/integration.test.ts`) and two companion doc files (`docs/coord-driver.md`, `docs/setup-workspace.md`) to its file map, restore Codex's Enter-only mid-turn bypass, include `#{cursor_shape}` for Codex Vim NORMAL, and specify concrete config-driven Vim handling for Claude and Copilot.
- **Claude (`29ef6d56fe4c335e2265ec305479f6cbb3dc15e3`)** has a strong overall architecture (atomic cursor capture, full file map including companion docs and run-loop/integration tests, and focused test plan), but must fix six concrete safety/correctness bugs: Copilot `editorMode: "vim"` NORMAL-mode corruption/hold, unboxed Codex blank-marker + cursor draft submission, Muse slash-command popup & top-rule checks, Grok below-box dialog checks, `pendingPromptInComposer` status-area exclusion, and unboxed Claude dim-suggestion restart safety.
