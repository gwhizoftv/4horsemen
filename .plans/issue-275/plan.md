# Issue 275 plan: drag-to-copy in every linked agent window, and no clipboard writes from `control`

Baseline: `1eef4bad397d853a25f0f286b095a81e1a13b78f`.

## Root causes (measured on tmux 3.7b, private sockets, `-f /dev/null`)

1. **Drag never reaches tmux in four windows.** `mouseScrollingAgent`
   (`src/tmux.ts:550`) turns `mouse on` only for the `claude`, `cursor`, and `codex`
   linked client sessions (`src/tmux.ts:591`, `src/tmux.ts:1188`). For `muse`,
   `antigravity`, `gemini`, and `opencode`, tmux never sees the press, drag, or
   release. The stock `MouseDrag1Pane` → `copy-mode -M` → copy-mode
   `MouseDragEnd1Pane` → `copy-pipe-and-cancel` → `copy-command` chain never runs.
   The existing test (`test/tmux.test.ts:1786`ff) calls `copy-pipe-and-cancel`
   directly, so it passes anyway. I confirmed this with a real pty client: in a
   linked session with `mouse on`, an SGR press/drag/release puts the exact text in
   the sink. With `mouse off`, nothing is copied.
2. **The clipboard decision follows the session, not the window.**
   `sessionScrollOptions(..., clipboard = true)` sets
   `COORD_COPY_TO_CLIPBOARD=1` in the linked session's environment
   (`src/tmux.ts:568`). A linked session can display the shared `control` window,
   so control text copied through it reaches the clipboard. `copy-command` can't
   decide this itself. It is not format-expanded (it received the literal
   `#{window_name}`). The copy job's `TMUX_PANE` was `%2`, which is neither
   copying pane (`%0`/`%1`), so asking tmux about "the current window" from inside
   the job is both wrong and racy.

## Design

- **Mouse:** every linked agent client session gets `mouse on`. The primary
  `coord-N` session already does, and stays unchanged. No key table is touched.
  The stock root and copy-mode bindings do the work.
- **Window marker:** each coordinator-managed agent window carries the window user
  option `@coord-clipboard 1`. This follows the existing `@coord-log` window-option
  precedent at `src/tmux.ts:1251`. The shared `control` window, and any window the
  owner creates, never gets it.
- **Per-window environment:** each linked agent client session derives its
  environment from the marker on its *current* window:
  - initial value: `set-environment -F -t <client> COORD_COPY_TO_CLIPBOARD "#{@coord-clipboard}"`
  - kept current by a session-scoped hook:
    `set-hook -t <client> session-window-changed 'set-environment -F -t <client> COORD_COPY_TO_CLIPBOARD "#{@coord-clipboard}"'`

  On `control`, the variable expands to an empty string, so `scopedCopyCommand`
  (unchanged, still tests `= 1`) drains stdin.
- **Why the race holds:** tmux builds the copy job's environment from the session
  when it forks the job, synchronously inside `copy-pipe-and-cancel`. A window
  switch that follows the copy runs later in the queue and can't change the
  decision. I checked both orders in one tmux command list:
  - `copy-pipe-and-cancel ; select-window muse` from `control` left the sink
    untouched.
  - `copy-pipe-and-cancel ; select-window control` from `muse` wrote `muse-text`.
- **Unchanged:** the primary session still never sets the variable, so copying
  there still never writes. Unrelated sessions still drain. The server
  `copy-command` setup (`configureServerCopyCommand`) is unchanged.

## Exact File List to be changed or deleted

