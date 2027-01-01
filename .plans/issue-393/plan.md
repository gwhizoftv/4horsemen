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
| `coord-run: <word>` | `remote-host`, after the link | This server can report how the run ends. The word identifies the run |
| `coord-outcome: <word>` | `remote-watch`, or `remote-host` if the run has already ended | Exit code and closing text |

Each new word is base64url JSON, so it is safe in the remote command. The run word
holds two values:

- `start`: the existing start identity (session and creation time), or null for
  manual mode.
- `primary`: the tmux session that the page was registered with, as the existing
  `PrimaryIdentity` (socket path, server process, session ID, creation time and
  name). It is null when the page was registered for a completed run.

Both values are captured when the page is registered, before the inner command
releases its claim:

- The start identity comes from the start state that `runIssue` read at the
  beginning and already checks again before each link. Live and completed links
  send the same value.
- The session is the one that the live page was registered with.

`remote-host` never looks either value up itself. Later reads are only compared
with them. If the run is wiped or replaced as soon as the claim is released, the
desktop is still bound to the original run.

- **Older server:** it prints no `coord-run` line. The desktop never starts a
  watch and runs today's loop unchanged.
- **Older desktop:** it reads only `coord-link` lines and ignores the new ones.
- **Connection already gone:** Node reports a failed write only after the write has
  returned. Both server commands therefore keep their stdout error listener for one
  more event loop turn after their last line. Otherwise a command whose desktop has
  gone crashes with an unhandled `EPIPE` while it reports the end of the run.

### When a run has ended (server)

One helper beside the `remote-host` branch decides this for both commands. For an
issue it reads the live claim, then the saved state, then the tmux session. The
claim comes first because the coordinator saves its cleanup result before it
releases its claim. The first matching row applies.

| Issue run | Result |
| --- | --- |
| Saved start identity differs from the run word | Ended: replaced by a new run, code 4 |
| Not finished, and another session now has the watched session's name | Ended: detached and opened again, code 4, even if the new session has a live coordinator |
| This issue has a live claim | Keep watching: running, cleaning up, retrying cleanup, detaching or being wiped |
| Abandoned | Ended: code 4 |
| Completed, hooks or cleanup unfinished | Ended: code 3, reported as unfinished cleanup |
| Completed, cleanup recorded | Ended: code 0 or 3 |
| Not finished, watched session confirmed gone | Ended: detached, code 4 |
| Runtime missing, and the watched session is gone or was null | Ended: removed, code 4 |
| Anything else, including unreadable state or a failed probe | Keep watching |

| Manual mode | Result |
| --- | --- |
| Another session now has the watched session's name | Ended: detached, code 0 |
| Watched session confirmed gone, no live workspace-wide claim | Ended: detached, code 0 |
| Anything else | Keep watching |

- **Confirmation:** an end is reported only if a second full check, made straight
  after the first, gives the same result. This catches `coord detach manual`
  starting between the claim check and the session check. That command holds its
  claim until the clones are back on the base branch.
- **Claims:** only a claim whose issue number matches counts for an issue. Another
  issue's cleanup, or `coord reset-clones`, does not delay this one. Recovery keeps
  the issue's own claim while it also holds the workspace. Today `currentRunner`
  returns whichever of those two the directory listing gives first, so the claim
  records must be put in a fixed order, with the issue's own claim first.
- **Saved results during a retry:** a live claim outranks a saved cleanup code.
  Recovery can retry a saved code 2, or a review comment that was not posted,
  without clearing the old result.

### Why unfinished cleanup is an end

Waiting longer cannot help once no process holds the issue's claim. Completing a
run saves a null cleanup code. The coordinator then exits normally if a hook was
interrupted, and recovery exits if another issue holds the clones. Nothing updates
the saved result until someone runs `coord <n>` again. Waiting would leave the
terminal open forever, which is the problem in this issue.

The closing text never calls this a clean completion. It starts with
`Issue <n>: Completed, but cleanup did not finish. Run coord <n> on the server to resume it.`

### Checking the tmux session

One bounded, read-only command lists the sessions on the registered socket:

