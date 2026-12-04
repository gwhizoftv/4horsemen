# Implementation comparison: issue 280

Bound implementation pins compared:
- claude `8603708cf366e5330705859ebfa94b71da479775`
- antigravity `b413a49d3cf13f3429805d6e44ab11ad71f5bda6`
- codex `1e0d4163747e0a89ded5a7490a52f19e85b41baf`

I compared the three bound worktrees file by file with `diff -u`, using the
claude worktree as the reference, against the selected antigravity plan
(`d11b63615738fcb67ce27ee7cb418aff66f8621d`). I ran no product suites. Each
pin's commit hooks and the coordinator's checks are the verification of
record. I did run one local filesystem probe, cited in finding 1.

## Comparison

### Common ground

All three pins change exactly the four approved files: `src/protocol.ts`,
`src/evidence.ts`, `test/protocol.test.ts` and `test/evidence.test.ts`. No pin
adds a file, a dependency, or anything else from the coordinator-resolved list.
All three implement the plan's core mechanism the same way:
- `PRODUCT_PATH_SEGMENT_PATTERN` is `/^[A-Za-z0-9_.@+$[\]()-]+$/`.
- A balanced, non-empty delimiter check is written three ways but behaves the
  same. Each one rejects `[]`, `()`, `[[]]`, `[id`, `id]`, `[[id]`, `[id]]` and
  `([id)]`, and accepts `[[...slug]]`, `(..)photo`, `+page@(app).svelte` and
  `($lang)._index.tsx`.
- `.`, `..` and `.git` in any letter case are rejected at any depth.
- `isFileMapPath` accepts multi-segment route paths, keeps single-segment
  tokens on `BASE_PATH_SEGMENT_PATTERN`, and still accepts `automation/` and
  `automation/**`.

All four acceptance criteria hold in each pin: retained route paths, accepted
amendments, rejected prose snippets, and unit coverage in both suites.

### Differences

| | claude `8603708c` | antigravity `b413a49d` | codex `1e0d4163` |
|---|---|---|---|
| Coordination-root check | case-insensitive (as planned) | **case-sensitive** (deviates from plan) | case-insensitive (as planned) |
| `$HOME/…`, `$lib/…`, `$(pwd)/…` in plan prose | extracted (plan-accepted) | **rejected** (added beyond plan) | extracted (plan-accepted) |
| Shared API from `protocol.ts` | `isProductPathSegment`, `COORDINATION_ROOT_SEGMENTS`, `BASE_PATH_SEGMENT_PATTERN` | same as claude | `isLiteralProductPath`, `BASE_PATH_SEGMENT_PATTERN`; segment helpers private |
| Literal-match test with `evaluateEvidence` | yes, using dir `i` | yes, using dir `i` | **missing** |
| Amendment admission via `evaluateEvidence` | separate case | folded into the literal-match case | folded into the existing admission case |
| Unrelated churn | none | none | moves the `amendmentReasonSchema` declaration |

### Findings

1. **antigravity: `src/protocol.ts:177` and `src/evidence.ts:97`.**
   **Rule:** The selected plan (lines 18 and 20) requires coordination roots to
   be compared after `.toLowerCase()`, so a case variant of `.plans`,
   `.signals` or `.code-reviews` is never product scope.
   **Failure:** Both checks compare case-sensitively. An amendment for
   `.Signals/issue-280/implementation-ready-codex.json` passes
   `amendmentPathSchema` and can be balloted as product scope. A plan backtick
   of `.PLANS/issue-1/plan.md` is extracted into `approvedPaths`. On this
   coordinator's volume (APFS, case-insensitive), I checked that
   `.SIGNALS/issue-280` resolves to the real `.signals/issue-280` directory, so
   the approved spelling names evidence files on disk.
   **Mitigation and severity:** The literal `matchesApprovedPath` check still
   rejects the commit Git records under the index's `.signals/...` spelling.
   The baseline was also case-sensitive, so this is a plan deviation and a
   wasted amendment round, not a scope escape. Non-blocking.
   **Smallest test:** In `test/protocol.test.ts`, add
   `.Signals/issue-1/ready.json` to the rejected amendment paths. Codex's pin
   already asserts exactly this.

