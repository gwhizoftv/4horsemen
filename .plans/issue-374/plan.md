# Issue 374 Implementation Plan

Issue #374 addresses three related owner-interaction and prompt-readiness gaps:

1. **Pre-run owner interaction (`--pause`)**: Allow the owner to launch agent terminals and type to any agent (e.g., to approve hook trust prompts, adjust agent settings, or handle changed startup prompts) before `coord` prepares or starts sending issue actions.
2. **Forced owner `/steer` and `n` delivery**: Allow the owner to force `/steer` and `n` reminders directly to agent terminals whenever the owner chooses—bypassing automatic prompt/composer/foreground/Grok vetoes and without requiring an outstanding action—accepting that the owner judges when typing is safe.
3. **Antigravity startup prompt-suggestion `<space>` probe**: When Antigravity's ruled composer shows unexpected text (such as a newly styled startup prompt suggestion) instead of being recognized as empty, probe once by typing `<space>` to see whether the prompt field clears before refusing with `antigravity-composer-not-ready`.

## Exact File List to be changed or deleted

- `src/tmux.ts` — Add the bounded Antigravity `<space>` composer-suggestion probe in `TmuxController.nudge(...)` (guarded against repeated probes of the same real draft and against dialogs/turn chrome/mid-send), and remove the automatic `deliverGrok(...)` refusal gate from `TmuxController.remind(...)` so explicit owner reminders/steering deliver directly to Grok just like all other agents.
- `src/terminal.ts` — Update the `TerminalAdapter.remind` contract comment to reflect that explicit owner reminders/steering bypass automatic foreground, prompt, and composer vetoes for all agents including Grok.
- `src/runLoop.ts` — Allow `CoordinatorRunLoop.sendOwnerReminder(...)` to force-send `renderNudgeText(runtime.action)` directly via `this.terminal.remind(...)` even when no action is currently outstanding (while preserving final-review session-isolation checks when a final review is actively reserved), and add `CoordinatorRunLoop.steer(text, agent?)` + `sendOwnerSteer(...)` drained in `runTick(...)` alongside `ownerReminders` (before the `cursors.paused` early return) so `/steer` delivers immediately to live terminals without spending automatic nudge budget or requiring an outstanding action.
- `src/interactive.ts` — Allow `commands.steer(text)` to return a confirmation string (`string | void`), and update the interactive help strings for `n` and `/steer` to document forced terminal delivery (including `/steer @<agent> <text>` and `n` without an outstanding action).
- `src/cli.ts` — Add `--pause` boolean flag support to `coord <issue>`, `coord start <issue>`, and `remote-host`; pass `{ paused: true }` into `startIssue(...)` to pause via `setOwnerPause(paths, true)` after initializing operational state and skip the initial `runTick()` so agent terminals open before any action is prepared or nudged; pause existing non-completed, non-abandoned issues when `coord <issue> --pause` rejoins; add optional `steer?(text: string, agent?: string): string` to `CliRunLoop`; wire interactive `/steer` in `runForeground(...)` to support both broadcast (`/steer <text>`, queuing `ownerGuidance` and immediately force-delivering to active agents) and per-agent direct steering (`/steer @<agent> <text>` when `<agent>` matches a configured agent); and update CLI help text.
- `src/remote.ts` — Accept optional `--pause` in `coord remote <ssh-host> <issue> <repository-on-host> [--pause]` (rejecting `--pause` with `manual`), include `pause: true` in the base64url request payload only when set so wire compatibility with older payloads is preserved, and return `pause: true` from `remoteRequest(...)` when present.
- `test/tmux.test.ts` — Add tests for the Antigravity `<space>` prompt-suggestion probe (clearing at `"prompt"`, `"antigravity-recapture"`, and `firstReview`, probing a real draft at most once per unchanged draft with `charges: 0`, and never probing dialogs, turn chrome, or empty-first-line multi-line drafts); update single-line Antigravity draft expectations and the `firstReview` `if-shell` mock to account for the one-shot `Space` probe; update Grok `remind` tests to verify direct forced delivery while keeping automatic `nudge` gates unchanged.
- `test/runLoop.runner.test.ts` — Update the three existing `n` no-outstanding-action tests to verify forced delivery without mutating `actionSafety`, `cursors.agents`, lifecycle `action`, or pending `complete` files; add tests for `loop.steer(text)` and `loop.steer(text, agent)` delivering immediately (including during manual pause, holds, and before any action is prepared) without spending automatic credit.
- `test/interactive.test.ts` — Update the `/steer` help text assertion and verify that `commands.steer`'s returned confirmation message is printed.
- `test/cli.test.ts` — Add tests for `coord start <issue> --pause`, `coord <issue> --pause` (fresh start and rejoin), and foreground interactive `/steer <text>`, `/steer @<agent> <text>`, and `/steer @types/node ...` (verifying non-agent `@` tokens are not misparsed as agent targets).
- `test/remoteView.test.ts` — Add tests verifying `coord remote ... --pause` encodes `pause: true` in `remoteRequest`, omits `pause` when `--pause` is not passed, and rejects `--pause` with `manual`.

