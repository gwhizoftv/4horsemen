# Issue 393: close the remote tunnel and report the outcome when the run ends

## Design

The desktop command learns how the run ended from the server's saved state, over
the SSH connection it already has. The server gets one hidden, read-only command,
`coord remote-watch`. It stays quiet while the run can continue and prints one
line when it ends.

### Messages between the two computers

| Line on the server's stdout | Printed by | Meaning |
| --- | --- | --- |
| `coord-link: <url>` | `remote-host` (unchanged) | One-time page link |
| `coord-run: <word>` | `remote-host`, after the link | This server can report run state. The word identifies this run |
| `coord-outcome: <word>` | `remote-watch`, or `remote-host` if the run has already ended | Exit code and closing text |

Each new word is base64url JSON, so it contains only word characters and hyphens
and is safe in the remote command. The run word holds the existing start identity
(session and creation time), or `manual`.

- **Older server:** it prints no `coord-run` line. The desktop never starts a
  watch and runs today's loop unchanged.
- **Older desktop:** it reads only `coord-link` lines and ignores the new ones.

### When a run has ended (server)

Add one helper beside the `remote-host` branch, used by both commands. It looks
for a live claim **before** reading saved state, because the coordinator saves its
cleanup result before it releases its claim. The first matching row applies.

| Observation | Result |
| --- | --- |
| Runtime missing, claim live (a wipe in progress) | Keep watching |
| Runtime missing, no claim | Ended: removed, code 4 |
| Saved identity differs from the run word | Ended: replaced by a new run, code 4 |
| Abandoned | Ended: code 4 |
| Completed, hooks or cleanup unfinished, claim live | Keep watching |
| Completed, hooks or cleanup unfinished, no claim | Ended: code 3, with the existing recovery text |
| Completed, cleanup recorded | Ended: code 0 or 3 |
| Not finished, and a claim is live or the tmux session exists | Keep watching (covers paused, held, waiting for the owner, and a coordinator stopped with `q`) |
| Not finished, no claim and no session in two polls in a row | Ended: detached, code 4 |
| Saved state unreadable, or a probe throws | Keep watching. This never proves an end |

Manual mode has no saved state. It has ended when its tmux session is missing and
no workspace-wide claim is live in two polls in a row. `coord detach manual` holds
that claim until the clones are back on the base branch, so the desktop waits for
it. This is code 0.

Two polls are needed because `tmux has-session` also returns nonzero when tmux
itself fails. One failed probe must not close the tunnel of a live run.

"Unfinished" needs its own predicate. The existing completion status returns
"Needs attention" as soon as one hook fails, even while cleanup is still running.

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Completed cleanly, or manual mode was detached |
| 1, 2 | Connection, startup or usage error (unchanged) |
| 3 | Completed, but a hook, clone reset, cleanup or review record needs attention |
| 4 | Ended without completing: abandoned, detached, replaced or wiped |
| 129, 130, 143 | Interrupted by a signal (unchanged) |

### The finished page

The issue says not to support reloading it. The page already keeps showing a
finished report after its connection closes. The desktop therefore waits 3 seconds
after the outcome, longer than the page's 2 second refresh, so the page does not
stay on "Cleanup pending". It then closes the tunnel.

If the run has already ended when `coord remote` starts, `remote-host` still
finishes owed hooks and cleanup as it does today. The desktop then prints the
outcome without opening a tunnel or a browser.

## Exact File List to be changed or deleted

No files are deleted.

### 1. `src/issueReport.ts`

- Export `cleanupPending(start, state)`: the saved teardown has a null exit code,
  or `outstandingHooks` is true. `completionStatus` uses it for its existing
  "Cleanup pending" test.
- Move the block of `renderIssueReport` that prints the pull request, merge and
  publication error into a private `publicationLines` helper. Report output must
  stay byte-for-byte the same.
- Export `runOutcome(start, state)`, returning `{ code, text }`. The text has, in
  order:
  1. `Issue <n>: <status>`, where the status is Abandoned, the existing
     completion status, or Detached.
  2. For a completed run, `finalReviewLines` and `completionLines`. These already
     cover failed hooks, refused clone resets and an unposted review record.
     For a detached run, `Resume with coord <n>.`
  3. `publicationLines`, which includes the pull request link when there is one.

### 2. `src/remote.ts`

- Export the `RemoteOutcome` type and `remoteLine(name, value)`, which encodes the
  two new lines. Add a private reader that accepts an outcome only if its code is
  an integer from 0 to 255 and its text is a string.
- Let the local `run` helper take the coord subcommand, and remember whether the
  login shell or the fallback worked. The watch uses the same one.
