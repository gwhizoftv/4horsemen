# Plan Review — Issue 341

Reviewed all bound plans:
- Codex: `758a64d36dde52dfd00cf43491d10890b98e6a5e`
- Claude: `1f7f35bd2e0657b5151204dae42792056e988557`
- Antigravity: `0e4ea6c63e5d88f4730c329257966acdf39e437b`

## Findings

### Codex plan (`758a64d36dde52dfd00cf43491d10890b98e6a5e`)

1. **Unmodified real-drag test fails in three places on tmux 3.4**
   - **Plan claim / section**: `## Reuse and Scope` (`Clipboard permission`) and `## Tests` — the plan makes no changes to the existing isolated-tmux seven-agent drag case (`test/tmux.test.ts:2991-3209`) and expects it to pass on Ubuntu 24.04 with tmux 3.4 after updating `src/tmux.ts`.
   - **Rule that must hold**: All existing cases in `test/tmux.test.ts` must pass on Ubuntu 24.04's tmux 3.4 without rendering the clipboard-revocation assertions vacuous.
   - **Concrete failure if followed as written**: Once the `sessionClipboardSyncOptions` fix lets `copies real drags from all seven agent windows and protects control across window switches` proceed past line 3070 on tmux 3.4, three tmux 3.4 behaviors break the unmodified test:
     1. At `test/tmux.test.ts:3089`, `show-options -sv copy-command` passes through tmux 3.4's `server_client_print` -> `utf8_strvis` (`utf8.c:527-532`), which escapes `${` as `\${`. Writing that captured value back via `set-option -s copy-command` at lines 3092, 3112, and 3146 turns `"${COORD_COPY_TO_CLIPBOARD:-}"` into literal `"\${COORD_COPY_TO_CLIPBOARD:-}"`, so `sh` never expands the env var: every `assertNoClipboardWrite` check becomes vacuous and `expectDrag(muse, "muse-drag-selection")` fails at lines 3117 and 3147.
     2. At `test/tmux.test.ts:3126`, `drag("control-window-text", "\x02l")` sends mouse bytes and `C-b l` in one burst; tmux 3.4's `server_client_assume_paste` (`assume-paste-time` default `1` ms, active on bracket-pasting terminals until tmux 3.7 issue 5031) treats `\x02l` as pasted text and forwards it to the pane instead of switching windows, failing line 3127 (`expect(await display(muse, "#{window_name}")).toBe("muse")`).
     3. In the six-agent client-switching loop (`test/tmux.test.ts:3152-3167`), consecutive drags click the same cell coordinates within `KEYC_CLICK_TIMEOUT` (`300` ms in tmux 3.4 `tmux.h:175`); because tmux did not track pane changes across clicks until tmux 3.7 (issue 4795), tmux 3.4 fires `DoubleClick1Pane` instead of `MouseDown1Pane` + `MouseDrag1Pane`.
   - **Smallest correction**: In `test/tmux.test.ts`'s `copies real drags...` case, use `scopedCopyCommand(sink)` instead of round-tripping `show-options -sv copy-command`, set `assume-paste-time` to `0` on the isolated test server, and space consecutive `drag()` mouse presses by at least `350` ms.

2. **Unit test does not guard pre-3.6 format operator syntax on tmux 3.6+ hosts**
   - **Plan claim / section**: `## Tests` — the new fake-runner test in `test/tmux.test.ts` checks only that supplying tmux 3.4's stock `WheelUpPane` binding installs a private table with both wheel directions and the original up command as fallback, without asserting on the generated format expressions in `sessionClipboardSyncOptions` and `configureAntigravityWheel`.
   - **Rule that must hold**: Focused unit tests must fail before the fix and pass after it on development hosts running tmux 3.6+ (e.g., macOS tmux 3.7b) for both pre-3.6 format incompatibilities: n-ary `#{&&:...}` / `#{||:...}` (>2 operands) and unary `#{!:...}`.
   - **Concrete failure if followed as written**: On tmux 3.7b, a regression that reintroduces 3- or 4-operand `#{&&:...}` in `sessionClipboardSyncOptions` or `configureAntigravityWheel`, or unary `#{!:...}` in `configureAntigravityWheel`, still passes both the real-server tests and the proposed unit test because tmux 3.7b accepts those operators and the unit test does not inspect operand counts or negation syntax.
   - **Smallest correction**: In the new `test/tmux.test.ts` fake-runner unit test, inspect every coord-authored format expression emitted for session startup and wheel setup and assert that none contain `#{!:` and every coord-written `#{&&:...}` / `#{||:...}` has exactly two operands.

- **Scope, reuse, new files, and architecture**: Codex stays strictly within issue #341, correctly separates issue #340 (browser xterm.js selection) as out of scope, preserves `src/agentTrust.ts`'s 3-component depth guard, creates no new files, reuses `TmuxController`, `makeTempDirectory`, and existing fake-runner fixtures, and keeps all working mechanisms intact.

### Antigravity plan (`0e4ea6c63e5d88f4730c329257966acdf39e437b`)

