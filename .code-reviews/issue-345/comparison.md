## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `6b21bf4fc2248e9624f02c0f525c03be605343e2` | 2 | 3 | 4 | 4 | 3 | 4 | 75 | 0 | 75 | none |
| antigravity | `40aa5260175a279f9a247e036787795e8169fee1` | 2 | 4 | 3 | 3 | 3 | 4 | 72.5 | 0 | 72.5 | none |
| codex | `cd817f9e7707f4f84c8e169f378694d4fb292a6f` | 2 | 4 | 3 | 4 | 4 | 4 | 78.75 | 0 | 78.75 | none |

- selected-plan from claude: `306eb2bf700ac17e30efbdc093dbda6ca2ecb51e`

All three pins limit product changes to the six approved files. They extend the existing report parser and finalization flow, reuse the missing-tool fixture, and keep Git out of the comparison tables in the tests. Each records the first failure in the correction mutation, matches repeats by action, agent, final commit and policy, and uses the existing owner pause. No new dependencies, check proposals or changes to scheduling or publication policy appear in the bound work.

The action lists no coordinator check results. I read the tests without running them. My independent Node checks used the parser section of each bound `src/verificationRunner.ts` in memory, with types stripped, exit code 1 and synthetic stderr. For string comparisons I used Chai’s assertion message and Vitest 4.1.12’s `printDiffOrStringify`. All three matched the reordered vendor and tmux failures despite decoy errors, shifted lines, temporary directories and commit IDs. All distinguished a changed caret expression and an extra identical case. The discrepancies below change who receives a failure. None turned a failed check into a pass.

### Claude

- claude / Correctness / observed: repro node --input-type=module returned equal signatures for different error continuations
  Finding: src/verificationRunner.ts:88 must recognize whole summary lines. `Tests 2 failed to load in module foo` and the same line ending in `bar` both end collection at line 145. The different causes disappear and the owner gets a shared-failure pause.
- claude / Correctness / observed: repro node --input-type=module matched two different received strings
  Finding: src/verificationRunner.ts:222-226 must preserve whitespace in the asserted value. With a shared first line longer than the preview, the final diff lines `+ abc` and `+ abc ` become identical after trimming. A changed assertion is missed.
- claude / Correctness / observed: repro node --input-type=module returned different signatures for two labeled commit IDs
  Finding: src/verificationRunner.ts:182-184 must recognize a labeled short commit ID made entirely of decimal digits. Requiring a hex letter keeps `baseline 12345678…` literal while replacing `baseline 5a01745f…`, sending a shared failure back for correction.
- claude / Coverage / observed: src/runLoop.ts:3638-3639
  Finding: The approved recovery rule requires an explanation when a proposed replacement is ignored. A malformed marker or response marker returns silently, leaving the owner without a reason for replaying the old submission.
- claude / Simplicity / observed: src/runLoop.ts:3641-3646
  Finding: A validated replacement should require one evidence fetch. Returning just its SHA discards the observation, so line 4301 fetches the same branch and reads the same artifact again before a check can run.
- claude / Test quality / observed: test/runLoop.verification.test.ts:214-248
  Finding: The full tick test checks the duplicate in the unmatched list, three distinct logs, a new check event and the rejection reason for each stale marker. It also checks that only the newer cleanup is published.

### Antigravity

- antigravity / Correctness / observed: repro node --input-type=module returned different signatures for equivalent mixed-type assertions
  Finding: src/verificationRunner.ts:277-285 must recognize a value printed directly below `+ Received:`. Comparing `/tmp/coord-runtime-issue345-session-ygkNg7/result` to the number 42, then changing only the suffix to `Zq81xB`, leaves the shortened previews ending in `y…` and `Z…`. The quoted line has no diff sign, so the shared failure goes back to the agent.
- antigravity / Correctness / observed: repro node --input-type=module matched two different received strings
  Finding: src/verificationRunner.ts:329-333 must retain significant whitespace. With the same long first line, changing the final received line from `abc` to `abc ` yields the same signature because the parser trims the diff.
- antigravity / Regression / risk: src/runLoop.ts:3656-3677
  Finding: A baseline that stops before the corresponding command cannot establish which tests fail only on the approved commit. If installation fails on the baseline and Vitest fails on the approved commit, the new “Approved-only” list attributes every reported test to the change without a baseline test run.
- antigravity / Test quality / observed: test/runLoop.verification.test.ts:601-627
  Finding: The duplicate assertion must fail if the extra copy disappears from the unmatched list. `duplicateTitle` is already the first shared title in both excerpts, so checking the entire action for that string passes even with the duplicate omitted.
- antigravity / Simplicity / observed: test/runLoop.verification.test.ts:250-261
  Finding: The cases should share the report builders at lines 95–97. The table, the two-test scenario at line 543 and the repeat fixture at line 593 each encode the banner and dividers separately, leaving multiple formats to maintain.
- antigravity / Coverage / observed: src/runLoop.ts:4191-4231
  Finding: The resume path checks replacement evidence, cleanup validity and ancestry before switching submissions. It reports malformed markers and retains the validated observation for reuse at line 4385.

### Codex

- codex / Correctness / observed: repro node --input-type=module returned different signatures for equivalent multiline assertions
  Finding: src/verificationRunner.ts:171-178 must match a shortened preview to the full received value even when Vitest prints it unquoted. Comparing `/tmp/coord-runtime-issue345-session-ygkNg7/result\nwrong text` to `none`, then substituting `Zq81xB`, produces an unquoted `+ /tmp/…` line. The differing previews survive and trigger a correction.
- codex / Correctness / observed: repro node --input-type=module matched distinct error continuations beginning with ELIFECYCLE
  Finding: src/verificationRunner.ts:84 must stop only at a package-manager summary. `ELIFECYCLE is not an allowed variable: a` and the same line ending in `b` disappear from the compared error, masking the changed value.
- codex / Regression / observed: repro node --input-type=module matched missing executables under distinct temporary roots
  Finding: src/verificationRunner.ts:226-230 must retain unrelated roots in fallback diagnostics. With the supplied TMPDIR aliases `/mnt/test-tmp` and `/usr/test-tmp`, `Missing executable: /tmp/app-123aBc/tool (ENOENT)` and its `/var/tmp` counterpart both reduce to the same path. The owner sees a shared failure even though the executable location changed.
- codex / Test quality / observed: test/runLoop.verification.test.ts:311-350
  Finding: The test requires both unmatched entries together, records the exact cleanup and baseline commits checked on each stale resume, and permits success only on the new cleanup. It verifies one publication and removal of both failure records.
- codex / Simplicity / observed: src/runLoop.ts:159-171
  Finding: A single count map consumes one baseline entry per matching assertion and retains excess duplicates. The correction bounds both the number and length of titles and reports how many remain.