- Add a `watch` mode to the local `ssh` helper. It keeps the 20 second startup
  limit and the kill on Ctrl-C, but does not repeat shell startup messages. It
  passes `BatchMode=yes`, because `ssh -S` with a missing socket opens a direct
  connection and could otherwise ask for a password.
- After the existing link checks, return at once if `remote-host` already reported
  an outcome.
- Change the loop as sketched here. The existing check and reconnect code stays.

```ts
while (!abort.signal.aborted) {
  // Without a live master, ssh would open a second, direct connection.
  if (runWord && !lost && !watching) startWatch();   // stores its result in `seen`
  await wait(3000, undefined, { signal: abort.signal });
  if (seen) {
    ended = readOutcome(seen.stdout);
    if (ended) {
      await wait(3000, undefined, { signal: abort.signal }); // let the page show the final report
      return ended.code;
    }
    // 255 or a local kill means the connection failed, so watch again once it is back.
    if (seen.status !== null && seen.status !== 255) { runWord = undefined; /* say so once */ }
    clearWatch();
  }
  // existing check, "Lost the connection", reconnect and "Reconnected" code
}
```

- If the watch itself fails on the server, print one line saying that the run
  cannot be followed and that Ctrl-C closes the tunnel. Then keep today's behavior.
- In `finally`, after the master has exited and the temporary folder is gone,
  print `Closed the connection to <host>.` and then the outcome text. The outcome
  is therefore always the last output.

### 3. `src/cli.ts`

- `remote-host`: once the inner command has sent its link and released its claim,
  print `coord-run`. Also print `coord-outcome` if saved state already proves the
  end. A missing tmux session alone is not enough here.
- `remote-watch <request> <run>`: add it next to `remote-host`, before general
  argument parsing. It decodes the request with `remoteRequest`, resolves the
  workspace as `--product` does, and checks the table above at the workspace's
  configured poll interval. It never takes a claim, changes state, or starts or
  restores anything.
- On each poll the watch writes an empty line. When the desktop has gone, that
  write fails with `EPIPE` and the watch exits. Without it, every Ctrl-C or dropped
  connection would leave a process on the server until the run ended.
- For manual mode, look up claims with issue number 0. No issue has that number,
  so only workspace-wide claims match. Explain this in a comment.
- Change the `remote` help text from "Keep this command open while viewing" to say
  that it closes by itself when the run ends. `remote-watch` stays out of help, as
  `remote-host` does.

### 4. `docs/setup-workspace.md`

In "View agents from another computer":

- Describe when the command exits by itself, what it prints, and the exit codes.
- Say that it stays open while a run is paused, held, waiting for the owner or
  reconnecting, and that Ctrl-C closes only the tunnel.
- Say that a finished run prints its outcome instead of reopening the page, and
  correct the two sentences that tell the owner to reopen the report.
- Say that an older server keeps the tunnel open until Ctrl-C.

### 5. Tests

- `test/issueReport.test.ts`
- `test/cli.test.ts`
- `test/remoteView.test.ts`

## Exact file list to be created

None. Every change belongs to an existing module or test file.

## Reuse and Scope

Reused without change:

- `completionLines`, `finalReviewLines`, `completionStatus` and `outstandingHooks`
  supply the closing text and cleanup state.
- `issueIdentity`, `startIdentity`, `existingIssueRuntime` and `resolveStart` find
  the run and detect a replacement, including older nested runtimes.
- `currentRunner` reports live claims. The injected `sessionExists` with
  `sessionName` reports the tmux session.
- `remoteRequest`, the `send` wrapper in `remote-host`, and the startup marker,
  login fallback, reconnect loop and `finally` cleanup in `src/remote.ts`.
- Test fixtures: the fake `ssh` and `coord` scripts in `test/remoteView.test.ts`,
  `registeredWorkspace` and `fakeLoop` in `test/cli.test.ts`, and `start` and
  `complete` in `test/issueReport.test.ts`.

The coordinator, teardown, browser daemon, page, claims and saved-state format do
not change. There are no new files or dependencies.

## Tests

Every new case fails today because neither the new lines nor the watch exists.

**`test/issueReport.test.ts`**, one new case, no processes:

- A clean completed run gives code 0 and includes the pull request link.
- A failed hook with a refused clone reset gives code 3 and names both.
- A failed hook with teardown still null counts as cleanup pending.
- An abandoned run with a pull request gives code 4 and keeps the link.

The existing report cases cover the moved publication lines.

**`test/cli.test.ts`**, using the in-process CLI, plain fixture directories and a
stubbed session probe. No Git repositories, SSH or tmux.

