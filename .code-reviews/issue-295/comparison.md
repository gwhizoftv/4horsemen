# Implementation comparison, issue 295

Pins compared:

- codex: `652003cf0fd3d43c6823d456f6097c29dc3a8223`
- claude: `159d724e2999e2585bfd4bb78da828b4a0e4c3e0` (my own implementation)
- antigravity: `18b716ed2c65e3d0ef35d5fef8df10f28f9ea810`

## Comparison

**Recommendation: claude `159d724e`.** Codex `652003cf` is the smallest change and a close second: it needs C1 to C3 below, all small. Antigravity `18b716ed` needs A1 to A3 and is the largest. I wrote the claude pin, so the claims that separate the pins are given as reproducible cases.

### What I ran

I ran one temporary probe file, unchanged, against scratch copies of the three pins, with real `install`, `doctor` and `uninstall` calls on fixture products. The corrupt-index case also ran on the baseline source. I did not run the peers' suites, and this action supplied no recorded results for any pin, so nothing here says that a peer's suite passes. For the claude pin only, its own commit hook ran `check:fast` successfully.

| Case | codex | claude | antigravity | baseline |
| --- | --- | --- | --- | --- |
| `doctor`, one clone's index corrupt | throws, no report | finding `cloneMissing`, code 19 | throws, no report | reports, code 0 |
| `uninstall`, second clone's index corrupt | throws after unwiring the first clone | throws before changing any clone | throws after unwiring the first clone | completes |
| Then `uninstall --delete-clones` | throws | completes | throws | not comparable |
| `--write-product`, reinstall without it, uninstall | `AGENTS.md` removed | `AGENTS.md` removed | `AGENTS.md` orphaned | not run |
| Uninstall with a tracked hook and an edited shim | neither reported | both in `kept` | hook logged, shim in `kept` | not run |
| Hook tracked, `core.worktree` redirected | inspected as `current` | throws | inspected as `current` | not run |
| Hook staged for removal but still in `HEAD` | tracked | tracked | tracked | not run |
| Corrupt branch ref | throws | throws | throws | not run |

### Shared by all three

All three stay within the 41 approved product paths, add no product files or dependencies, and leave scheduling, locking and run-loop topology alone. Each publishes `protocol.md` before `action.md` through `writeAction`, states the essential rules in both submission modes, removes the overlay, checks both the index and `HEAD` without regard to case under a 64 MiB limit, keeps doctor warnings out of the exit code, refuses to bind containment to tracked or foreign hook files, and stops typing a blind `a` at Claude.

### Findings: codex `652003cf`

**C1. `src/doctor.ts:318`, with `src/gitExec.ts:103`.** Rule: a clone that cannot be inspected must become a doctor finding, not end the report. `inspectAgentLifecycleHooks` now throws when Git cannot list the index, and `checkClone` does not catch it. Failure: with two agents and a corrupt `.git/index` in one clone, `coord doctor` exits with an exception and reports nothing about either clone. The baseline returned a report, so this is a regression in the command used to diagnose the damage. Test: write garbage to one clone's `.git/index` and expect `report(fixture).findings` to name that clone.

**C2. `src/install.ts:731`.** Rule: an inventory failure must be found before uninstall starts removing things, and must not prevent deleting the clone that caused it. The tracking check runs inside the per-clone loop, including under `--delete-clones`. Failure: a corrupt index in the second clone aborts uninstall after the first clone's hooks are gone, and `--delete-clones` then fails on the same clone, so coord cannot finish the uninstall until the clone is repaired or removed by hand. Test: corrupt the second clone's index, expect uninstall to throw with the first clone's hooks still present, then expect `deleteClones: true` to succeed.

**C3. `src/install.ts:731` and `src/setupWorkspace.ts:617`.** Rule: the plan requires uninstall to distinguish a tracked skip from an owner edit. `removeAgentLifecycleHooks` returns the same result for a tracked file as for a missing one, and `removeGitWrapper` returns silently on an edited shim. Failure: with a tracked `.codex/hooks.json` and an edited `.coord/bin/git`, both files stay but `kept` is empty and the log mentions neither, so the owner is not told why the clone is still dirty. Test: assert that `kept` names both paths.

**C4 (minor). `src/gitExec.ts:108`.** Rule: a repository that does not resolve to the intended root must not be read as "nothing tracked". Failure: with `core.worktree` redirected, a tracked hook file is inspected as `current`. Install refuses such a clone earlier, so I found no overwrite through that path.

Strengths: the smallest source change (about +324/-599 lines), the tightest tests (+358/-303), and correct `AGENTS.md` ownership across reinstalls. `hasManagedGuard` matches the exact managed command prefix.

### Findings: antigravity `18b716ed`

**A1. `src/agentsProtocol.ts:68`.** Rule: the plan requires `wroteAgentsMd` ownership to survive an unchanged reinstall. `computeWroteProductAgentsMd` returns `false` whenever the current run lacks `--write-product`. Failure: install with `--write-product`, run a plain `coord install`, then uninstall. The stamp has become `false` and the unchanged generated `AGENTS.md` is left in the product permanently. Its reinstall test repeats the flag, so it misses this. Test: reinstall with `writeProduct: false` and expect the file to be gone after uninstall.

**A2. `src/doctor.ts:321`.** Same rule and failure as C1: `coord doctor` throws on a corrupt clone index where the baseline reported.

**A3. `src/install.ts:753`.** Same rule and failure as C2: uninstall stops half done, and `--delete-clones` fails too.

**A4 (minor). `src/cli.ts:386`.** Rule: shipped help must describe current behavior. Failure: help still says `coord reset-clones` will "lift overlay, checkout origin/base, restore overlay", although the overlay no longer exists. `docs/coord-driver.md:564` also still names "the protocol overlay".

**A5 (minor). `src/gitExec.ts`, `findTrackedPaths`.** Same as C4 for a redirected worktree.

Strengths: it reports an edited shim on uninstall, and logs tracked hook skips. Scope: it is the largest change (about +674/-539 source, +651/-325 tests). Much of the excess is target maps, extra outcome types, nested error handling around temporary files and pruning of empty directories, which the issue does not need.

### Findings: claude `159d724e`

No blocking finding. Weaknesses a reviewer should weigh:

- **Size.** It adds about 100 more source lines than codex (+431/-580) and more tests (+439/-309).
- **Repeated listings. `src/doctor.ts` and `src/install.ts:736`.** Rule: preflights should not repeat work needlessly. `trackedPaths(clone, [])` lists the index and `HEAD` only to prove they are readable, and the later checks list them again. The cost is time on large repositories, not a wrong result.
- **Uninstall is stricter than the baseline.** Without `--delete-clones`, it refuses when any clone's index is unreadable, where the baseline completed. This follows from the plan's rule to stop on a broken inventory. It refuses before changing anything, and `--delete-clones` still works.

### Coverage and reuse

All three extend existing test files and fixtures. Each tests case aliases, listings over 1 MiB, tracked lock contents, tracked files through uninstall and an edited shim. Only the claude pin handles C1 and C2 correctly, but its tests do not cover either case directly; the two tests sketched above would be worth adding to whichever pin is chosen.

None of the pins proves that live Claude, Codex and Antigravity sessions can read both runtime files. That manual check remains before release.
