# Issue 306 — Isolate temporary test Git repositories from hook environment

Path-limited commits export `GIT_INDEX_FILE`, and hooks also commonly export `GIT_DIR` and `GIT_WORK_TREE`. The pre-commit suite inherits those variables, so temporary test repositories operate on the agent index instead of their own. This plan isolates every test Git subprocess that creates or uses a temporary repository. Production Git runners, coordinator workflow, verification requirements, and the product githooks tree stay unchanged.

Baseline reproduction on this tree: with a decoy bare `GIT_DIR`, a decoy `GIT_WORK_TREE`, and a decoy `GIT_INDEX_FILE`, `pnpm exec vitest run --config vitest.config.ts test/pinValidation.test.ts test/prepareAgentBranch.test.ts test/verify-config.test.ts` failed 28 tests, and `pnpm exec vitest run --config vitest.system.config.ts test/hookSync.test.ts test/wipeIssue.test.ts` failed 47 tests. Failures were `git add` / `fatal: this operation must be run in a work tree` from the shared fixture helper and from file-local Git helpers.

## Exact File List to be changed or deleted

- `test/support/workspaceFixture.ts` — add `fixtureGitEnv()` that starts from the existing hermetic Git environment, then restores the fixture author and committer identity the helper already sets. Use that environment in `git`, `tryGit`, and the bare `git init` inside `makeProduct`. Export `fixtureGitEnv` so other test files can pass the same isolated environment, including when they add `PATH` or other non-Git keys.
- `test/pinValidation.test.ts` — pass `fixtureGitEnv()` from the local `git` helper.
- `test/mirror.test.ts` — pass `fixtureGitEnv()` from the local `git` helper and from the raw `git init` calls that build `repository()` and the poison bare repo. Leave the existing ambient-redirector case, which sets `process.env` on purpose to prove the production mirror ignores those values. Attribution commits that already pass the production hermetic environment stay as they are.
- `test/finalization.test.ts` — pass `fixtureGitEnv()` from the local `git` helper.
- `test/integration.test.ts` — pass `fixtureGitEnv()` from the local `git` helper and from the raw `git init`, `symbolic-ref`, and `clone` calls that build the canary repositories.
- `test/runLoop.test.ts` — pass `fixtureGitEnv()` on the raw temporary-repository `git init`, `add`, `commit`, `rev-parse`, and `clone --bare` calls.
- `test/cli.test.ts` — pass `fixtureGitEnv()` on every raw Git subprocess, including the `rev-parse HEAD` read of the coordinator clone. Child environments that currently copy `process.env` and then launch Git, including the containment-probe environment, start from `fixtureGitEnv()` and then apply the test-specific keys.
- `test/onboard.test.ts` — pass `fixtureGitEnv()` on the raw `git clone` of the human checkout. The attribution commit that already passes the production hermetic environment stays as it is.
- `test/bootstrap.test.ts` — pass `fixtureGitEnv()` on the raw `git init` and `git clone` calls. The bootstrap child environment is already a minimal map without Git redirectors.
- `test/agentEvent.test.ts` — pass `fixtureGitEnv()` on the raw `git init` and `git config` calls.
- `test/agentLanguage.test.ts` — pass `fixtureGitEnv()` on `git show HEAD:AGENTS.md` and on the temporary `git init`.
- `test/agentHookSync.test.ts` — pass `fixtureGitEnv()` on the raw `git update-index` call. Launcher environments that copy `process.env` start from `fixtureGitEnv()` and then apply `PATH` and Node keys.
- `test/hookSync.test.ts` — pass `fixtureGitEnv()` plus the existing `PATH` / `COORD_NODE` / `PRODUCT_CHECK_EXIT` keys on the `git commit` that exercises declared verification.
- `test/install.test.ts` — `shimEnv` and every other child environment that copies `process.env` and then runs Git or the generated Git shim start from `fixtureGitEnv()` and then apply the test-specific keys. Keep the existing deletion of `COORD_GIT_DELEGATE`.
- `test/shellGuard.test.ts` — environments that currently copy `process.env` and then invoke Git or the shell guard start from `fixtureGitEnv()`. Keep the cases that assign `GIT_DIR` or `GIT_WORK_TREE` on purpose.
- `test/verify-config.test.ts` — add the focused isolation case described under Tests. Around `inspectStagedChanges` and the first-push `inspectOutgoingChanges` merge-base, temporarily remove repository redirectors from `process.env` and restore them afterwards, because those production hook inspectors intentionally read the ambient index.

No files are deleted.

## Exact file list to be created

- `.plans/issue-306/plan.md` — this plan.

No product source files are created.

## Reuse and Scope

