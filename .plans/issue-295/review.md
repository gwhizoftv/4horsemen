# Plan Review — Issue #295

Reviewed bound plans:
- **claude** (`a3b16b999ca49012d7125e67db721d2176770d11`)
- **codex** (`c29532973ffd21aea91de43a17ee3d798b058db7`)
- **antigravity** (`6ae8d094043e163111d3ffab2897b9c367f47374`, self-check note included)

## Findings

### Claude plan (`a3b16b999ca49012d7125e67db721d2176770d11`)

1. **Plan claim / section:** "Exact File List — Guards when hooks are skipped" (`src/shellGuard.ts`) and "Risks and Mitigations" ("A tracked file that contains coord's marker. Install still leaves it untouched, while `containmentPolicy` may bind it, because the issue defines managed by marker.").
   - **Rule that must hold:** `containmentPolicy` must only bind an untracked, coord-managed hook file verified to contain `AGENT_LIFECYCLE_HOOK_MARKER`, never a git-tracked foreign file that `coord` skipped.
   - **Concrete failure if followed as written:** If a repository tracks a hook JSON containing the string `coord-managed-agent-lifecycle-v1` (e.g., a copied config, fixture, or previously generated file committed by the owner), `syncAgentLifecycleHooks` skips it as tracked and unmanaged, yet `containmentPolicy` still hashes and binds it as active policy instead of returning `null`.
   - **Smallest correction:** In `containmentPolicy`, return `null` whenever `trackedHookFile(clone, vendor) !== null`, in addition to verifying `AGENT_LIFECYCLE_HOOK_MARKER`.

2. **Plan claim / section:** "Exact File List — Retire clone instruction files" (`src/install.ts`) and "Tests" item 1 (`test/install.test.ts`: "install, prepare the issue branch, uninstall. Bytes, `HEAD`, `git ls-files -s -v` and empty `git status --porcelain` stay identical.").
   - **Rule that must hold:** Clones must have an empty `git status --porcelain` after `install`, branch preparation, and `uninstall`, without deleting foreign or tracked files.
   - **Concrete failure if followed as written:** `install()` writes `.coord/bin/git` (`src/install.ts:520`), which is hidden only because `writeCloneExclude` adds `.coord/` to `.git/info/exclude`. Current `uninstall()` calls `clearCloneExclude` (`src/install.ts:766`) without removing `.coord/bin/git`, and Claude's plan adds no cleanup for it. After `uninstall`, `git status --porcelain` reports `?? .coord/`, failing Issue #295 Verification and Claude's own Test 1.
   - **Smallest correction:** During `uninstall`, remove `.coord/bin/git` when it is untracked and contains `GIT_WRAPPER_MARKER` (pruning `.coord/bin` and `.coord` only if empty, never recursively removing unrelated files).

3. **Plan claim / section:** "Exact File List — Retire clone instruction files" (`src/install.ts`: "`wroteAgentsMd` is true only when this run creates the file") and "Risks and Mitigations" ("Reinstall forgets ownership of a generated product `AGENTS.md`. This is existing behavior: a second run records `wroteAgentsMd: false`.").
   - **Rule that must hold:** `coord install` must remain idempotent (a repeat install with identical arguments records zero changes per `src/install.ts:478`), and uninstall should remove an untouched product `AGENTS.md` created by `--write-product` while preserving any tracked or edited copy.
   - **Concrete failure if followed as written:** A first `install --write-product` records `wroteAgentsMd: true`. An immediate second `install --write-product` sees the file on disk and flips `wroteAgentsMd` to `false`, causing the stamp comparison at `src/install.ts:478` to rewrite `config.json` on a no-op reinstall (and report a diff in `--dry-run`) while losing uninstall ownership of an untouched generated file.
   - **Smallest correction:** Preserve `wroteAgentsMd: true` on reinstall when `previous?.coordination?.wroteAgentsMd === true` and `AGENTS.md` is still untracked and byte-identical to `renderProductAgentsMd(...)`.

