# Issue 337 plan review

## Findings

I reviewed the three plans against the frozen issue and the current onboarding, branch preparation and verification code. Line references in each finding refer to the bound plans unless a source path is given.

| Plan | Bound commit |
| --- | --- |
| Grok | `b4b06b6fc02fcc30ffd231692c1d42ad3be701fb` |
| Codex | `755564bbe00f18ba69f24ddb623fad3731226e90` |
| Antigravity | `8bc31f8758019c9285b773dbece6b30564935857` |

### Shared findings

1. **Grok 38–46 and Antigravity 19–31, saved approval.** Approval must belong to the repository being installed. `selectWorkspaceLocation` selects by project name (`src/workspace.ts:90–98`). Two checkouts named `app` with different origins can use the same runtime and distinct clone roots. The second noninteractive onboarding then inherits the first project's permission to run package scripts in fresh clones. Compare origins with `sameRemote` before using a saved command. Require a new decision on mismatch.

2. **Grok 44–50 and Antigravity 18–29, retaining saved final checks.** A generated prerequisite must follow changes to the approved install while independently declared checks remain the owner's. After onboarding generates a pnpm install, a partial declaration changing only the install decision to none leaves the old command in `saved.checks`. The early returns in `src/projectChecks.ts:350–359,409–410` carry it into the next issue. Finalization still runs the withdrawn command. The inverse occurs when a previously unanswered workspace first approves installation while keeping its tests. Track generated entries and reconcile just those on keep, change and revocation. Test both transitions.

3. **Grok 39–41, 84–87 and Antigravity 76, 137, tracked files.** Installation must leave tracked bytes and index entries unchanged, including on failure. A command can rewrite a tracked lockfile before exiting. Reporting the mutation leaves that clone dirty. A before/after hash also cannot recover an overwritten uncommitted edit. Branch preparation allows same-branch work and reinstall skips syncing dirty clones (`src/prepareAgentBranch.ts:87–92`, `src/setupWorkspace.ts:447–450`). Protect existing work before running and provide safe recovery for installer changes on every exit. Assert actual contents and index state after both zero and nonzero mutating exits.

4. **Grok 41–42 and Antigravity 73–76, successful install records.** Once a refresh begins, the prior success must no longer certify its output. Delete a stamped clone's dependency directory, then let a reinstall recreate part of it and fail. The old stamp, unchanged lock digest and reappearing path now pass the proposed skip test. Invalidate the previous record before spawning and publish a replacement only on clean success. Retry this case without changing the lockfile.

5. **Grok 40, Antigravity 73–75, 88 and Codex 62, generated output.** A successful onboarding must leave clones eligible for issue checkout. `blockingDirtyPaths` includes untracked files and runs before refresh (`src/prepareAgentBranch.ts:59–62,89–104`). A project lacking a dependency ignore rule can be refused immediately after setup. The default excludes omit `node_modules` (`src/productIgnore.ts:35–53`). Codex covers generated directories but leaves a newly created Yarn PnP loader such as `.pnp.cjs` visible to Git. Cover known generated outputs with narrow clone-local exclusions where needed, preserving unrelated work. Exercise a fresh start without relying on a fixture-wide ignore.

### Grok

6. **Lines 23, 37 and 44, custom install folder.** The approved directory must stay within each checkout and apply to both clone and final runs. The proposed final entry drops `directory`. With `npm ci` approved in `web`, the fresh worktree runs at its root (`src/verificationRunner.ts:304`), where there may be no manifest. Also, `repositoryPathSchema` alone cannot tell whether `web` is a symlink. Carry and validate cwd through final execution and executable lookup. Include those files and a subfolder test in the map.

7. **Lines 32 and 85, Yarn detection.** The flag must match the repository's Yarn generation. A repository pinning Yarn 1 with a headerless lockfile gets the modern flag because every non-v1 header falls through to `--immutable`. Check the project pin and positive lockfile evidence, then offer manual entry when inconclusive.

### Codex

8. **Lines 12, 54 and 71, doctor lookup.** Doctor must anchor relative commands at an actual product clone. Without an active issue, `src/doctor.ts:532` passes the runtime config directory. Appending `client` there still misses a valid `client/setup` in the clone. Onboarding then withholds the owner locator (`src/install.ts:1079–1080`). I checked `unresolvableCommands` with two temporary directories. It reported `./setup` missing from the runtime subfolder and resolved it from the clone subfolder. Add `src/doctor.ts` to the map, use a configured clone root and exercise successful registration through onboarding.

9. **Lines 54 and 59, subproject Node version.** The selected project should use its Node pin. If only `client/.nvmrc` exists, `verificationEnvironment` called at the root misses it (`src/verificationEnvironment.ts:10–20`). The approved install then runs under ambient Node even when the pinned version is available. Resolve the selected folder's pin with root fallback consistently in clone and worktree runs.

10. **Lines 60 and 81, custom outputs.** A current clone should be skipped. A custom installer producing only `client/vendor` runs on every onboarding and start because the listed indicators can never certify it. Give custom installs a way to specify a verifiable output and test skip followed by deletion.

### Antigravity

11. **Lines 62, 105 and 136, Yarn fallback.** Discovery must remain file-only before consent (`src/projectChecks.ts:250`). With inconclusive Yarn metadata the fallback starts a package manager even if the owner subsequently chooses none. A timeout and suppressed download prompt still permit that execution. Offer manual entry instead and use a stub that fails the test if called during discovery.

12. **Lines 73–77 and 85–88, stamp ownership.** Coordinator metadata must never replace tracked product files. A repository can track `.coord/dependency-install.json` despite the ignore rule. The proposed write after checking tracked state can replace it through `atomicWriteJson` (`src/state.ts:1217`). The uninstall check comes too late. Keep the receipt in Git metadata or check ownership and tracked aliases before reading, replacing or removing it.

13. **Lines 37–45 and 102–111, general cwd support.** Verification probes must reflect the folder and environment of the command they certify. Two cached commands in different folders sharing a probe would reuse the first result because `src/verificationRunner.ts:185–192` indexes probes by argv alone. Adding cwd to the final receipt key does not fix that lookup. Prefer limiting folder support to uncached install prerequisites. If retaining general support, isolate probe reuse and test different probe outputs. The proposed filesystem-only runner fixture also fails the real Git cleanliness check at `src/verificationRunner.ts:120–123,224`. Reuse the existing `setup` fixture for that boundary.

## Conclusion

All three plans justify one shared module, reuse the existing prompts and Node resolver, and put refresh after checkout and before runtime creation. Keep that sequence, the existing config lock and the resume behavior. Each plan needs revisions before implementation.

Grok's two existing test files keep the footprint small, but the proposed tests omit the custom-folder execution boundary and failed refresh retry. Codex's three existing suites and separate generated check are well scoped once doctor and custom output handling are covered. Antigravity reuses the existing fixtures and provides useful real-hook coverage. Its general hook, cache and receipt changes exceed what an uncached install needs. Its uninstall test is justified only if a worktree stamp remains. Fold the regression cases above into the proposed fixtures. No product suite was run for this review.
