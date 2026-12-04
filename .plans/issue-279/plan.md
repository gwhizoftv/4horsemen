# Implementation Plan — Issue #279: Add post-issue (`postComplete`) hook scripts to `config.json`

## Exact File List to be changed or deleted

### Source files
1. `src/state.ts`
   - Add `POST_COMPLETE_MAX_TIMEOUT_MS` (`2_147_483_647`, preventing Node.js 32-bit signed `setTimeout` overflow), `postCompleteCommandSchema` (strict `{ name, argv, timeoutMs? }` — argv-only, non-blank name and `argv[0]`, optional positive integer `timeoutMs`, no shell string or verification-cache keys), `postCompleteHooksSchema` (array enforcing unique hook `name`s), `postCompleteStatusSchema` (`z.enum(["pending", "running", "succeeded", "failed"])`), and `postCompleteHookStateSchema` (strict `{ name, argv, timeoutMs?, status, attempts, exitCode, logPath, error, startedAt, completedAt }`), plus exported TypeScript types `PostCompleteCommand`, `PostCompleteStatus`, and `PostCompleteHookState`.
   - Add `postComplete: postCompleteHooksSchema.optional()` to `coordinatorConfigSchema` and `workspaceDeclarationSchema`.
   - Add optional `project: z.string().min(1).optional()`, `productRoot: z.string().min(1).optional()`, and `postComplete: postCompleteHooksSchema.optional()` to `startStateSchema` so new issues freeze hook configuration and environment metadata at start while older `start.json` files and existing test fixtures continue parsing unchanged.
   - Add `postComplete: z.array(postCompleteHookStateSchema).optional()` to `cursorsStateSchema` so completed runs persist hook execution records while older `cursors.json` files and non-hook runs stay backwards-compatible.
   - Add `"post-complete-started"`, `"post-complete-succeeded"`, and `"post-complete-failed"` to `journalEventTypeSchema`.

2. `src/setupWorkspace.ts`
   - In `buildWorkspaceConfig`, propagate `const postComplete = input.declared?.postComplete ?? input.saved?.postComplete;` into the parsed config when defined, so `--declare` configures or overrides `postComplete` (including explicit `[]` to clear) and reinstalls without `--declare` preserve saved owner hooks.

3. `src/install.ts`
   - In `logProjectPolicy`, widen the local `commands` formatting helper to accept `readonly { name: string; argv: readonly string[] }[] | undefined` and log `postComplete (declared|saved): ...` when `config.postComplete !== undefined`. (`readDeclaration` already validates against `workspaceDeclarationSchema`, and `replaceCheckSettings` leaves `postComplete` intact.)

4. `src/hookPolicy.ts`
   - Update `unresolvableCommands(config, cwd, postCompleteCwd = cwd)` to validate `config.postComplete` `argv[0]` executables against `postCompleteCwd` using `process.env` via the existing `resolves()` / `isExecutableFile()` helpers, and skip `verificationEnvironment(cwd)` when only `postComplete` commands are declared so product `.nvmrc` requirements do not produce false errors for owner post-completion hooks.
   - Add `"postComplete"` to `HookBinding["policy"]` and return `postComplete: start.postComplete` from `resolveHookBinding` so active-issue policy checks inspect the frozen start state rather than later edits to `config.json`.

5. `src/doctor.ts`
   - Update `checkDeclarations(config, configPath, cwd, postCompleteCwd = dirname(configPath))` to pass `postCompleteCwd` to `unresolvableCommands` and report `DOCTOR_CODES.toolchain` (exit code `16`) findings for unresolvable or non-executable `postComplete` `argv[0]` values (with accurate remediation pointing at `configPath`).
   - Update `inspectStartupAgent` to attach `postComplete: start.postComplete` to the frozen active-issue config copy and pass `dirname(start.configPath)` as `postCompleteCwd`.

6. `src/cli.ts`
   - In `startIssue`, freeze `project: config.project`, `...(config.coordination?.productRoot === undefined ? {} : { productRoot: config.coordination.productRoot })`, and `...(config.postComplete === undefined ? {} : { postComplete: config.postComplete })` into `initializeOperationalState(paths, ...)`.

