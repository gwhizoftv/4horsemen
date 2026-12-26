## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| grok | `348be226aa775a06791b3e4475cffe686a010d6d` | 0 | 1 | 1 | 1 | 2 | 4 | 22.5 | 0 | 22.5 | Correctness |
| codex | `da129a28b86e8556fd055a31c560f398e6558899` | 2 | 3 | 2 | 3 | 3 | 4 | 63.75 | 0 | 63.75 | none |
| claude | `eac339d5efc26a45179e3d024d6576177a7a99a0` | 0 | 3 | 2 | 3 | 4 | 4 | 48.75 | 0 | 48.75 | Correctness |

- selected-plan from codex: `6d14c5c567d9845235a1d80917a6b9b2d2f4400d`

I reviewed the three exported trees against #317 and the selected plan. All three keep agents in tmux and limit product changes to the approved UI, lifecycle observation, setup, documentation and test files. The local xterm assets, fit addon, WebSocket library and optional node-pty serve the requested viewer. I found no unrelated refactor or change to the scheduling model.

I ran focused Node probes against the exported TypeScript using the installed dependencies. For routing, each daemon served a loopback manual page on a private tmux server with two `cat` panes in separate windows. I sent `before317` through the codex WebSocket and confirmed it reached %0. I then joined the other agent's pane into the same window, confirmed the client moved from %0 to %1 while the window stayed `codex:@0`, sent `after317` and checked both panes with `capture-pane`. No coordinator check results were supplied. Full suites, desktop browsers and live vendor sessions remain unverified here.

### Grok

- grok / Correctness / critical: repro tmux join-pane -s %1 -t %0 followed by WebSocket input delivered after317 to %1
  Finding: src/xtermDaemon.ts:509 must verify the original agent pane before forwarding input. The window name still matched after the join, so line 514 wrote the marker into the other agent's pane. Only %1 received it.
  Repair: Bind the original pane ID to the registration. Before every write and on recovery, verify that the registered client on the bound server still shows that pane. Gate on mismatch, discard pending bytes and re-enable only after verifying the original target. Cover a pane change within one window.
- grok / Correctness / observed: repro node --input-type=module invoking projectOwnerAttention returned working for both missing quota and a harness-gone hold
  Finding: src/ownerAttention.ts:146 must use correlated holds and quota evidence before acceptance. On a live quiet pane with an accepted, owed action, a configured binding with zero reads should yield unknown and a matching harness-gone hold should yield gone. The daemon at src/xtermDaemon.ts:284 supplies only capture and liveness, leaving the optional hold and quota flags unset.
- grok / Coverage / observed: src/tmux.ts:1456
  Finding: Workspace fonts must reach terminals without per-agent overrides. The backend passes only the viewer kind and root at src/terminal.ts:204, then registration resolves fresh defaults, dropping the configured family and size.
- grok / Coverage / observed: templates/xterm/client.js:57
  Finding: Unknowns must be separate from attention, and an issue-wide decision must alert once on entry. An unknown agent increments the urgent count and qualifies for notifications, while line 73 skips a question with no unique agent before notification.
- grok / Coverage / risk: src/xtermOwnerUi.ts:137
  Finding: The five-second fallback must be independent of launcher exit. A long-running xdg-open keeps the caller waiting for close before src/tmux.ts:1463 even starts the readiness timeout, delaying manual commands indefinitely.
- grok / Regression / observed: repro node --input-type=module issuing close with the manual title prefix left a live tmux client and acknowledged registration
  Finding: src/terminal.ts:228 must close the matching workspace's viewers before teardown. It passes the session string twice. The group registered at src/tmux.ts:1450 is the workspace ID, so the conjunction at src/xtermDaemon.ts:441 matched nothing even though close returned success.
- grok / Regression / observed: repro node --input-type=module closing the viewer and registering the same session again returned acknowledged with no tmux clients
  Finding: src/xtermDaemon.ts:403 must require a live page before reusing readiness. Closing the socket clears the PTY but leaves the acknowledgment set. The next attach can skip the browser at src/tmux.ts:1461 and create an invisible viewer.
- grok / Test quality / observed: test/xtermDaemon.test.ts:51
  Finding: Replay, expiry, file mode and host checks exercise a real HTTP listener. Neither case opens a terminal socket or drives the fake PTY. Both can pass with input forwarding removed. The reserved-link test at test/tmux.test.ts:2673 exercises the controller separately.
- grok / Simplicity / observed: src/xtermDaemon.ts:219
  Finding: Reconnect should reuse the existing controller's link preparation and cleanup. This separate has-session, new-session and select-window path bypasses the controller's occupancy and unused-link handling. Concurrent resize and ready messages at templates/xterm/client.js:124 can each begin preparation before a PTY is assigned.

### Codex

- codex / Correctness / observed: repro tmux join-pane -s %1 -t %0 followed by WebSocket input closed the viewer and neither pane received after317
  Finding: src/tmux.ts:1047 checks the active pane against the registered ID alongside the client PID, TTY, link and group. The original marker reached %0 before the change. The changed target failed closed.