```sh
tmux -u -S <socket> list-sessions -F '#{session_id}:#{session_created}:#{pid}:#{session_name}'
```

| Reply | Meaning |
| --- | --- |
| Valid rows, including the watched one | Open |
| Valid rows with the same name but a different ID, creation time or server | Reopened |
| Valid rows without that name, or tmux says that no server is running | Gone |
| Timeout, permission error, missing tmux or malformed rows | Unknown, keep watching |

This replaces the earlier `sessionExists` check and its two-poll rule. That check
treats every tmux error as a missing session, and it matches `coord-42` when asked
for `coord-4`.

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Completed cleanly, or manual mode was detached |
| 1, 2 | Connection, startup or usage error (unchanged) |
| 3 | Completed, but publication, a hook, clone reset, cleanup or the review record needs attention or is unfinished |
| 4 | Ended without completing: abandoned, detached, replaced or wiped |
| 129, 130, 143 | Interrupted by a signal before the run ended (unchanged) |

### The finished page

The issue says not to support reloading it. The page already keeps showing a
finished report after its connection closes. When the outcome arrives, the desktop
prints `The run has ended. Closing the connection.` and waits 3 seconds, longer
than the page's 2 second refresh, so the page does not stay on "Cleanup pending".
It then closes the tunnel. Ctrl-C during that wait only shortens it: the command
still prints the outcome and returns its code.

If the run has already completed when `coord remote` starts, `remote-host` still
finishes owed hooks and cleanup as it does today. The desktop then prints the
outcome without opening a tunnel or a browser. An issue that was already abandoned
keeps today's error message.

## Exact File List to be changed or deleted

No files are deleted.

### 1. `src/issueReport.ts`

- Add a private `cleanupPending(start, state)`: the saved teardown has a null exit
  code, or `outstandingHooks` is true. `completionStatus` uses it for its existing
  "Cleanup pending" test. `runOutcome` needs it separately because
  `completionStatus` returns "Needs attention" as soon as one hook fails, even
  while cleanup is unfinished.
- Move the block of `renderIssueReport` that prints the pull request, merge and
  publication error into a private `publicationLines` helper. Report output must
  stay byte-for-byte the same.
- Export `runOutcome(start, state, reopened = false)`, returning `{ code, text }`.
  The text has, in order:
  1. `Issue <n>: <status>`: Abandoned, the unfinished cleanup sentence above, the
     existing completion status, or Detached.
  2. For a completed run, `finalReviewLines` and `completionLines`. These cover
     failed hooks, refused clone resets and an unposted review record. For a
     detached run, `Resume with coord <n>.`, or, if its session was opened again,
     that the same command shows the new one.
  3. `publicationLines`, for every status, so an abandoned or detached run keeps
     its pull request link.
- A completed run with a failed publication returns code 3. The run loop does not
  complete a run in that state today, so this is only a guard. The report and the
  page do not change.

### 2. `src/coordinatorRunner.ts`

- In the private `records` helper, sort the file names before reading them:
  `readdirSync(dir).sort()`. Names start with an issue number or `all`, and digits
  sort before letters, so an issue's own claim always comes before a workspace-wide
  one. Say so in a comment.
- `currentRunner` itself does not change. It still prefers a coordinator, then the
  first record, which is now always the issue's own claim if there is one.
- The order belongs in `records` because a command that joins a starting issue
  waits for as long as `currentRunner` returns the same claim that blocked it. Both
  come from `records`. If only `currentRunner` preferred the issue's own claim, the
  two could differ, and that command would retry in a loop without pausing.

### 3. `src/tmux.ts`

- `remoteLink` takes an optional last argument, a callback that receives the
  `PrimaryIdentity` it registers. It is not called for a completed run.
- Export the existing "no server running" pattern as a constant.
- Export `primaryState(primary, runner, cwd)`, which runs the listing described above
  through the given process runner, with a 2.5 second limit. It returns open,
  reopened or gone, and throws when tmux gives no usable answer.

### 4. `src/terminal.ts`

- Add the optional callback to the `remoteLink` interface. Its result stays a
  string, so existing callers and mocks keep working.

### 5. `src/xtermDaemon.ts`

