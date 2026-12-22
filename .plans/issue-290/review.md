# Issue 290 plan review

## Findings

### Claude — `7362c1ed4bff5a1686a835c53585a6d12f85681b`

1. **Opening steps 3 and 7 combine creation, selection and configuration and clean up by name.** Cleanup must identify the link this attempt created even when a later command fails. In isolated tmux 3.7b, a successful detached creation followed by a failing selection in the same invocation returned exit 1 and left the link alive with zero clients. Success of the whole invocation cannot establish ownership, and a later session with the same name could be removed instead. Capture the ID from creation even on partial failure and guard cleanup by that ID and the current attachment count. Test a failed selection after creation.

2. **Opening step 2 removes title filtering and Tests 5–6 update injected openers only.** Vitest must leave the host UI alone when tests omit the opener. The current Vitest title probe suppresses the default Darwin opener in `safetyFixture` at `test/runLoop.test.ts:250–267`. Its fake runner returns a successful empty client list and accepts preparation. The paused run at line 814 reaches terminal restoration and could now launch real Terminal windows against the developer's server. Disable the default opener under Vitest while retaining explicit injection.

3. **Launch-boundary test 1 changes the namespace and normalizes the command.** The issue requires byte-identical startup input when the hook payload grows. This comparison changes the actual target and erases the difference before comparing. Hold the link name fixed, establish growth on the captured hook arguments and compare the original `do script` strings. The two name splits in the Codex test plan accomplish this without adding a production option.

### Antigravity — `c8048bb454e33304272551760023ce6ee66dc865`

1. **Client inspection step 3 treats a failed listing as an empty list.** Recovery must preserve working clients and owner selections when inspection is inconclusive. One failed `list-clients` puts every agent in the opening set. Preparation then selects the agent window on a healthy link parked on control and opens a duplicate tab. Return a named inspection failure without selecting or opening views. Test a nonzero listing with a surviving client.

2. **Preparation step 2 and verification step 9 kill links by name, either immediately or after a separate snapshot.** Only a newly created link that remains unused at cleanup may be removed. A slow shell can attach between the final listing and the kill, disconnecting the owner just as the launch succeeds. On configuration failure there is no attachment check at all. Use the same tmux-side conditional on the created ID and attachment count for every failure path. An unavailable listing cannot prove a link is unused.

3. **The standalone fallback in step 1 drops all linked-session options.** A view opened with the printed command must retain scrolling, wheel handling and scoped clipboard behavior. In an isolated tmux 3.7b check, the primary had mouse enabled and a selection hook. A new link had mouse disabled, no selection hook and no clipboard grant. After automatic cleanup, the proposed fallback creates exactly such a link. Keep the existing fully configured fallback for an initialized shell, separate from the short automatic command.

4. **The six-file scope claim conflicts with the extracted map.** The approved map must contain only intended product paths. Running `extractApprovedPaths` on this pin yields 12 entries, including `src/detachIssue.ts`, `.zshrc` and four dotted identifiers. This authorizes an extra source file and unrelated root paths. Keep incidental path-like tokens in Reuse and Scope or remove their backticks, then verify the extracted list.

### Claude and Antigravity

1. **Claude's final authority recheck and Antigravity's check before filtering omit checks between preparation and opening.** Recovery must stop when the issue finishes or an agent is dropped. A drop during link preparation can still be followed by a new Terminal tab for that agent before the caller rechecks. Pass the existing `assertCurrent` through the prepare and open sequence, check it between awaited effects and propagate revocation after cleaning up unused new links. No new lock is needed.

2. **Both verification loops bound polling iterations while awaiting an unbounded runner.** The verification wait must end even when client inspection stalls. At `src/tmux.ts:15–28`, a tmux child that never closes leaves the first probe pending forever. Neither the attempt count nor the elapsed-time check between calls then runs. Bound the client probe itself within the shared deadline and exercise a stalled probe.

3. **Both preparation sequences select `=LINK:AGENT`.** Selection and clipboard marking must target the exact agent window. In isolated tmux 3.7b with no `codex` window, `select-window -t =coord-7-claude:codex` succeeded and selected `codex-plus`. If the target disappears before preparation, the wrong view opens and Antigravity's window-option step can grant an unrelated window clipboard access before verification. Use `=LINK:=AGENT` for both operations.

### Codex — `6732f0db55d72bde36c3c47a3e15801e1a13a7f2`

1. **Implementation steps 2–3 require a matching title and TTY to count a surviving client as healthy.** An existing working client on the verified linked session must survive resume without a false failure or instructions to attach again. An owner who used the printed fallback or renamed the tab has a live client but no matching custom title. The plan reports a conflict, and following its fallback can reset the owner's selected window. Use the live client on the verified link for resume, keep titles for diagnostics and reserve strict returned-TTY and initial-window matching for new launches. Test a renamed tab switched to control alongside an unattached titled tab.

## Conclusion

All three plans move configuration to the existing runner, preserve the primary session lifecycle and reuse the isolated tmux fixtures. None proposes new files or dependencies. Claude's slow-shell PTY test directly targets the incident. Antigravity's extra CLI result fields and duplicate behavior checks across two PTY cases add scope where existing reporters and the seven-agent test already provide coverage.

I recommend the four-file Codex plan with the resume correction above. Retain its identity-based cleanup, bounded inspection and unchanged-input test. Feed the extracted startup command to a slow-starting PTY in the existing real-client coverage, as Claude proposes. Keep the regression focused on attachment, independent selection, failure recovery and preservation of working panes.
