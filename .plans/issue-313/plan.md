# Issue 313 — Count and remove unused Git fixtures

Audit all 58 test files at baseline fcd7080380ea070a89f844027c6661165beef351. For one successful pass, the shared product family accounts for **220 expected setups in 206 expanded cases**. The revised estimate is **18 directory-only, 152 local Git and 50 full setups**, saving 170 bare origins. These are projections from the source. Count direct Git setup and downstream clone operations separately.

## Exact File List to be changed or deleted

No deletions. Extend the existing helpers in `test/support/workspaceFixture.ts` and the cleanup registry and installer wrappers in `test/support/installFixture.ts`.

### Shared product family

Each row counts full product setups before migration, then the proposed replacements by type. Local Git includes initialized worktrees, committed products and locally seeded tracking refs. Full setups include a real bare origin. Line numbers identify baseline fixture calls, including all parameter rows. Keep real installation and agent clones wherever the test examines them.

| File | Before | Directory | Local Git | Full | Change |
| --- | ---: | ---: | ---: | ---: | --- |
| `test/hookSync.test.ts` | 39 | 1 | 14 | 24 | Directory for the selector digest at 568. Seed local tracking refs for single-install hook, commit and drift checks at 97, 134, 144, 175, 208, 231, 241, 252, 299, 550, 558, 598 and 615. Keep push and reinstall paths on real remotes. |
| `test/doctor.test.ts` | 30 | 1 | 29 | 0 | At 324 write malformed config.json under a temporary coordRoot and call doctor with an explicit project and null home. Keep both startCompatibility assertions without a product, install or clone. Seed tracking refs for the remaining installed cases and stale vendor stamp. Preserve explicit URLs, genuine vendoring, clone damage and diagnostics. |
| `test/onboard.test.ts` | 17 | 1 | 15 | 1 | Keep the happy-path product at 288 for its independent human clone. Use a separate directory for the outside home at 293 and a local worktree at 370. The other 14 setups need local commits, tracking refs and the existing GitHub URLs. |
| `test/install.clones.test.ts` | 12 | 0 | 6 | 6 | Seed tracking refs at 14, 42, 132 and 215. Use a local worktree with the existing explicit SSH origin for the account refusal at 255. Retain human, wiring, pushed alias, divergence and credential repair cases. |
| `test/install.configuration.test.ts` | 21 | 0 | 13 | 8 | At 25 and 47 use makeLocalProduct with committed main and a configured private local origin URL. Keep the checkout from main to feature/work so @{-1} has a real previous branch. Preserve all three refusal rows and dry-run assertions. Seed tracking refs at 36, 58, 88, 96, 104, 114, 125 and 219. Keep real fetches for clean-base reinstalls and fast-forwards. |
| `test/install.uninstall.test.ts` | 13 | 0 | 13 | 0 | Use tracking refs for initial installs including the second named product. Keep real indexes, hooks, dirty clones, ownership and shared runtimes. |
| `test/install.mailbox.test.ts` | 11 | 1 | 6 | 4 | Directory for the settings script at 245. Seed tracking refs at 18, 67, 144, 292 and 302. Give the second claim at 293 a separate makeLocalProduct with committed main and its own configured private local origin URL. Only the mailbox is shared. Keep reinstall and existing Cursor/Grok clone paths. |
| `test/install.launchers.test.ts` | 14 | 1 | 11 | 2 | Directory with a child working directory for fake Git at 23. Keep reinstalls at 201 and 218. Seed tracking refs for the remaining real launcher and shim installs. |
| `test/install.terminalProfiles.test.ts` | 4 | 1 | 1 | 2 | At 116 use one empty directory for fake tools, preferences and recorded arguments. Seed tracking refs at 187. Keep both reinstall tests. |
| `test/install.setup.test.ts` | 21 | 11 | 9 | 1 | Directories for pnpm at 12, outside homes at 72 and 173, trust layouts at 142, 171 and 208. Local Git config at 160. Of the preflight cases, only 221 can use an uncommitted makeGitRepo. At 231, 237 and 244 use makeLocalProduct with committed main and a configured private local origin URL distinct from the stranger's. Seed tracking refs at 41, 107 and 252. Keep the repeated install at 70. |
| `test/shellGuard.test.ts` | 11 | 1 | 10 | 0 | Keep the real wrapper. Use a directory at 193, local index/config or worktree at 27, 40 and 109, and committed plain repositories for log and pinned reads. Supply the probe's origin string without creating a remote. |
| `test/vendor.test.ts` | 2 | 0 | 1 | 1 | Seed tracking before the product-only hook commit at 81. Keep the push and fresh human clone at 58. |
| `test/verify-config.test.ts` | 4 | 0 | 4 | 0 | Use an index at 237. At 468 use a committed plain local product and seed refs/remotes/origin/main at the initial base instead of fetching. Keep that ref fixed through the docs and product commits. Keep separate real indexes at 726 and 738, including the tracked inner README. |
| `test/cli.test.ts` | 18 | 0 | 17 | 1 | Use local tracking for installedWorkspace and local history for adopted commands at 3136. Preserve the independent product, remote and clone refs at 1268. |
| `test/workspace.test.ts` | 3 | 0 | 3 | 0 | Independent initialized worktrees and runtime roots for the owner locator, symlink and two same-name products. |
| Total | 220 | 18 | 152 | 50 | Reconcile with the completed audit. |