7. `src/runLoop.ts`
   - Import `mkdirSync` and `writeFileSync` from `"node:fs"`, `mutateCursorsState` from `"./state.js"`, and `type PostCompleteHookState` from `"./state.js"`.
   - Add pure helper `buildPostCompleteEnv(start, cursors, paths, baseEnv = process.env)`:
     - Starts from `{ ...baseEnv }`, resolves `project` from `start.project` (falling back safely to `readConfig(start.configPath).project` if `start.configPath` exists on older runs, else `""`) and `productRoot` from `start.productRoot` (falling back safely to `readConfig(start.configPath).coordination?.productRoot`, else `""`), resolves `finalSha` from `cursors.publication.finalSha ?? latestR7?.productPin ?? ""`, and explicitly sets all 11 documented environment variables (preventing stale ambient `COORD_*` leakage and `set -u` failures):
       - `COORD_ISSUE`: `String(start.issue)`
       - `COORD_PROJECT`: resolved project name
       - `COORD_RUNTIME_ROOT`: `paths.coordRoot`
       - `COORD_ISSUE_DIR`: `paths.issueRoot`
       - `COORD_PRODUCT_ROOT`: resolved product checkout root (or `""`)
       - `COORD_MIRROR_PATH`: `paths.mirror`
       - `COORD_FINAL_SHA`: finalized product commit SHA (or `""`)
       - `COORD_CONSENSUS_SHA`: `cursors.derived.consensus?.consensusPin ?? ""`
       - `COORD_PR_URL`: `cursors.publication.url ?? ""`
       - `COORD_FINAL_BRANCH`: `cursors.publication.branch ?? ""`
       - `COORD_OUTCOME`: `"completed"`
   - Add `private async runPostCompleteHooks(start: StartState, cursors: CursorsState, signal?: AbortSignal): Promise<CursorsState>` on `CoordinatorRunLoop`:
     - Guard strictly on `cursors.completed && !cursors.abandoned && (cursors.publication.status === "completed" || cursors.publication.status === "not-required")` and `(start.postComplete?.length ?? 0) > 0`.
     - Initialize any declared hooks missing from `cursors.postComplete` as `status: "pending"` via `this.mutate` (CAS on `stateRevision`, never mutating `publication`, `completed`, `agents`, `derived`, or `accepted`).
     - Iterate over `start.postComplete` in declared order:
       - Stop before starting another hook if `signal?.aborted`.
       - Skip hooks already recorded as `"succeeded"` or `"failed"` (restart idempotency).
       - If an entry is already recorded as `"running"` (crash mid-hook or concurrent runner), log a `[WARN]` naming the hook, start time, and log path, and return immediately without re-executing it or running subsequent hooks out of order.
       - For a `"pending"` hook:
         - Ensure `logsDir = containedPath(this.paths.issueRoot, "post-complete-logs")` exists (`mode: 0o700`, verified with `assertNoSymlink(this.paths.issueRoot, logsDir)`) and allocate a safe confined log path `${slug}-${randomUUID()}.log` (where `slug` strips everything outside `[a-zA-Z0-9_-]`, bounded to 48 chars, fallback `"hook"`). If log-directory preparation fails, record the hook `"failed"` with `logPath: null` and continue cleanly without throwing.
         - Claim `"pending" -> "running"` atomically via `this.mutate` (re-checking `current.completed && !current.abandoned` and `entry.status === "pending"` inside the lock) and append journal event `post-complete-started` (`name`, `argv`, `attempt`, `logPath`, optional `timeoutMs`).
         - Execute via `this.processRunner(hook.argv, cwd, { env, ...(hook.timeoutMs === undefined ? {} : { timeoutMs: hook.timeoutMs }) })` (argv-only, no shell expansion), with `cwd = existsSync(dirname(start.configPath)) ? dirname(start.configPath) : this.paths.coordRoot`.
         - Catch both non-zero exits/timeouts (distinguishing `runArgv` timeout `exitCode === 124` + `Timed out after <ms> ms.` prefix) and thrown spawn errors (`exitCode: null`).
         - Write captured command, stdout, stderr, and exit code/error to `logPath` (`mode: 0o600`, after `assertNoSymlink(this.paths.issueRoot, logPath)`).
         - Persist `"running" -> "succeeded" | "failed"` via `mutateCursorsState` (matching `hook.name`, `status === "running"`, `attempts === attempt`, and `logPath`, so an unrelated `stateRevision` change during a long hook cannot drop the result or leave it stuck `"running"`, while never touching `publication`, `completed`, or workflow cursors), append `post-complete-succeeded` or `post-complete-failed` to `journal.jsonl` (including `durationMs`, `exitCode`, `logPath`, and `error` on failure), and log `[OK]` or `[WARN]` clearly to the owner terminal.
         - Continue to subsequent hooks even if one hook fails.
     - Catch `StateConflictError` during initialization/claim and return `readCursorsState(this.paths)` so concurrent readers do not crash.
   - Invoke `runPostCompleteHooks`:
     - In `runTick(options: { observeOnly?: boolean; signal?: AbortSignal } = {})`: when `cursors.completed` at entry (unless `options.observeOnly === true`), and at the end of `runTick()` after `cursors.completed` becomes `true`.
     - In `run(signal)`: pass `signal` into `runTick`, and before logging `renderIssueReport` and returning on `finished(cursors)` (both on initial entry for an already-completed issue and after the loop completes), call `runPostCompleteHooks(start, cursors, signal)` when `cursors.completed && !cursors.abandoned`.

