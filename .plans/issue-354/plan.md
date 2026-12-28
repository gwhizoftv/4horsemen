# Plan for Issue #354: Stabilize `prepareAgentBranch` batch test and prefer test-runner failure summaries

## Root Cause Analysis (Slowdown of `prepareAgentBranch.test.ts:278`)

`makeManualClonesBaseReady > refuses the whole batch on unpushed commits, dirt or a local base ahead, changing nothing` (`test/prepareAgentBranch.test.ts:278`) takes ~2.1s in isolation but rose to 17–18s under `pnpm check`, hitting its 15s test timeout, due to the combination of an unusually subprocess-heavy fixture and Vitest's uncached file-size scheduler:

1. **Fixture cost inside the test (106 synchronous `git` calls, 12 repositories).**
   - The test calls `seedClone()` four times. Each call runs 15 synchronous `git` subprocesses (`init`, 2 `config`, 2 `add`, 2 `commit`, 2 `rev-parse`, `clone --bare`, `clone`, 2 `config`, 2 `checkout`) to build three separate repositories (`app`, `origin.git`, `app-claude`).
   - Seeding alone accounts for **60 of the test's 106 `git` invocations** (including 4 `git init`s, 8 `git commit`s, and 8 `git clone`s) and creates **12 full Git repositories** that `afterEach` recursively removes (`rmSync`).
   - Vitest's reported test duration includes `afterEach` teardown while the 15s timeout applies to the test body, explaining why runs right at the limit report 17–18s both when passing and when timing out.

