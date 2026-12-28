# Issue 354: stop the clone-preparation test timing out, and name the test that failed

Two small changes: share one seeded origin between the clones in the slow test,
and let the failure excerpt use the test runner's own list of failed tests.

## Cause of the slowdown

The test did not gain work. It now runs while the machine is busiest.

Its work is almost all synchronous Git and file operations. `seedClone()` runs
15 Git commands, and the test calls it four times. That work takes 7 to 8 times
longer beside the run-loop suites than on an idle machine.

I read the 19 preserved full-check logs. "Starts at" is the sum of the earlier
tests in the same file. "Files at once" is Vitest's summed test time divided by
wall time for the fast suite.

| Checks | Files at once | Test starts at | Test takes | What changed |
| --- | --- | --- | --- | --- |
| #309 | 2.7 | 17 s | 3.2 s | One large `runLoop` file, few neighbours |
| #312, #307, #317 | 7.3–7.4 | 53–54 s | 5.5–5.8 s | `e32af6e8` split the suites, so many more files run together. The test started after several had finished |
| #313, #294, #329, #337 | 7.5 | 30–38 s | 14.0–14.2 s | With `085a8dd0`, earlier tests in this file take less time, so this one starts 15–24 s sooner, in the busy period |
| #343, #341, #351 | 7.6–8.1 | 36–38 s | 17.2–18.3 s | `runLoop.decisions` grew from 31 s (38 tests) to 66–90 s (58–74 tests). It used to finish before this test started and now runs beside it |

The per-test times in #307 and #313 show the same thing. Ten of the
eleven earlier tests got faster, while this one went from 5.5 s to 14.0 s.

I reproduced it on this machine with no code change, running eight files that
overlap this test (six `runLoop` files, `verificationRunner` and `doctor`):

| Measurement | Idle | Beside those files |
| --- | --- | --- |
| Four `seedClone()` setups, as now | 1.5 s | 10.8 s and 12.2 s |
| One setup plus three copied clones, as proposed | 0.4 s | 4.3 s and 4.0 s |
| The real test, unchanged | 2.6 s | 14.3 s |

Limits of this evidence:

- I did not identify which operating-system resource is contended. Launching a
  trivial process is only 1.75 times slower with 11 workers. Turning off Git's
  disk flush made no difference with 11 workers (845 ms against 804 ms).
- The clone guard blocks `git show`, so I did not read the two commits. Their
  effect is inferred from the logs, their dates and the issue text.
- My shell uses coord's Git wrapper, which adds a little to every Git command.

The implementer should repeat the first paragraph and first table in the
implementation commit message, because this plan is removed before the pull
request. The first acceptance criterion also asks for the cause on issue #354.
No action authorizes agents to comment there, so posting it is left to the owner.

## Exact File List to be changed or deleted

- `test/prepareAgentBranch.test.ts`
  - Import `cpSync`.
  - Add one helper beside `seedClone()`:

    ```ts
    /** Another independent clone of the same origin. Copying avoids 15 Git commands, which are slow beside other suites (#354). */
    const copyClone = (source: ReturnType<typeof seedClone>, name: string) => {
      const clone = join(source.clone, "..", name);
      cpSync(source.clone, clone, { recursive: true });
      return { ...source, clone };
    };
    ```

  - In "refuses the whole batch on unpushed commits, dirt or a local base ahead,
    changing nothing", seed `clean` and make `unpushed`, `dirty` and `ahead` with
    `copyClone`, before any of them is modified. Change nothing else in the test.
  - In "returns clean, published clones to base and keeps branch refs and base
    instructions", make `b` a copy of `a`. This test took 12.6–13.8 s in every
    check from #294 on, so it is the next one to reach the same limit.
- `src/verificationRunner.ts`, in `failureDiagnostics` only
  - While scanning each stream, recognize Vitest's `Failed Tests N` and
    `Failed Suites N` headings after color codes are stripped. Inside a section,
    collect each `FAIL …` line and the first nonblank line after it that is not
    another `FAIL` line, which is the error message. Tests that share an error are
    listed together above one message.
  - Keep the section open to the end of that stream. Do not close it at a ruler
    such as `⎯⎯[1/4]⎯`: when tests share an error, the last ruler of four failures
    reads `[3/4]`.
  - If anything was collected, build the excerpt from those lines alone.
    Otherwise build it exactly as now. Keep the stream tag, worktree replacement,
    eight-line, 512-character and 2,048-character limits.
  - Do not change `signature`. It must still compare the complete evidence.
- `src/runLoop.ts`, in `verifyCandidateChecks` only
  - Add `verified.excerpt` to the rejected item when it is not empty, in the
    same form the final check uses: `candidate check <failure>: <excerpt> (log: …)`.
    Today this message names only the command and log, so an agent corrected at
    this gate would not see the failed test.
- `test/runLoop.verification.test.ts`
  - Extend two existing tests, as described under Tests.

Nothing is deleted.

## Exact file list to be created

None.

## Reuse and Scope

Reused as they are:

- `seedClone()`, `workspaceRoot()` and the `afterEach` cleanup. Copies sit inside
  the seeded workspace, so existing cleanup removes them.
