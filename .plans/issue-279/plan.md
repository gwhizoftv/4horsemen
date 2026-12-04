# Plan — issue 279: owner-declared `postComplete` hooks

Baseline: `fdfc20eff841d7db864bab5d5569141c4eea67ff`.

## Summary

Add an optional, owner-only `postComplete` list to the workspace config and to
`--declare`. After an issue is completed (not abandoned) and its finalization
publication has finished, `CoordinatorRunLoop.run()` executes each declared argv
in order with `COORD_*` environment variables. Each hook's output goes to a log
file under `issue-<N>/post-complete/`. Each outcome is recorded in
`journal.jsonl` and `cursors.json`. A hook can never change `publication`,
`completed`, the issue cursor, agent cursors or `action.md`, and its output is
never sent to an agent. Already-succeeded hooks for the same final pin are never
re-run.

## Exact File List to be changed or deleted

- `src/protocol.ts`: add `postCompleteCommandSchema` next to `checkCommandSchema`.
  - Fields: `name` (`/^[A-Za-z0-9][A-Za-z0-9._-]*$/`, so it is safe in a log filename), `argv` (non-empty array; `argv[0]` not blank; `argv[0]` is either a bare PATH name or an absolute path, and relative paths containing `/` are rejected), and an optional `timeoutMs` (integer, 1 to 86 400 000).
  - The object is `.strict()`. There is no shell form; it is argv only.
- `src/state.ts`:
  - `coordinatorConfigSchema` gets `postComplete: z.array(postCompleteCommandSchema).optional()`. The existing `superRefine` also checks that `postComplete` names are unique.
  - `workspaceDeclarationSchema` gets the same optional `postComplete` field. This is the `--declare` parse path: `readDeclaration` in `src/install.ts` already delegates to this schema, so `src/install.ts` itself needs no edit.
  - `cursorsStateSchema` gets an optional `postComplete` record, `{ finalSha: gitSha | null, hooks: record<name, { status: "running" | "succeeded" | "failed", attempts, exitCode: int | null, logPath, startedAt, finishedAt: timestamp | null, error: string | null }> }`. It is `.optional()`, not `.default()`, so every existing parsed cursors document and fixture stays byte-identical.
  - `journalEventTypeSchema` gets the new member `"post-complete-hook"`.
  - Export the `PostCompleteCommand` type.
- `src/setupWorkspace.ts`: in `buildWorkspaceConfig`, carry `declared.postComplete` (the declaration, or else the saved config through the existing `{ ...input.saved, ...input.declared }` merge) into the parsed config. Without this, `coord install --declare` would drop the field, and a re-install would erase a saved one.
- `src/hookPolicy.ts`: include `config.postComplete ?? []` in the command list that `unresolvableCommands` checks.
  - `coord doctor` then reports a missing `postComplete` executable under the existing `toolchain` finding class. Both doctor call sites already pass the live config (`src/doctor.ts:442`, `:535`/`:538`), so `src/doctor.ts` needs no edit.
  - Because the schema allows only absolute paths or bare PATH names, resolution does not depend on the clone cwd that doctor passes.
- `src/runLoop.ts`: add a private `runPostCompleteHooks(start, cursors)` method, and call it in `run()` on both "finished" exits (the early return at the top, and the return inside the poll loop), just before the issue report is printed. The method:
  1. Returns immediately unless `cursors.completed && !cursors.abandoned` and `cursors.publication.status` is `"completed"` or `"not-required"`. A `failed` or `pending` publication never runs hooks.
  2. Reads `postComplete` from the live owner config at `start.configPath` with `readConfig`. If the field is absent or empty, it does nothing. If the config is unreadable, it logs one `[WARN]` and returns, without throwing.
  3. Computes `finalSha = publication.finalSha ?? <productPin of the accepted R7.finalize submission> ?? null`. If `cursors.postComplete?.finalSha !== finalSha`, earlier records belong to a different final pin and are ignored, so after an owner reset and a new completion the hooks run again.
  4. For each hook in declared order, skips it if its record is `succeeded`; otherwise it runs the hook:
     - It records `running` (with `attempts + 1`) through `this.mutate` and appends a `post-complete-hook` journal event.
     - It calls `this.processRunner(argv, paths.issueRoot, { timeoutMs: hook.timeoutMs ?? 600_000, env: { ...process.env, ...COORD_* } })`.
     - It writes stdout/stderr to `containedPath(paths.issueRoot, "post-complete", `${name}.log`)`.
     - It records `succeeded` or `failed` (exitCode, logPath, error) with `this.mutate` and a second journal event.
     - It logs `[OK] post-complete <name> succeeded` or `[WARN] post-complete <name> failed (exit N); log: <path>`.
     - A thrown runner error (spawn failure) is recorded as `failed` with `exitCode: null` and the message as `error`.
     - Later hooks still run after a failure.
     - A `StateConflictError` from `mutate` stops the hook pass without throwing, because another runner owns the state.
  5. Nothing else is mutated: `publication`, `completed`, `issueCursor`, `agents`, `ownerQuestion` and the action files are never touched.
  - The `COORD_*` values:
    - `COORD_ISSUE` = `start.issue`
    - `COORD_PROJECT` = `config.project`
    - `COORD_RUNTIME_ROOT` = `paths.coordRoot`
    - `COORD_ISSUE_DIR` = `paths.issueRoot`
    - `COORD_PRODUCT_ROOT` = `config.coordination?.productRoot ?? ""`
    - `COORD_MIRROR_PATH` = `paths.mirror`
    - `COORD_FINAL_SHA` = `finalSha ?? ""`
    - `COORD_CONSENSUS_SHA` = `cursors.derived.consensus?.consensusPin ?? ""`
    - `COORD_PR_URL` = `publication.url ?? ""`
    - `COORD_FINAL_BRANCH` = `publication.branch ?? ""`
    - `COORD_OUTCOME` = `"completed"`
