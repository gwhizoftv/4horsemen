# Implementation Plan — Issue #294

## Exact File List to be changed or deleted

- `src/agentLifecycle.ts`
  - Add `lastStoppedAt: timestampSchema.nullable().default(null)` to `agentLifecycleEntrySchema` and `emptyEntry` (backward compatible with existing `agent-lifecycle.json` files).
  - Maintain `lastStoppedAt` in `applyLifecycleObservation`: set `lastStoppedAt = now` on `kind === "stopped"`; preserve it across same-session `kind === "status"` (Antigravity `status-line`) and `kind === "telemetry"` (Claude `status-line`) observations so continuous status-line renders do not erase a `Stop` observation; clear it to `null` on `sessionChanged`, `session-start`, `session-end`, `prompt-submitted`, `failed`, `tool-start`, and `tool-activity`.
  - Clear `lastStoppedAt: null` in `markActionInjected` whenever a new prompt is injected.
  - Update `semanticallyEqual` in `observeAgentLifecycleWithResult` to normalize `lastStoppedAt` to `null | "stopped"` alongside `updatedAt` and `lastEventAt` so duplicate `Stop` hooks continue to deduplicate (`changed: false`) while a `Stop` following `tool-start`/`tool-activity` still transitions `null -> now` (`changed: true`).
  - Export `isEstablishedHookIdle(entry, cursor)` returning `true` only when:
    - `entry !== undefined && entry.health === "healthy"`
    - `entry.sessionId !== null && !entry.retiredSessionIds.includes(entry.sessionId)`
    - `entry.lastStoppedAt !== null`
    - `entry.toolActivity.pending === 0` and `(entry.toolActivity.at === null || Date.parse(entry.toolActivity.at) <= Date.parse(entry.lastStoppedAt))`
    - `entry.lastFailure === null || entry.lastFailure.sessionId !== entry.sessionId || Date.parse(entry.lastFailure.evidence.observedAt) < Date.parse(entry.lastStoppedAt)`
    - `entry.ready !== null`, and when `cursor` is provided, `(cursor.lastAcceptedActionId != null && entry.ready.actionId === cursor.lastAcceptedActionId) || (cursor.actionId != null && entry.ready.actionId === cursor.actionId)` (guaranteeing cold-start `R1.join` before any completed turn is never treated as established).
- `src/terminal.ts`
  - Add optional `fallbackFrom?: PromptBlockedReason` to `NudgeOutcome`.
  - Extend the `options` parameter of `TerminalAdapter.nudge(...)` to `{ resend?: boolean; establishedHookIdle?: boolean }` and update its doc comment to record that `establishedHookIdle` applies only to non-Grok seats while keeping all gate, negative-chrome, permission-prompt, recapture, and unsent-draft guards intact.
