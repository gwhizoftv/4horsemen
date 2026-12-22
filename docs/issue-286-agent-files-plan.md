# Protect product-owned agent files during coordination

**Decision for [issue 286](https://github.com/gwhizoftv/4horsemen/issues/286).** Deliver automated instructions in the existing action and a companion protocol in the issue runtime. Leave project instructions where the owner wrote them. Keep native hooks in safe, untracked settings. When the product tracks a settings file, skip that integration, tell the owner what is missing and keep the action usable.

This is a design for a later implementation. The only deliverable here is `docs/issue-286-agent-files-plan.md`. The audit uses the [frozen source tree](https://github.com/gwhizoftv/4horsemen/tree/2007c574a66db7ca519fc129fb57d1278e6ba120) at `2007c574a66db7ca519fc129fb57d1278e6ba120`. All source locations below refer to that tree.

## Decisions for the owner before coding

1. **Tracked hook files.** Accept [reduced mode](#c-explain-reduced-operation-to-the-owner) as the default when a project tracks a hook file? The agent can still read the assignment, but some automatic checks and callbacks disappear.
2. **Older installs.** Which earlier protocol versions must the [migration](#d-upgrade-existing-installations-in-place) recognize? Collect those exact renders before coding. Unknown versions require owner review.
3. **Claude isolation.** Should Phase 2 offer [separate Claude settings](#e-optional-integrations-and-standalone-setup) to recover skipped features? Keep the option off unless the owner requests it and the live checks pass.

For rollout, start with the [ownership rules](#b-decide-file-ownership-before-choosing-hooks) and [upgrade sequence](#d-upgrade-existing-installations-in-place). The [source map](#5-proposed-file-map-for-the-follow-up) and [test map](#6-verification-strategy-and-test-file-map) list the proposed changes.

## 1. Baseline failure inventory

A clean clone can become dirty before the agent starts. For example, install writes a Claude import over the project's instructions. An exclude cannot hide a tracked edit. The next branch preparation sees outstanding work, sync skips the fast-forward, and uninstall can delete the very file the owner expected it to restore.

| Target | Existing operation and failure |
| --- | --- |
| `CLAUDE.md` or `CLAUDE.MD` | `src/agentsProtocol.ts:182-210` writes a five-line shim unless the bytes already match, then removes any file at that path on uninstall. Neither operation checks ownership. `scripts/setup_claude.sh:37-63` has a second, different writer. |
| `AGENTS.md` or `AGENTS.MD` | `src/agentsProtocol.ts:38-57` and `src/agentsProtocol.ts:124-140` test one spelling, append or refresh a protocol block and hide tracked edits with `skip-worktree`. A case-folding filesystem can resolve the write to another spelling even when the Git lookup misses it. The bit can conceal owner edits and obstruct ordinary checkouts. Lifting it with a checkout from HEAD can discard staged and hidden changes. Appending also consumes the harness's instruction budget. |
| Product checkout with `--write-product` | `src/agentsProtocol.ts:142-179` can update existing text. `src/install.ts:457-458` derives flags from the current run. `src/install.ts:802-818` can delete an edited or committed starter, or strip a committed block via the separate `wroteProductIgnore` branch. |
| `GEMINI.md`, `GEMINI.MD` and `AGENT_IDENTITY.md` | `scripts/setup_antigravity.sh:77-80` writes two identity files. The same case alias risk applies. `proposeProjectPolicy` already rejects uppercase `.MD` at `src/setupWorkspace.ts:166-170`. Changing documentation classification would leave the writers intact. |
| `.codex/hooks.json`, `.agents/hooks.json`, `.claude/settings.local.json`, `.cursor/hooks.json` | `src/agentHookSync.ts:17-31` maps the paths. `src/agentHookSync.ts:206-225` writes at line 222. `src/agentHookSync.ts:229-290` filters handlers, prunes containers and can delete a file. Even a merge that keeps all owner keys rewrites formatting and can put local CLI paths in a commit. |
| Claude status line | `src/claudeStatusLine.ts:34-44` and `src/claudeStatusLine.ts:203-245` independently write settings, write and chmod `.claude/coord-statusline.sh`, write `.claude/coord-statusline.json` and remove files and a lock directory. The generated wrapper also removes the lock at `src/claudeStatusLine.ts:145-160`. An untracked settings file says nothing about the ownership of those siblings. |
| Launchers and Git shim | `src/setupWorkspace.ts:501-511` replaces a differing `start-<agent>.sh` and `src/install.ts:769-774` deletes it on uninstall. `src/setupWorkspace.ts:593-609` refreshes a marked `.coord/bin/git`. `githooks/post-merge:34-74` can regenerate both. A marker alone cannot protect later owner edits or a newly tracked file. |
| Other files under `.coord/` | `src/shellGuard.ts:20` and `src/shellGuard.ts:338-364` publish and read `containment-observation.json` without retiring the file. `src/verificationLog.ts:42-73` and `src/verificationLog.ts:88-124` write and drain `verification/<uuid>.json`, even unlinking invalid or foreign entries. |
| Other standalone setup paths | `scripts/setup_claude.sh:68-106` writes a guard and settings. `scripts/setup_codex.sh:51-112` updates global identity and writes project config, Git rules and instructions. `scripts/setup_cursor.sh:43-74` removes one rule and writes two. `scripts/setup_common.sh:209-245` adds vendor exclusions outside the installer's managed block. |

The order matters. `src/install.ts:504-553` ensures the clone before writing launchers, excludes, instructions, hooks and the Claude tee. `src/setupWorkspace.ts:420-451` lifts the overlay **before** checking for work, then may fast-forward. `src/prepareAgentBranch.ts:135-142` exempts only a specific `AGENTS.md` difference. The checkout, base cleanup and manual checks at `src/prepareAgentBranch.ts:244-282`, `src/prepareAgentBranch.ts:422-445` and `src/prepareAgentBranch.ts:680-682` depend on that special case. `src/install.ts:746-774` clears excludes before some cleanup and leaves the Git shim behind. The broad defaults in `src/productIgnore.ts:35-54` also hide new product files, including nested `CLAUDE.md` and `.codex/rules/project.rules`.

## 2. Harness evidence and live checks

Phase 1 requires only the existing action delivery mechanism. The versions and help below describe this planning environment. The selected plan's discovery notes are leads for optional integrations. Help output cannot establish merge order or prove that a callback ran.

| Harness | Evidence at planning time | Required before enabling an optional channel |
| --- | --- | --- |
| Claude Code 2.1.356 | Local help lists `--settings <file-or-json>`, `--append-system-prompt` and `--plugin-dir`. The `--bare` text mentions the prompt-file form. The planning audit reports native AGENTS support since 2.1.277 and `SessionStart`. | Verify project guidance, additive prompt behavior, local and supplied hooks together, status-line precedence and effective editor mode. The launcher check at `src/claudeStatusLine.ts:107-109` currently treats any `--settings` as ambiguous. |
| Codex CLI 0.179.0 | Local help confirms `-p` layers `$CODEX_HOME/<name>.config.toml`. The audit identifies `$CODEX_HOME/hooks.json`, project hooks and `SessionStart`. | Exercise both hook sources, alternate homes, and any `additionalContext` or profile `developer_instructions`. Avoid replacing the base prompt with `model_instructions_file`. |
| Antigravity CLI 1.6.2 | The planning audit of built-in customizations identifies `~/.gemini/config/`, `SessionStart` with `injectSteps` and `systemMessage`, and `PreToolUse` allow/deny decisions. A hook can start in the directory containing its configuration. | Confirm global and project discovery together and inspect stdin `cwd` and `workspacePaths`. Never infer the workspace from the hook process directory. Explicitly read project guidance if automatic loading is incomplete, including when a rule reaches the reported 24 KB limit. |
| Cursor CLI | The local `agent` resolves to Grok's agent host. The audit identifies native AGENTS support and `~/.cursor/hooks.json` as candidates. | Use a real Cursor binary to verify identity, merge order, callbacks and any prompt option. No Cursor result can be inferred from this host's `agent`. |
| Muse, OpenCode, Gemini | The planning inventory included Muse 1.4.25 and OpenCode 2.2.2. The baseline has no lifecycle hook mapping for these three. | Keep their existing delivery choices and use the same action and protocol. No new integration is required. |

## 3. Recommended design

**Ownership rule.** During normal install, onboard, sync, branch preparation and uninstall, coordinator writers leave tracked agent files and their case aliases untouched. Preserve working bytes, mode, index entries and flags. Never set `skip-worktree`. Git may still materialize the destination commit during a legitimate clean branch change. The only repair of pre-existing tracked overlays is the narrowly proven migration below.

### A. Deliver instructions with the assignment

1. Render the critical rules into **every** Git and response action through `buildOrder` and the action scaffolds. Replace the static overlay claim in `src/steps.ts:62-66` and the concatenation at `src/runLoop.ts:968`. Use the actual agent ID, `agentLabel`, resolved branch and commit prefix. Say the branch is already prepared, forbid switching, shared or peer commits and hook bypasses, and require reading applicable project guidance, including root instructions if the harness did not load them. Stop and report conflicting branch, safety or submission instructions before acting.
2. Keep the bound-file rule, pin authority and pinned-read exception for missing exports. Keep the ban on clone status and diff reads and redundant pinned reads, with the single prescribed containment probe at join and again after restart or policy change. Keep submission mode, artifact schema, checks and completion path authoritative in the action. A response writes only its private JSON and markers. Git work still requires a successful push. After completion, re-read the action, take any replacement immediately, otherwise write the ready receipt for the completed ID on an unchanged action or confirmed absence. Other read errors cannot authorize readiness.
3. Add `protocol` to `agentRuntimePaths` beside `action` (`src/paths.ts:345-361`). Render the full revised `templates/product/AGENTS.protocol.md` to `protocol.md` there. In `writeAction` reuse the contained path, symlink checks, exclusive private temporary file, flush and rename pattern at `src/action.ts:402-413`. Publish the protocol before publishing the action. A failed protocol write must leave the next action unpublished. Give both action forms an explicit absolute read path and a reread reminder after restart or compaction. Keep the critical rules inside the normal action digest. The companion file is separately readable, with no additional write grant, clone overlay or post-merge regeneration.
4. Retire the clone protocol and shim writers and ordinary lift, capture, restore, bit-setting and readiness checks. Remove stale overlay guidance from templates, scaffolds, recovery messages and launcher text. Keep normal dirty checks, same-branch work, manual detach safety and existing delivery ordering. Never ask agents to repair the index.
5. In manual mode leave the session idle. Print a copyable first message in the owner CLI as well as the launcher, since a full-screen agent can clear a banner. Substitute the actual branch pattern and prefix. For example, “Work on a `codex/<name>` branch with the `Codex: ` commit prefix. Follow project checks and my task. Do not create coordinator plans, reviews, signals, actions or completion markers.” Leave the owner's explicit issue-branch exception and Git enforcement intact.

For example, an automated Codex action could open with the following text after its front matter.

> You are Codex. Your prepared branch is `issue-286/codex`. Stay on it and use the `Codex: ` commit prefix for authorized commits. Read `/workspace/coord-runtime/issue-286/agents/codex/protocol.md` and the project's applicable instructions before acting. Report conflicts. This action's response format and submission mode govern the handoff.

**Opt-in product starter (`--write-product`).** Leave existing project instructions alone even on an opt-in run.

- Create a starter exclusively at an absent, safe, untracked path without aliases. Retain creation evidence and the generated bytes' digest in private product Git metadata across reinstalls.
- On uninstall, `wroteAgentsMd` permits removal only with that proof and an unchanged, still-untracked starter. For a pre-286 install with `wroteAgentsMd: true` but no private product Git metadata proving creation, keep the untracked starter and report it in `kept`, even if it matches the old template.
- With `wroteProductIgnore`, ownership of an ignore block confers no rights over instructions. Never strip a committed protocol block. Preserve and report edited, committed or ambiguous copies in `kept`.

### B. Decide file ownership before choosing hooks

Classify each target independently at planning time and again immediately before create, replace, chmod or removal. Include shell-script and post-merge paths.

1. **Check Git.** Use `git ls-files -z` and `git ls-tree -r -z --name-only HEAD` with NUL parsing and case-insensitive comparison of normalized path components. Retain the actual spelling. A staged deletion still has a HEAD entry and a staged addition still has an index entry.
2. **Prove equality where required.** Read the index stages, blob IDs and modes and compare the stage-zero entry to HEAD. A name match alone cannot detect staged edits.
3. **Check the filesystem.** Look for aliases, unsafe ancestors, symlinks and non-regular targets with `containedPath`, `assertNoSymlink` and file metadata. Fail closed on inspection errors, multiple matches, file/directory conflicts or ambiguous ownership.

A dry run reports decisions and never adopts or modifies files.

| Target state | Install and refresh | Uninstall |
| --- | --- | --- |
| Tracked or case-aliased tracked hook or settings path | Skip that integration and warn. No JSON rewrite, chmod, hiding or untracking. | Leave it intact, subject only to proven legacy repair. |
| Safe untracked shared JSON | Preserve the existing vendor-specific, marker-based merge. Create an absent file exclusively and record that fact. Refuse malformed input or ambiguous entries. | Remove only proven managed entries. Restore the prior Claude status line only while the tee is still ours. Preserve owner keys, empty containers, handlers and preferences. Delete an emptied file only with creation proof. |
| Exclusive generated output | Create exclusively if absent. Store the managed marker and resulting digest per path in private `.git/coord-owned.json`, resolving the actual Git directory with `gitDir`. Verify both before any later refresh or chmod. | Verify ownership again. Remove only unchanged managed outputs. Keep and report any mismatch. |
| Unsafe or unknown target | Preserve it and explain which integration or operation could not run. Block any destructive transition until resolved. | Keep the file and name it in the report. |

**Shared JSON**

- Use `readDocument`, `plannedDocument`, `AGENT_LIFECYCLE_HOOK_MARKER` and existing vendor shapes. Refresh an old CLI command without dropping adjacent owner handlers in the same matcher or Antigravity group.
- A permission edit must not disable later refresh or removal. Never require a whole-file digest match to maintain individual entries.
- Record which containers coord created. Preserve owner-created `{}`, `{"hooks":{}}`, empty lists and a Cursor version field.
- Validate and write changes atomically, preserving unrelated content and making repeat installs no-ops.

**Claude status line**

- Check local settings, wrapper and manifest separately. Preflight the whole tee before changing any part of it. A protected sibling disables the tee even when settings are untracked.
- Save the owner's previous status line in the manifest when replacing it. Remove only a coordinator-owned normal editor preference that is still unchanged.
- Put the transient lock inside private Git metadata so wrapper cleanup cannot recursively delete a product directory.

Keep Antigravity's existing user status-line multiplexer separate from project hook handling.

### C. Explain reduced operation to the owner

Default to **reduced mode** for the affected integration if the product tracks its path. Keep normal local hooks for other agents. Give the path, reason, lost features and recovery at install, `coord doctor` and startup. Substitute the current issue number for `<n>` in the warning and commands below.

> The project tracks `.codex/hooks.json`. Codex native command checks and turn callbacks are unavailable. Git hooks remain installed. Read the current task with `coord next --issue <n>`.

- **Startup visibility.** `inspectStartupAgent` filters out `agentsProtocol` and `resourceTelemetry` findings at `src/doctor.ts:443`. Emit the reduced-mode warning separately so it reaches the owner at startup.
- **Successful onboarding.** Any finding changes the doctor exit code (`src/doctor.ts:567-568`) and onboard records its locator only on success (`src/install.ts:984-986`). Keep intentional skips out of the blocking findings. A skip alone must permit success. Continue to report actionable drift, missing expected untracked hooks and invalid configuration as failures.

| Protected file | What coord loses for that agent |
| --- | --- |
| Codex `.codex/hooks.json` | Native Bash guard, session start and end, prompt acknowledgment, Stop and pre/post-tool activity. |
| Claude `.claude/settings.local.json` | The same signals plus StopFailure classification, failed-tool activity, status-line quota telemetry and managed editor mode. |
| Antigravity `.agents/hooks.json` | Native run-command guard, PreInvocation, PostInvocation and Stop. No prompt acknowledgment is assumed. |
| Cursor `.cursor/hooks.json` | beforeShellExecution, sessionStart/sessionEnd, beforeSubmitPrompt, stop, postToolUse and failure activity, afterAgentResponse and associated usage data. |

Without those signals, session restart detection, automatic acceptance and turn-end or failure evidence can be incomplete. Existing Git hooks, the PATH shim where safely installed and resolved, terminal handoff, ready receipts, pane/transcript watchdogs and pull delivery remain available. A sent prompt alone proves no acceptance. Keep all existing hold and send-budget rules.

**Read a task**

From the registered clone use `coord next --issue <n>`. This only reads the assignment. If a Claude composer cannot be operated safely, configure `delivery: "pull"` and use this route.

**Recover an uncertain delivery**

Without a matching `UserPromptSubmit` or `beforeSubmitPrompt`, an existing `delivery-uncertain` hold may need owner intervention.

1. Inspect the agent pane for the prompt and work already in progress.
2. Run `coord status --issue <n>` and resolve the cause.
3. Use `coord resume --issue <n> --hold HOLD_ID` with the reported ID, or `--agent` for one unambiguous hold. Add `--run` only for a stopped coordinator. Do not resend blindly, reset the budget or clear unrelated holds.

**Report actual coverage**

- `containmentPolicy` currently hashes any file at the vendor path (`src/shellGuard.ts:21-28`). Bind only an active, validated coord policy and its actual shim.
- Without a managed integration or session ID, report unverified native coverage at startup, doctor, probe and status. Replace the throw at `src/shellGuard.ts:327` with a nonblocking result.
- Never invent a session ID or record a successful probe without evidence. Keep observed shim resolution separate.

**Protect Claude input**

At `src/tmux.ts:384-389`, `src/tmux.ts:406-414` and `src/tmux.ts:462-465`, absent local mode can produce a literal Vim `a` in a plain composer.

- Resolve explicit owner keys and effective settings read-only. Respect normal mode and use Vim handling only with positive evidence, honoring an existing INSERT indicator.
- With no mode or indicator omit the blind prelude. Recommend pull when the mode remains unsafe to infer.

### D. Upgrade existing installations in place

**Preflight**

1. Inspect affected clones read-only before the dirty snapshot, fast-forward, checkout, destructive cleanup or removal of excludes. Capture the old clone identity and CLI path before reconfiguration.
2. Apply only proven repairs, then repeat ordinary readiness checks. A clear marker pair alone cannot establish ownership.
3. On refusal, preserve the affected file, index and flags, name the discrepancy and stop before conflicting work. Tell the owner to save both index and working copies privately, reconcile the named edits or restore a known original, then rerun install.

**Tracked AGENTS overlay**

1. Require the actual path, a safe regular file, matching HEAD and stage-zero index blob and mode, and matching working mode.
2. If working bytes equal HEAD, including a committed protocol block, clear only the known managed hidden bit.
3. Otherwise verify the block against frozen SHA-256 digests of known pre-286 protocol bytes in `src/agentsProtocol.ts`. Reconstruct the entire old render from HEAD and the known block, including the separator used by `applyDelimitedBlock`.
4. Require byte equality and exact recovery of HEAD after removing the inserted bytes. Only then lift the bit and restore the original bytes.

**Owner follow-up for this repository.** The tracked `AGENTS.md` here still describes the `skip-worktree` protocol. Migration preserves that committed text. After upgrading, the owner should trim the obsolete instructions in a separate change from a checkout where the bit is clear. Otherwise agents here will keep loading the old rules.

**Other instruction copies**

- Delete untracked `AGENTS.md` only for an exact known block-only render. Preserve unknown versions, incomplete or repeated markers, staged, hidden, committed and mixed human copies.
- Compare an old Claude shim with the exact five-line render from `writeClaudeAgentsShim`. Delete only a proven untracked shim.
- For a tracked alias such as `CLAUDE.MD` overwritten by the shim, restore the actual HEAD spelling and bytes only if the index and modes match HEAD and HEAD differs from the shim. Leave a committed shim intact.

**Tracked hook JSON previously merged by coord**

1. Check index and mode as above. Recreate the legacy `plannedDocument` from HEAD, recorded clone and CLI path, old serialization from `atomicWriteJson`, and the legacy Claude tee where proven by its manifest and prior settings.
2. Restore HEAD's exact bytes only if the raw working file equals that known render. Parsed equality, stripping handlers, or an apparent marker cannot justify losing whitespace, an edited command or an empty owner container. Refuse ambiguous repairs.

**First upgrade of pre-286 generated files without ownership records**

Use one-time adoption before normal refresh. Never apply this exception to a fresh workspace, a damaged record or a mismatched recorded file.

- Identify an established pre-286 installation from its saved workspace and matching clone identity. Inventory all candidates before writing the first record.
- Only untracked, uniquely spelled regular files with safe ancestors qualify. Backups must succeed before replacement.
- Stage private records under the actual Git directory and publish atomically. Preserve proof across retries.

Apply the following rules to each eligible output.

1. Older `start-<agent>.sh` launchers have no reliable marker. Render the current template with a new managed marker. If the bytes differ, save the original to an exclusive private file under `.git/coord-backups/` and report its location. Install the new launcher and record its digest. Leave the backup available to the owner.
2. Adopt both Claude sidecars only with a valid version-1 coordinator manifest, including the lifecycle marker and boolean `hadStatusLine`, and a wrapper carrying `AGENT_LIFECYCLE_HOOK_MARKER`. Record both digests. Preserve and report incomplete or unrecognized pairs.
3. Accept the existing `# coord-managed-git-wrapper` marker on the legacy shim and record its digest. For all adopted paths, verify marker and digest on every subsequent refresh, post-merge operation and uninstall. Update proof after a successful authorized refresh. Missing or inconsistent later evidence must never reopen adoption.

**Branch changes and cleanup**

1. Compare incoming paths with ignored local artifacts before checkout, base reset or `git merge --ff-only`. Use the actual target tree including an existing issue branch. Recheck after fetch and before movement. A post-merge hook runs too late to prevent Git overwriting an ignored file.
2. Refuse collisions involving local work or unproven ownership before discarding anything. For a wholly owned generated file, retire it safely or stop with instructions before switching.
3. Reclassify against the destination before regenerating anything. A tracked-to-tracked change follows Git normally. A now-tracked hook selects reduced mode. Preserve the existing same-branch work and cleanup policies outside these protections.

**Files under `.coord/`**

- Guard every writer and remover at use, including post-merge, the probe mailbox, verification messages and optional isolated settings. Create exclusively, check ancestors, the index and HEAD, and require ownership before replacement or unlink.
- Only consume a valid owned verification envelope with matching identity and file name. Leave invalid, oversized, symlinked, tracked or foreign UUID entries in place and warn. Keep the bounded drain and ensure skipped entries cannot permanently hide valid messages.
- Retire or record an owned probe after ingestion. Advisory evidence must never authorize a workflow transition.
- Before removing the managed exclude, remove verified generated files including launcher, shim, outstanding owned probe, owned verification artifacts and optional settings. Preserve and report foreign files, remove only empty managed directories and retain private backups.

**Visibility**

- Remove `/AGENTS.md` and unanchored `CLAUDE.md` from the managed defaults. Replace blanket vendor directory rules with anchored generated files and scratch paths.
- Cover `/.claude/settings.local.json`, the exact Claude wrapper and manifest, `/.codex/hooks.json`, `/.agents/hooks.json`, `/.cursor/hooks.json` and vendor scratch directories such as `/.codex/tmp/`, `/.claude/tmp/`, `/.cursor/tmp/` and `/.agents/tmp/`.
- Retain generated launchers, `.coord/`, `.pnpm-store/`, `tags` and `directory_tree.md` exclusions. This keeps caches out of commits while making new project rules visible.
- Use the existing delimited block helpers. Preserve owner lines, even if they intentionally require `git add -f`. Report older unmarked broad exclusions for owner review.

### E. Optional integrations and standalone setup

Phase 1 works for every harness without prompt injection or a global dispatcher. Offer an isolated channel only for a tracked conflict, only when the owner selects it and the live checks pass. Declining, failing or lacking verification always leaves Claude, Codex, Antigravity and Cursor in their respective reduced modes.

- **Claude.** Test managed `.coord/claude-settings.json` with `--settings "$PWD/.coord/claude-settings.json"`. Recognize only the verified owned override in `resolveEffective`. Keep foreign overrides disabled for telemetry. Verify both sets of hooks, downstream status-line preservation and editor precedence before reading the isolated mode ahead of local settings.
- **Codex, Antigravity and Cursor.** Possible user-global dispatchers at `$CODEX_HOME/hooks.json`, `~/.gemini/config/plugins/coord-lifecycle/hooks.json` or `~/.gemini/config/hooks.json`, and `~/.cursor/hooks.json` remain unverified options. They affect unrelated sessions and require safe concurrent registration and cleanup. Resolve the actual stdin `cwd` and `workspacePaths` to one canonical registered workspace before dispatch. Reject absent, ambiguous or conflicting identity, including a stale `COORD_CLONE`, before any callback, injection or state update. Never depend on single-issue inference.
- **Manual mode.** Later experiments may use Claude's append flag, Codex SessionStart context or a profile, and Antigravity SessionStart steps. Verify that each augments existing instructions and leaves the session idle. Keep the owner message usable without them.
- **Standalone setup.** Until aligned, direct owners to the installer. Remove clone identity writes, shared-branch startup instructions and stale advice to edit product guidance. Share the same tracked-path and ownership preflight before any remaining settings, executable, rule, deletion or exclusion changes. Preserve trust setup and owner policies. Do not move project rules into global configuration by default.

## 4. Alternatives considered

| Alternative | Why decline it |
| --- | --- |
| Extend hidden overlays to hook JSON | Conflicts with legitimate commits and checkouts. Even formatting or an empty hooks object can make cleanup ambiguous. Branch preparation lacks the inputs to reconstruct the Claude tee safely. |
| Require whole-file hashes for every shared settings edit | An unrelated permission change would strand managed handlers on an old CLI path. Reserve file-level proof for exclusive outputs and deletion. |
| Put hooks in every user's global settings | Adds per-session filtering, shared registry races and alternate-home failures for users whose clone-local hooks already work. |
| Force a fresh workspace for every upgrade | Discards a practical in-place path for exact legacy renders and creates unnecessary clone and runtime churn. |
| Isolate vendor homes per clone | Splits trust, transcripts, authentication refresh, shared servers and quota state. |
| Add more project override files | Owners may track those too. An override can displace project guidance and cannot solve tracked JSON collisions. |
| Require vendor-specific prompt injection immediately | Creates several unverified delivery paths and leaves some supported harnesses uncovered. |
| Change product code with this issue | The owner requested the design and proposed file list first. |

## 5. Proposed file map for the follow-up

These are future changes. No new tracked module, dependency, command, test suite or product file is required for the implementation. The runtime protocol, receipts and backups are generated locally. Reuse `sha256` from `src/hash.ts` and `atomicWriteJson` from `src/state.ts` unchanged.

### Phase 1 — core changes

| Work | Existing files to change |
| --- | --- |
| Render authoritative instructions and publish the runtime companion | `src/steps.ts`, `src/orderScaffold.ts`, `src/runLoop.ts`, `src/action.ts`, `src/paths.ts` |
| Retire overlay writers, preserve legacy recognition, revise both templates and agent-language coverage | `src/agentsProtocol.ts`, `templates/product/AGENTS.protocol.md`, `templates/product/AGENTS.md`, `src/agentLanguage.ts` |
| Centralize NUL-delimited Git checks, private ownership helpers, scoped excludes, migration and target-tree preflight | `src/gitExec.ts`, `src/productIgnore.ts`, `src/setupWorkspace.ts`, `src/install.ts`, `src/prepareAgentBranch.ts` |
| Guard shared settings and independent Claude artifacts, report integration state, protect both advisory mailboxes and handle missing mode or session | `src/agentHookSync.ts`, `src/claudeStatusLine.ts`, `src/doctor.ts`, `src/shellGuard.ts`, `src/verificationLog.ts`, `src/tmux.ts` |
| Update manual instructions, recovery, launcher markers and safe regeneration | `src/cli.ts`, `scripts/lib/launcher.sh`, `githooks/post-merge` |

### Phase 2 — compatibility and optional channels

- Align `scripts/setup_common.sh`, `scripts/setup_claude.sh`, `scripts/setup_codex.sh`, `scripts/setup_cursor.sh` and `scripts/setup_antigravity.sh`. In particular guard `.claude/settings.json`, `.claude/hooks/git-guard.sh`, `.codex/config.toml`, `.codex/rules/git.rules`, `.codex/codex-instructions.md` and `.cursor/rules/*.mdc`, including the old rule deletion. This safety work is independent of any optional vendor feature.
- Update `docs/setup-workspace.md` for migration, `docs/coord-driver.md` for delivery and holds, `docs/repo-map.md` for runtime locations and `docs/analytics.md` for missing signals. Ship applicable owner guidance with each change.
- If the Claude checks pass, reuse the Phase 1 install, launcher, status-line, hook, doctor, guard and tmux files for its isolated option. Global dispatchers and manual injection remain experiments requiring a separate implementation decision.

## 6. Verification strategy and test file map

For this design, audit source locations against the frozen tree, check the issue's named paths and both upgrade and uninstall behavior, and verify the product commit adds only this document. Use the installed hooks and coordinator's configured checks. Documentation classification depends on the declared allowlist. An unfamiliar path can receive the full product checks.

For the code follow-up, extend the following existing fixtures and suites. Start each regression against the baseline and isolate homes, repositories and CLI stubs in temporary fixtures.

| Existing files to change | Required observations |
| --- | --- |
| `test/support/workspaceFixture.ts`, `test/install.test.ts`, `test/onboard.test.ts` | Reuse `makeProduct` and `git`. Use separate clean fixtures for each spelling of CLAUDE, AGENTS and GEMINI, the four hook paths including `{"hooks":{}}`, and tracked launchers. Check dry run, install, reinstall and uninstall for identical bytes, modes and index, clear hidden bits and clean status. Onboard must still save its locator and show reduced mode. In a separate dirty matrix compare with **initial** staged entries, formatting, modes, bytes and porcelain output. |
| `test/install.test.ts` | Cover both product cleanup flags, an unchanged starter, an edited and committed starter and a committed protocol block. Verify that uninstall reports an untracked pre-286 starter without private creation evidence in `kept` and leaves its bytes intact. Verify an exact legacy overlay, HEAD-identical hidden copy, untracked shim and overwritten tracked `CLAUDE.MD`. Restore a genuine legacy merged hook, refuse formatting or command edits, staged, hidden or incomplete changes and mode mismatches. A second migration changes nothing. |
| `test/install.test.ts` | Upgrade a pre-286 clone without records. Check reported backup contents, adoption of both valid sidecars and marked shim, recorded launcher digest, no-op second install, protection of edits after adoption and clean removal of unchanged outputs. After an authorized post-merge refresh of the shim, verify reinstall recognizes its new digest. Refuse tracked, aliased, foreign or symlinked collisions and incoming fast-forward conflicts. Uninstall after a real probe leaves no generated debris. Verify preserved owner excludes, ignored generated files and scratch plus visible new sibling rules and root instructions together. |
| `test/agentHookSync.test.ts` | Move the CLI path after adding an owner handler and permission. Refresh and remove only coord entries. Preserve editor preferences, previous status line and empty owner containers. Exercise unsafe parents and tracked or edited wrapper, manifest and launcher independently of untracked settings. |
| `test/prepareAgentBranch.test.ts`, `test/wipeIssue.test.ts` | Compare clean switches, base reset, wipe and manual detach against the destination tree when tracked guidance or hooks differ. Keep same-branch work. Refuse conflicting dirty or ignored paths before destructive work. |
| `test/doctor.test.ts`, `test/shellGuard.test.ts`, `test/tmux.test.ts` | Distinguish intentional skips, drift and legacy overlays. Confirm the skip warning reaches startup and doctor still exits zero for that skip alone. Never bind foreign settings or claim coverage without a session. Confirm no literal prelude in a plain Claude composer with unknown mode and no indicator. Respect explicit modes and owner keys. |
| `test/verificationRunner.test.ts`, `test/runLoop.test.ts` | Cover ownership at ingestion and update the existing advisory mailbox fixture. Preserve tracked and invalid foreign UUID entries while continuing bounded ingestion, deduplication and restart handling of owned entries. |
| `test/action.test.ts`, `test/orderScaffold.test.ts`, `test/runLoop.test.ts` | Assert protocol-before-action publication for both modes and no next action on failure. Check paths, digest-bound rules, no stale overlay claim, re-read behavior and two successive actions using ready receipts without native callbacks. |
| `test/agentLanguage.test.ts`, `test/verify-config.test.ts`, `test/cli.test.ts` | Exercise the rendered protocol, templates, examples, revised recovery text, owner first-message guidance without auto-start and scoped hold release. Keep the policy classifier unchanged. |

The following focused commands use the existing suite split for the future change.

```sh
pnpm exec vitest run --config vitest.system.config.ts test/install.test.ts test/onboard.test.ts test/agentHookSync.test.ts test/wipeIssue.test.ts test/cli.test.ts
pnpm exec vitest run --config vitest.config.ts test/prepareAgentBranch.test.ts test/doctor.test.ts test/shellGuard.test.ts test/tmux.test.ts test/verificationRunner.test.ts test/runLoop.test.ts
pnpm exec vitest run --config vitest.config.ts test/action.test.ts test/orderScaffold.test.ts test/agentLanguage.test.ts test/verify-config.test.ts
```

Keep the declared verification profiles, including `pnpm check:docs` where eligible, `pnpm check:fast` and `pnpm check` for product verification. Use the hook and coordinator results for their respective checks.

**Before enabling an optional feature**, test real vendor binaries in disposable workspaces with a tracked project rule, visible owner hook and known downstream status command. Record versions, selected settings, observed callbacks and effective mode. Verify each hook runs once, the owner's display survives, no instruction is replaced and teardown restores prior behavior. Test an unrelated workspace, ambiguous roots and conflicting environment and stdin identity. Add the mismatch case to `test/agentHookSync.test.ts` before any global dispatcher ships. Expect no callback or injection. A failed or unavailable probe keeps that option off.

## 7. Risks, mitigations and remaining decisions

**Live check before Phase 1 ships.** Launch every configured agent CLI in a disposable workspace under its existing permissions. Give each a test assignment through the normal delivery path. Have it read `action.md` and the referenced `protocol.md` and report a distinct test value from each file. Record the CLI version and results. Block release if any CLI cannot read either file without extra grants. This check is required even when all optional integrations are off.

- **Ambiguous legacy state.** Inventory supported old renders and test missing final newlines, case-folding and case-sensitive volumes before rollout. Never relearn a legacy digest from the candidate being checked. Unknown bytes require owner review.
- **Interrupted writes.** Test interruption between backup, file replacement and ownership publication. Recheck ownership before retry and preserve uncertain files. Avoid a partially installed tee pointing at a missing wrapper.
- **Lost guidance or visibility.** Verify that every supported harness can read both runtime files under its existing grants. Keep essential rules inline and manual guidance copyable. Treat missing telemetry as unknown, preserve the distinction between a working Git hook and a verified native guard, and give the owner a pull and recovery path.
- **Compatibility choices.** Confirm the scratch paths in real clean clones before narrowing ignores. Document any owner-maintained blanket exclusions. Decide whether additional native coverage warrants optional host-level changes only after the live checks. The default design is usable without that decision.
