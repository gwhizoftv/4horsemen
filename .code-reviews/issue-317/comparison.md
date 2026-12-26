## Comparison

Judged against issue #317 and the bound selected Codex plan. Coordinator recorded-check results were not listed for these pins. No product suite was run for this comparison. Live macOS and Ubuntu desktop checks, real Claude and Codex permission dialogs, and skipped PTY cases remain unverified; missing results are not a pass. All three pins stayed inside the approved product map.

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| grok | `348be226aa775a06791b3e4475cffe686a010d6d` | 2 | 3 | 3 | 2 | 3 | 4 | 63.75 | 0 | 63.75 | none |
| codex | `da129a28b86e8556fd055a31c560f398e6558899` | 4 | 4 | 3 | 3 | 4 | 4 | 92.5 | 0 | 92.5 | none |
| claude | `eac339d5efc26a45179e3d024d6576177a7a99a0` | 4 | 4 | 4 | 3 | 3 | 4 | 93.75 | 0 | 93.75 | none |

- selected-plan from codex: `6d14c5c567d9845235a1d80917a6b9b2d2f4400d`

- grok / Correctness / observed: src/tmux.ts:1456
  Finding: Page registration must resolve fonts from the frozen start snapshot or saved workspace settings. `prepareXtermPage` calls `resolveOwnerUi()` with no frozen or saved fonts, so a workspace `fontFamily` or `fontSize` is ignored and every agent without an override is shown the built-in monospace 16 defaults. A focused test can register a page after starting with `ownerUi: { kind: "xterm", fontFamily: "Menlo", fontSize: 18 }` and assert the registration appearance.
- grok / Correctness / observed: src/tmux.ts:1448
  Finding: A browser registration must bind `issueSessionId` and `createdAt`, and reconnect or poll must fail closed when that start identity changes. `prepareXtermPage` omits both fields, so the daemon stores nulls at `src/xtermDaemon.ts:401`, and the two-second status poll at `src/xtermDaemon.ts:363` never rechecks start identity. After wipe and reuse of the same issue number, a lingering page can keep sampling and attaching against the replacement start.
- grok / Correctness / observed: src/xtermDaemon.ts:171
  Finding: Viewer verification must match PTY PID and TTY to the bound link, session ID, group and window, and window recovery may select only while that client is the sole occupant and the `if-shell` guard includes client identity. `verifyViewer` stores TTY but accepts a PID match with link, group and window only. `recoverWindow` at `src/xtermDaemon.ts:201` guards session ID, group and `session_attached=1` without `client_pid` or `client_tty`. `attachViewer` at `src/xtermDaemon.ts:219` creates the xterm link itself and does not require sole occupancy before attach. A second occupant or a replaced TTY can therefore keep a verified viewer, and recovery can select a window the daemon does not exclusively own.
- grok / Correctness / observed: src/ownerAttention.ts:145
  Finding: Attention must use coordinator quota and hold evidence first, and unavailable quota evidence must render unknown rather than a fabricated working or idle state. Live sampling in `src/xtermDaemon.ts:284` and `sampleIssueAttention` at `src/ownerAttention.ts:232` never set `holdReasons`, `harnessGone` or `quotaUnknown`, and projection reads exhaustion only from pane text. A bound Codex agent whose quota read failed can still show working or idle, and a current `harness-gone` hold does not produce gone unless the pane sample is already dead.
- grok / Coverage / observed: src/xtermOwnerUi.ts:185
  Finding: macOS helper repair must run only on node-pty 1.1.0's owned regular helper inside the resolved package. `repairNodePtyHelper` copies and chmods a discovered `spawn-helper` without checking package version or file uid, so a different node-pty layout or a helper owned by another user can still be rewritten.
- grok / Regression / risk: src/xtermDaemon.ts:223
  Finding: Opening or repairing sessions must never move an occupied client or adopt an unverified occupant, and reconnect must recreate only missing links through the existing controller. The daemon `attachViewer` path runs `new-session` and `select-window` on the xterm link without the controller's occupied-link protection. A foreign client already on `coord-N-_xterm-<agent>` can be joined or have its window moved when the page attaches.
- grok / Test quality / observed: test/xtermDaemon.test.ts:50
  Finding: The daemon suite must exercise PTY attach, window recovery, reconnect, last-link destruction and page protocol at the real boundary. The file contains two HTTP cases covering pidfile mode, Host, token, launch-code exchange, replay and expiry, and never opens a WebSocket, spawns a PTY, or switches a browser window. Those tests would still pass if recovery selected the wrong window or input reached another agent.
