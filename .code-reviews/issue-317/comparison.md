# Issue 317 implementation comparison

## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| grok | `348be226aa775a06791b3e4475cffe686a010d6d` | 0 | 1 | 2 | 1 | 2 | 4 | 26.25 | 0 | 26.25 | Correctness |
| codex | `da129a28b86e8556fd055a31c560f398e6558899` | 3 | 3 | 4 | 3 | 4 | 4 | 82.5 | 0 | 82.5 | none |
| claude | `eac339d5efc26a45179e3d024d6576177a7a99a0` | 3 | 3 | 4 | 3 | 2 | 3 | 76.25 | 0 | 76.25 | none |

- selected-plan from codex: `6d14c5c567d9845235a1d80917a6b9b2d2f4400d`

I wrote the claude implementation. All three were given the same checks.

How the evidence was gathered: each pin was copied to a scratch directory, installed and built. One script then drove each copy's own `defaultTerminalBackend`, daemon and `node-pty` against a private tmux server, with headless Chrome as the browser and two scripted agents. No coordinator results are listed for these pins. Nothing here was tested on Linux, with a live Claude or Codex permission prompt, or with real desktop notifications (a stub counted them).

### grok

- grok / Correctness / critical: repro open the page, type one word, reload | the daemon printed `TypeError: Cannot read properties of null (reading 'pid')` and exited with code 1
  Finding: src/xtermDaemon.ts:179. A viewer that goes away must affect only its own tab. `verifyViewer` reads `viewer.pty!.pid` after awaiting tmux, and a client exit sets `pty` to null meanwhile. The rejection is unhandled in the message handler at src/xtermDaemon.ts:492, so the whole daemon exits. Every agent's tab went dead, and typing after the reload reached no agent. In a second run the daemon had also exited before I tried to stop it.
  Repair: Keep the PTY in a local variable across the await, treat a missing one as unverified, and catch failures in the message handler. Test a real reload with two agents.
- grok / Correctness / observed: repro 43 characters sent with no gap | `zal eht revo spmuj xof nworb kciuq ehty dog`
  Finding: src/xtermDaemon.ts:492. Input must stay in order on each socket. Each message runs its own unserialized tmux check before `pty.write`, so writes finish in whatever order the checks do. Typing at 30 ms or slower stayed in order on an idle machine. Bursts did not.
- grok / Correctness / observed: src/xtermDaemon.ts:89
  Finding: The page must render the terminal. `style-src 'self'` blocks the style elements that xterm.js creates. Each run logged 25 to 80 page errors, and every one I read was this violation. The terminal showed in 14 px sans-serif with no theme colors or status bar colors.
- grok / Correctness / observed: repro an idle Claude pane whose answer lists "1. Allow it once" and "2. Allow it always" | `panePermissionMenu` returned true
  Finding: The plan requires an approval question and active controls, excluding history. Any numbered list near the words "allow" or "approve" shows as `blocked-permission`, even above an empty prompt. Prose containing "quota exceeded" also shows as `out-of-allowance`.
- grok / Coverage / observed: src/ownerAttention.ts:226
  Finding: Status must come from coordinator evidence first. The feed reads `cursors` but never its holds or quota records, and no caller sets `harnessGone`, `holdReasons` or `quotaUnknown`. With a recorded `harness-gone` hold the agent still showed `working`. The same happened with a `vendor-wait` hold and with a bound agent that had no quota read.
- grok / Coverage / observed: src/tmux.ts:1456
  Finding: The workspace font must reach the page. Appearance is resolved from `resolveOwnerUi()` with no arguments, so the configured `fontFamily` and `fontSize` are replaced by monospace 16.
- grok / Coverage / observed: templates/xterm/client.js:138
  Finding: A closed terminal connection must reconnect to the same agent. The page only sets the chip to `unknown` and never opens a new socket.
- grok / Regression / observed: repro `pnpm test:fast test/tmux.test.ts` | 2 failed, "attaches and recovers real issue views" and "attaches and recovers real manual views"
  Finding: src/tmux.ts:670. Existing Terminal behavior and its tests must be preserved. Terminal links now lose their `[275]` hooks when no clipboard command is set, so two existing tests fail in a required suite. Terminal on macOS normally has a clipboard command, so ordinary copying is not affected. The other 650 focused tests passed.
- grok / Test quality / observed: src/tmux.ts:1355
  Finding: Tests must reach the real boundary. Opening the page is skipped whenever `VITEST` is set, and test/xtermDaemon.test.ts never opens a terminal socket. The suite passes with the crash above. It also still passed after I removed the wrong-window check, the Origin check on upgrades, and the one-alert-per-episode rule, one at a time.
- grok / Simplicity / observed: src/xtermDaemon.ts:219
  Finding: The plan calls for the existing link preparation and verification to be reused. The daemon creates and checks links with its own second implementation, which omits the scroll setup (tmux reported `mouse off` on its link). Three status inputs are declared and never supplied.

