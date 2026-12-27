## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| codex | `c83974133e6b9ed84d621c2d42e7969954b7b340` | 0 | 2 | 1 | 2 | 3 | 4 | 33.75 | 0 | 33.75 | Correctness, Regression |
| claude | `39cc07169931d69158b00c45a7ad3fb111e1f7aa` | 0 | 3 | 1 | 3 | 3 | 4 | 42.5 | 0 | 42.5 | Correctness, Regression |
| antigravity | `99055d87885f9b829ea7cc78d253cfb95a597423` | 0 | 2 | 2 | 2 | 3 | 4 | 37.5 | 0 | 37.5 | Correctness |

- selected-plan from claude: `7a5146ee71135e6c60b6211d618e74505e278286`

All three pins restored delivery on the reported pane. All three also sent keys into a multiline owner draft. That failure blocks acceptance regardless of score.

I used `node --input-type=module` to load each pinned TypeScript implementation in memory. I called `TmuxController.nudge` with a simulated foreground vendor, controlled captures, a no-op sleep and a reservation counter. “Sent” below means the runner received the keys. No live terminal received input. I also ran each pin's `safetyFixture` through `CoordinatorRunLoop.runTick` with a ready receipt, Stop, a new action and a quiet pane, sampling every 30 seconds through 240 seconds. The action supplied no coordinator check results. These ratings use source inspection and focused reproductions.

On the exact #290 pane each runner received one literal message and Enter for one charge without hook evidence. With hook evidence, each accepted a changed separator around an empty prompt and refused both a spinner above a painted box and a framed permission menu without charging. All three retain the delivery reservation, foreground gate, watchdog and owner reminder paths. The supplied change lists match the same nine approved product, test and documentation paths. All extend existing fixtures and policy documentation without new dependencies, new product files or changes to polling order.

For the divider case, use these six rows with no hook evidence, then repeat with Claude's `❯` in place of `>`. Both outer rules have 80 glyphs. The short rule and the next row each start with two spaces.

```text
────────────────────────────────────────────────────────────────────────────────
>
  ────────────
  do not send
────────────────────────────────────────────────────────────────────────────────
coord lifecycle
```

For the recapture cases, start with an empty ruled Codex box and two indented footer rows, `87% window remaining` and `? for help`. Supply hook evidence and put the complete current message in the box at the final pre-send capture. Separately, start with `Vim: Normal` in the footer and remove it at that capture.

### codex

- codex / Correctness / critical: src/tmux.ts:173
  Finding: Wrapped text must remain inside the draft. The first trimmed divider ends the box early in the six-row case. Both vendors got a paste and submit for one charge over the owner's text.
  Repair: Match the closing rule to the opening column and width before trimming indentation. Keep shorter indented rules as content. Assert zero keys and zero charges for both markers.
- codex / Regression / critical: src/tmux.ts:270
  Finding: Relaxing the footer check must never answer a dialog. Under an empty Codex box, two indented rows reading `87% window remaining` and `Continue? (y/n)` produced a hook-idle paste and Enter for one charge. The question mark is internal and the pattern only matches square brackets. Two rows reading `1. Yes` and `2. No` also received keys.
  Repair: Veto confirmation suffixes and numbered choices before relaxing the footer check. Assert no keys or charge on those panes and retain delivery for `? for help`.
- codex / Coverage / observed: src/runLoop.ts:1560
  Finding: Design 5 requires reminders after one minute and every three minutes thereafter. The static unknown pane produced one journal entry and the first warning at 60 seconds, then none at 240. Each quiet watchdog resend at line 2337 cleared the timer. Alternating the unknown pane with `Verifying your account...` also changed the identity at line 1485 every tick and produced zero warnings in four minutes.
- codex / Test quality / observed: test/runLoop.recovery.test.ts:537
  Finding: The cadence test must exercise a stationary screen. The default fixture adds a changing capture count at test/support/runLoopFixture.ts:104. This keeps the watchdog from observing a quiet minute, so the reminder assertions miss the interaction with resends. The handoff at test/runLoop.recovery.test.ts:498 also orders the next action before the receipt and Stop, leaving the order in plan test 10 untested there.
- codex / Coverage / observed: src/tmux.ts:266
  Finding: The unboxed drift case needs room for two status rows after the input. With a dim Codex suggestion, a braille-only separator and indented `87% window remaining` and `? for help`, the separator counted as a third row. The healthy hook-idle probe stayed blocked without a charge.
- codex / Simplicity / observed: src/tmux.ts:424
  Finding: Pending detection should reuse one interpretation of the capture. It parses the pane for the marker, parses again for the strict tail and slices that result using a separate input parser's length. Vim mode at line 283 repeats the tail work, leaving several places to maintain the same boundary.
- codex / Regression / observed: src/tmux.ts:2168
  Finding: A final capture must still justify the chosen keys. Both recapture cases deferred with zero keys and charges. The session and digest checks at src/runLoop.ts:1526 also let the last hook check reject stale evidence before reservation.

### claude

- claude / Correctness / critical: src/tmux.ts:312
  Finding: The draft guard must cover all wrapped rows. Matching the first trimmed rule dropped both the typed divider and the continuation in the six-row case. Antigravity and Claude each got a paste and submit for one charge.
  Repair: Check the closing rule's original column and width against the opening rule. Keep indented dividers inside the draft and verify zero keys and charges on both vendors.
- claude / Regression / critical: src/tmux.ts:197
  Finding: The hook-idle path must leave menu choices untouched. It blocked `Continue? (y/n)`, but an empty Codex box above indented `1. Yes` and `2. No` rows produced a paste and Enter for one charge. Without a cursor, key name or question mark the choices passed as status text.
  Repair: Recognize numbered option rows in the relaxed dialog guard. Test that this menu costs zero sends and ordinary changed status text still passes.
