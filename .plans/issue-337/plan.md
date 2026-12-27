# Plan: install agent-clone dependencies during onboarding

Onboarding currently records verification commands and prints that product dependencies are not installed. Agent clones then fail their first product check until the owner installs by hand. This plan detects a locked install from repository-root files, asks once, saves the answer, runs the approved command in every agent clone, refreshes stale clones when an issue starts, and proposes the same command as the first final check.

## Exact File List to be changed or deleted

- `src/state.ts`
- `src/setupWorkspace.ts`
- `src/projectChecks.ts`
- `src/install.ts`
- `src/cli.ts`
- `docs/setup-workspace.md`
- `docs/coord-driver.md`
- `test/verify-config.test.ts`
- `test/onboard.test.ts`

## Exact file list to be created

- `src/productInstall.ts`

## Reuse and Scope

Reuse `proposeToolchainPolicy`, `discoverProjectChecks`, `chooseProjectChecks`, `parseCheckCommand`, and `CheckPrompts` from `src/projectChecks.ts` for ecosystem detection, guided prompts, and argv tokenization. Reuse `workspaceDeclarationSchema`, `coordinatorConfigSchema`, `readConfig`, and `checkCommandSchema` from `src/state.ts` and `src/protocol.ts` so the saved install choice is a declared project setting. Reuse `buildWorkspaceConfig` and `writeWorkspaceConfig` from `src/setupWorkspace.ts` to persist that setting with the other policy fields. Reuse `install`, `onboard`, `readDeclaration`, `logProjectPolicy`, and `OnboardOptions` from `src/install.ts` so clone wiring stays in the existing install sequence. Reuse the onboard CLI path in `src/cli.ts`, including `canSelectChecks`, `choose`, `ask`, and `chooseProjectChecks`, and reuse `startIssue` plus `prepareAgentIssueBranches` so refresh runs after clones sit on the issue baseline and before runtime creation. Reuse `verificationEnvironment` from `src/verificationEnvironment.ts` so Node installs use the clone `.nvmrc` pin without changing PATH globally. Reuse `repositoryPathSchema` for the install folder. Reuse onboard fixtures `makeLocalProduct`, `writeDeclaration`, `agentCloneDirectory`, `runCli`, and `silence` from the existing test helpers. Reuse the guided-discovery temp trees already used in `test/verify-config.test.ts`.

Create `src/productInstall.ts` because detection, approval, per-clone execution, stamp comparison, and start-time refresh are one install lifecycle. Putting that lifecycle into `src/projectChecks.ts` would mix check discovery with process execution, and putting it into `src/install.ts` would hide start-time refresh from `src/cli.ts`. No new dependency is required.

`src/productInstall.ts` will:

1. Propose a locked install from ordinary files at the repository root only:
   - pnpm lockfile → `pnpm install --frozen-lockfile`
   - npm lockfile → `npm ci`
   - Yarn lockfile → `yarn install --frozen-lockfile` when the lockfile header is classic v1, otherwise `yarn install --immutable`
   - uv lockfile → `uv sync --locked`
   - Flutter pubspec with the Flutter SDK → `flutter pub get`
   - Cargo or Go manifests → none
2. Return no proposal when there is no recognized root lockfile, or when the only lockfile or Flutter manifest lives in a subfolder. Do not guess a folder or command.
3. Ask in a terminal: show the exact argv and folder, then accept the proposal, a custom command plus folder, or none. Cancellation writes nothing.
4. On a noninteractive run, use a declared or saved choice. With neither, install nothing and say so.
5. After approval, run the saved command in each existing agent clone with `verificationEnvironment` for that clone. Report progress and the result per clone. On failure, name the clone, print the end of the output, and throw so onboard or start exits nonzero.
6. After a successful run, require `git status --porcelain` in that clone to show no tracked-file change. Untracked install output is allowed.
7. Record a per-clone stamp beside the workspace config: command, folder, lockfile digest, and Node version used. Skip a clone when dependencies for that ecosystem are present and the stamp still matches. Treat a missing stamp, missing dependency tree, changed lockfile digest, or changed command as stale.
8. Export a start-time refresh that loads the saved choice and stamps, then installs only stale clones.

`src/state.ts` adds optional `productInstall` to both schemas: `{ argv, directory }` or explicit none. Directory must be a confined repository-relative path. `src/setupWorkspace.ts` copies declared or saved `productInstall` into the written config. When final checks are inferred rather than declared, and `productInstall` has argv, `src/projectChecks.ts` / config build prepend `{ name: "install", argv }` unless a check with the same argv is already present. Declared check lists stay as declared. Cargo and Go proposals stay without an install step.

