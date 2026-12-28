# Plan: issue 343, final code review in a fresh session before the pull request

## Summary

Add two consensus-only steps between the last consensus step and finalization:

- **R6.final-review**: the reviewer reviews the whole change in a freshly restarted CLI session.
- **R6.final-revise**: the winning agent fixes or rejects each finding on its normal issue branch.

They alternate for up to three reviews. Finalization then binds the last accepted product commit instead of always binding the consensus commit. An issue started before this change has no reviewer saved in its start file, never enters these steps, and finishes as it does today.

One pure function works out where an issue stands from accepted evidence, and everything else asks it: the state machine, the bound inputs, the merge decision, the status report and the pull request comment.

## Exact File List to be changed or deleted

No file is deleted.

Workflow and state:

- `src/steps.ts`: add both step IDs, their definitions and one new evidence ID, **final-review-published**. Add both to the consensus sequence only. R6.final-revise reuses the evidence ID **revision-pinned**. Add **isProductStep** (R4.implement, R6.revise, R6.final-revise). Extend the observation type with parsed findings and finding responses.
- `src/state.ts`: optional **finalReviewer** in the config, workspace declaration and start schemas; optional **finalReview** record in the cursors; optional review and response fields on an accepted submission; one new journal event type, **final-review**; keep completed final reviews when their reviewer is dropped.
- `src/machine.ts`: route consensus into, through and out of the new steps; carry the new observation fields into acceptance.
- `src/protocol.ts`: optional **responses** list on the revision-ready artifact.
- `src/evidence.ts`: validate the final review document and the author's responses.
- `src/materializedInputs.ts`: export the two new document kinds.
- `src/runLoop.ts`: input binding, restart before publishing, delivery authorization, consensus routing, finalization pin, merge decision, pull request comment, post-completion pin.
- `src/ownerControls.ts`: include the new steps in the drop resets; add the shared skip control.

Agent instructions:

- `src/orderScaffold.ts`: scaffolds for the review document and the final revision signal.
- `src/action.ts`: the #329 review test rule for R6.final-review and the implementation test rule for R6.final-revise.
- `src/agentLanguage.ts`: list and name the new evidence ID.
- `src/hookPolicy.ts`: allow a product push before the signal exists in R6.final-revise, as in R6.revise.
- `templates/product/AGENTS.protocol.md`: the final review format and the fix-or-reject rule.

Terminal restart:

- `src/agentLifecycle.ts`: one read-only helper saying whether an agent is finished and idle enough to restart.
- `src/terminal.ts`: optional **restartAgent** on the terminal adapter, and its refusal reasons.
- `src/tmux.ts`: implement **restartAgent**; move the existing composer checks out of the nudge closure so both callers share them.

Owner surfaces:

- `src/githubIssue.ts`: find or create the single pull request comment.
- `src/issueReport.ts`: names for the new steps, reviewer, round, wait reason, outcome and skip command; correct merge text.
- `src/analytics.ts`: final review time and findings by reviewer.
- `src/cli.ts`: save the reviewer at start; add the **skip-final-review** command and its help.
- `src/setupWorkspace.ts`: carry a saved or declared reviewer through reinstall.
- `config.example.json`
- `config.product.example.json`
- `docs/coord-driver.md`
- `docs/readiness-policy.md`
- `docs/analytics.md`

Tests and fixture:

- `test/support/runLoopFixture.ts`
- `test/machine.test.ts`
- `test/evidence.test.ts`
- `test/action.test.ts`
- `test/orderScaffold.test.ts`
- `test/agentLanguage.test.ts`
- `test/state.test.ts`
- `test/tmux.test.ts`
- `test/xtermDaemon.test.ts`
- `test/githubIssue.test.ts`
- `test/issueReport.test.ts`
- `test/analytics.test.ts`
- `test/runLoop.inputs.test.ts`
- `test/runLoop.recovery.test.ts`
- `test/runLoop.decisions.test.ts`
- `test/runLoop.publication.test.ts`
- `test/cli.test.ts`
- `test/install.configuration.test.ts`
- `test/integration.test.ts`

## Exact file list to be created

- `src/finalReview.ts`: reviewer choice, progress and outcome, merge permission, and the text of the pull request comment. All pure functions.

### Design

#### 1. Saving the reviewer

