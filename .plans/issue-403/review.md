## Findings

Reviewed Claude `29ef6d56fe4c335e2265ec305479f6cbb3dc15e3` and Antigravity `c48449e8fcf981ad94487b14e485e3a36077875f` against issue 403, with Codex `7a8e52c0d7362c89008935385ce77ca6fc258219` as the bound local plan.

1. **Claude, Codex emptiness.** A visible cursor on a blank marker proves position only. Automatic typing requires proof that the whole composer is empty. An owner can move to the start of an unboxed draft containing two leading newlines and text. The first gap ends codexInput's rows, the cursor satisfies the proposed exception, and the nudge can be inserted into and submitted with the draft. Require a closed empty box or the empty-only placeholder for typing too. Test that capture with no keys or reservation.

2. **Claude, Copilot Vim.** The plan waits for the post-typing check to catch NORMAL mode. Automatic delivery must establish safe text entry before the first literal or suggestion key. In NORMAL the message can execute editor commands and consume credit before the missing echo prevents Enter. Guard the probe and typing when Vim is configured and defer if insert mode cannot be established safely.

3. **Claude, shared dialog rule and Grok row.** Grok gets only a selected-entry veto. A confirmation can own Enter without displaying a selected entry. A closed composer holding the exact pending message followed by “Press Enter to confirm” with the caret still painted inside passes both proposed checks. The Grok fast path in harnessPromptReadiness also precedes the generic trust check. Apply the shared negative dialog check on initial and split-send captures and test this pending case.

4. **Both plans, Codex turn checks.** Moving the turn detector above the input must also prevent automatic sends during a running turn. At src/tmux.ts:3113–3119 readinessFor converts codex-turn-chrome to ready for keys without Escape. With a visible caret and default Enter submit, a correctly detected running turn still receives the message. Neither plan explicitly removes that exception. Change the existing mid-turn queue expectation to assert zero keys and zero credit even with hook idle.

5. **Both plans, Codex Vim risks.** Both interpret an unavailable cursor shape as non-NORMAL. An unknown shape cannot authorize literal input when Vim may be enabled. On the older tmux configuration described in both plans, a custom Vim launcher in NORMAL gets the nudge without the insert prelude. Require independent evidence of non-modal editing or defer when shape is unavailable. Cover the empty shape through delivery, including the suggestion path.

6. **Antigravity, snapshot fallback and Grok focus.** A failed production snapshot must preserve the focus veto. The plan maps a mismatched viewport height to null and then infers focus from absence of the empty hint. An unfocused transcript with the exact pending nudge has no hint. A resize mismatch therefore permits Enter into the transcript. Separate text-only observation from live authorization and test a malformed trailer with that pending input.

7. **Antigravity, unboxed reviewComposerReady.** A layout accepted for the first review paste must support verification before Enter. The proposed zero-trailing-row unboxed Antigravity prompt passes promptProblem, yet after the paste reviewComposerReady reads only ruledComposer. Even an exact paste then times out and leaves an unsent review. Require a box before restart and paste or support the same bounded unboxed proof through submission.

8. **Antigravity, verification commands.** Every changed test file must run in full. The default vitest.config.ts excludes test/integration.test.ts, so the listed combined command omits it. Run that file separately with `pnpm exec vitest run --config vitest.e2e.config.ts test/integration.test.ts`.

## Conclusion

Request revisions to both plans before implementation. Both stay within the readiness issue, reuse existing composer parsers, runner fixtures and send paths, and leave scheduling, lifecycle and OpenCode intact. Neither creates files or adds dependencies. The updated inline captures and documentation are relevant. The scripted vendor cases and one real tmux alignment check per proposal are focused. Antigravity can exercise snapshot parsing through the controller without expanding the public API solely for tests. The safety cases above fit existing fixtures.
