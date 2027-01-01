## Exact File List to be changed or deleted

- `src/remote.ts`
- `src/cli.ts`
- `test/remoteView.test.ts`
- `test/cli.test.ts`
- `docs/setup-workspace.md`

## Exact file list to be created

None. The existing remote command, CLI dispatch, remote fixture, CLI fixture, and setup documentation have the required extension points; no new production or test file, type, dependency, or fixture repository is necessary.

## Reuse and Scope

Extend the existing private `remote-host` request format in `src/remote.ts`: reuse `remoteRequest` for validating the same base64url key/product/agent payload and retain the existing `coord-remote-started`, `coord-remote-missing`, SSH control-socket, signal, reconnect, browser, and socket-directory cleanup machinery. Add a separate, internal `remote-state` reply prefix carrying a bounded JSON object for `active`, `complete`, `needs-attention`, `abandoned`, `detached`, or `manual-detached`. The payload is versioned and carries only the terminal report/status needed by the desktop; it is never a shell fragment, URL, or unauthenticated public-browser resource.

In `src/cli.ts`, add a hidden `remote-state` handler before the ordinary command parser. It will validate the payload with `remoteRequest`, resolve the server product/workspace using the same existing workspace helpers as `remote-host`, and read without mutating the run:

- For an issue, reuse `readStartState`, `readCursorsState`, `issueRuntimePaths`, `existingIssueRuntime`, `outstandingHooks`, `completionStatus`, and `renderIssueReport`. A state with `abandoned` is terminal immediately. A completed state remains `active` until outstanding hooks and teardown have finished; only then return `complete` or `needs-attention`. Preserve compatibility for an older completed runtime with no teardown record by accepting it as terminal only after its issue session is no longer live. Otherwise detect explicit/no-longer-attached issue detachment from the same session liveness used by the terminal lifecycle, while paused, held, and owner-waiting runs remain active because their session still exists.
- For manual mode, use `sessionName("manual", workspaceUiIdentity(...))` and the existing injectable `sessionExists` path. A missing manual session after remote startup is `manual-detached`; no durable manual-state file is needed.
- Terminal issue replies use `renderIssueReport`, which already includes the PR URL, completion status, failed post-completion hooks, and refused clone resets with redaction. Manual detachment gets a short, complete message instead.

In `src/remote.ts`, after the tunnel and browser are ready, poll this internal command through the existing multiplexed SSH control connection at the current three-second cadence. An in-range reply decides the terminal outcome; an SSH/transport failure merely triggers the existing reconnect path and cannot decide that the run ended. On a successful reconnect, immediately retry state polling, so a run that ended during the outage is reported then. If the server returns the recognizable “unknown command” diagnostic for `remote-state`, disable polling for that connection and retain today's tunnel-open-until-interrupt behavior. Do not interpret missing/corrupt output, a generic remote error, or a dropped SSH connection as old-server support or as completion.

On a terminal reply, print the server report followed by one final outcome line, let the `finally` block issue the existing `-O exit`, remove the `coord-view-*` socket directory, and remove signal handlers. Return `0` for a clean completed run or normal manual detach, `1` for completed cleanup needing attention, `2` for an abandoned issue, and `3` for a detached issue; preserve `130`/`129`/`143` for Ctrl-C/SIGHUP/SIGTERM and `1` for startup or tunnel errors. The old-server path, paused/held/waiting states, and Ctrl-C continue to leave the remote server work running.

No new abstraction is needed outside these files. Reuse the `remoteView` fake SSH/coord shell fixture in `test/remoteView.test.ts` for transport behavior, and the existing `runCli` workspace/lifecycle fixtures in `test/cli.test.ts` for server-side state classification. No real Git remote, agent clone, or live SSH fixture is required because the behavior is process/protocol state over the already exercised fake master and dependency-injected session probes.

## Tests

Extend `test/cli.test.ts` with focused cases for `remote-state` using the existing fixtures and injected `sessionExists`:

