# Issue 295 — Publish the protocol with each action and preserve tracked files

## Exact File List to be changed or deleted

Change the following existing files. Delete no repository files.

- `src/paths.ts`, `src/steps.ts`, `src/runLoop.ts`, `src/action.ts` — carry the protocol path into each order, render the common instructions, publish both files in order and simplify resume.
- `src/orderScaffold.ts`, `templates/product/AGENTS.protocol.md`, `templates/product/AGENTS.md` — correct the source of the rules and remove overlay instructions.
- `src/agentsProtocol.ts`, `src/install.ts`, `src/setupWorkspace.ts`, `src/productIgnore.ts` — retire clone instruction management, protect opt-in product text and leave clean clones on uninstall.
- `src/prepareAgentBranch.ts`, `src/wipeIssue.ts`, `src/cli.ts` — remove overlay work and its caller arguments and diagnostics. Print manual guidance in the CLI.
- `scripts/setup_claude.sh`, `scripts/setup_antigravity.sh` — remove instruction writers, excludes and obsolete setup messages.
- `src/gitExec.ts`, `src/agentHookSync.ts`, `src/claudeStatusLine.ts`, `src/doctor.ts` — share Git tracking checks and report intentional skips separately from drift.
- `src/shellGuard.ts`, `src/tmux.ts` — handle absent managed hooks, session identity and Claude editor information.
- `docs/setup-workspace.md`, `docs/coord-driver.md`, `docs/repo-map.md` — document the breaking change and correct the operational instructions for setup, branch changes and cleanup.
- `test/action.test.ts`, `test/evidence.test.ts`, `test/orderScaffold.test.ts`, `test/runLoop.test.ts` — update order fixtures and verify publication, guidance and resume.
- `test/install.test.ts`, `test/prepareAgentBranch.test.ts`, `test/wipeIssue.test.ts` — replace overlay expectations with file and index preservation checks.
- `test/agentHookSync.test.ts`, `test/doctor.test.ts`, `test/onboard.test.ts`, `test/cli.test.ts`, `test/tmux.test.ts` — exercise tracked skips, real drift, manual output, probe results and keys.

## Exact file list to be created

None in the repository. The coordinator generates one protocol.md beside each agent's action.md in the existing private issue runtime.

## Reuse and Scope

### Publish instructions with every action

Add `protocol: containedPath(root, "protocol.md")` to `AgentRuntimePaths` and `agentRuntimePaths`. Pass it from `buildOrder` as a required `InternalOrder.protocolPath` alongside `completePath`. The mailbox and runtime are separate trees. Keep the existing restricted front matter and public parser unchanged.

Replace the appended `BRANCH_PREPARED_NOTE` with a shared opening paragraph in `renderGitAction` and `renderResponseAction`, immediately before the task. Use the order's agent, actual expanded branch, submission mode and absolute protocol path, plus the same `agentLabel(id)` and trailing colon and space used by commit hooks. Tell the agent to read both files now and again after restart or compaction, stay on the prepared branch without creating, switching or pulling, respect hooks and report conflicting instructions or checkout problems before acting on them. Require direct reads of bound files, keep pins authoritative and prohibit `git status`, `git diff` in this clone and pinned `git show` for exported files. Preserve the missing-export fallback and prescribed containment probe. Keep the exact bound-files heading exclusive to the real section because the shim detects it.

Summarize the handshake inline. Git mode requires a successful push before writing the full commit SHA. Response mode requires only private JSON, no Git writes, and `response <actionId>`. After writing `complete`, reread the action and run a replacement immediately. Write `ready <actionId>` only when the action is unchanged or removed on acceptance. Preserve the exact paths and marker lines already rendered below, including the read-error exception. Point all heading scaffolds at `protocol.md`. Keep verification, review, ballot, amendment, restart-probe and readiness rules in the template.

Reuse `renderAgentsProtocolBlock` as the template reader, returning the protocol text without install delimiters. Resolve the running coordinator's template root from `coordCliEntry()` in src or dist, independent of agent checkout, current directory and vendor mode. In `writeAction`, validate the protocol path is the expected contained sibling, check symlinks, render both texts, and reuse its same-directory exclusive mode-0600 temporary file, fsync, close and rename sequence for each. Rename the protocol first. On failure clean only the temporary file and propagate the error before exposing a new action. Initial publication, `rewriteOrderedAction` and corrections already use this writer. Keep action IDs, digest computation over action bytes, delivery timing, mailbox grants and response directories unchanged.

After successful `coord manual` startup print a copyable first message per resolved agent using `agentLabel`, such as “You are Codex. Use codex/<name> for my chat task unless I give you an issue branch. Prefix commits with ‘Codex: ’. Follow hooks and create no coordinator evidence.”

