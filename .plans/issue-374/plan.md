# Issue 374 — owner typing before first run, forced owner sends, Antigravity suggestion probe

The issue has three separable asks: (1) the owner must be able to type to an
agent (trust prompts, changed settings, changed prompt/status screens) before
coord starts the run; (2) the owner must be able to force the `/steer` guidance
or the `n` nudge to an agent whenever they judge it safe, even if that disturbs
a prompt; (3) Antigravity sometimes shows a prompt suggestion at startup that
coord mistakes for a non-empty/non-ready prompt, and coord should try typing a
single `<space>` to test whether the prompt field clears. This plan implements
exactly those three, reusing the existing manual-pause, owner-reminder and
Grok focus-Space mechanisms instead of adding parallel machinery.

## Exact File List to be changed or deleted

Changed (no file is deleted):

- `src/tmux.ts` — Antigravity space-probe in `TmuxController.nudge` (see Reuse and Scope); no change to `composerLineEmpty`'s measured colour table.
- `src/state.ts` — `initialCursors` starts a new issue paused (`manualPaused: true`, `paused: true`) so no automatic key is sent before the owner releases the startup hold.
- `src/runLoop.ts` — startup log line naming the hold and its release; a new in-memory immediate-steer owner queue (`steerNow(text)` plus dispatch in `runTick`) that reuses the owner-reminder delivery path; owner-steer journal entries.
- `src/interactive.ts` — parse and dispatch the new `/steer! <text>` immediate form alongside the existing queued `/steer <text>`; banner/help text for `/steer!` and for the startup hold.
- `src/cli.ts` — wire `steerNow` into the foreground interactive commands; update the CLI help text (`/steer` queued vs `/steer!` immediate, startup hold release).
- `docs/readiness-policy.md` — document the startup hold, the immediate owner steer, and the Antigravity space-probe under keystroke safety.
- `docs/coord-driver.md` — interactive-controls table and owner-delivery section updated for `/steer!`, the startup hold, and the probe.
- `test/tmux.test.ts` — new Antigravity probe cases in the existing ruled-box suite and owner-`remind` coverage over a suggestion pane.
- `test/state.test.ts` — `initialCursors` startup-pause expectations and release via the existing `setPaused`.
- `test/interactive.test.ts` — `/steer!` parsing/dispatch, `/steer` unchanged, blank `/steer!` rejected with usage.
- `test/runLoop.delivery.test.ts` — startup-paused tick sends no automatic keys while owner steer is still delivered; immediate steer journalled as an owner send.
- `test/cli.test.ts` — only if the existing help-text assertions cover the interactive controls list; update those strings, no new CLI surface.

## Exact file list to be created

None. The plan adds no source, test, fixture or documentation file: the probe
lives in `src/tmux.ts`, the startup hold reuses the cursors state created by
`initialCursors` in `src/state.ts`, immediate steer reuses the in-memory owner
queue in `src/runLoop.ts`, and every test joins an existing test file named
above. Creating a new module for any of these would duplicate the existing
delivery, pause and journal machinery.

## Reuse and Scope

Existing code inspected and reused, with the exact extension points:

- Antigravity emptiness is decided today by `composerLineEmpty` in
  [tmux.ts](/home/ubuntu/work/4horsemen/4horsemen-muse/src/tmux.ts:125), which
  treats only palette colour `5;103` after `>` as Antigravity's startup hint,
  and by `ruledComposer`/`strictRefusal` inside `TmuxController.nudge`
  ([tmux.ts](/home/ubuntu/work/4horsemen/4horsemen-muse/src/tmux.ts:2719)),
  which refuse `antigravity-composer-not-ready` for any other visible text. A
  suggestion painted in any other style therefore blocks every automatic send
  until the hook-idle warning. The fix is a probe, not a wider colour table:
  in `nudge`, for `agent.id === "antigravity"` only, when the first capture's
  refusal is exactly `antigravity-composer-not-ready` from a ruled box, the
  prompt does not hold the current action (`promptPending` false), it is not a
  first final-review send (`options.review` unset), and no turn-chrome,
  verify-overlay, trust-dialog or dialog-below condition applies, send one
  `Space` keystroke, wait the existing `NUDGE_AFTER_TEXT_MS` (300 ms), and
  recapture. The probe key is sent the way `deliverGrok` already sends its
  focus `Space` ([tmux.ts](/home/ubuntu/work/4horsemen/4horsemen-muse/src/tmux.ts:2549)):
  re-check `injectionGate`, then use the raw runner, before any `reserveSend`
  call, so a probe that fails to clear costs no send credit and cannot create
  a `delivery-uncertain` hold. After the probe the normal flow resumes
  unchanged: the existing Antigravity recapture after
  `NUDGE_BEFORE_ANTIGRAVITY_MS`, `proofRefusal`/`strictRefusal`,
  `submitOnly` selection via `wholePromptPending`, and `typeAndSubmit`. If the
  recapture proves the box empty (or hint-only), the action text is typed as
  today (a retained probe space is a harmless leading blank, as with the
  existing vim-prelude spacing); if it now holds exactly this action's
  prompt, only Enter is sent; if real draft text remains, the original
  `antigravity-composer-not-ready` refusal is returned with no text or Enter
  key and no charge — the draft keeps at most one appended space, which the
  issue explicitly accepts and the owner can remove. At most one probe per
  `nudge` call; no probe for the unboxed layout (`antigravity-no-prompt`), for
  other vendors, or during a running turn.
- Owner typing before the run reuses the manual pause: `initialCursors`
  ([state.ts](/home/ubuntu/work/4horsemen/4horsemen-muse/src/state.ts:1358))
  currently returns `paused: false` with `manualPaused` defaulting false.
  It will return `manualPaused: true, paused: true` for a freshly created
  issue only; persisted cursors for existing/resumed issues are untouched.
  This is sufficient because `CoordinatorRunLoop.runTick` already processes
  queued owner reminders first and then, while `cursors.paused`, does
  observation only — no preparation, delivery, acceptance or publication
  ([runLoop.ts](/home/ubuntu/work/4horsemen/4horsemen-muse/src/runLoop.ts:4219)) —
  while terminal launch/restore happens outside the paused tick, so panes
  still open and the owner can attach (`a`, `coord attach`, or the xterm
  viewer, whose client enables stdin once verified) and answer trust or
  settings prompts directly in the pane. Release is the existing control:
  `p`/Space via `setOwnerPause(paths, "toggle")` wired in
  [cli.ts](/home/ubuntu/work/4horsemen/4horsemen-muse/src/cli.ts:1426) and
  `setPaused` in `src/state.ts`; no new flag, CLI command or state field.
  `reportStartup`/the start log gains one line telling the owner the issue is
  held, that they may type in any agent pane, and how to release it.
- Forced owner sends reuse `TmuxController.remind`
  ([tmux.ts](/home/ubuntu/work/4horsemen/4horsemen-muse/src/tmux.ts:2612)),
  which already bypasses foreground, prompt, composer and turn-chrome vetoes
  for non-Grok agents, exits copy mode, and reports `sent`/`failed`/
  `uncertain`. The `n` reminder path (`reminders()` /
  `sendOwnerReminder` in `src/runLoop.ts`) already runs while paused and
  already forces an owed action past a suggestion or draft; this plan adds
  the missing text form: `/steer! <text>` in `startInteractiveSession`
  ([interactive.ts](/home/ubuntu/work/4horsemen/4horsemen-muse/src/interactive.ts:160))
  calls a new `steerNow(text)` command, wired in `src/cli.ts` next to the
  existing `steer: (text) => queueOwnerGuidance(paths, text)`. `steerNow`
  enqueues `{ agent, requestId, text }` for every configured agent on the
  same in-memory `ownerReminders` queue consumed at the top of `runTick`,
  and dispatch calls `terminal.remind` with that text (journal
  `nudged`/`nudge-deferred` with `owner: true`, `messageKind: "steer"`,
  `readiness: "owner"`), so it works before any action is owed, during the
  startup hold, during holds/pauses, and mid-draft — the owner accepts any
  prompt disturbance, per the issue. Existing exceptions stay: Grok keeps
  every automatic gate inside `remind`, and a first Antigravity final-review
  send keeps its composer/launch checks (the `launch && !launch.firstSend`
  branch), because Enter there could answer a permission prompt or submit to
  an unproven launch. Plain `/steer <text>` keeps its current queued,
  next-cohort semantics via `queueOwnerGuidance`/`ownerGuidanceFor`
  unchanged; `/steer!` never writes cohort guidance and spends no automatic
  send credit, reservation or budget.
