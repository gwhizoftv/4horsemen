## Comparison

I recommend Codex as the revision base. Fix its Markdown scope bug before approval. Antigravity is the next strongest candidate. Both kept the submitted evidence available when I interrupted acceptance. Only Codex also retained the approved file map on both sides of the transition to implementation.

### Codex

`d46b71dd83edab108818ca57c865b900a57f00dd`

- `src/evidence.ts:137–144` (**High**). An inline code span must not open a fenced block and mask a later section boundary. I put a line consisting of three backticks, the text “show `inline` syntax” and three closing backticks in a Design section between Review Dispositions and Reuse and Scope. The revision passed, but the extractor granted `src/reuse-only.ts`, which appeared only in Reuse and Scope. Without that line, it correctly granted only `src/main.ts`. Cover both cases in the existing evidence test. Apply the backtick info-string check used in Claude’s `src/evidence.ts:142–144` or Antigravity’s `src/evidence.ts:150–157`, preserving tilde fences and matching closers.

The existing durable cleanup queue now covers accepted submissions and responses (`src/runLoop.ts:2352,2610,3391,3450`). This touches all actions, but reuses the existing recovery path and avoids another persistence mechanism. The approval SHA and round are journaled at advancement. Scope is derived from retained submissions and published votes. The drop test at `test/runLoop.test.ts:1853` covers rejected, published and advanced states. The integration test also checks the amendment citation and later product revision scope.

### Antigravity

`1280afebdec4fbe4fc97957faeec28feee992f5b`

- `src/ownerControls.ts:187–200`, `src/runLoop.ts:3315–3376` (**High**). Once an exact unanimous batch is published, dropping the last peer must preserve that verified revision for its author. Between publication and saving the separate approval decision, the missing approval field causes the drop handler to delete the verified draft and votes. The surviving author received the original plan and lost the newly approved path. The same drop after advancement kept the correct revision. Test both timings with identical published votes.
- `src/runLoop.ts:2401–2405,2660–2665,3611–3622` (**Medium**). Cleanup must be recoverable after saving acceptance. A crash after cursor replacement but before clearing the revision SHA leaves the old marker in the shared mailbox. On restart the new verification order can consume that SHA as an invalid response and issue a spurious correction. Test a restart with the old SHA still present before delivering the new ballot.

The explicit approval decision ties the SHA, round and evidence commit together and makes inspection straightforward. It adds a second persisted decision and a recovery boundary. The integration test restarts with a partial vote and checks both added and excluded paths. The Markdown parser handles inline spans and CRLF correctly.

### Claude

`7b256b108be1b18b1977f6d78ce7482df69aad9c`

- `src/runLoop.ts:2315–2316,2599–2601`, `src/state.ts:1466–1471` (**High**). Acceptance must be durable before removing the agent’s evidence. Interrupting the mutation before cursor replacement left the old action outstanding with no action file or completion marker. The verification response file was gone too. The archive alone does not trigger normal pickup.
- `src/state.ts:1614–1615`, `src/runLoop.ts:392–410` (**High**). Published approvals must survive a drop to the winning author. Dropping the peer while the cursor still names verification deletes the peer’s response. The historical batch then fails the approval lookup and scope reverts to the original plan. The same drop after advancement works.
- `src/evidence.ts:137–145` (**Medium**). Line endings must not change the meaning of a valid plan. Replacing LF with CRLF in the passing fixture made the disposition heading disappear and blocked submission.

Claude keeps the approval lookup compact, handles matching fences, and exercises both prior feedback and owner answers in existing tests. Its restart coverage misses the interval between consuming evidence and persisting acceptance.

### Muse

`4d468e38a281c920fc8b1421d5a3f4b4f20578ad`

- `src/runLoop.ts:338,738–763` (**High**). The approval lookup must respect the roster that voted when the approved author becomes the sole survivor. Even after implementation had started, the two-person batch no longer matched the one-person roster. The lookup silently switched from the verified revision to the original plan, changing scope and invalidating amendments bound to the revision.
- `src/evidence.ts:355–358` (**High**). A revision must descend from the bound plan. The validator accepted a different reachable commit even when the mirror reported no such ancestry.
- `src/evidence.ts:361–366` (**High**). Citations must be in Review Dispositions. The validator accepted every ID and SHA outside the section with only “Nothing needed” inside.
- `src/evidence.ts:166–185` (**High**). Fenced examples must stay outside the approved map. A quoted file-map heading inside a fenced example in Review Dispositions granted the rejected path `src/no.ts`.
- `src/runLoop.ts:2340–2341,2625–2627`, `src/state.ts:1465–1470` (**High**). Persist acceptance before clearing the mailbox. The same interruption as Claude’s removed the files while leaving the vote or revision unaccepted.

Muse reuses the publication machinery and tests a second revision after restart. The separate body check and whole-document citation search duplicate parsing while missing the required section boundary.

### Scope and verification

All four extend the existing profiles, ballots, evidence publication and tests within the approved product paths. None adds dependencies or product files. All include preservation guidance and exercise rejection followed by approval in the existing canary. Claude and Antigravity omit the selected plan’s README update. The owner handles the tracked AGENTS.md separately.

I matched the four Git tree IDs to successful recorded `check:fast` runs and checked the recorded `test:e2e` successes on the corresponding push ranges. Codex’s earlier failed hook run was followed by a pass on the same tree. These are hook observations. No coordinator final result was supplied.

I ran focused probes against the bound sources using a stub evidence mirror and temporary two-agent runtimes. I varied Markdown and ancestry, dropped the peer before and after advancement, and interrupted each acceptance callback just before the cursor write. All four kept a rejected draft out of implementation when only its author remained. The Antigravity post-write interruption finding follows from code inspection.
