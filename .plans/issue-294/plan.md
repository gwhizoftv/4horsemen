# Issue 294 — Deliver to an idle composer after the splash scrolls away

In issue 290 the previous ballot's ready receipt and Stop arrived before the
next order. Antigravity 1.6.1 still displayed an empty input box, but the
brand check rejected it for over ten hours. Fix that screen directly and
let corroborated lifecycle evidence resolve minor changes in status text.
Keep delivery authorization separate from the decision that keys are safe.

## Exact File List to be changed or deleted

- `src/tmux.ts` — recognize the Antigravity composer, check live vetoes and drafts, and tolerate changed footer copy on established sessions.
- `src/terminal.ts` — extend the optional automatic nudge options and closed prompt refusal types.
- `src/agentLifecycle.ts` — retain same-session Stop and ready evidence through status renders and ordering.
- `src/runLoop.ts` — supply the evidence check, explain refusals and surface disagreements on normal output.
- `test/support/runLoopFixture.ts` — supply realistic idle screens and share the existing action replacement helper.
- `test/runLoop.recovery.test.ts` — use the shared helper and the Antigravity screen when returning from frozen busy chrome.
- `test/tmux.test.ts` — extend pane recognition and guarded key tests.
- `test/agentLifecycle.test.ts` — cover evidence lifetime with the existing lifecycle fixtures.
- `test/runLoop.delivery.test.ts` — exercise handoff, deferral, warning and recovery through the real delivery path.
- `docs/readiness-policy.md` — document the safety boundary, refusal codes and diagnostic.
- `docs/coord-driver.md` — correct the automatic delivery and lifecycle paragraphs that currently claim Stop alone permits typing without checking the composer.

No deletions.

## Exact file list to be created

None. The existing adapter, lifecycle store, delivery loop and test fixtures cover the change. No dependency, new runtime file or configuration switch is needed.

## Reuse and Scope

### Recognize the live input area

1. In `harnessPromptReadiness`, keep trust, cancellation and account verification ahead of every Antigravity success. Add `Thinking` to the same anchored `inFlightStatusLine` words used by `paneHasBusyIndicator`. Preserve spinner, timer and quoted-prose behavior. Keep the watchdog independent.
2. Use `paneLines`, `PaneLine` and `stripAnsi` to locate the final composer. For Antigravity accept a standalone `>` between matching horizontal rules at the screen tail, with no footer or one status row such as `coord lifecycle`. This works with the two-argument API, even without hooks. Retain older unboxed prompts with a real leading `>` row and recognizable adjacent vendor footer, including the existing Gemini/shortcuts fixtures. Remove the viewport-wide conjunction. Splash words, shortcuts, `accept-edits`, a prose chevron, transcript history or a clipped box alone cannot qualify. Never scan back to a previous empty prompt after rejecting the latest tail.
3. Keep composer recognition and permission to submit distinct. In `TmuxController.nudge` use the parsed editable rows in `proofRefusal` and `promptPending`. Check Antigravity and Claude for single-line and wrapped drafts too. For Claude use the final `❯` row, enclosing rules where present and existing mode/status indicators outside the input. Mode text alone cannot prove the input empty. Add `antigravity-composer-not-ready` and `claude-composer-not-ready` to `PromptBlockedReason` and `DEFERRAL_RATIONALE`, with no draft excerpts.
4. For Antigravity, Claude and Codex permit text injection only into an empty composer. Retain `composerLineEmpty` for measured Codex styling. For submit-only recovery compare the entire editable content against the current normal or resend `renderNudgeText` including path, ID and digest when supplied. Reuse the wrap handling pattern in `grokComposerHolds`, preserving meaningful spaces. An ID substring, changed digest, added text or footer match cannot submit a draft. Keep the existing standalone `pendingPromptInComposer` observation API. Recheck empty versus pending before reserving, as Muse does, so a changed decision defers.

### Use lifecycle evidence only for ambiguous chrome

- Keep `consumeReady`, `maybeLifecycleNudge`, `watchOwedWork` and their existing authorizations. A Stop never initiates a send, and a recognized safe composer still works without hooks. A newly ordered `LifecycleAction` has a null session ID, and a later Antigravity status render can replace `lastEvent`. Neither field proves the previous turn stopped.
- In `agentLifecycleEntrySchema` and `emptyEntry` add two nullable session IDs defaulting to null for legacy files. Bind one in `recordAgentReady` when recording a valid receipt. Set the other in `applyLifecycleObservation` only for a normalized `stopped` with explicit current session identity after stale-session filtering. Reject a known conflicting turn. Preserve both across same-session status, telemetry, workflow acceptance and `orderAgentAction`. Clear Stop evidence on subsequent prompt, tool activity or failure. Clear both bindings on session start, replacement, end or `markActionInjected`. Keep the existing ready object, duplicate handling, hook receipts, lock and schema version. This supports either arrival order without timestamp heuristics.
- In `deliver`, extend the existing `TerminalAdapter.nudge` options beside `resend` with an optional synchronous `isHookIdle` predicate. Bind it to this session, receipt and order. Check a non-null, non-retired, non-fresh session matching both bindings, healthy state, zero pending tools, a ready ID valid for this cursor (current or last accepted), and the same ordered, unfinished action ID and digest. Re-read lifecycle state on demand after waits and immediately before reserving a send that depends on this evidence. Loss of proof leaves only the strict path. Never infer idle from hook silence, a status render, JOIN or a hold release.
- For Antigravity, Claude and Codex only, after `injectionGate` confirms the expected foreground via `harnessLooksReady` (use `agentHarnessProcess` if the configured name is absent for this relaxation), let that predicate relax footer wording. Try the strict parser first. With a closed rule pair allow a changed or omitted passive status row below it, up to the two existing rows for Codex. For example, keep the box when the context percentage moves before its label or a shortcut caption changes. Preserve `codexTail`'s matching width and marker column, raw styling, `codexVimNormal` and unboxed draft protection. For unboxed prompts retain a distinct status boundary such as a shortcut hint or mode indicator. A legacy Antigravity prompt can lose its brand if the adjacent shortcut row remains. Never discard arbitrary continuation rows. Use the same parsed tail for emptiness, pending text and key selection.
- Reject added menu, confirmation, sign-in or dialog lines, unknown layouts, blank captures, live turn chrome and usage/rate waits before relaxing anything. Factor out the relevant anchored quota and permission patterns from `ownerPaneFacts` for negative checks, avoiding recursion into readiness. Include active rate-limit lines and Claude's spinner with elapsed time or escape-to-interrupt hint. Preserve `claudeUsageWait`, the Claude vendor-wait hold and Codex's existing Enter-only queue behavior on already recognized layouts. A changed footer cannot override a live turn. Muse and Grok (including Cursor) have no native Stop bridge here. Keep their positive composer, placeholder, steering and per-key protections intact.
- Keep Antigravity's 2.5-second recapture and apply the full check again there. Preserve `resolveNudgeKeys`, `typeAndSubmit`, per-key pane gates, pre-batch recaptures, authority checks, send credit, partial-send holds and explicit owner reminders. No new polling or alternate send path.

