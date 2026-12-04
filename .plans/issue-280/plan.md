# Issue 280 — Literal framework paths in approved scope

## Exact File List to be changed or deleted

- `src/protocol.ts` — Extract the path check inside amendmentPathSchema into an exported pure predicate for a slash-separated product path. Extend the segment allowlist with square brackets, parentheses and the dollar sign. Reject empty segments, single and double dot segments, case-insensitive .git segments at any depth, and the three reserved coordination roots. Use the predicate inside the existing repositoryPathSchema refinement to preserve its length bounds and error reporting.
- `src/evidence.ts` — Apply the same predicate in isFileMapPath after removing a supported directory suffix. Preserve the dotted-root-file heuristic. Require path context (multiple segments or an explicit directory suffix) for brackets and parentheses in extracted tokens. This excludes standalone calls and indexing expressions even when they contain a dot. Preserve accepted spelling verbatim.
- `test/evidence.test.ts` — Extend plan file-map extraction coverage with a mixed Markdown example and assert the full approved list.
- `test/protocol.test.ts` — Extend the existing amendment-request schema test with framework path examples and invalid exact-path cases.

## Exact file list to be created

None. Both entry points and their test suites already exist.

## Reuse and Scope

The shared predicate replaces the duplicated character checks. Evidence already imports protocol. Keep extractApprovedPaths, expandFileMapBraces and stripSections responsible for Markdown, brace expansion and reuse-section exclusion. Keep matchesApprovedPath responsible for literal equality and slash-delimited prefix matching. The change needs no filesystem lookup, schema version, dependency or new fixture. The pending-tool owner alert mentioned in the issue is a separate workflow decision.

## Tests

1. In the existing extraction suite, build one plan containing app/api/exceptions/[id]/resolve/route.ts, app/(dashboard)/page.tsx, app/docs/[...slug]/page.tsx, app/docs/[[...slug]]/page.tsx, pages/[id].vue and routes/$id.tsx. Expect exactly those six paths in sorted order. Include standalone items[0], fn(x), items[0].length and fn(x.y), plus examples containing a dot segment, a mixed-case .git segment, and a wildcard. Today the extractor drops the routes and admits some reserved segments.
2. In the existing schema test, place the same six paths in the valid request’s additionalPaths with reasons and assert they round-trip literally. Extend its invalid-path table with a question-mark wildcard, an embedded star, a mixed-case nested .git segment, and the two remaining coordination roots. Existing cases already cover traversal, empty segments, a directory suffix, a tree glob and braces. The valid request fails on the baseline.
3. Run `pnpm exec vitest run --config vitest.config.ts test/evidence.test.ts test/protocol.test.ts` during implementation. The issue declares `pnpm run check:fast` for product precommit, `pnpm run test:e2e` for product prepush and `pnpm run check` for final coordinator verification.

## Alternatives Rejected

Editing the two allowlists independently would leave the same rule in two places. Interpreting brackets as glob syntax would change which files an approval covers. Looking up paths in a Git tree would exclude files a plan proposes to create.

## Risks and Mitigations

Catch-all routes contain consecutive dots inside a larger segment. Compare complete segments when detecting traversal. Plan parsing already recognizes trailing slash and double-star tree notation and expands one brace group into concrete entries. Handle those forms only at the existing plan layer so amendment validation still rejects directory and pattern syntax. Keep filenames opaque during matching so the characters in a route name cannot broaden an approval to a sibling.

## Conclusion

Both the selected plan and an approved amendment can name the same literal framework file. Two existing suites exercise the reported failure at the points where scope enters the workflow.
