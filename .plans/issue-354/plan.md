# Issue 354: stop the clone-preparation test timing out, and name the test that failed

Two small changes: share one seeded origin between the clones in the slow test,
and build the failure excerpt from the test runner's own list of failed tests.

## Cause of the slowdown

The test did not gain work. It now runs while the machine is busiest.

### Measured

With no code change, I timed the work alone and beside eight files that overlap
this test in a full check: six run-loop files, the verification runner tests and
the doctor tests.

| Measurement | Alone | Beside those files |
| --- | --- | --- |
| The real test, unchanged | 2.6 s | 14.3 s |
| Four seeded clones, as now | 1.5 s | 10.8 s and 12.2 s |
| One seeded clone plus three copies, as proposed | 0.4 s | 4.3 s and 4.0 s |

Nearly all of this work is synchronous Git and file operations. One seeded clone
takes 15 Git commands, and the test makes four.

### Inferred from the logs

I read the 19 preserved full-check logs. They show durations and the order in
which files finished, not start times, so the last column is an inference.
"Starts at" is the sum of the earlier tests in the same file. "Files at once" is
Vitest's summed test time divided by wall time for the fast suite.

| Checks | Files at once | Test starts at | Test takes | Likely reason |
| --- | --- | --- | --- | --- |
| #309 | 2.7 | 17 s | 3.2 s | One large run-loop file, few neighbours |
| #312, #307, #317 | 7.3–7.4 | 53–54 s | 5.5–5.8 s | `e32af6e8` split the suites, so many more files run together. This test started after several had finished |
| #313, #294, #329, #337 | 7.5 | 30–38 s | 14.0–14.2 s | With `085a8dd0`, earlier tests in this file take less time, so this one starts 15–24 s sooner, in the busy period |
| #343, #341, #351 | 7.6–8.1 | 36–38 s | 17.2–18.3 s | The run-loop decisions file grew from 31 s (38 tests) to 66–90 s (58–74 tests). It used to finish before this test started and now appears to run beside it |

Vitest can check the limit only after a synchronous test returns, so a run past
15 s is reported late instead of being stopped. Reported durations include
cleanup, which explains passes at 17–18 s.

### Not established

- Which operating-system resource is contended. Launching a trivial process is
  only 1.75 times slower with 11 workers, and turning off Git's disk flush made no
  difference with 11 workers.
- What the two commits changed line by line. The clone guard blocks `git show`, so
  their effect is inferred from the logs, their dates and the issue text.

### Where this is recorded

This plan is removed before the pull request. The implementer therefore puts the
first paragraph, the measured table and the inferred table, labelled as such, in
the implementation commit message. The first acceptance criterion also asks for
the cause on issue #354. No action authorizes agents to comment there, so posting
it is left to the owner.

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
    changing nothing", seed the clean clone and make the other three with
    `copyClone`, before any clone is modified. Change nothing else in the test.
  - In "returns clean, published clones to base and keeps branch refs and base
    instructions", make the second clone a copy of the first. This test took
    12.6–13.8 s in every check from #294 on, so it is next to reach the limit.
