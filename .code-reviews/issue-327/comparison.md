## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| antigravity | `d02da874daa6fce6004ab78f47c89955355bf359` | 2 | 3 | 3 | 3 | 3 | 4 | 67.5 | 0 | 67.5 | none |
| codex | `76a9b0ead5f77f5c3d45d82a2bdbb49c1cb71e56` | 2 | 4 | 4 | 3 | 4 | 4 | 78.75 | 0 | 78.75 | none |
| claude | `77cc4e12d884513020bc1d1168123913facb1c13` | 2 | 4 | 4 | 3 | 4 | 4 | 78.75 | 0 | 78.75 | none |

- selected-plan from claude: `81d977f096138449424253a87cb09cb3f7910348`

### Evidence and scope

I checked issue #327 and the selected plan against the three worktrees. Each HEAD matched its pin. All three limit product edits to the same 12 approved files, reuse the existing receipt reader, lifecycle records, pane observer, report names and browser fixtures, and update the driver guide. None adds a dependency, polling loop or test entry point. There is no check proposal or coordinator check result in this action. I read the tests without running any candidate test files or suites.

I ran small Node checks against the three sets of source files in memory. I fed the same events through the lifecycle reducer and owner projection and the same terminal tails through the pane observer. I also loaded each browser client in headless Chromium with local xterm, a simulated status feed and a 16 px monospace font. At 1280×800 and 900×800, the long final-fix heading with pass 12 fit on one line in all three. Each retained the original 55 px header and 35 terminal rows. All three produced the 16 step labels and the expected second-pass plan revision heading.

I counted incorrect states and alerts under correctness. Coverage measures whether the requested mechanisms are present. The regression assessment concerns changes to existing behavior outside the display. Test quality reflects the assertions I could inspect. Missing suite results give no evidence of a pass.

### Antigravity

- antigravity / Correctness / observed: src/tmux.ts:773-780
  Finding: A newer running spinner must retire an old limit banner. After `Usage limit reached`, both `✻ Thinking… (45s)` and `✻ Reading (3s · esc to interrupt)` left a working Claude session at `stopped: usage limit` with an alert. The output boundary handles braille frames but misses these forms from test/tmux.test.ts:1399 and 2124.
- antigravity / Correctness / observed: src/ownerAttention.ts:178-197
  Finding: A fresh StopFailure of the same class after a retry must still explain the ending. I sent Claude an Opus rate-limit failure, an ordinary prompt and the same failure again without turn IDs. The reducer retained the first observation time at src/agentLifecycle.ts:546. The second failure produced bare `stopped` and lost the usage alert. An ordinary Stop on the retry correctly gave no reason.
- antigravity / Correctness / observed: src/ownerAttention.ts:196-223
  Finding: Verification must hide a still-supported limit without clearing the notification episode. With a current ready receipt and a current Opus failure, no hold and an idle pane, I got `checking` with `out-of-allowance` in `cleared`. The finished check discards the failure before the clearing decision. The client then forgets the episode at templates/xterm/client.js:268.
- antigravity / Correctness / observed: templates/xterm/client.js:205
  Finding: The gray question icon must end when the data problem resolves. I delivered an unavailable sample followed by a valid finished report. The heading recovered and the list cleared, but the gray icon remained at both widths because the report returns before the icon update.
- antigravity / Correctness / observed: src/ownerAttention.ts:286-294
  Finding: A current submission after a quiet report proves progress while it waits for inspection. For a hookless Grok order with a recorded wait, an unchanged watch and a newer valid submission represented by `queued: true`, the projection still returned `quiet`. It keeps the agent in the problem list until another observation or verification.
- antigravity / Coverage / observed: src/agentLifecycle.ts:591-599
  Finding: The plan excludes sessionless callbacks from the activity timestamp even before first identification. An anonymous PreToolUse against the initial entry wrote its time. The projection does guard against displaying that time while unbound, and first identification clears it.
- antigravity / Regression / observed: src/agentLifecycle.ts:634-635
  Finding: Identifying a session for the first time must preserve an open tool count unless a turn or process ended. A PreToolUse before identification followed by the first identified UserPromptSubmit took pending from one to zero without a matching end. That removes the active-call safeguard in src/runLoop.ts:2937 when the next watchdog sample is unchanged.
- antigravity / Simplicity / risk: src/ownerAttention.ts:72-97
  Finding: Confirmed usage windows need the same expiry rule for holds and failures. Two helpers repeat the deadline, active-window and reset checks. Changing just one would let an expired limit reappear as the source switches from hook to hold.
- antigravity / Test quality / observed: test/xtermDaemon.test.ts:1439-1440
  Finding: The time assertions should distinguish the viewer's reset time from malformed output. Both patterns accepted `undefined` in place of the time in a direct pattern check. The surrounding notification counts do exercise a limit disappearing during verification and returning.
- antigravity / Correctness / observed: src/agentLifecycle.ts:595
  Finding: An anonymous callback must not undo an identified turn end. After a tool, Stop and status render in the Antigravity session, my anonymous PostInvocation left the tab stopped. The guard preserves the retained ending. The custom mailbox cases in test/ownerAttention.test.ts:289-340 also cover stale, malformed, wrong-mode and wrong-action markers.

