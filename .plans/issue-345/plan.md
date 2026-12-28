# Plan — issue 345: recognize a final check failure that also happens on the starting commit

## Summary

The baseline is `ad9a4c2e` (0.0.131). Issue #354 already made the *excerpt* come from Vitest's
failure report. The *signature* that decides "same failure" still uses every error-like line,
including lines printed by passing tests. That is the remaining cause.

Three changes:

1. **Compare the tests that failed.** When the output has a Vitest failure report, build the
   signature from that report only, ignoring a short list of values that change on every run.
2. **Never send the same failed commit back twice.** Remember the final commit that was sent back.
   If it fails again, pause for the owner.
3. **Say the right thing.** Name the tests that fail only on the approved commit, and drop "no
   owner action needed" when the starting commit fails the check too.

A wrong "same" answer can never pass a check. It only pauses, and resuming runs the check afresh.

## Exact File List to be changed or deleted

Six files change. None is deleted.

### `src/verificationRunner.ts`

**What is compared.** `failedTestGroups` keeps the text of each failure as well as its titles and
first message line:

- Up to the first stack line, keep every line. This includes later lines of a multi-line error and
  unchanged lines in a diff.
- After it, leave out stack lines (`❯`) and numbered source lines, but keep the source line marked
  with `^`, without its number. Two assertions in one test can print identical values, and only this
  line tells them apart. Line numbers move between commits, so they are never compared. Other text,
  such as "Caused by", is kept.
- Stop at a divider, a report heading, or one of Vitest's run summary lines (test and file totals,
  errors, start time, duration, or the package manager's failure line). Match the whole form of a
  summary line, so an error line that merely starts with "Tests" is kept.

Which report is chosen, and the first message line, stay as they are, so the excerpt does not change.

**What is ignored.** One local helper, `stableText`, replaces only these:

| Value | Rule |
| --- | --- |
| Temporary folder | Only the random ending: six or more letters or digits after a separator, with at least one digit or capital letter, in a folder directly under a temporary root. Roots are the run's TMPDIR, the folder it resolves to when it is a symbolic link, `/tmp`, `/var/tmp` and the macOS per-user folder, each with or without `/private`, and only at the start of a path. When the ending is replaced, TMPDIR and its resolved folder count as the same root. Paths without a random ending are never changed. |
| Log name | A UUID or coord's terminal timestamp when it is the name of a log file, and the log path that follows "log:". |
| Commit ID | A full 40-character ID. A shorter or longer one only directly after a word such as commit, baseline or revision, or when cut short by `…`. |
| Quoted value cut short by `…` in the message | Left out only when the value printed under "Expected" or "Received" starts with its visible text. That full value is compared instead. The same text anywhere else does not count. |
| Duration | Only in the text of a thrown error that is not an assertion. |

Everything else is compared as printed: test titles, short hex values, fixed folder names,
timestamps, UUIDs outside log names, and durations in assertions.

**The signature.** `failureDiagnostics` works as follows:

- With a report, make one entry per failed test: its title and its compared text. A message shared
  by several titles gives one entry for each. Sort the entries but keep duplicates, so an extra
  parameterized case with the same title still counts. The signature is the exit code plus the
  entries.
- Without a report, keep today's line collection for compiler errors, missing executables and other
  output, and pass those lines through `stableText` with durations left as printed.
- Return the entries as `failedTests`, empty without a report or when a probe changed tracked files.
- Take the temporary roots as an argument. `runVerification` works them out from the run's environment.
- Export this function, so that the rule table in Tests needs no Git repositories.

### `src/runLoop.ts`

- **Naming the difference.** When both commits fail differently, `verifyFinalizationChecks` adds a
  line naming each approved-commit entry that the baseline does not match, counting duplicates. This
  covers an extra test and a changed assertion, even beyond the eight-line excerpt. List at most
  eight titles, then the number left.
- **Recognizing a repeat.** The local `rejection` helper checks the saved `finalFailure`. If its
  agent, action, final commit and policy digest all match, return the existing `retry` status with a
  `finalRetry` marked `repeated`. This covers every kind of failed check. A failure shared with the
  baseline is decided first and keeps its own message. Otherwise return the rejection as today, plus
  the details that `reissue` needs.
- **Saving the first failure.** The tick calls `reissue` directly with those details, as it already
  does for other corrections. `reissue` saves `finalFailure` in the same `mutate` that rewrites the
  action. If coord stops earlier, nothing is saved and the first failure still reaches the agent.