2. **First jump (3.0–3.4s → 5.5–5.8s at `e32af6e8`).**
   - Coordinator verification runs in a fresh worktree without a `.vitest` duration cache. In that mode Vitest's `BaseSequencer.sort()` orders files by **byte size descending** across `maxWorkers = availableParallelism() - 1` (11 workers on a 12-CPU host).
   - `e32af6e8` split `test/runLoop.test.ts` (previously 1 worker) into 8 separate files, placing 5 Git-heavy `runLoop.*` suites in the top 11 alongside `tmux.test.ts`, `verify-config.test.ts`, and `prepareAgentBranch.test.ts` (rank #7 → #11). Concurrent subprocess contention nearly doubled `prepareAgentBranch.test.ts` wall time (42.7s → 80.0s, noted in `e32af6e8`'s commit message), nearly doubling this test's duration.

3. **Second jump (5.5–5.8s → 14.0–14.2s at `085a8dd0`).**
   - `085a8dd0` did not modify `src/prepareAgentBranch.ts`, `git()`, or `vitest.config.ts`.
   - Instead, it switched 9 of the 10 tests *preceding* `makeManualClonesBaseReady` in `test/prepareAgentBranch.test.ts` from `seedClone()` to `seedLocalClone()` (removing 20 `git clone` calls before test 12), and also shortened early setups in other fast-tier suites (`verify-config`, `runLoop.verification`, `verificationRunner`, `doctor`, `shellGuard`, `vendor`).
   - That moved test 12 earlier in wall-clock time: instead of executing after most short/medium wave-1 and wave-2 Git-heavy suites had finished, its 106 synchronous `git` calls now landed directly inside the peak 11-worker fork/exec and filesystem contention window.

4. **Third jump (14.0–14.2s → 17.2–18.3s on Dec 28 at #343 / #341 / #351).**
   - Between `ee5f80f2` (Dec 27) and `2bf7c997` (Dec 28, #343), `test/machine.test.ts` grew from 25.2 KB to 34.6 KB (while `tmux.test.ts`, `runLoop.decisions.test.ts`, and `runLoop.publication.test.ts` also grew with more subprocess tests).
   - Because `BaseSequencer` sorts uncached files by byte size, `test/prepareAgentBranch.test.ts` (29.6 KB) slipped from **rank #11** (starting in wave 1) to **rank #12** (queued behind wave 1, launching right as the first fast wave-1 file finishes, directly overlapping peak subprocess load across `tmux`, `runLoop.*`, `verify-config`, `xtermDaemon`, and `verificationRunner`), pushing the test body past 15s.

## Exact File List to be changed or deleted

- `test/prepareAgentBranch.test.ts` — Build one read-only template workspace once per file (`beforeAll` / `afterAll`), copy isolated per-test clones via `cpSync` with direct `.git/config` remote URL rewriting (eliminating per-test `git init`/`commit`/`clone` setup subprocesses), and add a `seedBatchClones(count)` helper sharing one `origin.git` for multi-clone batch tests (specifically `makeManualClonesBaseReady > refuses the whole batch on unpushed commits, dirt or a local base ahead, changing nothing`) while keeping the 15s timeout and all four clone-state assertions intact.
- `src/verificationRunner.ts` — Add a private `extractFailedTestSection` helper used by `failureDiagnostics` so `excerpt` prefers the test runner's `Failed Suites` / `Failed Tests` summary block (failing test/suite `FAIL` headers + primary error/timeout line, then location/diff details) over the first eight error-like lines printed by passing tests, falling back to the existing `specific` + `fallback` extraction when no such section is present.
- `src/runLoop.ts` — Include non-empty `verified.excerpt` in the rejection message produced by `verifyCandidateChecks` (matching `verifyFinalizationChecks`), so candidate-check correction instructions also name the failing test and timeout rather than only exit status and log path.
- `test/verificationRunner.test.ts` — Add focused unit/runner tests for `runVerification` failure excerpts when Vitest `Failed Tests` / `Failed Suites` sections follow more than eight error-like lines from passing tests (including timeouts, multiple failing tests, and earlier simulated `Failed Tests` banners), plus non-Vitest fallback preservation.
- `test/runLoop.verification.test.ts` — Add focused test verifying that a Vitest timeout failure preceded by >8 error-like passing-test lines surfaces the failing test name and timeout in both the finalization/candidate rejection summary and the reissued agent correction instructions (`buildOrder`).

## Exact file list to be created

None. All changes belong in existing source and test files.

## Reuse and Scope

- **Reused production code and types:**
  - `failureDiagnostics` and `runVerification` in `src/verificationRunner.ts` (keeps `RunVerificationResult` and `failureDiagnostics` visibility unchanged; uses existing `stripVTControlCharacters` from `node:util`, existing `{worktree}` path normalization, and existing 8-line / 512-char / 2048-char excerpt bounds).
  - `verifyFinalizationChecks`, `verifyCandidateChecks`, and `buildOrder` in `src/runLoop.ts` (reuses the existing `outstanding` → `Correct these outstanding items:` pipeline into reissued `action.md` instructions and existing `[ACTION]` summary logging).
  - `src/prepareAgentBranch.ts` is left untouched; `makeManualClonesBaseReady`, `makeAgentClonesBaseReady`, and `prepareAgentIssueBranches` retain their exact behavior.
- **Reused test helpers and fixtures:**
  - `git` and `tryGit` from `test/support/workspaceFixture.ts` in `test/prepareAgentBranch.test.ts`, plus its existing `seedHistory`, `workspaceRoot`, `roots` `afterEach` cleanup, `scratch`, `ready`, and `skipWorktree` helpers.
  - Existing `setup` and `runVerification` helpers in `test/verificationRunner.test.ts`.
  - Existing `gateFixture`, `buildOrder`, `CoordinatorRunLoop`, and `BareMirror` helpers in `test/runLoop.verification.test.ts`.
- **Scope boundary:**
  - No new files, no new dependencies, no changes to `vitest.config.ts` or timeout values, and no changes to `failureDiagnostics`'s `signature` or repeat-submission pause logic (which are tracked separately in #345).
  - Detailed design of the two changes:
    1. **`test/prepareAgentBranch.test.ts` template cloning:**
       - In `beforeAll`, create one temporary template directory (`templateRoot`, removed in `afterAll`) containing:
         - `app`: initialized via `seedHistory` (2 commits: `earlier` and `baseline`, with `user.name`/`user.email` configured).
         - `origin.git`: bare clone of `app` (`git clone --bare -q app origin.git`).
         - `app-claude`: working clone of `origin.git` with `user.name`/`user.email` configured and `main` checked out at `earlier` (`git checkout -q -B main earlier`, replacing the redundant two-step `--detach` + `-B main`).
         - `local`: copy of `app` checked out on `main` at `earlier` with no remote.
       - Helper `setOriginUrl(clone: string, origin: string)` rewrites the single `url = ...` line in `join(clone, ".git", "config")` using `/^(\s*url\s*=\s*).+$/m` (throwing if unmatched), requiring 0 `git` subprocesses and remaining immune to macOS `/var` vs `/private/var` path normalization.
       - `seedLocalClone()` copies `template.local` via `cpSync(..., { recursive: true })` into a fresh `workspaceRoot()` (0 `git` calls).
       - `seedClone("offline")` copies `template.local` and runs `git remote add origin ../unused.git` (preserving the exact absence of `refs/remotes/origin/main` with 1 `git` call).
       - `seedClone("online")` copies `template.app`, `template.origin`, and `template.clone` into a fresh `workspaceRoot()` and calls `setOriginUrl(clone, origin)` (0 `git` calls, preserving `../app` and `../origin.git` layout expected by existing tests).
       - `seedBatchClones(count)` creates one `workspaceRoot()`, copies `template.origin` once, and copies `template.clone` `count` times pointing at that shared `origin.git` (0 `git` calls, 5 small directories instead of 12 for the 4-clone refusal test).
       - In `makeManualClonesBaseReady > refuses the whole batch on unpushed commits, dirt or a local base ahead, changing nothing`, replace the 4 `seedClone()` calls with `const [clean, unpushed, dirty, ahead] = seedBatchClones(4)`. Setup drops from 60 `git` calls (12 repos) to 0 `git` calls (5 repos), while every clone remains a real independent Git worktree fetching from a real bare `origin.git`.
    2. **`src/verificationRunner.ts` `extractFailedTestSection` + `src/runLoop.ts` candidate excerpt:**
       - Scan `stderr` first, then `stdout`, after `stripVTControlCharacters` and `{worktree}` replacement.
       - Recognize Vitest's section banners `/^[⎯─═-]*\s*Failed (?:Tests|Suites)\s+\d+\s*[⎯─═-]*$/` and item dividers `/^[⎯─═-]+(?:\[\d+\/\d+\])?[⎯─═-]*$/` with a small state machine (`"outside" | "after-banner" | "in-item" | "after-divider"`):
         - Entering a banner from `"outside"` resets the collected section arrays so a real summary at the end of the stream supersedes any earlier mock banner logged by a passing test; entering a banner from `"after-divider"` continues accumulating (so adjacent `Failed Suites` + `Failed Tests` summaries combine cleanly).
         - Inside a section, collect every `/^FAIL\s+\S/` line and the first subsequent non-blank, non-divider error line (e.g., `Error: Test timed out in 15000ms.`) into `primary` (handling merged identical errors with consecutive `FAIL` lines), and collect location (`/^❯\s+\S/`) and assertion diff lines (`/^(?:Expected|Received|Actual)\b/i` or `/^[+-]\s/`) into `detail`.
         - Exit to `"outside"` on Vitest footers (`/^(?:Test Files|Tests|Start at|Duration)\s+/`, `/\bELIFECYCLE\b/i`), other banners (`/^[⎯─═-]{3,}\s*[A-Za-z].*[⎯─═-]{3,}$/`), or any non-`FAIL`/non-banner/non-divider line while in `"after-banner"` or `"after-divider"`.
       - If a stream yields non-empty `primary`, construct `excerpt` from `[...primary, ...detail].slice(0, 8)` (each line ≤ 512 chars, joined ≤ 2048 chars). Otherwise, keep the existing `specific` + `fallback` excerpt verbatim.
       - In `src/runLoop.ts` (`verifyCandidateChecks`), format the failed check string as:
         `` `candidate check ${verified.failure}${verified.excerpt ? `: ${verified.excerpt}` : ""} (log: ${verified.failed.logPath})${verified.note === null ? "" : `; ${verified.note}`}` ``.

## Tests

1. **`test/prepareAgentBranch.test.ts` (existing suite, modified fixture):**
   - Run the full file (`pnpm exec vitest run test/prepareAgentBranch.test.ts`) to confirm all 22 tests pass with the template-backed `seedLocalClone`, `seedClone`, and `seedBatchClones`, and specifically verify `makeManualClonesBaseReady > refuses the whole batch on unpushed commits, dirt or a local base ahead, changing nothing` still validates all four clone states (`clean`, `unpushed`, `dirty`, `ahead`) and executes well below its 15s timeout.
2. **`test/verificationRunner.test.ts` (extend existing `describe("verification runner", ...)`):**
   - Add a focused test failing before the change and passing after:
     - Runs `runVerification` with a failing process whose `stdout` and `stderr` contain >8 error-like lines from passing tests (e.g., `[2/4] compiler error A`, `Missing executable: .../project-tool (ENOENT)`, `ERR_PNPM_NO_SCRIPT Missing script: test:new`, plus an earlier simulated `Failed Tests 1` block followed by normal test output), followed by a real Vitest `Failed Tests 1` section naming `test/prepareAgentBranch.test.ts > makeManualClonesBaseReady > ...` and `Error: Test timed out in 15000ms.`.
     - Asserts `result.excerpt` contains both the `FAIL` test name and `Error: Test timed out in 15000ms.` and excludes the passing-test noise and earlier mock block.
     - Also covers adjacent `Failed Suites` + `Failed Tests` sections and confirms non-Vitest compiler/ENOENT output still uses the existing fallback excerpt.
3. **`test/runLoop.verification.test.ts` (extend existing `describe("coordinator verification gates", ...)`):**
   - Add a focused test failing before the change and passing after:
     - Simulates a Vitest timeout failure preceded by >8 error-like lines from passing tests on both `verifyFinalizationChecks` (with passing baseline) and `verifyCandidateChecks`, then builds the reissued order with `buildOrder(..., rejected.outstanding)`.
     - Asserts both `rejected.outstanding[0]` (the logged summary) and the reissued `order.task` (agent correction instructions) name the timed-out test and `Error: Test timed out in 15000ms.`.
4. **Implementation-phase command list (per clone protocol):**
   - `pnpm exec vitest run test/prepareAgentBranch.test.ts test/verificationRunner.test.ts test/runLoop.verification.test.ts`
   - `pnpm typecheck && pnpm lint`
   - Coordinator finalization checks will verify the full `pnpm check` run on the approved commit.

## Alternatives Rejected

1. **Only raising the test timeout in `test/prepareAgentBranch.test.ts`:** Rejected because issue #354 explicitly notes a longer timeout alone hides the slowdown instead of fixing why setup spawns 60 redundant `git` subprocesses across 12 repos.
2. **Changing Vitest `maxWorkers`, pool settings, or moving `prepareAgentBranch.test.ts` to `vitest.system.config.ts`:** Rejected because it alters test-suite topology/concurrency globally rather than removing wasted fixture work in the offending test, and would risk slowing `test:system` or masking future regressions.
3. **Mocking `git` in `test/prepareAgentBranch.test.ts`:** Rejected because `makeManualClonesBaseReady` tests real Git ancestry, fetch, dirty-worktree, and local-base-ahead semantics; `cpSync` from a once-per-file real Git template keeps 100% real Git repositories and real fetches while eliminating only redundant initial history/clone setup.
4. **Overhauling `failureDiagnostics`'s `signature` normalization and repeat-submission pause in this issue:** Rejected to avoid overlapping #345's broader scope; preferring Vitest's `Failed Tests` / `Failed Suites` section for `excerpt` satisfies #354's acceptance criterion cleanly without altering existing signature comparisons.
5. **Rewriting `.git/config` via `git remote set-url` on every seeded clone:** Rejected in favor of rewriting the single `url =` line in `.git/config` directly (with an assertion that the line matched), avoiding 4 extra `git` subprocesses in batch tests while still using `git remote add` for the single `"offline"` case where no remote section exists yet.

## Risks and Mitigations

- **Risk: Copied `.git` template could leak state between tests or retain hardlinks/stale paths.**
  - *Mitigation:* `cpSync(..., { recursive: true })` copies file contents into new files inside a fresh per-test `workspaceRoot()` removed in `afterEach`; the read-only template in `beforeAll` is never mutated by any test and is removed in `afterAll`. `setOriginUrl` rewrites the remote URL in `.git/config` via regex matching any path form (immune to `/var` vs `/private/var`) and throws if no `url =` line was updated.
- **Risk: `seedClone("offline")` could accidentally gain a `refs/remotes/origin/main` tracking ref if copied from `template.clone`.**
  - *Mitigation:* `seedClone("offline")` copies `template.local` (which has no remote-tracking refs) and runs `git remote add origin ../unused.git`, preserving exact prior repository state.
- **Risk: `extractFailedTestSection` could misparse non-Vitest output or miss merged/multi-test failures.**
  - *Mitigation:* Section extraction activates only on explicit `Failed Tests N` / `Failed Suites N` banners and falls back to the unchanged `specific` + `fallback` logic for all other tools (`tsc`, `eslint`, missing executables, pnpm scripts). Collecting all `primary` (`FAIL` + error headline) lines before `detail` (`❯`, diff lines) ensures up to 4 failing tests and their errors fit within the 8-line excerpt cap.
- **Risk: Adding `verified.excerpt` to `verifyCandidateChecks` could break an existing string-equality assertion.**
  - *Mitigation:* Verified all test references to `candidate check` (`test/runLoop.verification.test.ts:244` uses `.toContain("candidate check lint failed with exit 1")` and extracts `(log: ...)` via regex), both of which remain valid.

## Conclusion

The slowdown in `test/prepareAgentBranch.test.ts:278` is caused by 60 redundant synchronous `git` setup subprocesses (4 full `app` + `origin.git` + `clone` builds = 12 repos) colliding with peak 11-worker subprocess contention after `e32af6e8` split `runLoop.test.ts`, `085a8dd0` shifted test 12 earlier into the startup burst, and #343 pushed `prepareAgentBranch.test.ts` from rank #11 to #12 in Vitest's uncached size-ordered queue. Replacing repeated setup with a once-per-file real Git template copied via `cpSync` (and a shared-origin batch helper for the 4-clone test) cuts setup to 0 `git` subprocesses while preserving full real-Git coverage and the 15s timeout. Updating `failureDiagnostics` in `src/verificationRunner.ts` to prefer Vitest's `Failed Suites`/`Failed Tests` summary block—and surfacing `verified.excerpt` in `verifyCandidateChecks` alongside `verifyFinalizationChecks`—ensures timeout failures and their test names appear clearly in both owner logs and agent correction instructions even when passing tests emit noisy error-like output.
