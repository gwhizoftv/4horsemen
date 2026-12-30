# Plan review for issue 355

Plans reviewed:

- Codex, `daf6b372d9d4b5dee5b1691b2034187a38286635`
- Antigravity, `bc862be2397ad124d27f13c40f7d97405e927cfa`
- Claude (mine), `cd19c16d4918f725eb15bcd6235d74989a216fb3`

All three use the same approach: narrow what counts as a dialog, quote the blocking row, and share
Antigravity's one-Space test. They reuse the existing parsers and test fixtures and create no files.

"Measured" below means I ran the real `TmuxController` in a scratch copy against scripted panes, with
the plan's rule applied. I did not run any live agent CLI.

## Findings

### Antigravity's plan

**A1. Blocking. The shared `dialogBelow` pattern is loosened for every vendor** (Exact design details, 1).

- Rule: a change for Claude's status line must not weaken the check that stops coord from pressing
  Enter over another agent's dialog. Antigravity delivery, Codex pending prompts and the hook-idle
  exceptions all use `dialogBelow`.
- Failure (measured): with one of these rows below Antigravity's empty box, today's code sends
  nothing. With the plan's pattern, coord types its message and presses Enter:
  - `Overwrite existing file?`
  - `Run this command?`
  - `Continue?`
  - `[Enter] Accept  [Esc] Reject`
  - `Enter = accept, Esc = reject`
  - `Use ↑/↓ then Enter`

  The 200 existing tests in the two describe blocks that cover dialogs still pass with this pattern,
  so they would not catch it.
- Smallest correction: keep today's pattern for all current callers. Use the new one only for rows
  below Claude's closed box when deciding on a restart.

**A2. Blocking. The Codex Space test can press a key in an approval menu** (Exact design details, 3, Codex).

- Rule: the test key may go only to a recognized prompt, never to a menu.
- Failure (measured): `codexTail` also accepts a menu that has no footer. For `› 1. Yes, proceed (y)`,
  `2. No (esc)` and `Press enter to confirm or esc to cancel`, it returns three composer rows. The
  plan's conditions all hold: Codex counts as ready, it is not in Vim Normal mode, and the first row
  has text. Coord presses Space in the menu. Today it presses nothing.
- Smallest correction: also require a known Codex footer row, and no dialog row among the composer
  rows. Add this menu to the zero-key tests, which do not list it.

**A3. The documentation is left out of the file list** (Exact File List).

- Rule: the operator documents must stay true about when coord types into a prompt.
- Failure: `docs/readiness-policy.md` says unknown text is a draft "with one test for Antigravity
  below", and `docs/setup-workspace.md` says the same text in Muse is an owner draft. Both become
  false. The implementer could not correct them without a file-map amendment.
- Smallest correction: add both files.

**A4. Minor. The Codex hook-idle branch does not serve this issue** (Exact design details, 3, `needsHookIdle`).

- Rule: keep to the smallest change that solves the issue.
- Failure: hook-idle evidence needs a finished turn after the last send, so an agent that has just
  started never has it. The extra `boxed` field and `needsHookIdle` state add a path and its tests
  without helping a startup suggestion.
- Smallest correction: drop that branch.

### Codex's plan

**C1. Blocking. The startup flag misses a relaunched Muse or Grok** (Delivering to a newly started agent, 1).

- Rule: any agent that starts with an unknown suggestion must get the test, as Antigravity does now.
- Failure: the flag is set for a first JOIN or an unused reported session. Muse and Grok report no
  sessions, so only the first JOIN qualifies. If their CLI exits later and coord relaunches it, the
  new process can show the suggestion again. The flag is then false, so coord reads the suggestion as a
  draft and the action waits for the owner. The planned run-loop test covers only the first JOIN.
- Smallest correction: drop the flag and use Antigravity's existing eligibility. That also removes the
  changes to `src/terminal.ts`, `src/runLoop.ts` and `test/runLoop.workflow.test.ts`. If limiting
  the test to startup matters more, set the flag for every relaunched pane as well.

**C2. The blocking row is hidden when it is in the prompt** (Deciding whether to restart, 3).

- Rule: the issue asks that the wait message quote the row that blocked the restart.
- Failure: a draft or an unknown suggestion is reported as `❯ [text redacted]`. The plan accepts that
  an unknown suggestion in the old process still blocks. In that case the owner cannot tell from the
  message whether it is their own text or the CLI's sample.
- Smallest correction: quote the row, shortened. This reason is not written to the journal, which is
  why the existing Codex detail is redacted.

**C3. The row number will not match the owner's screen** (Deciding whether to restart, 3, "on row 5").

- Rule: a location in the message must lead the owner to the row.
- Failure (measured): `capturePane` includes up to 40 lines of scrollback. In a 24-row pane with
  history, the last visible row is capture row 64.
- Smallest correction: leave the number out. The quoted text is enough.

### Codex's and Antigravity's plans

**B1. Minor. Quoting a running-turn row repeats the wait message**
(Codex: Deciding whether to restart, 3. Antigravity: Exact design details, 2).

- Rule: `reviewWait` saves state and logs only when the reason changes, so a reason must stay the same
  while the cause does.
- Failure: a row such as `✻ Reading (3s · esc to interrupt)` changes every second. Each check then
  gives a new reason, a new `[WAIT]` line and another state write, and the owner has nothing to clear.
- Smallest correction: leave the running-turn reason unquoted, or quote it without its timer.

### Claude's plan

**M1. Blocking. `CLAUDE_DIALOG_ROW` misses recognizable dialogs** (Changes in `src/tmux.ts`, A).

- Rule: a real dialog or menu below the prompt still blocks the restart.
- Failure (measured): with one of these rows below Claude's box, my pattern lets coord replace the
  process, while today's code waits:
  - `Do you want to proceed?`
  - `[Enter] Accept  [Esc] Reject`
  - `Enter = accept, Esc = reject`
  - `Use ↑/↓ then Enter`
- Smallest correction: add the question openers from Antigravity's plan ("do you want", "do you trust",
  "would you like", "are you sure"), and key names in brackets or followed by `=` or `:`, and an arrow
  pair followed by a key name. Add one row of each kind to the cases that must block. A bare
  `Continue?` has to be allowed, because the issue requires rows ending in `?` to pass.

**M2. Minor. The Space test is not limited to startup** (Changes in `src/tmux.ts`, C).

- Rule: the owner should know when coord may add to a draft.
- Failure: an owner who is typing in Codex, Claude, Muse or Grok when an action is due gets one extra
  space, possibly inside a word. Antigravity already behaves this way, and Antigravity's plan does the
  same. My plan names the space but not that it can happen at any handoff.
- Smallest correction: say so in `docs/readiness-policy.md`.

## Conclusion

No plan is ready as written. Each needs a small correction, not a new design.

The best base is Claude's plan, with M1 fixed using Antigravity's question openers. It keeps the
shared dialog check unchanged, gives menus no test key, covers relaunched agents and includes the
documentation. Its scope is one source file, one test file and two documents.

- Antigravity's plan would be equivalent after A1, A2 and A3.
- Codex's plan is the most careful about owner drafts, but C1 leaves relaunched Muse and Grok stuck,
  and its flag adds three files.

I am reviewing my own plan here, so please weigh this preference against the measured results.