- **Wording.** When the baseline failed too, `reissue` logs a warning that the starting commit fails
  this check as well and that the two logs should be compared. All other corrections keep today's
  message.
- **Resuming after a repeated failure.** The paused submission stays the default. If the completion
  marker names a different commit, check that commit first with the existing `evaluateEvidence` and
  `verifyFinalization`, before any state changes. Use it only if both succeed and its final commit
  descends from the paused submission. A real new cleanup always does, because force pushes are
  blocked. An older signal, a new signal for an older cleanup and an unchanged final commit do not.
  In every other case log why, check the paused submission again and keep the pause record. The pause
  for a shared failure keeps its current replay behavior.

### `src/state.ts`

- Add an optional `finalFailure` with the agent, action, final commit, policy digest and log.
- Add `currentFinalFailure`, modeled on `currentFinalRetry`, and apply it in `mutateCursorsState`.
  The record lasts only while that agent's action is active in finalization. Acceptance, replacement
  or leaving finalization clears it.
- In `finalRetry`, add an optional `repeated` value with the previous log and the baseline result,
  and make the baseline excerpt and log optional, because some repeated failures never reach a
  baseline run. Existing state files stay valid.

### `src/issueReport.ts`

- For a repeated failure, `finalRetryMessage` says that the approved commit failed again with no new
  commit. It shows this run's excerpt and log, the previous log, and the baseline result with its log
  when there is one. It tells the owner to fix the cause, or have the agent submit a new commit, and
  then resume. The shared-failure text is unchanged.

### `docs/coord-driver.md`

- Add one short paragraph to the finalization text under "Coordinator-owned verification": when a
  failed final check pauses, when it goes back to the agent, and what counts as the same failure.

### `test/runLoop.verification.test.ts`

- Add the cases listed under Tests.

## Exact file list to be created

None. Every change fits an existing module and an existing test file.

## Reuse and Scope

Reused as they are:

- From #354: the report rules in `failedTestGroups`, and the worktree replacement and excerpt
  selection in `failureDiagnostics`.
- `finalRetry`, `currentFinalRetry`, `setPaused`, `finalRetryMessage` and `renderIssueReport`, so
  there is one pause, one resume and one status path.
- `reissue`, `readCompletion`, `mutateCursorsState`, `evaluateEvidence`, `verifyFinalization` and the mirror's
  `isAncestor`.
- In tests: `gateFixture`, `seedPendingPublication`, `actionIdFor`, `setOwnerPause`, `readJournal`,
  and the banner, title and divider builders in the existing diagnostic table.

Read but not changed: `src/evidence.ts`, `src/finalization.ts`, `src/tmux.ts` (`newTerminalLog` names
the terminal logs), `src/steps.ts`, `src/machine.ts` and `test/runLoop.workflow.test.ts`.

There are no new files, dependencies, decision types, commands or settings.

Scope:

- **Final checks only.** The issue describes the final check. Candidate checks also send failures
  back, but there the agent can change the product.
- **"No new commit" means the same final commit.** That is the commit being checked. A new signal
  commit for it still counts as unchanged.
- **Strict comparison.** If the approved commit fails only some of the baseline's failing tests, the
  failures count as different, as the issue asks. The repeat rule limits that to one correction.

## Tests

All new cases join the existing final verification test file.

**1. Comparison rules (one table, calling `failureDiagnostics` directly, no Git).** Each row gives two
outputs and whether they are the same failure.

- Fails today, should be the same:
  - lines shifted;
  - last divider missing, with different run totals and durations;
  - one row per ignored value, including the macOS folder with and without `/private`, a symlinked
    temporary folder printed as set in one run and as resolved in the other, and a cut-off value whose
    full value is printed.
- Fails today, should be different:
  - two tests that swap multi-line received values;
  - a changed later line of a multi-line error;
  - one more case with the same title and assertion;
  - two titles that differ only in a duration.
- Passes today, guards against ignoring too much or too little:
  - same: tests in another order; one message shared by two titles or printed twice;
  - different: a value that changes only in the diff; another marked source line with the same values;
    look-alikes (short hex, asserted duration and timestamp, `/tmp/app-source` against
    `/tmp/app-target`); and a cut-off value with no full value, where a later line lists both values.

**2. The same two tests fail on both commits (full tick).** The output is modeled on #325, with
different passing-test output, test order and line numbers. One assertion contains a temporary folder,
a log name and a full commit ID, all changing. Expect a pause on the first tick, no correction, an
unchanged action, no publication, and both failed tests named in both excerpts with no passing-test
error. *Fails today: the signatures differ.*

