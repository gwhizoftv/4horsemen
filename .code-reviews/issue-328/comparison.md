# Issue 328 implementation comparison

## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| muse | `082fef5f4bb17f57908b01b781a07fa59d6e7228` | 3 | 3 | 4 | 2 | 3 | 4 | 76.25 | 0 | 76.25 | none |
| claude | `8aa97c82eb68bb9753f86da464c1e7cb1cf2d4f1` | 3 | 4 | 4 | 3 | 3 | 4 | 85 | 0 | 85 | none |
| codex | `c20251173fb7dcc7b7f67bff2b9ae3db536fa312` | 3 | 4 | 4 | 4 | 3 | 4 | 88.75 | 0 | 88.75 | none |
| antigravity | `b9be5c789baf7c0d514abd17182921ab417df413` | 3 | 4 | 4 | 4 | 3 | 4 | 88.75 | 0 | 88.75 | none |

- selected-plan from claude: `c39c720efcd5ade56377881a32b46183497919c5`

No check proposals were bound. The coordinator listed no recorded check results for these pins, so none are cited. I did not run any implementation's test files for this comparison. I ran one probe of my own, unchanged, against a scratch copy of each pin. It called the setup helper, config builder, CLI and run loop with a fake Codex helper.

All four gave the same correct result on these probe cases:

- A fresh symlinked Codex home is saved by its real path after one read.
- An unconfirmed account adds no hold and gives one warning and one read, including after an unrelated hold and a change of action ID.
- An existing exhausted hold keeps its evidence and is not released by another account's reply.
- Accepting a different account drops `validatedVersion`.
- An owner edit made during the quota read is kept, and no clone is created.

### muse

- muse / Correctness / observed: src/codexQuota.ts:226
  Finding: A symlink to the same home must not be reported as a moved home. The check resolves the current home but compares it with the unresolved saved path. In my probe the saved and current homes were the same symlink, and setup still warned that the agent now uses another home.
- muse / Correctness / observed: src/install.ts:543
  Finding: A stale review must be refused before any effect. The check runs after the mailbox root is created and claimed. In my probe the refused install left a new mailbox folder behind.
- muse / Coverage / observed: src/setupWorkspace.ts:317
  Finding: Every replaced saved value must print its old and new value. Answering `both` for Muse skips the reset line, so my probe saw delivery change from `pull` to `both` with no output from the builder.
- muse / Coverage / observed: docs/setup-workspace.md:733
  Finding: The docs must describe the new migrations. This paragraph still says only the generated `Basic` names are replaced, so an owner using `Pro` on Claude or `Grass` on Codex is told the name is kept when setup changes it.
- muse / Test quality / observed: test/cli.test.ts:3782
  Finding: The approved plan requires tests for owner edits during the quota read and the Muse question. None of the added CLI cases edits the config during setup, so deleting the check at src/install.ts:543 would not fail an added test.
- muse / Test quality / observed: test/runLoop.recovery.test.ts:336
  Finding: The warning and read stop must be tested for a later action and an unrelated hold. This case only builds another loop on the same action, so a guard keyed to the action ID would pass while a new action warned and read again.
- muse / Simplicity / observed: src/setupWorkspace.ts:290
  Finding: New logic should serve a reachable case. `resolveAgentSeats` already keeps the saved Cursor or Grok ID, so the extra cross-seat lookup and merged old defaults repeat that decision inside a long inline builder.

### claude

- claude / Correctness / risk: src/install.ts:419
  Finding: A stale review must be refused before any effect. `--bootstrap-coordination` still runs before the check at line 436, so an owner edit during setup could be refused only after dependencies were installed and built. In my probe without that flag, nothing was created before the refusal.
- claude / Test quality / observed: test/runLoop.recovery.test.ts:344
  Finding: The later-action case must use a different action ID. It resets the holds and read budget but keeps the ID, so a guard keyed to the action ID would pass this test and still read again on a real new action.
- claude / Test quality / observed: test/install.configuration.test.ts:280
  Finding: Each old-default entry should be covered. The table omits agents with a custom ID, so removing the default branch's old `nudgeSubmit` values would not fail this test.
- claude / Simplicity / observed: src/setupWorkspace.ts:290
  Finding: The merge should be easy to follow. It uses four derived types, two nested helpers and a special Muse branch with its own early return, which is more machinery than the rules need.
- claude / Coverage / observed: requirement printed reasons and persistent opt-out
  Finding: This is a strength. Setup states why a saved account could not be checked, says when automatic resume was turned off, and previews the opt-out in a dry run.

### codex

- codex / Correctness / observed: src/codexQuota.ts:215
  Finding: Setup must not treat a saved home as healthy when issues cannot use it. Setup reads the resolved path but keeps the saved symlink. My probe printed nothing for a saved symlink, while the reader rejects that same path when it is passed unresolved, as an issue passes it. The other three print that failure during setup.
- codex / Simplicity / observed: src/runLoop.ts:2036
  Finding: Comments must stay with the code they explain. The new helper was inserted between the description of the reserved quota read and `observeCodexQuota`, so the locking description now sits on a journal lookup.
- codex / Correctness / observed: src/install.ts:432
  Finding: This is a strength. It is the only pin that refuses a stale review before both mailbox creation and `--bootstrap-coordination`.
- codex / Test quality / observed: test/runLoop.recovery.test.ts:349
  Finding: This is a strength. It releases a real hold, changes the action ID and creates a second unrelated hold, so it would catch a guard that applies to only one action.
- codex / Coverage / observed: src/cli.ts:1170
  Finding: This is a small limit that I did not deduct for. The dry-run branch returns before reading `--no-codex-quota`, so using both flags does not preview the opt-out. The muse pin behaves the same way.

### antigravity

- antigravity / Correctness / observed: src/install.ts:511
  Finding: A stale review must be refused before any effect. The check runs after the mailbox root is created and claimed. In my probe the refused install left a new mailbox folder behind.
- antigravity / Simplicity / observed: src/setupWorkspace.ts:293
  Finding: The change should stay small. The rebuild function branches separately for each derived and owner setting and repeats the model restriction the schema already enforces. A new owner setting would pass the type check but be dropped unless someone also adds a branch here.
- antigravity / Test quality / observed: test/install.configuration.test.ts:304
  Finding: This is a strength. It checks every old default, including custom agent IDs, for its new value, a single printed line and no output on a second run.
- antigravity / Test quality / observed: test/cli.test.ts:3877
  Finding: This is a strength. It runs the real setup commands and checks that owner edits made during the quota read and the Muse question both survive.