- codex / Correctness / observed: repro node --input-type=module driving the client in a VM with two permission menus yielded banner counts 0, 1, 0, 1 and only one alert
  Finding: templates/xterm/client.js:89 must distinguish confirmed clearance from an unreadable sample. In manual mode a successfully captured plain prompt after approval projects to unknown at src/ownerAttention.ts:54. Retaining every episode for that agent suppresses notification for the next distinct command even though the menu visibly cleared.
- codex / Coverage / observed: repro node --input-type=module invoking ownerPaneFacts for four vendor fixtures missed the Muse menu
  Finding: src/tmux.ts:535 must cover the supported vendor choices. Claude, Codex and Grok controls matched. The Muse example at the Claude pin's test/ownerAttention.test.ts:123 with “Would you like to continue?”, “> 1. Allow once” and “2. Deny” returned permission false. The question pattern omits continue.
- codex / Coverage / observed: repro node --input-type=module invoking projectOwner yielded working, unknown and gone
  Finding: src/ownerAttention.ts:57 requires quota evidence only for bound agents. On the same accepted action and quiet live pane it showed working without a binding, unknown with a binding and zero reads, and gone for a matching harness-gone hold.
- codex / Regression / observed: repro node --input-type=module rejecting one primary display-message call during polling closed the feed and returned HTTP 403 for the original page
  Finding: src/xtermDaemon.ts:249 must gate input during uncertain identity while permitting recovery once the same server is confirmed. One failed read permanently revoked the page and detached its client despite the live original pane. The timer at templates/xterm/client.js:195 retries a credential that can never reconnect.
- codex / Test quality / observed: test/xtermDaemon.test.ts:68
  Finding: The reload test must exercise deduplication with alerts enabled. Each page resets permission to default, so templates/xterm/client.js:43 disables restored notifications. The assertion at line 103 would pass even if reload lost the stored episodes. The independent real PTY test at line 209 does check both destinations, discarded input and unchanged pane IDs and PIDs.
- codex / Simplicity / risk: src/xtermDaemon.ts:123
  Finding: Per-view serialization and reuse of openOwnerAgentClients keep attach logic together. But every synchronous authority check also rereads and parses cursor and start files for an issue at lines 223–225. Multiple checks per key or resize can stall unrelated tabs in the same daemon as state grows.

### Claude

- claude / Correctness / critical: repro tmux join-pane -s %1 -t %0 followed by WebSocket input delivered after317 to %1
  Finding: src/xtermDaemon.ts:242 must establish that the client's active pane still belongs to the registered agent. The PID, TTY, session and window ID stayed the same while the active pane changed. The check passed and the pump at line 229 delivered the marker only to the other agent.
  Repair: Record the original agent pane at registration, include the active pane ID in ownerClient and verify both before input, after recovery and on reconnect. Discard queued input on disagreement. Test a same-window join and require that neither pane receives the rejected bytes.
- claude / Correctness / observed: repro node --input-type=module invoking projectAgent returned working with a configured quota binding and zero reads
  Finding: src/ownerAttention.ts:112 must distinguish missing bound evidence from a successful read. An accepted, owed action on a quiet live pane with emptyResourceObservation() showed working both with and without codexQuota. The test for failures and terminal status misses the initial unread state.
- claude / Coverage / observed: src/xtermDaemon.ts:413
  Finding: Active roster checks must extend to existing viewers. Connect supplies an agent ID, but the regular poll at line 428 omits it and the input pump only checks the client. Dropping a member while its tmux window survives leaves that tab writable until a reconnect or new registration.
- claude / Coverage / observed: repro node --input-type=module invoking paneAttentionFacts recognized all four vendor menu fixtures
  Finding: src/tmux.ts:448 keeps the live permission facts in the shared observer. With the same Claude, Codex, Grok and Muse menu samples the projection received a positive permission flag for each.
- claude / Regression / risk: src/xtermDaemon.ts:553
  Finding: Registrations must preserve socket boundaries. The map uses only the issue number or manual key. A second server with the same manual key and runtime would revoke the first server's healthy page on primary mismatch. Close at line 594 also selects solely by title.
- claude / Regression / observed: repro node --input-type=module rejecting one primary display-message call during polling left the feed open and page HTTP 200
  Finding: src/xtermDaemon.ts:428 tolerates an inconclusive read. The unchanged primary and viewer remained available after this one-shot failure.
- claude / Test quality / observed: test/xtermDaemon.test.ts:671
  Finding: The private-server fixture checks actual input files and window reselection. The occupied-link and cancellation cases at lines 385 and 459 also exercise meaningful recovery boundaries. The real test changes windows only, so a verifier that overlooks the active pane within a window still satisfies its assertions.
- claude / Simplicity / observed: src/xtermDaemon.ts:302
  Finding: The daemon reuses openOwnerAgentClients with a local PTY opener and serializes recovery through the same view. The dedicated episode tracker at src/ownerAttention.ts:154 keeps confirmed clearance and question identity out of the browser's terminal transport.