**3. An unchanged commit is sent back only once (full tick).** The approved commit fails the
baseline's four tests, a fifth test, and one more case with a title the baseline also fails.

- First tick: one correction, whose action names both extra failures beyond the excerpt. The log does
  not say "no owner action needed".
- A new coordinator instance and a new signal commit for the same final commit: the issue pauses with
  no second correction. The status report shows this run's log, the previous log and the baseline log.
- Resume with a marker of forty zeroes, then with an older signal that is reachable and valid for an
  earlier cleanup: each time the paused submission is checked again and the issue pauses again, with
  its record kept and no correction.
- Resume with a new final commit that passes: that commit is accepted and published once.

*Fails today at the names, the log text and the second submission.*

Tests 2 and 3 need real commits, a mirror and a signal. That setup already exists inside the
missing-tool pause test, so I will move it to a local helper that all three use.

These must still pass unchanged: every mode of the existing diagnostic table, the missing-tool pause,
and the workflow test for the ordinary correction message.

The implementer runs the changed test file in full, plus lint and type checks:

```sh
pnpm exec vitest run --config vitest.config.ts test/runLoop.verification.test.ts
pnpm lint
pnpm typecheck
```

**Checked while planning.** I ran a throwaway prototype of these comparison rules, outside this
repository, on real output from the installed Vitest 4.1.12 on macOS. All 29 cases gave the expected
answer, both with the default temporary folder and with a symlinked one. Reordered tests, shared
messages, a missing last divider and duplicate titles also did on hand-written reports. To label the rows
above, I ran hand-written samples of them through today's `failureDiagnostics`. No repository tests were
run for this plan.

## Alternatives Rejected

- **Only replace changing values in today's signature.** Passing tests' output would still count, so
  a different order or one extra line would break the match.
- **Compare titles or the excerpt only.** Both miss changed values, and the excerpt stops at eight lines.
- **Leave every value in the report as printed.** Tests here often use a command's error output as the
  assertion message, so a temporary folder in it would break the match every time.
- **Replace any hex value, duration, timestamp, UUID or cut-off word.** This hides changed assertion
  values, which must count as a different failure.
- **Run Vitest with a JSON reporter.** Coord runs the project's own command and should not rewrite it.
- **Detect a repeat from the journal or the attempt count.** The journal does not record the final
  commit on these events, and attempts also count malformed markers. One saved record is simpler.
- **Trust any different marker after a pause, or any that is reachable and valid.** An older signal can
  be both, and would discard the paused submission.
- **Always replay the paused submission.** A new commit would then never be checked.

## Risks and Mitigations

- **A few changing values still read as different:** ports, process IDs, short commit IDs without
  context, and a random folder ending cut to a few characters with no full value printed. The agent
  gets the failure once, and the repeat rule then pauses.
- **Two different failures could read as the same** if they differ only in an ignored value, or if a
  helper's assertion fails with the same values from two places in one test. The result is a pause with
  both logs, never a pass.
- **Only the last Vitest report is compared.** Unhandled errors printed after it, or a later failure
  from another tool in the same command, are not part of the signature. The excerpt already has this
  limit. The owner gets both full logs, and resuming runs the whole check again.
- **Vitest changes its report layout.** With no recognizable report, the code falls back to today's
  line collection, and the repeat rule still applies.
- **An older coord cannot read state that contains the new fields**, because the schema is strict. They
  are written only after a final check fails, and are optional for the new version.

## Conclusion

Compare the failed tests instead of all error-like output, ignore only a short list of run details,
remember the one commit already sent back, and reuse the existing pause for both cases. The change
touches four source files, one document and one test file. It does not change which checks run or what
counts as a pass.

## Review Dispositions

Reviews: codex `5c4dacd885acc5582524c29bca176d537c24514f`, antigravity
`4504ae92019638d5df7d30168a7bf79b975a7f78`, claude `3c90beb632413b3172f179dadf4422e1c650842d`.

### Required changes