- `test/runLoop.test.ts`: new cases (see Tests).
- `test/state.test.ts`: one new schema case.
- `test/verify-config.test.ts`: one new `buildWorkspaceConfig` case.
- `test/doctor.test.ts`: one new doctor case.
- `docs/setup-workspace.md`: add `postComplete` to the "What runs, and whose it is" table and to "Declaring verification" (example JSON, the argv-only / absolute-or-PATH rule, and that doctor checks it).
- `docs/coord-driver.md`: under "Configuration", add the field, the `COORD_*` variables, and the log path. Under "Recovery and finalization", add the execution timing, failure isolation, and restart/idempotency semantics.

## Exact file list to be created

None. The hook runner is one private method in `src/runLoop.ts`. Its only caller is `run()`, and it needs the loop's injected `processRunner`, `mutate`, `log` and `now`. A separate module would have to re-export all of those for a single call site. New tests join existing test files. The log directory `issue-<N>/post-complete/` is created at runtime and is not a tracked file.

## Reuse and Scope

Reused, unchanged:

- `runArgv` / the `ProcessRunner` type (`src/runLoop.ts`): spawn without a shell, a process-group SIGTERM→SIGKILL timeout, bounded 32 KiB capture, and exit code 124 on timeout. It is reached through the existing `RunLoopDependencies.processRunner` injection, so tests use a fake runner.
- `readConfig` (`src/state.ts`), as `initializeEffects` already uses it on `start.configPath`.
- `requireStateMutation` through `CoordinatorRunLoop.mutate`, plus `StateConflictError`, `appendJournal`, `readCursorsState` and `cursorsStateSchema`.
- `containedPath` (`src/paths.ts`) for the confined log path.
- The `run()` `finished(cursors)` exits and `renderIssueReport`, which stay as they are; the hook pass is placed just before them.
- `unresolvableCommands` (`src/hookPolicy.ts`) and the existing doctor `toolchain` finding.
- The `buildWorkspaceConfig` saved/declared merge (`src/setupWorkspace.ts`).
- `readDeclaration` (`src/install.ts`), which already parses with `workspaceDeclarationSchema`.
- Test fixtures: `fixture()`, `readJournal`, `readCursorsState`, `writeCursorsState` and `cursorsStateSchema` in `test/runLoop.test.ts`; `installed()`, `report()` and `passingVerify` in `test/doctor.test.ts`; the existing `buildWorkspaceConfig` / `workspaceDeclarationSchema` input in `test/verify-config.test.ts`.

Scope boundaries:

- `postComplete` is **not** frozen into `start.json`. Changing it would change the `startStateSchema` format and the automation digest, and the hooks never affect agent work. Reading the live owner config when the issue completes lets the owner add or fix a hook after an issue has started.
- Because `postComplete` is not in `start.json`, no action renderer reads it, so it cannot appear in `action.md`.
- `checkProposalSchema` and check amendments are not touched, so agents cannot propose `postComplete`.
- No new CLI flag. "Re-run a succeeded hook only on explicit request" is satisfied by never re-running a succeeded record. An explicit re-run command is deferred.
- `src/install.ts`, `src/doctor.ts`, `src/paths.ts`, `src/ownerControls.ts` and `src/issueReport.ts` are unchanged. They are cited above only to explain why.

## Tests

Every case below fails at baseline (the field is rejected by `.strict()`, or the hook never runs) and passes after the change. Focused runs during development use `pnpm vitest run <file>`. The pre-commit hook owns `pnpm check:fast`.

1. `test/state.test.ts`, new case "accepts argv-only postComplete hooks and rejects unsafe declarations":
   - `coordinatorConfigSchema` and `workspaceDeclarationSchema` both accept `postComplete: [{ name: "grade-and-audit", argv: ["/abs/post.sh"], timeoutMs: 600000 }]` and a bare-PATH `argv: ["notify"]`.
   - The config schema rejects: a relative `./post.sh`; duplicate names; a name containing `/`; an empty argv; and a string instead of argv. These cover argv-only with no shell, and the log-filename safety rule.
