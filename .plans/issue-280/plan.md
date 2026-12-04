# Plan — issue 280: accept framework bracket/group path segments

Two path validators share the segment regex `/^[A-Za-z0-9_.@+-]+$/`. Because of
that, a selected plan's file map silently drops Next.js/SvelteKit/Astro/Nuxt route
paths such as `app/api/exceptions/[id]/resolve/route.ts`, and
`plan-amendment-request` rejects the same paths. Every downstream consumer
already treats approved paths literally. `matchesApprovedPath` in
`src/evidence.ts` uses string equality and prefixes. `GitMirror.readBlob` in
`src/mirror.ts` uses `--literal-pathspecs ls-tree` and `git show <sha>:<path>`.
`changedPaths` reads `diff --name-only -z`. Nothing treats `[` or `(` as glob
syntax, so the fix only needs to widen the segment grammar in both validators.
The grammar stays structured, not a bare character-class widening, so wildcards
(`*`, `?`, `{`, `}`), traversal, `.git`, and coordination paths stay rejected.

## Exact File List to be changed or deleted

- `src/protocol.ts`: add one exported segment predicate, `isLiteralPathSegment`,
  next to `repositoryPathSchema`, and make `amendmentPathSchema` use it in place
  of the inline `/^[A-Za-z0-9_.@+-]+$/` test. The `.`, `..`, `.git`, and
  `.plans`/`.signals`/`.code-reviews` exclusions stay unchanged.
- `src/evidence.ts`: make `isFileMapPath` accept a segment when it passes
  `isLiteralPathSegment`. Bracket or parenthesis groups count only when the
  path body has at least two segments. A single-segment candidate must still
  match the existing plain `FILE_MAP_SEGMENT` and contain a `.`, so prose
  tokens such as `items[0]`, `fn(x)`, `path.join(a)` or `arr.map(fn)` are not
  extracted. Update the doc comment.
- `test/evidence.test.ts`: extend the existing `plan file-map path extraction`
  describe block (cases in Tests).
- `test/protocol.test.ts`: extend the existing case `accepts only bounded exact
  additive request paths with nonblank reasons` (cases in Tests).

## Exact file list to be created

None. Everything goes into existing source and test files. The coordinator
artifact `.plans/issue-280/plan.md` is this plan itself, not a product file.

## Reuse and Scope

Reused, unchanged:
- `repositoryPathSchema` (`src/protocol.ts`): its absolute-path and `..`
  checks compare exact segments, so `[...slug]` and `(..)photo` already pass it
  and `..` stays rejected.
- `FILE_MAP_SEGMENT` (`src/evidence.ts`): stays the plain-segment rule and is
  still the only rule for single-segment candidates.
- `expandFileMapBraces` (`src/evidence.ts`): it rejects only braces, so
  `app/[id]/{page,layout}.tsx` expands as before and each result goes through
  the widened `isFileMapPath`.
- `extractApprovedPaths`, `stripSections`, `matchesApprovedPath`,
  `resolveApprovedPaths` (`src/runLoop.ts`) and `amendmentPaths`: unchanged.
  `resolveApprovedPaths` re-extracts the selected plan on each R4/R6 action, so
  an issue already in progress picks up the corrected extraction without a
  migration.
- Test fixtures: the `common`, `actionId` and `digest` constants and the
  `request` object in `test/protocol.test.ts`, and the plan-string style of the
  existing `extractApprovedPaths` cases in `test/evidence.test.ts`.

Segment grammar for `isLiteralPathSegment`: one or more tokens, each one of:
- a plain run `[A-Za-z0-9_.@+-]+`;
- a bracket group `[name]` or `[[name]]`, where `name` is
  `[A-Za-z0-9_.@+=-]+`. This covers `[id]`, `[...slug]`, `[[...slug]]`, and
  SvelteKit matchers like `[id=integer]`;
- a parenthesis group `(name)`, where `name` is `[A-Za-z0-9_.@+-]+`. This
  covers `(dashboard)` and Next.js intercepting `(.)x`, `(..)x`, `(...)x`.

The callers' existing rejection of the exact segments `.`, `..` and `.git`
still applies. Mixed segments such as `[id].vue`, `[...slug].astro` and
`[slug]-[id]` are accepted. Unbalanced groups (`[id`, `id)`) and anything with
`*`, `?`, `{`, `}`, `!`, `$`, spaces or backslashes are rejected.

New file justification: none created. One new exported function,
`isLiteralPathSegment`, keeps the two validators from drifting apart again,
which is the root cause of this issue. It lives in `src/protocol.ts` because
`src/evidence.ts` already imports from there.

Out of scope: the issue's secondary UX note (an owner warning when an agent
sits on a pending interactive tool call) is a separate runtime/status feature
and not part of the acceptance criteria. Remix `$id` segments are also out of
scope (see Alternatives Rejected).

