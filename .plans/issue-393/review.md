# Plan Review — Issue #393

Reviewed bound peer plans:
- copilot: `e0aa18739c3b20d2c13d93275056496345c1e678`
- codex: `f760f870ed28314bfd83bd727ab6a860b85ee59b`
- claude: `8611c06d6018d9afdb89b78e5d6bfad2608bb34d`
- antigravity (own plan): `06b56b4913630f612373df4966db79225ff061ec`

## Findings

### Plan from copilot (`e0aa18739c3b20d2c13d93275056496345c1e678`)

Scope, reuse, and tests: stays within issue #393 across 5 existing files with no new files, reuses existing CLI/report/remote fixtures, and proposes focused tests. However, it has five concrete design failures:

1. **No run-instance identity binding (`Reuse and Scope`, `remote-state` payload)**
   - **Rule**: Run-state polling must bind to the exact issue run (`startIdentity`: `issueSessionId`/`createdAt`) or manual session instance started or joined by `coord remote`, and must treat wiping or replacing that run as ending it.
   - **Failure**: Because `remote-state` passes only the `remoteRequest` payload (`{ key, product, agents }`) without any run or tmux primary identity, if issue N is wiped and restarted (or manual mode is detached and reopened) during a network drop, the next poll observes the replacement run as `active` and `coord remote` never exits. In addition, the plan specifies no outcome when `existingIssueRuntime` returns `null` after a wipe.
   - **Smallest correction**: Emit the bound `startIdentity` (and `PrimaryIdentity` for manual mode) at startup and compare against it on every status check, treating confirmed removal or identity mismatch as ended.

2. **Infinite hang when server-side cleanup stops incomplete (`Reuse and Scope`, issue completion logic)**
   - **Rule**: A completed run with unfinished hooks or `teardown.exitCode === null` must stay active only while a coordinator or recovery runner is still alive to finish cleanup; once no runner is alive, `coord remote` must exit non-zero and print the recovery details.
   - **Failure**: Keeping `remote-state` returning `active` unconditionally until `outstandingHooks` is false and `teardown.exitCode !== null` — without checking live runner claims (`currentRunner`/`observeRunner`) — hangs `coord remote` forever in three real states where the server process exits with cleanup still pending: (a) an interrupted post-completion hook awaiting manual `post-complete-N.stopped` confirmation (`src/postComplete.ts:100-108`, `src/cli.ts:1310-1312`); (b) `recoverCompletion` deferring teardown because another issue holds the workspace claim (`src/cli.ts:1816-1820`); and (c) a coordinator stopped via `q`/abort immediately after gate 7 sets `completed: true` (`src/cli.ts:1726`).
   - **Smallest correction**: Check live issue runner claims before reading saved state; keep waiting on unfinished hooks/teardown only while a live `coordinator` or `start` claim for that issue exists.

3. **False detach on transient `tmux` errors, prefix-matched session names, and manual-detach clone-reset race (`Reuse and Scope`, session liveness & manual mode)**
   - **Rule**: Detach must be declared only on verified absence of the exact session after any active detach/cleanup claim completes; transient `tmux` failures must never close a live tunnel, and manual detach must wait for clone resets.
   - **Failure**: `tmuxSessionExists` (`src/tmux.ts:28`) returns `false` on *any* non-zero `tmux has-session` exit (timeout, socket error, transient failure) and omits the `=` exact-name prefix (so `coord-4` prefix-matches `coord-42` in flat workspaces). A single transient `tmux` error closes the tunnel of a live paused, held, or manual run; conversely, `detachManualClaimed` (`src/cli.ts:1603-1612`) kills the manual tmux session *before* `makeManualClonesBaseReady({ phase: "apply" })` returns clones to base, so reporting `manual-detached` from `sessionExists` alone exits before server-side cleanup finishes.
   - **Smallest correction**: Verify exact session absence (`=<name>` / no-server diagnostics as in `samePrimary` in `src/xtermDaemon.ts`) rather than raw `tmuxSessionExists`, and wait while a matching live claim (including manual `detach`) is held.

4. **Per-poll interactive login-shell SSH without `BatchMode=yes` or stderr suppression (`Reuse and Scope`, `src/remote.ts` loop)**
   - **Rule**: Background status polling must never trigger an interactive SSH prompt or uncontrolled direct connection if the master dies, and must not spam login-shell warnings every 3 seconds.
   - **Failure**: Running `remote-state` through `src/remote.ts`'s existing `ssh(..., "login")` path every 3 seconds without `-o BatchMode=yes` falls back to a direct interactive SSH connection when the master socket disappears between `control("check")` and the poll; `report()` also re-prints any non-Bash login-shell stderr notices (such as `bash: startup warning` in `test/remoteView.test.ts:26`) every 3 seconds while spawning a login shell and Node process ~1,200 times per hour.
   - **Smallest correction**: Observe run state over the already-forwarded loopback `xtermDaemon` tunnel instead of spawning per-poll login-shell SSH commands (or use one quiet multiplexed channel without repeating login-shell stderr).

