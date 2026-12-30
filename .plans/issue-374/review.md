# Plan Review — Issue 374

Reviewed bound peer plans against issue #374, baseline `551f7dc8a97ac791eb0537639a296a7009bcbf20`, and owner guidance (`No we shouldn't require an outstanding action on a forced nudge`):

- codex: `ab066ef03a7a56aee1600b969e09968fef2095db`
- muse: `c00c5d637dc73d00bb093ef2b52a43263f0ee007`
- claude: `6bc3aebfd21effa260364f2deb586e9c65313de7`
- grok: `4290c350a0396a8a24cddf7f8b629d02ca07333a`
- antigravity: `ecaa4b760f9edbf950e81a13236b4522d285beb1`

## Findings

### Codex (`ab066ef03a7a56aee1600b969e09968fef2095db`)

1. **Forced `n` still requires an outstanding action (`Reuse and Scope` — Owner input)**
   - **Plan claim**: "Forced n still resolves the current owed action through ownerReminderMessage and checks assignment and completion throughout. Without one, report no-owed-action and direct the owner to forced guidance."
   - **Rule**: Issue #374 and the owner guidance require that a forced `n` nudge can be sent whenever the owner chooses, without requiring an outstanding ordered action (`ownerReminderMessage !== null`).
   - **Concrete failure**: When an issue starts paused with `--start-paused` (before `R1.join` is prepared) or when an agent's cursor is `idle` or `waiting-peer`, selecting forced `n` reports `no-owed-action` and types nothing into the terminal.
   - **Smallest correction**: When `ownerReminderMessage` is `null` (and no unconfirmed final-review reservation owns that agent), fall back to force-sending `renderNudgeText(runtime.action)` directly through `remind` without calling `markActionInjected` or mutating `actionSafety`.