- `src/verificationRunner.ts`
  - Change only `failureDiagnostics`, plus one private function beside it that
    reads failed-test groups from one stream. It is separate because the rule
    needs whole streams, while the existing loop classifies one line at a time.
  - Collect the lines that the existing loop has already cleaned, meaning color
    codes stripped, worktree paths replaced and blank lines skipped. Do not scan
    the raw output a second time.
  - **Report.** A report starts at a Vitest `Failed Suites N` or `Failed Tests N`
    heading. A tests heading directly after a suites report continues it. Any
    other heading starts a new report.
  - **Which report counts.** Keep each stream's last usable report, meaning one with
    at least one complete group. A new report replaces the kept one only when its
    first complete group is found, never at its heading. An incomplete report at
    the end therefore cannot erase a real timeout.
  - **End.** After a ruler such as `⎯⎯[5/7]⎯`, only a `FAIL` line or a heading may
    follow. Any other line ends the report, which covers footers, other banners and
    ordinary output. A ruler is made only of `⎯` and a bracketed count, so a bare
    `-` in an assertion diff does not count as one.
  - **Group.** Consecutive `FAIL` lines form one group with the first line after
    them that is neither a `FAIL` line nor a ruler. That line is the message they
    share, and it makes the group complete. Drop a group that has no message.
  - **Choice.** Use the report kept from stderr. Use the one from stdout only when
    stderr has none. When neither has one, build the excerpt exactly as today.
  - **Order and limits.** Put groups whose message says "timed out in N ms" first,
    then the rest in report order. Fill at most eight lines. When a group
    does not fit, leave out its extra titles, never its message. Stop when fewer
    than two lines remain. Cut each tagged line to 255 characters, so eight lines always fit in the
    existing 2,048 and a long title cannot push out the timeout.
  - Do not change the signature. It still compares the complete evidence.
- `src/runLoop.ts`
  - In `verifyCandidateChecks` only, add the excerpt to the rejected item when it
    is not empty, in the form the final check uses: the failure, a colon, the
    excerpt, then the log path. Today this message names only the command and
    log, so the agent would not see the failed test.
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
- `failureDiagnostics` and its line cleaning, stream tags and fallback excerpt.
- `RunVerificationResult.excerpt`. `verifyFinalizationChecks` already puts it in
  `outstanding`, which feeds the owner's log and "Correct these outstanding items"
  in the agent's action. `verifyCandidateChecks` will use the same
  `verified.excerpt`.
- `gateFixture`, `buildOrder`, the loop's existing `log` option and the table of
  baseline modes in `test/runLoop.verification.test.ts`.
- `test/verificationRunner.test.ts`, which is run but not edited.

No new file, dependency or configuration is needed.

Left out:

- Failure signatures, baseline matching and repeated submissions belong to #345.
  This change covers only its request that the excerpt show the failed tests.
- Test tiers, worker counts, timeouts and the other `seedClone()` callers.

## Tests

1. **Excerpt and correction.** Add one `runner` row to "keeps the actionable final
   diagnostic and routes %s baseline evidence" in the existing run-loop
   verification tests. The baseline passes, as it did in #351. The candidate prints:
   - on stdout, nine distinct error-like decoys and a simulated failed-test report;
   - on stderr, another simulated report and a line of ordinary output, then one
     colored report shaped like Vitest's: four failed suites with different errors,
     an assertion failure whose diff has a bare `-` line, and two `FAIL` lines
     sharing `Error: Test timed out in 15000ms.` One of the two is the #351 test;
   - last on stderr, another line of ordinary output and an incomplete report: a
     `Failed Tests` heading, one `FAIL` title and a ruler, with no message.

   Pass the loop's `log` option in this test and collect its messages, so simulated
   failures no longer reach other suites' output. Then expect:
   - both timed-out names and the timeout in the logged owner summary, in the first
     outstanding item, and in the `task` that `buildOrder` makes from those items;
   - no decoy, simulated name or incomplete title in any of them.

   This fails today because decoys fill the excerpt. The incomplete report also
   fails a rule that drops the earlier report at a heading, because the simulated
   stdout report would then be shown.
2. **Candidate check.** In the existing test that rejects a failing candidate, also
   expect `lint broke` in the first outstanding item. Its fixture already prints
   that. This fails today because the message has no excerpt.
3. **Clone states.** The two changed tests keep every assertion, so clean,
   unpushed, uncommitted and local-base-ahead clones are all still covered. They
   pass before and after. I propose no timing assertion, because it would be
   flaky for the same reason as the timeout.

The other rows of test 1 already protect the fallback excerpt and the signature.

The implementer runs these files in full, and not the full suite:

