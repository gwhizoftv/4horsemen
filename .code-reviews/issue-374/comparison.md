## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `d41c6cbc8b4674b662775f7bce0d0f6928335e1a` | 3 | 3 | 4 | 3 | 4 | 4 | 82.5 | 0 | 82.5 | none |
| codex | `f9d30a7975394e8d62ed2e43fd356591032cb6ee` | 3 | 4 | 4 | 3 | 4 | 4 | 87.5 | 0 | 87.5 | none |
| antigravity | `aaa10da4a756a50edef98cf12f0c32abacbfa7ae` | 2 | 3 | 4 | 4 | 3 | 4 | 75.0 | 0 | 75.0 | none |
| grok | `6e9e948803bd934967ceff4e25014eff78c1cb74` | 2 | 3 | 3 | 3 | 3 | 4 | 67.5 | 0 | 67.5 | none |
| muse | `7cbb42966b140701a4e2a7fba40d61f422a4f56f` | 2 | 2 | 2 | 2 | 3 | 4 | 55.0 | 0 | 55.0 | none |

- selected-plan from claude: `cdaa9b2a9cb4cb40753f7e6eca62cd1cdf91be83`

All five pins keep the existing pause state, owner request queue and automatic delivery loop. Each implements both local startup forms, immediate steering alongside queued guidance, a neutral wake-up, SGR 90 recognition and an uncharged Space probe. All stay within the planned product files and use existing fixtures, with no extra dependencies or new product files. The action supplies no coordinator check results. These ratings use source and test inspection. I ran no candidate suites for this comparison.

I checked the argument forms independently against a temporary tmux pane running cat. With send-keys -l -t 0, passing `--check` directly produced an invalid flag error and `sample;` appeared as `sample`. Adding the option terminator and escaping the final separator delivered `--check;` intact.

- claude / Correctness / observed: src/runLoop.ts:1313
  Finding: Immediate guidance should retain the owner's text. The queue pads a leading dash and final semicolon with spaces. The test at test/runLoop.runner.test.ts:296 explicitly expects those extra spaces, so a literal line such as `- answer yes;` changes before the adapter receives it.
- claude / Coverage / observed: src/cli.ts:2288
  Finding: Both existing-issue forms of --pause should point to coord pause. The standalone start error suggests resuming or abandoning instead, leaving the owner without the requested pause instruction.
- claude / Test quality / observed: test/runLoop.runner.test.ts:244
  Finding: The stale-file case should independently establish that the check-in cannot instruct an agent to restart work. Comparing only with the production WAKE_UP_TEXT lets a change to that constant directing the agent to execute action.md pass unchanged.
- claude / Regression / observed: test/tmux.test.ts:1942
  Finding: An input gate that closes before Space must leave the draft eligible for a later check. This test changes copy mode between inspection and delivery and exercises retries on the same controller, catching a premature cache write.

- codex / Correctness / observed: src/tmux.ts:2766
  Finding: A changed pane gate should report the current blocker. If the pane dies or enters copy mode between capture and the Space check, the code returns the earlier composer refusal. The owner gets a draft warning even when the pane is gone.
- codex / Test quality / observed: test/runLoop.runner.test.ts:282
  Finding: A dropped agent must receive a neutral message independent of stale work. Matching against the imported OWNER_WAKE_UP constant would still pass if that constant itself began directing the agent to execute action.md.
- codex / Coverage / observed: src/runLoop.ts:1330
  Finding: A resend requires verified work. Comparing the saved digest when present also detects changes to the body under an unchanged UUID. The mixed poll at test/runLoop.runner.test.ts:238 checks the owed digest, neutral delivery and preservation of submitted evidence.
- codex / Regression / observed: src/tmux.ts:2852
  Finding: Steering text must survive tmux option and separator parsing. The literal argument builder handles both boundaries in the isolated check and is shared by split and batched writes.

- antigravity / Correctness / observed: src/tmux.ts:2892
  Finding: Immediate steering must reach the terminal literally. The split path passes the unprotected argument, as does the batch at line 2913. On an empty Grok pane `/steer! --check` gives tmux an invalid option and a trailing semicolon can disappear.
