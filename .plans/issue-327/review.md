## Findings

I reviewed the three exported plans against issue 327 and checked their SHA-256 digests against the manifest.

| Plan | Bound commit |
| --- | --- |
| Codex | `1fd17036558995d64d8210c5d7a209be566df200` |
| Antigravity | `69fb498556d40d9bc787bac729dce87663cbabc8` |
| Claude | `455e785048e307194bc80ba857db25aa2668b5ed` |

### Submission and handoff

1. **Claude, “Which state wins”, rows 5–8.** A verifying cursor must show `checking` through the end of the turn, including when the agent has written ready. The run loop consumes ready before checking submissions (`src/runLoop.ts:4254`, also exercised in `test/runLoop.workflow.test.ts:28`). A receipt newer than assignment satisfies row 5 while verification runs, showing `idle`. Row 7 can also put a verifying submission in the problem list on pause. Give explicit verification priority over ready, hold and stop inference. Test verifying with an actual current ready receipt.

2. **Codex, “Prove progress and stops”, and Antigravity, lines 16–20, versus Claude’s “Submitted” rule.** A turn that ended after submitting its work cannot establish abandonment. The loop reads each completion in sequence (`src/runLoop.ts:4275–4284`). If B submits and ends its turn while A’s check runs, B can stay ordered with no consumed ready for minutes. Codex and Antigravity would show B as stopped. Claude handles the queue but treats file existence as sufficient and assumes the daemon has the correct mailbox. It constructs default paths at `src/xtermDaemon.ts:407`, so a custom mailbox can be missed, and a response for a different action can mask a real stop. For this gap use a read-only, current, mode-appropriate receipt from the stored mailbox (`withStoredMailbox`), scoped to the pending order. Keep explicit verification authoritative.

3. **Codex, “Prove progress and stops”, and Antigravity, line 17.** A receipt belongs to the handoff it acknowledges. When A finishes, B can be ordered just before the tool writing ready for A returns. That tool and A’s Stop both postdate B’s order in the same session. Codex would credit B with pickup and then mark it stopped despite the preceding action’s ready receipt. Conversely, Antigravity accepts ready by ID alone. A correction reuses that ID with a new digest (`src/runLoop.ts:3194–3266`) and retains ready until injection, so the old receipt can show the correction as idle. Exercise both transitions. Exclude previous-action handoff activity from stop attribution and require current-order freshness for idle.

### Activity and failure evidence

4. **Antigravity, lifecycle change at line 6, and Claude, one-line reset at line 15.** Only attributable tool activity can prove work, and the observer must preserve watchdog accounting. I replayed an identified tool start followed by an anonymous tool end through the baseline reducer. The end advances the timestamp and sequence and closes the pending call. Claude’s reset still lets this anonymous event establish pickup in an already bound session. Antigravity drops the entire event, leaving a pending call that prevents quiet detection (`src/runLoop.ts:2937`). Separate display attribution from sequence and pending updates. Test this mixed pair as well as session replacement.

5. **Claude, “Terms” and “Stop reasons”.** A newer prompt supersedes an earlier failure, even when the owner’s prompt omits the action UUID. In a reducer replay, a server failure followed by an ordinary prompt and a normal Stop left both the old acceptance timestamp and transport failure intact. Both pass the proposed reason test because “Activity” only counts acceptance and tools. The new stop would inherit `server error`. Require the failure to belong to the latest applicable ending and test a prompt without a coordinator action.

6. **Antigravity, lines 12–13 and 25.** A confirmed usage limit must alert, but only a current end or an active screen message can establish a stop. The initial bound Codex quota check can create a hold before the first prompt. With a non-busy pane, no limit message and no Stop, the proposed renderer still prints `stopped: usage limit`. Keep the alert and its single notification independent of stop proof. Exercise the same hold before and after Stop.

7. **All three plans, quiet recovery.** A resumed agent must lose its quiet warning, and a failed observation cannot prove progress. Codex names prompts and tools, which cannot clear a persistent wait for a hookless agent whose output changes between polls. Claude treats equal check and quiet-since timestamps as activity, and Antigravity uses a newer quiet-since timestamp. Both conditions also hold after capture or clone observation fails (`src/runLoop.ts:2913–2916,2926–2929`). Compare a successful changed observation with the wait, excluding unavailable fingerprints. Test a failed capture followed by real progress.

### Browser and scope

8. **Antigravity, line 23, and Claude, judgement call 3.** The issue requires the issue number alone when disconnected or unable to read state. After a finished report, the client retains `finished` across a socket close. Both plans keep the suffix on that path. Gate the heading independently of the retained report and test completion followed by connection loss.

9. **Antigravity, exact file list and tests.** The mechanically approved map must match the intended edits. I ran `extractApprovedPaths` on each export. Antigravity authorizes 52 paths for ten intended files, including `src/xtermDaemon.ts`, `action.md`, `R1.join` and `.urgent`. An unrelated daemon edit would pass the path check. Move explanatory identifiers into Reuse and Scope or remove their backticks, then verify the extracted set. Codex and Claude produced exactly their declared ten and eleven paths.

10. **Antigravity, pane matching at lines 7 and 62.** Only a live provider message should trigger a screen alert. Changing prefixes and punctuation in the existing reverse search still finds an old “Usage limit reached” above a newer assistant response and an idle prompt. It also misses the “Quota limit reached  (Google AI Pro)” menu reported in Claude’s plan, line 62. Test both tails and reject superseded messages in the owner observer.

## Conclusion

Revise before implementation. Preserve the existing polling, delivery, watchdog and notification mechanisms. Combine explicit verification priority, session attribution and independent alert evidence with Claude’s concrete vendor-message cases and queued-submission check.

All three plans reuse the report mapping, owner projection, pane parser, resource classifications and existing test fixtures. None proposes new files or dependencies. The proposed projection and browser tests are focused. The extra report test in Claude’s plan fits its formatting helper. The transitions above fit those same fixtures without real repositories or quota calls. I checked the plans, file maps and targeted lifecycle examples only. No product suite ran.