- Import that pattern instead of its own copy. Nothing else changes.

### 6. `src/cli.ts`

- Add an optional dependency beside `remoteReply` that receives
  `{ start, primary }`. Call it just before each of the three existing replies,
  once registration has succeeded:

  | Link | `start` | `primary` |
  | --- | --- | --- |
  | Manual mode | null | The registered session |
  | Running issue | `issueIdentity(issue, start)` from `runIssue` | The registered session |
  | Completed issue | The same value | null |

  `remoteReply` still receives only the URL, so its callers and tests do not
  change. If a live link fails and the completed link is used instead, only the
  completed values are sent.
- `remote-host`: keep the values it receives. Once the inner command has succeeded
  and released its claim, print `coord-run` with them, then `coord-outcome` if the
  helper finds that the run has ended.
- `remote-watch <request> <run>`: add it next to `remote-host`, before general
  argument parsing. It decodes the request with `remoteRequest`, rejects a
  malformed run word, and resolves the workspace once, as `--product` does. It
  checks at the workspace's poll interval, or every 3 seconds if that is shorter.
  It never takes a claim, changes state, or starts or restores anything.
- `remote-host` resolves the workspace before it runs the inner command, with the
  same `resolveStart` call. Nothing can then fail after the link has been sent.
- Both commands wait one event loop turn before they remove their stdout error
  listener, as described under "Messages between the two computers".
- Check the session with `primaryState` and the CLI's injected process runner.
- On each poll the watch writes an empty line. When the desktop has gone, that
  write fails with `EPIPE` and the watch exits. Without it, every Ctrl-C or dropped
  connection would leave a process on the server until the run ended.
- For manual mode, look up claims with issue number 0. No issue has that number,
  so only workspace-wide claims match. Explain this in a comment.
- Change the `remote` help text from "Keep this command open while viewing" to say
  that it closes by itself when the run ends. `remote-watch` stays out of help, as
  `remote-host` does.

### 7. `src/remote.ts`

- Export the `RemoteOutcome` type and `remoteLine(name, value)`, which encodes the
  two new lines. Add a private reader that accepts an outcome only if its code is
  an integer from 0 to 255 and its text is a string.
- Let the local `run` helper take the coord subcommand, and remember whether the
  login shell or the fallback worked. The watch uses the same one.
- Add a `watch` mode to the local `ssh` helper:
  - It passes `-o ProxyCommand=false`, so it can only use the existing connection.
    `BatchMode=yes` is not enough, because `ssh -S` with a missing socket still
    connects directly when key authentication works. With this option ssh exits 255
    instead, and it cannot prompt because it never reaches a server.
  - It stops ssh after 20 seconds without output. Each empty line restarts that
    limit.
  - It does not repeat shell startup messages, and it collapses runs of empty lines
    so the stored output stays small.
  - It can be stopped separately from the whole command.
- After the existing link checks, return at once if `remote-host` already reported
  an outcome.
- Change the loop as sketched here. At most one watch exists at a time.

```ts
follow(); // starts a watch if the server supports it and none is running
while (!abort.signal.aborted) {
  await wait(3000, undefined, { signal: abort.signal });
  const seen = watch?.result; // set once that ssh process has exited
  if (seen) {
    watch = undefined;
    ended = readOutcome(seen.stdout);
    if (ended) {
      // Say that the run has ended, then let the page show the final report.
      await wait(3000, undefined, { signal: abort.signal }).catch(() => undefined);
      return ended.code;
    }
    // 255 or a local stop means the connection failed. Anything else is a server error.
    if (!warned && seen.status !== null && seen.status !== 255) { warned = true; /* print the notice */ }
  }
  if ((await control("check")).ok) { lost = false; follow(); continue; }
  // Existing "Lost the connection" and reconnect code, with two additions:
  // stop the old watch and wait for it before reconnecting, keeping an outcome
  // it already received, and call follow() straight after "Reconnected".
}
```

- The notice says that the run's state cannot be read, that coord is still trying,
  and that Ctrl-C closes the tunnel. It is printed once. The watch is tried again
  every 3 seconds while the connection is healthy.