2. `test/verify-config.test.ts`, new case "carries declared and saved postComplete into the workspace config": `buildWorkspaceConfig` with `declared: workspaceDeclarationSchema.parse({ postComplete })` gives `config.postComplete`. A second build with `saved` holding it and no declaration keeps it.
3. `test/doctor.test.ts`, new case "reports a postComplete executable that is not on PATH": `installed({ verify: passingVerify, postComplete: [{ name: "x", argv: ["definitely-not-a-real-binary-pc"] }] })` gives a `toolchain` finding whose subject is that binary. This follows the existing "reports a declared executable that is not on PATH" case.
4. `test/runLoop.test.ts`, new `describe("postComplete hooks")`. Each case writes a valid `config.json` at the fixture's `start.configPath`, seeds cursors with `completed: true` and a completed publication (finalSha, branch, url), and runs `new CoordinatorRunLoop(paths, { tmux: null, processRunner: fake, log }).run()`.
   - a. **success and restart idempotency.** The test declares two hooks. It asserts:
     - The runner received both argvs in order, with `cwd = paths.issueRoot`, `timeoutMs` (declared, or the 600 000 default), and every `COORD_*` variable with the expected values.
     - Each log file exists.
     - `cursors.postComplete.hooks.*.status === "succeeded"`.
     - The journal has `running` and `succeeded` `post-complete-hook` events.
     - `publication` and `completed` are unchanged.
     - A second `run()` calls the runner zero times.
   - b. **failure isolation.**
     - Setup: the first hook returns `exitCode: 1` and the second succeeds.
     - Assertions: the second still runs; the first is recorded `failed` with exitCode 1 and a log path; the owner log contains a `[WARN] post-complete` line; `publication`, `completed`, `issueCursor`, `ownerQuestion` and every agent cursor are deep-equal to before; and no agent `action.md` exists.
     - A second `run()` re-runs only the failed hook.
   - c. **gating.**
     - With `abandoned: true`, or with publication status `failed`, `run()` calls the runner zero times and writes no `postComplete` record.
     - With a changed `publication.finalSha`, a previously `succeeded` record is ignored and the hook runs again.

## Alternatives Rejected

- **Reusing `checks` / `runVerification` for post-issue work.** That pipeline materializes a pinned worktree, classifies changes, and returns failures to agents. It also blocks publication. The issue rules out every one of these for post-completion hooks.
- **Freezing `postComplete` into `start.json`.** That would change the start-state format and the automation digest for a field agents never see. It would also stop an owner from fixing a broken hook on an issue that was already running.
- **Running hooks inside `runTick` or `publishAcceptedFinalization`.** `completed` only becomes true through a later `advance-step` decision. Running in the tick would interleave owner scripts with authority checks and could block publication bookkeeping. `run()`'s finished exit is the single place where both final publication and completion hold.
- **Shell-string commands.** Rejected by the issue ("no implicit shell expansion"). Argv is spawned directly by `runArgv`.
- **Stopping at the first failing hook.** A grading failure would then suppress an independent notification or cleanup hook. Hooks are recorded independently and can be retried independently.
- **An explicit `pending` status and a `--rerun-post-complete` flag.** An absent record already means "not yet run". A re-run flag is new CLI surface the acceptance criteria do not require.
- **A new `src/postComplete.ts` module.** It would have one caller and would need the loop's private dependencies. See the created-files section.

## Risks and Mitigations

- **A hook hangs.** Every run has a timeout (declared, or 600 000 ms by default). `runArgv` kills the process group and reports exit 124, which is recorded as `failed`.
- **Large hook output.** `runArgv` keeps a bounded tail, so the log file stays small. Hooks that need full output can write their own files under `COORD_ISSUE_DIR`.
- **Agents learning verifier output.** Hooks run only after `completed` is set, when no further action is ever issued. Logs live in the owner runtime, which is outside the clones. Nothing is written to action, inputs, or mailbox paths.
- **A crash during a hook.** `running` is persisted before the spawn, so on the next `run()` a `running` record is treated as interrupted and retried. Only `succeeded` is skipped. Hooks should therefore be idempotent; the docs say so.
- **A concurrent runner, or an owner command during hooks.** Every record goes through `mutate`, which checks the state revision. On `StateConflictError` the pass stops quietly, and the other owner of the state decides.
- **Strict-schema compatibility.** Every new cursors and config field is `.optional()`, so existing runtimes, configs and fixtures parse unchanged. Adding a journal enum member is backward compatible for readers.
- **Doctor false positives from cwd.** Avoided by the absolute-or-bare-PATH rule on `argv[0]`.
- **Secrets in the environment.** Hooks inherit the owner's `process.env`, as the owner's own scripts do. Nothing agent-controlled is added.

## Conclusion

Ship one argv-only `postComplete` schema, used by both config and `--declare`, along with:
- the `buildWorkspaceConfig` carry-forward;
- doctor resolution through `unresolvableCommands`;
- a single post-finish hook pass in `CoordinatorRunLoop.run()` that records results in `cursors.json` and `journal.jsonl` and writes logs to `issue-<N>/post-complete/`.

That pass never mutates publication or completion, and never re-runs a succeeded hook for the same final pin. The change touches five existing source files, two docs and four existing test files, and creates no new tracked files. Verification is the focused vitest files above during development, with `pnpm check:fast` run by the pre-commit hook. The coordinator owns the final checks.
