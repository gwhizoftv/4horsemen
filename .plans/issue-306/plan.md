# Plan for issue 306: isolate test repositories from the committing hook's Git environment

## Root cause

`git commit` exports `GIT_INDEX_FILE` to the pre-commit hook. Its form explains why the same tree fails and then passes
(observed with a printing hook, Git 2.54.0):

| Commit form | `GIT_INDEX_FILE` in the hook | Effect in a temporary repository |
| -- | -- | -- |
| staged `git commit` | `.git/index` (relative) | resolves to that repository's own index in an ordinary clone |
| `git commit --only <path>` | `<clone>/.git/next-index-<pid>.lock` (absolute) | every inheriting Git process uses the agent's index |

Reproduced at baseline `de44f747f109a51efed085d7378d1087e023b90a` by running the suites with `GIT_INDEX_FILE` set to the
absolute path of a copied index: 57 of 1009 fast tests and 115 of 367 system tests failed, across 19 test files.

## Exact File List to be changed or deleted

- `vitest.config.ts`: put `./test/support/isolateGitEnvironment.ts` first in `setupFiles`.
- `vitest.system.config.ts`: the same.
- `vitest.e2e.config.ts`: add `setupFiles` with that one entry. This suite has none today and runs from the pre-push hook.
- `test/verify-config.test.ts`: add one regression test (see Tests) and import `vi` and `isolateGitEnvironment`.

No files are deleted.

## Exact file list to be created

- `test/support/isolateGitEnvironment.ts`:

```ts
import { hermeticGitEnv } from "../../src/mirror.js";

/** Hooks export the committing repository's Git variables; no fixture may inherit them. */
export const isolateGitEnvironment = (env: NodeJS.ProcessEnv = process.env): void => {
  const hermetic = hermeticGitEnv(env);
  for (const key of Object.keys(env)) if (!(key in hermetic)) delete env[key];
};

isolateGitEnvironment();
```

Vitest runs setup files in the worker before each test file, so later subprocesses inherit a clean `process.env`.

## Reuse and Scope

- Reuse `hermeticGitEnv` in `src/mirror.ts` unchanged. It already lists the repository redirectors, including the three
  the issue names, so the tests do not gain another list to maintain.
- Reuse the `setupFiles` mechanism that already loads `test/support/yieldEventLoop.ts`.
- Reuse `makeProduct` and `git` from `test/support/workspaceFixture.ts`, and the three suite configs that
  `test/verify-config.test.ts` already imports.
- The one new file is justified because the scrub must run in all three suites. `yieldEventLoop.ts` has a different
  purpose, and the e2e suite does not load it.
- This is a shared fixture, as the issue recommends, placed one level above `workspaceFixture.ts`. Many failing files
  never use that helper's `git`: they have local wrappers or direct `execFileSync("git", ...)` calls (`mirror`,
  `finalization`, `pinValidation`, `runLoop`, `cli`, `bootstrap`). Others run hooks or shell launchers.
- Unchanged: everything in `src/`, `githooks/`, verification requirements and the coordinator workflow. In particular,
  `hookGit` in `src/changeClassification.ts` must keep honouring `GIT_INDEX_FILE`, because that is how the real hook
  classifies a path-limited commit.
- Leave the existing local scrub in `test/wipeIssue.test.ts` alone. It becomes redundant but is harmless.

## Tests

Add one case to the existing `test/verify-config.test.ts`: "keeps every suite's fixtures off the index of a path-limited
commit". It:

1. asserts that all three suite configs load `./test/support/isolateGitEnvironment.ts`, so no suite can lose the scrub;
2. creates an outer product with `makeProduct()`, then uses `vi.stubEnv` to point `GIT_INDEX_FILE`, `GIT_DIR` and
   `GIT_WORK_TREE` at it by absolute path;
3. calls `isolateGitEnvironment()`, creates a second product, and asserts that it tracks only its own `README.md` and that
   the outer index is byte-identical;
4. restores the environment with `vi.unstubAllEnvs()` and removes both fixtures in `finally`.

Results from a prototype in a disposable clone, not committed here:

| Check | Result |
| -- | -- |
| New case with the deletion disabled | fails: `git commit -qm initial` in the inner fixture |
| `test/verify-config.test.ts` with the fix | 66 of 66 pass |
| Typecheck of `test/tsconfig.json`; lint of changed test files | pass |
| Fast suite, absolute inherited index | 1009 of 1009 pass (57 failed before) |
| System suite, absolute inherited index | 367 of 367 pass (115 failed before) |
| E2e suite, absolute inherited index | 2 of 2 pass (no baseline run taken) |
| Inherited index checksum after each suite | unchanged |

The three suite runs preceded the new case, so they cover the setup file and config changes only.

Implementation validation: run `pnpm exec vitest run --config vitest.config.ts test/verify-config.test.ts` while
developing. Then commit the product change with `git commit --only <files>` (`git add` the new file first), which
exercises the reported path through the real hook and its `pnpm check:fast`. The pre-push hook runs `pnpm test:e2e`.
The coordinator owns the final `pnpm check`.

## Alternatives Rejected

- **Scrub only in `test/support/workspaceFixture.ts`.** This misses the direct Git calls, local wrappers, hooks and
  launchers listed above, so path-limited commits would still fail.
- **Edit every Git call in the tests.** This is a large diff, and the next direct call would bring the failure back.
- **Unset the variables in `githooks/` or the verification runner.** The issue excludes production hook changes, and
  classification needs the real index.
- **Tell agents not to use `git commit --only`.** This leaves the tests dependent on how a commit is invoked.
- **Delete only the three named variables.** Git also exports others, such as `GIT_PREFIX`, and `git -c` passes
  `GIT_CONFIG_PARAMETERS`. The existing helper covers these with less code.

## Risks and Mitigations

- **A test needs an ambient Git variable.** The scrub runs once, before the test file loads. Tests that set variables
  themselves, such as `test/mirror.test.ts` and `test/ballotPublication.test.ts`, still work and passed in the prototype.
- **Ambient identity and `GIT_CONFIG_*` overrides are also dropped.** A developer who supplies identity only through the
  environment would need Git config for any fixture that sets none. This matches how the production Git helpers behave.
- **The setup file loads `src/mirror.ts` before each test file.** A future `vi.mock` of that module or its imports could
  be affected. The only current module mock is `src/grokSandbox.ts` in `test/cli.test.ts`, and that suite passed.
- **The scrub hides a production bug in Git environment handling.** Tests of that behaviour set the variables
  explicitly, and those tests are unchanged.

## Conclusion

One small setup file, three config entries and one regression test make every suite independent of how the commit was
invoked. Production code, hooks and verification requirements do not change.
