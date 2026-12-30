# Plan: show each agent's step in the browser tabs (issue 327)

The server decides each agent's state from records coord already keeps, and the page only words it. No new
hook, poll, stored field or alert type is needed.

## Exact File List to be changed or deleted

Nothing is deleted.

| File | Change |
| --- | --- |
| `src/issueReport.ts` | Add the short step labels beside the stage names, and a function that words the page heading. |
| `src/ownerAttention.ts` | Return the step, state and stop reason instead of "unknown". Add the heading to each update. |
| `src/tmux.ts` | In ownerPaneFacts only: match a limit message as a whole line, ignore one that newer output has replaced, and recognise the Antigravity and Codex messages missed today. Drop the "waiting" fact, which nothing would read. |
| `src/agentLifecycle.ts` | One line: a new session starts with no tool activity time. |
| `templates/xterm/client.js` | Word the tab, header list, title, icon and heading from the update. |
| `templates/xterm/client.css` | Keep the heading on one line. Rename the "unknown" class. |
| `docs/coord-driver.md` | Rewrite the status paragraphs in "Browser views and attention". |
| `test/ownerAttention.test.ts` | State, reason and limit-message cases. |
| `test/issueReport.test.ts` | Heading wording. |
| `test/agentLifecycle.test.ts` | Extend the tool-call case with a replaced session. |
| `test/xtermDaemon.test.ts` | Page wording, header list and heading, using the existing fake browser. |

## Exact file list to be created

None. Every change fits an existing module or test file.

## Reuse and Scope

**Reused as they are**

- `stageNames` and its `Record<WorkflowStepId, string>` type in `src/issueReport.ts`. The new `stepLabels` uses the same type, so a new step without a label fails the type check.
- `roundForStep` in `src/steps.ts`, which already says which steps repeat. A leftover round on `R4.implement` therefore never shows as a pass.
- `ownerDecision`, `currentDisplayEvent`, `existingLifecycle` and `readCursorsState`, already used by `ownerSnapshot`.
- The lifecycle entry's `toolActivity`, `sessionId`, `lastEvent`, `idleEvidence.turnEndedAt`, `ready`, `lastFailure`, `action.orderedAt`, `action.injectedAt`, `action.waitReportedAt` and `action.watch`.
- `lastFailure.evidence.failureClass` from `classifyClaudeFailure` in `src/resourceEvidence.ts`. It already requires a reading under five minutes old, at 100%, for the same session before it confirms a usage limit.
- `agentRuntimePaths(...).complete`, the marker file the run loop itself reads as a submission.
- Test fixtures: `safetyFixture`, `fixture`, `IDLE_PANE`, `applyLifecycleObservation`, a `TmuxController` with a fake runner, and `createBrowserPage`. None needs a real repository, tmux server or browser.

**Left alone**

- `src/xtermDaemon.ts` already forwards every snapshot field, sends an empty snapshot when issue state cannot be read, and polls every two seconds.
- `claudeUsageWait` and `paneHasBusyIndicator` in `src/tmux.ts`, which decide when typing is safe.
- `src/runLoop.ts`, holds, quota reads, the tmux status bar and window names.
- The internal alert key `out-of-allowance`. Only its wording changes, so alerts already seen in an open page are not raised again.

**New code, and why**

- `stepLabels` and `roundHeading(cursors)` in `src/issueReport.ts`: the issue asks for the labels to sit beside `stageNames`, which is private to that file.
- No new file, dependency or stored field.

## Design

### What coord records today

I checked these against the current build, saved terminal logs and the installed CLIs (Claude 2.1.358, Codex 0.180.0):

- Replacing session A with session B keeps A's tool activity time. The new working rule would credit it to B, hence the one-line lifecycle change. Tool events from a session that is not current are already ignored.
- After an Antigravity turn ends, the next status render overwrites the last event, but the separate turn-ended time survives. Stop detection must read both.
- A failure on a step found by rereading the action file is stored without an action ID, because the step was never "accepted". Matching on action ID alone would lose the reason in exactly the case the issue describes.
- Limit matching has false positives: "● Usage limit reached is the text Claude prints" and an old message above a resumed turn both match.
- It also misses real messages: Antigravity's "Quota limit reached  (Google AI Pro)" menu, seen in the logs of issues 313 and 337, and Codex's "Your workspace is out of credits".
- The run loop checks submissions one after another. While it spends minutes on one agent's check, another agent's finished submission waits unread with its cursor still "ordered", and would look stopped.

### Terms

