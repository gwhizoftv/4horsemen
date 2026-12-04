# Implementation Plan — Issue 280: Support Framework Bracket, Group, and Dollar Path Segments

## Exact File List to be changed or deleted

- `src/protocol.ts` — Add shared product path-segment validation helpers (`BASE_PATH_SEGMENT_PATTERN`, `COORDINATION_ROOT_SEGMENTS`, `hasBalancedNonEmptyDelimiters`, and `isProductPathSegment`) supporting literal framework route characters (`[`, `]`, `(`, `)`, `$`) while rejecting ".", "..", case-insensitive ".git", empty or unbalanced delimiters, and wildcard/pattern characters; update `amendmentPathSchema` to use `isProductPathSegment` and `COORDINATION_ROOT_SEGMENTS`.
- `src/evidence.ts` — Replace the local `FILE_MAP_SEGMENT` regex in `isFileMapPath` with the shared `isProductPathSegment`, `BASE_PATH_SEGMENT_PATTERN`, and `COORDINATION_ROOT_SEGMENTS` helpers from `src/protocol.ts`, allowing bracketed, parenthesized, and `$` segments in multi-segment paths while keeping single-segment tokens restricted to `BASE_PATH_SEGMENT_PATTERN` so code snippets in plan prose are never extracted as approved paths.
- `test/protocol.test.ts` — Extend amendment path schema tests to cover valid Next.js, SvelteKit, Astro, Nuxt, and Remix paths as well as rejections for globs, directories, traversal, ".git", coordination roots, and empty or unbalanced delimiters.
- `test/evidence.test.ts` — Extend plan file-map path extraction, evidence evaluation, and agreed file-map amendment tests to cover framework route paths, brace expansion with framework segments, prose code-snippet rejection, literal scope matching, and amendment admission for bracketed/parenthesized/`$` paths.

### Exact Segment and Path Validation Rules

