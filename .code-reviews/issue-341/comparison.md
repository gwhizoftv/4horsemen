## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `8857d3feac6ec0d6f038bae0fd7a5e350877bbdd` | 4 | unknown | 4 | 3 | 4 | 4 | 76.25 | 20 | 96.25 | none |
| codex | `55d3a53b3ec3b874ed9ecf964c0190d267869bff` | 4 | 4 | 4 | 3 | 4 | 4 | 96.25 | 0 | 96.25 | none |
| antigravity | `b496e537c92e4d97aee42502eb232b2e6c2b866c` | 4 | 4 | 4 | 3 | 3 | 4 | 93.75 | 0 | 93.75 | none |

- selected-plan from claude: `43fa2a7a45a006ddccece2f8c3835407d26cb4f7`

I checked the three exported trees against issue #341 and the selected plan. My small in-memory Node check fed each pin's wheel method the same root bindings and captured its commands. Both stock forms kept their exact fallbacks and the owner's F2 binding. A custom up binding, repeatable down binding, malformed listing and missing up binding each selected root without sourcing a table. The command sequences matched across pins, including the four clipboard hooks and initial sync.

All three pins keep the approved three-file scope and reuse the isolated servers, session repair and restart queue. Each nests the workspace under the unique temporary root, keeping cleanup on that root. This meets the three-component threshold in `src/agentTrust.ts:64` under /tmp without changing trust policy. Browser selection in #340 remains separate.

The action lists no coordinator check results. I used the implementation commit reports where available. I ran no implementation test files during comparison. Coverage includes the plan's required platform runs, so the incomplete row gives a range.

- claude / Correctness / observed: src/tmux.ts:818
  Finding: An active control window must never acquire the agent grant. Binary nesting keeps the marker, pending-selection and history checks effective on 3.4. At lines 1785–1803 the two stock tests share one command template and the captured command remains the fallback, preserving old-tmux copy mode.
- claude / Regression / observed: test/support/workspaceFixture.ts:78-89
  Finding: The child is created under the canonical root inside the existing try block. A failed mkdir still triggers outer cleanup.
- claude / Coverage / unknown: The product commit gives no results for the required Ubuntu and macOS runs, lint or typecheck. The plan reports a separate prototype.
  Resolve: Supply results for this pin on Ubuntu 24.04 arm64 with tmux 3.4 and TMPDIR=/tmp and on macOS with its tmux version, including all three files, both recovery cases and the seven-agent drag without skips, plus lint and typecheck.
- claude / Test quality / risk: test/tmux.test.ts:933-940
  Finding: The operand check must terminate on malformed output. If the initial sync loses its outer closing brace, depth stays positive past the end of the string and the synchronous loop blocks the worker. The scanner otherwise counts nested operands separately and excludes the verified stock suffix.
- claude / Test quality / risk: test/tmux.test.ts:925-930
  Finding: Both stock variants need a usable private table. Generating the right text but selecting root for the old variant would pass these assertions on a modern host. The real recovery assertion at line 2838 exercises only the installed variant.
- claude / Simplicity / observed: src/tmux.ts:759
  Finding: The existing restart guard must retain its operand order and single command queue. The shared reduction at line 2122 preserves both and also serves the clipboard and wheel conditions without a version probe.
- claude / Scope / observed: test/tmux.test.ts:3079
  Finding: Synthetic press spacing, paste handling at line 3100 and the unescaped sink at line 3138 stay in the isolated drag case. The release and switch remain in one burst at line 3175.

- codex / Correctness / observed: src/tmux.ts:818
  Finding: The active window still needs a marker, no pending unmarked selection and an eligible selection or history state. Each conjunction is binary. Lines 1790–1804 match both complete stock commands and gate both arrows on the selected table, alternate screen and absence of copy mode or mouse tracking.
- codex / Regression / observed: test/support/workspaceFixture.ts:78-89
  Finding: Resolving the root before creating workspace keeps the product parent canonical even when the temporary directory is a symlink. A failed mkdir still triggers outer cleanup.
- codex / Coverage / observed: requirement Selected plan, Required runs
  Finding: During implementation I ran the three full files on macOS with tmux 3.7b and Ubuntu 24.04 arm64 with tmux 3.4 and TMPDIR=/tmp. All 377 tmux, 18 install and 16 onboarding cases passed on each, including both recoveries and the real drag. Lint and typecheck passed on macOS.
- codex / Test quality / risk: test/tmux.test.ts:838-843
  Finding: Both stock variants need a usable private table. The case checks four grant hooks and one sync, both direction targets and exact fallbacks, but ignores the selected table. Selecting root after sourcing the older binding would pass this case on a modern host. The real assertion at line 2836 covers only the installed variant.
- codex / Simplicity / observed: src/tmux.ts:762
  Finding: The extracted fold retains the four restart comparisons in one queue at line 2123. The two literal stock comparisons require no new parser in production. The test at line 847 reduces inner formats before counting commas and checks that each pass makes progress.
- codex / Scope / observed: test/tmux.test.ts:3076-3080
  Finding: Only the isolated drag case adds monotonic press spacing, disables paste detection at line 3099 and reuses the sink command at line 3137. The release and switch still share one write at line 3174.

- antigravity / Correctness / observed: src/tmux.ts:817
  Finding: Nested pairs preserve all four clipboard predicates, including rejection of unmarked control panes. Lines 1792–1809 retain both stock fallbacks and use a binary OR inside a conditional so an application tracking the mouse keeps its wheel events on 3.4.
- antigravity / Regression / observed: test/support/workspaceFixture.ts:78-90
  Finding: Here the child is created before realpath runs. Both calls remain inside the cleanup guard, so even a failed canonicalization removes the newly created directory.
- antigravity / Coverage / observed: requirement Selected plan, Required runs
  Finding: The implementation commit reports 377 of 377 tmux cases with no skips and 34 of 34 trust-file cases on both macOS with tmux 3.7b and Ubuntu 24.04 arm64 with tmux 3.4 and TMPDIR=/tmp, plus macOS lint and typecheck. The tmux count includes both recovery variants and the drag case.
- antigravity / Test quality / risk: test/tmux.test.ts:963-968
  Finding: The case needs to identify five actual grant commands. Four hooks with the same target and one initial sync still satisfy the counts if a hook body is replaced by a revoke-only command. The scanner at line 909 accepts a body with no formats. The wheel checks at lines 970–988 do verify the selected table, owner key, both directions and stock fallback.
- antigravity / Simplicity / observed: test/tmux.test.ts:911-931
  Finding: Operand counting needs a single consistent rule for nested braces. This helper tracks nesting once to extract each body and again to count its top-level commas, duplicating the same delimiter logic. Counting commas at depth one during the bounded scan would remove the second loop and substring handling. Production reuses the restart fold at src/tmux.ts:2128.
- antigravity / Scope / observed: test/tmux.test.ts:3122-3126
  Finding: The delay starts after the prior write. Paste detection changes only on the test server at line 3145. Reusing the sink at line 3183 keeps the clipboard sentinel meaningful when the release and switch arrive together at line 3220.
