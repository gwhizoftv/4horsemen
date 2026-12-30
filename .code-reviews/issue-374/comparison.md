## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `d41c6cbc8b4674b662775f7bce0d0f6928335e1a` | 4 | 4 | 4 | 4 | 3 | 4 | 97.5 | 0 | 97.5 | none |
| codex | `f9d30a7975394e8d62ed2e43fd356591032cb6ee` | 4 | 4 | 3 | 4 | 4 | 4 | 96.25 | 0 | 96.25 | none |
| antigravity | `aaa10da4a756a50edef98cf12f0c32abacbfa7ae` | 4 | 4 | 3 | 4 | 3 | 4 | 93.75 | 0 | 93.75 | none |
| grok | `6e9e948803bd934967ceff4e25014eff78c1cb74` | 3 | 4 | 3 | 3 | 3 | 4 | 81.25 | 0 | 81.25 | none |
| muse | `7cbb42966b140701a4e2a7fba40d61f422a4f56f` | 3 | 3 | 4 | 3 | 4 | 4 | 82.5 | 0 | 82.5 | none |

- selected-plan from claude: `cdaa9b2a9cb4cb40753f7e6eca62cd1cdf91be83`

- claude / Correctness / observed: src/runLoop.ts:1337
  Finding: The reviewer guard falls back to reviewSendProblem after the first copy, so steering text is refused not only while the review is unsent but also when its session changed; this keeps generic owner text out of a review session in both states the approved plan names.
- claude / Simplicity / risk: src/runLoop.ts:1314
  Finding: Queued guidance is rewritten (a leading `-` becomes ` -` and a trailing `;` gains a space) before storage, so the text typed into the pane is not byte-identical to the owner's; the change is bounded to those two positions and prevents tmux option/separator parsing, but it is an extra transformation the other implementations do not need.
- codex / Regression / risk: src/tmux.ts:2766
  Finding: On a first final-review send the probe is skipped unless the injection gate's foreground is the vendor process; a reviewer pane whose CLI is reached through a wrapper or renamed launcher would therefore keep refusing on an unknown suggestion even though the pane identity was already proven, narrowing the probe exactly where the restart evidence showed the failure.
- codex / Correctness / observed: src/runLoop.ts:1330
  Finding: A cursor digest that no longer matches action.md sends the owed check to the wake-up path instead of resending, so a file changed after ordering can never be resent under a stale digest; the other implementations check only the action ID and agent.
- antigravity / Regression / risk: src/tmux.ts:2773
  Finding: The probe additionally refuses while a busy indicator is visible, which is stricter than the composer refusal alone; combined with pane-identity re-verification for review panes this is the safest probe, but a pane whose status footer keeps a spinner glyph while idle at the prompt would stay unprobed until the footer changes.
- antigravity / Simplicity / risk: src/cli.ts:1665
  Finding: startIssue gains a standalone option beside paused only to choose which release instruction to print; the behaviour is correct on both forms, but two booleans now encode one three-way presentation choice that the other implementations express with a single options field.
- grok / Correctness / risk: src/tmux.ts:2620
  Finding: The probe helper accepts any ruled box whose first row is not hint-empty, including a multi-row owner draft, so a wrapped draft gets a Space typed into it on the first poll (never a submission, and the per-target map stops repeats); the approved plan only required the empty-first-row exclusion, so this is a bounded widening of keystrokes into drafts.
- grok / Regression / risk: src/tmux.ts:2688
  Finding: Grok owner reminders hard-code an empty prelude and Enter instead of resolveNudgeKeys, discarding any configured Grok submit-key sequence for that vendor; on a terminal profile whose submit is not a plain Enter the reminder would type text without submitting it.
- grok / Simplicity / risk: src/cli.ts:1667
  Finding: startIssue takes positional pause and startForm parameters where the other implementations pass one options value, so a future third start variation needs another positional argument and call sites must keep the order by convention.
- grok / Test quality / observed: test/tmux.test.ts:1942
  Finding: The suggestion test sends only a single-row suggestion before the empty pane, so the multi-row draft probing described above has no test at the boundary where it would type into a draft; the first-review probe is covered separately at test/tmux.test.ts:2762.
- muse / Correctness / observed: src/tmux.ts:2764
  Finding: The probe runs only when the ruled box has exactly one row, so an unknown Antigravity suggestion wrapped onto two rows in a narrow terminal is never Space-tested and delivery stays refused on every poll; the measured SGR 90 hint is fixed separately, but the next unmeasured suggestion style that wraps remains stuck, which the approved plan's wrapped-hint coverage aimed to prevent.
- muse / Coverage / observed: requirement Space probe for an unknown Antigravity suggestion that wraps
  Finding: Because of the same one-row restriction, the wrapped-suggestion case is missing while the single-row suggestion, real draft, 90 hint, wake-up, guidance, Grok and pause requirements are all delivered; this is the one explicit plan behaviour with no corresponding path in the code.
- muse / Test quality / observed: test/tmux.test.ts:1941
  Finding: The new probe tests cover a clearing single-row suggestion and a repeated real draft, but there is no test that a suggestion clearing on a first final-review send proceeds (only the owner-draft Space at the review mock is asserted), so the review-pane probe route could regress without a failing test.
