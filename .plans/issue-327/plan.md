# Plan: show each agent's step in the browser tabs (issue 327)

The server decides each agent's state from records coord already keeps, and the page only words it. No new
hook, poll, stored field or alert type is needed.

This is the second revision. It revises `f9da3096f13db46ff01b510e2f437cbdb4b04394`, which revised
`455e785048e307194bc80ba857db25aa2668b5ed`. Each review finding and required change is answered under Review Dispositions.

## Exact File List to be changed or deleted

Nothing is deleted.

| File | Change |
| --- | --- |
| `src/issueReport.ts` | Add the short step labels beside the stage names, and a function that words the page heading. |
| `src/ownerAttention.ts` | Return the step, state, stop reason and reset time instead of "unknown". Add the heading to each update. |
| `src/action.ts` | Move the safe file read out of readReady into a small exported helper, readReceipt, and have readReady call it. Nothing else changes. |
| `src/tmux.ts` | In ownerPaneFacts only: match a limit message as a whole line, ignore one that newer output has replaced, and recognise the Antigravity, Codex and spinner forms missed today. |
| `src/agentLifecycle.ts` | Tool activity time only: clear it when a session is first identified or replaced, and do not advance it for a tool event that names no session. |
| `templates/xterm/client.js` | Word the tab, header list, title, icon and heading from the update. |
| `templates/xterm/client.css` | Keep the heading on one line. Rename the "unknown" class. |
| `docs/coord-driver.md` | Rewrite the status paragraphs in "Browser views and attention". |
| `test/ownerAttention.test.ts` | State, reason, submission and limit-message cases. |
| `test/issueReport.test.ts` | Heading wording. |
| `test/agentLifecycle.test.ts` | Extend the tool-call case with a replaced session and a tool event without a session. |
| `test/xtermDaemon.test.ts` | Page wording, header list, heading and alert episodes, using the existing fake browser. |

## Exact file list to be created

None. Every change fits an existing module or test file.

## Reuse and Scope

**Reused as they are**

- `stageNames` and its `Record<WorkflowStepId, string>` type in `src/issueReport.ts`. The new `stepLabels` uses the same type, so a new step without a label fails the type check.
- `roundForStep` in `src/steps.ts`, which already says which steps repeat. A leftover round on `R4.implement` therefore never shows as a pass.
- `ownerDecision`, `currentDisplayEvent`, `existingLifecycle` and `readCursorsState`, already used by `ownerSnapshot`.
- The lifecycle entry's `toolActivity`, `sessionId`, `lastEvent`, `idleEvidence.turnEndedAt`, `ready`, `lastFailure`, `action.orderedAt`, `action.injectedAt`, `action.waitReportedAt` and `action.watch`.
- `lastFailure.evidence.failureClass` from `classifyClaudeFailure` in `src/resourceEvidence.ts`. It already requires a reading under five minutes old, at 100%, for the same session before it confirms a usage limit.
- For a submission that is waiting its turn: `withStoredMailbox` in `src/workspace.ts`, `agentRuntimePaths` in `src/paths.ts`, `parseCompletion` in `src/action.ts`, and the cursor's stored `submissionMode`. None of these files imports `src/ownerAttention.ts`.
- The file read inside `readReady` in `src/action.ts`. It refuses links, folders, pipes, anything over 64 bytes and a file that changes while it is read, and it never blocks. The longest valid completion marker is 48 bytes. The existing `readReady` case in `test/action.test.ts` already covers it and stays unchanged.
- Test fixtures: `safetyFixture`, `fixture`, `IDLE_PANE`, `applyLifecycleObservation`, a `TmuxController` with a fake runner, and `createBrowserPage`. None needs a real repository, tmux server or browser.

**Left alone**

- `src/xtermDaemon.ts` already forwards every snapshot field, sends an empty snapshot when issue state cannot be read, and polls every two seconds.
- `claudeUsageWait`, `harnessPromptReadiness` and `paneHasBusyIndicator` in `src/tmux.ts`, which decide when typing is safe, and the `waiting` fact that `ownerPaneFacts` returns.
- `src/runLoop.ts`, holds, quota reads, the watchdog's sequence and pending counts, the tmux status bar and window names.
- The internal alert key `out-of-allowance`. Only its wording changes, so alerts already seen in an open page are not raised again.