2. **codex: `test/evidence.test.ts` (no case added).**
   **Rule:** The selected plan's Tests §2, final bullet, requires an
   `evaluateEvidence` case proving an approved `[id]` route is matched
   literally: the route itself is accepted and a sibling a glob would match is
   rejected.
   **Failure:** Suppose a later change makes `matchesApprovedPath`
   (`src/evidence.ts`) glob-aware, for example by switching to
   picomatch/minimatch for `dir/**` support. Then an approval of
   `app/api/exceptions/[id]/resolve/route.ts` silently covers
   `app/api/exceptions/i/resolve/route.ts`, and every codex test still passes.
   **Smallest test:** The claude case "extracts a bracketed route from a plan
   and matches it literally, not as a glob class" (claude pin,
   `test/evidence.test.ts`), or the equivalent antigravity case.

3. **antigravity: `src/evidence.ts:100`.**
   **Rule:** Implementation stays within the selected plan, which accepts `$`
   in any multi-segment path.
   **Observation:** Antigravity also rejects multi-segment tokens whose first
   segment starts with `$`, or that contain `$(`. This addresses review
   finding 4 (phantom `$HOME/…`, `$lib/…`, `$(pwd)/…` scope), and its test
   asserts it. Remix `app/routes/$id.tsx` still passes, so I see no concrete
   failure. The rule exists only in extraction: `amendmentPathSchema` still
   accepts `$lib/x.ts`. That asymmetry is harmless, because a real top-level
   `$` directory can still be added by amendment. This is a reasonable,
   documented extension; I record it only as a plan deviation.

4. **codex: `src/protocol.ts:136` and `src/protocol.ts:162–169`.**
   **Rule:** Avoid unrelated churn.
   **Observation:** Moving `amendmentReasonSchema` above the new helpers is a
   reorder with no behaviour change. Folding the root check into one exported
   `isLiteralProductPath`, with the segment helpers private, is a tighter API
   than the plan's three exports. Behaviour is identical (`evidence.ts:89`
   strips `/` and `/**` first). It also lets the separate whitespace and
   leading-slash guards go, because an empty or space-containing segment fails
   the pattern. Not a defect.

### Scope, reuse and test focus

- **claude:** implements the plan as specified, with no deviations. Coverage is
  focused: three extraction cases, one amendment schema case, one end-to-end
  literal-match case, and one amendment-admission case. All are in existing
  describe blocks.
- **antigravity:** plan-faithful except findings 1 and 3. Its tests merge
  accept/reject into one case and put literal matching and amendment admission
  in one case. That is compact, with coverage equivalent to claude's plus the
  `$` exclusions.
- **codex:** the least code and the cleanest shared API. It folds the route
  amendment into the existing admission test and adds a single extraction case
  that drives every accepted and ignored token through `extractApprovedPaths`.
  It omits the planned literal-match test (finding 2).

### Assessment

No blocking defects. All three pins fix issue 280 with equivalent runtime
behaviour on every acceptance-criteria path.
- **claude `8603708cf366e5330705859ebfa94b71da479775`:** the only pin with
  neither a plan deviation nor a missing planned test.
- **codex `1e0d4163747e0a89ded5a7490a52f19e85b41baf`:** has the tidiest API
  but lacks the literal-matching regression guard.
- **antigravity `b413a49d3cf13f3429805d6e44ab11ad71f5bda6`:** adds a useful
  `$`-prose guard, but drops the planned case-insensitive coordination-root
  check, which matters on this case-insensitive volume.

Either finding 1 or finding 2 can be fixed with a one-line test or a one-line
change in a revision.