### Direct setup outside the shared product counts

- `test/prepareAgentBranch.test.ts` — Share the two-commit AGENTS history. Keep main at v1 with v2 accessible by SHA and the same identity, index and branch state. Of 30 seedClone call sites, the three rows at 182 bring the total to 32 setups. Use one local worktree for the 10 setups at 50, 77, 78, 97, 119, 164, 182 (three) and 207, plus the three dirty refusals at 433, 454 and 455. Keep two independent roots in the batch refusal. At 620 retain seedClone with an explicit offline variant that uses the same local history and configures a private origin URL without creating a bare repository. Keep branch preparation, the existing remote removal and the failed-fetch fallback with all logging and cleanup assertions. The other 18 setups keep the reachable seedClone path, including 148 where a missing baseline triggers a real fetch. This removes 14 bare origins and 14 second clones.
- `test/runLoop.verification.test.ts` — Use the existing runtime fixture and distinct valid test pins for local candidate bypass at 287. Retain the real loop, runner call recording, identity assertion and comparison evidence. Keep real mirrors for range checks and finalization.
- `test/verificationRunner.test.ts` — Give the partial Node pin case at 208 a directory with the seed, fake binaries and NVM layout. Retain the existing schema parse and hook error checks. These two verification cases each avoid one seed repository and one bare mirror.
- `test/bootstrap.test.ts` — Split tool and home setup from source seeding. The three missing-tool and two failed tmux offer rows at 142 and 157 stop before cloning. Skip five source repositories and five bare origins. Pass a private absent source path and retain the real script, failure messages and absent-install assertions.
- In the CLI file above, skip the issue-branch init and empty commit at 354–355 for the nine Grok host failures that exit at compatibility checking. Keep the repository for the stale-launcher and two successful rows, and for real branch, credential and sandbox checks.

For the direct migrations, 14 branch setups retain one worktree apiece and 16 others skip repository initialization entirely (2 verification, 5 bootstrap, 9 CLI). That saves 19 bare origins, 2 bare mirrors and 14 second clones in addition to the shared family reductions. The doctor change also saves one agent clone. Together the two groups should avoid 34 initializations (18 + 16), 189 bare origins (170 + 19), 2 bare mirrors and 15 non-bare clones (1 + 14). That is 240 fewer repository creations. Keep linked worktree adds separate. Reconcile these projections with the actual inventory.

### Workflow and documentation

- `AGENTS.md` — Add the full instruction below to the tracked repository guidance for both manual and automated work. Preserve managed text and index flags.
- `docs/repo-map.md` — Beside the test support entry, briefly identify makeTempDirectory, makeGitRepo, makeLocalProduct, seedTrackingRef and makeProduct and when to use them. Link to the audit and keep historical data there.
- `src/steps.ts` and `templates/product/AGENTS.protocol.md` — Include the same instruction in BUILD_DISCIPLINE_NOTE and the protocol's Implementation discipline section.
- `test/agentLanguage.test.ts` — Extend the existing architecture guidance check to cover the working file, rendered protocol and four build actions.

