# Review of the issue 327 plans

Reviewed:

- Codex `1fd17036558995d64d8210c5d7a209be566df200`
- Antigravity `69fb498556d40d9bc787bac729dce87663cbabc8`
- Claude (my own) `455e785048e307194bc80ba857db25aa2668b5ed`

I read the code each plan relies on, ran small scripts against the existing build and past run journals, and ran each plan
through coord's own file-list parser. I ran no test suites. "Reproduced" and "measured" mark what I ran. The rest comes from
reading the code.

## Findings

### Codex and Antigravity

**S1. A paused issue shows "not started" (medium)**

- **Claim:** both show "on hold" only for a hold that matches the agent.
- **Rule:** the issue requires `<step> · on hold` whenever coord is holding delivery and nothing proves the agent stopped. That state belongs in the header.
- **Failure:** the owner runs a manual pause, or another agent gets a hold, after a step is ordered but before it is sent. The run loop then returns before delivering to anyone. This agent has no hold of its own, so its tab says `coding · not started` and the header leaves it out.
- **Correction:** treat an undelivered step in a paused issue as on hold.

**S2. Antigravity's real limit screen is not recognised (medium)**

- **Claim:** both tighten the limit check, but name only Claude and Codex wording.
- **Rule:** the issue says to check the wording against real messages from each agent.
- **Failure:** the logs of issues 313 and 337 show the Antigravity menu titled `Quota limit reached  (Google AI Pro)`. The current check returns false for it (reproduced), and neither plan adds it. An Antigravity agent at its limit raises no alert.
- **Correction:** add that title line and use the captured menu as a test case.

**S3. A submission waiting its turn shows "stopped" (low)**

- **Claim:** both show "checking" only when the cursor is `verifying`.
- **Rule:** "stopped" means the agent stopped before finishing its step.
- **Failure:** the run loop checks submissions in sequence. With coordinator verification on and several implementers, one agent's candidate check can take minutes. A second agent has already submitted and ended its turn, but its cursor is still `ordered`, so it shows `coding · stopped`. I found no instance of this in past runs.
- **Correction:** also count an existing completion marker as submitted.

### Codex

**C1. "Quiet" never clears for an agent without tool hooks (high)**

- **Claim:** "quiet" lasts until a newer prompt or tool supersedes `waitReportedAt`.
- **Rule:** an agent that resumes after "quiet" goes back to the step alone.
- **Failure:** coord installs only the Git guard for Grok, so it reports no prompts, tools or stops. `waitReportedAt` is set once per action and never cleared. After one quiet report, a Grok agent that resumes stays `quiet` and in the header until its step ends.
- **Correction:** also use the watchdog's own record. Its `quietSince` equals `checkedAt` when the latest check saw activity.

**C2. Writing the ready file can look like starting the next step (medium)**

- **Claim:** a tool call after the order and before the turn's end proves the agent picked up the step.
- **Rule:** a turn that belonged to the previous step must not show the new one as stopped.
- **Failure:** the next step is ordered just before the agent writes `ready` for the previous one. That write is a tool call after the order, and then the turn ends. If delivery is delayed, for example because the terminal is in copy mode, the tab shows `<step> · stopped` for a step the agent never saw.
- **Correction:** if a ready receipt exists and the step is still unsent, show "not started".

**C3. Two new stored fields are not needed (low)**

- **Claim:** store `toolSessionId` and `lastEventTurnId` on every lifecycle entry.
- **Rule:** make the smallest change that solves the issue.
- **Failure:** the plan gives no case that needs the turn ID. Tool events from another session are already ignored, so the only leak is the old activity time that survives a session change (reproduced). The fields add stored state to every hook write to fix that.
- **Correction:** clear `toolActivity.at` when the session changes.

### Antigravity

**A1. A step sent back after a failed check can show "idle" (high)**

- **Claim:** `entry.ready` matching the current action ID means the step is finished.
- **Rule:** after a failed check, the tab must not say the agent is done.
- **Failure:** a correction keeps the same action ID, and ordering it does not clear the ready receipt. The plan itself notes that agents write `ready` while the check runs. Until the correction is sent, the tab shows `idle` for an agent that owes work. A pause, hold or copy mode can make that last. The plan's own test expects "not started" here.
- **Correction:** count a ready receipt only if it is newer than the order.

**A2. An old limit message keeps the alert after the agent resumes (high)**

- **Claim:** a limit message on screen counts unless the terminal is busy or coord is checking. The phrase may end at punctuation.
- **Rule:** a resumed agent shows the step alone, and an explanation must not trigger the status.
- **Failure:** for a Claude screen with the old message above a resumed turn, the current check reports a limit and "not busy" (reproduced with a sample screen). Claude never counts as busy, so the tab stays `stopped: usage limit` while Claude works. Also, `● You've hit your usage limit. Claude prints that when…` passes the proposed rule, because `●` and the full stop are both accepted.
- **Correction:** ignore a message with newer agent output below it. Allow a following sentence only after Codex's `■`.

**A3. A quota reading alone shows "stopped" (medium)**

- **Claim:** a confirmed hold raises the usage-limit alert, which is always worded `<step> · stopped: usage limit`.
- **Rule:** "stopped" needs a reported turn end or a limit message on screen.
- **Failure:** a Codex quota read finds the limit reached while Codex is still mid-turn and the owner is in copy mode. The screen is not read, so it counts as not busy, and the tab says "stopped" without proof.
- **Correction:** keep the alert, but add "stopped" only with that evidence.

**A4. Antigravity's own stops are missed (medium)**

