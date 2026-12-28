# Issue 341: Ubuntu 24.04 compatibility for tmux 3.4 and `/tmp` trust fixtures

## Exact File List to be changed or deleted

- `src/tmux.ts`
  - Add a small module-local helper `formatAll(...terms: readonly string[]): string` that folds boolean terms into nested binary `#{&&:a,b}` expressions (compatible with tmux 3.2–3.7+), and reuse it in `sessionClipboardSyncOptions`, `configureAntigravityWheel`, and `relaunchPane`.
  - In `sessionClipboardSyncOptions`, replace the 4-argument `#{&&:#{window_active},${agent},#{==:${pending},},${eligible}}` with `formatAll("#{window_active}", agent, \`#{==:${pending},}\`, eligible)`.
  - In `configureAntigravityWheel`:
    - Recognize both stock tmux `WheelUpPane` bindings emitted by `list-keys -T root`:
      - tmux 3.6+: `'if-shell -F "#{||:#{alternate_on},#{pane_in_mode},#{mouse_any_flag}}" { send-keys -M } { copy-mode -e }'`
      - tmux 3.2–3.5 (including Ubuntu 24.04's tmux 3.4): `'if-shell -F "#{||:#{pane_in_mode},#{mouse_any_flag}}" { send-keys -M } { copy-mode -e }'`
    - Retain the exact matched `rootUp` command in the fallback branch `{ ${rootUp} }` of `bind-key -T ${table} WheelUpPane` so tmux 3.4/3.5 never receives a 3-argument `#{||:...}` format expression.
    - Replace `translate`'s 3-argument `#{&&:...}` and tmux 3.6 unary `#{!:...}` with tmux 3.4-compatible binary `formatAll` and `#{?cond,0,1}`:
      `formatAll(\`#{==:#{${COORD_WHEEL_TABLE}},${table}}\`, "#{alternate_on}", "#{?#{||:#{pane_in_mode},#{mouse_any_flag}},0,1}")`.
- `test/support/workspaceFixture.ts`
  - Import `sep` from `"node:path"`.
  - In `makeTempDirectory`, create `workspaceRoot` inside the unique temp container (`join(realpathSync(root), "workspace")`, adding `"workspace"` segments while `workspaceRoot.split(sep).filter(Boolean).length < 3`, created with `mkdirSync(workspaceRoot, { recursive: true })`), while `cleanup()` continues to remove the outer `root` container recursively.
- `test/tmux.test.ts`
  - Add focused unit coverage for tmux 3.4 `WheelUpPane` acceptance, fallback preservation, custom-binding deferral, and tmux 3.4 format-operator compatibility (no unary `#{!:...}` / `#{!!:...}` and no `#{&&:...}` / `#{||:...}` with more than two operands in coord-emitted format expressions).
  - Extend the existing isolated-tmux clipboard/wheel test (`copies real drags from all seven agent windows and protects control across window switches`) to also verify `configureAntigravityWheel` and live wheel translation/fallback when `root` `WheelUpPane` is set to tmux 3.4's stock binding.
- `test/install.setup.test.ts`
  - Extend `"does not use %s as the shared trusted parent"` to use `home = join(realpathSync(fixture.workspaceRoot), "home")` (created with `mkdirSync(home)`) so `"ancestor"` always tests a `>= 3`-component ancestor of `home` even under `/tmp`, and add a `"two-component folder"` case (`"/repos/group"`) alongside `"shallow folder"` (`"/repos"`).
  - Add a focused test verifying `makeTempDirectory()` nests `workspaceRoot` at least two path segments below `realpathSync(tmpdir())` (giving `>= 3` components even when `TMPDIR=/tmp`) and that `cleanup()` deletes the outer temp container.

## Exact file list to be created

None. All production and test changes belong in the four existing files listed above.

## Reuse and Scope

### Root causes verified

1. **tmux 3.4 failures (three cases in `test/tmux.test.ts`)**
   - `attaches and recovers real issue views typed into shells that are still starting` and `attaches and recovers real manual views typed into shells that are still starting` fail on `#{key-table}` matching `/^1 50000 coord-wheel-/`:
     - `configureAntigravityWheel` only accepts tmux 3.6+'s stock `WheelUpPane` binding (`if-shell -F "#{||:#{alternate_on},#{pane_in_mode},#{mouse_any_flag}}" { send-keys -M } { copy-mode -e }`). Ubuntu 24.04's tmux 3.4 (`key-bindings.c`) ships `if-shell -F "#{||:#{pane_in_mode},#{mouse_any_flag}}" { send-keys -M } { copy-mode -e }`, so `configureAntigravityWheel` treats it as an owner override and sets `@coord-wheel-table` to `"root"`.
     - Even after matching tmux 3.4's `WheelUpPane`, `translate` in `configureAntigravityWheel` uses 3-argument `#{&&:...}` and unary `#{!:...}`, both added in tmux 3.6 (`CHANGES` 3.5a -> 3.6); tmux 3.4's `format.c` supports only binary `#{&&:a,b}` / `#{||:a,b}` and has no `!` format modifier.
   - `copies real drags from all seven agent windows and protects control across window switches` fails on clipboard permission revocation in agent vs `control` windows:
     - `sessionClipboardSyncOptions` emits a 4-argument `#{&&:#{window_active},${agent},#{==:${pending},},${eligible}}`. In tmux 3.4, `format_choose` splits `#{&&:...}` on only the first top-level comma, expanding the remainder as a comma-joined string (e.g. `"0,1,1"`). Because `format_true("0,1,1")` checks `s[0] != '0' || s[1] != '\0'`, it returns true for every active window — granting `COORD_COPY_TO_CLIPBOARD=1` even on `control`.
     - Every other format expression in `src/tmux.ts` (`clientWheelOptions`, `sessionClipboardSyncOptions` loops `#{W:}`/`#{P:}`/`#{S:}`, `#{m/r:...}`, `#{key-table}`, `set-option -F`, `run-shell -C`, `selection_active`, `selection_present`, `pane_mode`, and `relaunchPane`'s already-binary `#{&&:...}` fold) is supported in tmux 3.4.

2. **Comparison to issue #340 (distinct cause; out of scope)**
   - Issue #340 (`antigravity and codex copy and paste still doesn't work`) concerns the browser xterm.js viewer (`kind === "xterm"`, `templates/xterm/client.js`, `src/xtermDaemon.ts`, `src/xtermOwnerUi.ts`), where `mouse on` on `_xterm` links lets tmux intercept click-drag into orange tmux copy-mode and `copy-pipe-and-cancel` clears the highlight on mouse-up while `noClipboard` disables `pbcopy` and leaves xterm.js with no browser selection for `Cmd-C` / `Copy selection`.
   - Issue #341 item 1 is strictly a tmux 3.4 syntax and default-binding incompatibility in `src/tmux.ts`'s `sessionClipboardSyncOptions` and `configureAntigravityWheel`. Issue #341 does not modify `templates/xterm/client.js`, `src/xtermDaemon.ts`, or `src/xtermOwnerUi.ts`.

3. **`/tmp` trust fixture failures (four cases across `test/install.setup.test.ts` and `test/onboard.test.ts`)**
   - `src/agentTrust.ts` (`syncAgentTrust`) intentionally restricts shared-parent folder trust to parents with `>= 3` path components that are neither `home` nor an ancestor of `home` (documented in `docs/setup-workspace.md` and `docs/issue-197-plan.md`). This prevents granting shared trust to shallow roots such as `/`, `/repos`, `/tmp`, `/private/tmp`, `/var/tmp`, `/Volumes/<disk>`, or `/mnt/<disk>`.
   - On macOS, `os.tmpdir()` resolves to `/private/var/folders/.../T`, so `makeTempDirectory()` happened to yield 6 path components. On Ubuntu 24.04, `os.tmpdir()` is `/tmp`, so `makeTempDirectory()` yielded `/tmp/coord-product-XXXXXX` (only 2 components), causing `syncAgentTrust` to correctly decline shared-parent trust and failing the three shared-parent trust assertions in `test/install.setup.test.ts` (`persists parent trust...`, `shares trust with setup scripts...`, `adds Codex trust when the same path appears only as an unrelated value`) and one in `test/onboard.test.ts` (`applies the happy-path defaults...`).
   - Nesting `workspaceRoot` inside the disposable temp container in `test/support/workspaceFixture.ts` fixes all four tests without weakening `src/agentTrust.ts`'s security invariant and keeps `test/onboard.test.ts` untouched.

### Reused existing functions, types, helpers, tests, and fixtures

- `src/tmux.ts`: `TmuxController`, `sessionClipboardSyncOptions`, `clientWheelOptions`, `agentClientManualCommand`, `configureAntigravityWheel`, `relaunchPane`, `COORD_WHEEL_TABLE`, `COORD_COPY_WINDOW_OPTION`, `sha256`.
- `test/support/workspaceFixture.ts`: `makeTempDirectory`, `makeGitRepo`, `makeLocalProduct`, `makeProduct`, `TempDirectory`, `LocalProduct`, `ProductFixture`.
- `test/support/installFixture.ts`: `tempDirectory`, `tempProject`, `trackedProduct`, `product`, `installOnce` (automatically inherit the `makeTempDirectory` fix without modification).
- `test/tmux.test.ts`: existing `commandsIn`, `clipboardAgents`, `noopSleep`, `TmuxController` unit tests, and the existing isolated-tmux `copies real drags from all seven agent windows and protects control across window switches` test.
- `test/install.setup.test.ts`: existing `syncAgentTrust`, `tempDirectory`, and `"does not use %s as the shared trusted parent"` parameterized test.

## Tests

### New and extended focused cases (each fails before the change and passes after it)

1. **`test/tmux.test.ts` (unit — fake `TmuxRunner`)**:
   - **tmux 3.4 `WheelUpPane` acceptance and fallback**: feed `list-keys -T root` containing tmux 3.4's stock `WheelUpPane` (`if-shell -F "#{||:#{pane_in_mode},#{mouse_any_flag}}" { send-keys -M } { copy-mode -e }`) plus an owner `root` binding to `startSession`/`ensureSession` for `antigravity`. Fails before the change (`@coord-wheel-table` falls back to `"root"` and `source-file -` is not called); passes after the change (sources `coord-wheel-<hash>`, retains the 3.4 fallback verbatim, sets `@coord-wheel-table` to `coord-wheel-<hash>`, and still falls back to `"root"` when `WheelUpPane` is customized or `WheelDownPane` is bound).
   - **tmux 3.4 format-expression syntax guard**: parse every `#{...}` expression emitted by `sessionClipboardSyncOptions`, `clientWheelOptions`, `configureAntigravityWheel` (using tmux 3.4 `list-keys -T root` output), and `agentClientManualCommand` and assert no `#{!:...}` / `#{!!:...}` operator and no `#{&&:...}` / `#{||:...}` with more than two top-level comma-separated operands. Fails before the change (4-arg `#{&&:...}` in `sessionClipboardSyncOptions`, plus 3-arg `#{&&:...}` and `#{!:...}` in `configureAntigravityWheel`); passes after the change.
2. **`test/tmux.test.ts` (isolated tmux server — extending `copies real drags from all seven agent windows and protects control across window switches`)**:
   - Bind `root` `WheelUpPane` to tmux 3.4's exact stock binding on the isolated server, call `ensureSession`, and verify `coord-9-antigravity` stays on a `coord-wheel-*` table and translates wheel events to `\x1b[A\x1b[B` in alternate screen (and passes raw wheel bytes through when `mouse_any_flag=1`). Fails before the change even on macOS tmux 3.7b (`key-table` reverts to `root`); passes after the change on both tmux 3.4 and tmux 3.7b.
3. **`test/install.setup.test.ts` (unit — filesystem only, no Git repo)**:
   - **Temp fixture depth & container cleanup**: call `makeTempDirectory()` and assert `workspaceRoot` is nested at least two segments below `realpathSync(tmpdir())` (guaranteeing `>= 3` path components even under `/tmp`) and that `cleanup()` removes `dirname(workspaceRoot)` completely. Fails before the change (only one segment below `realpathSync(tmpdir())`); passes after the change on both macOS and Ubuntu.
   - **Shallow-parent & ancestor-of-home guards** (extending `"does not use %s as the shared trusted parent"`): use `home = join(realpathSync(fixture.workspaceRoot), "home")` (with `mkdirSync(home)`) so `"ancestor"` exercises a `>= 3`-component ancestor of `home`, and add `"two-component folder"` (`"/repos/group"`) to confirm `syncAgentTrust` still refuses 2-component shared parents.

### Commands to run during implementation

- `pnpm test:fast test/tmux.test.ts`
- `pnpm test:system test/install.setup.test.ts test/onboard.test.ts`

(These run the changed test files and `test/onboard.test.ts`, which shares `test/support/workspaceFixture.ts` and contains the fourth trust case cited in issue #341, without running the full suite. Full-suite and final verification remain coordinator-owned.)

## Alternatives Rejected

- **Relaxing `src/agentTrust.ts`'s `length >= 3` guard to `>= 2`**: Rejected. `docs/setup-workspace.md` and `docs/issue-197-plan.md` explicitly require at least three path components before granting shared-parent trust; relaxing it to `>= 2` would allow persistent shared trust on `/private/tmp` (macOS canonical `/tmp`), `/var/tmp`, `/Volumes/<disk>`, and `/mnt/<disk>`.
- **Conditionally nesting `workspaceRoot` in `makeTempDirectory` only when `canonical.split(sep).filter(Boolean).length < 3`**: Rejected as the sole mechanism because on macOS `realpathSync(tmpdir())` already has `>= 3` components even with `TMPDIR=/tmp` (`/private/tmp/...`), which would make the `< 3` branch dead code on macOS. Always nesting once inside the disposable temp container (plus the `< 3` loop guard for a hypothetical `/` tmpdir) runs the exact same path on macOS and Linux.
- **Changing only the four individual trust tests instead of `makeTempDirectory`**: Rejected because `product()`, `trackedProduct()`, `makeProduct()`, and `tempProject()` all derive `workspaceRoot` from `makeTempDirectory()`; patching four call sites would require duplicating or parameterizing seven fixture wrappers and leave future trust tests vulnerable to `/tmp` on Linux.
- **Unconditionally copying tmux 3.6+'s `stockUp` into the `WheelUpPane` fallback on tmux 3.4**: Rejected because tmux 3.6+'s `stockUp` itself contains 3-argument `#{||:#{alternate_on},#{pane_in_mode},#{mouse_any_flag}}`, which tmux 3.4 mis-evaluates as always true (`format_true("0,0") == 1`), breaking fallback scrolling into `copy-mode -e` for non-alternate panes. Echoing the matched `rootUp` preserves version-native behavior.
- **Modifying browser xterm.js clipboard/selection handling (issue #340)**: Rejected as out of scope; issue #340 is an unrelated `_xterm` browser tab UX problem rather than a tmux 3.4 compatibility failure.

## Risks and Mitigations

- **Risk**: Nesting `workspaceRoot` under `<temp>/workspace` adds 10 characters to temp paths or could affect callers expecting `dirname(workspaceRoot) === tmpdir()`.
  - **Mitigation**: Audited all callers of `makeTempDirectory`, `makeGitRepo`, `makeLocalProduct`, `makeProduct`, `tempDirectory`, and `tempProject` across `test/`; none create Unix sockets under `workspaceRoot`, inspect `basename(workspaceRoot)`, or assume `dirname(workspaceRoot) === tmpdir()`. `cleanup()` continues to delete the outer `root` directory recursively, verified by the new cleanup assertion.
- **Risk**: Subtle behavioral difference between nested binary `#{&&:...}` / `#{?cond,0,1}` and tmux 3.6+ n-ary `#{&&:...}` / `#{!:...}`.
  - **Mitigation**: `formatAll` mirrors the exact nested `#{&&:a,b}` reduction already proven in `relaunchPane` (`src/tmux.ts`), and `#{?#{||:#{pane_in_mode},#{mouse_any_flag}},0,1}` uses the same 3-part conditional negation idiom tmux 3.4's own `key-bindings.c` uses (`MouseDown3Pane`). Both are verified against the live isolated tmux server for every clipboard and wheel case.
- **Risk**: Format expansion size growth in `sessionClipboardSyncOptions` (~60 extra bytes across hooks).
  - **Mitigation**: Existing unit tests (`types identical Terminal input when the clipboard hooks grow`) already enforce that Terminal.app receives only the short `tmux attach-session` command; tmux command buffers easily accommodate the 60-byte increase.
- **Risk**: Uncaught tmux 3.4 syntax regressions later.
  - **Mitigation**: The new format-expression parser check in `test/tmux.test.ts` catches any future 3+-arg `#{&&:...}` / `#{||:...}` or `#{!:...}` in coord-emitted tmux formats even when tests run on tmux 3.7b.

## Conclusion

Fix both Ubuntu 24.04 failures with minimal, targeted changes: make `src/tmux.ts`'s clipboard-sync condition and Antigravity mouse-wheel key table compatible with tmux 3.4 (binary `#{&&:...}`, `#{?...,0,1}` negation, and accepting both tmux 3.2–3.5 and 3.6+ stock `WheelUpPane` bindings while preserving the matched fallback), and nest `makeTempDirectory()`'s `workspaceRoot` inside its disposable container in `test/support/workspaceFixture.ts` so shared-parent trust tests do not depend on macOS's deep `TMPDIR` while preserving `src/agentTrust.ts`'s `>= 3`-component security guard. Leave issue #340 separate as an unrelated browser xterm.js issue.
