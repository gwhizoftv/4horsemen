# Issue 337 — Prepare dependencies in each agent clone

Ask the owner once for a command and working directory. Use that decision to prepare clones during onboarding, refresh stale clones at fresh issue start, and prepare a new worktree before its product checks. Discovery alone grants no permission to execute code.

## Exact File List to be changed or deleted

- `src/state.ts` — validate the optional install decision and preserve the working directory of generated final checks.
- `src/projectChecks.ts` — detect root install options, collect approval and compose the final check list.
- `src/cli.ts` — connect the onboarding prompts and refresh the selected roster after issue checkout.
- `src/setupWorkspace.ts` — merge the decision into workspace config, construct the effective checks and keep generated dependency directories local to each clone.
- `src/install.ts` — pass through the selection, report the effective policy and run approved installs after wiring and saving the workspace.
- `src/hookPolicy.ts` — resolve a generated install executable from its actual folder during doctor checks.
- `src/verificationRunner.ts` — run the generated install in that folder within the materialized worktree.
- `test/verify-config.test.ts` — cover discovery, approval, declaration and check composition.
- `test/onboard.test.ts` — cover clone preparation, refresh and error recovery through the CLI.
- `test/verificationRunner.test.ts` — exercise a subfolder install before the next check in a fresh worktree.
- `README.md` and `docs/setup-workspace.md` — correct the current manual preparation instructions, document the approval boundary, declaration examples, skip conditions and retry procedure.

No deletions.

## Exact file list to be created

- `src/dependencyInstall.ts` — share one synchronous implementation of directory validation, freshness checks, execution and failure handling between setup and fresh starts. This keeps process effects out of file-only discovery and avoids two implementations drifting apart.

## Reuse and Scope

### Obtain a decision

Keep ecosystem inference in `src/projectChecks.ts`. Reuse `hasFlutterSdk`, JSON metadata reading and the lockfile evidence used by `proposeToolchainPolicy`. Inspect ordinary files directly at the product root. Keep install suggestions separate from `discoverProjectChecks` so they never change the number of build plans or get copied into local checks by `settingsForChecks`.

