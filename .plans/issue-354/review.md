# Issue 354 plan review — Claude

Plans reviewed:

- Codex, `56b1e58bf8950cd4c902fdab368bda6dc063113d`
- Antigravity, `3794316fe1c8a1170fdcfd6ed86d3fb140038539`
- Claude, `82189a4f40420a41ea88d839433dae071c963dfc` (my own)

To check the excerpt rules, I ran a scratch Vitest 4.1.12 file with three
failures: one multi-line text mismatch, then two `it.each` timeouts. I applied
each plan's rule, as written, to that output. Other figures come from the
preserved final-check logs. I ran no product tests for this review.

## Findings

### Codex

**C1. Tests that share an error lose names. Needs a change.**

- **Claim:** "Diagnostic display" pairs each FAIL title "with its following error
  before the next failure", and leaves out other output once one complete pair
  exists.
- **Rule:** The excerpt must name every failed test it has room for, above all
  tests that timed out.
- **Failure:** Vitest prints tests that share an error as consecutive FAIL lines
  above one message. My two timeouts printed as `FAIL … slow 1`, `FAIL … slow 2`,
  `Error: Test timed out in 50ms.` The first title has no error before the next
  failure, so it is dropped and the excerpt names only `slow 2`. `it.each` appears
  in 37 of this repository's test files.
- **Correction:** Let consecutive FAIL lines share the message that follows, and
  give the new test row two such tests.

**C2. The measurement runs would disturb each other. Needs a change.**

- **Claim:** Tests, step 1, asks the implementer for one full fast-tier run before
  the change and one after, on "the same host".
- **Rule:** Matched timings need matched load.
- **Failure:** This issue uses the consensus profile, so three agents implement on
  one machine. Each would start two runs of about 100 seconds with 11 workers.
  Where they overlap, the before and after figures mostly reflect other agents,
  and this test can time out for the very reason under study.
- **Correction:** Use the 19 preserved full-check logs as "before" and coord's
  final check as "after". Step 3 already asks for the latter.

**C3. The last rise is not explained. Needs a change.**

- **Claim:** "Diagnosis" says the logs do not identify a competing test, and step 1
  leaves the cause to be measured during implementation.
- **Rule:** The first acceptance criterion requires the cause to be identified.
- **Failure:** The recorded cause would cover the rises to 5.5 s and 14 s, but not
  the rise to 17–18 s, which is what crossed the limit. The logs do show a strong
  candidate. `runLoop.decisions` took 31 s through #337, so it ended before this
  test began at about 37 s into its file. From #343 it took 66–90 s and runs
  beside this test.
- **Correction:** Add that comparison to the diagnosis.

**C4. Candidate-check corrections still hide the test. Should change.**

- **Claim:** "No … candidate policy change" is needed.
- **Rule:** The third criterion applies "when a check fails", and covers the
  agent's correction instructions.
- **Failure:** `verifyCandidateChecks` reports only the command, exit code and log.
  In a workspace that uses coordinator verification, a timeout at that gate still
  gives the agent no test name. This workspace does not use that mode, so the
  failure in #351 is unaffected.
- **Correction:** Add the existing `verified.excerpt` to that message. The gate's
  policy does not change.

**Scope, reuse and tests.** The plan stays within the issue and adds no file. The
fixture change is the smallest of the three and keeps the four real clone states.
One new test row is suitably focused. Two details are better than in my plan: it
explains that Vitest can only check the limit after a synchronous test returns,
and it captures the synthetic log so the new test adds no noise to other suites.

### Antigravity

**A1. A common assertion diff hides every later failure. Needs a change.**

- **Claim:** `extractFailedTestSection` treats `/^[⎯─═-]+(?:\[\d+\/\d+\])?[⎯─═-]*$/`
  as an item divider, and leaves the section on any line after a divider that is
  not a FAIL, banner or divider line.
