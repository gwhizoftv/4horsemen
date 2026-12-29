# Issue 340: copy a plain drag in browser terminals

tmux already sends the dragged text to the browser as an OSC 52 sequence, and
the page drops it. The fix is to handle that sequence in
`templates/xterm/client.js`, but only as the result of the owner's own mouse
gesture. No daemon, tmux or setting change is needed.

## Exact File List to be changed or deleted

- `templates/xterm/client.js`: the behavior below.
- `test/xtermDaemon.test.ts`: page tests, and real mouse drags added to the
  existing PTY test.
- `docs/coord-driver.md`: "Browser views and attention", the paragraph that
  tells owners to hold Option or Shift.

Nothing is deleted.

### Evidence behind the design

Measured on Linux at the baseline with tmux 3.6, private servers and, for
timing, the real daemon, `node-pty` and a WebSocket client:

| Check | Result |
| --- | --- |
| Drag over `héllo🚀 ZZ` and part of the next line | `52;;<base64>` ending in BEL. Decodes to exactly that text. The selection field is **empty**. Pane leaves copy mode. |
| Plain click | No OSC 52 |
| Double-click on a word | OSC 52 with the word |
| Program prints OSC 52 with target `c`, `set-clipboard external` / `on` | Not forwarded / forwarded with the `c` |
| The same with an empty or invalid target | Not forwarded / forwarded as `52;;...`, identical in form to a real drag |
| Delay from release to OSC 52, by motion reports in the drag | 5: 87 ms. 40: 426 ms. 150: 1442 ms. 400: 3907 ms. |
| Press, motion and release sent in one burst | tmux redraws and sends **no** OSC 52 |
| `@xterm/xterm` parser with a truncated sequence ended by ESC | The handler is still called, with the partial data |

The delay grows by about 10 ms per motion report because `enqueue` in
`src/xtermDaemon.ts` verifies the view before each write. The acceptance window
must therefore grow with the drag.

### Changes in `client.js`

1. **Recognize the gesture from what xterm.js sends to tmux.** `term.onData`
   already receives the SGR mouse reports. Match
   `/^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/`, then forward the data unchanged. The
   page holds one `gesture`, belonging to one view:
   - `0…M` (left press) in the selected, live view replaces any earlier
     gesture. It counts as a double-click only if the previous press was in the
     **same cell** and under 500 ms ago.
   - `32…M` (left drag) counts one motion, only if this view has a press.
   - `0…m` (left release) opens the gate, only if this view has a press and
     either motion or a double-click. The deadline is
     `performance.now() + Math.min(15000, 2000 + 50 * motions)`. Otherwise the
     gesture ends.

   A plain click, or two clicks in different places, never opens the gate.
   Option and Shift drags do not either, because xterm.js handles them without
   sending reports. A release outside the panel still counts, because xterm.js
   reports it and tmux copies.
2. **Cancel the gesture and gate** through one helper, `cancelGesture`, on:
   - `reveal`, window `blur` and `visibilitychange` when hidden;
   - `verify(false)` for that view, which covers its socket closing, and
     `feed.onclose`, which clears `verified` directly;
   - a drop of that view, revocation and finish;
   - a new xterm.js selection.

   A drop can arrive in two ways: as the terminal socket's close code, or as an
   ID in a status message (`feed.onmessage`) while that socket is still open.
   Both now go through one small helper, `drop(id)`. The first time it sees an
   ID, it adds it to `dropped`, cancels that view's gesture and clears its
   `copied` text. If the view is selected, it also ends pending feedback as in
   change 5 and calls `updateCopy`. Status messages repeat the list, so later
   calls do nothing, and other views keep their state.
