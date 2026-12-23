# Implementation Plan — Issue #295: Deliver coord protocol beside `action.md` and skip-and-warn on git-tracked hook files

## Exact File List to be changed or deleted

### Source files
- `src/gitExec.ts`
  - Add `findGitTrackedPath(repo: string, relativePath: string): string | null`: checks both the Git index (`git ls-files -z`) and `HEAD` (`git ls-tree -r -z --name-only HEAD`) case-insensitively and returns the exact tracked path spelling (or `null` if untracked or if `repo` is not a Git worktree root).
- `src/paths.ts`
  - Add `protocol: string` to `AgentRuntimePaths` and `protocol: containedPath(root, "protocol.md")` to `agentRuntimePaths` (`coord-runtime/issue-<n>/agents/<agent>/protocol.md`).
- `src/productIgnore.ts`
  - Remove `"/AGENTS.md"` and `"CLAUDE.md"` from `DEFAULT_CLONE_IGNORES`.
- `src/agentsProtocol.ts`
  - Retire clone-overlay, Claude-shim, and `skip-worktree` machinery (`writeCloneAgentsProtocol`, `writeClaudeAgentsShim`, `clearClaudeAgentsShim`, `liftCloneAgentsProtocol`, `ensureAgentsMdSkipWorktree`, `captureCloneAgentsProtocol`, `restoreCapturedAgentsProtocol`, `agentsMdDiffersOnlyByProtocol`, `cloneAgentsProtocolState`, `clearAgentsProtocolFile`, `writeProductAgentsProtocol`, `renderAgentsProtocolBlock`).
  - Export `renderAgentsProtocol(installRoot?: string): string` to render `templates/product/AGENTS.protocol.md` (normalized with a trailing newline, without HTML overlay markers) for issue-runtime `protocol.md`, defaulting `installRoot` to this package root via `fileURLToPath(import.meta.url)`.
  - Export `renderProductAgentsFile`, `hasProductAgentsFile` (checking both `findGitTrackedPath(productRoot, "AGENTS.md")` and case-insensitive root directory entries via `readdirSync`), `writeProductAgentsFile` (for `--write-product`: creates `AGENTS.md` only when neither tracked nor already existing, leaving any existing or git-tracked `AGENTS.md` / `AGENTS.MD` untouched), and `removeProductAgentsFile` (for `uninstall`: deletes `AGENTS.md` only when `wroteAgentsMd` is true, untracked case-insensitively, and still byte-identical to `renderProductAgentsFile`; otherwise preserves it and reports `kept`).
- `src/steps.ts`
  - Add optional `protocolPath?: string` and `commitPrefix?: string` to `InternalOrder`.
  - Update `BRANCH_PREPARED_NOTE` to remove stale `skip-worktree` / `AGENTS.md` overlay wording while preserving the existing branch-preparation warning.
- `src/orderScaffold.ts`
  - Update the three `(also in AGENTS.md; ...)` heading notes (`R2.plan`/`R3.plan-revise`, `R3.review`, `R5.compare`) to `(also in protocol.md; ...)`.
- `src/action.ts`
  - Extract a private `writeAtomicText(coordRoot, path, content)` helper (using `containedPath`, `assertNoSymlink` on both parent directory and target file, `openSync(..., "wx", 0o600)`, `writeFileSync`, `fsyncSync`, `closeSync`, `renameSync`).
  - Export `writeProtocol(coordRoot: string, path: string, content?: string): void` calling `writeAtomicText` with `renderAgentsProtocol()`.
  - Update `writeAction(coordRoot, path, order)` so whenever `order.protocolPath !== undefined`, `writeProtocol(coordRoot, order.protocolPath)` completes atomically before writing `action.md`.
  - Update `renderGitAction` and `renderResponseAction` to render an inline critical-rules header at the top of the body (immediately after the restricted YAML front matter, keeping front matter keys unchanged):
    - agent identity (`order.agent`) and commit prefix (`order.commitPrefix`, falling back to capitalized `order.agent + ": "`),
    - prepared branch (`order.branch`),
    - submission mode (`git` commit/push/SHA receipt vs `response` private JSON/`response <actionId>`/no git writes),
    - bound-files / no-`git status`/`git diff`/pinned-`git show` rule,
    - ready/complete handshake summary (phrased without placing a literal `ready <actionId>` ahead of the bottom re-read instruction so existing ordering invariants hold),
    - precedence / conflict-reporting rule (follow `action.md` and `protocol.md`, report conflicting repository instruction files instead of editing or deleting them),
    - explicit absolute path to `protocol.md` (when `order.protocolPath` is set) with a reminder to re-read both `action.md` and `protocol.md` after any session restart or context compaction.
    - Keep all prose free of `AGENT_FACING_BANNED_TERMS`.