## Tests

All cases join existing test files and fail on the current code because the
bracket/paren paths are rejected or dropped:

1. `test/evidence.test.ts`, describe `plan file-map path extraction`, new case
   `accepts framework bracket and group route segments`:
   `isFileMapPath` returns true for
   `app/api/exceptions/[id]/resolve/route.ts`, `app/(dashboard)/page.tsx`,
   `app/docs/[...slug]/page.tsx`, `app/docs/[[...slug]]/page.tsx`,
   `src/routes/[id=integer]/+page.svelte`, `src/pages/[...slug].astro`,
   `app/@modal/(..)photo/[id]/page.tsx`. It returns false for
   `app/[id/page.tsx`, `app/*/page.tsx`, `app/?/page.tsx` and
   `app/[id]/../secret.ts`.
2. Same describe, new case `extracts bracketed route paths from a plan but not
   code snippets`: a plan whose Exact File Map lists
   `` `environment/app/app/api/exceptions/[id]/resolve/route.ts` ``,
   `` `app/docs/[[...slug]]/{page,layout}.tsx` ``, and prose tokens
   `` `items[0]` ``, `` `fn(x)` ``, `` `path.join(a)` ``, `` `arr.map(fn)` ``.
   The expected `extractApprovedPaths` result is exactly the route path plus
   the two brace-expanded paths.
3. `test/protocol.test.ts`, existing case `accepts only bounded exact additive
   request paths with nonblank reasons`: add an accepted loop over
   `app/api/exceptions/[id]/resolve/route.ts`, `app/(dashboard)/page.tsx`,
   `app/docs/[...slug]/page.tsx` and `app/docs/[[...slug]]/page.tsx`, each
   parsing with `planAmendmentRequestSchema`. Extend the existing rejection list
   with `test/*.ts`, `test/a?.ts`, `app/[id/page.tsx` and
   `.plans/issue-1/[id].md`. The existing `{a,b}`, `/`, `**`, `..`, `.git` and
   coordination rejections stay.

Commands: while developing, run the focused suite
`pnpm vitest run test/evidence.test.ts test/protocol.test.ts`. The pre-commit
hook owns `pnpm check:fast` (lint, typecheck, fast tests). The coordinator owns
final checks at the approved pin.

## Alternatives Rejected

- **Add `[]()` to the character class in both regexes.** This would accept
  unbalanced or meaningless segments (`]x[`, `((`). Plan extraction would also
  pick up single-segment code like `path.join(a)`. The structured token grammar
  costs about the same and keeps each segment readable as a framework route
  segment.
- **Check candidates against the repository tree at the baseline.** This would
  drop files a plan legitimately creates, which the "Exact file list to be
  created" section relies on. It would also need mirror I/O inside a pure
  extractor.
- **Accept `$` (Remix `$id`).** It is not in the acceptance criteria, and
  backticked shell text such as `$HOME/.config/app.json` would start being
  extracted as an approved product path. It can be revisited in its own issue
  if Remix repositories are coordinated.
- **Warn when extraction drops a token.** Plans routinely backtick
  identifiers, so a drop warning would be noisy. Fixing the grammar removes the
  false negative this issue reports.
- **Implement the pending-tool-call owner hold.** This is a separate feature
  with its own state and status surface, outside the acceptance criteria.

## Risks and Mitigations

- **Risk: a future consumer passes approved paths to Git as glob pathspecs,
  where `[id]` would be a character class.** Mitigation: the current consumers
  are literal (listed in the intro). The new `isLiteralPathSegment` doc comment
  states that callers must match literally, and the existing `readBlob` uses
  `--literal-pathspecs`.
- **Risk: prose false positives grow the approved scope.** Mitigation:
  bracket/paren tokens count only in multi-segment paths, and Test 2 pins
  `items[0]`, `fn(x)`, `path.join(a)` and `arr.map(fn)` as not extracted.
- **Risk: scope drift on an issue already in progress.**
  `resolveApprovedPaths` re-extracts on each R4/R6 action, so a selected plan
  that already named a bracketed path will gain it. That is the intended
  correction. Plans that named only plain paths extract the same set as before,
  because every existing plain-segment test stays unchanged and passing.
- **Risk: amendment validation becomes looser for globs.** Mitigation: `*`,
  `?`, `{`, `}` remain outside the grammar, and Test 3 adds explicit rejections
  for them.

## Conclusion

Add one shared `isLiteralPathSegment` predicate in `src/protocol.ts` that
accepts plain runs plus balanced `[name]`, `[[name]]` and `(name)` tokens. Use
it in `amendmentPathSchema` and, for multi-segment bodies only, in
`isFileMapPath` in `src/evidence.ts`. Then extend the two existing test files
with the framework-path acceptance and code-snippet and glob rejection cases.
This meets all four acceptance criteria in two source files and two test files,
with no new files or dependencies.
