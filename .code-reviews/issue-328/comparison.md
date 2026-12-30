## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| muse | `082fef5f4bb17f57908b01b781a07fa59d6e7228` | 3 | 3 | 4 | 3 | 3 | 4 | 80.0 | 0 | 80.0 | none |
| claude | `8aa97c82eb68bb9753f86da464c1e7cb1cf2d4f1` | 3 | 3 | 4 | 4 | 4 | 4 | 86.25 | 0 | 86.25 | none |
| codex | `c20251173fb7dcc7b7f67bff2b9ae3db536fa312` | 3 | 4 | 4 | 3 | 4 | 4 | 87.5 | 0 | 87.5 | none |
| antigravity | `b9be5c789baf7c0d514abd17182921ab417df413` | 4 | 3 | 3 | 4 | 3 | 4 | 88.75 | 0 | 88.75 | none |

- selected-plan from claude: `c39c720efcd5ade56377881a32b46183497919c5`

All four changes stay within the approved product files, extend existing fixtures and reuse the bounded reader, installer and issue journal. They preserve the scheduler and binding lock. Each classifies settings, protects manual delivery, supports persistent opt-out and checks for an earlier unconfirmed account before scheduling another read. No coordinator check results were supplied. These ratings reflect source and test review only.

- muse / Correctness / observed: src/codexQuota.ts:226
  Finding: Home comparisons must resolve both paths. With a saved symlink and its real target as the current home, resolve leaves the saved alias intact and reports a move even though the directories coincide.
- muse / Coverage / observed: src/setupWorkspace.ts:317
  Finding: Every reset must show old and new values. Selecting both for saved Muse pull exits the loop iteration before the reset message. The quota replacement at line 339 also skips the reset reporter.
- muse / Test quality / observed: test/cli.test.ts:3782
  Finding: The owner edit guard needs a test through actual setup. These command doubles capture choices without changing the saved roster during a read or prompt, so removing the guard at src/install.ts:542 would leave the assertions intact.
- muse / Simplicity / risk: src/setupWorkspace.ts:297
  Finding: The classification should drive assignment. The intermediate unknown record and separate cast list at lines 346–350 require a second update for each new defaulted field, so a classified value could be calculated and discarded.
- muse / Regression / observed: test/onboard.test.ts:625
  Finding: The full CLI exercise checks persisted discovery, repeat onboarding and another run after opt-out, including reader counts.
- claude / Correctness / risk: src/codexQuota.ts:219
  Finding: Discovery must fail softly. Removing a home between existsSync and realpathSync can throw before the reader catch, aborting setup. A missing current home also suppresses the moved-home warning at line 221 even if the saved home still works.
- claude / Coverage / observed: src/setupWorkspace.ts:316
  Finding: Replacement output must identify the old and new settings. Disabling an existing binding assigns null outside the reset logger, and src/cli.ts:1185 reports only that quota is off, omitting the displaced binding.
- claude / Test quality / observed: test/cli.test.ts:3841
  Finding: Both command paths exercise edits during the quota read and install also covers edits during the Muse prompt. This checks the saved roster at the point where a stale decision could overwrite it.
- claude / Simplicity / observed: src/setupWorkspace.ts:314
  Finding: Typed group iteration applies owner and default policies directly, keeping custom values and safety overrides in one merge.
- codex / Correctness / risk: src/codexQuota.ts:215
  Finding: A saved binding should be checked with the same home used during an issue. For a saved symlink, setup probes the real target but retains the alias. At src/runLoop.ts:2084 the alias reaches the reader, whose path comparison at src/codexQuota.ts:109 can reject the same helper reporting its real home. Setup can therefore report success for a binding the next issue cannot use.
- codex / Test quality / observed: test/cli.test.ts:3768
  Finding: A positive Muse answer must reach setup. The test supplies Use both but includes Muse only in the dry run, where it asserts no prompt. Dropping the positive answer in the CLI would pass this test.
- codex / Coverage / observed: src/setupWorkspace.ts:244
  Finding: One comparison emits old and new values for changed settings, including owner replacements, and leaves unchanged settings quiet.
- codex / Regression / observed: test/runLoop.recovery.test.ts:349
  Finding: Later actions and unrelated holds exercise the issue-wide stop on further account checks.
- antigravity / Coverage / observed: src/setupWorkspace.ts:332
  Finding: Each replacement must show both values. Setting a saved binding to null bypasses the reset reporter and src/cli.ts:1209 gives reactivation instructions without showing the former binding.
- antigravity / Regression / risk: src/cli.ts:1211
  Finding: An explicit null home must skip discovery in embedded callers. Supplying CODEX_HOME in the injected environment or loading a saved binding still reaches the reader at line 1217, potentially starting a real helper in a fixture that disabled home access.
- antigravity / Simplicity / risk: src/setupWorkspace.ts:327
  Finding: Owner fields should follow the group policy automatically. A second key-by-key list handles quota, model and xterm, so a future owner field can satisfy the group check and still be silently omitted.
- antigravity / Correctness / observed: src/runLoop.ts:2161
  Finding: A stable journal event records the mismatch while retaining existing hold evidence. The restart and deadline cases at test/runLoop.recovery.test.ts:342 and 395 exercise both sides of the hold rule.
- antigravity / Test quality / observed: test/codexQuota.test.ts:340
  Finding: The tests distinguish failed reads, declined changes and accepted replacements, including removal of prior automatic resume validation.
