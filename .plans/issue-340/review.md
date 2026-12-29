# Review of the plans for issue 340

Plans reviewed:

- codex: `6837f0fbe79a0e872eefd58b009a39007f23176b`
- claude (my own): `340efb5d5e9b62f4b80ab263a569325e5ab3fc90`
- antigravity: `a53dac521bad0f95ed8dfa33c4a750871a1deeba`

All three put the fix in `templates/xterm/client.js`, leave tmux and the daemon
alone, add no files or dependencies, and accept one OSC 52 after an owner's
drag. I agree with that design. The findings are about where each plan would
still lose or mishandle a copy.

**Evidence.** Before writing my plan I timed drags through the baseline daemon
with `node-pty`, a WebSocket client and tmux 3.6 on Linux. One run per size,
with motion reports 8 ms apart:

| Motion reports in the drag | Release to OSC 52 |
| --- | --- |
| 5 | 87 ms |
| 40 | 426 ms |
| 150 | 1442 ms |
| 400 | 3907 ms |

`enqueue` in `src/xtermDaemon.ts` verifies the view before each write, so motion
reports queue up and the release waits behind them. xterm.js statements below
come from reading the installed `@xterm/xterm` source. I ran no project tests
for this review and tried no real browser.

## Findings

### Codex

**C1. Blocking. Reuse and Scope 1: "one OSC 52 for 500 ms from release".**
- *Rule:* releasing a plain drag must copy the text, whatever its length.
- *Failure:* a drag with 150 motion reports got its OSC 52 after 1442 ms. The
  page has already closed the window, so it copies nothing and remembers
  nothing. ⌘C and the button fail too. Even 40 reports left only 74 ms, on a
  local connection. The plan treats this as a slow-network risk, but it happens
  locally.
- *Correction:* extend the window by the number of motion reports in the drag.

**C2. Blocking. Reuse and Scope 1: the release must be "inside that same
terminal", with "outside release" excluded.**
- *Rule:* a drag that tmux completes and copies must reach the clipboard.
- *Failure:* the owner drags past the edge of the panel and lets go. xterm.js
  listens for the release on the document and clamps the position to the
  terminal (`getMouseReportCoords`), so tmux receives the release and copies.
  The highlight disappears and the page ignores the text.
- *Correction:* require the press inside the terminal, but accept the release
  anywhere.

**C3. Minor. Reuse and Scope 2: "spend the pending release on the first
sequence", before validating it.**
- *Rule:* refused data must not cancel the owner's genuine copy.
- *Failure:* with `set-clipboard on`, a program's malformed OSC 52 arrives just
  after release. It uses up the window, and tmux's valid copy is then refused.
- *Correction:* close the window only when a copy is accepted.

**C4. Needs a browser check. Reuse and Scope 3: ⌘C relies only on a native
`copy` event.**
- *Rule:* ⌘C must copy the remembered text when nothing is selected.
- *Failure:* if a browser sends no `copy` event without a selection, ⌘C does
  nothing. That matters most in Safari, where the automatic write is also the
  most likely to be refused. I have not confirmed Safari's behavior. The
  plan's simulated page cannot show it either, because the test sends the event
  itself.
- *Correction:* handle ⌘C on `keydown`, as the other two plans do.

*Strengths:* the smallest file list. Its real-terminal check extends an existing
test and passes the captured sequence to the page, so the combined check fails
at the baseline. It states the OSC 52 sender limitation plainly.

### Antigravity

**A1. Blocking. Detailed design 2: `OSC52_WINDOW_MS = 1500`.**
- *Rule:* as in C1.
- *Failure:* 150 motion reports left 58 ms to spare, and 400 took 3907 ms, so a
  long multi-line drag is lost. The mitigation considers only SSH delay. The
  planned page test uses 1500 ms as the correct expiry, so it would lock the
  defect in.
- *Correction:* as in C1, with a page test for a long drag that arrives late.

**A2. Minor. Detailed design 2 and Risks: a plain press "leaves a prior
Option/Shift selection active", so call `term.clearSelection`.**
- *Rule:* added code should address behavior that exists.
- *Failure:* xterm.js 6.0.0 sends SGR mouse reports as user input, and
  `SelectionService` clears its selection on user input. The press has already
  cleared it, so the extra call and its test cover a case that does not occur.
  A simulated terminal that keeps the selection would test the wrong behavior.
- *Correction:* drop the call and that test step.

**A3. Minor. Detailed design 3: a `copy` listener in addition to the ⌘C key
handler.**
- *Rule:* make the smallest change that solves the issue.
- *Failure:* it adds a second copy path with its own feedback for **Edit →
  Copy** and for pages without `navigator.clipboard`. The issue asks for
  neither, and the page is served from `127.0.0.1`, where the API is available.
- *Correction:* keep only the key handler.

**A4. Minor. Tests 2: one new test with three agents, a claimed runner and
several copy paths.**
- *Rule:* use the least expensive fixture that covers the behavior.
- *Failure:* it repeats the daemon, registration and runner setup already in
  "preserves the original panes and gates real PTY input". It also repeats
  checks of tmux's own filtering, which this change does not touch. That is more
  slow, timing-sensitive test code to maintain.
- *Correction:* extend the existing test with one visible drag and one
  scrollback drag.

*Strengths:* it accepts releases outside the panel, handles double-clicks, keeps
the window open after refused data, clears the gesture on tab switch and
disconnect, and paces the simulated drag so tmux does not drop the copy.

### Claude (my own plan)

**L1. Should fix. Changes 1 and 2: the gate checks only that the tab is selected
when the data arrives.**
- *Rule:* a copy is accepted only for the owner's gesture in the current view.
- *Failure:* after a long drag the gate can stay open for up to 15 seconds. The
  owner switches tabs and back, or the terminal reconnects, and the old gate
  still accepts one OSC 52. With `set-clipboard on`, that could be the agent's.
- *Correction:* close the gate in `reveal` and when the view loses verification,
  as both peers do.

**L2. Should fix. Tests: the real tmux case "should already pass at the
baseline".**
- *Rule:* the action asks for tests that fail before the change and pass after.
- *Failure:* the case checks tmux alone. If the page's idea of the data differed
  from what tmux sends, both the tmux test and the page tests could still pass.
- *Correction:* use Codex's approach: extend the real-terminal test in
  `test/xtermDaemon.test.ts` and pass the captured data to the page. That also
  removes `test/tmux.test.ts` from the file list.

**L3. Minor. Changes 1: 2 seconds plus 50 ms per motion report.**
- *Rule:* accept a copy only just after the release.
- *Failure:* 40 motion reports allow 4 seconds when 426 ms was needed, which
  gives agent output more time than necessary if `set-clipboard` is `on`.
- *Correction:* keep the scaling, but choose the allowance after timing it on
  macOS.

## Conclusion

No plan is ready unchanged. The fixed windows in Codex (C1) and Antigravity (A1)
are the most serious problem, because ordinary long drags would copy nothing,
and Codex also drops releases outside the panel (C2).

I recommend my plan as the base, since its window grows with the drag and it
recognizes the gesture from the reports xterm.js actually sends to tmux. It
should first adopt closing the gate on tab switch and disconnect (L1), and
Codex's combined real-terminal and page test (L2).

None of the plans can tell tmux's copy from an agent's own OSC 52 inside the
open window when the owner has `set-clipboard on`. The documentation should say
so. Clipboard permission in Chrome and Safari still needs a check by hand.
