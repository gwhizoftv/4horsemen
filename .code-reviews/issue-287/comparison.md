# Implementation comparison, issue 287

## Comparison

Pins compared:

- claude `7b256b108be1b18b1977f6d78ce7482df69aad9c` (my own)
- antigravity `1280afebdec4fbe4fc97957faeec28feee992f5b`
- codex `d46b71dd83edab108818ca57c865b900a57f00dd`
- muse `4d468e38a281c920fc8b1421d5a3f4b4f20578ad`

I prefer codex. It is the only pin that kept the approved plan in every drop case I
tried, and it has the smallest source change. All four complete the main path.

### What I ran

I copied the pins to a scratch directory and ran the same probes on each. These are
investigation runs, not the coordinator's checks. No recorded check results were
supplied with this action, so I make no claim about full suites on the peer pins.

- **End to end:** the canary from my pin (one rejected round, a restart, then a
  second-round approval that adds a file) passes on antigravity, codex and muse. It
  passed on my pin when I pushed.
- **Drop to the selected author, two agents, round 1 unanimously approved and published:**

| Pin | Cursor at `R4.implement` | Cursor still at `R3.plan-verify` |
|---|---|---|
| claude | keeps the approved revision | **falls back to the original plan** |
| antigravity | keeps the approved revision | **falls back to the original plan** |
| codex | keeps the approved revision | keeps the approved revision |
| muse | **falls back; `scopeHash` changes** | **falls back to the original plan** |

- **Same drop with a rejected or unvoted draft:** every pin correctly uses the original plan.
- **Selected author dropped:** every pin reaches `R4.implement` on the survivor's plan.
- **Heading quoted in a code fence inside Review Dispositions:** claude, antigravity and
  codex grant no extra paths. Muse does.

### Findings

1. **muse, `src/runLoop.ts:738` (through the roster check at line 338).** Work in
   progress must keep the plan and scope it was approved against. `verifyRoundApproved`
   requires the ballot batch roster to equal the current active roster, so an approval
   stops counting once a voter is dropped. With codex's approved revision in
   implementation, dropping claude changed the bound input from the revision to the
   original plan, `approvedPaths` from `src/draft-1.ts` to `src/original.ts`, and the
   `scopeHash`. The author is then held to a plan the agents had voted to change. Test:
   build the `R4.implement` order before and after that drop and expect equal inputs and
   `scopeHash`.

2. **muse, `src/evidence.ts:161`.** Paths quoted only in Review Dispositions must not
   become approved. `stripSections` does not track code fences, so a quoted `## Tests`
   heading ends the excluded section early. A later line, "rejected `src/evil.ts`", then
   put `src/evil.ts` in `approvedPaths`: rejecting a file authorizes editing it. Test:
   `extractApprovedPaths` on a disposition containing a fenced heading followed by a
   rejected path.

3. **claude, `src/state.ts:1614` with `src/runLoop.ts:392`.** A revision that was
   unanimously approved and published must survive a drop to its author, as my own
   `docs/coord-driver.md:702` states. `dropAgent` removes the dropped agent's responses
   for the current step, and `planRevisionApproved` needs a response for every batch
   entry. If the owner drops the other voter after publication but before the cursor
   leaves `R3.plan-verify` (for example, during a pause), the original plan is
   implemented without the agreed changes. My tests covered only the `R4.implement`
   cursor. Test: the "keeps an approved draft" case with the cursor at `R3.plan-verify`
   round 1. Codex's fix, retaining the former votes for this case, is suitable.

4. **antigravity, `src/ownerControls.ts:187`.** Same rule and same window as finding 3.
   Survival depends on `approvedPlanSha`, which is written by a separate decision after
   publication, so a drop in between discards the approved revision. Test: as in finding 3.

5. **muse, `src/orderScaffold.ts` (`R3.plan-revise` case) and `src/evidence.ts:356`.** An
   action must state every condition that can reject its artifact, and a revision must
   build on the plan it revises. The evidence check requires each bound review's commit
   SHA, but neither the action text nor the protocol template asks for it, so an author
   who follows the instructions can be rejected. The check also refuses only the
   identical commit, with no ancestry test, so an unrelated rewrite is accepted. Tests:
   expect the scaffold to request review SHAs, and expect rejection when `isAncestor` is
   false for the bound plan.

6. **codex, `src/machine.ts:318`, and muse, `src/machine.ts:313` (minor).** An owner
   question must say which decision it concerns. Both reuse `ballot-escalation` and
   `revision-limit` for plan questions, and the prompt reads "revision-limit at revision
   round 3". An owner who knows the product loop could take it for a product revision.
   Answers are routed correctly by the cursor. Claude and antigravity use separate kinds.

### Scope, reuse and coverage

- **Size** (added or changed lines, source / tests): codex 380 / 312, claude 420 / 416,
  muse 563 / 869, antigravity 819 / 995. No pin adds a product file or changes a path
  outside the approved map.
- **codex** reuses `ballotBatchKindForStep`, `isBallotStep` and the existing batch lookup.
  When a revision exists without approval it binds no plan at all, which is safer than the
  silent fallback in claude and muse. It also reroutes file cleanup for every accepted
  submission through the amendment retirement queue (`src/runLoop.ts:2352`, `2610`). That
  addresses a crash window that existed before this issue and is not in the selected plan.
  I found no failure caused by it, but reviewers should accept it deliberately.
- **claude** reuses the same helpers and leaves the acceptance order alone, so the older
  crash window remains.
- **antigravity** stores the approval explicitly, which is easy to audit, at the cost of a
  new decision type, new durable fields and repeated schemas. It keeps a separate
  step-to-batch mapping in `src/machine.ts`. It also moves acceptance cleanup after the
  state write (`src/runLoop.ts:2402`, `2661`), a smaller change than codex's for the same
  window and likewise outside the selected plan.
- **muse** also reuses the helpers, but repeats the vote rules across two schemas.
- **Tests:** codex's cover the drop window that my own missed. All four add cases to
  existing test files.
- **Documentation:** all four carry the preservation rule. Codex and muse update the README
  overview; claude and antigravity do not. No pin edits `AGENTS.md`, as the owner directed.

### Recommendation

Select codex `d46b71dd83edab108818ca57c865b900a57f00dd`, and in revision give plan
questions their own kinds (finding 6). Claude is second with one contained defect
(finding 3), then antigravity (finding 4 and more machinery). Muse needs findings 1, 2
and 5 fixed first.
