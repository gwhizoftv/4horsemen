## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| codex | `1860de154f42ccd240aa3ec22300247a9cd2bb68` | 3 | 4 | 2 | 3 | 4 | 4 | 80 | 0 | 80 | none |
| grok | `da43cddaa883d42871237871770385930143ac57` | 1 | 2 | 1 | 3 | 3 | 4 | 46.25 | 0 | 46.25 | Correctness, Regression |
| antigravity | `3136c7e4e3a6ccabe8be4c1301733ffe108a5f3a` | 1 | 3 | 2 | 3 | 3 | 4 | 55 | 0 | 55 | Correctness |

- selected-plan from codex: `847c032e2748af804edf56b0af44cbaf78cd3515`

I read the pinned source and tests against issue #337 and the selected plan. The action supplied no coordinator check results or proposed checks. I ran independent Node probes against the same production entry points at each pin, using disposable Git fixtures where the behavior depended on Git. I did not run the implementation test files or suites. The ratings assess the available code, tests and probe results. No suite pass is assumed.

All three stay within the 16 approved product paths. Each adds one dependency module, extends the same four test files, updates the two setup guides and retains branch preparation, config locking and verification scheduling. All three offer the six root-based proposals, store a separate approval, refresh after checkout and carry the install directory in the frozen final list. None adds an install to the commit hooks or changes package dependencies.

For the revocation check I used the clone exclude writer twice, first with an approved pnpm install and then with approval cleared. In each fixture without product ignore rules, `git ls-files --others --exclude-standard` went from empty to `node_modules/pkg`. The existing checkout guard in `src/prepareAgentBranch.ts:59` blocks untracked work.

### Codex

- codex / Coverage / observed: src/install.ts:501
  Finding: Approval must stay tied to the repository and reviewed settings. This checks the origin, declaration and previous config again before wiring. The CLI filters foreign decisions before prompting, and `src/setupWorkspace.ts:220` reconciles generated checks for direct callers as well.
- codex / Correctness / observed: repro withInstallCheck with owner argv ["yarn"] returned two install invocations
  Finding: `src/projectChecks.ts:399` must preserve an owner's existing install without prepending another. With approved `yarn install --immutable` and owner steps `yarn` and `yarn test`, the result runs both the generated install and Yarn's implicit install before the test.
- codex / Correctness / observed: repro git mv original.txt moved.txt followed by exit 9 restored the file and index
  Finding: `src/dependencyInstall.ts:95` disables rename collapsing and restores literal paths against the captured commit. The original returned, `git write-tree` matched the original tree, and the failure retained exit 9 and the final diagnostic. A new file staged and then edited also left a clean index.
- codex / Regression / risk: src/setupWorkspace.ts:710
  Finding: Revoking execution should leave the clone usable. The exclude rewrite exposes the retained dependency tree in the revocation check, so an otherwise clean clone can fail the next branch preparation before refresh.
- codex / Regression / risk: src/verificationRunner.ts:278
  Finding: A bad generated folder should produce a check failure the gate can report. Resolution throws before the logging and attempt loop. A redirected folder rejects the promise, as `test/verificationRunner.test.ts:265` expects, bypassing the failed-result handling in `src/runLoop.ts:3094`.
- codex / Test quality / observed: test/onboard.test.ts:128
  Finding: The two-clone test checks actual cwd, locked argv, distinct ambient and pinned Node versions, and precommit consumption. Removing a PnP loader before resume at line 148 makes an accidental refresh observable. The nested clone case at lines 162 and 196 uses the running Node version for both the pin and expectation, so an ambient Node of that version also satisfies the assertion.

### Grok

- grok / Correctness / critical: repro git mv original.txt moved.txt followed by exit 9 left original.txt missing and the index changed
  Finding: `src/dependencyInstall.ts:283` must restore originally tracked paths on every exit when HEAD is unchanged. The NUL-separated rename source has no status prefix. Slicing three characters off both records lost the original name, and `git write-tree` differed from the starting tree after recovery.
  Repair: Decode both rename records or disable rename detection, use literal paths, check Git exit codes and verify the restored bytes and index while preserving newly created files.
- grok / Coverage / observed: src/dependencyInstall.ts:355
  Finding: A failing installer must report its status and bounded output tail even when it changed tracked files. The rename probe printed `end-diagnostic` and exited 9. The mutation branch reported only a repair request. Lines 306 and 315 also read and expand the entire log before taking the last 20 lines, leaving a single long line unbounded.
- grok / Coverage / risk: src/install.ts:496
  Finding: Installation must revalidate the reviewed inputs before acting. The CLI passes the earlier decision at `src/cli.ts:1694` and this branch prefers it over the reread declaration and origin check. A declaration changed to `null` during selection can still result in the old command running.
- grok / Coverage / observed: src/projectChecks.ts:496
  Finding: Selecting a fully displayed proposal should authorize it once. Selecting the detected command opens a second approval prompt. In the custom flow, lines 503–504 treat cancellation at either path prompt as a blank answer and advance to confirmation.