- `src/runLoop.ts`
  - Import `agentLabel` from `./setupWorkspace.js` (acyclic).
  - In `buildOrder`, populate `protocolPath: runtime.protocol` and `commitPrefix: \`${agentLabel(agent)}: \``.
  - In `initializeEffects`, remove stale `AGENTS.md` overlay fallback logging/comments and remove `installRoot` forwarding to `prepareAgentIssueBranches`.
- `src/prepareAgentBranch.ts`
  - Remove all `agentsProtocol` imports and all `skip-worktree` lift/capture/restore/protocol-state checks across `blockingDirtyPaths`, `readinessProblems`, `prepareAgentIssueBranches`, `checkOutCloneBase`, `makeAgentClonesBaseReady`, `planManualClone`, and `makeManualClonesBaseReady`.
  - Remove unused `ProtocolRestoreOutcome`, `protocol`, `hadOverlay`, and `installRoot` plumbing from result/input types and stale `"AGENTS.md skip-worktree blocks it"` text from refusal reasons.
- `src/setupWorkspace.ts`
  - Remove `liftCloneAgentsProtocol` import and call from `syncAgentClone`.
- `src/agentHookSync.ts`
  - Export `agentLifecycleHookRelativePath(agent)` and `trackedAgentLifecycleHookPath(clone, agent)` using `findGitTrackedPath`.
  - Before `syncAgentLifecycleHooks`, `removeAgentLifecycleHooks`, or `inspectAgentLifecycleHooks` reads, parses, writes, or removes a vendor hook file (`.codex/hooks.json`, `.claude/settings.local.json`, `.cursor/hooks.json`, `.agents/hooks.json`), check `trackedAgentLifecycleHookPath(clone, agent)`.
  - If git-tracked (including case aliases in index or `HEAD`): leave the file completely untouched (no JSON parse/merge/reformat, no `skip-worktree`, no deletion on uninstall, nothing pushed to `options.changes`), emit a clear warning on sync naming the tracked file and noting that native hooks/signals for that agent are skipped while Git hooks, `action.md`, and `coord next` remain active, and return `skippedTracked` (or `{ kind: "skipped-tracked", path, trackedPath }` from `inspectAgentLifecycleHooks`).
  - Keep existing untracked marker-merge (`AGENT_LIFECYCLE_HOOK_MARKER`), refresh, inspection, and owner-preserving removal unchanged.
- `src/claudeStatusLine.ts`
  - Add `trackedClaudeStatusLinePath(clone)` checking `.claude/settings.local.json`, `.claude/coord-statusline.sh`, and `.claude/coord-statusline.json` case-insensitively via `findGitTrackedPath`.
  - In `syncClaudeStatusLine`, `removeClaudeStatusLine`, and `inspectClaudeStatusLine`: if any target or sidecar is git-tracked, leave all of them completely untouched (no edits, no sidecar creation, no deletions), log a warning on sync, and return `skippedTracked` / `{ kind: "skipped-tracked", path, trackedPath }`.
- `src/install.ts`
  - Remove all calls to retired clone `AGENTS.md` / `CLAUDE.md` / `skip-worktree` helpers (`writeCloneAgentsProtocol`, `writeClaudeAgentsShim`, `clearClaudeAgentsShim`, `liftCloneAgentsProtocol`, `clearAgentsProtocolFile`).
  - On `--write-product`, use `hasProductAgentsFile` and `writeProductAgentsFile`: never overwrite or append to an existing or git-tracked product `AGENTS.md` (or case alias); retain `wroteAgentsMd: true` across idempotent reinstalls only while the file remains untracked and byte-identical to `renderProductAgentsFile`.
  - On `uninstall`, call `removeProductAgentsFile` only when `stamp?.wroteAgentsMd === true` (recording `kept` if tracked or owner-edited) and never strip an existing or tracked product `AGENTS.md`.
