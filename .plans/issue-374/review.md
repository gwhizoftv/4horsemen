# Review of the issue 374 plans

Plans reviewed:

- codex `ab066ef03a7a56aee1600b969e09968fef2095db`
- muse `c00c5d637dc73d00bb093ef2b52a43263f0ee007`
- claude `6bc3aebfd21effa260364f2deb586e9c65313de7` (my own)
- grok `4290c350a0396a8a24cddf7f8b629d02ca07333a`
- antigravity `ecaa4b760f9edbf950e81a13236b4522d285beb1`

The owner's guidance for this step is binding on all of them in substance: a forced
nudge must not require an outstanding action.

**Evidence used below.** In issues 328 and 340, Antigravity CLI 1.6.5 painted its
startup hint as `ESC[90m`. Coord accepts only `38;5;103`. I ran the built 0.0.139
`TmuxController.nudge` with a fake terminal on two panes that differ only in that
colour. It sent the action for `38;5;103` and refused `90` with
`antigravity-composer-not-ready`. I ran no test suites.

## Findings

### All plans, or several

**1. Codex, Grok, Claude and Muse: `n` still needs an owed action.**
- Claim: Codex reports `no-owed-action`; Grok forces `n` "whenever an action is
  outstanding"; Claude and Muse leave the skip in place.
- Rule: the owner's forced nudge types to the chosen agent even if it owes nothing.
- Failure: an agent has submitted its plan and is waiting for peers. The owner presses
  `n`. Coord logs "no outstanding action; nothing sent", which the owner has rejected.
- Correction: use Antigravity's fallback, the existing `renderNudgeText(path)` without
  an action ID, subject to finding 11. Update the existing tests that expect the skip in
  `test/runLoop.runner.test.ts` and `test/runLoop.workflow.test.ts`.

**2. Codex, Muse, Grok and Antigravity: the measured hint colour is left unrecognized.**
- Claim: these plans rely on the Space test alone. Codex says the existing colour check
  already accepts the hint, Grok wants a measured capture first, and Muse and
  Antigravity reject any colour change.
- Rule: a known empty prompt must be read as empty by every check, including those that
  may not type.
- Failure: `idleScreenProblem` uses the same colour check before `restartPane` replaces
  a final reviewer's process, and it cannot press Space. An unused Antigravity session
  still showing the `90` hint is never judged empty, so its restart keeps being deferred.
  Every normal start also needs an extra key.
- Correction: accept `90` beside `5;103` for Antigravity, and keep the Space test for
  unknown styles. The capture Grok asks for is the one above.

**3. Muse, Grok and Antigravity: the first review copy keeps a screen veto on `n`.**
- Claim: Muse and Grok keep the first-send checks explicitly. Antigravity says `n` has no
  composer veto but does not change the `launch && !launch.firstSend` branch, which
  calls `nudge`.
- Rule: prompt contents must not veto a forced send. Session and pane identity may.
- Failure: this happened in 328, journal sequence 370. The owner's `n` failed at the gate
  with `antigravity-composer-not-ready`. With a real draft it would fail again.
- Correction: use `remind` with the review pane, keeping `orderAgentAction`,
  `reserveReviewPrompt`, `reviewSendProblem` and `reviewTerminalProblem`. Codex and
  Claude already do this.

**4. Muse and Grok: Grok seats can still refuse a forced send.**
- Claim: `remind` keeps every automatic gate for Grok.
- Rule: the issue lets the owner force input at any time and accepts a damaged prompt.
- Failure: Grok's box holds a draft or its layout has changed. Both `n` and forced
  steering return `grok-composer-not-ready` or `grok-no-prompt`.
- Correction: remove those gates from `remind` only, as Claude and Antigravity do.

**5. Muse, Grok and Antigravity: immediate steering can disable a final review.**
- Claim: steering goes to every configured or active agent through `remind`, with no
  check for a review that has not been sent.
- Rule: a reviewer's new session must stay unused until it receives the review.
- Failure: the reviewer has restarted and its review is pending. A broadcast steer starts
  a turn. `reviewSendProblem` then reports that the session was used before coord could
  give it the review, and the review is blocked.
- Correction: refuse that one recipient, say why, and continue with the others.

### Codex

**6. A real draft at startup becomes a hold.**
- Claim: reserve before the Space, and keep the mid-send hold if text remains.
- Rule: a refusal that submits nothing must stay free and retryable, as it is today.
- Failure: the owner is typing in Antigravity when the first action is due. The test finds
  text, spends a send and raises `delivery-uncertain`, which pauses the whole issue until
  the owner releases it. The baseline simply waits for the draft to clear.
- Correction: do not reserve for the Space. Remember the tested text to avoid repeats.

**7. The Space test covers only the first JOIN send.**
- Claim: it runs only for the first participation-ready delivery, outside review.
- Rule: every new Antigravity process can show a startup suggestion.
- Failure: a CLI restarted for its final review, or relaunched after an exit, shows an
  unknown suggestion and is refused. 328 was refused at the review restart too.
