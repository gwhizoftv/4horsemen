# Implementation comparison, issue 287

## Comparison

Pins compared:

- codex `bb13d8120dad5699628d4b5313ac2f0615042502`
- claude `a3122b21dd136de34712ecde4599e3c35a8fd241` (my own)
- antigravity `991f9e942a299f380239c852e9b9e0b5ec9cf6b6`

I recommend codex. It passed every probe below, and each other pin failed at least one.
Its open findings are both minor.

### What changed since the last comparison

- **codex** fixed inline triple backticks being read as an opening code fence.
- **claude** fixed the drop between publishing an approval and leaving `R3.plan-verify`.
- **antigravity** clears stale completion files on a drop, raised the response size
  limit, rejects a revision with no bound plan, added the README text, and added tests.
  It did not fix the drop window.

### What I ran

I ran the same probes on scratch copies of the three pins. They investigate findings and
are not the coordinator's checks.

| Probe | codex | claude | antigravity |
|---|---|---|---|
| Voter dropped after approval is published, cursor still at `R3.plan-verify` | keeps approved plan | keeps approved plan | **uses original plan** |
| Same drop once at `R4.implement`: same plan, paths and `scopeHash` | yes | yes | yes |
| Rejected or unvoted draft, drop leaves only its author | original plan | original plan | original plan |
| Author's old `complete` file present at a plan-loop drop | cleared | **read as the next action's submission** | cleared |
| Inline triple backticks or a fenced heading near Review Dispositions | no extra paths | no extra paths | no extra paths |
| Same plan with CRLF line endings | no extra paths | **grants excluded paths** | no extra paths |

My end-to-end canary (rejected round, restart, second-round approval that adds a file)
passes on codex and antigravity. On my own pin it passed in the pre-push hook.

The issue journal records hook runs of `check:fast` and `test:e2e` that passed for all
three agents. Antigravity's first `test:e2e` push run failed and a later one passed. These
are hook observations. I did not run the full suites on the peer pins.

### Findings

1. **antigravity, `src/ownerControls.ts:189-204`.** A revision that was unanimously
   approved and published must survive a drop that leaves only its author. Survival here
   depends on `approvedPlanSha`, which a separate decision writes after publication. If
   the other voter is dropped in between, the approved draft and its votes are deleted and
   the author is ordered to implement the original plan, without the agreed changes or
   added paths. Test: seed a published unanimous round 1 with the cursor at
   `R3.plan-verify`, drop the voter, and expect `R4.implement` to cite the revision.

2. **claude, `src/ownerControls.ts:246-268`.** A completion file from an abandoned action
   must not be read as the submission for the next one. When a drop during the plan loop
   leaves only the selected author, this path removes `action.md` and the response but not
   `complete`. In my probe the next `R4.implement` order was checked against the old
   marker, rejected and reissued with a misleading correction. With an old
   `R3.plan-revise` SHA, the coordinator tried to verify that commit as the implementation.
   Test: write `complete`, drop the voter, and expect the file to be gone.

3. **claude, `src/evidence.ts:138` and `145`.** Line endings must not change what a plan
   means. Lines are split on `\n` only, and the heading pattern does not match a trailing
   `\r`. In a CRLF plan no heading is recognised, so paths named only in Reuse and Scope or
   Review Dispositions are returned as approved. A CRLF revision is also rejected as
   missing its Review Dispositions section, so the leak cannot pass through a revision, but
   the author gets a wrong reason. Test: `extractApprovedPaths` on the same plan with LF
   and CRLF should return the same paths. Splitting on `/\r?\n/`, as both peers do, fixes it.

4. **claude, `src/runLoop.ts:2314-2316` and `2598-2601`.** Submission files must outlive
   the write that records their acceptance. They are deleted inside the state mutation, so
   a crash before the state is saved loses the marker while the action stays outstanding.
   This predates the issue and is outside the selected plan, but the new steps inherit it.
   Found by reading, not by a probe.

5. **antigravity, `src/runLoop.ts:2402-2404` and `2661-2664`.** The same cleanup must be
   recoverable on restart. It now runs after the state is saved, which removes the loss in
   finding 4. A crash between the two leaves the old marker in place for the agent's next
   action, which can then be checked against the wrong submission. Codex records the
   cleanup in saved state and finishes it on restart. Found by reading.

6. **codex, `src/machine.ts:318` (minor).** An owner question must say which decision it
   concerns. Plan questions reuse the kinds `ballot-escalation` and `revision-limit`, so an
   owner who knows the product loop can mistake one for a product revision. Answers are
   still routed correctly. Claude and antigravity use separate plan kinds. Test: expect a
   plan-specific kind at `R3.plan-verify`.

7. **codex, `src/ballotResponse.ts:27` (minor).** A response that meets every field limit
   must also fit the size limit. Sixteen changes and a rationale, each 1000 characters
   long and written as six-byte JSON escapes, take about 102 KB, over the 65,536-byte
   limit. Such a ballot is refused even though each field is valid. It needs unusually long, fully
   escaped text. Claude and antigravity allow 131,072 bytes. Test: antigravity's escaped
   case in `test/ballotResponse.test.ts`.

### Scope, reuse and coverage

- **Lines added, source / tests:** codex 385 / 319, claude 425 / 418, antigravity
  850 / 1152. No pin adds a product file or changes a path outside the approved map.
- **codex** derives approval from the published votes using the existing batch lookup, so
  there is no second record to keep in step. It also sends cleanup for every accepted
  submission through the existing amendment retirement queue (`src/runLoop.ts:2352`,
  `2610`). That is outside the selected plan, but it reuses a recovery path and closes the
  gap in findings 4 and 5. I now think it is worth keeping, provided reviewers accept it
  deliberately.
- **claude** also derives approval from published votes, and it leaves acceptance order
  alone. It is the only pin without the README overview update.
- **antigravity** stores the approval as a separate decision. That is easy to audit, but it
  creates the gap in finding 1 and accounts for part of its larger size.
- **Tests:** all three extend existing files. Codex covers both sides of the drop window
  with the least code. Mine do not cover findings 2 or 3.
- **Preservation rule:** present in all three. No pin edits `AGENTS.md`, as the owner directed.

### Recommendation

Select codex `bb13d8120dad5699628d4b5313ac2f0615042502`, and in revision give plan
questions their own kinds and raise the response limit (findings 6 and 7). Claude is
second: findings 2 and 3 are real but small to fix. Antigravity is third, because finding 1
can discard an approved plan and it carries the most machinery.
