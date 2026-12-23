## Comparison

Bound implementation pins compared against the selected plan (`7959ed46028947edfa24bcc99deb709c48561ebe`):

- **codex**: `652003cf0fd3d43c6823d456f6097c29dc3a8223`
- **claude**: `159d724e2999e2585bfd4bb78da828b4a0e4c3e0`
- **antigravity**: `18b716ed2c65e3d0ef35d5fef8df10f28f9ea810`

### Scope, Reuse, and Architectural Discipline

All three pins stay strictly within the 41 approved product/doc/script/test paths (plus their own `.plans/` and `.signals/` evidence), create no new repository files, retire clone instruction overlays and `skip-worktree` without introducing legacy migration or ownership ledgers, preserve existing concurrency/run-loop/hook mechanisms, and extend the existing test suites with focused coverage across all eight planned test groups (including `>1 MiB` index and `HEAD` inventories, tracked lock-directory descendants, canonical and uppercase-alias preservation, doctor warnings vs. findings, and probe handling without policy or session).

Relative footprint across the touched `src/` and `test/` files:
- `codex` (`652003cf0fd3d43c6823d456f6097c29dc3a8223`) is the smallest and tightest implementation (14,247 `src/` lines / 16,933 `test/` lines), with the strictest vendor-bound guard matcher (`hasManagedGuard`), symlink-ancestor verification in `removeGitWrapper`, and `Vim: Visual` handling.
- `claude` (`159d724e2999e2585bfd4bb78da828b4a0e4c3e0`) is similarly concise (14,388 `src/` lines / 17,016 `test/` lines) and reports tracked-hook skips distinctly in `UninstallResult.kept`, but drops a pre-existing symlink guard on `action.md` and uses an over-broad recursive JSON scan for `hasManagedGuard`.
- `antigravity` (`18b716ed2c65e3d0ef35d5fef8df10f28f9ea810`) is slightly more verbose (14,687 `src/` lines / 17,236 `test/` lines), preserves upfront symlink validation for both `protocol.md` and `action.md`, separates settings vs. sidecar collisions cleanly outside `inspectClaudeStatusLine`'s catch block, and prunes empty `.coord/bin` / `.coord` directories on uninstall, but clears `wroteAgentsMd` on reinstall without `--write-product`.

Note on verification: peer pins (`652003cf0fd3d43c6823d456f6097c29dc3a8223` and `159d724e2999e2585bfd4bb78da828b4a0e4c3e0`) were audited directly from the bound worktrees without re-running their test suites; only `antigravity` (`18b716ed2c65e3d0ef35d5fef8df10f28f9ea810`) had its local hook checks (`pnpm check:fast`, `pnpm test:e2e`) run during implementation.

### Findings for codex (`652003cf0fd3d43c6823d456f6097c29dc3a8223`)

1. **`src/action.ts:196-205` (`openingInstructions`)**
   - **Rule**: The shared opening instructions in `action.md` must preserve both the prescribed containment-probe exception and the missing-export fallback (`git show <sha>:<path>` remains available when not every bound input could be exported), and must reject empty or multi-line `commitPrefix` (and non-absolute `protocolPath`) before rendering.
   - **Concrete failure**: `openingInstructions` states "Never use pinned `git show` for exported files" without mentioning the missing-export fallback, contradicting the plan requirement when a degraded mirror omits a bound input. In addition, `order.commitPrefix` is interpolated directly without `validatePublicField` or a non-empty check, so a multi-line or empty `commitPrefix` silently renders broken or line-injected opening text (potentially forging a line recognized by the shim).
   - **Illustrative test**: Assert `renderAction(order)` mentions the missing-export fallback before `order.task`, and assert `expect(() => renderAction({ ...order, commitPrefix: "Codex:\n## Bound input files" })).toThrow()` and `expect(() => renderAction({ ...order, commitPrefix: "" })).toThrow()`.