The config setting **finalReviewer** is an optional agent ID. Starting a consensus issue writes the configured value, or **antigravity** when unset, to the frozen start file. Solo and reviewed starts write nothing. An absent value means the feature is off for that issue, which covers issues already running.

The reviewer for a round is the saved agent if it is active, is not the author and is eligible. Otherwise it is the next such agent in original roster order, starting after the saved agent and wrapping. The author is the derived reviser. Cursor and Grok count as one seat, using the existing seat helpers.

Eligible means the CLI reports a session ID: Codex, Claude and Antigravity. Grok, OpenCode and Muse do not report one, so they can never meet the issue's rule that the review is sent only after a different session ID appears. They are passed over. If nobody qualifies, the step is skipped and the status and pull request comment say why.

#### 2. Progress from accepted evidence

**finalReviewProgress(start, cursors)** starts at the consensus commit and walks rounds 1 to 3. An accepted review counts only if the commit it reviewed is the commit the walk has reached.

| Accepted evidence | Next |
| --- | --- |
| No review of the current commit | Review, round k |
| Review with no blocking findings | Finalize: clean |
| Blocking findings, no author response | Fix, round k |
| Author responded, k below 3 | Review, round k + 1 |
| Author responded, k is 3 | Finalize: at the limit |
| Owner skipped, or no eligible reviewer | Finalize, instead of starting another review |

- The third review's findings still go to the author, so a known bug can be fixed. That fix gets no fourth review, and the pull request says so.
- If the author rejects every finding, the commit does not change. The next review still runs and sees the reasons.
- Minor findings alone never start a fix round. They are listed in the comment. When a fix round does run, the author answers every finding, including minor ones.

The result also carries the final product commit and two flags: **blocking findings remain** and **last fix not reviewed**. If either is set, coord does not merge.

The walk reads all accepted evidence, including evidence from a reviewer dropped later. If a drop to one agent has cleared the derived consensus decision, the walk starts at the first accepted final review's commit, so an accepted fix is not lost at finalization.

#### 3. State machine

- The three routes into R7.finalize from consensus (unanimous ballot, round-three ballot, follow-ups filed), and the matching route in **applyDerivedConsensus**, ask the progress function for the target. With the feature off they still return R7.finalize.
- One block handles both new steps. If progress names a different step or round, advance. If the agent already has this action, wait. Otherwise prepare it. It does not use the generic accepted-evidence check, because that ignores which commit was reviewed.
- The existing wait for a missing or stale consensus decision also covers the new steps.
- File-map amendments are not offered in R6.final-revise. The approved map, including amendments already approved, still applies through the existing revision check. A fix that needs another file is rejected with that reason, which the next reviewer and the pull request show.

#### 4. Inputs

R6.final-review binds:

- the current commit as kind **revision**, which already gives a worktree and the changed-path list from the issue base;
- the approved plan and amendments, using the same helpers as R5.compare;
- from round 2, the previous review (**final-review**) and the author's signal with its responses (**final-review-response**).

It binds no comparisons or ballots. The task text:

- names the issue to read, and gives the command for the full diff: git -C, the exported worktree, diff, the issue base SHA, HEAD. The clone's Git guard already allows a diff in another worktree;
- says to look for bugs anywhere, not to confirm earlier requests;
- says not to read this issue's other files under the code-review directory, because the author's branch and the reviewer's own clone still contain them.

R6.final-revise binds the current commit as **prior-revision** and the review as **final-review**. The existing single-parent, ancestry, scope-hash and file-map checks then apply unchanged.

R7.finalize binds the last accepted product commit as kind **consensus**. Final checks, check amendments, cleanup verification and publication already read that input, so they follow it. **finishHooks** currently prefers the consensus pin, and changes to use the bound input. Check proposals made in R6.final-revise are collected with the existing ones.

#### 5. Review and response formats

The review is published at the path the issue gives, under Findings and Verdict headings, with one line naming the reviewed commit. Each finding looks like this:

    ### F1 — blocking
    File: src/example.ts:42
    Rule: what must hold
    Failure: a concrete failure

With no findings, the section says "None." Validation rejects:

- a missing, repeated or wrong reviewed commit;
- a duplicate ID, or a severity other than blocking or minor;
- a missing or placeholder file and line, rule or failure;
- a section with neither findings nor "None."