```sh
pnpm exec vitest run --config vitest.config.ts test/prepareAgentBranch.test.ts test/runLoop.verification.test.ts test/verificationRunner.test.ts
```

**Timing.** The implementer cannot establish the time inside a full `pnpm check`.
Only coord's final check can. Whoever reports that check gives this test's duration
and log path. Above 10 s, the second acceptance criterion is not met, and that is
reported to the owner. The measurements above suggest about 7 s less work under
load, but that is an expectation, not a result.

**Prototype.** I ran the excerpt rule above in a scratch script:

- On a real Vitest 4.1.12 run combining the cases in test 1, with the incomplete
  report added by hand at the end, it returned both timed-out names and the
  timeout first, and no decoy, simulated name or incomplete title.
- On the real #351 stderr followed by an incomplete report, with a simulated report
  on stdout, it returned the #351 test and its timeout. The rule in the previous
  revision returned the simulated failure here.
- With only incomplete reports, it returned nothing, so the fallback applies.
- With nine tests sharing one timeout and 400-character titles, it kept the
  timeout within eight lines and 2,048 characters.
- On the 19 preserved logs, it returned exactly the failed test and its timeout
  for #351, and nothing for the 18 passing checks.

## Alternatives Rejected

- **Only a longer timeout.** It hides the slowdown, and the time has already risen
  three times with the suites around it.
- **A file-wide template built in `beforeAll`.** It would save about 4 s more under
  load, but it changes the starting state of nearly all 25 tests, and one failed
  or slow setup hook would fail the whole file. It is the next step if the final
  check shows more than 10 s.
- **Move the file to the system tier.** That tier also runs about 5–6 files at once,
  and the move changes what the fast tier covers.
- **Fewer Vitest workers, or running this file alone.** Either slows every check to
  help two tests, and replaces a working setup.
- **Turn off Git's disk flush in tests.** It made no difference under load.
- **Drop a clone state, or split the test.** The test exists to show that one bad
  clone blocks the whole batch.
- **Raise the eight-line limit.** More lines from passing tests can still hide the
  failure.
- **Vitest's JSON reporter.** Coord runs whatever command a project declares and
  should not depend on extra reporter files.
- **Wait for #345.** It has a wider scope, and this part stands alone.

## Risks and Mitigations

- **Copied clones share an origin.** In the refusal test nothing is pushed. In the
  other test only the second clone pushes, to its own branch, and the first is
  compared only with main. Each copy has its own refs, index and worktree. I
  confirmed that a copy reports a clean status and the same origin. In a scratch
  script, copied clones gave the outcomes both tests assert, using the real
  readiness function.
- **The test could slow down again as suites grow.** One seeded clone still runs
  inside the test. The 10 s boundary makes a small margin visible, and the
  recorded cause points to load.
- **The second test keeps less margin.** Copying saves it one seeded clone, about
  2.5 s under load. Its other work is the behavior under test. Report its duration
  from the final check too.
- **A simulated report could still be shown.** This needs a check that fails without
  a usable report of its own, after a passing test printed one. The excerpt would then name
  the simulated test. The message still gives the exit code and log path.
- **Vitest could change its format.** The excerpt then falls back to today's
  behavior, as it does for other test runners.
- **More failures than fit.** Timeouts come first, and the log path covers the rest.
- **Candidate corrections get longer.** They stay within the existing
  2,048-character limit.

## Conclusion

The slowdown comes from running beside more and longer suites, not from the test
or the code it covers. Copying three of its four clones removes about half its time
under load and keeps all four clone states. The excerpt will name the failed test,
timeouts first, in the owner's summary and in both kinds of agent correction. The
change touches two source files and two existing test files.

## Review Dispositions

Reviews:

- Antigravity: `ad09ebfff0b4cc23fd26ea076cbaac70f13ea153`
- Claude: `55d55de766a4f54581fd74387ebcf85360fac4fe`
- Codex: `d6b4e9f56c138fbda640a458b6fbf513fa164fb4`

