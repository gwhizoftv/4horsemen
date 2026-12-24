## Comparison

I recommend revising Codex `cf466a18d578726b46884250514f923d87bb4d90`. It keeps the checked updater path and stops on a failed configuration read. It needs a stricter check for option declarations. Claude `216e40fc5c9650af50a0418b1b386e54e018fa14` catches mentions in help descriptions but can update an executable that never passed verification.

### Findings

1. `scripts/lib/launcher.sh:155–157` (Codex). Both required options must be offered by the CLI. The token search accepts a dated build whose entire help is `--sandbox <mode>  This build does not support --add-dir anymore.` That passes every check and lets the team start before Cursor rejects its first grant. Add this case beside the missing-flag test in `test/cli.test.ts` and require exit 2 before GitHub lookup or any update. Keep coverage for genuine options on one line.

2. `scripts/lib/launcher.sh:26,57–60` (Claude). The updater must use the absolute executable verified at its turn. When a local selection appears between the check and the update, the second environment setup replaces the path passed at `src/cli.ts:261` with the new selection. That executable receives `update` without verification, even if it is Grok or an owner-managed build. In the runner fixture, set the key to the Grok stub just before invoking the Cursor updater and assert its log never contains `grok update`.

3. `scripts/lib/launcher.sh:26` (Claude). Only an absent key permits discovery. A failed Git lookup with exit 128 silently selects the PATH candidate. A configuration read error can therefore cause a different installation to be updated when the owner intended to pin a build. With a compatible PATH stub and a failing local lookup, require refusal before any vendor call.

4. `scripts/lib/launcher.sh:171` (Claude). Option recognition must tolerate changes in wrapping. The start-of-line pattern rejects a compatible build advertising `--sandbox <mode> --add-dir <path>` on one line. The same two declarations on separate lines pass. Exercise both layouts with the same dated stub.

### Scope and evidence

Both pins stay within the eight approved product files. They reuse the launcher generator, Node selection, bounded process runner, update order, readiness predicate and existing test suites. Both check before branch preparation and before runtime creation, refuse the previous generated template, guard interactive handoff and retain all four scoped grants. Neither changes tmux delivery, recovery or the runtime schema.

Claude isolates the collision fixture and covers more invalid settings and spawn errors. Codex extends the existing grant test and covers a failed version command that prints a plausible build. Both exercise alias changes and recoverable update failures.

I reproduced the findings with the bound Bash libraries, controlled help output, a changed selection and a failed local Git lookup. No real updater ran. My Codex implementation runs passed 214 system and 159 tmux tests. Journal entries 123, 125, 130 and 132 record empty product hook profiles. No coordinator suite result was supplied for either pin. Signed-in sandbox writes remain unverified.
