# Issue 312 implementation comparison

## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| antigravity | `5a6ff6e2c69f4ac306da3b874a7b77419aac7a16` | 4 | 3 | 1 | 4 | 4 | 4 | 83.75 | 0 | 83.75 | none |
| codex | `005abe42f26a5c4de413b51e31db7e74679151b3` | 4 | 4 | 1 | 4 | 4 | 4 | 88.75 | 0 | 88.75 | none |
| claude | `e32af6e8ac6f5a61e5942d3583878b8b7a8e9dd5` | 4 | 3 | 3 | 4 | 4 | 4 | 91.25 | 0 | 91.25 | none |

- selected-plan from codex: `08c4907ea2582a1acba30ed6a896ff60665c7af7`

No implementation includes a check proposal, and the action lists no recorded checks for any
pin. One of the three implementations is mine.

- antigravity / Regression / observed: repro `pnpm test:fast` at the pin in a prebuilt clone: exit 1, 1094 passed, 1 failed
  Finding: `test/runLoop.recovery.test.ts:392` must finish within the 15s default when the fast tier runs normally. It creates and commits 1,200 files, which took about 1.3s when it ran near the end of the unsplit file. Beside the other new Git-heavy files it took 18.5s and timed out, failing the tier. Other Vitest processes were present in 17 of 27 samples of this run, so outside load contributed. The codex pin has the same test and limit and failed without that load.
- antigravity / Coverage / observed: requirement plan Tests step 4, report before-and-after full-tier results
  Finding: the plan requires wall times, slowest files, counts and any timeouts for both tiers in both layouts. The pinned commit message is one line, and neither the readiness signal nor another commit on the branch gives figures, so a reader cannot tell whether the split helped or what it slowed down. The runs may have been made but not published.
- antigravity / Correctness / observed: repro `vitest list` at the pin compared with the baseline
  Finding: strength. All 96 installer and 273 run-loop names match with duplicates kept, tier membership is as planned, and lint and typecheck exit 0. Every original non-import line is present, and the only additions are the reopened describe wrappers.
- codex / Regression / observed: repro `pnpm test:fast` at the pin in a prebuilt clone: exit 1, 1094 passed, 1 failed
  Finding: `test/runLoop.recovery.test.ts:389` must finish within the 15s default when the fast tier runs normally. It took 16.6s and timed out, with no other Vitest process in any of 21 samples, so the split alone can fail a required check. The failure is intermittent, because the commit message records passing fast runs.
- codex / Coverage / observed: requirement plan Tests step 4, report before-and-after full-tier results
  Finding: strength. The commit message gives matched times for both tiers (system 189.11s to 96.12s, fast 131.66s to 89.18s), names the slowest files and openly reports the timeouts seen under load, including eight installer timeouts after the split.
- codex / Correctness / observed: repro `vitest list` at the pin compared with the baseline
  Finding: strength. Names, duplicates and tier membership match the baseline, lint and typecheck exit 0, and every original non-import line is present with only the reopened describe wrappers added.
- claude / Coverage / observed: test/runLoop.recovery.test.ts:409
  Finding: the plan says to keep timeouts intact. This pin raises three tests from the 15s default to 30s, here and at `test/install.terminalProfiles.test.ts:75` and `test/install.mailbox.test.ts:218`. A hang in one of them now takes twice as long to report. The commit message discloses the departure and gives timings for each. In the paired quiet runs the three took 16.7s, 14.9s and 12.9s after the split.
- claude / Regression / risk: test/runLoop.recovery.test.ts:409
  Finding: added parallelism must not push other tests past their limits. The longer limits cover only three tests, while contention also slowed untouched files: `doctor` from 76.2s to 100.2s and `prepareAgentBranch` from 42.7s to 80.0s in a quiet pair. A heavily loaded machine could still time out others, as codex's loaded run shows for this layout. The full system tier was timed before the two installer limits were added, and at the final code only those two files were rerun.
- claude / Correctness / observed: repro `pnpm test:fast` in a prebuilt clone with the pinned run-loop files: exit 0, 1095 passed
  Finding: strength. The same 1,200-file test took 16.7s with no other Vitest process sampled and passed under its 30s limit. Names, duplicates and tier membership match the baseline, and lint and typecheck exit 0. Apart from those limits and one comment, every original non-import line is present.

### How the implementations differ

The three pins are nearly the same change. All follow the plan's fifteen-file mapping, put the
same helpers in the same two support modules, use the `test/install.*.test.ts` glob in both
configs, and limit the event-loop helper to a comment edit. All changed product paths are
approved. Ignoring imports, the test and fixture code differs only in the three time limits, one
comment, and the position of `ownerViews` within codex's runner file. Equal ratings for test
quality, simplicity and scope reflect that.

The coverage and regression ratings therefore turn on two questions: whether the thin time
limits were addressed, and whether the required measurements were published.

### Measured effect of the shared layout

These are my runs in identical prebuilt clones on a 12-CPU Mac, with no other Vitest process
sampled and every test passing in both layouts. The split clone held my files, before the two
installer limits were added.

| Tier | Before | After | Slowest file after |
| --- | --- | --- | --- |
| `test:system` | 198.1s | 106.8s | `onboard` 105.8s |
| `test:fast` | 111.5s | 101.0s | `doctor` 100.2s |

The fast-tier gain varies. Codex measured a larger one, while my first run, without cached file
durations, showed none (110.3s in both layouts).

### Limits of this comparison

- I ran the fast tier once at each peer pin, not repeatedly, so I have no failure rate.
- I did not run the system tier at either peer pin. The thin installer margins there are inferred
  from the same test bodies in my clone.
- I read codex's timings from its commit message and did not reproduce them.
