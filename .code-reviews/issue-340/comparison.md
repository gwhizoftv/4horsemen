## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `5ac88030109654090d9c5cf0f7ccc80d15b4f225` | 2 | 4 | 4 | 3 | 4 | 4 | 78.75 | 0 | 78.75 | none |
| codex | `7877424fb10ad3ed3fd69c8ea44aec439a0c2d0f` | 4 | 4 | 4 | 3 | 4 | 4 | 96.25 | 0 | 96.25 | none |
| antigravity | `d4ef0c65f42b582bc6a6521967cde432f4b95503` | 3 | 4 | 4 | 3 | 3 | 4 | 85 | 0 | 85 | none |

- selected-plan from claude: `bdf11a446b98ab77150aceb73077a871f51d467f`

- claude / Correctness / observed: templates/xterm/client.js:72
  Finding: Losing verification must discard the prior press even after a plain release cleared gesture. The view-specific cancellation at line 315 compares only gesture.view, so a single click after re-verification can combine with an earlier click to authorize an unsolicited clipboard write. The independent check below observed one such write outside the approved same-session gesture exception.
- claude / Test quality / observed: test/xtermDaemon.test.ts:822
  Finding: The real drag check should detect duplicate sequences. Splitting at the first OSC 52 and passing only that result to the page lets two identical replies pass the single-copy check.
- claude / Coverage / observed: test/xtermDaemon.test.ts:835
  Finding: The existing console fixture checks Coord, a multiline Unicode selection and a specifically numbered history row, so selecting a different history row changes the expected text.
- codex / Test quality / observed: test/xtermDaemon.test.ts:772
  Finding: A scrollback check should distinguish history from the live screen. Repeating history on 45 rows means a selection from the first live row can return the same bytes as the scrolled row even though the test checks positive scroll position.
- codex / Correctness / observed: templates/xterm/client.js:69
  Finding: Tracking the prior press independently from the pending release prevents a click spanning verification loss from opening a gate. The independent check observed zero writes and a neutral label during the pending retry.
- codex / Coverage / observed: test/xtermDaemon.test.ts:763
  Finding: Counting OSC 52 frames and comparing the exact payload before replaying it through the page catches duplicate delivery and incorrect clipboard bytes for the chosen inputs.
- antigravity / Correctness / observed: templates/xterm/client.js:95
  Finding: Confirmation must expire and describe only a completed write. Starting another attempt cancels the old timer but leaves its label visible. In the independent check the button still said Copied past expiry while the second write remained unresolved.
- antigravity / Test quality / observed: test/xtermDaemon.test.ts:1080
  Finding: A real gesture should produce exactly one sequence. Accepting any increase in count and returning only the last match hides duplicate replies when the last payload is correct.
- antigravity / Simplicity / observed: test/xtermDaemon.test.ts:353
  Finding: Independent clipboard behaviors should be diagnosable in isolation. The single test carries mutable page state through line 627, so a failure in initial success prevents unrelated refusal and feed-drop assertions from running or being selected independently.
- antigravity / Regression / observed: templates/xterm/client.js:322
  Finding: Tracking only successfully sent reports keeps the socket buffer limit and verification checks in force before a mouse report can authorize a copy.

### Common evidence and limits

I loaded each pinned client with Node's vm and identical minimal terminal, socket, clock, timer and clipboard doubles. I sent a plain SGR press and release, verification false then true, another plain click in the same cell at 200 ms, then a valid empty-target sequence. I next sent a drag at 2000 ms with a successful write, another at 2600 ms with a pending write, and ran remaining timers at 5500 ms. These observations establish client behavior under those event sequences. They do not measure browser permissions or how often verification changes between clicks.

All three keep changes to the approved client, existing test file and owner guide. Each reuses xterm reports and the existing PTY scenario, keeps remembered text local, distinguishes blocked automatic writes from manual failures, handles feed-only drops and leaves Ctrl+C, mouse forwarding, daemon scheduling, terminal copying and tmux settings intact. The guides cover modified selection and the accepted empty-target imitation risk with forwarding on. The tests focus on the page and the real gesture without additional repositories or dependencies.

No coordinator check results or check proposals were supplied. Chrome, Safari and remote clipboard behavior remain unverified for all three. Ratings assess the available source, test design and independent observations. I ran no candidate test files for this comparison.