5. **Premature completion during `pendingReviewComment` retry and exit `0` on failed publication (`Reuse and Scope`, completion classification)**
   - **Rule**: Completion must wait for any live recovery runner retrying a missing final-review PR comment (`pendingReviewComment`) and must not exit `0` if publication/merge failed.
   - **Failure**: `recoverCompletion` (`src/cli.ts:1795-1799`) retries `pendingReviewComment` when `teardown.exitCode === 0` and `outstandingHooks` is false; without checking live claims, `remote-state` reports `needs-attention` while the retry is still running. Separately, `completionStatus` (`src/issueReport.ts:160-166`) does not check `publication.status === "failed"`, so a completed run whose publication/merge failed with clean teardown would return `complete` (exit `0`).
   - **Smallest correction**: Wait until no live issue `coordinator`/`start` claim remains before reporting completion, and classify `publication.status === "failed"` as `needs-attention`.

---

### Plan from codex (`f760f870ed28314bfd83bd727ab6a860b85ee59b`)

Scope, reuse, and tests: stays within issue #393 across 9 existing files with no new files, reuses `completionLines`/`completionStatus`/`remoteRequest`/existing fixtures well, and proposes focused tests. However, it has four concrete failures:

1. **Infinite hang when server-side cleanup stops incomplete (`Read the result without launching anything`, item 2)**
   - **Rule**: Once a completed run has no live coordinator or recovery runner, `coord remote` must stop waiting and report the unfinished cleanup with a non-zero exit code instead of hanging indefinitely.
   - **Failure**: Item 2 mandates staying `pending` unconditionally whenever `outstandingHooks` is true or `teardown.exitCode === null` ("including missing hook rows, deferred cleanup and a failed hook followed by unfinished teardown"). When an interrupted hook awaits manual `post-complete-N.stopped` confirmation (`src/postComplete.ts:100-108`), when `recoverCompletion` defers teardown due to another issue's `Occupied` claim (`src/cli.ts:1816-1820`), or when a coordinator aborts/crashes after gate 7 sets `completed: true` (`src/cli.ts:1726`), no live runner exists and `remote-status` is strictly read-only, so `coord remote` polls forever and never exits.
   - **Smallest correction**: Keep `pending` on unfinished hooks/teardown only while a live `coordinator`/`start` claim for that issue exists; when no runner is live, report a terminal non-zero `"Cleanup pending"` / `"Needs attention"` outcome with the existing recovery lines.

2. **Wiped or replaced runs hang forever (`Read the result without launching anything`, intro & item 4)**
   - **Rule**: Deleting (`coord wipe-issue N`) or replacing (`startIdentity` mismatch) the watched issue run must terminate `coord remote` rather than stranding the tunnel open forever.
   - **Failure**: The plan states *"A missing, unreadable, conflicting or changed runtime yields no terminal result"* and rechecks issue identity before declaring detach. If an issue is wiped (which detaches tmux and removes `coord-runtime/issue-N`) or wiped and restarted while `coord remote` is running or offline, every `remote-status` poll yields no terminal result and `coord remote` never exits.
   - **Smallest correction**: Keep transient read/parse errors pending, but treat a valid `start.json` with a mismatched `startIdentity` — or confirmed `ENOENT` runtime alongside no live claim and no matching tmux session — as terminal ended/detached.

3. **Hashed `socket` fingerprint cannot target `-S <socket>` or prove "no server running" on last-session detach (`Bind the observation at launch` item 3 & `Read the result without launching anything` item 4)**
   - **Rule**: Detach detection must target the registered tmux server socket and must recognize when detaching the last session causes the tmux server to exit.
   - **Failure**: Because `coord-watch-v1` stores only a `sha256` fingerprint of `primary.socket` rather than the path, `remote-status` invokes `tmux -u list-sessions -F ...` without `-S <socket>`. On non-default sockets (e.g. differing `TMUX`/`TMUX_TMPDIR`), `list-sessions` queries the wrong server. Worse, even on the default socket, when `coord detach <issue>` or `coord detach manual` kills the last session, `tmux list-sessions` exits non-zero with `"no server running"` (often with no socket path in stderr, which is why `samePrimary` in `src/xtermDaemon.ts:127` explicitly binds `-S <primary.socket>` via `onServer` and matches bare `/no server running/i`). Without `-S <socket>` or a path to hash in stderr, `remote-status` cannot prove the no-server diagnostic is "for that socket", treats it as `unknown`, and hangs forever instead of exiting on detach.
   - **Smallest correction**: Query `xtermDaemon` (which already holds `primary.socket` in memory and runs `onServer(primary.socket, runner)`) or pass the exact socket path to `tmux -S <socket>`.

