# Plan Review — Issue 280

Reviewed bound plans:
- Codex: `d22757aabd64f935d9749ded14beaa986f685abd` (`.plans/issue-280/plan.md`)
- Claude: `c961e45301c2e953a22c1b03f2904d82981a0f16` (`.plans/issue-280/plan.md`)
- Antigravity: `d11b63615738fcb67ce27ee7cb418aff66f8621d` (`.plans/issue-280/plan.md`)

## Findings

### Codex plan (`d22757aabd64f935d9749ded14beaa986f685abd`)

1. **Unbalanced and empty delimiter tokens accepted by bare character-class widening**
   - **Plan claim / section:** `## Exact File List to be changed or deleted` (`src/protocol.ts`) — "Extend the segment allowlist with square brackets, parentheses and the dollar sign. Reject empty segments, single and double dot segments, case-insensitive .git segments at any depth, and the three reserved coordination roots."
   - **Rule that must hold:** Segment validation shared by `amendmentPathSchema` (`src/protocol.ts`) and `isFileMapPath` (`src/evidence.ts`) must reject malformed, unbalanced, or empty bracket/parenthesis tokens so invalid syntax is not accepted as a literal route segment and multi-segment empty-call code expressions in plan prose are not extracted as approved paths.
   - **Concrete failure if followed as written:** Widening the character class alone allows malformed amendment and plan paths such as `app/[id/page.tsx`, `app/id]/page.tsx`, `app/(dashboard/page.tsx`, `app/[]/page.tsx`, and `app/()/page.tsx`, and causes `extractApprovedPaths` to misclassify backticked prose expressions like `` `isFileMapPath()/extractApprovedPaths()` `` or `` `foo()/bar()` `` as approved repository paths.
   - **Smallest correction:** Add a balanced, non-empty `[`/`]` and `(`/`)` delimiter check inside the shared segment predicate.

2. **Single-segment directory suffix and single-segment `$` tokens leak prose into `approvedPaths`**
   - **Plan claim / section:** `## Exact File List to be changed or deleted` (`src/evidence.ts`) — "Require path context (multiple segments or an explicit directory suffix) for brackets and parentheses in extracted tokens."
   - **Rule that must hold:** `isFileMapPath` (`src/evidence.ts`) must not classify single-segment bracketed, parenthesized, or `$` prose tokens (whether bare, dotted, or followed by `/` / `/**`) as approved root-level paths.
   - **Concrete failure if followed as written:** Allowing brackets and parentheses whenever a single-segment token has a trailing `/` or `/**` causes prose references like `` `[id]/` ``, `` `(group)/` ``, `` `[...slug]/**` ``, or `` `fn(x)/` `` to be extracted as approved top-level directories. In addition, scoping the path-context guard only to brackets and parentheses (excluding `$`) lets single-segment dotted `$` tokens such as `` `$.ajax` `` or `` `$foo.bar` `` pass the dotted-root-file heuristic and enter `approvedPaths`.
   - **Smallest correction:** Require `segments.length >= 2` whenever any segment uses `[`, `]`, `(`, `)`, or `$`, and keep every single-segment candidate (including `dir/` and `dir/**`) constrained to `/^[A-Za-z0-9_.@+-]+$/`.

3. **Scope, reuse, new files, and tests (Codex)**
   - Stays tightly within Issue 280 (explicitly defers the secondary pending-tool UX note), creates zero new files, reuses `repositoryPathSchema` and the existing `evidence -> protocol` import edge, extracts the exact 4 intended paths (`src/evidence.ts`, `src/protocol.ts`, `test/evidence.test.ts`, `test/protocol.test.ts`), and proposes focused tests in existing suites (though omitting direct `isFileMapPath` directory/glob cases and `evaluateEvidence` literal-matching / amendment admission checks).

### Claude plan (`c961e45301c2e953a22c1b03f2904d82981a0f16`)

1. **Backticked prose tokens outside `## Reuse and Scope` pollute `approvedPaths`**
   - **Plan claim / section:** Intro (lines 8–9), `## Exact File List to be changed or deleted` (lines 19–20), and `## Tests` (lines 88–107).
   - **Rule that must hold:** Because `extractApprovedPaths` collects every backticked token matching `isFileMapPath` outside `## Reuse and Scope`, a plan's extracted `approvedPaths` must contain only the exact files the plan intends to edit (`src/protocol.ts`, `src/evidence.ts`, `test/protocol.test.ts`, `test/evidence.test.ts`), not read-only files, dotted class/method references, or reserved/example paths.
   - **Concrete failure if followed as written:** Running the current `extractApprovedPaths` on commit `c961e45301c2e953a22c1b03f2904d82981a0f16` extracts 11 paths instead of 4: `.`, `.code-reviews`, `.git`, `.plans`, `.signals`, `GitMirror.readBlob`, `src/evidence.ts`, `src/mirror.ts`, `src/protocol.ts`, `test/evidence.test.ts`, and `test/protocol.test.ts`. That grants unintended scope over `src/mirror.ts` (and reserved roots) and forces `implementation-ready` signals to include bogus entries like `GitMirror.readBlob` (also misnaming `BareMirror` in `src/mirror.ts`). Furthermore, once the fix enables bracketed paths, `resolveApprovedPaths` re-extracting Claude's plan would also pull every backticked example path in `## Tests` (`app/api/exceptions/[id]/resolve/route.ts`, `app/(dashboard)/page.tsx`, `src/routes/[id=integer]/+page.svelte`, etc.) into `approvedPaths`.
   - **Smallest correction:** Keep read-only paths inside `## Reuse and Scope`, fix `BareMirror.readBlob`, and avoid backticking dotted identifiers, reserved root tokens, or example fixture paths outside `## Reuse and Scope`.

