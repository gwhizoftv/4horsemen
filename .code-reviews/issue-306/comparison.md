# Issue 306 implementation comparison

Bound implementation pins:

- Claude `aac0b3c6ff8dcaa94f90a23827514708ede48acd`
- Codex `0700a04321ce0481571948691469cfbc049efa48`
- Grok `57f8d4913cb81a2fa4301c2bba755b434b39d4a8`

Judged against selected Claude plan `7dbd8650a3b8da70673e40d99f857000e3143545`. Coordinator verification results for these pins were not supplied. No product suite was run for this comparison.

## Comparison

All three pins stay inside the approved five-file map: `test/support/isolateGitEnvironment.ts`, `test/verify-config.test.ts`, `vitest.config.ts`, `vitest.system.config.ts`, and `vitest.e2e.config.ts`. Each creates the one planned setup module, reuses `hermeticGitEnv` from `src/mirror.ts`, and also deletes the five repository-local names that helper keeps: `GIT_SHALLOW_FILE`, `GIT_GRAFT_FILE`, `GIT_IMPLICIT_WORK_TREE`, `GIT_NO_REPLACE_OBJECTS`, and `GIT_REPLACE_REF_BASE`. Fast and system configs load that setup file first and keep `yieldEventLoop.ts`. The e2e config gains a `setupFiles` list with that one entry. Production `src/`, `githooks/`, `inspectStagedChanges`, and `test/support/workspaceFixture.ts` stay unchanged, so a real hook still sees Git's index while Vitest workers start from a cleaned environment.

Each pin adds the planned case `keeps every suite's fixtures off the index of a path-limited commit` to `test/verify-config.test.ts` and imports `vi`. The cases assert that all three suite configs list the setup file, create an outer `makeProduct()`, stub `GIT_INDEX_FILE`, `GIT_DIR`, `GIT_WORK_TREE`, and `GIT_SHALLOW_FILE` to absolute paths in that outer repository, reset the module cache, dynamically import the setup module, assert `GIT_SHALLOW_FILE` is gone, create the inner fixture with `makeProduct("plain", "inner")`, check that the inner tree tracks only `README.md`, check that the outer index bytes are unchanged, and restore stubs and fixtures in `finally`. That is the selected plan's focused coverage. No pin adds extra product files, helper refactors, or production Git-environment changes.

The remaining differences are cosmetic. Claude `aac0b3c6ff8dcaa94f90a23827514708ede48acd` matches the plan's setup-module source and puts the case in a new `test Git isolation` describe. Codex `0700a04321ce0481571948691469cfbc049efa48` uses the same deletion loop with the local name `extraLocalKeys`, places the case in `declared verification`, and writes e2e `setupFiles` before the existing timeouts. Grok `57f8d4913cb81a2fa4301c2bba755b434b39d4a8` matches the plan's setup-module source and normalizes `setupFiles` before the containment assertion. None of those differences changes isolation, suite coverage, or the regression's fail-before / pass-after path.

No implementation finding follows from the bound pins. Each pin solves the issue with the selected setup-file design, reuses the existing hermetic helper and suite configs, and adds only the planned regression.
