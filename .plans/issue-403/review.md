# Plan review: issue 403

Plans reviewed:

- codex `7a8e52c0d7362c89008935385ce77ca6fc258219`
- claude `29ef6d56fe4c335e2265ec305479f6cbb3dc15e3` (my own)
- antigravity `c48449e8fcf981ad94487b14e485e3a36077875f`

"Blocking" means the plan should change before implementation. Findings marked
*checked* were confirmed by running something. The rest come from reading the code.

## Findings

### Codex plan

**X1. Blocking. Scope item 3, "Remove … the Codex automatic mid-turn bypass".**
Rule: working delivery behavior stays unless the issue requires a change, and the
issue does not mention this one. Codex queues a prompt typed mid-turn, and
`src/tmux.ts:3110` allows that when no key is Escape.
Failure: `test/runLoop.recovery.test.ts:506` (issue 415) gives Codex six actions
during a turn that never stops and expects six sends. Without the bypass each later
send is refused as `codex-turn-chrome`, so a long turn holds up assigned work.
Correction: keep the bypass for automatic sends, and refuse running turns only for
restarts and the Space test.

**X2. Blocking. Scope item 4, the list of captured terminal facts.**
Rule: Codex Vim NORMAL must be detectable without the footer, or its keys are swallowed.
Failure: the plan captures `cursor_flag`, `cursor_x`, `cursor_y` and `pane_height`, but
not `cursor_shape`. The owner's measurements on the issue show an empty Codex prompt at
`x=2, y=31, flag=1` in both modes, with only the shape changing from `bar` to `block`.
With the listed facts the two modes look the same, so the plan's own rule defers Codex
delivery in Vim mode.
Correction: capture `cursor_shape` and treat `block` as NORMAL.

**X3. Blocking. Scope item 4, "compare same-size live captures … before enabling
automatic keys" and "If states coincide … defer".**
Rule: a plan must settle the design that reviewers are approving.
Failure: the owner has already published these comparisons. They show that empty Claude
prompts are identical in INSERT and NORMAL. Followed as written, every Claude user with
`editorMode: "vim"` is deferred permanently, although coord delivers to them today. The
plan also forbids the `Escape` then `i` sequence the owner suggested, and leaves the
Grok outcome open ("report … as blocked").
Correction: adopt the published measurements, and name the Claude Vim behavior.

**X4. Blocking. The file list names only `test/tmux.test.ts` and `runLoopFixture.ts`.**
Rule: the list must contain every file the design forces to change, because others
cannot be edited without an amendment.
Failure: the plan says "A bare unboxed marker alone cannot prove emptiness". These
inline panes are exactly that, and their tests expect a send:
`test/runLoop.workflow.test.ts:632`, `test/runLoop.decisions.test.ts:837` and
`test/integration.test.ts:761`. `test/runLoop.recovery.test.ts:669` puts the footer
directly under a pending message, so matching the whole message "across the entire
bounded input" fails too. The plan runs the recovery file but does not list it for change.
Correction: add those four files.

**X5. Minor. Documentation list.**
Rule: documentation must not describe removed behavior.
Failure: `docs/coord-driver.md:759` would still say Codex's `i` is sent "only when its
footer shows `Vim: Normal`", and `docs/setup-workspace.md:604` would still require
"exactly one status footer" for Muse.
Correction: add both files.

Strengths: it is the only plan that fixes `withoutGrokSidebar` for status rows beside
the sidebar. Requiring the complete message before a submit-only Enter is also stricter
than today.

### Antigravity plan

**A1. Blocking. Claude section: add `statusAreaDialogRow(box.below)` to `claudeInput`.**
Rule: a custom status line must not block delivery, least of all one that works today.
Failure (*checked*): an empty Claude box above the status rows `repo` and `❯ main` is
sent its prompt today. `selectedEntry` matches `❯ main`, so the new check would refuse
it. The existing test "types into Claude's prompt under %s only when it is empty"
covers this status line and would fail.
Correction: keep the dialog check where it is now for Claude: restarts, the Space test
and its retries.

**A2. Blocking. `parsePaneSnapshot`: a bad trailer or height mismatch "fails safely to
`cursor: null`".**
Rule: missing focus evidence must not count as focus.
Failure: with a null cursor the plan skips every cursor check and treats Grok as focused
unless the box shows `Build anything`. Grok holding this action's pending message while
the transcript has the keyboard would then receive Enter. Today the footer's
`Space:prompt` prevents that.
Correction: for Grok, treat a null cursor as unfocused and give the fixtures a cursor.