4. **Plan claim / section:** "Reuse and Scope" ("`renderAgentsProtocolBlock`, still used for a newly created product `AGENTS.md`") and "Exact File List — Retire clone instruction files" (`src/agentsProtocol.ts`: "`writeProductAgentsProtocol` writes it only when no `AGENTS.md` exists and no case alias is tracked").
   - **Rule that must hold:** A newly generated opt-in product `AGENTS.md` must not embed stale overlay markers or runtime `protocol.md`-specific wording, and `--write-product` must not create `AGENTS.md` beside an untracked case alias (`AGENTS.MD`) on case-sensitive filesystems.
   - **Concrete failure if followed as written:** (a) Appending `renderAgentsProtocolBlock` embeds `<!-- coordination protocol — coord install -->` markers and `"sits beside action.md"` text into the product's `AGENTS.md` even though overlay stripping (`clearAgentsProtocolFile`) is retired. (b) Checking `existsSync("AGENTS.md")` plus `trackedPathAlias` misses an untracked `AGENTS.MD` on Linux, creating a duplicate `AGENTS.md`.
   - **Smallest correction:** Render only `templates/product/AGENTS.md` for `--write-product`, and check root directory entries case-insensitively alongside `trackedPathAlias` before creating `AGENTS.md`.

5. **Plan claim / section:** "Exact File List — Retire clone instruction files" (`src/install.ts`: "Hook skip results feed `kept` on uninstall") and "Tracked hook files" (`src/agentHookSync.ts`: "removal returns `kept: true`").
   - **Rule that must hold:** Uninstall output must not misreport a tracked hook/status-line file that coordination intentionally never installed as "changed after installation".
   - **Concrete failure if followed as written:** `src/install.ts:747-749` prints `${clone}: the Claude status line was changed after installation and was left in place` whenever `removeClaudeStatusLine(...).kept` is `true`. Returning `kept: true` for a git-tracked `.claude/settings.local.json` produces that false diagnostic.
   - **Smallest correction:** Return a distinct tracked-skip indicator (e.g., `skippedTracked`) from `removeAgentLifecycleHooks` and `removeClaudeStatusLine` so `uninstall` logs an accurate tracked-file skip notice rather than "changed after installation".

6. **Plan claim / section:** "Exact File List — Guards when hooks are skipped" (`src/shellGuard.ts`: "`recordContainmentProbe` returns `{ hook: "unverified", shim: "unverified", pending: false, reason }` when the session or policy is absent").
   - **Rule that must hold:** Even when native hooks are skipped, `.coord/bin/git` remains installed and `recordContainmentProbe` must report the actual shim coverage (`active` / `bypassed` / `unverified`) derived from `COORD_ISSUE`, `--resolved-git`, and `--tool-result`.
   - **Concrete failure if followed as written:** Hardcoding `shim: "unverified"` whenever `!entry?.sessionId || !policy` discards real fallback-shim results when an agent reports `--tool-result shim-refused` (should be `shim: "active"`) or `--tool-result executed` (should be `shim: "bypassed"`).
   - **Smallest correction:** Compute `issueEnv`, `resolvesShim`, and `shim` before the missing-session/policy early return and return that computed `shim` alongside `hook: "unverified"`.

7. **Plan claim / section:** "Exact File List — Guards when hooks are skipped" (`src/tmux.ts`: "if the clone settings lack the marker and have no explicit `editorMode`, `resolveNudgeKeys` uses `vimInsertPrelude` only when the pane shows a Vim indicator") and "Tests" item 8 ("Three assertions that expect a blind `a` for absent or invalid settings change").
   - **Rule that must hold:** `resolveNudgeKeys` must not inject a blind Vim `a` into a plain Claude composer whenever `.claude/settings.local.json` lacks an explicit `editorMode` key and no Vim indicator is visible; and all affected existing assertions in `test/tmux.test.ts` must be updated.
   - **Concrete failure if followed as written:** (a) Gating on "lacks `AGENT_LIFECYCLE_HOOK_MARKER`" still injects a blind `a` into a plain `❯` composer if a managed `.claude/settings.local.json` has no `editorMode` key. (b) `test/tmux.test.ts:2519` also expects a space-separated Claude reminder caused by the blind `"a"` prelude on an unmanaged `root: "/clone"` pane without a Vim indicator (four assertions change: lines 391, 477, 486, and 2519, not three).
   - **Smallest correction:** Decide solely on `editorMode === "normal"` (`[]`), `editorMode === "vim"` (`vimInsertPrelude`), otherwise `hasVisibleVimMode(paneText) ? vimInsertPrelude : []`, and update line 2519 alongside lines 391, 477, and 486 in `test/tmux.test.ts`.

