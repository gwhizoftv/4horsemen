## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| codex | `a8da43bffac8291a0294f903ed49abd9a4fc4c72` | 0 | 2 | 2 | 3 | 3 | 4 | 41.25 | 0 | 41.25 | Correctness |
| claude | `8f57b73ea1adabd1f87b070064a24e75de2fd909` | 0 | 2 | 2 | 4 | 4 | 4 | 47.5 | 0 | 47.5 | Correctness |

- selected-plan from codex: `c81460ffdfa7e9bc97f34e7542a46d6c1b9b00c1`

The action lists no recorded check results for either pin. I read the code and tests and ran two independent Node checks against each checkout. I did not run either implementation's test files or suites.

The terminal check called each TmuxController restart method with permission to proceed, Claude in the foreground, two identical captures and stable pane, window and process IDs. A scripted runner recorded the actual tmux arguments without killing a process. Both accepted the empty control `❯ \n-- INSERT --\n`. The recovery check used schema-parsed saved cursors with an agreed revision, a selected plan and a clean first review at the right product pin. It exercised decision, cleanup input and merge eligibility functions, without posting or merging anything.

### Restart safety

- codex / Correctness / critical: src/tmux.ts:2050
  Finding: A live running turn must veto replacement even if lifecycle events lag. With `✻ Thinking… (3s · esc to interrupt)\n❯ \n-- INSERT --\n` on both captures, the controller issued an if-shell containing `respawn-pane -k`. The busy check falls through to false for Claude at src/tmux.ts:563. An unchanged PID satisfies the guard, killing the running turn. The same check deferred the draft case below.
  Repair: Check Claude's live interrupt and busy indicators on both samples before authorizing replacement. Assert that the running-turn sample emits no restart command even with idle lifecycle data.
- claude / Correctness / critical: src/tmux.ts:1199
  Finding: Replacement requires positive evidence that the entire composer is empty. With `❯ \nmy draft\n` on both captures, the controller issued an if-shell containing `respawn-pane -k` and reported restarted. For an unboxed prompt, src/tmux.ts:389 allows an unknown continuation at the prompt's indentation. The matching process would lose the unsent text. This controller deferred the running-turn case above.
  Repair: For an unboxed prompt, defer on any following content that cannot be identified as idle footer text. Cover a blank first line followed by same-column text and assert that no restart command is issued.

### Saved decisions and recovery

- codex / Coverage / observed: src/finalReview.ts:64
  Finding: The approved plan requires consecutive records bound to the original inputs and a stop on inconsistent history. Substituting 64 zeroes for the first report's inputSetHash still produced R7.finalize, one cleanup input and merge eligibility under coord-merged. After restoring the computed hash, adding a second review after the clean first round gave the same result. The early return at line 71 ignores the extra record. This concerns replay of saved state, independently of validation at submission.
- claude / Coverage / observed: src/finalReview.ts:79
  Finding: Replay must bind each accepted report to its exact input set. Replacing the first report's computed inputSetHash with 64 zeroes still gave finalize, one cleanup input and merge eligibility under coord-merged. With the correct hash restored, an extra review after a clean first round did cause a wait, zero cleanup inputs and no merge, as required by the unused-record check at line 95.
- codex / Coverage / observed: src/runLoop.ts:834
  Finding: A roster change must preserve the original plan approval. The saved path checks the published batch against the original roster and matches each stored vote to an accepted approval by action and response digest. The removed-vote assertion at test/runLoop.decisions.test.ts:945 covers loss of that evidence.
- claude / Coverage / risk: src/runLoop.ts:857
  Finding: The plan requires checking former voters against the original published approvals. The saved-plan path returns on matching agent, submission and path without consulting the verification batch and voters captured at lines 882–884. After a drop, removing a former voter's approval can leave the same plan authorized for a fix.
- codex / Regression / risk: src/ownerControls.ts:462
  Finding: Releasing a harness-gone hold must permit recovery of the same assignment. If the replacement exits after setting the launch token but before reporting its first session ID, confirmed is absent and release leaves lost unset. At src/runLoop.ts:2144–2163 the matching token then counts as a replacement, the pane is still dead and the same hold recurs. Exercise release before the first session report as well as after confirmation.
- claude / Regression / risk: src/runLoop.ts:1411
  Finding: Startup must preserve the recovery path for a published review. If its confirmed CLI dies while coord is stopped, ordinary terminal restoration can relaunch it at src/tmux.ts:1960 before supervision records the lost session. The saved session ID causes supervision to return at src/runLoop.ts:2286 while the new ID fails the delivery check at line 2221. A pending review can stall without the normal harness-gone handoff. Exercise startup with a dead confirmed pane and no completion.

### Tests, reuse and scope

- codex / Test quality / risk: test/integration.test.ts:97
  Finding: The old receipt must never authorize a terminal send. The real Git canary checks launch counts, session replacement, correction, filtered files and the rendered diff at lines 608–645, but uses pull delivery. A regression allowing an old receipt through the nudge path could leave those assertions green. Record sends with both delivery modes enabled across the identity change.
- claude / Test quality / observed: test/runLoop.decisions.test.ts:1274
  Finding: The restart fixture checks both file exposure and actual send counts across a stale receipt, interrupted launch, late old status, confirmed new session and replay. The recovery case at line 1340 asserts the same action after release and correction, and exactly one acceptance even when the submitting CLI exits.
- codex / Simplicity / risk: src/runLoop.ts:2203
  Finding: Initial publication and correction need the same complete review material. Separate preparation paths already enforce different checks. Line 2208 requires a worktree and selected plan as well as zero omissions, while line 2821 checks only omissions. A change to what an exporter returns for an empty input could leave a correction with less context than the initial order.
- claude / Simplicity / observed: src/runLoop.ts:2105
  Finding: Preparation, refresh and correction reuse prepareInputs. It uses the ordinary exporter for existing orders and keeps the frozen issue and filtered checkout requirements together for final review, so a retry applies the same materialization rules.
- codex / Scope / observed: src/finalReview.ts:135
  Finding: The new module keeps review decisions and comment formatting together. It reserves the warning, evidence links and every disposition before shortening prose. The implementation extends the existing coordinator, terminal and publication paths and existing test fixtures within the approved file map.
- claude / Scope / observed: src/githubIssue.ts:154
  Finding: Publication reuses the GitHub runner, checks all pages for the account and marker, and posts a file-backed body. This addresses duplicate retries and large reports without another service. The new finalReview module and extensions to existing workflow and test files stay within the approved map.

Both use the existing run loop, persisted cursors, issue branches and terminal lifecycle. Neither adds a dependency, worker, new test suite or separate final-branch push path.
