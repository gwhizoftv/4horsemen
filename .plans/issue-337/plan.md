# Issue 337 — Prepare dependencies in each agent clone

Ask once before running package scripts. Save the approved command and folder for this repository, prepare each clone during onboarding, refresh stale clones after fresh issue checkout and prepare the final worktree before its product checks.

## Exact File List to be changed or deleted

- `src/protocol.ts` — derive a strict final-command shape with an optional install directory from the ordinary check schema.
- `src/state.ts` — validate the install decision, constrain the generated command and carry it through workspace config, frozen checks, amendments and policy validation.
- `src/projectChecks.ts` — suggest locked commands from files, integrate approval into the project settings menu and reconcile generated final checks.
- `src/cli.ts` — pass repository identity and prompt choices through onboarding and refresh the selected roster at fresh issue start.
- `src/setupWorkspace.ts` — build the effective config and extend managed clone excludes for generated output.
- `src/install.ts` — apply and report the saved policy, prepare wired clones after saving and remove private install receipts on uninstall.
- `src/doctor.ts` — use an existing configured clone for unbound toolchain checks.
- `src/hookPolicy.ts` — look up a generated install executable in its approved directory and environment.
- `src/verificationRunner.ts` — run that command in the corresponding worktree directory with the project Node version.
- `test/verify-config.test.ts` — extend discovery, menu, declaration, composition and schema cases.
- `test/onboard.test.ts` — cover approval, registration, real clone refresh, failures and recovery.
- `test/verificationRunner.test.ts` — exercise a nested install and subsequent root check in a materialized worktree.
- `test/install.uninstall.test.ts` — extend retained-clone cleanup coverage.
- `README.md` and `docs/setup-workspace.md` — update manual setup guidance with consent, declaration examples, skip conditions, failure recovery and uninstall behavior.

No deletions.

## Exact file list to be created

- `src/dependencyInstall.ts` — share synchronous clone preparation and receipt handling between onboarding and fresh starts. Keep process effects separate from file-only discovery. Doctor and the final runner reuse the directory and Node resolver here without invoking clone preparation.

## Reuse and Scope

### Discover from root files

Reuse `jsonObject`, `hasFlutterSdk` and the lockfile evidence behind `proposeToolchainPolicy`. Read ordinary product-root files only. Keep suggestions separate from `discoverProjectChecks` and `settingsForChecks` so discovery does not add a build plan or a hook command.

