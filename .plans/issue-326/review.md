# Plan review: issue 326

Plans reviewed:

- codex: `3d65ba1dcfc35e8c36524e5ecf780fc2d2d799d6`
- antigravity: `e8563b4aeba8be58a58db7fb2bb742c5844c9606`
- claude (my own): `02f8af9eeb8465b1965b6d970f7cd3353b56ef23`

All three share the same core: new issues start at the plan, the old join stays for issues already in it, coord alone writes one small results file, reuse is decided once at issue start and frozen, and a failed probe withdraws the saved result. I agree with that core. The findings are about where the plans differ.

I read the plans and the code, ran coord's own file-map parser on each plan, and counted recorded guard denials in this workspace's journals. I ran no product tests for this review.

## Findings

### codex

**C1 (should change). "One submission", item 3: the plan's first line must exactly match a bound JSON comment.**
- Rule: the change must cut the time to the first accepted plan and add no evidence rule the issue does not ask for.
- Failure: an agent starts its plan with a title, or miscopies one character of a 64-character digest. Coord rejects a sound plan, and the agent must commit, push and complete again, which is the kind of round trip this issue removes. The check gains little, because every value in the line is one coord supplied for copying. It is also new: today the join commit carries these values and the plan commit is not checked against them. It costs a new order field, an evidence rule, a start marker and their tests.
- Smallest correction: drop the line. Existing branch, reachability and plan checks stay.

**C2 (should change). "Guard verification", items 1 and 4: a miss at issue start deletes the agent's saved entry.**
- Rule: an unknown version means probe again. It does not disprove an earlier result, which is matched on exact version, fingerprint and age every time.
- Failure: `claude --version` hits its 5-second limit once, so the version is null and the good entry is deleted. That issue's probe cannot be saved either, because the plan saves only with a known version. The next issue must probe again although neither the CLI nor the guard changed.
- Smallest correction: do not write the file at start. Only an ingested probe should change it. This also removes the "only the entry actually examined" logic.

**C3 (minor). Item 5: a new probe denial awaiting its result cancels reuse.**
- Rule: evidence that the guard works must not lower the reported coverage.
- Failure: an agent that was not asked to probe runs `git status --porcelain` out of habit. The guard blocks it and records a probe-shaped denial. No result follows, so the plan is accepted with a "no verified containment layer" warning just after the guard worked. This is inferred: the journals hold 67 other guarded denials, but no session repeated this exact command.
- Smallest correction: let only a recorded probe result, a replaced session or a changed fingerprint cancel reuse.

**C4 (minor). Item 5: reuse is allowed "across the initial session boundary", with no rule for an agent that never reports a session.**
- Rule: see A1. The lifecycle hooks and the guard live in the same hook file.
- Failure: the hooks never run in this issue, the plan is accepted, and the journal still records the guard as active.
- Smallest correction: require a reported session before acceptance or status counts reuse as active. The startup line can still name the earlier result.

Scope and tests: no new files, good reuse of fixtures, and a sound rule that a replaced session needs fresh evidence. The tests are focused, apart from those needed only for C1 and C2.

### antigravity

**A1 (should change). `containmentCoverage` rule 2: reuse counts as active "even with `sessionId: null` or a different session".**
- Rule: reuse holds only for the CLI version coord compared, and only while the agent's hooks are seen to run.
- Failure 1: the CLI updates itself during the issue and the agent is restarted. Coord does not re-read the version on resume or pane recovery (`docs/coord-driver.md:426`). Status says "active, reused from issue 313" for a version nobody has tested.
- Failure 2: hooks do not run in this issue, for example because the hook trust prompt was not accepted. No session is ever reported. Today that produces a warning when the first action is accepted. Under this rule the warning disappears.
- Smallest correction: require a reported session with no retired ones. The persisted `containmentReuseInvalidated` field then has no job and can go, because a restart already ends reuse.

**A2 (should change). File list: design prose sits in the file-list section with backticked identifiers.**
- Rule: every backticked token shaped like a path outside the reuse section becomes an approved path.
- Failure: coord's parser extracts 45 approved paths from this plan, and 21 are not files. They include `start.json`, `action.md`, `containment-cache.json`, `R2.plan` and `start.agentVersions`. Every implementation signal must list all 45, and a stray root-level `start.json` would pass the file-map check.
- Smallest correction: move the design prose into the reuse section, or remove those backticks.

**A3 (should change). File list: no documentation is included.**
- Rule: documentation of behavior this change replaces must be updated in the same change.
- Failure: `docs/coord-driver.md:272` and `:759` and `docs/analytics.md:590` would still say a run opens with R1.join. An owner who sees "reused from issue 313" would find nothing about the 7-day limit or what forces a new probe. The implementer could not fix this without an amendment.
- Smallest correction: add both files.

**A4 (minor). `src/steps.ts` and `buildOrder`: the probe note moves out of the join text, with no stated position.**
- Rule: an in-flight action must render to the same bytes after an upgrade. Coord re-renders it on idle ticks (`src/runLoop.ts:2809`), and a changed digest marks it unsent. For a first action, that authorizes another send.
- Failure: the note is appended at the end of the task instead of directly after the join sentence. After the upgrade, an agent already working on its join is sent it again.
- Smallest correction: leave the join definition alone and add the note only to the plan action.

**A5 (minor). Tests: the two-handoff case moves to plan, implementation and finalization.**
- Rule: upgrading mid-join is a promised path, so the run loop itself should exercise it.
- Failure: only `decide` and `buildOrder` cover a legacy join. A mistake in accepting a join and handing over the plan would go unnoticed. The new route also needs a stubbed implementation pin, which costs more than starting that case at the join.
- Smallest correction: start that existing case at the join.

Scope and tests: no new files, and the freezing and locking are sound. The matrix repeats itself: eviction is tested in both the shell guard and CLI files, and the opening step in both the machine and state files. One place each is enough. Clearing the saved entry again when the plan is accepted is also unnecessary, since ingestion already does it.

### claude (my own plan)

**L1 (should change). Design item 2: "Any other probe result deletes the agent's record", with nothing said about a good probe whose version coord could not read.**
- Rule: only a probe that fails to confirm the guard may withdraw a saved result.
- Failure: the version read times out, the agent probes, and the hook is active. Read literally, and as my prototype does it, the valid earlier record is deleted. The next issue probes again for no reason. This is the same cost as C2.
- Smallest correction: with an active hook and an unknown version, leave the file unchanged, and assert that in the CLI case.

**L2 (minor). Risks: "Uninstall leaves the small results file in a flat runtime root".**
- Rule: stated risks must match the code.
- Failure: the claim is wrong for a single workspace, where `--wipe-runtime` removes the whole root. It holds only when workspaces share that root. There, reinstalling identical hooks could make the record match again, contrary to "no fingerprint matches". The 7-day limit still applies.
- Smallest correction: correct the sentence. No code change is needed.

Scope and tests: no new files, and no change to the join text or the lifecycle file format.

## Conclusion

No plan has a flaw that breaks the shared approach, and each can be fixed with small edits.

- codex: drop the bound first line (C1) and the deletion at start (C2).
- antigravity: tie reuse to the first reported session (A1), clean the file map (A2) and add the docs (A3).
- claude: keep a valid record when the version is unknown (L1).

Whichever plan is selected should end with these rules: the plan needs no extra binding line; reuse needs a reported, unreplaced session and a matching fingerprint; and only an ingested probe that does not confirm the guard deletes a saved result.
