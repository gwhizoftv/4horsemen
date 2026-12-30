# Plan for issue 355: status line arrows and startup suggestions

## Summary

Two faults in how coord reads an agent's screen, both in `src/tmux.ts`:

1. **Status line read as a dialog.** `idleScreenProblem` refuses to restart Claude when any row
   below the prompt box matches `dialogBelow`. That pattern includes any `↑` or `↓`, a closing `?`,
   and `enter`, `esc` or `press` inside a branch name. The owner writes that status line, so an idle
   Claude can wait for ever. The wait message does not say which row caused it.
2. **Startup suggestion read as a draft.** When Antigravity's box holds text coord does not know,
   `nudge` presses Space once: a suggestion disappears, a draft does not. Codex, Claude, Muse and
   Grok have no such test, so an unknown suggestion there blocks delivery as if the owner were typing.

The first revision added the guards the reviews asked for: when Space may be pressed, what counts as
cleared, which Claude rows still block, and what the wait message may show. This second revision closes
three gaps from verification: a question above an action and `Cancel`, a leading space accepted in a
later Grok delivery, and Antigravity's account check, which the wait did not quote.

### What I checked

I tried the revised design in a scratch copy, which is not committed. All panes were scripted.

| Check | Result |
| --- | --- |
| Issue screen | baseline refuses; prototype restarts |
| `?` row, `fix-enter-key`, "issue-1/esc", `press-release`, `main ↑1 ↓2` | prototype restarts |
| Key hints, choices, permission questions, a draft | prototype refuses, with the row quoted |
| `Continue?` above `Yes` and `No`; `Overwrite existing file?` above `Overwrite` and `Cancel` | prototype refuses, with the question quoted; no Space |
| `Verifying your account` above an empty Antigravity box | prototype refuses, with the row quoted |
| Unknown suggestion in all five agents | one Space, then sent once |
| Text above a dialog, during a turn, in a Codex menu with or without a footer | no key |
| Draft that names the action ID after Space | one Space, nothing sent, no charge |
| Grok: suggestion cleared, with the Space kept or swallowed | sent once |
| Grok: a tested draft that the owner cleared to one space, then the same or another action | message typed, no Enter |
| `test/tmux.test.ts` | baseline 437 pass; prototype 398 pass, 39 need the updates under Tests |
| Run loop tests (recovery, delivery, workflow, decisions) | prototype: 230 pass unchanged |

I found no capture of the new Codex suggestion. The Space test does not depend on color, so it does
not need one. Nothing here has been tried on live CLIs.

## Exact File List to be changed or deleted

- `src/tmux.ts`
- `src/terminal.ts` (one comment; types and signatures stay as they are)
- `test/tmux.test.ts`
- `docs/readiness-policy.md`
- `docs/setup-workspace.md`

Nothing is deleted.

### A. Claude's status line, in `src/tmux.ts`

- Split `dialogBelow` into `dialogRow(rows, pattern = DIALOG_ROW)`, which returns the matching row,
  and `dialogBelow`, which keeps its signature and result. `DIALOG_ROW` is today's pattern, unchanged,
  so Antigravity, Codex pending prompts and the hook-idle checks behave as before.
- Add `claudeDialogRow(rows)` for the rows below Claude's closed box. It is used in two places: the
  restart check and the Space test in C. A row blocks if it is one of these:
  - a selected entry, a numbered choice, or a "y/n" or "yes/no" choice;
  - `allow`, `approve`, `confirm`, `deny` or `reject`, alone or followed by a word;
  - a question starting with `do you want`, `do you trust`, `would you like` or `are you sure`;
  - `press` followed by `any`, `space`, `tab` or a key name;
  - a key name in brackets, followed by `=` or `:`, or followed by an action (`Enter to confirm`);
  - an `↑/↓` pair followed by an action or a key name (`Use ↑/↓ then Enter`);
  - a row ending in `?` with a bare `Yes`, `No` or `Cancel` row anywhere below it, with or without a
    bullet. This covers a choice between other actions, such as `Overwrite` and `Cancel`.

  Key names and "y/n" do not count inside a longer token such as `fix-enter-key` or "x-y/no-cache".
  Any other row ending in `?` is allowed, as the issue requires.

