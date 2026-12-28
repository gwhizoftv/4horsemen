# Issue 339 — Recognize Grok's prompt box beside its sidebar

## Cause

Grok 2.0.25 opens a sidebar by default when the terminal is 140 columns or wider
(Grok user guide, `23-dashboard.md`). Every row of the live screen then starts
with sidebar text and a `│` divider, including a last row below the footer:

```text
  Sessions                   3m  │  ╭──────────────────────────────╮
                                 │  │ ❯                            │
                                 │  ╰────────── Grok 4.7 (high) ─╯
                                 │
                                 │  Shift+Tab:mode  │  Ctrl+x:shortcuts   [unified]
                                 │
```

`grokComposer` (`src/tmux.ts:427`) needs a row that starts with `│ ❯`, a row above
it that starts with `╭─`, and exactly one footer row after the box. None of these
holds beside the sidebar, so it returns `null` and `harnessPromptReadiness`
reports `grok-no-prompt`. Grok is idle and its box is empty. That is why typing
"continue" worked while coord kept waiting: Grok reread `action.md` by itself.

Evidence, from replaying the recorded Grok terminals of earlier issues into a
private tmux server, capturing as coord does (`capture-pane -ep -S -40`), and
running the built detector on the captures:

| Recording | Width | Screens with sidebar | Shipped result on those screens |
| --- | --- | --- | --- |
| issues 299, 308, 317 | 79 columns | 0 of 29 | none to report; all 29 were read correctly |
| issue 337 | 179 columns | 50 of 54 | `grok-no-prompt` on all 50: 14 idle, 36 busy |

The issue 337 journal agrees. The first send, before the sidebar appeared, was the
only `nudged` event for Grok. `grok-no-prompt` was recorded 10 times after it.

The same misreading affects the stall watchdog. `paneActivityDigest`
(`src/tmux.ts:542`) stops at the last prompt box it recognizes. Beside the sidebar
that is the old welcome-screen box in the scrollback, so all 50 screens gave one
identical digest, and Grok's visible progress does not count as activity. I
observed the constant digest. A false "has been quiet" line during a long turn
without file edits follows from the code, but I did not observe one.

## Exact File List to be changed or deleted

- `src/tmux.ts`
  - Add one unexported function, `withoutGrokSidebar(paneText: string): string`, next to
    `GROK_FOOTER`. It returns the text unchanged unless the last row containing
    `│ ❯` has the sidebar's shape, and otherwise drops each row through its first
    `│`:

    ```ts
    /**
     * On terminals of 140 columns or more, Grok 2.0.25 opens a sidebar to the left
     * of the conversation, with a `│` after it on every row. Drop both, so the
     * composer reads as it does without them. A row below the composer with text
     * but no divider is not that layout, so the text is left alone and fails closed.
     */
    const withoutGrokSidebar = (paneText: string): string => {
      const rows = paneText.split("\n");
      const plain = rows.map(stripAnsi);
      const at = plain.map((line) => line.includes("│ ❯")).lastIndexOf(true);
      if (at < 1 || !/^[^│]*│\s+│ ❯/.test(plain[at]!) || !/^[^│]*│\s+╭─/.test(plain[at - 1]!) ||
        !plain.slice(at).every((line) => line.trim() === "" || line.includes("│"))) return paneText;
      return rows.map((row) => row.slice(row.indexOf("│") + 1)).join("\n");
    };
    ```

  - `grokComposer`: read `paneLines(withoutGrokSidebar(paneText))`. Its box, footer
    and "nothing after the footer" rules stay exactly as they are. `grokTurnChrome`,
    `grokComposerEmpty`, `grokComposerHolds`, `harnessPromptReadiness` and
    `deliverGrok` all go through it and need no edit.
  - `paneActivityDigest`: strip ANSI from `withoutGrokSidebar(paneText)`, so the
    digest again ends at the live box and leaves out the sidebar, whose session
    ages change every minute.
- `test/tmux.test.ts`: the fixture and cases under Tests.
- `docs/readiness-policy.md`: in the Grok Build paragraph, add that the sidebar
  Grok opens on wide terminals is ignored, and that the box and footer beside it
  must pass the same checks.

Nothing is deleted.

## Exact file list to be created

No product, test or documentation file is created. This plan,
`.plans/issue-339/plan.md`, is the only new file.

## Reuse and Scope

- Reuses `stripAnsi`, `paneLines`, `grokComposer`, `GROK_FOOTER`, `COMPOSER_LINE`
  and the current refusal codes. The one new function is needed because both
  callers must drop the same columns, and because `grokComposerEmpty` reads the
  raw row, where sidebar text could itself contain `>` or `❯`.