- `src/doctor.ts`
  - Remove retired `agentsProtocol` `skip-worktree` checks from `checkClone` and remove `agentsProtocol` from `DOCTOR_CODES` while preserving all remaining exit code numbers (`resourceTelemetry: 22`, `gitShim: 23`, etc.).
  - Add `DoctorWarning` (`{ class: "lifecycleHooks" | "resourceTelemetry"; subject: string; message: string }`) and `warnings: DoctorWarning[]` to `DoctorReport`.
  - When `inspectAgentLifecycleHooks` returns `kind: "skipped-tracked"`, record a non-fatal warning (never a blocking finding) naming the tracked file and stating that native hooks/signals for that agent are skipped while Git hooks, `action.md`, and `coord next` remain active. When `inspectClaudeStatusLine` returns `kind: "skipped-tracked"`, skip emitting a `resourceTelemetry` finding (and emit a warning if not already covered by the tracked `settings.local.json` warning). Keep blocking findings for missing/modified hooks when paths are untracked.
  - Keep `exitCode` derived solely from `findings` so intentional skip warnings never cause `coord doctor` or `coord onboard` to exit non-zero.
  - Update `renderDoctorReport` to print `[WARN]` entries while keeping `"no findings"` when `findings.length === 0`.
  - Update `inspectStartupAgent` to include tracked-hook warning messages so `CoordinatorRunLoop.reportStartup()` logs them at issue startup.
- `src/shellGuard.ts`
  - In `containmentPolicy(clone, vendor)`: return `null` if `trackedAgentLifecycleHookPath(clone, vendor) !== null` or if the hook file contents do not contain `AGENT_LIFECYCLE_HOOK_MARKER`, ensuring foreign or tracked hook files are never bound.
  - In `recordContainmentProbe(input)`: compute `issueEnv`, `resolvesShim`, `shim`, and `at` before checking `!entry?.sessionId || !policy`; when either is absent (e.g., hooks skipped), return a clean unverified result (`{ hook: "unverified", shim, policyRevision, binding, sessionId, vendorVersion, at, pending: false, reason }`) without writing `.coord/containment-observation.json` and without throwing.
- `src/tmux.ts`
  - Add `hasVisibleVimMode(paneText)` and `claudeNudgePrelude(agentRoot, paneText)` used by `resolveNudgeKeys` for Claude when `configuredPrelude` is empty:
    - `editorMode === "normal"` -> `[]`,
    - `editorMode === "vim"` -> `vimInsertPrelude(paneText, "claude")`,
    - missing/unmanaged/invalid `.claude/settings.local.json` with no explicit `editorMode` -> call `vimInsertPrelude(paneText, "claude")` only when `hasVisibleVimMode(paneText)` is true (`-- NORMAL --`, `-- VISUAL --`, `-- VISUAL LINE --`, `-- INSERT --`, `Vim: Normal`, `Vim: Insert`), otherwise return `[]` so plain Claude composers never receive a blind `a`.
- `src/cli.ts`
  - In `command === "manual"`: after `Manual mode ready ...`, print a short copyable first-message guidance snippet for each configured agent showing `<agent>/<name>`, `"<Label>: "` commit prefix (via `agentLabel`), base-branch prohibition (`resolution.config.baseBranch`), and no fabricated coordinator artifacts.
  - In `detachCompletedIssue` and `reset-clones`: remove stale `AGENTS.md protocol overlay (skip-worktree)` wording and remove obsolete `installRoot` forwarding to `makeAgentClonesBaseReady` / `makeManualClonesBaseReady` / `prepareAgentIssueBranches`.
- `src/wipeIssue.ts`
  - Remove obsolete `installRoot` argument passed to `makeAgentClonesBaseReady`.

### Templates, scripts, and documentation
- `templates/product/AGENTS.protocol.md`
  - Remove stale `skip-worktree` / `AGENTS.md` overlay instructions; state that the protocol is delivered beside `action.md` in the issue runtime and that repository instruction files must not be modified/stripped (report conflicts while following `action.md` / `protocol.md`).