### B. The wait message, in `src/tmux.ts`

- `codexProvenEmpty` and `inputProvenEmpty` become `codexPromptProblem` and `promptProblem`. Apart from
  the row test in A they apply the same conditions, but return `null` or a reason that quotes the row:
  - `its prompt holds text on line <n>: "<row>"`, at most 40 characters;
  - `a row below its prompt may be a dialog or a draft: "<row>"`, at most 120 characters.
- `idleScreenProblem` also quotes the row for `trust-dialog`, `claude-usage-wait` and
  `antigravity-verify-overlay`, and appends the row found above to `antigravity-no-prompt`. For this the
  trust and account-check patterns become constants, and `claudeUsageWait` becomes `claudeUsageRow`,
  which returns the row. What they match does not change. Of the other refusals, a missing
  prompt has no row to quote and a running turn stays unquoted, as below.
- `quoteRow` strips ANSI and control characters, masks secrets with `redactDiagnostic`, and only then
  shortens, so a cut cannot expose part of a secret. Spacing is kept unless something was masked,
  because that helper also collapses spaces.
- Today's sentence stays when no single row is to blame. `its screen shows a running turn` stays
  unquoted: its timer would make every poll log and save a new reason.

### C. The Space test for every agent coord types into, in `src/tmux.ts`

- Add `idleInput(text, agent)`. It returns the input's text, and whether it is empty, only when the
  screen shows a recognized, idle and focused input. Otherwise it returns `null` and no key is sent:
  - every agent: `harnessPromptReadiness` must pass. It is called directly, so a running Codex turn
    refuses even where delivery itself may queue behind one;
  - Claude: a closed box, no `claudeTurnChrome`, no `claudeDialogRow` below, no Vim command mode;
  - Antigravity: a closed box with no `dialogBelow` row;
  - Codex: a known footer row, no Vim Normal mode, no choice or key hint on the first row once its `›`
    is removed, and no `dialogBelow` row after it;
  - Muse: its parsed composer;
  - Grok: a focused composer, read without its right border.
- Move the existing block out of `nudge` into a private method, `testSuggestion`, with the same gate
  check, review-pane guard and three reads. It succeeds only when a fresh capture shows an empty
  `idleInput`. If the text changed instead, it stops with the original refusal: no text, no Enter and
  no charge, even if the new text names this action.
- `nudge` calls it for any `<agent>-composer-not-ready` refusal unless this action's own prompt was
  already waiting. After a successful test, each capture before the first write must still be empty.
- `deliverGrok` calls it before typing. Grok's box is compared exactly, so when this same call's Space
  test succeeded, the check before Enter also accepts the message with one leading space. The allowance
  is a local variable: a failed test, an earlier poll, another action and the Space that only moves
  Grok's focus never grant it. Every other comparison stays exact.
- `spaceTested` keeps the text of `idleInput`, so Grok's border no longer hides the added Space. It is
  cleared for every agent once its input is seen empty or its own message is waiting.

An unchanged draft still gets only one Space, is never submitted and costs no send.

### D. Comment and documentation

- `src/terminal.ts`: the `nudge` comment says only Antigravity's box gets the Space; name every agent.
- `docs/readiness-policy.md`: which rows below Claude's box block a restart; that the wait quotes the
  row with secrets masked; that the Space test covers all five agents, under which conditions, and at
  any handoff, resend or relaunch, not only at startup, so it can add one space to an unfinished
  draft; Grok's leading space; and the matching refusal-code rows.
- `docs/setup-workspace.md`: the Muse paragraph says unknown text is an owner draft; add the Space test.

## Exact file list to be created

None. Every change fits an existing file.

## Reuse and Scope

Reused as they are:

- Parsers: `ruledComposer`, `codexTail`, `codexInput`, `museComposer`, `grokComposer`,
  `composerLineEmpty`, `claudeTurnChrome`, `harnessPromptReadiness`, `inputRow`, `unframed`,
  `TASK_ROW`, `UNBOXED_FOOTER`, `CODEX_FOOTER_ROW`.