`src/cli.ts` asks for the install choice during onboard with the same TTY/`ask` seam as checks, then passes it through `onboard`. `src/install.ts` saves the choice, wires clones, writes config, then runs the approved install. Dry-run install reports the command and does not run it. `coord install` follows the same saved/declared/noninteractive rule. After `prepareAgentIssueBranches`, `startIssue` refreshes stale clones and aborts start on failure before creating issue runtime.

`docs/setup-workspace.md` replaces the “records commands without running them” onboarding text with the detect/ask/save/run/refresh behavior. `docs/coord-driver.md` notes that a fresh start reinstalls stale agent clones after branch preparation.

Out of scope: installing into the owner product checkout, inventing a command for an unlocked or nested project, reporting a missing pinned Node as a new doctor class (issue 335), changing hook execution, and rewriting saved check lists on reinstall.

## Tests

Add detection and proposal cases to `test/verify-config.test.ts` (fast suite). Each case uses a temp tree and must fail on the baseline because `src/productInstall.ts` does not exist yet:

- Root pnpm, npm, classic Yarn, Berry Yarn, uv, and Flutter trees propose the commands above; Cargo and Go propose none.
- A nested lockfile or nested Flutter manifest proposes nothing.
- Inferred final checks prepend the install command once; a declared install check is not duplicated.

Add onboard and start cases to `test/onboard.test.ts` (system suite; run with the system Vitest config). Put a stub package manager on a fixture PATH; do not run a real registry install:

- Noninteractive onboard of a pnpm fixture without `--declare` or a saved choice installs nothing, says so, and still onboards.
- `--declare` with an approved pnpm install runs the stub in the agent clone, leaves tracked files unchanged, and lets a precommit command that requires the stub marker succeed.
- Re-onboarding keeps the saved choice and skips the up-to-date clone (stub call count stays one).
- A stub that exits nonzero makes onboard name the clone, include the output tail, and return nonzero.
- After a successful onboard, change the lockfile on the shared branch, start the next issue, and require a second stub install in the clone.
- A Flutter onboard without approval still follows the current noninteractive path and does not execute Flutter.

Update the existing Python/Flutter onboard case in `test/onboard.test.ts` so it no longer requires the old “product dependencies are not installed” sentence when the new noninteractive skip message is the one printed.

Do not add a new test file. Do not run the full product suite for this plan publication.

## Alternatives Rejected

- Auto-running a detected install on first noninteractive onboard. Rejected because installs can run package scripts and the issue requires saved, declared, or interactive approval.
- Installing in the owner product checkout as well as the clones. Rejected because coordination must leave the product tree untouched; finalization worktrees get the install check instead.
- Re-detecting the command on every start. Rejected because a recorded choice is reviewable; start only refreshes clones against the saved command and current lockfile.
- Storing stamps in each clone’s Git config. Rejected because install stamps are workspace runtime, not clone identity, and uninstall already owns clone Git keys.
- Extending `proposeToolchainPolicy` to execute installs. Rejected because that function is file-only policy proposal.
- Adding a doctor finding when clone dependencies are missing. Rejected because onboard records the workspace only when doctor exits 0, and a new finding class would block recording after clones are already wired.

## Risks and Mitigations

- A package manager may rewrite a lockfile or other tracked file. After each clone install, fail if porcelain status shows any tracked change.
- Yarn classic and Berry need different locked flags. Choose the flag from the lockfile header so discovery stays file-only.
- A nested app could be installed at the wrong folder. Root-only detection plus an explicit owner folder avoids a guessed cwd.
- Start refresh could run on a dirty clone. Keep the existing `prepareAgentIssueBranches` refusal first; refresh only after branches are prepared.
- Re-onboarding could reinstall every clone. Skip clones whose stamp and dependency tree still match.
- Existing tests expect the old install log line. Update those assertions with the new skip/run messages rather than keeping a stale sentence.
- `verificationEnvironment` throws when the clone pin is missing. Surface that error as the clone install failure; do not add a new doctor class in this issue.
- File-map extraction treats backticked path-like tokens as approved files. This plan backticks only the files listed above.

## Conclusion

Detect a locked root install, ask or read a saved/declared choice, persist it with workspace policy, run it in agent clones with the clone Node pin, skip clones that are current, refresh stale clones at issue start, and propose that same command as the first final check. The change stays in onboarding, config, start, docs, and the two existing test files, plus one new install module.