- Scope boundary: no change to the `ready`/JOIN/fresh-session/hold-release
  delivery authority, the 60/120/240-second repeat spacing, the four-send
  budget, watchdog resends, `renderNudgeText`, vendor key layouts
  (`resolveNudgeKeys`), or the final-review restart machinery. Templates
  (`templates/xterm/client.js`) need no change: verified panes already accept
  owner keystrokes. No new dependency, abstraction or file is introduced;
  the only new names are the `/steer!` input form and one `steerNow` method
  mirroring the existing `reminders()` method beside it.

## Tests

Each new case fails on the current code and passes after the change; new
cases join the existing files named in the file list, reusing their fake
`TmuxController` runner/capture fixtures (no real tmux, Git remote or agent
process is created, matching the existing `test/tmux.test.ts` harness):

- `test/tmux.test.ts` (ruled-box suite, beside the startup-hint cases at the
  existing `agyPane(startupHint)` tests): (a) an Antigravity box holding a
  suggestion painted in a non-103 style (e.g. dim or unstyled text) that
  clears after one `Space` — expect exactly one probe `Space`, then the full
  text+Enter send with one charge; (b) the same pane clearing to this
  action's own pending prompt — expect probe plus Enter only, no retyped
  text; (c) a real owner draft (`> my private draft`) — expect the probe
  `Space` only, refusal `antigravity-composer-not-ready`, no text/Enter, zero
  charges; (d) turn chrome, verify overlay, a menu/question below the box and
  the unboxed layout — expect no probe key at all; (e) a pane whose gate
  fails at probe time — no keys. Also one `remind` case over a
  suggestion-holding Antigravity pane asserting the owner text and Enter are
  sent (the forced-send guarantee).
- `test/state.test.ts`: `initialCursors` for a new issue yields
  `manualPaused: true` and `paused: true`; `setPaused(cursors, false)`
  releases both; an already-persisted cursors document without the new
  start state still parses (schema defaults unchanged).
- `test/runLoop.delivery.test.ts`: with fresh (startup-paused) cursors, a
  tick restores/observes terminals but sends no automatic nudge keys and
  publishes no send, while a queued immediate steer is delivered through the
  fake terminal and journalled `nudged` with `owner: true` and
  `messageKind: "steer"`; after the owner releases the pause, the JOIN send
  proceeds on the next tick. An agent with no owed action still receives the
  `/steer!` text, and a failed pane reports `nudge-deferred` without stopping
  delivery to the next agent.
- `test/interactive.test.ts`: typing `/steer! check the trust prompt` +
  Enter dispatches `steerNow` once with that text and confirms immediate
  delivery is queued; `/steer hello` still dispatches the queued `steer`;
  `/steer!` with no text prints the usage line and dispatches nothing;
  pasted multi-character input still cannot trigger `/steer!`.
- `test/cli.test.ts`: updated interactive-help assertions only if the
  existing tests pin those strings.
- Run, in the implementation clone, each changed test file in full:
  `pnpm exec vitest run --config vitest.config.ts test/tmux.test.ts test/state.test.ts test/interactive.test.ts test/runLoop.delivery.test.ts test/cli.test.ts`,
  plus `pnpm lint` and `pnpm typecheck` over the touched sources. Do not run
  the full suite; the coordinator owns any configured final checks at the
  approved pin. The plan action itself is coordination evidence only and
  needs no product test run.

## Alternatives Rejected

- Widen `composerLineEmpty`'s Antigravity placeholder table (more colours or
  "any dim text is a suggestion"): rejected because the issue reports the
  suggestion's appearance has already changed once; each new style would
  silently re-break readiness, and treating arbitrary dim draft text as
  empty would submit over a real owner draft. The space-probe tests the
  actual behaviour — a suggestion disappears or is displaced, a draft does
  not — without guessing the next style.
