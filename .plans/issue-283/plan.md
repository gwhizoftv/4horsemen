# Issue 283 plan — Codex 0.174.0 composer border rule breaks `codexComposerEmpty()`

Baseline: `262d890ed62644b27e6d97352707b6064503f492` (branch `issue-283/claude`).

## Problem

`codex-cli 0.174.0` draws a pure `─` rule directly below its `›` composer line
and above the `Context … left` footer. `codexTail()` (`src/tmux.ts:164-175`)
takes every non-blank line between the last `›` line and the first
`CODEX_FOOTER` line as composer text, so an idle, empty prompt yields
`composer = ["› Ask Codex to do anything", "────…"]`. `codexComposerEmpty()`
(`src/tmux.ts:178-181`) requires `composer.length === 1`, so it returns `false`
forever. `proofRefusal()` (`src/tmux.ts:1358`) then answers
`codex-composer-not-ready` on every poll and automated delivery stalls until the
owner sends a reminder. The rule line is also concatenated into the text
`pendingPromptInComposer()` searches. It is harmless there, because `─` never
forms part of a UUID, but the line is not composer input.

The rule *above* the composer is already outside the slice, because the slice
starts at the `›` line. Only rules after `›` matter.

## Exact File List to be changed or deleted

1. `src/tmux.ts`
   - Add one constant next to `CODEX_FOOTER`:
     `const CODEX_RULE = /^[─━═┄┅┈┉]+$/;` (a line made only of horizontal
     box-drawing characters, tested against the existing ANSI-stripped,
     trimmed `PaneLine.plain`).
   - In `codexTail()`, drop such lines from the lines after the composer line
     before the footer split:
     `const after = lines.slice(composerAt).filter((line) => !CODEX_RULE.test(line.plain));`
     `composerAt` is still found on the unfiltered lines, and the line at index
     0 is the `›` line, which never matches `CODEX_RULE`. Nothing else in
     `codexTail()` changes. A dialog, a new transcript item or an unknown line
     after the composer still fails closed through the existing
     `footer.every(CODEX_FOOTER)` and `composer[0]` checks.
   - Update the `codexTail()` doc comment: the composer line(s) and known footer
     lines, with pure box-drawing rule lines between or around them ignored
     (Codex 0.174.0 boxes its composer).
   - Leave `codexComposerEmpty()`, `codexVimNormal()`, `pendingPromptInComposer()`,
     `composerLineEmpty()` and `CODEX_FOOTER` unchanged. All three Codex
     consumers read `codexTail()`, so this single filter fixes them together.
2. `src/runLoop.ts`
   - The `DEFERRAL_RATIONALE["codex-composer-not-ready"]` string
     (`src/runLoop.ts:970`) only, for the owner's UX comment on the issue.
     New text:
     `"the Codex composer shows text that is not this action's message (an unsent draft, or terminal UI coord does not recognize); clear it in the Codex window, or press n to send an owner reminder anyway"`.
     Owner reminders go through `TmuxController.remind()`
     (`src/tmux.ts:1285`, "without automatic readiness policy"), reached from the
     interactive `n` key (`src/interactive.ts:171`), so the hint names a real
     recovery. The code key is unchanged, so `Object.hasOwn(DEFERRAL_RATIONALE, code)`
     and journal consumers are unaffected. The Muse row is out of scope and is
     left unchanged.
3. `docs/readiness-policy.md`
   - Line 81-82 bullet: add that pure box-drawing rule lines around the Codex
     composer (Codex 0.174.0+) are ignored, and are not counted as a draft.
   - The `codex-composer-not-ready` row of the prompt-readiness table (line 158):
     reword to "the Codex composer shows text other than this action's
     message (owner draft or unrecognized UI)". That keeps the "what was observed"
     column accurate. The recovery hint stays in code only.
4. `test/tmux.test.ts`
   - Extend the existing Codex fixtures and two existing `it` blocks. No new test
     file is needed. See **Tests**.

No files are deleted.

## Exact file list to be created

None. The plan artifact itself (`.plans/issue-283/plan.md`) is the only new
file, and it is coordination evidence. Every product change fits in existing
files, so no new module, helper file or fixture file is justified.

## Reuse and Scope

Reused unchanged:

- `paneLines()` / `PaneLine` (`src/tmux.ts`): already supplies
  `plain = stripAnsi(raw).trim()` with blanks removed, so `CODEX_RULE` can test
  `plain` directly. The SGR colour around the rule
  (`\x1b[38;2;128;128;128m`) is already stripped.
