# Plan review — issue 279 (`postComplete` hooks)

Reviewed pins:
- codex `02a6e7682fc5e4a4706ae3ffef90d527d89f3f5a`
- claude `88647832b5750a268578850020ac8875f620de13`
- antigravity `ddebeddd872d1cf6c7dfce2214504422541c3011`

All three plans live at `.plans/issue-279/plan.md`.

Code facts I checked at baseline `fdfc20e`:
- `runArgv` (`src/runLoop.ts:131-197`) keeps a bounded 32 KiB tail and kills the process group only when `timeoutMs` is set. Without it, both streams build into one unbounded string and the child is never killed.
- Owner commands `drop`, `answer` and `restart` drive the workflow through `makeRunLoop(paths).runTick()` only (`src/cli.ts:1925`, `:1936`, `:1995`). Only the foreground loop calls `run()` (`src/cli.ts:1144`). `runTick` can publish and complete an issue (`src/runLoop.ts:3571-3586`).
- `requireStateMutation` (behind `CoordinatorRunLoop.mutate`) is revision-checked; `mutateCursorsState` (`src/state.ts:1425`) is not. `tryAcquireLock`/`releaseLock` exist in `src/verificationReceipts.ts:227/252`.
- Issue policy is frozen in `start.json` by convention (`src/state.ts`: "Frozen at start so a mid-issue `coord install` cannot switch hooks or gates under a running issue").
- `test/cli.test.ts` and `test/install.test.ts` run only under `vitest.system.config.ts`.

## Findings

### claude plan (`88647832`)

**C1. Interrupted or live `running` hooks are launched again.**
- Plan claim: Risks, "A crash during a hook". A `running` record is treated as interrupted and retried; only `succeeded` is skipped.
- Rule: a hook whose outcome is unknown must not be launched again automatically. The issue requires restart safety so already-run effects are not re-executed by accident.
- Failure, crash case: hook 1 posts a grade or sends a notification, and the coordinator dies before the `succeeded` write. The next `coord run` posts it again.
- Failure, live-runner case: a second `run()` on the completed issue cannot tell a crashed claim from one still in progress. It launches the same hook concurrently with the first process.
- Correction: take an issue-local live-owner lock (`tryAcquireLock`) for the hook pass. If a `running` record has no live owner, record it as `failed` (unknown exit) and point the owner at its log instead of replaying it.