- `src/tmux.ts`
  - Extract `paneTail(text: string): string` and `paneHasPermissionPrompt(tail: string): boolean` from `ownerPaneFacts` so `ownerPaneFacts`, `harnessPromptReadiness`, and `codexTail` share the exact same permission-prompt check without recursion.
  - Add `ANTIGRAVITY_RULE = /^[─━═┄┅┈┉]{3,}$/` and `antigravityComposer(paneText: string): PaneLine[] | null` recognizing `agy 1.6.1+` steady-state ruled `>` composers: find the last line with `plain === ">"` or `plain.startsWith("> ")`, find the first `bottomRuleAt > composerAt` matching `ANTIGRAVITY_RULE`, and return `lines.slice(composerAt, bottomRuleAt)` when `lines.length - 1 - bottomRuleAt <= 2` and either `lines[composerAt - 1]` matches `ANTIGRAVITY_RULE` or `lines[composerAt].plain === ">"`.
  - Update `PromptReadiness` to `{ ready: true; reason: "vendor-prompt" | "lifecycle-idle"; fallbackFrom?: PromptBlockedReason } | { ready: false; reason: PromptBlockedReason }` and accept `options: { establishedHookIdle?: boolean } = {}` in `harnessPromptReadiness`.
  - In `harnessPromptReadiness`:
    - Keep `isGrokSeat(agentId)` strictly on `grokComposer` / `grokTurnChrome` regardless of `establishedHookIdle`.
    - Keep `trust-dialog` first for all non-Grok agents.
    - Compute `permission = paneHasPermissionPrompt(paneTail(paneText))` and fail closed (`<agent>-no-prompt`) when a live permission prompt is visible.
    - For `antigravity`: add `Thinking` to `inFlightStatusLine(plain, "Generating|Running|Working|Thinking")` for `antigravity-turn-chrome`; keep `antigravity-verify-overlay`; fail closed on `permission`; return `vendor-prompt` when `antigravityComposer(paneText) !== null` or the legacy `/>|shortcuts|Accept-edits/i && /Antigravity|Gemini|accept-edits/i` check matches; otherwise, if `options.establishedHookIdle === true && plain.trim() !== ""`, return `{ ready: true, reason: "lifecycle-idle", fallbackFrom: "antigravity-no-prompt" }`; else return `{ ready: false, reason: "antigravity-no-prompt" }`.
    - For `claude`: keep `claude-usage-wait`; fail closed on `permission`; keep `/❯|auto mode|-- INSERT --|-- NORMAL --|-- VISUAL/i`; otherwise, if `options.establishedHookIdle === true && plain.trim() !== ""`, return `{ ready: true, reason: "lifecycle-idle", fallbackFrom: "claude-no-prompt" }`; else return `{ ready: false, reason: "claude-no-prompt" }`.
    - Keep `muse` strictly on `museTurnChrome` / `museComposer` (Muse has no native lifecycle hooks and its footer check protects against confirmation/steering banners).
  - Extend `codexTail(paneText, options?: { establishedHookIdle?: boolean })` to return `{ composer, footer, footerDrift: boolean } | null`: run the existing strict `CODEX_FOOTER` parser first (`footerDrift: false`); only when that fails AND `options.establishedHookIdle === true` AND `!paneHasPermissionPrompt(paneTail(paneText))`, accept an unambiguous closed rule box (`top` matching `CODEX_RULE`, matching `edge` bottom rule at `bottomRuleAt > 0`, 1–2 short non-dialog footer lines below `bottomRuleAt`) with `footerDrift: true` while still passing `composer` (`after.slice(0, bottomRuleAt)`) through `codexComposerEmpty(composer)` so unsent owner drafts and unexpected multi-line dialogs still fail closed as `codex-composer-not-ready`.
  - Update `TmuxController.nudge(...)` to accept `options: { resend?: boolean; establishedHookIdle?: boolean } = {}`, compute `establishedHookIdle = options.establishedHookIdle === true && !isGrokSeat(agent.id)`, pass it into `harnessPromptReadiness` and `codexTail` while retaining `injectionGate`, `NUDGE_BEFORE_ANTIGRAVITY_MS` recapture for Antigravity, pre-send recapture for Claude/Codex/Muse, and draft checks, and include `detail: "lifecycle-idle"` (unless `submitOnly` already sets `"pending-prompt-submitted"`) plus `fallbackFrom` on the returned `sent` `NudgeOutcome` whenever fallback was used.
- `src/issueReport.ts`
  - Export `vendorVersionFor(start, entry, agent)` resolving `entry?.containment?.probe?.vendorVersion` (when present and not `"unknown"`), then `start.agentVersions?.[agent]`, then `"unknown"`.
  - Export `hookIdleDeferralMessage(issue, agent, vendorVersion, code, human)` formatting a clear `[WARN]` message stating that lifecycle hooks report idle (`Stop + ready, pending=0`), naming the scrape deferral `code`, `vendorVersion`, human rationale, and recovery guidance (`n` reminder / reporting CLI UI drift).
  - Update `renderIssueReport` so active, unsent (`entry.action?.delivery === "ordered"`), established hook-idle agents with non-scrollback deferrals recorded on the current action display a `[WARN]` line naming the deferral code(s) and vendor version, and ensure the summary cue is `[WARN]` (when not already `[ACTION]`).