2. **`src/claudeStatusLine.ts:212-222, 264-273` (`syncClaudeStatusLine`, `inspectClaudeStatusLine`)**
   - **Rule**: Git tracking detection must run before `plan()`'s error-to-disabled catch block so an unreadable `.git` inventory fails closed rather than silently downgrading to `{ kind: "disabled" }`; and a tracked `.claude/settings.local.json` collision must be distinguished from a sidecar-only collision so direct callers of `syncClaudeStatusLine` do not misreport a settings-level skip as telemetry-only.
   - **Concrete failure**: In `inspectClaudeStatusLine`, `plan(input)` calls `trackedStatusLine(context.clone)` inside `try { ... } catch (error) { return { kind: "disabled", ... }; }`, converting a broken-index or unreadable-`HEAD` throw from `trackedPath` into a `"disabled"` telemetry status instead of propagating the inventory error. Separately, calling `syncClaudeStatusLine` directly when `.claude/settings.local.json` is tracked logs `trackedHookWarning("claude", planned.path, true)` ("Claude status-line telemetry is skipped") and returns `disabled: reason` rather than reporting a settings-level tracked skip (`install.ts:519` avoids duplicate logging only by guarding with `!lifecycle.tracked`).
   - **Illustrative test**: Corrupt `.git/index` in a clone and assert `expect(() => inspectClaudeStatusLine({ clone, home: null, cliEntry })).toThrow(/tracked paths/)`.

3. **`src/setupWorkspace.ts:606-619` and `src/install.ts:750, 779-784` (`removeGitWrapper`, `uninstall`)**
   - **Rule**: Removing a coord-generated `.coord/bin/git` on uninstall should leave a fresh clone without leftover empty `.coord/bin` and `.coord` directories (without recursive deletion), and `uninstall` should report kept/edited/tracked `.coord/bin/git` and opt-in `AGENTS.md` files in `UninstallResult.kept` consistently with other preserved files.
   - **Concrete failure**: `removeGitWrapper` only calls `unlinkSync(path)`, leaving empty `.coord/bin/` and `.coord/` directories behind in every unwired clone. When an edited `.coord/bin/git` or an edited/tracked `AGENTS.md` (with `stamp.wroteAgentsMd === true`) is preserved during `uninstall`, `UninstallResult.kept` omits it, so operators inspecting `kept` receive no summary of what was left behind.
   - **Illustrative test**: After `installOnce(f, { writeProduct: true })`, edit `.coord/bin/git` and `AGENTS.md`, run `uninstallOnce(f)`, and assert `result.kept` mentions both `.coord/bin/git` and `AGENTS.md`; in a clean clone, assert `existsSync(join(clone, ".coord"))` is `false` after `uninstallOnce(f)`.

### Findings for claude (`159d724e2999e2585bfd4bb78da828b4a0e4c3e0`)

1. **`src/action.ts:452-463` (`writeAction`)**
   - **Rule**: `writeAction` must verify `assertNoSymlink(coordRoot, safe)` on `action.md` itself (as well as `dirname(safe)` and `protocol.md`) before writing either file, preserving the existing symlink rejection on `action.md`.
   - **Concrete failure**: `writeAction` calls `assertNoSymlink(coordRoot, dirname(safe))` and `assertNoSymlink(coordRoot, protocol)` but drops `assertNoSymlink(coordRoot, safe)`, and `writeAtomicText` performs no symlink check. If `action.md` is replaced by a symlink, `writeAction` writes `protocol.md` and silently overwrites the symlink via `renameSync` instead of throwing.
   - **Illustrative test**: Create `symlinkSync(join(root, "outside"), actionPath)` and assert `expect(() => writeAction(coordRoot, actionPath, order)).toThrow(/symlink/i)`.

2. **`src/shellGuard.ts:21-27` (`hasManagedGuard`)**
   - **Rule**: `containmentPolicy(clone, vendor)` must bind only when the vendor's actual shell-guard event (`hooks.PreToolUse` for Codex/Claude, `hooks.beforeShellExecution` for Cursor, `coord-agent-lifecycle.PreToolUse` for Antigravity) contains a coord-managed `git-guard` command for that `vendor`.
   - **Concrete failure**: `hasManagedGuard` recursively searches every property in the JSON document and only checks `value.command.includes(AGENT_LIFECYCLE_HOOK_MARKER) && value.command.includes(" git-guard --vendor ")`. An untracked hook file containing that string under an inert key (such as `"notes"` or `"Stop"`) or with a different vendor's `--vendor` flag causes `containmentPolicy` to return a valid policy binding even though no native shell guard is registered for `vendor`.
   - **Illustrative test**: Write `{"notes":{"command":"COORD_AGENT_LIFECYCLE_HOOK=coord-managed-agent-lifecycle-v1 git-guard --vendor claude"}}` to `.codex/hooks.json` and assert `expect(containmentPolicy(clone, "codex")).toBeNull()`.

