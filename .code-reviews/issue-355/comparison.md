# Issue 355 implementation comparison

## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `e0bc0857212844b67de85b223a687a37840f0818` | 3 | 3 | 3 | 3 | 4 | 4 | 78.75 | 0 | 78.75 | none |
| antigravity | `6cfb2787ef4bfef0ca7e00ab6b407c65f7a036f2` | 3 | 3 | 3 | 3 | 3 | 4 | 76.25 | 0 | 76.25 | none |
| codex | `1358c3ccffe8ee39f8678af69e6fc6a4aa892913` | 3 | 4 | 3 | 3 | 4 | 4 | 83.75 | 0 | 83.75 | none |

- selected-plan from claude: `40f677ae6e642f2e2f33ad253b72842bc0b7122e`

**How this was checked.** I read all three source, test and documentation changes. I then ran the same scripted screens against each pin's `src/tmux.ts` and against the original source, in a scratch copy, calling `restartPane` and `nudge` with a fake tmux. I did not run any implementation's own tests. The coordinator lists no check results for these pins, so test results are missing here, not passing. Nothing was tried on a live CLI.

**What all three get right on those screens**

- The issue's screen restarts, as do rows ending in `?` and branches such as `fix-enter-key`. Common key hints, `Do you want to proceed?` and `Overwrite` above `Cancel` still block.
- One Space clears an unknown suggestion for Claude, Codex, Muse and Grok, and the message is then sent once. A draft gets one Space across two polls and is never submitted, even if it gains the full message during the test.
- Grok's leading space is accepted only in the delivery whose Space cleared the suggestion.
- The wait quotes drafts, dialog rows, and trust, usage and account-check rows, with a token masked. A running turn stays unquoted.

**What all three miss**

- `Continue?` above `Yes   No` on one row restarts Claude. The original source waited. The plan does not list this layout.
- A status row such as `enter: 4 files` still blocks.

### claude

- claude / Correctness / observed: src/tmux.ts:1447
  Finding: An input that shows only the vendor's own hint must count as empty. This line requires a single row, so when Space clears a Muse suggestion to the usual hint wrapped over two rows, as in a narrow pane, that delivery is refused as `muse-composer-not-ready`. The next poll sends. The other two send at once.
- claude / Correctness / observed: src/tmux.ts:1438
  Finding: Coord must not press a key in a menu. The first-row check has no rule for a bare answer, so a scripted Codex menu with `› Yes` above `No` and a known footer gets a Space. Codex's version sends nothing there.
- claude / Coverage / observed: src/tmux.ts:1373
  Finding: The wait must quote the blocking row. With a Codex prompt whose first row is blank, a blank row, then `lower text`, the reason is only "its prompt is not provably empty, or a dialog is open". Codex's version quotes `lower text`.
- claude / Regression / observed: src/tmux.ts:274
  Finding: Dialog rows that blocked a restart before must still block. `press` is followed only by `any`, `space`, `tab` or a key name here, so `Press y to accept` and `Press ctrl+c to cancel` below Claude's box now restart it, as does `↓/↑ to move`. The original source waited at all three. Antigravity's version still does.
- claude / Regression / observed: src/tmux.ts:280
  Finding: Strength. The answer rule accepts text after the answer and any bullet, so `Continue?` above `Yes, continue` and `No, go back`, and `Save?` above `○ Cancel`, still block. The cost is that a status row such as `· No, still going` below a question also blocks.
- claude / Test quality / risk: test/tmux.test.ts:2761
  Finding: The tests should fail if a running turn's timer reaches the wait message, because the plan keeps that message fixed. The running-turn cases check only that the restart is deferred, and the quote table at line 2776 has no such case, so quoting the timer would pass.
- claude / Test quality / observed: test/tmux.test.ts:1997
  Finding: Strength. The tests cover a dialog that opens after Space cleared the prompt, and compare complete wait messages, including a token masked across the 40-character cut.

### antigravity