## Exact file list to be created

- `docs/issue-313-fixture-audit.md` — The requested inventory and before/after counts need to survive removal of coordination artifacts. Keep the dated baseline and decisions together, following the existing issue analysis documents. No new support module, dependency, test suite or benchmark infrastructure.

## Reuse and Scope

### 1. Establish the inventory

Enumerate the files under `test/` in the fast, system and e2e Vitest configs, recording the files with zero real creations too. Trace test bodies, hooks, tables, loops and indirect calls through the five support modules, local wrappers and invoked code. Start with `rg -n 'makeProduct|installFixture|\b(init|clone|worktree)\b|BareMirror|initializeEffects' test -g '*.ts'`. Follow aliases and shell setup through to actual creation. Confirm control flow against the installer, launcher, bootstrap and run loop. A directory called clone, an injected command runner or a reference to the existing checkout does not establish a new repository.

Give each creating case an identifiable file and test title, fixture chain, current and minimum setup, multiplicity, Keep/Reduce/Investigate decision, dependency or uncertainty, and outcome. Group only identical decisions with all member tests identifiable. Split multiple setups in one test when their needs differ. Record any unresolved dependency with a specific check and retain its coverage. Derive per-file and overall totals for cases, setups, avoidable setups and physical worktrees, origins, mirrors and clones removed or retained. Separate linked worktrees from new repositories. Never add a wrapper and its callee as separate setups. Count table rows and repeated allocations, stating conditional/platform assumptions and excluding retries. Separate new regression coverage from the like-for-like comparison.

Reproduce the table by counting calls inside test bodies to `makeProduct`, installer `product`, onboarding and vendor `product`, doctor and hook `installed`, CLI `installedWorkspace`, and shell guard `fixture`. This gives 187 call sites in 173 declarations before expanding rows, including five vendors. Count direct setup separately, including `runtimeFixture`, `wireClone`, `seedClone`, `initClone`, `gateFixture`, `editingFixture`, mirror `repository` and bootstrap `fixture`. Check the local identity/index tests, pin and finalization history, ballot publication, bound worktrees, verification, wipe, mirror and integration tests individually. Retain actual Git where branch, index, fetch, attribution, cross-clone isolation or worktree semantics are the assertion. The shared `runLoopFixture.fixture` and `safetyFixture` already support runtime-only tests.

Use the inventory columns **Test | Current fixture | Required fixture | Action** and include the multiplicity and evidence described above. Record the 27 doctor declarations as 29 cases (two parameter tables) and 30 setups (two installs in one case). The malformed-config row moves one of those setups to a directory. Moving the outgoing-ref test to a seeded ref then converts one more full product to local Git.

Cross-check tracing against the invoked code. Count the first checkout made by `scripts/bootstrap.sh` even when the test supplies a fresh environment. In `test/wipeIssue.test.ts`, `mirrorGit` clears Git variables, so include the mirror clone and linked worktree created by the last case. Count a bare clone by its role as an origin or mirror exactly once. Count replacements on a reused path each time they create a repository.

### 2. Extract only the levels in use

