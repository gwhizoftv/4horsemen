# Issue 279 — owner hooks after issue completion

Run the owner's ordered `postComplete` commands after the final branch and PR have been published and the issue's completed cursor is on disk. A hook failure belongs to the owner's execution history. The accepted final SHA, PR, ballots and agent cursors retain their completed values.

## Exact File List to be changed or deleted

- `src/state.ts` — define one strict hook declaration schema shared by config, workspace declaration and frozen start state. Use the existing name and argv validators, require a nonblank name, and accept an optional positive integer timeout within Node's timer range. Add optional execution records to the cursor schema and a journal event type for hook transitions. Missing fields in existing files mean no hooks.
- `src/setupWorkspace.ts` — carry the ordered list through `buildWorkspaceConfig`. An explicit declaration replaces the saved list, an omitted field preserves it on reinstall, and an empty list clears it. Share product-root resolution for startup and doctor.
- `src/install.ts` — show the effective post-completion commands in the owner’s policy summary when configured.
- `src/cli.ts` — freeze the declarations, project name and absolute product checkout in the issue start snapshot. Use the installed product root. For an unstamped explicit config with hooks, resolve the owner's invocation worktree against the configured origin and exclude registered agent clones. If there is no identifiable product checkout, give the owner a diagnostic before creating the issue. Resolve this only when hooks are configured.
- `src/hookPolicy.ts` — expose the existing executable resolver for doctor's owner-command check.
- `src/doctor.ts` — validate each declared executable once per workspace against the hook's actual working directory and owner PATH. Identify an unavailable post-completion executable as an owner finding. Keep agent precommit and startup diagnostics scoped to their own commands.
- `src/runLoop.ts` — call the post-completion runner on the tick that durably completes the issue and on completed-state recovery through both `run()` and `runTick()`. Do this outside the publication exception handler and before returning to CLI teardown. Extend the optional `runArgv` output handling to send both streams directly to an open log descriptor, retaining its argv spawning, timeout and process-group cleanup.
- `test/install.test.ts` — cover declaration validation, installation and reinstall.
- `test/doctor.test.ts` — cover executable resolution from the owner checkout.
- `test/cli.test.ts` — extend start-state freeze coverage to the hook policy and checkout identity.
- `test/runLoop.test.ts` — exercise publication, durable hook execution, failure isolation and recovery.
- `docs/setup-workspace.md` — give a working JSON declaration, executable lookup rules, working directory and timeout behavior.
- `docs/coord-driver.md` — document timing for each PR policy, environment variables, log location, outcomes and interrupted-run recovery.

## Exact file list to be created

- `src/postComplete.ts` — implement ordered hook execution and recovery in one module. It needs the issue paths, frozen state, runner, clock and owner logger. Keeping the execution records and recovery rules together makes it possible to use the same behavior from both completed-state entry points.

## Reuse and Scope

Use `checkCommandSchema.pick({ name: true, argv: true })` for the declaration. Keep hooks outside `checkProposalSchema`, verification receipts, check selection and order rendering. Reuse `readDeclaration`, the existing saved/declaration merge, `worktreeRoot`, `sameRemote`, and the executable resolver in `src/hookPolicy.ts`. The owner environment goes to the ordinary `ProcessRunner`. Pass arguments literally and leave GitHub credential binding to the existing publication code.

Require a completed cursor, successful publication and its frozen final SHA. In this driver `owner-only` opens a draft PR, so it follows the same publication barrier as `coord-open-unmerged`. Under `coord-merged`, wait for the merge too. Abandonment and failed publication execute zero hooks. A completed-state restart can service pending hooks before terminal initialization or any agent activity.

Run from the frozen product root. Overlay the following values on the inherited environment, overwriting stale inherited values even when a field is empty.

| Variables | Source |
| --- | --- |
| `COORD_ISSUE`, `COORD_PROJECT`, `COORD_PRODUCT_ROOT` | Frozen issue number, project name and owner checkout |
| `COORD_RUNTIME_ROOT`, `COORD_ISSUE_DIR`, `COORD_MIRROR_PATH` | `IssueRuntimePaths.coordRoot`, `issueRoot`, and `mirror` for this workspace |
| `COORD_FINAL_SHA`, `COORD_FINAL_BRANCH`, `COORD_PR_URL` | Persisted publication pin, branch and URL, using an empty string for an absent URL |
| `COORD_CONSENSUS_SHA` | Derived consensus pin when present. For solo or reviewed runs, use the accepted implementation pin bound as consensus for R7 by `deriveBoundInputs`. Leave empty if no consensus input exists. |
| `COORD_OUTCOME` | `completed` |

