# Plan Review for Issue #354

Reviewed bound plans:
- **codex** (`56b1e58bf8950cd4c902fdab368bda6dc063113d`)
- **claude** (`82189a4f40420a41ea88d839433dae071c963dfc`)
- **antigravity** (`3794316fe1c8a1170fdcfd6ed86d3fb140038539`)

## Findings

### Codex (`56b1e58bf8950cd4c902fdab368bda6dc063113d`)

1. **Candidate-check correction instructions still omit the failing test and timeout**
   - **Plan claim / section:** `## Exact File List to be changed or deleted` and `## Reuse and Scope > Diagnostic display` (omits `src/runLoop.ts` and states `runVerification` already supplies the excerpt to `CoordinatorRunLoop.verifyFinalizationChecks`).
   - **Rule:** Acceptance criterion 3 requires that when a check fails on a test timeout, the summary and the agent's correction instructions name that test and the timeout.
   - **Concrete failure:** `CoordinatorRunLoop.verifyCandidateChecks` (`src/runLoop.ts:3631-3641`) constructs `outstanding` as `` `candidate check ${verified.failure} (log: ${verified.failed.logPath})...` `` and ignores `verified.excerpt`. If a candidate check fails on a test timeout in coordinator verification mode (`R4.implement`, `R6.revise`, `R6.final-fix`), the reissued `action.md` correction instructions name only the command exit code and log path, not the failing test or timeout.
   - **Smallest correction:** Append non-empty `verified.excerpt` in `verifyCandidateChecks` (matching `verifyFinalizationChecks`) and add a focused assertion in `test/runLoop.verification.test.ts`.

2. **Merged Vitest errors and `Failed Suites` headings are dropped by the pair parser**
   - **Plan claim / section:** `## Reuse and Scope > Diagnostic display` ("recognize the Vitest Failed Tests heading ... Associate each anchored FAIL title with its following error before the next failure, separator or section boundary ... omit unrelated output when a complete pair exists").
   - **Rule:** Vitest merges identical errors across multiple failing tests by printing consecutive `FAIL` lines above one shared error message (`printTaskErrors`), and prints suite-level load/hook failures under `Failed Suites N` using the same `FAIL` + error structure.
   - **Concrete failure:** Requiring an error line before the next `FAIL` discards every preceding `FAIL` title in a merged-error group as an incomplete pair, hiding tests that share the same timeout or failure. Matching only `Failed Tests` misses `Failed Suites` failures and falls back to noisy passing-test lines.
   - **Smallest correction:** Recognize both `Failed Suites` and `Failed Tests` headings and associate consecutive `FAIL` lines before an error line with that shared error.

3. **Earlier simulated `Failed Tests` blocks on `stdout` or `stderr` can shadow Vitest's real summary**
   - **Plan claim / section:** `## Reuse and Scope > Diagnostic display` ("Within each stream recognize the Vitest Failed Tests heading ... put timeout pairs first even if earlier slots filled").
   - **Rule:** Vitest's final failure summary on `stderr` must supersede any error-like or simulated `Failed Tests` output emitted earlier by passing tests on `stdout` or earlier `stderr`.
   - **Concrete failure:** Because `failureDiagnostics` scans `stdout` before `stderr` and Codex's design accumulates across both streams without preferring `stderr` or resetting when a new failure section starts after non-summary output, a passing test that prints a mock `Failed Tests` section fills excerpt slots ahead of Vitest's real `stderr` failure summary (displacing real non-timeout failures, or even real timeouts if the mock itself includes timeouts).
   - **Smallest correction:** Prefer a recognized `Failed Suites`/`Failed Tests` summary from `stderr` over `stdout`, and reset collected entries when a new section banner begins after non-summary lines so the final real Vitest summary wins.