No files are deleted.

## Exact file list to be created

None. All changes belong in existing source modules and existing test suites.

## Reuse and Scope

### Existing functions, types, helpers, tests, and fixtures reused

- **Pre-run pause (`--pause`)**: Reuses the existing `manualPaused` / `paused` state machine in `src/state.ts`, `setOwnerPause(paths, true)` in `src/ownerControls.ts` (which atomically sets `manualPaused: true, paused: true` and writes the analytics-compatible `paused` journal event), `CoordinatorRunLoop.run()`'s existing paused startup loop (`restoreTerminals()` -> `reportStartup()` -> `runTick({ observeOnly: true })` without preparing actions, auto-nudging, or polling Codex quota), `issueCommand("resume", ...)` in `src/issueReport.ts`, and `startInteractiveSession`'s existing `p`/`Space` toggle. No changes to `src/state.ts` or `src/ownerControls.ts` are needed.
- **Forced `n` and `/steer` delivery**: Reuses `TmuxController.remind(...)`, `TmuxController.typeAndSubmit(...)`, `resolveNudgeKeys(...)`, `codexVimNormal(...)`, `grokAwaitsFocus(...)`, and `renderNudgeText(actionPath)` (which already supports the no-`actionId` form `Read and execute your current coordinator action at <actionPath>`) in `src/tmux.ts`; reuses `ownerReminders`, `ownerAttemptsThisTick`, `sendOwnerReminder(...)`, `appendJournal(...)`, and `agentRuntimePaths(...)` in `src/runLoop.ts`; reuses `queueOwnerGuidance(...)` in `src/ownerControls.ts` for durable next-cohort guidance on broadcast `/steer`.
- **Antigravity `<space>` prompt-suggestion probe**: Reuses `ruledComposer(text, ">")`, `composerLineEmpty(raw, "antigravity")`, `dialogBelow(...)`, `paneHasBusyIndicator(...)`, `injectionGate(...)`, `identifyPane(...)`, `sendKey(...)`, `capturePane(...)`, `NUDGE_AFTER_TEXT_MS`, and `proofRefusal(...)` inside `TmuxController.nudge(...)` in `src/tmux.ts`.
- **Tests and fixtures**: Reuses the existing `TmuxController` mock harnesses (`agyPane`, `grokPane`, `deliver`, `nudge`) in `test/tmux.test.ts`, `safetyFixture` and `fixture` in `test/runLoop.runner.test.ts`, `fixture` in `test/interactive.test.ts`, the CLI test harness in `test/cli.test.ts`, and `fixture` / `remoteRequest` in `test/remoteView.test.ts`.

### Mechanically complete behavioral details