### Codex

- codex / Correctness / observed: src/tmux.ts:782-793
  Finding: New Claude output must supersede an old limit. A prior banner above either `✻ Thinking… (45s)` or `✻ Reading (3s · esc to interrupt)` still raised a usage alert and showed a stop despite fresh tool activity. The scan stops on a braille spinner or assistant bullet but skips both of these running rows.
- codex / Correctness / observed: src/agentLifecycle.ts:591-594
  Finding: An anonymous tool callback cannot establish that a stopped session resumed. I replayed an identified Antigravity invocation, Stop, status-line render, then PostInvocation without a session ID. Clearing `turnEndedAt` erased the remaining stop evidence. The unchanged pre-stop tool time then produced `working` at src/ownerAttention.ts:95.
- codex / Correctness / observed: src/ownerAttention.ts:74-93
  Finding: A new StopFailure on an owner retry must be distinguished from a later normal Stop. Two Opus rate-limit failures separated by an ordinary prompt, with no turn IDs, retained the first failure time at src/agentLifecycle.ts:546. Requiring equality with the latest ending dropped the second usage reason and alert. I got bare `stopped` for both retry outcomes.
- codex / Correctness / observed: src/ownerAttention.ts:154-156
  Finding: An agent that has answered its order should show the step alone while the marker awaits inspection. For an ordered Grok step without tool hooks with `queued: true`, I saw `assigned` normally but `quiet` with an earlier watchdog wait and `on hold` during an issue pause. Neither case still needs delivery.
- codex / Test quality / observed: test/xtermDaemon.test.ts:317-321
  Finding: Reset text must contain the provider's time in the viewer's locale, with a date on another day. The two patterns accept `resets undefined` and a bare time for another day. That leaves a formatting regression undetected even though the tests verify the episode count.
- codex / Coverage / observed: src/ownerAttention.ts:42-49
  Finding: A queued receipt can prevent a false stop only when it matches the order. The snapshot uses the stored mailbox and the shared bounded reader, checks age, mode and response identity, and keeps `checking` specific to verification. The snapshot test at test/ownerAttention.test.ts:105-139 exercises both modes and a pre-order SHA.
- codex / Correctness / observed: src/ownerAttention.ts:112-137
  Finding: With a verifying cursor, ready receipt and current model limit, my check returned `checking` without an alert or a clearance. The browser also removed the stale gray icon on completion at templates/xterm/client.js:200. Separating turn evidence from alert collection keeps the display logic independent of delivery.

### Claude

- claude / Correctness / observed: src/tmux.ts:770
  Finding: A running Claude spinner must retire a previous limit even when the row uses a timer without an ellipsis. The scan correctly retired the banner for `✻ Thinking… (45s)`, but `✻ Reading (3s · esc to interrupt)` and `✽ Reading files (12s · 1.2k tokens)` still produced a stopped usage alert. Both running forms appear in test/tmux.test.ts:2124 and 2649. A completed `✻ Baked for 41s` row should continue to preserve the banner.
- claude / Correctness / observed: src/agentLifecycle.ts:591-595
  Finding: Only attributable progress can undo an identified stop. An Antigravity invocation followed by Stop, status-line and a sessionless PostInvocation changed `stopped` to `working` in my replay. The anonymous event preserved the tool clock but deleted the retained ending, so src/ownerAttention.ts:78-80 lost the boundary.
- claude / Correctness / observed: src/ownerAttention.ts:134-141
  Finding: A current queued submission should show the step alone while it awaits inspection. For an ordered Grok step with no tool hooks or injection and `queued` true, I got `not started`. The same queued order returned `quiet` with an earlier watchdog wait and `on hold` during an issue pause. Line 126 excludes a queued stop, but the later fallbacks ignore the receipt.
- claude / Correctness / observed: templates/xterm/client.js:202
  Finding: Once a valid report replaces unavailable state, the gray question icon should disappear. The unavailable-to-finished transition restored the heading and cleared the list but left the old icon on both browser widths. The report returns before the icon assignment at line 278.
- claude / Test quality / observed: test/xtermDaemon.test.ts:391-395
  Finding: The reset assertions need to accept the viewer's locale. Under `LC_ALL=fi_FI.UTF-8`, Node formatted a valid time as `5.14` and the colon-only pattern rejected it. The date assertion has the same dependency. The reason table at test/ownerAttention.test.ts:403-414 also omits the below-limit telemetry case that should give `rate limited`.
- claude / Correctness / observed: src/ownerAttention.ts:90-98
  Finding: The retry replay preserved the Opus reason and usage alert on a second StopFailure without turn IDs, then gave bare `stopped` for a normal Stop. Using the current failure event time accounts for lifecycle deduplication. The focused replay at test/ownerAttention.test.ts:416-422 exercises this distinction with a server error.
- claude / Scope / observed: src/ownerAttention.ts:145-155
  Finding: The queue check uses the existing completion parser with a bounded receipt from the stored mailbox. The implementation keeps delivery and watchdog accounting intact, and test/ownerAttention.test.ts:334-367 exercises the snapshot with a custom mailbox, owner typing and unreadable state.