- `src/runLoop.ts`
  - In `deliver(...)`, compute `establishedHookIdle = reason !== "resend" && !isGrokSeat(agent) && isEstablishedHookIdle(entry, cursors.agents[agent])` and pass `{ resend: reason === "resend", establishedHookIdle }` to `this.terminal.nudge(...)`.
  - When `result.status === "sent"` and `result.fallbackFrom !== undefined`, log a non-blocking `[WARN]` naming the agent, `vendorVersionFor(start, entry, agent)`, and `result.fallbackFrom`, and include `scrapeFallbackFrom` and `vendorVersion` in the `nudged` journal details.
  - In `journalDeferral(...)`, evaluate `entry`, `delivered`, `gateWaiting`, `hookIdle = isEstablishedHookIdle(entry, cursors.agents[agent])`, and `contradiction = !scrollback && gateWaiting && hookIdle` before the deduplication early return; key hook-idle contradictions as `dedupKey = contradiction && key !== "unrecognized-overflow" ? `${key}:hook-idle` : key` (counting `unknownCount` on base codes with `:hook-idle` stripped) so a `Stop` arriving after an earlier pre-`Stop` deferral still emits the contradiction warning once without repeated churn; include `hookIdleConflict: true` and `vendorVersion` in the `nudge-deferred` journal details and log `hookIdleDeferralMessage(...)` instead of the generic `[WAIT]` line.
- `test/tmux.test.ts`
  - Add unit tests reproducing the exact `issue-290` scrolled `agy 1.6.1` idle pane and verifying negative-guard safety, `Thinking…` turn chrome, `antigravityComposer` variants, `establishedHookIdle` fallback for `antigravity`/`claude`/`codex` (including boxed footer drift vs unsent draft vs unexpected dialog), Antigravity recapture safety, and Grok non-bypass.
- `test/agentLifecycle.test.ts`
  - Add unit tests for `lastStoppedAt` transitions (preserved across `status-line`, cleared on injection/prompt-submit/tool-activity/session-change/session-end/failure, deduplicated on repeated `Stop`, legacy schema default) and `isEstablishedHookIdle`.
- `test/runLoop.delivery.test.ts`
  - Add run-loop delivery tests covering the `issue-290` `antigravity` delivery path, established hook-idle fallback across CLI chrome/footer drift, negative-guard fail-closed safety, and the `[WARN]` scrape-vs-lifecycle contradiction diagnostic naming deferral code and vendor version (including post-deferral `Stop` arrival and deduplication).
- `test/issueReport.test.ts`
  - Add unit test verifying `renderIssueReport` surfaces the `[WARN]` scrape-vs-lifecycle contradiction naming the deferral code and vendor version for an active unsent hook-idle agent and clears it after delivery or completion.

## Exact file list to be created

None. All production and test changes belong in the existing files listed above.

## Reuse and Scope