### Leave instruction files to their owners

Retire `writeCloneAgentsProtocol`, `writeClaudeAgentsShim`, their removal code and all lift, capture, restore and index operations, including the pre-sync lift. Drop `/AGENTS.md` and `CLAUDE.md` from `DEFAULT_CLONE_IGNORES`. Remove script writes and excludes for `CLAUDE.md`, `GEMINI.md` and `AGENT_IDENTITY.md`, including dry-run claims and the prompt to edit master instructions. Retain unrelated setup. In the legacy Claude script, skip its separate `.claude/settings.json` and `.claude/hooks/git-guard.sh` writes together if either is tracked under the same index and HEAD rule.

Keep `snapshotCloneReadiness`, `blockingDirtyPaths`, branch selection, same-branch work preservation, all-clone preflight, publication checks, base-tip verification and existing discard policies. Remove the overlay exception to dirty detection, overlay-only result fields and install-root plumbing from issue, base, wipe and manual paths. Keep resume's GitHub profile lookup. Git checks out the destination commit normally. Coord adds no instruction edits or index flags. Remove obsolete recovery advice and doctor checks for the overlay.

For `--write-product`, factor the existing project/base/toolchain substitutions into one pure render of the opt-in introduction. Use the resolved config values. Create `AGENTS.md` exclusively only when no case-equivalent entry exists on disk, in the index or in HEAD. Never append or strip a block. Use the existing install stamp's `wroteAgentsMd` for actual creation, preserving prior ownership on unchanged reinstall only for the same product and identical render. Never infer ownership from matching text alone. On uninstall require that stamp, the exact regular filename, a fresh untracked check and byte equality with the generated content from the saved config and template. Preserve the file on edits, aliases, tracking, uncertain ownership or unavailable template. Keep dry runs inert.

Clearing the managed exclude currently exposes a leftover `.coord/bin/git` even in a fresh clone. Reuse the existing `writeGitWrapper` render and `GIT_WRAPPER_MARKER` to remove only the unchanged untracked regular shim on uninstall. Keep foreign, tracked, edited or unverifiable copies. Never recursively remove `.coord`.

### Skip tracked hook targets before parsing

Add one helper in `gitExec` using its hermetic `git` runner. For each set of targets, compare complete repository-relative names from both `git ls-files -z` and `git ls-tree -r -z --name-only HEAD`, splitting on NUL without trimming, folding case on every platform and retaining the actual matched spelling for warnings. This covers staged additions, staged deletions and missing worktree files. A confirmed unborn branch has only an index. Fail closed on Git inventory errors. Check afresh for each operation.

Use `agentLifecycleHookPath` for `.codex/hooks.json`, `.agents/hooks.json`, `.claude/settings.local.json` and `.cursor/hooks.json`. Before existence checks, `readDocument`, merge, refresh, inspection or removal, detect tracked targets and return unchanged with a distinct tracked inspection outcome, even for malformed or marker-bearing files. Keep `plannedDocument`, `withoutManagedNestedHandlers`, `AGENT_LIFECYCLE_HOOK_MARKER`, editor-mode ownership and untracked cleanup intact. Guard Claude's separate `plan`, inspection and removal using `claudeStatusLinePaths`. Skip the whole tee if local settings, wrapper, manifest, lock or any tracked lock descendant would be touched. A sidecar-only collision skips just telemetry. Never point settings at a skipped wrapper or remove its companions.

Share a warning naming the agent and tracked path, skipped native hooks and signals, and continued availability of Git hooks, `action.md` and `coord next`. Emit it via `EffectOptions.log` and `checkClone` for both `doctor` and `inspectStartupAgent`. Report sidecar-only skips accurately and avoid duplicate Claude findings. Mark only intentional skips as warnings on `DoctorFinding`, display them in `renderDoctorReport` even alone and compute the minimum code across errors only (zero if none). Pass them through startup's telemetry filter. Preserve missing, malformed, disabled and modified untracked diagnostics and all unrelated errors. Onboard already uses the doctor's exit code.

In `containmentPolicy`, require untracked hook JSON with the lifecycle marker in a managed guard command before binding the actual bytes. Return null for foreign, tracked, unreadable or absent policy. After normal issue and clone validation in `recordContainmentProbe`, return unverified hook and shim coverage for missing policy or session with a reason and `pending: false`. Avoid lazy lifecycle initialization when its file is absent. Write no observation in these cases. Preserve valid probe validation, evidence and ingestion.

In `resolveNudgeKeys`, keep configured keys first and explicit Claude normal mode free of a prelude. Use `readClaudeEditorMode` and the visible mode indicators with `vimInsertPrelude`. Without explicit Vim or a visible Vim indicator, missing, malformed or unspecified settings give a plain composer no prelude. Retain INSERT, NORMAL and VISUAL handling, submit keys and other vendors.

