## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| codex | `7c4f8a991cb7b5d5b141dbab0f978ccc12677d91` | 2 | 3 | 3 | 3 | 4 | 4 | 70 | 0 | 70 | none |
| claude | `e697c4c920dbfd0362846210fdaf7a75573bc1c4` | 2 | 3 | 1 | 3 | 4 | 4 | 62.5 | 0 | 62.5 | Regression |
| antigravity | `7775135e79862e3af61c7f2159c76c2b108ed444` | 0 | 3 | 1 | 3 | 2 | 4 | 40 | 0 | 40 | Correctness, Regression |

- selected-plan from claude: `8f63857a5b58fde0bf04d4ed9a5ee261877f0564`

I reviewed the three worktrees against #335, including isolation of the caller's terminal and a read-only report from saved completion. All three keep the existing run loop, interactive parser, tmux windows and browser daemon. They replace the scripts, add the two planned modules, extend existing tests and update the operator docs within the approved file list. None adds a dependency or a second scheduler.

The coordinator supplied no check results for any pin. I read the tests without running them. My small Node checks loaded production code from each pin. I used temporary records and logs, private tmux 3.7b sockets and fake SSH with a synthetic link. The SSH stub ran the supplied shell command and deliberately refused forwarding so no browser opened. A live Mac-to-Ubuntu connection and recovery after sleep remain unverified for all three.

**Codex**

- codex / Correctness / observed: repro node --input-type=module with fake ssh, login PATH excluding ~/.local/bin and coord installed there returned 1 without invoking coord
  Finding: src/remote.ts:60-75 must distinguish a missing executable from an incomplete login PATH. The marker arrives before the lookup. Exit 127 then skips the fallback that adds the local bin directory and tells the owner to install an existing copy. Both peers reached the forwarding step in this case.
- codex / Correctness / observed: repro node --input-type=module invoking openRunnerLog and followRunner with a full 1 MiB log followed by finish(7) returned 7 with no PR line
  Finding: src/coordinatorRunner.ts:168 must retain the final lines when a caller joins after rotation. I ended the full file with a PR URL and opened the reader after the exit trailer rotated it. Only the trailer was read. Both other readers recovered the URL. Separately, decoding each chunk at line 176 corrupted a character crossing byte 65536.
- codex / Coverage / observed: repro node --input-type=module calling followRunner on a live claim with a one-line log and an immediately returning attach callback printed only the rejoin hint
  Finding: src/coordinatorRunner.ts:206-208 must show the terminal caller the last output when tmux restores the screen. The live-detach branch returns 0 before printing the collected tail, so the status visible just before detaching disappears.
- codex / Regression / risk: src/tmux.ts:1508-1511
  Finding: Terminal.app windows must be closed while the matching tmux titles still exist. Hosted completion kills the agent links before src/cli.ts:1062 calls the normal closer. A changed shell title or an already missing link at src/terminal.ts:224 can leave idle Terminal windows behind on macOS.
- codex / Test quality / observed: test/remoteView.test.ts:37
  Finding: A disconnect test must detect a second remote start. The fake executable overwrites its argument file on each call. Lines 67-73 check the final arguments and the reconnect flags, which also match if the same server command runs twice.
- codex / Test quality / observed: test/cli.test.ts:260
  Finding: The built CLI and isolated tmux fixture exercise quit, signal-driven detach and final cleanup through a real child. The assertions check caller status, ownership and session lifetime. The parser fixture at test/tmux.test.ts:3071 also checks interrupted paste with another client present.
- codex / Regression / observed: repro node --input-type=module claiming issue 42, chmod 000 on its live record, then claimRunner for wipe returned EACCES with one owner
  Finding: src/coordinatorRunner.ts:40-42 propagates read errors other than disappearance. The occupied guard blocked a wipe with a readable claim and still prevented a second owner when the record became unreadable.
- codex / Coverage / observed: src/xtermDaemon.ts:312-319
  Finding: Saved completion closes every terminal and serves the report with its publication URL. Lines 565 and 585 also block new and queued writes. Lines 536 and 576-581 preserve the remote link deadline and defer takeover until the replacement connects.
