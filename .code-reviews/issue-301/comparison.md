# Issue 301: Grok Build implementations

## Comparison

Pins compared:

- codex `974c1bb2596d85d6a065714d7ef8a36372a8656e`
- claude `3298eb7dbcd8cf2f25ac003a27187e598f4e0407`

**Recommendation: use claude `3298eb7dbcd8cf2f25ac003a27187e598f4e0407` as the base**, with the change in finding 4. I wrote that implementation, so weigh the findings by their evidence. Both follow the selected plan and share most of its design. The deciding difference is owner policy: codex starts Grok against three owner or administrator settings that the plan says must stop it.

### How the evidence was gathered

I copied both pinned trees to a scratch directory and called each policy check with the same Grok home. I exported codex's private `checkPolicy` and `grokInput` in the copy only. The rest is from reading the code. I found no coordinator check results for either pin, so nothing here claims that either passes the final suites. My own commit passed its hook (997 fast and 350 system tests). I did not run codex's suite.

| Grok home contents | codex | claude |
| --- | --- | --- |
| `trusted_folders.toml` records the clone as `trusted = false` | starts | refuses |
| `requirements.toml` has `allow_managed_hooks_only = true` | starts | refuses |
| `disabled-hooks` lists `project/coord` | starts | refuses |
| `config.toml` has `[sandbox] profile = "strict"` | refuses | refuses |
| `config.toml` has an unrelated multi-line string | refuses | starts |
| `config.toml` defines a custom profile that is not selected | refuses | starts |
| `config.toml` has an unrelated command path containing `untrusted` | refuses | starts |

### Findings: codex `974c1bb2596d85d6a065714d7ef8a36372a8656e`

1. **High. `src/grokSandbox.ts:39` and `scripts/lib/launcher.sh:253`.**
   Rule: honor explicit distrust, and never weaken owner policy (issue constraint; plan section 3, Trust).
   Failure: the check reads `config.toml`, `managed_config.toml`, `requirements.toml` and `sandbox.toml`, but never `trusted_folders.toml`, where Grok records trust decisions. An owner who marked the clone `trusted = false` gets no refusal. The launcher then passes `--trust` for that clone, which also authorizes its project hooks and MCP servers.
   Test: write `[folders."<clone>"]` with `trusted = false` to the Grok home, run `coord <issue>`, and expect a refusal before any launch.

2. **High. `src/grokSandbox.ts:46`.**
   Rule: a launch requires a working native Git guard, and a disabled or conflicting guard must stop with a repair message (plan section 5, Guard).
   Failure: the pattern looks for `disable_all_hooks` but not `allow_managed_hooks_only`, and nothing reads `disabled-hooks`. With either setting the coord hook file is present and reported as installed, but policy says it must not run. System Git precedes the shim in Grok's shell (plan M5–M9), so a prohibited `git status` has no remaining barrier.
   Test: the two rows for these files in the table above.

3. **Medium. `src/tmux.ts:1369`, reached from `src/cli.ts:1341`.**
   Rule: conflicts must be found before start effects (plan sections 3 and 4).
   Failure: on a fresh start, policy, guard and path-overlap checks first run inside `startSession`. By then `prepareAgentIssueBranches` (`src/cli.ts:1281`) has switched every agent's clone, other CLIs have been updated, and the runtime exists. A `strict` sandbox setting therefore fails the start late. The runtime is rolled back, but the peer clones stay on the new issue branches. Claude runs the same checks before these effects (`src/cli.ts:1306`).
   Test: start with `profile = "strict"` and assert that no clone changed branch.

   **Low, same function as finding 2 (`src/grokSandbox.ts:46-47`).** Rule: fail closed on *relevant* ambiguous settings while allowing ordinary configuration. Failure: any triple-quoted string, any line containing `untrusted`, or any unselected `[sandbox.profiles.*]` table blocks Grok, as the last three table rows show. The owner is told to review a file that has no conflict.

### Findings: claude `3298eb7dbcd8cf2f25ac003a27187e598f4e0407`

4. **Medium. `src/grokSandbox.ts:140` and `src/tmux.ts:891`.**
   Rule: check the generated launcher marker before manual launch and before creating or repairing panes (plan section 3).
   Failure: a launcher classified as `custom` returns early from `assertGrokLaunchReady`, which skips the policy, guard and layout checks, and `resolveAgentLauncher` rejects only `stale` ones. An owner script that runs `grok` with no sandbox is therefore started for an automated issue with nothing verified. Codex refuses it (`src/tmux.ts:889-892`).
   Correction: for automated issues, refuse any launcher that is not `current`, naming the file and leaving it untouched.
   Test: replace the launcher with an unmarked script and expect `coord <issue>` to refuse before effects.

### Where they are equivalent

- **Write boundary:** both extend `workspace` with exactly the agent's own completion and responses directories, reject symlinks, glob characters and overlapping roots, and refuse edited or tracked profiles.
- **Delivery:** both check the gate and the screen before the text and before Enter, require the exact message, cover owner reminders, and never resend from the watchdog. Codex's parser accepted my measured Grok 2.0.25 screen, a wrapped action message and the italic suggestion, and rejected a draft.
- **Push credential:** both try normal storage first, then verify the exact exported token against the selected account before returning it.
- **Identity:** both keep a saved `cursor` id, clone and launcher, and treat `cursor` and `grok` as one participant.

### Scope, reuse and tests

- Both change the same 38 product paths, all approved, and add one source file. Neither replaces the scheduler, locks or the other agents' delivery.
- Codex is about 380 lines smaller across `src` and `scripts/lib`. It integrates Grok into the existing `nudge` path, where claude adds a separate `deliverGrok` method. Codex's reuse there is better, but it adds Grok branches to code shared with Codex and Muse.
- Claude tests each owner-policy refusal and asserts that no runtime was created (`test/cli.test.ts`, "stops before launch effects"). No codex test mentions `trusted_folders.toml`, `disabled-hooks` or `allow_managed_hooks_only`, so findings 1 and 2 would go unnoticed.
- Claude raised two slow setup tests to a 30-second limit after they timed out under parallel load. They pass alone in about 9 seconds.

### Still open for both

The issue's signed-in consensus run has not been done for either implementation, because Grok is not signed in on this Mac. Both record this in `docs/setup-workspace.md`. Neither should be described as fully accepted until it passes.
