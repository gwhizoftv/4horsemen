# Plan review — issue 280

Reviewed bound inputs:
- codex `d22757aabd64f935d9749ded14beaa986f685abd`: `.plans/issue-280/plan.md`
- claude `c961e45301c2e953a22c1b03f2904d82981a0f16`: `.plans/issue-280/plan.md`
- antigravity `d11b63615738fcb67ce27ee7cb418aff66f8621d`: `.plans/issue-280/plan.md`

I checked the plans against the baseline sources they cite: `src/evidence.ts`
(`FILE_MAP_SEGMENT`, `isFileMapPath`, `extractApprovedPaths`,
`matchesApprovedPath`), `src/protocol.ts` (`repositoryPathSchema`,
`amendmentPathSchema`), `src/mirror.ts` (`BareMirror.readBlob`),
`src/runLoop.ts` (`resolveApprovedPaths`), and the existing describe blocks in
`test/evidence.test.ts` and `test/protocol.test.ts`. I ran no product tests.
This review is coordination evidence only.

## Findings

### Codex plan

1. **Plan claim:** "Exact File List to be changed or deleted", `src/evidence.ts`.
   The plan adds `$` to the shared segment allowlist, keeps "the dotted-root-file
   heuristic", and requires path context only "for brackets and parentheses".
   **Rule:** Acceptance criterion 3. Backticked code snippets in plan prose must
   not be classified as approved file paths.
   **Failure:** A single-segment token with `$` and a dot still passes
   `isFileMapPath`. In a SvelteKit plan, `` `$page.url` `` or `` `$store.count` ``
   (the issue names SvelteKit) is extracted as the approved root file
   `$page.url`. Today that token is dropped because `$` is outside
   `FILE_MAP_SEGMENT`. The plan's extraction test only lists `items[0]`,
   `fn(x)`, `items[0].length` and `fn(x.y)`, so nothing catches this.
   **Smallest correction:** Keep single-segment candidates on the unchanged
   plain `FILE_MAP_SEGMENT`, as the antigravity plan does with
   `BASE_PATH_SEGMENT_PATTERN`, and add `$page.url` to the rejected list.

2. **Plan claim:** "Exact File List", `src/protocol.ts`, "Extend the segment
   allowlist with square brackets, parentheses and the dollar sign", with no
   balance rule.
   **Rule:** Criterion 3 again. Multi-segment code-like tokens should not become
   approved paths when they are not plausible framework segments.
   **Failure:** A bare character-class widening accepts empty call delimiters.
   `` `isFileMapPath()/extractApprovedPaths()` `` is extracted as a two-segment
   approved path, and the amendment schema accepts `app/()/page.tsx` and
   `app/]id[/page.tsx`. The scope hash and the R4 action's approved list then
   carry a phantom entry. No current consumer globs, so this is non-blocking,
   but it is the false-positive class the issue asks to avoid.
   **Smallest correction:** Require each `[`/`(` group to be balanced and
   non-empty. Either the claude plan's token grammar or the antigravity plan's
   `hasBalancedNonEmptyDelimiters` would do.

### Antigravity plan

3. **Plan claim:** "Tests", item 2. The plan extends "evidence evaluation" and
   "agreed file-map amendments" with `evaluateEvidence` cases for literal
   matching and amendment admission, and adds roughly forty `isFileMapPath`
   accept/reject strings.
   **Rule:** Action and AGENTS.md discipline. Add the fewest focused tests that
   fail before the change. `matchesApprovedPath` and amendment admission do not
   change.
   **Failure:** The end-to-end cases fail before the change only because of the
   two predicates already covered by the unit cases. They add maintenance
   weight to the 750-line `test/evidence.test.ts` without guarding any new
   behaviour. Non-blocking.
   **Smallest correction:** Keep the `isFileMapPath`/`extractApprovedPaths`
   unit cases and the `planAmendmentRequestSchema` case. Drop the
   `evaluateEvidence` literal-matching and amendment-admission additions, or
   keep at most one.

### Codex and antigravity (shared)