- grok / Regression / critical: repro removeInstallReceipt deleted a regular file containing {"version":1,"unrelated":true}
  Finding: `src/dependencyInstall.ts:263` must establish coordinator ownership before deleting retained-clone metadata. Version alone authorized deletion at the receipt path even though the file had neither a digest nor output records.
  Repair: Validate the complete owned receipt format and leave unverifiable files in place with a diagnostic.
- grok / Regression / observed: repro prepareCloneInstalls with dryRun true invoked a recording node --version twice
  Finding: `src/dependencyInstall.ts:333` must preview without running tools. In an existing clone with `package.json` and no pin, environment resolution ran twice before the dry-run return. No installer ran.
- grok / Regression / risk: src/install.ts:593
  Finding: Revocation must leave prepared clones usable. Passing an empty extra list to the managed exclude writer exposed the retained package in the revocation check and can block the next issue.
- grok / Regression / risk: src/verificationRunner.ts:279
  Finding: Folder errors should reach the gate as failed checks. A missing project directory throws during resolution before the command attempt, bypassing the normal failure log and result.
- grok / Test quality / observed: test/verify-config.test.ts:919
  Finding: Deleting a recorded PnP loader should test the freshness decision. This assertion checks only that the test itself removed the file, so it passes if receipt validation ignores PnP. The two-clone test at `test/onboard.test.ts:728` does exercise actual precommit use and subsequent lockfile refresh.
- grok / Simplicity / observed: src/dependencyInstall.ts:321
  Finding: A freshness decision and execution should share one resolved project. `prepareCloneInstall` resolves at line 333, then `cloneInstallCurrent` resolves again, duplicating pin discovery even on a skip. Final-list reconciliation is localized and correctly preserves both bare Yarn and explicit owner installs.

### Antigravity

- antigravity / Correctness / critical: repro sh -c 'echo marker > vendor/ran' wrote through a symlink into a sibling fixture
  Finding: `src/dependencyInstall.ts:385` must reject a redirected declared output before launch. With `outputPath` set to `vendor` and no receipt, the early stale return allowed execution. The post-install check at line 692 reported the symlink only after the marker existed outside the clone.
  Repair: Check the declared output and existing path components for containment and symlinks before every spawn, including first install and changed inputs. Retain post-install validation.
- antigravity / Correctness / observed: repro stage generated.txt then append a second line left a changed index
  Finding: `src/dependencyInstall.ts:488` must unstage new entries while retaining their worktree contents. `git rm --cached` refused when staged and working contents differed. Recovery reported the failure but left the addition staged. The rename probe did restore the original file and index and preserved the exit diagnostic.
- antigravity / Correctness / observed: repro reconcileFinalChecks with yarn --version and yarn test returned only those two commands
  Finding: `src/projectChecks.ts:541` must suppress the prerequisite only for an owner install. Treating every leading Yarn flag as installation removed the approved locked install from a fresh worktree that only prints the version before testing.
- antigravity / Correctness / observed: repro two identical preparations creating ignored pubspec.lock ran the installer twice
  Finding: `src/dependencyInstall.ts:702` must recognize the outputs and inputs of a successful install. Saving the pre-install fingerprint recorded the lock as absent. A command that created the ignored lock and Flutter package config ran again on the next unchanged preparation.
- antigravity / Coverage / risk: src/install.ts:545
  Finding: Approval must still match the resolved repository at execution. Lines 538–544 recheck the saved config and declaration, but the CLI passes the previously selected decision at `src/cli.ts:1704` without its reviewed origin. If the remote changes during selection, line 553 can reuse the old approval despite a failed origin match.
- antigravity / Regression / observed: repro ensureClonesDependencies with dryRun true invoked a recording node --version once
  Finding: `src/dependencyInstall.ts:578` must keep preview free of install probes. An existing unpinned Node clone ran the version probe in freshness inspection before the guard at line 590.
- antigravity / Regression / risk: src/install.ts:668
  Finding: Revocation should keep generated dependencies from obstructing checkout. The manager-specific exclusions are narrow while enabled, but clearing approval exposed the retained package in the revocation check and can block the next issue.
- antigravity / Regression / risk: src/hookPolicy.ts:142
  Finding: Doctor should check an active issue against its frozen policy. The merge at `src/doctor.ts:536` retains the current workspace install, which is added alongside the frozen command. Re-onboarding with a new folder absent on the issue branch can make doctor flag a command the issue will never run.
- antigravity / Test quality / observed: test/onboard.test.ts:848
  Finding: Resume must skip preparation even when an output is missing. Both clones are current during this assertion, so an erroneous freshness check would also leave the run count unchanged. Deletion at line 860 does exercise selective fresh-start repair. The worktree test at `test/verificationRunner.test.ts:436` distinguishes the nested and root Node versions and checks literal argv.
- antigravity / Simplicity / observed: src/projectChecks.ts:673
  Finding: Saved settings should have one Keep or Change flow. This adds a second summary and decision tree alongside the one at line 355. The two paths now display different fields and require parallel maintenance. The verification runner at `src/verificationRunner.ts:288` does preserve structured failure reporting for a redirected folder.
