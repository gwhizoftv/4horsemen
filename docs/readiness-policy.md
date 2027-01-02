# Readiness policy — ready file, keystroke safety, and workflow truth

The coordinator sends an agent its next action when the agent says it is ready.
Hook execution state never decides delivery. This file names the authorizations,
the keystroke-safety checks that guard every send, the stall watchdog, and the
refusal codes. Explicit owner reminders follow the separate contract below.

| Layer | Mechanism | Authority for |
| --- | --- | --- |
| Delivery authority | the `ready` file, JOIN, a fresh session, a hold release | whether the next action may be sent |
| Keystroke safety | pane gate and vendor prompt checks | whether typed keys land safely now |
| Stall watchdog | transcript growth, tool hooks, pane repaint | whether owed work needs one resend |
| Workflow truth | the `complete` file plus Git pin **or** accepted response + published batch | whether the work actually happened |

## Explicit owner reminders

The interactive `n` command lists every configured agent and sends each selected
owner reminder on the next poll, even during a manual pause or hold. An agent
that owes work (an ordered action whose `complete` is missing) is resent its
current action with the resend prefix below. Any other agent is sent a short
check-in that tells it to wait for its next assignment. That covers an agent with
no order yet, one waiting for peers, a submission awaiting validation, a dropped
agent, and an `action.md` that is missing, unreadable or for another action. The
check-in names no file, because a leftover `action.md` may be withdrawn work.

`/steer! <text>` sends the owner's own text the same way, whatever the agent owes.
Neither message changes the action, `complete`, send credit or queued guidance.
Their journal entries have `messageKind: "wake-up"` or `"guidance"` and no action ID.