- codex / Coverage / observed: src/cli.ts:1581
  Finding: The fresh start checks the prepared clones before installing dependencies. Manual launch at line 1751 uses the same per-call nvm probe. Doctor emits a toolchain finding per missing pin at src/doctor.ts:572 and suppresses the duplicate declaration warning.
- codex / Simplicity / observed: src/cli.ts:1701-1702
  Finding: The server delegates to the existing numeric and manual commands with a link callback. The same manual controller launches and checks the agents at lines 1022-1035. My isolated `coord manual --owner-ui none` check with a launcher that slept 0.6 seconds, printed a diagnostic and exited 7 returned 1, printed the diagnostic and omitted readiness.

**Claude**

- claude / Regression / critical: repro node --input-type=module claiming issue 42, chmod 000 on its live record, then claimForTeardown for wipe produced two owner records
  Finding: src/coordinatorRunner.ts:70-73 must deny teardown when an overlapping live claim cannot be read. The readable control case refused the wipe claim. With EACCES the same process still held its coordinator record and the guard used by src/wipeIssue.ts:214 granted wipe ownership. I verified both owner flags after restoring permissions. No wipe ran.
  Repair: Ignore only a record that disappeared during inspection. Refuse acquisition on unreadable or invalid overlapping records, withdraw the new intent and test both issue and workspace exclusion.
- claude / Regression / observed: repro node --input-type=module invoking hostConsole on a private tmux control pane running exec sleep 30 replaced the live PID
  Finding: src/tmux.ts:1221-1223 must distinguish an idle shell from an occupied pane. A program that replaced the shell was its own foreground process group leader. The check at line 2264 accepted it and respawn at line 2285 killed it. Both peers refused this pane and left its PID intact.
- claude / Coverage / observed: src/xtermDaemon.ts:352-355
  Finding: A saved completion must leave only the report usable, even during deferred cleanup. The code keeps the control view, still resolves a control target at line 572 and authorizes writes at line 581 while its claim lives. The page can continue sending keys to the finished issue. The client still displays the live screen at templates/xterm/client.js:168-169.
- claude / Correctness / observed: repro node --input-type=module with fake ssh returning a loopback link on port 99999 attempted forwarding and reported the port busy
  Finding: src/xtermOwnerUi.ts:125 must reject ports outside 1 through 65535. The five-digit match lets src/remote.ts:118-124 pass an impossible endpoint to SSH and direct the owner to close a local program. The other two parsers rejected it before forwarding.
- claude / Correctness / observed: src/xtermDaemon.ts:545
  Finding: A pending credential must expire with its one-time link. Starting a fresh 60 seconds at redemption lets a link redeemed at second 59 take over at second 110, long after its original deadline.
- claude / Correctness / risk: src/cli.ts:1949
  Finding: A completed remote start must return its result link. If the hosted process finishes between ownership polls, lines 1484-1488 return a null holder. The server follows the ended process and returns before printing the link, even if completion and the PR are already saved.
- claude / Test quality / observed: test/xtermDaemon.test.ts:454-466
  Finding: A stale-key check must exercise reuse of the same pane by a new owner. The test releases the old claim, sends the key and waits for closure before creating the successor. A guard that checks only for the presence of some coordinator could pass this sequence and still send the stale key to the successor.
- claude / Test quality / observed: test/cli.test.ts:1192
  Finding: The detach cases exercise an unresponsive process and one that exits on TERM, check that refusal leaves state untouched and verify restoration. The real parser at test/xtermDaemon.test.ts:447 also checks large pastes and the command actually received.
- claude / Coverage / observed: src/cli.ts:1785
  Finding: The check after branch preparation catches a changed Node pin before dependency installation. Doctor includes the clone and remedy at src/doctor.ts:577. The onboarding error at src/verificationEnvironment.ts:95 carries the install command.
- claude / Simplicity / observed: src/cli.ts:1434-1456
  Finding: The shared launch path checks the runtime again after waiting and retries if it moved. It skips agent repair for a completed live owner. The shared manual path at line 1613 also returned 1 with the diagnostic and no readiness message in the same delayed-exit tmux check.
- claude / Coverage / observed: src/remote.ts:101-115
  Finding: Both shell startup failure and a failed coord lookup reach the fallback. The client keeps stdout private, and the reconnect loop at lines 133-141 restores the forward without reissuing the server request.

