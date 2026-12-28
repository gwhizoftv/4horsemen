# Issue 343 · Fresh review before PR publication

Give one independent reviewer the entire product change after consensus and any follow-up filings. Keep the winner responsible for the code through cleanup. The review can change the commit authorized for cleanup without rewriting what the voters approved.

## Exact File List to be changed or deleted

Change only the following existing files. Delete none.

| Files | Responsibility |
| --- | --- |
| `src/state.ts`, `src/setupWorkspace.ts`, `src/cli.ts` | Declare, preserve and freeze reviewer preference. Persist review progress, accepted evidence and comment status. Expose skip, recovery guidance and analytics. |
| `src/steps.ts`, `src/machine.ts`, `src/runLoop.ts`, `src/ownerControls.ts` | Add the two Git orders, transitions, terminal effects, input and pin derivation, recovery, checks and publication. |
| `src/terminal.ts`, `src/tmux.ts`, `src/agentLifecycle.ts` | Inspect and restart only a demonstrably idle reviewer in place. Correlate the new session and retire stale readiness. |
| `src/mirror.ts`, `src/materializedInputs.ts` | Export the complete product patch, issue snapshot and selected documents. |
| `src/action.ts`, `src/orderScaffold.ts`, `src/agentLanguage.ts`, `templates/product/AGENTS.protocol.md` | Render the contracts, correction instructions, verification rules and agent-facing subjects. |
| `src/protocol.ts`, `src/evidence.ts`, `src/hookPolicy.ts` | Validate the review and response, enforce revision scope and recognize product pushes on the winner's branch. |
| `src/githubIssue.ts`, `src/issueReport.ts`, `src/analytics.ts` | Publish the review record, report the effective merge policy and measure outcomes. |
| `README.md`, `docs/coord-driver.md`, `docs/analytics.md` | Update the workflow, setting, operator recovery, PR policy and reporting definitions. |
| `test/cli.test.ts`, `test/machine.test.ts`, `test/runLoop.decisions.test.ts` | Start, routing, recovery and owner controls. |
| `test/agentLanguage.test.ts`, `test/action.test.ts`, `test/orderScaffold.test.ts`, `test/evidence.test.ts` | Exhaustive order contracts and rejection cases. |
| `test/tmux.test.ts`, `test/xtermDaemon.test.ts`, `test/integration.test.ts` | Pane safety, live browser input and the existing Git workflow. |
| `test/runLoop.verification.test.ts`, `test/runLoop.publication.test.ts`, `test/analytics.test.ts` | Fix verification, publication recovery and attribution. |

## Exact file list to be created

- `src/finalReview.ts` will hold the pure reviewer selection, review history traversal, next decision and merge eligibility rules. The machine, run loop, owner controls and report need the same answer from persisted evidence. Keeping those rules together avoids importing the effectful run loop into the machine or embedding a second workflow in publication. Use type-only state imports where possible. No new dependency, test harness or service.

## Reuse and Scope

Reuse the consensus and follow-up tests with `consensusBatch` and `terminalFixture`, the CLI's `setup` and `fakeLoop`, and the evidence tests' `order` and `mirror` stubs. Use `fixture`, `actionIdFor` and `seedPendingPublication` from `test/support/runLoopFixture.ts`, `runnerWithPrompt` for scripted pane checks, and `gateFixture` for candidate verification. Extend the existing browser PTY test and the four-agent canary's `currentOrder`, `commitAndPush` and `submit` flow where real process or Git identity matters.

### Entry and authority

1. Add optional `finalReviewer` using `agentIdSchema` to both workspace declaration and coordinator config. Carry the saved or explicitly declared value through `buildWorkspaceConfig`. In CLI `startIssue` freeze the preference (default `antigravity`) and the existing ordered roster for new consensus runs. Leave the field optional **without a read-time default** in format-4 `StartState`. Absent means the old workflow throughout recovery. Solo and reviewed runs retain their current sequences.
2. Register `R6.final-review` and `R6.final-fix` with distinct evidence IDs, subjects, paths and status labels. Use the existing consensus gate, `roundForStep`, step schema, global order and consensus sequence. Give these orders their own round number 1–3, independent of `maxRevisionRounds`. They have exactly one participant each. Never use the fallback to the first participant in `participantsForStep` for a missing reviewer or winner.
3. Share the post-consensus decision between `decide` (including recovery after persistence) and `applyDerivedConsensus`. Keep the published ballot and exact follow-up receipt prerequisites. Route unanimous conclusions and completed `R6.follow-up` through the same review entry. Guard single-survivor normalization and any direct advance to `R7.finalize` so an enabled run with no eligible peer records a skip even when it degrades to solo. Do not change how the existing product authority is determined in that case.
4. Resolve the actual reviewer once the winner is known. Use the saved preference if active and independent, otherwise scan the saved roster cyclically after that seat, starting at the front if absent, filtering by active membership and excluding the winning reviser by seat. Freeze that choice for the loop. Record an explicit skip if none qualifies. Preserve the original consensus citation, follow-ups and chosen author. Verify the consensus revision against its accepted submission, then follow only consecutive accepted review/response pairs with matching issue, author, round, review citation and input pin. Stop on missing or inconsistent authority. Never pick an arbitrary latest submission.

