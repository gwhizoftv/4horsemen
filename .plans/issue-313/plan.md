# Issue 313 — Count and remove unused Git fixtures

Audit the 58 test files at baseline fcd7080380ea070a89f844027c6661165beef351 before changing setup. The shared product factory alone accounts for **220 expected creations in 206 expanded cases**. In the proposed migration, 17 setups need only directories, 152 can use local Git without a bare origin, and 51 keep a real remote. These estimates come from reading the source and assume one successful pass.

## Exact File List to be changed or deleted

No deletions. Extend the existing helpers in `test/support/workspaceFixture.ts` and the per-test registration and installer wrappers in `test/support/installFixture.ts`.

The table gives the exact migration scope for the shared product family. Numbers in the last column identify **baseline fixture call lines**, including all rows of a named table test. The two numeric columns count full product setups before and after. Retain real origins for the listed remote interactions. Where a test still installs, keep the actual installation and agent clones.

| File | Before | Planned | Change |
| --- | ---: | ---: | --- |
| `test/hookSync.test.ts` | 39 | 24 | Use a directory for the selector digest at 568. Use local tracking refs for single-install hook, commit and drift checks at 97, 134, 144, 175, 208, 231, 241, 252, 299, 550, 558, 598 and 615. Keep push and reinstall paths on real remotes. |
| `test/doctor.test.ts` | 30 | 0 | Seed tracking refs for the installed helper and stale vendor stamp. Keep the same origin URLs, genuine vendoring, clone damage and diagnostics. |
| `test/onboard.test.ts` | 17 | 1 | Keep the happy-path product at 288 for the independent human clone. Give the outside home at 293 a separate directory and the unregistered worktree at 370 a local repo. Other products need local commits, tracking refs and their existing GitHub URLs. |
| `test/install.clones.test.ts` | 12 | 6 | Use local tracking at 14, 42, 132 and 215, and a local worktree for SSH refusal at 255. Retain the human, wiring, pushed aliases, divergence and credential repair cases. |
| `test/install.configuration.test.ts` | 21 | 8 | Use local products for dry-run and invalid branches at 25 and 47, tracking refs at 36, 58, 88, 96, 104, 114, 125 and 219. Keep actual fetches for clean-base reinstalls and fast-forward coverage. |
| `test/install.uninstall.test.ts` | 13 | 0 | Use tracking refs for all initial installs including the second named product. Keep real indexes, hooks, dirty clones, ownership and shared-runtime layouts. |
| `test/install.mailbox.test.ts` | 11 | 4 | Directory for the embedded settings script at 245. Use tracking refs at 18, 67, 144, 292 and 302. Use a separate local product for the rejected claim at 293. Keep the reinstall and existing Cursor/Grok clone paths. |
| `test/install.launchers.test.ts` | 14 | 2 | Directory with a child working directory for fake Git at 23. Keep reinstallation at 201 and 218. Use tracking refs for the remaining real launcher and shim installs. |
| `test/install.terminalProfiles.test.ts` | 4 | 2 | Replace the full setup at 116 with one directory for fake tools, preferences and recorded arguments. Use tracking refs at 187. Keep both reinstall tests. |
| `test/install.setup.test.ts` | 21 | 1 | Directories for pnpm at 12, external homes at 72 and 173, trust layouts at 142, 171 and 208. Local Git config at 160. Local worktrees for preflight at 221, 231, 237 and 244. Use tracking refs at 41, 107 and 252. Keep the repeated install at 70. |
| `test/shellGuard.test.ts` | 11 | 0 | Keep the real wrapper. Use a directory at 193, local index/config or worktree at 27, 40 and 109, and committed plain repositories for log and pinned reads. Supply the probe's origin string without creating a remote. |
| `test/vendor.test.ts` | 2 | 1 | Use tracking for the tracked-hook refusal at 81. Keep the push and fresh human clone at 58. |
| `test/verify-config.test.ts` | 4 | 1 | Use an index for the tracked prose proposal at 237 and two independent local repositories with real indexes for isolation at 726 and 738. Keep the actual fetch and outgoing-ref case at 468. |
| `test/cli.test.ts` | 18 | 1 | Use local tracking for installedWorkspace, local history for adopted commands at 3136. Preserve the independent product, remote and clone refs at 1268. |
| `test/workspace.test.ts` | 3 | 0 | Use independent initialized worktrees for the owner locator, symlink and two same-name products. |
| Total | 220 | 51 | Reconcile these estimates against the completed audit. |

Additional changes outside those factory counts follow.

