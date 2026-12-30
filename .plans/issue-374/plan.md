# Issue 374 — owner control of startup and terminal delivery

## Exact File List to be changed or deleted

- `src/cli.ts` — parse and allow the boolean `--start-paused` on both numeric and explicit start commands, including numeric dispatch before parseArgs. Pass it into startIssue for fresh issues only. Reject it on an existing numeric run with instructions to pause normally. Wire the foreground commands and CliRunLoop interface below and update help.
- `src/interactive.ts` — extend interactive commands, help, line parsing and the reminder menu with explicit force choices.
- `src/runLoop.ts` — extend the existing owner request queue and tick drain for forced reminders and direct guidance. Enable a single startup suggestion check for Antigravity.
- `src/terminal.ts` — extend TerminalAdapter options and document owner force and the reserved space check.
- `src/tmux.ts` — implement explicit force in remind and the guarded startup check in nudge.
- `docs/coord-driver.md` and `docs/readiness-policy.md` — document startup, release, target selection, timing, risks and remaining gates.
- `test/cli.test.ts`, `test/interactive.test.ts`, `test/runLoop.runner.test.ts`, `test/tmux.test.ts` — extend the cases described below.

No deletions.

## Exact file list to be created

None. Existing commands, adapters, state and test suites cover the change.

## Reuse and Scope

**Startup.** After runtime and lifecycle initialization, inside startup rollback protection and before startEffects, call setOwnerPause(paths, true) when requested. Keep launch, writable owner clients, reportStartup and the initial runTick. The existing durable manual pause prevents automatic assignment and input through handover and restart. Tell the owner to type directly in agent panes, resolve trust or settings, then press p/Space in the coordinator or use coord resume with --run for standalone start. Preserve headless operation, holds and ordinary unflagged startup.

**Owner input.** Keep plain /steer routed through queueOwnerGuidance for the next cohort. Add `/steer --force <text>` for literal immediate guidance to all active agents on the next poll, including before JOIN. Reject empty or control-bearing payloads and retain single-line editing. Add clearly labeled force choices after existing n menu entries for each configured agent and all, reusing the menu confirmation and per-target error handling. Warn that forced input can append to drafts, interrupt work or approve a dialog. Keep ordinary n unchanged.

Extend ownerReminders with an optional force flag and guidance payload and reuse request IDs, runTick ordering before pause/hold returns, ownerAttemptsThisTick and sendOwnerReminder outcome handling. Snapshot the intended issue session and targets at request time. Recheck live session, unfinished issue, roster for guidance, configuration and any bound review pane across waits and keys. Forced n still resolves the current owed action through ownerReminderMessage and checks assignment and completion throughout. Without one, report no-owed-action and direct the owner to forced guidance. Guidance requires no action, never orders or marks an action injected and never queues future guidance. Journal request, agent, kind and outcome without logging guidance text. Isolate failures per recipient. Neither operation changes automatic credit, pauses or holds.

Use an optional trailing force option on remind. Explicit force uses its live-pane path even for Grok/Cursor, leaving copy mode and bypassing screen and timing vetoes. Keep ordinary deliverGrok and automatic gates intact. Reuse resolveNudgeKeys, typeAndSubmit and sendKey with literal argument separation for leading dashes, authority checks, dead/unknown pane refusal and partial-send uncertainty. Preserve reviewTerminalProblem, reviewSendProblem, launch token and pane identity. For forced first review reminders retain orderAgentAction and reserveReviewPrompt via begin, using launch-bound remind instead of automatic composer checks. Never substitute guidance for the first review assignment or send to an unconfirmed reviewer. Preserve existing successful reminder bookkeeping.

**Antigravity.** Pass an optional startup probe flag through nudge only for the first automatic participation-ready delivery with zero sends, outside review and resend. Existing composerLineEmpty already accepts color 5;103. For an otherwise idle ruledComposer with a single nonempty row, normal footer, no dialog, no pending action and only a composer refusal, confirm the same candidate after the existing delay. Recheck injectionGate, vendor foreground and authority, reserve once immediately before sending one literal space without Enter. Wait for redraw and recapture. Require a genuinely blank input after stripping styling and whitespace, unchanged prompt structure and normal readiness on fresh captures before continuing the usual paste and submit with the same reservation. Never clear text or backspace. If text remains, capture fails, or a gate changes, stop before paste or Enter, report the possible extra space and retain the existing mid-send uncertainty hold. Do not probe again on subsequent polls. Missing prompts, busy screens, verification overlays and multiline drafts remain blocked. Preserve exact pending-message submit-only recovery.

## Tests

1. In test/cli.test.ts use runCli, successfulStartGit and injected startEffects and makeRunLoop to exercise both flag spellings of the start invocation. Observe manualPaused before launch and on initial tick, writable launch requested, no automatic work until release and normal progress after resume. Retain existing unflagged startup coverage.
2. In test/interactive.test.ts extend the PassThrough fixture to check forced line dispatch, blank rejection, single/all force selection and cancellation alongside plain queued guidance and unchanged menu indices.
3. In test/runLoop.runner.test.ts extend safetyFixture and its recording TerminalAdapter. Exercise paused pre-assignment guidance, held forced action resend and stale target refusal. Assert per-agent outcomes, no duplicate automatic injection, no false lifecycle credit, unchanged holds and budgets and no guidance in the journal.
4. In test/tmux.test.ts reuse the scripted runner, Grok pane and Antigravity capture sequences. Compare ordinary refusal with forced literal delivery on an occupied Grok prompt and verify changed review identity still blocks. Table-test suggestion disappearing versus persistent draft and overlay, checking exact keys, one reservation, no Enter after failed probe and no probe outside startup.

Run `pnpm exec vitest run test/interactive.test.ts test/runLoop.runner.test.ts test/tmux.test.ts` and `pnpm exec vitest run --config vitest.system.config.ts test/cli.test.ts`. Use injected panes and clocks without new repositories or live CLIs.

## Alternatives Rejected

Pausing after foreground controls open loses the race with startIssue's initial tick. A mandatory startup prompt stalls unattended runs. Replacing ordinary steering loses durable cohort guidance. Treating every unfamiliar prompt color as empty risks submitting real drafts.

## Risks and Mitigations

Force deliberately allows prompt damage. Keep it explicit, warn before use and distinguish terminal submission from agent acceptance. A space can race owner typing, so bound it to one charged attempt and surface recovery instructions. A failed probe may require owner inspection and hold release. Preserve automatic protection for every other send and keep the existing serialized poll loop, state schema and dependencies.

## Conclusion

Owners can reserve startup time, send guidance without waiting for a cohort and deliberately resend an owed action despite prompt drift. Automatic Antigravity delivery proceeds only after the suggestion disappears and the composer passes fresh checks.
