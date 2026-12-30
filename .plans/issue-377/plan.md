# Plan — issue 377: xterm run also attaches a tmux copy in the launching terminal

Diagnosis, from the code as it stands. The coordinator itself must stay hosted
in the tmux control pane in every owner-ui mode: the hosted child is what
claims the coordinator runner record with that pane id, the browser daemon's
Coord tab attaches to exactly that pane, and console-exit reporting reads it.
So the control pane is not the duplicate. The duplicate is the second,
interactive attach: after hosting (or joining) the coordinator, the local
`coord N` / `coord run` caller hands a console-follow callback to the log
follower whenever its own stdin/stdout are TTYs, and that callback creates a
linked tmux session and attaches it to the calling terminal with inherited
stdio. In terminal mode that is the intended console. In xterm mode the owner
already has the same control pane interactively in the browser Coord tab, so
the calling terminal gets a redundant interactive tmux copy of it, competing
for the same prompt.

Fix in one sentence: in xterm mode, do not pass the console-follow attach to
the log follower; the calling process stays in the terminal as a plain log
follower (the mode already used for redirected input/output), which streams
the coordinator log, forwards SIGINT/SIGTERM to the coordinator, and returns
the coordinator's exit code. That is the first outcome the issue itself
allows, because the foreground process does write to its terminal today.

## Exact File List to be changed or deleted

- `src/cli.ts` — in the issue-run path, capture the already-resolved terminal workspace once, pass that same object to the terminal backend factory, and pass the console-follow attach to the log follower only when the resolved owner-ui kind is not xterm (TTY, a follow method, and a hosted pane id are still all required). Also update the embedded help text so it no longer implies the local terminal attaches in xterm mode. No file is deleted.
- `test/cli.test.ts` — add the two focused cases under Tests below, reusing the existing hosted/joined coordinator fixtures in that file. No existing case is removed or weakened.
- `docs/coord-driver.md` — update the Foreground interactive controls paragraph to state the per-kind behavior: terminal mode attaches locally, xterm mode follows the log locally and takes interactive input in the Coord tab, redirected mode is unchanged.

## Exact file list to be created

None. No new source, test, fixture, template, or documentation file is
needed; the change reuses the existing log-follower no-attach path and the
existing test file. Creating a new file for a one-condition gate would add a
seam nothing else uses.

## Reuse and Scope

Reuse, with no signature changes: the terminal-workspace resolver in the
terminal module, which already folds the frozen start-state owner-ui, the
--owner-ui override, and the config fallback into one resolved settings
object, and which the run path already computes to create its backend — the
plan captures that one result and reads its kind, so the backend that is
created and the attach decision can never resolve different kinds. Reuse the
log follower in the coordinator-runner module exactly as called today: its
existing no-attach branch already drains the bounded coordinator log to the
caller's stdout, installs the SIGINT/SIGTERM forwarding handlers, falls back
to the pane-exit report, and returns the recorded exit code. Reuse the
control-pane hosting, the browser daemon's verified Coord-tab view, the
runner-record ownership checks, and the interactive session inside the hosted
coordinator, all untouched. In tests, reuse the existing paused solo-issue
fixture, the claim/open-log helpers, the fake hosted terminal adapters, and
the PassThrough TTY terminal injection already used in the same test file.

Scope limits: the tmux console-follow implementation itself is not changed,
so its direct callers and its existing real-tmux tests keep their meaning.
The browser daemon, the owner-ui settings schema, session/link naming,
teardown, manual mode, the remote reply path (which returns the launch link
before any following), completed/abandoned recovery, and the foreground
non-hosted path are all out of scope and unchanged. Owner-ui kinds terminal
and none keep today's attach behavior byte for byte; only xterm loses the
local attach. No new dependency, no version bump, and no change to check
configuration.

## Tests

Both new cases join the existing file named in the change list above, use
its fake hosted terminal whose host step claims the coordinator and opens
its log, inject a TTY terminal pair, and let the coordinator finish with a
known exit code; each fails before the change and passes after it.