8. **Scope, reuse, and test assessment (Claude):**
   - Creates no new files, reuses existing helpers/fixtures cleanly, and catches a real `src/gitExec.ts` `maxBuffer` (1 MiB default) hazard on large repositories and `test/evidence.test.ts` when `InternalOrder.protocolPath` is required.
   - Minor extra scope: touches `scripts/setup_codex.sh`, `scripts/setup_cursor.sh`, `scripts/lib/launcher.sh`, `docs/coord-driver.md`, and `docs/repo-map.md` beyond the files explicitly named in Issue #295 (small comment/doc updates, low risk, though not required by the issue).

---

### Codex plan (`c29532973ffd21aea91de43a17ee3d798b058db7`)

1. **Plan claim / section:** "Reuse and Scope — Skip tracked hook targets before parsing" ("Add one helper in `gitExec` using its hermetic `git` runner. For each set of targets, compare complete repository-relative names from both `git ls-files -z` and `git ls-tree -r -z --name-only HEAD` ... Fail closed on Git inventory errors.").
   - **Rule that must hold:** Full-repository tracked-path inventory via `git ls-files -z` and `git ls-tree -r -z --name-only HEAD` must work on large repositories whose tracked path list exceeds 1 MiB.
   - **Concrete failure if followed as written:** `src/gitExec.ts:38` calls `spawnSync("git", args, { cwd, encoding: "utf8", env: hermeticGitEnv() })` without setting `maxBuffer`, which defaults to Node's 1 MiB. On repositories with >1 MiB of tracked paths, `spawnSync` fails with `ENOBUFS` and `git()` throws — breaking `coord install`, `coord onboard`, `coord doctor`, and `coord uninstall`.
   - **Smallest correction:** Raise `maxBuffer` (e.g., `64 * 1024 * 1024`) in `src/gitExec.ts` and add a focused test covering a >1 MiB path list.

2. **Plan claim / section:** "Reuse and Scope — Skip tracked hook targets before parsing" ("Fail closed on Git inventory errors") and "Tests" item 4 ("Initialize the existing `fixture` in `test/agentHookSync.test.ts` as a Git repository.").
   - **Rule that must hold:** Tracked-file checks called from `agentHookSync`, `claudeStatusLine`, and `shellGuard` must safely treat non-Git directories as having no tracked files without querying an enclosing parent Git repository or throwing `not a git repository`.
   - **Concrete failure if followed as written:** Failing closed on any non-zero `git ls-files -z` exit causes callers on non-Git directories to throw, or if a non-Git temp/fixture directory resides inside a parent Git repo, queries the parent repo's tracked index instead of the clone.
   - **Smallest correction:** Verify `worktreeRoot(repo)` resolves to `realpathSync(repo)` before running `ls-files` / `ls-tree`: return untracked when `repo` is not a Git worktree root, and fail closed only on unexpected Git errors inside a valid worktree root (handling unborn `HEAD` as index-only).

3. **Plan claim / section:** "Reuse and Scope — Skip tracked hook targets before parsing" ("Mark only intentional skips as warnings on `DoctorFinding`, display them in `renderDoctorReport` even alone and compute the minimum code across errors only (zero if none).").
   - **Rule that must hold:** `DoctorReport.findings` holds blocking errors (`findings.length === 0` means healthy / `"no findings"`, with `exitCode === 0`), while non-fatal skip warnings must not pollute `findings` or require every downstream caller of `report.findings` to filter by severity.
   - **Concrete failure if followed as written:** Putting intentional tracked-hook skips inside `DoctorReport.findings` leaves `report.findings` non-empty even when `exitCode === 0`, breaking callers and tests that treat empty `findings` as a clean install and causing `renderDoctorReport` to either emit error-coded `fix:` entries or diverge from `report.findings.length`.
   - **Smallest correction:** Add a separate `warnings` array on `DoctorReport` (rendered by `renderDoctorReport` and forwarded by `inspectStartupAgent`), keeping `findings` strictly for blocking errors.

