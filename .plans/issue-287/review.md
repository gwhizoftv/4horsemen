# Issue 287 plan review

## Findings

### Approval and recovery

1. **Claude, approvedPlanSubmissions and drop handling, lines 95–100 and 127–129.** With one active agent the helper takes the newest accepted revision. A Git submission proves the author supplied a plan. Only a closed, published, unanimous verification batch authorizes that revision for implementation. Suppose the author and a reviewer both request revision, then the reviewer drops before the author submits the next draft. The author survives, selection does not reopen, and the machine normalizes to solo. The helper promotes the very draft the survivor rejected. Preserve an established approval when the surviving author owns it. Discard unapproved drafts when returning to a fresh solo plan. Test the drop with a rejected draft and with a verified plan.

2. **Antigravity, selectedPlanSubmissions and rederiveAfterDrop, lines 109–121 and 244–246.** The proposed cleanup runs on selection resets. An approved plan and its scope must stay together if implementation continues. When two agents become one and the winner stays, `dropAgent` clears the derived selection (`src/state.ts:1591`) but the winner branch in `src/ownerControls.ts:170–177` skips reset. The resolver loses the approved SHA. Falling back to the original plan drops revised paths and any matching amendment. Refusing fallback leaves no usable map. Preserve the verified pin on this branch and check it after restart.

3. **All four plans, restart safety through existing submission and response acceptance.** The new revision and verification actions need recoverable evidence until the accepted cursor is durable. The current callbacks clear the completion and action, plus the private response for a ballot, at `src/runLoop.ts:2265–2267` and `2548–2551`. The state write comes afterward in `src/state.ts:1460–1465`. An interruption between those operations leaves a verifying cursor with no completion to consume. The missing-marker branch skips it, and the archive alone never restores the vote. A later idempotent approval journal cannot repair that interruption. Reuse the durable retirement pattern in `retireAmendmentActions` for these actions. Exercise interruption before the state write and cleanup after restart with a replacement action present.

### Review accounting and scope

4. **Muse, fast path, lines 10–11 and 32.** Skipping both actions requires proof that the winner has no outstanding review objection. Accepted reviews store a path and SHA with no per-plan objection status. With empty change arrays, a review that flags an idle-source stall only in prose and a clean review are indistinguishable to the proposed decision rule. Skipping on empty lists silently loses the stall. Run the loop whenever reviews exist, as the issue allows.

5. **Antigravity, revised-plan validation and feedback, lines 67–73 and 113–114.** A revised plan must account for the required changes and reviews before approval. A single line saying “Done” passes the proposed nonempty-body check even when two stipulations and a review are missing. In round three, binding only round two's verification also hides the original round-one request if the second draft dropped it. Bind earlier published requests through the bounded rounds. Check each ballot item by source and index, and require coverage of each review with a disposition or an explicit no-applicable-findings entry. Verifiers judge the substance of each finding.

6. **Claude and Antigravity, revision freshness, Claude lines 111–118 and Antigravity lines 68–72.** A new draft must follow the selected plan or preceding revision for this round. Mere inequality with that SHA, even with baseline ancestry, permits a reachable older draft. For example, the owner requests revision after two successive escalations with no new change IDs. Round one's SHA can differ from round two's and retain every required reference, so it passes again as round three. Require a strict descendant of the bound plan and check the current input identity.

7. **Codex, Claude and Antigravity, excluding disposition paths with stripSections.** The exclusion must cover the whole Markdown section. The current scanner treats a sibling heading inside a fenced example as the end of the section. I reproduced this using the existing excluded Reuse heading. A fenced example containing `## Prior claim` followed by a backticked rejected path added that path to the approved map. Muse omits the exclusion entirely, so even a plain rejection can expand scope. Respect fence boundaries when identifying and excluding dispositions. Extend the path-extraction case with this example.

8. **Muse and Antigravity, exact file lists and backticked identifiers.** The submitted plan must authorize only intended files. Running `extractApprovedPaths` on the bound plans returned 36 paths for Muse, including 17 nonexistent entries, and 50 for Antigravity, including 22 nonexistent entries. Both declare no new files. Tokens such as `R3.plan-verify` and `cursors.json` become literal scope permissions. Muse also names all seven tests only under Tests. Put intended tests in the file list and keep path-like identifiers outside backticks in scope-bearing sections. Check the extracted set against that list.

### Protocol and file coverage

9. **Muse, workflow and file map, lines 5–15 and 29–35.** New actions must compile, export the ballot files, and resume owner answers in planning. The map omits the exhaustive stage and evidence subject tables, the 12-step assertions, materialization registration and owner routing. The stage record in `src/issueReport.ts:33` would fail type checking. Unregistered ballot kinds would have no exported files. A plan answer of revise would send the author to product revision before an implementation exists (`src/ownerControls.ts:313–316`). Include the corresponding existing modules and language test. Put the loop scenarios in the integration canary. `test/workflows.test.ts` checks GitHub Actions YAML.

10. **Muse, ballot paths, lines 8–9.** The accepted response path must equal the published file path for its round. The step omits the suffix that the builder adds, so the stored citation points to a missing file. Use one round-aware path.

11. **Muse, consensus compatibility, lines 5, 29 and 48.** Existing product revise responses must survive upgrade. Defaulting an omitted list to empty and then requiring a nonempty list rejects the existing rationale-only response in `test/protocol.test.ts`. Restrict the nonempty revise rule to plan verification.

12. **Antigravity and Claude, response byte limits, lines 53 and 50–51 respectively.** The reader's byte limit must be stated independently of item counts. Twenty 500-character CJK entries with a 1,000-character ASCII rationale produced 31,163 bytes against Antigravity's 16,384. Sixteen 1,000-character entries encoded with JSON Unicode escapes produced 97,151 against Claude's 65,536. Neither increase guarantees the claimed fit. Codex explicitly keeps both limits, so its scaffold should also make clear that the whole response must fit even when individual items pass. Test the byte boundary separately from list validation.

## Conclusion

I favor the Codex plan with the acceptance-recovery and fenced-section corrections above. Its explicit pending and approved states, complete feedback history and single scope resolver address the main failure modes. Use Claude's concise change identifiers where they improve readability, and retain Antigravity's explicit checks for the two additional agent-facing subjects.

All four proposals reuse existing modules and fixtures and require no new product files or dependencies. Keep one end-to-end canary and focused schema, evidence, transition, recovery and rendering cases. The owner is handling tracked AGENTS.md separately. Omit that edit from Codex's scope and retain the installed protocol update.

Reviewed the coordinator's four exported plan files at these commits.

| Author | Commit |
| --- | --- |
| muse | `0c24592464b69a5f87c308cd9b2840936d3b3631` |
| claude | `7b6c939449da53ae6b09ac9a8b1f3edb04fde354` |
| codex | `194ffa14ffe64dc8914c5cc4deff73c802c12199` |
| antigravity | `32f48804eb337f71c09f55e6b3a63cca91bc4fa6` |