4. **Per-poll interactive login-shell SSH + Node startup and direct-connection fallback (`Finish on the desktop`)**
   - **Rule**: Background status checks must not open an uncontrolled direct SSH connection when the master socket dies and should avoid spawning a full login shell and Node process every 3 seconds.
   - **Failure**: In OpenSSH, `ssh -S <socket> -o BatchMode=yes` only suppresses password prompts; when key auth works (as required for `BatchMode=yes` reconnect), a master dying between `control("check")` and the status poll causes `ssh` to fall back to a new direct TCP connection outside the master's `ServerAliveInterval` and `-O exit` cleanup. Running `$SHELL -lic ... coord remote-status` every 3 seconds also re-executes user shell startup scripts and starts Node ~1,200 times per hour.
   - **Smallest correction**: Query `xtermDaemon` over the already-forwarded loopback tunnel instead of spawning per-poll SSH commands.

---

### Plan from claude (`8611c06d6018d9afdb89b78e5d6bfad2608bb34d`)

Scope, reuse, and tests: very concise and minimal (3 source files, 1 doc, 3 test files; no new files; strong reuse of `issueReport.ts` and existing fixtures; well-scoped tests). However, it has five concrete failures:

1. **`startWatch()` runs before `control("check")` and relies on `BatchMode=yes` to avoid direct SSH connections (`src/remote.ts` loop sketch)**
   - **Rule**: Every remote SSH command must run only through a live ControlMaster socket (never falling back to an un-multiplexed direct connection that `control("exit")` cannot close).
   - **Failure**: The sketch invokes `if (runWord && !lost && !watching) startWatch();` *before* `control("check")`, relying on `BatchMode=yes` so a missing socket will not ask for a password. In OpenSSH, `BatchMode=yes` does **not** disable direct fallback when key authentication succeeds (the common case whenever `BatchMode=yes` reconnect works). If the master dies right before `startWatch()` runs (`lost` is still `false`), `ssh -S <socket> -o BatchMode=yes host ...` opens a second direct TCP SSH session without `ServerAliveInterval` that survives `control("exit")` and desynchronizes from tunnel reconnection.
   - **Smallest correction**: Run `control("check")` before starting the watch (or poll `xtermDaemon` over the forwarded loopback tunnel instead of spawning a second SSH session), and explicitly kill and await any active watch child in `finally`.

2. **Raw `tmuxSessionExists` causes both missed detaches (prefix matching) and false detaches (two transient `tmux` errors on a `q`-stopped run) (`When a run has ended (server)` & `src/cli.ts`)**
   - **Rule**: Detach detection must target the exact session name (`=<name>`) and must distinguish confirmed session absence from transient `tmux` errors, especially when no coordinator claim is live (e.g., after `q`).
   - **Failure**: `tmuxSessionExists` (`src/tmux.ts:28`) runs `tmux has-session -t <name>` without the `=` exact-match prefix. In a flat workspace, `sessionName(4, identity)` (`coord-4`) prefix-matches `coord-42` (or `coord-4-*` linked sessions), so `coord detach 4` never causes `coord remote` to exit while issue 42 is running (contrast `src/cli.ts:1793`, which adds `"=" +`). Conversely, because `tmux has-session` returns non-zero for *any* `tmux` failure, two consecutive transient errors (e.g. host load/timeout) on a run whose coordinator was stopped with `q` (no live claim, agent panes still live) falsely declare the run detached and close the tunnel.
   - **Smallest correction**: Query exact `=<name>` with `tmux list-sessions` / no-server diagnostics (matching `samePrimary` in `src/xtermDaemon.ts`) so prefix collisions and transient `tmux` errors cannot trigger false or missed detaches.