- In `finally`, stop any running watch and wait for it, then run the existing
  `-O exit` and folder cleanup. Then print `Closed the connection to <host>.` and
  the outcome text if there is one. The outcome is always the last output. Remove the
  signal handlers only after printing it, so a second Ctrl-C cannot cut it off.

### 8. `docs/setup-workspace.md`

In "View agents from another computer":

- Describe when the command exits by itself, what it prints, and the exit codes.
- Say that it stays open while a run is paused, held, waiting for the owner or
  reconnecting, and that Ctrl-C closes only the tunnel.
- Say that code 3 includes cleanup that stopped partway, and how to resume it.
- Say that a finished run prints its outcome instead of reopening the page, and
  correct the two sentences that tell the owner to reopen the report.
- Say that an older server keeps the tunnel open until Ctrl-C.

### 9. Tests

- `test/issueReport.test.ts`
- `test/cli.test.ts`
- `test/remoteView.test.ts`

## Exact file list to be created

None. Every change belongs to an existing module or test file.

## Reuse and Scope

Reused without change:

- `completionLines`, `finalReviewLines`, `completionStatus` and `outstandingHooks`
  supply the closing text and cleanup state.
- `issueIdentity` names the run from the start state that `runIssue` already holds.
  `startIdentity`, `existingIssueRuntime` and `resolveStart` find the saved run to
  compare with it, including older nested runtimes.
- `PrimaryIdentity` and `primaryIdentity` identify the tmux session. The daemon
  already registers each page with this value.
- `remoteRequest`, the `send` wrapper in `remote-host`, and the startup marker,
  login fallback, reconnect loop and `finally` cleanup in `src/remote.ts`.
- Test fixtures: the fake `ssh` and `coord` scripts in `test/remoteView.test.ts`,
  `registeredWorkspace` and `fakeLoop` in `test/cli.test.ts`, and `start` and
  `complete` in `test/issueReport.test.ts`.

Compared with the bound plan, four more source files change, by a few lines each.
The ballots require the exact registered session, and a callback gets it without a
second lookup that could fail or find a newer session. Sharing the tmux pattern
avoids a second copy that could drift. Sorting the claim records is one call, and
the watch then needs no claim lookup of its own. It is the order Node already
returned when I checked, so current behavior stays the same there.

The coordinator, teardown, page, how claims are taken and released, saved-state
format and SSH port forward do not change. There are no new files or dependencies, and no second server process
beyond the watch itself.

## Tests

Every new case fails at the issue baseline, `50e2dade`, because neither the new lines
nor the watch exists there.

**`test/issueReport.test.ts`**, one new case, no processes:

- A clean completed run gives code 0 and includes the pull request link.
- A failed hook with a refused clone reset gives code 3 and names both.
- A failed hook with teardown still null gives code 3, says that cleanup did not
  finish, and keeps the link.
- A failed publication gives code 3.
- An abandoned and a detached run, each with a pull request, give code 4 and keep
  the link.

The existing report cases cover the moved publication lines.

**`test/cli.test.ts`**, using the in-process CLI, plain fixture directories and a
stubbed process runner for the tmux listing. No Git repositories, SSH or tmux. The
fixtures already poll every 100 ms.

1. Extend "answers remote-host with one private line…". The mocked `remoteLink`
   reports a session. Expect `coord-run` with that session and the run's start
   identity for manual, new and live runs, and also `coord-outcome` for the
   completed run. Add one more completed launch whose output callback, on receiving
   the link line, replaces the saved run with a new start identity and a different
   pull request. Expect `coord-run` to keep the original identity, and
   `coord-outcome` to give code 4 without the new link.
2. New: the watch waits for proof. A single watch is driven by its own empty
   lines, one change per poll:
   - paused, with a live coordinator claim
   - claim released, and the tmux listing fails with a permission error
   - completed with a failed hook, teardown null, and both recovery claims live:
     the issue's own and the workspace-wide one
   - cleanup code 2 saved while both claims are still live
   - a refused reset saved with code 1, and only the issue's claim released

   Only the last may produce an outcome, with code 3, the hook, the refusal and
   the pull request link. The remaining workspace-wide claim must not delay it. The
   claim directory is listed in reverse for this case, so the workspace claim comes
   first. Without the sort, the watch then reports too early. This
   uses the file's existing way of spying on `node:fs`. The tmux listing must use
   the registered socket.
