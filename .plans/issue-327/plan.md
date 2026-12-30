# Issue 327 — Show each agent’s step and the issue round in the browser

## Exact File List to be changed or deleted

- `src/issueReport.ts` — define short labels beside the existing stage titles and format the issue heading suffix.
- `src/agentLifecycle.ts` — keep the identity needed to attribute tool activity and turn endings.
- `src/ownerAttention.ts` — project the agent’s step, state, stop reason and alerts, and include the heading in each snapshot.
- `src/tmux.ts` — tighten only the limit-message check in the owner pane observer.
- `templates/xterm/client.js` — render the heading, chips, attention list, title, icon and notifications.
- `templates/xterm/client.css` — keep the heading on one line and style the updated states.
- `test/agentLifecycle.test.ts` — extend session replacement and turn evidence coverage.
- `test/ownerAttention.test.ts` — exercise the projection and live screen evidence.
- `test/xtermDaemon.test.ts` — exercise browser updates and alert episodes.
- `docs/coord-driver.md` — update “Browser views and attention” with the labels, evidence limits, round versus pass, manual behavior and notification rules.

No deletions.

## Exact file list to be created

None. The existing observer, report module, assets and fixtures cover the change.

## Reuse and Scope

### Keep the two cursors separate

Beside `stageNames`, add a literal map checked with `as const satisfies Record<WorkflowStepId, string>`. Derive the short label type from it. Use the agent’s own `stepId` for its tab.

| Label | Steps |
| --- | --- |
| plan | R1.join, R2.plan, R3.plan-revise |
| plan review | R3.review, R3.plan-ballot, R3.plan-verify, R4.amend-ballot |
| coding | R4.implement, R6.revise, R6.final-fix |
| code review | R5.compare, R5.compare-ballot, R6.ballot, R6.final-review |
| finishing | R6.follow-up, R7.finalize |

Have `ownerSnapshot` derive one optional heading suffix from its existing `readCursorsState` result. Check `completed` first for `finished`. Otherwise take the digits between R and the dot in `issueCursor.stepId`, look up `stageNames[stepId]` and append ` (pass N)` only for `issueCursor.round >= 2`. For example, `Round 3: revising the plan (pass 2)`. The daemon already spreads the snapshot every two seconds. Its separate `finished` report can bypass the snapshot entirely.

### Prove progress and stops

`applyLifecycleObservation` rejects foreign tool callbacks after binding, but replacement preserves `toolActivity.at` and resets the unfinished action to ordered with its original `orderedAt`. An old tool can therefore look current. Also, a plain Stop currently loses its turn ID. Keep two optional fields on `AgentLifecycleEntry`. Record `toolSessionId` with each tool timestamp and `lastEventTurnId` with each lifecycle event, clearing the respective identity when omitted. Leave older records readable, the strict nested tool shape intact and all sequence, pending, delivery, ready, deduplication and hook receipt rules in place. Unattributed tools cannot prove work. No changes to hook installation or payloads.

In `projectOwner`, retain the active roster, current action ID **and digest**, non-retired session and matching hold checks. Allow a null action session for unsent work. Require an identified current entry session matching the recorded tool session. Use `orderedAt` as the assignment boundary. A tool strictly later than assignment and the current session’s last stop or failure establishes work even with `delivery === "ordered"`. Keep accepted prompts and visible busy evidence. Newer prompts or tools supersede older stops, interrupts and quiet reports. A permission callback alone proves neither a stop nor a live menu.

Use the lifecycle Stop, failure, session end, retained `idleEvidence.turnEndedAt` and the validated interrupt from `currentDisplayEvent` only for unfinished current work. Reject pre-assignment events, conflicting known turns and old sessions. An end of the previous turn after a new order alone cannot stop an undelivered step. Require delivery or evidence of pickup such as a same-session tool after ordering and before the end. Use `lastFailure` only for the matching episode, including session, turn where known, action and time. For reread work a failure can be advisory (`actionId: null`). Only associate it for display when the current StopFailure and post-order pickup establish the connection. Keep the coordinator’s hold authority unchanged.

### Project state and alerts independently

Extend `OwnerSample` with a nullable step and optional typed stop cause and exact reset instant. Use distinct `OwnerStatus` values for the following states. Retain `reasons` and `cleared` as separate episode keys, including simultaneous alerts.

1. Unreadable issue data gives `no data`. Manual mode has no step, shows `working` only on visible busy evidence and otherwise has an empty chip unless alerted.
2. Preserve gone, live permission/trust and `ownerDecision` alerts. Use the existing allowance episode key internally and display `usage limit` everywhere. Normal alerts precede the step, e.g. `blocked-permission · coding`. Gone wins for an exited agent.
3. A verifying cursor gives `<step> · checking` even after Stop, ready, a limit indication or a wait. Suppress stop and stall diagnoses through verification. Independent live alerts still take priority. On acceptance reuse the waiting-peer and last-accepted ID path, matching workflow completion or current ready receipt, and ordinary idle/complete cursors for `idle`. Ignore a ready receipt predating the current order, even for a reused action ID. Preserve the bound-resource uncertainty guard on idle and allowance clearance, including missing, pending and failed reads. Fall back to the known step when evidence is insufficient. Leave an unassigned tab neutral if it has no label or positive idle evidence.
4. Only an applicable end/interrupt without newer progress or an active provider limit message can show `<step> · stopped`, and only without busy evidence or checking. Append a known reason after the colon. A quota hold by itself can alert but cannot prove a turn ended. Fresh progress returns to the step alone. Otherwise use `on hold` for a matching delivery hold, `quiet` for an unsuperseded `waitReportedAt`, then `not started` for a matched, still unsent order without pickup. Injection counts as delivery. Typing, unavailable pane classification, missing quota or lifecycle mismatch alone leave the step visible.

