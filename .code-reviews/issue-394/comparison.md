## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| codex | `d464c843439fc806291279cce02afc61ccfb2885` | 3 | 4 | 3 | 3 | 4 | 4 | 83.75 | 0 | 83.75 | none |
| claude | `c89da063080d05d2dca87e71cf02d5a999155849` | 3 | 3 | 3 | 3 | 4 | 4 | 78.75 | 0 | 78.75 | none |
| antigravity | `c1b86fb892761f19b6fef2a7dcf730019b768a7c` | 1 | 3 | 2 | 3 | 4 | 4 | 57.5 | 0 | 57.5 | Correctness |

- selected-plan from claude: `cf5ca547497bc58c27137ffabd7f0232dc1530d3`

All three implement the quit prompt, preserve signal exits, reuse runner claims and hosted teardown, inspect clones without resetting them on abandon, and extend existing documentation and tests. Each uses the existing browser timer, GitHub runner and isolated tmux fixture. The six hosted modes cover distinct exit paths. All three stay within the approved product files and add no dependency or separate cleanup service.

The action supplies no recorded check results for these pins. Ratings use source and test inspection plus the isolated probe below. No implementation test file was executed for this comparison.

- codex / Correctness / risk: src/cli.ts:3105
  Finding: A refused resume --run must preserve a pause or hold. setOwnerPause runs before runIssue checks clone conflicts at line 1798. With another issue occupying the clones, the command releases the hold and then refuses to run. Test that the same hold remains after refusal.
- codex / Regression / risk: src/cli.ts:2012
  Finding: A disjoint run belonging to another config on a shared flat root must remain independent. workspaceIssues filters out that config, then the live-owner loop treats its missing entry as an unreadable startup regardless of the saved roster. A live issue with entirely separate clones can block startup. Test two configs sharing only the runtime root.
- codex / Test quality / risk: test/xtermDaemon.test.ts:1473
  Finding: The live-runner assertion should wait for the asynchronous inspection to settle. A fixed 50 ms wait can observe the record before a slow ps completes, then opening the report supplies a second reason to stay alive and masks an incorrect runner result. Synchronize on inspection completion.
- codex / Coverage / observed: src/tmux.ts:1986
  Finding: Workspace scoping extends through the actual kill. Supplying agent IDs selects exact tmux targets, so disappearance of a listed session cannot redirect a kill to a similarly named session. Status also reads optional lifecycle data without initializing it at src/cli.ts:2978.
- claude / Correctness / risk: src/cli.ts:1820
  Finding: Completed work must retain its finished report and completion handling. endRun guards only against prior abandonment. Explicit abandon on an already completed issue sets both flags and closes the report as abandoned. Test a completed issue with its report open and require unchanged completion state.
- claude / Coverage / observed: src/cli.ts:3050
  Finding: The approved status path must be read-only even when optional lifecycle data is absent. readAgentLifecycle initializes a missing file at src/agentLifecycle.ts:300, so merely requesting status creates agent-lifecycle.json. Test with that file absent before and after the command.
- claude / Regression / risk: src/tmux.ts:1986
  Finding: Teardown must remain scoped through execution. Exact listing still feeds an unqualified name to kill-session. If coord-2 disappears after listing and coord-2-other is the only prefix match, tmux can kill the other workspace. Assert the exact target =coord-2 in the injected runner.
- claude / Test quality / observed: test/xtermDaemon.test.ts:917
  Finding: The manual-session check must isolate that source of activity. It registers a page without redeeming its 60-second launch code and advances only 12 seconds. A daemon checking only launch codes would pass this assertion even if it ignored the manual session. Redeem the code before advancing time.
- claude / Correctness / observed: src/cli.ts:3175
  Finding: The resume path checks overlap under the claim before changing pause state. The prompt race tests at test/cli.test.ts:971 also check both a new owner and a replacement session and verify no signal was sent.
- antigravity / Correctness / critical: src/cli.ts:1944
  Finding: Paused-run discovery must accept submissions without productPin. The filter retains undefined from an ordinary accepted plan. My isolated Node probe transpiled the pinned commits expression and finishedOnGitHub, supplied an accepted R2.plan without a product pin and a stubbed closed issue, and produced [undefined] followed by Cannot read properties of undefined (reading 'trim') at src/githubIssue.ts:471. Promise.all rejects before returning closure evidence, blocking recovery for a paused run after planning.
  Repair: Require a string before excluding baseline pins. Exercise a paused run containing both a pinless plan and an implementation pin, checking that only the implementation is compared and the closed issue still yields an offer.
- antigravity / Coverage / observed: src/cli.ts:3362
  Finding: Status must leave saved state untouched. With no lifecycle file, readAgentLifecycle calls initializeAgentLifecycle at src/agentLifecycle.ts:300 and writes the file before recovery inspection. Assert absence after status.
- antigravity / Regression / risk: src/cli.ts:2185
  Finding: An occupied clone must remain protected when the saved roster cannot be read. After finding the other session, the catch continues on invalid start state. A valid header with malformed agent details lets startup switch clones beneath surviving agents. Test that this stops before clone preparation.
- antigravity / Regression / risk: src/cli.ts:3497
  Finding: A refused resume --run must preserve holds. The pause mutation precedes the overlap guard at line 2330, so a conflicting owner can leave the issue unpaused without a runner.
- antigravity / Regression / risk: src/tmux.ts:1986
  Finding: A disappearing session must not redirect a kill to another workspace. The bare target can resolve by prefix after listing. Test that the runner receives =coord-2 even if only coord-2-other remains.
- antigravity / Test quality / observed: test/xtermDaemon.test.ts:1452
  Finding: The manual registration check should fail if manual sessions stop counting as activity. Both an unredeemed launch code and the live claim from line 1449 independently prevent idle exit during the first assertion. Redeem the code and acquire the claim only after that assertion.
- antigravity / Simplicity / observed: src/cli.ts:1863
  Finding: Cleanup reuses the existing detach claim, compares the saved identity and tmux primary under that claim, and releases it in finally. The replacement test at test/cli.test.ts:5265 exercises this without another tmux server.