**New code, and why**

- `stepLabels` and `roundHeading(cursors)` in `src/issueReport.ts`: the issue asks for the labels to sit beside `stageNames`, which is private to that file.
- `readReceipt(path, mailboxRoot)` in `src/action.ts`: the existing read, returning the text, change time and identity. Sharing it avoids a second copy of about 20 lines of careful file handling.
- No new file, dependency or stored field.

## Design

### What coord records today

I checked these against the current build, saved terminal logs and the installed CLIs (Claude 2.1.358, Codex 0.180.0):

- Replacing session A with session B keeps A's tool activity time, and a tool event that names no session advances the current session's time. Either would credit work to the wrong session.
- After an Antigravity turn ends, the next status render overwrites the last event, but the separate turn-ended time survives. Stop detection must read both.
- A failure on a step found by rereading the action file is stored without an action ID, because the step was never "accepted". Matching on action ID alone would lose the reason in exactly the case the issue describes.
- After a failure, an ordinary prompt and a normal stop leave the old failure in place. It must not explain the new stop.
- Agents write their ready file while coord is still checking, and coord records it. Today that shows "idle" during the check.
- When a check fails quickly, the ready file can also arrive after the correction was ordered but before it was sent, because the correction keeps the same action ID. That happened after 3 of the 11 failed checks in saved runs.
- A failed screen capture sets the watchdog's quiet-since time equal to its check time, exactly as real activity does. Only its "unavailable" fingerprint tells them apart.
- After a finished report, the daemon can still send an update that says issue state is unavailable.
- With coordinator verification on, the run loop runs one agent's checks before it reads the next agent's submission. That second agent's cursor is still "ordered" although its work is done.

### Terms

- **Assigned at**: the order time, or the send time once the step is sent. If the lifecycle record does not match the cursor's action and digest yet, use the cursor's update time.
- **Progress**: the newest of the current session's tool activity, its acceptance of this action, and a prompt if that is the session's latest event. The prompt counts with or without an action ID. The session must be known and not retired.
- **Unsent**: no lifecycle action matches the cursor's action and digest, or the matching one is still "ordered". This includes a reserved final review.
- **Picked up**: the step was sent or accepted, or the session has tool activity newer than the order. One exception: if the step is unsent, nothing is queued, any ready receipt is recorded and the turn has ended, that activity was the handoff and does not count. The receipt may name the previous step, or this one if a correction was just ordered.
- **Ended**: a stop, failure, session end, interrupt or retained turn end that is no older than both the assignment and the latest progress. It is matched by session and time, not by turn ID, because a step can span several turns.
- **Queued**: the cursor is still "ordered" or "intent", and the agent's completion marker is no older than the order and answers it. A response marker must name this action. A commit marker counts only if the order expects a commit. The order time does not move when coord restarts or sends the step again.
- **Proven stop**: picked up and ended, or a limit message on screen; and the terminal is not busy, the cursor is not "verifying", and nothing is queued.

The marker is read from the mailbox stored for the issue, not the default path, with the same safe read coord uses for ready
files. A missing, malformed, unrelated, older, oversized, linked or unreadable marker counts as not queued.

### Which state wins

The first matching row decides the tab. Alerts are also collected separately, as now, so two can show at once.

| # | Condition | Tab |
| --- | --- | --- |
| 1 | Exited, or a permission menu is visible | alert · step |
| 2 | No issue state, no cursor, or not on the active roster | no data |
| 3 | Usage limit, and the cursor is not "verifying" | step · stopped: usage limit, with a proven stop; otherwise usage limit · step |
| 4 | An owner question for this agent | needs-decision · step |
| 5 | The cursor is "verifying" | step · checking |
| 6 | Step finished | idle, or its last step alone if quota evidence is missing |
| 7 | Proven stop | step · stopped, with the reason if known |
| 8 | A hold on this action; or the issue is paused and the step is unsent and not picked up | step · on hold |
| 9 | Coord reported it quiet, and there is no later sign of activity | step · quiet |
| 10 | Unsent and not picked up, terminal not busy | step · not started |
| 11 | Anything else, including a queued submission, owner typing, missing quota evidence and an unreadable screen | step alone |