### Durable transitions

Use optional strict cursor state for the original product citation, reviewer, current restart attempt and terminal outcome. Keep the actual review and response records on `AcceptedSubmission`, flowing through `EvidenceObservation`, `MachineDecision` and `accept`. Retain the validated document text, parsed findings, responses, pins and submission identities for publication after cleanup. Use existing state revision checks, journal event IDs, durable retirements and normal accepted-step checks. A correction retries the same assignment and consumes no review round.

| Accepted evidence | Next action |
| --- | --- |
| No blockers, including only minor findings | Finalize the reviewed pin. Include every minor in the comment. |
| Any blocker in rounds 1–3 | Send the bound review directly to the winner for a response to every ID, including any minors. |
| Response in round 1 or 2 | Order another fresh whole-change review of the resulting pin. Even an all-rejected response gets independent reconsideration at the same pin. |
| Response in round 3 | Finalize the last accepted product. Flag remaining objections and any unreviewed changes. Never order a fourth review. |
| Owner skip or no reviewer | Record reason and latest authorized pin. Preserve all earlier reports and responses. Never treat a skip as approval. |

Use `mutateCursorsState` for `coord skip-final-review --issue N`, available while awaiting the reviewer, including a reviewer hold. Reject stale requests, completed work and attempts to bypass outstanding author work or filing. Fence the current assignment, retire its action and receipts, release only its holds and safety state, preserve manual pause and unrelated holds, journal the skip and let the machine advance. Use normal pause, resource monitoring, watchdog, hold and resume controls for quota or lack of progress. Report the specific wait and recovery commands in logs and `renderIssueReport`.

Keep the existing ban on dropping the reviser. Extend drop/reset and restart-action handling to both orders. Preserve the sealed third-round decision's reduced-roster republication and reuse accepted work when its authority survives. If earlier selection is invalidated, retire dependent work before rederiving. Keep the same reviewer after the first accepted review. If that reviewer leaves, finish any owed response and record a skip when a further review is due. Before the first review, reselect an eligible peer if necessary. Never carry a restart authorization across assignments, revive retired work, or silently discard a checked cleanup or PR URL on a late drop.

### Restart before exposing the order

- Reserve one review UUID in the cursor **before** the terminal effect. Use an idle, unpublished assignment with action safety for holds. Handle it separately in `runTick` before ordinary completion processing. Retire the previous files first. Until fresh identity is established there is no readable review action for automatic reread, pull delivery, `coord next` or an owner reminder. Reconcile a prior acceptance whose lifecycle completion was interrupted using its exact accepted action ID.
- Add a narrow optional capability on `TerminalAdapter` implemented by `TmuxController`. Require a known current session, no unfinished previous cursor or lifecycle action, no pending tools or reserved send, and positive idle evidence (completed turn and matching ready, or an unused fresh session). Use a dedicated completed-action check since `hookIdleSince` expects an already ordered action. Use `injectionGate`, verified vendor foreground, `harnessPromptReadiness`, busy/dialog checks and the strict vendor composer parsers including `ruledComposer` and `composerLineEmpty`. Recapture and recheck authority, lifecycle and pane immediately before replacement. A draft, multiline text, copy mode, disabled input, busy turn or uncertain screen must defer with a reason. No send-time overrides or pending-prompt exceptions apply to killing a process.
- Persist the old session ID, window/pane IDs and pane PID with the attempt before launching. Reuse `resolveAgentLauncher` and the live-pane portion of `launchAgent` with a fresh log, current launch environment and one `respawn-pane -k` targeting that pane. Keep the old log and existing clients. Use a tmux-side conditional on the original pane and PID with a round-specific launch token recorded in the same command sequence. No placeholder is needed for a live pane. Preserve ordinary dead-pane recovery and avoid a competing relaunch from `restoreTerminals`.
- After a crash, reconcile the intent against the pane token, process and lifecycle before doing anything destructive. Only a still-proven original process may retry the guarded launch. A changed process waits for identity, and ambiguous or unavailable observations use the existing unobservable or harness-gone hold. Never substitute elapsed time, a PID or a ready receipt for a different, nonempty session ID established by `applyLifecycleObservation` (including Antigravity status). Ignore stale receipts on disk and in lifecycle state, including late writes. Require the original session retired, the replacement fresh and the intended pane still live. Missing identity support must surface a recoverable hold and skip option.
- Save the confirmed identity before writing the action. Publish with the reserved UUID and stable inputs so a crash across file write and cursor update resumes the same order. Fence `maybeLifecycleNudge`, initial sends, hold release, correction, watchdog and owner reminder paths by that identity, rechecking before keys. Only the first delivery requires unused freshness. Corrections within the same review use the ordinary ready rules in that confirmed session. Resume an in-progress review or pending completion without respawning, losing evidence or recharging an already reserved send. A new review round always requires a new handshake.