- `src/tmux.ts`
  - Delete `mouseScrollingAgent` (`:550`) and the `mouse` parameter of
    `sessionScrollOptions` (`:565`); every caller turns mouse on.
  - In `sessionScrollOptions`, replace the clipboard branch's literal
    `set-environment ... 1` with the two commands under **Per-window environment**
    in Design. Both target only the named session: no `-g` and no `bind-key`.
  - Add `const COORD_CLIPBOARD_WINDOW_OPTION = "@coord-clipboard"` next to
    `COORD_COPY_TO_CLIPBOARD_ENV` (`:552`).
  - Make `windowScrollOptions` (`:572`) also return
    `["set-option", "-w", "-t", target, "@coord-clipboard", "1"]` for every agent.
    Its three call sites (attach `:592`, live-window repair `:1202`, `launchAgent`
    `:1250`) then mark every agent window on start, relaunch, resume, and fresh
    attach. Update its doc comment.
  - `agentClientAttachCommand` (`:584`):
    - emit `windowScrollOptions` before `sessionScrollOptions`, so the marker
      exists before `set-environment -F` reads it;
    - shell-quote each tmux argument with the existing `shellQuote` (already
      imported at `:8`) before joining. The `#{...}` and hook arguments contain
      `#`, spaces, and quotes that `/bin/sh` (Terminal `do script`) would otherwise
      treat as a comment or split. The `';'` separators stay as they are.
  - `ensureSession` (`:1183`–`:1190`): move the existing linked-client repair
    (`has-session -t =<client>` → `configureSessionScrolling(client, true)`) out of
    the top of the per-agent loop into a second pass after it. Every surviving
    agent window then has its marker before a pre-upgrade client's environment is
    derived. Keep each `assertAuthority()` call.
  - `configureSessionScrolling` (`:1027`): drop the `mouse` parameter to match.
- `test/tmux.test.ts`: update and extend existing cases only; see Tests.

## Exact file list to be created

- `.plans/issue-275/plan.md` (this coordination artifact) only.
- No product or test file is created. Every product change extends `src/tmux.ts`,
  and every test change extends `test/tmux.test.ts`.

## Reuse and Scope

Reused without change:

- `scopedCopyCommand` and `defaultClipboardCommand`.
- `configureServerCopyCommand`, which keeps its preserve-owner-config, older-tmux,
  and null-sink behavior.
- `COORD_COPY_TO_CLIPBOARD_ENV`.
- `shellQuote` (`src/agentHookSync.ts:33`, already imported by `src/tmux.ts`).
- `safeName`.

Reused with the small changes above:

- `sessionScrollOptions`, `windowScrollOptions`, `configureSessionScrolling`,
  `agentClientAttachCommand`, and the `ensureSession` client-repair block.

Test helpers reused from `test/tmux.test.ts`:

- `runTmux`, `TmuxRunner`, `commandsIn`, `ok`, `noopSleep`, `roots`, and
  `tmuxInstalled`.
- The `copyLine` helper, the seven-agent fixture scripts, and the
  `assertNoClipboardWrite` completion-marker technique from the existing isolated
  copy test.

Scope:

- No new file, dependency, abstraction, or key binding. No server-global option
  besides the existing `copy-command`.
- Out of scope: no version bump, docs, or cleanup outside these functions.

## Tests

All changes go in `test/tmux.test.ts`, which runs in the fast tier
(`vitest.config.ts`). The focused command while developing is:

```sh
pnpm vitest run --config vitest.config.ts test/tmux.test.ts
```

The pre-commit hook runs `pnpm check:fast` on the product commit.

1. **Real drag in all seven linked windows.** Extend the isolated test
   `pipes copy-mode selections to the clipboard sink only from coord sessions across all supported agents`
   (`:1820`). It fails at baseline for `muse`, `antigravity`, `gemini`, and
   `opencode`.
   - Replace the direct `copyLine` loop over linked clients with a real gesture.
     A second tmux server on its own socket acts as the pty client; its pane runs
     `env -u TMUX tmux -L <socket> -f /dev/null attach -t coord-9-<id>`.
   - Send SGR bytes with `send-keys -l` to that outer pane: press `\e[<0;1;1M`,
     drag `\e[<32;…;1M`, then release `\e[<0;<len+1>;1m` one column past the
     marker. In the prototype that delivered exactly `muse-drag-selection`.
   - Assert, per agent: the sink equals `<id>-drag-selection` exactly;
     `#{pane_in_mode}` is `0` afterwards; `#{mouse}` is `1` for all seven, where
     the old split expected `0` for four.
