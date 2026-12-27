# Plan Review — Issue #294

Bound plans reviewed:
- Codex plan: `e4dc566ba137d5f517b3896a4693064375adb64d` (`.plans/issue-294/plan.md`)
- Claude plan: `7f411538aa8f7f1a54736c36d7339ecf7a17cfaf` (`.plans/issue-294/plan.md`)
- Antigravity plan (own): `934300cf631c4da3b07282c22b7894b555da3f27` (`.plans/issue-294/plan.md`)

## Findings

### Codex plan (`e4dc566ba137d5f517b3896a4693064375adb64d`)

1. **Unmeasured Claude empty-composer rejection risks deadlocking idle Claude Code prompts**
   - **Plan claim / section:** `## Reuse and Scope` → `### Recognize the live input area`, items 3–4 (adding `claude-composer-not-ready` and requiring text injection only into an empty Claude `❯` composer while keeping `composerLineEmpty` only for measured Codex styling).
   - **Rule that must hold:** A vendor composer emptiness guard must only reject non-empty stripped text after that vendor's dimmed placeholder/suggestion ANSI styling has been measured and exempted (as `composerLineEmpty` in `src/tmux.ts` enforces for Codex, Muse, and Grok); otherwise normal idle prompts with ghosted suggestions deadlock automatic delivery.
   - **Concrete failure:** Claude Code paints dimmed prompt suggestions/placeholders directly inside its idle `❯` row (and existing fixtures such as `test/tmux.test.ts` and `test/runLoop.workflow.test.ts` pass non-empty `❯ ...` idle panes). Following the plan as written without measured Claude placeholder styling rejects every idle Claude pane displaying a dimmed suggestion with `claude-composer-not-ready`, introducing the same placeholder-deadlock failure class as #241 while trying to fix #294.
   - **Smallest correction:** Keep Claude's existing prompt, `trust-dialog`, `claude-usage-wait`, and permission-prompt guards without adding an unmeasured `claude-composer-not-ready` rejection in this issue.

2. **Antigravity running turns with non-keyword braille spinners remain classified as ready**
   - **Plan claim / section:** `## Reuse and Scope` → `### Recognize the live input area`, items 1–2 (accepting a standalone `>` between matching horizontal rules when `antigravity-turn-chrome` only checks `esc to cancel` and `inFlightStatusLine(plain, "Generating|Running|Working|Thinking")`).
   - **Rule that must hold:** `harnessPromptReadiness(paneText, "antigravity")` and `paneHasBusyIndicator(paneText, "antigravity")` must fail closed on live Antigravity turns whenever the ruled `>` box remains painted during execution.
   - **Concrete failure:** As Claude's replay of 1,604 `agy 1.6.4` frames demonstrates (and `src/tmux.ts` currently misses), `agy` keeps the ruled `>` composer painted during active turns while showing open-ended braille-spinner status rows above the box (e.g., `⣷ Reading file...`, `⣾ Managing tasks...`, `⣻ 5/7 steps · …`) that neither match `Generating|Running|Working|Thinking` nor guarantee `esc to cancel` in the captured viewport. Following the plan as written marks active running turns as `{ ready: true, reason: "vendor-prompt" }` and types into live turns.
   - **Smallest correction:** Add anchored braille-spinner turn-chrome detection (leading non-blank braille spinner glyph + space in live non-fenced rows above the composer) to both `harnessPromptReadiness` (`antigravity-turn-chrome`) and `paneHasBusyIndicator`. (Note: my own plan `934300cf631c4da3b07282c22b7894b555da3f27` shares this same gap and should incorporate the braille-spinner guard if selected.)

3. **Binding `ready` to `entry.sessionId` inside `recordAgentReady` breaks hook-idle eligibility when `ready` precedes the first session-bearing hook**
   - **Plan claim / section:** `## Reuse and Scope` → `### Use lifecycle evidence only for ambiguous chrome`, paragraphs 2–3 (adding two nullable session-ID bindings—binding one in `recordAgentReady` and one on `stopped`—and requiring a non-null session matching both bindings in `isHookIdle`).
   - **Rule that must hold:** `ready` and `Stop` arriving in either order must still establish hook-idle state for the session once `Stop` confirms the session ID, even when `ready` is consumed before the first session-bearing hook (e.g., when backgrounded `status-line` has not landed yet or `Stop` is the first hook carrying `sessionId`).
   - **Concrete failure:** When `consumeReady` calls `recordAgentReady` while `entry.sessionId` is still `null`, the plan binds the ready session ID to `null`. When `Stop` subsequently arrives with `sessionId: "s1"`, `entry.sessionId` and the Stop binding become `"s1"`, while the ready binding stays `null`. `isHookIdle` then compares `null === "s1"`, evaluates `false`, and permanently disables established-session fallback and disagreement warnings for that action.
   - **Smallest correction:** Do not require `recordAgentReady` to snapshot a potentially-null `sessionId`; bind `ready` by `actionId` (matching `cursor.lastAcceptedActionId` or `cursor.actionId`), record the session-scoped Stop timestamp/session on `stopped`, and clear both on `sessionChanged` / `session-end` / `markActionInjected`.

