# Implementation Plan — Issue #340: Browser Drag-to-Copy via OSC 52

## Exact File List to be changed or deleted

- `templates/xterm/client.js`: Add guarded OSC 52 clipboard handling, capture-phase mouse drag/release gating, per-tab in-memory copied text retention, `⌘C` / DOM `copy` / **Copy selection** integration with xterm selection priority, and auto-clearing confirmation / refusal button labels.
- `test/xtermDaemon.test.ts`: Extend the existing browser-client VM harness and add two focused tests: (1) a client handler test covering accepted, refused, malformed, oversized, read-query, unselected-tab, expired, and unsolicited OSC 52 data plus `⌘C` / `Ctrl+C` / Option-Shift priority; (2) a real private tmux server + real `node-pty` + `serve(...)` integration test sending SGR mouse press, drag, and release across `antigravity` (alternate screen + multi-line UTF-8 `é` / `🚀` + wheel check), `codex` (scrollback + agent-printed OSC 52), and `control` (**Coord** tab), asserting OSC 52 delivery, exit from copy mode, and zero `pbcopy` execution.
- `docs/coord-driver.md`: Update the `### Browser views and attention` section to describe plain drag-to-copy, button confirmation / refusal prompts, `⌘C` and **Copy selection** behavior (and `Ctrl+C` remaining an interrupt outside macOS), and when to use Option/Shift drag (mouse-capturing applications or `set-clipboard off`).

No files are deleted. No changes are needed in `src/tmux.ts`, `src/xtermDaemon.ts`, `src/xtermOwnerUi.ts`, `templates/xterm/index.html`, `templates/xterm/client.css`, or `package.json`:
- `src/tmux.ts` already configures `mouse on`, `history-limit 50000`, `noClipboard` (unsetting `COORD_COPY_TO_CLIPBOARD` so `scopedCopyCommand` never runs `pbcopy`), and `configureAntigravityWheel` (which preserves all root mouse drag bindings) on all `-_xterm-` links, including `coord-N-_xterm-control`, while keeping local `coord-N-control` untouched.
- `src/xtermDaemon.ts` already spawns attached tmux clients with `name: "xterm-256color"`, UTF-8 `LANG`/`LC_ALL`, stripped `COORD_COPY_TO_CLIPBOARD`, and raw binary forwarding (`encoding: null`), so tmux emits OSC 52 (`\x1b]52;;<base64>\x07`) on `copy-pipe-and-cancel` under its default `set-clipboard external` and built-in `xterm*:clipboard` terminal feature.
- `src/xtermOwnerUi.ts`'s `daemonBuild()` already hashes `templates/xterm/client.js` via `assets()`, so stale daemons recycle automatically after rebuilding.

## Exact file list to be created

None. All production, test, and documentation changes belong in the three existing files listed above.

## Reuse and Scope

### Existing code, APIs, and fixtures reused
- `templates/xterm/client.js`:
  - Reuses the existing `#copy` button (`byId("copy")`), per-tab `views` map (`view = { tab, panel, term, chip, verified, fit, connect, note }`), `selected` active-tab pointer, `reveal(id)`, `render()`, `updateCopy()`, `connected`/`revoked`/`finished`/`dropped` lifecycle guards, and `1048576` (1 MiB) payload bound convention.
  - Reuses built-in `@xterm/xterm` 6.0.0 APIs already loaded by the page: `term.parser.registerOscHandler(52, ...)`, `term.attachCustomKeyEventHandler(...)`, `term.hasSelection()`, `term.getSelection()`, `term.clearSelection()`, and `term.onSelectionChange(...)`.
  - Reuses standard browser APIs with zero new dependencies: `atob`, `TextDecoder("utf-8", { fatal: true })`, `navigator.clipboard.writeText`, and capture-phase DOM event listeners (`mousedown`, `mousemove`, `mouseup`, `copy`, `blur`, `visibilitychange`).