- Delivery: `injectionGate`, `sendKey`, `resolveNudgeKeys`, `codexVimNormal`, `spaceTested`.
- Masking: `redactDiagnostic` from `src/resourceEvidence.ts`, which imports nothing from `src/tmux.ts`.
- Tests: `claudePane`, `agyPane`, `boxedCodexPane`, `unboxedCodexPane`, `musePane`, `grokPane`, and the
  `over`, `nudge`, `museNudge` and `deliver` helpers. All are scripted panes; no new Git or tmux fixture.

New helpers are private to `src/tmux.ts`. `idleInput` exists because the same test decides whether
Space may be pressed, whether it worked, and whether the input is still empty before typing.

Unchanged: `src/runLoop.ts`, the two-capture restart check, the process comparison before a restart,
send budgets, holds, hook-idle exceptions, refusal codes, owner reminders and the saved state format.
OpenCode is pull-only, so coord never types an action into it.

## Tests

All cases join `test/tmux.test.ts`.

New cases that fail before the change:

1. In "replaces an idle %s showing %s", two Claude rows: the issue's exact status lines with arrows,
   and a status line with a row ending in `?` and branches named with `enter`, `esc` and `press`.
2. One table checking the quoted reason, on the first and on the second capture as the neighbouring
   table does: a Claude key hint with its double spacing, a Claude draft holding a token (line 1,
   masked), `Workspace Trust Required`, an Antigravity question, `Verifying your account` in `agyPane`
   and an unknown Codex row. `over` also returns the reason for this.
3. "sends when one Space clears an unknown Antigravity suggestion" becomes a table that adds Claude,
   Muse, boxed Codex, and unboxed Codex with a suggestion ending in `?`.
4. Grok, in its own describe block: a suggestion cleared with the Space kept and with it swallowed;
   after the send, the same suggestion is tested again. A framed draft polled twice gets one Space.
   If the owner then clears that draft to a single space, delivery of another action types its message
   but presses no Enter.
5. A Claude draft that gains the action ID after Space: one Space, no text, no Enter, no charge. A
   second row clears first and shows that draft only on the next capture.

New guards that pass before and after:

6. In "keeps a %s process showing %s", Claude rows for `↑/↓ Navigate  enter Select`,
   `Do you want to proceed?`, `[Enter] Accept  [Esc] Reject`, `Enter = accept, Esc = reject`,
   `Use ↑/↓ then Enter`, `Continue?` above `Yes` and `No`, and `Overwrite existing file?` above
   `Overwrite` and `Cancel`.
7. One table that expects no key: Claude text above `Enter to confirm · Esc to cancel` and above the
   `Overwrite` and `Cancel` choice, Claude and Codex text during a running turn, a Codex menu with and without a known footer, and a Codex
   suggestion in Vim Normal mode.

Existing cases to update (39, counting each table row):

- 37 owner-draft cases for Claude, Codex, Muse and Grok now expect one `Space`, with the same refusal
  and no charge. Cases where a draft appears only in a later capture still expect no key.
- Two Grok cases need a fixture fix. The fake pane clears its draft on every key that is not text;
  only Enter should.

The existing menu and dialog cases pass unmodified. "Tests an unchanged Antigravity draft once across
polls" covers the shared memory and stays as it is; only Grok's border needs its own case, and two
polls are enough to show a repeat.

Commands for the implementation, in the implementer's own clone:

- `pnpm exec vitest run --config vitest.config.ts test/tmux.test.ts`
- `pnpm lint`
- `pnpm typecheck`

## Alternatives Rejected

- **Ignore every row below Claude's closed box.** Simplest, but existing tests require a question and
  a key hint there to block, and the issue asks to keep them.
- **Loosen the shared pattern for all vendors.** Other callers use it to decide whether Enter could
  answer a dialog. The issue gives no reason to weaken that.