1. Extend "answers remote-host with one private line…" to expect the `coord-run`
   line for manual, new and live runs, and also `coord-outcome` for the completed
   run.
2. New: the watch waits for proof. A single watch is driven by its own empty
   lines, one state change per poll:
   - paused with a live claim
   - claim released but session present
   - session missing for one poll, then present again
   - completed with a failed hook, a live claim and teardown null
   - teardown saved with a refused reset, then the claim released

   Only the last may produce an outcome, with code 3, the hook, the refusal and
   the pull request link.
3. New: the remaining endings, on one shared runtime, one short watch each:
   detached, cleanup stalled without a claim, abandoned, replaced and wiped.
   Manual mode must wait for a live detach claim and then give code 0. A stdout
   error must end the watch without an outcome.

**`test/remoteView.test.ts`**, using the built CLI with fake `ssh` and `coord`.
The fake `coord` gains a `remote-watch` reply. The fake `ssh` can report a healthy
connection, and a successful reconnect recreates the socket file.

1. New: the run ends while the connection is down. The first watch exits 255 and
   the second returns the outcome. Expect "Reconnected", exit code 0, two watches
   with the same run word, the outcome as the last output, an `-O exit` that
   reached the socket, and no `coord-view-` folder left. Only one failed
   connection is needed. The existing case already covers repeated failures.
2. New: a run that has already finished returns code 3 without a port forward or
   a browser.
3. New: a watch that exits 2 prints the notice once and leaves the tunnel open
   until it is interrupted.
4. Extend the existing Ctrl-C case for a foreground browser opener with a watch
   that is still running. The command must still return 130 promptly.

The older-server requirement is covered by the existing tunnel case. Its server
sends only `coord-link`, and the case already asserts that `coord` was started
exactly once.

Implementers run these files in full, in their own clone:

```sh
pnpm exec vitest run --config vitest.config.ts test/remoteView.test.ts test/issueReport.test.ts
pnpm exec vitest run --config vitest.system.config.ts test/cli.test.ts
pnpm lint
pnpm typecheck
```

While planning, I checked the SSH assumptions with OpenSSH 10.5 and a temporary
local server:

- A session sharing the connection exits 255 when the master is killed or told to
  exit, and also when the remote process is killed.
- A remote command's own exit code 2 arrives as 2.
- In all three disconnect cases, including killing the desktop's `ssh`, the server
  process got `EPIPE` on its next write.

## Alternatives Rejected

- **Ask the browser daemon through the tunnel.** It drops a page when the run is
  detached or abandoned, so it cannot say which happened. It can also be restarted
  separately from the run.
- **Run a one-time status command on every check.** Each call would load the
  server user's interactive login shell and start Node, every few seconds for
  hours. One quiet process costs far less.
- **Keep `remote-host` running as the watch.** Older desktops wait for it to exit
  before opening the page. Running it again after a dropped connection could also
  resume a run that the owner had stopped.
- **Parse `coord status`.** Its text is for people and does not identify the run,
  so a replaced run could be reported as the original.
- **Keep the tunnel open for the finished page.** The issue says this is not
  needed, and it is the cause of the reported problem.

## Risks and Mitigations

- **Closing the tunnel of a live run.** Only saved state or two missing-session
  polls with no live claim can end the watch. Connection loss, unreadable state
  and failed probes never do.
- **Reporting before cleanup finishes.** The claim is read before the state, and
  pending cleanup with a live claim keeps waiting, even after a hook has failed.
- **Cleanup that will never finish.** If the coordinator stopped partway, no claim
  is live. The command exits 3 with the existing recovery instructions instead of
  waiting forever.
- **Processes left on the server.** The empty line on each poll ends a watch whose
  desktop has gone. After a silent network failure, it lasts until the server's SSH
  service notices the loss, or until the run ends.
- **The watch fails while the tunnel works**, for example during `coord update`.
  The desktop says so once and falls back to today's behavior.
- **Manual clones refused after the terminals closed.** Manual mode saves no
  cleanup result, so the desktop reports only that it was detached. The refusal is
  shown where `coord detach manual` ran. Saving it would need a new state file,
  which the issue does not ask for.
- **Scripts that relied on the command never exiting.** The new exit codes do not
  overlap the existing error and signal codes, and they are documented.

## Conclusion

Add a read-only `remote-watch` command on the server and have the existing desktop
loop follow it. This meets each acceptance criterion using the current claims,
saved state and report text. Three source files, one document and three existing
test files change. Older servers and older desktops keep working as they do today.
