# Issue 328 plan review

## Findings

Reviewed Muse `b180be84eabbb9819c33151c0e80c7b511bbfb14`, Claude `c07b40ab28bbc33e14c0a9fabacded858d309a3a` and Antigravity `657138a088ed1dff6334636aced5a6dd010a8d8c` alongside Codex `6af9133a9c2025a1eb5fb0e497e3dc43f08cfc00`.

1. **Muse step 6, Claude CLI helper and Antigravity step 4 — discovery on both commands.** Issue 328 limits the exception to #140 to onboarding. A normal repair with Codex and no binding would run an account probe and persist an identity from the repair shell. Keep setting preservation and Muse resolution on both commands. Restrict automatic discovery to onboard and test zero reader calls for ordinary install as well as dry-run.

2. **All three peer plans — successful helper reply.** An unusable account ID must leave setup functional. The limits parser in src/resourceEvidence.ts:268 passes through whitespace-only strings, while src/state.ts:281 trims and rejects them. A non-null check therefore allows a successful helper response to abort configuration validation, or to offer an invalid replacement. Require a usable nonblank ID before proposing a change. Exercise both absent and existing bindings with a whitespace-only fake reply, preserving the old binding and printing a reason.

3. **Claude, setUpCodexQuota and test 2 — accepted replacement changes only accountId.** Automatic recovery must require the owner's validation for the new binding. Spreading a saved binding and replacing only its ID retains validatedVersion, so a later matching helper can release a hold for the new account without that validation. Build a fresh pair on confirmed replacement and assert that an existing validatedVersion survives only when the original binding is retained.

4. **Muse step 6 and Antigravity step 2 — resolving CODEX_HOME against the CLI working directory.** Discovery must use the agent's home. With a relative override and different setup and clone directories, resolving against the setup directory can bind the wrong signed-in account. A symlink also risks a false mismatch when the helper reports a physical path and src/codexQuota.ts compares resolved strings. Decline an ambiguous relative path with a reason and canonicalize an existing absolute path before probing. Test with an isolated home and a symlink.

5. **Muse CLI integration and Antigravity steps 3–4 — decisions passed into install.** A decision must apply only to the saved settings actually reviewed. During an asynchronous probe an owner can add a binding or change a saved opt-out. Install reads previous again, and writeWorkspaceConfig checks against that later snapshot. A stale decision can therefore overwrite the intervening edit even though the writer lock succeeds. Onboard already checks reviewedInstall. For any decision on install, including Muse consent, compare reviewed settings before applying it. Test an intervening edit during a prompt.

6. **Muse step 2 and builder test 2 — historical defaults.** All documented shipped values for each seat must migrate. Limiting history to Muse pull and three Basic profiles leaves Codex Grass and its old C-j plus C-m submit sequence unchanged, and misses Cursor's agent harness and Claude's Pro profile. Claude's current Escape plus Enter is an unchanged control and cannot prove a reset notice. Use the repository history, including 3aceb96e and 9e3112a0, and assert exactly one old/new line per actual migration.

7. **Antigravity historical delivery list and Codex submit list.** Retired defaults must be classified by seat without removing manual pull choices. The initial installer in 72db53ab generated Claude nudge, which Antigravity would preserve indefinitely. The generic fallback also shipped Enter and C-m before Escape plus Enter, which the Codex plan omitted. Cover these separately from the explicit pull exceptions.

8. **Muse step 8 and recovery tests — identityWarned belongs to an action.** The warning must occur once per issue across actions and restarts. Clearing nextAt while leaving terminal null allows holdMutation to schedule another read on a subsequent hold. A new action starts with a fresh flag, so another mismatch can repeat the warning. Use durable issue-level deduplication and test a later trigger after action turnover, keeping existing holds intact.

9. **Muse Tests and file creation list.** Implementation verification must run each changed test in the correct tier and leave broader suites to the coordinator. The fast config excludes test/onboard.test.ts, so the proposed command misses it and the proposed check:fast exceeds the assigned run. Use vitest.system.config.ts for onboarding and the fast config for the other changed files. Exclude the already published coordination plan from product creation scope.

## Conclusion

Revise the peer plans. All three reuse buildWorkspaceConfig, the bounded reader, existing CLI prompts and recovery fixtures, preserve the synchronous installer and leave the run-loop lock order intact. Claude's reviewed snapshot and per-seat history address important failure cases. Antigravity's focused schema and existing-hold checks are useful. Its fake-server cases can reuse test/codexQuota.test.ts instead of repeating the protocol fixture and installing a workspace for each failure.

Muse gives a reason to isolate async policy, but an exported async helper in an existing module can coexist with synchronous callers. The existing fakeServer fixture also covers transport without a new test file. Claude and Antigravity need no new files. Keep real workspace setup for persistence checks and use injected readers for decision tables. This review used the bound plans, repository history and source inspection. No product suites were run.
