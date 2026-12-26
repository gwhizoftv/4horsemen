# Issue 313 implementation comparison

## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| codex | `24a0dd681a165b91b4bc3a490402b3ca02b27a27` | 4 | 4 | 3 | 4 | 4 | 4 | 96.25 | 0 | 96.25 | none |
| claude | `d7cfccd3ff00f757da90f2daacd7fde92851c719` | 4 | 3 | 4 | 4 | 3 | 4 | 92.5 | 0 | 92.5 | none |

- selected-plan from codex: `a00aa0cadb02dd2e0ff95eb8dc086393367b78cc`

Both implement the same plan table. They change the same 27 approved product files, reuse the two existing support modules, add one document each, and leave the runtime alone apart from the instruction text in `src/steps.ts`. Neither proposes a check.

- codex / Regression / observed: test/support/installFixture.ts:46
  Finding: A wrapper used for an install must still build first, as `product` did. `localProduct` no longer calls `ensureBuilt`, so on a checkout without `dist`, `vitest run --config vitest.system.config.ts test/install.setup.test.ts -t "preflight before effects"` fails 2 of 4 tests. The cases at test/install.setup.test.ts:230 and 236 get "is not built" in place of the declaration and adoption errors they assert. The baseline and the claude pin pass the same command without `dist`. The impact is limited to filtered runs: the whole file passes 18 of 18 without `dist`, because earlier cases trigger the build. Smallest fix: call `ensureBuilt()` in `localProduct`.
- codex / Correctness / observed: repro traced run of the 20 changed suites at 085a8dd0d2797b9bfdb41db595cbdb1c6fd5f6f2, 492 of 493 passed
  Finding: Strength. The reductions remove 34 `git init`, 175 bare `git init`, 16 bare clones and 15 clones, which is the plan's 240, and no case gained a failed fetch or push (62 before and after). The one failure was caused by my read-only copy of the exported files. It passes in a writable copy of the bound pin. The bound pin differs from the traced one only in two test files, `agentLanguage` and `doctor`, and all 45 tests in those pass on it. Typecheck and lint also pass on the bound pin.
- codex / Coverage / observed: docs/issue-313-fixture-audit.md:39
  Finding: Strength. The audit reports the installer's own warning stream, 16 `could not fetch origin/main` lines in the same six cases before and after, as well as transfer outcomes. It also has one row per creating test and counts the bootstrap and wipe clones that a plain trace misses.
- codex / Test quality / observed: test/doctor.test.ts:145
  Finding: Strength. The healthy install case compares the seeded tracking tip with the product commit, so a wrong seed fails directly. The empty workspace, absent origin and exact directory listing checks are also in existing cases.
- claude / Coverage / observed: docs/issue-313-fixture-audit.md:77
  Finding: The plan's migration acceptance requires comparing the installer's warning stream, including discarded messages, and says exit codes alone cannot identify it. This audit compares fetch, pull and push exit codes and infers that no case newly logs `could not fetch origin/`. The logger was not observed, so a warning that moved between installs in the same case would not be reported.
- claude / Simplicity / observed: test/support/installFixture.ts:23
  Finding: A shared module should export only what its callers use. `fixtures` is still exported, although this change removed its only importer, `test/install.uninstall.test.ts`. A later suite can push to the registry directly and bypass `register`. Smallest fix: drop `export`.
- claude / Correctness / observed: repro full suites with the bound pin's product code, 1103 fast, 372 system and 2 e2e cases
  Finding: Strength. Nine cases exceeded their time limits while the suites ran together on a busy machine, 2 fast and 7 system. All 94 tests in those seven files passed on a rerun. Typecheck and lint pass. The traced migration at the earlier pin c6ae30e174256216f7e8af72ad54b7c183d4b1ae showed the same per-type savings as codex and no new failed transfer.
- claude / Regression / observed: test/support/installFixture.ts:44
  Finding: Strength. Every wrapper used for an install still calls `ensureBuilt`, so the preflight cases pass alone from an unbuilt checkout.
- claude / Test quality / observed: test/install.setup.test.ts:228
  Finding: Strength. The invalid agent case now lists the exact files left behind. The baseline filtered its expected list by what was present, so it could not detect a new origin. The seeded tip is checked at test/doctor.test.ts:147.
