## Comparison

Compared bound implementation pins:
- **Claude**: `f57c157725ab3ef5be7c24de0c97888f7aba5825`
- **Codex**: `904f2278d12a83d650ba5a5655a98716da45523d`
- **Antigravity**: `ac2192bccf5e9b6aef54a9618cd33321ccd53468`

All three stay strictly within the four approved product paths (`src/runLoop.ts`, `src/tmux.ts`, `test/runLoop.test.ts`, `test/tmux.test.ts`), add no new files or dependencies, preserve primary session lifecycles, move linked-session setup to `TmuxRunner`, keep macOS Terminal `do script` input down to `tmux attach-session -t '=<link>'`, guard host Terminal defaults under `VITEST`, pass `assertCurrent` from `restoreTerminals`, and include unit plus isolated real-tmux slow-shell PTY coverage for both issue and grouped manual sessions.

### Findings on Codex (`904f2278d12a83d650ba5a5655a98716da45523d`)

1. **Missing or replaced session ID is misclassified as `"attached"` during cleanup, dropping the manual fallback command**
   - **Location:** `src/tmux.ts:1229-1231`
   - **Rule:** Guarded cleanup by `session_id` must distinguish an attached late client from an already-missing or replaced session ID so a failed launch whose link vanished does not suppress the agent's fallback command.
   - **Concrete failure:** Verified on an isolated tmux 3.7b server: when `$1` no longer exists (e.g., removed or replaced by `$2` with the same name), `tmux if-shell -F -t '$1:' '#{==:#{session_attached},0}' "kill-session -t '$1'" "display-message -p attached"` expands `#{session_attached}` to `""`, evaluates `#{==:,0}` as false, exits `0`, and prints `"attached"`. Line 1231 (`if (kept.trim()) retry.delete(agent)`) then removes the failed agent from `retry`, omitting its manual fallback command from `result.commands` even though no client is attached. The unit test at `test/tmux.test.ts:593` did not catch this because it mocked `if-shell` as exiting `1` for a missing `$1`.
   - **Illustrative test:** On an isolated tmux 3.7b server, create link `$1`, kill `$1`, create replacement `$2` with the same name, run `if-shell -F -t '$1:' '#{==:#{session_attached},0}' "kill-session -t '$1'" "display-message -p attached"`, and assert stdout is empty (fails today because tmux prints `attached` and exits `0`).

2. **A single transient `list-clients` error during verification aborts polling instead of retrying within the deadline**
   - **Location:** `src/tmux.ts:1192-1223`
   - **Rule:** Client verification must retry transient `list-clients` failures until the shared 5-second deadline expires, rather than aborting immediately while slow login shells are still attaching.
   - **Concrete failure:** `await this.ownerClients(remaining)` at line 1196 is outside any per-attempt `try/catch`. A single transient nonzero exit on poll 0 (at `t = 0 ms`) throws straight to the outer `catch` at line 1218, skipping all remaining polls up to 5 seconds, failing every still-starting tab, and running cleanup on their newly created links.
   - **Illustrative test:** Inject a runner whose `list-clients` returns `{ exitCode: 1, stdout: "", stderr: "busy" }` on poll 1 and the attached client row on poll 2; assert `openOwnerAgentClients` returns `{ status: "opened", count: 1 }` (fails today with `status: "failed"` after 1 poll).

3. **Late-attaching or wrong-window newly created links keep `destroy-unattached off`**
   - **Location:** `src/tmux.ts:1205-1208` and `src/tmux.ts:1229-1231`
   - **Rule:** Any newly created link that ends up attached to a client (whether on an unexpected initial window or via a late attachment right before cleanup) must receive `destroy-unattached on` so closing that Terminal tab cleans up the link normally.
   - **Concrete failure:** Verified on tmux 3.7b: on wrong-window attachment (line 1205), `continue` skips `set-option destroy-unattached on`, and in `finally` (line 1229) the else branch only runs `display-message -p attached`, leaving `destroy-unattached` unset/`off` on the attached link. Closing that tab later leaves an orphaned detached link alive until full issue teardown.
   - **Illustrative test:** Create a new link (`destroy-unattached off`), attach a client to it on `control` (or right before cleanup), detach the client, and assert `has-session -t <id>` exits nonzero (fails today because the link stays alive).

4. **Non-atomic occupancy recheck before `select-window` and unbounded `new-session` / `configureSessionOptions`**
   - **Location:** `src/tmux.ts:1157-1182`
   - **Rule:** Checking `session_attached == 0` and selecting a window on a reused link must not move an owner's window if a client attaches between the occupancy check and `select-window`, and preparation calls should be bounded like client queries.
   - **Concrete failure:** `ownerSessions()` at line 1166 and `configureSessionOptions` (`select-window`) at line 1179 are separate tmux invocations; a client attaching between them has its window forcibly switched to `window`. `new-session` (line 1157) and `configureSessionOptions` (line 1179) also call unbounded `this.runner` instead of `ownerQuery`.
   - **Illustrative test:** In a fake runner where a client attaches to a reused link between `list-sessions` and `select-window`, assert `select-window` does not change the window while `session_attached > 0`.

