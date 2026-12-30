# Issue 374 plan review

Bound plans: codex `ab066ef03a7a56aee1600b969e09968fef2095db`, muse `c00c5d637dc73d00bb093ef2b52a43263f0ee007`, claude `6bc3aebfd21effa260364f2deb586e9c65313de7`, grok `4290c350a0396a8a24cddf7f8b629d02ca07333a`, antigravity `ecaa4b760f9edbf950e81a13236b4522d285beb1`.

## Findings

### Codex `ab066ef03a7a56aee1600b969e09968fef2095db` — optional `--start-paused`

Plan claim: Reuse and Scope, Startup, pauses a fresh issue only when `--start-paused` is requested and otherwise preserves ordinary unflagged startup.

Rule: Coord must allow the owner to type to an agent before the run starts, including trust, settings, and changed startup prompts.

Failure: An unflagged `coord start` still runs the initial tick and can inject JOIN as soon as the prompt looks ready, so the owner never gets that window unless they already knew to pass the flag.

Smallest correction: Start every fresh issue paused, or otherwise hold automatic JOIN delivery until the owner releases the start.

### Codex `ab066ef03a7a56aee1600b969e09968fef2095db` — forced `n` still needs an owed action

Plan claim: Reuse and Scope, Owner input, keeps ordinary `n` unchanged and, without an owed action, reports `no-owed-action`.

Rule: A forced owner nudge must be sendable whenever the owner asks, including when no action is outstanding.

Failure: Before JOIN is published, or after the current action is accepted, the owner presses `n` and coord types nothing.

Smallest correction: Let forced `n` deliver even when `ownerReminderMessage` returns null, without requiring a later `/steer --force`.

### Codex `ab066ef03a7a56aee1600b969e09968fef2095db` — Space probe reserves and can hold

Plan claim: Reuse and Scope, Antigravity, reserves once immediately before the Space probe and, if text remains, keeps a mid-send `delivery-uncertain` hold.

Rule: A probe that does not type the action must not spend send credit or create a delivery hold; a leftover draft is an ordinary readiness refusal.

Failure: A real Antigravity draft receives Space, stays non-empty, and the issue holds for owner inspection even though no action text or Enter was sent.

Smallest correction: Probe without `reserveSend`; on leftover text return `antigravity-composer-not-ready` with no hold.

### Codex `ab066ef03a7a56aee1600b969e09968fef2095db` — probe only on first participation send

Plan claim: Reuse and Scope, Antigravity, enables the Space check only for the first automatic participation-ready delivery with zero sends, outside review and resend.

Rule: Automatic Antigravity delivery must not treat a startup or restart prompt suggestion as a draft whenever that suggestion is what blocks the send.

Failure: After a later restart or final-review relaunch, the same unrecognized suggestion again yields `antigravity-composer-not-ready` and the action is never typed.

Smallest correction: Run the same guarded Space probe on any automatic Antigravity composer-not-ready refusal, including review sends that already passed identity checks.

### Muse `c00c5d637dc73d00bb093ef2b52a43263f0ee007` — `initialCursors` pause without the broken fixtures

Plan claim: Exact File List changes `src/state.ts` so `initialCursors` starts every new issue paused, and Tests names only `test/state.test.ts`, `test/runLoop.delivery.test.ts`, and a few other files.

Rule: A plan that changes the default start state must list every test file that currently assumes an unpaused `initializeOperationalState` fixture, or those files cannot be updated.

Failure: Suites such as `test/runLoop.runner.test.ts` still expect JOIN delivery on the first tick; implementation cannot edit them under this file map, and coordinator checks fail.

Smallest correction: Either pause only in the `coord start` path, or add every fixture/test file that must release the new default pause.

### Muse `c00c5d637dc73d00bb093ef2b52a43263f0ee007` — `n` still requires an owed action

Plan claim: Reuse and Scope says `n` already forces an owed action, and only `/steer!` works before any action is owed.

Rule: A forced owner nudge must be sendable whenever the owner asks, including when no action is outstanding.

Failure: During the startup hold, paused ticks publish no JOIN order, so `n` still reports no outstanding action and types nothing.

Smallest correction: Allow forced `n` with no owed action, or publish JOIN during the startup pause so `n` has a target and still send when nothing is owed.

### Muse `c00c5d637dc73d00bb093ef2b52a43263f0ee007` — Grok and first-review `n` stay gated

Plan claim: Reuse and Scope keeps every automatic Grok gate inside `remind`, and keeps composer checks on the first Antigravity final-review owner send.

Rule: The owner must be able to force `n` whenever they judge it safe, even if that disturbs a prompt.

Failure: Owner `n` to Grok, or the first owner copy of a restarted Antigravity review, is still refused for a draft or suggestion the owner intended to override.