- `test/prepareAgentBranch.test.ts` — Share the two-commit instruction history. For the known-local baseline, rejoin and dirty refusal tests through line 207, prepare that history in the target worktree directly with main at v1 and the v2 object available. Keep seedClone for the missing-baseline fetch at 148 and for publication, refresh, reset and offline behavior.
- `test/runLoop.verification.test.ts` — Use the existing runtime fixture and distinct valid test pins for local candidate bypass at 287. Retain the real loop, recorded calls and comparison evidence. Keep real mirrors for range checks and finalization.
- `test/verificationRunner.test.ts` — Give the partial Node pin case at 208 only a directory with the seed, fake binaries and NVM layout. Keep Git for actual verification worktrees and receipt identities.
- `test/bootstrap.test.ts` — Split tool and home setup from source seeding. The three missing-tool and two failed tmux offer rows stop before cloning. Pass a private absent source path and retain the real script, failure messages and absent-install assertions.
- In the CLI file above, omit the extra issue-branch init and empty commit for the nine Grok host failures that exit at compatibility checking. Keep the repository for stale-launcher and successful rows, and for real branch, credential and sandbox checks.
- `src/steps.ts` and `templates/product/AGENTS.protocol.md` — Add the testing instruction to BUILD_DISCIPLINE_NOTE and the protocol's Implementation discipline section. Extend the existing rendering assertions in `test/agentLanguage.test.ts`.

## Exact file list to be created

- `docs/issue-313-fixture-audit.md` — The requested inventory and before/after counts need to survive removal of coordination artifacts. Keep the dated baseline and decisions together, following the existing issue analysis documents. No new support module, dependency, test suite or benchmark infrastructure.

## Reuse and Scope

### 1. Establish the inventory

Enumerate the files under `test/` in the fast, system and e2e Vitest configs, recording the files with zero real creations too. Trace test bodies, hooks, tables, loops and indirect calls through the five support modules, local wrappers and invoked code. Start with `rg -n 'makeProduct|installFixture|\b(init|clone|worktree)\b|BareMirror|initializeEffects' test -g '*.ts'`. Follow aliases and shell setup through to actual creation. Confirm control flow against the installer, launcher, bootstrap and run loop. A directory called clone, an injected command runner or a reference to the existing checkout does not establish a new repository.

Give each creating case an identifiable file and test title, fixture chain, current and minimum setup, multiplicity, Keep/Reduce/Investigate decision, dependency or uncertainty, and outcome. Group only identical decisions with all member tests identifiable. Split multiple setups in one test when their needs differ. Record any unresolved dependency with a specific check and retain its coverage. Derive per-file and overall totals for cases, setups, avoidable setups and physical worktrees, origins, mirrors and clones removed or retained. Separate linked worktrees from new repositories. Never add a wrapper and its callee as separate setups. Count table rows and repeated allocations, stating conditional/platform assumptions and excluding retries. Separate new regression coverage from the like-for-like comparison.

Reproduce the table by counting calls inside test bodies to `makeProduct`, installer `product`, onboarding and vendor `product`, doctor and hook `installed`, CLI `installedWorkspace`, and shell guard `fixture`. This gives 187 call sites in 173 declarations before expanding rows, including five vendors. Count direct setup separately, including `runtimeFixture`, `wireClone`, `seedClone`, `initClone`, `gateFixture`, `editingFixture`, mirror `repository` and bootstrap `fixture`. Check the local identity/index tests, pin and finalization history, ballot publication, bound worktrees, verification, wipe, mirror and integration tests individually. Retain actual Git where branch, index, fetch, attribution, cross-clone isolation or worktree semantics are the assertion. The shared `runLoopFixture.fixture` and `safetyFixture` already support runtime-only tests.

### 2. Extract only the levels in use

- In workspaceFixture, extract `makeTempDirectory` with a unique `mkdtempSync` root and cleanup. It performs no Git, build or installation. Create only necessary subdirectories at each caller. A separate home must stay outside the product parent, including after canonicalization.
- Extract `makeGitRepo` for a child worktree initialized on main with no remote. Layer `makeLocalProduct(kind, name)` on it for committed fixtures, reusing `git`, `ProductKind`, identity, Go/plain files, initial commit and separate runtime layout. Keep `makeProduct` and `ProductFixture` as the real bare-origin extension with the existing push, name and tracking semantics. Only that type promises an existing `originPath`. Use shared structural fields for local consumers and cleanup-only registries.
- For installs using only a cached tip, let `seedTrackingRef` configure the local origin URL and write `refs/remotes/origin/main` from the intended commit via `git update-ref`. Use a private local path for unused URLs and preserve existing explicit overrides. Set the tip **after** onboarding's additional files are committed and **before** intentional local divergence. Keep the explicit release refs. This exercises the real local clone and checkout path in `ensureAgentClone`. Keep a reachable remote for actual transport, origin inspection and independent cloning. In particular, `syncAgentClone` fetches on a clean shared branch during reinstall. Check the effective URL, including any existing GitHub URL substitution, before removing a bare repository.
- Keep `product` for full installs. Add named lighter choices in installFixture using the same `fixtures` and `afterEach`, with `vi.unstubAllEnvs` intact. Make `installOnce` and `uninstallOnce` accept just the paths they consume. Preflight needs a real worktree, an explicit local origin where validated and committed main where branch validation runs. Keep `ensureBuilt` where installation, hooks or setup execute built code. Preserve `repoRoot`, `silence`, `writeDeclaration`, `declaredChecks`, `passingVerify` and `tryGit`. Reuse each suite's current setup and teardown, sharing the installation body between local and remote variants. No shared mutable checkout or new config factory.

