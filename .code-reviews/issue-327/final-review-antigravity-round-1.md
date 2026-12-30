Action: 838ce39c-252c-4deb-9f18-484c44c77883
Round: 1
Input set hash: a64b23c115f35447037c527d8391c0a8f196a5b0f9b94a446aa34ccf5f22bba4
Reviewed commit: 22840c99e5da7d43b9da046fc362fd7decd60bc3

## Findings

### stale-ready-suppresses-stopped
Severity: blocking
Location: src/ownerAttention.ts:83
Rule: A ready receipt may only suppress reread pickup as a turn handoff when it belongs to the current session and the current or immediately preceding accepted action, and the turn ended normally rather than in a failure, interrupt, or a later turn after a prompt.
Failure: `entry.ready` is only cleared in `markActionInjected` (`src/agentLifecycle.ts:403`), never on `orderAgentAction`, session replacement (`sessionChanged`), `prompt-submitted`, or `failed`. Checking `const handoff = !!entry?.ready && ended` therefore forces `pickedUp` and `stopped` to false in three cases: (1) in `delivery: "pull"`, a `ready` receipt from `R1.join` persists across the rest of the issue, so any later step picked up by rereading that ends in `Stop` or `StopFailure` (`billing_error`, `authentication_failed`, `invalid_request` context overflow, `server_error`, or throttled `rate_limit`) reports `status: "not started"` (omitted from the header, `(?)` title, and gray icon) instead of `stopped` / `stopped: <reason>`, and a confirmed `usage-window` `StopFailure` reports `status: "out-of-allowance"` instead of `status: "stopped"` with `reason: "usage limit"`; (2) after a `SessionStart` replacement, the retired session's `entry.ready` survives even though `idleEvidence.readyAt` is cleared, so the new session rereading an unsent step and stopping reports `not started` instead of `stopped`; (3) if the current session wrote `ready` for the prior step (or a late `ready` after a failed check), then received a plain `UserPromptSubmit`, ran tools on the unsent step, and hit `StopFailure` (e.g. `billing_error`), `handoff` still suppresses `stopped: billing` to `not started`. Smallest test: create an unsent `R4.implement` order (`delivery: "ordered"`) where `entry.ready` holds an earlier action's receipt (or a receipt recorded before a `SessionStart` session change, or before `UserPromptSubmit` + `PostToolUse` + `StopFailure("billing_error")`), observe `PostToolUse` then `Stop`/`StopFailure` after `orderedAt`, and assert `projectOwner(...)` returns `status: "stopped"` (with `reason: "billing"` on `StopFailure`); currently it returns `status: "not started"`.

### no-data-usage-limit-mismatch
Severity: blocking
Location: src/ownerAttention.ts:107
Rule: `projectOwner` must keep `status` and `reasons` consistent: when it returns `status: "no data"` (unreadable issue state, missing cursor, or an agent outside `activeRoster`), `reasons` must not include `"out-of-allowance"` — or if an on-screen limit alert should survive unreadable issue state like `gone` and `blocked-permission`, `status` must be `"stopped"` with `reason: "usage limit"` instead of `"no data"`.
Failure: Line 107 pushes `"out-of-allowance"` into `reasons` whenever `live?.exhausted && !live.busy`, before line 128 returns `result("no data")` for `!evidence || !cursor || !evidence.cursors.activeRoster.includes(id)`. Calling `projectOwner("claude", ownerPaneFacts("Usage limit reached\n❯ \n", "claude"), null)` (produced by `ownerSnapshot` when `cursors.json` cannot be read) or calling it for an agent missing from `cursors.agents` or `cursors.activeRoster` returns `{ status: "no data", reason: null, reasons: ["out-of-allowance"] }`, regressing the baseline where `status` and `reasons` matched. In `templates/xterm/client.js:256-269`, non-empty `reasons` causes the page to render the tab chip as `"no data"` with `.urgent` alert styling, drop `"claude · no data"` from notices, increment the urgent attention count, list `"claude · usage limit"` in the header, and fire a browser notification while the tab reads `"no data"`. Smallest test: call `projectOwner("claude", ownerPaneFacts("Usage limit reached\n❯ \n", "claude"), null)` and again with `cursors.activeRoster = ["codex"]`; assert that whenever `status === "no data"`, `reasons` does not contain `"out-of-allowance"` (or `status` is `"stopped"` with `reason: "usage limit"`).

### limit-over-emoji-warning
Severity: minor
Location: src/tmux.ts:770
Rule: `LIMIT_OVER` should allow the optional emoji variation selector `\ufe0f?` after `⚠`, matching `LIMIT_LINES` (line 764) and `trust` (line 789), so a reset line prefixed with `⚠️` clears an earlier usage-limit banner.
Failure: `LIMIT_OVER` uses `[⎿⚠■\u2800-\u28ff]\s*` without `\ufe0f?`, so `ownerPaneFacts("Usage limit reached\n⚠️ Usage limit reset · continuing automatically\n❯ ", "claude").exhausted` stays `true` instead of returning `false`.

### followup-heading-pass
Severity: minor
Location: src/issueReport.ts:68
Rule: The page heading should show `(pass N)` only for steps that repeat, not for single-run steps that carry a prior step's round number on `issueCursor`.
Failure: When revision consensus hits `maxRevisionRounds`, `src/machine.ts:387` advances to `R6.follow-up` with `issueCursor.round = 3` (the revision limit), and `roundForStep("R6.follow-up", 3)` returns `3`. `roundHeading({ completed: false, issueCursor: { stepId: "R6.follow-up", gateId: "gate-6-consensus", round: 3 } })` therefore returns `"Round 6: filing follow-up issues (pass 3)"` on the only follow-up step.

## Verdict

Outcome: blockers found
Two blocking bugs in `src/ownerAttention.ts` need fixes: an unbounded `handoff` check on `entry.ready` hides genuine `stopped` states and failure reasons on unsent/reread steps (including `delivery: "pull"`, replaced sessions, and `StopFailure` after a prior `ready`), and pushing `"out-of-allowance"` before the `no data` return produces a contradictory `{ status: "no data", reasons: ["out-of-allowance"] }` sample that renders urgent `"no data"` alongside a `"usage limit"` alert in the browser UI.
