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

### What I checked

I reproduced fault 1 and tried this design in a scratch copy, which is not committed.

| Check | Result |
| --- | --- |
| Issue screen, baseline | refused; restarts once the arrows are removed |
| Issue screen, prototype | restarts |
| `?` row, `fix-enter-key`, "issue-1/esc", `press-release`, prototype | all restart |
| `↑/↓ Navigate  enter Select`, `(y/n)`, `Enter to confirm · Esc to cancel`, choices, a draft, prototype | all refused, with the row quoted |
| Unknown suggestion in Codex (boxed and unboxed), Claude, Muse, Antigravity and Grok, prototype | one Space, then sent once |
| `test/tmux.test.ts`, baseline | 437 pass |
| `test/tmux.test.ts`, prototype | 397 pass; 40 need the updates listed under Tests |
| Run loop tests (recovery, delivery, workflow, decisions), prototype | 230 pass unchanged |

I found no capture of the new Codex suggestion. In the finished runs' logs, every Codex and Claude
suggestion I found was dim, which coord already accepts. The Space test does not depend on color, so
it does not need that capture. It has been tried only on scripted panes, not on live CLIs.

## Exact File List to be changed or deleted

- `src/tmux.ts`
- `test/tmux.test.ts`
- `docs/readiness-policy.md`
- `docs/setup-workspace.md`

Nothing is deleted.

### Changes in `src/tmux.ts`

**A. Claude's status line.**

- Split `dialogBelow` into `dialogRow(rows, pattern = DIALOG_ROW)`, which returns the matching row,
  and `dialogBelow`, which keeps its signature and result. `DIALOG_ROW` is today's pattern, unchanged.
- Add `CLAUDE_DIALOG_ROW`, used only for rows below Claude's closed box when deciding on a restart.
  It matches a whole choice or key hint:
  - a "y/n" or "yes/no" choice, or a numbered choice;
  - a row starting with allow, approve, confirm, deny or reject, followed by another word;
  - `press any`, `press enter` or `press esc`;
  - `enter`, `esc` or an `↑/↓` pair followed by `to <word>`, select, confirm, cancel or navigate.

  Key names and "y/n" do not count inside a longer token such as `fix-enter-key` or "x-y/no-cache".
- The selected-entry check (`❯ 1. Yes`, `▶ Yes`) still applies to every vendor.

**B. The wait message.**

- `codexProvenEmpty` and `inputProvenEmpty` become `codexPromptProblem` and `promptProblem`. They
  apply the same conditions but return `null` or the reason, quoting the row (at most 120 characters):
  - `its prompt holds text: "<row>"`
  - `a row below its prompt may be a dialog or a draft: "<row>"`
- Today's sentence stays for the cases where no single row is to blame, such as no prompt at all.
- Antigravity's readiness check refuses a dialog earlier, as `antigravity-no-prompt`.
  `idleScreenProblem` appends the quoted row to that reason too.
- "Its screen shows a running turn" stays unquoted: its timer changes every second, each new reason
  is logged, and the owner has nothing to clear.

`reviewWait` and `coord status` already print the reason, so neither changes.

**C. The Space test for every agent coord types into.**

- Move the existing block out of `nudge` into a private method, `testSuggestion`, with the same gate
  check, review-pane guard, three reads and `spaceTested` memory.
- Add `shownInput(text, agent)`, which returns the input rows only for a recognized prompt with
  visible text on its first row:
  - Antigravity and Claude: a closed box.
  - Codex: a composer with a known footer, which a menu replaces, and no dialog row inside it.
  - Muse: its parsed composer.
  - Grok: a focused composer with no running turn.
- Codex or Claude in a Vim mode where Space is a command gets no key and stays refused, as today.
- `nudge` calls it for any `<agent>-composer-not-ready` refusal unless this action's own prompt is
  waiting. `deliverGrok` calls it before typing, then also accepts its message with that leading
  space, because Grok's box is compared exactly.

An unchanged draft still gets only one Space, is never submitted and costs no send.

### Changes in the documentation

- `docs/readiness-policy.md`: which rows below Claude's box block a restart, that the wait quotes the
  row, that the Space test covers all five agents, and the matching refusal-code rows.
- `docs/setup-workspace.md`: the Muse paragraph says unknown text is an owner draft; add the one-Space test.

## Exact file list to be created

None. Every change fits an existing file.

## Reuse and Scope

