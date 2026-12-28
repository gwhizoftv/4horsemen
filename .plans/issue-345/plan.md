# Plan — issue 345: recognize a final check failure that also happens on the starting commit

## Summary

The baseline is `ad9a4c2e` (0.0.131). Issue #354 already made the *excerpt* come from
Vitest's failure report. The *signature* that decides "same failure" still uses every
error-like line, including lines printed by passing tests. That is the remaining cause.

Three changes:

1. **Compare the tests that failed.** When the output has a Vitest failure report, build the
   signature from that report only, with values that change every run replaced.
2. **Never send the same failed commit back twice.** Remember the final commit that was sent
   back. If it fails again, pause for the owner.
3. **Say the right thing.** Name the tests that make the two commits differ, and drop
   "no owner action needed" when the starting commit fails the check too.

A wrong "same" answer can never pass a check. It only pauses, and resuming runs the check afresh.

## Exact File List to be changed or deleted

No files are deleted.

### `src/verificationRunner.ts`

- `failedTestGroups`: keep each group's comparison lines as well as `titles` and `message`.
  From the first message line to the next ruler or heading, keep:
  - the message, the expected/received lines and any `Caused by:` lines;
  - the source line that Vitest marks with `^`, without its line number. Two assertions in one
    test can print identical values, and this line is the only thing that tells them apart.

  Skip `❯` stack lines and unmarked source lines, because line numbers move between commits.
  Which report is chosen, and `message`, stay as they are, so the excerpt does not change.
- Add one local helper, `stableText`, that replaces only these values:
  - the random ending of a folder directly under `TMPDIR`, `/tmp` or `/var/tmp`: six or more
    letters or digits after `-`, `_` or `.`. The fixed part of the name stays, so
    `/tmp/expected` and `/tmp/received` still differ;
  - UUIDs, which covers coord's log names;
  - commit IDs: 7 to 40 hex characters containing both a digit and a letter;
  - a word that Vitest cut short with `…`. The cut can fall inside a random name, and the full
    value follows in the expected/received lines.
- `failureDiagnostics`:
  - With a report, make one entry per failed test: its title plus its comparison lines, both
    through `stableText`. Sort and de-duplicate the entries. The signature is
    `[exitCode, entries]`.
  - Replace durations (`1532ms`, `1.5s`) in an entry only when its message does not start with
    `AssertionError`. In an assertion, a duration is a compared value.
  - Without a report, keep today's line collection (compiler errors, missing executables, other
    check output) and pass those lines through `stableText`. Durations stay literal there.
  - Return `failedTests: { title, identity }[]`, empty without a report. The probe-failure
    return in `runVerification` gets an empty list. Pass the run's `TMPDIR` in from
    `environment.env`.

### `src/runLoop.ts`

- `verifyFinalizationChecks`:
  - When both commits fail differently, add a line to the rejection naming each approved-commit
    test whose `identity` is not in the baseline's list. This covers an extra failing test and
    a changed assertion. It uses titles, not the excerpt, because the excerpt stops at eight
    lines. List at most eight titles, then a count of the rest.
  - The local `rejection` helper also returns `failedFinalCheck: { finalSha, log, baselineFailed }`.
    Extend the method's existing return type, which already carries `finalRetry`.
  - If `cursors.finalFailure` has this `actionId` and this `finalSha`, `rejection` returns
    `status: "retry"` with a `finalRetry` that has `repeated: { previousLog, detail }`. This
    covers every kind of failed check, including modified tracked files and checks added by the
    issue. The same-failure result is decided first and keeps its own message.
- The tick, just after the existing `final.finalRetry` branch: if `final.failedFinalCheck` is
  set, call `this.reissue(...)` with it and `continue`, as the tick's other direct reissues do.
- `reissue`: take an optional `failedFinalCheck`.
  - Save `finalFailure: { actionId, finalSha, log }` in the same `mutate` that rewrites the
    action. A crash before that point leaves no record, so the first failure still reaches the
    agent.
  - When `baselineFailed`, log a `[WARN]` saying the starting commit fails this check too and
    the two logs should be compared. Otherwise the current message is unchanged.
- The tick's completion choice: for a `repeated` pause, use the marker on disk if it holds a
  valid commit SHA. Otherwise use the pinned submission, as today. Without this, a new commit
  submitted after the pause would be ignored forever. `mutateCursorsState` already drops
  `finalRetry` when the submission changes. The shared-failure pause keeps its current behavior.

### `src/state.ts`

- Add optional `finalFailure: { actionId, finalSha, log }` to the cursors schema.
- In `finalRetry`, add optional `repeated: { previousLog, detail }` and make `baselineExcerpt`
  and `baselineLog` optional, because some repeated failures never reach a baseline run.
- Existing state files stay valid.

### `src/issueReport.ts`

- `finalRetryMessage`: for `repeated`, say that the approved commit failed again with no new
  commit. Show this run's excerpt and log, the previous log, and `detail`, which carries the
  baseline result and log when there is one. Tell the owner to fix the cause, or have the agent
  submit a new commit, and then resume. The shared-failure text is unchanged.

### `docs/coord-driver.md`

- Add one short paragraph to the finalization text under "Coordinator-owned verification": when
  a failed final check pauses, when it goes back to the agent, and what counts as the same failure.

### `test/runLoop.verification.test.ts`