1. **Antigravity `<space>` probe (`src/tmux.ts`)**:
   - Add `private readonly antigravityProbedDrafts = new Map<string, string>()` on `TmuxController`.
   - Inside `TmuxController.nudge(...)`, add `probeAntigravityComposer(text: string, stage: "prompt" | "antigravity-recapture", refused: NudgeOutcome | null)`:
     - Returns immediately without sending anything unless `agent.id === "antigravity"`, `refused?.reason === "antigravity-composer-not-ready"`, `!promptPending(text)`, `const box = ruledComposer(text, ">")` is non-null, `!dialogBelow(box.below)`, `!paneHasBusyIndicator(text, "antigravity")`, and `!composerLineEmpty(box.rows[0]!.raw, "antigravity")`.
     - Computes `draftKey = box.rows.map((row) => row.plain).join("\n").trimEnd()`. If `this.antigravityProbedDrafts.get(target) === draftKey`, skips probing so subsequent poll ticks do not repeatedly type spaces into the same owner draft.
     - Re-checks `injectionGate(target, agent, assertAuthority)` (returning that gate outcome if not `"ok"`), and when `options.review` is set, re-checks `identifyPane(target)` (matching `token`, `windowId`, `paneId`, `!dead`) and `vendorForeground(gate)` before sending.
     - Sends `["send-keys", "-t", target, "Space"]` via `this.sendKey(target, ..., options.review)` **without** calling `reserveSend()`. If `sendKey` fails or throws for a changed review pane, returns the refusal cleanly without charging send credit.
     - Sleeps `NUDGE_AFTER_TEXT_MS`, calls `assertAuthority()`, recaptures `paneText = await this.capturePane(target)`, calls `assertAuthority()`, and re-evaluates `nextRefused = proofRefusal(paneText, stage)`.
     - If `nextRefused === null` (prompt cleared to whitespace-only, which `composerLineEmpty` already treats as empty and `wholePromptPending` / `extractPromptActionIdentity` tolerate as a leading space), deletes `target` from `antigravityProbedDrafts` and proceeds with delivery.
     - Otherwise stores `this.antigravityProbedDrafts.set(target, draftKey)` and returns `{ paneText, refused: nextRefused }`.
   - Invoke `probeAntigravityComposer` at both `"prompt"` and `"antigravity-recapture"` stages; also delete `target` from `antigravityProbedDrafts` whenever `proofRefusal` returns `null` for Antigravity.