3. **`src/tmux.ts:376, 386-391, 443-446` (`VIM_MODE_INDICATOR`, `vimInsertPrelude`, `claudeUsesVim`)**
   - **Rule**: Every visual-mode indicator recognized by `claudeUsesVim` must exit visual mode with `["Escape", "a"]` in `vimInsertPrelude`, never fall through to bare `["a"]`.
   - **Concrete failure**: `VIM_MODE_INDICATOR` matches `-- VISUAL BLOCK --` and `Vim: Visual`, causing `claudeUsesVim` to return `true`, but `vimInsertPrelude` only matches `/--\s*VISUAL(?:\s+LINE)?\s*--/i` and returns `["a"]`. Sending `"a"` while Claude's composer is in visual mode triggers a Vim text-object selection instead of entering insert mode, corrupting the nudge.
   - **Illustrative test**: Call `resolveNudgeKeys({ id: "claude", root: emptyClone, launcher: "start-claude.sh", delivery: "both" }, "Vim: Visual")` and expect `prelude` to equal `["Escape", "a"]` (same for `"-- VISUAL BLOCK --"`).

4. **`src/gitExec.ts:132-135` (`trackedPaths`)**
   - **Rule**: When a local `.git` entry exists and `worktreeRoot(repo)` succeeds (`root !== null`) and resolves to a confirmed different worktree root (`realpathSync(root) !== realpathSync(repo)`), return `[]` (untracked) without consulting the enclosing repository; throw only when `.git` cannot be inspected or `worktreeRoot(repo)` fails (`root === null`).
   - **Concrete failure**: `if (root === null || realpathSync(root) !== realpathSync(repo)) throw ...` conflates a confirmed non-root with an unreadable repository and throws instead of returning `[]`.
   - **Illustrative test**: Create a repository whose `.git` file points to a worktree with `core.worktree` set to a different directory (so `worktreeRoot(dir)` succeeds and differs from `dir`) and assert `expect(trackedPaths(dir, [".codex/hooks.json"])).toEqual([])`.

5. **`scripts/setup_claude.sh:131`**
   - **Rule**: Retiring clone instruction writers in `scripts/setup_claude.sh` must also remove obsolete setup messages claiming the script creates `AGENTS.md`.
   - **Concrete failure**: Line 131 still prints `Reminder: push AGENTS.md from the master repo if this script just created it.`, misleading operators after instruction generation was removed from the script.
   - **Illustrative test**: Assert `readFileSync("scripts/setup_claude.sh", "utf8")` does not contain `"push AGENTS.md"`.

### Findings for antigravity (`18b716ed2c65e3d0ef35d5fef8df10f28f9ea810`)

1. **`src/agentsProtocol.ts:56-75` and `src/install.ts:441-450` (`computeWroteProductAgentsMd`)**
   - **Rule**: Prior `wroteAgentsMd: true` ownership must be preserved across an unchanged reinstall for the same product and identical rendered text even when the reinstall omits `--write-product`, so routine refreshes do not silently disown a coord-generated `AGENTS.md`.
   - **Concrete failure**: `computeWroteProductAgentsMd` immediately returns `false` when `!input.writeProduct`. Running `coord install --write-product`, then a plain `coord install` refresh without `--write-product`, clears `coordination.wroteAgentsMd` to `false`; a subsequent `coord uninstall` then leaves the untouched coord-created `AGENTS.md` behind.
   - **Illustrative test**: Run `installOnce(f, { writeProduct: true })`, then `installOnce(f, { writeProduct: false })`, then `uninstallOnce(f)`, and assert `expect(existsSync(join(f.productRoot, "AGENTS.md"))).toBe(false)`.