A rejected review goes back through the existing correction path with the same action. Parsed findings are stored on the accepted submission, with limits of 50 findings and 2,000 characters per field.

The author's signal is a normal revision-ready artifact at its own path (final-revision-ready, agent, round) plus **responses**: finding ID, fixed or rejected, and a reason. Every finding needs exactly one response. "Fixed" requires a new product commit. If everything is rejected, the commit must be unchanged. Other revision steps reject the field.

#### 6. Fresh session, before the review is published

Agents reread their action file after finishing work, so the action must not exist until the new session does. When the machine asks for R6.final-review, the run loop first takes these steps, one stage per tick as needed:

1. **Check that a restart is safe.** The reviewer has no action, its last ready receipt matches its last accepted action (or its session is already fresh), no tool call is pending, and its current session ID is known. The pane must pass the existing gate (right program, not in copy mode, input on) and the existing vendor check for an empty composer, twice, using the existing recapture delay. A dead pane skips the idle, composer and known-session checks, because nothing can be running or typed in it.
2. **If it is not safe, wait.** Report the reason and the skip command through the existing deferral reporting, which does not repeat itself.
3. **Record the intent, then respawn.** Save the round, agent, a random token and the old session ID in the cursors immediately before the respawn, following the reservation pattern nudge already uses. The respawn uses **launchAgent** in the same pane. The same tmux batch stamps the token on the window after the respawn, so the stamp exists only if the respawn succeeded.
4. **Wait for a different, fresh session ID.** The existing lifecycle code retires the old ID when the new one arrives.
5. **Publish the action** and clear the intent in the same state change.

If coord stops at any point, the next start rereads this record:

| Found | Action |
| --- | --- |
| New session already reported | Publish; no respawn |
| Token stamped and pane alive | Keep waiting; no respawn |
| Token not stamped | Run the checks again and respawn with the same token |
| Pane dead | Respawn; nothing was in progress |
| Action already published | Normal recovery; the intent is gone, so no restart |

For R6.final-review only, sending requires a fresh session, a released hold, or a ready receipt for this same action. The last case lets a corrected review go back to the reviewer. A receipt for an earlier action does not count.

If a drop or restart-action clears a review in progress, the reviewer has no action and no intent, so it gets a new restart and a new session.

#### 7. Owner skip

**coord skip-final-review --issue N [--reason TEXT]** records the skip in the cursors and journal. It works while the reviewer is on hold: it retires the reviewer's current action, removes only that action's holds, and leaves a manual pause and other holds alone.

It means "no more reviews". If the author is already fixing findings, that fix finishes first, because its commits are already on the author's branch. The result is then reported as not reviewed. The command is refused for issues without this step, and once finalization has been accepted.

#### 8. Pull request, merge and comment

- Coord merges only if the policy says so and neither flag is set. One value controls the draft flag, the merge call, the journal entry and the status text. A blocked issue under coord-merged gets a draft pull request for the owner.
- A skip or a missing reviewer does not by itself block merging, because the issue names only the two flagged cases. Both are still stated in the status and comment.
- After the pull request exists, coord posts one comment: the outcome first, with a warning at the top if either flag is set, then each review with its commit, findings and the author's responses.
- A hidden marker holds the issue session identity. Coord lists the comments first and reuses a match, so a crash between posting and saving does not create a second comment.
- Comment status has its own record. A failure is logged and never changes publication. It is retried when coord runs on the completed issue, as post-completion hooks are today.
- Text is limited to 60,000 characters, below GitHub's limit, with a pointer to the review file and commit when shortened. Mentions in agent text are neutralized so the comment does not notify people.

#### 9. Drops

- Both steps join the lists of steps removed when the plan or implementation selection changes, and the list that preserves a third-round revision.
- Dropping the reviewer keeps its finished reviews. The next eligible agent takes the unfinished round.
- The author still cannot be dropped.

## Reuse and Scope

Reused as they are:

