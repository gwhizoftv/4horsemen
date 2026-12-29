# Plan Review — Issue #340

Reviewed bound plans:
- **codex** (`6837f0fbe79a0e872eefd58b009a39007f23176b`)
- **claude** (`340efb5d5e9b62f4b80ab263a569325e5ab3fc90`)
- **antigravity** (`a53dac521bad0f95ed8dfa33c4a750871a1deeba`)

## Findings

### Codex plan (`6837f0fbe79a0e872eefd58b009a39007f23176b`)

1. **Fixed 500 ms post-release acceptance window drops real multi-line drags**
   - **Plan claim / section:** `## Reuse and Scope`, item 1: *"Arm just that view for one OSC 52 for 500 ms from release using a monotonic deadline checked on receipt."*
   - **Rule:** Releasing a plain drag (including multi-line drags and remote drags over `coord remote`) must copy the selected text reliably (Issue #340: Requested behavior #1; Acceptance criteria #1 and #12).
   - **Concrete failure:** In `src/xtermDaemon.ts` (`enqueue`, lines 206–237), every incoming WebSocket binary frame is serialized behind `verify()` and `checkBrowserView()`, spawning multiple `tmux` processes (~10 ms per frame). A normal multi-line browser drag emits dozens to hundreds of SGR motion frames (`\x1b[<32;...M`) before the release frame (`\x1b[<0;...m`), so tmux does not even receive the release until 500 ms–4 s after DOM `mouseup` (longer still over `coord remote`). A fixed 500 ms deadline expires before tmux's OSC 52 returns, silently dropping legitimate multi-line drags.
   - **Smallest correction:** Scale the acceptance deadline with the number of mouse motion reports queued during the drag (for example, `Math.min(15000, 2000 + 50 * motions)`).

2. **Relying only on the DOM `copy` event breaks `⌘C` after plain drags in Safari**
   - **Plan claim / section:** `## Reuse and Scope`, item 3: *"Use a terminal-scoped trusted native copy event with clipboardData.setData and preventDefault only for remembered fallback when xterm has no selection. Leave xterm's own copy path and all key input including Ctrl+C intact."*
   - **Rule:** Pressing `⌘C` after a plain drag must copy the remembered text when xterm.js has no selection, and must work as a user-gesture retry when Safari refuses automatic copy (Issue #340: Requested behavior #3 and #5; Acceptance criteria #3, #10, and #12).
   - **Concrete failure:** When `term.hasSelection()` is false, xterm.js's hidden `<textarea>` has a collapsed/empty DOM selection. In Safari/WebKit, pressing `⌘C` with an empty DOM selection does not reliably fire the DOM `copy` event, whereas `keydown` (`metaKey: true`, `key: "c"`) always fires. Following this plan leaves `⌘C` doing nothing after plain drags in Safari—including right after Safari refuses the automatic WebSocket copy and the button asks the owner to press `⌘C`.
   - **Smallest correction:** Handle `⌘C` (`keydown`, `metaKey && !ctrlKey && !altKey && !shiftKey && (key === "c" || key === "C")`) in `term.attachCustomKeyEventHandler` when `!term.hasSelection() && view.copied`, calling `preventDefault()` and invoking `navigator.clipboard.writeText(view.copied)` synchronously inside the keydown gesture, while keeping `Ctrl+C` and native selection `⌘C` untouched.

3. **Resetting on outside release and rejecting multi-clicks drops valid tmux drags and word/line copies**
   - **Plan claim / section:** `## Reuse and Scope`, item 1: *"Track a trusted unmodified primary mouse press, movement with the button held to a different terminal cell, and matching release inside that same terminal. ... Reset on ... outside release ... Exclude native selections and clicks."*
   - **Rule:** Every copy that tmux emits for an owner's mouse selection in the active browser tab must be accepted, without dropping edge drags or double-/triple-click copies.
   - **Concrete failure:** `@xterm/xterm` attaches its active-mouse `mouseup` listener to `document`, so dragging to the edge of the terminal panel and releasing slightly outside the element still sends SGR mouse release to tmux, which copies the selection and emits OSC 52. Codex's plan resets on outside release and discards that OSC 52. Similarly, requiring movement to a different cell discards tmux's `DoubleClick1Pane` and `TripleClick1Pane` copies.
   - **Smallest correction:** Track release via `document`-level `mouseup` (or directly from xterm.js's outgoing SGR mouse reports in `term.onData`) and allow double-/triple-clicks as well as drags.

4. **Stale Option/Shift selection shadows subsequent plain drags**
   - **Plan claim / section:** `## Reuse and Scope`, item 3: *"Use live `getSelection()` first, then that view's memory in `updateCopy` and `copy.onclick`."* (with no clearing of xterm selection on plain drag).
   - **Rule:** After a plain drag, `⌘C` and **Copy selection** must copy the newly dragged text (Acceptance criterion #3).
   - **Concrete failure:** In `@xterm/xterm` 6.0.0 (`SelectionService.handleMouseDown`), when tmux mouse reporting is active (`!this._enabled`) and the owner performs an unmodified plain drag (`!shouldForceSelection(e)`), xterm returns early without clearing a prior Option/Shift selection. Because `getSelection()` remains non-empty with the old text and takes priority, `⌘C` and **Copy selection** keep copying the stale Option/Shift selection instead of the new plain drag.
   - **Smallest correction:** Call `term.clearSelection()` when accepting a new plain-drag OSC 52 before storing `view.copied`.

5. **Real-tmux test uses a single-burst drag pattern that suppresses OSC 52 and omits key acceptance paths**
   - **Plan claim / section:** `## Tests`, bullet 3: *"Extend the manual scenario of 'preserves the original panes and gates real PTY input' ... send binary SGR press, motion and release as in test/tmux.test.ts drag ... No direct copy command or additional server."*
   - **Rule:** The real-tmux integration test must reliably exercise the mouse press, drag, and release gesture and verify OSC 52 delivery, exit from copy mode, scrollback, **Coord** tab (`control`), and absence of `pbcopy`.
   - **Concrete failure:** `test/tmux.test.ts` (line 3410) writes SGR press, motion, and release in a single concatenated string. On tmux 3.6, sending press, motion, and release in one burst causes tmux to redraw without emitting OSC 52, so following that pattern fails to produce OSC 52. Extending only the `manual` scenario also omits `antigravity`'s alternate screen/wheel table, scrollback drag, the `control` (**Coord**) tab, and a `scopedCopyCommand` sentinel proving no `pbcopy` runs.
   - **Smallest correction:** Pace press/motion and release (waiting for `pane_in_mode === "1"` or separate frames) and cover `antigravity`/scrollback, `control`, and a `scopedCopyCommand` sentinel.

---

### Claude plan (`340efb5d5e9b62f4b80ab263a569325e5ab3fc90`)

1. **Stale Option/Shift xterm selection shadows later plain drags**
   - **Plan claim / section:** `### Changes in client.js`, items 5, 6, and 7: *"Copy selection button. Use `term.getSelection() || view.copied`."* / *"⌘C. `term.attachCustomKeyEventHandler` acts only on ... no xterm.js selection and some remembered text."* / *"In `onSelectionChange`, a new xterm.js selection clears `view.copied`."*
   - **Rule:** After a plain drag, `⌘C` and **Copy selection** must copy that newly dragged text (Acceptance criterion #3).
   - **Concrete failure:** When tmux mouse reporting is active, `@xterm/xterm` 6.0.0's `SelectionService.handleMouseDown` returns early on an unmodified mouse drag without clearing an existing Option/Shift selection. If the owner Option-drags `"old"` and then plain-drags `"new"`, tmux emits OSC 52 for `"new"` and `view.copied` becomes `"new"`, but `term.hasSelection()` remains `true` (`"old"`). Both **Copy selection** (`term.getSelection() || view.copied`) and `⌘C` (which defers whenever `term.hasSelection()` is true) then copy `"old"` instead of `"new"`.
   - **Smallest correction:** Call `term.clearSelection()` when accepting an OSC 52 copy (or on an unmodified left drag release) before updating `view.copied` and calling `updateCopy()`.

2. **Forgetting `view.copied` on `0…m` release before OSC 52 arrives breaks button state and wipes remembered text on non-copy drags**
   - **Plan claim / section:** `### Changes in client.js`, item 1: *"`0…m` (left release): if there was motion or a double-click, forget the tab's remembered text and open the gate until `Date.now() + Math.min(15000, 2000 + 50 * motions)`."*
   - **Rule:** The page must remember the last text copied in each tab until the next selection there, and **Copy selection** must not write empty text or lose remembered text when no new selection occurs (Requested behavior #3).
   - **Concrete failure:** Wiping `view.copied` immediately on `0…m` without calling `updateCopy()` leaves the **Copy selection** button enabled while `view.copied` is empty, so clicking it while OSC 52 is in flight (up to 1–4 s on long drags) writes an empty string to the clipboard. Even if `updateCopy()` is called, any accidental 1-cell trackpad micro-drag on empty space, a drag in Grok/Claude (where tmux emits no OSC 52), or a drag when `set-clipboard off` destroys the previously remembered copy even though no new selection was made.
   - **Smallest correction:** Keep `view.copied` intact until a new selection actually replaces it (either an accepted OSC 52 copy or a new xterm.js selection in `onSelectionChange`).

3. **Long open gate (up to 15 s) is never closed on tab switch, disconnect, unverified state, revoke/finish, or hidden page**
   - **Plan claim / section:** `### Changes in client.js`, items 1, 2, and 4 (gate lifecycle and `writeCopy` async updates).
   - **Rule:** Accept a copy only in the selected, live, verified tab just after the owner released the mouse there, and never let unsolicited agent output or stale async completions affect another tab or a closed/backgrounded page (Issue #340: Protect the owner's clipboard; Acceptance criteria #8 and #9).
   - **Concrete failure:** If the owner performs a drag that opens a 5–15 s gate (for example, in Grok/Claude or over empty text where no OSC 52 consumes the gate) and then switches tabs and switches back, backgrounds the browser tab, or the terminal socket disconnects/is revoked, the gate remains open on that view. Under `set-clipboard on`, an agent printing OSC 52 seconds later still satisfies `view === selected && gateOpen` and overwrites the owner's clipboard. Likewise, `writeCopy` has no generation counter, so an earlier slow `writeText` promise resolving or rejecting after a `reveal()` tab switch or a newer copy overwrites the active button label.
   - **Smallest correction:** Close/clear any open gate on `reveal(id)`, `verify(false)`, `socket.onclose`, `revoked`, `finished`, `dropped`, and `visibilitychange` (`document.hidden`); require `view.verified && !revoked && !finished && !document.hidden` in the OSC 52 handler; and guard `writeCopy`'s async `.then`/`.catch` with a monotonic sequence counter.

4. **Manual click/shortcut refusal reuses the automatic-refusal prompt and OSC 52 selection parameter allows arbitrary characters**
   - **Plan claim / section:** `### Changes in client.js`, item 2 (*"where the selection is empty or contains `c`"*) and item 4 (*"On refusal it shows `Copy blocked: click here or press ⌘C` for 8 seconds"*).
   - **Rule:** Reject malformed OSC 52 sequences strictly, and give accurate feedback when manual copy fails (Acceptance criteria #9 and #10).
   - **Concrete failure:** (a) Checking only `selection === "" || selection.includes("c")` accepts malformed non-OSC-52 targets such as `garbage_c;...`. (b) Showing `"Copy blocked: click here or press ⌘C"` when the owner *just clicked* **Copy selection** or pressed `⌘C` (and `navigator.clipboard` is missing or blocked even on user gesture) sends the user into a pointless retry loop instead of telling them to use system copy.
   - **Smallest correction:** Constrain selection targets to `/^[cpqs0-7]*$/` (empty or containing `c`), and differentiate automatic refusal (`"Copy blocked — press ⌘C or click"`) from manual-gesture refusal (`"Use system copy"`, still auto-clearing via timer).

---

### Antigravity plan (`a53dac521bad0f95ed8dfa33c4a750871a1deeba`)

1. **Fixed 1500 ms post-release acceptance window drops long multi-line drags**
   - **Plan claim / section:** `## Reuse and Scope`, item 2: *"`OSC52_WINDOW_MS = 1500`"*, setting `armed = { view: gesture.view, until: Date.now() + 1500 }`.
   - **Rule:** Releasing a plain drag (including long multi-line drags) must reliably copy the selected text (Acceptance criteria #1 and #12).
   - **Concrete failure:** Because `src/xtermDaemon.ts`'s `enqueue()` verifies every individual mouse motion frame through `tmux` before writing to the PTY (~10 ms/motion), drags with >150 motion reports take 1.5–4+ seconds from `mouseup` until tmux receives release and returns OSC 52. A fixed 1500 ms deadline expires before OSC 52 arrives, silently dropping long drags.
   - **Smallest correction:** Scale the acceptance deadline with queued motion count (as measured and proposed in Claude's plan: e.g., `Math.min(15000, 2000 + 50 * motions)`), combined with closing the gate on tab switch, disconnect, blur, visibility loss, and one-shot consumption.

---

### Scope, Reuse, New Files, and Focused Tests Evaluation

- **Scope:** All three plans stay strictly within Issue #340, preserve `src/tmux.ts` (`noClipboard`, `linkedSessionOptions`, `followConsole`, wheel tables, server `set-clipboard` and key bindings), keep `src/xtermDaemon.ts` and `templates/xterm/index.html` untouched, and add zero dependencies.
- **New files:** All three plans create zero new files.
- **Reuse:** All three plans reuse the existing `templates/xterm/client.js` structures (`views`, `selected`, `reveal`, `updateCopy`, `#copy`), `@xterm/xterm` public APIs, `docs/coord-driver.md`, and existing test fixtures. Notably, Claude's idea of observing SGR mouse reports directly in `term.onData` is cleaner than DOM mouse tracking because xterm.js has already resolved Option/Shift forcing and outside-panel releases, and it naturally counts queued motion frames for the scaled deadline—while Antigravity's and Codex's stricter lifecycle cleanup (`reveal`, `verify(false)`, `onclose`, `document.hidden`, `term.clearSelection()`, generation-guarded button feedback) prevents gate/label leaks across long windows.
- **Focused tests:** All three plans propose focused, inexpensive tests with no unnecessary Git repos/clones. Claude's real-tmux test in `test/tmux.test.ts` runs even without `node-pty` (via `realOwnerViews` + `pipe-pane`), whereas Antigravity's real-tmux test in `test/xtermDaemon.test.ts` also exercises `serve(...)` + `node-pty` + **Coord** (`control`) tab end-to-end; keeping the real-tmux drag test working cleanly with paced press/motion/release and covering `control`, scrollback, UTF-8 multi-line (`é`, `🚀`), and the `scopedCopyCommand` no-`pbcopy` check satisfies every test requirement.

## Conclusion

Claude's plan (`340efb5d5e9b62f4b80ab263a569325e5ab3fc90`) uncovered a critical baseline timing constraint in `src/xtermDaemon.ts` (per-motion verification queuing delays OSC 52 up to ~4 s on long drags) that exposes a concrete failure in the fixed deadlines of both Codex's plan (500 ms) and Antigravity's plan (1500 ms), and its `term.onData` SGR gesture tracking cleanly handles outside-panel releases and Option/Shift separation. However, Claude's plan needs four targeted fixes before approval: (1) call `term.clearSelection()` when accepting an OSC 52 copy so a stale Option/Shift selection does not shadow subsequent plain drags; (2) do not wipe `view.copied` on `0…m` before a new selection actually succeeds; (3) close open gates on tab switch (`reveal`), disconnect/`verify(false)`, `revoked`/`finished`/`dropped`, and `document.hidden`, and guard `writeCopy` async completions with a sequence counter; and (4) tighten OSC 52 selection-target validation (`/^[cpqs0-7]*$/`) and distinguish automatic vs manual clipboard refusal labels. Codex's plan has additional structural gaps (DOM `copy`-only `⌘C` failing in Safari, rejecting outside-panel releases and double-clicks, single-burst tmux drag test). Revising Claude's plan with those targeted fixes (or Antigravity's plan with Claude's motion-scaled `term.onData` gesture gate) will produce the cleanest, most reliable implementation.