| Change | Result | Where |
| --- | --- | --- |
| [ballot:antigravity#1] | Incorporated, except one part | "What is ignored": commit IDs and cut-off words. A 64-character value is replaced only after a commit word. Elsewhere it is usually a content digest, which is an asserted value, and coord's own commit IDs have 40 characters. |
| [ballot:antigravity#2] | Incorporated | "What is ignored": temporary folder row, which now includes the resolved folder that the last revision missed, and log name row. Asserted timestamps stay as printed. |
| [ballot:antigravity#3] | Incorporated | "What is compared". Text after the stack line, such as "Caused by", is also kept. |
| [ballot:antigravity#4] | Incorporated | `src/state.ts`: fields and `currentFinalFailure`. |
| [ballot:antigravity#5] | Incorporated | `src/runLoop.ts`: "Resuming after a repeated failure"; test 3, forty zeroes and new commit. |
| [ballot:antigravity#6] | Incorporated | File list extracts to the six files; test 1, short hex and swapped values. |
| [ballot:claude#1] | Incorporated | "What is ignored": commit ID row. |
| [ballot:claude#2] | Incorporated | "What is ignored": temporary folder row. |
| [ballot:claude#3] | Incorporated, improved | Besides cut-off folder endings and commit IDs, a cut-off value is left out only when its own full value is compared. My prototype showed that the narrower rule missed cut-off log names. |
| [ballot:claude#4] | Incorporated | "What is ignored": log name row. UUIDs outside log names are now compared as printed. |
| [ballot:claude#5] | Incorporated | "What is ignored": duration row and the note on titles. |
| [ballot:claude#6] | Incorporated | "What is compared". |
| [ballot:claude#7] | Incorporated | `src/runLoop.ts`: "Resuming after a repeated failure", which now also requires a newer final commit; test 3. |
| [ballot:claude#8] | Incorporated | `src/state.ts`, and "Saving the first failure" in `src/runLoop.ts`. |
| [ballot:claude#9] | Incorporated | Read-only references moved to Reuse and Scope. |
| [ballot:claude#10] | Incorporated | Tests 1, 2 and 3. |
| [ballot:codex#1] | Incorporated, one difference | "What is ignored", now with the resolved temporary folder; test 1. The look-alikes are in a new table in the same file instead of the existing one, because each existing row builds a Git repository and two worktrees. |
| [ballot:codex#2] | Incorporated | "What is compared"; test 1, changed later line, shifted lines and varying run totals. |
| [ballot:codex#3] | Incorporated | "The signature" and "Naming the difference"; tests 1 and 3, extra case with the same title. |
| [ballot:codex#4] | Incorporated | "Recognizing a repeat", "Saving the first failure" and `src/state.ts`; test 3, new instance and new signal. |
| [ballot:codex#5] | Incorporated | "Resuming after a repeated failure"; test 3. A new commit is verified, and shown to be newer, before any state changes. |
| [ballot:codex#6] | Incorporated | Read-only references and dotted names moved or reworded. |

### Changes required after checking the last revision

| Change | Result | Where |
| --- | --- | --- |
| [verification-1:claude#1] | Incorporated | Temporary folder row; test 1, symlinked folder; corrected entries for [ballot:antigravity#2] and [ballot:codex#1] above. |
| [verification-1:claude#2] | Incorporated | Test 1 now separates the rows that fail today from the guards, based on running samples through today's code. |
| [verification-1:codex#1] | Incorporated | "Resuming after a repeated failure": the new final commit must descend from the paused submission. Test 3 covers an older valid signal, forty zeroes and a real new cleanup. |
| [verification-1:codex#2] | Incorporated | Temporary folder row: the resolved folder counts as the same root, and fixed paths are unchanged. Test 1 has the row. |
| [verification-1:codex#3] | Incorporated | Cut-off value row: only the matching expected or received value counts. Test 1 covers the same text repeated in a later line. |

### Review findings about this plan

| Finding | Result |
| --- | --- |
| Codex 4: a marker can discard the paused submission | Incorporated. The review suggested always replaying. This plan replays by default and switches only to a verified, newer final commit, because otherwise a new commit could never be checked. |
| Codex 7: values replaced by shape alone | Incorporated in "What is ignored" and test 1. |
| Codex 8: file scope too wide | Incorporated. |
| Antigravity 1: 7 to 40 character hex values | Incorporated. |
| Antigravity 2: words cut by `…` | Incorporated: values without a printed full value stay as printed. In Vitest 4.1.12, `toMatch` and `toContain` do print the full value, but `toBeInstanceOf` and `not.toBe` do not. |
| Antigravity 3: macOS folders and terminal log names | Incorporated, except for replacing timestamps generally, which would hide changed values. |
| Antigravity 4: dropped error lines and run totals | Incorporated. |
| Antigravity 5: record not tied to the policy or cleared | Incorporated. |
| Claude C1, C2 and C3 | Incorporated in the temporary folder, commit ID and run summary rules. |

The remaining findings in all three reviews are about the plans that were not selected. The lessons that
also apply here are covered above: marked source lines, matching a repeat by final commit, and saving
the record together with the correction.
