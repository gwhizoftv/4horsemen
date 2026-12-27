# Plan review: issue 294

Plans reviewed:

- codex `e4dc566ba137d5f517b3896a4693064375adb64d`
- antigravity `934300cf631c4da3b07282c22b7894b555da3f27`
- claude `7f411538aa8f7f1a54736c36d7339ecf7a17cfaf` (my own)

**Evidence.** I prototyped each plan's written pane rules and ran them on 1,604
frames replayed from the terminal logs of finished issues 299, 307, 312 and 313
(`agy` 1.6.4), plus a few constructed screens. The prototypes are my reading of the
plans, not their authors' code. Some frames were cut in the middle of a repaint, so
these are frame counts, not delivery counts. No product tests were run.

| Screen | codex | antigravity | claude |
| --- | --- | --- | --- |
| Issue 290 pane | ready | ready | ready |
| 1,510 frames with a spinner row (turn running) | ready on 1,265 | ready on 1,469 | ready on 0 |
| Draft in the Antigravity box | refused | ready | refused |
| Cold launcher output, no prompt | not ready | ready | not ready |
| Quota menu open below an empty box (issue 313) | not ready | ready | not ready |

## Findings

### codex

**C1 (blocking). "Recognize the live input area", steps 1 and 2.**
Rule: a running Antigravity turn must fail closed.
Failure: `agy` keeps the empty `>` box painted while it works, and its spinner row
holds any text, such as `⣷ Reading file...` or `⣻ 5/7 steps · …`. The plan only adds
`Thinking` to the word list, so it reads 1,265 of 1,510 running-turn frames as
ready. This is reachable: in 22 of 22 measured cases `ready` was consumed 7 to 19
seconds before `Stop`. An action ordered in that window is typed into the turn.
Correction: refuse when a row just above the box starts with a braille spinner
glyph, and add a test with a spinner whose text is not in the word list.

**C2 (blocking). Steps 3 and 4, `claude-composer-not-ready`.**
Rule: a new draft check must not mistake a vendor's placeholder for a draft.
Failure: idle Claude paints dim suggestions in its prompt box. Issue 312's log has
`❯ ESC[2mTry "how do I log an error?"ESC[0m` at startup, and later frames in issues
307 and 312 show three other suggestions. The plan keeps placeholder handling only for "measured Codex
styling". As written, a healthy Claude showing a suggestion is refused, including at
JOIN, which adds a stall of the kind this issue is meant to remove.
Correction: leave Claude's draft behavior alone, or treat dim text as empty and test
it with that measured row.

**C3. Step 2, "no footer or one status row".**
Rule: an idle box must be recognized whatever is listed below it.
Failure: with a background task, `agy` 1.6.4 draws a task row, another rule and then
the footer below the box. All five such frames without a spinner are refused, and
the hook-idle relaxation also allows only one status row. An idle agent with a
long-lived background task stays blocked until the task ends.
Correction: ignore rows below the closing rule, or accept task rows explicitly.

**C4. Scope of step 4 and "Use lifecycle evidence".**
Rule: make the smallest change and preserve working delivery.
Failure: replacing action-ID matching with whole-prompt matching for Codex and
Claude changes recovery that works today. If `action.md` is refreshed while the
earlier prompt is still unsent, the digest differs, so coord refuses its own text
until the owner clears it. Nothing in the issue asks for this.
Correction: keep `pendingPromptInComposer` for those vendors.

**C5. "Tell the owner", version source.**
Rule: the diagnostic must name the vendor version.
Failure: the plan uses only the containment probe. When that is missing it prints
`unknown`, although `start.agentVersions` already holds the version seen at launch.
Correction: fall back to `start.agentVersions`.

Good: re-reading hook evidence just before the send, keeping draft checks strict, and
allowing Codex footer changes only inside a closed box. The tests reuse existing
fixtures and no new file is proposed.

### antigravity

**A1 (blocking). `harnessPromptReadiness`, `antigravity` case.**
Rule: a running Antigravity turn must fail closed.
Failure: same cause as C1. The plan adds only `Thinking`. It reads 1,469 of 1,510
running-turn frames as ready, the same number as the shipped check.
Correction: as for C1.