- **Existing functions, types, helpers, and fixtures reused**:
  - `stripAnsi`, `paneLines`, `inFlightStatusLine`, `CODEX_RULE`, `CODEX_FOOTER`, `codexTail`, `codexComposerEmpty`, `claudeUsageWait`, `grokComposer`, `grokTurnChrome`, `museComposer`, `museTurnChrome`, `ownerPaneFacts` (permission-prompt matcher extracted into shared `paneTail` + `paneHasPermissionPrompt`), `harnessPromptReadiness`, `NUDGE_BEFORE_ANTIGRAVITY_MS`, and `TmuxController.nudge` in `src/tmux.ts`.
  - `PromptBlockedReason`, `NudgeOutcome`, and `TerminalAdapter` in `src/terminal.ts`.
  - `agentLifecycleEntrySchema`, `applyLifecycleObservation`, `observeAgentLifecycleWithResult`, `semanticallyEqual`, `markActionInjected`, and `readAgentLifecycle` in `src/agentLifecycle.ts`.
  - `start.agentVersions` (`src/state.ts`) and `entry.containment.probe.vendorVersion` (`src/agentLifecycle.ts`) for observed vendor versions, without spawning any new CLI version probes during the run loop.
  - `CoordinatorRunLoop.deliver`, `CoordinatorRunLoop.journalDeferral`, `DEFERRAL_RATIONALE`, `deferralRationale`, and `isGrokSeat` in `src/runLoop.ts`.
  - `renderIssueReport` in `src/issueReport.ts`.
  - Existing test helpers `safetyFixture`, `IDLE_PANE`, `fixture` (`test/support/runLoopFixture.ts`), `runnerWithPrompt`, `boxedCodexPane`, `grokPane`, `musePane`, `noopSleep` (`test/tmux.test.ts`), `entry`, `runtime`, `action` (`test/agentLifecycle.test.ts`), and `start`/`complete` (`test/issueReport.test.ts`).
- **Scope discipline**:
  - No new files, dependencies, journal event types, or `cursors.json` schema changes are introduced.
  - Existing concurrency, poll-loop, watchdog (`watchOwedWork`), hold/budget (`actionSafety`), Grok strict composer gating, Muse composer gating, and `ownerAttention` projection remain intact.

## Tests

Use fast in-memory Vitest fixtures (no real Git repositories or tmux servers are needed because all behaviors under test are pane classification, lifecycle transitions, run-loop delivery/deferral decisions, and report rendering).

Run focused tests during development:
- `pnpm exec vitest run --config vitest.config.ts test/tmux.test.ts test/agentLifecycle.test.ts test/runLoop.delivery.test.ts test/issueReport.test.ts`

Pre-commit hook owns `pnpm check:fast` (`pnpm lint && pnpm typecheck && pnpm test:fast && pnpm test:system`); coordinator owns final `pnpm check`.

Focused test cases to add (each fails before the change and passes after):

1. `test/tmux.test.ts`:
   - Exact `issue-290` scrolled `agy 1.6.1` idle pane (with and without ANSI sequences, plus ruled composer with placeholder and wrapped pending prompt) returns `{ ready: true, reason: "vendor-prompt" }` from `harnessPromptReadiness(pane, "antigravity")`.
   - `antigravity` fails closed (`ready: false`) on cold splash without a composer (`"Antigravity CLI\nLoading…"`), `trust-dialog`, `antigravity-verify-overlay`, permission prompt (`"Run this command?\n> 1. Yes\n  2. No"`), and live `antigravity-turn-chrome` (`Thinking…`, `Thinking for 12s`, `Working…`, `esc to cancel`) even when a ruled `>` composer is visible in the viewport.
   - `harnessPromptReadiness(pane, vendor, { establishedHookIdle: true })` returns `{ ready: true, reason: "lifecycle-idle", fallbackFrom }` for scrolled/drifted panes without positive prompt chrome on `antigravity` and `claude`, while STILL failing closed on blank panes, `trust-dialog`, `claude-usage-wait`, `antigravity-turn-chrome`, `antigravity-verify-overlay`, and live permission prompts; `grok`/`cursor` and `muse` never bypass positive composer checks.
   - `TmuxController.nudge` with `{ establishedHookIdle: true }`:
     - Delivers on drifted `antigravity`/`claude` panes (returning `detail: "lifecycle-idle"` and `fallbackFrom`) while still deferring if `antigravity-verify-overlay` or `antigravity-turn-chrome` appears during the `NUDGE_BEFORE_ANTIGRAVITY_MS` recapture.
     - Delivers on a boxed Codex pane with drifted footer copy (`87% window remaining` / `? for help`) when the composer is empty, while still failing closed with `codex-composer-not-ready` on an unsent owner draft inside the drifted box or on `boxedCodexPane() + "\nUnexpected dialog"`.
