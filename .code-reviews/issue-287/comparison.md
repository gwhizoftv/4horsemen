## Comparison

I recommend **Codex** as the revision base. It kept the approved file map on both sides of the transition to implementation and preserved the pending submission when I interrupted acceptance. Before approval, correct its journal and analytics behavior when a roster change reopens selection.

### Codex

`bb13d8120dad5699628d4b5313ac2f0615042502`

- `src/runLoop.ts:2893–2903`, `src/state.ts:1368–1375` (medium). Each distinct published approval must record its own transition, while replaying the same approval must be idempotent. The event key contains only the plan SHA. I advanced a three-agent fixture, dropped one voter, and supplied a new two-agent batch approving the same eligible revision. Both advances reached implementation, but the journal contained only one transition. Assert two events for distinct batches and one for a replay of either batch.
- `src/analytics.ts:256–281` (medium). A non-round step must have a null round even after a reset. I entered verification round 1, inserted an agent drop back to plan selection, then advanced from `R3.plan-ballot`. The report labeled that ballot round 1. Both peers returned null. Add that interrupted sequence to the phase test.
- `src/ballotResponse.ts:27,54–56` (low, interoperability). A full ballot should survive common JSON encodings. Sixteen changes of 1,000 em dashes apiece passed the schema. With Unicode escapes the compact verification response took 96,161 bytes and the reader returned `oversized`. The 65,536-byte bound follows the selected plan. Both peers accommodate this case with 131,072 bytes. Test both encodings and retain an explicit upper bound.

Codex derives approval from the matching published votes and reuses the durable cleanup queue for both submission modes. This change affects every accepted action, so recovery coverage for both Git and response mode matters. Its existing canary checks amendment inputs and later revision scope. The new inline-code regression passed, and the revision validator excluded citations appearing only in a fenced example.

### Claude

`a3122b21dd136de34712ecde4599e3c35a8fd241`

- `src/runLoop.ts:2314–2316,2598–2601`, `src/state.ts:1466–1471` (high). Acceptance must be durable before the agent's evidence is removed. I stopped each acceptance callback just before cursor replacement. The saved cursor still awaited that action, but the action and completion files were gone. Verification also lost its live response. Restart at that point and require pickup without resubmission.
- `src/ownerControls.ts:175–180,258–268`, `src/runLoop.ts:3581` (medium). Dropping to the selected author must retire outstanding verification work before solo implementation. With an unprocessed response marker, dropping the peer removed the action but left its marker and the verification cursor. The next Git order can receive the abandoned response marker and trigger a correction. Check the mailbox before issuing the solo order.
- `src/evidence.ts:137–145,341–343` (medium). A valid section must survive CRLF line endings, and a quoted heading must not satisfy a missing plan section. Changing only line endings made a valid revision fail for missing Review Dispositions. Separately, deleting Tests and quoting its heading only inside a fenced disposition made an incomplete plan pass. Test both against the same valid revision.

Claude now retains published votes across the drop to one author. Its shared round predicate and separate plan question names are clear. The focused drop cases and canary cover published votes and materialized feedback. The planned README workflow update is absent.

### Antigravity

`991f9e942a299f380239c852e9b9e0b5ec9cf6b6`

- `src/ownerControls.ts:183–203`, `src/runLoop.ts:3333–3376` (high). Once unanimous votes are published, a drop to the winning author must retain that approved revision. Dropping the peer before the separate approval write bound `old.ts` from the original plan. Dropping after advancement bound `new.ts` from the approved revision. Assert identical selected SHA, paths and scope hash for both timings.
- `src/runLoop.ts:2402–2404,2661–2664,3614` (medium). Cleanup after saving acceptance must survive a restart. A stop after saving the revision but before deleting its completion SHA leaves no pending cleanup record. On restart the verification order can read that SHA as a ballot marker and demand a correction. Test a restart with the accepted SHA still in the mailbox. This post-write case follows from code inspection.

Antigravity reuses publication and the existing canary, including readback of published changes. The extra approval decision, persisted fields and transition duplicate information available in the vote batch. The drop finding shows the cost of keeping those records synchronized.

### Shared validation gap

- Claude `src/evidence.ts:147–174` and Antigravity `src/evidence.ts:142–147,197–215` (low). A quoted example alone should not count as an answer to a review. Both accepted a disposition section containing only a fenced Markdown example with the review SHA and change ID. Move those citations from a real disposition into a fenced example and require rejection.

### Scope and verification

All three stayed within the approved product map, extended existing tests, added no product files or dependencies, and updated the protocol template and driver documentation. All exercise rejection, restart and second-round approval. The tracked agent instructions remain owner-managed.

I matched all three tree IDs to successful recorded `check:fast` hooks and each accepted signal's push range to a passing `test:e2e` hook. Antigravity's earlier failed push check was on a different submission. These are advisory hook observations. No coordinator final result was supplied.

I ran focused investigations against the bound sources using temporary runtimes, synthetic journal events and an in-memory evidence mirror. All three excluded the reuse-only path after inline code and discarded rejected drafts on a drop to one author.
