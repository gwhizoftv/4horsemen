# Issue 275 plan review

Reviewed bound plans:

- codex `398079fff7dac70ee88f1136151507f5de7b80d0`
- claude `91663a112b6d56ac9051ee61c097af81eaed64d7`
- antigravity `baeeabf633e3f1c72c968b8e2e3a847083ae2829`

I read each from the bound input files. I ran the probes below on tmux 3.7b, each
on its own private socket with `-f /dev/null`. Where a probe needed a real mouse,
a second tmux server attached as the pty client and sent SGR bytes with
`send-keys -l`. I ran no product suite: this is a coordination artifact.

## Findings

### F1: codex plan, Reuse and Scope §2 and §4 (reset the old `copy-command` to empty; rebind only stock single-command copy-mode entries)

- **Rule.** Every copy gesture that reached the clipboard from a managed agent
  window at baseline must still reach it. tmux's stock mouse word and line copies
  call a bare `copy-pipe-and-cancel` that depends on the server `copy-command`:
  - root table: `DoubleClick1Pane` and `TripleClick1Pane`;
  - `copy-mode` and `copy-mode-vi` tables: the multi-command `DoubleClick1Pane`
    and `TripleClick1Pane` entries;
  - common owner bindings such as `bind -T copy-mode-vi y send -X copy-pipe-and-cancel`.
- **Failure if followed as written.** The plan clears the coordinator
  `copy-command`, leaves the root table alone, and rewrites only single-command
  copy-mode entries. None of these bare copies then has a clipboard sink. Probe,
  with a linked agent client, `mouse on`, and the scoped command:
  - at baseline, a real double-click on `codex-word` wrote `codex` to the sink;
  - with `copy-command` set to `''`, the same double-click left the sink at
    `sentinel` and the text only in the tmux buffer.

  So double- and triple-click copies in Codex and Cursor stop working, and so does
  an owner's vi `y` in every agent window. Today all of these work.
- **Smallest correction.** Keep the server `copy-command` as the sink for bare
  copies and move only the *decision* to the window. The claude and antigravity
  plans do this.

### F2: codex plan, Reuse and Scope §4 (shared installer that rewrites `copy-mode`/`copy-mode-vi` bindings recognized by exact stock text)

- **Rule.** The contract this repository already ships, in the
  `configureServerCopyCommand` comment, is to reach the pasteboard "without
  overwriting owner `~/.tmux.conf` settings or affecting unrelated sessions". A
  fallback must not leave the clipboard disabled.
- **Failure if followed as written.**
  - Every session on the owner's tmux server gets rewritten key tables, and they
    outlive the coord sessions. `list-keys -T copy-mode` in an unrelated session
    shows coord's format argument until the server restarts.
  - Recognition depends on exact `list-keys` text. On any tmux whose rendering
    differs from the matched strings, the installer "fails safely" by skipping.
    The migration still clears the old `copy-command`, so on that host no drag in
    any agent window reaches the clipboard. That is the opposite of the issue's
    requirement.
- **Smallest correction.** Leave every key table untouched, as the existing tests
  already require for root, and decide inside session or window state.

### F3: antigravity plan, Conclusion and the Risks bullet "Mouse-tracking TUIs" (claims `mouse on` "preserves mouse wheel scrolling in muse, antigravity, gemini, and opencode"); codex plan, Risks "avoid hijacking their wheel" (silent on the same case)

- **Rule.** The issue requires "Preserve wheel scrolling". A plan must not claim a
  wheel behavior that tmux does not provide, and must state any wheel regression it
  accepts.
- **Failure if followed as written.**
  - All 15 recorded Antigravity terminal logs under
    `coord-runtime/*/agents/antigravity/terminal` switch to the alternate screen
    (`\e[?1049h`) and never request mouse tracking (`?1000/1002/1003/1006`).
  - With `mouse on`, the stock root `WheelUpPane` runs `send-keys -M` because
    `#{alternate_on}` is set. tmux then drops the event for a pane that requested
    no mouse mode. Probe: an alternate-screen fixture recording raw input received
    only the following `x` and no wheel bytes.
  - With `mouse off`, which is today's setting for Antigravity, Terminal.app turns
    the wheel into arrow keys for alternate-screen apps.

  The wheel therefore stops doing anything in the Antigravity window, and the
  antigravity plan's Conclusion says the opposite. Its planned wheel test uses
  Codex's main-screen fixture, which takes the `copy-mode -e` branch, so it cannot
  catch this.
