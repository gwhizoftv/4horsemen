# Close the remote tunnel when its run ends

Keep the existing SSH master, loopback forward and browser launch. Ask the server for a read-only snapshot on the existing three-second check cycle. The terminal must be able to report the result even if the browser never connected or its page has already been revoked.

## Exact File List to be changed or deleted

- `src/remote.ts` — negotiate and validate the private status messages, poll over the master, print the outcome and return through the existing cleanup path.
- `src/cli.ts` — advertise the registered target from remote-host, implement the internal remote-status command and update remote help.
- `src/terminal.ts` — pass an optional registration callback from the terminal workspace to the headless link factory.
- `src/xtermOwnerUi.ts` — supply the successful registration's identity to that callback.
- `src/coordinatorRunner.ts` — allow a read-only lookup of the workspace-wide manual detach claim.
- `src/issueReport.ts` — export the existing completion detail formatter for the remote summary.
- `test/cli.test.ts` — cover host negotiation and state transitions in the existing remote CLI fixtures.
- `test/remoteView.test.ts` — exercise the desktop loop and local cleanup with the fake SSH master.
- `docs/setup-workspace.md` — update “View agents from another computer” for both command forms.

No deletions.

## Exact file list to be created

None. The existing CLI, remote client and report modules already own these responsibilities.

## Reuse and Scope

### Bind the observation at launch

1. Include an optional `watch: 1` in the first base64url JSON word. Keep the separate agents word and all `request` validation. Today's `remoteRequest` reads just key and product from that object, so an older host still starts once. Recognize the opt-in on a new host. Preserve the single private `coord-link:` reply for callers that omit it.
2. For that opt-in only, thread a callback through the nested `runCli` dependencies into the terminal creation in `runIssue` and `defaultManualUi`. Have `defaultTerminalBackend.create` pass it to `remoteLink` in `src/xtermOwnerUi.ts`. After successful registration and link validation, take the root, key, start and primary already used for that registration. This avoids a second, racy lookup and keeps the URL return type, `remoteReply`, completed-link recovery and EPIPE handling intact.
3. Send one additional private `coord-watch-v1:` JSON line via `send` with `{key, run, socket, primary}`. Use the request's string key and the existing `sha256` on fixed-order JSON tuples. Bind the run to root, key and the registration's start identity (null start for manual). Fingerprint the socket path separately from the server PID, session name, id and creation time in `PrimaryIdentity`. Both tmux fields are null for a report without a primary. Require exactly one well-formed matching advertisement to enable polling. Otherwise retain the old check-only loop. Never put the link, code, viewer credentials, claim tokens or registration object in commands or diagnostics.

### Read the result without launching anything

Dispatch `coord remote-status <word> <binding>` separately from remote-host. Reuse the normalized first word without the agent selection, and base64url-encode the validated watch data as the binding. Resolve product against the host home exactly as at startup. Use `resolveStart` with the product and `existingIssueRuntime` for numeric keys, including legacy layouts. Recompute the run fingerprint from server data. A missing, unreadable, conflicting or changed runtime yields no terminal result. Never start, claim, resume, recover hooks, register a page, signal a process or alter state from this command.

Return one tagged `coord-status-v1:` JSON line with the binding and an outcome of pending, completed, abandoned or detached. Only detached and pending apply to manual mode. Include a nullable PR URL for terminal issues. Completion adds a final status (Complete or Needs attention), cleanup code (0, 1 or 2, default 0 for legacy) and detail lines. Use the existing Zod dependency for a shared strict schema. All valid replies use command exit 0 so a broken SSH channel cannot masquerade as a failed run. Apply these rules in order.

1. For an issue read `readStartState` and `readCursorsState`. Saved abandonment wins, including an owner answer. Report abandonment even if the agent windows remain.
2. For saved completion, stay pending while `outstandingHooks` is true or the teardown exit code is explicitly null. This includes missing hook rows, deferred cleanup and a failed hook followed by unfinished teardown. Never fall through to detach here. Wait for the issue coordinator or recovery claim to finish, then reread the saved result. Older completed issues without a teardown record retain the existing `recoverCompletion` semantics after startup recovery. Use `completionStatus` only after these gates. Its “Needs attention” can precede the end of cleanup.
3. For an unfinished issue keep watching while the coordinator owns it, including pauses, holds and owner questions. A stopped console alone leaves its agent session available. For manual mode use `workspaceUiIdentity` and the workspace root. Let `currentRunner(root, null)` select only live, owned, workspace-wide records from `records`, preserving numeric behavior. Wait out an applicable start or detach claim, especially the manual clone checks after the windows close.
4. Only consider detach for a previously registered live primary. Use `sessionName` with the resolved workspace identity and the injected `ProcessRunner` for a bounded, read-only `tmux -u list-sessions -F` with the five primary fields. Require a valid listing on the original socket proving the exact session absent or replaced, or the specific no-server diagnostics recognized by `samePrimary` in `src/xtermDaemon.ts` for that socket. Treat a different socket, timeout, malformed listing, missing tmux and other errors as unknown. Recheck ownership, issue identity and state after the asynchronous probe before declaring detach. Completion and abandonment still take precedence. Dry runs and refused manual preflight leave a live session.