- Add the cases listed under Tests.

## Exact file list to be created

None. Every change fits an existing module and an existing test file.

## Reuse and Scope

Reused as they are:

- `failedTestGroups` and its report rules from #354, `failureDiagnostics`, and the worktree
  replacement.
- `finalRetry`, `currentFinalRetry`, `setPaused`, `finalRetryMessage` and `renderIssueReport`,
  so there is one pause, one resume and one status path.
- `reissue`, `readCompletion` and `mutateCursorsState`.
- Test helpers: `gateFixture`, `seedPendingPublication`, `actionIdFor`, `setOwnerPause` and
  `readJournal`.

There are no new dependencies, modules, decision types, commands or settings.

Scope decisions for reviewers to check:

- **Final checks only.** The issue describes the final check. Candidate checks also send
  failures back, but there the agent can change the product.
- **"No new commit" means the same `finalSha`.** That is the commit being checked. Publishing a
  new signal commit for the same `finalSha` still counts as unchanged.
- **Strict comparison.** If the approved commit fails only some of the baseline's failing tests,
  the failures count as different, as the issue asks. The repeat rule limits that to one round.

## Tests

All new cases join `test/runLoop.verification.test.ts`. The two tick tests need real commits, a
mirror and a signal. That setup already exists inside "pauses on a shared missing tool…", so I
will move it to a local helper that all three tests use.

1. **Same two tests fail on both commits (full tick).** The output is modeled on #325. The two
   runs differ in temporary folders, commit IDs, log names, durations, passing tests' output and
   the line numbers of the failing tests. One assertion contains a temporary path and a commit
   ID. Expect:
   - a pause on the first tick, with no `verify-result` event and an unchanged action;
   - both failed tests named in both excerpts, and no passing-test error in either.

   *Fails today: the signatures differ.*
2. **Different failures go back to the agent** (`it.each`, calling `verifyFinalizationChecks`):
   - `extra test`: the approved commit fails five tests and the baseline four. The extra test
     falls outside the eight-line excerpt but is named in the rejection. *Fails today.*
   - `changed value`: same test and assertion, different expected value. *Passes today; guards
     against replacing too much.*
   - `other assertion`: same test and printed values, different marked source line. *Passes
     today, because indented lines after an error are kept; guards against losing that.*
3. **An unchanged commit is not sent back twice (full tick).** The baseline fails differently.
   - First tick: the action is reissued, and the log does not say "no owner action needed".
   - Same commit again: the issue pauses, there is still only one `verify-result`, and the status
     report shows this run's log, the previous log and the baseline log.
   - After resuming with a new final commit that passes, that commit is accepted.

   *Fails today at the log text and at the second tick.*

These must still pass unchanged:

- the existing modes `pass`, `different`, `generic`, `details`, `shared` and `runner`;
- the missing-tool pause;
- the ordinary correction message in `test/runLoop.workflow.test.ts`.

The implementer runs the changed test file in full, plus lint and type checks:

```sh
pnpm exec vitest run --config vitest.config.ts test/runLoop.verification.test.ts
pnpm lint
pnpm typecheck
```

**Checked while planning.** I ran a throwaway prototype of the comparison, outside this
repository, on real output from the installed Vitest 4.1.12 on macOS:

| Second run | Result |
| --- | --- |
| Same tests, new temporary folders | same |
| One asserted value changed | different |
| Different assertion, same printed values | different |
| Lines shifted by two, and a thrown error's duration changed | same |

No repository tests were run for this plan.

## Alternatives Rejected

- **Only replace changing values in today's signature.** Passing tests' output would still count,
  so a different order or one extra line would break the match.
- **Compare test titles only.** A changed assertion in the same test would look the same.
- **Use the excerpt as the signature.** It stops at eight lines and omits expected/received values.
- **Run Vitest with a JSON reporter.** Coord runs the project's own command and should not rewrite it.
- **Detect a repeat from the journal.** The journal has no final commit on these events, and it
  would need ordering rules to handle a crash. One saved field is simpler.
- **Send the failure through a new field on the machine's decision.** That changes `steps.ts` and
  `machine.ts` for no gain, since the tick already reissues directly elsewhere.
- **Always pause on any final check failure.** The issue wants a new failure to reach the agent first.

## Risks and Mitigations

- **Two different failures look the same.** Replacement is limited to the listed forms, and
  assertion durations stay literal. The remaining gaps are values that are themselves short hex
  IDs, and helper assertions called twice in one test with the same values. The result is a pause
  with both logs, never a pass.
- **Other changing values, such as ports, process IDs or timestamps, still differ.** The agent
  gets the failure once, and the repeat rule then pauses.
- **Only the last Vitest report is compared.** Unhandled errors printed after it, or a later
  non-Vitest failure in the same command, are not part of the signature. The excerpt already has
  this limit. The owner gets both full logs, and resuming runs the whole check again.
- **Vitest changes its report layout.** With no recognizable report, the code falls back to
  today's line collection, and the repeat rule still applies.
- **An older coord cannot read state that contains the new fields**, because the schema is strict.
  They are written only after a final check fails, and are optional for the new version.

## Conclusion

Compare the failed tests instead of all error-like output, remember the one commit already sent
back, and reuse the existing pause for both cases. The change touches four source files, one
document and one test file. It adds no files and does not change which checks run or what counts
as a pass.
