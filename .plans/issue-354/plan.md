# Issue 354 — Keep the four-clone refusal test fast and surface the actual timeout

## Exact File List to be changed or deleted

- `test/prepareAgentBranch.test.ts` — Reduce setup in the single mixed refusal case. Keep the 15-second limit.
- `src/verificationRunner.ts` — Prefer the failed test and its error when choosing the displayed excerpt.
- `test/runLoop.verification.test.ts` — Exercise noisy Vitest output through the final check, owner message and rendered correction.

No deletions.

## Exact file list to be created

None. Both behaviors have existing integration coverage to extend.

## Reuse and Scope

### Diagnosis for #354

The test pays for 60 sequential Git invocations just to seed four workspaces. Each online `seedClone()` builds two commits with nine Git calls, then uses six more for the bare origin, working clone, identity and checkout. This creates twelve repositories before the four states are arranged. The test then runs real synchronous publication checks and deletes all twelve repositories in `afterEach`.

Parallel Git and filesystem work makes each of those setups slower. On this 12-CPU host with Node 26.12.1, I timed the same 15 Git operations using the existing fixture `git` helper in independent temporary roots. A single seed took **284 ms** before and **296 ms** after two runs with eleven concurrent processes. Those runs took **777 and 772 ms** per seed (median, cleanup excluded). Eleven is Vitest 4.1.12's default worker count here. The matched runs recorded in commit e32af6e8 also show the unchanged branch preparation file going from 42.7 to 80.0 seconds when the run-loop tests split into parallel files.

The #313 audit and commit 085a8dd0 show that this case kept all four online setups while earlier cases became cheaper. Summing preceding test durations in the fast logs puts the case about 53.3 seconds into its file for #317, 30.2 for #313 and 37.5 for the failing #351 run. This shifts which other work it can overlap. These are file-relative offsets. Neither the logs nor the small probe identify a single competing test or attribute the entire increase to either commit. Vitest checks elapsed time on return from the synchronous callback and reports duration after hooks, explaining how a 17.8-second result could pass while 18.3 seconds timed out.

### Fixture

Use the existing `workspaceRoot()` once and `seedHistory()` once in that workspace. Locally clone this committed product four times into distinct sibling directories with the existing `git` from `test/support/workspaceFixture.ts`. The product can serve as the shared read-only origin because this case fetches and never pushes. The helper supplies committer and author identity. Use `checkoutEarlier` for the clean clone so its main still has a real fast-forward available. This reduces initial setup from 60 to 15 Git calls and from twelve repositories to five. Keep the root registered for cleanup on failure. Leave the online, offline and local helpers for other tests alone.

Reuse `scratch` for the clean branch, the private commit on the unpushed branch and the dirty branch with its untracked file. Start the fourth clone at the published tip, commit on local main, then check out the published parent on the scratch branch. Its HEAD passes the publication check while local main is genuinely ahead. Keep one default apply call through `ready` to `makeManualClonesBaseReady`. Preserve all four ordered refusals, the names of all three blockers, their distinct reasons and the existing branch, tip, file bytes and main-ref checks. Also check the clean main stayed at the earlier commit. Keep real fetch and ancestry checks in `planManualClone` and `resolveCloneBaseTarget` unchanged.

### Diagnostic display

The #351 failure log (858c28dd, lines 868–871) has a decorated “Failed Tests 1” heading, a FAIL line with the file, suite and test, then “Error: Test timed out in 15000ms.” on stderr. Simulated failures on stdout already occupied all eight display slots. Issue #345 is open and the frozen code still has this behavior.

In `failureDiagnostics`, collect a bounded display selection alongside the existing scan of both `ProcessResult` streams. Use the existing ANSI removal, line splitting, root replacement, prefix handling and stream tags. Within each stream recognize the Vitest Failed Tests heading including its count and separator decoration. Associate each anchored FAIL title with its following error before the next failure, separator or section boundary. Keep the title and error together, put timeout pairs first even if earlier slots filled, and omit unrelated output when a complete pair exists. Do not infer a pair across streams or from isolated error words. Fall back to the existing specific and fallback lines if no complete block is recognized. Keep the eight-line, 512-character per line and 2,048-character total bounds.