4. **Per-test setup still runs 15 synchronous `git` calls (including 4 `git clone`s) under peak contention**
   - **Plan claim / section:** `## Reuse and Scope > Fixture` (runs `seedHistory()` once plus four `git clone` calls and `checkoutEarlier` inside the test body, leaving 15 `git` setup calls in the test).
   - **Rule:** Acceptance criterion 2 requires the test to finish well below its 15s timeout during a full `pnpm check`.
   - **Concrete failure:** Running `seedHistory()` (9 calls) plus 4 real `git clone` invocations inside the test body still pays ~4–5s of setup under 11-worker contention on top of the ~46 `git` calls of the test body and `makeManualClonesBaseReady`, leaving a narrower margin than copying pre-seeded clones with `cpSync` (and leaving the neighboring 12.6–13.8s `returns clean, published clones` test untouched).
   - **Smallest correction:** Copy pre-seeded clones via `cpSync` instead of spawning four `git clone` processes inside the test.

- **Scope / reuse / tests assessment:** Stays within issue #354, creates no new files, reuses `workspaceRoot`, `seedHistory`, `scratch`, `ready`, and `gateFixture`, and adds one focused regression row. Its request for one matched fast-tier before/after timing run is permitted by the protocol clause for test-performance issues, though unnecessary if setup is eliminated via `cpSync` and verified at finalization.

### Claude (`82189a4f40420a41ea88d839433dae071c963dfc`)

1. **Keeping the `Failed Tests` section open to the end of the stream and scanning `stdout` first allows passing-test output and rulers to corrupt the excerpt**
   - **Plan claim / section:** `## Exact File List to be changed or deleted` (`src/verificationRunner.ts`: "While scanning each stream, recognize Vitest's `Failed Tests N` and `Failed Suites N` headings ... collect each `FAIL …` line and the first nonblank line after it that is not another `FAIL` line ... Keep the section open to the end of that stream. ... If anything was collected, build the excerpt from those lines alone.").
   - **Rule:** The excerpt must reflect Vitest's real final failure summary on `stderr`, must not be shadowed by simulated `Failed Tests` output emitted earlier on `stdout` or `stderr`, and must not treat structural rulers (`⎯⎯[1/1]⎯`) or subsequent non-summary output as error messages.
   - **Concrete failure:**
     1. Because `failureDiagnostics` iterates `["stdout", "stderr"]` and Claude never closes or resets the section, a passing test that prints a mock `Failed Tests` block to `stdout` (or earlier `stderr`) fills the excerpt before Vitest's real `stderr` `Failed Tests` summary is reached—recreating the exact failure-hiding bug #354 is fixing.
     2. Keeping the section open to EOF means any later `FAIL ...` line emitted after `Failed Tests` (e.g., under `Unhandled Errors` or a subsequent step) is absorbed into the excerpt.
     3. Collecting "the first nonblank line after it that is not another `FAIL` line" without excluding rulers captures a divider line (`⎯⎯[1/1]⎯`) as the error message if a `FAIL` line has no message before the divider.
   - **Smallest correction:** Prefer `stderr` over `stdout` for failure-section extraction, exclude divider lines from error capture, close the section when non-section lines (other banners, Vitest footers, or non-`FAIL` lines after a divider) appear while keeping adjacent `Failed Suites` + `Failed Tests` combined, and reset when a new banner starts after the section was closed.

2. **Remaining inline `seedClone()` leaves both slow `makeManualClonesBaseReady` tests with thin timeout headroom**
   - **Plan claim / section:** `## Exact File List to be changed or deleted` (`test/prepareAgentBranch.test.ts` keeps one `seedClone()` inside both tests and copies the rest with `copyClone`), plus `## Tests` and `## Risks and Mitigations` (estimates 8–10s for the 4-clone refusal test and ~11s for the 2-clone `returns clean` test under load).
   - **Rule:** Acceptance criterion 2 requires the test to finish well below its 15s timeout during a full `pnpm check`, and the fix should leave durable headroom against continued suite growth.
   - **Concrete failure:** By Claude's own contended measurement, the single remaining `seedClone()` inside the test body still takes **4.0–4.3s** under load (15 `git` calls including 2 `git clone`s), leaving the refusal test at ~8–10s and the neighboring test at ~11s against a 15s timeout—close enough to flake again if concurrent fast-tier suites grow further.
   - **Smallest correction:** Build the read-only template workspace once in `beforeAll` (cleaned up in `afterAll`) and have `seedClone()` / `copyClone` copy from it via `cpSync` with a direct `.git/config` remote URL update, removing that remaining ~4s of inline setup from every test body.

