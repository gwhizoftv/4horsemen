## Comparison

Bound implementation pins reviewed from their materialized worktrees:
- Codex: `0df888ecbd197f48257fe4b29d69a378c2b36c97`
- Antigravity: `7b38aaa0037e0d299a883412f88a27b6a62b7931`
- Claude: `1b638c3f7f5b697a6ee8792b6719eb2750a16507`

All three implementations change only the three approved product/test files (`src/tmux.ts`, `test/tmux.test.ts`, and the single amended baseline assertion at `test/runLoop.test.ts:2545`), add no new files or dependencies, keep server key tables (`root`, `copy-mode`, `copy-mode-vi`) untouched, enable `mouse on` across all seven managed linked agent sessions, tag only managed agent windows (never `control`) with `@coord-copy-to-clipboard 1`, and synchronize `COORD_COPY_TO_CLIPBOARD` via session-scoped hooks (`session-window-changed`, `after-select-window`, `after-copy-mode`) plus an immediate `if-shell -F` sync after agent windows are tagged.

### Findings on Claude (`1b638c3f7f5b697a6ee8792b6719eb2750a16507`)

1. **`src/tmux.ts:582-601` (`clipboardSyncArgs` and `sessionClipboardOptions`) — missing `#{window_active}` guard allows background agent copy-mode to leak `control` selections**
   - **Rule**: Entering copy mode on an inactive agent window while a linked client is displaying `control` must never elevate `COORD_COPY_TO_CLIPBOARD` to `1` and leak a pending `control` selection to the clipboard.
   - **Concrete failure**: `clipboardSyncArgs` tests only `#{==:#{@coord-copy-to-clipboard},1}` without `#{window_active}`. When `coord-9-muse` is displaying `control` with an in-progress selection and `copy-mode -t =coord-9-muse:muse` runs on the inactive `muse` window, `after-copy-mode` sets `COORD_COPY_TO_CLIPBOARD=1` on `coord-9-muse`; completing the `control` selection (`copy-pipe-and-cancel ; select-window -t =coord-9-muse:muse`) then writes `control-window-text` to the clipboard sink (verified on tmux 3.7b).
   - **Illustrative test**:
     ```ts
     await runner(["select-window", "-t", "=coord-9-muse:control"]);
     await runner([
       "copy-mode", "-t", "=coord-9-muse:",
       ";", "send-keys", "-t", "=coord-9-muse:", "-X", "top-line",
       ";", "send-keys", "-t", "=coord-9-muse:", "-X", "begin-selection",
       ";", "send-keys", "-t", "=coord-9-muse:", "-X", "end-of-line"
     ]);
     await runner(["copy-mode", "-t", "=coord-9-muse:muse"]);
     writeFileSync(clipFile, "sentinel-untouched");
     await runner(["send-keys", "-t", "=coord-9-muse:", "-X", "copy-pipe-and-cancel", ";", "select-window", "-t", "=coord-9-muse:muse"]);
     // Expect clipboard file to remain "sentinel-untouched" (fails on 1b638c3f: writes "control-window-text").
     ```

2. **`src/tmux.ts:599` (`sessionClipboardOptions`) — unindexed `set-hook` wipes pre-existing local session hooks**
   - **Rule**: Installing or repairing coordinator clipboard hooks on a session must preserve pre-existing local hook entries rather than clearing the entire hook array.
   - **Concrete failure**: `["set-hook", "-t", \`=${session}:\`, name, hook]` omits a fixed array index (`[N]`), which in tmux clears every existing local index on that hook name and replaces it with `[0]`. Calling `ensureSession` silently deletes pre-existing local hooks such as `session-window-changed[42]` (verified on tmux 3.7b: only `[0]` survives).
   - **Illustrative test**:
     ```ts
     await runner(["set-hook", "-t", "=coord-9-codex:", "session-window-changed[42]", "display-message owner-42"]);
     await controller.ensureSession(9, agents);
     expect((await runner(["show-hooks", "-t", "=coord-9-codex:"])).stdout).toContain("session-window-changed[42]");
     ```

