## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `e0bc0857212844b67de85b223a687a37840f0818` | 0 | 3 | 1 | 4 | 4 | 4 | 48.75 | 0 | 48.75 | Correctness |
| antigravity | `6cfb2787ef4bfef0ca7e00ab6b407c65f7a036f2` | 0 | 3 | 1 | 3 | 3 | 4 | 42.5 | 0 | 42.5 | Correctness |
| codex | `1358c3ccffe8ee39f8678af69e6fc6a4aa892913` | 0 | 4 | 2 | 4 | 3 | 4 | 55 | 0 | 55 | Correctness |

- selected-plan from claude: `40f677ae6e642f2e2f33ad253b72842bc0b7122e`

I reviewed issue #355 against the five approved files in each checkout and used the same small Node checks against each pin's `TmuxController`. A scripted runner supplied pane captures, an idle foreground CLI and a stable pane identity. I recorded the tmux commands and send reservations. No live process was replaced. The action supplied no coordinator check results. I did not run the candidates' test files or suites.

All three allowed token arrows, branch names and an ordinary trailing question mark. They quoted and blocked `↑/↓ Navigate  enter Select` and the unmarked Overwrite/Cancel choice. Each delivered a Codex question that cleared after Space, with one reservation. For each critical finding I checked the issued command. A zero for Correctness reflects a demonstrated unsafe command. The other columns assess separate evidence.

All three kept the two restart captures, process comparison, delivery gates and existing test infrastructure. Their changes fit the same approved files, with no new dependencies, lifecycle changes or test entry points. Each updated the terminal contract, readiness policy and Muse setup instructions. Each scopes Grok’s leading-space exception to the call that cleared the suggestion (src/tmux.ts at lines 2674–2684 for Claude, 2757–2770 for Antigravity and 2741–2749 for Codex). The selected plan is the only bound context document.

### Claude

- claude / Correctness / critical: src/tmux.ts:269-286
  Finding: A key legend under a closed Claude box must prevent replacement and probing. With the four rows `Run this command?`, `Run once`, `Skip`, `Tab to select`, two identical captures reached `respawn-pane -k`. With sample text in the box, nudge sent Space. The same happened with `[Tab] Select`. Tab is missing from the key names used for these instructions.
  Repair: Recognize Tab in bracketed and key-plus-action hints. Exercise both restart and nudge with the four rows above.
- claude / Correctness / critical: src/tmux.ts:2919-2940
  Finding: An edit seen during a Space check must remain protected on retry. I changed `my notes about` to `my notes about <current UUID>` on the first recapture. The first call stopped with zero reservations. On the next call with unchanged text, the existing ID match alone authorized Escape and Enter and spent a send on the owner's draft.
  Repair: Remember the rejected edit across polls and block ID-only recovery for that text. Test a second nudge and retain submit-only recovery for an actual pending message.
- claude / Correctness / observed: src/tmux.ts:1446-1447
  Finding: An empty Muse composer can show a wrapped placeholder. The same two-line RGB 103,108,116 hint allowed delivery initially but returned `muse-composer-not-ready` when it appeared after Space. The single-row requirement disagrees with `museComposerEmpty` at line 368.
- claude / Coverage / observed: src/tmux.ts:1371-1375
  Finding: A visible blocking control should be quoted even if the prompt is ambiguous. An unboxed Codex `›`, a blank row and `Enter to confirm · Esc to cancel` returned only the generic refusal. The early return omits the dialog lookup.
- claude / Regression / observed: src/tmux.ts:1437-1442
  Finding: Space must stay out of menus and command mode. The Codex rows `Continue?`, `› Yes`, `No`, `? for shortcuts` received Space. So did a Claude box with a live `-- NORMAL --` footer and an earlier mention of `-- INSERT --` in the transcript. Prelude selection at line 686 accepts that stale mention.
- claude / Regression / observed: src/tmux.ts:2811-2819
  Finding: The probe's own insertion must not rearm it. With the cursor after `edit` in `editing`, only the probe changed the draft to `edit ing`. The cache retained the pre-key text. A second poll inserted another space.
- claude / Test quality / observed: test/tmux.test.ts:1994-2013
  Finding: The scripted checks separate a missing footer, a first-row choice and a later choice. They also check a dialog arriving after a clear and an Antigravity message appearing before paste. Lines 2766–2778 check exact masked reasons on either capture.
- claude / Simplicity / observed: src/tmux.ts:1426-1447
  Finding: Vendor parsing feeds a single text normalization path. The Grok tests at test/tmux.test.ts:1668 reuse the delivery fixture for retained and swallowed spaces and stale input.

### Antigravity

- antigravity / Correctness / critical: src/tmux.ts:265-280
  Finding: A key legend under a closed Claude box must prevent replacement and probing. With `Run this command?`, `Run once`, `Skip`, `Tab to select` below it, two captures reached `respawn-pane -k` and a separate nudge with sample text sent Space. The bracketed form blocked correctly, but the action pattern at line 279 only admits Enter and Escape.
  Repair: Use the recognized key names for key-plus-action instructions too. Verify that the same four rows veto replacement and Space.