8. `src/issueReport.ts`
   - In `renderIssueReport`, when `(cursors.postComplete?.length ?? 0) > 0`, append one summary line per hook showing `name`, `status`, `exitCode` (when non-null), `error` (when present), and `logPath` (when present), prefixed with `[WARN]` for `failed` or interrupted `running` hooks, without changing `Issue <N>: complete`, `publication`, or output when `postComplete` is absent/empty.

### Documentation files
9. `docs/setup-workspace.md`
   - Document `postComplete` in `--declare` / `config.json` (JSON example, argv-only rule, optional `timeoutMs`, `coord doctor` executable checks, strict separation from `verify` / `checks` and agent `checkProposal`).
10. `docs/coord-driver.md`
    - Document `postComplete` under Configuration and Runtime topology (`post-complete-logs/`), including post-publication/post-completion timing, failure isolation, all 11 `COORD_*` environment variables, `cursors.json` / `journal.jsonl` state and restart idempotency, and exclusion from agent-facing `action.md`.

### Test files
11. `test/state.test.ts`
12. `test/verify-config.test.ts`
13. `test/doctor.test.ts`
14. `test/install.test.ts`
15. `test/cli.test.ts`
16. `test/runLoop.test.ts`
17. `test/issueReport.test.ts`

### Files to be deleted
None.

## Exact file list to be created

None. Every schema, runtime, validation, reporting, documentation, and test addition fits cleanly into existing modules and test suites without introducing new files.

## Reuse and Scope