- antigravity / Coverage / observed: src/cli.ts:2292
  Finding: Existing issues should direct --pause users to coord pause on both start forms. The standalone branch gives only resume and abandon instructions.
- antigravity / Simplicity / observed: src/tmux.ts:2792
  Finding: Review pane replacement should have one stable failure contract. The probe recognizes a specific English exception string, so changing the wording in sendKey would turn the same expected refusal into an exception.
- antigravity / Test quality / observed: test/runLoop.runner.test.ts:251
  Finding: A stale assignment must stay inert. The test independently excludes the filename and stale UUID from the actual send and verifies the file contents, catching a misleading wake-up even if the shared constant changes.

- grok / Correctness / observed: src/tmux.ts:2880
  Finding: A leading dash and trailing semicolon must survive steering. The direct and batched calls at lines 2880 and 2901 use the raw argument form that rejected `--check` and dropped the last character of `sample;`.
- grok / Correctness / observed: src/interactive.ts:161
  Finding: Blank immediate guidance must show usage. With two spaces after /steer! the regex can consume one as the separator and the other as content, opening the menu and allowing a blank submission.
- grok / Coverage / observed: src/tmux.ts:2800
  Finding: A clear box must reset the remembered probe. The helper is called only on refusal, so a subsequent ordinary empty poll bypasses the reset at line 2628. If the same suggestion returns after the box cleared, the cached key suppresses the new probe.
- grok / Regression / risk: src/runLoop.ts:1389
  Finding: Authority must continue to protect a newly reserved reviewer. If a review becomes unsent after the initial check, this condition skips the check precisely when generic input should stop, risking use of the new session before its assignment.
- grok / Test quality / observed: test/cli.test.ts:300
  Finding: The new startup test should establish that release starts the loop. It ends after checking paused state and printed instructions, so a resume that leaves this new issue paused would escape the case.
- grok / Simplicity / observed: src/interactive.ts:166
  Finding: Immediate guidance and reminders should share recipient selection. The new menu repeats the single and all-agent dispatch loop near line 204, so changing error handling in one path can leave the other skipping later targets.
- grok / Coverage / observed: test/runLoop.runner.test.ts:290
  Finding: Delivery must be resolved per agent during a pause. This case pairs owed work with a waiting peer in the same poll and distinguishes both journal outcomes.

- muse / Correctness / observed: src/tmux.ts:2874
  Finding: Forced text must survive tmux parsing. Both this path and line 2895 pass raw text, so the tested leading option fails and a terminal semicolon is lost.
- muse / Correctness / observed: src/interactive.ts:176
  Finding: Whitespace alone must not open the send menu. Two trailing spaces satisfy both regex groups, allowing a single space to be submitted with Enter.
- muse / Coverage / observed: src/tmux.ts:2764
  Finding: An unknown suggestion with visible first-row text should get the bounded probe even when it wraps. Requiring exactly one row leaves a narrow pane stuck on the same unrecognized wrapped hint.
- muse / Coverage / observed: src/cli.ts:2286
  Finding: An existing issue must direct the owner to coord pause. The standalone --pause error instead offers resume or abandonment.
- muse / Regression / risk: src/runLoop.ts:1380
  Finding: After the first review send, generic owner input must still target the verified session and pane. This separate path checks only issue and configuration and passes no launch binding. A replacement pane can receive steering intended for the original reviewer.
- muse / Test quality / observed: test/tmux.test.ts:1946
  Finding: The repeated probe test should exercise a retained space and a concurrent edit. Every capture returns the same unchanged string, so a cache keyed on untrimmed text would pass even though a real appended space would trigger another probe. The review matrix at line 2741 also lacks a clearing suggestion.
- muse / Simplicity / observed: src/runLoop.ts:1365
  Finding: Owner dispatch should resolve the current message once. The separate branches repeat the lookup at lines 1357, 1365 and 1389 and then assume a non-null result. A completion arriving between reads can invalidate that assumption.
- muse / Coverage / observed: test/runLoop.runner.test.ts:269
  Finding: The paused mixed-recipient case checks separate resend and wake-up journal entries and preservation of completion bytes with an injected adapter.