- antigravity / Correctness / critical: src/tmux.ts:3010-3038
  Finding: A rejected edit must remain protected on retry. Changing `my notes about` to `my notes about <current UUID>` after Space stopped the first call without a charge. With that same draft the next poll took the existing ID-only recovery path, reserved a send and issued Escape and Enter.
  Repair: Carry the rejected edit into the next poll and exclude it from ID-only recovery. Check two calls and preserve recovery of a complete pending message.
- antigravity / Coverage / observed: src/tmux.ts:1442-1451
  Finding: A static row that blocks restart should reach the wait message. `Antigravity CLI`, `> my draft`, `? for shortcuts` produced only `antigravity-no-prompt` because this branch searches solely for dialogs. At line 1396 a bare Codex marker above a gap and `Enter to confirm · Esc to cancel` also omitted the visible control.
- antigravity / Regression / observed: src/tmux.ts:1497-1510
  Finding: A visible command mode or choice must veto Space. Claude's live `-- NORMAL --` under an earlier transcript mention of `-- INSERT --` received Space because the prelude logic at line 707 sees the earlier text. Codex also received Space with `Continue?`, `› Yes`, `No`, `? for shortcuts` on successive rows.
- antigravity / Regression / observed: src/tmux.ts:2904-2912
  Finding: The probe's own insertion must not rearm it. With the cursor after `edit` in `editing`, Space produced `edit ing`. Only the original text was cached, so two polls with no owner keystrokes sent two spaces.
- antigravity / Test quality / risk: test/tmux.test.ts:2053-2054
  Finding: A test of the selected row must fail if its guard is removed. Both Codex menus also contain a numbered second row, so that independent veto can hide a broken first-row check. Use a known footer and only `› 1. Yes` for one case.
- antigravity / Test quality / observed: test/tmux.test.ts:2828-2848
  Finding: The tests check both captures for the actual blocker, exclude the token from output and explicitly keep ticking turn details out of the wait reason.
- antigravity / Simplicity / observed: test/tmux.test.ts:1664-1711
  Finding: Grok already has a delivery fixture at line 1588. Rebuilding its runner twice puts capture, key interpretation and reservation accounting in three places that must agree about how Space edits the box.

### Codex

- codex / Correctness / critical: src/tmux.ts:270-278
  Finding: A key legend under a closed Claude box must prevent replacement and probing. With `Run this command?`, `Run once`, `Skip`, `Enter to run`, two captures reached `respawn-pane -k`. A separate nudge with sample text sent Space. The verb list omits both run and close, and `Enter to close` also allowed replacement.
  Repair: Recognize an explicit key followed by “to” and an action, preserving token boundaries. Check restart and Space on the Run/Skip menu and keep the branch-name cases.
- codex / Correctness / critical: src/tmux.ts:2924-2963
  Finding: A rejected edit must remain protected on retry. I changed `my notes about` to `my notes about <current UUID>` after Space. The first call stopped with zero reservations. The local guard was gone on the next poll, so the unchanged draft matched the existing pending-ID rule and received Escape and Enter with one reservation.
  Repair: Retain the refused edit across calls and prevent that text from qualifying on its ID alone. Exercise a second poll and retain genuine pending-message recovery.
- codex / Correctness / observed: src/tmux.ts:273
  Finding: A yes/no hint must stand apart from a longer branch token. The idle footer `repo · feature/y/n · main` deferred restart and was quoted as a dialog because slash counts as a boundary on the left.
- codex / Regression / observed: src/tmux.ts:2704-2716
  Finding: The probe's own insertion must not rearm it. Two polls with the cursor after `edit` in `editing` produced two spaces without owner input. The cache holds `editing`, while the first recapture shows `edit ing`. Cache the observed single insertion as tested too.
- codex / Coverage / observed: src/tmux.ts:1371-1388
  Finding: The control checks rejected the stale Insert transcript with a live Normal footer, the unnumbered Codex Yes/No menu and a footer containing an Enter instruction. The wrapped Muse placeholder permitted delivery after Space. Lines 1455–1468 also recovered the unboxed Antigravity draft row.
- codex / Test quality / observed: test/tmux.test.ts:1616-1635
  Finding: One controller checks that the same suggestion can be tested again, accounts for retained and swallowed spaces and withholds Enter on a later action after a failed probe. Lines 2006–2022 separately exercise each menu row and a dialog arriving just before paste.
- codex / Simplicity / observed: src/tmux.ts:2946-2951
  Finding: A successful read already proves emptiness at line 2712. The immediate call to `proofRefusal` reruns `idleInput` on the same bytes at line 2929 before the ordinary readiness checks. This repeats parsing and Claude key resolution without a new observation. Keep the independent checks for fresh captures.