### Findings on Claude (`f57c157725ab3ef5be7c24de0c97888f7aba5825`)

1. **Cleanup fails with `no such session` when a created session ID has already vanished or been replaced**
   - **Location:** `src/tmux.ts:1165-1174`
   - **Rule:** Guarded cleanup by `view.id` must be a clean no-op when `view.id` is already gone or replaced by another session ID, rather than reporting a spurious cleanup failure or mutating a rethrown authority error (line 1225).
   - **Concrete failure:** Verified on an isolated tmux 3.7b server: when `$1` has already been removed (including when replacement `$2` now holds the link name), `if-shell -F -t $1 '#{==:#{session_attached},0}' 'kill-session -t $1' 'set-option -t $1 destroy-unattached on'` evaluates `#{==:,0}` as false and executes the else branch `set-option -t $1 destroy-unattached on`, exiting `1` with `no such session: $1`. `removeUnusedLinks` records `cannot clean up <link>: tmux if-shell failed: no such session: $1` and appends it to `result.error` or to the rethrown `StateConflictError`.
   - **Illustrative test:** On an isolated tmux 3.7b server, create `$1`, remove `$1`, create replacement `$2`, run Claude's `removeUnusedLinks` command targeting `$1`, and assert exit code `0` with `$2` untouched (fails today with exit `1`, `no such session: $1`).

2. **Non-exact tmux targets remain in `sessionScrollOptions`, `clientWheelOptions`, and `configureAntigravityWheel`**
   - **Location:** `src/tmux.ts:572-575`, `src/tmux.ts:582`, `src/tmux.ts:1367`
   - **Rule:** Approved plan §3 requires exact session and window targets (`=SESSION:`, `=LINK:=AGENT`) so tmux prefix matching cannot target an unrelated session or window.
   - **Concrete failure:** `clientWheelOptions` (`=${client}:antigravity`, line 582) and `configureAntigravityWheel` (`=${session}:antigravity`, line 1367) omit the `=` exact window prefix, and `sessionScrollOptions` (`-t session`, lines 573–574) omits `=...:`. If window `antigravity` is absent while `antigravity-extra` exists, tmux silently writes `@coord-wheel-table` / `key-table` against `antigravity-extra`.
   - **Illustrative test:** On an isolated tmux server with window `antigravity-extra` (no `antigravity`), run `set-option -w -t =coord-1:antigravity @coord-wheel-table root` — tmux exits `0` and modifies `antigravity-extra`, whereas `=coord-1:=antigravity` fails closed.

3. **Verification poll overshoots its 5-second deadline by 100 ms after a stalled query, and `prepareView` calls are unbounded**
   - **Location:** `src/tmux.ts:1043-1071` and `src/tmux.ts:1126-1135`
   - **Rule:** After a timed-out `list-clients` query reaches `deadline`, `verifyViews` must exit immediately without sleeping past the shared 5-second budget, and preparation commands should stay bounded if tmux stalls.
   - **Concrete failure:** In `verifyViews`, when attempt `0`'s `listClients(deadline)` times out at `Date.now() === deadline`, the next iteration executes `await this.sleep(OWNER_ATTACH_POLL_MS)` (line 1128) before checking `if (Date.now() >= deadline) break;` (line 1129), delaying timeout completion by an extra 100 ms. `test/tmux.test.ts` also tests only a stalled initial `list-clients` (line 616), not a stalled verification poll. In addition, `prepareView` invokes unbounded `this.runner` for `list-windows`, `new-session`, `if-shell`, and `configureSessionOptions`.
   - **Illustrative test:** Under `vi.useFakeTimers()`, let `list-clients` hang during `verifyViews` (after opening a tab), advance timers by exactly `5_000 ms`, and assert `openOwnerAgentClients` has settled (fails today until `5_100 ms`).

4. **Real-tmux slow-shell test relies on a fixed `sleep 0.5` and never executes the printed manual fallback command**
   - **Location:** `test/tmux.test.ts:1921`
   - **Rule:** The PTY launch test should deterministically guarantee the entire `do script` input is buffered in the PTY before shell startup reads it, and verifying the printed manual fallback against real tmux confirms its quoting and hook syntax remain runnable.
   - **Concrete failure:** `sleep 0.5` can race on heavily loaded CI hosts (if `send-keys` finishes after 0.5 s, the shell is already initialized), unlike Codex's gate-file synchronization (`while [ ! -f "$GATE" ]` at `test/tmux.test.ts:1874-1881`), and `agentClientManualCommand` is checked only by string assertions rather than executed in tmux.

### Findings on Antigravity (`ac2192bccf5e9b6aef54a9618cd33321ccd53468`)

