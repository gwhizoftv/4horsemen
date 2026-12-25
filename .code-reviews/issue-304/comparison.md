## Comparison

I recommend the Codex implementation. It keeps workspace identity and backend state intact through teardown, shares the paused-issue fixture and covers the CLI runner and working directory. I found no blocking defect in that pin.

All three use the twelve approved product paths. Each adds only `src/terminal.ts`, extends the existing five test files and updates the repository map. They reuse the launcher checks, vendor parsers, owner-window teardown and Vitest guard. None adds a transport dependency or changes workflow scheduling. I compared the 39 controller method bodies across the three worktrees and found no differences. In the run loop, after accounting for the field rename and comments, only startup reporting and terminal restoration differed among the method bodies.

### Codex `56414b7013ed7e767177819791e4eea193ee4d03`

`src/terminal.ts` shares the workspace conversion and requires the title group even for a flat root. Wipe and uninstall take narrow backend objects and call their methods on the original receiver. The loop preserves an explicit null ahead of the legacy controller. Tests cover conflict detection, manual launch, recovery, scoped teardown, the action path and digest, and one reserved automatic send followed by an uncharged owner reminder. The one-line profile fixture correction keeps the exact argument check against the existing host command.

### Claude `d8921ab0795d24a7a22e21eda0c350df416770a8`

This also preserves method receivers and has especially good checks for the roster, opaque pane targets, Grok repair callback and reservation state before and after charging. It repeats the namespace and title-group mapping at each call site.

- `test/install.test.ts:198` — The fake process check must accept the host's exact arguments. The existing call at `src/terminalProfiles.ts:151` includes `-a` before `-u`. On a host with a UID the fake rejects the running-Terminal case, so the simulated importer never writes the argument record and line 201 fails with ENOENT. This is an inherited fixture mismatch. Keep the strict check and include the existing flag.

### Grok `e5f26e7f9038373f06e44e47af968eb72f406c93`

The delivery documentation covers both modes in detail. The separate request shapes and per-field forwarding duplicate teardown options. The tests use standalone callbacks, which miss a failure with stateful implementations.

- `src/cli.ts:1697` and `src/cli.ts:1904` — Teardown must retain the selected backend as the receiver. Both methods are passed unbound and called as standalone functions at `src/install.ts:891` and `src/wipeIssue.ts:466`. A method reading `this.sessions` throws, leaving sessions open even after wipe removes runtime state. Exercise both commands with a class whose methods read an instance field.
- `src/runLoop.ts:1271` and `src/install.ts:903` — Runtime summaries must describe the selected backend accurately. A substitute returning one opened client or one killed session is reported as tmux. Check both messages with the substitute.

### Verification

The action supplied no coordinator check results. During implementation I ran TypeScript, focused ESLint and the two focused Vitest commands for Codex. The final runs passed 464 and 240 tests. For this comparison I checked the pinned fake process predicates against the host arguments and reproduced the receiver loss with a stateful JavaScript example. I did not run peer suites.