**A2 (blocking). Keeping the `/>|shortcuts|Accept-edits/` and brand check.**
Rule: a cold screen without a prompt must not be ready, and Enter must never answer
a menu.
Failure: that check matches any `>` and any path containing `antigravity`. The
launcher's own output, `…/4horsemen-antigravity/.nvmrc' with version <26.12.1>`, is
ready before a prompt exists, which breaks the second acceptance criterion. The
measured quota menu is ready too, with `> Upgrade to AI Ultra` selected. The new
permission check does not stop it, because it looks for choices such as yes, allow
or deny.
Correction: require a row that is exactly `>`, and use the last `>` row on screen.

**A3 (blocking). `establishedHookIdle` returns ready for any non-blank pane.**
Rule: hook evidence shows the turn ended, not that the prompt has focus.
Failure: an owner can leave a model picker or quota menu open in an idle session.
With no recognized prompt, the fallback types the action and presses Enter on the
selected entry. A quota menu without a brand string in view is ready only because of
this fallback.
Correction: also require an empty input marker as the last prompt row.

**A4 (blocking). `antigravityComposer` and "draft checks".**
Rule: an unsent owner draft must not be extended and submitted. The issue lists this
guard explicitly.
Failure: the parser returns the box's rows, but the plan checks drafts only for Codex
and Muse. With `> my private draft` in the box, coord appends its prompt to the
owner's text and submits both.
Correction: refuse a non-empty box unless it holds this action's prompt.

Good: `start.agentVersions` as a version source, the contradiction shown in
`coord status`, a warning when `Stop` arrives after the first refusal, and the closed
box rule for Codex. No new file is proposed and the tests reuse existing helpers.

### claude (my own plan)

**L1. "Report the contradiction", version source.**
Rule: the diagnostic must name the vendor version.
Failure: like C5, it reports `version not reported` when the probe is missing, even
though `start.agentVersions` has the version.
Correction: use the probe, then `start.agentVersions`, then `unknown`.

**L2. "Tolerate display drift", Codex excluded.**
Rule: minor footer changes must not block established sessions across vendor CLIs.
Failure: if Codex rewords `Context 87% left`, that row no longer matches
`CODEX_FOOTER`, is counted as draft text, and every send is refused as
`codex-composer-not-ready`. I confirmed this on the current `nudge`: changing that
label to `87% window remaining` turns a send into a refusal. My plan only warns, so
the session stays blocked until the owner acts.
Correction: with hook-idle evidence, accept changed footer rows below a closed Codex
box while still requiring the box to be empty, as both peers propose.

**L3. `hookIdle` is a value computed once in `deliver`.**
Rule: evidence that relaxes a check should still hold when keys are sent.
Failure: a turn that starts during the 2.5-second Antigravity wait leaves `hookIdle`
true. The second capture still catches a visible spinner, so the remaining gap is a
turn that has not painted one yet.
Correction: pass a predicate and read it again after the wait, as codex proposes.

**L4. The contradiction appears only in console output and the journal.**
Rule: the owner should be able to find the cause of a stall.
Failure: an owner who runs `coord status` in another terminal does not see it.
Correction: optional; antigravity's status line would cover it.

## Conclusion

All three plans fix the exact pane from issue 290, add no files and use inexpensive
fixtures. They differ on safety once that pane is accepted.

- **codex** needs C1 and C2 fixed before implementation, and should address C3. Its
  lifecycle handling is careful, but C4 goes beyond the issue.
- **antigravity** needs A1 to A4 fixed before implementation. As written it can type
  into running turns, menus and drafts. Its diagnostics are the most complete.
- **claude** is the only plan that refuses every measured running-turn frame. It
  should adopt L1 and L2 to meet the third and fourth acceptance criteria fully, and
  L3 is a small improvement.

Whichever plan is chosen should include spinner detection, a last-row prompt check, an
Antigravity draft check, the `start.agentVersions` fallback, and Codex footer tolerance
inside a closed box.