Owner sends bypass automatic prompt, composer, foreground, spacing, budget and
reservation gates for every agent, including Grok. They can therefore answer a
dialog, be added to a draft or interrupt a running turn. The owner judges when that
is safe. The one exception is a final reviewer. The review goes only to its
[confirmed session](#final-review-sessions), and a check-in or `/steer!` text is
refused until the review has been sent, because it would use up that session. Copy
mode is cancelled before typing; capture is optional and used only to choose keys.
Configured pull-only delivery does not prevent an explicit owner send.

Every selection has a unique request ID and a journal outcome: `nudged` for
successful terminal injection and `nudge-deferred` for failures or uncertainty. A concurrent assignment/submission change is reported as failed
before typing, or uncertain between keys. A change noticed after the complete
submit succeeds does not undo terminal delivery. Owner sends do not spend or
reset automatic send credit, clear reservations, release holds or remove
submitted files, and automatic delivery adds no send to the same agent in that
poll.

## Final review sessions

A [final review](coord-driver.md#final-review) goes only to a session coord has seen
replace the reviewer's earlier one. A ready file, a hold release or an owner reminder
cannot stand in for that. Coord saves the review's action ID first and creates no
`action.md`, so rereading, `coord next` and `n` find nothing to deliver.

**Before the restart**, a session that has done any work must have a finished turn, no
running tool, and a ready file for its last accepted action. Work that coord withdrew
gets no ready file, so its finished turn is enough. A session that has done nothing
needs neither. If an earlier message to the reviewer was never confirmed, coord waits
for a turn that finishes after it, however unused the session looks. The pane must run the vendor's CLI outside copy mode and show an empty
prompt with no dialog below it in two captures. In a layout without a box around the
prompt, any extra row below it could be an unsent draft, even one worded like a footer.
Antigravity and Copilot therefore require a closed box, Claude requires a closed box
or its dim suggestion with no nonblank row below it, and Codex requires a closed box
or its dim placeholder, which disappears once anything is typed.
Changed-screen exceptions do not apply here. A failed or incomplete
inspection only delays the restart: it never counts as an exited CLI. Coord saves the
attempt, and tmux then replaces the process only if the pane, window and process are
still the ones it saw. The window is marked with that attempt only once the process has
been replaced. If tmux refuses, coord tries again at most once a minute and, after five
minutes, raises an `unobservable` hold.

Below any agent's **closed** prompt box, custom status lines (single-line, multi-line,
or hidden) can show arbitrary text, token counts such as `175.9k↑ 354↓`, a question
mark, or a branch such as `feature/y/n` or `/workspace   main`.
Coord does not require or positively match status-area text on any agent; it only
blocks rows below the box that look like a dialog or menu: selected or numbered
options, permission questions, key instructions such as `Ctrl+Enter to confirm` and
`↑/↓ Navigate  enter Select`, questions followed by answers such as `Yes, continue` or
`Cancel`, or two or more adjacent slash-command rows (`/help   Show help`). Built-in
mode-switch hints (`shift+tab to cycle`, `shift+tab to switch mode`) are safe. Other
status text that looks like a control can cause a wait; `n` still sends. A question
mark by itself cannot identify a dialog.

When a specific row blocks a restart, the wait quotes up to 120 characters.
For prompt text it gives the line within the prompt and up to 40 characters.
Coord removes terminal controls and masks recognized secrets before shortening
the quote. Other text can appear on the console, in `coord status` and in local
run state. Running turns keep a fixed message as the timer changes.

**After it**, Codex and Claude must report a different session ID and retire the
earlier one. The new session must still be unused. The first send checks this
again before any key. Corrections go to the same session.

**Antigravity** can report startup before it creates a conversation. Coord gives
only the restarted process a launch ID and checks it against the status callback,
the original window and pane, and the new process ID recorded by tmux. Without
that proof even an empty prompt stays untouched. Reports from other launches
cannot replace the reviewer or end a wait, including while the issue is held.

If the first status has no conversation ID, coord can publish the review and
send its first prompt to that unused launch. An invocation, a finished turn or
the appearance of a conversation between that blank status and the first send
blocks it. The first owner send has the same session checks. Automatic delivery also
checks the empty composer before typing and the full message before Enter; an owner
send does not. Leave the pane untouched until delivery. A changed pane or draft can stop a partial send.

The first attempt is saved before typing. Restarting coord, releasing a hold or
a quiet minute cannot send the initial message again to that launch. If the
attempt was interrupted, inspect the pane before recovering. The first matching
conversation ID retires the old ID and keeps the recorded delivery. Status
alone never acknowledges delivery. Missing confirmation after the first send
uses the same five-minute wait as missing startup evidence.

**If coord cannot identify** the reviewer's terminal or session for five minutes, before
or after the restart, or its terminal while the review is under way, it raises an
`unobservable` hold and replaces nothing. The review
keeps its action and round. Releasing the hold allows another five minutes, and
`coord skip-final-review` goes on without the review. A reviewer that is visibly still
working has no such limit.

**After a stop**, coord compares the saved attempt with the pane, so it neither repeats
a restart that happened nor assumes one that did not.

**If the new session exits** with the review still owed, coord raises `harness-gone`.
Releasing that hold allows one more restart, and the same action and round go to the
next proven session. Events from the lost session are ignored. A `complete` file that
is already there is checked first, so submitted work is not asked for twice. The same
applies if the CLI exited while coord was stopped: starting coord relaunches the other
agents' exited CLIs, but leaves this one to the review. If the whole terminal was lost,
its new window has a session coord did not confirm, so `coord status` asks you to begin
the review again with `coord restart-action`. Until then coord sends nothing to that
window, not even an owner reminder, whether or not its CLI has reported a session.

Codex, Claude and Antigravity report session IDs. We have not measured when Codex first
reports one after a restart; coord waits for the report rather than assume it.

## Sending on ready

After completing an action and rereading the order, agents write
`ready <completed-actionId>` in the `ready` file beside `complete` if the order
is unchanged **or missing**. A changed action is executed immediately instead,
and no ready file is written.

Every poll, for every active agent, the coordinator reads that file and deletes
it. A receipt naming the agent's current action or its last accepted action is
recorded in the agent's lifecycle entry as `ready`. A receipt naming the last
accepted action once the current action was already sent predates that send and
is ignored, as is any other UUID. The journal records `ready-consumed` or
`ready-ignored`.

An agent owes work while its cursor is ordered, `complete` is missing and
`action.md` exists. An unsent current action (UUID and digest) is sent when any
one of these holds:

- the agent is recorded `ready`;
- **JOIN**: the agent has never had an action accepted in this issue;
- a **fresh session**: `SessionStart` (or Antigravity's status payload)
  established a new session ID and no prompt has been submitted since;
- a **hold release**: the action was last sent under an older hold generation.

The [final review rules](#final-review-sessions) also apply. An unused, proven
Antigravity review launch can receive its first prompt without a ready receipt.
The ordinary resend rules cannot repeat that initial prompt on the same launch.

Whichever of the receipt or the order arrives second triggers the send. A
successful send clears `ready` and the fresh-session flag, so each send is
authorized exactly once. No Stop, turn ID, idle epoch, execution state, idle
sentinel or hook-versus-file timestamp takes part. A Stop can only help a send
that is already authorized get past changed screen text; see
[Changed CLI screens](#changed-cli-screens).

The reread protocol is compatible with this. If the reread finds a newer action
B, the agent executes it and writes no ready file, so B is never sent. If B is
published after the agent wrote ready, the agent never saw B, so it is sent.

A reissue under the same action UUID has a new digest and is therefore unsent;
the agent is idle and waiting, so its ready receipt authorizes the send. If the
older prompt is still unsent in an Antigravity or Muse prompt box, it no longer
matches the current message, so the send is refused without a charge. Inspect
the terminal and clear that text to resume delivery. An owner reminder would be
typed after it.

## Keystroke safety

Every automatic send passes these checks, re-read before each key batch:

- the pane gate: pane alive, not in copy mode (`owner-typing`), input enabled,
  and the harness in the foreground;
- atomic tmux screen and cursor capture (`capture-pane -ep -S -40` chained with
  `display-message` for `history_size`, `cursor_y`, `cursor_flag` and
  `cursor_shape`), so a hidden cursor or a cursor outside the live input box
  refuses Codex, Muse, Copilot and Grok (and blocks isolated selection rows
  below Claude's box). A malformed cursor line or out-of-range row treats the
  capture as unavailable (`pane-capture-unavailable`);
- the vendor prompt checks: trust dialogs, Claude usage-limit screens,
  Antigravity's verify overlay, a visible composer (never footer wording), and
  live turn chrome above the composer where an Escape-bearing submit or steering
  Enter would disrupt the turn;
- status-area-free vim/INSERT prelude selection, and an empty prompt box for
  Codex, Antigravity, Claude, Muse, Grok and Copilot (an owner draft would be
  submitted with the prompt). Codex requires a closed box or its dim placeholder
  for both typing and restarts; its Vim NORMAL mode is detected from tmux
  `cursor_shape` (`block` sends `i`, `bar` does not, and an empty or missing
  shape defers new text and Space with `codex-composer-not-ready` because
  automatic delivery requires tmux 3.6 or later — a complete pending message,
  restarts and owner reminders still proceed). Claude and Copilot read
  `editorMode` from their clone-local `settings.local.json`; when set to `"vim"`,
  automatic delivery sends an idempotent `Escape` then `i` on a confirmed-idle
  empty composer (never mid-turn, and Copilot reserves send credit only right
  before typing literal text while `resolveNudgeKeys` and `remind()` keep
  stripping `Escape`).

Antigravity draws `>` between two rules. That box stays on screen during a turn,
so it shows where to type, not that the agent is idle. A row above it that starts
with a braille spinner means a turn is running, whatever text follows, and so
does a `Thinking…` row above it. Turn chrome is never read below a closed box.
A dialog, choice, key instruction or multi-row slash menu below the box blocks,
because Enter would answer it. Ordinary status rows (including hidden or
multi-line custom status lines) and background-task/subagent rows are ignored.
The older layout without rules needs an empty `>` row, a visible vendor name
above it and no dialog below (and is never restarted or used for first review
pastes).

The vendor's own hint in the box counts as empty: Claude's dim suggestion and
Antigravity's startup hint, in palette color 103 or, from CLI 1.6.5, bright black
(SGR 90). Unknown suggestions get the Space test described below. The
box ends only at a rule with the same column and width as the one above it, so an
indented divider or marker belongs to the draft, and so does any other row in the
box, indented or not. If no matching rule closes Claude's box, only an empty first
row with nothing but a rule under it passes. The rule above Claude's prompt can hold
a label.

**Unknown suggestions.** At any automatic handoff, including a resend or a
relaunch, Claude, Codex, Antigravity, Muse, Grok and Copilot may show unfamiliar
sample text. Coord tests it with one uncharged Space only in a recognized, focused
input with no running turn, dialog or Vim command mode. Claude, Antigravity and
Copilot need a closed box (and Copilot/Claude skip Space when `editorMode: "vim"`
is configured). Codex needs a visible cursor inside the input, a known non-`block`
cursor shape, no running turn and no dialog or choices. Muse needs its top and
bottom rules, and Grok needs a known visible cursor inside its closed box. The
restart check itself never presses a key.

Coord reads the screen up to three times to allow for a delayed repaint.
Delivery proceeds only if the input clears and stays empty until typing starts.
Changed text, even a draft containing the action ID, stops this attempt. A real
draft can gain one space at the cursor. Coord leaves it there because deleting it
could remove newer typing. Later polls skip the same text, including a space
inserted in the middle. Once the input clears, the same suggestion can be
tested again if it reappears. If a dialog interrupts delivery, coord checks for
it again on retry and just before typing. Claude and Codex require the complete
current message for submit-only recovery on these retries, so an edit that
added the action ID alone cannot trigger Enter. The test spends no send and
creates no hold.

Any other Claude layout is refused unless its prompt is seen to be empty: a bare
marker, or one with only the dim suggestion, and no indented row under it. A
permission menu, a shell command or a screen with no `❯` prompt marker is refused
too (footer mode strings such as `auto mode` or `-- INSERT --` never prove a
prompt). Below Claude's input, explicit confirmations (choices, key instructions,
questions with answers, or multi-row slash menus) always block ordinary delivery
for both new and pending messages; an isolated selection marker such as `❯ main`
passes while the cursor is inside the box and blocks only if a known cursor is
hidden or outside the box. With no rule above the prompt, unindented text under
an empty first row is read as status text, not as a draft.

The live input is the last prompt marker at or above a visible tmux cursor (so a
status row such as `❯ main` below the box cannot become the input). An earlier
marker is used instead only when the last one is part of its draft, or is in an
indented status row under its box. A blank row or unindented prose between them
makes the earlier one history. The exception is a lone `›` after a blank row under
Codex's unboxed prompt: Codex paints its placeholder in an empty prompt, so that
is read as a draft and refused.

If the prompt holds only this action's message, coord presses Enter instead of
typing it again. Pending-prompt detection reads only each vendor's bounded input
rows (never status rows below the composer); without a box, the input must start
with this action's message. Antigravity and Muse must hold the complete current
message, and so must Codex when tmux reports no cursor shape. Outside the Space
check above, Claude and Codex match the action ID in their bounded input rows. An
ID shown in a status line or footer never counts. In Codex, nothing under its dim
placeholder counts as typed, and a dialog below the input blocks Enter.

Muse, Claude and Codex are read once more just before the first key. If the
message has appeared or gone since, or Codex has entered or left Vim Normal mode,
the chosen keys no longer fit and coord defers.

A refusal before any key costs nothing and is retried on a later poll. A
transport failure after reservation keeps its durable charge and creates a
`delivery-uncertain` hold. The 60/120/240-second repeat spacing and the
four-send budget remain as a backstop.

Codex and Claude receive one tmux command batch: literal prompt text
followed by actual submit-key events, with blocking `run-shell` sleeps of 300 ms
after the text and 150 ms between submit keys. AGY keeps its separate
literal-text/Enter delivery and delays.

Grok Build (agent id `grok`, or `cursor` in an upgraded workspace) is checked
before each key. The pane must run a Grok 2.x host and show its closed composer
box inside the visible viewport with no running turn and no dialog below it
(custom single-line, multi-line, or hidden footers are all accepted). On terminals
of 140 columns or more Grok opens a sidebar on the left. Coord strips the sidebar
divider on the box rows and preserves full-width status and dialog rows below it.
Focus requires a known, visible tmux cursor inside the box rows; a missing cursor
is treated as unfocused, so neither text, Enter nor a focusing Space is sent
without cursor evidence. When a known cursor is hidden or outside the box and the
composer shows only Grok's `Build anything` hint, coord presses Space to return
focus and otherwise waits. Text is typed only into a focused, empty composer, or
one holding only Grok's own gray italic suggestion, which typing replaces.
The screen is then read again. Enter requires the exact typed message. If this
delivery's Space test cleared a suggestion, Grok may have kept one leading space.
Coord accepts it only for that delivery. A Space used to focus the box or sent
on an earlier poll gives no such allowance. If the same message was already waiting, only Enter is
sent. Sign-in, trust and permission screens replace the composer (or appear as a
dialog below it), and Enter would answer them, so they block both keys. Owner
sends skip these checks, but still press Space first when a known cursor is
unfocused over the `Build anything` hint, and only Enter when the same message
is already waiting in a focused box. A refusal after the text was typed becomes
a `delivery-uncertain` hold.

### Changed CLI screens

A CLI update can change a box rule or prompt marker that coord looks for (custom
and reworded footers no longer need hook evidence). When the hooks show the agent
is idle, coord accepts a changed rule or marker if the prompt itself is still
recognizably empty. The evidence is this session's `ready` receipt and `Stop`,
both after the last send, with healthy hooks and no open tool call. A tool,
prompt, send or new session clears it, and a replaced session has none until it
has been sent a prompt.

This excuses only `antigravity-no-prompt` and `claude-no-prompt`, never in a
watchdog resend, and only with the vendor's process in the foreground. Drafts,
menus, numbered choices, questions, rows that say what to press and running turns
are still refused. The evidence is read again just before the first key. Such a
send is journaled with `readiness: "hook-idle"`. This evidence never authorizes a
send by itself.

If the screen is refused for a minute while the hooks report idle, coord logs
one `[WARN]` line and repeats it every three minutes while it lasts. Time held
at the pane gate does not count. A different code that lasts a minute gets its
own line. The journal keeps its usual single `nudge-deferred` event for that
action and code. The line names the refusal code and the CLI version: from this
session's containment probe, else the version seen at issue start, else `version
unknown`. Inspect the terminal and clear any text or menu. If the prompt is
empty and idle, the display has probably changed: send the action with `n` and
report the code and version.

## Acknowledgment is display-only

`UserPromptSubmit` (Codex and Claude) matching
the current action UUID and digest marks the action acknowledged for the status
report, and resolves that attempt's `delivery-uncertain` hold. It never gates or
triggers a send. There is no acknowledgment timer. Grok reports no such event.

## Stall watchdog

Once a minute, for each agent that owes work, the coordinator fingerprints:

1. the Claude or Codex session transcript's modification time and size;
2. the tool-hook sequence (`PreToolUse`/`PostToolUse` for Claude and Codex,
   invocation hooks for AGY; none for Grok);
3. a digest of the pane above its last composer line, so the owner's draft and
   the footer are ignored while spinners and timers count.

The agent is quiet when the fingerprint is unchanged since the previous check
and no tool call is open (a `PreToolUse` without its end). Hook or journal
silence alone never counts as quiet. On the first quiet check the current action
is resent once through the same keystroke-safety checks; if the composer still
holds this action's unsent prompt, only the submit keys are sent. Still quiet
after that, one `[WAIT]` line names the agent, the action and how long it has
been quiet, and `nudge-deferred` is journaled with `code: "stalled"`. There is
no further resend. Both outcomes are durable for that action and digest.

Grok is the exception: with no acknowledgment, silence cannot show whether it
already has the action, so the watchdog reports `[WAIT]` once and never resends.

Resends (watchdog and owner) begin with `If you already wrote complete for this
action, only write its ready file.`, so a resend that crosses a just-finished
turn cannot redo the work.

## Workflow truth outranks everything

For Git-mode actions, `complete` plus a pushed commit proves the action arrived.
For ballot response-mode actions, workflow truth is the completion marker
(`response <actionId>`) plus an accepted private response, and the gate advances
only after the coordinator publishes that roster's evidence batch. Completing an
action also clears a legacy degraded alert already raised against it.

## Reason codes

Every refusal carries one of these, plus a `stage` saying where in the attempt
it happened (`gate`, `prompt`, `antigravity-recapture`, `mid-send`).

Pane gate (`GateReason`):

| Code | What was observed |
| --- | --- |
| `pane-dead` | the pane is gone |
| `pane-unknown` | coord could not read the pane's state; ordinary work is held as `harness-gone`, a final review waits until its terminal is identified again |
| `owner-typing` | the pane is in copy mode, or the owner is typing |
| `input-off` | the pane has input disabled |
| `foreground-mismatch` | the foreground process is not the agent's harness (`detail` names it) |

Prompt readiness (`PromptBlockedReason`):

| Code | What was observed |
| --- | --- |
| `trust-dialog` | the harness is on its trust-this-folder prompt |
| `claude-no-prompt` | no idle prompt is visible |
| `claude-usage-wait` | Claude is waiting for a usage limit |
| `claude-composer-not-ready` | Claude's input is unclear, holds a draft or changed before typing |
| `grok-turn-chrome` | a turn is in flight |
| `grok-no-prompt` | Grok's composer is not visible; it may be waiting for sign-in, trust or a permission answer |
| `grok-composer-not-ready` | Grok lacks focus, the input did not clear or the typed message failed the exact check above |
| `antigravity-turn-chrome` | a turn is in flight, shown by a spinner row, a live status word or `esc to cancel` |
| `antigravity-verify-overlay` | the account-verify overlay is up and discards keys |
| `antigravity-no-prompt` | splash, no prompt yet, or a menu below the prompt |
| `antigravity-composer-not-ready` | Antigravity's prompt box still holds other text or changed before delivery |
| `codex-turn-chrome` | Codex's `Working (… esc to interrupt)` status line is up |
| `codex-composer-not-ready` | text remained, the layout was unrecognized, the cursor was outside the input, tmux reported no cursor shape (`tmux` < 3.6) or the Codex input changed before typing |
| `muse-turn-chrome` | Muse's busy line with its elapsed timer (`(3s · esc to interrupt)`, possibly shortened or clipped) is up; Enter would steer that turn |
| `muse-no-prompt` | no Muse composer box (top and bottom rules), cursor hidden/outside the box, or a dialog or multi-row slash menu below it |
| `muse-composer-not-ready` | the Muse composer still holds other text or changed before the final recapture |
| `copilot-turn-chrome` | a Copilot turn is in flight above the composer |
| `copilot-no-prompt` | no closed Copilot composer box, cursor hidden/outside the box, or a dialog below it |
| `copilot-composer-not-ready` | the Copilot composer holds other text or the typed message failed the exact check before Enter |
| `pane-capture-unavailable` | the pane capture was empty or its tmux cursor metadata was malformed or out of range |

In-flight status words (`Thinking`, `Working`, `Generating`, `Running`) match
only at the start of a line, after whitespace or a spinner glyph, and only with
a trailing ellipsis or timer. A quoted or bulleted line is prose and must not
read as chrome.

## Journalling

Every automatic readiness refusal appends a `nudge-deferred` event carrying
`layer`, `code`, `human`, `gateWaiting` and the hook health. `gateWaiting` is
true while the action is out and unanswered; the line reaches normal stdout only
then, and an unchanged code repeating on later ticks stays verbose. Sends record
`nudged` with the reason (`initial`, `idle`, `reissue` or `resend`) and, for a
ready-authorized send, `readyFor`. A late submission hook that resolves
uncertainty records an automatic `hold-released` event with
`reason: "prompt-submitted"`.

## Issue 177 incident evidence (issue 195)

The retained issue-177 journal separates idle observation, terminal injection and
workflow completion. These are its UTC timestamps on 2026-10-11 and journal
`sequence` values:

| Time | Sequence | Recorded event |
| --- | --- | --- |
| 00:21:06.554 | 2707 | Cursor implementation submission validated |
| 00:21:31.431 | 2737 | Cursor Stop recorded as idle |
| 00:28:18.076–00:35:21.813 | 2900, 2954, 2987, 2995 | Four comparison sends without a matching prompt-submit acknowledgement |
| 00:36:06.447 | 2999–3000 | Automatic budget exhausted; hold `01edf7dd-e0b8-46d0-88b4-963dc4751100` paused the issue |
| 16:12:03.734 | 3003–3004 | Owner released that hold and reset the automatic allowance |
| 16:12:06.114, 16:13:07.161 | 3006, 3009 | Automatic sends resumed |
| 16:13:28.235 | 3010 | Prompt-submit callback reported working |
| 16:19:01.110, 16:19:01.292 | 3121, 3123 | Comparison ballot delivered and acknowledged |
| 16:19:17.186 | 3145 | Ballot validation failed: private response file missing |
| 16:19:27.034 | 3158 | Cursor Stop recorded as idle |
| 16:20:02.415, 16:20:03.561 | 3180, 3181 | Corrected ballot action sent, then automatic idle observation reported already used |
| 16:22:52.519, 16:23:51.203 | 3182, 3195 | Next prompt-submit callback, then valid ballot accepted |

The overnight wait was the approximately 15-hour-36-minute hold, even though
Cursor's idle transition had been recognized. The old owner path shared automatic
readiness and the 60/120/240-second repeat delays, so the operator could not use
`n` as an independent recovery action. Injection consumes an idle observation;
`idle-transition-already-used` describes that automatic duplicate guard, not a
claim that the agent is working. The status explanation now says so and points to
`n` for owner delivery.

The old journal did not record the owner's request timestamp or the exact early
return behind its combined “readiness, send spacing or a hold” message. Nor does
it retain the historical pane captures showing why Cursor failed to acknowledge
the sends. Spacing and a same-action UUID remaining in scrollback are possible
explanations for particular waits, not established terminal observations. The new
owner outcome records provide specific causes without changing automatic
lost-delivery proof or equating an idle line with a valid submission.