2. `test/agentLifecycle.test.ts`:
   - `lastStoppedAt` defaults to `null` for legacy persisted entries, is set on `Stop`, survives Antigravity `status-line` (`kind: "status"`) and Claude `telemetry`, is cleared on `markActionInjected`, `prompt-submitted`, `tool-start`, `tool-activity`, `session-start`, `session-end`, `failed`, and session replacement, deduplicates repeated `Stop` hooks (`changed: false`), and refreshes on a new `Stop` after tool activity (`changed: true`).
   - `isEstablishedHookIdle` returns `true` only when `health === "healthy"`, non-retired `sessionId`, `lastStoppedAt !== null`, `toolActivity.pending === 0`, no newer tool activity or failure, and matching `ready` receipt (`lastAcceptedActionId` or `actionId`); returns `false` on cold start (`R1.join`), open tool calls, post-`Stop` tool activity, or retired/replaced sessions.
3. `test/runLoop.delivery.test.ts`:
   - Reproduces the `issue-290` sequence for `antigravity`: accepted prior action, `ready` receipt, `Stop` hook, subsequent `status-line` hook (`pending === 0`), and the scrolled `agy 1.6.1` idle pane — verifies `CoordinatorRunLoop.runTick()` injects the next action on the first tick instead of deferring with `antigravity-no-prompt`.
   - Verifies an established hook-idle agent (`claude` / `antigravity` / `codex`) with drifted chrome/footer delivers via `lifecycle-idle` fallback (logging `[WARN]` with fallback code and `vendorVersion`, journaling `readiness: "lifecycle-idle"`, `scrapeFallbackFrom`, and `vendorVersion`), while cold-start sessions without `Stop` + `ready` and sessions with unsafe negative chrome (`antigravity-verify-overlay`, `antigravity-turn-chrome`, `trust-dialog`) or an unsent Codex owner draft stay blocked.
   - Verifies a healthy hook-idle agent that is still deferred by a scrape check (e.g., `antigravity-verify-overlay`, `codex-composer-not-ready`, permission prompt, or `pane-capture-unavailable`) emits the owner-visible `[WARN]` scrape-vs-lifecycle contradiction diagnostic naming the exact scrape deferral code and vendor version (from `probe.vendorVersion` or `start.agentVersions`) once, journals `hookIdleConflict: true` and `vendorVersion`, and also emits the contradiction once if `Stop` arrives after an earlier pre-`Stop` deferral.
4. `test/issueReport.test.ts`:
   - Verifies `renderIssueReport` includes the `[WARN]` scrape-vs-lifecycle contradiction line naming the deferral code and vendor version for an active, unsent, hook-idle agent and omits it once the action is injected or the issue completes.

## Alternatives Rejected