**Antigravity**

- antigravity / Correctness / critical: repro node --input-type=module with fake ssh writing printf banner to stderr without a newline before each shell produced two complete synthetic links on stderr
  Finding: src/remote.ts:297-308 must keep launch credentials out of diagnostics on every path. The banner joined the marker, so the exact-line check at line 144 missed it. Both server commands ran. The error combined both stdout streams and printed both one-time links. The other clients emitted zero copies.
  Repair: Keep server stdout exclusively for link parsing. Use only sanitized stderr for startup errors and recognize a marker following unterminated startup text. Assert one invocation and zero link copies for that banner.
- antigravity / Correctness / critical: repro node --input-type=module running coord manual --owner-ui none with a private tmux launcher that slept 0.6 seconds, printed a diagnostic and exited 7 returned 0 and printed ready
  Finding: src/cli.ts:2065 must confirm the panes launched by the controller at line 1065 before reporting readiness. It constructs another controller whose launch and capture maps are empty. The call returned after 79 ms without the diagnostic. The pane was dead with status 7 at the next check. Both peers returned 1 with the diagnostic.
  Repair: Launch, open views, settle, read the captured tail and close the pipes on one controller. Exercise the default local path with a delayed failure and require exit 1 without readiness.
- antigravity / Correctness / observed: repro node --input-type=module calling the pinned hostCoordinatorAndWaitHandover helper with an 80 ms child delay and a previous exit 0 returned failure 1 while the child acquired ownership
  Finding: src/cli.ts:1647-1662 must use only the new run's exit state. The isolated helper printed the prior run's text and released the launcher before the child cleared the log at line 2789. The identical fake adapter without a prior log succeeded. The failed remote path at line 2188 returns before issuing a link.
- antigravity / Regression / critical: repro node --input-type=module claiming issue 42, chmod 000 on its live record, then acquireCoordinatorClaim for wipe produced two owner records
  Finding: src/coordinatorRunner.ts:169-175 must preserve exclusion on inspection failure. The async guard used by src/wipeIssue.ts:245 refused a readable live claim but granted the wipe claim on EACCES. Both records had owner set after permissions were restored. No wipe ran.
  Repair: Fail closed on scan, read and validation errors except concurrent removal. Clean up the new intent on failure and enforce the same rule for the synchronous workspace guard.
- antigravity / Regression / risk: src/tmux.ts:2200-2207
  Finding: Clone cleanup requires confirmed agent shutdown. Ignoring failed window kills lets src/cli.ts:1103 proceed to clone cleanup while an agent can still be writing in the clone.
- antigravity / Coverage / risk: src/cli.ts:2159-2161
  Finding: Remote joins need a report-only path when a live owner has saved completion. This branch always restores agents. During post-completion work src/runLoop.ts:1489-1490 rejects restoration, so the caller can miss the saved report and link.
- antigravity / Test quality / observed: test/cli.test.ts:4551-4569
  Finding: The readiness test must distinguish a controller that observed the launch from a newly constructed one. Its injected callback returns the same failure to either controller, so it cannot catch loss of per-controller launch history.
- antigravity / Test quality / observed: test/xtermDaemon.test.ts:947-975
  Finding: The page harness checks the rendered HTTPS link both before finish and after session removal. The reconnect fixture at test/remoteView.test.ts:268 independently counts server starts.
- antigravity / Simplicity / observed: src/coordinatorRunner.ts:237
  Finding: The asynchronous and synchronous acquisition loops at lines 237 and 300 duplicate record construction, inspection, promotion and retry. A change to the exclusion rule needs parallel edits for issue operations and uninstall. Local and remote manual preparation are also repeated at src/cli.ts:2047 and 2121.
- antigravity / Coverage / observed: src/verificationEnvironment.ts:52-89
  Finding: The preflight distinguishes irregular files, empty pins and missing nvm, and checks each distinct version in its clone. Doctor and the two manual paths use this probe at src/doctor.ts:552 and src/cli.ts:2051 and 2124.
- antigravity / Coverage / observed: src/xtermDaemon.ts:464-469
  Finding: Completion transitions the page before checking for missing agent panes. The daemon binds input to the original token and pane at lines 805-809, and promotes a pending credential only when the replacement status feed connects at line 814.
