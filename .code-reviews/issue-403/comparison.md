# Implementation comparison for issue 403

## Comparison

All three remove the footer allowlists, capture tmux's cursor with the screen, and read Codex's Vim mode and Grok's focus from it. They differ in edge cases.

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| antigravity | `82391a48310d4535eaedab028918dc2cc1c8714d` | 3 | 4 | 3 | 3 | 3 | 3 | 80 | 0 | 80 | none |
| claude | `ca4e8cf0ba295be5569d08c54af87d8da26f024e` | 3 | 4 | 3 | 3 | 4 | 3 | 82.5 | 0 | 82.5 | none |
| codex | `8a5cb98a1aa5e789bc679ab3882d53a9a2404d90` | 2 | 4 | 2 | 3 | 4 | 4 | 71.25 | 0 | 71.25 | none |

- selected-plan from claude: `c944825e7615f9a405ddc68629f98ca493dbc654`
- approved-amendment-request from codex: `c4793cc9391239757dac3bcb65fb54a268807ad6`
- amendment-approval from codex: `b4e3938ba6a8280b48b36e4784c899f717883d27`
- amendment-approval from claude: `b4e3938ba6a8280b48b36e4784c899f717883d27`
- amendment-approval from antigravity: `b4e3938ba6a8280b48b36e4784c899f717883d27`

### antigravity

- antigravity / Correctness / observed: src/tmux.ts:629
  Finding: A dialog below Grok's box must stop both text and Enter. The divider is removed below the box only if the sidebar cell is blank or has the same string length as on the box's top row. Beside a sidebar row with wide characters (`  日本語 › s … │ 1. Yes`) it stays, so the numbered-choice pattern, which needs the start of the row, misses. My probe got the message and Enter; the base refused.
- antigravity / Regression / observed: src/tmux.ts:806
  Finding: Sends that worked before must keep working during a Claude turn. Claude's own `esc to interrupt` hint below the box matches the key-instruction pattern, so the send is refused until the hint goes. The base sent it.
- antigravity / Regression / risk: src/tmux.ts:611
  Finding: The plan limits the cursor veto to Codex, Muse, Copilot and Grok. This also applies it to Antigravity. An idle box with a hidden cursor got `antigravity-no-prompt`; the base sent. The issue measured a visible cursor when idle, but nothing during turns, so the live impact is unproven.
- antigravity / Test quality / observed: test/tmux.test.ts:4829
  Finding: Sidebar tests should catch a hidden dialog. This block covers a full-width dialog that contains a bar, which the other two suites lack, but no case puts a dialog beside wide-character sidebar text, so the defect above passes. No case sends over Claude's turn hint either.
- antigravity / Simplicity / observed: src/tmux.ts:611
  Finding: One rule should have one definition. The same cursor-in-box expression is repeated at lines 611, 716, 805, 854, 1662 and 1747, so a later fix can miss one. Line 3129 also tests `(!tested || box !== null)` straight after `box !== null`. The source adds 415 lines and removes 272.
- antigravity / Scope / observed: src/tmux.ts:761
  Finding: The plan leaves Claude's usage-limit check alone. This change trims trailing blank rows first, which widens what its 12-row window reaches. The effect is small.
- antigravity / Coverage / observed: test/tmux.test.ts:4620
  Finding: Strength: every planned agent change is present, with hidden and three-row status cases for all six agents and restart cases at lines 2808 to 2816.

### claude

- claude / Correctness / observed: src/tmux.ts:548
  Finding: The same rule is broken in the same way as in Antigravity's. Dividers are recognized by the string positions seen on the box's rows, so a numbered dialog beside a wide-character sidebar row below the box is missed. My probe got the message and Enter; the base refused. Comparing display columns, or also testing the text after the divider, would fix it.
- claude / Regression / risk: src/tmux.ts:1503
  Finding: Escape must not reach a running Claude turn. With `editorMode: "vim"`, a turn shown only by `esc to interrupt` below the box gets `Escape`, `i`, the message, `Escape`, `Enter`. The other two refuse it. The base also sent an Escape before Enter here, but this one is sent before insert mode is entered. A status row above the box still blocks, so it needs a screen without one.
- claude / Test quality / observed: test/tmux.test.ts:1733
  Finding: Sidebar dialog tests use blank sidebar cells beside the dialog, so they pass despite the defect above. There is also no case for a full-width dialog containing a bar, although the code handles it.
- claude / Scope / observed: src/tmux.ts:293
  Finding: The approved dialog rule blocks key instructions wherever the cursor is. This exempts Claude's `esc to interrupt` hint in ordinary delivery, which the plan does not mention. It preserves the base's mid-turn sends, but it is a departure that needed stating.
- claude / Simplicity / observed: src/tmux.ts:293
  Finding: Strength: one dialog function and one cursor helper serve every agent, and the source shrinks slightly (264 lines added, 270 removed).

### codex

- codex / Correctness / observed: src/tmux.ts:518
  Finding: A dialog below Grok's box must stop both keys. Every row is cut at its first `│`, including full-width rows below the box, so `Press Enter to confirm │ details` is read as `details`. My probe got the message and Enter; the base and the other two refused. It does handle the wide-character case that the other two miss.
- codex / Correctness / observed: src/tmux.ts:3075
  Finding: The plan blocks explicit confirmations below Claude's input in ordinary delivery. This checks them only when there is a closed box. An unboxed prompt with `Enter to confirm` below it got the message, Escape and Enter. The base did too, so the planned protection is missing; the other two refuse.
- codex / Regression / observed: src/tmux.ts:3056
  Finding: The plan keeps Codex's mid-turn queue and lets an idle prompt receive its message. A new check refuses when any of the eight rows above the input contains `esc to interrupt`, unless that row is the `Working (` form. An idle Codex whose last answer quotes those words is refused on every poll until the text scrolls away or the owner presses `n`. A turn shown as `Reviewing parser (… esc to interrupt)` no longer queues. The base sent both.
- codex / Regression / observed: src/tmux.ts:3075
  Finding: Claude's `esc to interrupt` hint below its box refuses a mid-turn send that the base made, as in Antigravity's.
- codex / Test quality / observed: test/tmux.test.ts:1962
  Finding: Tests should cover the planned focus and sidebar cases. This one moves the cursor outside the input but never hides it for Codex, Muse or Copilot. No case has a bar in a full-width dialog, a confirmation below an unboxed Claude prompt, or an idle answer that quotes the interrupt hint, so all three defects above pass.
- codex / Simplicity / observed: src/tmux.ts:331
  Finding: Strength: the smallest source change (178 lines added, 239 removed), with one small cursor helper.

### Shared results

These held for all three in my probes:

- Custom three-row status areas were sent over for Claude, Codex and Muse, and a custom status row under Grok's sidebar.
- Copilot's built-in footer and its Vim-prefixed footer were sent over.
- Claude's `❯ main` row was accepted with the cursor in the box.
- A Codex cursor outside its box blocked the send.
- **Shared limit:** a pending Codex message above a row reading `tab to queue message` no longer gets Enter; the base sent it. I have not confirmed that current Codex shows that wording there, so no score depends on it.

### Evidence and limits

- I read the three source changes against the plan, and the added tests. I ran no implementation's test files for this comparison, and the action lists no recorded results.
- The probe was one script of scripted screens, run against the base and the three pins through `TmuxController.nudge`. It proves what the code does with those screens, not that a live CLI draws them.
- One of the three implementations is mine. I applied the same probes to it, and its sidebar defect was found that way.
