# Plan Review — Issue #345

Reviewed bound peer plans:
- Codex (`6ca1e1faed5a247e2f6655a4fc5f6b5949591bca`) at `.plans/issue-345/plan.md`
- Claude (`40e1348d201c4b0ad24ade2b9a693bc3750f7445`) at `.plans/issue-345/plan.md`

(Own plan at `56bc82791dcf813817247084a78b4add6f750ef7` is bound for reference; findings below evaluate the peer plans.)

## Findings

### Codex (`6ca1e1faed5a247e2f6655a4fc5f6b5949591bca`)

Scope, reuse, and tests: Stays within issue #345, creates no new files, reuses `failedTestGroups`, `finalRetry`, `finalRetryMessage`, and `test/runLoop.verification.test.ts` (`gateFixture`, `seedPendingPublication`), and proposes focused tests. However, five concrete defects remain:

1. **Volatile values inside failing tests' assertions/errors and non-Vitest diagnostics are left unnormalized**
   - **Plan claim / section**: `## Reuse and Scope — Compare the selected report` ("Keep test names and asserted values literal, including numbers and hash-like strings. Ignore changing fixture IDs, log names and temporary paths by excluding their surrounding noise, without scrubbing arbitrary tokens from assertions. ... Use the existing generic signature and fallback excerpt when there is no usable Vitest report").
   - **Rule that must hold**: Two runs with the same failing tests and assertions must match even when temporary paths, log names, commit IDs, or durations differ (issue #345 Requested behavior #1 and AC1), including when those values appear inside the failing test's own error/diff output or in non-Vitest check output.
   - **Concrete failure**: When a failing test itself asserts on or logs output containing a random `mkdtemp` folder (e.g. `/tmp/coord-vendor-AbC123/clone`), a UUID/timestamp log filename (e.g. `verification-logs/<uuid>.log` or `run-<stamp>.log`), or a fixture commit SHA (e.g. `52e4516d…`), leaving those values literal inside the selected Vitest report makes candidate and baseline signatures differ on every run, failing AC1 and sending an unfixable failure back to the agent instead of pausing. The same failure occurs for non-Vitest commands that print changing temp paths or commit IDs.
   - **Smallest correction**: Apply targeted normalization for unambiguous volatile formats (temp directory roots/random segments, UUIDs, `log:` paths, ISO/hyphenated timestamps, 40/64-char or explicitly commit-contextualized SHAs, and runner durations) to signature inputs while keeping plain numeric/string assertion values literal.

2. **Stopping at stack frames and dropping source lines merges distinct assertions with identical values in the same test**
   - **Plan claim / section**: `## Reuse and Scope — Compare the selected report` ("Stop at a real stack frame, report boundary, runner footer or end of stream. Exclude stack paths, source line numbers, timing summaries, wrapper output and unrelated diagnostics outside the selected report.").
   - **Rule that must hold**: A different assertion in the same test must still count as a different failure (issue #345 Requested behavior #2).
   - **Concrete failure**: If a test contains two `expect(...).toBe(0)` assertions (e.g. `expect(setup.status).toBe(0)` and `expect(commit.status).toBe(0)`) that fail with the same `AssertionError: expected 1 to be 0` and `- 0 / + 1` diff, stopping at `❯` and discarding the marked source line produces identical signatures for both assertions, falsely pausing as a shared baseline failure when the approved commit broke a different assertion in the same test.
   - **Smallest correction**: Retain the Vitest caret-marked source line (with its leading line number stripped so unrelated edits earlier in the file do not shift it) or stack/source identity in each group's signature tuple.

3. **Keying the repeated-failure record on `submissionSha` lets a re-signaled unchanged `finalSha` loop indefinitely**
   - **Plan claim / section**: `## Reuse and Scope — Route the failure once` ("Key it by issue session, agent, action ID, submission SHA, final SHA, consensus SHA, baseline SHA and effective policy digest. ... At comparison time require the complete binding to match. A new rejection replaces the prior one.").
   - **Rule that must hold**: Resubmitting an unchanged final commit after a failure must pause for the owner instead of repeating the action (issue #345 Requested behavior #4 and AC4).
   - **Concrete failure**: In `R7.finalize`, `submissionSha` is the `.signals/issue-<n>/finalization-ready-<agent>.json` commit on top of `finalSha`. If an agent creates a fresh signal commit pointing to the exact same `finalSha` (no new cleanup or product commit), `submissionSha` changes while `finalSha` is unchanged. Requiring `submissionSha` in the binding treats the resubmission as a new submission, overwrites the prior rejection, and reissues `R7.finalize` again instead of pausing.
   - **Smallest correction**: Key the repeat check on `(issueSessionId, agent, actionId, finalSha, consensusSha, baselineSha, policyDigest)` (matching `finalSha`, without requiring `submissionSha` to be identical).

4. **Replaying `retry.submissionSha` unconditionally on resume prevents accepting a new commit after a repeated-submission pause**
   - **Plan claim / section**: `## Reuse and Scope — Route the failure once` ("Reuse `setPaused`, the pause journal entry, bound submission replay and fresh verification on resume. A continuing failure stays paused.").
   - **Rule that must hold**: After a repeated-submission pause (where the failure is not proven shared with the baseline), resuming must allow either re-verifying the pinned submission after an environment fix or evaluating a new commit SHA written to `complete` by the agent.
   - **Concrete failure**: In `src/runLoop.ts:4096-4099`, `cursors.finalRetry` unconditionally substitutes `retry.submissionSha` instead of calling `readCompletion(runtime.complete)`. If the owner unpauses after the agent submits a new commit to `complete`, the coordinator ignores the new marker on disk and re-verifies the old failing `retry.submissionSha` forever.
   - **Smallest correction**: When `finalRetry` is a repeated-submission pause, read `runtime.complete` first and use a valid SHA from disk when it differs from `retry.submissionSha`, falling back to `retry.submissionSha` only when the marker is missing or unchanged.

5. **Suppressing `"no owner action needed"` for all `R7.finalize` reissues drops the signal when the baseline passed or never failed**
   - **Plan claim / section**: `## Reuse and Scope — Route the failure once` ("Use neutral correction wording for finalization so a failing baseline never elicits 'no owner action needed'. Leave other steps' messages alone.").
   - **Rule that must hold**: Omit `"no owner action needed"` specifically when the starting commit fails the check too (issue #345 Requested behavior #5), while keeping existing reassurance for ordinary agent-only rejections.
   - **Concrete failure**: Unconditionally changing finalization's reissue message drops `"no owner action needed"` even when `R7.finalize` is rejected for an agent-only mistake (such as a passing frozen baseline, a malformed signal, or a stray coordination file).
   - **Smallest correction**: Pass a `baselineFailed` boolean from `verifyFinalizationChecks` and suppress `"no owner action needed"` only when `baselineFailed` is true.

---

### Claude (`40e1348d201c4b0ad24ade2b9a693bc3750f7445`)

Scope, reuse, and tests: Stays within issue #345, creates no new files, reuses `failedTestGroups`, `finalRetry`, `finalRetryMessage`, and `test/runLoop.verification.test.ts`, and proposes focused tests (and notably catches the repeated-pause resume-with-new-commit issue and the same-test two-assertion caret-line case). However, five concrete defects remain:

1. **Replacing every 7–40 character mixed hex token in `stableText` collapses distinct assertion values**
   - **Plan claim / section**: `## Exact File List to be changed or deleted — src/verificationRunner.ts` ("commit IDs: 7 to 40 hex characters containing both a digit and a letter").
   - **Rule that must hold**: Changing only an assertion's values must count as a different failure (issue #345 AC3).
   - **Concrete failure**: Any assertion comparing 7+ character hex-like strings containing at least one digit and one `a–f` letter (such as `"abc1234"` vs `"def5678"`, `"dead001"` vs `"beef002"`, color codes, or short test IDs) is rewritten to the same placeholder by `stableText`. Two runs failing on `expected "abc1234" to be "0000000"` vs `expected "def5678" to be "0000000"` produce identical signatures and falsely pause for the owner instead of returning to the agent.
   - **Smallest correction**: Replace 40-char Git SHAs (and 64-char digests) unconditionally, and replace 7–39 char hex strings only in explicit commit contexts (after `commit|baseline|approved|pin|sha|head|revision|ref`, in `a..b` ranges, or immediately before `…`/`...`).

2. **Replacing every word truncated with `…` collapses distinct inline assertions that have no diff block**
   - **Plan claim / section**: `## Exact File List to be changed or deleted — src/verificationRunner.ts` ("a word that Vitest cut short with `…`. The cut can fall inside a random name, and the full value follows in the expected/received lines.").
   - **Rule that must hold**: Changing only an assertion's values must count as a different failure (issue #345 AC3), including matchers that emit no separate `- Expected / + Received` diff block.
   - **Concrete failure**: Matchers such as `toContain`, `toMatch`, or custom error assertions often print only a single truncated message (`AssertionError: expected 'alpha-long-prefix…' to match /foo/`) with no `- Expected / + Received` lines afterward. Replacing any word ending in `…` collapses `'alpha-long-prefix…'` and `'beta-long-prefix…'` to the same token so different assertion values falsely match as the same failure.
   - **Smallest correction**: Do not replace arbitrary words ending in `…`; normalize truncated commit SHAs (`[0-9a-f]{7,12}…`) and temporary directory prefixes specifically.

3. **`stableText` misses canonicalized macOS temp paths (`/private/var/folders/.../T/...`) and timestamped log filenames (`run-<stamp>.log`)**
   - **Plan claim / section**: `## Exact File List to be changed or deleted — src/verificationRunner.ts` ("the random ending of a folder directly under `TMPDIR`, `/tmp` or `/var/tmp` ... UUIDs, which covers coord's log names").
   - **Rule that must hold**: Same failing tests with differing temporary paths or log names must match on both macOS and Linux (issue #345 Requested behavior #1 and AC1).
   - **Concrete failure**: (a) On macOS, `process.env.TMPDIR` is `/var/folders/.../T/` while `realpathSync` (used throughout this repo and its tests) yields `/private/var/folders/.../T/...`, which matches none of `TMPDIR`, `/tmp`, or `/var/tmp` — and a fixture containing `/var/folders/.../T/...` on Linux (where `TMPDIR` is unset) also misses. (b) Terminal logs created by `newTerminalLog` in `src/tmux.ts:1129` use ISO-based filenames `run-2026-12-28T19-52-04-681Z.log`, not UUIDs; if a failing `test/tmux.test.ts` assertion includes that log path, `stableText` leaves the timestamp untouched and the two runs never match.
   - **Smallest correction**: Include both `realpathSync(tmpdir)` and an explicit `(?:\/private)?\/var\/folders\/[^/]+\/[^/]+\/T\/` pattern in temp-path normalization, and normalize ISO / hyphenated timestamps (`\d{4}-\d{2}-\d{2}[T ]\d{2}[:\-]\d{2}[:\-]\d{2}(?:[.\-]\d+)?Z?`) as well as `log:` paths.

4. **Narrow body-line whitelist in `failedTestGroups` drops multi-line error reasons and does not guard against ruler-less Vitest footers**
   - **Plan claim / section**: `## Exact File List to be changed or deleted — src/verificationRunner.ts` ("From the first message line to the next ruler or heading, keep: the message, the expected/received lines and any `Caused by:` lines; the source line that Vitest marks with `^`, without its line number.").
   - **Rule that must hold**: Different failure reasons or diff structures in the same test must stay distinguishable (Requested behavior #2 and AC3), and trailing runner summary lines (`Start at`, `Duration`, `Test Files`) must never pollute a failure's signature.
   - **Concrete failure**: (a) Multi-line thrown errors (e.g. a subprocess failure whose first line is `Error: git commit failed` and whose second line carries the differing stderr message) and non-`-/+` context lines in structured object diffs are neither `Expected`/`Received`/`-`/`+` nor `Caused by:`, so filtering only to that whitelist drops the distinguishing lines and merges different failures. (b) If a Vitest report ends without a trailing divider ruler before `Test Files` / `Start at` / `Duration` / `ELIFECYCLE`, scanning until the next ruler/heading allows footer lines into the last group.
   - **Smallest correction**: Collect all body lines up to the first stack frame (`❯`), report divider/heading, or explicit Vitest summary footer (`Test Files`, `Tests`, `Errors`, `Start at`, `Duration`, `ELIFECYCLE`), and separately append the caret-marked source line (paired from the `^\d+\|` line immediately preceding `^\|\s*\^` after trimming, with its line number stripped).

5. **`finalFailure` in `src/state.ts` lacks `agent` and `policyDigest` binding and is never pruned in `mutateCursorsState`**
   - **Plan claim / section**: `## Exact File List to be changed or deleted — src/state.ts` and `src/runLoop.ts` ("Add optional `finalFailure: { actionId, finalSha, log }` to the cursors schema." / "If `cursors.finalFailure` has this `actionId` and this `finalSha`, `rejection` returns `status: "retry"`...").
   - **Rule that must hold**: Persisted final-check state must be scoped to the active `R7.finalize` step, agent, action, and effective check policy (`policyDigest`), and automatically cleared once that action is accepted, rotated, or leaves `R7.finalize` (the same invariant enforced by `currentFinalRetry` in `src/state.ts:1698-1725`).
   - **Concrete failure**: Because `finalFailure` is never pruned in `mutateCursorsState`, stale `finalFailure` entries remain in `cursors.json` after `R7.finalize` completes or transitions; and without `policyDigest`, a change in effective checks for the same action/finalSha is still treated as a repeated failure of the old check policy.
   - **Smallest correction**: Include `agent` and `policyDigest` in `finalFailure` and prune it via a `currentFinalFailure(candidate)` helper inside `mutateCursorsState`, analogous to `currentFinalRetry`.

## Conclusion

Both peer plans stay tightly scoped to issue #345, avoid new files, and reuse the existing `failedTestGroups` and `finalRetry` infrastructure, but neither should be implemented as written without addressing the findings above. Codex's plan (`6ca1e1faed5a247e2f6655a4fc5f6b5949591bca`) leaves volatile temp paths/SHAs/log names unnormalized inside failing assertions and non-Vitest output, drops the caret-marked source line distinguishing two assertions in one test, lets a re-signaled unchanged `finalSha` bypass the repeat guard via `submissionSha`, cannot accept a new commit on resume after a repeated pause, and alters the reissue message even when baseline passed. Claude's plan (`40e1348d201c4b0ad24ade2b9a693bc3750f7445`) correctly catches caret-marked source lines and resuming a repeated pause with a new commit, but over-scrubs arbitrary 7–39 char mixed-hex values and `…`-truncated words (breaking AC3), misses canonicalized macOS `/private/var/folders/.../T/` paths and `run-<timestamp>.log` names, drops multi-line error bodies before stack frames, and leaves `finalFailure` unpruned and unbound to `policyDigest`.