### Tell the owner when the pane disagrees

Pass the refusal stage from `deliver` to `journalDeferral`. Evaluate current hook-idle evidence and `gateWaiting` before the existing repeated-code early return. For a still owed, ordered action blocked at prompt or Antigravity recapture, emit a normal `[WAIT]` or `[WARN]` on the first confirmed disagreement, including when the same refusal was recorded before Stop arrived. Name the issue, agent, exact scrape code, same-session `containment.probe.vendorVersion` and reason. Say that ready and Stop indicate idle with zero pending tools. Suggest inspecting the pane, reporting possible CLI drift and using `n` only after confirming safe input. Use a bounded printable version or explicit `unknown` if absent, unsafe or stale. Never echo pane text or launch another CLI.

Keep the original journal code, event ID and one ordinary deferral per code. Remember the warning once per action and known prompt code with a distinct marker in `actionSafety.deferrals`, excluded from unknown-code accounting. Persist it with the ordinary mutation even if only the warning is new. Repeated polls and restarts stay quiet. Preserve scrollback reminders and suppress disagreement warnings for gate failures, accepted work, completion and background waits.

## Tests

Use fake tmux runners and the existing temporary runtime. No new repositories, CLI launches or real waits.

1. In `test/tmux.test.ts`, exercise the exact issue-290 capture including both transcript lines, blank line, 80-column rules, bare prompt and lifecycle footer. Extend the readiness table with styled/changed status text, branded splash with shortcuts but no input, quoted history, trust, verify, cancel and each live status including Thinking with a valid box. Assert specific refusal reasons. Extend the existing nudge tests with `runnerWithPrompt`, `noopSleep`, `commandsIn` and `boxedCodexPane`. Compare cold and established footer drift, empty versus wrapped draft/ID quotation versus exact pending prompt, and a draft or veto appearing at recapture. Assert exact keys or zero keys and zero reservations.
2. In `test/agentLifecycle.test.ts`, extend `runtime`, `entry` and the status/deduplication cases to check both receipt orders, Stop followed by status and a new order, legacy missing fields, and invalidation by tools, submission, failure, send or session change. A retired Stop cannot restore eligibility.
3. In `test/runLoop.delivery.test.ts`, reuse `safetyFixture`, the existing `nextAction` moved from the recovery suite, real ready-file consumption and `observeAgentLifecycle`. Share the exact Antigravity capture from the fixture module with the pane tests. Replace the synthetic mixed-brand idle pane for Antigravity and Claude with vendor-specific tails. Establish the Antigravity session through status, send JOIN, then reproduce ready, Stop, status and the next order. Assert one injection of the new ID and digest, one charge, ready consumed and no duplicate on another tick. Exercise Codex footer drift with and without evidence, including a tool start during the final `onCapture` callback. Verify no relaxed send on foreground mismatch, a live turn, usage wait or draft.
4. In that delivery suite, leave the pane unrecognizable across ticks before and after Stop. Use `recordContainmentEvidence` for the current session. Verify one visible disagreement with the exact code and recorded version, safe unknown-version fallback, no leaked text, one deferral event, zero sends or holds, and recovery when the composer returns. Reuse the existing scrollback, unknown-code overflow, usage-wait, resend and hold tests.

Run `pnpm test:fast test/tmux.test.ts test/agentLifecycle.test.ts test/runLoop.delivery.test.ts test/runLoop.recovery.test.ts test/runLoop.workflow.test.ts` during implementation. Leave mandatory `pnpm check:fast` to the configured hook and final `pnpm check` to the coordinator at the approved pin.

## Alternatives Rejected

Adding another mandatory footer literal repeats the failure on the next status-line change. Treating any chevron or Stop as permission to press Enter can submit an owner draft or answer a dialog. Reconstructing Stop from the journal on every poll adds work and can mistake a delayed event for current evidence.

## Risks and Mitigations

A status line can resemble wrapped input. Require an intact boundary and defer on ambiguity. A process can change while tmux waits. Revalidate the session and pane at the existing write boundary. A persistent refusal can flood logs or disappear behind a previous refusal. Track the disagreement separately and test repeated ticks with fresh loop instances.

## Conclusion

The recorded Antigravity screen works without a splash or hook dependency. Established sessions can tolerate minor changes to status text while retaining draft and safety checks. An unresolved disagreement gives the owner a specific, actionable warning without spending a send.