- **Claim:** stops come from `Stop`, `StopFailure`, `SessionEnd`, failures and interrupts.
- **Rule:** an agent whose turn ends without finishing its step shows "stopped".
- **Failure:** Antigravity's next status render replaces `lastEvent` (reproduced). It is routine: issue 345 recorded 11 Antigravity stops and 7 status changes after a stop. The tab then shows the step alone.
- **Correction:** also read `idleEvidence.turnEndedAt`, which survives.

**A5. The reason is lost for steps found by rereading (medium)**

- **Claim:** reasons come from a "correlated/current" failure.
- **Rule:** Claude at a confirmed limit shows the reason and reset time, however it got the step.
- **Failure:** a failure on a reread step is stored with no action ID, even when the limit is confirmed (reproduced). Matching on the action ID, as today's code does, drops the reason and the alert. The plan does not say how to handle this, and none of its tests cover it.
- **Correction:** accept a failure without an action ID if it is from the current session and newer than the order. Add that test.

**A6. "Quiet" can disappear for good (medium)**

- **Claim:** a `quietSince` later than the report means the agent resumed.
- **Rule:** an agent coord reported quiet, with no sign of activity, shows "quiet".
- **Failure:** a failed or blank screen capture also resets `quietSince`. After one such capture the tab shows the step alone for the rest of the step, although the agent is still stuck. Coord reports quiet only once per action.
- **Correction:** compare `quietSince` with `checkedAt`, as in C1.

**A7. One limit can notify twice (low)**

- **Claim:** the alert is suppressed during checking, and is reported as cleared unless quota evidence is missing.
- **Rule:** one usage limit raises one alert.
- **Failure:** Claude submits with a limit message on screen, so the alert is raised, then dropped and cleared when the check starts. If the check fails and the message is still there, the owner is notified again.
- **Correction:** do not report an alert as cleared while its evidence is still present.

**A8. The file list approves files the plan says it will not touch (medium)**

- **Claim:** `src/xtermDaemon.ts` needs no edits.
- **Rule:** the approved list must be exactly what the implementation may change.
- **Failure:** coord's parser reads every backticked path outside "Reuse and Scope". It approves `src/xtermDaemon.ts` and 41 names that are not files, such as `R4.implement` and `entry.ready` (reproduced). An edit to the daemon would pass the scope check without an amendment.
- **Correction:** move those mentions into "Reuse and Scope" or remove the backticks.

**A9. The issue number can vanish in a narrow window (low)**

- **Claim:** the header never wraps, its buttons never shrink, and the heading may shrink to nothing.
- **Rule:** the heading always identifies the issue.
- **Failure:** at phone width the buttons take most of the row and squeeze out the issue number. Today the header wraps instead.
- **Correction:** give the heading a minimum width and keep wrapping.

### Claude (my own plan)

**O1. The heading keeps "finished" after the connection drops (low)**

- **Claim:** judgement call 3 keeps "finished" on a disconnected page.
- **Rule:** the issue's table gives the issue number alone when the connection is lost.
- **Failure:** a finished page that loses the daemon shows `Issue #339 · finished`, which that row does not allow. The "completed and still open" row does allow it, so the issue is ambiguous here.
- **Correction:** show it only while connected, as Codex does, or have the owner confirm.

**O2. "Checking" is wider than the issue defines, and its reason is overstated (low)**

- **Claim:** an existing completion marker counts as checking, because submissions wait unread for minutes.
- **Rule:** the issue defines checking as the cursor being `verifying`.
- **Failure:** if the coordinator stops before reading the marker, the tab says `checking` although nothing is being checked. The long wait needs coordinator verification mode, which the plan does not say, and I found no past instance.
- **Correction:** state that condition. Keep the marker rule only if reviewers agree with S3.

**O3. A tool event without a session ID counts as the current session (low)**

- **Claim:** tool events from a session that is not current are already ignored.
- **Rule:** activity from another session must not count as working.
- **Failure:** that check needs a session ID. An event without one is credited to the current session, so it could hide "not started". The payloads in the existing tests carry an ID, so this is a gap in the claim, not an observed fault.
- **Correction:** do not use such events as proof of work, but keep counting them for the quiet watchdog. Antigravity's plan drops them completely, which would also remove them from the watchdog.

### Scope, reuse and tests

| Plan | Within the issue | Reuse | New files | Tests |
| --- | --- | --- | --- | --- |
| Codex | Yes, apart from C3 | Good | None | Focused. Missing C1, C2, a paused issue and the Antigravity screen. Does not list `pnpm lint`. |
| Antigravity | Yes, but see A8 | Good | None | The most detailed list. Missing A2's resumed screen, A4, A5 and a paused issue. |
| Claude | Yes | Good | None | Focused. Missing an event without a session ID. |

All three leave delivery, holds and the run loop's order alone. All three read the round from coord's own record and add no
polling.

### For the owner: a behaviour all three plans share

The issue's rule shows "stopped" when a turn ends before its step is finished. In ten past submissions, a Claude or Codex turn
had ended 33 to 515 seconds before coord read the submission, and that agent's own commit or push checks were recorded in
between (measured). Those agents were waiting on a background check, not stuck. Under all three plans they would briefly
appear in the header as `stopped`. This follows the issue as written, so I do not count it against any plan.

## Conclusion

All three plans take the same approach, and none needs a redesign.

- **Codex:** fix C1 and C2, plus S1 and S2. C3 would make it smaller.
- **Antigravity:** fix A1 to A6 and A8, plus S1 and S2. These are rule corrections, not structural changes.
- **Claude:** settle O1 and O2, and tighten O3.

Whichever plan is selected should cover five cases with tests: a paused issue, the captured Antigravity limit menu, a failed check
after `ready` was written, a limit failure on a reread step, and an agent without tool hooks that resumes after "quiet".