**C2. A hook's result can be lost after it finishes.**
- Plan claim: File list, `src/runLoop.ts` step 4. The result is recorded with `this.mutate`, and a `StateConflictError` stops the pass quietly.
- Rule: once an external command has finished, its outcome must be persisted even if an unrelated cursor write happened during the run.
- Failure: any revision bump during a 10-minute hook (an owner command, or a second process's bookkeeping) makes the revision-checked result write throw. The pass exits silently and the record stays `running`. Combined with C1, the next run executes the hook again.
- Correction: keep the revision-checked write for the `pending → running` claim. Write the terminal result with `mutateCursorsState`, matching the record's name, attempt and `running` status.

**C3. Hooks run only from `run()`.**
- Plan claim: File list, `src/runLoop.ts`. The pass is called only at `run()`'s two finished exits.
- Rule: hooks must run on every path where `CoordinatorRunLoop` completes publication and the issue, including completions driven by `runTick()`.
- Failure: with no foreground loop running, an owner runs `coord drop <agent>` or `coord answer <id> retry` at R7. `runTick()` publishes the PR and sets `completed: true`, then the command exits. No hook runs until the owner happens to run `coord run` again, which they have no reason to do for a completed issue. The acceptance criterion is not met.
- Correction: also call the pass at the end of `runTick()` once `completed` is true (not in observe-only mode), sharing the lock from C1.

**C4. Reading live config at completion breaks the policy-freeze convention.**
- Plan claim: Reuse and Scope. `postComplete` is read from the live `config.json` when the issue completes.
- Rule: policy that governs an issue's execution is frozen at `coord start`, so a mid-issue `coord install` cannot change it. Restart recovery must see the same ordered list it started with.
- Failure: hook `grade` succeeds, the coordinator restarts, and in between the owner re-installs with `grade` renamed to `grade-v2`. Records are keyed by name, so the already-run grader runs again under its new name.
- Correction: freeze `postComplete` (plus project and product root) into `start.json` as optional fields, as both peer plans do. That adds `src/cli.ts` and a `test/cli.test.ts` case to the file map.

### antigravity plan (`ddebeddd`)

**A1. No default timeout.**
- Plan claim: File list item 7. Execution passes `timeoutMs` only when the hook declares it.
- Rule: every post-completion hook must be bounded so the coordinator can always finish its pass and exit.
- Failure: a hook declared without `timeoutMs` waits on a network service that never answers. `runArgv` has no deadline, so `coord run` never exits, and stdout/stderr build up without bound (the 32 KiB cap applies only when a timeout is set). If the owner presses Ctrl-C, the record stays `running`, which feeds into A2.
- Correction: default to a documented finite timeout (codex and claude both use 600 000 ms).

**A2. A `running` record permanently blocks every later hook.**
- Plan claim: File list item 7 ("If an entry is already recorded as `running` … return immediately without re-executing it or running subsequent hooks"), together with Scope ("No new CLI subcommands or flags").
- Rule: an interrupted hook must not block independent later hooks forever, and the owner needs a supported way out that doesn't mean editing `cursors.json` by hand.
- Failure: the coordinator is killed during hook 1 of 3. On every later run, hook 1 is `running`, the pass returns at once, and hooks 2–3 never run. No command clears the state.
- Correction: run the pass under a live-owner lock (`tryAcquireLock`). When the lock is free, a `running` record is stale: record it as `failed` (unknown exit) and continue with the remaining pending hooks.

**A3. Unneeded change to the agent-hook policy.**
- Plan claim: File list item 4. Add `postComplete` to `HookBinding["policy"]` and return `start.postComplete` from `resolveHookBinding`.
- Rule: keep changes within the issue. `postComplete` must stay out of agent-facing surfaces, and `resolveHookBinding` is the policy the agent clones' Git hooks evaluate.
- Failure: no Git hook uses the field. The change widens the surface that clone-side hook code loads, and pulls `test/doctor.test.ts` cases about frozen-versus-saved doctor behavior into scope. None of the acceptance criteria need that.
- Correction: drop the `HookBinding` / `resolveHookBinding` change. Doctor can read the owner config plus the frozen start state directly.

**A4. Test and report footprint beyond the issue.**
- Plan claim: Tests 6–7, plus file list item 8 (`src/issueReport.ts`).
- Rule: add the fewest focused tests and avoid features nobody asked for.
- Failure: the issue asks only that failures "surface clearly to the owner". The `[WARN]` log line already does that. The `renderIssueReport` change and its byte-identity test add a seventh test file and a new report contract.
- Correction: leave `issueReport.ts` alone, or justify it as the only owner-visible surface.

### codex plan (`02a6e768`)

**X1. `coord start` can be refused because of a post-issue hook.**
- Plan claim: File list, `src/cli.ts`. If there is no identifiable product checkout, `coord start` gives the owner a diagnostic before creating the issue.
- Rule: a post-completion notification or grading hook must not change whether an issue can start. The issue defines `COORD_PRODUCT_ROOT` only as an environment value.
- Failure: an owner with an unstamped explicit config runs `coord start` from the runtime directory rather than a product worktree. With one `postComplete` entry declared, the whole issue refuses to start, although every gate it needs is valid.
- Correction: freeze `config.coordination?.productRoot` when it is present. Otherwise pass `""`, and run the hook from `paths.issueRoot`. Drop the new worktree-and-origin discovery.

**X2. The shared `runArgv` is changed.**
- Plan claim: File list, `src/runLoop.ts`. Extend `runArgv` output handling to stream both streams to an open log descriptor.
- Rule: verification commands, Git and `gh` all share `runArgv`; their capture, timeout and exit-124 behavior must stay as they are.
- Failure: if the new descriptor path leaks into the default branch, for example by changing when capture becomes bounded or how `finish` waits for pipe close, existing check failure excerpts and `gh` outputs change. The plan lists no regression case for the path without a descriptor.
- Correction: make the descriptor an optional `ProcessOptions` field that leaves the current code path untouched, and add one `test/runLoop.test.ts` assertion that the default capture is unchanged.

**X3. Is the new file justified?**
- Plan claim: Exact file list to be created, `src/postComplete.ts`.
- Assessment: it is acceptable, because the plan calls the runner from both `run()` and `runTick()` and keeps the lock and recovery rules in one place. No correction needed. Recorded here only because the action asks reviewers to evaluate new files.

### Overall assessment

- **Scope and reuse:** all three plans reuse `runArgv`/`ProcessRunner`, `appendJournal`, the cursor mutation helpers, `containedPath`, `unresolvableCommands`/doctor and `buildWorkspaceConfig`. None touches `checkProposalSchema` or the action renderers.
- **Codex** handles the hard parts correctly: the policy is frozen at start, a live-owner lock prevents duplicate launches, an interrupted claim is never replayed and doesn't block later hooks, and both `run()` and `runTick()` completion paths are covered.
- **Claude** (my own plan) is the smallest but has C1–C3 correctness gaps around restart and completion paths.
- **Antigravity** has A1–A2, which can hang the coordinator or permanently block hooks, plus scope growth.

## Conclusion

Select codex's plan (`02a6e7682fc5e4a4706ae3ffef90d527d89f3f5a`) as the base. Before implementation, apply X1 (do not gate `coord start` on product-root discovery; fall back to `""` and `paths.issueRoot`) and X2 (keep `runArgv`'s default path unchanged and add a regression assertion).

The claude plan should not be selected as written: C1–C3 can re-execute a hook after a crash or concurrent run, lose a finished hook's result, or never run hooks when the issue completes through `runTick()`. The antigravity plan should not be selected as written: with no default timeout (A1) the coordinator can hang, and a stale `running` record (A2) blocks later hooks forever with no recovery path.

I checked the code facts above by reading baseline sources. I ran no product tests; this review publishes coordination evidence only.
