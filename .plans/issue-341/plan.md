# Issue 341 – Ubuntu tmux and workspace trust

## Exact File List to be changed or deleted

- `src/tmux.ts` — recognize both observed stock wheel bindings and use portable tmux format expressions for wheel translation and clipboard permission.
- `test/tmux.test.ts` — exercise the Ubuntu binding on hosts running newer tmux.
- `test/support/workspaceFixture.ts` — give temporary workspaces a project parent deep enough for shared trust under the default Linux temp directory.

No deletions.

## Exact file list to be created

None. The existing controller, fixture factory and tests cover both paths.

## Reuse and Scope

### Wheel input

In an isolated Ubuntu 24.04 arm64 container, tmux 3.4 listed the stock `WheelUpPane` predicate as `#{||:#{pane_in_mode},#{mouse_any_flag}}`. The local 3.7b server prepended `#{alternate_on}` to those operands. Both used the same `if-shell -F`, `send-keys -M` and `copy-mode -e` branches and neither bound `WheelDownPane`. The single exact comparison in `TmuxController.configureAntigravityWheel` sends the Ubuntu case back to `root`. That explains the missing private table in both issue and manual owner views.

1. Keep the current root listing and binding checks. Extract the up command once and accept only those two exact stock commands. Reuse the matched command as the up fallback in the private table. Keep the fallback to root for a missing or customized up binding, an explicit down binding or an unrecognized listing. Preserve other bindings, the existing hash of the listing, authority checks and the single `source-file` installation.
2. Use nested binary `&&` formats, as in `restartPane`. Require the matching window table marker, alternate screen and `#{==:#{||:#{pane_in_mode},#{mouse_any_flag}},0}`. On 3.4, `#{!:0}` expands to an empty string and multi-operand conditions can ignore later guards. Translate both directions only when all checks hold. Keep the mouse target, stock up fallback and down forwarding intact. Leave `clientWheelOptions`, custom session tables, shared root bindings and the start/repair sequence alone.

### Clipboard permission

In the same Ubuntu probe, `#{&&:1,0,1,1}` evaluated to 1. The current four-operand grant therefore allows an active unmarked control window, including a stale grant during repair. In `sessionClipboardSyncOptions`, combine two binary conjunctions with a third. The first requires an active window and the agent marker. The second requires no pending selection in any unmarked pane and the existing `eligible` check. Keep that check's exception for a fresh agent selection while control history is open. Use this one condition for initial sync and the existing hooks. Retain group revocation, hook slots, `scopedCopyCommand`, owner overrides and the Linux default of no clipboard command.

With those formats in a standalone tmux 3.4 probe, a drag on the marked window received the grant while control history was open. A subsequent control copy had no grant. The wheel pair delivered Up and Down bytes on the alternate screen and the original mouse bytes once tracking was enabled. The implementation tests below exercise these decisions through the controller.

Issue #340 concerns browser selection. In `templates/xterm/client.js`, the button reads xterm's own selection. Browser and fallback links use `noClipboard`, while the failing drag test uses a Terminal link with an injected file sink. Mouse capture can affect both experiences, but the reproduced grant failure does not explain a disappearing browser selection or the Codex tab. Keep browser input, shortcuts and permissions out of this change.

### Trust fixtures

`syncAgentTrust` in `src/agentTrust.ts` requires at least three components in the canonical product parent and excludes the home and its ancestors. A workspace like `/tmp/coord-product-XXXXXX` has only two. The guard correctly falls back to clone-only trust. Moving the temp directory under a home happens to give the fixture more depth.

Use the existing `makeTempDirectory` allocation and `TempDirectory` contract. Inside its protected construction block, create a short child directory such as `work` under the unique temporary root and return the child's real path as `workspaceRoot`. Keep cleanup on the outer allocation, including construction failure. This gives `/tmp/coord-product-XXXXXX/work` three components without a platform branch or global environment change. Preserve empty workspaces, independent runtime and home allocations, sibling clones and the existing `prepare` cleanup chain.

This one factory feeds `product`, `trackedProduct`, `tempProject` and `installOnce` through `test/support/installFixture.ts`, and `makeProduct` through `makeLocalProduct` and `makeGitRepo`. Keep the three trust cases in `test/install.setup.test.ts` and the happy-path alias case in `test/onboard.test.ts` unchanged. They already assert the canonical parent, including the setup shell path, repeated installs and Codex configuration handling.

## Tests

Extend the existing scoped copy-command test's in-memory `runSession` runner in `test/tmux.test.ts`. Supply the 3.4 stock up line for `list-keys -T root` with no down binding. Capture the `source-file` input and use `commandsIn` to check that the Antigravity window receives a private table with both wheel directions and the original up command as fallback. The baseline selects root and emits no table. Reuse `TmuxRunner`, `ok` and the existing launcher fixtures. No additional real servers or Git repositories are needed.

For implementation, run these entire files on Ubuntu 24.04 arm64 with tmux 3.4 and a real `/tmp`, and on the existing macOS host with tmux 3.7b and its normal temporary directory. Record the actual environment, skips and any unavailable run.

- Run `tmux -V` and `pnpm exec vitest run --config vitest.config.ts test/tmux.test.ts`. Confirm both `realOwnerViews` recovery cases and the seven-agent drag case actually run. The latter must revoke the stale control grant, allow agent drags, protect inactive and shared control history, pass raw mouse events to tracking apps, produce Up/Down on the non-tracking alternate screen and respect owner overrides on repair.
- On Ubuntu run `TMPDIR=/tmp pnpm exec vitest run --config vitest.system.config.ts test/install.setup.test.ts test/onboard.test.ts`. On macOS run `pnpm exec vitest run --config vitest.system.config.ts test/install.setup.test.ts test/onboard.test.ts`. Check parent persistence, shell setup, unrelated TOML values and onboarding through the alias. Retain the negative home, ancestor, filesystem-root and shallow-folder cases and all clone-only assertions.

## Alternatives Rejected

Version or OS checks would guess the owner's bindings. Matching the two complete commands keeps the decision tied to the server's actual configuration. Merely accepting the older line would leave the incompatible grant and wheel predicates. Skipping older tmux, redirecting the suite to a home directory or relaxing the trust guard would hide the reported failures.

## Risks and Mitigations

- A broad match could override custom scrolling. Keep exact comparisons, preserve the original fallback and retain the existing root, shortcut and repair assertions.
- A grant that survives a link switch can copy control text. Preserve the synchronous group revocation and the delayed copy-job checks that verify both an unchanged sink and the intended tmux buffer.
- The shared fixture adds a path component for other callers too. Keep it short, return an empty canonical directory and remove the entire temporary tree on cleanup. Leave the explicit shallow negative inputs unchanged.

## Conclusion

Address the three tmux failures by recognizing the Ubuntu stock wheel command and evaluating every input and copy guard on both versions. Give the four shared-trust tests a nested workspace while preserving the production trust boundary.
