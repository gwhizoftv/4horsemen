## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `d41c6cbc8b4674b662775f7bce0d0f6928335e1a` | 4 | 3 | 4 | 3 | 4 | 4 | 91.25 | 0 | 91.25 | none |
| codex | `f9d30a7975394e8d62ed2e43fd356591032cb6ee` | 3 | 4 | 4 | 3 | 4 | 4 | 87.5 | 0 | 87.5 | none |
| antigravity | `aaa10da4a756a50edef98cf12f0c32abacbfa7ae` | 3 | 3 | 4 | 3 | 3 | 4 | 80 | 0 | 80 | none |
| grok | `6e9e948803bd934967ceff4e25014eff78c1cb74` | 3 | 3 | 3 | 3 | 3 | 4 | 76.25 | 0 | 76.25 | none |
| muse | `7cbb42966b140701a4e2a7fba40d61f422a4f56f` | 2 | 3 | 4 | 2 | 2 | 4 | 65 | 0 | 65 | none |

- selected-plan from claude: `cdaa9b2a9cb4cb40753f7e6eca62cd1cdf91be83`

Evidence: I read every source and test change. I did not run any implementation's test files, and
no recorded results were supplied, so whether those suites pass is not reported here. I ran the
same three checks of my own against a scratch copy of each pin:

- P1 calls `remind` on a private tmux 3.6 server whose pane runs `cat`, with and without a review
  pane, and reads back the bytes received. For claude the text was first adjusted as
  `src/runLoop.ts:1314` does.
- P2 calls `nudge` with a fake terminal showing the `90` hint, a one-row suggestion and a two-row
  suggestion that a Space clears. It also enters blank `/steer!` lines in the console.
- P3 sends the first review copy with `n`, replaces the terminal or changes the session, then
  requests `/steer!` text for that reviewer.

Common to all five: the `90` hint sends with no Space; a one-row unknown suggestion gives Space,
text, Enter and one reservation; the first review copy goes through `remind`; and `n` sends the
neutral wake-up when nothing is verifiably owed. None was tried against a live Antigravity.

### claude

- claude / Correctness / observed: repro P1, P2 and P3 give the expected result in every case
  Finding: Forced text must arrive whole and only in the confirmed review session. `- both;` arrives with its dash and semicolon, at the cost of one added space at each end; two-row suggestions are tested; a replaced terminal or changed session is refused.
- claude / Coverage / observed: src/cli.ts:2288
  Finding: The plan requires `--pause` on an existing issue to be refused with a pointer to `coord pause`. `coord <issue> --pause` does this, but `coord start <issue> --pause` gives the ordinary "Runtime state already exists" error and never mentions pausing.
- claude / Test quality / observed: test/cli.test.ts:300
  Finding: A test must fail when the required pointer is absent. This one runs both start forms but asserts only "already exists", so it passes with the missing pointer above. In contrast, test/runLoop.runner.test.ts:289 does cover a leading dash and final semicolon, but only up to the fake terminal.

### codex

- codex / Correctness / observed: src/tmux.ts:2852
  Finding: Guidance must be typed as written. Escaping a final `;` is right for a direct tmux argument but wrong inside the quoted `if-shell` command used for a review pane. In P1, `stop here;` sent to an Antigravity reviewer arrives as `stop here\;`. Ordinary panes receive leading dashes and final semicolons exactly.
- codex / Coverage / observed: src/cli.ts:2282
  Finding: Decisive strength: both start forms refuse `--pause` on an existing issue and point to `coord pause`, and help, wake-up, steering and review refusal are all delivered.
- codex / Test quality / observed: test/runLoop.runner.test.ts:226
  Finding: New escaping logic needs a test at the point where it can go wrong. The steering tests use only plain words such as "check now", so removing the dash and semicolon handling, or the review-pane backslash above, changes no result.

### antigravity

- antigravity / Correctness / observed: src/tmux.ts:2892
  Finding: `/steer!` promises literal text. In P1, `-x now` fails with "unknown flag -x" and nothing is typed, while `stop here;` arrives without its semicolon and is reported as sent. The review-session and blank-input cases are correct.