Use `ResourceEvidence` already produced by `classifyClaudeFailure` and `assessCodexLimits`. Map Claude billing, auth-account, context-overflow, throttled and transport to `billing`, `signed out`, `context full`, `rate limited` and `server error`. Only the interrupt callback gives `interrupted`. Missing, unrelated, expired or unclassified causes leave a bare stop.

For Claude use the classifier’s fresh same-session 100% window plus rate_limit confirmation, or its reported model-family limit without a time. For Codex require the configured binding and current confirmed reached-limit hold. Retain existing confirmed Codex spend exhaustion as an allowance alert without a reset. Respect expiry of the blocking windows. Use only the matching future provider `resetsAt` (exact confidence on holds), formatted with date, time and zone. Never derive a time from screen text, a retry schedule or an unrelated window. A live message alone gives `usage limit`. Combine screen and resource proof into one alert, rendered once as `coding · stopped: usage limit, resets <time>` when stopped. Other stop reasons are informational.

Refine `ownerPaneFacts` in place. Use its ANSI-stripped, unframed, fence-aware tail and match complete active provider lines with known decorations and continuations. Check wording against actual vendor captures where available, including the Claude family and automatic-wait forms in `test/tmux.test.ts` and Codex’s boxed error in the owner tests. Reject quoted examples, code, explanations starting with the same words, superseded messages and reset/resumed notices. Keep the clipped-fence case and existing permission controls. Leave `paneHasBusyIndicator`, prompt readiness, delivery, status lines and tmux names alone.

### Render each update

Set `#title` inside `render()`, including early returns. Keep `Manual` and the base issue title separate from the suffix. Use `finished` on a connected completion report including reload. Suppress all suffixes on unavailable, disconnected or revoked pages, retaining the existing report and closed-page behavior. Make the heading shrinkable, single-line and ellipsized in the current flex header, keeping controls and terminal height at normal widths.

Start chips without an unknown placeholder. A lost feed or unavailable snapshot gives `no data`. Preserve an intentionally empty manual status, Coord, left issue, closed and reconnecting behavior. Use the existing urgent map, question deduplication, session storage, seeding and positive clearance rules. Show reason-specific non-alert entries only for stopped, quiet, on hold and no data. Include their labels in the list signature so a reason change repaints. Preserve numeric title and orange icon priority over `(?)` and the gray icon. Count and notify each usage episode once, with no duplicate gray entry. Keep round text out of the browser tab title. No new dependencies, provider calls, polling, commands or workflow changes.

## Tests

- In `test/agentLifecycle.test.ts`, extend the existing tool and replacement cases to show that a newer-than-order tool retains its original identity across replacement, an anonymous tool lacks attribution, and a Stop retains its turn. Keep the legacy-load and pending-count assertions.
- In `test/ownerAttention.test.ts`, adapt the existing permission, quota, accepted-peer and stall tests. Reuse `safetyFixture`, its clock, `applyLifecycleObservation`, `recordDisplayEvent`, `IDLE_PANE` and the existing fake mirror. Walk an ordered Claude step through no pickup, foreign/old/equal timestamps, real reread, wait, stop, resume, verification, changed digest and resumed work. Include busy suppression, holds, interrupt, owner typing, missing data and empty manual state. Table-test classified failures and exact, expired, missing and wrong-session resets with the existing parsers and fixed time. Pair active limit lines with prose, fenced, reset and stale negatives.
- In `test/xtermDaemon.test.ts`, feed the existing `createBrowserPage` and fake sockets a real `ownerSnapshot` from `fixture` with a stubbed tmux runner. Change the issue cursor independently of the agent, check first/repeated passes and the separate finished report, then loss, suspension, reconnection and closure. Extend the hidden-tab notification test for alert-first text, one usage alert across redraws, gray-only reasons, checking and not-started neutrality, and no visible unknown. Verify manual, dropped and reconnecting chips.

During implementation run `pnpm typecheck` and `pnpm test:fast test/agentLifecycle.test.ts test/ownerAttention.test.ts test/xtermDaemon.test.ts` in full. Check a normal-width browser before and after the longest heading at a fixed viewport and font, comparing header height and terminal rows. The simulated DOM cannot measure layout. No new Git repositories, live quota calls or full-suite run are needed.

## Alternatives Rejected

Parsing Claude spinners would miss hook-confirmed work and couple display to delivery heuristics. Inferring stops from quiet time or quota holds would mislabel running agents. Repeating the stage table in JavaScript would let heading text drift from reports.

## Risks and Mitigations

Cursor and lifecycle reads can straddle reassignment. Use workflow state for checking and the step, discard mismatched diagnostics and let the next poll reconcile. Treat stale evidence as insufficient to clear an alert. Keep display text separate from episode identity so changing a step or reset time cannot notify twice.

## Conclusion

The owner sees each agent’s assignment and the issue’s round at a glance. Only supported evidence explains a stop, and ordinary coordinator checks stay out of the attention list.