2. **Antigravity Space probe charges a reservation and triggers a whole-issue `delivery-uncertain` hold on a real draft (`Reuse and Scope` — Antigravity)**
   - **Plan claim**: "reserve once immediately before sending one literal space without Enter. ... If text remains, capture fails, or a gate changes, stop before paste or Enter, report the possible extra space and retain the existing mid-send uncertainty hold."
   - **Rule**: Probing whether Antigravity's composer holds a prompt suggestion versus a real owner draft must not freeze the entire issue with a `delivery-uncertain` hold (`cursors.paused = true` in `src/state.ts:1804`) when the owner is typing a draft; issue #374 explicitly treats an accidental space during owner typing as benign ("the owner can fix it").
   - **Concrete failure**: If the owner is typing in Antigravity during the first poll of `R1.join`, the probe sends a space, sees remaining draft text, retains `reserved: true`, and raises a `delivery-uncertain` hold that pauses the entire workflow for every other active agent until the owner manually releases the hold.
   - **Smallest correction**: Send the Space probe before calling `reserveSend()` (matching `deliverGrok`'s focus `Space`), and cache the probed trimmed draft text per target on `TmuxController` so subsequent polls do not repeat the probe without holding the issue.

3. **Antigravity Space probe is restricted only to the first `R1.join` send with zero sends (`Reuse and Scope` — Antigravity)**
   - **Plan claim**: "Pass an optional startup probe flag through nudge only for the first automatic participation-ready delivery with zero sends, outside review and resend."
   - **Rule**: Antigravity can display its startup prompt suggestion whenever a fresh `agy` process starts—including on a restarted `R6.final-review` session (`restartPane`) or after an exit/relaunch via `ensureSession`.
   - **Concrete failure**: When Antigravity restarts for `R6.final-review` (or relaunches on a later step) and shows a restyled startup suggestion, the startup probe flag is false and automatic delivery stays blocked on `antigravity-composer-not-ready`.
   - **Smallest correction**: Allow the bounded Space probe in `TmuxController.nudge` whenever `strictRefusal` returns `antigravity-composer-not-ready` on a recognized idle ruled box (deduplicated per target+draft), using `sendKey(..., options.review)` on `firstReview`, and also recognize the measured `SGR 90` placeholder colour in `composerLineEmpty`.

4. **`--start-paused` is omitted from `coord remote` (`Exact File List` and `Reuse and Scope`)**
   - **Plan claim**: Lists only `src/cli.ts` for `--start-paused` and omits `src/remote.ts`.
   - **Rule**: `src/remote.ts` requires exact 3-argument invocation and forwards `{ key, product }` to `remote-host`; remote browser owners also need the startup pause before `startIssue` runs its initial tick and before the browser link opens.
   - **Concrete failure**: Running `coord remote <host> <issue> <repo> --start-paused` fails immediately with `Usage: coord remote <ssh-host> <issue|manual> <repository>`, leaving remote owners unable to pause before the run starts.
   - **Smallest correction**: Add `src/remote.ts` and `test/remoteView.test.ts` to parse and forward the pause flag to `remote-host`.

*Scope & reuse check*: Stays within issue #374, creates no new files, reuses `setOwnerPause`, `ownerReminders`, `remind`, and existing test fixtures well, and proposes focused tests.

---

### Muse (`c00c5d637dc73d00bb093ef2b52a43263f0ee007`)

1. **Changing `initialCursors` to default to `manualPaused: true, paused: true` breaks existing test suites outside the approved file list (`Exact File List` and `Reuse and Scope`)**
   - **Plan claim**: "`initialCursors` (`src/state.ts:1358`) ... will return `manualPaused: true, paused: true` for a freshly created issue only" while listing only `test/tmux.test.ts`, `test/state.test.ts`, `test/interactive.test.ts`, `test/runLoop.delivery.test.ts`, and help-string-only updates in `test/cli.test.ts`.
   - **Rule**: Every existing test file that breaks under a default behavior change must either remain passing (by making startup pause opt-in) or be included in the approved file map.
   - **Concrete failure**: `initialCursors` / `initializeOperationalState` is called by `test/support/runLoopFixture.ts` and by `test/runLoop.workflow.test.ts`, `test/runLoop.decisions.test.ts`, `test/runLoop.recovery.test.ts`, `test/runLoop.runner.test.ts`, `test/runLoop.verification.test.ts`, `test/runLoop.inputs.test.ts`, `test/runLoop.publication.test.ts`, `test/issueReport.test.ts`, `test/workflows.test.ts`, and 40+ `coord start` / `coord 1` tests in `test/cli.test.ts`. Defaulting `initialCursors` to `paused: true` makes `runTick()` return early without preparing `R1.join`, breaking those suites outside the plan's file list (and breaking unattended `coord start` runs).
   - **Smallest correction**: Keep `initialCursors` unpaused and gate pre-run pause behind a CLI flag (`--pause`) on `coord <issue>`, `coord start <issue>`, and `coord remote` that calls `setOwnerPause(paths, true)` in `startIssue`.

2. **Grok retains all automatic gates in `remind`, and `n` still requires an outstanding action (`Reuse and Scope`)**
   - **Plan claim**: "Existing exceptions stay: Grok keeps every automatic gate inside `remind`" and `sendOwnerReminder` keeps requiring an owed action.
   - **Rule**: Issue #374 requires that the owner can force `/steer` or `n` to any agent whenever the owner judges it safe, and owner guidance explicitly states forced `n` must not require an outstanding action.
   - **Concrete failure**: (a) Both `n` and `/steer!` targeting Grok still fail closed in `deliverGrok` whenever Grok's prompt layout changed (`grok-no-prompt`), holds a draft (`grok-composer-not-ready`), or is busy (`grok-turn-chrome`). (b) Because Muse also pauses every fresh issue before `R1.join` is prepared, pressing `n` before unpausing hits `message === null` and sends nothing (`no-owed-action`).
   - **Smallest correction**: Remove `deliverGrok` gating from `TmuxController.remind` for explicit owner sends and allow `sendOwnerReminder` to force-send `renderNudgeText(runtime.action)` when no action is owed (outside an unconfirmed final-review reservation).

3. **Antigravity Space probe has no cross-poll deduplication and excludes `options.review` (`Reuse and Scope`)**
   - **Plan claim**: "At most one probe per `nudge` call ... it is not a first final-review send (`options.review` unset)".
   - **Rule**: `CoordinatorRunLoop.run()` calls `nudge` on every poll interval (`pollIntervalMs`) while an action remains unsent, so per-call bounding does not bound probes across ticks; and a restarted Antigravity final-review process can display the same startup prompt suggestion.
   - **Concrete failure**: (a) While an owner types a draft in Antigravity over 10–20 seconds, `nudge` injects another `Space` on every poll tick rather than "at most one appended space". (b) On a restarted Antigravity `R6.final-review` showing the new startup suggestion, `options.review` skips the probe and `sendOwnerReminder` still routes `launch && !launch.firstSend` through `nudge`, so neither automatic delivery nor owner `n` can deliver the final review.
   - **Smallest correction**: Cache the last probed `.trimEnd()` composer text per target on `TmuxController`, allow the guarded Space probe on `firstReview` via `sendKey(..., options.review)`, and recognize the new placeholder style in `composerLineEmpty`.

4. **Existing Antigravity draft tests in `test/tmux.test.ts` are not accounted for (`Tests`)**
   - **Plan claim**: Adds new probe tests to `test/tmux.test.ts` without noting changes to existing draft tests.
   - **Rule**: Existing assertions in `test/tmux.test.ts:1916-1953` assert `keys: []` (`refused`) on single-line and multi-line Antigravity drafts.
   - **Concrete failure**: Sending `Space` on any `antigravity-composer-not-ready` ruled box causes those existing assertions to receive `keys: ["Space"]` and fail.
   - **Smallest correction**: Skip probing when `rows[0]` is already empty (`composerLineEmpty(rows[0].raw, "antigravity")`) and update the existing single-line draft expectations in `test/tmux.test.ts` to expect the one-shot `Space` probe with `charges: 0`.

*Scope & reuse check*: Stays within issue #374 and creates no new files, reusing `remind` and `ownerReminders`; however, changing `initialCursors` globally exceeds the stated test file scope.

---

### Claude (`6bc3aebfd21effa260364f2deb586e9c65313de7`)

1. **Omits any mechanism to let the owner type to agents before coord starts the run (`Evidence and Diagnosis`, `Alternatives Rejected`)**
   - **Plan claim**: "Typing directly into an agent's window before its first action already works. Coord refuses trust dialogs and drafts without charge and retries on later polls. So no start barrier is needed."
   - **Rule**: Issue #374 explicitly asks that "Coord should allow the owner to type to the agent before it starts the run" when an agent starts with trust prompts, settings prompts, or changed prompts/status areas.
   - **Concrete failure**: In `coord remote`, `startIssue` runs `confirmLaunch` and `initialLoop.runTick()`—preparing and immediately nudging `R1.join`—before `remoteLink` even opens the browser page. Locally as well, `startIssue` runs `initialLoop.runTick()` immediately after launch, so an owner who needs to configure an agent or interact with a changed startup prompt before `R1.join` begins has no way to hold startup before automatic nudges and Space probes fire.
   - **Smallest correction**: Add a `--pause` flag on `coord <issue>`, `coord start <issue>`, and `coord remote` (reusing `setOwnerPause(paths, true)` and skipping `initialLoop.runTick()` when paused) so the owner can inspect/type to agents before unpausing to start the run.

2. **Forced `n` still requires an outstanding action (`Proposed Behaviour` C & D)**
   - **Plan claim**: Keeps `n` calling `sendOwnerReminder` with no text (which still skips when `ownerReminderMessage === null`), reserving no-owed-action delivery only for `/steer! <text>`.
   - **Rule**: Owner guidance explicitly states "No we shouldn't require an outstanding action on a forced nudge."
   - **Concrete failure**: Pressing `n` when no action is currently `ordered` (e.g., before `R1.join` is prepared, while `waiting-peer`, or with a pending completion file) still logs `no-owed-action` and sends nothing to the terminal.
   - **Smallest correction**: When `ownerReminderMessage` is `null` (outside an active reserved `R6.final-review` waiting for session verification), have `sendOwnerReminder` force-send `renderNudgeText(runtime.action)` directly through `remind` without calling `markActionInjected` or spending `actionSafety.sends`.

3. **Sending `BSpace` after up to 900 ms of recapture waits can delete owner-typed characters (`Proposed Behaviour` B, steps 2 & 4)**
   - **Plan claim**: "Wait `NUDGE_AFTER_TEXT_MS` and recapture, up to three times... Otherwise the text is a real draft. Run the gate again, send `BSpace` to remove the Space, remember the box text for that target, and return the original refusal."
   - **Rule**: A non-destructive readiness probe must not delete characters the owner typed; issue #374 explicitly asks to type `<space>` and accepts leaving a space ("If the coord happens to type a space while the owner is typing, the owner can fix it"), not sending `BSpace`.
   - **Concrete failure**: While the probe waits up to `3 × 300 ms = 900 ms` across recaptures, an owner actively typing `foo` produces `draft foo`; step 4 then sends `BSpace`, silently deleting the owner's `o` (yielding `draft fo`), and because the box text changed from what was cached, the next poll can trigger another destructive `Space`+`BSpace` cycle.
   - **Smallest correction**: Omit `BSpace` after a failed Space probe and cache the `.trimEnd()` box text per target so the trailing space matches on subsequent polls and is not re-probed.

4. **Missing test update for `firstReview` `owner draft` mock and empty-first-line multi-line drafts (`Proposed Behaviour` B & `Tests`)**
   - **Plan claim**: Probes any `ruledComposer` box on `antigravity-composer-not-ready` (including with `options.review`) and updates `test/tmux.test.ts` draft expectations, without excluding empty-first-line multi-line drafts or updating the `if-shell` mock in `test/tmux.test.ts:2682`.
   - **Rule**: `test/tmux.test.ts:2695` classifies every `if-shell` command not containing `message` as `"Enter"` and asserts `keys === []` for `owner draft`; and `test/tmux.test.ts:1938-1953` tests multi-line drafts whose first row is empty (`>\ndo not send this draft`).
   - **Concrete failure**: Sending `Space` through `sendKey` on `firstReview` causes the mock at `test/tmux.test.ts:2695` to record `"Enter"` and fail the test; and probing empty-first-line multi-line drafts unnecessarily sends keys into drafts that cannot be a startup prompt suggestion.
   - **Smallest correction**: Require `!composerLineEmpty(box.rows[0]!.raw, "antigravity")` before probing and update the `if-shell` mock in `test/tmux.test.ts:2682` to distinguish `Space` from `Enter`.

*Scope & reuse check*: Excellent root-cause evidence identifying Antigravity's measured `ESC[90m` placeholder colour in `composerLineEmpty`, zero new files, strong reuse of existing helpers and test fixtures, and focused tests (including `test/runLoop.decisions.test.ts` and docs updates).

---

### Grok (`4290c350a0396a8a24cddf7f8b629d02ca07333a`)

1. **Unconditionally pausing every fresh `coord start` / `coord <issue>` breaks unattended runs and existing tests outside the file list (`Exact File List` and `Reuse and Scope`)**
   - **Plan claim**: "after a fresh issue is initialized, set the existing manual pause before the initial tick... A fresh `coord start` launches agent terminals, writes runtime state, then sets manual pause before JOIN delivery."
   - **Rule**: Existing CLI tests and normal unattended starts expect `coord start` and `coord <issue>` to run without manual intervention unless paused; any default change must preserve those flows or list and update every affected caller/test.
   - **Concrete failure**: Over 40 tests in `test/cli.test.ts` (plus unattended CLI users and `coord remote` users without a pause flag) invoke `coord start` or `coord <issue>` expecting an unpaused run; unconditionally setting `manualPaused: true` stalls every fresh start and breaks existing `test/cli.test.ts` assertions.
   - **Smallest correction**: Gate pre-run pause behind an opt-in `--pause` flag on `coord <issue>`, `coord start <issue>`, and `coord remote` (adding `src/remote.ts` and `test/remoteView.test.ts`).

2. **Publishing JOIN orders during a manual pause conflicts with `CoordinatorRunLoop`'s observation-only paused invariant and still fails forced `n` on other steps (`Reuse and Scope`)**
   - **Plan claim**: "During that initial JOIN pause only, the run loop still prepares and publishes JOIN orders so `n` and `/steer` have something to send. ... A later manual pause keeps today's observation-only behavior."
   - **Rule**: `CoordinatorRunLoop.run()` (`src/runLoop.ts:4526-4546`) passes `observeOnly: true` while `cursors.paused` is true so no workflow mutations or `action.md` publications run before `initializeEffects()` succeeds; and owner guidance requires forced `n` not to depend on an outstanding action.
   - **Concrete failure**: Either `runTick({ observeOnly: true })` blocks the special-case JOIN publication (so `action.md` is never written while paused and `n` still cannot fire), or bypassing `observeOnly` mutates workflow state before `initializeEffects()` completes. Additionally, requiring an outstanding action for `n` still rejects forced `n` on any later step when an agent is `idle` or `waiting-peer`.
   - **Smallest correction**: Keep paused ticks strictly observation-only and let forced `n` send `renderNudgeText(runtime.action)` directly via `remind` when no action is owed (outside an unconfirmed final-review reservation).

3. **Grok automatic gates remain active on forced `n` and `/steer` (`Reuse and Scope`)**
   - **Plan claim**: "Grok sign-in, trust, and permission screens still block `n`, because Enter would answer those screens. ... send owner `/steer` text through the same owner-reminder transport as `n`."
   - **Rule**: Issue #374 states the owner must be allowed to force `/steer` or `n` whenever they want, even if it disturbs a prompt; in `src/tmux.ts:2620`, `deliverGrok` refuses not only permission screens but also `grok-no-prompt`, `grok-composer-not-ready`, `grok-turn-chrome`, and `foreground-mismatch`.
   - **Concrete failure**: When Grok's prompt or status area changes or contains a draft, both `n` and `/steer` fail closed in `deliverGrok`, leaving the owner unable to force delivery to Grok.
   - **Smallest correction**: Bypass `deliverGrok` in `TmuxController.remind` for explicit owner delivery while retaining `deliverGrok` for automatic `nudge`.

4. **Unbounded Space probe across poll ticks and misplaced `/steer` dispatch in `src/ownerControls.ts` (`Exact File List` and `Reuse and Scope`)**
   - **Plan claim**: (a) "`src/ownerControls.ts` — add the owner-forced `/steer` dispatch that queues guidance and requests immediate terminal delivery of that text." (b) "If the prompt is otherwise ready and the composer holds unrecognized text, coord types one Space and recaptures. ... Remaining text is still `antigravity-composer-not-ready`."
   - **Rule**: (a) `src/ownerControls.ts` holds stateless `cursors.json` mutators with no access to `CoordinatorRunLoop` or `TerminalAdapter`; live terminal request queues live on `CoordinatorRunLoop` (`src/runLoop.ts`) and are wired from `src/cli.ts`. (b) Without cross-poll deduplication, `nudge` runs on every poll tick and repeatedly injects spaces into a real owner draft.
   - **Concrete failure**: (a) `src/ownerControls.ts` cannot enqueue an immediate terminal send on the running `CoordinatorRunLoop` without inventing an unspecified persistent queue or coupling `ownerControls.ts` to the loop. (b) An owner typing a draft in Antigravity receives an extra `Space` on every poll interval (~1–2 s).
   - **Smallest correction**: Keep `src/ownerControls.ts` unchanged (`queueOwnerGuidance`), enqueue immediate `/steer` delivery on `CoordinatorRunLoop` from `src/cli.ts`, and deduplicate Antigravity's Space probe per target + `.trimEnd()` draft on `TmuxController`.

*Scope & reuse check*: Mostly within issue #374 and creates no new files, though updating `README.md` is minor scope expansion and the plan omits `test/tmux.test.ts` updates for existing Antigravity draft assertions.

---

### Antigravity (`ecaa4b760f9edbf950e81a13236b4522d285beb1`)

1. **Omits recognizing Antigravity's measured `ESC[90m` placeholder colour in `composerLineEmpty` (`Exact File List` and `Reuse and Scope`)**
   - **Plan claim**: Relies solely on the `<space>` probe in `TmuxController.nudge` and leaves `composerLineEmpty` unchanged (`5;103` only).
   - **Rule**: When Antigravity paints its startup hint in bright black (`SGR 90`), `idleScreenProblem` (`src/tmux.ts:1326`, used by `restartPane` and `reviewComposerReady`) also calls `composerLineEmpty` without running `nudge`'s `<space>` probe.
   - **Concrete failure**: `restartPane` cannot treat a live Antigravity pane showing the `ESC[90m` hint as provably empty, and normal starts spend an unnecessary `Space` keystroke + 300 ms wait on every fresh Antigravity launch even when the hint style is already known.
   - **Smallest correction**: Record `SGR 90` in `composerLineEmpty` for Antigravity (`5;103` or `90`) alongside keeping the bounded `<space>` probe for any future unrecognized suggestion styling.

2. **Omits documentation updates for `docs/readiness-policy.md` and `docs/coord-driver.md` (`Exact File List`)**
   - **Plan claim**: Updates only `src/*` and `test/*` files without updating `docs/readiness-policy.md` or `docs/coord-driver.md`.
   - **Rule**: `docs/readiness-policy.md` explicitly documents Antigravity's palette-103 hint and Grok's `remind` gates, and `docs/coord-driver.md` documents interactive `n` and `/steer` behavior; changing those policies without updating the docs leaves the repository documentation contradicting the implementation.
   - **Concrete failure**: Operators consulting `docs/readiness-policy.md` or `docs/coord-driver.md` are told that `/steer` never broadcasts immediately, that `n` skips agents without an owed action and blocks on Grok gates, and that only palette 103 is accepted for Antigravity.
   - **Smallest correction**: Add `docs/readiness-policy.md` and `docs/coord-driver.md` to the file list to document `--pause`, forced `n` / `/steer`, and Antigravity's `SGR 90` + `<space>` probe.

*Scope & reuse check*: Stays within issue #374, creates no new files, reuses `setOwnerPause`, `remind`, `ownerReminders`, `renderNudgeText`, and `remoteRequest` cleanly, and covers all three requirements (including `coord remote --pause` and forced `n` without an owed action) with focused tests.

## Conclusion

None of the four peer plans is ready to implement as written, though combining their strongest elements yields a clean solution:

- **Claude (`6bc3aebfd21effa260364f2deb586e9c65313de7`)** has the strongest root-cause diagnosis—identifying Antigravity's measured `ESC[90m` placeholder colour in `composerLineEmpty`, properly removing `deliverGrok` from `remind` and the `nudge` branch from first-review `n`, and updating `docs/readiness-policy.md` and `docs/coord-driver.md`—but omits any pre-run pause (`--pause`) for owner startup typing, still requires an outstanding action for `n`, and uses a destructive `BSpace` after 900 ms of waits.
- **Codex (`ab066ef03a7a56aee1600b969e09968fef2095db`)** gets opt-in startup pause (`--start-paused`) and Grok force-`remind` right, but omits `src/remote.ts`, still requires an owed action on forced `n`, restricts the Antigravity Space probe to `R1.join` only, and causes a whole-issue `delivery-uncertain` hold whenever the Space probe hits a real draft.
- **Muse (`c00c5d637dc73d00bb093ef2b52a43263f0ee007`)** and **Grok (`4290c350a0396a8a24cddf7f8b629d02ca07333a`)** both unconditionally pause fresh starts (breaking existing test suites outside their file lists), keep Grok gates on `remind`, require an owed action for `n`, and lack cross-poll deduplication on the Antigravity Space probe; Grok additionally breaks the observation-only paused-tick invariant and places terminal dispatch in `src/ownerControls.ts`.

Before implementation, whichever plan is selected should incorporate: (1) opt-in `--pause` startup pause across `coord <issue>`, `coord start`, and `coord remote`; (2) forced `n` without requiring an outstanding action and without Grok refusal gates, plus immediate forced `/steer`; (3) recognizing Antigravity's measured `ESC[90m` placeholder colour in `composerLineEmpty` alongside a non-destructive (no `BSpace`), non-holding, per-draft-deduplicated `<space>` probe in `TmuxController.nudge`; and (4) matching updates to `docs/readiness-policy.md` and `docs/coord-driver.md`.
