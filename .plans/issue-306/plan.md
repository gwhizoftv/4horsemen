# Plan for issue 306: isolate test repositories from the committing hook's Git environment

## Root cause

A commit exports the variable GIT_INDEX_FILE to the pre-commit hook. Its form explains why the same tree fails and then
passes (observed with a printing hook, Git 2.54.0):

| Commit form | GIT_INDEX_FILE in the hook | Effect in a temporary repository |
| -- | -- | -- |
| ordinary staged commit | relative: .git/index | resolves to that repository's own index in an ordinary clone |
| path-limited commit (--only) | absolute: the clone's .git/next-index-PID.lock | every inheriting Git process uses the agent's index |

Reproduced at baseline de44f747f109a51efed085d7378d1087e023b90a by running the suites with GIT_INDEX_FILE set to the
absolute path of a copied index: 57 of 1009 fast tests and 115 of 367 system tests failed, across 19 test files.

## Exact File List to be changed or deleted

- `vitest.config.ts`: put the new setup file first in the setupFiles list.
- `vitest.system.config.ts`: the same.
- `vitest.e2e.config.ts`: add a setupFiles list with that one entry. This suite has none today and runs from the pre-push
  hook.
- `test/verify-config.test.ts`: add one regression test (see Tests) and import vi from vitest.

No files are deleted.

## Exact file list to be created

- `test/support/isolateGitEnvironment.ts`: a setup module that cleans the worker's environment when it is evaluated.

```ts
import { hermeticGitEnv } from "../../src/mirror.js";

/** Repository-local names from git rev-parse --local-env-vars that hermeticGitEnv keeps. */
const historyRedirectors = ["GIT_SHALLOW_FILE", "GIT_GRAFT_FILE", "GIT_IMPLICIT_WORK_TREE", "GIT_NO_REPLACE_OBJECTS", "GIT_REPLACE_REF_BASE"];

// Hooks export the committing repository's Git variables; no fixture may inherit them.
const hermetic = hermeticGitEnv();
for (const key of Object.keys(process.env)) {
  if (!(key in hermetic) || historyRedirectors.includes(key)) delete process.env[key];
}
```

Vitest evaluates setup files in the worker before each test file, so later subprocesses, shell launchers and in-process
hook inspection all start from a clean environment.

## Reuse and Scope

- Reuse `hermeticGitEnv` in `src/mirror.ts` unchanged. It already covers the three variables the issue names and the other
  common redirectors. Only the five repository-local names it keeps are listed in the new file, so the production list is
  not copied.
- Reuse the setupFiles mechanism that already loads `test/support/yieldEventLoop.ts`.
- Reuse `makeProduct` and `git` from `test/support/workspaceFixture.ts` unchanged, and the three suite configs that the
  regression's test file already imports.
- The one new file is justified because the cleanup must run in all three suites. `test/support/yieldEventLoop.ts` has a
  different purpose, and the e2e suite does not load it.
- This is a shared fixture, as the issue recommends, placed one level above `test/support/workspaceFixture.ts`. Many
  failing files never use that helper: they have local wrappers or direct Git calls (`test/mirror.test.ts`,
  `test/finalization.test.ts`, `test/pinValidation.test.ts`, `test/runLoop.test.ts`, `test/cli.test.ts`,
  `test/bootstrap.test.ts`), or they run hooks and shell launchers.
- Unchanged: everything in `src/` and `githooks/`, verification requirements and the coordinator workflow. In particular,
  `src/changeClassification.ts` must keep honouring the real hook's index, because that is how a path-limited commit is
  classified.
- Leave the local scrub in `test/wipeIssue.test.ts` alone. It becomes redundant but is harmless.

## Tests

Add one case to the existing `test/verify-config.test.ts`: "keeps every suite's fixtures off the index of a path-limited
commit". It:

1. asserts that all three suite configs list the setup file, so no suite can silently lose it;
2. creates an outer product with the default makeProduct() and records the bytes of its index;
3. stubs GIT_INDEX_FILE, GIT_DIR, GIT_WORK_TREE and GIT_SHALLOW_FILE with absolute paths into the outer repository;
4. resets the module cache and dynamically imports the setup module, so the test exercises evaluation of the module, as
   Vitest does, rather than an exported function;
5. asserts that GIT_SHALLOW_FILE is gone, then creates the inner fixture with makeProduct("plain", "inner"). The shared
   helpers and the raw bare init in that function add no cleaning of their own, so they expose a leak;
6. asserts that the inner repository tracks only its README and that the outer index is byte-identical;
7. restores the stubs and removes both fixtures in a finally block.

Results from a prototype in a disposable clone, not committed here:

| Check | Result |
| -- | -- |
| New case, setup module intact | passes |
| New case, deletion disabled in the setup module | fails |
| New case, the five extra names omitted | fails |
| Fast suite, absolute inherited index | 1010 of 1010 pass (57 of 1009 failed before) |
| System suite, absolute inherited index, run in three parts | 367 of 367 pass (115 failed before) |
| E2e suite, absolute inherited index | 2 of 2 pass (no baseline run taken) |
| Inherited index checksum after each run | unchanged |
| Typecheck and lint | pass |

Implementation validation: run "pnpm exec vitest run --config vitest.config.ts" on the regression's file while developing.
Then commit the product change with "git commit --only" and the five files (git add the new file first), which exercises
the reported path through the real hook and its "pnpm check:fast". The pre-push hook owns "pnpm test:e2e", and the
coordinator owns the final "pnpm check".

## Alternatives Rejected

- **Clean only the shared workspace fixture.** This misses direct Git calls, local wrappers, hooks and launchers, so
  path-limited commits would still fail.
- **Edit every Git call in the tests.** This is a large diff, and the next direct call would bring the failure back.
- **Clear the variables in the production hooks or verification runner.** The issue excludes production hook changes, and
  classification needs the real index.
- **Extend the production filter with the five extra names.** This would change production behaviour for a test-only
  problem.
- **Tell agents not to use path-limited commits.** This leaves the tests dependent on how a commit is invoked.
- **Delete only the three named variables.** Git exports others, and "git -c" passes GIT_CONFIG_PARAMETERS. The existing
  helper covers these without another list.

## Risks and Mitigations

- **A test needs an ambient Git variable.** The cleanup runs once, before the test file loads. Tests that set variables
  themselves still work, and they passed in the prototype.
- **Ambient identity and GIT_CONFIG overrides are also dropped.** A developer who supplies identity only through the
  environment would need Git config for any fixture that sets none. This matches how the production Git helpers behave.
- **The setup file loads the production mirror module before each test file.** A future module mock of it or its imports
  could be affected. The only current module mock is of the Grok sandbox in the CLI tests, and that suite passed.
- **Resetting the module cache could affect other cases in the same file.** Their static imports are already bound, and
  the whole file passed.
- **Git may add repository-local variables later.** The five names come from Git's own list in 2.54.0, and the comment
  records that source.

## Conclusion

One small setup file, three config entries and one regression test make every suite independent of how the commit was
invoked. Production code, hooks and verification requirements do not change.

## Review Dispositions

### Reviews

- Codex review 2a4c43f10e65b7c6eafc50f1a8207f6812c9f12b:
  - Claude finding 1, file scope: incorporated. Incidental paths now appear only in Reuse and Scope or without code spans.
    The coordinator's path extractor returns exactly the five intended files.
  - Claude finding 2, inner fixture: incorporated in Tests, step 5.
  - Both peer plans, GIT_SHALLOW_FILE: incorporated in the setup module and in Tests, steps 3 and 5.
  - Its findings on the Grok plan do not apply here. Its in-process hook inspection concern is met, because the worker
    environment is cleaned before test modules load.
- Grok review c617184fba8b3c199039ba4c633ec7c437b918a8:
  - It found no blocking failure in this plan. Its observation that the case mainly proves the exported function is
    incorporated: Tests, step 4 evaluates the module, and the function export is gone.
  - Finding 1 (bare origin working directory) concerns the Codex plan. This plan does not edit makeProduct.
  - Finding 2 (missed Git launches) concerns the Grok plan. The worker-level cleanup covers those launches.
- Claude review dc49385cbd0e31d9c3d2e3876a658d08c94e578f:
  - Finding 1, the test does not prove the setup file works: incorporated in Tests, step 4.
  - Findings 2 to 5 concern the other plans. This plan already reuses the production filter and a setup file.

### Required changes

- [ballot:codex#1] Not applicable. It corrects a makeProduct edit that only the Codex plan proposed. Boundary: this plan
  leaves the workspace fixture unchanged, so its bare init keeps its current working directory and arguments.
- [ballot:codex#2] Incorporated in Tests, steps 3 to 7. The shared helpers here do not clean their own copies, and
  makeProduct also runs a raw bare init, so no separate raw Git call is needed to reveal a leak.
- [ballot:claude#1] Incorporated in the file lists and by moving incidental paths. The extracted set was checked.
- [ballot:claude#2] Incorporated in Tests, step 4. The prototype case fails when the module stops deleting variables.
- [ballot:claude#3] Incorporated in Tests, step 5.
- [ballot:grok#1] Incorporated, the same change as the first Claude item.
- [ballot:grok#2] Incorporated in Tests, step 5.
- [ballot:grok#3] Incorporated in Tests, step 4.
- [ballot:grok#4] Incorporated. The setup module deletes all five names, and the test checks GIT_SHALLOW_FILE as the
  representative of that list.