4. **Plan claim / section:** "Reuse and Scope — Publish instructions with every action" ("`renderGitAction` and `renderResponseAction` ... plus the same `agentLabel(id)` and trailing colon and space used by commit hooks.").
   - **Rule that must hold:** Keep the module dependency graph acyclic; `src/setupWorkspace.ts` already imports `src/hookPolicy.ts`, which imports `parseAction` from `src/action.ts`.
   - **Concrete failure if followed as written:** Importing `agentLabel` from `src/setupWorkspace.ts` into `src/action.ts` creates the import cycle `src/action.ts -> src/setupWorkspace.ts -> src/hookPolicy.ts -> src/action.ts`, introducing circular ESM evaluation hazards (`const` TDZ on future module-scope access).
   - **Smallest correction:** Pass `commitPrefix` on `InternalOrder` from `buildOrder` in `src/runLoop.ts` (using `agentLabel`), with a capitalized fallback in `src/action.ts` if omitted.

5. **Plan claim / section:** "Reuse and Scope — Skip tracked hook targets before parsing" ("After normal issue and clone validation in `recordContainmentProbe`, return unverified hook and shim coverage for missing policy or session with a reason and `pending: false`.").
   - **Rule that must hold:** `recordContainmentProbe` must still compute `.coord/bin/git` shim status (`active` / `bypassed` / `unverified`) from `COORD_ISSUE`, `--resolved-git`, and `--tool-result` when native hooks are skipped.
   - **Concrete failure if followed as written:** Returning hardcoded `shim: "unverified"` whenever native policy or `sessionId` is absent masks both `shim: "active"` (`--tool-result shim-refused`) and `shim: "bypassed"` (`--tool-result executed` or wrong `resolvedGit`), hiding fallback containment status.
   - **Smallest correction:** Compute `issueEnv`, `resolvesShim`, and `shim` before the missing-policy/session early return and report the computed `shim` alongside `hook: "unverified"`.

6. **Plan claim / section:** "Exact File List to be changed or deleted" and "Tests" item 5 (omits `test/paths.test.ts` and `test/shellGuard.test.ts`).
   - **Rule that must hold:** New focused unit tests must join existing dedicated test files when they exist (`test/paths.test.ts` for `src/paths.ts`, `test/shellGuard.test.ts` for `src/shellGuard.ts`), and every file to be changed must be in the Exact File List.
   - **Concrete failure if followed as written:** Neither `test/paths.test.ts` nor `test/shellGuard.test.ts` is in the Exact File List, leaving `agentRuntimePaths().protocol` without direct unit coverage in `test/paths.test.ts` and pushing `containmentPolicy` / `recordContainmentProbe` unit tests into the slow system file `test/cli.test.ts` instead of fast `test/shellGuard.test.ts`.
   - **Smallest correction:** Add `test/paths.test.ts` and `test/shellGuard.test.ts` to the Exact File List and place the focused unit tests there.

7. **Plan claim / section:** "Reuse and Scope — Leave instruction files to their owners" ("In the legacy Claude script, skip its separate `.claude/settings.json` and `.claude/hooks/git-guard.sh` writes together if either is tracked under the same index and HEAD rule.").
   - **Rule that must hold:** Keep changes strictly within Issue #295, which scopes `scripts/setup_claude.sh` solely to stopping `CLAUDE.md` creation and scopes tracked-hook skip-and-warn to `.codex/hooks.json`, `.agents/hooks.json`, `.claude/settings.local.json`, and `.cursor/hooks.json` in the TypeScript installer/sync code.
   - **Concrete failure if followed as written:** Implementing a second, untested shell-based case-insensitive index+HEAD tracking check inside deprecated `scripts/setup_claude.sh` expands scope beyond the issue and adds duplicate logic outside TypeScript test coverage.
   - **Smallest correction:** Limit `scripts/setup_claude.sh` changes to removing `CLAUDE.md` creation, ignore rule, and stale messages.