- `stripAnsi()`, `composerLineEmpty()` (dim-placeholder detection already
  handles the 0.174.0 `\x1b[2mAsk Codex to do anything` line), `CODEX_FOOTER`
  (already matches both 0.174.0 footer lines once ANSI is stripped:
  `Context 87% left · …` and `← for agents · ? for shortcuts …`).
- `codexComposerEmpty()`, `codexVimNormal()`, `pendingPromptInComposer()`, and
  the `proofRefusal()` / `readinessFor()` path in `TmuxController.nudge`: all are
  fixed through `codexTail()`.
- The precedent is `MUSE_RULE = /^─+$/` in `museComposer()`. `CODEX_RULE` is
  the same idea, widened to the heavy, double and dashed horizontal glyphs the
  issue lists, which covers small vendor restyles.
- Tests: the existing `esc`, `codexComposer`, `codexFooter`, `codexPane`
  fixtures and the `attempt()` harness inside
  `it("sends a Codex nudge only while keystroke safety holds before its batch")`,
  plus `it("finds this action's unsent prompt in the Codex composer or the pane tail")`,
  all in `test/tmux.test.ts`.

Scope limits:

- No change to the Codex readiness logic beyond ignoring rule lines. No version
  detection, no new deferral code, no change to Muse/Claude/Cursor/Antigravity
  parsing.
- The owner's comment suggested a preview of the parsed composer lines in the
  deferral message. That is not implemented (see Alternatives). The recovery-hint
  half of the comment is implemented as a one-string change.

## Tests

All new assertions join existing blocks in `test/tmux.test.ts`. Focused run
while developing: `pnpm exec vitest run --config vitest.config.ts test/tmux.test.ts`.
The commit hook runs `pnpm check:fast`. Coordinator final checks are the
coordinator's.

Fixture additions (describe scope, next to `codexPane`), built from the exact
`codex-cli 0.174.0` capture in the issue:

```ts
// Live codex-cli 0.174.0 capture from issue 283: `─` rules box the composer.
const codex174Rule = `${esc}[38;2;128;128;128m${"─".repeat(80)}`;
const codex174Footer =
  `${esc}[39m  ${esc}[38;2;242;181;144mContext 87% left${esc}[39m · ${esc}[38;2;233;144;169mweekly 91% left${esc}[39m · ` +
  `${esc}[38;2;242;181;144m258K window${esc}[39m · ${esc}[38;2;242;181;144m37.5K used${esc}[39m · ${esc}[38;2;246;226;183mGPT-6.2-Astra…\n` +
  `${esc}[39m  ${esc}[1m←${esc}[0m for agents · ${esc}[1m?${esc}[0m for shortcuts                       ⚠ ` +
  `${esc}[38;2;196;167;103m1 warning${esc}[39m · ${esc}[1mf2${esc}[0m to view`;
const codexBoxedPane = (body: string, draft = "") =>
  `• Explored\n  └ Read action.md\n\n${body}\n\n${codex174Rule}\n` +
  `${esc}[1m${esc}[39m›${esc}[0m ${draft === "" ? `${esc}[2mAsk Codex to do anything${esc}[0m` : draft}\n` +
  `${codex174Rule}\n${codex174Footer}`;
```

Cases. Case 1 is the one that fails at baseline and passes after the fix. Cases
2–4 are guards that pass on both sides and stop the change from over- or
under-reaching:

1. **Empty boxed composer is deliverable** (acceptance 1). In the nudge `it`, add
   an option `boxed?: boolean` to `attempt()` that makes the `capture-pane` stub
   return `codexBoxedPane(pane.body, pane.draft)` instead of `codexPane(…)`.
   Assert `await attempt({ boxed: true })` →
   `{ outcome: { status: "sent" }, keys: [prompt, "Enter"] }`.
   Baseline: `busy` / `codex-composer-not-ready`, `keys: []`.
2. **Real draft in boxed composer still refuses** (acceptance 2, guard).
   `attempt({ boxed: true, draft: "Owner draft" })` and the wrapped form
   `attempt({ boxed: true, draft: "Owner draft that wraps\n  onto a second line" })`
   → `busy` / `codex-composer-not-ready`, `keys: []`. These pass at baseline too.
   They stop the fix from over-correcting into reading drafts as empty.
3. **Pending prompt inside the box is submitted, not retyped** (acceptance 3).
   `attempt({ boxed: true, draft: prompt, resend: true })` →
   `{ outcome: { status: "sent", detail: "pending-prompt-submitted" }, keys: ["Enter"] }`.
   In the existing pending-prompt `it`, add
   `pendingPromptInComposer(codexBoxedPane("• done", prompt), "codex", action)` → `true`,
   `pendingPromptInComposer(codexBoxedPane("• done", "owner draft"), "codex", action)` → `false`,
   and a prompt wrapped mid-UUID inside the box
   (`Read and execute coordinator action 11111111-2222-\n  3333-4444-555555555555 at /a`) → `true`.
   These are guards and pass at baseline. The rule adds only `─` to the
   joined text, and `proofRefusal()` already accepts a pending prompt through
   `promptPending()` even when `codexComposerEmpty()` is false. They pin
   acceptance 3: the trailing rule must not break pending-prompt detection after
   the filter changes what `codexTail()` returns.
4. **Unboxed layouts unchanged** (acceptance 4). All existing `codexPane`
   (issue-181, pre-0.174.0) assertions stay as they are and must keep passing.
   No edits.

Acceptance 5 (unit tests cover boxed and unboxed layouts) is met by 1–4 together.

No test is added for the `DEFERRAL_RATIONALE` wording or the docs wording. They
are static strings, and asserting a literal would only restate the change.
Existing `runLoop.test.ts` assertions match on `"waiting to send to codex"` and
on the foreground-mismatch text, and neither changes.

## Alternatives Rejected

- **Loosen `codexComposerEmpty()` to "every composer line is empty"**, with no
  rule filter: `composerLineEmpty()` slices from the `›` marker, and a rule line
  has none, so `────` is non-dim visible text and still reads as a draft. It
  needs rule detection anyway and also weakens the one-line invariant for real
  wrapped drafts.
- **Strip only one trailing rule immediately above the footer**: this fixes the
  exact capture but breaks again if Codex puts a rule between its two footer
  lines or adds padding rules. Filtering every pure-rule line after `›` costs
  the same one `.filter` and matches the issue's request to ignore border lines
  between input and footer.
- **Detect the Codex version and switch parsers**: coord auto-updates Codex
  (`codex update`), so a version table goes stale on every release. It also
  needs a version probe that does not exist in this path.
- **Show a preview of the parsed composer lines in the deferral message (owner
  comment)**: the composer can hold an owner's private draft. The deferral
  `human`/`detail` is written durably to `journal.jsonl` and to stdout, so a
  preview would persist draft text outside the terminal. It would also need
  `proofRefusal()` to return a detail alongside the reason, which ripples
  through every `stage: "prompt"` return in `nudge`. The recovery hint gives
  the operator the action to take without that exposure. A count-only detail
  could come in a follow-up issue if the owner still wants it.
- **Pin or skip Codex auto-update**: a policy change, not a fix. The issue asks
  for parsing that tolerates vendor chrome.

## Risks and Mitigations

- **A draft made only of box-drawing characters would read as empty**, so coord
  would type the prompt after it. That needs an owner to type nothing but
  `─━═┄┅┈┉` on every composer line. A draft with any other character still
  refuses, because its first line keeps visible non-dim text. Accepted as
  negligible. Case 2 guards the realistic draft forms.
- **A future Codex dialog drawn with rules plus text after the composer**:
  only *pure*-rule lines are dropped. Any text line (`│ Allow? │`, `╭──╮`
  corners, dialog prose) is neither a rule nor a footer, so `codexTail()` still
  returns `null` and readiness fails closed, as at baseline.
- **Rule glyph set too narrow for a later restyle**: the class covers light,
  heavy, double and dashed horizontals. A different glyph would fail closed
  (refuse delivery), not open (type into a draft), and the new message tells
  the operator how to recover.
- **Message wording drift between code and docs**: both are edited in the same
  commit. The docs table describes the observation and the code string adds the
  recovery hint, so the two are not expected to match verbatim.
- **Mixed docs and product change**: the hooks classify it as a product change
  and run `pnpm check:fast`. That is expected and not worked around.

## Conclusion

Add a `CODEX_RULE` matcher and filter pure box-drawing rule lines out of the
lines after the `›` composer in `codexTail()`. That one change fixes
`codexComposerEmpty()`, `pendingPromptInComposer()` and `codexVimNormal()` for
the boxed `codex-cli 0.174.0` composer and leaves unboxed layouts and every
fail-closed path as they are. Reword the `codex-composer-not-ready` rationale so
it says the parsed text may be unrecognized UI and gives the recovery (clear the
composer, or press `n` for an owner reminder), and mirror the observation
wording in `docs/readiness-policy.md`. Cover boxed empty, boxed draft (single
and wrapped), boxed pending prompt, and unchanged unboxed behaviour by extending
the existing Codex fixtures and two existing `it` blocks in `test/tmux.test.ts`.