- `test/xtermDaemon.test.ts`:
  - Reuses the existing `runInNewContext` harness for `templates/xterm/client.js` (lines 48–153), extending its mock `Element`, `document`, `window`, `Terminal`, and timers while keeping the existing banner/alert/reconnect assertions intact.
  - Reuses the existing real-tmux + `nativePty(false)` + `serve(...)` + `requests(...)` + `fixture(...)` + `claimRunner(...)` + `TmuxController` + `scopedCopyCommand` helpers already imported or present in `test/xtermDaemon.test.ts` (and `scopedCopyCommand` from `../src/tmux.js`).
- `docs/coord-driver.md`:
  - Updates the existing `### Browser views and attention` paragraph in place.

### Detailed design (`templates/xterm/client.js`)
1. **Strict OSC 52 decoding (`decodeOsc52`):**
   - Split on the first `;` (`target` and `payload`). Require `target` to match `/^[cpqs0-7]*$/` and be either `""` (tmux's default emitted empty selection target `\x1b]52;;<base64>\x07`) or contain `"c"` (e.g., `c`, `cp`). Reject primary-only (`p`) or invalid targets.
   - Reject empty `payload`, clipboard read queries (`?`), oversized `payload` (`payload.length > 1048576`, 1 MiB base64 ≈ 768 KiB UTF-8, checked before decoding), non-multiples of 4, or anything failing `/^[A-Za-z0-9+/]+={0,2}$/`.
   - Base64-decode with `atob` into `Uint8Array`, then decode with `new TextDecoder("utf-8", { fatal: true })` so malformed UTF-8 byte sequences are rejected; return `null` on empty decoded text or any decode error.
   - Always return `true` from `term.parser.registerOscHandler(52, ...)` and never write anything back to `socket`, so clipboard reads (`?`) get no reply.
2. **Capture-phase mouse drag / release gating (`OSC52_WINDOW_MS = 1500`):**
   - Track `dragging` and one-shot `armed` state scoped to a specific `view`.
   - Attach `panel.addEventListener("mousedown", ..., true)` and `document.addEventListener("mousemove" | "mouseup", ..., true)` in the **capture phase** because `@xterm/xterm` calls `cancel(e)` / `stopPropagation()` in bubble-phase mouse handlers when mouse reporting is active. Listening on `document` for `mousemove`/`mouseup` ensures releasing the mouse outside `panel` still completes the drag.
   - Arming rules:
     - On `mousedown`: clear any prior gesture; start `dragging = { view, moved: event.detail >= 2, x: event.clientX, y: event.clientY }` only when `event.button === 0`, no modifier keys (`!altKey && !shiftKey && !ctrlKey && !metaKey`), `view === selected`, `!finished && !revoked && connected && !dropped.has(id) && view.verified`, and `(!view.note || view.note.hidden)`.
     - On `mousemove`: mark `dragging.moved = true` once `clientX !== dragging.x || clientY !== dragging.y`.
     - On `mouseup`: consume `dragging`; if `event.button === 0 && gesture.moved && gesture.view === selected && !finished && !revoked && connected && gesture.view.verified`, set `armed = { view: gesture.view, until: Date.now() + 1500 }`. (Plain single-clicks with `detail === 1` and no movement do not arm; double-clicks and triple-clicks with `detail >= 2` do arm; Option/Shift drags never arm.)
     - Clear `dragging` and `armed` on `reveal(id)`, `window.blur`, `document.visibilitychange` (`document.hidden`), `verify(false)`, `socket.onclose`, `revoked`, and `finished`.
   - In the OSC 52 handler: accept only when `text` is non-null, `view === selected`, `!finished && !revoked && connected && !dropped.has(id) && view.verified`, `document.hidden !== true`, and `armed && armed.view === view && Date.now() <= armed.until`. Immediately clear `armed = undefined` (one-shot per release).
   - Because xterm.js leaves a prior Option/Shift selection active when mouse reporting is enabled and an unmodified `mousedown` occurs, call `if (term.hasSelection()) term.clearSelection?.()` upon accepting a new plain-drag OSC 52 before storing `view.copied = text`.
3. **Per-tab remembered text, priority, `⌘C`, DOM `copy`, and button status:**
   - Store `view.copied = ""` strictly in memory on each `view` object (never logged, never written to `sessionStorage`, never sent to the daemon). Clear `view.copied` on `finished`.
   - `copySource()` returns `selected.term.hasSelection() ? selected.term.getSelection() : selected.copied` when `selected && !finished`, else `""`. xterm.js selection always takes priority over remembered drag text.
   - `term.onSelectionChange`: when `term.hasSelection()` becomes true (Option/Shift drag), clear `view.copied = ""` so the new selection replaces the older remembered drag text, then call `updateCopy()`.
   - `updateCopy()` sets `copy.disabled = !navigator.clipboard?.writeText || !copySource()`.
   - `writeClipboard(text, automatic)`: uses a monotonic `copySeq` counter and a single `copyTimer` to prevent stale async completions or stuck button labels:
     - Invokes `navigator.clipboard.writeText(text)` synchronously before the first `await` so Safari's user-gesture requirement is satisfied for clicks and `⌘C`.
     - On success: sets `copy.textContent = "Copied"` and schedules a 2000 ms timer to restore `"Copy selection"`.
     - On rejection: sets `copy.textContent = automatic ? "Copy blocked — press ⌘C or click" : "Use system copy"` and schedules a 5000 ms timer to restore `"Copy selection"` (fixing the stuck `"Use system copy"` label while keeping the button enabled so the owner can retry).
     - `reveal(id)` and `finished` reset `copyTimer`, bump `copySeq`, and restore `"Copy selection"`.
   - `copy.onclick`: reads `const text = copySource();`, returns if empty, calls `await writeClipboard(text, false)`, then refocuses `selected?.term.focus()`.
   - `term.attachCustomKeyEventHandler`: intercepts ONLY `event.type === "keydown" && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && (event.key === "c" || event.key === "C")` when `!finished && !term.hasSelection() && view.copied && navigator.clipboard?.writeText`, calling `event.preventDefault()`, `void writeClipboard(view.copied, false)`, and returning `false`. `Ctrl+C` (`ctrlKey: true, metaKey: false`) is never intercepted on any OS, and `⌘C` with an active xterm selection returns `true` so xterm.js handles it unchanged.
   - `panel.addEventListener("copy", ...)`: when `view === selected && !finished && !term.hasSelection() && view.copied && event.clipboardData`, sets `event.clipboardData.setData("text/plain", view.copied)`, calls `event.preventDefault()`, and flashes `"Copied"` (supporting browser menu **Edit → Copy** and environments without `navigator.clipboard`).

### Scope boundaries
- Out of scope: agents that handle mouse reporting themselves (Grok, Claude, Copilot), `--owner-ui terminal` / Muse #288, changing tmux server `set-clipboard` or key bindings, or enabling mouse on local `coord-N-control`.

## Tests

Add two focused tests to `test/xtermDaemon.test.ts` (no new test files; no Git repositories, remotes, or agent clones needed):

1. **Client OSC 52, mouse-gating, `⌘C`, refusal, and priority test (`test/xtermDaemon.test.ts`):**
   - Fails before the change because `templates/xterm/client.js` registers no OSC 52 handler, has no `⌘C` fallback, has no per-tab remembered copy state, and leaves `"Use system copy"` stuck on failure.
   - Exercises in the lightweight `runInNewContext` browser harness:
     - Plain drag (`mousedown` → `mousemove` → `mouseup`) + OSC 52 (`;<base64>` and `c;<base64>`) with multi-line UTF-8 text including `é` and `🚀` in an agent tab and the **Coord** (`control`) tab: verifies `navigator.clipboard.writeText` call, `"Copied"` confirmation and auto-reset to `"Copy selection"`, enabled **Copy selection** button, re-copying via both `⌘C` and **Copy selection**, double-click (`detail: 2`) copy, and per-tab isolation when switching tabs.
     - `Ctrl+C` passes through (`attachCustomKeyEventHandler` returns `true` and does not write to clipboard).
     - Option/Shift drag (`altKey`/`shiftKey`) does not arm OSC 52; active xterm selection takes priority over remembered text for both `⌘C` and **Copy selection** and clears older remembered text via `onSelectionChange`; a subsequent plain drag clears stale xterm selection and updates `view.copied`.
     - Browser refusal on automatic copy shows `"Copy blocked — press ⌘C or click"`, keeps **Copy selection** enabled, auto-resets if ignored, and succeeds on retry via `⌘C` or **Copy selection**; manual click refusal shows `"Use system copy"` and auto-resets to `"Copy selection"`.
     - Rejects unsolicited OSC 52 (no drag), single click without drag (`detail: 1`, no `mousemove`), OSC 52 after tab switch, OSC 52 on an unselected tab while another tab is armed, expired post-release window (`Date.now()` past 1500 ms), second OSC 52 after one-shot consumption, read queries (`c;?`, `;?`, asserting zero WebSocket reply), empty/wrong-target (`p;...`)/non-base64/bad-padding/invalid-UTF-8 (`c;/+8=`)/oversized (`> 1048576` chars) payloads.
     - Verifies copied text is never written to `sessionStorage` or sent over any WebSocket.
2. **Real tmux + real `node-pty` browser drag OSC 52 test (`test/xtermDaemon.test.ts`):**
   - Uses a private tmux server (`-L coord-osc52-${process.pid} -f /dev/null`), `scopedCopyCommand` pointing to a temp sentinel file, `TmuxController(..., "xterm")`, `serve(...)` with `nativePty(false)`, and real WebSocket views for `antigravity` (alternate screen `\x1b[?1049h` with `configureAntigravityWheel` and multi-line `é` / `🚀` output), `codex` (40+ lines of scrollback history), and `control` (**Coord** tab via `claimRunner`), skipping only when `tmux` or `node-pty` is unavailable (matching the existing `test/xtermDaemon.test.ts` convention).
   - Sends separate SGR mouse press, drag, and release binary frames over each WebSocket and asserts:
     - `antigravity` drag emits OSC 52 on `antigravity`'s WebSocket decoding to exact multi-line UTF-8 text with `é` and `🚀`, exits copy mode (`#{pane_in_mode}` is `"0"`), leaves the sentinel `copy-command` file untouched (no `pbcopy`), does not emit OSC 52 on `codex` or `control` WebSockets, and alternate-screen wheel input still reaches `antigravity`.
     - `codex` wheel-up into scrollback + drag + release emits OSC 52 with the scrollback text and exits copy mode (`#{pane_in_mode}` is `"0"`).
     - `control` (**Coord**) drag emits OSC 52 with the dragged `control` text and exits copy mode, while an out-of-band `control` copy does not deliver OSC 52 to agent WebSockets.
     - Direct agent-printed OSC 52 under default `set-clipboard external` does not reach the browser WebSocket.

### Planned verification command during implementation
- `pnpm vitest run --config vitest.config.ts test/xtermDaemon.test.ts` (runs the full changed test file in the local clone; coordinator owns any broader `pnpm check:fast` / `pnpm check` runs).
- Manual acceptance verification (outside automated CI): test in Chrome and Safari locally and via `coord remote` to confirm clipboard writes reach the viewing computer and browser refusal fallback works smoothly.

## Alternatives Rejected

1. **Re-enabling `pbcopy` / `COORD_COPY_TO_CLIPBOARD` on `-_xterm-` links:** Violates the #317 isolation rule and writes to the server's clipboard instead of the viewing computer's clipboard when using `coord remote`.
2. **Keeping tmux in copy mode after mouse release:** Coord refuses to send work to panes in copy mode, so a lingering selection would stall agents.
3. **Disabling tmux `mouse` on browser links or altering tmux server key bindings / `set-clipboard`:** Disabling mouse breaks wheel scrolling (#204); server-level key bindings and `set-clipboard` belong to the owner and affect unrelated sessions.
4. **Relying only on the DOM `copy` event for `⌘C`:** When xterm's hidden `<textarea>` has an empty DOM selection (`!term.hasSelection()`), Safari/WebKit often skips dispatching the DOM `copy` event on `⌘C`. Handling `⌘C` in `term.attachCustomKeyEventHandler` guarantees `navigator.clipboard.writeText` runs synchronously in the `keydown` user gesture on both Chrome and Safari, while the `panel` `copy` listener remains as a fallback for **Edit → Copy** and clipboard-API-less contexts.
5. **Attaching bubble-phase mouse listeners on `panel` or `window`:** `@xterm/xterm` calls `cancel(e)` / `stopPropagation()` when mouse reporting is active, which would swallow bubble-phase `mousedown`/`mouseup` events; capture-phase listeners on `panel` (`mousedown`) and `document` (`mousemove`/`mouseup`) avoid this reliably.
6. **Passing copied text through `xtermDaemon.ts` or storing it in `sessionStorage`:** Unnecessarily expands scope and leaks clipboard text to storage or the daemon; keeping `view.copied` strictly in browser page memory satisfies the privacy rule.

## Risks and Mitigations

- **High latency over `coord remote` SSH tunnels:** A too-short post-`mouseup` acceptance window could drop legitimate copies over slow links. *Mitigation:* Use a 1500 ms window (ample for SSH RTT) combined with one-shot consumption, active-tab checking, and clearing on tab switch / blur / next click so the window stays narrow in practice.
- **Safari rejecting `navigator.clipboard.writeText` from WebSocket `onmessage`:** Because OSC 52 arrives asynchronously over WebSocket after `mouseup`, Safari may treat transient user activation as expired. *Mitigation:* Always retain `view.copied` before attempting automatic copy, report the block clearly on `#copy` while keeping the button enabled, and invoke `navigator.clipboard.writeText` synchronously inside `copy.onclick` and `⌘C` `keydown` user gestures.
- **Stale Option/Shift xterm selection masking a later plain drag:** With tmux mouse reporting active, xterm's `SelectionService` ignores unmodified `mousedown` and leaves a prior Option/Shift selection active. *Mitigation:* Call `term.clearSelection?.()` when accepting a genuine plain-drag OSC 52 so `⌘C` and **Copy selection** immediately reflect the new drag.
- **Tmux emitting empty OSC 52 selection parameter (`;base64` instead of `c;base64`):** Verified directly against tmux 3.6 with `TERM=xterm-256color`; tmux emits `\x1b]52;;<base64>\x07`. *Mitigation:* Accept empty target `""` as well as valid target strings containing `"c"`, and verify against real tmux in the integration test.
- **Flaky burst-write mouse simulation in the tmux integration test:** Sending press, drag, and release in one PTY write can race tmux's copy-mode activation and suppress OSC 52. *Mitigation:* Send press, drag moves, and release as separate WebSocket binary frames with brief pacing, matching real browser input.
- **Breaking the existing `test/xtermDaemon.test.ts` VM test assertions:** The existing test stubs `setTimeout` without `clearTimeout` and asserts `retries.length === 0` after close. *Mitigation:* Only schedule `copyTimer` when a copy actually occurs, guard `clearTimeout`, and extend the mock harness cleanly without changing existing retry assertions.

## Conclusion

Handling OSC 52 directly in `templates/xterm/client.js` with capture-phase mouse-release gating, strict UTF-8/base64/size validation, per-tab in-memory retention, `⌘C` and **Copy selection** support, and auto-clearing status/refusal feedback solves browser drag-to-copy for Antigravity, Codex, Muse, **Coord**, and any other non-mouse-capturing terminal tab without touching `src/tmux.ts`, `src/xtermDaemon.ts`, or adding dependencies. Paired with focused unit and real-tmux/PTY integration tests in `test/xtermDaemon.test.ts` and the documentation update in `docs/coord-driver.md`, this is the smallest mechanically complete change that satisfies every acceptance criterion in Issue #340.