| Root evidence | Proposed argv, shown here as a command |
| --- | --- |
| `pnpm-lock.yaml` | `pnpm install --frozen-lockfile` |
| `package-lock.json` | `npm ci` |
| `yarn.lock` and [Yarn Classic](https://classic.yarnpkg.com/en/docs/cli/install/) | `yarn install --frozen-lockfile` |
| `yarn.lock` and [modern Yarn](https://yarnpkg.com/cli/install) | `yarn install --immutable` |
| `uv.lock` | `uv sync --locked` |
| Flutter SDK in `pubspec.yaml` | `flutter pub get` |

Use the Yarn major in `package.json`'s `packageManager`, falling back to the v1 lock header or modern `__metadata` section. Never invoke Yarn to discover its version. For conflicting evidence, unknown Yarn format, Cargo or Go alone, ordinary Dart, missing locks or nested-only projects, offer manual entry or none. Never infer npm installation from the fallback used to run Node scripts.

Use a strict optional `dependencyInstall` in `workspaceDeclarationSchema` and `coordinatorConfigSchema`. An object such as `{"argv":["pnpm","install","--frozen-lockfile"],"cwd":"."}` approves precisely that argument vector and folder. Default omitted cwd to the root. Explicit null records none. Absence means unanswered. Reuse `checkCommandSchema`'s argv validation and `repositoryPathSchema` with additional checks against absolute paths, traversal, empty components, control characters, backslashes and Git metadata directories. Validate through `readDeclaration` and `readPreviousConfig` before wiring.

Use explicit declaration, then the same project's saved answer, then interactive selection. Preserve null on partial declarations and allow replacement or revocation via `--declare`. Check `sameRemote` before reusing saved approval. Use the existing `canSelectChecks` and `CheckPrompts` alongside `chooseProjectChecks`, independent of its early returns. Show the script risk, exact JSON argv and cwd, affected clones, future refresh and final-check behavior. Selecting the displayed proposal is approval. For custom input use `parseCheckCommand`, ask for the folder, then confirm the exact pair. Cancellation aborts before writes. With no answer and no prompt, log that product dependencies are not installed and leave the field absent for a future interactive run. Neither a build choice nor an owner-authored final install grants clone approval.

### Save the policy and prepare final verification

Pass the reviewed values through `OnboardOptions` and `InstallOptions` to `buildWorkspaceConfig`. Keep the decision separate from the check selection's `changed` flag. A changed declaration or saved decision between preview and save must trigger a retry. Direct noninteractive `install` uses the same merge after `resolveProjectChecks`. Keep the existing `writeWorkspaceConfig` lock, saved check timing, accepted additions and replacement semantics. Replace the unconditional warning in `logProjectPolicy` with the actual decision, source, argv and folder. Use that validated config for execution.

Prepend one uncached `install` to nonempty product final checks when approved. Preserve explicit empty lists and owner installs, including a check named `install`, the same argv under another name or a recognizable manager install with different flags. Keep their order and options. Leave local, documentation and separately declared candidate lists alone. Show when an existing owner command takes precedence.

Use a final-check extension of `checkCommandSchema` in `src/state.ts` with optional `installCwd` on generated install commands only, including `.` at root. This records which entry to recompute when settings change or approval is revoked. Remove only that generated entry before merging. Keep owner declarations and ordinary checks on the existing schema. Carry the extension through `CheckCommand`, workspace checks, `startStateSchema` and `checkAmendmentSchema`. Reject caching of generated installs and account for cwd in `refineVerificationPolicy` when comparing same-name commands. Old configs and frozen issues still parse.

In `unresolvableCommands` and `runVerification`, use the confined install directory for executable lookup and execution of that command only. Preserve literal argv consistently across clone and worktree installs, including any `{worktree}` text that ordinary checks would expand. Keep the worktree-wide tracked-file guard, Node selection, order and logging. Report the selected directory. Subsequent commands run at the worktree root. Clone freshness never suppresses worktree setup.

### Prepare and refresh clones

1. After `ensureAgentClone`, wiring and successful config persistence, run the shared helper for the resolved seats before reporting success, doctor and owner registration. Use `EffectOptions` for changes, progress and dry-run preview. Dry runs perform no install, probe or receipt write. Keep coordinator bootstrap separate. For fresh numeric and explicit starts, call the helper on available results of `prepareAgentIssueBranches` in `startIssue`, before maintenance, runtime creation and launch. Respect roster selection and existing missing-clone handling. Read the files actually checked out. Never refresh in the repeated preparation on resume, in hooks or in manual launch.
2. Validate each checkout and selected directory using `worktreeRoot`, `containedPath`, `assertNoSymlink` and directory checks. Refuse missing or redirected folders. Use `verificationEnvironment` at the clone root with `hermeticGitEnv` to honor `.nvmrc` without changing the coordinator's PATH. Surface `NodePinError` with clone context. Never install Node.
3. Store one private success record under the clone's `gitDir` using `atomicWriteJson`. Use `sha256` over argv, cwd, Node pin and resolved version, plus named `sha256OfFile` digests for relevant manifests and locks in the selected directory. Include absence so additions and removals invalidate the record. Include both Flutter manifest and lock. Reuse only a matching record with the corresponding output still present. Check `node_modules` for Node, the actual `.pnp.cjs` for Yarn PnP, `.venv` for uv or `.dart_tool/package_config.json` for Flutter. Reject wrong types and empty dependency directories as proof. For custom commands inspect those same directory-local inputs and outputs. If no output can be verified, explain the conservative retry. Never derive a new command from a changed lockfile.
4. Log the agent, clone path and skip or run reason. Before running stale installs, require a clean tracked index and worktree, capture HEAD and invalidate the previous receipt. Use the existing synchronous installer pattern with direct argv, ignored stdin and a private temporary file for combined output. A file descriptor avoids a pipe buffer limit on long installs. Close and remove it in cleanup. On error include the status, signal or launch error and a bounded, control-stripped tail. Report each result in roster order, retain successful receipts and propagate failures as a nonzero CLI result before success or launch.
5. Check tracked state on every exit with the existing `git` helper, including staged changes. On a previously clean, unchanged HEAD, restore only affected originally tracked paths from that captured commit using literal paths, unstage new additions without deleting them, verify cleanliness and fail the install even after successful repair. Report unsafe or failed recovery explicitly. Never reset, clean, stash, switch branches or overwrite pre-existing edits. Publish the receipt only after a clean exit zero, recording post-install evidence. Use `writeCloneExclude` for narrowly scoped generated dependency directories when needed so ordinary untracked output cannot block the next checkout. Never hide manifests, lockfiles or arbitrary user files.

No new dependency, package manager invocation during discovery, hook changes, issue lifecycle changes or version bump. Reuse the existing guided project checks, onboarding and verification runner fixtures below.

## Tests

- In `test/verify-config.test.ts`, extend the guided project checks with the temporary `tree` fixture, `config` and scripted prompts. Table-test the proposals above and negative cases. Exercise custom quoted argv and folder, invalid paths, cancellation, absent versus declined, saved versus declared and revoked choices. Round-trip the config and assert first position, no duplicate on reinstall or owner override, preservation of empty and local lists, and removal of obsolete generated commands.
- In `test/onboard.test.ts`, extend the existing no-approval and dry-run assertions. Use `product`, `addChecks`, `writeDeclaration`, `runner` and `fakeLoop` for one two-clone lifecycle with a temporary fake pnpm on PATH. Put an older Node first and pin the current Node as in the verification fixtures. Record cwd, arguments and selected Node. Create a dependency that `runVerifyPhase` needs for the selected precommit command. Assert one approval, both clones passing, untouched owner and tracked state, saved repeat skip, reinstall only the missing output, then refresh on a new shared lockfile. Route clone fetches to the local committed product and return its actual tip from the fake remote lookup. Check the frozen final list and no rerun on resume.
- In the same onboarding file, use one disposable clone and a declared subdirectory command. Exercise a long-output failure, retry after partial output, tracked mutation even on exit zero, pending user edits and a symlink escape. Assert the clone and last diagnostic appear, no stale success survives, the original tracked bytes and index remain intact, and failed fresh start leaves no runtime or launched agent.
- In `test/verificationRunner.test.ts`, reuse `setup`, its existing `src` directory, `input` and `runVerification` for a two-command final run. Verify the relative executable resolves from the subfolder, its output is available to the root check and a redirected directory never executes.

During implementation run the complete changed files with `pnpm test:fast test/verify-config.test.ts test/verificationRunner.test.ts` and `pnpm test:system test/onboard.test.ts`. Use local stubs without registry access. Leave configured hook and coordinator checks to their owners.

## Alternatives Rejected

Running every detected command would execute package scripts without consent. Reusing local precommit timing would repeat setup on every commit. A workspace-wide lockfile stamp would miss one deleted dependency tree. Installing in a temporary clone and copying outputs would break environments that embed absolute paths.

## Risks and Mitigations

Package scripts run with the owner's privileges. Display the exact scope before approval and document that approval persists across lockfile updates. Keep side effects outside the config lock. Treat unreadable inputs and failed Git inspections as failures. A missing or malformed receipt is a cache miss. Output checks detect missing installations without claiming to validate every package file. A custom setup with no observable local output can run again, so document that it must tolerate retries.

## Conclusion

The owner approves one reviewable command. Each clone must independently show a current, clean installation or complete it before work starts. Final verification uses the same approved setup in the fresh worktree, and projects without a decision continue without automatic installation.
