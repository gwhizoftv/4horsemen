## Comparison

No coordinator-recorded check results are listed for these pins, and no implementation test suites were run during this comparison; all ratings below are based on inspecting the bound worktrees against issue #328 and the selected plan.

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| muse | `082fef5f4bb17f57908b01b781a07fa59d6e7228` | 2 | 3 | 3 | 2 | 3 | 4 | 63.75 | 0 | 63.75 | none |
| claude | `8aa97c82eb68bb9753f86da464c1e7cb1cf2d4f1` | 3 | 4 | 4 | 4 | 4 | 4 | 91.25 | 0 | 91.25 | none |
| codex | `c20251173fb7dcc7b7f67bff2b9ae3db536fa312` | 3 | 4 | 4 | 4 | 4 | 3 | 90 | 0 | 90 | none |
| antigravity | `b9be5c789baf7c0d514abd17182921ab417df413` | 3 | 4 | 3 | 4 | 3 | 4 | 85 | 0 | 85 | none |

- selected-plan from claude: `c39c720efcd5ade56377881a32b46183497919c5`

### Notes

- muse / Correctness / observed: src/cli.ts:1195
  Finding: When an explicit `home` is passed alongside an explicit `io.env.CODEX_HOME`, `CODEX_HOME` must take precedence over `join(home, ".codex")`. Line 1195 sets `const env = dependencies.home === undefined ? io.env : {};`, discarding `io.env.CODEX_HOME` whenever `dependencies.home` is set. Calling `runCli(["install", ...], { home, io: { env: { CODEX_HOME: other } } })` ignores `other` and probes `join(home, ".codex")` instead.
- muse / Correctness / observed: src/setupWorkspace.ts:294
  Finding: Issue #328 §1 requires printing one line with old and new values for every saved setting that is reset. When `input.agentSettings?.museDelivery === "both"` replaces a saved Muse `delivery: "pull"`, line 294 assigns `resolved[field] = input.agentSettings.museDelivery` and continues without calling `reset(...)`, emitting no reset line. Test: `buildWorkspaceConfig` on saved Muse `delivery: "pull"` with `museDelivery: "both"` and a `log` spy receives zero lines.
- muse / Correctness / observed: src/codexQuota.ts:223
  Finding: Comparing a saved binding's home with the agent's current home must compare canonical real paths so symlink aliases do not trigger false warnings. Line 223 compares `resolve(realpathSync(input.home))` against `resolve(saved.codexHome)` without resolving symlinks on `saved.codexHome`, so a saved home traversing a symlink emits a false home-moved warning against its own target. Also, at `src/setupWorkspace.ts:310`, passing `{ reviewed, codexQuota: undefined }` triggers `"codexQuota" in input.agentSettings` and deletes a saved `codexQuota`.
- muse / Correctness / observed: src/runLoop.ts:2148
  Finding: Logging side effects in `CoordinatorRunLoop` belong outside `this.mutate(...)` callbacks, and terminal stops on existing holds should record a `resource-terminal:${actionId}` event like the other terminal branches. Line 2148 calls `this.log(...)` inside `applyCodexResult` (within `this.mutate`) and sets `resource.terminal` directly without calling `terminal(...)`.
- muse / Coverage / observed: docs/setup-workspace.md:435
  Finding: Issue #328 requires removing the outdated claim that setup does not retain hand-edited workspace policy. Line 435 still reads "setup regenerates `config.json` from the declaration and current proposals, so hand-edited declaration policy is not retained", which conflicts with `buildWorkspaceConfig` preserving saved workspace policy when omitted from a declaration.
- muse / Regression / risk: src/install.ts:535
  Finding: Concurrent-edit rejection (`agentSettings.reviewed`) must run before any filesystem mutation. Placing the check at line 535—after `resolveSafeCoordRoot({ create })`, `resolveSafeCompletesRoot({ create })`, and `assertMailboxClaim({ write })`—allows directories and mailbox claims to be written before rejecting a stale setup. Separately, `test/onboard.test.ts:530` injects no fake `codexQuota` reader into the default-roster test.
- muse / Test quality / observed: test/cli.test.ts:3783
  Finding: The selected plan requires CLI tests for concurrent owner edits during quota read and Muse prompt, `CODEX_HOME` and relative-home handling, `--no-codex-quota` over a saved binding, `--dry-run` suppressing the Muse prompt, default-roster `codexQuota` persistence in `test/onboard.test.ts`, and unrelated holds across actions in `test/runLoop.recovery.test.ts`. None of those cases are present in Muse's test suite, and `test/install.configuration.test.ts` omits several retired defaults (Claude `delivery: "nudge"` / `nudgeSubmit`, Cursor `harnessProcess` / `Ocean`, Grok/Muse/OpenCode `Basic`, and fallback `nudgeSubmit`).
- muse / Simplicity / observed: src/setupWorkspace.ts:276
  Finding: `buildWorkspaceConfig` iterates `AGENT_SETTING_GROUPS` twice with unchecked `as` casts instead of a typed merge helper, though all changes stay inside the existing modules with no new files.