- `templates/product/AGENTS.md`
  - Remove stale `skip-worktree` bullet and note runtime delivery of `action.md` + `protocol.md`.
- `scripts/setup_antigravity.sh`
  - Stop writing `AGENT_IDENTITY.md` and `GEMINI.md`; remove them from `AGENT_IGNORES`, dry-run output, master `AGENTS.md` reminder, and summary lines.
- `scripts/setup_claude.sh`
  - Stop writing `CLAUDE.md`; remove `"CLAUDE.md"` from `AGENT_IGNORES`, dry-run output, and summary `AGENTS.md` reminder.
- `docs/setup-workspace.md`
  - Briefly document the breaking change for pre-existing workspaces (no in-place legacy clone migration: re-clone and re-run `coord onboard`, or manually clear `skip-worktree` and delete old `CLAUDE.md` / `GEMINI.md` / `AGENT_IDENTITY.md` shims).
  - Update stale `AGENTS.md` overlay / `skip-worktree` mentions to describe runtime `action.md` + `protocol.md` delivery, manual-mode first-message guidance, and skip-and-warn behavior for git-tracked hook JSONs.

### Test files
- `test/paths.test.ts`
- `test/action.test.ts`
- `test/orderScaffold.test.ts`
- `test/agentLanguage.test.ts`
- `test/verify-config.test.ts`
- `test/agentHookSync.test.ts`
- `test/install.test.ts`
- `test/doctor.test.ts`
- `test/onboard.test.ts`
- `test/prepareAgentBranch.test.ts`
- `test/wipeIssue.test.ts`
- `test/shellGuard.test.ts`
- `test/tmux.test.ts`
- `test/runLoop.test.ts`
- `test/cli.test.ts`

## Exact file list to be created

None. All production code, template, script, documentation, and test changes belong in existing files listed above.

## Reuse and Scope

### Existing functions, types, helpers, tests, and fixtures reused
- **Git & path containment**: `git`, `worktreeRoot` (`src/gitExec.ts`); `containedPath`, `assertNoSymlink`, `readyReceiptPath`, `agentRuntimePaths` (`src/paths.ts`); `agentLabel` (`src/setupWorkspace.ts`); `atomicWriteJson` (`src/state.ts`).
- **Hook synchronization & markers**: `AGENT_LIFECYCLE_HOOK_MARKER`, `agentLifecycleHookPath`, `syncAgentLifecycleHooks`, `removeAgentLifecycleHooks`, `inspectAgentLifecycleHooks` (`src/agentHookSync.ts`); `claudeStatusLinePaths`, `syncClaudeStatusLine`, `removeClaudeStatusLine`, `inspectClaudeStatusLine` (`src/claudeStatusLine.ts`).
- **Action rendering & language checks**: `renderAction`, `parseAction`, `writeAction` (`src/action.ts`); `buildOrder`, `CoordinatorRunLoop.reportStartup` (`src/runLoop.ts`); `BRANCH_PREPARED_NOTE`, `InternalOrder` (`src/steps.ts`); `findAgentLanguageViolations`, `AGENT_FACING_PROSE_FILES` (`src/agentLanguage.ts`).
- **Safety guards & diagnostics**: `doctor`, `renderDoctorReport`, `inspectStartupAgent`, `DOCTOR_CODES` (`src/doctor.ts`); `containmentPolicy`, `recordContainmentProbe`, `containmentCoverage` (`src/shellGuard.ts`, `src/agentLifecycle.ts`); `resolveNudgeKeys`, `vimInsertPrelude`, `readClaudeEditorMode`, `stripAnsi` (`src/tmux.ts`).
- **Existing test suites and fixtures**: `makeProduct`, `git`, `tryGit`, `repoRoot`, `ensureBuilt`, `silence`, `writeDeclaration` (`test/support/workspaceFixture.js`), plus all 15 existing test files listed in the file map above.

