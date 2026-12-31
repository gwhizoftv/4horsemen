# Issue 381 implementation comparison

## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `4fa024a612de430caefd729b2ded27ee6e5b39b2` | 4 | 4 | 4 | 3 | 4 | 4 | 96.25 | 0 | 96.25 | none |
| codex | `e318d08ec6c56e328717dd757a5709bb449d8f5d` | 3 | 4 | 4 | 4 | 4 | 4 | 91.25 | 0 | 91.25 | none |
| antigravity | `0f1a38a74c187c57ab52cda3e787571b548ce4f9` | 3 | 4 | 4 | 4 | 3 | 4 | 88.75 | 0 | 88.75 | none |
| grok | `68f6ca4a9495296e7f099eef2bc231e28bf4436a` | 3 | 4 | 4 | 3 | 3 | 4 | 85 | 0 | 85 | none |
| muse | `817625668908a0932f2d90a6b5aaa4bd4397c881` | 3 | 3 | 4 | 4 | 4 | 4 | 86.25 | 0 | 86.25 | none |

- selected-plan from codex: `fac67ef3d5c6e2490d3e7ac3f16f90807e11b600`

No pin has a check proposal, and the action lists no recorded check results. I treat those results as missing, not
as passes, and ran no implementation's test files.

I ran the same two checks on every pin, using disposable installs built from its files:

1. **Real update.** The saved origin was a deleted path, `COORD_SOURCE` was the relative path `../source`, `GIT_DIR` was
   poisoned, and the source was one commit ahead. The real bootstrap, install and build ran. All five exited 0,
   reached the new commit, kept the saved origin and removed the temporary clone.
2. **Ctrl-C.** The cloned bootstrap was replaced by a sleep, then SIGINT was sent to the foreground process group.
   Results differed and are cited below.

- claude / Correctness / observed: repro SIGINT to the update's process group during bootstrap; exit 1, 0 temporary clones left
  Finding: The temporary clone must be removed after an interrupted update. This pin keeps the parent alive until the child ends, so cleanup runs and the update reports failure.
- claude / Test quality / observed: test/cli.test.ts:4228
  Finding: Tests should protect behavior the code adds deliberately. No case covers the SIGINT handler at src/cli.ts:695, so deleting it would leave the tests passing while interrupted updates leak their clone. The source, environment, credential and cleanup assertions are otherwise strong.
- codex / Correctness / observed: src/cli.ts:694
  Finding: The plan requires the temporary directory always to be removed. SIGINT ends Node before this finally block, and the Ctrl-C check left 1 full clone in the temporary directory. The next update still works.
- codex / Simplicity / observed: src/cli.ts:652
  Finding: A strength. One short helper covers the whole sequence, with a single remote classifier and the injected interactive function used directly.
- codex / Test quality / observed: test/cli.test.ts:65
  Finding: A strength. The compact table compares the full child environment exactly and checks both child commands, all source routes, failure statuses, redaction and removal.
- antigravity / Correctness / observed: src/cli.ts:2002
  Finding: The plan requires the temporary directory always to be removed. SIGINT ends Node before this finally block, and the Ctrl-C check left 1 full clone in the temporary directory. The next update still works.
- antigravity / Simplicity / observed: src/cli.ts:1915
  Finding: Command dispatch should stay readable. About 100 lines of update logic sit inline in runCli, with stage-specific error wrappers and a second blank or option-like check after the first, so a change to the sequence must be made inside the dispatcher.
- antigravity / Test quality / observed: test/bootstrap.test.ts:317
  Finding: A strength. It is the only pin that also tests empty sources, relative update paths, conflicting options and a missing install root, all with the cheap fixture.
- grok / Correctness / observed: src/cli.ts:2042
  Finding: The plan requires the temporary directory always to be removed. SIGINT ends Node before this finally block, and the Ctrl-C check left 1 full clone in the temporary directory. The next update still works.
- grok / Test quality / observed: test/cli.test.ts:4849
  Finding: The tests must show that the clone exists while bootstrap runs. The fake bootstrap checks only its arguments, and existence is checked only afterwards, so code that deleted the directory before bootstrap would pass although every real update would fail.
- grok / Simplicity / observed: src/cli.ts:1931
  Finding: Command dispatch should stay readable. About 115 lines sit inline in runCli, and overlapping helpers at src/cli.ts:667 to 676 classify URLs twice, once for origins and once for overrides, so the two rules can drift.
- muse / Correctness / observed: src/cli.ts:756
  Finding: The plan requires the temporary directory always to be removed. SIGINT ends Node before this finally block, and the Ctrl-C check left 1 full clone in the temporary directory. The next update still works.
- muse / Coverage / observed: src/cli.ts:737
  Finding: The plan requires nonzero child status to be propagated. A failed clone throws, so Git's status 128 becomes exit 2, which is also the invalid-argument status. The test at test/cli.test.ts:1887 fixes that result. Status 128 appears only in the message; bootstrap status is propagated correctly.
- muse / Simplicity / observed: src/cli.ts:743
  Finding: A strength. The update is a separate function with source selection split out, keeping command dispatch short.

All five change only the approved files, add no files or dependencies, reuse bootstrap for install and build, and keep the
ordinary `origin/main` update commands. Each keeps the token-stripping behavior of the existing GitHub sign-in command
and extends the real-Git bootstrap test, which would catch the original stale-origin failure.

The Ctrl-C gap is a leftover directory and not a failed update, so it costs one point in four. I wrote one of these
implementations and it is the one that handles this case, so readers should weigh that rating with that in mind.