- antigravity / Coverage / observed: src/cli.ts:2292
  Finding: The plan requires a pointer to `coord pause` when the issue exists. `coord start <issue> --pause` gives only the ordinary "Runtime state already exists" error; the numeric form is correct.
- antigravity / Test quality / observed: test/cli.test.ts:250
  Finding: Both start forms must be checked. The refusal is exercised only through `1 --pause`, even in the `start` case, so the missing pointer is not seen, and no steering test uses text that tmux interprets. Decisive strength: test/tmux.test.ts:1943 covers clearing, repeated polls, an owner edit during the test and memory reset.
- antigravity / Simplicity / observed: src/tmux.ts:2782
  Finding: Existing guards should be reused once. The Space test repeats the pane identity check that `sendKey` already makes atomically, then also catches its error, and `sendOwnerReminder` applies the unsent-review refusal in two places (src/runLoop.ts:1384 and 1397).

### grok

- grok / Correctness / observed: src/interactive.ts:161
  Finding: A blank `/steer!` must show usage. In P2, `/steer!` followed by two or more spaces opens the agent menu and requests a single space, which is then submitted with Enter and can accept a dialog. P1 also shows `-x now` failing with "unknown flag -x" and `stop here;` losing its semicolon while reported as sent (src/tmux.ts:2880).
- grok / Coverage / observed: src/cli.ts:351
  Finding: Start options should appear in the command usage. The `coord <issue>` and `coord start` usage lines omit `--pause`; it appears only in later prose and the `start` summary. Decisive strength: both start forms refuse an existing issue with the required pointer (src/cli.ts:2286).
- grok / Regression / risk: src/runLoop.ts:1389
  Finding: The authority check should refuse once a final review is assigned but unsent. When that state appears during a wake-up or steering send, this branch is skipped and nothing is thrown, so another process changing the assignment between keys could let the text use up the new session. The check before sending does refuse the ordinary case.
- grok / Test quality / observed: test/interactive.test.ts:78
  Finding: The blank case must include spaces. Only `steer!` with nothing after it is tested, so the space-only defect above passes. test/tmux.test.ts:1683 also selects weaker assertions by case name, checking only "sent" and not the keys for the other Grok screens. The first-review Space test is a useful strength.
- grok / Simplicity / observed: src/interactive.ts:175
  Finding: The menu should be shared. The agent list, "All agents" loop and error handling are copied from the `n` branch, and the reviewer conditions in src/runLoop.ts:1360 to 1398 test overlapping forms of the same state.

### muse

- muse / Correctness / observed: src/runLoop.ts:1368
  Finding: After a review is sent, other owner text must still go only to its confirmed session and pane. This path runs neither `reviewSendProblem` nor `reviewTerminalProblem` and passes no review pane to `remind`. In P3, muse typed the text both after the terminal was replaced and after the session changed; the other four refused both.
- muse / Correctness / observed: src/tmux.ts:2764
  Finding: Any closed box with text on its first row must get the Space test. This condition requires exactly one row. In P2, a suggestion wrapped onto a second row gets no key and stays `antigravity-composer-not-ready`, so the original startup block remains in a narrow window; the other four send.
- muse / Correctness / observed: src/interactive.ts:176
  Finding: Blank steering must show usage and literal text must arrive whole. Space-only `/steer!` requests a single space in P2. In P1, `-x now` fails and `stop here;` loses its semicolon.
- muse / Coverage / observed: src/cli.ts:2286
  Finding: `coord start <issue> --pause` on an existing issue does not point to `coord pause`. The printed release command (src/cli.ts:1843) also omits the runtime path that the shared `issueCommand` helper supplies.
- muse / Test quality / observed: test/runLoop.decisions.test.ts:1488
  Finding: The plan asks for the wake-up and steering refusals and for delivery to another selected agent. This test covers only steering to the reviewer, and nothing covers text after the review is sent, so the session defect above passes. The first-assignment test at test/runLoop.runner.test.ts:208 also drops the earlier check that automatic delivery waits while another program is in the foreground.
- muse / Simplicity / observed: src/runLoop.ts:1380
  Finding: Owner delivery should have one path for authority, journal and log. Generic text has its own copy of all three beside the existing path, and that copy is where the review checks were lost.

Scope: all five change only the planned source, tests and docs, with no new files, dependencies or
saved fields.