- **Assigned at**: the later of the order time and the send time. If the lifecycle record does not match the cursor's action and digest yet, use the cursor's update time.
- **Activity**: the current session's latest tool activity, or its acceptance of this action. The session must be known and not retired.
- **Started**: activity is newer than the assignment, or the action was accepted.
- **Ended**: a stop, failure, session end or interrupt at or after the latest activity. A newer prompt already clears the first three.
- **Undelivered**: no matching lifecycle action, or its delivery is still "ordered".
- **Submitted**: the cursor is "verifying", or the agent's completion marker exists.

### Which state wins

The first matching row decides. Alerts are collected separately, as now.

| # | Condition | Tab |
| --- | --- | --- |
| 1 | Exited, or a permission menu is visible | alert · step |
| 2 | No issue state, no cursor, or not on the active roster | no data |
| 3 | Usage limit | step · stopped: usage limit, if row 6 also holds; otherwise usage limit · step |
| 4 | An owner question for this agent | needs-decision · step |
| 5 | Step finished | idle, or its last step alone if quota evidence is missing |
| 6 | Step not finished and not submitted, terminal not busy, and either started and ended or a limit message on screen | step · stopped, with the reason if known |
| 7 | A hold on this action; or the issue is paused and the step is undelivered without activity, or submitted | step · on hold |
| 8 | Submitted | step · checking |
| 9 | Coord reported it quiet, its latest check still found no change, and there is no newer activity | step · quiet |
| 10 | Undelivered, no activity since the assignment, terminal not busy | step · not started |
| 11 | Anything else, including owner typing, missing quota evidence and an unreadable screen | step alone |

- **Finished** means what counts as idle now, except that a ready receipt must be newer than the assignment. Otherwise a step sent back after a failed check would show idle.
- **Row 6 and ready receipts.** If the agent has written ready and its next step is still undelivered, the ended turn belonged to the previous step. That falls through to "not started", never "stopped".
- **Row 9.** The watchdog's check time equals its quiet-since time only when that check saw activity. This lets agents without tool hooks leave "quiet" within about a minute.
- **Row 11** keeps two internal values, "working" (proven) and "assigned" (not proven). Both show the step alone. Only the first is green.
- **Manual mode**: alerts, then "stopped: usage limit" for a message on screen, then "working" if visibly busy, otherwise blank.

### Stop reasons

The reason comes from the current session's last failure if it is newer than the assignment, no older than the latest
activity, and carries either this action's ID or none.

| Failure class | Wording |
| --- | --- |
| usage-window | usage limit |
| billing | billing |
| auth-account | signed out |
| context-overflow | context full |
| throttled | rate limited |
| transport | server error |
| anything else | no reason |

- A current interrupt callback gives "interrupted".
- A limit message on screen, or the confirmed hold that raises today's alert, gives "usage limit".
- The reset time is sent only when the provider's own time is still in the future. The clock time printed on a screen is never parsed. A usage failure whose reset time has passed shows "stopped" with no reason.
- Every "usage limit" raises the one existing alert. The other reasons raise none.

### Limit messages on screen

A line counts only if it is the whole message:

- "Usage limit reached" or "You've hit your … limit", alone or followed by " · …". This is Claude's form.
- "■ You've hit your usage limit…", "■ Your workspace is out of credits…" or "■ You hit your spend cap…". The ■ is required if a sentence follows. This is Codex's form.
- "Quota limit reached  (plan)". This is Antigravity's menu title.

It stops counting when a later "limit reset" or "continuing" line appears, as now, or when agent output (a bullet or spinner
line) appears between it and the input line.

I tried these rules on 14 short samples: all 14 came out right, and the current code gets 6 wrong. Only the Antigravity menu is a
captured screen. The Claude and Codex samples use wording found in the installed CLIs, because no saved log shows either one
at its limit.

### Page

- Each sample carries status, step, reason, reset time, alerts and cleared alerts. The page joins them with " · ". It formats the reset time itself, because `coord remote` can show the page in another time zone. The date is added when the reset is not today.
- The header list, "(?)" and gray icon cover stopped, quiet, on hold and no data, unless the agent already has an alert. Each entry is a button, like alerts, and names the agent and state without the step, to stay short.
- A page with no usable update shows "no data" on every agent tab.
- The heading is set on every render:

| Page state | Heading |
| --- | --- |
| Closed by coord | Issue number alone |
| Issue finished | Issue number · finished |
| Connected, with readable issue state | Issue number · round, for example "Round 3: revising the plan (pass 2)" |
| Anything else | Issue number alone |

- The heading takes the free width, never wraps, and shortens with an ellipsis. A minimum width keeps the issue number visible.

### Judgement calls for reviewers

