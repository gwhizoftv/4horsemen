# Plan: issue 290, truncated tmux attach commands in macOS Terminal

The coordinator configures each agent's linked tmux session itself, through the
existing `TmuxRunner`. Terminal.app only types
`tmux attach-session -t '=coord-N-<agent>'`. Success means a tmux client on the
new tab's TTY, not a matching tab title.

## Exact File List to be changed or deleted

- `src/tmux.ts`: all production behavior below.
- `src/cli.ts`: drop the obsolete `onlyMissing` argument in `defaultManualUi`.
- `src/runLoop.ts`: drop the same argument in `restoreTerminals`.
- `test/tmux.test.ts`: launch-boundary, recovery and real-tmux coverage.
- `test/runLoop.test.ts`: update the injected openers and the already-open and
  manual-fallback expectations.
- `docs/coord-driver.md`: describe client-based detection and the short command.

Nothing is deleted.

### `src/tmux.ts`

1. **Shared configuration.** Extract `linkedClientOptions(client, session, agentId)`,
   returning the list `ensureSession` builds inline today: `sessionScrollOptions`,
   `clientWheelOptions`, `sessionClipboardSyncOptions`. Use it in `ensureSession`
   and in the new preparation step. `agentClientAttachCommand` keeps its output.
2. **Short startup command.** `agentAttachLaunches` sets `command` to
   `tmux attach-session -t '=<session>-<agent>'`. It contains no options, hooks or
   formats, so its length depends only on the session and agent names.
3. **Opener contract.** `OwnerTerminalOpener` takes one launch and resolves to the
   new tab's TTY. `ownerTerminalOpenAppleScript` ends with `return tty of newTab`.
   `openDarwinTerminalWindows` becomes the single-launch opener and rejects an
   empty TTY. Title and profile handling do not change.
4. **`openOwnerAgentClients(key, agents)`:**
   1. With no opener, return `unsupported` as now, before touching tmux.
   2. Run `list-clients -F '#{client_tty}\t#{session_name}\t#{window_name}'`. An
      agent whose linked session has any client is healthy. Do not reselect its
      window, reconfigure it or open another view. Titles are not consulted. If
      the listing fails, return `failed` and open nothing, because opening blind
      could duplicate working views. If every agent is healthy, return
      `already-open`.
   3. For each remaining agent, check `has-session -t =<client>`. If absent, create
      it with `new-session -d -s <client> -t =<session>`. In that same tmux
      invocation, set `destroy-unattached off` on the link, select
      `=<client>:<agent>` and apply `linkedClientOptions`. An existing link with no
      client gets the same treatment without `new-session`. Remember which links
      this call created.
   4. Call the opener once per prepared agent, in order as today. An error for one
      agent is recorded under its name and does not stop the others.
   5. Poll `list-clients` with the injected `sleep`: at most 60 attempts, 250 ms
      apart, shared by all opened agents (about 15 seconds). An agent is confirmed
      once its returned TTY is in the expected linked session. On that first match,
      also require the agent's window; report a mismatch by name but leave the
      attached client alone.
   6. On confirmation, set `destroy-unattached on` for that link straight away. If
      the client has already gone, tmux removes the link, which is what we want.
   7. For each failed agent whose link this call created, clean up atomically:
      `if-shell -F -t =<client>: '#{==:#{session_attached},0}' 'kill-session -t =<client>'`.
      This cannot remove an attached link. Never kill a reused link, the primary
      session or a pane.
   8. Return `opened` with the count when all are confirmed. Otherwise return the
      existing `failed` shape. Its error names each agent and reason, and
      `commands` lists only those agents. Both existing reporters print this
      without changes.
5. **Manual fallback.** `commands` in `unsupported` and `failed` results uses the
   existing `agentClientAttachCommand`. It creates and configures its own link, so
   it still works after cleanup and on platforms where no link was prepared. The
   owner pastes it into a running shell; it never goes to `do script`.
6. **`agentPlacementDiagnostics`.** When the title probe is available, also run the
   read-only client listing. Warn for each agent with no client, and say whether a
   titled window exists, so a failed tab is distinguishable from a missing one. An
   agent with a client gets no Terminal warning. If the listing fails, report the
   client state as unknown.

## Exact file list to be created

None.

## Reuse and Scope

- Production code reused: `TmuxRunner`, `runTmux`, `configureSessionOptions`,
  `sessionScrollOptions`, `clientWheelOptions`, `sessionClipboardSyncOptions`,
  `agentClientAttachCommand`, `shellQuote`, `safeName`, the injected `sleep`,
  `OpenOwnerAgentClientsResult` and both existing reporters.
- Tests and helpers reused: `commandsIn`, `ok`, `noopSleep`, `clipboardAgents`, and
  the isolated-server and PTY pattern in "copies real drags from all seven agent
  windows".
- One new production helper, `linkedClientOptions`, keeps repair and first launch
  on the same configuration. No new file or dependency is needed.
- `onlyMissing` is removed because every open now skips healthy clients. A fresh
  start has none, so its behavior is the same.
- Out of scope: clipboard rules, wheel tables, title format, Terminal close
  behavior, agent launch, nudging and pane recovery.

## Tests

All new cases join `test/tmux.test.ts`. Except where noted, they fail on the
baseline.

