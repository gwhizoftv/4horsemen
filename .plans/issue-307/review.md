# Issue 307 plan review

## Findings

I reviewed the three bound plans against the issue snapshot and the coordinator's publication, restart and analytics code.

| Plan | Reviewed commit |
| --- | --- |
| Claude | `e2d298f04f5df291897d2ab0e68663dad5d0147b` |
| Codex | `fb9651c52c2863b925294852274db45f7595ead1` |
| Antigravity | `1dbb1266d0c6bf61b4b3270ba335f74dd01ada1e` |

1. **Claude, Exclusions line 93, and Antigravity, CLI lines 100–106.** Both allow reader errors to reach the owner. Unpublished choices must stay private on stdout and stderr, including when reading damaged history. The readers at `src/state.ts:1155` and `src/state.ts:1285` include the JSON parser's message. On Node 26.12.1 I reproduced a message containing `blue` from a malformed response-accepted row ending in `"choice":"blue","x":!}}`. Printing that error reveals the vote before any publication check runs. Give a fixed issue-specific read failure, preserve safe diagnostics such as a missing journal and test both output streams.

2. **Claude, Exclusions lines 100–107, and Antigravity, Extraction step 1.** Both mark every journaled decision ID outside the current slot as superseded. A superseded count needs evidence of replacement or invalidation. The first decision can be durable in the journal while the cursor is still empty (`src/state.ts:1433`). Both plans report one superseded decision before restart and zero after the coordinator installs that same ID. No replacement occurred. Check supersession links and confirmed roster resets, exclude the retained ID and assert zero supersessions before and after the existing interrupted-append case at `test/runLoop.decisions.test.ts:297`.

3. **Claude, Command lines 142–153, and Antigravity, CLI lines 101–107.** Both handle duplicate arguments without checking the loaded run's identity. Each requested issue must contribute only its own election once. If issue 12's saved directory is also present under issue 13, both lookups succeed because `withStoredMailbox` and `readAnalyticsRuntime` never compare the saved issue to the requested number. Asking for 12 and 13 then credits the same ballots twice. Exclude the mismatched entry before aggregation.

4. **Claude, Evaluating one stage steps 3–4, and Antigravity, Extraction steps 4–5.** The format-4 match must establish the exact published selection batch. Both omit the null-round check and Claude also omits the ordered batch roster. The schema accepts a numeric round and validates the roster and responses independently (`src/state.ts:763`). A batch with matching response tuples but round 1, or a different electorate under Claude's checks, passes even though `publishedBallotBatch` at `src/runLoop.ts:333` rejects it. Check the ordered roster, null round and one-to-one response membership before using any choice.

5. **Claude, Exclusions line 95, and Codex, Admit one complete election step 2.** Both discard all format-3 selections. Coverage should depend on whether the historical publication can be established. In the Git-backed case described by Antigravity, even a completed run with a recorded winner, rule, electorate and exact accepted ballot commits and choices for every voter loses its entire election. Confirm the historical shape and validate that case separately against the cited stage, voter, commit and path. Keep the stage unavailable if proof is incomplete. Test a complete Git-backed example and one with a missing citation, without relaxing format-4 checks.

6. **Claude, Exact File List line 20.** The approved map must contain only intended changes. Running `extractApprovedPaths` on the bound plan returned `package.json` because the exclusion sentence puts it in backticks. This authorizes a manifest edit despite the stated scope. Remove the inline code formatting there and verify the extracted set.

7. **Antigravity, Extraction step 2.** The plan calls every reviewed implementation stage solo. The exclusion reason must distinguish a skipped stage from solo work. A three-agent reviewed run contributes a plan election and no scheduled comparison ballot (`src/steps.ts:247`), yet the summary adds one solo exclusion. Report the comparison as outside that profile.

8. **Antigravity, State projection line 40.** Adding an optional enum to the shared start header changes which historical runs can be opened. Existing read-only analytics must remain available when optional election metadata is unusable. I verified that the present header accepts a format-3 record with an unknown profile. The proposed enum rejects it before the lenient reader runs, losing even timing data. Read the optional profile tolerantly within analytics and leave the shared header alone.

9. **Antigravity, Tests line 141.** The focused command must execute the CLI tests it names. The default Vitest configuration excludes `test/cli.test.ts` at `vitest.config.ts:9`, so the analytics tests can pass while the CLI cases never run. Use `pnpm test:fast test/analytics.test.ts` and `pnpm test:system test/cli.test.ts -t analytics`.

10. **Codex, Choose the runs, and Antigravity, CLI line 104.** Both resolve one runtime root. Reproducing a specified sample requires pooling the eligible ballots from all its runs. Claude reports a 17/3 split across two workspaces for the reference sample. With that layout, either invocation omits part of the sample and leaves the owner to recombine the denominators. Consider Claude's explicit root list, rejecting ambiguous matches and testing with two temporary roots.

## Conclusion

All three designs keep voting policy and workflow lifecycles intact, separate both stages, distinguish eligibility from participation and keep self-votes out of peer counts. Each justifies one shared election module and proposes focused additions to existing suites. Claude and Codex reuse the real drop and restart fixtures. Antigravity reconciles three sources of choices. If retained, that logic merits a focused case for conflicting choices and one for an unreadable archive.

I recommend revision before implementation, prioritizing privacy, exact publication checks and restart accounting. Cross-workspace support is a usability recommendation based on Claude's reported layout. The automated suite should remain independent of the owner's workspaces.
