## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| antigravity | `82391a48310d4535eaedab028918dc2cc1c8714d` | 0 | 4 | 4 | 3 | 3 | 4 | 58.75 | 0 | 58.75 | Correctness |
| claude | `ca4e8cf0ba295be5569d08c54af87d8da26f024e` | 0 | 4 | 4 | 4 | 3 | 4 | 62.5 | 0 | 62.5 | Correctness |
| codex | `8a5cb98a1aa5e789bc679ab3882d53a9a2404d90` | 0 | 4 | 4 | 3 | 4 | 4 | 61.25 | 0 | 61.25 | Correctness |

- selected-plan from claude: `c944825e7615f9a405ddc68629f98ca493dbc654`
- approved-amendment-request from codex: `c4793cc9391239757dac3bcb65fb54a268807ad6`
- amendment-approval from codex: `b4e3938ba6a8280b48b36e4784c899f717883d27`
- amendment-approval from claude: `b4e3938ba6a8280b48b36e4784c899f717883d27`
- amendment-approval from antigravity: `b4e3938ba6a8280b48b36e4784c899f717883d27`

I read all three worktrees and ran the same small Node probe against each pinned src/tmux.ts, transpiled in memory with TypeScript and using the shared unchanged dependencies. The fake runner returned a live foreground process, repeated the specified capture and recorded the commands requested by TmuxController.nudge. These results demonstrate key selection, not a live vendor's response. No coordinator check results or check proposals were supplied. I ran no implementation test files for this comparison.

The draft case used action 11111111-2222-4333-8444-555555555555, path /a, two matching four-character rules around a single input row, three custom rows (team, main, 42%) and a visible bar cursor on the input. The row read “› private notes about 11111111-2222-4333-8444-555555555555 do not submit”. All three sent fresh text and Enter for the empty control and only Enter for an exact pending message with unknown shape. All three also sent only Enter for the private draft with a known shape. This violates issue 403's owner-draft safeguard even though the plan retained ID matching. I count this under correctness only.

- antigravity / Correctness / critical: src/tmux.ts:836
  Finding: Only a pending coordinator message may authorize Enter. With a known shape the ID substring suffices, so the draft case produced pending-prompt-submitted and Enter. An unboxed personal note followed immediately by a status row containing the ID also produced Enter.
  Repair: Use the complete expected message check already used at src/tmux.ts:3238 for known shapes too. Reject ambiguous continuations and exercise both drafts with no submission or reservation.
- claude / Correctness / critical: src/tmux.ts:727
  Finding: A boxed owner draft must remain unsent regardless of cursor shape. The draft case emitted Enter with both bar and missing shape. At src/tmux.ts:3115 the pending shortcut skips the unknown-mode guard. The unboxed personal note with a separate ID row correctly withheld Enter.
  Repair: Require the complete current message before submit-only delivery for both shapes. Test the private note and exact message as opposite controls.
- codex / Correctness / critical: src/tmux.ts:682
  Finding: An ID alone must never authorize submission of an owner draft. The draft case and the unboxed personal note followed by the ID both emitted Enter. The unknown-shape check at src/tmux.ts:3059 protected the boxed draft only when the shape was missing.
  Repair: Apply wholePromptPending to submit-only decisions regardless of shape, with a test for a quoted ID and a separate status ID.
- codex / Correctness / critical: src/tmux.ts:3075
  Finding: Explicit confirmations must veto ordinary Claude keys even on legacy layouts. With a visible default cursor on row zero and two rows “❯” and “Enter to confirm”, the box-only guard allowed literal text, Escape and Enter. With the exact message on row zero it allowed Escape and Enter. Both peers withheld all keys.
  Repair: Check the unboxed rows below the live marker for explicit confirmations before new and pending delivery. Preserve the isolated status marker exception.
- antigravity / Correctness / observed: src/tmux.ts:821
  Finding: A blank unboxed Claude marker cannot establish a pending prompt from later status text. With “❯” on row zero and renderNudgeText("/a", id) on row one, the probe emitted Escape and Enter without typing the action because startsWithActionPrompt concatenates both rows.
- claude / Correctness / observed: src/tmux.ts:712
  Finding: An unboxed pending message must start on the input row. The same blank Claude marker with the entire nudge only on row one produced Escape and Enter without typing the action. The Codex implementation sent fresh text in this control.
- antigravity / Correctness / observed: src/tmux.ts:840
  Finding: The pending helper must recognize a wrapped action ID. My pendingPromptInComposer probe split the UUID after character 18 across two focused Grok box rows and returned false because the side borders remained between halves. The separate exact delivery matcher does not use this helper.
- claude / Correctness / observed: src/tmux.ts:731
  Finding: Wrapped Grok IDs must survive removal of frame characters. The same split-UUID helper probe returned false because holdsActionId kept the borders. This result concerns the exported helper only.
- codex / Coverage / observed: src/tmux.ts:687
  Finding: The same wrapped-ID probe returned true. Removing the Grok frame on each row before joining preserved the ID.
- antigravity / Test quality / risk: test/tmux.test.ts:5050
  Finding: A real cursor-shape assertion needs a shape-capable tmux. The test checks installation only and polls for block, so older tmux installations that correctly report an empty shape will time out.
- codex / Test quality / risk: test/tmux.test.ts:3037
  Finding: The real capture test requires bar even on installations without shape support. It also captures immediately after writing the TTY, so a delayed repaint can fail the row assertion.
- claude / Test quality / observed: test/tmux.test.ts:3054
  Finding: The real capture test checks shape support before asserting the marker and verifies that history actually exceeds the capture limit.
- antigravity / Simplicity / risk: src/tmux.ts:3234
  Finding: The inline unknown-shape branch reparses the screen and repeats the cursor and dialog predicates from the surrounding guard. A future change to one copy can leave pending and fresh delivery interpreting the same capture differently.
- claude / Simplicity / risk: src/tmux.ts:304
  Finding: The dialog detector scans the entire normalized entry list again for each original row by object identity. Long custom tails incur quadratic work on repeated captures where a single pass over normalized entries suffices.

All three cover the six terminal vendors, leave OpenCode pull delivery and the existing Codex queue intact, and reuse the controller, composer helpers and runner fixtures. Each preserves the successful restart assertion at test/xtermDaemon.test.ts:1461 with the approved cursor correction. The product paths stay within the amended scope with no new dependencies or scheduling changes. The common cursor-shape requirement limits new automatic Codex typing on older tmux as expressly planned.

The six-vendor tables at antigravity test/tmux.test.ts:4641, claude test/tmux.test.ts:2299 and codex test/tmux.test.ts:4272 directly exercise hidden and multiline tails alongside drafts. The Copilot cases at lines 4958, 4502 and 4308 respectively check guarded Vim delivery and reservation timing. The shared focused Claude controls accepted “repo” followed by “❯ main” under an empty box and refused a boxed pending message above “Enter to confirm”. These focused checks preserve the distinction between a status marker and an explicit confirmation.
