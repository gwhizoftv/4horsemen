# Plan review — issue 374

Bound plans reviewed: codex `ab066ef03a7a56aee1600b969e09968fef2095db`, muse `c00c5d637dc73d00bb093ef2b52a43263f0ee007`, claude `6bc3aebfd21effa260364f2deb586e9c65313de7`, grok `4290c350a0396a8a24cddf7f8b629d02ca07333a`, antigravity `ecaa4b760f9edbf950e81a13236b4522d285beb1`.

## Findings

### 1. Codex — forced `n` still requires an owed action

- Plan claim (`Reuse and Scope`, Owner input): "Without one, report `no-owed-action` and direct the owner to forced guidance."
- Rule: the owner guidance for this review states a forced nudge must not require an outstanding action, and the issue asks the owner to be able to force `n` whenever they judge it safe.
- Failure: before JOIN is ordered, during a startup trust/settings exchange, or after an action is accepted, the owner pressing `n` sends nothing, so the exact pre-run window the issue opens with still has no forced `n`.
- Smallest correction: give the no-owed branch a terminal delivery (for example the generic current-action text via `remind`), with the final-review session checks kept, instead of reporting `no-owed-action`.

### 2. Codex — the Antigravity probe spends the send reservation and can raise `delivery-uncertain`

- Plan claim (`Reuse and Scope`, Antigravity): "reserve once immediately before sending one literal space", and on failure "retain the existing mid-send uncertainty hold".
- Rule: a readiness refusal before any delivery key costs nothing and is retried on a later poll (readiness policy, Keystroke safety); the existing Grok focus-Space is sent before any reservation for this reason.
- Failure: a suggestion that does not clear — the ordinary case the probe is testing for — consumes one of four sends and parks the issue on a `delivery-uncertain` hold that the owner must release, turning a harmless diagnostic key into a stall.
- Smallest correction: probe through the gate with the raw runner before `reserveSend`, as `deliverGrok` does, and return the original `antigravity-composer-not-ready` with no charge when the text remains.

### 3. Codex — probe limited to the first participation-ready delivery leaves the final-review restart broken

- Plan claim (`Reuse and Scope`, Antigravity): probe "only for the first automatic participation-ready delivery with zero sends, outside review and resend".
- Rule: the same composer check serves the Antigravity final-review restart and its first send, and a plan must handle every dispatch site its change reaches.
- Failure: Claude's bound evidence shows the identical refusal at a final-review restart (issue 328, sequence 369); under this plan that restart still refuses forever with no probe and no owner-independent recovery.
- Smallest correction: either allow the probe wherever `antigravity-composer-not-ready` is the sole refusal, or state a separate, tested recovery for the review restart.

### 4. Muse — the probe repeats on every poll and keeps appending spaces to a real draft