- **Smallest correction.** State the Antigravity wheel trade-off in Risks as an
  owner-visible change that only a server-global root rebinding could avoid,
  which both other reviews reject. The claude plan already states it.

### F4: claude plan, Design "Per-window environment" (the only refresh is a `session-window-changed` hook)

- **Rule.** The clipboard decision must follow the window where the selection was
  made, even when the window switch and the copy happen together.
- **Failure if followed as written.** `session-window-changed` is a notify hook
  queued on the global queue. It runs only after the current command list
  finishes. Probe on the linked `c-muse` session:
  `select-window -t c-muse:control ; copy-mode ; … ; copy-pipe-and-cancel` in one
  command list wrote `control-text` to the sink. A user binding or script that
  switches and copies in one list therefore leaks control text.
- **Smallest correction.** Also install the same refresh as a session-scoped
  `after-select-window` hook, as the antigravity plan does. In the same probe with
  that hook added, the sink stayed `sentinel`. An `after-copy-mode` refresh, also
  in the antigravity plan, covers `copy-mode -t <client>:control` aimed at a
  window that is not current.

### F5: antigravity plan, Reuse and Scope and Tests ("python3 standard-library `pty` client helper (guarded on `tmux` and `python3` availability)")

- **Rule.** The regression that proves the four mouse-off windows now copy on a
  real drag must run wherever the tmux isolated tests run. A focused test should
  not add a runtime prerequisite that the suite doesn't already have.
- **Failure if followed as written.** On a host with tmux but without a working
  `python3`, the guard skips the gesture cases and the test passes. macOS without
  the Command Line Tools ships only the `/usr/bin/python3` install stub. Baseline
  and fixed code then look the same, so the core acceptance criterion is never
  exercised.
- **Smallest correction.** Use the tool the suite already requires. A second
  private tmux server whose pane runs `env -u TMUX tmux -L <socket> attach -t
  <client>` is a real pty client. `send-keys -l` with SGR bytes drove exact drag
  copies in my probes, including releasing one column past the marker to get the
  full `muse-drag-selection`. The codex plan's macOS `script -q /dev/null` also
  works there.

### F6: antigravity plan, Exact File List ("small argument-quoting helper (`shellQuoteTmuxArg`, delegating to existing `shellQuote`)")

- **Rule.** Justify every new abstraction and reuse existing helpers directly.
- **Failure if followed as written.** The plan adds a one-line wrapper around
  `shellQuote`, which `src/tmux.ts` already imports, with no behavior of its own.
  It is extra surface with no stated need.
- **Smallest correction.** Call `shellQuote` directly in `agentClientAttachCommand`.

### Scope, reuse and test focus

- **Scope.** All three plans limit product changes to `src/tmux.ts` and tests to
  `test/tmux.test.ts`, create no product files, and add no dependency or version
  bump. All three name the reused helpers and fixtures: `shellQuote`,
  `scopedCopyCommand`, `configureServerCopyCommand`, `windowScrollOptions`, and the
  isolated seven-agent copy test.
- **codex** additionally reaches into server-global key tables (F1, F2).
- **Proposed tests.** Each plan's tests fail at baseline: four windows with
  `mouse 0`, and control text reaching the sink through the linked Muse client.
  Each extends the existing isolated test rather than adding suites.
- **Test detail per plan.**
  - The antigravity plan's delayed-sink case is a good addition: it waits on a
    completion marker after an immediate switch.
  - Its python3 guard is the gap (F5).
- **Credit to codex.** Its copy-time format argument is the most direct form of
  "the window where the selection was made". Its cost is F1 and F2, not the idea.

## Conclusion

- **Recommendation.** Select the antigravity plan with two corrections. It keeps
  the server `copy-command`, so bare double- and triple-click and owner copies
  still work. It changes no key table, and its three session-scoped hooks
  (`session-window-changed`, `after-select-window`, `after-copy-mode`) close the
  same-list race my plan leaves open (F4).
- **Required corrections.**
  - F3: restate the Antigravity wheel behavior as an accepted trade-off instead of
    claiming it is preserved.
  - F5: drive the gesture regression with the suite's existing tmux (or `script`)
    pty client instead of an optional `python3`.
- **Nit.** F6: drop `shellQuoteTmuxArg`.
- **My plan.** It is acceptable only with F4 applied.
- **codex plan.** I do not recommend it as written: F1 is a measured regression in
  double-click copy that works today.