- claude / Correctness / observed: src/codexQuota.ts:223
  Finding: When a saved binding exists and `CODEX_HOME` is pointed at a missing or relative directory, `real(home)` returns `null`, so line 223 (`current !== null`) skips the home-difference warning. Also, line 227 (`real(saved.codexHome) && saved.codexHome`) passes the raw saved path rather than its resolved real path to `read({ codexHome })`, so an owner-edited symlinked `saved.codexHome` would fail `readCodexQuota`'s path equality check (`src/codexQuota.ts:104`).
- claude / Correctness / observed: src/cli.ts:1185
  Finding: On `coord install --agents codex --no-codex-quota --dry-run`, line 1185 runs before the `flags.dryRun` check and prints `"Codex quota: turned off for this workspace.\n"` instead of dry-run phrasing, although returning `codexQuota: null` without calling `readCodexQuota` preserves accurate dry-run config previewing.
- claude / Regression / observed: src/install.ts:436
  Finding: Strength: validates `options.agentSettings.reviewed` immediately after `readPreviousConfig` before any runtime directory creation, mailbox claim, or clone mutation, and pairs issue-scoped journal deduplication (`codexAccountUnconfirmed`) with `holdMutation` and `observeCodexQuota` guards while leaving `resource.terminal` null when no resource hold exists.
- claude / Test quality / observed: test/codexQuota.test.ts:176
  Finding: Strength: exercises `setUpCodexQuota` through the real `readCodexQuota` and `fakeServer` across symlinked homes, blank IDs, rejected reads, `validatedVersion` drop/retention, and moved homes, alongside full retired-default tables, CLI concurrent-edit tests for `onboard`/`install`/`muse`, default-roster onboarding, and multi-action unconfirmed-account recovery tests.
- codex / Correctness / observed: src/cli.ts:1170
  Finding: `coord install --agents codex --no-codex-quota --dry-run` should preview setting `codexQuota: null` without making a quota call. Line 1170 returns early on `--dry-run` before checking `--no-codex-quota`, so a dry run with `--no-codex-quota` omits `codexQuota: null` from the previewed config.
- codex / Correctness / observed: src/codexQuota.ts:212
  Finding: Comparing `current !== codexHome` when `current` is `undefined` (for example, an owner bound a custom `saved.codexHome` while default `~/.codex` does not exist on disk) emits a home-differs warning for a non-existent default path. Also, `src/runLoop.ts:2140` sets `resource.terminal` on an existing hold without appending the `resource-terminal:${actionId}` journal event used by other terminal paths.
- codex / Regression / observed: src/install.ts:433
  Finding: Strength: validates `options.agentSettings.reviewed` immediately after `readPreviousConfig` before any filesystem or bootstrap side effect, canonicalizes both `home` and `saved.codexHome` with `realpathSync` (`src/codexQuota.ts:206-211`), and guards `holdMutation` and `observeCodexQuota` with issue-scoped journal state.
- codex / Scope / observed: src/install.ts:436
  Finding: Moves `if (options.bootstrap) bootstrapCoordination(installRoot, effects)` from step 0 down after `assertContainment` and `readPreviousConfig`; while functionally safe, reordering bootstrap execution is outside the selected plan.
- codex / Test quality / observed: test/codexQuota.test.ts:100
  Finding: Strength: compact, high-signal coverage across all six test files, including real `readCodexQuota` + `fakeServer` symlink/blank-ID/rejected-read tests, all retired defaults, CLI concurrent-edit guards for `onboard`/`install`/`muse`, default-roster onboarding, and multi-action recovery tests.
- antigravity / Correctness / observed: src/codexQuota.ts:348
  Finding: When `input.saved` is an existing binding, `setUpCodexQuota` calls `probe(input.saved.codexHome)` without first checking `existsSync(input.saved.codexHome)`, so a deleted saved home still spawns `codex app-server` before failing rather than short-circuiting with a missing-home reason. Test: `setUpCodexQuota({ saved: { codexHome: "/missing/.codex", accountId: "acct-1" }, home: null, read: never, ... })` invokes `read` instead of skipping.
- antigravity / Regression / risk: src/install.ts:496
  Finding: `options.agentSettings.reviewed` is checked at line 496—after `resolveSafeCoordRoot({ create })`, `resolveSafeCompletesRoot({ create })`, and `assertMailboxClaim({ write })`—allowing directory/mailbox creation before failing on a concurrent config edit. Additionally, `src/cli.ts:1221` calls `setUpCodexQuota` when `dependencies.home === null` if `savedCodexQuota !== undefined`, which could invoke default `readCodexQuota` in an isolated `home: null` test that does not inject a reader over a saved binding.
- antigravity / Simplicity / observed: src/setupWorkspace.ts:273
  Finding: `rebuildAgentConfig` and `setUpCodexQuota` are clean and strictly within existing modules with zero new files, though more verbose than necessary compared to a table-driven helper.
- antigravity / Test quality / observed: test/install.configuration.test.ts:227
  Finding: Strength: adds both the compile-time `satisfies` map and a runtime `agentConfigSchema.shape` key-equality test, tests all 21 retired default transitions, exercises `setUpCodexQuota` through real `readCodexQuota` + `fakeServer`, tests CLI concurrent edits for `onboard`/`install`/`muse`, default-roster onboarding, and multi-action unconfirmed-account recovery.