- Probe with Backspace/Delete or by typing the action text speculatively:
  rejected because a destructive key can erase a character of a real draft,
  and speculative text is exactly the unsafe send the current gates exist to
  prevent. One `Space` is the smallest, issue-suggested, non-destructive
  test.
- Make plain `/steer <text>` deliver immediately: rejected because its
  documented and tested contract is cohort guidance bound atomically at the
  next workflow boundary (`queueOwnerGuidance`, `ownerGuidanceFor`,
  `src/state.ts`); changing it would break pending-guidance snapshots for
  reissues and restarts. A distinct `/steer!` form keeps both meanings
  explicit.
- Opt-in startup flag (e.g. `--pause-at-start`) instead of holding every new
  issue: rejected because the issue says the need arises unpredictably
  ("sometimes" a trust prompt, "sometimes" other settings), so the owner
  cannot know at `coord <issue>` time whether the window is needed; the hold
  costs one keypress (`p`) when it is not needed and is released per issue,
  never per agent.
- Gate only the first automatic send per agent instead of pausing the new
  issue: rejected because publication/ordering continuing underneath would
  let later sends, watchdog resends and acceptance race the owner's startup
  typing; the existing paused tick already provides the exact
  observation-only semantics with no new state machine.
- Detect owner typing via tmux copy mode or pane-activity digests and defer
  automatically: rejected because direct pane typing does not enter copy
  mode (copy mode is scrollback, already `owner-typing`), and
  `paneActivityDigest` deliberately ignores the composer, so neither signal
  can prove the owner is mid-answer at startup.

## Risks and Mitigations

- The probe `Space` lands in a real owner draft (the failure the issue
  explicitly accepts): mitigated by probing only on
  `antigravity-composer-not-ready` in a ruled box with no dialog, menu,
  turn chrome or pending current prompt, and by never following a failed
  probe with text or Enter; worst case the draft gains one trailing space
  and delivery stays refused. This is documented in both docs files.
- A suggestion that does not clear on `Space` (e.g. it needs a printable
  character or a different key): the probe then changes nothing — readiness
  stays refused, the existing hook-idle `[WARN]` guidance and owner `n` /
  `/steer!` forcing remain the recovery path, and no send credit is spent.
- Startup hold forgotten by the owner stalls every new issue at R1.join:
  mitigated by the explicit startup log line, the paused state visible in
  `s`/status and the xterm control pane, and the fact that owner reminders
  and `/steer!` still work while held, so the issue is never wedged — one
  `p` resumes the normal flow. Existing/resumed issues are unaffected
  because their cursors are already persisted unpaused.
- `/steer!` typed into a pane mid-turn or over a draft disturbs that agent's
  prompt: this is the requested owner authority ("if it messes up a prompt
  that's OK"); `remind` still reports `uncertain` if the assignment changes
  between keys, Grok keeps its permission-prompt gates, and the first
  final-review send keeps its launch checks, so the force cannot submit a
  review to an unproven session.
- Fixtures that build fresh cursors (`initialCursors`,
  `initializeOperationalState`) may assume an unpaused start: the
  implementation must update those expectations in the named test files and
  let any other fixture that needs a running workflow release the pause
  explicitly with `setPaused`, rather than weakening the new default.
- Probe timing on a slow Antigravity repaint: the probe reuses the existing
  300 ms `NUDGE_AFTER_TEXT_MS` wait and is followed by the normal
  `NUDGE_BEFORE_ANTIGRAVITY_MS` recapture before any text key, so a late
  repaint is re-read by the same refusal path that already handles it.

## Conclusion

The plan is ready to implement: one behavioural probe in `TmuxController.nudge`
for the Antigravity suggestion, one-line startup state change in
`initialCursors` reusing the manual pause for owner typing before the run,
and one immediate `/steer!` owner form reusing `remind` for forced sends at
any time — with plain `/steer`, delivery authority, budgets and final-review
safety unchanged, no new files or dependencies, and focused failing-first
tests in the five existing test files named above.