4. **Plan claim:** Both plans accept `$` in multi-segment paths. Codex has it in
   its allowlist. Antigravity lists `app/routes/$id.tsx` under "Exact Segment
   and Path Validation Rules", item 2.
   **Rule:** Criterion 3, and the issue's stated goal of not misclassifying
   prose as scope.
   **Failure:** SvelteKit import aliases and shell snippets in plan prose,
   such as `` `$lib/server/db.ts` ``, `` `$app/stores` `` and
   `` `$(pwd)/scripts/setup.sh` ``, become approved paths. `$lib/server/db.ts`
   never matches the real file `src/lib/server/db.ts`, so the effect is
   phantom scope, not wider write access. The issue lists `$` only as
   "consider", so accepting it is a scope choice rather than a requirement.
   Non-blocking.
   **Smallest correction:** Either leave `$` out of this issue, or keep it and
   add `$lib/...` and `$(pwd)/...` to the extraction rejection tests with a
   rule that excludes them, such as requiring `$` to start a segment and be
   followed by a word character, with no `(`.

5. **Plan claim:** Antigravity "Alternatives Rejected" #2 rejects `=`; codex's
   allowlist omits it.
   **Rule:** Fix the reported failure for the frameworks the issue names.
   **Failure:** SvelteKit parameter matchers such as
   `src/routes/fruits/[page=fruit]/+page.svelte` are still silently dropped from
   plans and refused by `amendmentPathSchema`. That is the same dead end the
   issue reports. Antigravity's concern (`--config=src/foo`) only arises if `=`
   is allowed everywhere. Allowing `=` only inside a bracket group, as the
   claude plan does, avoids it. Non-blocking, because matchers are not in the
   acceptance criteria.

### Claude plan (self-review)

6. **Plan claim:** Intro and "Risks and Mitigations" cite `GitMirror.readBlob`.
   **Rule:** Plans must name real code they reuse.
   **Failure:** The class in `src/mirror.ts` is `BareMirror`. An implementer
   searching for `GitMirror` finds nothing. Cosmetic. The behaviour cited
   (`--literal-pathspecs ls-tree`, `git show <sha>:<path>`) is accurate.

7. **Plan claim:** The parenthesis group is `(name)` with `name` from
   `[A-Za-z0-9_.@+-]+`, and `$` is rejected.
   **Rule:** Not a defect against the acceptance criteria. Recorded so the
   ballot weighs it.
   **Failure:** Remix optional segments such as `app/routes/($lang)._index.tsx`
   stay dropped and refused. Antigravity accepts them. This is the deliberate
   trade-off recorded in the plan's Alternatives Rejected.

### Scope, reuse and new files (all three plans)

All three plans stay within the two validators named in the issue. They create
no new files, add no dependencies, reuse the existing `src/evidence.ts` →
`src/protocol.ts` import edge, and leave `matchesApprovedPath`,
`expandFileMapBraces`, `resolveApprovedPaths` and `BareMirror` unchanged. All
three explicitly defer the secondary pending-tool-call UX note. All name real
focused commands: `vitest.config.ts` exists, and `check:fast` and `check` match
`package.json`.

## Conclusion

No blocking findings. Every plan fixes both root causes and meets the four
acceptance criteria for brackets and parentheses in multi-segment paths.

- **Codex:** has a real criterion-3 gap (finding 1: single-segment `$…` dotted
  tokens are extracted) and leaves delimiters unbalanced (finding 2). These
  should be corrected before implementation if Codex's plan is selected.
- **Antigravity:** the most rigorous validator, with balanced non-empty groups
  and single-segment tokens kept on the plain pattern. Its weaknesses are test
  volume (finding 3) and `$` phantom scope (finding 4).
- **Claude:** the narrowest grammar (balanced groups, `=` only inside
  brackets, no `$`) with the smallest test set, at the cost of Remix `$`
  support and one misnamed class reference (findings 6–7).

Any of the three is implementable. Antigravity's and Claude's plans need no
correction to satisfy the acceptance criteria. Codex's needs finding 1
addressed.