2. **Wheel scrolling and scrollback copy still work.** Same isolated test:
   - Send a wheel-up event `\e[<64;5;5M` through the pty client to a main-screen
     fixture newly given mouse (`muse`). Assert the stock `WheelUpPane` put the
     pane in copy mode (`#{pane_in_mode}` = `1`), then cancel.
   - Keep the existing Codex `history-top` scrollback copy, which must still
     write `codex-scrollback-history`.
   - Keep the `list-keys -T root` equality assertion, so the root table stays
     untouched.
3. **`control` through a linked agent client never writes.** Same isolated test.
   This fails at baseline: the sink receives the control text.
   - Respawn `coord-9:control` with `control-window-text`. Through the `muse` pty
     client, `select-window -t coord-9-muse:control` and drag-copy. The sink must
     stay `sentinel-untouched`; `show-buffer` holds the control text (completion
     marker as in `assertNoClipboardWrite`).
   - Run `copy-pipe-and-cancel ; select-window -t coord-9-muse:muse` from
     `control` in one tmux command list: the sink must stay untouched.
   - Run the reverse from `muse` (`copy-pipe-and-cancel ; select-window ...:control`):
     the sink must receive the muse text.
   - Keep the existing primary `coord-9:control` and `hook-holder` negative checks.
4. **Fresh attach path runs through the shell.** In the same test, run
   `agentClientAttachCommand("coord-9", "cursor")` via `/bin/sh -c`. Rewrite only
   the leading `tmux ` to `tmux -L <socket> -f /dev/null `, change `-A` to `-d`,
   and drop `destroy-unattached`. This replaces the space-splitting tokenizer at
   `:1863`, which cannot handle quoted `#{...}` arguments. Then assert:
   - `show-environment -t coord-9-cursor COORD_COPY_TO_CLIPBOARD` is `=1`;
   - `show-hooks -t coord-9-cursor` lists the `session-window-changed` refresh.
5. **Unit expectations, mocked runner.** These cases assert the old split today.
   - `:430`–`:461` attach command: for every one of the seven ids, expect:
     - `mouse on`;
     - the quoted `set-environment -F ... '#{@coord-clipboard}'`;
     - the `set-hook ... session-window-changed` refresh;
     - `@coord-clipboard 1` on `<client>:<id>`;
     - no plain `COORD_COPY_TO_CLIPBOARD 1` and no ` -g `.
   - `:595`–`:600` `ensureSession` repair: the same commands for `coord-3-claude`.
     Also expect `@coord-clipboard 1` on `coord-3:claude`, and that it comes
     before the client's `set-environment -F` in call order.
   - `:640`–`:650` copy-command test: `mouse on` plus the `-F` environment and
     hook for all seven clients; never on primary `coord-3`; still no `-g` and no
     `bind-key`.

Coordination-only check for this artifact: heading and format validation only.
No product suite was run for publishing this plan.

## Alternatives Rejected

- **Format-expanded `copy-pipe` argument in rebound `MouseDragEnd1Pane` /
  `copy-mode` keys.** Format expansion works there; I measured `opt=1` for the
  agent window. But those key tables are server-global. Rebinding them overrides
  the owner's `~/.tmux.conf`, and an explicit `copy-pipe` command bypasses the
  owner's own `copy-command` in every unrelated session. The #267 round-three
  tests require the root table to stay untouched.
- **Query the window from inside `copy-command`**
  (`tmux display -p -t "$TMUX_PANE" ...`). `TMUX_PANE` in the copy job did not name
  the copying pane (`%2`, versus panes `%0`/`%1`). Querying the session's current
  window instead is exactly the "user switches windows immediately after the copy"
  race the issue names.