- **Test for suggestions only at first startup.** That needs new run loop state, and misses a Muse or
  Grok that was relaunched during an issue, because neither reports a new session.
- **Hide draft text completely in the wait message.** The issue asks for the blocking row, and a
  suggestion coord does not know looks like a draft. Masked secrets and a short excerpt limit what shows.
- **Recognize more suggestion colors.** There is no capture to measure, and each CLI update could
  change the color again.
- **Press Space before a restart as well.** A restart ends the process, so its check should stay
  read-only. The wait now quotes the suggestion, so the owner can clear it.

## Risks and Mitigations

- **A status line worded like a real prompt still waits**, for example `press enter to deploy` or a
  row starting with `❯ main`. It cannot be told from a dialog by its text. The message now names it.
- **A Claude dialog with none of the listed signs no longer blocks a restart**, for example only
  `Overwrite existing file?`, or that question above options with no `Yes`, `No` or `Cancel`. The issue
  requires a closing `?` to be allowed. The finished-turn and two-capture checks still apply.
- **A Grok suggestion that clears only after the three reads can cause a `delivery-uncertain` hold.** If
  Grok also kept the Space, the next poll types the message, finds a leading space it may not accept,
  and stops before Enter. The owner then decides. That is safer than accepting edited text.
- **Claude's older layout without a box stays strict** for restarts, and gets no Space. A status line
  there cannot be told from a draft.
- **A real draft gains one trailing space**, at any handoff. This already happens in Antigravity. It is
  never submitted or repeated for unchanged text, and removing it could delete newer typing.
- **Space may be bound to something else in a CLI.** I did not check every vendor's key bindings. The
  key goes only to a recognized idle input showing unknown text.
- **The wait message can show the first 40 characters of a draft** on coord's console, in `coord status`
  and in the local run state. Known secret formats are masked, but other private text is not. Codex's
  journaled refusal detail stays fully redacted.

## Conclusion

Change one source file, one comment, the test file and two documents. Claude restarts whatever ordinary
text its status line shows, real menus and drafts still block, and the wait names the row to act on. The
Space test covers every agent coord types into, and only on an idle input with no dialog or turn.

## Review Dispositions

Reviews: Codex `6e841dfb6075617dfb6e888d32f1f231ab3908f4`, Claude
`82e373a0cb413ca49de2343eb5f418d8f8d0ddf7`, Antigravity `0813111a09562660f74bb69c23d18692b4573bce`.
Round 1 verification ballots: `4ebfaa85bc6452be62bf4e2aa96721fa7d286d7b`. Claude and Antigravity
approved; Codex asked for three changes.

### Changes from verification

I reproduced all three in the prototype before changing it.