1. **Failed initial `list-clients` / `list-sessions` inspection still returns manual fallback commands for all agents**
   - **Location:** `src/tmux.ts:1214-1231`
   - **Rule:** Approved plan §2 and §4 require returning fallback `commands` only for views confirmed missing and safe to attach; when initial inspection fails, healthy clients or colliding unrelated sessions cannot be ruled out.
   - **Concrete failure:** When `onlyMissing: true` and `listClients` or `listSessions` fails (lines 1215–1231), Antigravity returns `commands: launches.map((launch) => fallbackFor(launch.agentId))` instead of `commands: []`. Because `agentClientManualAttachCommand` runs `tmux new-session -A ... ';' select-window ...` without a guard, pasting the printed command can move a healthy client off `control` or overwrite an unrelated same-name session.
   - **Illustrative test:** With a live client on `coord-1-claude` (window `control`) and `list-clients` returning exit `1`, call `openOwnerAgentClients(1, [claude], { onlyMissing: true })` and assert `result.commands` is `[]` (fails today because `result.commands` contains the unguarded attach command).

2. **Late-attaching or wrong-window newly created links keep `destroy-unattached off`**
   - **Location:** `src/tmux.ts:1150-1158`, `src/tmux.ts:1485-1495`, `src/tmux.ts:1528-1535`
   - **Rule:** A newly created link that acquires a client (on a wrong initial window or via a late attachment right before cleanup) must have `destroy-unattached on` enabled so closing its tab removes the link cleanly.
   - **Concrete failure:** `cleanupUnusedLinkById` (lines 1150–1158) uses `if-shell -F` with no else branch for `session_attached > 0`, and lines 1485–1495 delete `item.sessionId` from `createdIds` without enabling `destroy-unattached on`. Closing that Terminal tab leaves the detached link alive until issue teardown.
   - **Illustrative test:** Attach a newly created link (`destroy-unattached off`) on `control` or just before cleanup, detach the client, and assert `has-session -t <id>` exits nonzero (fails today).

3. **Non-atomic occupancy recheck before `select-window` on reused links**
   - **Location:** `src/tmux.ts:1329-1356`
   - **Rule:** Reused-link occupancy verification and `select-window` should be atomic on the tmux server so a concurrently attached client never has its window changed.
   - **Concrete failure:** `listSessions` (line 1329) and `configureSessionCommands` (`select-window`, line 1348) execute in separate tmux invocations, leaving a TOCTOU window where a client attaching between them gets moved to `windowName`.
   - **Illustrative test:** Simulate a client attaching to a reused link between the occupancy `list-sessions` call and `select-window`, and assert `select-window` does not execute while `session_attached > 0`.

4. **Verbosity, `TmuxRunner` signature divergence, and unexecuted manual fallback**
   - **Location:** `src/tmux.ts:12`, `src/tmux.ts:1165-1559`, `test/tmux.test.ts:2195-2205`
   - **Rule:** Keep changes compact, preserve `runTmux: TmuxRunner` compatibility without constructor wrappers, and reuse deterministic test patterns.
   - **Concrete failure:** `src/tmux.ts` adds ~588 net lines (vs. ~170 for Codex and ~277 for Claude) with a monolithic ~390-line `openOwnerAgentClients` method; `TmuxRunner` drops the `env` parameter (`(args, input?, signal?)`), requiring a wrapper closure for `runTmux`; and `test/tmux.test.ts` uses `sleep 0.25` instead of a gate file and does not execute `agentClientManualAttachCommand` against real tmux.

### Scope, Reuse, and Summary Ranking

- **Scope & reuse:** All three stay strictly within the 4 approved files, add zero files/dependencies, reuse `sessionScrollOptions`, `windowScrollOptions`, `clientWheelOptions`, `sessionClipboardSyncOptions`, and the existing isolated-tmux and run-loop fixtures, and add focused tests.
- **Strongest candidates:**
  1. **Claude (`f57c157725ab3ef5be7c24de0c97888f7aba5825`)** and **Codex (`904f2278d12a83d650ba5a5655a98716da45523d`)** are both markedly cleaner and smaller than Antigravity (`ac2192bccf5e9b6aef54a9618cd33321ccd53468`).
  2. **Claude (`f57c1577`)** already handles atomic `if-shell` occupancy+selection, transient poll retries, and `destroy-unattached on` for late/wrong-window links, needing only a guarded `#{==:#{session_id},$ID}` check in `removeUnusedLinks`, exact `=session:` / `:=antigravity` targets, deadline-before-sleep in `verifyViews` (plus a stalled-poll test and bounded `prepareView` calls), and a gate-file PTY trigger.
  3. **Codex (`904f2278`)** has the smallest diff, exact window/link targets, the safest guarded manual fallback (tested in real tmux), and the most deterministic gate-file slow-shell PTY test, but needs fixes for its missing-ID `"attached"` cleanup bug (Finding 1), transient poll retry (Finding 2), and `destroy-unattached on` for late/wrong-window links (Finding 3).
