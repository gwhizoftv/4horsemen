# Plan review: issue 304

Reviewed plans:

- grok: `e4345b8a09053d6853a587806c2bd368e9ef5fe0`
- claude: `4c57d61b3ebfb22443ff733c3ae4dc7a267d59e4` (my own plan)
- codex: `d3b6fec51b904d6a7a4403a61327c9a72ecdd665`

Line numbers refer to the baseline source. I read the plans and the code they cite
and ran no product tests.

## Findings

### Grok

**G1. Major: tmux probes and session listing stay outside the adapter.**

- Claim: the CLI entry replaces only the `new TmuxController(...)` sites. The detach
  entry changes only how the teardown controller is built.
- Rule: every operation that decides whether a session exists, or ends it, must go
  through the selected backend.
- Failure: the default `sessionExists` (cli.ts:987) still runs `tmux has-session`.
  Uninstall still runs `tmux list-sessions` and `tmux kill-session`
  (detachIssue.ts:34 and 43). With a second backend, a live manual session is
  reported as absent, so `coord N` starts automated agents in the same clones.
  Uninstall then deletes the config and leaves that backend's agents running.
- Correction: add an existence probe and the uninstall operations to the contract.

**G2. Major: detach does not use the adapter to close owner windows.**

- Claim: `closeOwnerAgentClients` is in the contract, and detach only changes its
  construction.
- Rule: owner windows must be closed by the backend that opened them.
- Failure: no production code calls `closeOwnerAgentClients`. Detach calls
  `closeTitles` with the closer from `resolveTerminalCloser`, which knows only
  Terminal.app. Another backend's method would never run, so detach, wipe and
  uninstall would leave its windows open.
- Correction: have detach take the closer, or the close operation, from the adapter.

**G3. Major: shared delivery safety stays private to tmux.**

- Claim: "Leave launch, nudge, remind ... internals unchanged", and leave the vendor
  helpers in the tmux module because they are independent of tmux.
- Rule: one implementation must decide when it is safe to type into an agent.
- Failure: the contract makes each backend implement `nudge` and `remind`. The rules
  they need are private methods (`injectionGate`, `grokRefusal`, `deliverGrok`,
  `typeAndSubmit`, tmux.ts:1753-1968) and unexported functions
  (`codexComposerEmpty`, `grokComposerHolds`, `musePromptPending`). The next issue
  must copy them or do this extraction itself. If a copy misses a later fix, coord
  can submit an owner's draft or approve a Grok permission prompt.
- Correction: share the delivery code above a small input operation.

**G4. Minor: the `"pty"` backend is speculative.**

- Claim: `TerminalBackendId` includes `"pty"`, which throws, with a test for the throw.
- Rule: add no option that cannot work yet.
- Failure: the type advertises a backend that always fails, and the test must be
  deleted when the next issue implements it. The new test file exists mostly for
  this case and simple factory checks.
- Correction: list only `"tmux"` and put any factory case in the existing tmux tests.

**G5. Minor: factory options expose tmux internals.**

- Claim: `TerminalAdapterOptions` carries the runner, opener, closer, probe, sleep and
  clipboard command.
- Rule: the neutral entry point should take only what every backend needs.
- Failure: a second backend would accept a tmux runner and clipboard command that it
  must ignore. Tests already inject these through the `TmuxController` constructor.
- Correction: pass the workspace identity, plus only the overrides detach needs.

Strengths: Grok has the smallest diff. Its `inspectAgentPane` and `captureAgentPane`
also keep target strings out of the run loop, although opaque targets would work too.

### Codex

**C1. Major: shared delivery safety stays private to tmux.**

- Claim: the adapter includes `nudge` and `remind`. Splitting the delivery algorithm is
  rejected as a risk to atomic batches and per-key gates.
- Rule: the same as G3.
- Failure: the plan re-exports only `renderNudgeText`, `harnessPromptReadiness`,
  `paneActivityDigest` and `paneHasBusyIndicator`. The composer checks, key selection,
  authority rechecks and Grok's check before Enter stay private. A plain object that
  implements the contract, as in the plan's run-loop test, can report `sent` with none
  of those checks. The next backend therefore needs a copy of the policy.
- Correction: move the algorithm unchanged into shared code and pass it ordered key,
  text and wait steps. The tmux side can still join one call's steps into the same
  single command. The existing exact-argument tests would catch a difference, which
  answers the stated risk.

**C2. Minor: the backend contract includes operations that already have a seam.**

