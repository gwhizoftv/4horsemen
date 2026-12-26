## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| codex | `24a0dd681a165b91b4bc3a490402b3ca02b27a27` | 4 | 3 | 4 | 4 | 4 | 4 | 95 | 0 | 95 | none |
| claude | `d7cfccd3ff00f757da90f2daacd7fde92851c719` | 3 | 3 | 4 | 4 | 4 | 4 | 86.25 | 0 | 86.25 | none |

- selected-plan from codex: `a00aa0cadb02dd2e0ff95eb8dc086393367b78cc`

I expanded the grouped rows and recounted both inventories against issue #313. Each accounts for all 58 files, including 26 with no repository creation. The same 187 of 363 creating cases use cheaper fixtures. Both inventories sum to 988 repositories before migration and 748 after, with 83 linked worktrees in each pass. Of 220 shared product setups, 18 now use directories, 152 use local Git and 50 keep a bare origin.

Both pins stay within the 27 approved product paths. Each adds only the audit, extends existing cases and leaves scheduling, timeouts, dependencies and production behavior intact. Both keep real push, fresh human clone, clean reinstall and offline fallback tests. Each puts the full rule in the owner guidance, protocol and four build actions. I checked the owner counts in memory for both pins. They were one with or without the managed block, zero with only the managed copy and two with a duplicate owner rule.

The action lists no check proposals or coordinator results. The ratings use the bound files, the audits and the focused checks described here. The audits report timeouts under load. I did not rerun the full suites or assume they passed.

### Codex

- codex / Coverage / observed: docs/issue-313-fixture-audit.md:520
  Finding: The inventory must distinguish the minimum setup from a full integration control retained by the plan. The owner-edit row lists a worktree, bare origin and second checkout in both columns. At `src/prepareAgentBranch.ts:514` dirty paths cause refusal before any origin lookup. I reproduced the case with one committed worktree and no remote. `makeManualClonesBaseReady` refused with AGENTS.md in the reason, preserved the owner bytes and stayed on claude/notes. The plan calls for keeping this published fixture, but the row omits the cheaper minimum that reproduces the refusal.
- codex / Correctness / observed: docs/issue-313-fixture-audit.md:37
  Finding: A failed installer fetch can leave a reinstall test green. The observer recorded the same 16 warnings in the same six cases on both sides and separated the other 19 failed fetches. The only fetch removed was for setup. At `test/verify-config.test.ts:468` the tracking ref now stays at the initial commit through both later commits.
- codex / Regression / observed: test/prepareAgentBranch.test.ts:645
  Finding: Offline recovery must reach an actual failed fetch. The test removes the configured remote after preparing the branch and checks the unsynced tip, fallback log and clean checkout. The missing-baseline case at line 173 keeps a reachable origin.
- codex / Test quality / observed: test/install.terminalProfiles.test.ts:116
  Finding: The command test must expose accidental product setup. It checks the directory is empty before writing fake tools, so creating a product or bare remote would fail immediately. The real command arguments and error paths still run.
- codex / Simplicity / observed: test/vendor.test.ts:14
  Finding: Vendor cases share the existing installer and teardown registry. The human checkout uses a pushed product, while the ownership refusal uses a cached tip and the same install overrides.

### Claude

- claude / Correctness / observed: docs/issue-313-fixture-audit.md:282
  Finding: Classify bare repositories by their role. The first mirror case reports two bare origins. `test/mirror.test.ts:22` initializes one origin and lines 43–47 initialize and fetch into a separate mirror. Conversely, the branch setup at `test/prepareAgentBranch.test.ts:70` creates its origin with a bare clone, so the audit table at line 112 shows zero origins despite 18 remaining. Grouping by Git command preserves the grand total but misstates the origin counts.
- claude / Coverage / observed: docs/issue-313-fixture-audit.md:66
  Finding: Migration acceptance requires comparing installer warnings per case and installation, including discarded logs. Lines 67–77 infer warning behavior from transfer results across 33 failed onboarding and CLI fetches. The fetch at `src/prepareAgentBranch.ts:45` bypasses the installer warning at `src/setupWorkspace.ts:464`. The report therefore leaves the actual warning comparison unverified. I found no evidence of a new failed transfer.
- claude / Coverage / observed: docs/issue-313-fixture-audit.md:313
  Finding: A retained fixture with an uncertain minimum needs a specific follow-up. The manual refusal row flags the lack of origin contact and proposes checking local history against the same assertions. The origin-free reproduction above confirms that distinction for the shared readiness code.
- claude / Regression / observed: test/workspace.test.ts:257
  Finding: Each independent checkout needs an owner before the next allocation can fail. The first same-name product enters teardown before the second is created. The test still resolves both distinct runtime configurations.
- claude / Test quality / observed: test/doctor.test.ts:147
  Finding: A cached shared tip must match the initial product commit. The assertion resolves the full remote-tracking ref and compares it with HEAD. The separate divergence control at `test/install.clones.test.ts:150` checks the installed clone against the actual bare branch.
- claude / Simplicity / observed: test/support/workspaceFixture.ts:152
  Finding: URL-only preflight and cached-tip installs share the origin configuration helper. The cached variant seeds a tracking ref directly. The full product extends the same committed fixture with an actual push.