- **Row 3** covers a limit message on screen while the terminal is not busy, a confirmed hold that raises today's alert, and a current usage failure. "Usage limit" gains ", resets <time>" in both forms when the provider gave an exact future time.
- **Rows 3 and 5.** During a check, a limit raises no alert and is not in the header. It is also not reported as cleared while its evidence remains, so a returned step does not notify twice.
- **Row 6.** Finished means what counts as idle now, with two limits on a ready receipt: it must be newer than the assignment, and the step must have been sent or its submission queued. Otherwise a step sent back after a failed check would show idle before the agent has seen the correction.
- **Row 8.** A paused run loop returns before it sends anything, so an unsent step is held even when the hold belongs to another agent. An agent already working in a paused issue keeps showing its step.
- **Row 9.** Later activity is progress newer than the report, or a watchdog check that saw a change: its check time equals its quiet-since time and its fingerprint is not "unavailable". The second test lets agents without tool hooks leave "quiet" within about a minute.
- **Row 11** keeps two internal values, "working" (proven) and "assigned" (not proven). Both show the step alone. Only the first is green.
- **Manual mode**: alerts, then "stopped: usage limit" for a message on screen, then "working" if visibly busy, otherwise blank.

### Stop reasons

The reason comes from the current session's last failure. It must be newer than the assignment, no older than the latest
progress and the latest ending, and carry either this action's ID or none.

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
- A limit message on screen gives "usage limit". So does a confirmed hold, including Codex's spending cap, which raises this alert today.
- A confirmed hold is proof of a limit, not of a stop. Without a proven stop it shows as usage limit · step.
- The reset time is sent only when the provider's own time is still in the future. The clock time printed on a screen is never parsed. A usage failure whose reset time has passed shows "stopped" with no reason.
- Every "usage limit" raises the one existing alert. The other reasons raise none.

### Limit messages on screen

Read the last lines from the bottom up, without box borders. A line counts only if it is the whole message:

- **Claude:** "Usage limit reached" or "You've hit your … limit", alone, with a full stop, or followed by " · …". A spinner, ⎿, ⚠ or ■ may come first.
- **Codex:** "■ You've hit your usage limit…", "■ Your workspace is out of credits…" or "■ You hit your spend cap…". The ■ is required if a sentence follows.
- **Either:** "Out of credits" or "You're out of credits", as today.
- **Antigravity:** its menu title, "Quota limit reached  (plan)".

The search stops with no match at a later "limit reset" or "continuing" line, as now, or at newer agent output: a line starting
with ● or ⏺ (Claude) or • (Codex), or a spinner line that is not itself a limit message.

I tried these rules on 25 short samples: all 25 came out right, and the current code gets 10 wrong. Only the Antigravity menu is
a captured screen. The other wording comes from the installed CLIs and existing tests, because no saved log shows Claude or Codex
at its limit.

### Page

- Each sample carries status, step, reason, reset time, alerts and cleared alerts. The page joins them with " · ". It formats the reset time itself, because `coord remote` can show the page in another time zone. The date is added when the reset is not today.
- The header list, "(?)" and gray icon cover stopped, quiet, on hold and no data, unless the agent already has an alert. Each entry is a button, like alerts, and names the agent and state without the step, to stay short.
- A page with no usable update shows "no data" on every agent tab.
- The heading is set on every render:

| Page state | Heading |
| --- | --- |
| Closed by coord, not connected, or the latest update says issue state is unavailable | Issue number alone |
| Otherwise, issue finished | Issue number · finished |
| Otherwise, with readable issue state | Issue number · round, for example "Round 3: revising the plan (pass 2)" |
| Anything else | Issue number alone |