- `src/runLoop.ts`: selectedPlanInputs, amendmentScopeInputs, resolveChangeScope, inputFromSubmission, prepareAction, reissue, journalDeferral, the revision-CAS **mutate**, and the injected pull request functions.
- `src/tmux.ts`: launchAgent, recordPaneExits, inspectPane, injectionGate, capturePane, harnessPromptReadiness and the vendor composer checks.
- `src/agentLifecycle.ts`: applyLifecycleObservation, retiredSessionIds and freshSession. No new session tracking.
- `src/evidence.ts`: markdownSection, scanFences, isFilled, isFileSource, pinErrors, scopeErrors, proposalErrors, inputHashErrors and the revision branch.
- `src/finalization.ts`: verifyFinalization takes the authorized pin as a parameter and needs no change.
- `src/githubIssue.ts`: githubRepositoryFromOrigin, and the stable-key idea from followUpKey.
- `src/analytics.ts`: derivePhases already keeps rounds for every R6 step.
- `src/steps.ts`: roundForStep already keeps rounds for every R6 step. BUILD_DISCIPLINE_NOTE is reused in the fix task.
- `src/action.ts`: REVIEW_TESTS_RULE and ISSUE_TESTS_RULE.

Reused test support: **fixture**, **safetyFixture**, **seedPendingPublication** and **IDLE_PANE** in `test/support/runLoopFixture.ts`; the stub mirrors in `test/evidence.test.ts`; the real-tmux relaunch test in `test/tmux.test.ts`; the PTY test in `test/xtermDaemon.test.ts`; and the canary in `test/integration.test.ts`.

The one new source file, `src/finalReview.ts`, is justified because the state machine, run loop, owner controls, status report and analytics must all agree on the same progress and outcome. It cannot live in the run loop, which already imports the machine. Putting it in the machine would make the status report, owner controls and analytics import the state machine for reviewer choice and comment text. The review parser stays in `src/evidence.ts`, beside the private helpers it needs.

No new dependency, process, lock, queue or test file. **isProductStep** replaces repeated two-step comparisons only where R6.final-revise must behave the same. The amendment checks keep their explicit two-step comparison.

Out of scope, as in the issue: pushes to final branches, reacting to reviews on an open pull request, and more than one final reviewer. No version bump.

## Tests

Each case fails before the change. Real Git, tmux or PTYs are used only where noted.

| Existing file | Case |
| --- | --- |
| `test/machine.test.ts` | One table over progress and routing: clean, minor only, blocking then fix, all rejected, third fix finalizes without a fourth review, skipped, no reviewer, and feature off going straight to R7.finalize. Reviewer choice: default, default is the author, default inactive, CLI without session IDs, nobody left. |
| `test/evidence.test.ts` | Review: accepted; wrong commit; finding without file and line; finding without a failure; duplicate ID. Final revision: missing response; "fixed" without a new commit; all rejected on the unchanged commit accepted; path outside the approved map rejected. Uses the stub mirror. |
| `test/runLoop.inputs.test.ts` | Round 1 binds the commit, plan and amendments and no comparison or ballot. Round 2 adds the previous review and responses. Finalization binds the last accepted fix. |
| `test/action.test.ts` | Add both steps to the existing test-rule case. |
| `test/orderScaffold.test.ts` | The scaffolds show the review format, the base-to-commit diff command and one response per finding. |
| `test/agentLanguage.test.ts` | Seed the two new steps so the existing every-step scan covers them. |
| `test/runLoop.recovery.test.ts` | Stubbed tmux, a new loop per tick. A live idle reviewer is respawned once, nothing is published or sent before a different session ID, an old ready receipt does not authorize it, then one send. A draft or copy mode prevents the respawn and reports a wait. Stopping before the respawn, after it, and after publication never gives a second respawn or a second review. A corrected review is resent. Skipping while the reviewer is on hold leaves other holds in place. |
| `test/runLoop.decisions.test.ts` | Dropping the reviewer in round 2 keeps round 1 and picks the next eligible agent. |
| `test/runLoop.publication.test.ts` | One comment across a crash after posting. A failed comment leaves publication completed and is retried. With coord-merged, unresolved findings or an unreviewed last fix give a draft, no merge call and a warning at the top; a clean result still merges. |
| `test/tmux.test.ts` | Stubbed: stamp follows the respawn; stamped and alive is a no-op; a draft refuses. In the existing real-tmux relaunch test, restart a live pane: same pane ID, different process, old log kept. |
| `test/xtermDaemon.test.ts` | In the existing PTY test, restart one pane: the browser socket stays open and accepts input. |
| `test/state.test.ts` | Start and cursor files without the new fields still parse. |
| `test/githubIssue.test.ts` | Existing marker is reused; long text is shortened; mentions are neutralized. |
| `test/issueReport.test.ts` | Reviewer, round, wait reason, skip command, outcome and blocked-merge text. |
| `test/analytics.test.ts` | Time, findings, fixed and rejected counts by reviewer; unchanged report for old journals. |
| `test/cli.test.ts` | Start saves the reviewer for consensus only. The skip command records its reason and refuses an issue without the step. |
| `test/install.configuration.test.ts` | Reinstall keeps the setting, in the existing saved-settings case. |
| `test/integration.test.ts` | Extend the canary with real Git. Antigravity has been dropped, so Claude reviews. Review 1 blocks, the author fixes, review 2 is clean, and finalization accepts cleanup on top of the fix commit. A stubbed terminal reports the new sessions. |

