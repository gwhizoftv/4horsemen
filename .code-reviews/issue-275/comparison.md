## Comparison

I recommend Codex as the starting point for revision, followed by Antigravity and Claude. All three handle the reported copy-then-switch sequence. All three can still send a pending control selection to the clipboard through an explicitly targeted copy.

| Implementation | Bound product commit |
| --- | --- |
| Codex | `0df888ecbd197f48257fe4b29d69a378c2b36c97` |
| Antigravity | `7b38aaa0037e0d299a883412f88a27b6a62b7931` |
| Claude | `1b638c3f7f5b697a6ee8792b6719eb2750a16507` |

### Findings

1. `src/tmux.ts:562` (Codex), `src/tmux.ts:565` (Antigravity), `src/tmux.ts:563` (Claude). Permission must follow the selection's source window. Begin a selection in `linked:control`, switch to Muse **before** finishing, then run `send-keys -t linked:control -X copy-pipe-and-cancel`. The job inherits Muse's session grant. With each hook configuration both the tmux buffer and the clipboard file contained `testcontrol`. Finishing **before** switching preserved the sentinel in all three. A regression test should check both orders after the delayed job completes.

2. `src/tmux.ts:584` (Claude). Entering copy mode in a background agent must leave a visible control selection blocked. With control still visible, I started its selection, ran `copy-mode -t linked:muse`, then finished the control copy. The marker alone granted clipboard access and the file received `testcontrol`. Codex and Antigravity also check `window_active` and preserved the sentinel.

3. `src/tmux.ts:603` (Claude). Repair must preserve existing local hook entries. With an owner entry at index 42 in each of the three arrays, unindexed installation removed all three entries. Codex and Antigravity retained them using slots 275 and 99 respectively.

4. `test/tmux.test.ts:1861` and `test/tmux.test.ts:1897` (Antigravity). The gesture's endpoint must match the fixture's selection mode. With `VISUAL=vim EDITOR=vim` the same drag over `AA muse-drag-selection ZZ` copied 20 bytes including the following space. The assertion expects 19. With emacs mode it copied exactly 19.

### Scope and coverage

All three stay within the amended three-file map, reuse the session and window option builders, scoped copy command and isolated tmux fixture, and update the stale prompt assertion in `test/runLoop.test.ts:2545`. No new product files, dependencies or unrelated refactors. Each uses a second private tmux server as a PTY, exercises real drags in seven linked sessions, checks scrollback and wheel exit, and waits for delayed control jobs. Each preserves the server key tables and an existing owner copy command.

- **Codex** batches linked-session repair in one runner call, shares the agent list and pins the editor mode. Its first Muse drag runs through the actual attach command after repairing the other six links (`test/tmux.test.ts:1891–1904`). It also checks the reverse switch after a successful agent copy. Its whole-line gestures give weaker boundary coverage.
- **Antigravity** has the strongest substring checks and exercises a global grant on primary control. It repeats the grant and revoke commands and uses separate repair calls. `ensureSession` runs before the first Muse drag, so repair can mask an attach defect (`test/tmux.test.ts:1941–1966`).
- **Claude** reuses the grant and revoke strings and covers both switch directions. Its fresh check substitutes a detached session and removes destruction on detach, then repairs Muse before testing gestures (`test/tmux.test.ts:1911–1945`). Reattaching the PTY for every agent adds setup.

### Evidence and limits

I replayed the hook commands on private tmux 3.7b sockets with a file sink and used a PTY for the selection-mode check. The wheel tests cover normal screen history. In a separate PTY probe with stock bindings, an alternate-screen app without mouse tracking received neither wheel event and tmux stayed out of copy mode. With tracking enabled the app received the drag. Scrolling and selection in interactive apps remain unverified by the seven plain-text fixtures.

The issue journal records successful product hook runs for all three agents after the amendment (`check:fast` events 192, 193, 207 and `test:e2e` events 198, 199, 211). These are advisory observations on staged indexes and push ranges. The action provided no coordinator final-suite result.