- A finished page that loses its connection or its issue state keeps its report, as today. Its heading drops "finished" until it is connected and a valid update arrives.
- After a reload, the page already has the finished report from its settings, and the heading shows "finished" as soon as the feed is ready.
- The heading takes the free width, never wraps, and shortens with an ellipsis. A minimum width keeps the issue number visible.

### Judgement calls for reviewers

1. A hold on the agent's own action wins over "working", because the issue stays paused until the hold is released. A usage-limit hold therefore keeps its alert even if the terminal looks busy, as it does today.
2. A queued submission shows the step alone, not "checking". The issue reserves "checking" for a cursor that is "verifying".
3. Amendment ballots use their own sequence number as the pass, because that is the cursor's round value.

## Tests

Run in the implementing clone:

- `pnpm test:fast test/ownerAttention.test.ts test/issueReport.test.ts test/agentLifecycle.test.ts test/xtermDaemon.test.ts test/action.test.ts`. The last file does not change. It covers the read that moves.
- `pnpm typecheck`
- `pnpm lint`

**`test/ownerAttention.test.ts`**: update the existing expectations of "unknown", then add:

1. *Limit messages*, one table added to the existing clipped-block case: the captured Antigravity menu, the Claude and Codex wording, a spinner line, a boxed line and "Out of credits" match. A ● explanation, its wrapped second line, a quoted line and a reset notice do not. Neither does a message above a resumed turn, for Claude and for Codex, where "• Explored" follows the old banner. A Codex banner below "• Explored" still matches.
2. *Reread step*: ordered but never sent, then tool activity, shows the step alone. Activity from another session, or from no session, changes nothing. A stop then shows "stopped", and new activity clears it.
3. *Checking*, one table with a "verifying" cursor: a current ready receipt, an ended turn, a paused issue, and a limit on screen. All show "checking" with no alert, and the limit is not reported as cleared. The step then returns with the same action ID and a new digest: the old ready receipt does not show "idle", and fresh work shows the step alone. One more row: ready for the same action arrives after the new order, then a tool event and a stop. It shows "not started", or "on hold" in a paused issue, until the correction is sent.
4. *Queued submission*, through the snapshot with a mailbox outside the default path: a matching response marker and a commit marker show the step alone after the turn ended. A marker for another action, one of the wrong kind, a malformed one, an oversized one and a commit marker older than the order show "stopped".
5. *Stops*, one table: a sent step that ends with no acceptance or tool call, then an Antigravity status render; a failure in a later turn; the ready handoff to an unsent step, which shows "not started"; the same unsent step in a paused issue, which shows "on hold"; an assigned step whose lifecycle record has not caught up, which shows "not started".
6. *Reasons*, one table: each failure class, a failure without an action ID, a future, past and missing reset time, a one-model limit, and an interrupt. Then failure, plain prompt, normal stop: the step alone after the prompt, and a bare "stopped" at the end. Only usage limits raise an alert.
7. *Quota*: a confirmed Codex hold before and after a stop, and with a busy terminal, keeps one alert and its reset time but says "stopped" only after the stop. Missing evidence shows the step alone for active and finished agents, never idle, and does not clear the alert.
8. *Quiet*, for an agent without tool hooks: reported quiet, then a failed capture, which stays "quiet", then a real change, which shows the step alone. Never "stopped".
9. *Snapshot*, with a fake tmux runner: owner typing keeps the step alone, and the heading text is included.

**`test/issueReport.test.ts`**: one table for the heading: first pass, second pass, a non-repeating step with a leftover round, and completed.

**`test/agentLifecycle.test.ts`**, extending the existing tool-call case: a tool start with a session, then a tool end without one, returns pending to 0 and advances the sequence but not the time. First identification and replacement of a session clear the time and keep the sequence. Both fail today.

**`test/xtermDaemon.test.ts`**, in the fake browser:

1. Tab text for an alert with a step, each state, and a usage limit with and without a time. A limit that later gains a time notifies once. A limit that is hidden during a check and is still there afterwards also notifies once.
2. The header list, title and icon include the four problem states and leave out "not started" and "checking". No tab or header text contains "unknown".
3. The heading follows a new round without a reload, and drops the round on unreadable state, a lost connection and closing. A finished page shows "finished" both when the feed reports it and when a reload starts with it, which needs one optional value in the fake page's settings. It drops the word on a lost connection and on an update that says state is unavailable, keeps the report both times, and shows it again after a valid update.