- **Scope / reuse / tests assessment:** Strong diagnosis backed by all 19 preserved full-check logs and direct contention measurements; stays strictly within issue #354 (including `verifyCandidateChecks` in `src/runLoop.ts`), creates no new files, reuses existing helpers (`seedClone`, `cpSync`, `gateFixture`), and adds only two focused test extensions.

### Antigravity (`3794316fe1c8a1170fdcfd6ed86d3fb140038539`)

1. **`beforeAll` template creation inherits Vitest's 10s default `hookTimeout` under peak startup contention**
   - **Plan claim / section:** `## Reuse and Scope` (`test/prepareAgentBranch.test.ts` template cloning creates `app`, `origin.git`, `app-claude`, and `local` in `beforeAll`).
   - **Rule:** File setup in `beforeAll` must not fail Vitest's default 10,000 ms `hookTimeout` when `prepareAgentBranch.test.ts` starts under heavy 11-worker contention in `pnpm check`.
   - **Concrete failure:** Running `seedHistory` + `clone --bare` + `clone` + `checkout` (~13–15 `git` calls) in `beforeAll` takes ~4s under 8-file contention (per Claude's measurement) and could approach the 10s default `hookTimeout` under heavier load, aborting the entire file before any test runs.
   - **Smallest correction:** Pass an explicit `15_000` (or `20_000`) timeout argument to `beforeAll` (or omit the redundant `git config` calls in `seedHistory`/`app-claude` since `workspaceFixture.ts`'s `git()` sets author/committer env vars, keeping `beforeAll` to 10 `git` calls and matching the 15s test timeout).

2. **`returns clean, published clones` also benefits from `seedBatchClones` (observation)**
   - **Plan claim / section:** `## Reuse and Scope` (`seedClone("online")` copies `app`, `origin.git`, and `app-claude` for each call, while `seedBatchClones` shares one `origin.git`).
   - **Rule:** Avoid unnecessary per-test directory copies and `afterEach` deletions on the second slowest test in the file (`returns clean, published clones`, 12.6–13.8s historically).
   - **Concrete failure:** Using `seedClone()` twice in `returns clean, published clones` still copies 6 repos (`app` + `origin.git` + `app-claude` × 2) instead of 3 (`origin.git` + 2 clones), adding avoidable `cpSync`/`rmSync` I/O in a test that only needs one shared `origin.git`.
   - **Smallest correction:** Use `seedBatchClones(2)` in `returns clean, published clones` as well (since `b` pushes only `codex/pushed` and does not touch `main`).

- **Scope / reuse / tests assessment:** Stays within issue #354, creates no new files, reuses existing helpers and test files, covers both `verifyFinalizationChecks` and `verifyCandidateChecks`, and properly closes/resets the `Failed Suites`/`Failed Tests` state machine while preferring `stderr` over `stdout`.

## Conclusion

All three plans correctly identify concurrent fast-tier contention colliding with redundant per-test `seedClone()` setup as the root cause of the slowdown, stay within issue #354 without creating new files or touching #345's signature matching, and agree on preferring Vitest's `Failed Tests` summary in `failureDiagnostics`.

- **Claude (`82189a4f`)** has the strongest empirical diagnosis from the 19 preserved check logs and catches both `verifyCandidateChecks` and the neighboring 12.6–13.8s test, but its `failureDiagnostics` section rule needs stream precedence (`stderr` before `stdout`), section closing/resetting, and divider exclusion, and leaving one inline `seedClone()` leaves less timeout margin (~8–11s).
- **Codex (`56b1e58b`)** has a clean minimal footprint, but omits `verifyCandidateChecks` in `src/runLoop.ts`, mishandles merged multi-`FAIL` errors and `Failed Suites`, does not guard against earlier simulated `Failed Tests` blocks, and leaves 15 inline `git` setup calls (including 4 `git clone`s) inside the test body.
- **Antigravity (`3794316f`)** eliminates all inline `git` setup calls across the file via a `beforeAll` read-only template and has the most complete `Failed Suites`/`Failed Tests` state machine plus `verifyCandidateChecks` coverage, and should add an explicit `beforeAll` hook timeout (and reuse `seedBatchClones(2)` for `returns clean, published clones`) plus incorporate Claude's empirical log measurements into the recorded slowdown diagnosis.
