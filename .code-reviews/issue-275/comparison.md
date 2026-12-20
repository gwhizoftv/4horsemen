# Issue 275 implementation comparison

Bound implementation pins compared, each read from its coordinator worktree:

- codex `0df888ecbd197f48257fe4b29d69a378c2b36c97`
- antigravity `7b38aaa0037e0d299a883412f88a27b6a62b7931`
- claude `1b638c3f7f5b697a6ee8792b6719eb2750a16507`

I compared each pin with plain `diff` against the frozen baseline
`1eef4bad397d853a25f0f286b095a81e1a13b78f`. I ran the probes below on tmux
3.7b, each on its own private socket with `-f /dev/null`. I ran no product
suite for this comparison. The only test I ran was my own pin's isolated
drag test with `EDITOR=vim VISUAL=vim`, which passed.

## Comparison

### Shared shape

All three pins implement the selected antigravity plan in the same way:

- **Mouse:** `mouseScrollingAgent` is removed, and `mouse on` is set for the
  primary session and all seven linked agent clients.
- **Window marker:** `@coord-copy-to-clipboard 1` is set through
  `windowScrollOptions` (attach, live-window repair, `launchAgent`), never on
  `control`.
- **Hooks:** three session-scoped hooks plus an immediate `if-shell -F` sync:
  - `session-window-changed`
  - `after-select-window`
  - `after-copy-mode`
- **Repair order:** the linked-client repair in `ensureSession` moves after the
  window loop, so markers exist before any sync.
- **Unchanged:** `scopedCopyCommand` and `configureServerCopyCommand`. No key
  table is rebound and no global option is set.
- **Shell quoting:** each pin quotes the attach command for the shell, which
  matters because `=` is special to zsh and `#{}` to every shell.
- **Baseline-stale tests:** each pin makes the same two one-line fixes, allowed
  by the approved file-map amendment:
  - the `test/runLoop.test.ts` deferral text;
  - `test/tmux.test.ts` case 7.
- **Footprint:** each pin changes only `src/tmux.ts`, `test/tmux.test.ts`, and
  `test/runLoop.test.ts`, creates no new file, and adds no dependency.
- **Gesture tests:** each drives real SGR gestures through a second private tmux
  server acting as the pty client. None needs `python3`.

The pins differ in the hook condition, the hook slot, and test determinism.

### Findings

#### F1: claude `1b638c3f`, `src/tmux.ts:584` (`clipboardSyncArgs` condition `#{==:#{@coord-copy-to-clipboard},1}`)

- **Rule.** A copy must be allowed only for the window whose selection is being
  copied. Entering copy mode in a different, inactive agent window must not grant
  a selection still pending in the visible `control` window.
- **Failure.** The `after-copy-mode` hook evaluates the window it fired in,
  without checking whether that window is the active one. Probe on a linked
  session showing `control`, in one command list:
  `copy-mode ; begin-selection … ; copy-mode -t c-muse:muse ; copy-pipe-and-cancel ; select-window muse ; cancel`.
  - With this pin's condition, the sink received `control-text`.
  - With the peers' condition
    (`#{&&:#{window_active},#{==:#{@coord-copy-to-clipboard},1}}`), it stayed
    `sentinel`.
- **Test.** Codex's "overlap" case (`test/tmux.test.ts` in `0df888ec`) and
  antigravity's case 3 exercise this exact sequence. This pin's test has no such
  case, which is why the defect went unnoticed.
- **Fix sketch.** Add `#{window_active}` to the condition, as codex
  (`src/tmux.ts:582`) and antigravity (`src/tmux.ts:553`) do.

#### F2: claude `1b638c3f`, `src/tmux.ts:603` (unindexed `set-hook -t =<session>: <hook>`)

- **Rule.** Installing or repairing coord hooks must not remove an owner's
  existing local hooks on the same session.
