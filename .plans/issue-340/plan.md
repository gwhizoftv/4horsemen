# Issue 340 — Copy a browser terminal drag on release

## Exact File List to be changed or deleted

- `templates/xterm/client.js` — handle OSC 52 and manage selection, retry and feedback per view.
- `test/xtermDaemon.test.ts` — exercise the page and the real browser terminal stream.
- `docs/coord-driver.md` — update “Browser views and attention” for local and remote viewing.

No deletions.

## Exact file list to be created

None. The current client and test fixtures cover both ends of the interaction.

## Reuse and Scope

1. Extend each entry in `views` beside `term.open(panel)`, including the numeric Coord tab. Track a trusted unmodified primary mouse press, movement with the button held to a different terminal cell, and matching release inside that same terminal. Observe in capture phase before xterm forwards release. Never prevent mouse or wheel events. Require the selected, visible, focused, connected, verified live view throughout. Reset on new press, modifiers, outside release, cancellation, blur, visibility loss, `reveal` switch, verification loss or socket reset. Exclude native selections and clicks. Arm just that view for one OSC 52 for 500 ms from release using a monotonic deadline checked on receipt.
2. Register `term.parser.registerOscHandler(52, ...)` once per terminal. Always consume synchronously, with no read response. Recheck eligibility and spend the pending release on the first sequence. Accept only clipboard or default destination (`c;` or `;`) and nonempty canonical standard base64. Bound encoded length before decoding (1 MiB decoded maximum, check decoded length too). Reject queries, extra fields, bad padding, invalid UTF-8 and oversize input without changing memory or UI. Use atob, byte conversion, canonical round trip and fatal TextDecoder with BOM preservation. Preserve whitespace and line breaks. Catch decode errors locally.
3. Remember accepted text before starting clipboard work. Extend `term.onSelectionChange` so a nonempty local selection supersedes remembered text, clearing a selection alone never restores older text. Use live `getSelection()` first, then that view’s memory in `updateCopy` and `copy.onclick`. Keep memory across tab switches, clear on drop, revocation or finish. Never persist, log, echo or transmit clipboard content. Use a terminal-scoped trusted native copy event with clipboardData.setData and preventDefault only for remembered fallback when xterm has no selection. Leave xterm’s own copy path and all key input including Ctrl+C intact.
4. Invoke navigator.clipboard.writeText directly on acceptance and button activation. Preserve terminal focus on button use. Show Copied on success, actionable retry guidance on denial (⌘C on Mac or click Copy selection elsewhere), and restore Copy selection after a short timeout in either case. If the API is absent keep native copy available and explain the system copy fallback. Guard promises and timers by current view and attempt generation, invalidate on switch, new selection and teardown. Never re-enable closed UI.
5. Document disappearing tmux highlights, per-tab retry, application-owned drags, viewer clipboard via `coord remote`, and Option on Mac or Shift on Linux plus native copy when clipboard forwarding is off or blocked. Explain the trust limitation below. Preserve `linkedSessionOptions`, `noClipboard`, scoped terminal copying, local followConsole, owner bindings, mouse and server settings. No daemon changes, dependencies, new services or scheduling changes.

## Tests

Extend only `test/xtermDaemon.test.ts`. Run `pnpm exec vitest run --config vitest.config.ts test/xtermDaemon.test.ts` in full during implementation. Record any native skips explicitly.

- Lift the existing hidden-terminal test’s `page` VM fixture just enough to share it. Extend Element, Terminal and Socket doubles with event dispatch, parser callback, selection, clipboard spies, controlled clock and feedback timers separate from reconnects. Exercise a verified Codex drag and selected Coord drag with exact multiline é and 🚀, successful auto-write, one-shot consumption, temporary feedback, denied write followed by button and native copy retries, tab isolation, stale completion, local selection priority and unchanged interrupt delivery. Baseline lacks the handler and retry state.
- In the same VM use a table of negative inputs with fresh gestures where appropriate. Cover query, empty, bad destination/base64/UTF-8, over-limit, no gesture, click, modified drag, late, hidden, switched and disconnected cases. Assert consumption, no clipboard writes or replies, unchanged previous fallback and no storage leakage.
- Extend the manual scenario of “preserves the original panes and gates real PTY input” using its private TmuxRunner, TmuxController, nativePty, serve, requests and verified terminal socket. Accumulate binary frames across boundaries. With private server clipboard external and emacs keys, wait for sizing and known text in cat, locate rows via capture-pane, then send binary SGR press, motion and release as in test/tmux.test.ts drag, accounting for display columns. Assert decoded OSC 52 through BEL or ST equals selected text and pane_in_mode returns to 0. Feed the captured sequence to the VM handler after matching release and assert clipboard content so the combined check fails on baseline even though tmux already emits the bytes. Remove listener and use existing teardown. No direct copy command or additional server.
- Manually check Chrome and Safari locally and via coord remote on the viewing computer. Exercise Antigravity, Codex, Muse and Coord including scrollback, wheel, Unicode, subsequent work delivery, feedback expiry, denial and both retries. Check Grok, Claude and any supported Copilot, modified drags, Linux Ctrl+C, unrelated client copies, unsolicited agent output with forwarding on, forwarding off fallback, absence of browser pbcopy and unchanged terminal mode. Record unavailable environments as unverified.

## Alternatives Rejected

Host pbcopy targets the wrong machine remotely. Holding copy mode blocks work. Disabling mouse loses wheel support. Global bindings or clipboard settings affect unrelated clients. Agent-name lists would miss new tabs and changing application mouse modes.

## Risks and Mitigations

OSC 52 carries no authenticated sender. With set-clipboard on, agent output or another client’s identical sequence racing a real release can win the one-shot window. The requested gesture gate rejects unsolicited traffic outside it but cannot guarantee provenance inside it. Document this explicitly and recommend tmux’s external setting for filtering application requests. Absolute source isolation would require a trusted origin signal beyond the suggested browser-only protocol. Slow remote delivery may miss the deadline. Keep the deadline bounded and document modified drag as fallback. Browser permission rules may reject asynchronous writes, so retain text for a fresh user gesture.

## Conclusion

Use the existing tmux release and browser terminal stream for every eligible tab. The page owns clipboard access and retry state. Verify the wire gesture separately from browser permissions and report the remaining provenance limitation.