- In workspaceFixture, have `makeTempDirectory()` return a unique `realpathSync(mkdtempSync(...))` root and cleanup. Perform no Git, build or installation. Derive the trust test's product child from that canonical parent at 171 and 208 even when the child is absent. Keep outside homes on independent roots. This matches `syncAgentTrust` when macOS aliases /var to /private/var.
- Extract `makeGitRepo` for a child worktree initialized on main without an origin. Layer `makeLocalProduct(kind, name)` on it for committed fixtures, reusing `git`, `ProductKind`, identity, Go/plain files, initial commit and separate runtime layout. Keep `makeProduct` and `ProductFixture` as the real bare-origin extension with the existing push, name and tracking semantics. Only this extension promises an existing `originPath`. Use shared structural fields for local consumers and cleanup-only registries.
- For URL-only preconditions use `git remote add origin` with a private unused path inside the fixture. In `src/install.ts`, agent IDs are checked first, then origin, mailbox claim, shared branch, declaration and clone adoption. Supply each earlier prerequisite. In particular the rejected second mailbox claimant must get past the origin check, and invalid declarations and unrelated clone targets must first pass branch validation. Keep the previous main checkout for `@{-1}`. No URL-only case should attempt transport.
- For cached tips, let `seedTrackingRef` set up the appropriate origin URL and write `refs/remotes/origin/main` from the intended commit with `git update-ref`. Use private paths for unused URLs and preserve explicit overrides. Set the tip **after** onboarding's extra files are committed and **before** intentional local divergence. Keep the explicit release refs. This exercises the real local clone and checkout path in `ensureAgentClone`. In the outgoing-ref test, `inspectOutgoingChanges` computes the merge base against that local tracking ref. Only the setup fetch is redundant.
- Keep real remotes for actual transport, direct bare-ref inspection and independent cloning. In particular, `syncAgentClone` fetches on a clean shared branch during reinstall. Check the effective URL, including any existing GitHub URL substitution, before removing a bare repository. For branch preparation, `startPoint` fetches a missing SHA. The dirty cases refuse before `resolveCloneBaseTarget`, while the offline case must reach its failed fetch with origin already removed.
- Keep `product` for full installs. Add named lighter choices in installFixture using the same `fixtures` and `afterEach`, with `vi.unstubAllEnvs` intact. Make `installOnce` and `uninstallOnce` accept just the paths they consume. Keep `ensureBuilt` where installation, hooks or setup execute built code. Preserve `repoRoot`, `silence`, `writeDeclaration`, `declaredChecks`, `passingVerify` and `tryGit`. Share the installation body between local and remote variants. Keep per-suite teardown, with no shared mutable checkout or new config factory.

### 3. Migrate in cost order and publish the guidance

Start with hookSync, doctor, onboard and prepareAgentBranch. The existing Vitest results cache lists roughly 90, 88, 88 and 76 seconds for those files. Treat this as historical prioritization only. It also contains obsolete unsplit suites. Use current complete file timings when available, then work down through the remaining reductions. Record the ordering source in the inventory. Preserve existing test names, assertions, isolation, process boundaries, suite assignment and scheduling.

Use this instruction verbatim in root `AGENTS.md`, `BUILD_DISCIPLINE_NOTE` and the shipped protocol.

> Use the least expensive test fixture that exercises the behavior under test. Create real Git repositories, remotes and agent clones only when the behavior being tested depends on them. Preserve realistic integration coverage.

The tracked root file reaches owner-driven sessions. `renderAgentsProtocolBlock` reads the shipped protocol, and the action renderer uses the shared build instructions. The conditional wording applies across products without referring to this repository's helpers. Keep those names in the repository map. Leave product runtime logic, hook behavior, queues, locks and public lifecycles unchanged.

## Tests

Extend existing cases without another full fixture or a separate helper suite.

1. In `test/install.terminalProfiles.test.ts`, assert that the command-handling workspace starts empty before creating profile-bin. It currently contains a product and bare origin. Preserve fake commands, environment restoration, large plist, error and argument checks.
2. In `test/workspace.test.ts`, assert the owner-locator worktree has no configured origin using localConfigGet. The baseline sets one. In the healthy install case of `test/doctor.test.ts`, compare `git rev-parse refs/remotes/origin/main` with `git rev-parse HEAD` in the product. This guards the seeded ref, which must match the baseline push. Keep the real human-clone, divergence and push/fetch controls elsewhere.
3. In `test/agentLanguage.test.ts`, extend the existing architecture guidance test using renderEveryStep and renderAgentsProtocolBlock. Normalize whitespace and assert the full instruction once in the working copy of root AGENTS.md, the protocol and each plan, plan revision, implementation and revision action. Read the working file with `readFileSync(join(repoRoot, "AGENTS.md"), "utf8")` so the new words are visible before the introducing commit. Reuse `removeManagedBlock` with `AGENTS_PROTOCOL_MARKERS` on the string in memory before counting the owner rule. A managed copy can otherwise hide a missing owner rule or cause a duplicate. Check the delivered protocol separately and never rewrite the file or change index flags for this assertion. Preserve the separate vocabulary and architecture checks. The instruction is absent at baseline.