- **Removing positive prompt scraping altogether for all states (including cold startup):** Rejected because on cold launch (`R1.join`) or right after a process restart, `agy`/`claude`/`codex` can already show the expected foreground process name while still on a startup splash or loading screen where typed keystrokes are discarded. Positive prompt checks remain valuable on cold startup; established hook-idle sessions (`Stop` + `ready` + `pending === 0`) are what prove the CLI is booted and idle.
- **Relying solely on `entry.lastEvent === "Stop"` without persisting `lastStoppedAt`:** Rejected because Antigravity continuously emits `status-line` (`kind: "status"`), which overwrites `entry.lastEvent` from `"Stop"` to `"status-line"` seconds after `Stop` (as observed in `issue-290`). A dedicated `lastStoppedAt` field that survives same-session `status-line` renders while clearing on injection, new prompts, tool activity, failures, or session changes avoids that race cleanly.
- **Accepting any unruled standalone `>` line in `antigravityComposer` without horizontal rules:** Rejected because an unruled `>` followed by arbitrary lines during boot (e.g. startup output or markdown blockquotes) could produce false positives on cold startup. Requiring the horizontal rule structure for `antigravityComposer` matches `agy 1.6.1+` directly, preserves the legacy branch for older `agy` panes, and relies on `establishedHookIdle` if a future version drops rules after startup.
- **Relaxing `grok`/`cursor` or `muse` positive composer gates:** Rejected because neither Grok nor Muse emits native `Stop` lifecycle hooks, and Grok's Enter key can approve permission/sign-in prompts (already enforced even for owner reminders) while Muse's footer check explicitly guards against destructive confirmation dialogs and transient steering banners.
- **Bypassing `codexComposerEmpty` draft checks on footer drift:** Rejected because typing over an unsent owner draft would submit private or unintended text. Keeping `codexComposerEmpty` strictly enforced inside the closed rule box protects drafts while still surviving footer-copy changes.

## Risks and Mitigations

- **Risk: Typing into a live permission or confirmation dialog under `establishedHookIdle`.**
  - *Mitigation:* Extract and run `paneHasPermissionPrompt` (alongside `trust-dialog`, `claude-usage-wait`, `antigravity-turn-chrome`, `antigravity-verify-overlay`, and `pane-capture-unavailable`) on every pane check before allowing `lifecycle-idle` fallback, and keep `isGrokSeat` excluded from fallback entirely.
- **Risk: Typing into a turn started manually by the owner after `Stop`.**
  - *Mitigation:* `prompt-submitted`, `tool-start`, and `tool-activity` clear `lastStoppedAt`, and `isEstablishedHookIdle` additionally checks `toolActivity.pending === 0` and `toolActivity.at <= lastStoppedAt`, while live turn-chrome negative guards (`antigravity-turn-chrome` now including `Thinking`, `codex-turn-chrome`) and Antigravity's 2500ms recapture still fail closed.
- **Risk: Log spam or repeated disk writes when a hook-idle agent remains blocked by a persistent scrape guard (e.g., verify overlay or unsent draft).**
  - *Mitigation:* Deduplicate hook-idle contradiction diagnostics in `actionSafety[agent].deferrals` and journal `eventId` via `${key}:hook-idle` (preserving `UNKNOWN_DEFERRAL_LIMIT` overflow bounding), so the `[WARN]` diagnostic is logged and journaled once per `(actionId, code)` transition and also visible on demand in `coord status`.
- **Risk: Breaking existing persisted runtimes or legacy tests.**
  - *Mitigation:* `lastStoppedAt` defaults to `null` in `agentLifecycleEntrySchema` (which is non-strict), `options.establishedHookIdle` defaults to `false` in `harnessPromptReadiness` and `TmuxController.nudge`, `fallbackFrom` is optional on `NudgeOutcome`, and no `cursors.json` schema changes are made.

## Conclusion

This plan resolves the `issue-290` `agy 1.6.1` stall directly by recognizing `antigravity`'s ruled steady-state `>` composer without anchoring on scrolled-off splash or footer copy and by closing the `Thinking…` gap in `antigravity-turn-chrome`. Across hook-backed CLIs (`antigravity`, `claude`, and boxed `codex`), it separates cold-start scraping from established hook-idle sessions (`Stop` + `ready` + `pending === 0`, preserved across `status-line` renders) so minor chrome/footer drift cannot deadlock delivery while all negative safety guards, permission-prompt checks, recapture waits, and unsent-draft checks remain strictly fail-closed. Whenever a healthy hook-idle agent is still deferred by a scrape check—or requires lifecycle-idle fallback—`coord` surfaces an explicit `[WARN]` diagnostic naming the scrape deferral code and observed vendor version in both live output and `coord status`.