Keep a cursor row per frozen declaration index so repeated names remain unambiguous. Store the name, status, exit code or null, log path, and any failure reason. Under an issue-local execution lock, initialize pending rows and persist a running claim before spawning each child. Use `tryAcquireLock` and `releaseLock` from `src/verificationReceipts.ts` for live-owner exclusion. Use short revision-checked cursor mutations and `appendJournal` with deterministic event IDs for transitions. Keep external commands outside the cursor lock. Persist each result before starting the next command. If the journal already contains the terminal outcome after an interrupted cursor write, reconcile the cursor from that event.

Create owner logs in an issue-local post-completion directory using `containedPath`, `assertNoSymlink`, private directory/file modes and index-based filenames. Capture stdout and stderr, including output larger than the process runner's 32 KiB diagnostic tail. Record nonzero exits, timeouts, launch errors and log setup failures as failed hooks. Print the name, outcome and diagnostic or log path in the owner terminal. Continue with the next pending hook after a known failure.

## Tests

1. Extend the install declaration/reinstall cases with ordered argv and timeout round-tripping, omission and explicit clearing. Table-test empty argv, blank executable, invalid timeout and unsupported check-only fields. Use the existing doctor installation fixture to resolve an executable relative to the owner checkout and report a missing executable without invoking either.
2. Extend the CLI test that changes saved policy after start. Verify the original issue retains its declaration order, project and product root, and a later start sees the edit. Legacy snapshots without these fields remain readable and inert.
3. Extend the publication retry case using `fixture`, `seedPendingPublication`, the fake PR opener/merger and the real argv runner for a tiny child. Verify no hook on publication failure. Have the child read the on-disk completion flags, echo the environment and a literal shell-looking argument, and emit stdout and stderr. Check the exact values against the fixture, declared order, private log contents and journal/cursor results. Cover draft publication and the merged path.
4. Exercise a failing hook followed by a successful one. Include nonzero exit and timeout as parameterized outcomes. Check the owner diagnostic, full captured output, later hook execution and preserved PR state. Check that agent action files, outstanding corrections and agent-facing results receive no hook data.
5. Restart a fresh loop with completed, partially processed cursors. Verify succeeded and failed hooks are skipped, pending work runs once, an interrupted running claim is reported without replay, and a second live loop cannot launch the same command or tear down while the first holds the lock. Include completed and abandoned issues without pending hooks as no-ops.

Run the focused suites with `pnpm exec vitest run --config vitest.config.ts test/doctor.test.ts test/runLoop.test.ts` and `pnpm exec vitest run --config vitest.system.config.ts test/install.test.ts test/cli.test.ts`. The frozen issue policy assigns `pnpm run check:fast` to the product commit hook, `pnpm run test:e2e` to the product push hook and `pnpm run check` to final verification.

## Alternatives Rejected

Adding post-completion scripts to final checks would let a hidden grader reject R7 and return diagnostics to the agent. Running them inside the PR publication transaction would let a notification failure trigger publication recovery. Reading live config at completion would let a reinstall reorder commands midway through restart recovery.

## Risks and Mitigations

A coordinator can die after an external effect succeeds but before its result is durable. Resume pending entries, skip terminal entries, and never launch a running claim again automatically. A second live runner waits for the existing owner to finish. On recovery after loss of the lock owner, use any durable terminal journal result first. Otherwise record the interrupted attempt as failed with an unknown exit and direct the owner to its log to reconcile external effects before any manual retry. Use a documented finite default timeout of ten minutes when omitted. An absent frozen hook list makes completed issues from before this feature ineligible for retroactive execution.

The owner's working tree may be on a different revision from the published commit. Document how an evaluator can read the exact frozen pin from the mirror and how to keep hidden scripts outside the product checkout. Use the directory and SHA supplied by the coordinator rather than deriving them from the caller's current branch.

## Conclusion

An owner can declare a grader, audit or notification once, inspect its result for the published SHA, and restart the coordinator without replaying a recorded effect or opening another agent turn.