### Migration acceptance

Before migrating, capture a baseline for the affected install and reinstall cases. Repeat with the same cases, parameters and environment after migration. Compare by test title, row and installation, ignoring randomized root names. Inspect existing log buffers, including silence().lines and CLI output. For discarded messages temporarily observe the test-side logger before it drops them, forwarding its original behavior. Confirm the attempted ref and exit status using per-case Git Trace2 events in a private temporary directory where needed. Record branch preparation fetches separately from the branch-specific installer fetch. Exit codes alone cannot identify the warning stream. Keep diagnostics local, avoid modifying PATH and remove temporary instrumentation before publication.

**No migrated case may newly log “could not fetch origin/”.** A failed fetch can leave an apparently passing reinstall. Retain successful fetches at the same boundary, including the reachable missing-baseline fetch. Restore a reachable fixture if a success becomes a failure or disappears from the behavior under test. Distinguish the intentional offline fallback and removal of setup-only fetches. Record the comparisons and any pre-existing failures in the audit. Rerun the affected cases without instrumentation.

Confirm exact preflight errors and dry-run behavior. At 221 the invalid-agent workspace should contain only the product and supplied declaration, with no new origin or clone. Check canonical trust paths and unchanged malformed settings. The unreadable doctor config must yield both the DOCTOR_CODES.startCompatibility exit code and the `startCompatibility` finding class. Check independent roots for the two-clone refusal. In the offline case verify remote removal succeeds, the fetch fails, the log reports fallback main, the tip equals local main, and cleanup leaves a clean index and worktree. In the outgoing-ref case retain staged versus unstaged, earlier tip versus HEAD, missing ref, malformed input and mixed-range assertions. Recount allocations per file and confirm the same test cases and conditions, isolation and cleanup. Durations are supporting observations.

During implementation, exercise the changed suites in batches using the declared configs. The following commands cover the file map.

```sh
pnpm exec vitest run --config vitest.system.config.ts test/hookSync.test.ts test/onboard.test.ts
pnpm exec vitest run --config vitest.config.ts test/doctor.test.ts test/prepareAgentBranch.test.ts test/runLoop.verification.test.ts test/verificationRunner.test.ts
pnpm exec vitest run --config vitest.system.config.ts test/install.*.test.ts test/bootstrap.test.ts test/workspace.test.ts test/cli.test.ts
pnpm exec vitest run --config vitest.config.ts test/shellGuard.test.ts test/vendor.test.ts test/verify-config.test.ts test/agentLanguage.test.ts
```

Respect hook and coordinator ownership of mandatory checks. The project commands are `pnpm check:fast` for lint, typecheck, fast and system suites and `pnpm check` for build, those checks and e2e. Do not duplicate the hook's checks before committing.

## Alternatives Rejected

A count of helper definitions misses repeated allocations and direct Git setup. A shared cached repository would couple tests that edit refs, damage indexes and remove clones. Replacing Git or the installer with mocks would lose the behavior that the integration tests cover. Permanent tracing, timing thresholds and new fixture libraries add maintenance beyond this audit.

## Risks and Mitigations

- A missing origin could make a negative test pass for the wrong reason. Preserve exact diagnostics, branch and index preconditions, including the previous branch for revision shorthand. Never rely on a failing fetch as a substitute for success. If tracing proves a listed reduction uses a real remote, keep it and record the evidence and revised totals.
- Register each temporary root before the next fallible allocation, including the second same-name product. Unwind partial construction if canonicalization, runtime allocation or Git setup fails. Use existing afterEach or finally blocks for owned paths. Preserve separate runtimes, private mailboxes, home boundaries, symlinks and Git environment isolation. Avoid real credentials and new network access.
- Confirm every Reduce row has a corresponding edit and every Keep row states the behavior it protects. If the audit uncovers a necessary edit outside this map, use the coordinator amendment process before expanding scope.

## Conclusion

Deliver the reproducible inventory, smaller fixtures and tested workflow guidance. Reconcile the projected 170 avoided bare origins in the shared product family separately from the direct setup savings. Acceptance requires preserved behavior and isolation, the fetch comparison and the required checks.

## Review Dispositions