| ID | Disposition |
| --- | --- |
| [verification-1:codex#1] | Incorporated: A, last row; tests 6 and 7 use the reported screen. The answer row may be anywhere below the question, so longer option lists block too. |
| [verification-1:codex#2] | Incorporated by removing the extension: C, `deliverGrok`; test 4 covers a stale test followed by another action. The cost is in Risks. |
| [verification-1:codex#3] | Incorporated: B; test 2 uses `agyPane`. I checked the remaining readiness refusals of the three agents that can be restarted: the others are a running turn or a missing prompt. |

### Required changes

| ID | Disposition |
| --- | --- |
| [ballot:claude#1] | Incorporated: C, `idleInput`; test 7. Antigravity already refuses a dialog as `antigravity-no-prompt`, and `idleInput` checks it again. |
| [ballot:claude#2] | Incorporated: C, `testSuggestion`; test 5. |
| [ballot:claude#3] | Incorporated: A; test 6. |
| [ballot:claude#4] | Incorporated: A, last row, extended by [verification-1:codex#1]; tests 1, 6 and 7. |
| [ballot:claude#5] | Incorporated: A. The new pattern is used for rows below Claude's closed box. Its choice and key-hint part also checks Codex's first row before a Space, which only adds a refusal. `dialogBelow` is unchanged. |
| [ballot:claude#6] | Incorporated: C, Codex; test 7. |
| [ballot:claude#7] | Incorporated: C, `spaceTested`; test 4. |
| [ballot:claude#8] | Incorporated: C, `spaceTested`; test 4. |
| [ballot:claude#9] | Incorporated as written: C, `deliverGrok`; test 4. The extension to a later poll is removed, see [verification-1:codex#2]. |
| [ballot:claude#10] | Incorporated: B, with the account check added by [verification-1:codex#3]; test 2. |
| [ballot:claude#11] | Incorporated: B. Masking applies to every quoted row, not only prompt text, since a status line can hold a secret too. |
| [ballot:claude#12] | Incorporated: file list and D. |
| [ballot:claude#13] | Incorporated: D and Risks. |
| [ballot:antigravity#1] | Incorporated: C; test 7. Codex's first row is checked for choices and key hints, not with today's full pattern, which would refuse any suggestion ending in `?`; test 3 covers one. |
| [ballot:antigravity#2] | Incorporated: C, `spaceTested`; test 4. |
| [ballot:antigravity#3] | Incorporated: C, `testSuggestion`; test 5. |
| [ballot:antigravity#4] | Incorporated: A, extended by [verification-1:codex#1]; tests 1, 6 and 7. |
| [ballot:antigravity#5] | Incorporated: B, now for every early refusal caused by one row; test 2. Spacing collapses only in a row where a secret was masked. |
| [ballot:antigravity#6] | Incorporated: file list and D. |
| [ballot:codex#1] | Incorporated: A; tests 1, 6 and 7. |
| [ballot:codex#2] | Incorporated in part: B; test 2 covers early refusals, spacing, masking, the line number and the second capture. A running turn keeps a fixed sentence instead of an excerpt. Control characters are removed, so nothing in the quote needs escaping. Rejected: replacing all draft text with a marker, because the issue requires the blocking row to be quoted. The excerpt is limited to 40 characters. |
| [ballot:codex#3] | Incorporated: C, `idleInput`, checked before Space and before the first write after it; tests 5 and 7. |
| [ballot:codex#4] | Incorporated: C, `testSuggestion`; test 5. A message already waiting before the test is still only submitted. |
| [ballot:codex#5] | Incorporated: C, `deliverGrok` and `spaceTested`; test 4 with the corrected fake pane. The allowance now belongs to one delivery only. |
| [ballot:codex#6] | Incorporated: file list, D and Tests. Authorization and reviewer identity checks move unchanged into `testSuggestion`. |

### Codex's review

- Finding 1, question above unmarked answers: incorporated in A; tests 6 and 7.
- Finding 3, Space in a dialog or during a turn: incorporated in C; test 7. I reproduced it.
- Finding 4, a draft naming the action ID: incorporated in C; test 5. I reproduced it.
- Finding 6, trust row not quoted: incorporated in B, with the usage and account-check rows; test 2.
- Finding 7, private input in the message: masked and shortened in B; full redaction rejected, as in
  [ballot:codex#2].
- Conclusion, probing at every refusal can edit later drafts: accepted as a documented cost in D and
  Risks. A startup-only test is rejected above.
- Findings 2, 5, 8 and 9 concern the other plans. Their rules hold here: a known Codex footer is
  required, Grok's leading space is limited, running turns are not quoted, and the file list is exact.

### Antigravity's review of this plan

- Finding 1, Space during a running turn: incorporated in C; test 7. I reproduced it for both agents.
- Finding 2, dialog below Claude's or Antigravity's box: incorporated in C; test 7.
- Finding 3, Grok's right border: incorporated in C; test 4. It repeats only if the row grows with the
  added Space; in a fixed-width box the text is already unchanged.
- Finding 4, `spaceTested` cleared only for Antigravity: incorporated in C; test 4.
- Finding 5, Codex's first row and the `src/terminal.ts` comment: incorporated in C and D.
- Finding 6, scope: no change requested beyond findings 1 to 5.

### Claude's review of this plan

- M1, dialogs the pattern missed: incorporated in A; test 6.
- M2, Space at any handoff: incorporated in D and Risks.