Smallest correction: Route those owner sends through the same force path as other `remind` calls, keeping only session-identity checks that decide which process receives a review.

### Muse `c00c5d637dc73d00bb093ef2b52a43263f0ee007` — Space probe repeats every poll

Plan claim: Reuse and Scope probes at most once per `nudge` call and leaves a failed probe as `antigravity-composer-not-ready`.

Rule: An automatic Space probe must not keep editing an unchanged owner draft on later polls.

Failure: While a real draft remains, each poll types another Space into that draft.

Smallest correction: Remember the probed composer text and skip another Space until that text changes or the box clears.

### Claude `6bc3aebfd21effa260364f2deb586e9c65313de7` — no window before the run starts

Plan claim: Evidence and Diagnosis says typing into an agent window already works, so no start barrier is needed.

Rule: Coord must allow the owner to type to an agent before it starts the run.

Failure: `startIssue` still runs the initial tick immediately, so JOIN can be typed while the owner is answering a trust or settings prompt.

Smallest correction: Hold automatic JOIN delivery on a fresh start until the owner releases it.

### Claude `6bc3aebfd21effa260364f2deb586e9c65313de7` — `n` still requires an owed action

Plan claim: Proposed Behaviour C makes `n` reach the terminal past screen checks, and D lets `/steer!` send with no owed action; ordinary `n` is not given that same no-action path.

Rule: A forced owner nudge must be sendable whenever the owner asks, including when no action is outstanding.

Failure: The owner presses `n` when the agent has no outstanding action and coord still sends nothing.

Smallest correction: Give `n` the same no-owed-action delivery path as `/steer!`, or document and implement `n` as that forced send.

### Grok `4290c350a0396a8a24cddf7f8b629d02ca07333a` — `n` still requires an owed action

Plan claim: Reuse and Scope says the owner may force `n` whenever an action is outstanding.

Rule: A forced owner nudge must be sendable whenever the owner asks, including when no action is outstanding.

Failure: After an action is accepted, or before any action exists, `n` still sends nothing.

Smallest correction: Deliver forced `n` even when no action is owed.

### Grok `4290c350a0396a8a24cddf7f8b629d02ca07333a` — Space probe can repeat, and Grok `n` stays gated

Plan claim: Reuse and Scope probes whenever an automatic Antigravity composer looks non-empty, and keeps Grok sign-in, trust, and permission blocks on `n`.

Rule: An automatic probe must not keep mutating an unchanged draft, and forced `n` must be available whenever the owner judges it safe.

Failure: A remaining Antigravity draft receives another Space on the next poll; owner `n` to Grok can still be refused.

Smallest correction: Probe a given composer text once until it changes, and let owner `n` use the force path for Grok.

### Antigravity `ecaa4b760f9edbf950e81a13236b4522d285beb1` — optional `--pause`

Plan claim: Reuse and Scope starts paused only when `--pause` is passed, and rejects always pausing because unattended starts should run automatically.

Rule: Coord must allow the owner to type to an agent before the run starts.

Failure: Default `coord start` still prepares and can send JOIN before the owner can answer a startup prompt.

Smallest correction: Hold automatic start delivery until the owner releases it, without requiring a flag the owner must know in advance.

### Antigravity `ecaa4b760f9edbf950e81a13236b4522d285beb1` — forced `n` with no action types `renderNudgeText`

Plan claim: Reuse and Scope, when `ownerReminderMessage` is null, force-delivers `renderNudgeText(runtime.action)` even before the first assignment, including dropped, waiting-peer, missing-action, accepted, and pending-completion agents.

Rule: A forced nudge with no outstanding action must send a defined owner message to a live pane; it must not invent a read-action prompt for a missing or already submitted action file, or type into a dropped agent as if work were owed.

Failure: `n` before JOIN can type `Read and execute your current coordinator action at <path>` when that file does not exist; `n` after acceptance can inject another prompt into an agent that already submitted.

Smallest correction: With no owed action, send only an explicit owner-chosen text, or refuse with a clear message; do not synthesize a missing action prompt.

## Conclusion

None of the five plans is ready to approve as written. Codex, antigravity, and grok leave a default start able to send before the owner types. Codex, muse, claude, and grok still refuse a forced `n` when no action is owed. Muse's `initialCursors` pause omits the fixtures that would break. Codex charges and can hold a failed Space probe. Repeated unguarded Space probes appear in the muse and grok plans. Claude's measured `ESC[90m` hint and one-shot reversible probe are the strongest Antigravity diagnosis, but that plan still omits the pre-run typing window. Revise the selected plan so a fresh start cannot auto-send before the owner can type, forced `n` does not require an outstanding action, and the Space probe cannot charge, hold, or restomp an unchanged draft.
