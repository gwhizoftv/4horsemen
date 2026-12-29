# Issue 340: copy a plain drag in browser terminals

tmux already sends the dragged text to the browser as an OSC 52 sequence, and
the page drops it. The fix is to handle that sequence in
`templates/xterm/client.js`, but only as the result of the owner's own mouse
gesture. No daemon, tmux or setting change is needed.

## Exact File List to be changed or deleted

- `templates/xterm/client.js`: the behavior below.
- `test/xtermDaemon.test.ts`: page tests for accepted, refused, malformed and
  unsolicited data, the ⌘C and button fallbacks, and labels.
- `test/tmux.test.ts`: a real mouse drag through a browser link, checking the
  OSC 52 data the client receives.
- `docs/coord-driver.md`: "Browser views and attention", the paragraph that
  tells owners to hold Option or Shift.

Nothing is deleted.

### Evidence behind the design

Measured on Linux at the baseline with tmux 3.6, private servers and, for
timing, the real daemon, `node-pty` and a WebSocket client:

| Check | Result |
| --- | --- |
| Drag over `héllo🚀 ZZ` and part of the next line | `52;;<base64>` ending in BEL. Decodes to exactly that text. The selection field is **empty**, not `c`. Pane leaves copy mode. |
| Plain click | No OSC 52 |
| Double-click on a word | OSC 52 with the word |
| Program prints OSC 52, `set-clipboard external` / `on` | Not forwarded / forwarded as `52;c;...` |
| Delay from release to OSC 52, by motion reports in the drag | 5: 87 ms. 40: 426 ms. 150: 1442 ms. 400: 3907 ms. |
| Press, motion and release sent in one burst | tmux redraws and sends **no** OSC 52 |
| `@xterm/xterm` parser with a truncated sequence ended by ESC | The handler is still called, with the partial data |

The delay grows by about 10 ms per motion report because `enqueue` in
`src/xtermDaemon.ts` verifies the view before each write. A fixed window of
about one second would silently lose long drags, so the window must grow with
the drag.

### Changes in `client.js`

1. **Recognize the gesture from what xterm.js sends to tmux.** `term.onData`
   already receives the SGR mouse reports. Match
   `/^\x1b\[<(\d+);\d+;\d+([Mm])$/`, then still forward the data unchanged:
   - `0…M` (left press): close the gate, reset the motion count, and note
     whether the previous press was under 500 ms ago (a double-click).
   - `32…M` (left drag): count one motion.
   - `0…m` (left release): if there was motion or a double-click, forget the
     tab's remembered text and open the gate until
     `Date.now() + Math.min(15000, 2000 + 50 * motions)`.

   A plain click never opens the gate. Option and Shift drags do not either,
   because xterm.js handles them without sending reports.
