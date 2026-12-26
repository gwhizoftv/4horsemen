# Plan Review — Issue 307: Report How Agents Win Plan and Implementation Votes

Bound plans reviewed:
- Claude: `e2d298f04f5df291897d2ab0e68663dad5d0147b` (`.plans/issue-307/plan.md`)
- Codex: `fb9651c52c2863b925294852274db45f7595ead1` (`.plans/issue-307/plan.md`)
- Antigravity: `1dbb1266d0c6bf61b4b3270ba335f74dd01ada1e` (`.plans/issue-307/plan.md`)

## Findings

### Claude (`e2d298f04f5df291897d2ab0e68663dad5d0147b`)

1. **Abandoned runs are not excluded from the completed-run summary**
   - **Plan claim / section**: `Exact File List to be changed or deleted` (`src/state.ts` row) projects only `profile`, `completed`, `derived`, `acceptedResponses`, and `ballotBatches`, and `Reuse and Scope` (`Exclusions`) checks only `incomplete run` (`!completed`) with no check for `abandoned`.
   - **Rule that must hold**: A summary over completed runs must exclude abandoned runs (`cursors.abandoned === true`), because `coord abandon` (`src/cli.ts:2101-2104`) sets `abandoned: true` without clearing `completed`, `derived`, `acceptedResponses`, or `ballotBatches`.
   - **Concrete failure**: If an issue is abandoned after `completed` was set (or has both `completed: true` and `abandoned: true`), Claude's summary admits its elections into win rates, self-vote rates, and endorsement matrices because `abandoned` is neither returned by `readAnalyticsRuntime` nor checked in the exclusion order.
   - **Smallest correction**: Project `abandoned` on `AnalyticsRuntimeState` and exclude `abandoned === true` runs before checking selection evidence.

2. **Backticked `package.json` expands approved implementation scope**
   - **Plan claim / section**: `Exact File List to be changed or deleted` states ``No file is deleted. `package.json` is not changed.`` outside `Reuse and Scope`.
   - **Rule that must hold**: `extractApprovedPaths` (`src/evidence.ts:171-180`) extracts every backticked repository path token outside `Reuse and Scope` into the implementation's `approvedPaths`; plans for ordinary issues must not place `package.json` in `approvedPaths` (`docs/repo-map.md`, `AGENTS.md`).
   - **Concrete failure**: Selecting this plan causes `extractApprovedPaths` to include `package.json` in `approvedPaths`, forcing `implementation-ready` signals to list `package.json` as an approved path and authorizing unintended edits to `package.json`.
   - **Smallest correction**: Remove the backticks around `package.json` (or delete that sentence).

3. **Incomplete ballot-batch and citation binding verification**
   - **Plan claim / section**: `Reuse and Scope` (`Evaluating one stage of one run`, steps 3–5) matches a `published` batch by `kind`, `commitSha`, and `(agent, actionId, digest)` entries and joins `acceptedResponses` by `(agent, actionId, digest)`, without checking `batch.round === null`, ordered `batch.activeRoster` equality, canonical `path` consistency across batch/citation/response, `response.stepId` + `response.round === null`, or `implementationPin` / `reviser` consistency on `implementationSelection`.
   - **Rule that must hold**: Read-only election verification must enforce the same binding invariants as `publishedBallotBatch`, `computePlanSelectionDerived`, and `computeImplementationSelectionDerived` (`src/runLoop.ts:304-334`, `540-594`) and `validSelection` (`src/state.ts:662-677`).
   - **Concrete failure**: A corrupted or misbound record whose batch has a non-null `round`, mismatched `activeRoster` ordering, mismatched `paths` vs citation/response `path`, wrong response `stepId`/`round`, or an `implementationPin` that disagrees with the winner's `implementation` citation `productPin` is counted as a valid election instead of excluded as `missing evidence`.
   - **Smallest correction**: Add exact `round === null`, ordered `activeRoster`, canonical `path`, `stepId`, and `implementationPin`/`reviser` checks to steps 3–5.

