# Issue 304 plan review

## Findings

### Grok — `e4345b8a09053d6853a587806c2bd368e9ef5fe0`

1. **CLI construction and session naming.** The plan changes how the CLI obtains a session name but leaves the liveness probe outside the contract. The backend that names a session must also decide whether it exists. With a substitute that reports a live manual session and no tmux server, `src/cli.ts:983–987` still runs tmux. A nonzero result lets automation proceed past the manual exclusion check, and a missing executable can abort the command. Put the probe on the selected backend, preserve the existing overrides and test a live conflict using a fake backend through the CLI.
2. **Detach and uninstall.** The plan routes issue controller construction through the factory while retaining the platform closer and synchronous discovery outside it. The selected backend must control both owner views and teardown, including uninstall. A substitute's `closeOwnerAgentClients` will never be called by the existing title closure at `src/detachIssue.ts:145–159`. Uninstall still lists and kills actual tmux sessions at lines 33–44 and 204–205. With a matching stale tmux session it could kill that session and leave the selected backend running. Delegate both teardown paths, preserving dry-run, workspace scope and close-before-kill order.
3. **File map and tests.** The plan says only two test files change. The approved map must include only intended edits. Running `extractApprovedPaths` on this pin also granted `test/cli.test.ts`, `test/runLoop.test.ts` and `test/detachIssue.test.ts` because the Tests section backticks those unchanged paths. List any actual consumer test edits explicitly and keep unchanged references in Reuse and Scope or inside complete commands. Drop the plan artifact from the product creation list.

The pane wrappers reuse the right inspection and capture primitives. A separate contract file is justified. The new factory test file mostly checks a fixed default and a speculative refusal for an unavailable backend. The existing tmux tests can cover names and targets. A substitute through a coordinator command would catch the two bypasses above.

### Claude — `4c57d61b3ebfb22443ff733c3ae4dc7a267d59e4`

1. **Contract and synchronous uninstall.** The abstract controller owns session naming, listing and killing, while `detachAllOwnerUiSync` still filters the returned names with `sessionPrefix` and `filterSessionsForIssue` in `src/detachIssue.ts:69–108,238–248`. Creation and teardown must agree on which names belong to this workspace. A conforming controller that creates and lists `agent-group-7` for issue 7 will have that session discarded by the hard-coded `coord-7` filter, even with an explicit issue list. Either make the current logical session and owner-title conventions an explicit shared contract, or delegate scoped matching and title selection to the backend. Preserve the exact manual allowlist and flat workspace discovery restriction.
2. **CLI probe and factory overrides.** The plan moves `has-session` to the controller with a tmux runner and lists only detach overrides. The CLI must retain its existing process runner and working directory when no explicit liveness override is provided. Outside Vitest an embedding that supplies only `processRunner` would now probe the host's tmux instead of the supplied execution environment. The proposed controller-only argv test would pass in that case. Bind the CLI runner and cwd to the default probe and verify forwarding with a recording runner.

The split between policy and transport gives the in-memory subclass a real use and explains the separate factory file to avoid a runtime cycle. The batch, split-send and failure tests are focused and reuse existing prompt fixtures. This design moves considerably more working delivery code. Preserve the different authority checks in automatic delivery and owner reminders, particularly the existing test where completion races a successful final owner send.

### Codex — `d3b6fec51b904d6a7a4403a61327c9a72ecdd665`

No blocking finding. The selected backend covers probes, owner UI, loop construction, wipe and synchronous uninstall. The current teardown helpers remain inside the default implementation, so another backend can choose different names. One new contract and composition module is justified by the shared defaults and type-only reverse imports. The tests use existing CLI and run-loop fixtures and extend two existing cleanup cases. The tradeoff is that delivery policy remains inside the tmux controller. A later backend should reuse the safety rules before enabling automatic input. This issue can preserve the existing timing and authority checks without extracting them now.

## Conclusion

I recommend the Codex plan. It exercises substitution through the coordinator and keeps the current delivery mechanism intact. Claude's shared policy is useful if the naming and probe contracts are clarified. Grok's plan needs the remaining host operations behind the adapter. All three correctly defer node-pty and xterm.js.
