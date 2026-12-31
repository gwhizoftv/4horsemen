## Findings

### C1 — Claude, runTick and ballot evidence

The plan at `35888f18a5e07fac60e28adf2a63f82c3f3381b0` delivers ballot orders before verification and shows a failure to voters in the next ballot. Reviewers must be able to evaluate the current failure and request corrections while reviewing that pin. If every voter finishes before the check fails, their issued orders contain no result and the next voter action arrives only after the author has submitted a replacement. The automatic revision protects consensus but skips reviewer evaluation of the failing revision. Provide a stable result location in the issued order and require evaluation before accepting a clean vote on a failed pin.

### C2 — Claude, last-round acceptance

The summary and runLoop changes run the last allowed revision's suite before accepting it because no later revision remains. Review and verification should overlap for each selected revision, including the last ballot. With a third revision, all voters wait for the entire suite before they can review, even on success. The revision cap limits recovery choices but does not prevent concurrent review. Gate capped consensus on the result and specify a bounded failure path that preserves the round limit.

### A1 — Antigravity, final-fix transitions

The plan at `a6ebf3fb9bdbb4b730c6c1167add3a0747b28581` schedules checks only in R6.ballot and R6.final-review and guards advancement from those steps. Every changed fix pin needs a successful full result before finalization, even when no reviewer is owed. After a product-changing round-three fix, nextFinalReview returns finalize directly from R6.final-fix. A skip after an owed fix has the same effect. The new SHA reaches R7 without review verification and its first full failure occurs after ordinary correction has closed. Cover direct transitions by checking terminal fixes before acceptance and test the last fix with a failing command.

### A2 — Antigravity, failed review and owner escalation

The machine section escalates failed R6.final-review verification to retry or abandon, while runLoop step 5 requires the reviewer to record a blocker for R6.final-fix. A failed check must leave an owed corrective action reachable. If verification finishes first and the machine raises the question, the owner can only retry the broken pin or abandon before the reviewer and author can complete the correction. Give review completion and an owed fix priority over escalation while another correction is available. Test failure before review submission through dispatch of the fix.

### A3 — Antigravity, ballot completion

The concurrency test accepts early approvals while the check runs and the reissue rule covers only R6.final-review. The reviewers of a failing revision must evaluate its diagnostics. When all approvals arrive early, a later failure advances directly to revision with no reviewer having read the evidence. Keep early responses provisional and require evaluation of a failed result before sealing those approvals.

## Conclusion

Request revisions to both peer plans. Both reuse the configured selection, runner, receipts and existing fixtures and add no repository files. Claude keeps scheduling simple and tests delivery explicitly. Antigravity provides live evidence and restart handling, but its detached task adds lifecycle work that needs justification given that agents already run independently after delivery. Prefer focused tests of the transition gaps above and extend the existing receipt coverage instead of duplicating the invalidation matrix. The Codex reference plan `f26611ef0d97868647103c912f681e36b63af69b` also needs to distinguish terminal fixes from fixes with another review available when considering overlap.