- **Rule:** Content inside one failure must not end the failed-test section.
- **Failure:** When a text comparison is missing an empty line, Vitest prints a
  diff line that is just `-`. The pattern takes it for a divider, the next diff
  line leaves the section, and later FAIL lines are ignored. On my scratch output
  the rule kept only the text mismatch and dropped both timed-out tests. That is
  the defect this issue reports.
- **Correction:** Accept only `⎯` in dividers. It is simpler to keep the section
  open to the end of the stream and collect only FAIL lines and their messages.
  Add a bare `-` diff line before the timeout in the test.

**A2. The stated cause of the last rise conflicts with the logs. Needs a change.**

- **Claim:** "Third jump" says growth in `machine.test.ts` moved this file from
  rank 11 to rank 12, so it waited for a worker and then met peak load.
- **Rule:** The recorded cause must fit the evidence, because the first criterion
  makes it the lasting explanation.
- **Failure:** The rank change looks right, but its effect is negligible. In the
  #343 and #341 logs the first-wave files `evidence` and `machine` took 60–67 ms
  and 37–39 ms, so a worker was free almost at once. A later start also moves the
  test away from the busy period, which is this plan's own explanation for the
  second jump. A maintainer who trusted this would look at file sizes and miss
  `runLoop.decisions`, which grew from 31 s to 66–90 s and now overlaps the test.
- **Correction:** Replace the third-jump explanation with that overlap.

**A3. The fixture change is much wider than the problem. Should change.**

- **Claim:** `beforeAll` builds a template, and `seedLocalClone`, both forms of
  `seedClone` and a new `seedBatchClones` all copy from it, with a new
  `setOriginUrl` editing `.git/config` by pattern.
- **Rule:** The action asks for the smallest change that fully solves the issue.
- **Failure:** It changes the starting state of nearly all 25 tests to fix one at
  the limit. A mistake in the template, or a setup hook that exceeds Vitest's
  default 10-second limit under load, would fail the whole file instead of one
  test. Reviewers would also have to recheck every changed precondition.
- **Correction:** Share one origin within the affected test only. In my
  measurement under load, one seed plus three copies cut setup from 11–12 s to
  about 4 s. The template would save more, so it is a reasonable next step if the
  final check still shows too little margin.

**A4. The excerpt is tested twice. Minor.**

- **Claim:** New cases go in both `test/verificationRunner.test.ts` and
  `test/runLoop.verification.test.ts`, including one for output that is not from
  Vitest.
- **Rule:** The action asks for the fewest focused tests.
- **Failure:** Both files would check the same excerpt text through the same
  function, so a wording change breaks both. The existing `different`, `details`
  and `shared` modes already cover other output.
- **Correction:** Keep the run-loop test, which also proves the owner summary and
  agent correction, and put the multiple-failure case there.

**Scope, reuse and tests.** The plan adds no file and leaves signatures to #345.
It is right to include the excerpt in candidate-check corrections. Its account of
the first two jumps matches the logs. The file has 25 tests, not 22.

### Claude (my own plan)

- My excerpt rule kept all three names and both messages on the same scratch output.
- It does not capture the loop's log in the new test. It should, as Codex proposes,
  because simulated errors printed by passing tests are part of this issue.
- It also copies a clone in "returns clean, published clones…", which took
  12.6–13.8 s in every check since #294. Neither peer plan names that test,
  although Antigravity's template would speed it up.
- Its estimate of 8–10 s in a full check is not a measurement. Only coord's final
  check can confirm it.

## Conclusion

All three plans find the right remedy: share setup between the four clones, keep
the 15-second limit, and take the excerpt from Vitest's failed-test section
without changing signatures.

Neither peer plan should be implemented as written. Codex needs C1 to C3 fixed and
should add C4. Its fixture and test scope are otherwise sound. Antigravity needs A1
and A2 fixed, and A3 narrowed. A1 matters most, because an ordinary assertion diff
would bring back the hidden timeout this issue is about.

The best result combines a shared origin limited to the affected tests, an excerpt
rule that handles merged failures and bare `-` diff lines, the excerpt in both
check messages, and one run-loop test that captures its log.