- **Per-session `key-table`.** Keys missing from a custom table go straight to the
  pane, skipping root bindings. Owner root bindings and stock mouse menus would
  silently stop working in agent clients.
- **Decide by window name (`#{!=:#{window_name},control}`).** Owner-created windows
  in a linked client would still copy, and it needs comma-bearing formats in the
  shell attach string. The explicit `@coord-clipboard` marker limits copying to
  coordinator-managed agent windows.
- **`set-option -g` / `set-hook -g`.** These would affect every session on the
  owner's tmux server.

## Risks and Mitigations

- **Antigravity wheel behavior changes (owner decision flagged).** All 15 recorded
  Antigravity terminal logs under `coord-runtime/*/agents/antigravity/terminal`
  use the alternate screen and never request mouse tracking.
  - With `mouse off`, Terminal.app turns the wheel into arrow keys for it.
  - With `mouse on`, the stock `WheelUpPane` forwards the event to a pane that
    requested no mouse input. tmux 3.7b drops it: I measured that the app received
    nothing.
  - Muse (6/6 logs) and Cursor (16/16) are main-screen without mouse tracking,
    and Codex mostly is (29/31). Their wheel opens tmux scrollback, which adds
    scrolling for Muse.
  - Claude tracks the mouse, so its behavior is unchanged.
  - Restoring Antigravity's arrow-key emulation would need a server-global root
    rebinding, which is rejected above. The plan keeps the issue's required drag
    copy for Antigravity and states this trade-off for the owner rather than
    hiding it.
- **Mouse-tracking TUIs (Claude today; OpenCode if it enables tracking).** The
  stock bindings forward drags to the app, so tmux makes no selection. This is
  unchanged from today's Claude behavior. Tests use the issue's fixture scripts,
  which don't track the mouse.
- **The session hook shadows an owner global `session-window-changed` hook** in
  coord's linked client sessions only, because tmux reads session hooks before
  global ones. `set-hook` without `-a` replaces index 0, so repeated
  `ensureSession` calls stay idempotent. The primary session and unrelated
  sessions are unaffected. This is documented in the `sessionScrollOptions`
  comment.
- **Pre-upgrade linked clients left open across resume.** The `ensureSession`
  second pass re-derives the environment after the window markers are set. Until a
  client is repaired, its old literal `=1` persists, and that is what this repair
  replaces. The unit test pins the call order.
- **Shell quoting of the attach command.** `shellQuote` plus the existing
  `appleScriptString` escaping. Test 4 executes the real string through
  `/bin/sh`.
- **Older tmux.** `set-environment -F` and `session-window-changed` exist since
  tmux 3.2, the same floor as `copy-command`. On failure the environment is empty
  or unset, so clipboard writes fail closed rather than leaking control text.
- **Test flakiness from the pty client.** The pty client is a second tmux server
  only, so there is no Python dependency. Waits use `expect.poll` and completion
  markers, never fixed sleeps for assertions. It stays under
  `describe.skipIf(!tmuxInstalled)`.

## Conclusion

- **Drag-to-copy:** turn `mouse on` for all seven linked agent clients, so stock
  tmux drag-to-copy reaches the scoped `copy-command`.
- **Clipboard decision:** move it from the linked session to the window where the
  selection was made, using an `@coord-clipboard` agent-window marker and a
  session-scoped `session-window-changed` hook that refreshes
  `COORD_COPY_TO_CLIPBOARD` with `set-environment -F`. Because tmux captures the
  job environment when it forks the copy job, switching windows right after a copy
  can't change the result.
- **Footprint:** one product file (`src/tmux.ts`) and one test file
  (`test/tmux.test.ts`). The new tests use real pty gestures and fail at baseline.
  No global key binding or option changes.
- **Trade-off:** the Antigravity wheel change is flagged for the owner.
