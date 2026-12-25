# Review of the issue 312 plans

Plans reviewed:

- codex `2439a1c199b13499bc2fae9442ee927cb64d4e60`
- claude `d488cecdaeeb422aaadaefea488d1944f322b159` (my own)
- antigravity `01a648bc0fafc03c07d89f5f8d975429a716a4b5`

What I checked: I listed both suites with source locations at the baseline and mapped
every plan's line ranges onto the 369 collected cases. All three plans assign each case
exactly once, and every per-file count they state is correct. I reused the per-test
durations from my earlier baseline run to total each proposed file. I ran no product
suite for this review.

| Plan | Install files, longest | runLoop files, longest |
| --- | --- | --- |
| codex | 7, `configuration` 53.2s | 8, `delivery` 22.1s |
| claude | 5, `footprint` 74.8s | 5, `delivery` 33.0s |
| antigravity | 6, `agents` 53.2s | 7, `deliveryWatchdog` 27.3s |

In that run the longest untouched files were `hookSync` at 111.6s (system) and `doctor`
at 88.8s (fast). All three layouts sit below those floors, so finer balancing mainly
helps focused runs, not tier wall time.

The `test/install.*.test.ts` glob in the codex and claude plans is compatible with the
partition test at `test/verify-config.test.ts:398`, which uses `matchesGlob`.

## Findings

### Antigravity

**A1. Required: remove the `ensureBuilt()` lock and its tests.**

- *Claim:* "Exact File List" and "Tests" add an inter-process lock file to
  `test/support/workspaceFixture.ts`, with PID liveness checks, stale-file reclamation,
  a timeout and test-only overrides, plus four new test scenarios.
- *Rule:* make the smallest change that solves the issue, and do not replace a working
  mechanism unless a requirement or a concrete baseline failure shows it cannot work.
- *Failure:* the plan cites no observed failure. `doctor`, `vendor`, `hookSync`,
  `onboard`, `cli` and `install` already call the unlocked function, and both tiers
  passed in my baseline run. The reclamation step as described also adds a race: two
  waiters read the same dead PID, the first deletes the lock and takes a new one, then
  the second deletes that new lock and builds as well. That is the concurrent build the
  lock was meant to prevent, and none of the four scenarios covers two reclaimers.
- *Correction:* leave `ensureBuilt` alone, run `pnpm build` before benchmarking, and
  propose a lock separately if a collision is actually observed.

**A2. Required: compare test names, not only counts.**

- *Claim:* parity rests on totals of 96 and 273.
- *Rule:* the check must detect any lost or duplicated case.
- *Failure:* the plan cuts two large `describe` blocks into fragments by hand. Dropping
  one case while copying another leaves the total unchanged, so the check passes with
  coverage lost.
- *Correction:* compare sorted full names from `vitest list --json` before and after,
  keeping duplicates. Two installer cases share the name "refuses malformed claude trust
  settings without replacing them".

**A3. Suggested: drop the explicit per-family tier assertions.**

- *Claim:* add assertions that `install.*` belongs to the system tier and `runLoop.*` to
  the fast tier.
- *Rule:* add only focused tests the change needs.
- *Failure:* the existing partition test already fails if a split file has no owner or
  two. The new assertions mostly restate the config and must be edited whenever a
  file's tier is changed on purpose.
- *Correction:* check tier membership once with `vitest list --filesOnly`.

**A4. Suggested: move helpers verbatim instead of adding harness factories.**

- *Claim:* `createInstallHarness()` and `createRunLoopHarness()` replace the current
  module-level helpers and cleanup.
- *Rule:* reuse existing helpers and justify each abstraction.
- *Failure:* the stated benefit is file-local state without import side effects, but
  Vitest's default isolation already evaluates a support module once per test file. The
  factories add setup to thirteen files and make a mechanical move harder to review.
- *Correction:* export the current helpers and register the same `afterEach` in the
  support module, as the other two plans do.

### Codex

**C1. Suggested: make the full-tier benchmark mandatory.**

- *Claim:* test step 4 benchmarks each family alone and uses full-tier timings only when
  "available".
- *Rule:* the evidence must answer the issue's question, which is how long the whole
  suite waits and whether extra concurrency costs time.
- *Failure:* run alone, seven installer files do not compete with `hookSync`, `onboard`
  or `cli`. The report could show a large family speedup while the system tier improves
  far less, or while another file nears its 15s test timeout.
- *Correction:* require one before-and-after run each of `pnpm test:system` and
  `pnpm test:fast`, run separately. Family timings can stay as extra detail.

**C2. Suggested: update the stale setup comment.**

- *Claim:* `test/support/yieldEventLoop.ts` stays intact.
- *Rule:* a comment that explains a workaround should describe code that exists.
- *Failure:* its rationale names `install.test.ts` as running for over a minute. After
  the split that file is gone and no installer file has a baseline total above a minute,
  so a reader could conclude that the workaround is obsolete, although `hookSync`,
  `onboard` and `cli` still need it.
- *Correction:* add the file to the change list for a comment-only edit. Antigravity's
  plan leaves the same stale comment.

I found no blocking problem in this plan. Its helper placement matches actual use:
`ownerViews` is needed only in `runner` once the Terminal-reopening test moves there, and
the digest, response and ballot fixtures only in `decisions`. Reopening the original
`describe` titles around fragments keeps full names stable. `runLoop.inputs` (1.4s) and
`runLoop.decisions` (6.0s) do not help wall time, but each is a coherent focused target.

### Claude (my own plan)

**L1. Required: divide `install.footprint`.**

- *Claim:* the whole two-mode footprint block stays together, at 74.8s.
- *Rule:* the split should also give quick, subject-specific feedback, the issue's second
  stated benefit.
- *Failure:* a developer changing vendor trust or GitHub account binding must still run a
  75s file that also covers clone wiring and Git shim cleanup.
- *Correction:* adopt codex's `setup` (19.1s) and `clones` (52.4s) division.

**L2. Required: move the Terminal profile defaults case.**

- *Claim:* `install.terminalProfiles` receives only the block at line 67.
- *Rule:* a focused file should hold the cases for its subject.
- *Failure:* "writes per-agent Terminal profile defaults into workspace config" (line 450)
  stays in `footprint`, so the command the issue highlights would miss a regression in
  those defaults. Both peers move it.

**L3. Suggested: correct two rationales.**

- *Claim:* dividing "effectful run loop" would change test names, and listing files
  explicitly risks a file running in both tiers or neither.
- *Rule:* rejected alternatives must be rejected for true reasons.
- *Failure:* reopening the same `describe` title preserves names, and the existing
  partition test already catches either listing mistake. A reader would dismiss two
  workable options on false grounds. The 79-case `workflow` file can also be divided by
  subject, as both peers do.

## Conclusion

**Codex's plan is the strongest basis.** It stays within the issue, reuses the existing
helpers, adds no new mechanism, verifies by name, and gives the most useful focused
files. Adopt C1 and C2 with it.

My own plan is safe but too coarse, and needs L1 and L2. Antigravity's grouping is sound
and complete, but its plan should not proceed until A1 removes the build lock and A2
replaces the count-only check.