- Claim: `TerminalBackend` includes `validateLauncher` and a profile host provider.
- Rule: the adapter should cover behaviour that differs by backend, and nothing with a
  working seam already.
- Failure: `resolveAgentLauncher` checks a clone's file and permissions, which does not
  depend on the terminal. A backend that omits its symlink or containment check would
  weaken a security check. Profile import already has `TerminalProfileHost`, including
  a null value. Routing it through the backend adds install, onboard and doctor wiring
  that issue 304 does not need.
- Correction: keep calling both directly and drop them from the contract.

**C3. Minor: the moved liveness probe has no test of its real behaviour.**

- Claim: move the default probe into the tmux implementation with its Vitest guard.
- Rule: moved code that prevents two sets of agents must have a check on its arguments
  and result.
- Failure: the guard makes the default return false in every test, and the planned CLI
  tests use a substitute backend. Swapped arguments or an inverted exit code would pass
  the suite, and manual and automated agents could then share clones.
- Correction: test the probe with a recording runner in the tmux suite, and add that
  file to the map.

Strengths: Codex has the best selection and lifecycle coverage. It resolves the backend
once per command and passes it to the loop, manual mode, wipe, uninstall and every
detach path. Its tests drive real commands with a substitute backend. This is the part
the other two plans should adopt.

### Claude (own plan)

**A1. Major: the backend is chosen separately at each call site.**

- Claim: `createTerminalController(identity, overrides, backend = "tmux")` is "the
  selection point", called from the run loop, three CLI sites and both detach functions.
- Rule: one command must use one backend for its whole lifecycle.
- Failure: each caller silently defaults to tmux. If the next issue passes another
  backend at start but misses one call, that call uses tmux. Wipe and uninstall reach
  the factory only through the detach module, and the plan gives them no way to pass a
  choice. Detach would then report success while the other backend's agents keep running.
- Correction: adopt Codex's approach. Resolve the backend once in `runCli` and pass it
  to the loop, detach, wipe and uninstall. This adds the wipe and install modules to
  the file map.

**A2. Major: no test proves that callers use the adapter.**

- Claim: two new cases cover shared delivery and `sessionExists` directly; existing
  suites cover the switched call sites.
- Rule: a new selection path needs a test that fails when a caller bypasses it.
- Failure: the existing suites use tmux, so a call site that still constructs
  `TmuxController` passes all of them. Only a manual search would find it.
- Correction: add Codex's command-level substitute backend test.

**A3. Minor: `sessionExists` is underspecified.**

- Claim: replace the CLI's inline probe with the controller method.
- Rule: a moved probe must keep its inputs, or state what changes.
- Failure: the current probe uses the injected `processRunner`, while the controller
  uses its own runner. An embedding that supplies `processRunner` would unexpectedly
  start a real tmux process. The plan also does not say which workspace identity builds
  the controller when the caller has only a session name.
- Correction: state both choices.

**A4. Minor: the code move is large.**

- Claim: move the readiness functions and delivery methods to a new file.
- Rule: a refactor should stay reviewable.
- Failure: hundreds of moved lines can hide a changed condition in a delivery gate.
- Correction: keep the plan's separate move-only first step and make it a requirement.
  The move is still needed to resolve G3 and C1.

### Scope, reuse and tests

- All three plans defer node-pty and xterm.js, add no dependency or config field, keep
  `TmuxController` as the implementation and keep the current default. None replaces a
  working concurrency, locking or scheduling mechanism.
- New files: one contract file is justified in every plan. My second file is justified
  only by the import cycle it avoids. Grok's new test file is not needed (G4).
- Tests: Codex's are the broadest and test the wiring, but are the largest set. Grok's
  cover the factory and target forwarding, not delivery or lifecycle through a second
  backend. Mine cover delivery but not wiring (A2).
- Only my plan updates the repository map, which tells agents where terminal changes
  belong. The selected plan should include that update.

## Conclusion

No plan should be implemented exactly as written. The best result combines two of them:

1. From Codex: resolve one backend per command and route the probe, start, manual mode,
   run loop, every detach path, wipe and uninstall through it, with the command-level
   substitute backend test.
2. From my plan: share the delivery policy above a small `sendInput` operation, keep the
   existing exact-argument tests unchanged, and update the repository map.

I would accept either plan as the base once it includes the other's part. For Codex that
means C1, with C2 and C3 as smaller corrections. For mine it means A1 and A2, with A3
clarified and A4's move-only step required. Grok's plan needs G1, G2 and G3 before it
gives a second backend a complete path.