### Scope boundaries and explicit non-goals
- No new files, dependencies, or schemas are introduced.
- Preserves existing concurrency/locking (`cursors.json.lock`), atomic file writes, marker-based untracked JSON merging, and `.coord/containment-observation.json` / `.coord/verification/` ingestion unchanged.
- Strictly excludes every non-goal from issue #295:
  - No in-place migration of pre-existing clones (no legacy `skip-worktree` lifting, no historical SHA-256 protocol tables, no legacy JSON reconstruction, no `.git/coord-backups/`).
  - No `.git/coord-owned.json` SHA-256 ownership ledger for launchers, `.coord/bin/git`, or status-line sidecars.
  - No changes to `.coord/verification/` or `.coord/containment-observation.json` mailbox ingestion.
  - No user-global hook dispatchers (`$CODEX_HOME/hooks.json`, `~/.gemini/...`, `~/.cursor/hooks.json`) or Claude `--settings` isolation.
- Do not modify this repository's tracked root `AGENTS.md` or `githooks/` tree.

## Tests

### Real repository check commands (from `package.json`)
- Focused tests during development: `pnpm vitest run --config vitest.config.ts <test-file(s)>` and `pnpm vitest run --config vitest.system.config.ts <test-file(s)>`
- Pre-commit / fast suite (`verify.precommit`, owned by commit hook; not duplicated immediately before committing): `pnpm check:fast` (`pnpm lint && pnpm typecheck && pnpm test:fast && pnpm test:system`)
- Full acceptance suite (coordinator-owned): `pnpm check` (`pnpm build && pnpm check:fast && pnpm test:e2e`)
- Note: `src/install.ts` and `test/doctor.test.ts` / `test/onboard.test.ts` spawn built `dist/main.js` via `ensureBuilt()`, so run `pnpm build` when testing CLI/hook integration changes.

### Focused test cases (all added to or updated in existing test files)
1. **`test/paths.test.ts`**: Assert `agentRuntimePaths(paths, agent).protocol` equals `join(coordRoot, "issue-<n>", "agents", agent, "protocol.md")`.
2. **`test/action.test.ts`**:
   - Verify `writeAction` writes `protocol.md` atomically before `action.md` (with `protocol.md` matching `templates/product/AGENTS.protocol.md`, no leftover `.tmp` files, and symlink refusal on `protocol.md`).
   - Verify `renderAction` (both `git` and `response` modes) renders the top inline rules (agent identity, prepared branch, commit prefix, submission mode, bound-files / no-`git status` rule, ready/complete handshake, conflict reporting) plus the explicit absolute `protocol.md` path and restart/compaction re-read reminder while keeping front matter restricted to the existing fields.
3. **`test/orderScaffold.test.ts` & `test/agentLanguage.test.ts` & `test/verify-config.test.ts`**:
   - Update heading-note and `renderAgentsProtocol` references; verify all 14 rendered actions (now including top inline rules and `protocol.md` path), `renderAgentsProtocol(repoRoot)`, `templates/product/AGENTS.md`, and `templates/product/AGENTS.protocol.md` produce zero `findAgentLanguageViolations`.
4. **`test/agentHookSync.test.ts`**:
   - For all four hook paths (`.codex/hooks.json`, `.claude/settings.local.json`, `.cursor/hooks.json`, `.agents/hooks.json`), plus case variants (e.g. `.CODEX/HOOKS.JSON`, `.claude/SETTINGS.LOCAL.JSON`) and Claude status-line sidecars (`.claude/coord-statusline.sh`, `.claude/coord-statusline.json`), tracked in either the index or `HEAD`: confirm `syncAgentLifecycleHooks`, `removeAgentLifecycleHooks`, `inspectAgentLifecycleHooks`, `syncClaudeStatusLine`, `removeClaudeStatusLine`, and `inspectClaudeStatusLine` leave bytes and index untouched, emit skip warnings on sync, and report `skipped-tracked`.
   - Confirm existing untracked hook JSON tests continue to pass (marker-merge, idempotent refresh, owner-preserving removal).
5. **`test/install.test.ts`**:
   - Confirm `DEFAULT_CLONE_IGNORES` omits `/AGENTS.md` and `CLAUDE.md`.
   - Confirm tracked `AGENTS.md`, `AGENTS.MD`, `CLAUDE.md`, `CLAUDE.MD`, `GEMINI.md`, `GEMINI.MD`, and tracked hook JSONs (`.codex/hooks.json`, `.agents/hooks.json`, `.claude/settings.local.json`, `.cursor/hooks.json`) remain byte- and index-identical (clean `git status`, `H ` index entries, no `skip-worktree`) through `install`, `prepareAgentIssueBranches`, and `uninstall`.
   - Confirm `--write-product` leaves an existing or git-tracked product `AGENTS.md` / `AGENTS.MD` untouched, and `uninstall` preserves a tracked or owner-edited product `AGENTS.md` while still removing an untracked, unedited one it created.
   - Confirm `scripts/setup_claude.sh` and `scripts/setup_antigravity.sh` no longer write or ignore `CLAUDE.md`, `GEMINI.md`, or `AGENT_IDENTITY.md`.