1. **Missing the three tmux 3.4 test-harness corrections in `test/tmux.test.ts`'s real-drag test**
   - **Plan claim / section**: `## Exact File List to be changed or deleted` and `## Tests` (item 2) — the plan extends `copies real drags from all seven agent windows and protects control across window switches` with a 3.4 `WheelUpPane` check but omits the three tmux 3.4 test-harness fixes needed inside that test.
   - **Rule that must hold**: `copies real drags...` must pass end-to-end on tmux 3.4 without vacuous `assertNoClipboardWrite` checks.
   - **Concrete failure if followed as written**: Same three tmux 3.4 failures cited above for Codex: `show-options -sv copy-command` escapes `${` as `\${` (`utf8.c:527-532`), `assume-paste-time` swallows `\x02l` at line 3126, and rapid consecutive drags across switched clients trigger `DoubleClick1Pane` within `KEYC_CLICK_TIMEOUT` (300 ms).
   - **Smallest correction**: Apply the same three harness adjustments (`scopedCopyCommand(sink)`, `assume-paste-time 0`, and `>= 350` ms drag press spacing) in `test/tmux.test.ts`.

2. **Wrong symbol name (`relaunchPane` instead of `restartPane`)**
   - **Plan claim / section**: `## Exact File List to be changed or deleted` and `## Reuse and Scope` — cites `relaunchPane` in `src/tmux.ts`.
   - **Rule that must hold**: Plan symbol citations must match the actual symbol names in `src/tmux.ts`.
   - **Concrete failure if followed as written**: An implementer searching for `relaunchPane` in `src/tmux.ts` will not find it; the actual method containing the existing inline binary `#{&&:...}` fold at line 2117-2119 is `restartPane` (`src/tmux.ts:2097`).
   - **Smallest correction**: Replace `relaunchPane` with `restartPane`.

- **Scope, reuse, new files, and architecture**: Stays within issue #341, correctly separates issue #340, preserves `src/agentTrust.ts`'s 3-component depth guard, creates no new files, and includes a host-independent format-operator unit guard, but needs the real-drag harness fixes above (and touches `test/install.setup.test.ts` where Claude's plan shows the existing trust cases already fail before and pass after the fixture change under `/tmp`).

### Claude plan (`1f7f35bd2e0657b5151204dae42792056e988557`)

- **No blocking findings.**
  - `src/tmux.ts`: `allOf` binary `#{&&:a,b}` reduction across `sessionClipboardSyncOptions`, `configureAntigravityWheel`, and `restartPane`, `#{?x,,1}` negation (expanding to `""` or `"1"`, matching tmux 3.4 `format_true`), and accepting both tmux 3.2–3.5 and 3.6+ stock `WheelUpPane` bindings while echoing the matched command as fallback are verified against tmux 3.4 source (`format.c`, `key-bindings.c`) and preserve tmux 3.7b behavior and owner-binding precedence.
  - `test/tmux.test.ts`: The new fake-runner unit test covers both stock bindings and enforces the 2-operand `&&`/`||` and no-`#{!:` invariants on any tmux version; the three real-drag test adjustments (`scopedCopyCommand(sink)`, `assume-paste-time 0`, and `>= 350` ms drag spacing) match verified tmux 3.4 behaviors (`utf8.c`, `server-client.c`, `tmux.h`) and stay isolated to the test harness.
  - `test/support/workspaceFixture.ts`: Nesting `workspace` inside `makeTempDirectory`'s `mkdtemp` root while cleaning up the outer directory guarantees `>= 3` path components under `/tmp` on Linux, resolves all four trust cases across `test/install.setup.test.ts` and `test/onboard.test.ts` with no edits to those files, and preserves `src/agentTrust.ts`'s documented 3-component trust guard.
  - **Scope, reuse, new files, and architecture**: Stays strictly within issue #341, accurately explains why issue #340 has a different cause and stays out of scope, creates no new files, reuses existing helpers and test files, preserves existing working mechanisms, and assigns focused, real test commands (`test/tmux.test.ts`, `test/install.setup.test.ts`, `test/onboard.test.ts`) without running the full suite.

## Conclusion

- **Claude (`1f7f35bd2e0657b5151204dae42792056e988557`)**: Ready to approve as written. It correctly diagnoses both the tmux 3.4 format/binding bugs and the `/tmp` trust-fixture depth mismatch, rules out issue #340 cleanly, adds a host-independent format-operator unit guard, keeps the file map minimal (three files), and uniquely accounts for the three secondary tmux 3.4 test-harness failures in `test/tmux.test.ts`'s real-drag case.
- **Codex (`758a64d36dde52dfd00cf43491d10890b98e6a5e`)**: Sound on `src/tmux.ts` and `test/support/workspaceFixture.ts`, but needs revision on `test/tmux.test.ts` to fix the three tmux 3.4 test-harness failures in `copies real drags...` and to add a host-independent format-operator check in the unit test.
- **Antigravity (`0e4ea6c63e5d88f4730c329257966acdf39e437b`)**: Sound on `src/tmux.ts`, `test/support/workspaceFixture.ts`, and the host-independent format-operator unit guard, but needs the same three tmux 3.4 test-harness corrections in `test/tmux.test.ts` and the `restartPane` symbol-name correction.