2. **Handle OSC 52** with `term.parser.registerOscHandler(52, ...)`. Always
   return `true` and never send a reply. Accept only if all of these hold:
   - the view is `selected` and its gate is open;
   - the data is `<selection>;<base64>`, where the selection is empty or
     contains `c`;
   - the base64 is non-empty, at most 1 MiB (the daemon's own `MAX_QUEUE`),
     correctly padded and a multiple of four characters long;
   - `atob` and `new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })`
     both succeed and give non-empty text.

   This refuses `?`. Accepting closes the gate, so one gesture allows one
   copy. Refused data leaves the gate open for the genuine copy.
3. **Remember and write.** Store the text as `view.copied`, call `updateCopy`,
   and write it with one shared helper, `writeCopy(text)`, which calls
   `navigator.clipboard.writeText`. The text stays in page memory: not in
   `sessionStorage`, logs or socket messages.
4. **Confirm.** `writeCopy` shows `Copied` on the button for 2 seconds. On
   refusal it shows `Copy blocked: click here or press ⌘C` for 8 seconds. One
   timer restores `Copy selection`, and `reveal` restores it at once on a tab
   switch. This replaces the permanent `Use system copy`.
5. **Copy selection button.** Use `term.getSelection() || view.copied`.
   `updateCopy` enables the button when either exists.
6. **⌘C.** `term.attachCustomKeyEventHandler` acts only on a `keydown` with
   `metaKey`, no Ctrl, Alt or Shift, key `c`, no xterm.js selection and some
   remembered text. It calls `preventDefault()` and `writeCopy`, then returns
   `false`. Everything else returns `true`, so native ⌘C still copies an
   xterm.js selection and Ctrl+C still reaches the agent on every platform.
   The key press is a user gesture, so it also serves as the retry.
7. **Selection priority.** In `onSelectionChange`, a new xterm.js selection
   clears `view.copied`. An Option or Shift selection therefore wins, and older
   text does not return when that selection is cleared.

### Documentation

Say that releasing a plain drag copies the text and shows `Copied`, that ⌘C or
**Copy selection** copies it again, and what to do if the browser blocks it.
Keep the Option or Shift drag as the way to select in an agent that uses the
mouse itself, or when the owner has `set-clipboard off`.

## Exact file list to be created

None. Every change fits an existing file.

## Reuse and Scope

- **Page:** reuse `send`, `selected`, `reveal`, `updateCopy` and the existing
  button. The Coord tab is an ordinary entry in `views`, so it needs no special
  case.
- **xterm.js:** use its public parser, key and selection APIs. No dependency is
  added.
- **`test/xtermDaemon.test.ts`:** reuse the `page` fake in the "keeps a hidden
  terminal's banner" test. Lift it to module level and add the parser, key,
  selection, clipboard and timer members the new tests need.
- **`test/tmux.test.ts`:** reuse `realOwnerViews`, `slowShellTabs`, `pause` and
  `TmuxController` with kind `xterm`.

`src/tmux.ts`, `src/xtermDaemon.ts` and `index.html` stay unchanged, including
`noClipboard` and its #317 rule. Terminal mode, `followConsole`, agents' own
copying and #288 are out of scope. The issue's `scripts/remote-view.sh` is now
`coord remote`. It serves the page from `127.0.0.1` on the viewing computer, so
the clipboard API is available and writes there.

## Tests

**`test/tmux.test.ts`: one new case with real tmux.** Open an Antigravity
browser link with `realOwnerViews`. Its launcher prints scrollback, then lines
containing `é` and `🚀`. Capture the client's raw output with `pipe-pane` on the
outer PTY server. Set `assume-paste-time 0`, as the existing drag test does.

1. Send press and motion, wait for `pane_in_mode` to be 1, then send the
   release. The wait is required: a burst produces no OSC 52 (see the table).
2. Expect one OSC 52 whose decoded text is exactly the multi-line selection,
   and `pane_in_mode` back at 0.
3. Wheel into scrollback, drag there and expect that text.
4. Give the controller a file-writing clipboard command and expect the file
   never to appear. This shows no `pbcopy` path runs.

This case protects the tmux behavior the page relies on. It should already pass
at the baseline, because the defect is in the page.

**`test/xtermDaemon.test.ts`: new page cases that fail at the baseline.**

1. *Accepted:* a drag then `;<base64>` in an agent tab and in the Coord tab
   writes the exact text once and shows `Copied`, and the label then resets.
   ⌘C and the button each write it again. A 400-motion drag is still accepted
   4 seconds after release, using a controlled clock.
2. *Ignored* (table-driven): no gesture, a plain click, an unselected tab, an
   expired gate, a second sequence after one release, `?`, empty, bad base64,
   truncated base64, invalid UTF-8 and oversized data. Each writes nothing and
   sends nothing to the socket.
3. *Priority and keys:* an xterm.js selection beats and clears remembered text,
   and Ctrl+C is left to xterm.js.
4. *Refused write:* the page shows the blocked message, ⌘C and the button
   retry, and the label resets.

The implementer runs both changed files in full:

```sh
pnpm exec vitest run --config vitest.config.ts test/xtermDaemon.test.ts
pnpm exec vitest run --config vitest.config.ts test/tmux.test.ts
```

**By hand, by the owner before release.** In Chrome and Safari, locally and
through `coord remote`: drag in the Antigravity, Codex, Muse and Coord tabs;
drag in Grok and Claude; Option or Shift drag; ⌘C; the button; the wheel; and
Ctrl+C. No automated check here covers a real browser's clipboard permission,
so report these as not run until someone does them.

## Alternatives Rejected

- **A fixed one-second window:** loses real copies, as measured above.
- **Accepting any OSC 52 in the selected tab:** with `set-clipboard on`, agent
  output could replace the clipboard at any time.
- **DOM `mouseup` listeners:** they would have to work out separately whether
  xterm.js or tmux owned the drag. The mouse reports already answer that.
- **Starting a `ClipboardItem` write on release with a promise for the text:**
  could avoid Safari's refusal, but leaves a write pending after drags in Grok
  and Claude, which copy for themselves. The issue accepts a click or key press
  as the retry.
- **Merging motion reports in the daemon to cut the delay:** changes the
  verified input queue for every agent, which this issue does not need.
- **Letting the daemon confirm that tmux made the copy:** adds a protocol
  message and more tmux calls. See the first risk for what this leaves open.
- **The approaches the issue rules out:** `pbcopy` for browser links, staying
  in copy mode, turning off tmux's mouse support and changing key bindings.

## Risks and Mitigations

- **Agent output during an open gate.** OSC 52 does not say who produced it. If
  the owner has `set-clipboard on`, an agent that prints one in the seconds
  after the owner's drag in that same tab could have it accepted. The gate
  limits this to one copy, in the selected tab, after a drag or double-click.
  `Copied` makes it visible. With tmux's default, such output never arrives.
- **Slower machines.** The window allows 50 ms per motion against about 10 ms
  measured on Linux. macOS was not measured. If the window is missed, nothing
  is copied, no `Copied` appears, and the owner can drag again.
- **Browser refusal.** Safari is expected to refuse a write that is not directly
  inside a click or key press. The message, ⌘C and button cover this.
- **Dropped or cut-off copies.** tmux can skip the sequence while a redraw is
  pending. Strict decoding rejects most truncated data, but not a cut that
  happens to leave valid base64 and UTF-8. No truncation was seen in normal
  copies of up to 300 KB.
- **Very large copies.** Above 1 MiB of base64 the page ignores the data
  without confirming it. The daemon may already close a view with that much
  output queued.
- **`set-clipboard off`.** tmux sends nothing, so the documentation points to
  the Option or Shift drag.

## Conclusion

Change one page script, extend two test files and update one documentation
section. The page copies text only after the owner's own drag or double-click,
confirms it, and keeps it available to ⌘C and the button. The acceptance window
grows with the drag, because a fixed short one would fail on long selections.