- Plan claim (`Reuse and Scope`): "At most one probe per `nudge` call".
- Rule: an automatic probe into unrecognized composer text must be bounded per unchanged draft, not per delivery attempt, because a no-charge refusal is retried on the next poll.
- Failure: a genuine owner draft is probed once per poll (the run loop's poll interval is about a second), so coord types a stream of spaces into the owner's text for as long as delivery is refused — the opposite of the draft protection the surrounding code guarantees.
- Smallest correction: remember the probed composer text per target (as the claude and antigravity plans do) and skip re-probing while it is unchanged.

### 5. Muse — mandatory pause for every new issue is untested at the surfaces that start issues

- Plan claim (`Tests`): startup-pause coverage is in `test/state.test.ts` and `test/runLoop.delivery.test.ts`, with `test/cli.test.ts` changed "only if" its help assertions apply, and risks note fixtures "may assume an unpaused start".
- Rule: every distinct behavior a plan changes needs a named test in an existing file that will actually run, and a changed default in `initialCursors` reaches every fresh-issue fixture.
- Failure: CLI start, run-loop runner and workflow fixtures that create a fresh issue and expect the first tick to order and send will stall paused with no test in the plan's file list to catch or update them, so the first the implementer learns of the breakage is unrelated suites going red.
- Smallest correction: name the concrete start/runner/workflow test files and cases that will drive a fresh issue from paused to first send, or scope the hold so those paths keep working.

### 6. Muse — immediate `/steer!` bypasses the final-review session guard

- Plan claim (`Reuse and Scope`): `/steer!` dispatch "calls `terminal.remind` with that text" and works "before any action is owed", with only the existing first-review branch keeping its checks.
- Rule: text typed into an unused, proven Antigravity review launch marks that session used and blocks its first review send; a forced owner path must refuse or route through the same launch checks.
- Failure: an owner steering the reviewer before its review copy is sent consumes the one unused session, after which coord can never deliver the final review to it — a silent loss of the review, not merely a disturbed prompt.
- Smallest correction: in the steer dispatch, reuse `reviewSendProblem`/`reviewTerminalProblem` and refuse text to a reviewer whose first review send is still pending, telling the owner to use `n` first.

### 7. Claude — no startup window is provided, on the claim that typing already works

- Plan claim (`Evidence and Diagnosis`, item 3): "Typing directly into an agent's window before its first action already works… So no start barrier is needed."
- Rule: the issue's first request is that coord allow the owner to type to the agent before it starts the run, including handling changed settings and prompt/status screens that are not trust dialogs or drafts.
- Failure: when a vendor starts to an ordinary ready prompt, coord sends the JOIN action on an early poll; an owner who first wants to change a setting (for example the model) in that window races the send, and once the prompt lands the agent starts work under the wrong setting — the readiness refusals protect drafts and trust dialogs, not this race.
- Smallest correction: add an explicit pre-first-send hold (opt-in flag or initial manual pause) with a tested release, rather than asserting the window exists.

### 8. Claude — the first final-review copy loses its composer and session-use checks

- Plan claim (`Proposed Behaviour` C): "`sendOwnerReminder` drops the `nudge` branch… then `remind` with the review pane."
- Rule: the first review copy may go only to an unused proven launch, with the empty composer checked before typing and the full message checked before Enter; a draft or an intervening conversation blocks it (readiness policy, Final review sessions; `TerminalAdapter.nudge` contract).
- Failure: `remind` checks only pane liveness and types over whatever is present, so an owner `n` can append the review prompt to a reviewer draft, or deliver it to a session that was used after its blank status — marking the wrong session as the reviewer and corrupting both the draft and the review.
- Smallest correction: keep the `nudge` path (or equivalent composer/launch checks) for the first review copy and let plain `remind` apply only after that copy has been sent.

### 9. Grok — `/steer` both queues and immediately sends the same text, and `n` still needs an owed action

- Plan claim (`Reuse and Scope`): "`/steer <text>` still queues durable guidance… It also immediately sends the same text to every active agent", while "`n` continues to resend the outstanding action".
- Rule: queued cohort guidance and an immediate terminal send are two different deliveries; and per the owner guidance a forced nudge must not require an outstanding action.
- Failure: every `/steer` text reaches each agent twice — typed into the live pane now and bound again into the next cohort's `action.md` — inviting double application of instructions, and an owner with nothing outstanding still gets nothing from `n` itself.
- Smallest correction: make the immediate form distinct from the queued form (a separate forced syntax or menu choice), and give `n` a no-owed terminal delivery as in finding 1.

### 10. Grok — publishing JOIN during a manual pause creates an unguarded exception to paused semantics

- Plan claim (`Reuse and Scope`): "During that initial JOIN pause only, the run loop still prepares and publishes JOIN orders… A later manual pause keeps today's observation-only behavior."
- Rule: while `cursors.paused`, the run loop is observation-only — no preparation, delivery, acceptance or publication — and workflow mechanisms must be preserved unless a concrete failure proves they cannot work.
- Failure: the JOIN-published flag that is supposed to confine the exception is itself derived from the orders this exception publishes, so any state where JOIN is partially published (one agent ordered, another not, then an owner pause for an unrelated hold) risks preparing the next cohort under a pause the owner believes is observation-only.
- Smallest correction: keep the paused tick observation-only (hold the whole issue, as the muse plan does, or gate only delivery), and let owner `n`/`/steer` — which already run while paused — provide the forced first send.

### 11. Antigravity — the probe is allowed inside a first final-review send

- Plan claim (`Tests` and Reuse item 1): a `firstReview` pane gets the `Space` probe through `sendKey`, expecting delivery with `charges: 1`.
- Rule: before a first review send the pane must be left untouched until delivery, with emptiness proven from captures; a changed pane or draft stops the send (readiness policy, Final review sessions).
- Failure: typing `Space` into the reviewer's composer before its emptiness is proven is exactly the unproven keystroke the rule forbids — it can dismiss a suggestion that was the only evidence of the launch's state, or add a space to a draft, and the subsequent send then proceeds on a composer coord itself disturbed.
- Smallest correction: exclude `options.review` first sends from the probe, as the muse plan does, and let the existing two-capture emptiness proof govern them.

### 12. Antigravity — scope expands to the remote wire protocol without an issue requirement

- Plan claim (`Exact File List`): add `--pause` to `coord remote`, a `pause` field in the base64url payload, and `test/remoteView.test.ts` cases.
- Rule: keep the work within the issue and make the smallest change; every added surface needs a requirement in the issue.
- Failure: the issue is about the local owner at agent startup; the remote payload change adds a cross-version compatibility surface (older `remote-host` binaries, manual-mode rejection) that no part of the issue exercises, and a payload regression there would break remote starts unrelated to this fix.
- Smallest correction: drop `src/remote.ts` and the remote flag from this issue; file the remote variant separately if wanted.

### 13. Antigravity and grok — forced delivery to Grok removes the permission-screen protection without naming the consequence in the send path

- Plan claim (antigravity, Reuse item 2; grok, `Reuse and Scope` keeps Grok screens blocking only for `n` while `/steer` types through the reminder transport): owner reminders to Grok stop using `deliverGrok`'s checks.
- Rule: for Grok, Enter on a sign-in, trust or permission screen answers that screen rather than submitting text, which is why `remind` currently keeps every Grok gate (readiness policy, Grok paragraph; `TerminalAdapter.remind` contract).
- Failure: a forced send aimed at a draft can instead approve a pending permission prompt — a state-changing approval, not the prompt disturbance the issue says the owner accepts ("if it messes up a prompt that's OK").
- Smallest correction: keep the Grok dialog/permission refusal even on the forced path, or require the interactive layer to name the visible permission screen in its confirmation before dispatch.

### 14. All plans except claude — the measured colour change behind the current refusal is not fixed

- Plan claim (muse `Alternatives Rejected`, grok `Reuse and Scope`, antigravity `Alternatives Rejected`, codex `Alternatives Rejected`): widening or correcting the placeholder colour table is rejected in favour of the probe alone.
- Rule: a plan must address the concretely diagnosed baseline failure, not only its next recurrence; claude's bound evidence shows the current Antigravity hint is painted `ESC[90m` while `composerLineEmpty` accepts only `38;5;103`, so today's screen is refused on every startup.
- Failure: followed as written, these plans still type a probe key on every affected fresh start (and, per finding 4, repeatedly for muse and grok), and any environment where the probe's Space does not clear the hint stays blocked despite the exact current styling being known and measurable.
- Smallest correction: record the measured `90` as an Antigravity placeholder colour in `composerLineEmpty` alongside `5;103`, and keep the bounded probe for the next, unmeasured restyle.

### 15. Codex and antigravity — opt-in startup flags do not cover the unpredictable case the issue describes

- Plan claim (codex: `--start-paused`; antigravity: `--pause`): startup typing is available when the owner passes the flag.
- Rule: the issue reports the need arises "sometimes" — a trust prompt, other settings, a changed prompt — and the owner cannot know before launch which run will need intervention.
- Failure: the first time a changed startup screen appears on an unflagged run, coord sends into it exactly as today, and the owner only learns the flag was needed after the run has started wrongly.
- Smallest correction: this is a judgment call rather than a hard failure — either default the hold for fresh issues, or document in help and the startup log that the flag exists before the first send, so the choice is visible at the moment it matters.

## Conclusion

No bound plan is approvable as written. Claude's plan (`6bc3aebfd21effa260364f2deb586e9c65313de7`) is the closest: it is the only one that diagnoses the measured `90` colour change, bounds the probe per unchanged draft, and keeps probe keys unreserved — but it must add a real pre-run typing window (finding 7) and keep the first final-review copy on the checked path (finding 8) before it can be approved. Antigravity's plan best matches the owner guidance on forced sends without an outstanding action, but must drop the review-pane probe (finding 11) and the remote expansion (finding 12). The codex, muse and grok plans each need the corrections in findings 1–6, 9, 10 and 14: an unreserved, draft-bounded probe plus the measured colour fix, a forced `n` that works with nothing owed, an immediate-steer form distinct from queued cohort guidance, and a startup hold whose release is tested at the surfaces that actually start issues. All five plans correctly create no new files, reuse the existing pause/reminder/guidance machinery, and keep tests in existing files with fake terminals; the required changes are corrections inside those file lists, not new scope.