3. **Handle OSC 52** with `term.parser.registerOscHandler(52, ...)`. Always
   return `true` and never send a reply. On receipt, accept only if all of these
   hold:
   - the gate is open for this view and its deadline has not passed;
   - the view is `selected` and `verified`, the page is `connected` and visible,
     and the view is not dropped, revoked or finished;
   - the data is `;<base64>`, with an **empty** selection field. This refuses
     `c`, every other target and extra fields;
   - the base64 is non-empty, at most 1 MiB (the daemon's own `MAX_QUEUE`),
     correctly padded and a multiple of four characters long. This refuses `?`;
   - `atob` and `new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })`
     both succeed and give non-empty text.

   Accepting closes the gate, so one gesture allows one copy. Refused data
   leaves it open for the genuine copy.
4. **Remember the text** as `view.copied`, in page memory only: never in
   `sessionStorage`, logs or socket messages. It stays until an accepted copy or
   a new xterm.js selection replaces it, or the view is dropped, revoked or
   finished. Releasing the mouse alone does not clear it.
5. **Write and confirm** through one helper, `writeCopy(text, manual)`. It does
   nothing for empty text, and calls `navigator.clipboard.writeText` before any
   `await`, so a click or key press still counts as the user gesture.

   | Outcome | Button shows | For |
   | --- | --- | --- |
   | Success | `Copied` | 2 seconds |
   | Automatic copy refused | `Copy blocked: click here or press ⌘C` | 8 seconds |
   | Click or ⌘C refused | `Use system copy` | 8 seconds |

   Each call takes the next attempt number. `reveal`, a drop of the selected
   view, revocation and finish also advance it, stop the timer and restore `Copy selection`. A result or timer
   from an older attempt changes nothing.
6. **Copy selection button.** Use `term.getSelection() || view.copied`.
   `updateCopy` enables the button when either exists and the page is not
   finished.
7. **⌘C.** `term.attachCustomKeyEventHandler` acts only on a `keydown` with
   `metaKey`, no Ctrl, Alt or Shift, key `c`, no xterm.js selection and some
   remembered text. It calls `preventDefault()` and `writeCopy`, then returns
   `false`. Everything else returns `true`, so native ⌘C still copies an
   xterm.js selection and Ctrl+C still reaches the agent on every platform.
8. **Selection priority.** In `onSelectionChange`, a new non-empty xterm.js
   selection clears `view.copied` and cancels the gate, so a late copy cannot
   replace it. The other order needs no code. xterm.js sends mouse reports as
   user input, and its `SelectionService` clears its selection on user input, so
   the press that starts a plain drag has already removed an older selection.

### Documentation

- Releasing a plain drag copies the text and shows `Copied`. ⌘C or **Copy
  selection** copies it again. Say what to do if the browser blocks it.
- Hold Option or Shift to select in an agent that uses the mouse itself, or when
  the owner has `set-clipboard off`.
- With `set-clipboard on`, a program in the tab can imitate tmux's copy just
  after the owner's drag. tmux's default, `external`, blocks this.

## Exact file list to be created

None. Every change fits an existing file.

## Reuse and Scope

- **Page:** reuse `send`, `selected`, `reveal`, `verify`, `updateCopy` and the
  existing button. The Coord tab is an ordinary entry in `views`, so it needs no
  special case.
- **xterm.js:** use its public parser, key and selection APIs. No dependency is
  added.
- **`test/xtermDaemon.test.ts`:**
  - Lift the `page` fake out of the "keeps a hidden terminal's banner" test to
    module level. Add only the members the new tests need: parser, key,
    selection, clipboard, clock, timers and window events.
  - Extend the `console` scenario of "preserves the original panes and gates
    real PTY input". It already opens verified Codex and Coord terminals on a
    private tmux server.
  - Reuse `scopedCopyCommand` from `src/tmux.ts`.

`src/tmux.ts`, `src/xtermDaemon.ts` and `index.html` stay unchanged, including
the input queue and `noClipboard` with its #317 rule. Terminal mode,
`followConsole`, agents' own copying and #288 are out of scope. The issue's
`scripts/remote-view.sh` is now `coord remote`. It serves the page from
`127.0.0.1` on the viewing computer, so the clipboard API is available and
writes there.

## Tests

All tests join `test/xtermDaemon.test.ts`. Each new test, and the extended PTY
scenario, fails at the baseline because the page has no OSC 52 handler.

**Real drags, in the existing `console` scenario.** Set `mode-keys emacs` and a
`copy-command` built with `scopedCopyCommand` that writes a file. Collect binary
frames from the terminal sockets.

1. In the Codex tab, print scrollback, then lines with `é` and `🚀`. Send the
   press and motion, wait for `pane_in_mode` to be 1, then send the release. The
   wait is required: a burst produces no OSC 52.
2. Expect one OSC 52 that decodes to exactly the multi-line text, and
   `pane_in_mode` back at 0.
3. Wheel into scrollback, drag there and expect that text.
4. Drag once in the Coord tab and expect that text.
5. Pass each captured sequence to the page fake after the matching mouse
   reports, and expect the same text on its clipboard.
6. Expect the `copy-command` file never to appear, which shows that no `pbcopy`
   path runs.

**Page tests**, with a controlled clock:

1. *Accepted:* in an agent tab and the Coord tab, a drag then `;<base64>` writes
   the exact text once, including a leading U+FEFF, and shows `Copied`. The
   label then resets, and ⌘C and the button each write the text again. A
   400-motion drag is accepted when its data arrives 4 seconds after release. A
   double-click in one cell is accepted.
2. *Ignored* (table-driven): no gesture, a plain click, two quick clicks in
   different cells, a release without a press, an expired gate, a second
   sequence, `c`, other targets, `?`, empty, bad or truncated base64, invalid
   UTF-8 and oversized data. Each writes nothing, sends nothing to the socket
   and keeps the earlier remembered text.
3. *Program output during an open gate:* `c;<base64>` is refused, and the
   genuine copy that follows is still accepted. A second check records the known
   limit, which the owner has accepted: an empty-target sequence from a program
   is taken as the copy, because the page cannot tell it apart, and only one is
   taken per gesture.
4. *Cancelled:* after a release, each of these stops a late copy: switching tabs
   and back, blur, hiding the page, reconnecting, finishing, and a new xterm.js
   selection. *Drop reported only by the status feed*, with the socket still
   open: a late copy is ignored, the remembered text is gone, the button is
   disabled, and a write refused afterwards changes no label. Dropping an
   unselected view leaves the selected view's text and label alone.
5. *Priority and keys:* a new xterm.js selection beats and clears remembered
   text. A later plain drag, with the selection cleared as xterm.js does,
   replaces it. A drag with no output keeps the earlier text. Ctrl+C is left to
   xterm.js.
6. *Refused write:* the automatic and manual messages differ and both reset. ⌘C
   and the button can retry. A refusal that arrives after a tab switch changes
   no label.

The implementer runs the changed file in full:

```sh
pnpm exec vitest run --config vitest.config.ts test/xtermDaemon.test.ts
```

The PTY scenario skips itself without tmux or `node-pty`. Report a skip as a
skip, not a pass.

**By hand, by the owner before release.** In Chrome and Safari, locally and
through `coord remote`:

- drag in the Antigravity, Codex, Muse and Coord tabs, and in Grok and Claude;
- an Option or Shift drag, then a plain drag, then ⌘C and the button;
- the wheel and Ctrl+C;
- one long drag on macOS, to check the time allowance.

No automated check here covers a real browser, so report these as not run until
someone does them.

## Alternatives Rejected

- **A fixed acceptance window:** 500 ms or 1500 ms loses real copies, as
  measured above.
- **Accepting the `c` target:** tmux's own copies did not use it, and programs
  usually do.
- **Accepting any OSC 52 in the selected tab:** with `set-clipboard on`, agent
  output could replace the clipboard at any time.
- **Having tmux and the daemon confirm each copy:** this is the only way found
  to close the first risk below. It needs tmux and protocol changes in the
  verified input path, and no design for it is proven. The owner was offered it
  and chose the browser-only fix.
- **DOM mouse listeners:** they would have to work out separately whether
  xterm.js or tmux owned the drag. The mouse reports already answer that.
- **Calling `term.clearSelection()` on acceptance:** an older selection is
  already gone, and a newer one cancels the gate, so the call would never have
  anything to clear.
- **Starting a `ClipboardItem` write on release with a promise for the text:**
  could avoid Safari's refusal, but leaves a write pending after drags in Grok
  and Claude, which copy for themselves.
- **Merging motion reports in the daemon to cut the delay:** changes the
  verified input queue for every agent.
- **The approaches the issue rules out:** `pbcopy` for browser links, staying
  in copy mode, turning off tmux's mouse support and changing key bindings.

## Risks and Mitigations

- **Imitated copies, accepted by the owner.** OSC 52 does not say who produced
  it. With `set-clipboard on`, a program that sends an empty-target sequence in
  the 2 to 15 seconds after the owner's drag in that same tab looks the same as
  tmux. The gate limits this to one copy per gesture, in the active view, and
  `Copied` makes it visible. tmux's default, `external`, blocks it.

  On 2026-12-29 the owner was shown this test result and both options, and
  chose to accept the limit for this issue. The criterion that agent output
  never changes the clipboard "including with `set-clipboard on`" is therefore
  relaxed for that period only. It still holds with no gesture, after a plain
  click, in another tab, after the deadline and for the `c` target. The PR must
  state this.
- **Slower machines.** The window allows 50 ms per motion against about 10 ms
  measured on Linux. macOS was not measured. If the window is missed, no
  `Copied` appears and the owner can drag again.
- **Other tmux versions.** The empty target was observed on tmux 3.6. If another
  version sent a different one, the page would ignore the copy. The PTY scenario
  would catch that wherever it runs.
- **Browser refusal.** Safari is expected to refuse a write that is not directly
  inside a click or key press. The message, ⌘C and button cover this.
- **Dropped or cut-off copies.** tmux can skip the sequence while a redraw is
  pending. Strict decoding rejects most truncated data, but not a cut that
  happens to leave valid base64 and UTF-8. No truncation was seen in copies of
  up to 300 KB.
- **Very large copies.** Above 1 MiB of base64 the page ignores the data
  without confirming it. The daemon may already close a view with that much
  output queued.
- **`set-clipboard off`.** tmux sends nothing, so the documentation points to
  the Option or Shift drag.

## Conclusion

Change one page script, extend one test file and update one documentation
section. The page copies text only after the owner's own drag or double-click in
the active view, confirms it, and keeps it available to ⌘C and the button. The
owner has accepted one limit: with `set-clipboard on`, a program can imitate
tmux's copy just after a drag.

## Review Dispositions

This revises `b059fdb8f4081259f1df3b6e4694dacac62ea560`, which revised
`340efb5d5e9b62f4b80ab263a569325e5ab3fc90`. "Change" numbers refer to "Changes
in `client.js`". The plan ballots are at
`2b18d1e305f7e5040912eb4270da79984e523cd2` and the verification ballots at
`16c4a04d1214f7bfc72412f9c11f9690a1c34b3f`.

### Verification round 1

Antigravity and Claude approved with no changes. Codex asked for two:

| ID | Disposition |
| --- | --- |
| [verification-1:codex#1] | Resolved by the first route it offers, explicit owner resolution. A new test confirmed that the forgery works, the owner was asked, and they accepted the limit. Recorded in the first risk, with the decision's date and scope. Page test 3 covers the boundary, and the documentation states it. |
| [verification-1:codex#2] | Incorporated: the `drop(id)` helper in change 2 handles drops from the status feed and the socket alike, and change 5 ends pending feedback on a drop. Page test 4 covers a feed-only drop with a late refusal, and that other views are left alone. |

### Required changes

| ID | Disposition |
| --- | --- |
| [ballot:antigravity#1] | Incorporated: changes 2 and 3, including drops reported only by the status feed; page test 4. |
| [ballot:antigravity#2] | Incorporated: change 5, including drops; page tests 4 and 6. |
| [ballot:antigravity#3] | Incorporated: change 4; page tests 2 and 5. |
| [ballot:antigravity#4] | Part incorporated: a new xterm.js selection cancels the gate (changes 2 and 8; page test 4). `clearSelection()` rejected: the press that starts a plain drag already clears the old selection, and calling it late could erase a newer one, which [ballot:codex#4] forbids. Boundary: page test 5 covers both orders, and the by-hand check covers a real browser. |
| [ballot:antigravity#5] | Part incorporated: malformed targets are refused and the documentation states the risk. Accepting targets that contain `c` rejected in favor of the empty field only, as [ballot:claude#2] and [ballot:codex#3] ask. Page tests 2 and 3. |
| [ballot:antigravity#6] | Incorporated: "Real drags", steps 1 to 6. |
| [ballot:claude#1] | Incorporated: changes 2 and 3; page test 4. |
| [ballot:claude#2] | Incorporated: change 3; page test 3; documentation. |
| [ballot:claude#3] | Incorporated: change 4; page test 5. |
| [ballot:claude#4] | Incorporated: change 5; page test 6. |
| [ballot:claude#5] | Incorporated: "Real drags"; `test/tmux.test.ts` is off the file list. |
| [ballot:claude#6] | Incorporated: change 1; page test 1. |
| [ballot:claude#7] | Incorporated: change 5; page test 6. |
| [ballot:codex#1] | Incorporated: change 1 requires a matched press, motion and release, uses `performance.now()`, and requires the same cell for a double-click. Page tests 1 and 2. |
| [ballot:codex#2] | Incorporated: changes 2 and 3, including drops reported only by the status feed; page test 4. |
| [ballot:codex#3] | Incorporated: the empty target only (change 3), both program forms tested (page test 3) and the limit documented. For data the page cannot tell apart, the owner has explicitly accepted the limit: see the first risk. |
| [ballot:codex#4] | Incorporated: changes 4, 5 and 8; page tests 4 and 5. |
| [ballot:codex#5] | Incorporated: change 5, including drops; page tests 4 and 6. |
| [ballot:codex#6] | Incorporated: "Real drags"; `test/tmux.test.ts` is off the file list. |

### Review findings about this plan

**Codex, `ae39bbb146656a4c10e20fef82a4d34c568dba18`**

- Finding 1, program output during a pending release: see [ballot:codex#3].
- Finding 2, gate and feedback after leaving the view: incorporated in changes
  2, 3 and 5.
- Finding 3, an old selection hiding a newer drag: a newer selection cancels the
  gate. Clearing on acceptance is rejected, as under [ballot:antigravity#4].
- Findings 4 to 6 concern the other plans. This plan already scales the window
  and sets `ignoreBOM`. Finding 5's rule that a release must be inside the panel
  is not adopted, because tmux copies after an outside release too.

**Antigravity, `df006ff64c3a325a93ca6e4a4a16a6ec1cce2a44`**, Claude plan section

- Finding 1, an old selection hiding a newer drag: see
  [ballot:antigravity#4].
- Finding 2, clearing the text on release: incorporated in changes 4 and 5.
- Finding 3, a long gate that is never closed: incorporated in changes 2, 3
  and 5.
- Finding 4, repeated prompt and loose target: incorporated in changes 3 and 5,
  with the stricter empty target.
- Its finding on Codex's burst drag also applies to the new PTY steps, which
  wait for copy mode before the release.

**Claude, `b4ec1158c46606375ce92cb25da02cdde8a64207`**

- L1, closing the gate: incorporated in change 2.
- L2, a test that passes at the baseline: incorporated in "Real drags", step 5.
- L3, choosing the time allowance on macOS: deferred. No macOS machine was
  available for planning. The formula stays, a new gesture or leaving the view
  now ends the gate early, and the by-hand list includes a long macOS drag.