### Existing functions, types, helpers, tests, and fixtures reused
- **Schemas & durable state (`src/state.ts`, `src/protocol.ts`)**: Reuse `checkCommandSchema`'s non-blank `argv` validation pattern, `timestampSchema`, `coordinatorConfigSchema`, `workspaceDeclarationSchema`, `startStateSchema`, `StartStateInput`, `cursorsStateSchema`, `journalEventTypeSchema`, `appendJournal`, `mutateCursorsState`, `requireStateMutation`, `readConfig`, `readCursorsState`, `readStartState`, and `StateConflictError`. Keep `postCompleteCommandSchema` in `src/state.ts` (outside `src/protocol.ts`) so agent-submitted `checkProposalSchema` and `src/checkAmendments.ts` (`persistCheckAdditions`) can never declare or modify `postComplete`.
- **Workspace installation & config assembly (`src/setupWorkspace.ts`, `src/install.ts`)**: Reuse `buildWorkspaceConfig`, `readDeclaration`, and `logProjectPolicy` without changing `resolveProjectChecks` (`src/projectChecks.ts`) or `writeWorkspaceConfig`.
- **Executable validation & doctor (`src/hookPolicy.ts`, `src/doctor.ts`)**: Reuse `unresolvableCommands`, `resolves`, `isExecutableFile`, `resolveHookBinding`, `DOCTOR_CODES.toolchain`, `checkDeclarations`, and `inspectStartupAgent` (no new doctor exit code needed).
- **Process execution, timeout & path containment (`src/runLoop.ts`, `src/paths.ts`)**: Reuse `CoordinatorRunLoop`, `runArgv` (which already spawns argv directly without shell expansion and handles `timeoutMs` with process-group `SIGTERM` -> 1s -> `SIGKILL` and exit code `124`), `ProcessRunner` / `ProcessOptions` / `RunLoopDependencies` (for clean test injection and real script execution), `containedPath`, and `assertNoSymlink`. Reuse `CoordinatorRunLoop.buildOrder` and `src/action.ts` (`renderAction`) unchanged, preserving strict exclusion of `postComplete` from `action.md`.
- **Status reporting & cleanup (`src/issueReport.ts`, `src/wipeIssue.ts`)**: Reuse `renderIssueReport` to surface hook results to the owner. Placing logs under `issue-<N>/post-complete-logs/` (matching `verification-logs/` in `src/verificationRunner.ts`) means `src/wipeIssue.ts` automatically removes them with `issueRoot` without changes.
- **Test fixtures**: Reuse `initialize` (`test/state.test.ts`), `config` / `unresolvableCommands` (`test/verify-config.test.ts`), `installed` / `report` / `editConfig` (`test/doctor.test.ts`), `makeProduct` / `writeDeclaration` / `declaredChecks` / `passingVerify` (`test/support/workspaceFixture.ts` in `test/install.test.ts`), `setup` / `fakeLoop` / `successfulStartGit` (`test/cli.test.ts`), `fixture` / `seedPendingPublication` / `BareMirror` / `runArgv` (`test/runLoop.test.ts`), and `start` / `complete` (`test/issueReport.test.ts`).

### Scope boundaries
- No new CLI subcommands or flags (none are requested by the acceptance criteria; restart idempotency guarantees no unintended re-runs).
- No changes to `config.example.json` or `config.product.example.json` (adding placeholder paths there would fail `doctor` executable checks on the example config).
- No changes to `githooks/`, `src/protocol.ts`, `src/action.ts`, `src/checkAmendments.ts`, `src/machine.ts`, `src/paths.ts`, or `package.json`.
- No new files created.

## Tests

Focused tests that fail before this change and pass after it, added to existing test files:

1. `test/state.test.ts`
   - Parse valid `postComplete` entries (with and without `timeoutMs`, and explicit `[]`) in `coordinatorConfigSchema`, `startStateSchema`, and `cursorsStateSchema`, plus `post-complete-started` / `post-complete-succeeded` / `post-complete-failed` in `journalEventSchema`.
   - Reject invalid entries: empty `argv`, blank `argv[0]`, blank `name`, duplicate hook names, non-positive / non-integer / overflow `timeoutMs`, and unknown fields (e.g. `command`, `cache`).
   - Confirm older `start.json` and `cursors.json` documents lacking `project`, `productRoot`, and `postComplete` still parse cleanly.

2. `test/verify-config.test.ts`
   - `workspaceDeclarationSchema` accepts valid `postComplete` and rejects invalid entries.
   - `buildWorkspaceConfig` propagates declared `postComplete`, preserves saved `postComplete` when omitted, and clears with explicit `postComplete: []`.
   - `unresolvableCommands` flags missing PATH binaries and non-executable relative/absolute `postComplete` scripts, and accepts executable ones (including when `checks` and `verify` are both empty).

3. `test/doctor.test.ts`
   - `coord doctor` reports `DOCTOR_CODES.toolchain` (exit `16`) when a declared `postComplete` `argv[0]` is missing or non-executable, passes when executable, and honors frozen `start.postComplete` during an active issue vs saved `config.postComplete` once completed.