4. **Disagreement warnings ignore `start.agentVersions` when `containment.probe.vendorVersion` is absent or cleared**
   - **Plan claim / section:** `## Reuse and Scope` → `### Tell the owner when the pane disagrees` (reading only same-session `containment.probe.vendorVersion` and falling back to `unknown`).
   - **Rule that must hold:** Acceptance Criterion 4 requires surfacing the observed vendor version when a healthy, hook-idle agent is deferred by a scrape check, reusing version data already persisted by `coord`.
   - **Concrete failure:** `coord start` already records installed CLI versions in `start.agentVersions` (`src/state.ts:535`, `src/cli.ts:1456`). If the CLI restarted after `R1.join` (which resets `entry.containment` to `null` at `src/agentLifecycle.ts:512`), or if the probe omitted/reported `"unknown"`, the plan emits `unknown` even though `start.agentVersions?.[agent]` already contains the observed version.
   - **Smallest correction:** Fall back from same-session `entry.containment?.probe?.vendorVersion` (when not `"unknown"`) to `start.agentVersions?.[agent]`, and only then `"unknown"`.

### Claude plan (`7f411538aa8f7f1a54736c36d7339ecf7a17cfaf`)

5. **Ignoring all lines below Antigravity's closing rule allows non-`>` menus/confirmations below the box to pass as ready**
   - **Plan claim / section:** `## Design` → `### 1. Recognize the Antigravity prompt box (src/tmux.ts)` ("Text below the closing rule is ignored, because it is the owner's status line or background-task rows. Using the last `>` row is what rejects the quota menu.").
   - **Rule that must hold:** `harnessPromptReadiness` must fail closed on interactive permission/confirmation/selection menus rendered below the composer box regardless of whether the menu uses `>` or another cursor/option style (`❯`, `▶`, `›`, numbered prompts).
   - **Concrete failure:** If a permission dialog or confirmation menu below the closing `─` rule renders `Allow this command?\n▶ 1. Yes\n  2. No` (or `❯ 1. Yes`), there is no later `>` line below the box. Ignoring all text below the closing rule causes `antigravityComposer` to return the empty `>` box above it as `{ ready: true, reason: "vendor-prompt" }`, typing and pressing Enter into the menu. Additionally, matching only `─` (`SOLID_RULE = /^─+$/`) rejects valid alternate box-drawing rule glyphs (`━`, `═`) already handled by `CODEX_RULE`.
   - **Smallest correction:** Run a non-recursive permission/menu check (factored from `ownerPaneFacts`) over the pane tail before accepting `antigravityComposer` or `hookIdle`, bound/validate non-status lines below the closing rule, and accept `CODEX_RULE` horizontal rule characters.

6. **Established hook-idle relaxation still deadlocks on Codex footer-copy drift and on Antigravity/Claude prompt-glyph or placeholder drift**
   - **Plan claim / section:** `## Design` → `### 4. Tolerate display drift in an established idle session` (restricting `hookIdle` relaxation to `antigravity-no-prompt`/`claude-no-prompt` only when the last `COMPOSER_LINE` row is a bare marker `❯`/`›`/`>` with nothing after it, and leaving Codex unchanged).
   - **Rule that must hold:** Acceptance Criterion 3 requires that established, hook-idle sessions (`Stop` + `ready` + `pending === 0`, healthy foreground process, no unsafe negative chrome / unsent draft) are not deadlocked indefinitely by scrolled-off splash text or minor footer-copy drift across vendor CLIs.
   - **Concrete failure:**
     - In `src/tmux.ts:166-186`, `codexTail` fails closed with `codex-composer-not-ready` whenever Codex changes its footer wording (not matching `CODEX_FOOTER`), even when the closed rule box is completely empty and hooks report idle. Leaving Codex unchanged deadlocks Codex on minor footer-copy drift.
     - Requiring an exact bare `❯`/`>` marker with nothing after it deadlocks an established hook-idle Claude or Antigravity session if a CLI update changes the prompt glyph or renders dimmed placeholder text on the prompt row.
   - **Smallest correction:** For established hook-idle Codex sessions with a closed matching rule pair (`top` and matching `edge` bottom rule) and 1–2 non-dialog footer lines, tolerate footer-copy drift while still enforcing `codexComposerEmpty(composer)` to protect drafts; for Claude/Antigravity under `hookIdle`, rely on the full negative safety guards (including `paneHasPermissionPrompt`) rather than requiring a bare unstyled marker when no unsafe chrome or draft is present.

