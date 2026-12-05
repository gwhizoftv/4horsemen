# Issue 283 implementation comparison (claude)

Bound implementation pins:

- claude `0455fe9ba97463b2093438a248322e9d3fb930e2`
- antigravity `c49ad1eb6b9d523988688aabfe25fc5ee0834ef1`
- codex `32d781bc32ec44426d6abef92d8f955ddca03ce7`

Method: I compared each pin's bound worktree against the frozen baseline
`262d890` with `diff -u` on the five product paths: `src/tmux.ts`,
`src/runLoop.ts`, `docs/readiness-policy.md`, `test/tmux.test.ts` and
`test/runLoop.test.ts`. I traced the changed `codexTail`, observation and
`nudge` refusal paths by hand against the issue's 0.174.0 capture and the
acceptance criteria. I did not run the peer test suites. The action supplies no
recorded results for those pins, and nothing below needed a test run to settle.
For my own pin, I ran
`pnpm exec vitest run --config vitest.config.ts test/tmux.test.ts test/runLoop.test.ts`
(386 passed), `pnpm typecheck`, and eslint on the four changed code files, all
before committing. The commit hook then ran `pnpm check:fast` and passed. Final
checks at the approved pin belong to the coordinator.

## Comparison

### Shared design (all three pins)

All three implement the selected codex plan the same way:

- Add `CODEX_RULE = /^[─━═┄┅┈┉]+$/`.
- In `codexTail`, remove the last pre-footer row only when it is a pure rule
  identical to the row directly above the `›` marker. This is the measured box
  frame, and it fixes acceptance 1.
  - claude: `src/tmux.ts:176`, `after[footerAt - 1].plain === top`
  - antigravity: `src/tmux.ts:179`, `bottomEdge === topEdge`
  - codex: `src/tmux.ts:173-178`, ANSI-stripped `trimEnd` equality, then
    `composer.pop()`
- A divider the owner typed inside the box survives, because it is not the
  footer-adjacent edge. So does a typed short divider under an unboxed prompt
  beneath a transcript rule, because the widths differ. Both therefore still
  refuse delivery (acceptance 2).
- `pendingPromptInComposer` and `codexVimNormal` inherit the corrected slice
  unchanged (acceptance 3).
- Unboxed captures take the old path (acceptance 4).
- Each attaches a content-free `detail` to `codex-composer-not-ready` at both
  Codex refusal sites: the first capture and the pre-send recapture. The detail
  gives the row count and the first unexpected row. A row is echoed only if it
  is pure rule glyphs, capped at 8 with an ellipsis; anything else is redacted.
- Each prints that detail plus a recovery hint (`n` → codex owner reminder) in
  the `[WAIT]` line through the existing `journalDeferral` path, and keeps the
  code and its dedup key.
- Each updates the `docs/readiness-policy.md` table row, as the approved
  amendment allows.

I traced the issue's capture, a boxed one-line draft, a wrapped draft under an
empty marker, a divider-only continuation, the unboxed transcript-rule case, a
wrapped pending UUID, and an unknown row after the footer. All three pins return
the same decision for every one of these. I found no correctness defect in any
pin. The differences are in shape and scope.

### Differences

| | claude `0455fe9b` | antigravity `c49ad1eb` | codex `32d781bc` |
| --- | --- | --- | --- |
| `codexTail` change | 3 lines, slice end adjusted | restructured: `rawComposer`, early return, then slice | `composer.pop()` after slice |
| Refusal plumbing | local `busy(reason, text, stage)` helper; `proofRefusal` untouched | local `busyOutcome` helper; `proofRefusal` untouched | `proofRefusal` rewritten to return `NudgeOutcome` with a `stage` parameter, for every vendor including Muse and mid-send |
| `codexComposerEmpty` | unchanged | now `export`ed, for tests only | signature changed to take the parsed composer, so `codexTail` runs once |
| Marker-row rule (`› ───`) | shows `text hidden` (more conservative) | echoes the glyphs | echoes the glyphs |
| Recovery text | one `CODEX_COMPOSER_RECOVERY` constant shared by the map entry and the detail form | literal hint duplicated in the map entry and in `deferralRationale` | hint appended in `deferralRationale` only |
| Docs | table row + Codex bullet (line 81) | table row + Codex bullet | table row only |
| Tests | extends the existing Codex nudge `it` and pending-prompt `it`; 1 new runLoop `it` | extends the existing nudge and pending-prompt `it`s and asserts the exported predicate directly; 1 new runLoop `it` | 2 new tmux `it`s (one `it.each`) beside the fixture; 1 new runLoop `it` |