- **Failure.** An unindexed `set-hook` replaces the session's whole hook array.
  Probe: after `set-hook -t =c: 'after-copy-mode[42]' …`, an unindexed
  `set-hook -t =c: after-copy-mode …` left only `after-copy-mode[0]`; the owner's
  `[42]` entry was gone. With an indexed slot (`[99]`), `[42]` survived. Every
  `ensureSession` repair on a linked client therefore deletes the owner's
  `session-window-changed`, `after-select-window`, and `after-copy-mode` entries.
- **Test.** Both peers seed an owner hook at `[42]` before `ensureSession` and
  assert that `show-hooks` still contains it. This pin lacks that test.
- **Fix sketch.** Write a fixed slot, as codex does (`src/tmux.ts:589`, `[275]`)
  and antigravity does (`src/tmux.ts:552`, `[99]`).

#### F3: antigravity `7b38aaa0`, `test/tmux.test.ts:1861` and `:1872` (environment copied unpinned, plus fixture lines `AA <id>-drag-selection ZZ` with exact-text drag assertions)

- **Rule.** The isolated regression must give the same result whatever the
  developer's `$EDITOR` or `$VISUAL`. tmux sets `mode-keys vi` when either
  contains `vi`, and in vi mode the release column is included in the selection.
- **Failure.** The test passes the inherited environment straight to the private
  server and releases one column past each target, where the fixture has a space
  followed by `ZZ`. Probe on the same line, `AA muse-drag-selection ZZ`, with the
  same drag:
  - `mode-keys emacs` copied `muse-drag-selection`;
  - `mode-keys vi` copied `muse-drag-selection ` (trailing space).

  On any host or CI with `EDITOR=vim`, every exact `toBe(\`${id}-drag-selection\`)`
  and the scrollback assertion fail even though the product code is correct.
- **Smallest test-side fix.** Pin `VISUAL`/`EDITOR` to emacs in `cleanEnv`, as
  codex does (`test/tmux.test.ts:1824`), or set `mode-keys` on the private
  server. My own pin's fixture has no character after the target text, and it
  passed with `EDITOR=vim VISUAL=vim`.

#### F4: codex `0df888ec`, `src/tmux.ts:1048` (renames `configureSessionScrolling` to `configureSessionOptions` and changes its error to `cannot configure tmux session …`)

This is scope only, not a defect. The rename touches three call sites beyond the
issue's need. I grepped `src`, `test`, and `docs`, and nothing depends on the old
message text. It is acceptable, but it is the one unneeded refactor among the
three pins.

### Scope, reuse and test focus

| | codex `0df888ec` | antigravity `7b38aaa0` | claude `1b638c3f` |
|---|---|---|---|
| Overlap-safe condition (`window_active`) | yes | yes | **no (F1)** |
| Owner hook slots preserved | yes `[275]` | yes `[99]` | **no (F2)** |
| `-r` revoke, exact `=` targets | yes | yes | yes |
| Root, copy-mode and copy-mode-vi unchanged, checked | yes (bare `list-keys`, every table) | all three | all three |
| Real fresh attach through a shell | yes | yes | yes |
| Pre-upgrade client parked on `control` loses its stale grant | yes | yes | yes |
| Wheel into scrollback, drag there, wheel-down exit | yes | yes | yes |
| Overlap and owner-hook cases tested | yes | yes | no |
| Polluted global env checked | no | yes | no |
| Deterministic across `$EDITOR` | yes (pinned) | **no (F3)** | yes (no neighbor cell) |
| Unneeded refactor | rename (F4) | none | none |
| Extra helper | none | inline `formatCmd` | `shellQuoteTmuxArg` |

### Recommendation

- **Choose codex `0df888ec`.** It is the only pin with no product defect and a
  test whose result doesn't depend on `$EDITOR`. It has the overlap-safe
  condition, indexed hooks, and tests for both. Its only cost is the harmless
  rename (F4).
- **Antigravity `7b38aaa0` is equivalent in product code.** Its exact-text drag
  test fails for any developer whose `EDITOR` or `VISUAL` contains "vi" (F3).
- **My own pin `1b638c3f` should not be chosen as is.** It has two product
  defects (F1, F2), and its tests miss both.
