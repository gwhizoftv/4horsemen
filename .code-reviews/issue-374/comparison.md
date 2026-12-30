## Comparison

Bound implementation pins: claude `d41c6cbc8b4674b662775f7bce0d0f6928335e1a`, codex `f9d30a7975394e8d62ed2e43fd356591032cb6ee`, antigravity `aaa10da4a756a50edef98cf12f0c32abacbfa7ae`, grok `6e9e948803bd934967ceff4e25014eff78c1cb74`, muse `7cbb42966b140701a4e2a7fba40d61f422a4f56f`.

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `d41c6cbc8b4674b662775f7bce0d0f6928335e1a` | 4 | 4 | 4 | 4 | 4 | 4 | 100 | 0 | 100 | none |
| codex | `f9d30a7975394e8d62ed2e43fd356591032cb6ee` | 3 | 4 | 4 | 4 | 4 | 4 | 91.25 | 0 | 91.25 | none |
| antigravity | `aaa10da4a756a50edef98cf12f0c32abacbfa7ae` | 4 | 4 | 4 | 4 | 4 | 4 | 100 | 0 | 100 | none |
| grok | `6e9e948803bd934967ceff4e25014eff78c1cb74` | 4 | 4 | 4 | 4 | 4 | 4 | 100 | 0 | 100 | none |
| muse | `7cbb42966b140701a4e2a7fba40d61f422a4f56f` | 2 | 3 | 3 | 3 | 3 | 4 | 67.5 | 0 | 67.5 | none |

- selected-plan from claude: `cdaa9b2a9cb4cb40753f7e6eca62cd1cdf91be83`

Issue #374 asks coord to stop treating Antigravity's startup suggestion as unreadiness, let the owner type before the first send, and let the owner force `n` or `/steer` even when that can disturb a prompt. The selected plan adds SGR 90 hint recognition, one uncharged Space probe, a wake-up when no action is owed, `/steer!`, first-review owner copy through `remind`, and opt-in `--pause`. Implementations were judged by reading the bound worktrees. Their own test files were not run. One shared check was written and run against every pin.

- claude / Correctness / observed: repro same fake-terminal nudge on every pin: measured SGR 90 hint sent with no Space; single-line and multiline first-row drafts each received one Space and no charge; empty first row sent no key
  Finding: `src/tmux.ts:155` records SGR 90 as the Antigravity placeholder, and `src/tmux.ts:2761` probes unknown boxed text with one Space. `src/runLoop.ts:1400` sends the owed action or `WAKE_UP_TEXT` through `remind`, including the first review copy.
- claude / Coverage / observed: test/cli.test.ts:283
  Finding: fresh `--pause` starts hold the first tick, and `test/runLoop.decisions.test.ts:1491` refuses wake-up and guidance to an unsent reviewer while the other agent still receives both.
- codex / Correctness / observed: src/tmux.ts:2644
  Finding: `remind` presses Space when Grok awaits focus, then evaluates `grokComposerHolds` on the pre-focus capture. The rule is that Enter alone is used only when the focused composer already holds this exact text. After Space the stale unfocused screen cannot match, so a waiting identical reminder is typed again instead of submitted.
- codex / Coverage / observed: test/runLoop.decisions.test.ts:1464
  Finding: the unused-reviewer test requests both a wake-up and guidance for every agent and checks that the other reminders still send. The 90 hint, Space probe, `--pause`, and `/steer!` paths are present in the bound tests.
- antigravity / Correctness / observed: repro same fake-terminal nudge: SGR 90 hint sent with no Space; multiline first-row draft received one Space
  Finding: `src/tmux.ts:154` accepts the 90 hint, and `src/tmux.ts:2765` probes unknown Antigravity text once per trimmed draft. `src/runLoop.ts:1417` delivers the first owner review copy through `remind`.
- antigravity / Test quality / observed: test/runLoop.decisions.test.ts:1494
  Finding: the unsent-review case covers both wake-up and `/steer!`, and still delivers to the other selected agent, which would catch a session-using generic send.
- grok / Correctness / observed: src/tmux.ts:2620
  Finding: `probeAntigravitySuggestion` sends one guarded Space only for Antigravity `antigravity-composer-not-ready` with a non-empty first row, remembers trimmed text, and does not reserve a send. The shared check recorded the same 90-hint, draft, and empty-first-row results as claude and antigravity.
- grok / Coverage / observed: test/tmux.test.ts:1928
  Finding: the bound tests cover the measured 90 hint, one Space on unknown text, wake-up journal kinds, `/steer!`, `--pause`, and refusal of wake-up or steering while the reviewer's first copy is unsent.
- muse / Correctness / observed: src/tmux.ts:2764
  Finding: the Space probe returns without a key unless `box.rows.length === 1`. The plan requires a probe whenever the first row is not empty. A draft that starts on the first row and continues below therefore gets no Space. The shared check observed `multilineDraft.keys: []` on this pin and `["Space"]` on the other four.
- muse / Correctness / observed: src/runLoop.ts:1379
  Finding: after the unsent-review skip, wake-up and `/steer!` call `remind` with no review pane and without `reviewSendProblem` or `reviewTerminalProblem`. The plan requires those session checks once the review has been sent. Generic owner text can then reach a replaced or unconfirmed review terminal.
- muse / Coverage / observed: test/runLoop.decisions.test.ts:1488
  Finding: the unsent-review test covers steering only. It does not assert a wake-up refusal or delivery to another selected agent.
- muse / Regression / risk: src/runLoop.ts:1380
  Finding: generic owner text after `firstSend` skips the review pane identity passed to `remind`, so a later wake-up can type without the launch token check that automatic review sends still use.
- muse / Test quality / observed: test/tmux.test.ts:1933
  Finding: the older-digest case still expects no Space, while single-line drafts expect one Space. That matches the single-row probe limit and would not catch the missing multiline probe.
- muse / Simplicity / observed: src/runLoop.ts:1365
  Finding: wake-up and guidance take a separate early-return path from the owed-action reminder, duplicating journal and delivery handling instead of sharing the existing owner-send path.