Continue processing every line for the existing full diagnostic signature. Keep raw logs, failure classification, retry and baseline decisions intact. `runVerification` already supplies the excerpt to `CoordinatorRunLoop.verifyFinalizationChecks` in `src/runLoop.ts`. Its summary feeds the owner log and the outstanding items passed by `reissue` to `buildOrder` and `renderAction`. No second parser, new API, dependency, candidate policy change or broader #345 matching work is needed.

## Tests

1. **Measure before editing the fixture.** Run `pnpm exec vitest run --config vitest.config.ts test/prepareAgentBranch.test.ts -t 'refuses the whole batch on unpushed' --reporter=verbose` alone. Because this issue concerns test performance under parallel load, this plan explicitly requests one matched fast-tier run before and one after the change with `pnpm exec vitest run --config vitest.config.ts --no-cache --reporter=json`. Use the same host, worker settings and Node version. Compare the case duration and concurrent files using file start times and ordered case durations. If attribution is unclear, temporarily time setup, readiness and cleanup separately in the same test file and remove instrumentation before committing. Record the measured cause and limitations before choosing any further mitigation.
2. **One regression row.** Extend “keeps the actionable final diagnostic” in `test/runLoop.verification.test.ts` using `gateFixture("local")`, its injected process runner and a passing baseline. Give the failed pin more than eight distinct compiler or missing-tool errors on stdout, then a colored, CRLF-delimited Vitest failure section on stderr with the actual #351 title and timeout. Capture the loop log so the synthetic failure cannot pollute another suite's output. Assert rejection, both identifying lines in the owner summary and first outstanding item, and both in the correction section of `renderAction(buildOrder(...))` using the same finalization action ID and returned outstanding items. Exclude the decoys from the excerpt and confirm the referenced log retains the entire output. This fails today because the title and timeout are absent. Keep the existing compiler, continuation, generic, shared and missing-executable controls.
3. **Verify the implementation.** Run both changed files in full with `pnpm exec vitest run --config vitest.config.ts test/prepareAgentBranch.test.ts test/runLoop.verification.test.ts`. Keep the existing mixed-batch test as the behavioral regression. Avoid a flaky wall-clock assertion. Use the coordinator's final `pnpm run check` log at the approved pin to confirm the case finishes comfortably below 15 seconds (target about 10 seconds or less). Report missing full-run evidence as pending.
4. **Record the result.** Explain the shared fixture beside the test. Record the cause, setup counts and matched timings in the implementation commit body and supply the same diagnosis for issue #354. Include the final check duration and log reference in the issue update once available. If the action permits only a Git artifact, provide the issue text to the owner for posting.

## Alternatives Rejected

Raising the timeout, moving the file, or serializing the suite leaves the repeated setup in place. Sharing a worktree or mocking publication weakens the all-or-nothing check. Taking the last eight messages can still select source frames and package-manager errors. Changing diagnostic identity to match the displayed excerpt could route different failures to the same owner pause.

## Risks and Mitigations

- A shared origin could mask cross-clone writes. Only the product supplies history. Each clone owns its working tree, index, local main and private branches. Preserve the post-refusal assertions.
- Elapsed time varies with other work. Compare like runs, retain the existing limit and investigate any remaining small margin before claiming success. Keep the coordinator's full check separate from agent measurements.
- Passing tests can print plausible error text. Require the runner section and a paired title and diagnostic, capture the synthetic log in the test, and preserve generic output handling on incomplete input.

## Conclusion

One shared history removes 45 redundant setup calls while preserving four real clone states in a single decision. A bounded excerpt from Vitest's failure section lets the owner and correcting agent see the same failing test and timeout.