1. A hold on the agent's own action wins over "working", because the issue stays paused until the owner releases it.
2. A submission in a paused issue shows "on hold", because a paused run loop returns before it checks anything.
3. A finished page keeps "finished" after its connection drops. That result cannot go stale.
4. A Codex quota read at its limit keeps today's alert, but does not say "stopped" until a stop or an on-screen message proves it.
5. Amendment ballots use their own sequence number as the pass, because that is the cursor's round value.

## Tests

Run in the implementing clone:

- `pnpm vitest run test/ownerAttention.test.ts test/issueReport.test.ts test/agentLifecycle.test.ts test/xtermDaemon.test.ts`
- `pnpm typecheck`
- `pnpm lint`

**`test/ownerAttention.test.ts`**: update the existing expectations of "unknown", then add:

1. *Limit messages*, added to the existing clipped-block case: the captured Antigravity menu and the Claude and Codex wording match. An explanation, a quoted line and a message above a resumed turn do not. Fails today on both sides.
2. *Reread step*: ordered but never sent, then tool activity, shows the step alone. Activity from another session changes nothing. A replaced session does not inherit activity. A stop then shows "stopped", and new activity clears it. Today this shows "unknown".
3. *Submission and hold*, one table: verifying after the turn ended; a waiting completion marker with the cursor still "ordered"; a rejected submission, before and after new activity; a hold; a paused issue; an undelivered step with a ready receipt.
4. *Reasons*, one table: each failure class, a failure without an action ID, a future, past and missing reset time, a one-model limit, and an interrupt. Checks that only usage limits raise an alert.
5. *Quiet*: reported and unchanged, then changed at the next check, then new tool activity. Never "stopped".
6. *Quota*: missing evidence shows the step alone for active and finished agents, never idle, and does not clear the alert.
7. *Snapshot*, with a fake tmux runner: owner typing keeps the step alone, and the heading text is included.

**`test/issueReport.test.ts`**: one table for the heading: first pass, second pass, a non-repeating step with a leftover round, and completed.

**`test/agentLifecycle.test.ts`**: a replaced session clears the activity time but keeps the sequence number, which the quiet watchdog uses.

**`test/xtermDaemon.test.ts`**, in the fake browser:

1. Tab text for an alert with a step, each state, and a usage limit with and without a time. A limit that later gains a time notifies once.
2. The header list, title and icon include the four problem states and leave out "not started" and "checking". No tab or header text contains "unknown".
3. The heading follows a new round without a reload, and drops the round on unreadable state, a lost connection and closing. A finished page shows "finished".

**By hand**, because the fake browser has no layout: open the page at 1280 and 900 pixels wide with the longest heading, and
compare the terminal's row count with the unmodified build. Report the two numbers.

## Alternatives Rejected

- **Detect Claude's spinner.** The issue says it is not needed. The hooks already prove activity, and the same function decides when coord may type.
- **Compare tool activity with the session's start time, instead of clearing it.** No start time is stored, so this needs a new field.
- **Accept failures for reread steps in the lifecycle module.** That would let such failures create holds, which changes delivery. Reading them for display does not.
- **Word everything on the server.** Reset times would use the server's time zone.
- **Send raw cursor fields and word the heading in the page.** This would copy the stage names into untyped code.
- **Rename the internal alert key.** This adds churn and would repeat notifications in open pages.
- **Rely on the cursor's "verifying" status alone.** A second agent's finished work would show "stopped" while coord checks the first.

## Risks and Mitigations

| Risk | Mitigation |
| --- | --- |
| A vendor rewords its limit message, or a real Claude or Codex screen differs from the CLI's wording | The tab falls back to the hook reason, "quiet" or "on hold", never a guess. |
| Limit wording for Muse, Grok and OpenCode is unverified: the saved logs hold no example | They still match the generic whole-line forms. Otherwise they show "quiet". |
| Tool output that is exactly a limit message, as the last thing on screen | It clears when the agent prints anything more. |
| A permission menu coord does not recognise now shows the step alone, not "unknown" | The issue asks for this. The quiet report still follows if the agent stays blocked. |
| A coordinator that has stopped leaves "checking" on a tab | The Coord tab already shows that it stopped and how to resume. |
| A long header list wraps and shrinks the terminals | Entries leave out the step. The list already wraps today. |

## Conclusion

The change stays in the status projection, its page and one lifecycle line. It reuses coord's step, hook, hold and failure
records, and leaves delivery, holds and the run loop untouched. Each state has one evidence rule and a fixed order, so "stopped"
appears only with proof and "unknown" disappears.
