# Issue 283 — Codex boxed composer readiness

## Exact File List to be changed or deleted

- `src/tmux.ts` — Adjust `codexTail` to recognize the painted lower edge of the Codex input box. Attach a bounded description of the observed composer to a Codex composer refusal in `TmuxController.nudge`.
- `src/runLoop.ts` — Update the Codex refusal text in `DEFERRAL_RATIONALE` and include the sanitized observation in the operator's ordinary wait message.
- `test/tmux.test.ts` — Add the reported ANSI capture and exercise automatic delivery, draft protection and pending-prompt recovery through the existing Codex tests.
- `test/runLoop.test.ts` — Cover the operator-visible message and journal record for a Codex composer deferral.

## Exact file list to be created

None. The existing test files already hold the pane fixtures and delivery tests.

## Reuse and Scope

1. Keep `paneLines` as the source of `PaneLine.raw` and ANSI-stripped, trimmed `PaneLine.plain`. It already removes blank padding. In `codexTail`, locate the last `›` and the first recognized footer as today. For the boxed layout, recognize a standalone horizontal rule immediately above the marker and one immediately before the known footer. Match the full visible line using the horizontal box-drawing characters `─━═┄┅┈┉`, independent of SGR color and pane width. Exclude just the bottom frame row from the composer slice. Keep the marker row and every intervening nonblank row, including any rule a user typed inside the box. Keep the current unboxed and footerless parsing paths. Continue to require every row from the first footer to match `CODEX_FOOTER`. Its anchored prefixes already accept both status rows in the report, including the model, warning count and shortcut suffixes.
2. Both `codexComposerEmpty` and `pendingPromptInComposer` already consume this slice. Let the former require a single marker row and call `composerLineEmpty` with its raw SGR text. Let the latter join only composer rows for its existing whitespace-insensitive UUID check. This preserves the submit-only path for wrapped prompts and the footer read by `codexVimNormal`. Keep Muse's independently measured rule and footer grammar.
3. For `codex-composer-not-ready`, build `NudgeOutcome.detail` from the capture that actually failed, including a refusal on the last recapture before sending keys. Reuse the parsed Codex rows. Report the detected line count and the first unexpected row number. Show at most eight allowlisted horizontal-rule glyphs plus an ellipsis for a long rule. Represent ordinary or mixed text with a fixed redaction, and an unrecognized tail with a fixed layout message. A diagnostic should never copy owner prose, paths, terminal controls or transcript text. This needs at most one local formatter for the two refusal sites.
4. Reuse the existing `result.detail` path through `journalDeferral`. For this code, have the normal `[WAIT]` line explain that coord could not confirm an empty Codex prompt, include the safe observation when available, and tell the operator to inspect the Codex window, clear any draft to resume automatic delivery, or press `n` and select Codex to send an owner reminder. Keep the machine-readable reason and its per-action deduplication key. Other reasons can carry unrelated detail and retain their current presentation. [Owner's operator UX note](https://github.com/gwhizoftv/4horsemen/issues/283#issuecomment-7430358979)

## Tests

- In `test/tmux.test.ts`, place the five-line fixture beside `codexPane`. Transcribe the issue's 80-column RGB rules, bold marker, dim placeholder and resets, colored `Context 87% left` footer and shortcuts/warning row. Feed it to the existing nudge runner and check the literal action prompt and exactly one Enter. The current code returns busy before sending either. Exercise blank padding and a second horizontal rule style as variants of that fixture. Keep the existing unboxed fixture and expectations for Vim modes and the pre-send recapture.
- Use the same fixture with the editable content replaced. A non-dim single-line draft (even the placeholder words), a wrapped continuation below an empty marker, and a divider-only continuation inside the box must each yield `codex-composer-not-ready` and zero keys. Assert the line observation and redaction. With a pending action UUID split across two composer rows, assert `pendingPromptInComposer` succeeds and `nudge` sends only Enter. Put the same UUID only above the composer or in the recognized footer and assert it does not match. An unknown row after the footer must still defer.
- In `test/runLoop.test.ts`, reuse `fixture`, its injected `TmuxController`, captured `log` and `readJournal`, following the neighboring delivery-deferral test. Give the controller a Codex draft with a distinctive private string. Assert the first normal wait line contains the parsed observation and recovery hint, the journal contains the stable code and redacted detail, and neither contains the private string. A second tick for the same action produces no duplicate.
- Run `pnpm exec vitest run --config vitest.config.ts test/tmux.test.ts test/runLoop.test.ts` during implementation. The repository defines `pnpm check:fast` for lint, typechecking, fast and system tests, and `pnpm check` for the full build and checks including e2e. Follow the assigned verification mode for those suites. Validate headings, file map and evidence for this plan submission.

## Alternatives Rejected

Filtering all separator-looking rows from the capture could erase user input or change another vendor's readiness decision. Matching the English placeholder or branching on a CLI version would couple readiness to copy or packaging. Loosening the footer to accept arbitrary text could allow a later dialog to count as an idle prompt. Printing even a short literal excerpt of arbitrary text could put the beginning of a private draft in the journal.

## Risks and Mitigations

An unboxed owner draft can contain a standalone horizontal rule. Recognizing a pair of frame edges around the marker and input, and consuming only the footer-adjacent edge, preserves that row as input in the old layout and preserves a second rule inside the new box. An unfamiliar or clipped layout may still defer. The operator can distinguish that case from detected input using the sanitized diagnostic. Use the capture from the failing check so a draft that appears between polls is described accurately.

## Conclusion

The shared parser change lets automated delivery proceed on the reported empty Codex 0.174.0 screen. The same parsed boundaries protect owner drafts, recover an already-pasted action, and give the operator an actionable explanation when delivery must wait.