2. **False assumption that `isFileMapPath` already rejects `.`, `.git`, and bare coordination roots**
   - **Plan claim / section:** `## Reuse and Scope` (line 65) — "The callers' existing rejection of the exact segments `.`, `..` and `.git` still applies."
   - **Rule that must hold:** Both `amendmentPathSchema` (`src/protocol.ts`) and `isFileMapPath` (`src/evidence.ts`) must reject `.`, `..`, case-insensitive `.git`, and coordination roots (`.plans`, `.signals`, `.code-reviews`).
   - **Concrete failure if followed as written:** `isFileMapPath` (`src/evidence.ts:87-106`) currently checks only `candidate.split("/").includes("..")` and `.plans/` / `.signals/` / `.code-reviews/` with trailing slashes — it does **not** reject `.`, `app/./[id]/page.tsx`, `.git`, `.git/config`, or bare `.plans` / `.signals` / `.code-reviews`. Leaving those checks to "the callers' existing rejection" keeps all of those invalid paths accepted by `isFileMapPath` (as demonstrated by Finding 1 above).
   - **Smallest correction:** Enforce `segment !== "."`, `segment !== ".."`, and `segment.toLowerCase() !== ".git"` inside the shared segment predicate and check coordination root segments on `segments[0]` in `isFileMapPath`.

3. **Single-segment rule breaks existing root directory entries (`automation/`, `automation/**`)**
   - **Plan claim / section:** `## Exact File List to be changed or deleted` (lines 23–24) — "A single-segment candidate must still match the existing plain `FILE_MAP_SEGMENT` and contain a `.`, so prose tokens such as `items[0]`, `fn(x)`, `path.join(a)` or `arr.map(fn)` are not extracted."
   - **Rule that must hold:** Single-segment directory and tree-glob entries without a dot (such as `automation/` and `automation/**`, covered by existing `test/evidence.test.ts` expectations) must remain accepted by `isFileMapPath`, while bare extensionless identifiers and single-segment bracket/paren directory tokens remain rejected.
   - **Concrete failure if followed as written:** Requiring `body.includes(".")` for every single-segment body rejects `automation/` and `automation/**` (where `body` is `"automation"`, `segments.length === 1`, and `body.includes(".")` is `false`).
   - **Smallest correction:** For `segments.length === 1`, require `FILE_MAP_SEGMENT.test(body)` and `glob || directory || body.includes(".")`.

4. **Scope, reuse, new files, and tests (Claude)**
   - Stays within Issue 280 (defers pending-tool hold and explicitly explains excluding `$`), creates zero new files, reuses existing helpers and test fixtures, and proposes focused tests in existing suites. Its structured segment grammar also cleanly allows `[id=integer]` without permitting `=` outside brackets, though it omits Remix `$id` support that Codex and Antigravity include.

### Antigravity plan (`d11b63615738fcb67ce27ee7cb418aff66f8621d`)

- **Scope, reuse, new files, and tests:** Stays strictly within Issue 280, creates zero new files, extracts the exact 4 files to be edited (`src/evidence.ts`, `src/protocol.ts`, `test/evidence.test.ts`, `test/protocol.test.ts`) both before and after the fix, shares one balanced non-empty delimiter segment predicate (`isProductPathSegment`) from `src/protocol.ts` into `src/evidence.ts`, rejects `.`, `..`, case-insensitive `.git`, and coordination roots in both validators, preserves `automation/` and `automation/**` while blocking single-segment `[`/`]`/`(`/`)`/`$` prose tokens, and extends only the two existing test suites with focused regression cases. Minor note: its `## Tests` verification command list mentions `pnpm check:fast` (precommit) and `pnpm check` (final gate) without separately naming `pnpm test:e2e` as `verify.prepush`, though the hook owns `prepush` automatically.

## Conclusion

- **Codex (`d22757aabd64f935d9749ded14beaa986f685abd`)** has clean extracted `approvedPaths` (the exact 4 files) and accurate check commands, but needs two fixes before implementation: balanced non-empty delimiter validation (to reject malformed brackets/parens and `fn()/bar()`) and removing the single-segment directory-suffix and `$` loopholes in `isFileMapPath`.
- **Claude (`c961e45301c2e953a22c1b03f2904d82981a0f16`)** has a good structured-delimiter instinct, but its plan currently extracts 11 polluted `approvedPaths` (including `src/mirror.ts`, `.`, `.git`, `.plans`, and `GitMirror.readBlob`), misses `.` / `.git` / bare coordination-root rejection in `isFileMapPath`, and states a single-segment `.` requirement that would reject `automation/` and `automation/**`.
- **Antigravity (`d11b63615738fcb67ce27ee7cb418aff66f8621d`)** is mechanically complete without those defects: clean 4-file extracted scope, shared balanced non-empty delimiter validation in `src/protocol.ts` reused by `src/evidence.ts`, consistent `.` / `..` / `.git` / coordination rejection in both validators, safe single-segment handling that preserves root directories, and focused unit tests in existing files.