3. **`test/tmux.test.ts:1915-1919` — fresh attach test rewrites `agentClientAttachCommand` before executing it**
   - **Rule**: The live attach regression should exercise the actual command `agentClientAttachCommand` emits for macOS Terminal, including `-A` and `destroy-unattached on`, without masking syntax or attach-path regressions.
   - **Concrete failure**: Rewriting `new-session -A` to `new-session -d` and stripping `set-option destroy-unattached on` leaves the real interactive attach path untested. (Additionally, `test/tmux.test.ts:1857-1859` leaves `VISUAL`/`EDITOR` unpinned, which only avoids failing under `EDITOR=vim` because the fixture line has no trailing characters after `${id}-drag-selection`.)
   - **Illustrative test**: Spawn `agentClientAttachCommand("coord-9", "muse")` (changing only the leading `tmux ` to target the private socket) directly inside the outer PTY server with `VISUAL=emacs EDITOR=emacs` and assert the attached client arrives on `coord-9-muse:muse` with `destroy-unattached` on.

### Findings on Antigravity (`7b38aaa0037e0d299a883412f88a27b6a62b7931`)

1. **`test/tmux.test.ts:1866-1870` and `test/tmux.test.ts:1893-1900` — live drag test depends on host `VISUAL`/`EDITOR` and fails when either names `vi`/`vim`**
   - **Rule**: Isolated tmux tests must be deterministic regardless of the host's `VISUAL` or `EDITOR` environment variables.
   - **Concrete failure**: With `-f /dev/null`, tmux selects `mode-keys vi` whenever `VISUAL` or `EDITOR` contains `vi`, making SGR drag release coordinates inclusive of the end cell instead of exclusive (as in `emacs` mode). Because the fixture prints `AA ${id}-drag-selection ZZ\n`, running `EDITOR=vim VISUAL=vim pnpm exec vitest run --config vitest.config.ts test/tmux.test.ts -t "pipes copy-mode"` fails deterministically at `test/tmux.test.ts:1966` (`Expected: "muse-drag-selection"`, `Received: "muse-drag-selection "`).
   - **Illustrative test**:
     ```sh
     EDITOR=vim VISUAL=vim pnpm exec vitest run --config vitest.config.ts test/tmux.test.ts -t "pipes copy-mode"
     ```
     (Pinning `VISUAL: "emacs", EDITOR: "emacs"` in `cleanEnv`, as Codex `0df888ec` does, makes the test pass regardless of host editor config.)

### Findings on Codex (`0df888ecbd197f48257fe4b29d69a378c2b36c97`)

No production defects found in `src/tmux.ts`. Minor test-coverage observations (non-blocking):

1. **`test/tmux.test.ts:1834-1836` and `test/tmux.test.ts:1857-1860` — drag fixture has no unselected neighbors on the line**
   - **Rule**: Drag selection tests are strongest when unselected characters sit on both sides of the target substring so off-by-one start/end coordinates cannot be hidden by tmux stripping empty trailing cells.
   - **Concrete failure**: Printing `${id}-drag-selection\n` at column 1 with nothing after it would not catch an off-by-one trailing cell over-selection if `mode-keys` or release coordinates ever shifted by one column.
   - **Illustrative test**: Print `AA ${id}-drag-selection ZZ\n` and drag across columns `colStart`..`colStart + text.length` (with `VISUAL=emacs EDITOR=emacs` already pinned in `cleanEnv`), asserting exact equality with `${id}-drag-selection`.

2. **`test/tmux.test.ts:1915` — primary `coord-9:control` negative test does not seed a polluted server global `COORD_COPY_TO_CLIPBOARD=1`**
   - **Rule**: Verifying `set-environment -r` on `coord-9` against a polluted global environment guards against accidental regression back to `-u`.
   - **Concrete failure**: While Codex's production code (`src/tmux.ts:579`) correctly uses `set-environment -r -t =${session} COORD_COPY_TO_CLIPBOARD`, a future refactor replacing `-r` with `-u` would still pass Codex's live `primary` check.
   - **Illustrative test**: Run `set-environment -g COORD_COPY_TO_CLIPBOARD 1` before `assertNoClipboardWrite("primary", ...)` and `set-environment -gu COORD_COPY_TO_CLIPBOARD` afterward.