**By hand**, because the fake browser has no layout: open the page at 1280 and 900 pixels wide with the longest heading, and
compare the terminal's row count with the unmodified build. Report the two numbers.

## Alternatives Rejected

- **Detect Claude's spinner.** The issue says it is not needed. The hooks already prove activity, and the same function decides when coord may type.
- **Store the session of each tool event, or the turn of each stop.** Clearing one time and ignoring events without a session gives the same attribution with no new field. A stop in a later turn must count, so the turn ID would only mislead.
- **Drop tool events that name no session.** The watchdog needs their counts. An open call would stay pending and hide a quiet agent.
- **Accept failures for reread steps in the lifecycle module.** That would let such failures create holds, which changes delivery. Reading them for display does not.
- **Rely on the "verifying" status alone to rule out a stop.** With coordinator verification on, a second agent's finished work would show "stopped" while coord checks the first.
- **Read the marker with the run loop's plain reader.** It has no size, file-type or age check, and the browser daemon reads every two seconds.
- **Copy the safe read into the projection.** That is a second copy of the same file handling. Moving it into a helper leaves the ready file's behaviour and test as they are.
- **Show "stopped" for a confirmed quota hold alone.** The issue requires an ended turn or a message on screen.
- **Word everything on the server.** Reset times would use the server's time zone.
- **Send raw cursor fields and word the heading in the page.** This would copy the stage names into untyped code.
- **Rename the internal alert key.** This adds churn and would repeat notifications in open pages.

## Risks and Mitigations

| Risk | Mitigation |
| --- | --- |
| A vendor rewords its limit message, or a real Claude or Codex screen differs from the CLI's wording | The tab falls back to the hook reason, "quiet" or "on hold", never a guess. |
| Limit wording for Muse, Grok and OpenCode is unverified: the saved logs hold no example | They still match the generic whole-line forms. Otherwise they show "quiet". |
| Tool output that is exactly a limit message, as the last thing on screen | It clears when the agent prints anything more. |
| After a failed capture, the next good check has nothing to compare with, so a stuck agent can show its step alone | It returns to "quiet" at the following check, about a minute later. Fixing this would mean changing the watchdog. |
| An interrupt in a turn the owner started by typing is not recorded, because coord ties interrupts to the action's own turn | The tab shows the step alone, then "quiet". It never gives a wrong reason. |
| An agent that ends its turn while its own checks run in the background shows "stopped" until it submits | This follows the issue's rule. It clears with the next tool call or submission. |
| A permission menu coord does not recognise now shows the step alone, not "unknown" | The issue asks for this. The quiet report still follows if the agent stays blocked. |
| A coordinator that has stopped leaves "checking" on a tab | The Coord tab already shows that it stopped and how to resume. |
| Moving the safe read could change how ready files are read | The code moves as it is, and its existing test covers links, folders, oversized files and replaced files. |
| A long header list wraps and shrinks the terminals | Entries leave out the step. The list already wraps today. |

## Conclusion

The change stays in the status projection, its page and the tool activity time, plus one existing file read that is now shared.
It reuses coord's step, hook, hold, failure and
submission records, and leaves delivery, holds, the watchdog and the run loop untouched. Each state has one evidence rule and a
fixed order: checking comes before any problem state, "stopped" appears only with proof, and "unknown" disappears.

## Review Dispositions

### Required changes