### codex

- codex / Correctness / observed: repro default font at 1440x800 and 1440x900 | the last terminal row ended 9 px and 4 px below the window
  Finding: templates/xterm/client.css:24. The visible terminal must fit its panel. The panel's own padding is counted as room for rows, so the tmux status row is partly cut off at some sizes. A hidden tab with a 20 px font also made the page scroll by 119 px at 1100x620.
- codex / Correctness / risk: src/tmux.ts:541
  Finding: Confirmed exhaustion must show as `out-of-allowance`. The pattern allows `⎿`, `●` or `⚠` before the text but not `■`. "■ You've hit your usage limit." was not recognized, and the same line without the mark was. The installed Codex CLI contains that mark in front of other notices, but I did not capture a live limit message.
- codex / Correctness / risk: src/ownerAttention.ts:57
  Finding: Healthy accepted work should show as `working`. A bound agent needs `resource.starts` above zero, but coord starts a quota read only after a hold. A Codex seat with a quota binding would therefore show `unknown` through normal work. This follows the plan's wording literally.
- codex / Correctness / risk: src/xtermDaemon.ts:225
  Finding: Losing one agent should not disconnect the others. When an agent leaves the active roster the whole page is revoked, and every remaining tab says "reconnecting" until the owner runs `coord attach` again. The page does not say so.
- codex / Coverage / observed: templates/xterm/client.js:136
  Finding: The issue asks for copy through the browser. coord turns tmux mouse mode on, and xterm.js on macOS then selects text only if `macOptionClickForcesSelection` is set. It is not set. Plain, Option and Shift drags all selected nothing on macOS, so **Copy selection** stays disabled. Shift-drag worked when the browser identified itself as Linux.
- codex / Test quality / observed: templates/xterm/client.js:176
  Finding: Tests should catch a page that never reconnects. Both new suites still passed after I removed the terminal's retry. They caught the other five broken behaviors: wrong-window input, Origin, launch code reuse, turn boundaries and repeated alerts. Two real PTYs on a private server are tested.
- codex / Regression / observed: repro the plan's focused fast and system suites, lint and typecheck | 653 passed, 0 failed
  Finding: Decisive strength. Existing owner views, install, detach and wipe tests pass alongside the new ones.
- codex / Simplicity / observed: src/xtermDaemon.ts:131
  Finding: Decisive strength. The daemon runs the existing `openOwnerAgentClients` and `verifyViews` for each tab, and serializes input, resize and polling in one queue. The three new source files total 749 lines.

### claude

- claude / Correctness / observed: repro Option-click in the terminal without dragging | the agent received `\x1b[C\x1b[C`
  Finding: templates/xterm/client.js:91. Only deliberate typing may reach an agent. Option is the documented selection key, but xterm.js also turns an Option-click into cursor keys unless `altClickMovesCursor` is false. A missed drag moves the agent's cursor, and could move the highlighted choice in a menu.
- claude / Coverage / observed: src/ownerAttention.ts:114
  Finding: The plan says missing bound quota evidence gives `unknown`. A bound agent with no quota read showed `working`, because only failed or ended reads are considered.
- claude / Coverage / risk: src/tmux.ts:452
  Finding: Allowance text on screen is recognized only for Claude and Codex. A Muse or Grok agent that shows its limit is reported only if coord has recorded a confirmed hold, so a manual session would miss it.
- claude / Test quality / observed: test/xtermDaemon.test.ts:289
  Finding: Tests should prove that a launch code works once. Both new suites still passed after I removed the line that spends the code, because every replay check runs after the page has connected or the code has expired. They caught the other five broken behaviors. `onboard --owner-ui` and running the printed fallback command have no test.
- claude / Simplicity / observed: src/xtermDaemon.ts:92
  Finding: The change should be the smallest that solves the issue. The three new source files total 1,339 lines and the two new test files 1,150. The daemon tracks more states than the others, including a waiting second socket, held output, gates and pause and resume. That makes it the most expensive of the three to review and maintain.
- claude / Scope / observed: src/xtermDaemon.ts:693
  Finding: Work should stay within the plan. The five-minute idle shutdown and the hand-off between two open copies of a page were not requested.
- claude / Regression / observed: repro lint, typecheck and the full fast, system and end-to-end suites at this pin | 1,552 passed, 0 failed
  Finding: Decisive strength. Existing behavior is covered by the complete suites, not only the focused ones.
- claude / Correctness / observed: repro the shared browser script | typing stayed in order, and reload, close and reopen, a paused tmux server and a killed daemon all recovered
  Finding: Decisive strength. Text typed after a status-bar switch reached neither agent, and Option-drag selected text on macOS. The codex implementation matched all of this except selection on macOS.