| Evidence | Proposed argv shown as a command |
| --- | --- |
| `pnpm-lock.yaml` | `pnpm install --frozen-lockfile` |
| `package-lock.json` | `npm ci` |
| `yarn.lock` with [Classic](https://classic.yarnpkg.com/en/docs/cli/install/) evidence | `yarn install --frozen-lockfile` |
| `yarn.lock` with [modern Yarn](https://yarnpkg.com/cli/install) evidence | `yarn install --immutable` |
| `uv.lock` | `uv sync --locked` |
| Flutter SDK in `pubspec.yaml` | `flutter pub get` |

For Yarn, compare the `package.json` `packageManager` pin (major 1 or 2+), root `.yarnrc.yml` (modern) and positive lock markers (`# yarn lockfile v1` or `__metadata:`). Require a lock and at least one consistent generation signal. Conflicts, inconclusive metadata, competing managers, missing locks, nested-only evidence, ordinary Dart, Cargo or Go alone yield manual entry or none. Never probe a package manager or infer an install from the Node script fallback.

### Ask and remember

Add a strict optional `dependencyInstall` to `workspaceDeclarationSchema` and `coordinatorConfigSchema`. Absence means unanswered, `null` means explicitly declined and an object approves the exact argv and folder. Examples are `{"dependencyInstall":{"argv":["pnpm","install","--frozen-lockfile"],"cwd":"."}}` and `{"dependencyInstall":{"argv":["./setup"],"cwd":"client","outputPath":"vendor"}}`. Default omitted `cwd` to `.`. The optional custom output indicator is relative to that folder and must name a child file or directory. Reuse `checkCommandSchema` argv validation and refine `repositoryPathSchema` for both paths. Reject absolute and drive paths, traversal, embedded dots as path components, empty components, backslashes, controls and Git metadata. Allow the single root dot only for cwd. Validate at read time and check actual containment at use time.

1. In the CLI use `readDeclaration`, `readPreviousConfig`, `localConfigGet` and the existing workspace selection. Compare the effective origin with the saved origin via `sameRemote` before displaying or inheriting approval. A matching project name alone is insufficient. On mismatch treat the decision as unanswered and discard any generated prerequisite from the old origin. Recheck at `install` using its resolved origin, including direct noninteractive calls.
2. Resolve the install independently of early returns for declared or saved checks in `chooseProjectChecks` and `resolveProjectChecks`. An explicit `--declare` field wins, including null. Omission preserves a same-repository answer. For an unanswered install offer a proposal, custom entry or none when `canSelectChecks` allows interaction, even if build commands are already known. Without prompts or an answer, leave the field absent, say “product dependencies are not installed” and run nothing.
3. Use the existing `CheckPrompts` and one “Keep or change these settings?” menu. Show the saved installation alongside the checks. Keep retains an answer including null with no further install question. Change offers the install choice again, allowing enable, replace or revoke, alongside an option to keep existing build settings. A declaration controls its own fields. Make `changed` and `replaceCheckSettings` reflect only actual replacement of build settings. An install-only edit preserves timing, accepted additions, documentation and verification overrides.
4. Explain that scripts can execute on all selected clones, future refreshes and fresh verification worktrees. Show exact JSON argv and cwd before approval. Selecting that proposal authorizes it. For custom entry use `parseCheckCommand`, ask for cwd and optional output indicator and confirm the exact values. Cancellation aborts before writes. Selecting tests or declaring a final install alone never authorizes clone execution.
5. Pass the decision separately through `OnboardOptions` and `InstallOptions` into `buildWorkspaceConfig`. Compare reviewed settings with those re-read before effects and require a retry on changed inputs. Preserve the `writeWorkspaceConfig` lock, its concurrent-update check and adopted-check merge. Report the effective source, command, folder or skip reason in `logProjectPolicy`. Execute only the validated saved choice, outside the lock.

### Compose and freeze final checks

In `src/protocol.ts` use `checkCommandSchema.extend` to add optional confined `installCwd` to a strict final-command shape. In `src/state.ts` refine that shape as `finalCheckCommandSchema`. With the field present require the name `install` and prohibit `cache`. Infer `CheckCommand` from this schema and use it for `coordinatorConfigSchema.checks`, `startStateSchema.checks`, `checkAmendmentSchema.commands` and the composed list in `src/projectChecks.ts`. In `refineVerificationPolicy` compare argv and effective cwd for same-name commands, treating omission as root. Retain the original strict `checkCommandSchema` for owner-entered checks, `workspaceDeclarationSchema.checks`, local hooks, documentation, explicitly configured candidate commands and proposal inputs. Old configs and frozen checks still parse.

After merging check settings, strip only entries carrying `installCwd`, including `"."`. Reconcile on every path through `buildWorkspaceConfig`, including saved tests, keep, partial declarations and direct install. For approval and a nonempty remaining list prepend one uncached `{name:"install",argv,installCwd}`. Suppress it when an owner check already has that name (case-insensitive), identical argv or a recognized install invocation even with different flags (pnpm install/i, npm ci/install/i, Yarn install, uv sync, flutter pub get). Report that owner override. Preserve owner entries, options, order and intentional empty lists. First approval adds the prerequisite to retained tests, replacement updates it and revocation removes it. Freeze the result with the issue. An active issue never reads a later workspace decision to find its command or folder.

### Resolve the project in each checkout

Use `worktreeRoot`, `containedPath`, `assertNoSymlink` and directory checks for the checkout and selected folder. Reject missing or redirected folders and unsafe output paths. Use `verificationEnvironment` with the selected folder when it has `.nvmrc`, otherwise the checkout root when pinned, otherwise the selected project. Reject unreadable, symlinked or invalid pins without falling through. Surface `NodePinError` with clone or worktree context. Never install Node or mutate the coordinator PATH.

- In unbound `doctor`, pass the first existing configured agent clone from `cloneOf` to `checkDeclarations`, falling back to `dirname(configPath)` only if no clone exists. Preserve active bindings and frozen policy. In `unresolvableCommands` use the shared resolver and `resolvesExecutable` for the generated command. Keep ordinary commands relative to the checkout root.
- In `runVerification` resolve the marked command inside the materialized target, starting from the inherited environment so a root pin cannot mask a nested pin. Pass its exact argv, cwd and env to `processRunner`. Log its directory, retain the existing measurement shape `{name,argv}` and guard the whole worktree's tracked inputs. Preserve ordinary root environment selection, placeholder expansion, probes, caching, scheduling and retry behavior for other checks. Never expand `{worktree}` in the approved literal argv or consult a clone receipt here.

### Prepare clones and decide freshness

1. In `install`, after `ensureAgentClone`, wiring and successful `writeWorkspaceConfig`, prepare the resolved seats before the success message, onboarding doctor and owner registration. Reuse `EffectOptions` for progress, changes and preview. Dry runs perform no install, install probe or receipt write. Leave coordinator bootstrap separate.
2. In the shared numeric and explicit fresh `startIssue` path, refresh available selected clones immediately after `prepareAgentIssueBranches`, before `activateCheckAdditions`, maintenance, runtime creation or launch. Keep existing missing-clone behavior. Inspect the checked-out files. Do not repeat on resume, repeated branch preparation, manual launch or hooks.
3. Use one private, versioned `coord-dependency-install.json` under each clone's `gitDir`. This avoids collisions with tracked product files and disappears with the clone. Hash the approved argv, cwd, optional output indicator, effective pin location and contents and resolved Node version using `sha256`. Include named `sha256OfFile` digests or explicit absence for the selected project's manifests and locks (`package.json`, `pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `.yarnrc.yml`, `pyproject.toml`, `uv.lock`, `pubspec.yaml`, `pubspec.lock`). A changed lock invalidates the receipt without changing the approved command.
4. Observe relevant outputs after clean success. Save `presentPaths` with path and type for `node_modules`, `.pnp.cjs`, `.pnp.mjs`, `.yarn/install-state.gz`, `.venv` and `.dart_tool/package_config.json` when present, plus the custom `outputPath` if specified. Require an explicitly named indicator to exist. Record whether a directory contained entries. Validate receipt paths against the allowed set before inspecting them. Skip only for a matching receipt with every recorded indicator intact. Deletion, wrong type or emptying a previously populated directory requires refresh. A successful zero-dependency install may leave an empty directory or no indicators. In that case accept the recorded state without an endless retry. Explain the limits of observing custom commands without a declared output.
5. During wiring use `writeCloneExclude` and its existing managed block for known generated output in the approved folder. Anchor and escape literal paths, covering dependency directories and individual PnP loaders and install state. Include uv and Flutter output where relevant. Never exclude all of `.yarn`, arbitrary custom paths, manifests or locks. Leave product ignore rules unchanged. Custom output outside the known set uses the product's own ignore rules. `blockingDirtyPaths` runs before refresh and must still catch unrelated untracked work.

### Execute, recover and uninstall

For each clone log the agent, path, run or skip reason and result in roster order. Before a stale install require a clean tracked index and worktree, capture HEAD and invalidate the old success receipt **before spawning**. Refuse pending tracked edits without touching them. Use direct synchronous argv with `hermeticGitEnv`, the selected Node environment and ignored stdin. Capture combined output through a private temporary file descriptor so long output cannot exhaust a pipe buffer. On failure report clone, exit status, signal or launch error and a bounded, control-stripped tail. Close and remove the temporary file in cleanup.

Check HEAD, index and tracked files with `git` on every exit, including nonzero exits. Treat any mutation as failure. With a previously clean clone and unchanged HEAD, restore only affected originally tracked paths from the captured commit using literal paths, unstage new entries without deleting user files and verify the repair. If HEAD changed or recovery is unsafe or incomplete, stop and report exactly what needs attention. Never reset, clean, stash or switch branches. Use `atomicWriteJson` only after exit zero with clean tracked state and valid post-install evidence. A failed partial refresh cannot certify the reappearing output. Retain other clones' successes and propagate any failure as nonzero before success or launch.

In `uninstall` after the existing retained-index preflight, remove only the coordinator-owned regular receipt in each retained clone's Git directory, even if approval was revoked. Check confinement, symlinks and ownership format and report unverifiable files left in place. Respect dry-run effects, `clearCloneExclude` and existing whole-clone deletion handling. Leave dependencies and unrelated metadata intact.

No new package dependency, hook changes, general check directory option, version bump or lifecycle redesign. Extend existing fixtures as follows.

## Tests

1. **Discovery and settings** in `test/verify-config.test.ts`. Extend the guided `tree` table for all proposals, Yarn pin, modern config alone with lock, both lock markers, conflict, missing and nested-only evidence and negative ecosystems. A sentinel executable must never run during discovery. Reuse `config` and scripted prompts to check quoted custom input, unsafe paths, confirmation, cancellation before writes, unanswered versus null, Keep without a second prompt, Change from none through approval, replacement and revocation, partial declarations and a different origin with the same project name. Assert install-only changes preserve unrelated settings.
2. **Final list** in `test/verify-config.test.ts`. Round-trip the generated root and nested entries through config, start state and amendment commands. Reject unsafe, cached, misnamed or owner-supplied markers and same-name directory conflicts. Check first approval with saved tests, repeated keep, replacement, partial declaration to null, frozen-list independence and existing owner installs by name, argv and manager with other flags. Verify empty, precommit-only and ordinary lists stay intact. Table-test receipt output comparisons with temporary files for no output, empty directories, each PnP layout, uv, Flutter and custom indicators, then remove a recorded output.
3. **Clone lifecycle** in `test/onboard.test.ts`. Extend existing no-approval and dry-run assertions. Reuse `product`, `addChecks`, `runner` and `fakeLoop` with two local clones, fake pnpm, an older ambient Node and a root pin to the current version. Have the stub record argv, cwd and Node and create a dependency required by `runVerifyPhase`. Assert one approval, passing precommit in each clone, unchanged owner and tracked state, saved repeat skip and successful fresh checkout without product ignore rules for node_modules or a generated PnP loader. Verify unrelated untracked work still blocks checkout. Delete one output and refresh only that clone at fresh start. Commit a shared lock change, route fetches locally and return the actual tip from the fake remote lookup. Verify both refresh on the next fresh issue, frozen final order and no rerun on resume.
4. **Nested command and recovery** in `test/onboard.test.ts`. Use `writeDeclaration` and one disposable clone with a relative script, nested Node pin and product-ignored custom vendor indicator. Verify doctor succeeds, `OWNER_WORKSPACE_CONFIG_KEY` is recorded, a repeat skips and pin changes invalidate the receipt. Delete the indicator, have a failed fresh start recreate partial output after verbose logging and assert clone name, final diagnostic, nonzero exit and no runtime or launch. Retry the same inputs and prove execution. Exercise tracked rewrites and staged changes on both zero and nonzero exits, pre-existing edits and symlink escape. Assert actual bytes, index and absence of a false success.
5. **Worktree** in `test/verificationRunner.test.ts`. Reuse `setup`, the existing source subdirectory, `input` and `runVerification`. A relative install uses the nested pin and literal argv, then a root check consumes its output with its own unchanged environment. Cover root pin fallback and a redirected folder that must never execute.
6. **Uninstall** in `test/install.uninstall.test.ts`. Extend the retained-clone case using `trackedProduct`, `installOnce` and `uninstallOnce`. Verify dry run preserves a real receipt, uninstall removes it and the managed excludes, and the clone, dependency tree and unrelated Git metadata survive.

During implementation run the changed files in full with `pnpm test:fast test/verify-config.test.ts test/verificationRunner.test.ts` and `pnpm test:system test/onboard.test.ts test/install.uninstall.test.ts`. Use local stubs without registry access. Leave hook and coordinator checks to their owners.

## Alternatives Rejected

Automatic execution on detection would run package scripts without approval. Hook-based setup would repeat installation on every commit. A workspace-wide stamp misses a single deleted clone or dependency tree. General command directories would require changes to probe reuse, hook execution and cached receipt identity beyond the needs of an uncached install.

## Risks and Mitigations

Approval permits scripts from future lockfile updates under the owner's privileges. Show that scope before saving and document revocation. Treat unreadable inputs and failed Git inspections as errors. Missing or malformed receipts cannot authorize a skip. Presence checks cannot verify every installed file or detect loss of an unobserved external output. Document the custom indicator and how to retry. Keep installation outside the config lock and avoid concurrent edits during setup.

## Conclusion

One repository-specific approval prepares each selected clone independently. Fresh issues refresh stale installs before agents start. A frozen prerequisite prepares new verification worktrees, while an unanswered or declined decision leaves automatic installation disabled.

## Review Dispositions

This revises the selected Codex plan `755564bbe00f18ba69f24ddb623fad3731226e90` against the three ballots at `4235b589d616415a21a758a9a698b1d48b75b19a`. All 25 requested changes are incorporated below.

- Grok review `530f6f0eb0d02949a65449e01155d72822fca98b`. The Codex section's strict parsing objection is addressed in the first row.
- Codex review `804e47391b5326eb95d6792269629f7a29cd4325`. Shared finding 5 and findings 8–10 apply directly. The same-origin, reconciliation, tracked-state and retry protections in findings 1–4 also appear in this design.
- Antigravity review `5da448582b20258466022a350f8e154ea47d3f8c`. The table covers Codex findings 1–5. Finding 6 is retained through one shared module, existing fixtures, file-backed output capture, pre-run invalidation and tracked-state recovery in tests 3–5.

| Required changes | Where incorporated and how to verify |
| --- | --- |
| [ballot:antigravity#6] [ballot:codex#3] [ballot:grok#1] | **Compose and freeze final checks**, test 2. Grok finding 1 is resolved by a strict extension in `src/protocol.ts` refined in `src/state.ts` and used by all final-list parsers. Owner and hook schemas stay closed. |
| [ballot:antigravity#1] [ballot:codex#1] [ballot:grok#2] | **Resolve the project in each checkout**, test 4. Antigravity 1 and Codex 8 add the unbound clone lookup in `src/doctor.ts` and verify registration after a relative install. |
| [ballot:antigravity#2] [ballot:codex#4] [ballot:grok#5] | **Ask and remember**, test 1. Antigravity 2 puts saved approval or none in Keep and Change while preserving independent verification settings. |
| [ballot:grok#11] | **Ask and remember**, test 1. Check `sameRemote` on preview and save so a same-name repository cannot inherit permission. |
| [ballot:grok#3] | **Compose and freeze final checks**, test 2. Reconcile only generated entries on first approval, keep, change and revocation, including partial declarations. |
| [ballot:antigravity#3] [ballot:codex#2] [ballot:grok#8] | **Resolve the project in each checkout** and **Discover from root files**, tests 1 and 3–5. Both parts of Antigravity 5 are incorporated. Codex 9 gives the nested Node pin precedence in clone, doctor and worktree with root fallback and version-sensitive receipts. The next row covers the Yarn evidence. |
| [ballot:codex#8] [ballot:grok#9] | **Discover from root files**, test 1. Use `.yarnrc.yml`, pins and positive lock markers. Inconclusive or contradictory files require manual choice without a probe. |
| [ballot:antigravity#4] [ballot:codex#5] [ballot:grok#6] | **Prepare clones and decide freshness**, tests 2–4. Antigravity 3 and Codex 10 record observed paths, allow zero-dependency success and support a confined custom indicator. |
| [ballot:grok#4] | **Execute, recover and uninstall**, test 4. Invalidate before spawning and retry even when partial output reappears after failure. |
| [ballot:antigravity#5] [ballot:codex#6] [ballot:grok#10] | **Prepare clones and decide freshness**, test 3. Codex 5 extends narrowly anchored clone excludes to PnP files and directories. The next row covers the uninstall part of Antigravity's request. |
| [ballot:codex#7] [ballot:grok#7] | **Execute, recover and uninstall**, test 6. Antigravity 4 adds retained-clone cleanup with dry-run protection. Keep the receipt under `gitDir` because a product can track `.coord/dependency-install.json`. Check actual outputs after cleanup of untracked files. |
