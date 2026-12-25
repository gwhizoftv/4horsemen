# Issue 304 implementation comparison

Bound implementation pins:

- claude `d8921ab0795d24a7a22e21eda0c350df416770a8`
- grok `e5f26e7f9038373f06e44e47af968eb72f406c93`
- codex `56414b7013ed7e767177819791e4eea193ee4d03`

Judged against selected Codex plan `1baf049c57690ca27fd92962f77363c53929edf2`. Coordinator verification results for these pins were not supplied with this action. No product suite was run. The Claude profile-test mismatch below was confirmed from the bound sources and from the production `pgrep` argv.

## Comparison

All three pins stay inside the approved path list, create only `src/terminal.ts`, leave `src/detachIssue.ts` unchanged, and keep tmux plus Terminal.app as the only shipped backend. Each pin moves the shared session types into `src/terminal.ts`, re-exports them from `src/tmux.ts` with type-only syntax, makes `TmuxController` implement `TerminalAdapter`, relocates the CLI probe to `tmuxSessionExists`, and supplies `defaultTerminalBackend` that constructs `TmuxController` with namespace and terminal group in the second and sixth constructor parameters. CLI, run loop, wipe, and uninstall on every pin select one backend. Launcher checks remain unconditional. The default liveness wrapper stays inert under Vitest, while the helper itself is tested with a recording runner.

Codex `56414b7013ed7e767177819791e4eea193ee4d03` is the closest match to the selected plan. It wires wipe and uninstall through `Pick<TerminalBackend, ...>`, forwards the CLI runner and cwd into the substitute `sessionExists` check, documents delivery on `nudge` and `remind`, updates both repository-map rows, and adds the four planned tests. Claude `d8921ab0795d24a7a22e21eda0c350df416770a8` implements the same contract and wiring, but leaves a pre-existing profile-test fake that no longer matches production `pgrep` argv. Grok `e5f26e7f9038373f06e44e47af968eb72f406c93` implements the lifecycle routing and the planned tests, but extracts unbound teardown methods for wipe and uninstall, leaves tmux in a run-loop summary, and does not identify the contract on the second repository-map row.

### Findings

1. Claude pin `d8921ab0795d24a7a22e21eda0c350df416770a8`, `test/install.test.ts:199`. The existing Terminal-profile test must accept the argv that `src/terminalProfiles.ts` actually passes to `pgrep`. Line 151 of that module calls `pgrep` with `["-a", "-u", String(user), "-x", "Terminal"]`. The fake at `test/install.test.ts:199` succeeds only when `"$*"` equals `-u <uid> -x Terminal`. On this host those strings are `-a -u 501 -x Terminal` and `-u 501 -x Terminal`. The fake exits nonzero, `importProfile` treats Terminal as closed and returns `skipped` without running `osascript`, and `readFileSync(record)` at line 201 throws because the args file was never written. Grok and Codex updated the same fake to `-a -u`. Smallest test: keep the existing case and change the fake to `[ "$*" = "-a -u ${process.getuid()} -x Terminal" ]`.

2. Grok pin `e5f26e7f9038373f06e44e47af968eb72f406c93`, `src/cli.ts:1904` and `src/cli.ts:1697`. Wipe and uninstall must receive the selected backend's teardown capability without losing the backend receiver. The selected plan requires narrow picks of the backend. Grok extracts `backend.detachIssue` and `backend.detachAllOwnerUiSync` and later invokes those bare functions from `src/wipeIssue.ts:466` and `src/install.ts:891`. A class backend whose `detachIssue` reads `this` works when CLI detach calls `backend.detachIssue(...)`, then throws or records nothing when `coord wipe-issue` or `coord uninstall` invokes the extracted function. The planned object-literal tests do not catch that. Smallest test: inject a class backend whose teardown methods append to `this.calls`, run wipe and uninstall through `runCli`, and assert `this.calls` received the scoped requests.

3. Grok pin `e5f26e7f9038373f06e44e47af968eb72f406c93`, `src/runLoop.ts:1271`. Generic runtime summaries must not name tmux for a substituted backend. After `openOwnerAgentClients` reports `opened`, the loop always logs `one per agent tmux client`. A substitute backend that opens owner clients still prints tmux in that summary. Claude logs `one per agent` and Codex logs `one per agent client`. Smallest test: restore through a plain adapter that returns `{ status: "opened", count: 1 }` and assert the log line does not contain `tmux`.

4. Grok pin `e5f26e7f9038373f06e44e47af968eb72f406c93`, `docs/repo-map.md:97`. Both requested repository-map rows must identify `src/terminal.ts` as the contract and default selection point and `src/tmux.ts` as the shipped implementation. The Harness surface row does that. The “Agent launch, nudging, or readiness” row lists `src/terminal.ts` and `src/tmux.ts` without those roles, so a reader using that row cannot tell which file is the selection point. Claude and Codex label both rows.

### Scope, reuse, and coverage

Claude reuses `detachIssue`, `detachAllOwnerUiSync`, the existing CLI fixtures, `safetyFixture("codex")`, and the wipe and uninstall cases. Delivery guarantees sit on `nudge` and `remind`. `TerminalIdentity.terminalGroup` is `string | null`, which is wider than the workspace group the CLI always supplies, but the shipped `create` path still passes that group through. The substitute CLI test covers conflict, manual launch, attach recovery, and numeric dry-run detach. The remaining gap is the stale `pgrep` fake.

Grok reuses the same teardown functions and fixtures, documents the full delivery rules on `TerminalAdapter`, and updates the `pgrep` fake so the existing profile test matches production. Wipe and uninstall take method fields rather than backend picks. The CLI substitute test uses `arrayContaining` rather than an exact call sequence, but it still drives conflict, manual launch, attach, and numeric detach through one backend. The extra `pgrep` edit is inside an approved test file and is required for that existing case.

Codex reuses the same modules, adds a small `terminalWorkspace` helper, and keeps wipe and uninstall on backend picks. The CLI test also asserts that `sessionExists` receives the command runner and cwd. Both map rows name the contract, selection point, and shipped implementation. No extra product files appear on the pin.

No pin adds a platform switch, config field, package, or second transport. `src/detachIssue.ts` remains the tmux teardown implementation behind the default backend.