- grok / Simplicity / observed: src/xtermDaemon.ts:219
  Finding: The daemon should reuse `TmuxController` attach, verify and recovery rather than a second tmux client path. Grok's daemon lists clients, creates links and selects windows itself, while `src/tmux.ts` already owns viewer links, clipboard masking and attach verification. The duplicate path is where TTY, sole-occupant and occupied-link checks were dropped.
- grok / Scope / observed: src/tmux.ts:658
  Finding: The pin stays on the approved owner-view map and delivers the issue's separate `_xterm-` and `_fallback-` links, printed fallback with `-S`, clipboard masking, loopback daemon, 0600 pidfile, one-use launch code, seven-state chips, permission observations outside lifecycle revision, and wipe capture of frozen owner UI.
- grok / Test quality / observed: test/ownerAttention.test.ts:56
  Finding: Attention tests cover the seven states, a single question count, failed inspection as unknown, and Stop, StopFailure, SessionEnd, Interrupt and `waitReportedAt` boundaries. They do not drive live daemon sampling, so the unused quota and hold fields are not caught.

- codex / Correctness / observed: src/tmux.ts:1035
  Finding: Browser verification and recovery match TTY, PID, link, group, window and pane, require a sole occupant, and include client identity in the recovery `if-shell`. `src/xtermDaemon.ts:218` rechecks start identity, roster and primary on every poll, and `src/xtermOwnerUi.ts:161` registers frozen settings plus start identity. Helper repair at `src/xtermOwnerUi.ts:48` pins node-pty 1.1.0, uid and a non-symlink path.
- codex / Regression / observed: src/cli.ts:1801
  Finding: Installed doctor must keep existing findings and exit behavior, and the same xterm check must appear in installed xterm reports. When `--owner-ui` is set, doctor prints only `xtermReport` and returns 0 before workspace location. An installed workspace with broken wiring then reports success if the owner uses the documented `coord doctor --owner-ui xterm` command. Installed doctor without the flag still includes the xterm report at `src/doctor.ts:551`.
- codex / Test quality / observed: test/xtermDaemon.test.ts:209
  Finding: The daemon suite covers auth, banner handling and a real two-PTY window-switch that discards rejected input and reattaches to the original panes. The real case skips when node-pty or tmux cannot start, and `test/ownerAttention.test.ts` is 69 lines and does not table-test unavailable quota reads. Live desktop permission dialogs were not recorded for this pin.
- codex / Simplicity / observed: src/xtermDaemon.ts:170
  Finding: The daemon reuses `TmuxController` with kind xterm and `checkBrowserView`, and `src/ownerAttention.ts` projects the seven states in 104 lines without a second pane detector.
- codex / Scope / observed: src/tmux.ts:637
  Finding: The pin stays inside the approved map. Xterm links use `_xterm-`, printed non-terminal fallback remaps to `_fallback-`, and clipboard grants stay off those links.

- claude / Correctness / observed: src/tmux.ts:1286
  Finding: `reselectOwnWindow` selects only while the registered client TTY is the sole occupant, `ownerClient` at `src/tmux.ts:1274` binds PID, TTY and window, and `observePane` at `src/tmux.ts:1303` distinguishes a dead pane from an unavailable read. `src/xtermDaemon.ts:404` revokes the page when start identity or primary identity changes, and input stays gated until the viewer is verified.
- claude / Coverage / observed: src/cli.ts:1810
  Finding: Standalone `coord doctor --owner-ui xterm` runs before install when no workspace is located, and an installed workspace continues into the full doctor report. Helper repair at `src/xtermOwnerUi.ts:192` pins 1.1.0, uid and package path. Attention reads holds and failed quota resources, and wipe captures `issueOwnerUi` before runtime removal at `src/wipeIssue.ts:243`.
- claude / Test quality / observed: test/xtermDaemon.test.ts:636
  Finding: The daemon suite covers page open, auth, recovery, foreign occupants, helper repair and a real PTY window-switch. The real case is skipped when tmux or node-pty is unavailable, and the plan's macOS, Ubuntu and live permission-dialog checks were not recorded for this pin.
- claude / Simplicity / observed: src/xtermDaemon.ts:1
  Finding: The implementation reuses `TmuxController` for open, verify and recovery, but the daemon, owner-UI adapter and tests are the largest of the three pins at 723, 436 and 915 lines. The extra size is maintainable and stays on the approved paths.
- claude / Scope / observed: src/tmux.ts:675
  Finding: The pin stays inside the approved map, keeps terminal, xterm and fallback links distinct, and prints xterm fallback on the fallback viewer with the bound socket.