3. New: the remaining endings, on one shared runtime, one short watch each:
   - the last session closed and tmux reports no server
   - the same name reopened as a different session, with a live coordinator
   - teardown null with no claim
   - abandoned
   - replaced by a new start identity
   - wiped, first with a live wipe claim and then without it
   - manual mode, first with a live detach claim and then without it, giving code 0
   - manual mode reopened as a different session, giving code 0

   A stdout error must end the watch without an outcome. In tests 2 and 3, every
   outcome line is also followed by a late `EPIPE` event, as Node sends it. Without
   the extra turn, that event is unhandled and fails the run.

**`test/remoteView.test.ts`**, using the built CLI with fake `ssh` and `coord`.
The fake `coord` gains a `remote-watch` reply. The fake `ssh` runs a watch only
while the socket file exists, can report a healthy connection, and recreates the
socket on a successful reconnect.

1. New: the first watch exits 2, the connection drops, one reconnect succeeds, and
   the second watch returns the outcome. Ctrl-C arrives during the final wait.
   Expect:
   - one notice and one "Reconnected"
   - two watches with the same run word, both using `ProxyCommand=false`
   - the outcome's exit code rather than 130, with the outcome as the last output
   - an `-O exit` that reached the socket, and no `coord-view-` folder left

   One failure of each kind is enough. The existing case already covers a repeated
   reconnect failure.
2. New: a run that has already finished returns code 3 without a port forward or
   a browser.
3. Extend the existing Ctrl-C case for a foreground browser opener with a watch
   that is still running. The command must still return 130 promptly, and the watch
   process must be gone.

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

While planning, I checked these assumptions on temporary local servers, with
OpenSSH 10.5 and the installed tmux:

- A watch with `ProxyCommand=false` works through a live master and exits 255
  without one. With only `BatchMode=yes` it connected directly. The option also
  overrides a `ProxyJump` in the user's SSH configuration.
- A session sharing the connection exits 255 when the master is killed or told to
  exit, and also when the remote process is killed. A remote command's own exit
  code 2 arrives as 2.
- In all three disconnect cases, including killing the desktop's `ssh`, the server
  process got `EPIPE` on its next write.
- The tmux listing shows a new ID and creation time after a session is reopened
  under the same name. tmux reports "no server running" after the last session
  closes, and "Permission denied" for an unreadable socket.
- Claim files are not stored in name order. Node returned them sorted on this Mac,
  which put the issue's claim first, but its documentation does not promise that.
  The earlier version of this plan wrongly relied on it.
- With both claims live and the workspace claim listed first, `currentRunner`
  returned the workspace claim. That claim was also the one that blocked a second
  start, which is why the lookup and the blocking claim must share one order.

This branch already holds an implementation of the previous revision of this plan,
`df83504b8f56ff1a2d388208c83ef8ed46a44fbc`. The coordinator asked for it before the
roster changed and planning reopened. This revision does not depend on it, and its
commit changes only this file. That work gave two results that matter here:

- In a live trial over a temporary SSH server, a watch whose connection had died
  crashed with an unhandled `EPIPE`. The bound plan and the previous revision both
  missed this. The listener rule above fixes it, and the trial then passed: drop,
  reconnect, detach with code 0, and Ctrl-C with code 130 and no process left. The
  trial covered manual mode only, with a script in place of `remote-host`.
- The cases above passed there when I ran the three test files in full, as did lint
  and typecheck. I ran nothing again for this revision.

## Alternatives Rejected

- **Ask the browser daemon through the tunnel.** Its pages live in memory on a
  random port, so a daemon restart would lose the outcome.
- **Run a one-time status command on every check.** Each call would load the
  server user's interactive login shell and start Node, every few seconds for
  hours. One quiet process costs far less.
- **Keep `remote-host` running as the watch.** Older desktops wait for it to exit
  before opening the page. Running it again after a dropped connection could also
  resume a run that the owner had stopped.