6. **`test/doctor.test.ts` & `test/onboard.test.ts`**:
   - Replace retired `agentsProtocol` `skip-worktree` tests with tests verifying tracked hook JSONs (including case variants and Claude status-line sidecars) emit warnings in `doctor()`, `renderDoctorReport()`, `onboard()`, and `inspectStartupAgent()` naming the tracked file and noting Git hooks / `action.md` / `coord next` remain active, while returning `exitCode === 0` (and still returning non-zero when an untracked hook file is missing or modified).
7. **`test/prepareAgentBranch.test.ts` & `test/wipeIssue.test.ts`**:
   - Replace retired `skip-worktree` overlay tests with tests confirming tracked `AGENTS.md` / `AGENTS.MD` / `CLAUDE.md` / `GEMINI.md` stay byte- and index-identical (no `skip-worktree`, clean `git status`) through `prepareAgentIssueBranches`, `makeAgentClonesBaseReady`, `makeManualClonesBaseReady`, and `wipeIssue`, while real uncommitted edits to `AGENTS.md` are still refused and preserved.
8. **`test/shellGuard.test.ts` & `test/cli.test.ts`**:
   - Confirm `containmentPolicy` returns `null` for a foreign unmarked hook file and for a git-tracked hook file (even if it contains the marker string), and returns a binding only for an untracked coord-managed hook file.
   - Confirm `recordContainmentProbe` (and `coord containment-probe` via CLI) reports an unverified JSON result with exit code `0` without writing `.coord/containment-observation.json` when native hooks or session ID are absent.
   - Confirm `coord manual` prints the copyable first-message guidance snippet showing each configured agent's `<agent>/<name>` branch pattern and commit prefix.
9. **`test/tmux.test.ts`**:
   - Update the four legacy assertions that expected blind `"a"` on plain unmanaged Claude composers, and verify: skipped/unmanaged `.claude/settings.local.json` with no `editorMode` key and plain `❯` prompt returns `prelude: []`; visible `-- NORMAL --` / `-- VISUAL --` or explicit `editorMode: "vim"` still returns the Vim prelude; `-- INSERT --` and `editorMode: "normal"` return `[]`.
10. **`test/runLoop.test.ts`**:
    - Update the `initializeEffects` test to drop `writeCloneAgentsProtocol` / `skip-worktree` assertions and verify `AGENTS.md` stays untouched (`H `).
    - Verify `CoordinatorRunLoop` publishes `protocol.md` atomically beside `action.md` before `action.md` and logs tracked-hook skip warnings in `reportStartup()`.