7. **`pendingPromptInComposer` for Antigravity submit-only recovery allows owner drafts quoting the action ID (or stale digests) to be submitted**
   - **Plan claim / section:** `## Design` → `### 2. Protect an unsent draft` and `## Reuse and Scope` (reusing `pendingPromptInComposer` alongside `antigravity-composer-not-ready` to submit a waiting prompt with Enter alone).
   - **Rule that must hold:** When a vendor enforces composer draft protection, submit-only recovery must match the complete current action prompt (including digest when supplied) inside the parsed composer rows, not merely an `actionId` substring anywhere in the pane tail.
   - **Concrete failure:** In `src/tmux.ts:334-340`, `pendingPromptInComposer` for `antigravity` joins everything from the last `>` line to the bottom of the pane (including footers) and checks `.includes(actionId)`. An owner draft inside the box such as `> check <actionId> later`, or a previous digest's prompt after a reissue, passes `promptPending(text)`, bypasses `antigravity-composer-not-ready`, and causes `nudge` to press Enter and submit the draft or stale prompt.
   - **Smallest correction:** Compare the parsed `antigravityComposer` editable text against the complete current normal or resend `renderNudgeText` (matching `musePromptPending` / `grokComposerHolds` semantics) when `antigravity-composer-not-ready` is enabled.

8. **`hookIdleSince(entry)` omits session-identity and cursor-action validation**
   - **Plan claim / section:** `## Design` → `### 3. Record that a turn ended` and `### 4. Tolerate display drift in an established idle session` (`hookIdleSince(entry)` returning non-null whenever `ready` and `turnEndedAt` both exist, `health === "healthy"`, and `toolActivity.pending === 0`).
   - **Rule that must hold:** Established hook-idle fallback must require an active, non-retired `entry.sessionId`, a `ready.actionId` matching `cursor.lastAcceptedActionId` or `cursor.actionId`, no newer tool activity or failure than `turnEndedAt`, and must never activate for watchdog `resend` or `isGrokSeat`.
   - **Concrete failure:** If a `Stop` hook arrives without a `session_id` (leaving `entry.sessionId === null`), or if `entry.ready` belongs to an unrelated action ID, `hookIdleSince(entry)` still returns a non-null timestamp and activates `hookIdle` without verified session/action binding.
   - **Smallest correction:** Pass the agent cursor to `hookIdleSince(entry, cursor)`, require `entry.sessionId !== null && !entry.retiredSessionIds.includes(entry.sessionId)` and `entry.ready.actionId` matching `cursor.lastAcceptedActionId` or `cursor.actionId`, and guard `reason !== "resend" && !isGrokSeat(agent)` in `deliver`.