- **Parse `coord status`.** Its text is for people and does not identify the run,
  so a replaced run could be reported as the original.
- **Look up the tmux session after sending the link.** It avoids the callback, but
  the lookup can fail or find a newer session.
- **Prefer the issue's own claim only inside `currentRunner`.** It fixes the watch,
  but it can make a joining command retry without pausing, as explained in the file
  list.
- **Read the start identity after the link is sent.** The claim has been released by
  then, so a wipe or a new run could take its place first.
- **Use a separate exit code for every ending.** The issue needs completed runs
  told apart from abandoned runs and failed cleanup. The closing text names the
  exact ending.
- **Keep the tunnel open for the finished page.** The issue says this is not
  needed, and it is the cause of the reported problem.

## Risks and Mitigations

- **Closing the tunnel of a live run.** An end needs saved state or a valid tmux
  reply, seen in two checks in a row. Connection loss, unreadable state and failed
  probes never count. A missing runtime also needs the watched session to be gone,
  so a disk that is briefly unavailable does not look like a wipe.
- **Reporting before cleanup finishes.** The issue's own live claim keeps the watch
  waiting, whatever result is already saved.
- **Cleanup that will never finish.** With no live claim, the command exits 3 and
  says how to resume.
- **Processes left on the server.** The empty line on each poll ends a watch whose
  desktop has gone. After a silent network failure, it lasts until the server's SSH
  service notices the loss, or until the run ends.
- **Cost of retrying a failing watch.** Each retry starts a login shell, every 3
  seconds while the server's coord is broken or being rebuilt. A working watch
  starts one shell per connection.
- **A persistent tmux error.** If tmux cannot be read at all, a detach is not seen
  and the tunnel stays open until Ctrl-C, as today. Completion is still reported,
  because it comes from saved state.
- **Manual clones refused after the terminals closed.** Manual mode saves no
  cleanup result. The closing text says that manual mode was detached and that any
  refused clone is listed where `coord detach manual` ran. Saving it would need a
  new state file, which the issue does not ask for.
- **Scripts that relied on the command never exiting.** The new exit codes do not
  overlap the existing error and signal codes, and they are documented.

## Conclusion

Add a read-only `remote-watch` command on the server and have the existing desktop
loop follow it. The watch is bound to the exact run and tmux session, waits for the
issue's own cleanup, and still ends when that cleanup has stopped partway. Seven
source files, one document and three existing test files change. Older servers and
older desktops keep working as they do today.

## Review Dispositions

Reviews accounted for:

- antigravity `2ac03345d67bb0c17d40de01a44b5a4a2b9d4da5`
- claude `e5e614a5d1b4f965557e4ca757c875e31eb495f1`
- codex `91a008281fde0dcfe4ac0721c167865982b43c71`

Copilot has left the roster, so its review and ballot are not inputs to this action.
The same points, where they concern this plan, are covered by the rows below.

### Required changes

