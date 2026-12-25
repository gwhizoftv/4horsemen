# Issue 306 plan review

Bound plans:

- Codex `808f5e3b81e19139d046662b98df7dfcb43e84e1` at `.plans/issue-306/plan.md`
- Grok `acbd1a8c4273bc9162a5e24b1503d097e1ae8722` at `.plans/issue-306/plan.md`
- Claude `fec2bb9459263df03aff2205afd5da777c4d634c` at `.plans/issue-306/plan.md`

Reviewed against issue 306: temporary test repositories must not inherit `GIT_INDEX_FILE`, `GIT_DIR`, or `GIT_WORK_TREE` from a path-limited commit. Production hooks, verification requirements, and coordinator workflow stay unchanged. Shared test isolation is the requested fix. Existing production hermetic Git helpers already strip those redirectors. `inspectStagedChanges` in `src/changeClassification.ts` still has to see the real hook index.

## Findings

### Codex plan `808f5e3b81e19139d046662b98df7dfcb43e84e1`

The plan stays inside the issue: test helpers, Vitest setup, and one focused suite. It justifies `test/support/isolateGit.ts` because several failing suites never import the fixture helper. The proposed regression sets the three issue variables after setup and checks that the outer index is unchanged. That is a focused fail-before / pass-after case. Helper copies plus a worker setup file also cover raw Git calls and `inspectStagedChanges`, which reads `process.env`.

The plan does not reuse `hermeticGitEnv` in `src/mirror.ts`. It writes a second repository-variable list instead. That is weaker reuse, but the specified list is the Git local-env set plus the extra redirectors the issue needs, so it can still isolate the named variables.

**Finding 1.** Plan claim: Exact File List and Reuse step 2 say to route the bare origin initialization in `makeProduct` through the same `git` helper, and to "use `git` with the existing absolute origin path."

Rule: `git` in `test/support/workspaceFixture.ts` passes its first argument as `cwd` to `execFileSync`. That directory must already exist. `makeProduct` currently creates the bare origin with `git init --bare <originPath>` before that path exists.

Failure: followed as written, `git(originPath, "init", "-q", "--bare")` makes `execFileSync` fail because `cwd` does not exist. Every suite that calls `makeProduct` then fails even when no hook variables are set.

Smallest correction: keep a Git subprocess whose environment is the shared scrubbed copy, set `cwd` to the already-created workspace root, and pass `originPath` only as the `init --bare` argument.

### Claude plan `fec2bb9459263df03aff2205afd5da777c4d634c`

The plan stays inside the issue. It reuses `hermeticGitEnv` unchanged, reuses the existing `setupFiles` mechanism, and justifies one new file because the scrub must run in the fast, system, and e2e suites. Production `src/`, hooks, and `inspectStagedChanges` stay unchanged. Clearing the worker environment once before each test file makes later Git subprocesses, shell launchers, and in-process hook inspectors use the fixture repository. Tests that set redirectors themselves still can.

The new case checks that all three configs load the setup file, then stubs the three issue variables, calls `isolateGitEnvironment()`, and builds a second product. With the setup file written as specified, the suite isolation holds. The case mainly proves the exported function, because it scrubs again after stubbing. The config assertion is what proves the setup file is registered. Followed as written, that combination is enough to implement.

No blocking failure follows from implementing this plan as written.

### Grok plan `acbd1a8c4273bc9162a5e24b1503d097e1ae8722`

The plan stays inside the issue and reuses `hermeticGitEnv` through a fixture wrapper that restores the existing Fixture identity. It creates no product file. The new `makeProduct` case fails on the current helper with `fatal: this operation must be run in a work tree` and is focused. The plan also notices that `inspectStagedChanges` inherits `process.env`, which a helper-only change would leave broken.

**Finding 2.** Plan claim: Exact File List and Risks say isolation is done by editing every current test Git subprocess, and the completeness check is a search for `execFileSync("git"`, `spawnSync("git"`, and `execSync("git"`. Alternatives Rejected refuses a Vitest setup scrub.

Rule: every Git subprocess a test uses for a temporary repository must drop inherited repository redirectors. A completeness check that misses a live Git launch leaves that launch on the hook index.

Failure: `test/cli.test.ts` `resolvableStartGit` runs `execFileSync(command, args, { cwd, encoding: "utf8" })` when `argv[0]` is `git`. That call does not match the literal `"git"` search, and it passes no `env`, so it inherits `process.env`. Under a path-limited commit, Git in the fixture `cwd` is redirected by the hook `GIT_DIR` and `GIT_INDEX_FILE`. The start-path tests then fail or read the agent repository. The same gap remains for any later raw Git call, because the plan rejects worker-level isolation.

Smallest correction: inventory Git launches whose command is a variable or a shell string, pass the fixture environment on `resolvableStartGit`, and either add a worker setup scrub or keep an explicit inventory that includes those non-literal launches.

## Conclusion

Claude's plan `fec2bb9459263df03aff2205afd5da777c4d634c` is implementable as written. It reuses the existing hermetic environment helper, covers suites that never import the fixture, and leaves production hook index inspection unchanged.

Codex's plan `808f5e3b81e19139d046662b98df7dfcb43e84e1` needs the bare-origin `cwd` correction before implementation.

Grok's plan `acbd1a8c4273bc9162a5e24b1503d097e1ae8722` needs a complete Git-launch inventory, including `resolvableStartGit`, before implementation.