- Keep paused, held, owner-question, cleanup-pending, and live-session issue states as `active`; table-test completed clean, completed with failed hook/refused reset, abandoned, and missing-session detached outcomes.
- Assert that completed reports contain the PR URL and final cleanup details, and table-test live versus detached manual mode.
- Assert invalid/foreign requests fail through the existing command/request validation and do not acquire or mutate workspace state.

Extend `test/remoteView.test.ts` without new integration infrastructure:

- Feed `active` followed by each terminal `remote-state` reply and assert the command closes the control master, returns the specified exit code, prints the PR/failure/refusal report and final outcome, and leaves the injected temporary directory empty.
- Combine cleanup-pending with a later clean result, and combine a failed SSH state poll/reconnect with a terminal state reached during the outage; assert the report appears only after reconnect and that a network failure alone never exits.
- Assert an older server's recognizable unknown-command reply keeps the old tunnel loop until Ctrl-C, including successful Ctrl-C cleanup and the existing 130 exit. Retain and extend the existing pause/startup/reconnect assertions rather than adding new loop-count stress cases.

Implementation validation, with each changed test file run in full:

```sh
pnpm test:fast -- test/remoteView.test.ts
pnpm test:system -- test/cli.test.ts
```

Also run the plan artifact/format validation supplied by the coordinator. Do not run the full suite for this change; the coordinator owns final checks and the current action assigns only coordination-evidence validation.

## Alternatives Rejected

- **Polling a browser route through the forwarded port:** the one-time launch credential is consumed by the page and is intentionally not a second control API. Reusing or exporting it would weaken the owner-UI credential boundary and would still leave manual detachment difficult to observe.
- **Keeping `remote-host` alive as the sole monitor:** it would die with the SSH session during a network drop and require lifecycle recovery after reconnect. Explicit state polling over the multiplexed master cleanly separates reconnect from run completion.
- **Treating a failed SSH check or a missing daemon as terminal:** either can result from a transient network or daemon restart and violates the reconnect requirement. Only an authenticated, validated state reply from the current server may finish the local command.
- **Replacing the existing daemon/terminal lifecycle or adding a remote-state daemon endpoint:** the CLI already owns workspace resolution and durable state reads, and the SSH control channel already supplies the required private transport. A new endpoint or watcher would add duplicate authority and credential scope.
- **Inferring old-server support from any status error:** that could silently strand a newer server after a malformed request or temporary server failure. Compatibility is limited to the exact unknown-command response.

## Risks and Mitigations

- **Completion before cleanup finishes:** the terminal condition is explicit rather than `completed` alone; outstanding hooks and a `teardown.exitCode === null` state remain active until cleanup records the final exit, while the existing redacted report supplies failures and clone-reset refusals.
- **A detach could be confused with a transport outage:** detach is inferred only by a successful server-side session probe; SSH failures, unsupported replies, and malformed replies remain nonterminal and follow reconnect/preserve-current behavior.
- **An old server or old runtime can behave differently:** exact old-command detection disables monitoring for old servers, and the legacy no-teardown case waits until its session is gone. New paused or held runs are not mistaken for completion because active issue sessions remain live.
- **SSH or opener children could leak:** terminal outcomes use the existing single `finally` path, which closes the multiplexed master and recursively removes only its freshly created `coord-view-*` directory; tests assert both control exit and temporary-directory cleanup.
- **Sensitive report data could cross the protocol:** the reply reuses the already redacted `renderIssueReport` and a small typed status union, with no lifecycle token, private ballot, agent response bytes, or arbitrary filesystem content. Output length and protocol parsing are bounded before printing.
- **Exit codes could become ambiguous:** the plan fixes one table and tests it directly: `0` clean complete or normal manual detach, `1` completed with cleanup attention, `2` abandoned, `3` detached issue, and existing interrupt/startup codes unchanged. The final textual outcome remains authoritative for people and scripts may use the documented codes.

## Conclusion

Implement a minimal private `remote-state` protocol shared by `src/cli.ts` and the existing `coord remote` monitor. Modern servers will report durable terminal outcomes and cleanup-safe reports, temporary SSH failures will continue reconnecting, and older servers will retain today's Ctrl-C-only behavior. The exact five-file scope reuses existing state, reporting, session, SSH, fixture, and documentation mechanisms without new dependencies or new files.