1. Xterm does not attach locally: with the issue's resolved owner-ui kind
   set to xterm, a spy on the adapter's console-follow method is never
   called, the command still returns the coordinator's recorded exit code,
   and the caller's stdout receives the coordinator log line. Before the
   change the spy is called once and the caller returns the still-running
   early success instead, so both assertions fail.
2. Terminal still attaches locally: the same fixture with kind terminal
   calls the console-follow method exactly once, with the issue number, the
   hosted pane id, and a currency callback. This pins the unchanged path so
   the gate cannot grow into a general removal of the local console.

Run, in full, the one changed test file:
`pnpm exec vitest run --config vitest.config.ts test/cli.test.ts`
That file also carries the existing joined, hosted, remote-reply, and
SIGTERM-during-cleanup cases, which cover the adjacent returns. No product
suite beyond that file is run by the implementer; the coordinator owns any
configured final checks at the approved pin, and missing results are not
reported as passes. A real-tmux or real-browser run is not required: the
defect and the fix are both in which callback the CLI passes, and the tmux
attach mechanics themselves are already covered by existing tests that this
plan does not touch.

## Alternatives Rejected

- Exit (or exec away) the foreground caller once the coordinator is hosted
  and the page is open. Rejected: it discards the coordinator's exit code
  for scripts and for the caller, removes local Ctrl-C/terminate forwarding,
  and turns every xterm run into the follower's still-running early return.
  The issue permits staying as a terminal command when the process writes
  there, and this process does (log, exit status, signal forwarding), so the
  smaller outcome is available.
- Do not host the coordinator in tmux at all in xterm mode, running it as a
  plain child of the browser daemon or of the caller. Rejected: the daemon's
  Coord tab, console ownership, dead-pane crash reporting, detach, and
  teardown all identify the coordinator by its control pane; unhosting it
  replaces working architecture to fix a duplicate view.
- Make the tmux console-follow method itself a no-op for xterm. Rejected:
  the log follower treats a returned attach as detach-while-running and
  exits early with a rejoin hint, which is the exit alternative above in
  disguise, and it hides a CLI policy decision inside the terminal backend
  whose direct tests expect a real attach.
- Gate on whether a browser batch/viewer is configured instead of on the
  resolved owner-ui kind. Rejected: injected and future backends could then
  disagree with the workspace the owner actually selected; the resolved
  kind is the single value both the backend factory and the caller already
  share.
- Suppress only the visible attach by detaching the local client after the
  page verifies. Rejected: it still creates and later kills a linked client
  session, races the daemon's own linked views, and leaves a window where
  two interactive clients hold the same prompt.

## Risks and Mitigations

- Owners used to pressing q or other hotkeys in the launching terminal will
  find it is now a log follower in xterm mode. Mitigation: the Coord tab
  keeps the same interactive prompt (already documented), local SIGINT and
  SIGTERM still forward to the coordinator, and both the help text and the
  operator guide say which surface takes keys per mode.
- A resolved kind could differ between backend creation and the attach
  decision if the two were resolved separately (frozen start state versus
  a late override). Mitigation: one captured workspace object feeds both,
  and the terminal-kind test plus the xterm test exercise the same fixture
  through that single path.
- Injected test backends that ignore the workspace could see undefined
  settings. Mitigation: treat anything that is not explicitly xterm as
  attach-eligible, exactly preserving today's behavior for fakes and for
  the terminal and none kinds.
- Closing the launching terminal no longer has a tmux client to clean up in
  xterm mode, and the pre-existing redirected-mode follower never forwarded
  SIGHUP. Mitigation: that is already the documented redirected behavior,
  `coord detach N` remains the explicit stop from any shell, and linked
  browser sessions keep their existing lifecycle.
- The browser page might be unavailable while the coordinator runs fine.
  Mitigation: the local terminal still streams the full coordinator log and
  exit code, and attach remains available as the recovery command; nothing
  about daemon failure handling changes.

## Conclusion

Approve this plan: one gated condition in the CLI run path, decided by the
already-resolved owner-ui kind, plus its two pinning tests and the matching
help/guide wording. The coordinator stays hosted in its control pane, the
browser Coord tab stays the only interactive console in xterm mode, and the
launching terminal keeps the log, the signals, and the exit code without
ever opening the duplicate tmux attach.