2. **Forced `n` and `/steer` delivery (`src/tmux.ts`, `src/terminal.ts`, `src/runLoop.ts`, `src/interactive.ts`, `src/cli.ts`)**:
   - In `TmuxController.remind(...)`: remove the `if (isGrokSeat(agent.id))` `deliverGrok(...)` branch. For every agent (including Grok), check `pane.alive`, cancel copy-mode if `pane.ownerTyping`, perform a best-effort `capturePane(target)` solely for key hints (Codex Vim Normal prelude, Claude Vim mode, and for Grok sending `Space` + `NUDGE_AFTER_TEXT_MS` only when `grokAwaitsFocus(paneText)` matches Grok's unfocused prompt), and deliver via `typeAndSubmit(...)` without any foreground, turn-chrome, prompt-layout, or composer-empty vetoes.
   - In `CoordinatorRunLoop.sendOwnerReminder(...)`: when `ownerReminderMessage(cursors, agent)` returns `null`:
     - If `cursors.finalReview?.assignment?.agent === agent` (a reserved final review waiting for its verified restarted session), retain the existing final-review isolation checks (`reviewTerminalProblem` / `reviewSendProblem`) so an unproven session cannot receive a premature review prompt.
     - Otherwise force-deliver `renderNudgeText(agentRuntimePaths(this.paths, agent).action)` via `this.terminal.remind(...)` (checking `issueSessionId`, matching `config`, and `!completed && !abandoned` in `assertOwnerAuthority`), without calling `markActionInjected`, without mutating `actionSafety`, `cursors.agents`, or any pending `complete` file, journaling `messageKind: "forced-nudge"` and logging terminal delivery or failure.
   - In `CoordinatorRunLoop`: add `ownerSteers: { text: string; agent?: string; requestId: string }[]`, public `steer(text: string, agent?: string): string`, and private `sendOwnerSteer(...)`. In `runTick(...)`, drain `this.ownerSteers.splice(0)` right after `this.ownerReminders.splice(0)` and before `if (cursors.paused)`. For each target (`request.agent` if specified, else `cursors.activeRoster`), add the agent to `this.ownerAttemptsThisTick`, deliver `request.text` directly via `this.terminal.remind(...)` without requiring an outstanding action or spending `actionSafety.sends`, journal with `owner: true, messageKind: "steer"`, and log the delivery result.
   - In `src/cli.ts` (`runForeground`): in `commands.steer(text)`, check whether `text.trim()` matches `/^@([a-z0-9-]+)\s+(.+)$/i` where the captured token (case-insensitively) matches a configured agent ID in `readStartState(paths).agents`. If so, call `loop.steer(body, agent)` for targeted forced delivery (falling back to `queueOwnerGuidance` only when a test stub omits `loop.steer`). Otherwise call `queueOwnerGuidance(paths, text)` and `loop.steer?.(text)` so broadcast `/steer <text>` both persists guidance for the next workflow boundary and immediately force-delivers `<text>` to all active agent terminals.

3. **Start paused before running (`src/cli.ts`, `src/remote.ts`)**:
   - Accept `--pause` as a boolean flag on `coord <issue>`, `coord start <issue>`, and `coord remote <ssh-host> <issue> <repository-on-host> [--pause]` (rejected for `coord remote ... manual`).
   - In `startIssue(...)`, when `{ paused: true }`: call `setOwnerPause(paths, true)` after `initializeOperationalState(...)` (before `startEffects(...)`), launch agents and open owner views as usual, run `initialLoop.reportStartup?.()`, skip `initialLoop.runTick()` so no actions are prepared or auto-nudged, and log that the issue started paused with `p`/`Space` and `coord resume` instructions.
   - On `coord <issue> --pause` for an existing non-completed, non-abandoned issue, call `setOwnerPause(existing, true)` before `runIssue(...)`.
   - In `src/remote.ts`, encode `pause: true` only when `--pause` is passed (omitting the property otherwise for backwards compatibility), and in `src/cli.ts` `remote-host`, forward `--pause` to `runCli`.

## Tests

Every new or updated test uses in-memory `TmuxController` mock runners, PassThrough TTY streams, or existing lightweight test fixtures (no new real Git repos or live tmux servers needed):

- `test/tmux.test.ts`:
  - Antigravity prompt suggestion at `"prompt"` stage (unrecognized ANSI/plain styling) clears after one `Space` probe and then types and submits the action (`charges: 1`).
  - Antigravity prompt suggestion appearing on `"antigravity-recapture"` clears after one `Space` probe and delivers (`charges: 1`).
  - Antigravity `firstReview` fresh start with a prompt suggestion sends `Space` through guarded `if-shell` (`sendKey`), clears, and delivers (`charges: 1`); with a persistent real draft, sends `Space` once, refuses with `antigravity-composer-not-ready`, and keeps `charges: 0`.
  - Real Antigravity draft probes `Space` once on the first `nudge` call (`charges: 0`, refusing with `antigravity-composer-not-ready`) and sends `[]` (no repeated `Space`) on a second `nudge` call while the same draft remains, then probes again once the composer clears and a new suggestion appears.
  - Antigravity trust dialog, verify overlay, turn chrome, dialog below the box, and empty-first-line multi-line drafts (`>\ndo not send`) still send `[]` (zero `Space` probes).
  - Grok `remind(...)` force-delivers across drafts, unrecognized prompts, turn chrome, and non-matching foregrounds (and sends `Space` before text only when `grokAwaitsFocus` matches), while automatic `nudge(...)` continues refusing all of those cases.
- `test/runLoop.runner.test.ts`:
  - Forced `n` before the first assignment, on dropped/waiting-peer agents, and on `missing-action` / `accepted` / `pending-completion` sends `renderNudgeText(runtime.action)` directly via `terminal.remind` without spending `actionSafety.sends`, mutating `cursors.agents` or lifecycle `action`, or modifying `complete` files (and reports `[WARN]` for dead panes).
  - `loop.steer("text")` delivers immediately to all active agents (including during `manualPaused`, holds, and before any action is prepared) without spending `actionSafety.sends` or mutating `action.delivery`, and journals `messageKind: "steer"`.
  - `loop.steer("text", "codex")` delivers only to `codex`.
- `test/interactive.test.ts`:
  - Updated help text check for forced `n` and `/steer`, plus verifying `commands.steer` return strings are printed to the owner terminal.
- `test/cli.test.ts`:
  - `coord start 1 --pause` and `coord 1 --pause` create `cursors.json` with `manualPaused: true, paused: true`, record a `paused` journal event, run `startEffects`, skip initial `runTick()` (no actions prepared), and print the paused startup notice.
  - `coord 1 --pause` on an existing non-completed issue sets `manualPaused: true` before running.
  - Foreground interactive `/steer keep existing helpers` queues `ownerGuidance` AND calls `loop.steer("keep existing helpers")`; `/steer @codex check hooks` calls `loop.steer("check hooks", "codex")` without queuing broadcast `ownerGuidance`; `/steer @types/node do not add` treats `@types/node` as broadcast text.
- `test/remoteView.test.ts`:
  - `coord remote coord-aws 42 <repo> --pause` passes `pause: true` through `remoteRequest(...)`; omitting `--pause` keeps `{ key: "42", product }` unchanged; `coord remote coord-aws manual <repo> --pause` fails with a clear usage error.

## Alternatives Rejected

- **Adding another hardcoded ANSI SGR color code for Antigravity in `composerLineEmpty`**: Rejected because Antigravity already changed its prompt-suggestion styling once and may change it again; the `<space>` probe detects any suggestion style functionally regardless of ANSI attributes while keeping `5;103` fast-path recognition intact.
- **Always pausing every `coord <issue>` / `coord start <issue>` run by default**: Rejected because unattended/smooth starts and existing CLI workflows expect `coord <issue>` to begin running automatically when no manual intervention is requested; `--pause` lets the owner hold startup before any actions are prepared whenever they want to interact with agents first, while existing `trust-dialog` / `*-no-prompt` deferrals plus forced `n`/`/steer` handle unexpected startup prompts even without `--pause`.
- **Adding a new `startPaused` state field or separate pre-run workflow phase in `src/state.ts`**: Rejected because `manualPaused` / `paused` already prevents action preparation, automatic nudging, and quota polling while keeping agent terminals and interactive controls (`p`/`Space`, `n`, `/steer`, `s`) live.
- **Sending `BSpace` after `Space` clears an Antigravity prompt suggestion**: Rejected because backspacing an empty composer can re-display a TUI's ghost prompt suggestion, whereas leaving the single space is already harmless (`composerLineEmpty` trims whitespace, `wholePromptPending` ignores whitespace, and `extractPromptActionIdentity` matches anywhere in the prompt).
- **Making `/steer` replace `ownerGuidance` instead of also queuing it**: Rejected because persisting broadcast `/steer` in `ownerGuidance` preserves durable guidance across the next workflow boundary while immediate terminal delivery satisfies forcing `/steer` to running/paused agents right now.

## Risks and Mitigations

- **Repeated `<space>` probes corrupting an owner's active Antigravity draft on every poll tick**: Mitigated by caching the trimmed composer text in `antigravityProbedDrafts` per target after an unsuccessful probe so coord injects at most one space per unchanged draft, never spends `actionSafety` budget, and clears the cache once the composer becomes empty.
- **Probing `<space>` into an Antigravity dialog, trust screen, or running turn**: Mitigated by gating the probe on `strictRefusal === "antigravity-composer-not-ready"` with a non-null `ruledComposer(text, ">")`, `!dialogBelow(box.below)`, `!paneHasBusyIndicator(text, "antigravity")`, `!promptPending(text)`, `injectionGate === "ok"`, and (for `firstReview`) `identifyPane` + `sendKey`.
- **Forcing `n` without an outstanding action accidentally leaking a reserved `R6.final-review` assignment to an unverified session**: Mitigated by checking `cursors.finalReview?.assignment?.agent === agent` before taking the no-outstanding-action fallback path in `sendOwnerReminder(...)`.
- **`/steer @<agent>` misparsing ordinary text starting with `@` (e.g., `@types/node` or `@scope/pkg`)**: Mitigated by matching `/^@([a-z0-9-]+)\s+(.+)$/i` only when the captured token matches a configured agent ID in `start.agents`.
- **Wire incompatibility between updated `coord remote` and older `remote-host`**: Mitigated by omitting `pause` from the base64url JSON payload unless `--pause` is explicitly passed.

## Conclusion

This plan solves all three parts of issue #374 with minimal, surgical changes across six existing source files and five existing test suites: `--pause` lets the owner start issues paused and type to agents before the run begins (locally and over `coord remote`); `n` and `/steer` both support direct forced delivery to live terminals without automatic readiness/Grok vetoes or requiring an outstanding action; and Antigravity's ruled composer uses a bounded one-shot `<space>` probe to distinguish startup prompt suggestions from real drafts.