For terminal responses include the saved PR URL when present. For completion reuse `completionLines` and `completionStatus` from `src/issueReport.ts` for failed hook names, errors, cleanup code, warnings and each refused reset with its reason and recovery advice. Include any final review comment warning. Send only final details, excluding raw logs, cursor dumps and ballot data.

### Finish on the desktop

Reuse `ssh`, `shellQuote` and the successful login or fallback PATH setup. Issue one quiet BatchMode status command at a time through the same control socket after a healthy check and immediately after successful reconnection. Keep its stderr private, cap captured output and retain its timeout through close. Only startup uses the progress marker to clear a deadline. Failed SSH, timeout, unsupported or malformed replies, duplicate frames, wrong identities and pending states cannot end a run. Accept only a successful command with one valid matching frame amid login noise. Keep `control("check")` responsible for loss detection and the existing BatchMode reconnect with the same forward. Before discarding a failed master's socket, attempt `control("exit")` if still present and recheck abort. Never replay remote-host or reopen the browser.

Use the existing abort listener to kill and reap an in-flight probe. Check for abort after awaits before interpreting results or removing a socket. Preserve SIGINT 130, SIGHUP 129 and SIGTERM 143. On a terminal result suppress any late opener warning, print safe detail lines, the PR link and a final line naming the issue or manual mode and its outcome. Use `redactDiagnostic` on individual diagnostics, filter link/credential markers and allow only a safe web URL for the PR. Return through `finally` to await `-O exit`, remove the private directory and unregister signal listeners. No background poller survives the return.

Document exit 0 for clean completion or intentional detach, 1 for abandonment or completion needing attention, and 2 for teardown error code 2. Include an issue resume hint on detach. Explain pending cleanup, reconnect, Ctrl-C, old hosts and that automatic closure ends access to reload the finished page. Preserve the existing instructions for rerunning the command to recover interrupted work.

## Tests

- In `test/cli.test.ts`, extend the one-private-line remote-host test with negotiated replies using the same `registeredWorkspace`, fake terminal registration and `fakeLoop`. Retain the old reply and startup-count assertions. Exercise the read-only command with injected tmux results and `claimRunner` guards. Check a live paused/held owner wait, a stopped runner with a live primary, uncertain probe, confirmed issue and manual detach after claim release, and abandonment. Verify no repeated launch, mutations or recovery from polling.
- In the same file use `mutateCursorsState` on the same issue to walk the independent gates once each. Check missing/running hooks, a failed hook with teardown pending despite lost tmux, then saved refusal and final PR/status details. Check clean, legacy, teardown-error and replaced-run snapshots with direct state changes. Use plain workspace folders and stub processes throughout.
- In `test/remoteView.test.ts`, extend `fixture` to distinguish status from BatchMode master reconnects, allow natural exit, and check the logged socket directory is gone after close. Keep the old-host reconnect and signal cases. Add a negotiated drop followed by one successful reconnect whose first status reports clean completion, and a healthy connection with an invalid reply followed by a needs-attention result. Assert one launch, final lines, codes, no private output and master exit. Interrupt one blocked status request to prove prompt 130 and reachable master cleanup. Use direct parser/output cases for the remaining outcomes. Reuse the existing child deadline and opener stubs, with no new retry loops or real network, Git or tmux setup. In both test files retain exact request assertions for paths and agents, adding the negotiated watch field to desktop requests.

During implementation run `pnpm build` for the spawned CLI, `pnpm test:fast test/remoteView.test.ts` and `pnpm test:system test/cli.test.ts` in full.

## Alternatives Rejected

Watching the browser feed would compete for its credential and lose detach and abandonment when the page is revoked. Parsing console text or treating a missing SSH master as completion would confuse a temporary interruption with a final result. Repeating remote-host can resume work and repeat recovery effects.

## Risks and Mitigations

The last tmux session can disappear before the teardown write. Give durable completion priority and wait for the saved cleanup result. A session name can be reused during an outage. Compare the original registration and reject results for another run. Reuse the existing sequential tunnel loop and separate the short probe timeout from startup so a hung request cannot block Ctrl-C or launch a second coordinator.

## Conclusion

The server supplies the outcome for the registered run. The desktop prints it once and releases its tunnel, including when the run finished during a network outage. Server cleanup and ownership remain with the existing coordinator.
