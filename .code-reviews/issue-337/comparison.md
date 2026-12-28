# Issue 337 implementation comparison

## Comparison

Judged against issue 337 and selected plan `847c032e2748af804edf56b0af44cbaf78cd3515`. Coordinator recorded-check results were not listed for these pins. Implementation test files and suites were not run. Missing suite results are missing, not a pass. Ratings come from reading the bound worktrees, the selected plan, and the added tests.

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| codex | `1860de154f42ccd240aa3ec22300247a9cd2bb68` | 4 | 4 | 4 | 4 | 4 | 4 | 100 | 0 | 100 | none |
| grok | `da43cddaa883d42871237871770385930143ac57` | 3 | 3 | 3 | 3 | 4 | 4 | 78.75 | 0 | 78.75 | none |
| antigravity | `3136c7e4e3a6ccabe8be4c1301733ffe108a5f3a` | 4 | 4 | 4 | 4 | 3 | 4 | 97.5 | 0 | 97.5 | none |

- selected-plan from codex: `847c032e2748af804edf56b0af44cbaf78cd3515`
- implementation from codex: `1860de154f42ccd240aa3ec22300247a9cd2bb68`
- implementation from grok: `da43cddaa883d42871237871770385930143ac57`
- implementation from antigravity: `3136c7e4e3a6ccabe8be4c1301733ffe108a5f3a`

- codex / Correctness / observed: src/dependencyInstall.ts:107
  Finding: Recovery restores tracked paths with `--literal-pathspecs`, checks Git inspection failures, invalidates the receipt before spawn, and treats tracked mutation as failure after both zero and nonzero exits. Nested `.nvmrc` wins over the root pin, generated installs keep literal argv, and unbound doctor uses the first existing clone.
- grok / Correctness / observed: src/dependencyInstall.ts:282
  Finding: Tracked recovery must restore only the affected originally tracked paths with literal pathspecs. `restoreTracked` runs `git checkout` and `git restore` without `--literal-pathspecs` and without `--no-renames`, so a mutated path named `*` or a rename record can restore or unstage the wrong files and leave the clone dirty or incorrectly repaired.
- grok / Correctness / observed: src/dependencyInstall.ts:277
  Finding: Failed Git inspections must be errors. `trackedSnapshot` and the post-install HEAD/status reads ignore `git()` exit codes, so a failed `rev-parse` or `status` can look like a clean tree and allow install or certify success.
- grok / Coverage / observed: src/install.ts:493
  Finding: Onboarding must compare reviewed origin, declaration, and saved settings with the values re-read before effects and require a retry on change. `install` accepts the CLI decision and does not re-read those reviewed inputs, so a changed origin or declaration between prompt and save can still install the earlier approval.
- grok / Regression / risk: src/dependencyInstall.ts:292
  Finding: Recovery without literal pathspecs can rewrite unrelated tracked files when an installer mutates a glob-like path, which threatens the existing clean-clone checkout and hook assumptions.
- grok / Test quality / observed: test/verify-config.test.ts:919
  Finding: The stale-output test must fail when a recorded indicator disappears. After deleting `.pnp.cjs` it only asserts the file is gone and never asks whether a matching receipt would still skip, so a skip-on-missing-output bug would still pass.
- grok / Test quality / observed: test/onboard.test.ts:193
  Finding: Dry-run must preview an approved install without running it or writing a receipt. The existing dry-run path still declares no install command, so a dry-run that executed `pnpm` or wrote `coord-dependency-install.json` would not fail this assertion.
- grok / Simplicity / observed: src/dependencyInstall.ts:1
  Finding: One shared install module, existing fixtures, and the approved 16-path map keep the change focused. Extra confirmation after selecting a proposal is small compared with the recovery and re-read gaps.
- antigravity / Correctness / observed: src/dependencyInstall.ts:653
  Finding: Fresh start and onboarding inspect each prepared clone, invalidate the receipt before spawn, restore tracked mutations with literal pathspecs, and refuse a redirected install folder. Nested and root Node pins are resolved from the inherited environment so a root pin cannot mask a subfolder pin.
- antigravity / Test quality / observed: test/onboard.test.ts:673
  Finding: The system tests cover interactive approval, noninteractive skip, dry-run, clone pre-commit, skip of current receipts, single-clone refresh, shared lockfile refresh, nested pin changes, partial-failure retry, tracked recovery, symlink refusal, Yarn PnP excludes, and a repository with no lockfile.
- antigravity / Simplicity / observed: src/dependencyInstall.ts:205
  Finding: The install module, discovery notes, receipt schema, and doctor probes are larger than the shared clone-preparation path needs. `unresolvableCommands` also re-checks `config.dependencyInstall` after generated checks, which duplicates the frozen install target when an owner override already replaced that check.
- antigravity / Coverage / risk: src/dependencyInstall.ts:673
  Finding: A failed clone stops the remaining roster. Earlier successes stay in place and the start still exits nonzero, but later stale clones wait until the next start.
- grok / Coverage / risk: src/dependencyInstall.ts:387
  Finding: `prepareCloneInstalls` throws on the first clone failure, so later clones are not refreshed in that start. Successful earlier clones keep their receipts.
- codex / Coverage / observed: src/dependencyInstall.ts:181
  Finding: Each selected clone is prepared independently, later clones still run after an earlier failure, and the combined error still exits nonzero before success or launch.
- codex / Scope / observed: src/dependencyInstall.ts:1
  Finding: The pin stays inside the approved product paths, adds only `src/dependencyInstall.ts`, and reuses declaration parsing, workspace config writes, clone excludes, doctor, and the verification runner.