4. **Legacy format 2/3 solo runs and uncompleted legacy runs are misclassified**
   - **Plan claim / section**: `Exact File List` (`src/state.ts` row) sets all selection evidence (including `profile`) to `null` for runtime formats 2 and 3, and `Reuse and Scope` (`Exclusions`) evaluates `run unavailable` -> `incomplete run` -> `missing evidence` (runtime format 2 or 3) -> `solo` -> `not in profile`.
   - **Rule that must hold**: Solo work (and a `reviewed` run's inapplicable implementation stage) must be excluded as `solo` / `not in profile` rather than `missing evidence` whenever `start.json` or the `started` journal event records the profile or a 1-agent roster, and an uncompleted legacy run (`src/state.ts:1372`) must be classified as `incomplete run` rather than `run unavailable`.
   - **Concrete failure**: A completed legacy format-2/3 `solo` run is misreported under `missing evidence` because `profile` is discarded and `missing evidence` precedes `solo`; an uncompleted legacy run throws inside `readAnalyticsRuntime` before returning `completed: false`, causing the summary to misreport it as `run unavailable` instead of `incomplete run`.
   - **Smallest correction**: Preserve `profile` (from `startStateHeaderSchema` or `started` journal details) and `activeRoster.length` for legacy runs, evaluate `solo` / `not in profile` ahead of `missing evidence` when no multi-agent vote applies, and classify legacy incomplete-run errors as `incomplete run`.

5. **Comma-splitting `--coord-runtime` breaks valid paths containing commas and hides mistyped roots**
   - **Plan claim / section**: `Reuse and Scope` (`Command`) splits `--coord-runtime` on commas when `--issues` is given and treats absent runs as excluded, failing only if no run can be read.
   - **Rule that must hold**: Every explicitly passed `--coord-runtime` root must be validated to exist on disk (failing with exit 2 on a typo'd directory), and multi-root support must not break single filesystem paths containing commas that work with `--issue`.
   - **Concrete failure**: Running `coord analytics --issues 255,256 --coord-runtime /valid,/typo` silently finds issue 255 in `/valid` and misreports issue 256 as an excluded absent run instead of failing on the nonexistent `/typo` directory; passing a valid single path containing a comma works for `--issue` but fails under `--issues`.
   - **Smallest correction**: Validate existence of every supplied runtime root up front (exiting 2 if any root is missing), and support repeatable `--coord-runtime` flags (or check whether the unsplit path exists before splitting) instead of unconditionally splitting filesystem paths on commas.

6. **Reopened-voting integration test omits discarded/invalidated restart ballots**
   - **Plan claim / section**: `Tests` (item 4) extends `reopens a tied selection after dropping %s` by checking the report after the drop and after republication with a fresh read from disk.
   - **Rule that must hold**: Acceptance example 4 requires verifying both a roster change that reopens voting followed by a restart (discarded response / invalidated batch) and that an unpublished batch contributes no choices or interim tally.
   - **Concrete failure**: Following item 4 as written never exercises an invalidated unpublished batch or discarded ballot from `restart-action` alongside the reopened election, leaving restart-invalidated ballot filtering untested in the real run-loop fixture.
   - **Smallest correction**: Include a pending/invalidated batch (from `restart-action` or failed publication) before republication in item 4 and assert zero choice leakage and zero contribution to the final tally.

- **Scope, reuse, new files, and architecture**: Stays within issue 307 (except the accidental `package.json` backtick and minor `docs/repo-map.md` update), preserves all existing workflow/selection mechanisms, strongly justifies `src/selectionAnalytics.ts`, and reuses existing state readers and test helpers well.

---

### Codex (`fb9651c52c2863b925294852274db45f7595ead1`)

1. **Resolving each issue via `existingContext` conflates fatal workspace/runtime errors with per-issue missing runs**
   - **Plan claim / section**: `Implementation` (`Choose the runs`, bullet 3): "Resolve each requested number through `existingContext` with an explicit issue value, preserving `--product`, worktree and `--coord-runtime` lookup... Report unfinished, missing or unreadable runs by issue with safe reasons and continue with the rest. Print requested and completed counts and a clear empty result if none qualify."
   - **Rule that must hold**: Workspace/runtime-root validation (`--coord-runtime` existence, `--product`/worktree workspace resolution, cross-workspace collision checks, and `PathSafetyError`) must fail closed with exit 2 before or outside per-issue recovery, while only absent/unfinished/unreadable per-issue runtime states are recorded as excluded runs.
   - **Concrete failure**: `existingContext` (`src/cli.ts:777-796`) never checks whether a `--coord-runtime` directory exists and throws alike for fatal workspace errors (`resolveWorkspaceFromWorktree`, `"belongs to a different workspace"` at `src/cli.ts:699`) and for a missing issue under `--product` (`"No runtime state exists for issue N"`). Wrapping `existingContext` in per-issue error recovery turns `--coord-runtime /typo/nonexistent`, `--product /not-onboarded`, or a cross-workspace collision into an exit-0 empty summary calling every issue missing/unreadable; leaving `existingContext` unwrapped makes a single absent issue under `--product` abort the entire `--issues` summary with exit 2.
   - **Smallest correction**: Resolve `--coord-runtime` (verifying the directory exists) or the workspace `StartResolution` once before the loop, then resolve each issue via `existingIssueRuntime` (letting workspace-collision and `PathSafetyError` errors propagate, treating `null` as missing) or `withStoredMailbox(issueRuntimePaths(...))`.

2. **Raw-count endorsement matrix lacks per-pair opportunity denominators across changing rosters**
   - **Plan claim / section**: `Implementation` (`Calculate and display both views`, paragraph 3): "Accumulate a voter-row, candidate-column count matrix per stage."
   - **Rule that must hold**: When aggregating across runs with different rosters (issue 307: "Test aggregation across different rosters and stages... Document the denominators"), each `(voter, candidate)` cell must distinguish how many times the voter actually had an opportunity to vote for that candidate (counted elections where `voter` cast a bound ballot and `candidate` was eligible).
   - **Concrete failure**: Across heterogeneous rosters (for example, Issue 1 with `[claude, codex]` and Issue 2 with `[codex, grok]`), a raw-count matrix displays `0` for `claude -> grok` identically to `0` for `claude -> codex`, hiding that `claude` had `0` opportunities to endorse `grok` versus `1` opportunity to endorse `codex`.
   - **Smallest correction**: Track both `votes` and `opportunities` per `(voter, candidate)` cell and render `votes/opportunities` (marking zero opportunities explicitly).

3. **Uncompleted legacy format 2/3 runs are routed into unreadable-run errors instead of unfinished-run exclusions**
   - **Plan claim / section**: `Reuse and Scope` keeps `readAnalyticsRuntime` unchanged (`src/state.ts:1372` throws `"Legacy runtime for issue N is not completed; analytics will not make it resumable."`) while `Implementation` (`Choose the runs`, bullet 3) reports unfinished, missing, and unreadable runs by reason.
   - **Rule that must hold**: An uncompleted legacy format-2/3 run in `--issues` should be classified consistently as an unfinished/incomplete run rather than an unreadable/corrupt run.
   - **Concrete failure**: Calling `readAnalyticsRuntime` unchanged throws on uncompleted legacy runs before returning completion status, causing generic per-issue catch handling to lump uncompleted legacy runs under unreadable errors instead of unfinished runs.
   - **Smallest correction**: Either classify legacy non-completed state explicitly in the analytics reader or match that non-completed condition into the unfinished exclusion bucket in `--issues` mode without weakening operational parsers.

- **Scope, reuse, new files, and architecture**: Very tight scope with a clean extracted file map (no `package.json` or extraneous docs), strong reuse of `src/runLoop.ts` binding invariants and `test/runLoop.decisions.test.ts` fixtures, well-justified single new module (`src/electionAnalytics.ts`), focused tests, and full preservation of existing workflow mechanisms. Notably strong on exact citation/batch/path/pin validation, fixed safe error diagnostics, keeping voter and candidate sets distinct, and avoiding false `superseded` counts for journal-only crash-interrupted appends.

---

### Antigravity (`1dbb1266d0c6bf61b4b3270ba335f74dd01ada1e`)

1. **Journal-only `decision-derived` events awaiting cursor replacement can be miscounted as `superseded`**
   - **Plan claim / section**: `Reuse and Scope` (`Mechanical Design Details`, item 2 step 1) treats every journaled `decision-derived` `decisionId` differing from `effectiveDecision?.decisionId` as `superseded`.
   - **Rule that must hold**: Because `persistDerivedDecision` (`src/runLoop.ts:3281-3292`) appends `decision-derived` before replacing `cursors.json`, a crash-interrupted append where `effectiveDecision` is still `null` and no roster drop invalidated that electorate is an uncommitted decision, not a superseded decision.
   - **Concrete failure**: Reading single-issue analytics after a crash between journal append and cursor write reports the uncommitted `decisionId` as `superseded` even though no supersession or roster reset occurred.
   - **Smallest correction**: Follow `supersedes` links from the effective decision and treat journaled decisions as superseded when the slot is cleared only when invalidated by a recorded drop affecting that decision's electorate.

2. **Incomplete binding field checks and missing `test/runLoop.decisions.test.ts` integration**
   - **Plan claim / section**: `Reuse and Scope` (`Mechanical Design Details`, item 2 step 4) omits explicit checks for `batch.round === null`, `batch.paths` / `citation.path` / `response.path` consistency, `response.round === null`, and `implementationPin` / `reviser` consistency; `Exact File List` omits `test/runLoop.decisions.test.ts`.
   - **Rule that must hold**: Published ballot verification must match all binding fields enforced by `publishedBallotBatch` and `validSelection`, and reopening/drop/restart reporting should be verified directly against the real run-loop fixtures in `test/runLoop.decisions.test.ts`.
   - **Concrete failure**: A mismatched batch `round`, canonical `path`, or `implementationPin` could pass validation, and synthetic-only tests in `test/analytics.test.ts` would not exercise real `CoordinatorRunLoop` + `dropOwnerAgent` state transitions.
   - **Smallest correction**: Add `batch.round === null`, canonical `path`, `response.round === null`, and `implementationPin`/`reviser` checks, and extend `test/runLoop.decisions.test.ts` (`reopens a tied selection after dropping %s`).

3. **Archived-file and journal choice fallbacks add unnecessary Format-4 read surface**
   - **Plan claim / section**: `Reuse and Scope` (`Mechanical Design Details`, item 2 step 5) opens `accepted-responses/<agent>/<actionId>.json` and scans `response-accepted` journal events as fallbacks alongside `cursors.acceptedResponses`.
   - **Rule that must hold**: Keep the read path minimal and avoid opening extra files when existing cursor state already holds the authoritative Format-4 data (`cursors.acceptedResponses` retains effective decision responses through completion and round-3 drops, `src/ownerControls.ts:62-66`).
   - **Concrete failure**: Adding three-way cross-source reads increases filesystem I/O and conflict-handling complexity without addressing a demonstrated baseline failure in Format 4.
   - **Smallest correction**: Resolve Format-4 choices strictly from `cursors.acceptedResponses` joined by `(stepId, round: null, agent, actionId, responseSha256, path)` after batch verification.

- **Scope, reuse, new files, and architecture**: Clean file map (7 exact paths, no `package.json`), preserves all existing mechanisms, justifies `src/selectionAnalytics.ts`, covers `abandoned` runs, per-pair endorsement matrix opportunities, and runtime-root existence checks, but should tighten binding checks, fix superseded detection on crash-interrupted journals, drop unnecessary Format-4 archive fallbacks, and add `test/runLoop.decisions.test.ts`.

## Conclusion

All three plans preserve existing workflow mechanisms, stay read-only, preserve historical winners and decision rules, and sensibly isolate pure election logic into one new module. None is completely defect-free as written:

- **Codex (`fb9651c52c2863b925294852274db45f7595ead1`)** has the strongest publication-binding, privacy, superseded-decision, and run-loop test design, with two concrete issues to fix before implementation: (1) resolve workspace/`--coord-runtime` roots once outside per-issue error recovery instead of calling `existingContext` per issue, and (2) include per-pair `(voter, candidate)` opportunities in the endorsement matrix (plus cleanly separating uncompleted legacy runs from unreadable-run errors).
- **Claude (`e2d298f04f5df291897d2ab0e68663dad5d0147b`)** has clear tables and multi-root support, but requires fixing `abandoned` exclusion, removing backticks around `package.json`, tightening batch/path/`round`/`implementationPin` binding checks, fixing legacy solo/incomplete exclusion ordering, validating multi-root `--coord-runtime` paths safely, and covering restart-invalidated batches in the run-loop test.
- **Antigravity (`1dbb1266d0c6bf61b4b3270ba335f74dd01ada1e`)** has clean scope, per-pair matrix denominators, and safe workspace/runtime validation, but requires tightening `round`/`path`/`implementationPin` checks, fixing crash-interrupted `decision-derived` superseded detection, dropping redundant Format-4 archive fallbacks, and adding `test/runLoop.decisions.test.ts` coverage.