**A3. Blocking. The file list omits `test/runLoop.recovery.test.ts`.**
Rule: as in X4.
Failure: the issue 415 pane there is `› ` with `? for shortcuts` directly under it. With
`CODEX_FOOTER` gone, `codexInput` finds no gap and reads two input rows. The prompt is
therefore not empty, no send happens, and the test fails in an unlisted file.
Correction: add the file, and run it.

**A4. Should fix. `SLASH_MENU_ROW = /^\/[a-z][\w-]*\s{2,}\S/`.**
Rule: arbitrary status text must not block unless it is real dialog evidence.
Failure: a status line such as `/workspace   main` matches, so a container whose clone
is at `/workspace` never receives work. The check also adds little: a slash menu opens
only while `/` is typed, and then the input is not empty.
Correction: drop the pattern.

**A5. Should fix. Grok parsing "after `withoutGrokSidebar`", which the plan leaves
unchanged.**
Rule: a custom status line must work on wide terminals too.
Failure: that helper gives up if any nonblank row below the box lacks `│`. A full-width
status row below the sidebar layout then leaves the sidebar in place, the box is not
found, and delivery stops with `grok-no-prompt`.
Correction: require the divider only on the box's own rows, as Codex proposes.

**A6. Should fix. Claude section, `harnessPromptReadiness`.**
Rule: the plan must state one behavior.
Failure: it contains an open question ("and `!statusAreaDialogRow(box.below)`? Keep
dialog refusal in `claudeInput`/… or `harnessPromptReadiness`"). The choice changes the
refusal code, and only some codes allow hook-idle recovery.
Correction: choose one. A1 settles it for ordinary delivery.

**A7. Minor. Verification command.**
Rule: each changed test file must actually run.
Failure (*checked*): the default Vitest config excludes `test/integration.test.ts`. The
single command therefore runs the other files and silently skips that one.
Correction: run it with `--config vitest.e2e.config.ts`.

**A8. Minor. Documentation list.** Same rule and failure as X5.

Strengths: the cursor design is concrete, and it is the only plan that delivers to
Copilot in Vim mode. I *checked* that its `\x1f` trailer passes through tmux 3.6 intact
and that the captured body has exactly `pane_height` rows. Its Copilot settings path is
also the one coord writes.

### Claude plan (my own)

**C1. Blocking. "Copilot Vim. Nothing new is sent".**
Rule: coord must fail closed when Vim NORMAL would swallow its keys.
Failure: with `editorMode: "vim"` and Copilot in NORMAL, the message is typed as editor
commands. The check before Enter stops submission, but the send is already charged and
becomes a `delivery-uncertain` hold.
Correction: use Antigravity's guarded `Escape`, `i` prelude with its charge taken just
before the text, or refuse before typing when that setting is `vim`.

**C2. Should fix. Grok row of the table.**
Rule and failure: as in A5. The plan never changes `withoutGrokSidebar`.
Correction: as in A5.

**C3. Should fix. "Dialogs below a box … for every boxed vendor except Grok".**
Rule: as in A1.
Failure: read literally, this adds the check to ordinary Claude delivery and causes A1.
Correction: say that Claude's check stays limited to restarts, the Space test and its
retries.

**C4. Minor. Shared rules, null cursor.**
Rule: as in A2.
Failure: the plan does not say what Grok does with a null cursor, so an implementer could
treat it as focused.
Correction: state that it is unfocused.

### Scope, reuse and tests

- All three plans stay within the issue apart from X1, create no files and reuse the
  existing parsers and fixtures.
- Antigravity's is the largest. Its optional cursor arguments touch many functions, and
  any caller that omits one silently skips the check. My in-band marker avoids that,
  but hides data inside the screen text. Either can work if A2 and C4 are fixed.
- Antigravity's and my plan each include one real-tmux test, which is justified because
  only tmux can prove the row mapping. Codex's plan has no such test and should add one.

## Conclusion

None of the plans should be implemented unchanged.

- **Codex:** needs the most revision. It removes working mid-turn delivery, omits the one
  fact that identifies Codex's Vim mode, and leaves focus and Vim decisions open.
- **Antigravity:** a sound and detailed base. It needs A1, A2 and A3 fixed, and A4 to A6
  settled.
- **Claude:** also a sound base, and smaller. It needs C1 fixed, and C2 to C4 stated.

The best result combines the shared cursor design with Antigravity's Copilot Vim
handling and Codex's sidebar correction, and leaves ordinary Claude delivery without a
new check on its status rows.

Evidence: I ran one small Claude delivery check outside the repository, one capture on an
isolated tmux 3.6 server, and a Vitest run that selected no files. I ran no product suite.