Verification round 1 on the previous revision, all at
`4395f9dfbb58543c9f93b9cd2113e861ec6d4aaf`: Antigravity and Claude approved, and
Codex asked for one change. Claude's approval missed that fault.

### Findings about this plan

| Finding | Disposition |
| --- | --- |
| Codex 1: the file map grants more than it declares | Incorporated in both file lists. I ran `extractApprovedPaths` on this revision and it returns exactly the four intended files |
| Codex 2: four suite failures can hide the only timeout | Incorporated under "Order and limits", and in test 1 |
| Codex 4: label scheduling as inference and keep a diagnosis after cleanup. Raised about Antigravity's plan, but it applies here too | Incorporated in "Measured", "Inferred from the logs" and "Where this is recorded" |
| Codex conclusion on this plan: correct the map and the timeout priority | Incorporated, as above |
| Antigravity, Claude section 1: simulated reports, a section left open, and rulers taken as errors | Incorporated under "Report", "Which report counts", "End", "Group" and "Choice", and in test 1 |
| Antigravity, Claude section 2: one inline seeded clone leaves thin headroom, so build a template in `beforeAll` | Deferred. The template changes nearly all 25 tests and adds a hook that can fail the whole file. Boundary: above 10 s in coord's final check, the criterion is unmet and the template is the next step |
| Claude, own plan: capture the loop log | Incorporated in test 1 |
| Claude, own plan: the 8–10 s estimate is not a measurement | Incorporated. The figure is removed and "Timing" sets a boundary |
| Claude, own plan: the neighbouring test is also near the limit | Already covered by the second fixture change. Its duration is now reported too |

The remaining findings in the three reviews concern only the Codex and Antigravity
plans, which were not selected. This plan already covers the two that also matter
here: it puts the excerpt in candidate corrections and keeps grouped titles.

### Required changes

| Change | Disposition |
| --- | --- |
| [ballot:antigravity#1] | Incorporated. Reference-only names are in plain words or in Reuse and Scope, and the extractor returns the four intended files |
| [ballot:antigravity#2] | Incorporated under "Choice", "Group", "End", "Report" and "Which report counts" |
| [ballot:antigravity#3] | Incorporated under "Order and limits" |
| [ballot:antigravity#4] | Incorporated in test 1, including the captured log, shared titles, the bare `-` line and five failures ahead of the timeouts |
| [ballot:claude#1] | Incorporated. Same as [ballot:antigravity#1] |
| [ballot:claude#2] | Incorporated under "Order and limits" |
| [ballot:claude#3] | Incorporated under "Choice" and "Group" |
| [ballot:claude#4] | Incorporated under "Group" and "End". The signature, retry and baseline decisions do not change |
| [ballot:claude#5] | Incorporated in test 1 as one row |
| [ballot:claude#6] | Incorporated in test 1 |
| [ballot:claude#7] | Incorporated in "Cause of the slowdown" |
| [ballot:claude#8] | Incorporated under "Timing" |
| [ballot:codex#1] | Incorporated. Same as [ballot:antigravity#1] |
| [ballot:codex#2] | Incorporated in this revision under "Which report counts", with "Report", "End", "Group" and "Choice". The previous revision fell short: it kept the last report even when incomplete. Without a usable report, the fallback is unchanged |
| [ballot:codex#3] | Incorporated under "Order and limits" and "Group". Room for the message is reserved by leaving out extra titles. Stream tags, path replacement, full logs and the signature stay as they are |
| [ballot:codex#4] | Incorporated in tests 1 and 2, using the existing fixtures |
| [verification-1:codex#1] | Incorporated under "Which report counts" and in test 1, which now ends stderr with the incomplete report and keeps the owner summary and correction assertions. I reproduced the fault with the previous rule and confirmed the new one. The disposition of [ballot:codex#2] is updated |
