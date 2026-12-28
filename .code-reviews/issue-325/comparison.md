## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `6f927770296992678776fe81b2befeaf828b2a13` | 4 | 4 | 4 | 3 | 4 | 4 | 96.25 | 0 | 96.25 | none |
| codex | `8dfe01d2e88d5197bb18948c2c40ffa5826de0a2` | 4 | 4 | 4 | 4 | 4 | 4 | 100 | 0 | 100 | none |

- selected-plan from claude: `f12f908763d6bdaa03df2253959bfe7618ae6891`

- claude / Correctness / observed: src/tmux.ts:860
  Finding: The session target and xterm link kind confine the replacement row to browser links. The format at line 854 uses host_short, so an agent changing its pane title cannot replace the machine name.
- codex / Correctness / observed: src/tmux.ts:860
  Finding: The same link-kind guard and exact session target protect shared windows and fallback links. The format at line 854 begins with host_short and contains only the requested clock and date after it.
- claude / Test quality / risk: test/tmux.test.ts:2563
  Finding: The isolation check must distinguish a successful lookup with no local override from a failed lookup. If tmux cannot find the primary target it can return empty stdout and an error on stderr, and this assertion would accept the empty output without verifying the primary. Check the exit code before comparing stdout.
- codex / Test quality / observed: test/tmux.test.ts:2567
  Finding: The isolation check requires a successful option listing for each non-browser target before checking for a local override. A failed lookup cannot satisfy the absence check.

Both implementations reuse linkedSessionOptions in prepareView and ensureSession. This covers new links and attached links during recovery without changing window selection, clipboard handling or the viewer lifecycle. Both keep the product changes to the same three planned files, update the browser guide at docs/coord-driver.md:456 and extend the existing realOwnerViews case without adding fixtures or dependencies.

Both tests set a task title and poll both rendered rows before Terminal repair, then remove the browser override, observe the task title and repeat the checks after browser repair. This catches both launch-only and repair-only changes. Both also check the visible Terminal and fallback window lists. Claude shares a timeout object and matches the whole line directly. Codex extracts the hostname from an anchored match and compares it literally.

No coordinator check results were supplied for either pin. These ratings reflect source and test inspection. The plan's prototype results do not establish either pin's verification status. No implementation tests were run for this comparison.