8. **Scope, reuse, and test assessment (Codex):**
   - Creates no new files and makes an important, concrete catch that both Claude's and Antigravity's plans missed: `uninstall()` in `src/install.ts` clears `.coord/` from `.git/info/exclude` without removing `.coord/bin/git`, so removing an unchanged, untracked, `GIT_WRAPPER_MARKER`-bearing `.coord/bin/git` on uninstall is necessary for a clean `git status` after `uninstall`.
   - Also touches `docs/coord-driver.md` and `docs/repo-map.md` (minor doc updates beyond `docs/setup-workspace.md`).

---

### Self-check note on Antigravity plan (`6ae8d094043e163111d3ffab2897b9c367f47374`)

Reviewing the peer plans surfaces two concrete gaps in `6ae8d094043e163111d3ffab2897b9c367f47374` that should also be incorporated if selected:
1. `src/gitExec.ts` should raise `spawnSync`'s `maxBuffer` above Node's 1 MiB default so `git ls-files -z` and `git ls-tree -r -z --name-only HEAD` do not fail with `ENOBUFS` on large repositories (and fail closed on unexpected Git errors inside a valid worktree root while handling unborn `HEAD` as index-only).
2. `src/install.ts` (`uninstall`) must remove an untracked `.coord/bin/git` containing `GIT_WRAPPER_MARKER` (and prune empty `.coord/bin` and `.coord` dirs) so `clearCloneExclude` does not leave `?? .coord/` behind and break clean `git status` after `uninstall`.
3. `src/claudeStatusLine.ts` should also check `.claude/coord-statusline.lock` (and tracked paths beneath it) in `trackedClaudeStatusLinePath`, and `src/action.ts` should ensure the inline opening block never contains a standalone `## Bound input files` line or a line starting with `Not every bound input could be exported` (which `.coord/bin/git`'s `coord_action_lists_files` greps for).

## Conclusion

None of the three plans is ready to implement without a small revision, though all three share a clean, non-invasive architecture with zero new repository files and respect Issue #295's explicit non-goals:
- **Claude's plan** (`a3b16b999ca49012d7125e67db721d2176770d11`) has the cleanest `DoctorReport.warnings` separation and caught the `src/gitExec.ts` 1 MiB `maxBuffer` hazard, but has critical gaps in `containmentPolicy` (allows binding tracked files with the marker), missing `.coord/bin/git` cleanup on uninstall, broken reinstall idempotency for `--write-product` `AGENTS.md`, stale overlay markers in generated product `AGENTS.md`, false `kept` messaging on uninstall, hardcoded `shim: "unverified"` in `recordContainmentProbe`, and marker-gated Claude prelude logic.
- **Codex's plan** (`c29532973ffd21aea91de43a17ee3d798b058db7`) caught the crucial `.coord/bin/git` uninstall cleanup for clean `git status` and handles `containmentPolicy` and `--write-product` ownership well, but misses the 1 MiB `maxBuffer` limit in `src/gitExec.ts`, fails closed on non-Git directories, mixes warnings into `DoctorReport.findings`, introduces an `action.ts -> setupWorkspace.ts` import cycle, hardcodes `shim: "unverified"` in `recordContainmentProbe`, omits `test/paths.test.ts` and `test/shellGuard.test.ts`, and adds out-of-scope shell tracking logic to `scripts/setup_claude.sh`.
- **Antigravity's plan** (`6ae8d094043e163111d3ffab2897b9c367f47374`) already handles `DoctorReport.warnings`, tracked-and-marker `containmentPolicy`, computed `shim` in `recordContainmentProbe`, acyclic `commitPrefix`, reinstall-safe `--write-product`, and all dedicated unit/system test files, and only needs the `maxBuffer` fix in `src/gitExec.ts`, `.coord/bin/git` cleanup on uninstall in `src/install.ts`, and the `.claude/coord-statusline.lock` / shim-grep note.