Reused as they are:

- Parsers: `ruledComposer`, `codexTail`, `codexInput`, `museComposer`, `grokComposer`,
  `composerLineEmpty`, `inputRow`, `unframed`, `TASK_ROW`, `UNBOXED_FOOTER`, `CODEX_FOOTER_ROW`.
- Delivery: `injectionGate`, `sendKey`, `resolveNudgeKeys`, `codexVimNormal`, `spaceTested`.
- Tests: `claudePane`, `agyPane`, `boxedCodexPane`, `unboxedCodexPane`, `musePane`, `grokPane`, and the
  `over`, `nudge`, `museNudge` and `deliver` helpers. All are scripted panes; no new Git or tmux fixture.

Unchanged: the two-capture restart check, the process comparison before a restart, send budgets,
holds, hook-idle exceptions, refusal codes, owner reminders and the saved state format. OpenCode is
pull-only, so coord never types an action into it.

## Tests

All cases join `test/tmux.test.ts`.

New cases that fail before the change:

1. In "replaces an idle %s showing %s", two Claude rows: the issue's exact status lines with arrows,
   and a status line with a row ending in `?` and branches named with `enter`, `esc` and `press`.
2. One table checking that the reason quotes the row: a Claude key hint, a Claude draft, an
   Antigravity question and an unknown Codex row. `over` also returns the reason for this.
3. "sends when one Space clears an unknown Antigravity suggestion" becomes a table that adds Claude,
   boxed and unboxed Codex, and Muse. Grok gets one case in its own describe block.

New guards that pass before and after:

4. In "keeps a %s process showing %s", one Claude row: `↑/↓ Navigate  enter Select`.
5. A Codex menu and a Codex suggestion in Vim Normal mode get no key.

Existing cases to update (40, counting each table row):

- 38 owner-draft cases for Claude, Codex, Muse and Grok now expect one `Space`, with the same
  refusal and no charge. Cases where a draft appears only in a later capture still expect no key.
- Two Grok cases need a fixture fix. The fake pane clears its draft on every key that is not text;
  only Enter should.

The existing menu and dialog cases pass unmodified. "Tests an unchanged Antigravity draft once
across polls" covers the shared memory, so it is not repeated for each vendor.

Commands for the implementation, in the implementer's own clone:

- `pnpm exec vitest run --config vitest.config.ts test/tmux.test.ts`
- `pnpm lint`
- `pnpm typecheck`

## Alternatives Rejected

- **Ignore every row below Claude's closed box.** Simplest, but existing tests require a question and
  a key hint there to block, and the issue asks to keep them.
- **Loosen the shared pattern for all vendors.** Other callers use it to decide whether Enter could
  answer a dialog. The issue gives no reason to weaken that.
- **Subtract Claude's known status line text.** Coord's status line wrapper receives the data given to
  the owner's command, not the text it prints.
- **Recognize more suggestion colors.** There is no capture to measure, and each CLI update could
  change the color again.
- **Press Space before a restart as well.** Not done for Antigravity today. A restart ends the
  process, so its check should stay read-only. The wait now quotes the suggestion, so the owner can clear it.

## Risks and Mitigations

- **A status line worded like a real prompt still waits**, for example `press enter to deploy` or
  a row starting with `❯ main`. It cannot be told from a dialog by its text. The message now names it.
- **A real Claude dialog that shows only a question and unmarked options no longer blocks a restart.**
  The issue requires a closing `?` to be allowed. A selected entry, numbered choice, "y/n" or key hint
  still blocks, and the finished-turn and two-capture checks still apply.
- **Claude's older layout without a box stays strict.** A status line there cannot be told from a
  draft, so it still waits, now with the row quoted.
- **A real draft gains one trailing space.** This already happens in Antigravity. It is never
  submitted or repeated for unchanged text, and removing it could delete newer typing.
- **Space may be bound to something else in a CLI.** I did not check every vendor's key bindings.
  The key is sent only to a recognized prompt showing unknown text, never to a menu.
- **The wait message can show part of an owner's draft** on coord's console, in `coord status` and in
  the local run state, and repeats as the draft changes. The issue asks for the blocking row. Codex's
  journaled refusal detail stays redacted.

## Conclusion

Change one source file, its test file and two documents. Claude restarts whatever ordinary text its
status line shows, real menus and drafts still block, the wait names the row to act on, and the
existing Space test covers every agent coord types into.