This revision descends from the selected Codex plan `cd51a57c1652a2f538e79e0115494909a0144f56`. Both plan ballots are bound at `5d53d12bd6648d2168cfd3bc063930a64667ab15`. File references in the migration tables use baseline line numbers.

### Claude review `2e634a82a45c4e7f9d2a70c683445eb322f31d3a`

- [ballot:claude#1] Incorporated in the setup, configuration and mailbox rows. Give all six indicated calls committed main and a private URL. The invalid-agent case at 221 alone can stop with an unborn worktree.
- [ballot:claude#2] Incorporated in Reuse and Scope §2. Resolve the temporary parent before deriving the trust paths, including missing children.
- [ballot:claude#3] Incorporated in the doctor row and shared totals. Use the malformed flat config directly and remove the unused installation and clone.
- [ballot:claude#4] Incorporated in direct branch setup. Both dirty refusals use local history. The missing baseline at 148 keeps a reachable remote. The offline case at 620 starts with a configured URL and still removes it.
- [ballot:claude#5] X1 incorporated in Tests item 2. Drop the obsolete pathname check. Assert the tracking tip and absence of a configured origin in the appropriate cases.
- [ballot:claude#6] X2 incorporated in Migration acceptance. Compare each installer's warning stream and transfer outcomes, including messages discarded by the normal test logger.

The remaining findings concern alternative plans. Their applicable safeguards are incorporated here.

- C1 and A5 are covered by the per-install table and the cached-tip design in §2. C2 is covered by the launcher row and the direct setup list, including both verification cases and the five bootstrap exits.
- A1 and A2 are covered by the two transport boundaries in branch preparation. A3 and A4 are covered by the working-file test and the complete rule on each delivered surface.
- A6 is covered by reusing existing configuration and positive controls without an extra helper suite. A7 is covered by the baseline references, including outgoing refs at 468 and local candidate bypass at 287. The inventory also requires test titles.

### Codex review `57144f9f2da8996f9ea885038c1fefbdb2aa01b9`

- [ballot:codex#1] Incorporated in the three installer rows and §2. Preserve the previous checkout for `@{-1}`, exact errors, dry-run checks and a distinct second mailbox claimant.
- [ballot:codex#2] Incorporated in §2 and Migration acceptance. Canonicalize the trust parent and keep each outside home independent.
- [ballot:codex#3] Finding 7 incorporated in the doctor row and acceptance checks. Pass an explicit project and retain both startup compatibility assertions. This changes the original 17/152/51 projection to 18/151/51 before the outgoing-ref change.
- [ballot:codex#4] Incorporated in direct setup. Use independent local histories at 433, 454 and 455. Preserve the successful fetch at 148 and the transition to an unavailable origin at 620.
- [ballot:codex#5] Incorporated in the verify-config row, §1 and Migration acceptance. Keep the initial tracking tip fixed through later commits. The final shared counts are 18/152/50. Count direct setups and downstream clones separately.
- [ballot:codex#6] Incorporated in Migration acceptance. Establish the baseline by case and installation. Preserve every successful behavioral fetch and reject new installer warnings.
- [ballot:codex#7] Incorporated in Tests items 1–2. Check the empty workspace, absent origin and matching tip with the existing real transport controls.
- [ballot:codex#8] Incorporated in Workflow and documentation, §3 and Tests item 3. Cover owner guidance in the working file and the full instruction in the protocol and build actions. Leave managed text and index flags intact.

Findings 1–6 concern alternative plans. The shared safeguards apply as follows.

- Finding 1 is incorporated in the direct setup list except for the suggestion to omit remote removal. That would lose the offline transition. Configure the URL first and keep the existing removal, fallback log and cleanup checks.
- Findings 2 and 3 are incorporated in the expanded counts and existing positive controls. Count all 32 branch setups and 30 doctor setups without creating another full product for helper tests.
- Findings 4 and 5 are incorporated in the direct setup and exact file lists. Name both support files individually. Inventory-only references grant no directory, integration-suite or stray root path permission.
- Finding 6 is incorporated in the shared rows for hook inspection, uninstall and doctor. Keep real agent checkouts from a cached tip and retain reachable origins for actual transport.