### Scope, reuse, structure, and test comparison

- **Production code (`src/tmux.ts`)**:
  - **Codex (`0df888ecbd197f48257fe4b29d69a378c2b36c97`)** is the cleanest and smallest: consolidates `configureSessionScrolling` into `configureSessionOptions`, batches linked-client scroll + clipboard sync into one `runner` call per client in `ensureSession`, calls `shellQuote` directly with no wrapper, uses indexed `[275]` hooks, guards with `#{&&:#{window_active},#{==:#{@coord-copy-to-clipboard},1}}`, and uses exact `=` targets + `-r`.
  - **Antigravity (`7b38aaa0037e0d299a883412f88a27b6a62b7931`)** has equivalent production safety (`#{window_active}` guard, indexed `[99]` hooks, exact `=` targets, `-r`, no extra module-level quoting wrapper), with two separate `runner` calls per repaired client (`configureSessionScrolling` then `configureSessionClipboard`).
  - **Claude (`1b638c3f7f5b697a6ee8792b6719eb2750a16507`)** adds a `shellQuoteTmuxArg` helper and has two production defects (`src/tmux.ts:582-601` missing `#{window_active}` and `src/tmux.ts:599` unindexed hooks).
- **Tests (`test/tmux.test.ts`, `test/runLoop.test.ts`)**:
  - All three update the exact same two stale baseline expectations (`test/tmux.test.ts:1146` and `test/runLoop.test.ts:2545`), reuse the existing isolated tmux test and helpers, and use a zero-dependency outer-`tmux` PTY client.
  - **Codex (`0df888ec`)** pins `VISUAL: "emacs", EDITOR: "emacs"` (verified passing under `EDITOR=vim VISUAL=vim`), runs unmodified `agentClientAttachCommand` in the PTY, covers all seven drags, wheel scrollback + drag + wheel-down exit, bare `history-top` copy followed by immediate switch to `control`, and all six negative `control`/unrelated cases (including delayed sink + immediate switch, single-batch switch, inactive target, and overlapping background copy-mode).
  - **Antigravity (`7b38aaa0`)** additionally checks substring boundaries (`AA ... ZZ`) and polluted global env (`-g COORD_COPY_TO_CLIPBOARD 1`), but fails under `EDITOR=vim VISUAL=vim`.
  - **Claude (`1b638c3f`)** raises the test timeout to `60_000` ms, rewrites `agentClientAttachCommand` before running it, and does not cover overlapping background copy-mode or local hook preservation.

### Checks run for this comparison

- Targeted investigation only (not full product suites):
  - `EDITOR=vim VISUAL=vim pnpm exec vitest run --config vitest.config.ts test/tmux.test.ts -t ...` against each bound worktree (`0df888ec` passed, `1b638c3f` passed on no-trailing-text fixture, `7b38aaa0` failed on trailing space `"muse-drag-selection "`).
  - Isolated `tmux 3.7b` probe confirming Claude `1b638c3f`'s unindexed hook wipes `session-window-changed[42]` and its condition without `#{window_active}` writes `control-window-text` on concurrent background `copy-mode`.

### Ranking

1. **Codex (`0df888ecbd197f48257fe4b29d69a378c2b36c97`)** — zero production defects, deterministic under `EDITOR=vim`, cleanest `src/tmux.ts` structure, and comprehensive live PTY regression coverage.
2. **Antigravity (`7b38aaa0037e0d299a883412f88a27b6a62b7931`)** — zero production defects and strong neighbor/global-env assertions, but needs `VISUAL`/`EDITOR` pinned in `test/tmux.test.ts` to avoid failing on `vi`-mode hosts.
3. **Claude (`1b638c3f7f5b697a6ee8792b6719eb2750a16507`)** — two concrete production defects (`#{window_active}` omission and unindexed `set-hook` wiping local hooks).