4. `test/install.test.ts`
   - `coord install --declare` writes `postComplete` into `config.json`, preserves it on reinstall without `--declare`, and overrides/clears it when `--declare` supplies a replacement array.

5. `test/cli.test.ts`
   - `coord start` freezes `project`, `productRoot`, and `postComplete` from `config.json` into `start.json`, and later `config.json` edits do not mutate the active issue's frozen `postComplete`.

6. `test/runLoop.test.ts`
   - **Post-publication ordering, env, logs, and argv-only execution**: With a real executable script via `runArgv`, verify `postComplete` hooks do NOT run when `publishAcceptedFinalization()` fails (`publication.status === "failed"`) or when `abandoned === true`, then run in declared order strictly after publication succeeds and `completed === true`; verify all 11 `COORD_*` environment variables match exact expected values (and overwrite stale ambient `COORD_*`), arguments containing shell metacharacters are passed verbatim without shell expansion, and log files are written under `issue-<N>/post-complete-logs/` with mode `0o600`.
   - **Legacy `not-required` publication**: A completed issue with `publication.status === "not-required"` executes hooks with `COORD_FINAL_SHA` populated and `COORD_PR_URL=""`.
   - **Failure isolation**: Non-zero exit, timeout (`timeoutMs` -> exit `124`), and spawn failure (`ENOENT` -> `exitCode: null`) each record `status: "failed"`, `exitCode`, `error`, and `logPath` in `cursors.json`, append `post-complete-failed` in `journal.jsonl`, log a `[WARN]` to owner output, still run subsequent hooks, and leave `publication.status`, `completed: true`, agent cursors, and `action.md` (absent) untouched.
   - **Restart idempotency & crash recovery**: Re-running `runTick()` / `run()` on a completed issue does not re-execute `succeeded` or `failed` hooks; a crash leaving hook 1 `succeeded` and hook 2 `pending` runs only hook 2 on restart; an entry stuck in `running` logs a `[WARN]` and returns without re-executing it or running later hooks out of order.
   - **Containment**: Prepared `action.md` files never contain `postComplete`, hook names, or hook script paths.

7. `test/issueReport.test.ts`
   - `renderIssueReport` renders succeeded and `[WARN]` failed/running `postComplete` hook lines (with exit code, error, and log path) while preserving `[OK] Issue <N>: complete` and existing publication lines, and remains byte-identical when `postComplete` is absent.

### Verification commands
- During development (focused):
  - `npx vitest run --config vitest.config.ts test/state.test.ts test/verify-config.test.ts test/doctor.test.ts test/runLoop.test.ts test/issueReport.test.ts`
  - `npx vitest run --config vitest.system.config.ts test/install.test.ts test/cli.test.ts`
  - `pnpm check:docs`
- Full local fast + system gate (owned by pre-commit hook on product commits): `pnpm check:fast` (`pnpm lint && pnpm typecheck && pnpm test:fast && pnpm test:system`).
- Full product suite (owned by coordinator final gate): `pnpm check` (`pnpm build && pnpm check:fast && pnpm test:e2e`).

## Alternatives Rejected