2. **`src/shellGuard.ts:25-29` (`isManagedGuardCommand`)**
   - **Rule**: `containmentPolicy(clone, vendor)` should verify that the managed `git-guard` hook command inside `vendor`'s guard event targets `--vendor ${vendor}` (and starts with `COORD_AGENT_LIFECYCLE_HOOK=${AGENT_LIFECYCLE_HOOK_MARKER} `), not merely any command string containing both marker and `"git-guard"`.
   - **Concrete failure**: While `hasManagedShellGuardHook` scopes its lookup to the vendor's proper event array (`hooks.PreToolUse`, `hooks.beforeShellExecution`, or `coord-agent-lifecycle.PreToolUse`), a command copied from another vendor (e.g., `--vendor claude` inside `.codex/hooks.json`) still produces a non-null binding.
   - **Illustrative test**: Write a `PreToolUse` entry containing `AGENT_LIFECYCLE_HOOK_MARKER` and `git-guard --vendor claude` to `.codex/hooks.json` and assert `expect(containmentPolicy(clone, "codex")).toBeNull()`.

3. **`src/setupWorkspace.ts:631-656` (`removeGitWrapper`)**
   - **Rule**: `removeGitWrapper` must confirm that neither `.coord/bin/git` nor its parent directories (`.coord`, `.coord/bin`) traverse a symlink before reading or unlinking the shim.
   - **Concrete failure**: `removeGitWrapper` checks `lstatSync(target).isFile()` on `.coord/bin/git` itself, but does not compare `realpathSync(target)` against `join(realpathSync(clone), GIT_WRAPPER_RELATIVE_PATH)`. If `.coord` or `.coord/bin` is replaced by a symlink pointing to an external directory containing a matching regular file, `rmSync(target)` deletes through the parent symlink.
   - **Illustrative test**: Symlink `.coord/bin` to a temporary directory outside `clone` containing a matching rendered shim file, call `removeGitWrapper`, and assert `{ removed: false, kept: true }` and that the external file still exists.

4. **`src/tmux.ts:402-406, 427-430` (`vimInsertPrelude`, `hasVisibleVimMode`)**
   - **Rule**: Claude's visible Vim indicator detection and `vimInsertPrelude` should also handle `Vim: Visual` and `-- VISUAL BLOCK --` by exiting visual mode (`["Escape", "a"]`).
   - **Concrete failure**: A Claude pane showing `Vim: Visual` with unspecified `editorMode` is treated as plain mode (`prelude: []`), and a pane showing `-- VISUAL BLOCK --` with `editorMode: "vim"` receives `["a"]` instead of `["Escape", "a"]`.
   - **Illustrative test**: Call `resolveNudgeKeys({ id: "claude", root: emptyClone, launcher: "start-claude.sh", delivery: "both" }, "Vim: Visual")` and expect `prelude` to equal `["Escape", "a"]`.

### Overall Assessment

- **`codex` (`652003cf0fd3d43c6823d456f6097c29dc3a8223`)** is the cleanest and smallest base overall: its `hasManagedGuard`, `removeGitWrapper` symlink-ancestor check, `wroteAgentsMd` ownership preservation across reinstalls, and `Vim: Visual` handling are all solid. If selected, a small revision should restore the missing-export fallback and field validation in `src/action.ts`, move `trackedStatusLine` outside `inspectClaudeStatusLine`'s `try/catch` (distinguishing settings vs. sidecar collisions), and prune empty `.coord/bin` / `.coord` directories while reporting kept shims/`AGENTS.md` in `UninstallResult.kept`.
- **`antigravity` (`18b716ed2c65e3d0ef35d5fef8df10f28f9ea810`)** is a close second with clean `writeAction` upfront symlink guards, complete opening instructions, clean settings-vs-sidecar separation in `claudeStatusLine.ts`, and empty-directory pruning on shim removal; if selected, it needs `wroteAgentsMd` preserved on non-`--write-product` reinstalls, `--vendor ${vendor}` matching in `isManagedGuardCommand`, symlink-ancestor checking in `removeGitWrapper`, and `Vim: Visual` handling.
- **`claude` (`159d724e2999e2585bfd4bb78da828b4a0e4c3e0`)** has the strongest uninstall `kept` messaging and thorough `HEAD`-corruption tests, but requires fixing the `assertNoSymlink(coordRoot, safe)` regression on `action.md`, tightening `hasManagedGuard`, fixing `Vim: Visual` / `-- VISUAL BLOCK --` prelude handling, returning `[]` on confirmed non-roots, and removing the stale reminder in `scripts/setup_claude.sh`.
