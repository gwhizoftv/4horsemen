# Issue 355 — Claude status lines and startup suggestions

The screen in [issue 355](https://github.com/gwhizoftv/4horsemen/issues/355) has an empty, closed Claude prompt. The token counters below it trip the shared dialog pattern. There is also a separate failure on delivery when the new CLI paints an unfamiliar sample in its input. Keep inspection of the old process read-only. Test a possible suggestion only when coord already has permission to deliver a message.

## Exact File List to be changed or deleted

- `src/tmux.ts` — distinguish Claude status text from interactive controls, report the blocking row and share the existing one-Space check across automatic delivery adapters.
- `src/terminal.ts` — add an optional startup flag to the `nudge` method of `TerminalAdapter` and document the uncharged check.
- `src/runLoop.ts` — pass startup context from the `deliver` method of `CoordinatorRunLoop` using the lifecycle and cursor already read for the send.
- `test/tmux.test.ts` — extend the scripted restart and automatic delivery cases.
- `test/runLoop.workflow.test.ts` — extend the existing Codex JOIN retry case to exercise the startup option through the real delivery path.
- `docs/readiness-policy.md` — explain restart evidence, quoted waits, and when a Space may be left in a draft.
- `docs/setup-workspace.md` — qualify the Muse paragraph that currently treats every unfamiliar hint as a draft. Link to the shared policy.

No deletions.

## Exact file list to be created

None. The existing adapter, tests and operator documentation cover both paths.

## Reuse and Scope

### Deciding whether to restart

1. Keep `paneLines`, `inputRow`, `closingRule` and `ruledComposer` as the authority on which rows make up the live box. In `inputProvenEmpty`, still require precisely one empty or measured-placeholder row via `composerLineEmpty`. Any other input or continuation blocks. Retain the exact `UNBOXED_FOOTER` and earlier-marker checks, `codexProvenEmpty`, foreground and mode checks, both independent captures and the conditional replacement in `restartPane`.
2. For rows strictly below a closed Claude box, use positive evidence of interaction. Factor the existing per-row selection and choice checks so a search can return the first matching `PaneLine`. Use `unframed` for matching. Keep selected entries, numbered options, yes/no prompts, permission and confirmation questions such as “Allow this command?” and “Continue?”, and keyboard instructions. Recognize arrows coupled to navigation or selection, key/action pairs such as “Enter to confirm · Esc to cancel” and “enter Select”, and imperative “Press any key” or “Press Enter” instructions, including after a keyboard label. Require words separated as instructions, so a hyphenated branch segment cannot act as a key binding. Arrows alone, a trailing question mark alone and isolated key names are insufficient. Apply this distinction only to Claude's closed box. Keep the conservative `dialogBelow` behavior for Codex, Antigravity (including `TASK_ROW`) and uncertain layouts.
3. Carry the cause through `idleScreenProblem` instead of collapsing every failed proof to a boolean. Use the deciding row from that capture, including for a menu cursor, a live `claudeTurnChrome` hint above or below the prompt, or an identifiable trust or usage banner. Retain the public readiness result shape and all existing vetoes. Share matching predicates with the boolean callers. Never scan for an arbitrary last line to quote. Return a short reason such as ‘a dialog is open below its prompt on row 5, "↑/↓ Navigate  enter Select"’. Use the 1-based capture row, strip ANSI and remaining controls, mask secrets with `redactDiagnostic`, bound the excerpt and escape quotes. Preserve ordinary visible spacing. For a draft or an ambiguous continuation, identify the offending row and quote the marker with `[text redacted]` in place of private input. Keep a specific reason without a quote when no row exists, including an unreadable screen or missing prompt.
4. `PaneRestartOutcome.reason` already reaches `reviewWait`, the persisted assignment, the owner's [WAIT] line and status. Keep that route and its deduplication. Never include an entire capture, submit draft text or press a key to establish restart safety.

### Delivering to a newly started agent

1. The current Antigravity check already tests unknown text. Preserve its existing eligibility, including its guarded review send. For the other adapters pass an optional `startup` flag on the existing nudge options, default false. Set it for an authorized, still ordered first JOIN with no previous acceptance or send, or a fresh unused session (`sessionUnused`, including a confirmed new reviewer). Exclude watchdog resends. JOIN covers Muse and Grok, which have no session callbacks. A ready receipt alone does not turn a later draft into a candidate. Leave delivery authorization, reservations, holds, timing, owner `remind` and pull-only agents such as OpenCode unchanged.
2. Keep measured styles and pending messages on their current paths. Only consider a new probe on the initial composer refusal for unfamiliar, visible first-row content. Require a single unambiguous live input row for the new adapters. Use `codexInput` with `codexTail` and matching box or known separated footer for boxed and unboxed Codex, `ruledComposer` or the strict single known footer layout for Claude, `museComposer` with its exact footer, and a focused `grokComposer` via `isGrokSeat` (also legacy Cursor). Exclude the Grok borders and sidebar. Keep `grokAwaitsFocus` separate, with no second Space on a focus attempt. Reject malformed layouts, continuation drafts, dialogs, trust screens, usage waits, active turns and modes where Space is a command. Check actual vendor readiness even when normal delivery can queue a Codex turn or accept hook-idle drift. Never probe a pending message, a recapture-only refusal or a partial send.
3. Extract the Space operation from `TmuxController.nudge` into a private helper shared with `deliverGrok`. Reuse `spaceTested` keyed by target and normalized visible composer content, ignoring trailing spaces, styling, borders and footer changes. Recheck authority and `injectionGate` immediately before the key. Require the vendor in the foreground and keep the `sendKey` review identity guard. On the new paths confirm the same eligible candidate before touching it. Use `harnessPromptReadiness` with `claudeTurnChrome` for Claude and `turnHintAbove` for Codex, since the usual send policy can allow a running turn. Send one Space without `reserveSend`. Never backspace or clear the line. Remember the tested content across polls until it changes or the composer is observed empty.
4. Reuse the existing bounded repaint wait (at most three reads with `NUDGE_AFTER_TEXT_MS` to tolerate lag). Retry only while the same candidate remains. A changed draft, newly pending prompt, lost authority, changed mode, busy screen or dialog stops the attempt. Require positive evidence the recognized input is now empty. A successful pending-message match alone cannot establish this. Otherwise return the existing busy outcome without a charge, text or submit. On success choose keys from the refreshed screen, run the ordinary pre-send checks again and reserve exactly once for the message. Preserve Antigravity's delayed recapture and review paste check, Claude and Codex Vim selection, Muse's full-prompt check and Grok's exact message verification before Enter.

No new dependency, stored lifecycle state, terminal backend, reviewer eligibility or retry budget is needed.

## Tests

Use the existing scripted `TmuxRunner`, `noopSleep`, `commandsIn` and pane builders. No new live sessions, Git repositories, remotes or clones.

- In `test/tmux.test.ts`, extend “restarting a final reviewer in place”. Pass the literal issue capture with both token arrows and all four footer rows through `over`. Add one `claudePane` with separate benign rows ending in “?” and containing “fix-enter-key”, “fix-esc-key” and “fix-press-key”. Both currently defer and must begin and replace exactly once.
- Retain the existing draft, choice, question and running-turn cases. Expose the deferred reason from `over` for assertions. Put an ANSI-styled “↑/↓ Navigate  enter Select” between innocuous status rows on the second look. Assert the quoted offending row, no escape sequences or unrelated status, no key, no begin and no replacement. Check the reason for an existing draft case by row and redaction. The baseline gives a generic reason. The second look exercises a menu opening after an idle first capture.
- In the same file, use the existing `nudge` and Grok `deliver` fixtures with `boxedCodexPane`, `unboxedCodexPane`, `claudePane`, `musePane` and `grokPane`. A previously unknown startup sample that disappears only after Space must produce one Space, one normal vendor message and submit, and one charge. Include the legacy Grok name through its existing parameterization. Reuse the Antigravity success and review-race cases. For a persistent Codex draft, use two polls on the same controller to prove one Space total and zero charges. Use a replacement draft just before the message to prove no paste after a successful probe. Exercise the startup flag with a real menu and live turn to ensure zero keys. Keep the ordinary no-key draft, pending, focus and measured hint cases intact.
- In `test/runLoop.workflow.test.ts`, adapt “retries an action that a busy pane never injected” with `fixture` and its scripted Codex runner. Show a known footer and an unfamiliar sample until Space. Keep the three ticks to distinguish blocked copy mode, successful JOIN on retry and suppression of duplicate delivery. Assert one probe, one injected action and one charged send. Baseline remains ordered.

During implementation run `pnpm exec vitest run --config vitest.config.ts test/tmux.test.ts test/runLoop.workflow.test.ts` in full, then `pnpm typecheck` and `pnpm lint`. The coordinator owns any configured final suites.

## Alternatives Rejected

Deleting cues from the shared expression weakens unrelated menu guards. Enumerating Claude status formats cannot cover owner scripts. Treating sample wording or an arbitrary color as proof of emptiness could submit a copied draft. Probing every handoff would edit ordinary drafts that today receive no keys.

## Risks and Mitigations

An owner row identical to an interactive instruction cannot be distinguished from the real control in a capture. Defer and quote that row. A Space can remain in an unsent startup draft. Leave it for the owner and suppress repeats, since an attempted undo could delete a concurrent edit. An unfamiliar sample already in the old process still prevents replacement unless its styling proves emptiness. This preserves the stronger safety requirement for ending a process.

## Conclusion

The reported Claude screen can restart without changing the owner's status script. Interactive screens explain the wait. Every automatic delivery adapter can verify a disappearing startup sample before sending, and persistent input still blocks submission.
