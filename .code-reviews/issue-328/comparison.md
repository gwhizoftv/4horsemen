## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| muse | `082fef5f4bb17f57908b01b781a07fa59d6e7228` | 3 | 4 | 3 | 3 | 3 | 4 | 81.25 | 0 | 81.25 | none |
| claude | `8aa97c82eb68bb9753f86da464c1e7cb1cf2d4f1` | 3 | 4 | 4 | 4 | 4 | 4 | 91.25 | 0 | 91.25 | none |
| codex | `c20251173fb7dcc7b7f67bff2b9ae3db536fa312` | 4 | 4 | 3 | 4 | 3 | 4 | 93.75 | 0 | 93.75 | none |
| antigravity | `b9be5c789baf7c0d514abd17182921ab417df413` | 3 | 4 | 3 | 4 | 3 | 4 | 85 | 0 | 85 | none |

- selected-plan from claude: `c39c720efcd5ade56377881a32b46183497919c5`

Notes (every rating under 4, plus decisive strengths; no implementation test suites were run — implementations were judged by reading code and tests, plus one shared check compiled from each worktree and run identically against all four):

- muse / Coverage / observed: repro shared builder corpus (retired defaults, safety overrides, owner settings, Muse pull) run against compiled buildWorkspaceConfig from all four worktrees
  Finding: Strength: all four implementations produced identical agent settings, identical reset/warning lines, and idempotent second builds on this corpus, so the core §1 migration behavior is equivalently delivered.
- muse / Correctness / risk: src/codexQuota.ts:236
  Finding: Rule: a saved binding must be probed at the home `readCodexQuota` will accept, and the helper rejects a reply whose resolved home differs from the requested path. A hand-written saved `codexQuota.codexHome` containing a symlink (lexically canonical, so the schema accepts it) is passed to the reader unchanged, so the helper's reported real home mismatches and setup reports an identity failure instead of confirming the account. My shared quota check observed the symlinked path passed through uncanonicalized; only the codex implementation canonicalized it.
  Repair: Canonicalize the saved home before the read, as for a newly discovered home.
- muse / Regression / risk: src/runLoop.ts:1662
  Finding: Rule: hold creation is a hot path that should not gain an unbounded scan. `holdMutation`'s trigger now evaluates `codexUnconfirmed(agent)`, which reads and scans the whole issue journal on every candidate hold; on a long issue this adds a full journal read per hold creation. The effect is bounded by issue lifetime and existing code already reads the journal for phase logging, so this is a minor cost, not a behavior change.
- muse / Test quality / observed: test/runLoop.recovery.test.ts:326
  Finding: Rule: §3 tests must prove reads and warnings stop across the boundaries where a new read could be scheduled. This test proves one read and one warning over 500 ticks and a new loop, but does not add an unrelated hold or a new action after the unconfirmed read, the two paths through `holdMutation` that re-schedule reads; the antigravity (test/runLoop.recovery.test.ts:342), codex, and claude tests all cover that boundary. The implementation does guard those paths via the journal event, so this is a coverage gap, not a demonstrated failure.
- muse / Simplicity / risk: src/setupWorkspace.ts:296
  Finding: Rule: the setting merge should be traceable per group. The merge is inlined in `buildWorkspaceConfig` as a `Partial<Record<...>>` accumulation plus a separately built `ownerValues` record spread over the result, so following one field requires reading both passes and their casts; the claude implementation isolates the same logic in one named `mergeAgentSettings` helper.
- claude / Coverage / observed: test/runLoop.recovery.test.ts:327
  Finding: Strength: the unconfirmed-account test is the most complete of the four at the run-loop boundary — it proves no hold, `terminal: null`, one read and one warning over 500 ticks, then an unrelated `harness-gone` hold and a simulated new action with a fresh read budget, still with one read and one warning.
- claude / Correctness / risk: src/codexQuota.ts:232
  Finding: Rule: as in the muse note, a saved binding must be probed at a home the helper accepts. For a saved binding this implementation reads `saved.codexHome` after only a lexical/existence realpath check for the moved-home warning, so a symlinked saved home reaches the reader uncanonicalized and can fail the helper's resolved-home identity check. Newly discovered homes are canonicalized correctly, which bounds this to hand-written or pre-existing symlinked bindings.
  Repair: Canonicalize the saved home before the read, as for a newly discovered home.
- codex / Coverage / observed: test/runLoop.recovery.test.ts:349
  Finding: Strength: this is the only implementation besides antigravity whose recovery tests explicitly name the cross-boundary requirement ("does not restart unconfirmed binding checks on unrelated holds or later actions"), and it also canonicalizes the saved home before probing (observed in the shared quota check: the real path, not the symlink, was passed to the reader).
- codex / Regression / risk: src/cli.ts:1172
  Finding: Rule: a `--dry-run` preview should not fail on state it never writes. The dry-run path still returns a reviewed `agentSettings` snapshot, which activates `install`'s changed-during-onboarding guard; an owner edit to the saved agents during the preceding asynchronous branch lookup makes the preview throw "settings changed during onboarding" instead of previewing. The muse implementation avoids this by returning no decisions on a dry run.
- codex / Simplicity / risk: src/setupWorkspace.ts:243
  Finding: Rule: the merge result should be constructible in one readable pass. Settings are applied by mutating the generated agent object inside the group loop (`Object.assign(agent, ...)` per key, with the quota replacement, Muse answer, retired-default, and safety cases interleaved), so the final value of a field depends on loop order across all eleven keys rather than on one expression per group.
- antigravity / Coverage / observed: test/codexQuota.test.ts:232
  Finding: Strength: the setup tests are the most enumerated of the four — signed-in discovery with no `validatedVersion`, symlinked home canonicalization, an each-table of unusable accounts, missing/relative home and rejected reads, the `null` opt-out making no request, and confirmed replacement dropping `validatedVersion`.
- antigravity / Correctness / risk: src/codexQuota.ts:353
  Finding: Rule: as in the muse and claude notes, a saved binding must be probed at a home the helper accepts. The saved-binding branch probes `input.saved.codexHome` directly; a symlinked saved home can therefore fail the helper's resolved-home identity check even though the newly-discovered-home branch canonicalizes correctly.
  Repair: Canonicalize the saved home before the read, as for a newly discovered home.
- antigravity / Regression / risk: src/cli.ts:1212
  Finding: Rule: `home: null` is the test/embedding isolation signal that other vendor setup honors by touching nothing under the owner's real home. Here, when `home` is null the Codex home falls back to the ambient `CODEX_HOME` from the process environment and quota setup still runs against it, so an embedding that asked for no home access can spawn a real Codex helper against the developer's login; the other three implementations skip quota setup entirely when `home` is null.
- antigravity / Simplicity / risk: src/setupWorkspace.ts:302
  Finding: Rule: the rebuilt agent should keep the schema's typing visible. The rebuild accumulates into `Record<string, unknown>` and returns it for schema parsing, so a misspelled or misplaced key is only caught at runtime by the schema, not by the type checker that the exhaustive `AGENT_SETTING_GROUPS` map is meant to engage; the apply-result warning is likewise plumbed by changing `applyCodexResult`'s return shape in `src/runLoop.ts`.
