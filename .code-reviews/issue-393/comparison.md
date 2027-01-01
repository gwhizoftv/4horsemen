## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `8c32e0d074ea15c171181f1f543553ea09d882d4` | 2 | 3 | 4 | 3 | 4 | 4 | 73.75 | 0 | 73.75 | none |
| antigravity | `37cfeec0ac72c1b0918871f2fe58ff4c88dea40a` | 2 | 4 | 4 | 2 | 3 | 4 | 72.5 | 0 | 72.5 | none |
| codex | `f1ba0643a234a8195e048f3b137eae21c5d0c24e` | 4 | 3 | 4 | 3 | 4 | 4 | 91.25 | 0 | 91.25 | none |

- selected-plan from claude: `44de1d0157a5ef91596944493dd493a13971e9f5`

All three implement the main behavior in [issue 393](https://github.com/gwhizoftv/4horsemen/issues/393). They capture the run at page registration, wait for the issue's cleanup claim, report the PR and cleanup problems, and leave older servers on the existing tunnel loop. All stay within the eleven approved product paths, extend the existing fixtures and document the exit codes. They preserve the coordinator lifecycle, SSH forwarding and browser registration. None introduces a dependency or test entry point. The action lists no check proposals.

No coordinator check results were supplied. I read the code and tests at each pin and ran small independent Node checks against the exported sources. I did not run candidate suites. The desktop checks used simulated SSH children, a stubbed browser and shortened waits. The session check used each pin's timed `runArgv` with a Node producer, then passed the captured output to its `primaryState`. For all three, `src/coordinatorRunner.ts:76` orders numbered claims ahead of workspace claims. This keeps the observer and a joining command consistent during cleanup retries.

With clean teardown and failed publication, all three `runOutcome` calls returned 3 and printed the publication error. Claude and Codex headed it “Needs attention”. Antigravity kept the existing “Complete” status above the error (`src/issueReport.ts:236-242`). The plan treats this as a defensive case because the ordinary run loop stops before completion on publication failure.

### Claude

- claude / Correctness / observed: repro node --input-type=module (stdin) watch result during failed check, then SIGINT during reconnect returned 130
  Finding: src/remote.ts:235-241 — Once a valid outcome has been decoded, Ctrl-C must preserve its text and code. I delivered a code 3 outcome during an outstanding master check, failed that check with 255 and interrupted the ensuing reconnect. The code recognizes the reply at line 236 but defers assigning it to `ended` until the next poll. The command returned 130 and printed no outcome.
- claude / Correctness / observed: repro node --input-type=module (stdin) row-aligned 32 KiB tail returned gone
  Finding: src/tmux.ts:43-47 — A partial listing cannot establish that a session closed. I put the watched row first, followed by 128 distinct 256-byte rows to fill the 32 KiB retained by `src/runLoop.ts:218`. All retained rows parsed and `primaryState` returned `gone`. Repeating that stable listing can close a live manual view. A timed-out result with status 124 and a trailing “no server running” diagnostic also returned `gone` at line 40.
- claude / Coverage / observed: repro node --input-type=module (stdin) watchRequest accepted a nonnumeric tmux ID
  Finding: src/remote.ts:44-48 — The watch must reject malformed run identities before polling. With a manual request and otherwise valid primary, `watchRequest` accepted `id: "bad"`. A real row for that same session has a dollar-prefixed numeric ID, so the comparison would report a reopen even if the session never changed.
- claude / Test quality / risk: test/cli.test.ts:4460
  Finding: The recovery test must force the workspace claim to appear first on every filesystem. Reversing the native listing puts the issue first when the filesystem already returned the workspace first. Dropping the production sort could then go unnoticed. Sorting before reversing makes this fixture deterministic.
- claude / Test quality / risk: test/cli.test.ts:4497-4500
  Finding: A detach needs two matching readings. The fixed closed and reopened listings would let a single-read implementation pass. A gone reply followed by a permission error during confirmation should produce a heartbeat.
- claude / Regression / observed: test/remoteView.test.ts:167-180
  Finding: The reconnect case decodes both watch requests and checks their repository, key and run identity. It also checks the final output, exit status, socket exit and directory removal. The unified SSH helper at `src/remote.ts:98` reuses the existing login fallback and refreshes the silence timer on watch output.

### Antigravity

- antigravity / Correctness / observed: repro node --input-type=module (stdin) row-aligned 32 KiB tail returned gone
  Finding: src/tmux.ts:45-56 — Detach requires a complete listing. With the watched row followed by the same 32 KiB of other valid rows, the timed runner discarded the watched row and `primaryState` returned `gone`. Two identical reads can therefore end a live manual view. Line 42 also returned `gone` for status 124 with a trailing “no server running” diagnostic.
- antigravity / Correctness / observed: repro node --input-type=module (stdin) 262,222-character outcome triggered another master check
  Finding: src/remote.ts:142 — A complete outcome must survive heartbeat compaction. I sent a single valid 262,222-character outcome line with code 3. Slicing off its prefix made `readOutcome` miss it. The desktop went back to checking the master until I interrupted it. Retrying the same saved report will lose the same prefix each time. Both other readers returned 3.
- antigravity / Test quality / observed: test/remoteView.test.ts:192-200
  Finding: The foreground-opener test must prove a running watch was stopped. Line 114 signals on “Tunnel open” before the child necessarily writes its PID. With no PID file, line 101 returns an empty string and the entire liveness assertion is skipped. A version that never starts this watch can satisfy the test. Have the watch signal readiness after writing its PID and require that PID.
- antigravity / Test quality / risk: test/cli.test.ts:4617-4642
  Finding: The second observation must prevent a premature detach when ownership changes during the first probe. The fixed replies during detach and reopen would also permit a single-read implementation. Start a detach claim from inside the first gone probe and expect a heartbeat until release.
- antigravity / Simplicity / observed: src/remote.ts:126-163
  Finding: Host and watch need the same SSH child lifecycle. A second spawn path duplicates timer setup, abort handling, error handling and close bookkeeping from lines 94–125. Future changes to child cleanup must be applied twice. The distinct watch output policy can live in the existing helper.
- antigravity / Regression / observed: repro node --input-type=module (stdin) watch result during failed check returned 3 with the notice
  Finding: src/remote.ts:261-262 — The failed-check path consumes a pending reply through the normal finish helper. In the same code 3 race it printed the closing notice and outcome, returned 3, skipped reconnect and removed the temporary directory.

### Codex

- codex / Coverage / observed: repro node --input-type=module (stdin) watch result during failed check returned 3 without the notice
  Finding: src/remote.ts:249-251 — The plan calls for the closing notice and a final refresh interval when a watched outcome arrives. When the code 3 reply arrived during the failed master check, the direct return preserved the code and final text but skipped the notice and wait at lines 233–235. The lost connection limits the practical benefit of a refresh here.
- codex / Test quality / risk: test/cli.test.ts:4515-4522
  Finding: A test should distinguish a confirmed detach from a single stale reading. The fixed no-server reply would also pass with the second read removed. Have the first probe acquire a manual detach claim before returning gone. The watch should send a heartbeat until that claim is released.
- codex / Correctness / observed: repro node --input-type=module (stdin) row-aligned 32 KiB tail raised an error
  Finding: src/tmux.ts:1145-1152 — The same 32 KiB tail and timeout both raised errors. The catch at `src/cli.ts:1442` keeps watching in either case. This also defers a genuine detach while the listing remains at the capture limit. A valid row with a changed server PID returned `reopened` on all three pins.
- codex / Regression / observed: src/remote.ts:267-275
  Finding: One SSH helper handles host and watch. The desktop awaits the watch before master exit and keeps signal handlers through final output. The active watch itself records its PID and triggers the interrupt in `test/remoteView.test.ts:59`, so the liveness check at line 192 needs a real watch process. The retry test at lines 160–175 checks both watch arguments, the final code and text, and directory removal.