### Inputs and validation

Use `deriveBoundInputs`, `selectedPlanInputs`, approved amendment requests and the exact current product pin. Supply the frozen issue via `readGitHubIssueSnapshot` and render a path to its copy. Have `BareMirror` produce a byte-preserving full baseline-to-pin patch with binary data, full object IDs, no external diff or text conversion, excluding only current-issue coordination trees. Include all product paths regardless of the advisory changed-path cap. Use a dedicated review-target kind to avoid exporting a whole tree containing earlier comparisons. Include the approved amendment details without ballot texts. Exclude comparisons and earlier voting material from the order, manifest and patch. From round two include exactly the preceding final review and its author's response at their submission SHAs, separate from the product pin.

Extend `materializeBoundInputs` using contained, read-only, digest-checked files with identity covering baseline, target, snapshot and documents. Share preparation across initial, refreshed and corrected orders. If required material is unavailable, report and retry without delivering a partial review. Keep pure `buildOrder` usable for evidence reconstruction. Ask for bugs anywhere in the change and apply `REVIEW_TESTS_RULE` from #329. Fixes get the revision test rule and build discipline.

- Require `.code-reviews/issue-<n>/final-review-<agent>-round-<k>.md`. Render exact action, round, input hash and reviewed SHA fields, then `## Findings` and `## Verdict`. Define one parseable entry per unique ID with severity `blocking` or `minor`, repository file and positive line, labeled nonblank rule and concrete failure in order. Allow explicit `None`. Require a verdict consistent with the blockers. Parse all entries using the existing Markdown fence handling. Reject missing, duplicate, contradictory, placeholder or malformed content and wrong pins through normal correction.
- Use `.signals/issue-<n>/final-fix-ready-<agent>-round-<k>.json` and a distinct strict version-1 artifact based on `revisionReadyArtifactSchema`, adding action ID, review submission SHA and exactly one `fixed` or `rejected` disposition with a nonblank explanation per finding. Bind the review document and a single `prior-revision` product input. In `evaluateEvidence` share common, input hash, round, scope, proposal, `pinErrors`, ancestry and approved-path checks with ordinary revisions. Require an actual product delta for a claimed fix and the unchanged pin for all-rejected responses. Keep the signal separate from product work. Validate reachability and read regular blobs from the correct branches. Reject missing, extra or repeated IDs and stale evidence.
- Treat fixes as revision work throughout approved path resolution, exact amendment paths, scope hash, amendment request/ballot/resume, product-push handling, candidate verification and check proposal carry-forward. Preserve the same fix round and sole parent through amendment interruption. Bind proposals by actual product lineage across the two independent counters. Keep ordinary branch ownership and all existing checks.

### Cleanup, publication and measurement

Bind the resolved product pin as the single `consensus` input for cleanup. Compare the legacy `consensusSha` field specifically with that input, never a proposal SHA. Use it consistently in `verifyFinalization`, check adoption, final retry, publication and post-completion authorization. Preserve deletion-only cleanup and final verification at the cleanup SHA, classified from the frozen baseline. A failed check still prevents publication.

Derive one effective merge decision for PR creation, retries, actual merge, journal and status. Unresolved blockers or a last fix without a subsequent clean review require a draft and owner merge even under `coord-merged`. Show these warnings first in the comment and in the PR body, including IDs, reasons and pins. Explicitly label skips in status and the PR. A skip before any findings or fixes retains the configured policy. Preserve `Closes #N`, evidence links and follow-up details.

After opening or reusing the PR and before merging, save its URL and publish one chronological comment containing all validated reviews and dispositions, including minors. Use the account-bound `githubRunner`, the known repository and PR number, and a stable hidden marker derived from issue session and final SHA. Serialize reconciliation with the existing token lock helpers. Check all comment pages for the marker from the publishing account before posting. Reuse a matching comment after a lost response or process restart. Refuse a blind post on lookup failure. Store the comment ID or warning independently of PR success. Retry a failed comment on publication retry or a later run of the completed issue, without reopening or remerging. Keep slow effects outside cursor locks and recheck authority around them.