- claude / Regression / observed: src/tmux.ts:2172
  Finding: Final capture must validate the pending decision and Vim prelude for the current vendor. Only Muse gets the pending comparison. Codex received the full text again over the existing message in the first recapture case and an extra `i` in the second. Changing Claude's boxed current message to empty also sent Escape and Enter with no message. Each case spent one charge.
- claude / Coverage / observed: src/runLoop.ts:1584
  Finding: Design 5 calls for one journal event per action and code and a minute of actual scrape refusals. The warnings came at 60 and 240 seconds for both stable and alternating codes. On the static pane the extra `hook-idle:` event duplicated the ordinary deferral at line 1556. After four minutes in scrollback the first actual scrape refusal warned immediately because line 1578 counts time spent at the gate.
- claude / Test quality / observed: test/tmux.test.ts:1670
  Finding: The wrapped Antigravity case at line 1719 must detect any key beyond Enter. Filtering Escape for every vendor makes Escape plus Enter and Enter alone indistinguishable. The delivery fixture at test/runLoop.recovery.test.ts:631 drops the first transcript row of #290, though the unit test keeps it. The journal assertion at test/runLoop.recovery.test.ts:715 also counts only the warning prefix, so two records for one action and code satisfy the assertion.
- claude / Coverage / observed: src/tmux.ts:226
  Finding: The unboxed drift case needs room for two status rows after the input. With a dim Codex suggestion, a braille-only separator and indented `87% window remaining` and `? for help`, the separator counted as a third row. The healthy hook-idle probe stayed blocked without a charge.
- claude / Simplicity / observed: src/tmux.ts:434
  Finding: Boundary handling should reuse parsed rows. Pending detection splits and strips the raw pane again after finding the strict tail, then translates an index from the blank-preserving rows onto the filtered composer. This duplicates marker and separator handling outside `codexInput`.
- claude / Test quality / observed: test/runLoop.recovery.test.ts:645
  Finding: The handoff consumes ready, observes Stop and a later status render, then orders the next action. This exercises evidence across ordering. The table at test/agentLifecycle.test.ts:329 also isolates first-session identification, later activity and both timings of a stale receipt.

### antigravity

- antigravity / Correctness / critical: src/tmux.ts:211
  Finding: A typed divider must stay in the editable rows. The trimmed divider in the six-row case closed the box before the continuation. Both Antigravity and Claude got a paste and submit over a draft for one charge.
  Repair: Match closing column and width to the opening rule while preserving indentation. Verify refusal without keys or charges on both markers.
- antigravity / Correctness / critical: src/tmux.ts:535
  Finding: A footer ID must never submit a Codex draft. Use `› my private draft`, a blank row, then indented `87% window remaining · <current UUID>` and `? for shortcuts`. Removing just the recognized last row breaks the length equality at line 538. The retained status ID caused Enter alone and one charge both with and without idle evidence.
  Repair: Bound unboxed ID matching at the earlier of the separator and the known footer even when only part of the footer matches. Keep the full draft check. Assert zero keys and charges for the mixed footer in both modes.
- antigravity / Correctness / critical: src/tmux.ts:237
  Finding: Live turn chrome must block even without a box. On three rows `Gemini`, `>`, `Thinking…`, the spinner check stopped before the marker. This sent a paste and Enter for one charge without hooks. Replacing the last row with `⣷ Reading file...` did the same.
  Repair: Use the last 16 rows of the pane when no box exists, preserving exclusions for examples. Test both readiness and delivery with live rows below the marker.
- antigravity / Correctness / critical: src/tmux.ts:262
  Finding: The legacy prompt must reject an indented continuation. Under `Gemini`, indenting both `>` and `my continuation` by two spaces bypassed the relative indentation check. The runner received text and Enter for one charge without hooks.
  Repair: Reject an indented next row even when the prompt itself is indented. Assert a zero-charge refusal.
- antigravity / Regression / observed: src/tmux.ts:2336
  Finding: A changed final capture must invalidate stale keys. Muse and boxed Claude have a pending check, but Codex received a duplicate paste in the first recapture case and an extra `i` in the second. Each spent one charge. With Claude's changed marker between `=====` rules and the current ID only in the status row, lines 542 and 2317 also selected Escape and Enter without any message.
- antigravity / Coverage / observed: src/runLoop.ts:1608
  Finding: Design 5 requires sustained refusal, three-minute repeats and one event per action and code. The static pane warned at 60 and 240 seconds, but the extra event at line 1621 duplicated the ordinary deferral at line 1568. Alternating an unknown screen and verification every 30 seconds replaced the last code each time, yielding seven warnings in four minutes. After four minutes in scrollback the very first scrape refusal already warned.
- antigravity / Test quality / observed: test/runLoop.recovery.test.ts:660
  Finding: Plan test 10 requires Stop and the status render before ordering the next action. This test orders it before either event or consumption of ready. It misses evidence loss at that transition. Lines 808–811 also count only `hook-idle-refusal:` events, so they accept a second deferral for the same action and code.
- antigravity / Simplicity / observed: src/tmux.ts:311
  Finding: The input boundary should be expressed once. The raw row mapping and repeated filtering create parallel composer, pending and footer arrays alongside the strict parser. Readers must track which arrays preserve blank rows and which use trimmed coordinates to follow one pending decision.
- antigravity / Test quality / observed: test/tmux.test.ts:2073
  Finding: The drift tests assert exact keys and reservation counts in both evidence states, including a dim placeholder, a dotted blank row and two changed footer rows. I reproduced delivery with evidence on that pane. The numbered menu and parenthesized confirmation both blocked without charge.