1. **Running `postComplete` via `sh -c` or string command templates**: Rejected because Issue #279 explicitly requires argv-only execution with no implicit shell expansion, consistent with `checkCommandSchema` and `runArgv`.
2. **Reading `postComplete` exclusively from live `config.json` at completion time instead of freezing in `start.json`**: Rejected because `coord` freezes all issue-scoped policy (`checks`, `verify`, `documentation`, `verification`, `contextPaths`, `completesRoot`) in `start.json` at `coord start` so mid-issue reinstalls or edits cannot silently alter a running issue, and `CoordinatorRunLoop` unit tests operate directly on `start.json`. Falling back to `config.json` only for missing `project`/`productRoot` preserves compatibility with older `start.json` files without weakening policy freezing.
3. **Stopping remaining `postComplete` hooks when an earlier hook fails**: Rejected because `postComplete` hooks are independent post-hoc actions (e.g., a benchmark grader that exits non-zero when a score fails followed by an analytics export or notification script), and leaving trailing hooks `"pending"` after a failure would cause them to unexpectedly execute on a later restart.
4. **Automatically re-running hooks found in `"running"` or `"failed"` state on restart**: Rejected because `"running"` across a crash means unknown outcome with potential external side effects (matching `resource.inFlight` semantics in `src/state.ts`), and auto-retrying `"failed"` hooks would repeatedly re-run a failing evaluator every time `coord` inspects or resumes a completed issue.
5. **Reusing `checkCommandSchema` directly for `postComplete` or adding a separate `src/postComplete.ts` module**: Rejected because `checkCommandSchema` carries verification-only fields (`expensive`, `cache`, `retry`) and omits `timeoutMs`, and keeping the ~100-line hook runner beside `publishAcceptedFinalization` in `src/runLoop.ts` avoids unnecessary indirection and new files.
6. **Executing `postComplete` inside `detachCompletedIssue` (`src/cli.ts`) instead of `CoordinatorRunLoop`**: Rejected because the acceptance criteria require `CoordinatorRunLoop` to execute `postComplete` hooks directly, and running them in `CoordinatorRunLoop` ensures direct `runTick()`/`run()` callers and restarts execute hooks and surface results in `renderIssueReport` before exit.

## Risks and Mitigations

1. **Ambient `COORD_*` environment leakage or `set -u` failures in hook scripts**:
   - *Mitigation*: `buildPostCompleteEnv` explicitly assigns all 11 documented `COORD_*` keys (using `""` for optional/absent values like `COORD_PR_URL` in legacy `not-required` runs or `COORD_CONSENSUS_SHA` in `solo`/`reviewed` profiles), overwriting any inherited ambient `COORD_*` variables.
2. **State revision conflict during long-running hooks losing results**:
   - *Mitigation*: Claiming `"pending" -> "running"` uses strict CAS (`this.mutate` on `expectedRevision`) to prevent duplicate launches, while recording `"running" -> "succeeded" | "failed"` uses `mutateCursorsState` matching `(name, status === "running", attempt, logPath)` so an unrelated revision bump while the hook runs cannot lose the outcome or leave the hook stuck `"running"`.
3. **Log path injection or symlink escape via hook names**:
   - *Mitigation*: Sanitize hook names to `[a-zA-Z0-9_-]` with a UUID suffix, resolve through `containedPath(this.paths.issueRoot, "post-complete-logs", ...)`, verify with `assertNoSymlink`, and write with mode `0o600`.
4. **Bounded stdout/stderr retention under `runArgv` with `timeoutMs`**:
   - *Mitigation*: Reusing `runArgv` keeps coordinator memory bounded (32 KiB tail per stream when `timeoutMs` is set) and guarantees process-group `SIGTERM`/`SIGKILL` cleanup on timeout. Document this behavior in `docs/coord-driver.md` so verbose evaluators write full reports directly under `$COORD_ISSUE_DIR`.
5. **32-bit `setTimeout` overflow on oversized `timeoutMs`**:
   - *Mitigation*: Enforce `POST_COMPLETE_MAX_TIMEOUT_MS = 2_147_483_647` in `postCompleteCommandSchema`.
6. **Accidental docs check regression (`pnpm check:docs`)**:
   - *Mitigation*: Use only placeholder paths (`/path/to/...`) in `docs/setup-workspace.md` and `docs/coord-driver.md` (no `/Volumes/` or `/Users/` paths, verified by `test/verify-config.test.ts` shipped-examples test).

## Conclusion

This plan adds owner-configured, argv-only `postComplete` hooks end-to-end across config/declaration validation (`src/state.ts`, `src/setupWorkspace.ts`, `src/install.ts`), executable validation (`src/hookPolicy.ts`, `src/doctor.ts`), start-time policy freezing (`src/cli.ts`), strictly post-publication/post-completion execution with failure isolation, structured `COORD_*` environment variables, confined logs, journal/cursor persistence, and restart idempotency (`src/runLoop.ts`, `src/issueReport.ts`), plus focused unit/integration tests and operator documentation (`docs/setup-workspace.md`, `docs/coord-driver.md`) with zero new files and full backwards compatibility.
