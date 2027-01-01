# Issue 403 — Separate composer evidence from status text

## Exact File List to be changed or deleted

- `src/tmux.ts` — bound the live input, consume the same evidence on every automatic key path and restart check, and separate focus and editor state from pane prose.
- `docs/readiness-policy.md` — update the vendor rules, hook fallback, pending and retry behavior, suggestion probe, restart proof and refusal table. Explain which ambiguous layouts defer and how explicit owner sends differ.
- `test/tmux.test.ts` — revise the parser, delivery and restart cases and the fake runner's terminal facts.
- `test/support/runLoopFixture.ts` — give safetyFixture realistic vendor inputs and terminal facts instead of treating the combined three-marker IDLE_PANE as proof of an empty editor. Keep shared exports for unrelated callers.

No deletions.

## Exact file list to be created

None. The terminal controller and its existing fixtures already own these decisions.

## Reuse and Scope

Keep TmuxController, its runner, capturePane's public string result, pane gate, authority checks, send credit, split sends, polling limits and review identity guard. Leave OpenCode pull delivery, owner overrides, hook lifecycle and scheduling intact. No new dependency or persisted calibration.

1. Use paneRows and PaneLine.row to retain physical gaps and ANSI evidence. Extend the existing composer results to expose above, input and below slices. Select a complete live frame before interpreting marker-like status rows. Exclude stale scrollback frames and reject ambiguous competing inputs. Use ruledComposer for Claude, Antigravity and Copilot, retain Muse's opening voice rule and closing divider and Grok's closed sides and corners. Limit withoutGrokSidebar's divider requirement to the framed region, preserving full-width overlay rows. Remove control-bar, path, model, shortcut, footer-count and indentation checks. A complete bottom edge may be the last painted row.
2. Replace codexTail and codexDriftTail with codexInput throughout, including strictRefusal, retry, suggestion, pending, diagnostic and restart paths. Keep closingRule's column alignment, CODEX_GAP and the dim placeholder proof. A bare unboxed marker alone cannot prove emptiness. Never truncate a boxed draft at an internal gap. For legacy Claude and Antigravity share a physical-row fallback between promptProblem, claudeInput, antigravityPrompt and reviewComposerReady. Require an isolated input with a clear separator or pane end and reject contiguous earlier markers, unknown continuations and broken frames. Require an empty-only placeholder or independent input boundary if a blank line could be part of a draft. Never strip a presumed last status row. For pasted text require wholePromptPending across the entire bounded input before Enter.
3. Run harnessPromptReadiness, paneHasBusyIndicator, vendor turn checks and paneActivityDigest on the appropriate live region. Require an actual prompt for readiness. Check turn indicators immediately above the input, including Claude interruption, Antigravity Thinking and Grok stop. Remove whole-pane mode and busy matches and the Codex automatic mid-turn bypass. Retain trust, auth, usage and verification vetoes on live screens including replacements without a composer. Use dialogRow and claudeDialogRow for negative overlay evidence below a box, narrowing loose question or arrow matches to actual choices, confirmation instructions or dialog structure. Never count footer prose, action IDs, mode labels or spinner words as input or activity. Preserve the existing redacted Codex detail.
4. Establish independent focus and mode evidence before enabling automatic keys. First compare same-size live captures with status hidden for Grok focused versus transcript (empty and identical pending text) and Claude/Codex insert versus normal/visual. Obtain tmux cursor_flag, cursor_x, cursor_y and pane_height with the targeted capture in one runner command queue, separating metadata from text internally. Map viewport coordinates to physical rows from the bottom including blank rows. Use visible cursor placement within the live input for focus only where the paired captures distinguish it. For software cursors use a verified in-input ANSI caret difference. Never infer insert mode from position alone. Reuse readClaudeEditorMode for managed non-Vim settings, honor explicit editor configuration and use a verified mode-specific caret signal for modal editors. Record the measured differences in test fixtures. If states coincide or evidence is unavailable, defer the affected automatic operation and report the unsupported state. Do not guess a mode, inject speculative i/a/Escape, or treat a hidden footer as focus. Keep Grok's existing focus Space only for the independently identified empty, unfocused styled Build anything hint, then require fresh focus. Never focus a draft or pending message with Space.
5. Apply that evidence to resolveNudgeKeys, vimInsertPrelude, idleInput, idleScreenProblem, proofRefusal, splitSendRefusal and fresh captures before subsequent keys. Remove codexVimNormal and footer-derived prelude choices even for owner sends, preserving configured keys. Reject lost focus, command mode, busy state or dialogs before probing, reserving or submitting. Preserve the existing bounded suggestion Space test only for otherwise safe inputs. Use typed rows exclusively in pendingPromptInComposer and require the complete expected nudge for submit-only delivery so edited drafts containing the ID cannot pass. Recheck pasted review text and dialog state after the delay. Hook idle cannot override an ambiguous input. Remove the obsolete Codex drift override and keep unrelated hook handling. Restart inspection stays read-only.

## Tests

Extend existing cases in `test/tmux.test.ts` with runnerWithPrompt, claudePane, boxed and unboxed Codex captures, grokScreen, clipped, besideSidebar and existing Muse, Antigravity and Copilot fixtures.

- For each of the six vendors compare a closed input ending at its border with the same input plus three arbitrary rows. Three exceeds both former row caps. Include misleading mode, focus, busy and action-ID text. Verify readiness, automatic send, no false pending match and supported idle/restart checks. Reuse one custom row in existing single-line cases. Change old missing-footer failures to successes and keep a genuinely missing border as the negative control.
- Update existing draft, pending and review tests with changed tails. Cover wrapped exact text versus owner edits, blank-line continuations, unboxed placeholder versus ambiguous marker, sidebar overlays and a dialog appearing before Enter. Check actual keys and reservations. Keep running-turn, trust, permission and verification refusals with footer hidden.
- Replace footer-only unfocused and Vim simulations with the paired independent observations above, keeping status identical. Exercise a focus or mode change on the existing recapture and unknown evidence. Assert no unsafe key or restart. No extra retry loops, repositories or clones.

Run `pnpm exec vitest run --config vitest.config.ts test/tmux.test.ts test/runLoop.recovery.test.ts` in full. The latter exercises safetyFixture handoffs. Confirm the paired live observations separately before claiming focus or mode support.

## Alternatives Rejected

Expanding regexes or retaining a hook-only fallback still couples normal delivery and restart to vendor copy. A startup token probe needs permission to type before proving safety, can disturb a draft, and cannot establish later focus. Dropping all checks below the box would permit Enter into an overlay.

## Risks and Mitigations

The baseline Grok unfocused fixture changes only footer bytes. Identical remaining pixels cannot distinguish the two states. Cursor behavior is an implementation validation gate, not an established vendor guarantee. If no independent discriminator exists, report the specific vendor and layout as blocked for full acceptance rather than weakening the safety checks. Similarly, a custom line identical to a real dialog may need a conservative refusal. Keep negative matches specific and test benign lookalikes. Recompute geometry on each capture to tolerate scrolling, resizing and status height changes.

## Conclusion

Use the same bounded input for delivery, pending detection and restart. Acceptance requires unchanged behavior under status replacement or removal for all six vendors and independent evidence that unsafe keyboard states still defer.