| Change | Decision |
| --- | --- |
| [ballot:antigravity#1] | Incorporated: rows 3 and 5, and the clearing rule below the table. Gone, permission and owner-question alerts stay above "checking". Checking test. |
| [ballot:antigravity#2] | Incorporated, second option: "checking" means `verifying` only. The queued check uses `withStoredMailbox`, a safe read, and a marker that fits the order and is no older than it. Queued test. |
| [ballot:antigravity#3] | Incorporated: "Picked up" includes any sent step. Unsent steps still need tool activity after the order. Stops test. |
| [ballot:antigravity#4] | Incorporated: "Progress" includes a prompt without an action ID, and a reason must be no older than the latest ending. Reasons test. |
| [ballot:antigravity#5] | Incorporated: the lifecycle change in the file list. Sequence and pending still update. Lifecycle test. |
| [ballot:antigravity#6] | Incorporated: row 9 ignores "unavailable" fingerprints. Quiet test. The one-minute limit that remains is under Risks. |
| [ballot:antigravity#7] | Incorporated in part. Alerts are hidden while verifying, a limit message on a busy screen does not count, and a confirmed Codex hold keeps its exact reset time without a stop. Rejected: hiding a confirmed hold while the terminal is busy. Coord really is holding the issue, today's alert already shows then, and the issue asks for the same attention count. Boundary: the busy case in the Quota test. |
| [ballot:antigravity#8] | Incorporated: `waiting` stays, and so do the spinner, ⚠ and plain "Out of credits" and "You've hit your usage limit." forms. Boundary: a line that continues into another sentence needs Codex's ■, because an agent's wrapped explanation looks the same without it. Limit test. |
| [ballot:antigravity#9] | Incorporated: the heading table. Page test 3 covers disconnect, reconnect and, since this revision, a reload that starts with the finished report. |
| [ballot:claude#1] | Incorporated: row 5. The old judgement call about a submission in a paused issue is gone. Checking test. |
| [ballot:claude#2] | Incorporated: the rule for rows 3 and 5. Checking test and page test 1. |
| [ballot:claude#3] | Incorporated in part: "checking" now means `verifying` only, and a marker's mere existence proves nothing. Rejected: removing the marker check. I had argued that past runs show no case that needs it, but all 22 saved runs had coordinator verification off, so they could not have shown one. The scoped check from [ballot:codex#2] replaces it. |
| [ballot:claude#4] | Incorporated: Stop reasons. Reasons test. |
| [ballot:claude#5] | Incorporated: row 9. Quiet test. |
| [ballot:claude#6] | Incorporated: the lifecycle change. Lifecycle test. |
| [ballot:claude#7] | Incorporated: the heading table. The old judgement call 3 is withdrawn. Page test 3. |
| [ballot:claude#8] | Incorporated: Claude's form allows a border, spinner, ⎿ or ⚠, and a ● line never matches. Limit test. |
| [ballot:codex#1] | Incorporated: row 5. The Checking test includes the same-ID correction with a new digest, a late ready file and fresh work. |
| [ballot:codex#2] | Incorporated, completed in this revision: "Queued" under Terms, with the safe read and the age check. It only prevents a false "stopped" and never shows "checking". Queued test, including another action's marker and a mailbox outside the default path. |
| [ballot:codex#3] | Incorporated: the lifecycle change covers first identification, replacement and events without a session. Lifecycle test. |
| [ballot:codex#4] | Incorporated: "Picked up" and "Ended", including the retained turn end and the ready handoff. Stops test. |
| [ballot:codex#5] | Incorporated: "Progress", "Ended" and Stop reasons. Endings are matched by session and time, so later turns and reread steps work. Reasons test. |
| [ballot:codex#6] | Incorporated: row 3 and the hold rule under Stop reasons. Quota test and page test 1. |
| [ballot:codex#7] | Incorporated: row 9. The Quiet test uses exactly that sequence. |
| [ballot:codex#8] | Incorporated, completed in this revision: Limit messages on screen, now with Codex's • output lines. Readiness and busy detection are under "Left alone". Limit test. |
| [ballot:codex#9] | Incorporated, completed in this revision: the heading table, now including unavailable state. Page test 3. |

### Verification round 1, ballots at `b5bc41f92b6b134c3c0943b7aeb774bd995c7ed7`

Antigravity approved with no changes.

| Change | Decision |
| --- | --- |
| [verification-1:claude#1] | Incorporated: row 6 needs a sent step or a queued submission. Checking test, last row. |
| [verification-1:claude#2] | Incorporated: the exception under "Picked up" covers any ready receipt. Checking test, last row. The answer to Codex finding 3 below is corrected. |
| [verification-1:claude#3] | Incorporated: "Unsent" under Terms. Stops test, last case. |
| [verification-1:codex#1] | Incorporated: unavailable state comes before the finished report in the heading table, and the report stays visible. Page test 3 covers a reload, feed completion, unavailable state, loss and reconnect. |
| [verification-1:codex#2] | Incorporated: a • line ends the search. The plan had named only ●. Limit test pairs the resumed Codex screen with a live Codex banner. |
| [verification-1:codex#3] | Incorporated: the marker goes through the read that `readReady` uses, then `parseCompletion`, and must be no older than the order. This adds `src/action.ts` to the file list. Queued test covers an old commit marker and an oversized one. |

### Codex review `03b2fa256f8467487b4b51bb678adbd56c3a16f4`

| Finding | Decision |
| --- | --- |
| 1, verifying priority | Incorporated: row 5. |
| 2, queued submissions | Incorporated: "Queued", read from the stored mailbox and matched to the order. |
| 3, handoffs | About the other plans, but it applied here too. The first revision said both transitions were covered, which was wrong for a ready file that arrives after a correction is ordered. Now incorporated: "Picked up", row 6 and the last row of the Checking test. |
| 4, unattributed tool activity | Incorporated: the lifecycle change. |
| 5, a newer prompt supersedes a failure | Incorporated: "Progress" and Stop reasons. |
| 6, a quota hold is not a stop | About Antigravity's plan. This plan keeps the same separation, now tested before and after a stop. |
| 7, quiet recovery | Incorporated: row 9. |
| 8, "finished" after a disconnect or on unavailable state | Incorporated: the heading table. |
| 9, exact file list | The parser returns exactly the 12 files above, one more than before: `src/action.ts`. |
| 10, live provider messages | About Antigravity's plan. Limit messages on screen covers both examples, now for Codex output too. |

### Antigravity review `de49cdc111a3f07f737b4d472d3c00e125a73e11`

| Finding about this plan | Decision |
| --- | --- |
| 1, sent steps that end without a tool call | Incorporated: "Picked up". Antigravity's own turns do record activity at their start, so the gap was narrower than described, but the simpler rule covers every agent. |
| 2, usage limit ahead of checking | Incorporated for priority and reset time. Rejected: "stopped" for a hold alone. The issue shows "stopped" only after an ended turn or an on-screen message, and [ballot:codex#6] requires the same. |
| 3, issue-wide pause and raw markers | Incorporated for verifying agents and for markers. Rejected: limiting "on hold" to the agent's own holds. A paused run loop returns before it sends to anyone, so another agent's unsent step really is held. Boundary: only unsent steps that were not picked up. Stops test. |
| 4, owner prompts | Incorporated: "Progress" and Stop reasons. |
| 5, limit forms, `waiting` and anonymous tools | Incorporated: Limit messages on screen, "Left alone" and the lifecycle change. Not adopted: ignoring anonymous tool events entirely, because the watchdog needs their counts. |

Its findings about the other two plans need no change here. The one that would keep "finished" on a disconnected page is
superseded by its own ballot change 9.

### Claude review `4711b0f3b9d2071efbbeacb3bfcf89c470f448c1`

| Finding | Decision |
| --- | --- |
| O1, "finished" after a disconnect | Incorporated: the heading table. |
| O2, "checking" too wide and its reason overstated | Incorporated: "checking" means `verifying` only, and the text now says the wait needs coordinator verification. |
| O3, tool events without a session | Incorporated: the lifecycle change. |
| Owner note, "stopped" while an agent's own checks run | Unchanged, because it follows the issue's rule. Now listed under Risks. |
| Closing list of five cases to test | All covered: paused issue (Stops), Antigravity menu (Limit messages), failed check with an old or a late ready file (Checking), limit failure on a reread step (Reasons), agent without tool hooks (Quiet). |

Findings S1 to S3, C1 to C3 and A1 to A9 are about the other plans. Where the same rule applies here, it is covered above.