- Tests reuse `grokScreen`, `grokPane`, `GROK_SUGGESTION`, the `deliver` helper and
  the existing `types nothing at %s` table. No Git repository, clone or tmux server
  is needed.
- Unchanged: the checks before each key, Enter only after an exact text match, the
  watchdog's timing and its rule never to resend to Grok, refusal wording, state
  files, launchers and Grok's own configuration.
- Other vendors are unaffected. `paneActivityDigest` is shared, but the sidebar
  shape needs a boxed `│ ❯` prompt behind a divider, which only Grok paints.

## Tests

All cases join `test/tmux.test.ts`. One small fixture, `besideSidebar(screen)`,
goes beside `grokScreen`. It puts an old welcome box above the screen as
scrollback, prefixes every live row with sidebar cells and the divider, adds the
divider-only last row, and gives one row next to the box a session title with
wide characters and an age.

1. New case in the `Grok delivery under the saved id %s` group: beside the
   sidebar, an empty box and one holding only Grok's suggestion each get the
   message and then one Enter, and a box already holding the message gets Enter
   alone. **Fails before the change** with `grok-no-prompt` and no keys.
2. New rows in the existing `types nothing at %s` table, all beside the sidebar:
   - a running turn gives `grok-turn-chrome`. **Fails before** (`grok-no-prompt`).
   - an owner draft gives `grok-composer-not-ready`. **Fails before** (`grok-no-prompt`).
   - a permission prompt under the footer, with and without the divider, gives
     `grok-no-prompt`. These two pass before and after. They guard against the crop
     making an unsafe screen look ready.
3. Extend `digests only the pane above the composer, so drafts and footers are not
   activity`: beside the sidebar, a changed transcript row changes the digest,
   while a draft or a new session age does not. **Fails before**, because the
   transcript change is missed.

The existing Grok cases, which have no sidebar, must pass unedited.

The implementer runs:

- `pnpm exec vitest run --config vitest.config.ts test/tmux.test.ts`
- `pnpm typecheck`
- `pnpm lint`

Already checked for this plan, with a scratch copy of the function in front of the
built detector, and no product file changed:

- All 50 sidebar screens changed from `grok-no-prompt` to the expected result: 14
  `vendor-prompt` and 36 `grok-turn-chrome`. The digest went from 1 distinct value
  to 37.
- The other 33 captures were returned unchanged.
- Real idle screens edited to add a menu below the footer, remove the footer, or
  replace the box with a menu were still refused.
- A wide-character title beside the box was still read as ready.

No product test suite was run for this plan.

## Alternatives Rejected

- **Turn the sidebar off** through `GROK_SIDEBAR`, or `sidebar_default_open` in the
  owner's `config.toml`. This changes the owner's interface or global settings, and
  the owner can reopen the sidebar with Ctrl+B, which would bring the fault back.
- **Keep the terminal under 140 columns.** This limits the owner's window to suit
  the detector.
- **Loosen the patterns** so that `│ ❯` can appear anywhere in a row. The divider-only
  last row would still break the footer rule, so that rule would have to be loosened
  too. It is what refuses permission prompts below the box.
- **Require the divider in the same column on every row.** JavaScript string
  positions are not screen columns, so a session title with wide characters beside
  the box would block delivery again.
- **Send without recognizing the box** after a delay or on the `ready` receipt.
  Enter can approve a permission prompt, so positive evidence must stay.
- **Change only `grokComposer`.** Delivery would work, but the watchdog would still
  ignore Grok's progress beside the sidebar.

## Risks and Mitigations

- **A dialog could look ready after the crop.** The crop only removes text left of
  the divider. The closed box, the single footer row and nothing after it are still
  required, and text is still compared exactly before Enter. The permission-prompt
  rows in test 2 cover this.
- **A draft holding a pasted copy of a prompt box could be taken for a sidebar.** It is
  not: the bottom edge of the real box has no `│`, so the text is left alone and the
  current rules apply. I checked this with three-row and five-row drafts.
- **A later Grok version could change the sidebar.** The shape would not match, and
  coord would refuse to type, as it does now.
- **The sidebar could hold keyboard focus while the box is empty.** I found no such
  screen in the recording. Text sent then would not appear in the box, so the check
  before Enter would refuse. This is the same protection that exists without the
  sidebar, and this plan does not extend it.
- **The first watchdog check after upgrading sees a new digest.** It counts once as
  activity and delays a quiet report by one interval at most.

## Conclusion

Coord misreads an idle Grok as having no prompt because the sidebar on wide
terminals shifts the prompt box away from the start of the row. Removing the
sidebar from the captured text before the existing checks fixes delivery, the
running-turn reading and the watchdog digest with one small function and two call
sites. No safety check is relaxed.