- antigravity / Correctness / observed: src/tmux.ts:275
  Finding: Ordinary status text must not block a restart. The lookahead excludes only word characters and `-`, so a status line starting with a branch such as `approve/login-flow` or `allow/cors-fix` still defers the restart on every poll, and also stops the Space test. Claude's version restarts and tests there.
- antigravity / Correctness / observed: src/tmux.ts:1510
  Finding: Coord must not press a key in a menu. The same scripted Codex menu with `› Yes` above `No` and a known footer gets a Space, because this line has no rule for a bare answer.
- antigravity / Coverage / observed: src/tmux.ts:1447
  Finding: The plan appends the blocking row to `antigravity-no-prompt`. This branch looks only for dialog rows, so `> my draft` above an unknown row is deferred with the code alone. The other two quote the draft. It also leaves out the Codex `lower text` row described for claude.
- antigravity / Regression / observed: src/tmux.ts:282
  Finding: A dialog that blocked a restart before must still block. The answer rule needs a bare word and does not know the `○` bullet, so `Continue?` above `Yes, continue` and `No, go back`, and `Save?` above `○ Cancel`, now restart Claude. The original source waited at both.
- antigravity / Regression / observed: src/tmux.ts:277
  Finding: Strength. This has the widest `press` and arrow rules. `Press y to accept`, `Press ctrl+c to cancel` and `↓/↑ to move` all still block, and only this version keeps the last two.
- antigravity / Test quality / risk: test/tmux.test.ts:2842
  Finding: The tests should fail if a quote is not shortened. Every quoted row in this table is under its limit once masked, so removing the 40 and 120 character limits would pass. No case opens a dialog after Space cleared the prompt either.
- antigravity / Test quality / observed: test/tmux.test.ts:2840
  Finding: Strength. This is the only version that checks that a running turn stays unquoted, and it names forbidden text such as the raw token as well as expected text.
- antigravity / Simplicity / observed: src/tmux.ts:1474
  Finding: Shared logic should be written once. `idleInput` repeats the same three-field result for five agents, `idleScreenProblem` holds an inline function for one reason, and `testSuggestion` returns a union that both callers unpack. The source change adds 286 lines, against 181 and 209 for the same design.

### codex

- codex / Correctness / observed: src/tmux.ts:277
  Finding: Ordinary status text must not block a restart. `space` and `tab` count as keys before `:` or `=`, so `disk space: 120GB free` and `tab: 3 of 5` now defer every restart and stop the Space test. The original source restarted at both. The lookbehind also omits `/`, so `feat/esc: 3 files` blocks, and line 274 blocks `approve/login-flow`. Claude's version restarts at all four.
- codex / Coverage / observed: src/tmux.ts:1420
  Finding: Strength. Only this version checks the rows below an unproven Codex prompt, so it quotes `lower text` where the other two give a general sentence.
- codex / Regression / observed: src/tmux.ts:286
  Finding: A dialog that blocked a restart before must still block. The answer rule needs a bare word, so `Continue?` above `Yes, continue` and `No, go back` now restarts Claude. The key rules at lines 276 and 278 also miss `Press ctrl+c to cancel`, `↓/↑ to move` and `↑/↓ to pick`. The original source waited at all four.
- codex / Regression / observed: src/tmux.ts:1381
  Finding: Strength. Only this version keeps Space out of a scripted Codex menu with `› Yes` above `No` and a known footer. The cost is that a suggestion starting with `Yes,` is not tested and waits for the owner.
- codex / Test quality / risk: test/tmux.test.ts:2779
  Finding: The tests should fail if a running turn's timer reaches the wait message. The running-turn cases accept any string as the reason, and the quote table at line 2793 has no such case, so quoting the timer would pass.
- codex / Test quality / observed: test/tmux.test.ts:2021
  Finding: Strength. The tests cover a dialog that opens after Space cleared the prompt, a draft that gains the action ID on either capture, and exact shortened quotes.