Give review transitions and successful evidence journal entries stable event IDs for replay. Reuse `derivePhases` for elapsed review and fix intervals, including restart waits. Attribute accepted findings and matched responses by reviewer, round, review SHA and finding ID. Show fixed, rejected and unanswered counts separately, plus skipped or incomplete states. Share the summary between single-issue `buildAnalytics` / `renderAnalytics` and completed-run aggregation. Preserve legacy reports and election denominators.

## Tests

Extend the listed tests in place. The implementation should run each changed file in full with the commands below.

1. In `test/cli.test.ts` use the existing setup and fake loop for default, override, saved preference after config edits and a held skip. In `test/machine.test.ts` extend the consensus batch and follow-up cases for both entry paths, author exclusion, inactive fallback, no peer, legacy/profile bypass, minor-only exit, rejection-only reconsideration and the independent three-review cap.
2. In `test/runLoop.decisions.test.ts` reuse the terminal decision fixture and recreate the loop between ticks. Cover interruption before and after relaunch, old ready and same-ID status, fresh status, action publication, correction and acceptance, hold/release and late drop. Assert no early file or send, one launch per round and no duplicate acceptance. In `test/tmux.test.ts` reuse the scripted runner and composer captures for busy, draft appearing on recapture, and safe same-pane relaunch with separate logs. Extend the real PTY case in `test/xtermDaemon.test.ts` to send input over the same verified browser socket after the pane PID changes while pane and window IDs stay fixed. Report platform skips explicitly.
3. Extend the existing exhaustive expectations in `test/agentLanguage.test.ts`, `test/action.test.ts` and `test/orderScaffold.test.ts` for both orders, unique subjects, exact scaffolds and test limits. In `test/evidence.test.ts` use the order and mirror stubs for malformed reviews, mismatched pins, incomplete or unjustified responses, false fixes, ancestry and scope violations.
4. Extend the four-agent canary in `test/integration.test.ts` where Antigravity is already dropped. Simulate lifecycle and terminal observations, keep real Git and use the existing submit helpers. Inspect the exported issue, patch and amendments for completeness and absence of comparison/ballot content. Drive blocker → winner fix plus reasoned rejection → fresh review → cleanup. Verify original consensus provenance, previous responses, final checked tree and PR head. In `test/runLoop.verification.test.ts` extend the candidate failure case with a fix pin and confirm failure prevents acceptance.
5. In `test/runLoop.publication.test.ts` reuse pending publication and fake GitHub effects. Exercise normal merge, capped rejection, unreviewed last fix, skip, failed comment and remote success before local persistence. Assert one comment, correct warnings and status, no forbidden merge on retry and retained finalization. In `test/analytics.test.ts` use deterministic journal times with replay and different reviewers to verify durations, attribution and no double counting.

```sh
pnpm exec vitest run --config vitest.config.ts test/machine.test.ts test/runLoop.decisions.test.ts test/tmux.test.ts test/xtermDaemon.test.ts test/agentLanguage.test.ts test/action.test.ts test/orderScaffold.test.ts test/evidence.test.ts test/runLoop.verification.test.ts test/runLoop.publication.test.ts test/analytics.test.ts
pnpm exec vitest run --config vitest.system.config.ts test/cli.test.ts
pnpm exec vitest run --config vitest.e2e.config.ts test/integration.test.ts
pnpm typecheck
```

## Alternatives Rejected

Another consensus ballot would reuse the same conversation and consume the wrong round budget. Opening a PR early would require a second publication workflow and permissions on the coordinator's final branch. A new terminal would sever the owner's existing view. Reusing the capped path list would omit the actual edits.

## Risks and Mitigations

- A receipt can arrive while the old process is shutting down. Check the confirmed session at publication and delivery, independently of receipt timing. If a harness cannot prove identity or idleness, explain the hold and offer recovery or skip.
- Crashes can separate a remote effect from a cursor write. Reconcile the observed process and comment identity before repeating either effect. Report an unreadable or oversized comment without losing the PR or weakening merge restrictions.
- Votes certify the original product. Preserve that history and validate the complete chain to the cleanup parent. Treat an unconfirmed fix or disputed blocker as requiring owner review at the limit.

## Conclusion

New consensus runs get up to three independent reviews before cleanup. The winner works on its existing issue branch. The owner can see what changed, what remains disputed, what was skipped and how much time the reviews took. Existing issues and other profiles retain their current workflow.