| Change | Disposition |
| --- | --- |
| [ballot:antigravity#1] | Incorporated. `primary` in the run word, for issues and manual mode |
| [ballot:antigravity#2] | Incorporated. Exact, bounded listing on the registered socket. The two-poll rule is gone |
| [ballot:antigravity#3] | Incorporated. Only the issue's own claim counts, even with a saved code. Manual mode waits for workspace-wide claims. The issue's own claim now always comes first, see "Corrections after the first revision". CLI test 2 |
| [ballot:antigravity#4] | Incorporated. Code 3 for failed publication, and `publicationLines` for every status. Report test |
| [ballot:antigravity#5] | Incorporated. The watch starts after the forward, a healthy check or a reconnect. `ProxyCommand=false` also covers a connection lost after the check. `finally` stops and awaits the watch, and empty lines are collapsed |
| [ballot:antigravity#6] | Incorporated. One notice, then retries every 3 seconds. Remote test 1 |
| [ballot:antigravity#7] | Incorporated differently. The rule is that a completed outcome is never printed with code 130. Ctrl-C after the outcome is known shortens the wait, and the command prints the outcome and returns its code. Hiding a known outcome would lose the information this issue asks for. Remote test 1 |
| [ballot:antigravity#8] | Incorporated. CLI tests 2 and 3, remote test 1. The saved code 2 case also covers a comment retry, because both depend only on the live claim |
| [ballot:claude#1] | Incorporated. Run word and "reopened" rows. CLI test 3 covers a reopened issue and a reopened manual session |
| [ballot:claude#2] | Incorporated. "Checking the tmux session", CLI tests 2 and 3 |
| [ballot:claude#3] | Incorporated, narrowed to the issue's own claim as antigravity#3 requires, whatever order the claims are listed in. CLI test 2 |
| [ballot:claude#4] | Incorporated. "Why unfinished cleanup is an end" |
| [ballot:claude#5] | Incorporated. Watch mode in the desktop file, which also drops `BatchMode=yes`. Remote test 1 |
| [ballot:claude#6] | Incorporated. One notice and continued retries |
| [ballot:claude#7] | Incorporated. "The finished page" and the loop sketch. Remote test 1 |
| [ballot:codex#1] | Incorporated. The issue's own claim always comes first and is read before the state, and a second full check confirms an end. Null teardown is tested with a live owner in CLI test 2 and without one in CLI test 3 |
| [ballot:codex#2] | Incorporated. The original start identity is captured before the claim is released. The replaced and removed texts use only the original run's number, never the new run's state or link. CLI tests 1 and 3 |
| [ballot:codex#3] | Incorporated. Socket and session are captured at registration. The reopened row ranks above a live claim, and the second check repeats claims and state after the probe. CLI test 3 |
| [ballot:codex#4] | Incorporated. 0 only for clean completion or manual detach, 4 for runs that did not complete. Text, documentation and tests change together |
| [ballot:codex#5] | Incorporated. One watch at a time, a 20 second silence limit, `ProxyCommand=false`, stop and wait in `finally`, and a new watch straight after reconnecting. One lasting process replaces repeated shell and Node starts |

### Corrections after the first revision

These are not bound change IDs. Antigravity and Codex found the first two when an
earlier revision of this plan was checked, and both still apply.

| Correction | Where |
| --- | --- |
| Put the issue's own claim first, whatever order the directory gives | `records` in the coordinator runner. Changing only `currentRunner` would let the lookup differ from the claim that blocked a joining command (`src/cli.ts:1748` at the baseline), which would then retry without its 150 ms pause. CLI test 2 lists the workspace claim first |
| Capture the start identity before the claim is released | `runIssue` sends its own `issueIdentity(issue, start)` with live and completed links. `remote-host` only keeps and compares it. CLI test 1 replaces the run right after the link is sent |
| Handle a write that fails after the desktop has gone | Found in the live trial. Both server commands keep their error listener for one more turn. CLI tests 2 and 3 |

### Review findings about this plan

| Finding | Disposition |
| --- | --- |
| antigravity 1, direct SSH fallback | Incorporated, see antigravity#5 |
| antigravity 2, session probe | Incorporated, see antigravity#2 |
| antigravity 3, claims and failed publication | Incorporated, see antigravity#3 and antigravity#4 |
| antigravity 4, manual session identity | Incorporated, see antigravity#1 |
| antigravity 5, Ctrl-C during the final wait | Incorporated differently, see antigravity#7 |
| antigravity 5, unused page for a finished run | Rejected. `remote-host` cannot tell which desktop version called it, and an older desktop needs the link. Registering that page is today's behavior. Remote test 2 checks that a newer desktop opens neither a tunnel nor a browser |
| claude CLA-1, reopened session | Incorporated, see claude#1 |
| claude CLA-2, exact session match | Incorporated, see claude#2 |
| claude CLA-3, one watch failure | Incorporated, see claude#6 |
| codex 2, tmux error read as detach | Incorporated, see codex#3 |
| codex 3, replacement during a drop | Incorporated, see codex#2 and codex#3 |
| codex 5, old failure reported during recovery | Incorporated, see codex#1 |

Codex findings 1, 4, 6, 7 and 8, and the other sections of the antigravity and claude
reviews, concern the other plans. This plan already waits for
the manual detach claim, keeps pull request links, and uses test commands that run
only the changed files.
