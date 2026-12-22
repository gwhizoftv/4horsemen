# Plan review: issue 290

Plans reviewed:

- claude: `7362c1ed4bff5a1686a835c53585a6d12f85681b`
- codex: `6732f0db55d72bde36c3c47a3e15801e1a13a7f2`
- antigravity: `c8048bb454e33304272551760023ce6ee66dc865`

All three have the same sound core: configure the link through `TmuxRunner`, type
only `tmux attach-session`, verify the new tab's TTY, and enable
`destroy-unattached` after attachment. The findings are about recovery, fallback
and cleanup.

## Findings

### Codex, `6732f0db`

**C1 (blocking). Steps 2 and 3: a surviving view needs a matching title and TTY; an
attached link without one is reported as a conflict.**

- Rule: recovery must preserve healthy clients. A client attached to the agent's
  exact link is healthy whatever its tab title or terminal application.
- Failure: Claude's tab fails to attach. The plan prints its manual fallback, and
  the owner runs it in iTerm or another untitled tab. That client works, but the
  only titled tab is the dead one, and its TTY has no client. Every later
  `coord attach N` or `coord manual` therefore returns `failed` for Claude, never
  `already-open`, and offers another command. Diagnostics warn as well. Following
  the plan's own recovery advice creates a permanent failure. A renamed tab, or a
  title probe that fails, does the same.
- Smallest correction: decide health from `list-clients` on the exact link. Use
  the returned TTY only to verify a tab opened by this call, and use titles only to
  word diagnostics.

### Antigravity, `c8048bb4`

**A1 (blocking). Design 1: the manual fallback is hook-free and only sets
`destroy-unattached`.**

- Rule: manual attachment must preserve scrolling, Antigravity wheel handling and
  the clipboard behavior from issue 289, as the current printed command does.
- Failure: with no opener, for example on Linux, the plan returns `unsupported`
  before preparing links, so this command creates the only link. I ran its command
  sequence on an isolated tmux 3.7b server whose primary had `mouse on` and a
  `[275]` hook. The new link had `mouse` off and no `[275]` hook. Options and hooks
  are not inherited from the grouped session. Owners on those platforms lose
  mouse scrolling, the wheel table and clipboard grants that work today. The same
  happens after a failed launch, because cleanup removes the configured link.
- Smallest correction: keep the current self-contained command as the printed
  fallback, built from the shared option helpers. The Claude and Codex plans do
  this. It is pasted into a running shell, not sent through `do script`.

**A2 (blocking). Design 4, step 3: `(await this.listClients()) ?? []`.**

- Rule: an unknown client state must not be treated as "no clients", because
  recovery must not duplicate working views.
- Failure: `list-clients` exits nonzero once during `coord attach N` while every
  view is healthy. `null` becomes an empty list, so all agents are selected. Each
  existing link then gets `select-window`, which moves the owner's healthy clients
  off their chosen windows, and a second tab opens for every agent.
- Smallest correction: return `failed` without preparing or opening anything when
  this first listing fails.

**A3 (blocking). Design 4, step 8: `destroy-unattached on` is set only when
`createdNewLink` is true.**

- Rule: a verified new view must have the normal link lifetime, even when it uses
  an existing idle link.
- Failure: the coordinator stops after creating a link with
  `destroy-unattached off` but before verification. The next attach reuses that
  link, sets `createdNewLink = false`, verifies the client and leaves the option
  off. Closing the tab then leaves the link behind until issue teardown, whereas
  today it is removed on detach.
- Smallest correction: enable the option after every verified attachment made by
  this call. Keep `createdNewLink` only for deciding cleanup.

**A4. Design 4, step 9: cleanup lists clients, then runs `kill-session`.**

- Rule: cleanup must never remove an attached link, so the check and the kill must
  be one tmux operation.
- Failure: a slow shell attaches just after the final listing. The separate
  `kill-session` then removes a link that now has a client, and a view that had
  recovered closes. This is most likely at the timeout, when cleanup runs.
- Smallest correction: use
  `if-shell -F -t =<client>: '#{==:#{session_attached},0}' 'kill-session -t =<client>'`.
  I ran that form against an unattached link while preparing my plan: it removed
  the link and left the primary windows alive.

**A5 (minor). Design 2: a `protected clipboardSyncOptions` method added so tests can
override it.**

- Rule: production abstractions need a production use.
- Failure: the method only delegates to `sessionClipboardSyncOptions`, and
  `startSession` and `ensureSession` are rewritten to call it for one test. Codex's
  plan grows the real hook payload without a seam: two primary names of different
  lengths produce the same link name.
- Smallest correction: use Codex's comparison and drop the method.

The six-file scope is justified if partial success is reported. The structured
`failedAgents` array duplicates `error` and `commands`, and no listed caller needs
it; `openedCount` alone supports the new log line.

### Claude, `7362c1ed` (my own plan)

**L1 (blocking). Steps 4.2 and 4.4: titles no longer suppress opening, but the default
opener is unchanged.**

- Rule: automated tests must not open windows in the owner's Terminal.app.
- Failure: under Vitest, the default title probe reports every title as present,
  which currently prevents opening on resume. On macOS the default opener is still
  `openDarwinTerminalWindows`. After this change, any test that uses the default
  opener and reaches a restore path has no matching client, so it runs `osascript`
  and opens real tabs. The plan does not mention this.
- Smallest correction: adopt Antigravity's guard and make the default opener `null`
  under `VITEST`. Tests that need an opener already inject one.

**L2 (blocking). Step 4 and the last risk: authority is rechecked only after
`openOwnerAgentClients` returns.**

- Rule: once the issue finishes or its roster changes, restoration must not open
  more views.
- Failure: this method now makes many tmux calls and may wait about 15 seconds. If
  the issue completes while the first tab opens, the method still prepares and
  opens the remaining agents. Teardown may already have run, leaving tabs and links
  for a completed issue. The later check only throws after the effects.
- Smallest correction: pass `assertCurrent` as an optional callback, check it after
  each await, and run guarded cleanup before rethrowing. Codex and Antigravity both
  do this.

**L3 (minor). Test 1: the hook payload grows by lengthening the namespace, and the
commands are compared after replacing the session name.**

- Rule: the regression test should compare the actual startup input, unmodified.
- Failure: the two raw commands differ, so the test normalizes away the text it is
  meant to inspect and does not show the byte-for-byte result the issue asks for.
- Smallest correction: use Codex's equal-link-name comparison.

### Scope, reuse and tests

- No plan adds a file or dependency, and all extend existing tests.
- All preserve primary sessions, agent panes and serial Terminal opening.
- All cover the real failure by typing into a PTY before its shell is ready. Codex
  should say so explicitly: its isolated-server test supplies "actual PTYs" but
  does not require a delayed shell. With a ready shell, the old long command also
  passes, so the test would miss this regression.
- None of the automated tests drive Terminal.app. The final plan should keep one
  manual macOS check, including that `tty of newTab` is available immediately.

## Conclusion

No plan should be implemented unchanged. Codex's is the best base: its fallback,
guarded cleanup, authority handling and hook-growth test are the strongest. It
needs client-only health detection (C1) and an explicit slow-shell PTY test.

The final plan should also take the Vitest opener guard from Antigravity. If
Antigravity's plan is chosen instead, A1 to A4 must be fixed. If mine is chosen, L1
and L2 must be fixed.
