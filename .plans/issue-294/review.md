# Issue 294 plan review

## Findings

I reviewed the exported plans from Antigravity `934300cf631c4da3b07282c22b7894b555da3f27`, Claude `7f411538aa8f7f1a54736c36d7339ecf7a17cfaf` and Codex `e4dc566ba137d5f517b3896a4693064375adb64d`. Line numbers below refer to those plans. I checked the baseline with a fake tmux runner and in-memory lifecycle observations. The replay measurements are Claude's reported evidence.

### Delivery safety

1. **Antigravity, lines 22–29, keeps the legacy brand disjunction alongside the new box.** A cold pane must show a live input area. The existing branch returns ready for `Antigravity CLI` followed by `version <26.12.1>` and `Loading…`. I reproduced a reserved send with no composer. Even `accept-edits` alone satisfies both expressions. Require the actual input row in the legacy layout and a complete box in the new one. Update the file map for the shared fixture at `test/support/runLoopFixture.ts:59`, whose only ASCII chevron is embedded in prose.

2. **Antigravity, lines 28–32, and Claude, sections 1, 2 and 4, relax readiness based on nonblank text or the last bare marker.** Both ordinary and relaxed automatic sends must exclude drafts and active menus. Antigravity would accept the reported `> Upgrade to AI Ultra` quota choice through its nonblank fallback. The permission matcher at `src/tmux.ts:535–541` misses that choice. Claude's fallback accepts a bare marker followed by an indented draft when the box rules change. Both plans also retain the ordinary Claude check that accepted `❯ owner draft` in my probe before any fallback ran. Check the whole live input and trailing controls on both paths, including the final capture. Unknown screens must defer without reserving.

3. **Claude, section 2, and Antigravity, line 32, retain the current pending-prompt exception.** Enter alone is safe only for the complete current message. At `src/tmux.ts:328–332` an ID substring anywhere from the marker down suffices. With a branded ruled box containing `> please inspect <current UUID> later`, the baseline sent Enter alone. A footer containing the ID also tested pending. Compare only editable rows with both current rendered messages, allowing wrapping. Test a quoted ID, old digest and wrapped exact match.

4. **Antigravity, line 28, and Codex, lines 33–34, add Thinking to a fixed word list.** A running turn must block keys even while the empty box remains visible. Claude reports `⣷ Reading file...` above that box on 1.6.4. The baseline busy predicate returned false on that row. Accepting the box independently of branding now makes the unbranded running pane sendable too. Carry over Claude's bounded spinner check above the composer and test the same capture during recapture and watchdog observation.

### Session and foreground evidence

5. **Antigravity, lines 7–16, and Claude, section 3, combine a retained ready receipt with a Stop timestamp.** Both signals must belong to the established session. I applied session B's status and Stop to an entry with session A's ready receipt. The baseline retained the receipt and reported B as fresh, healthy and zero pending. Both proposed predicates can then classify B as established before its first delivery. Bind the receipt and Stop to the same session for this relaxation, reject missing or conflicting identity and test replacement followed by Stop. Preserve ordinary ready-file authorization.

6. **Antigravity, lines 32 and 38, and Claude, section 4, pass a boolean computed before awaiting tmux.** Evidence used to relax the pane check must still hold at the first write. A tool can start during the 2.5-second wait while the same ambiguous pane remains displayed. The recapture reuses true and `src/runLoop.ts:1326–1335` checks only cursor authority. Revalidate against the same order and session before reservation. Exercise this with the fixture's capture callback and assert zero keys and zero charge.

7. **Both peer plans rely on the unchanged foreground gate for relaxed delivery.** The expected harness must be confirmed even when configuration omits its optional process name. At `src/tmux.ts:60–61,1848`, an absent expectation accepts even bash. A departed CLI can leave a stale prompt on screen and the fallback can type into the shell. Use the vendor process default for the relaxation or decline it when no expectation can be established.

### Footer drift, diagnostics and scope

8. **Claude, section 4, excludes Codex. Antigravity, line 31, falls back only if strict parsing fails.** A confirmed idle, empty Codex box must survive a footer-only edit. With `87% window remaining` and `? for help`, `codexTail` returns a non-null four-row composer at `src/tmux.ts:170–185`. I reproduced `codex-composer-not-ready`. A null-only fallback never runs and a warning alone leaves the action stuck. All implementations, including Codex's strict-first design, should explicitly handle this misclassification using the matched rule pair. Use the same result for emptiness, pending text and Vim mode. Test the changed footer with an empty box, a wrapped draft and Normal mode.

9. **Claude, lines 119–120, and Codex, line 49, use only the containment probe for the version.** Report a known CLI version when available. If the probe is missing or unknown but the launch snapshot recorded agy 1.6.1, both would omit the available version. Prefer a valid same-session probe, then the labeled startup observation from `start.agentVersions` at `src/state.ts:535`, then explicit unknown. Test the middle case.

10. **Antigravity, lines 36 and 40, treats all non-scrollback refusals and their history as current contradictions.** A drift warning must reflect a current prompt refusal after the pane gate passed. A foreground mismatch alone would suggest a reminder that bypasses the foreground gate. The report can keep showing it after the agent moves to scrollback because deferrals accumulate. Filter by stage and omit the extra status projection unless it has current evidence.

11. **Antigravity's file list and backticked identifiers expand the scope.** The extracted map must contain exactly the intended files. The repository's `extractApprovedPaths` returned 18 entries for nine listed files, including `R1.join`, `agent-lifecycle.json` and `result.fallbackFrom`. Those become approved repository paths. Move incidental identifiers into Reuse and Scope or remove their backticks, then check the extracted set.

## Conclusion

Revise before implementation. All three plans address the recorded pane, reuse the existing lifecycle store and tmux transport, preserve scheduling and send budgets, and need no new files or dependencies. Their fixture-based tests are focused. Antigravity's extra report work adds avoidable state interpretation. Claude's measured spinner and menu cases strengthen the safety tests. Codex's session checks and exact-message comparison address the main delivery risks, but its plan also needs the spinner and version corrections above. Keep the existing strict Muse and Grok checks and the independent owner-reminder path.
