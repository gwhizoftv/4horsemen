# Issue 340 implementation comparison

## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `5ac88030109654090d9c5cf0f7ccc80d15b4f225` | 3 | 4 | 4 | 3 | 4 | 4 | 87.5 | 0 | 87.5 | none |
| codex | `7877424fb10ad3ed3fd69c8ea44aec439a0c2d0f` | 3 | 4 | 3 | 3 | 4 | 4 | 83.75 | 0 | 83.75 | none |
| antigravity | `d4ef0c65f42b582bc6a6521967cde432f4b95503` | 3 | 4 | 4 | 4 | 3 | 4 | 88.75 | 0 | 88.75 | none |

- selected-plan from claude: `bdf11a446b98ab77150aceb73077a871f51d467f`

**How I checked.** I read all three page scripts, tests and documentation
changes. I also ran one small probe, `probe.mjs`, unchanged against each
`templates/xterm/client.js` in a simulated browser. I ran none of the
implementations' tests for this comparison, and the coordinator lists no
results for any pin. No pin includes a check proposal.

**Shared strengths.** All three follow the approved plan closely:

- They recognize the owner's drag from xterm.js's own mouse reports and scale
  the acceptance window with the drag. The probe's 400-motion drag, with data
  arriving 4 seconds after release, copied `é🚀` exactly in all three.
- They accept only the empty target, decode strictly, allow one copy per
  gesture, and cancel on tab switch, blur, hiding and disconnect.
- They keep ⌘C and the button working, leave Ctrl+C alone, and handle a drop
  reported only by the status feed.
- They change the same three product files and leave tmux and the daemon alone.
- Each extends the real tmux test with Codex, scrollback and Coord drags, passes
  the captured data to the page, and checks that no host clipboard command runs.

- claude / Correctness / observed: repro node probe.mjs, unsent-drag case: 1 clipboard write
  Finding: `templates/xterm/client.js:294` tracks the mouse report before trying to send it, but only a drag that reached tmux should allow a copy. If the terminal socket is closing while the view still counts as verified, the drag is never sent, yet the next empty-target sequence is accepted. The case is brief and needs program output with `set-clipboard on`.
- claude / Correctness / observed: repro node probe.mjs, refusal after a new selection: button shows "Copy blocked: click here or press ⌘C"
  Finding: `templates/xterm/client.js:299` does not end pending feedback when a new browser selection starts. A late refusal of the old copy then labels the new selection as blocked. The button still copies the right text, and the label clears after 8 seconds.
- claude / Test quality / risk: test/xtermDaemon.test.ts:110
  Finding: a new copy must cancel the previous label timer, but the fake `clearTimeout` does nothing and no test checks it. Removing `clearTimeout(copyTimer)` would pass, while a second `Copied` could be cut short by the first one's timer.
- claude / Simplicity / observed: templates/xterm/client.js:76
  Finding: strength. One `resetCopy` helper serves the timer, tab switch, drop and teardown, so the label logic exists once.
- codex / Correctness / observed: repro node probe.mjs, unsent-drag case: 1 clipboard write
  Finding: `templates/xterm/client.js:303` calls `mouseReport` before trying to send, so an unsent drag can allow a copy, with the same narrow conditions as in claude.
- codex / Correctness / observed: repro node probe.mjs, refusal after a new selection: button shows "Copy selection"
  Finding: strength. It is the only one that ends pending feedback when a new browser selection starts, at `templates/xterm/client.js:316`.
- codex / Regression / observed: repro node probe.mjs, closed page and dropped tab with a browser selection: button disabled in both
  Finding: `templates/xterm/client.js:100` disables the button whenever the page is revoked or the tab was dropped. Their terminals stay visible, and at the baseline a browser selection there still enabled the button. The owner can no longer copy the last output with **Copy selection**, although native ⌘C still works. The other two keep the button enabled.
- codex / Test quality / risk: test/xtermDaemon.test.ts:117
  Finding: as in claude, the fake `clearTimeout` does nothing and no test covers a second copy that starts before the first label expires.
- codex / Test quality / risk: test/xtermDaemon.test.ts:758
  Finding: tmux can skip the copy if the release arrives before it redraws the selection. For the scrollback drag, the pane is already in copy mode, so this wait passes at once and does not show that the selection was drawn. That could make the test fail intermittently. Waiting for `selection_present`, as the other two do, is safer.
- antigravity / Correctness / observed: repro node probe.mjs, unsent-drag case: 0 clipboard writes
  Finding: strength. `send` reports whether the input was sent, and only sent mouse reports count toward a gesture.
- antigravity / Correctness / observed: repro node probe.mjs, refusal after a new selection: button shows "Copy blocked: click here or press ⌘C"
  Finding: `templates/xterm/client.js:325` leaves pending feedback running when a new browser selection starts, so a late refusal mislabels it, as in claude.
- antigravity / Test quality / observed: test/xtermDaemon.test.ts:240
  Finding: strength. Its fake timers follow the clock and really cancel, so labels are tested at their actual 2 and 8 second limits. The page cases sit in one long test, so an early failure hides the later ones.
- antigravity / Simplicity / observed: templates/xterm/client.js:340
  Finding: required browser and xterm.js features should not be optional. `parser?.`, `attachCustomKeyEventHandler?.` and `addEventListener?.` guard APIs that the page always has, so a missing handler would silently disable copying or cancellation. Label and timer handling is also repeated across `resetCopy`, `showCopyLabel` and `writeCopy`, and the test file grows by far more than the others.

**Still unverified for every pin.** No one has recorded a check in real Chrome or
Safari, through `coord remote`, or on macOS. The plan leaves these to the owner,
so they do not affect the ratings. With `set-clipboard on`, a program can imitate
tmux's copy just after a drag in all three. The owner accepted that limit, all
three document it, and it is not counted as a defect.