- Correction: allow it for any automatic send that meets the same screen conditions.

**8. Plain `n` and forced `n` are separate choices.**
- Rule: `n` is already an explicit owner request, so it should be the forced one.
- Failure: the owner picks the usual entry for Grok, is refused, and must find a second
  entry for the same agent. The menu doubles in length.
- Correction: remove the vetoes from `n` itself.

### Muse

**9. Every new issue starts paused, through `initialCursors`.**
- Rule: a start that needs no help must still run unattended.
- Failure: a scripted or headless `coord start` launches its agents and then waits
  indefinitely for `p`. `initialCursors` also feeds tests and
  `test/support/runLoopFixture.ts`, which are not in the file map, so fixtures that expect
  a running issue would need an amendment. The change also writes no `paused` event,
  which analytics use to measure pauses.
- Correction: an opt-in start flag that calls `setOwnerPause`, as Codex and Antigravity
  propose.

**10. The Space test repeats, and one test command skips a file.**
- Rule: a failed test must not keep editing the owner's draft.
- Failure: the limit is one Space per `nudge` call, and `nudge` runs on every poll, so an
  unsent draft gains a space each time. The plan's claim of "at most one appended space"
  is wrong. Separately, `test/cli.test.ts` is excluded by `vitest.config.ts`, so the
  listed command does not run it.
- Correction: remember the tested text per target. Run the CLI file with
  `vitest.system.config.ts`.

### Antigravity

This is the only plan that already satisfies the owner's guidance on `n`.

**11. The forced message can restart submitted work.**
- Claim: with a pending `complete`, send `renderNudgeText(runtime.action)`.
- Rule: a forced nudge must not ask an agent to redo work awaiting validation.
- Failure: the agent has written `complete` and coord has not yet accepted it. The message
  says only "Read and execute your current coordinator action". The agent repeats the
  action and may push a second commit.
- Correction: pass `resend = true`, which adds the existing "If you already wrote
  complete" prefix.

**12. Plain `/steer` always types immediately.** This also applies to Grok.
- Claim: broadcast `/steer` queues the text and sends it to every active agent.
- Rule: forcing must be a choice. Queued guidance must remain available without
  interrupting agents.
- Failure: the owner queues advice for the next step while Claude is working. Claude's
  submit keys include Escape, so its turn is interrupted. Every agent also gets the text
  twice: now, and again in its next `action.md`.
- Correction: keep `/steer` queued and add a separate forced form.

**13. `coord remote --pause` is outside the issue.**
- Rule: make the smallest change that solves the issue.
- Failure: it changes the remote request format, `src/remote.ts` and
  `test/remoteView.test.ts`, although the issue does not mention remote use.
- Correction: drop the remote part and keep the local start flag.

### Grok

**14. Fresh starts are always paused, and JOIN is published during the pause.**
- Rule: preserve unattended starts, and keep a paused tick free of preparation.
- Failure: unattended starts stall as in finding 9. The plan also adds an exception to
  the paused path in `runTick`, only so that `n` has an action to send. The owner's
  guidance removes that need.
- Correction: use an opt-in flag and leave the paused tick unchanged.

**15. The Space test has no limit and no stated charge.**
- Rule and failure: as in finding 10, an owner's draft gains a space on every poll. The
  plan also does not say whether the Space spends a send.
- Correction: test each distinct text once, without a reservation.

### Claude (my own plan)

**16. No way to hold a start before the first send.**
- Claim: "no start barrier is needed", because coord waits when a prompt looks unready.
- Rule: the issue title asks that the owner can type before the run starts.
- Failure: `startIssue` runs its first tick before the owner's controls open. If the
  prompt looks ready but the owner wants to change a setting first, the action is sent
  before they can press `p`. My argument covers only prompts that already look blocked.
- Correction: add Codex's or Antigravity's opt-in flag, using `setOwnerPause` before the
  agents launch.

Finding 1 also applies to my plan.

### Scope, reuse and tests

No plan adds a file or dependency, and all extend existing suites with fake terminals.
Codex and Claude have the most focused lists. Antigravity's is larger because of the
remote work.

## Conclusion

No plan should be approved unchanged. Finding 1 alone blocks Codex, Muse, Grok and
Claude, and Antigravity needs findings 2, 3, 5, 11 and 12 fixed.

The revised plan should combine:

1. `n` always types: the owed action if there is one, otherwise the generic message with
   the resend prefix. Screen contents never veto it, for any agent.
2. Recognition of the measured `90` hint, plus one uncharged Space test per distinct
   unknown text, for any automatic Antigravity send.
3. An opt-in local start flag that uses the existing manual pause. Normal starts stay
   automatic.
4. A separate forced steering form, with plain `/steer` still queued.
5. The existing final-review session and pane checks, and no steering into a reviewer
   whose review is still unsent.

Claude's plan is the closest base for items 2, 4 and 5. It needs item 1 and item 3 added.
Antigravity's plan is the best source for item 1, and Codex's for item 3.