1. In `src/protocol.ts`:
   - `BASE_PATH_SEGMENT_PATTERN = /^[A-Za-z0-9_.@+-]+$/` (unchanged character set for single-segment plan tokens).
   - `PRODUCT_PATH_SEGMENT_PATTERN = /^[A-Za-z0-9_.@+$[\]()-]+$/` (adds literal `[`, `]`, `(`, `)`, and `$`, while excluding whitespace, `/`, `\`, `*`, `?`, `{`, `}`, `!`, `^`, `,`, `=`, quotes, and shell metacharacters; `[` is unescaped inside the character class to satisfy ESLint `no-useless-escape`).
   - `COORDINATION_ROOT_SEGMENTS = new Set([".plans", ".signals", ".code-reviews"])`.
   - `hasBalancedNonEmptyDelimiters(segment)`: stack-checks `[` / `]` and `(` / `)` so nesting such as "[[...slug]]", "(..)(..)photo", and "($lang)._index.tsx" succeeds, while empty pairs ("[]", "()", "[[]]") and unbalanced or misnested delimiters ("[id", "id]", "[[id]", "[id]]", "([id)]") fail.
   - `isProductPathSegment(segment)` returns true iff `PRODUCT_PATH_SEGMENT_PATTERN` matches, `segment` is neither `"."` nor `".."`, lowercase `segment` is not `".git"`, and `hasBalancedNonEmptyDelimiters(segment)` is true.
   - `amendmentPathSchema` refines `repositoryPathSchema` with `segments.every(isProductPathSegment) && !COORDINATION_ROOT_SEGMENTS.has((segments[0] ?? "").toLowerCase())`, preserving the exact existing error message.
2. In `src/evidence.ts`:
   - `isFileMapPath(candidate)` rejects whitespace or a leading slash, strips optional trailing `"/**"` or `"/"` into `body`, rejects empty `body` / leading or trailing slash / `"//"`, splits into `segments`, rejects any path whose lowercase first segment is in `COORDINATION_ROOT_SEGMENTS`, and requires every segment to satisfy `isProductPathSegment`.
   - If `segments` has length `>= 2`, return `true` (accepting multi-segment framework files, directories, and `"/**"` tree globs such as "app/api/exceptions/[id]/resolve/route.ts", "app/(dashboard)/page.tsx", "app/docs/[...slug]/page.tsx", "app/docs/[[...slug]]/page.tsx", "app/@modal/(.)photo/[id]/page.tsx", "pages/[id].vue", "src/routes/+page@(app).svelte", "app/routes/$id.tsx", "app/api/exceptions/[id]/", and "app/(dashboard)/**").
   - If `segments` has length `1`, additionally require `BASE_PATH_SEGMENT_PATTERN` on `body` and then `glob || directory || body.includes(".")`. This preserves root files ("package.json", "SessionVideo.tsx", ".gitignore") and root directories ("automation/", "automation/**") while rejecting single-segment code expressions ("items[0]", "fn(x)", "additionalPaths[0].path", "foo.bar(baz)", "$foo.bar") and single-segment bracket/group prose tokens ("[id]", "(group)", "[id]/", "(group)/", "[...slug]/**").
   - Multi-segment empty-call expressions like "isFileMapPath()/extractApprovedPaths()" are also rejected by `hasBalancedNonEmptyDelimiters`.

## Exact file list to be created

None. No new source or test files are needed; the shared segment validator belongs in `src/protocol.ts` (already imported by `src/evidence.ts`) and all new test cases belong in the existing `test/protocol.test.ts` and `test/evidence.test.ts` suites.

## Reuse and Scope

- Reuse `repositoryPathSchema` and `amendmentPathSchema` in `src/protocol.ts` as the single validation home for exact product path segments. `repositoryPathSchema` already checks exact segments via `!path.split("/").includes("..")`, so catch-all segments such as `[...slug]`, `[[...slug]]`, and intercepting segments such as `(..)photo` already pass `repositoryPathSchema` without modification.
- Reuse the existing module dependency edge from `src/evidence.ts` to `src/protocol.ts` rather than introducing a new utility file. Exporting `BASE_PATH_SEGMENT_PATTERN`, `COORDINATION_ROOT_SEGMENTS`, and `isProductPathSegment` from `src/protocol.ts` guarantees that plan extraction and amendment validation cannot drift on allowed characters, `.` / `..` / `.git` rejection, delimiter balancing, or coordination-root blocking.
- Reuse `expandFileMapBraces`, `stripSections`, `extractApprovedPaths`, and `matchesApprovedPath` in `src/evidence.ts` unchanged. `matchesApprovedPath` already performs literal equality and directory-prefix matching (never glob expansion), and `expandFileMapBraces` already expands single brace groups before calling `isFileMapPath`.
- Reuse `resolveApprovedPaths` in `src/runLoop.ts` and `BareMirror.readBlob` in `src/mirror.ts` unchanged: `resolveApprovedPaths` already re-invokes `extractApprovedPaths` on selected plan blobs so upgraded extraction applies automatically, and `BareMirror.readBlob` already passes `--literal-pathspecs` to `git ls-tree` and uses literal `git show <sha>:<path>`.
- Reuse the existing test helpers (`order`, `mirror`, `sha`, `common`, `actionId`, `digest`) and `describe` blocks in `test/evidence.test.ts` and `test/protocol.test.ts`.
- Scope stays strictly within the path extraction and amendment validation bug described in Issue 280. No new files, no new dependencies, and no changes to `src/runLoop.ts`, `src/mirror.ts`, `src/changeClassification.ts`, or `githooks/`.

## Tests

Extend the two existing unit test suites with focused cases that fail before the change and pass after it:

1. In `test/protocol.test.ts` (inside `"published protocol schemas"`):
   - Verify `planAmendmentRequestSchema` accepts exact product paths containing dynamic brackets, catch-all, optional catch-all, route groups, intercepting routes, and `$` segments: "environment/app/app/api/exceptions/[id]/resolve/route.ts", "app/(dashboard)/page.tsx", "app/docs/[...slug]/page.tsx", "app/docs/[[...slug]]/page.tsx", "app/@modal/(..)photo/[id]/page.tsx", "pages/[id].vue", "src/routes/+page@(app).svelte", "app/routes/$id.tsx", and "app/routes/($lang)._index.tsx".
   - Verify `planAmendmentRequestSchema` still rejects wildcards and globs ("app/[id]/*", "app/[id]/**", "app/[id]/?.ts", "app/[id]/{a,b}.ts", "app/[!a]/page.tsx", "app/[^a]/page.tsx"), directories ("app/[id]/", "app/(dashboard)/"), traversal/dot segments (".", "..", "app/[id]/../secret.ts", "app/./[id]/page.tsx"), case-insensitive ".git" (".git/config", "app/[id]/.GIT/hooks"), coordination roots (".plans/[id]/plan.md", ".signals/issue-1/ready.json", ".code-reviews/issue-1/review.md"), and empty or unbalanced delimiters ("app/[id/page.tsx", "app/id]/page.tsx", "app/[[id]/page.tsx", "app/[id]]/page.tsx", "app/(dashboard/page.tsx", "app/([id)]/page.tsx", "app/[]/page.tsx", "app/[[]]/page.tsx", "app/()/page.tsx").
2. In `test/evidence.test.ts` (inside `"plan file-map path extraction"`, `"evidence evaluation"`, and `"agreed file-map amendments"`):
   - Verify `isFileMapPath` accepts Next.js, SvelteKit, Astro, Nuxt, and Remix file, directory, and tree-glob paths (including "app/api/exceptions/[id]/resolve/route.ts", "app/(dashboard)/page.tsx", "app/docs/[...slug]/page.tsx", "app/docs/[[...slug]]/page.tsx", "app/@modal/(.)photo/[id]/page.tsx", "app/@modal/(..)photo/[id]/page.tsx", "pages/[id].vue", "src/routes/+page@(app).svelte", "app/routes/$id.tsx", "app/routes/($lang)._index.tsx", "app/api/exceptions/[id]/", and "app/(dashboard)/**").
   - Verify `isFileMapPath` rejects single-segment code expressions ("items[0]", "fn(x)", "fn()", "additionalPaths[0].path", "foo.bar(baz)", "$foo.bar"), single-segment bracketed/parenthesized tokens and globs ("[id]", "(group)", "[id]/", "(group)/", "[...slug]/**"), empty or unbalanced delimiters ("app/[]/page.tsx", "app/()/page.tsx", "app/[id/page.tsx", "app/[[id]/page.tsx", "app/[id]]/page.tsx", "app/([id)]/page.tsx", "isFileMapPath()/extractApprovedPaths()"), wildcard/glob patterns ("app/[id]/*.ts", "app/[id]/?.ts", "app/[!a]/page.tsx", "app/[a,b]/page.tsx"), and dot/traversal/".git"/coordination paths (".", "..", "./app/[id]/page.tsx", "app/./[id]/page.tsx", "app/[id]/../secret.ts", ".git/config", "app/[id]/.GIT/config", ".plans", ".plans/[id]/plan.md").
   - Verify `extractApprovedPaths` retains framework paths (including single brace expansion such as "app/api/exceptions/[id]/{resolve,dismiss}/route.ts") while ignoring backticked code prose ("items[0]", "fn(x)", "additionalPaths[0].path", "foo.bar(baz)", "isFileMapPath()/extractApprovedPaths()").
   - Verify `evaluateEvidence` extracts framework paths from a plan, enforces literal matching on implementation pins (accepting "app/api/exceptions/[id]/resolve/route.ts" and rejecting "app/api/exceptions/123/resolve/route.ts"), and admits a `plan-amendment-request` for "environment/app/app/api/exceptions/[id]/resolve/route.ts".

### Verification Commands

- Focused unit tests during development: `pnpm exec vitest run --config vitest.config.ts test/evidence.test.ts test/protocol.test.ts`
- Mandatory pre-commit verification (owned by the commit hook): `pnpm check:fast` (runs `pnpm lint && pnpm typecheck && pnpm test:fast && pnpm test:system`)
- Coordinator-owned final gate runs full `pnpm check` (`pnpm build && pnpm check:fast && pnpm test:e2e`).

## Alternatives Rejected

1. **Hardcoding framework-specific whole-segment regexes** (for example allowing only whole segments matching `^(...)$` or `^[...]$`): Rejected because real framework files legitimately combine literal text and extensions with brackets or parentheses in the same segment — such as Next.js Pages Router ("pages/[id].tsx"), Next.js intercepting routes ("(.)photo", "(..)(..)photo"), Astro ("src/pages/blog/[slug].astro"), Nuxt ("pages/[id].vue", "pages/users-[group]/[id].vue"), SvelteKit ("+page@(app).svelte", "[year]-[month]"), and Remix ("($lang)._index.tsx"). Whole-segment patterns would reject these valid routes while a regex with optional `]` can accidentally allow unbalanced brackets like "[[...slug]". Balanced non-empty delimiter validation handles all of them cleanly and accurately.
2. **Allowing `=` inside path segments** (for SvelteKit param matchers like "[page=integer]"): Rejected because allowing `=` in `isFileMapPath` risks turning backticked CLI flags or assignments containing `/` (such as "--config=src/foo" or "ref=origin/main") into false-positive approved paths, and `=` is not requested by Issue 280.
3. **Allowing `[`, `]`, `(`, `)`, `$` on single-segment tokens in `isFileMapPath`**: Rejected because single-segment dotted code expressions in plan prose (such as "additionalPaths[0].path", "foo.bar(baz)", and "process.argv[2]") are syntactically indistinguishable from a root filename with brackets or parentheses, whereas framework routes live in multi-segment directories.
4. **Checking extracted plan tokens against the Git tree on disk**: Rejected because plans legitimately list files to be created (which do not exist at baseline) and `isFileMapPath` / `extractApprovedPaths` are pure synchronous functions without mirror access.
5. **Implementing owner holds/warnings for stalled interactive pending tool calls** (the secondary UX note in Issue 280): Rejected as out of scope for this bugfix. It is not part of the acceptance criteria and belongs in a dedicated UX/run-loop issue rather than expanding this focused path-validation change.

## Risks and Mitigations

- **Risk: Glob confusion with bracket characters.** Because POSIX globs use `[...]` for character classes, a future caller passing an approved path to a glob matcher could misinterpret `[id]`. **Mitigation:** `matchesApprovedPath` in `src/evidence.ts` strictly performs literal equality and directory-prefix matching (never glob expansion), `BareMirror` already passes `--literal-pathspecs` to `git ls-tree`, wildcard/character-class negation characters (`*`, `?`, `!`, `^`, `,`, `{`, `}`) remain rejected, and unit tests explicitly assert that approving "app/api/exceptions/[id]/resolve/route.ts" rejects "app/api/exceptions/123/resolve/route.ts".
- **Risk: Backticked code snippets in plans leaking into `approvedPaths`.** **Mitigation:** Restricting `[`, `]`, `(`, `)`, and `$` in `isFileMapPath` to multi-segment paths (`segments` length `>= 2`) and rejecting empty or unbalanced delimiter pairs blocks single-segment indexing/calls ("items[0]", "fn(x)", "additionalPaths[0].path", "foo.bar(baz)") and multi-segment empty-call prose ("isFileMapPath()/extractApprovedPaths()").
- **Risk: Tightening `isFileMapPath` to reject ".", ".git", and bare coordination roots (".plans", ".signals", ".code-reviews") breaking an existing expectation.** **Mitigation:** None of those are valid product file-map entries (and `amendmentPathSchema` already rejects all of them); root dotfiles like ".gitignore" and ".github/workflows/ci.yml" remain accepted, verified by the existing and new test suites.

## Conclusion

Sharing a single balanced-delimiter product path-segment validator in `src/protocol.ts` and reusing it in both `amendmentPathSchema` and `src/evidence.ts`'s `isFileMapPath` resolves both root causes of Issue 280 with minimal code, zero new files, consistent security invariants across plan extraction and amendment validation, and focused regression coverage in `test/protocol.test.ts` and `test/evidence.test.ts`.