The shared fixture gains one helper that seeds a two-agent consensus issue at the final review and reuses the stubbed terminal from **safetyFixture**.

Commands for the implementer, running each changed test file in full:

    pnpm lint
    pnpm typecheck
    pnpm exec vitest run --config vitest.config.ts <changed fast test files>
    pnpm exec vitest run --config vitest.system.config.ts test/cli.test.ts test/install.configuration.test.ts
    pnpm exec vitest run --config vitest.e2e.config.ts test/integration.test.ts

Not covered by automated tests: real Codex, Claude and Antigravity CLIs reporting a new session after a restart.

## Alternatives Rejected

- **Extend R6.revise beyond round three.** Three rounds is fixed in the schemas, the consensus decision and the follow-up receipt, and the issue wants a separate limit.
- **Store the current step and outcome of the final review.** Stored progress could disagree with accepted evidence after a drop or crash. Only facts that evidence cannot show are stored: the restart intent, the skip and the comment status.
- **Clear the conversation by typing a command.** It differs by vendor, can hit an owner's draft, and leaves the same process running.
- **Open a new window for the reviewer.** The browser view checks the pane ID and would disconnect. The issue also forbids it.
- **Publish the action, then restart.** The old session rereads its action file and could start the review.
- **Use a ready receipt or elapsed time as proof of a new session.** Neither shows that the session changed.
- **Finalize after a third blocking review without a fix round.** That would open a pull request with a known bug the author never got to answer.
- **Offer file-map amendments during a final fix.** This needs a vote by every agent and changes to amendment recovery, which the issue does not ask for.
- **Put the reviews in the pull request body.** The issue asks for a comment, and a formatting failure would then block publication.
- **Export the full diff as a new file.** The bound worktree already gives the reviewer the same diff.

## Risks and Mitigations

- **A CLI may not report its new session until its first prompt.** I found no confirmation of Codex's exact timing. The review would then wait. It is never sent on a guess: the wait is shown with the skip command, and Claude and Antigravity are unaffected by a Codex delay.
- **The owner starts typing just before the respawn.** Two composer checks and a final pane check narrow the gap to about the same as today's delivery, but cannot remove it.
- **The owner uses the fresh session before the review is sent.** The session is no longer fresh, so coord waits. The existing restart-action command starts another fresh session.
- **The reviewer hits quota or stops responding.** The existing holds apply, and skip works while held.
- **The reviewer reads earlier comparisons anyway.** They remain on agent branches. The action does not bind them and says not to read them, but this is an instruction, not a block.
- **A real bug needs a file outside the approved map.** The author rejects the finding with that reason. It stays visible, and coord does not merge if the finding still blocks at the limit.
- **Finalization uses the wrong commit after a fix.** Every consumer reads the one bound input. The input and canary tests check it.
- **Composer checks change while being shared.** The code moves without logic changes, and the existing nudge tests must pass unmodified.
- **Running issues.** All new fields are optional, and an absent reviewer turns the feature off. The existing consensus fixtures set no reviewer and must pass unmodified.
- **A comment fails after the issue completes.** Publication stays complete, the status shows the failure, and running coord on the issue again retries it.

## Conclusion

The change adds two steps, one pure module and one terminal operation, and reuses the existing evidence, revision, delivery, finalization and recovery code. The restart is recorded before it happens and proved by a different session ID before the review exists, so a coord restart cannot lose or repeat a review. Solo and reviewed issues, and issues already running, behave as they do today.