## Tests

Extend existing fixtures. Replace assertions for removed behavior in place.

1. In `test/install.test.ts`, use `makeProduct`, `installOnce`, `uninstallOnce` and fixture Git with a local origin and isolated home. Commit and push separate canonical and uppercase-extension layouts for AGENTS, CLAUDE, GEMINI and AGENT_IDENTITY, plus all four vendor JSON targets including mixed-case aliases. Run install, refresh, issue preparation at the same tip and uninstall keeping clones. At each boundary compare raw bytes, directory spelling, staged blob IDs, modes and index flags to the clean baseline and require empty porcelain status. Check that absent instructions stay absent, ignored directories contain no new alias, and an edited shim survives in a separate case. Extend opt-in cases for existing owner text including delimiters, tracked-but-missing aliases, newly tracked or edited generated files, and unchanged generated cleanup.
2. Update `seedClone` in `test/prepareAgentBranch.test.ts`, the wipe case in `test/wipeIssue.test.ts` and same-branch resume in `test/runLoop.test.ts`. Verify ordinary version changes follow Git, owner edits block a switch without being overwritten, same-branch WIP survives and base cleanup sets no skip flag.
3. In `test/action.test.ts` extend the round trip and both handshake cases. Compare protocol bytes to the shipped template, keep a hard link to old bytes to prove replacement, and block the protocol destination with a directory to prove the previous action survives. Check every inline rule and actual path before the task for both modes, with unchanged front matter. Supply the path in the `test/evidence.test.ts` order fixture. In `test/runLoop.test.ts` check rendered instructions once per action and restore a missing protocol on reissue. Update `test/orderScaffold.test.ts`, move the protocol contract checks from install to the published file and reuse the language and verification suites.
4. Initialize the existing `fixture` in `test/agentHookSync.test.ts` as a Git repository. Exercise index-only additions and HEAD-only staged removals, tracking after installation, invalid JSON and Claude sidecar collisions with `teeFixture`. Reuse the four-vendor owner-handler and tee restoration tests, forcing refresh via a changed CLI entry before cleanup.
5. Use `installed` and `report` in `test/doctor.test.ts` and `product` with `runCli` in `test/onboard.test.ts` to check warning text at install, doctor and startup, zero doctor/onboard exits, and nonzero exit for simultaneous genuine drift. In `test/cli.test.ts` extend manual output and actual-tool probe tests for missing session, foreign unmarked and tracked marked files, null policy, exit zero, unverified result and no new observation. In `test/tmux.test.ts` check the plain Claude key sequence and literal reminder text, plus configured and visible Vim cases.

Run focused checks during implementation.

```sh
bash -n scripts/setup_antigravity.sh
bash -n scripts/setup_claude.sh
pnpm test:fast test/action.test.ts test/evidence.test.ts test/orderScaffold.test.ts test/agentLanguage.test.ts test/verify-config.test.ts test/runLoop.test.ts test/prepareAgentBranch.test.ts test/doctor.test.ts test/shellGuard.test.ts test/tmux.test.ts
pnpm test:system test/install.test.ts test/wipeIssue.test.ts test/agentHookSync.test.ts test/onboard.test.ts test/cli.test.ts
```

Leave mandatory `pnpm check:fast` and declared push checks to the hooks and full `pnpm check` to coordinator verification. Before release, use the generated launchers in a disposable issue to have Claude, Codex and Antigravity each read both absolute runtime paths under their existing permissions. Confirm the action ID and a protocol-only rule from each CLI. Record any denial and the CLI version as an unresolved release check.

## Alternatives Rejected

A new overlay or legacy migration would keep checkout-dependent instruction handling. Moving hooks to user-global dispatchers or isolating Claude settings changes owner configuration outside the requested scope. An existence check or index-only lookup misses tracked deletions. Replacing the marker merge would discard owner handlers.

## Risks and Mitigations

- Upgrades are breaking. Document saving work, re-cloning and rerunning `coord onboard`, or manually clearing old skip-worktree flags and removing old shims after inspecting owner edits. No automatic repair, backups, ownership ledger or historical reconstruction.
- Reduced native signals can leave containment unverified. Keep the warning actionable and preserve existing Git enforcement, terminal delivery, polling and verification and containment mailbox ingestion. Do not grant broader runtime access.
- A failed second rename can leave an updated protocol with the prior action. Keep the protocol action-independent and put all specific paths, IDs and submission authority in the action. Never announce a failed publication.

## Conclusion

Each published action gives the agent its immediate rules and a readable companion protocol. Clone instructions and tracked hook files remain owner-controlled. Untracked integrations retain their existing merge and cleanup behavior, and genuine installation problems still fail verification.
