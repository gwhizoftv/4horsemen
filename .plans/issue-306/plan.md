# Issue 306 — Isolate temporary Git repositories during verification

With `git commit --only`, the verifying hook inherits a temporary index. A fixture that runs Git in another directory can still read or write that index. Isolate the test processes while preserving the index the outer hook needs to classify the commit.

## Exact File List to be changed or deleted

- `test/support/workspaceFixture.ts` — share one function that clears repository variables from a supplied environment. Use it on a fresh copy for both Git helpers and route the bare origin initialization through the same helper.
- `vitest.config.ts` and `vitest.system.config.ts` — add the Git setup file to both existing setup lists. Keep the event-loop setup in each.
- `vitest.e2e.config.ts` — register the same Git setup for the integration canary.
- `test/verify-config.test.ts` — cover fixture isolation and extend the existing suite configuration check.

No deletions.

## Exact file list to be created

- `test/support/isolateGit.ts` — a Vitest setup entry that calls the shared clearing function on the worker environment before test modules load. A separate entry reaches suites that never import the fixture and keeps the environment change explicit. It also avoids adding the fast and system suites' scheduling hook to e2e.

## Reuse and Scope

1. In the shared fixture, define a small synchronous function on `NodeJS.ProcessEnv`. Delete the repository-local names reported by `git rev-parse --local-env-vars` using a static list so no Git process runs during setup. Include `GIT_INDEX_FILE`, `GIT_DIR`, `GIT_WORK_TREE`, `GIT_COMMON_DIR`, object and alternate object directories, prefix, implicit work tree, graft, shallow and replacement settings, and local configuration overrides including numbered key/value pairs. Cover namespace, quarantine and discovery redirectors as well. Preserve unrelated environment entries, including PATH, HOME, tool overrides and coordination variables.
2. Factor the duplicated environment construction in `git` and `tryGit` into one private factory. Clean a new copy of the current environment at each call, then apply the four existing Fixture author and committer fields. Preserve cwd, arguments, encoding, trimming, throwing and `GitAttempt` results. Use `git` with the existing absolute origin path for the raw bare init in `makeProduct`. Keep `ProductFixture` and cleanup unchanged.
3. Use the same removal function once at setup-file evaluation in each Vitest worker. This protects direct Git calls such as `fixture` in `test/pinValidation.test.ts`, `repository` in `test/mirror.test.ts`, the index update in `test/agentHookSync.test.ts`, and seed, origin and clone setup in `test/integration.test.ts`. It also protects subprocesses launched through shell scripts. Tests can still set deliberate overrides after setup, as the mirror and shell guard tests do. No per-test reset or child-process interception.

Keep the existing `beforeEach` in `test/support/yieldEventLoop.ts`, test partition, timeouts, concurrency, verification commands and hook behavior. The production `hermeticGitEnv` in `src/mirror.ts` also changes identity, prompt and global config settings. Applying it across the worker would change unrelated tests. Leave it and `inspectStagedChanges` in `src/changeClassification.ts` untouched. No dependency or production changes.

## Tests

Use `test/verify-config.test.ts` for both checks.

- Add one regression alongside the existing staged-index coverage. Create a plain product with `makeProduct` and a separate disposable outer repository with a staged sentinel. Save the outer index bytes and HEAD. Temporarily set the three issue variables to the outer index, Git directory and work tree **after** setup. Stage a fixture-only file with `git` and commit it with `tryGit`. Assert success and that the caller still has its overrides. Restore the environment in a finally block, then verify the file and Fixture identity in the product commit and byte-identical outer index and unchanged outer HEAD. Always clean up both repositories. On the baseline the add targets the wrong work tree or the commit uses the wrong index.
- Extend the disjoint test partition check using its existing `fastConfig`, `systemConfig` and `e2eConfig` imports. Require the isolation entry in every suite. All three lack it on the baseline.

Run `pnpm test:fast test/verify-config.test.ts`. For direct-call coverage, run `pnpm test:fast test/pinValidation.test.ts` and `pnpm test:system test/agentHookSync.test.ts -t "finds a case alias"` with an absolute `GIT_INDEX_FILE` pointing at a disposable invalid index outside the checkout. Verify the sentinel bytes remain unchanged. These existing cases stage real objects and expose a leaked index even when both shared helpers work. Leave mandatory hook checks and coordinator verification, including the full `pnpm check` gate, to their configured owners.

## Alternatives Rejected

Changing only the shared helpers leaves raw Git and shell launches exposed. Converting every call site would duplicate policy across suites and risk changing stdin, output or failure handling. Clearing variables in production hooks could make partial commits verify the wrong files. Retrying a failed check leaves the outer index exposed on the first attempt.

## Risks and Mitigations

Limit in-place deletion to the Vitest worker at startup. Git started inside a fixture can then establish its own hook environment normally. Use copies at the helper boundary so later overrides cannot redirect fixture operations or disappear from the calling test. Keep the key list scoped to repository state and document its Git source for future maintenance. Use only disposable paths in regression checks to protect the developer's actual checkout.

## Conclusion

The same fixtures should stage and commit the same files under path-limited and ordinary commits. Success requires a correct fixture commit, an untouched outer repository and coverage of all three test suites with the existing verification policy.