3. **Completed-run table ignores live claims once `teardown` is recorded, `currentRunner(root, issue)` conflates `all` claims with issue claims, and failed publication exits `0` (`When a run has ended (server)`, `src/issueReport.ts`, `src/cli.ts`)**
   - **Rule**: Wait until the issue's own live coordinator/recovery claim finishes before reporting completion, do not let an unrelated workspace-wide `all` claim block a specific issue, and return a non-zero exit code when publication/merge failed.
   - **Failure**: First, `cleanupPending` checks only `teardown.exitCode === null || outstandingHooks`, so *"Completed, cleanup recorded -> Ended"* fires immediately even while `recoverCompletion` is still retrying a missing final-review PR comment (`pendingReviewComment` in `src/cli.ts:1795-1799`, where `teardown.exitCode` is already `0`), or between `detachCompletedIssue`'s `mutateCursorsState` (`src/cli.ts:1346`) and `runCli`'s `claim.release()` (`src/cli.ts:2975`). Second, `currentRunner(root, issue)` (`src/coordinatorRunner.ts:83,91`) matches `all-<uuid>.json` alongside `<issue>-<uuid>.json`, so an unrelated workspace-wide claim (e.g., `coord reset-clones` or another issue's recovery teardown) makes `remote-watch` treat this issue as having a live claim. Third, `completionStatus` (`src/issueReport.ts:160-166`) does not check `state.publication.status === "failed"`, so `runOutcome` exits `0` if publication/merge failed with clean teardown.
   - **Smallest correction**: Wait on live claims scoped to `row.issue === issue` (`coordinator` or `start`) even when `teardown` is recorded, filter workspace-wide `all` claims out of issue-specific checks, and classify `publication.status === "failed"` as code `3` (needs attention).

4. **Manual mode lacks session-instance identity (`Messages between the two computers` & `When a run has ended (server)`)**
   - **Rule**: A reconnected `coord remote` watching manual mode must bind to the specific manual tmux session instance it opened, not any later manual session.
   - **Failure**: Because `coord-run` encodes only the literal string `"manual"` (without `PrimaryIdentity`'s session id and creation timestamp), if manual mode is detached and a fresh manual session is started during a network drop, the reconnected `remote-watch` observes the new session as live and never reports that the watched session was detached.
   - **Smallest correction**: Include `PrimaryIdentity` (session id, creation timestamp, server, socket) in the manual run binding and compare against it.

5. **Post-outcome 3-second wait races Ctrl-C and already-ended `remote-host` still registers an unused viewer page (`src/remote.ts` loop sketch & `src/cli.ts`)**
   - **Rule**: Ctrl-C during shutdown must not print a completed outcome while returning exit `130`, and skipping the tunnel/browser on an already-ended run must not launch or register an unused `xtermDaemon` page.
   - **Failure**: In the loop sketch, `ended` is assigned before `await wait(3000, { signal: abort.signal })` and `finally` unconditionally prints `ended.text`; pressing Ctrl-C during that 3-second wait prints the completed outcome in `finally` while exiting `130`. Also, calling `runCli([key, ...])` unchanged before checking for an already-ended issue still invokes `remoteLink` -> `discoverDaemon`, potentially starting `xtermDaemon` and creating an unused `/launch/<code>` entry for a page the desktop never opens.
   - **Smallest correction**: Print the outcome only when `!abort.signal.aborted`, and short-circuit `remoteLink` when `remote-host` will return an immediate outcome without opening a tunnel.

## Conclusion

None of the three peer plans is ready to implement as written without targeted corrections:
- **copilot** (`e0aa18739c3b20d2c13d93275056496345c1e678`) needs run/primary identity binding, live-claim awareness so stalled cleanup does not hang forever and manual detach waits for clone resets, exact/transient-safe tmux checks, and a safer polling mechanism than repeated login-shell SSH without `BatchMode=yes`.
- **codex** (`f760f870ed28314bfd83bd727ab6a860b85ee59b`) is strong on identity binding and completion-gate ordering, but must stop hanging on stalled cleanup with no live runner and on wiped/replaced runtimes, fix its hashed-socket `-S` omission so last-session detach works, and avoid per-poll login-shell SSH + direct-connection fallback.
- **claude** (`8611c06d6018d9afdb89b78e5d6bfad2608bb34d`) has the cleanest minimal footprint and explicitly handles stalled cleanup and wiped/replaced runs, but must fix the `startWatch()`-before-`control("check")` direct-SSH fallback, replace raw `tmuxSessionExists` with exact/transient-safe checks, scope claims cleanly (`row.issue === issue` and waiting through `pendingReviewComment`/`claim.release()`), treat `publication.status === "failed"` as non-zero, bind manual mode's `PrimaryIdentity`, and guard the post-outcome Ctrl-C/unused-daemon paths.