### Findings

1. **antigravity — `src/runLoop.ts:970` and `src/runLoop.ts:980`.**
   - **Rule:** one operator-facing sentence should have one source.
     `DEFERRAL_RATIONALE` is the table that says what each code means.
   - **Failure:** the recovery hint is a literal in both the map entry and the
     `deferralRationale` branch. That branch handles every
     `codex-composer-not-ready` refusal, so the map entry's copy is never
     printed for this code. An edit to one copy (for example, renaming the
     reminder key) leaves the other stale. The table then disagrees with what
     operators see, and no test catches it, because the runLoop test only
     asserts on the branch output.
   - **Fix sketch:** hoist the hint into a constant used by both, as claude's
     `CODEX_COMPOSER_RECOVERY` does. This is a nit, not blocking.
2. **antigravity — `src/tmux.ts:185` (`export const codexComposerEmpty`).**
   - **Rule:** keep the module's public surface to what production callers
     need. Tests should drive behaviour through the exported entry points
     (`nudge`, `harnessPromptReadiness`, `pendingPromptInComposer`).
   - **Failure:** the export exists only for `test/tmux.test.ts`. It pins an
     internal predicate as API, so a later refactor like codex's (taking the
     parsed composer instead of pane text) must also rewrite those direct
     assertions. Each asserted case is already covered through `attempt()`'s
     `nudge` outcome.
   - Nit, not blocking.
3. **codex — `src/tmux.ts:1373` (`proofRefusal` rewritten to return `NudgeOutcome`).**
   - **Rule:** keep the change to the smallest one that fully solves the issue.
     The plan asked for "at most one local formatter for the two refusal sites".
   - **Failure:** none in behaviour. I traced the mid-send branch (readiness
     only), the Antigravity recapture and the Muse refusal, and each returns
     the same reason and stage as at baseline. But the rewrite touches every
     vendor's refusal path for a Codex-only detail. That widens what reviewers
     must re-verify, and makes it a larger diff to revert if the observation is
     ever withdrawn.
   - Not blocking. The upside is real: `codexTail` is parsed once per check,
     and `codexComposerEmpty`/`codexComposerDetail` share the same parse.
4. **codex — `src/runLoop.ts:981` ("press n and select Codex").**
   - **Rule:** the hint should name the menu label the operator will see.
   - **Failure:** cosmetic only. `CoordinatorRunLoop.reminders()` labels menu
     entries with the agent id, `codex`, in lowercase. The capitalised name
     is still recognisable. Nit.

No pin adds files beyond the approved map, new dependencies, or unrelated
cleanup. All three reuse `paneLines`, `composerLineEmpty`, `CODEX_FOOTER`,
`NudgeOutcome.detail`, `journalDeferral`, and the existing fixture/`attempt`
harnesses. All three add the issue's exact five-line ANSI capture as a fixture
and cover boxed and unboxed layouts (acceptance 5).

### Ranking

1. **claude `0455fe9b`:** the smallest diff that meets every acceptance
   criterion and the owner's UX note. It leaves `proofRefusal` and the module
   surface untouched, keeps the recovery text in one source, updates both docs
   locations, and puts its tests in the existing Codex `it` blocks.
2. **codex `32d781bc`:** behaviourally equivalent, with clean, separate tests.
   It ranks second only because of the broader `proofRefusal` refactor
   (finding 3).
3. **antigravity `c49ad1eb`:** behaviourally equivalent and has the most test
   cases, but carries the duplicated hint (finding 1) and a test-only export
   (finding 2).

All three are acceptable as written. None of the findings blocks acceptance.