### 3. Migrate in cost order and publish the guidance

Start with hookSync, doctor, onboard and prepareAgentBranch. The existing Vitest results cache lists roughly 90, 88, 88 and 76 seconds for those files. Treat this as historical prioritization only. It also contains obsolete unsplit suites. Use current complete file timings when available, then work down through the remaining reductions. Record the ordering source in the inventory. Preserve existing test names, assertions, isolation, process boundaries, suite assignment and scheduling.

Add this instruction verbatim to the two automated workflow surfaces above.

> Use the least expensive test fixture that exercises the behavior under test. Create real Git repositories, remotes and agent clones only when the behavior being tested depends on them. Preserve realistic integration coverage.

`renderAgentsProtocolBlock` reads the shipped protocol and the action renderer uses the shared build instructions. Keep the clone-local `AGENTS.md`, its index flags, product runtime logic and hooks untouched.

## Tests

Extend existing tests without adding another full fixture.

1. In `test/install.terminalProfiles.test.ts`, check that the command-handling fixture starts empty before creating profile-bin. The current workspace contains a product and bare origin. Preserve all fake commands, environment restoration, large plist, error and argument assertions.
2. In `test/workspace.test.ts`, assert the owner-locator worktree has no configured origin using localConfigGet. In the healthy installation case of `test/doctor.test.ts`, check the local tracking tip matches the initial product commit and the former bare path is absent. The original setup creates that remote in both suites. Retain the real human-clone and push/fetch assertions elsewhere as positive controls.
3. In `test/agentLanguage.test.ts`, extend the existing architecture guidance test using renderEveryStep and renderAgentsProtocolBlock. Assert the full instruction once in plan, plan revision, implementation and revision actions and the protocol, normalizing whitespace. It is absent today. Keep the existing preservation and vocabulary checks.

During implementation, exercise the changed suites in batches using the declared configs. The following commands cover the file map.

```sh
pnpm exec vitest run --config vitest.system.config.ts test/hookSync.test.ts test/onboard.test.ts
pnpm exec vitest run --config vitest.config.ts test/doctor.test.ts test/prepareAgentBranch.test.ts test/runLoop.verification.test.ts test/verificationRunner.test.ts
pnpm exec vitest run --config vitest.system.config.ts test/install.*.test.ts test/bootstrap.test.ts test/workspace.test.ts test/cli.test.ts
pnpm exec vitest run --config vitest.config.ts test/shellGuard.test.ts test/vendor.test.ts test/verify-config.test.ts test/agentLanguage.test.ts
```

Recount allocations from the migrated paths and confirm all previous cases still execute under the same conditions. Check for unexpected fetch failures and leftover fixture paths. Treat durations as supporting observations only. Respect hook and coordinator ownership of mandatory checks. The project commands are `pnpm check:fast` for lint, typecheck, fast and system suites and `pnpm check` for build, those checks and e2e. Do not duplicate the hook's checks before committing.

## Alternatives Rejected

A count of helper definitions misses repeated allocations and direct Git setup. A shared cached repository would couple tests that edit refs, damage indexes and remove clones. Replacing Git or the installer with mocks would lose the behavior that the integration tests cover. Permanent tracing, timing thresholds and new fixture libraries add maintenance beyond this audit.

## Risks and Mitigations

- A missing origin could make a negative test pass for the wrong reason. Preserve exact diagnostics, branch and index preconditions, including the previous branch for revision shorthand. Never rely on a failing fetch as a substitute for success. If tracing proves a listed reduction uses a real remote, keep it and record the evidence and revised totals.
- Register temporary roots immediately, clean up partial construction on failure, and use existing afterEach or finally blocks for all owned paths. Preserve separate runtimes, private mailboxes, home boundaries, symlinks and Git environment isolation. Avoid real credentials and new network access.
- Confirm every Reduce row has a corresponding edit and every Keep row states the behavior it protects. If the audit uncovers a necessary edit outside this map, use the coordinator amendment process before expanding scope.

## Conclusion

Deliver a reproducible repository-wide inventory, smaller fixtures for the confirmed cases and a tested instruction for future agents. Acceptance depends on reconciled setup counts, preserved behavior and required checks. The estimate of 169 avoided bare origins covers only the shared product family.