11. **Manual pre-release live check** (out-of-band operator verification per issue #295): confirm configured CLIs (Claude, Codex, Antigravity) can read both `action.md` and `protocol.md` in `coord-runtime/` under their existing permissions.

## Alternatives Rejected

1. **In-place legacy clone migration (lifting old `skip-worktree` bits, historical SHA-256 protocol tables, `.git/coord-backups/`):** Rejected explicitly by issue #295 as oversized and error-prone; treating pre-existing clones as a documented breaking change keeps the implementation minimal and predictable.
2. **SHA-256 ownership ledger (`.git/coord-owned.json`) for launchers, `.coord/bin/git`, or status-line sidecars:** Rejected explicitly as unnecessary complexity; existing marker checks (`AGENT_LIFECYCLE_HOOK_MARKER`, `GIT_WRAPPER_MARKER`) and git-tracked skip checks are sufficient.
3. **User-global hook dispatchers (`$CODEX_HOME/hooks.json`, `~/.gemini/...`, `~/.cursor/hooks.json`) or Claude `--settings` isolation:** Rejected explicitly by issue #295; untracked clone-local hook JSONs keep today's marker-merge mechanism, and tracked ones skip-and-warn cleanly.
4. **Adding `protocolPath` or `commitPrefix` to `action.md` YAML front matter:** Rejected because `parseAction` deliberately restricts front matter to `actionId`, `agent`, `submissionMode`, and `requiredPath`/`responsePath`; placing inline critical rules and the absolute `protocol.md` path at the top of the markdown body preserves the front-matter contract and all existing parsers.
5. **Importing `agentLabel` from `src/setupWorkspace.ts` directly inside `src/action.ts`:** Rejected because `setupWorkspace.ts -> hookPolicy.ts -> action.ts` would create a module cycle; passing `commitPrefix` on `InternalOrder` from `src/runLoop.ts` (with a simple fallback in `src/action.ts`) keeps the dependency graph acyclic.
6. **Storing a separate digest field in `InstallStamp` for `--write-product` `AGENTS.md`:** Rejected to avoid unnecessary schema churn on strict `installStampSchema`; comparing the file against `renderProductAgentsFile(...)` and verifying it is untracked is deterministic and fails safe (preserves the file) if the file was tracked, edited, or the template moved.

## Risks and Mitigations

- **Case-sensitivity mismatch between macOS and Linux:** A repo tracking `AGENTS.MD` or `.claude/SETTINGS.LOCAL.JSON` collides on case-insensitive filesystems even if an exact-case `ls-files -- <path>` returns empty. *Mitigation:* `findGitTrackedPath` reads full `git ls-files -z` and `git ls-tree -r -z --name-only HEAD` listings and matches case-insensitively, and `hasProductAgentsFile` additionally scans `productRoot` entries case-insensitively.
- **Non-Git unit-test directories calling `agentHookSync` / `claudeStatusLine`:** Existing unit tests in `test/agentHookSync.test.ts` pass plain temp directories without `.git`. *Mitigation:* `findGitTrackedPath` verifies `existsSync(repo)` and that `worktreeRoot(repo)` matches `realpathSync(repo)` before querying Git, returning `null` for non-Git directories without reading any enclosing parent repo.
- **Agent reading a half-written or missing `protocol.md` when `action.md` arrives:** *Mitigation:* `writeAction` publishes `protocol.md` via atomic temp-file + `fsyncSync` + `renameSync` (with `containedPath` and `assertNoSymlink`) strictly before atomically renaming `action.md` into place.
- **Accidental leakage of internal vocabulary into new inline `action.md` / `protocol.md` prose:** *Mitigation:* `test/agentLanguage.test.ts` scans all 14 rendered actions plus `renderAgentsProtocol(repoRoot)`, `templates/product/AGENTS.md`, and `templates/product/AGENTS.protocol.md` against `AGENT_FACING_BANNED_TERMS`.
- **Silent Claude Vim-mode regressions vs plain-composer corruption:** *Mitigation:* `claudeNudgePrelude` preserves explicit `editorMode: "vim"`, explicit `nudgePrelude`, and visible pane indicators (`-- NORMAL --`, `-- VISUAL --`, `Vim: Normal`), and suppresses the blind `"a"` prelude only when `editorMode` is absent/unmanaged and no Vim mode indicator is visible.
- **Doctor warnings accidentally breaking `coord onboard` or masking real untracked drift:** *Mitigation:* `DoctorReport.warnings` is separated from `DoctorReport.findings`; `exitCode` depends strictly on `findings`, while missing/modified untracked hook files remain `findings` with `DOCTOR_CODES.lifecycleHooks` (20).

## Conclusion

This plan satisfies every requirement of issue #295 with minimal, targeted changes across existing modules and zero new files: clone instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `AGENT_IDENTITY.md`, and case variants) are never written, overlaid, hidden with `skip-worktree`, or deleted; automated instructions are delivered atomically via `protocol.md` beside `action.md` with inline critical rules at the top of `action.md` and a copyable snippet in manual mode; untracked hook JSONs preserve marker-merge behavior while git-tracked hook files (case-insensitively in index or `HEAD`) skip untouched with non-fatal warnings at install, doctor, onboard, and startup; and minimal safety guards in `shellGuard.ts` and `tmux.ts` keep containment probes and plain Claude composers safe when native hooks are skipped.