- Reuse `hermeticGitEnv` from `src/mirror.ts`. It already deletes `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, and the other repository redirectors, plus `GIT_CONFIG` / `GIT_CONFIG_*` and ambient author identity. `fixtureGitEnv` calls that helper and then sets `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`, `GIT_COMMITTER_NAME`, and `GIT_COMMITTER_EMAIL` to the fixture identity already used by `git` and `tryGit`.
- Reuse the existing `git`, `tryGit`, and `makeProduct` helpers. Suites that already create repositories only through those helpers need no file change: `test/doctor.test.ts`, `test/workspace.test.ts`, `test/vendor.test.ts`, `test/verificationRunner.test.ts`, `test/prepareAgentBranch.test.ts`, and `test/ballotPublication.test.ts`.
- Reuse the local scrubber already in `test/wipeIssue.test.ts` for mirror Git. After the shared helper is isolated, that file's fixture `git` calls are isolated too, so the file stays unchanged.
- Reuse production hermetic runners in `src/gitExec.ts`, `src/mirror.ts`, `src/pinValidation.ts`, `src/verificationRunner.ts`, and `src/verificationReceipts.ts`. Do not change `src/changeClassification.ts`: hook inspection must keep seeing Git's real `GIT_INDEX_FILE` during an actual partial commit.
- Do not change coordinator workflow, verification declarations, or `githooks/`.
- No new dependency.

## Tests

Add one focused case to `test/verify-config.test.ts`, which already imports the shared fixture helper and already calls the hook inspectors:

1. Create a decoy directory with a bare Git repository, a decoy work tree, and a decoy index path.
2. Save `GIT_DIR`, `GIT_WORK_TREE`, and `GIT_INDEX_FILE`, then set them to those decoy paths.
3. Call `makeProduct("plain")`, then `git(productRoot, "rev-parse", "--show-toplevel")` and `git(productRoot, "rev-parse", "HEAD")`.
4. Assert the toplevel is the temporary product root, `HEAD` resolves, and the decoy index was not written.
5. Restore the saved environment in `finally`.

This case fails on the current helper with `fatal: this operation must be run in a work tree` and passes after `git` / `makeProduct` use `fixtureGitEnv()`.

The existing `inspects index and actual push refs, not unstaged work or HEAD alone` case in the same file is the inspector check: after fixture Git is isolated, that case still fails under the decoy environment until the inspect calls run without inherited redirectors, then it must keep classifying the fixture index.

Focused commands that fail before the change and pass after it:

- `GIT_DIR=<decoy.git> GIT_WORK_TREE=<decoy-work> GIT_INDEX_FILE=<decoy.index> pnpm exec vitest run --config vitest.config.ts test/verify-config.test.ts test/pinValidation.test.ts test/prepareAgentBranch.test.ts test/mirror.test.ts test/finalization.test.ts test/runLoop.test.ts test/agentEvent.test.ts test/agentLanguage.test.ts test/shellGuard.test.ts`
- `GIT_DIR=<decoy.git> GIT_WORK_TREE=<decoy-work> GIT_INDEX_FILE=<decoy.index> pnpm exec vitest run --config vitest.system.config.ts test/hookSync.test.ts test/wipeIssue.test.ts test/install.test.ts test/cli.test.ts test/onboard.test.ts test/bootstrap.test.ts test/agentHookSync.test.ts`
- `GIT_DIR=<decoy.git> GIT_WORK_TREE=<decoy-work> GIT_INDEX_FILE=<decoy.index> pnpm exec vitest run --config vitest.e2e.config.ts test/integration.test.ts`

The implementation commit hook runs `pnpm check:fast`. The implementation push hook runs `pnpm test:e2e` when the outgoing range is workflow-critical. Do not bump the package version.

## Alternatives Rejected

- Isolate only `test/support/workspaceFixture.ts`. File-local helpers in `test/pinValidation.test.ts`, `test/mirror.test.ts`, `test/finalization.test.ts`, and `test/integration.test.ts`, plus raw Git calls in other suites, still inherit the hook environment. The poisoned `test/pinValidation.test.ts` run already failed that way.
- Delete the redirectors from `process.env` in Vitest setup files. That would hide missed subprocesses, and it would also change the ambient environment seen by production hook inspectors and by tests that set those variables on purpose. Subprocess isolation keeps production hook semantics intact.
- Make the production hook inspector hermetic. A real `git commit --only` must classify the temporary index Git exported. Changing that inspector would hide the staged set the hook is supposed to verify.
- Change the product githooks tree or stop using path-limited commits. The issue asks for test isolation so verification no longer depends on how an agent invokes `git commit`.

## Risks and Mitigations

- A remaining raw Git call still inherits the hook environment and recreates the flake. Mitigation: the file list covers every current test Git subprocess found by searching `execFileSync("git"`, `spawnSync("git"`, and `execSync("git"`, plus child environments that copy `process.env` and then run Git or the Git shim. The poisoned focused commands above are the acceptance check.
- `fixtureGitEnv()` strips ambient author identity, which would change attribution commits that currently pass the production hermetic environment. Mitigation: those calls keep using the production helper; fixture helpers reapply the existing Fixture name and email.
- Clearing redirectors around hook inspectors could leak into later assertions if restore is skipped. Mitigation: save and restore in `finally`, matching the existing ambient-redirector case in `test/mirror.test.ts`.
- `inspectOutgoingChanges` uses the hermetic range inspector for ordinary refs and the ambient hook runner only for a first-push merge-base. Mitigation: isolate the environment for the whole inspect call in that one test, which is enough for both paths.

## Conclusion

Isolate temporary test Git repositories by giving every test Git subprocess a hermetic environment derived from the existing production helper, keep real hook index inspection unchanged, and prove the isolation with one focused case plus the same suites under a decoy `GIT_DIR`, `GIT_WORK_TREE`, and `GIT_INDEX_FILE`.