9. **`antigravityTurnChrome` does not exclude fenced markdown code blocks**
   - **Plan claim / section:** `## Design` → `### 1. Recognize the Antigravity prompt box` (`antigravityTurnChrome` matching any of the last 16 non-blank rows above the box starting with a non-blank braille spinner glyph + space).
   - **Rule that must hold:** Quoted or fenced agent prose discussing spinner chrome must not be misclassified as a live in-flight turn (the rule already enforced by `paneHasBusyIndicator` at `src/tmux.ts:346-349`).
   - **Concrete failure:** When an agent working on TUI/readiness issues prints a fenced code block containing a quoted spinner example (e.g., ```` ```\n⣷ Reading file...\n``` ````) within the last 16 non-blank lines above its idle `>` box, `antigravityTurnChrome` returns `true` and blocks delivery with `antigravity-turn-chrome`—which even `hookIdle` cannot override.
   - **Smallest correction:** Reuse the fenced-block filter from `paneHasBusyIndicator` (tracking ` ``` ` / `~~~` fences) before testing the live rows above the box for a leading braille spinner glyph.

10. **Contradiction diagnostic ignores `start.agentVersions`, excludes `foreground-mismatch` / `coord status`, and repeats on restart**
    - **Plan claim / section:** `## Design` → `### 5. Report the contradiction (src/runLoop.ts)` (reading only `containment.probe.vendorVersion`, skipping pane-gate refusals, delaying the first warning by 1 minute, tracking repeat intervals in an in-memory map, and not updating `src/issueReport.ts`).
    - **Rule that must hold:** Acceptance Criterion 4 requires surfacing a clear diagnostic naming the scrape deferral code and observed vendor version whenever a healthy, hook-idle agent is deferred by a scrape check, without duplicating warnings unnecessarily across restarts or hiding the deferral in `coord status`.
    - **Concrete failure:** (a) When a CLI restarts after `R1.join` (clearing `entry.containment`) or lacks a probe version, reading only `containment.probe.vendorVersion` prints `version not reported` despite `start.agentVersions?.[agent]` already storing the observed version; (b) if a CLI version bump changes its foreground process name (`foreground-mismatch`), a healthy hook-idle agent gets no contradiction warning because pane-gate refusals are skipped; (c) `coord status` (`renderIssueReport`) shows only `task file published; not yet sent; ready for its next action; activity reports healthy` with no mention of the blocking scrape code or version.
    - **Smallest correction:** Resolve version from same-session `containment.probe.vendorVersion` (when not `"unknown"`) → `start.agentVersions?.[agent]` → `"unknown"`, surface active hook-idle scrape deferrals in `renderIssueReport` (`src/issueReport.ts`), and persist warning deduplication alongside existing `actionSafety.deferrals` (or include gate `foreground-mismatch` in the contradiction check).

### Scope, Reuse, New Files, and Tests Evaluation

- **Codex plan (`e4dc566b`):**
  - *Scope & architecture:* Mostly within issue #294 and preserves existing concurrency/polling/hold/watchdog mechanisms, except adding unmeasured `claude-composer-not-ready` (Finding 1) overreaches into an unmeasured vendor layout and introduces deadlock risk. Editing `docs/coord-driver.md` is slightly outside the immediate issue but accurately fixes stale prose contradicting `docs/readiness-policy.md`.
  - *Reuse & new files:* Creates zero new files and reuses existing helpers (`paneLines`, `inFlightStatusLine`, `codexTail`, `safetyFixture`, `nextAction`).
  - *Tests:* Uses cheap fake tmux runners and temporary runtimes (no real Git repos/tmux servers) and extends existing test suites cleanly.
- **Claude plan (`7f411538`):**
  - *Scope & architecture:* Tightly scoped to issue #294, grounded in empirical replay of 1,604 real `agy 1.6.4` terminal frames (a major strength that uncovered the live-box-during-turn braille-spinner issue, the quota-menu-below-box hazard, and the pre-222 `stoppedAt` legacy key collision), and preserves all existing run-loop/hold/watchdog mechanisms.
  - *Reuse & new files:* Creates zero new files and reuses existing helpers and fixtures (`paneLines`, `COMPOSER_LINE`, `safetyFixture`, `nextAction`, `entry()`).
  - *Tests:* Uses cheap in-memory Vitest fixtures, clearly separates failing-today cases from regression guards, and keeps tests focused in existing files (adding `test/issueReport.test.ts` if `coord status` is updated).

## Conclusion

Both peer plans identify the root cause of `issue-290` (`antigravity`'s splash-string requirement and `status-line` overwriting `lastEvent`), create zero new files, and propose focused in-memory tests, but each has concrete defects that should be addressed before implementation:

- **Codex's plan (`e4dc566b`)** needs four corrections before approval: drop unmeasured `claude-composer-not-ready` rejection (Finding 1), add Antigravity braille-spinner turn-chrome detection (Finding 2), fix the `recordAgentReady` null-`sessionId` binding race (Finding 3), and fall back to `start.agentVersions` for the diagnostic version (Finding 4).
- **Claude's plan (`7f411538`)** brings critical empirical findings from real `agy 1.6.4` captures (especially braille-spinner detection during turns and avoiding the legacy `stoppedAt` field name), but needs corrections for: validating/guarding lines below Antigravity's closing rule against non-`>` menus (Finding 5), covering Codex boxed-footer drift and non-bare prompt drift under AC #3 (Finding 6), matching the full current prompt on Antigravity submit-only recovery (Finding 7), validating session/cursor binding in `hookIdleSince` (Finding 8), excluding fenced code blocks from `antigravityTurnChrome` (Finding 9), and falling back to `start.agentVersions` plus surfacing contradictions in `coord status` (Finding 10).

Combining Claude's empirical Antigravity spinner/box measurements with Codex's/our session-safe lifecycle + Codex boxed-footer-drift handling and `start.agentVersions` + `coord status` diagnostics will produce a safe, complete solution with zero regressions.