- `cpSync`, already used for fixtures in `test/hookSync.test.ts`.
- `failureDiagnostics` and its stream loop, color stripping and limits.
- The path from `excerpt` to the owner's summary and to "Correct these
  outstanding items" in the agent's action. `verifyFinalizationChecks` already
  puts the excerpt in `outstanding`, so correcting the excerpt corrects both.
- `gateFixture` and the existing table of baseline modes in
  `test/runLoop.verification.test.ts`.

No new file, dependency, configuration or abstraction is needed.

Left out:

- Failure signatures, baseline matching and repeated submissions belong to #345.
  This change covers only its request that the excerpt show the failed tests.
- Test tiers, worker counts, timeouts and the other `seedClone()` callers.

## Tests

1. **Excerpt and correction.** Add a `runner` mode to "keeps the actionable final
   diagnostic and routes %s baseline evidence" in
   `test/runLoop.verification.test.ts`. The candidate prints nine distinct
   error-like lines on stdout. Its stderr holds a colored Vitest section shaped
   like the real #351 log: one test with `Error: Test timed out in 15000ms.`, a
   ruler, then a second test with an assertion error. The baseline passes, as it
   did in #351.
   - `outstanding[0]` contains both test names, the timeout and the assertion
     message, and none of the nine other lines.
   - The `task` built by `buildOrder` with that `outstanding` contains the timed-out
     test's name and the timeout too.

   This fails today because the nine lines fill the excerpt.
2. **Candidate check.** In the existing test that asserts
   `candidate check lint failed with exit 1`, also expect `lint broke`, which its
   fixture already prints. This fails today because the message has no excerpt.
3. **Clone states.** The two changed tests keep every assertion, so clean,
   unpushed, uncommitted and local-base-ahead clones are all still covered. They
   pass before and after. I propose no timing assertion, because it would be
   flaky for the same reason as the timeout.

The other modes in test 1 (`pass`, `different`, `generic`, `details`, `shared`)
already protect the unchanged excerpt and signature behavior.

The implementer runs these files in full, and not the full suite:

```sh
pnpm exec vitest run --config vitest.config.ts test/prepareAgentBranch.test.ts test/runLoop.verification.test.ts test/verificationRunner.test.ts
```

`test/verificationRunner.test.ts` is included because it covers the changed
source file, although it is not edited.

The time inside a full `pnpm check` can come only from coord's final check. My
estimate is 8–10 s, down from 17–18 s: under load the new setup saved about 7 s
of a 14.3 s run. Read this test's line in that log before treating the second
acceptance criterion as met.

I tried the proposed section rule on all 19 preserved full-check logs. It returned exactly
the failed test and its timeout for the #351 failure, and nothing for the 18
passing checks. On a scratch Vitest run with four failures, two sharing an error,
it returned all four names and all three messages.

## Alternatives Rejected

- **Only a longer timeout.** It hides the slowdown, and the time has already
  risen three times with the suites around it.
- **Move the file to the system tier.** That tier also runs about 5–6 files at
  once, and the move changes what `test:fast` covers.
- **Fewer Vitest workers, or running this file alone.** Either slows every check
  to help two tests, and replaces a working setup.
- **Turn off Git's disk flush in tests.** It made no difference under load.
- **One cached template for every `seedClone()` caller.** It would save more, but
  tests that push would need their own origin, so it touches many tests that are
  not near the limit.
- **Drop one of the four clone states, or split the test.** The test exists to
  show that one bad clone blocks the whole batch.
- **Raise the eight-line limit.** More lines from passing tests can still hide
  the failure.
- **Use Vitest's JSON reporter.** Coord runs whatever command a project declares
  and should not depend on extra reporter files.
- **Wait for #345.** It has a wider scope, and this part stands alone.

## Risks and Mitigations

- **Copied clones share an origin.** In the refusal test nothing is pushed. In
  the other test only `b` pushes, to its own branch, and `a` is compared only with
  `main`. Each copy has its own refs, index and worktree. I confirmed that a copy
  reports a clean status and the same origin.
- **The test could still slow down as suites grow.** The estimate leaves 5–7 s
  of margin. The cause is recorded so a later rise is recognized as load.
- **The second test keeps less margin.** Copying saves it one setup, about
  2.5 s under load, which leaves it near 11 s. Its other work is the behavior
  under test.
- **Vitest could change its headings.** The excerpt then falls back to today's
  behavior. Other test runners also keep today's behavior.
- **A passing test could print such a section itself.** The new test's mocked
  output is not printed, and coord's own summary leaves the heading out, so it
  cannot be mistaken for one.
- **More than four failures.** Eight lines hold four separate failures with messages. The
  summary still gives the log path for the rest.
- **Candidate corrections get longer.** They use the existing 2,048-character
  limit.

## Conclusion

The slowdown comes from running beside more and longer suites, not from the test
or the code it covers. Replacing three of its four setups with copies removes
about half its time under load and keeps all four clone states. Reading the
runner's own failed-test section puts the test name and timeout in the owner's
summary and the agent's correction. The change touches two source files and two
existing test files.