1. **Launch boundary.** Read the `do script` string from
   `ownerTerminalOpenAppleScript` for every agent, for issue and manual sessions.
   Assert it is exactly the short attach command, and that the hook bodies appear
   only in the arguments passed to the injected runner. To grow the hook payload
   without a production-only switch, repeat with a much longer namespace: the hook
   bodies repeat the session name, so they grow several times faster. With the
   session name replaced by a fixed token, both startup commands must be identical.
2. **Real tmux with a slow shell.** Extend the isolated-server suite. The injected
   opener starts a PTY pane running `sleep 1; exec /bin/sh -i`, types the extracted
   `do script` text at once and returns `#{pane_tty}`. Use real sleeps. For Claude
   and Antigravity, assert:
   - the client is on that TTY, in its own link, showing its own window;
   - hooks, scrolling and, for Antigravity, the wheel table are set on the link;
   - selecting another window in one link leaves the other link unchanged;
   - a second call returns `already-open` and keeps the owner's selected window;
   - closing the PTY removes the link but leaves the primary session and the agent
     pane PIDs unchanged.
3. **Titled tab with no client.** The title probe reports every title and the first
   opener returns a TTY that never attaches. Assert that the result names the
   agent, the created link is removed, and diagnostics report a titled window
   without a client. A second call with a working opener recovers. Pane PIDs do not
   change, and an agent that was already attached is not opened again.
4. **Partial failure.** One opener rejects while another succeeds. Assert that only
   the failed agent is named and listed for manual attachment, and that a
   previously existing unattached link is kept.
5. **Existing cases.** Update the opener fakes to return a TTY and answer
   `list-clients`. Replace the two title-based resume cases with client-based ones.
   Extend the read-only diagnostics case to allow `list-clients`. In the existing
   drag test, attach Muse through the prepared link and short command, so the
   clipboard checks from issue 289 cover the new path. Keep the existing string
   assertions on `agentClientAttachCommand` for the manual fallback.
6. **`test/runLoop.test.ts`.** The already-open case returns clients instead of
   titles, and the failed and unsupported cases expect the fallback command.

Focused command while developing:
`pnpm exec vitest run --config vitest.config.ts test/tmux.test.ts test/runLoop.test.ts`.
The commit hook owns `pnpm check:fast`; the coordinator owns final checks.

Automated tests do not drive Terminal.app. Before release, one macOS check should
run `coord manual` or `coord attach N` with several agents and compare the tabs
with `tmux list-clients`.

### Evidence gathered for this plan

I ran these on isolated tmux 3.7b servers on macOS:

| Check | Result |
| --- | --- |
| 900-byte line typed before the shell starts | ran in full |
| 3,000-byte line typed before the shell starts | did not run |
| 3,000-byte line typed into a ready shell | ran in full |
| Short attach typed before the shell starts | client on the expected TTY, link and window |
| `destroy-unattached on` set while detached | tmux removed the link at once |
| `destroy-unattached on` set after attach, client then closed | link removed, primary kept |
| Guarded cleanup of an unattached link | link removed, all primary windows alive |

A read-only query also confirmed that Terminal reports tab TTYs as `/dev/ttysNNN`,
the same form as `client_tty`. I have not tested `return tty of newTab` on a newly
created tab.

## Alternatives Rejected

- **Delay `do script` or shorten the hooks.** Success would still depend on shell
  timing and input size.
- **Put the long command in a temporary script.** It fixes the length, but adds
  file lifecycle and quoting, and still cannot tell a failed tab from a working one.
- **Set `destroy-unattached` when creating the link.** The experiment shows tmux
  removes the link before Terminal can attach.
- **Use a `client-attached` hook to set it.** That adds another managed hook, while
  the coordinator must verify the client anyway.
- **Require both a title and a client on resume.** A healthy view whose title
  changed, or one opened in another terminal app, would be duplicated.
- **Close or reuse the failed tab automatically.** The close script closes whole
  windows, and a truncated shell may be waiting inside an open quote. Existing
  detach and wipe already clean up tabs by title.
- **Print the short command as the manual fallback.** It would fail after cleanup
  and on platforms where no link was prepared.

## Risks and Mitigations

- **Shell startup takes longer than 15 seconds.** The unused link is removed, the
  late attach prints an error, and the agent is reported. `coord attach N` recovers.
- **A client attaches during cleanup.** The attachment check and the kill run in one
  tmux command, so an attached link survives.
- **The process stops between creation and confirmation.** The link remains without
  `destroy-unattached`. The next open reuses it, and issue teardown already removes
  linked sessions.
- **The client closes before confirmation is polled.** It is reported as missing,
  which is accurate.
- **Two attach commands run together.** Both could see no client and open a view.
  Title checks have the same race today; this plan does not add a lock.
- **A failed tab stays open beside its replacement.** Both share a title, so detach
  and wipe close both. Diagnostics and reuse rely on the client, not the title.
- **Terminal returns no TTY.** That agent is reported by name instead of being
  counted as opened.
- **Startup waits longer on failure.** The wait is shared across agents and ends as
  soon as all are confirmed. `restoreTerminals` still rechecks authority afterward.

## Conclusion

Moving configuration out of the typed command removes the truncation, and checking
the client on the tab's TTY exposes any launch that still fails. The change stays in
the existing tmux module, reuses its configuration helpers, and leaves the primary
session, running agents and healthy owner views alone.
