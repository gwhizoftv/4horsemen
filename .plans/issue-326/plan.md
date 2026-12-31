# Plan: fold the join into the plan step and reuse the guard probe (issue 326)

## Summary

New issues start at the plan step, so no agent spends a turn on the join artifact. The first plan action asks for the containment probe only when coord has no recent result for the same CLI version and guard fingerprint.

Evidence from this workspace's saved runtimes (read only):

- The join gate took a median of 66 s over 26 issues (45 to 125 s). That whole gate goes away.
- Replaying the reuse rule over the recorded probes, 55 of 63 first probes would have been skipped. The other 8 were first sightings or real version or guard changes.
- Grok and Muse have never produced a verified probe, because they report no session. They keep being asked, and gain only from the folded join.

### Design

**1. Start at the plan.** `initialCursors` begins at step R2.plan, gate-2-plans. The R1.join step, its schema, scaffold and evidence check all stay, and so do the step sequences. An issue that is mid-join when coord is upgraded finishes the join and moves on as it does today. The owner's display starts at "Round 2: writing plans"; rounds are not renumbered. The evidence check for plans does not change.

**2. Save good results.** Coord keeps one file, verified-guards.json, in the root of its runtime directory. Each agent has one record: `{ issue, version, binding, verifiedAt }`. Only `ingestContainmentProbe` writes it. That runs in the coordinator, and agents have no grant to the runtime root.

| Accepted probe | Effect on the agent's record |
| --- | --- |
| Hook active, version known, first session of the issue | Replaced |
| Hook active, but coord could not read the version, or the session was replaced | Unchanged |
| Anything else (inactive or unverified) | Deleted |

- The version is the one coord read at issue start, never the one the agent reported. Coord does not read it again after a restart, so a pass in a replacement session cannot be tied to a version.
- The date is that of the matching hook denial, not of the agent's later report, so repeating a report cannot extend the 7 days.
- The write comes after the coverage journal event and inside the existing advisory error handling. A failed write cannot drop the event or stop the workflow.
- Writes take the existing exclusive lock and change only that agent's record, because two issues can run in one workspace.

**3. Compare once, at issue start.** After coord reads the CLI versions, `reusableGuards` returns the records whose version and current fingerprint both match and whose age is 0 to 7 days. An unknown version, a missing or changed fingerprint, or an unreadable file returns nothing, so the agent is asked to probe. This step only reads. A version timeout or an aborted start leaves earlier results in place.

The fingerprint also changes when the shim is not executable. Today it covers the shim's bytes only, but in that state the hook cannot run the shim and lets the command through.

The result is frozen in the issue's start.json as an optional `guardReuse` map. It must be frozen: coord re-renders an in-flight action on every idle tick, and a changed digest is delivered again. `buildOrder` therefore reads only start state and cursors, never live lifecycle or clone state.

**4. Ask only when needed.** `buildOrder` appends the existing `CONTAINMENT_PROBE_NOTE` to an agent's plan action when that agent has no accepted join and no `guardReuse` record. The protocol template currently tells agents to probe once per session. It must instead say: probe when the action asks, and again after a restart or a hook change. Without that edit, agents would keep probing.

**5. Report it honestly.** `containmentCoverage` takes the frozen record as an optional third argument. It returns hook active plus `reused`, with the shim unverified, only when all of these hold:

- this session has no probe result of its own (its own result always wins, good or bad; a denial alone changes nothing);
- the agent has reported a session, and it is still the first one;
- the live fingerprint still matches (skipped for completed issues, as today).

`coord status` and first-action acceptance use exactly this rule, so an agent whose hooks never run still gets the warning.

The startup report is different, because coord prints it once, before any agent can report a session. When no session exists yet and the live fingerprint matches, it names the frozen record directly instead of warning.

What the owner sees:

- Startup: "[OK] claude: Git guard active, reused from issue 313 (verified ..., version ...)."
- `coord status`, once the session is reported: "containment hook=active, reused from issue 313 shim=unverified". Before that it says unverified.
- The coverage journal event includes the `reused` record.

The coverage check and warning now run when an agent's first action is accepted: the plan for new issues, the join for older ones. Installation and health warnings are unchanged.

**6. Analytics.** The started journal event records the first step. The phase report uses it before the first gate, and falls back to R1.join for older journals.

## Exact File List to be changed or deleted

Source:

- `src/state.ts`: first step, `verifiedGuardSchema`, optional `guardReuse`, first step in the started event
- `src/shellGuard.ts`: read, save and compare saved results; save from `ingestContainmentProbe`; shim permission in the fingerprint
- `src/agentLifecycle.ts`: optional reuse argument and `reused` result in `containmentCoverage`
- `src/runLoop.ts`: probe note in `buildOrder`, first-action coverage check, startup line
- `src/cli.ts`: call `reusableGuards` in `startIssue`; phase example in the help text
- `src/issueReport.ts`: pass the record and name its issue
- `src/analytics.ts`: name of the first interval

Agent instructions and docs:

- `templates/product/AGENTS.protocol.md`: when to probe
- `docs/coord-driver.md`: phase examples, saved results and the reuse rule
- `docs/analytics.md`: first interval

Tests:

- `test/machine.test.ts`
- `test/state.test.ts`
- `test/shellGuard.test.ts`
- `test/agentLifecycle.test.ts`
- `test/analytics.test.ts`
- `test/cli.test.ts`
- `test/integration.test.ts`
- `test/issueReport.test.ts`
- `test/ownerAttention.test.ts`
- `test/runLoop.delivery.test.ts`
- `test/runLoop.inputs.test.ts`
- `test/runLoop.runner.test.ts`
- `test/runLoop.workflow.test.ts`
- `test/support/runLoopFixture.ts`

Nothing is deleted.

## Exact file list to be created

None. The saved-results file is runtime state, not a repository file.

## Reuse and Scope

- Guard fingerprint: `containmentPolicy(...).binding` in `src/shellGuard.ts` already covers the guard revision, the shim bytes and the clone's hook file. It gains only the shim's execute permission. It keeps returning a policy for a non-executable shim, because Grok's launch check (`src/grokSandbox.ts`) relies on that to print its own "not executable" message.
- Version: `updateAgentVersions` in `src/cli.ts` already reads it after updates and before launch, and freezes it in `agentVersions`. It records null when the version cannot be read, and the schema already refuses blank values.
- Session replacement: the existing `retiredSessionIds` list. No lifecycle field is added.
- State: `atomicWriteJson`, `acquireExclusiveLock`, `containedPath` and `assertNoSymlink`. The optional `guardReuse` field follows the `agentVersions` precedent, so older start files still parse.
- Probe wording: `CONTAINMENT_PROBE_NOTE` in `src/steps.ts` is used unchanged, so that file does not change.
- Test fixtures: the ordinary-folder issue already built inside one case of `test/shellGuard.test.ts` becomes a local helper that two cases share. `probedClone` in `test/cli.test.ts` has a real guard, shim and session. `safetyFixture` and `fixture` cover the run loop.
- `test/support/runLoopFixture.ts` gains two small helpers: the smallest acceptable plan (moved out of the workflow test and now shared by three files) and one that puts an issue at the join.

Out of scope: renumbering rounds, removing the join step, checking plans against the session or automation settings, getting Grok or Muse to verify, re-reading versions after a restart, and any change to which commands the guard blocks.

## Tests

Each new assertion joins an existing file. The saving and matching rules are tested once, in the fast tier.

New behavior:

- `test/shellGuard.test.ts`, one new case with a fixed clock and no real repository. Saving: a confirmed result is stored under coord's version and dated by the denial, and another agent's record is kept. A pass with an unknown version or in a replacement session changes nothing, and an inconclusive probe removes the record. Matching: no reuse for another version, an unknown version, an age over 7 days, a future date, a changed or non-executable shim, or a corrupt or symlinked file.
- `test/cli.test.ts`, one new case on `probedClone`: the agent's own command does not write the file, ingestion does, and starting issue 2 freezes the record with coord's version.
- `test/state.test.ts`: the started event of a newly created issue records R2.plan.
- `test/machine.test.ts`: new issues begin at the plan, and an issue already at the join still orders the join.
- `test/agentLifecycle.test.ts`: reuse counts only for the first session, on the same fingerprint, with no probe of its own.
- `test/runLoop.inputs.test.ts`: the plan action asks for the probe by default. It does not when that agent has a reusable result or has already joined. A peer's result does not count.
- `test/runLoop.runner.test.ts`: with no session reported yet, the startup line names the source issue and does not say "not yet verified".
- `test/issueReport.test.ts`: status shows "active, reused from issue 313" with no warning for a completed issue. It shows unverified before a session is reported, and on a running issue whose guard no longer matches.
- `test/analytics.test.ts`: the first interval is the plan for new journals and the join for older ones.

Updated because they assumed the join comes first:

- `test/runLoop.delivery.test.ts`: also proves that an unverified guard still warns, now when the plan is accepted.
- `test/ownerAttention.test.ts`, `test/runLoop.runner.test.ts` (owner guidance case), `test/integration.test.ts` and the status text in `test/cli.test.ts`.
- `test/runLoop.workflow.test.ts`: the phase-log and two-handoff cases now start at the join on purpose, which covers upgrading mid-join. Both five-tick loops in the two-handoff case drop to two ticks: one to deliver the action and one to catch a duplicate send.

I prototyped this in a scratch copy, everything except the docs edits. Every changed test file passes there in full, as do typecheck and lint. Every new case, and most of the updated ones, was also run against the unmodified sources and fails there. In the saving case, I broke four rules one at a time (replacement session, denial date, unknown version, shim permission) and the test caught each one. I did not run the full suite.

The implementer runs each changed test file in full, plus `pnpm lint` and `pnpm typecheck`.

## Alternatives Rejected

- **Remove the join step entirely.** An issue that is mid-join during an upgrade would have saved state that no longer parses.
- **Keep the join but make it a private response.** It saves only the commit and push, and still costs every agent a turn.
- **Run the join and plan actions together.** Coord gives each agent one action at a time. Changing that is a new delivery model for an artifact that carries no information.
- **Make the plan quote the participation values or the action ID.** Today a submitted plan is checked for being on the branch, its headings and its file map. It is not checked against the session, baseline or automation settings, even after a join, so folding the join does not weaken that check. The join only echoes values coord supplied. A new required reference would add a way to reject a sound plan and cost the agent another turn.
- **Decide reuse while rendering the action.** The text could change during a task, for example when a permission is saved to the hook file, and coord would send the action again.
- **Keep reuse in the lifecycle file.** It changes during a task, so the action text would have the same problem.
- **Trust the agent's reported version.** The issue rules this out.
- **Delete records that do not match at start.** Matching already refuses them, and one version timeout would throw away a good result.
- **One results file per agent.** The issue asks for one small file, and the existing lock makes that safe.

## Risks and Mitigations

- **A CLI updates itself during an issue.** Reuse stops counting once the session is replaced, a later pass is not saved, and the protocol still asks for a probe after a restart. The next issue start reads the new version and asks again.
- **The guard or shim changes after start, for example during a paused start.** The live fingerprint check turns coverage back to unverified, and coord warns when the plan is accepted. The action text stays as sent.
- **A broken guard is noticed later.** The acceptance warning now comes when the plan is accepted, not after a one-minute join. With no saved result, startup still warns and the first action still asks for the probe. With one, status shows unverified until the agent reports a session.
- **A saved result hides a real failure.** Any probe in the session outranks reuse, a probe that does not confirm the guard deletes the record, and 7 days is the limit.
- **Saving fails.** The workflow continues. A lost good result costs one extra probe. A lost deletion could leave an old good result in place for at most the rest of its 7 days.
- **An agent fails to start.** The plan gate now shows it instead of the join gate. Dropping an agent there already works and is covered by the integration test.
- **Uninstall.** With one workspace, a runtime wipe removes the whole runtime root, including the saved file. The file stays only when several workspaces share that root. Identical hooks reinstalled there could match it again, within the 7-day limit.

## Conclusion

This removes the join turn, a median of 66 s per issue here, and skips most probes, while keeping the guard evidence honest. It adds no repository files, dependencies or workflow steps, and issues already in progress finish as they started.

## Review Dispositions

Reviews: claude `f93381c061399492dc45e7da658766cc2fcb2d5e`, antigravity `d73e87492795760fb37ec1634d60a348518104e1`, codex `d7fde259a4213fe63e6f0fda1663656d388dc1e3`. Findings in them about the other two plans do not apply here unless listed.

### Required changes

| Change | Outcome |
| --- | --- |
| [ballot:antigravity#1] [ballot:claude#1] [ballot:codex#5] Reporting before the first session | Incorporated in design item 5. Startup names the frozen record; status and acceptance need a reported, unreplaced session. The shim stays unverified and a denial alone changes nothing. Tested in the runner, issue report and lifecycle files. |
| [ballot:antigravity#2] [ballot:claude#2] [ballot:codex#2] When the saved file changes | Incorporated in design items 2 and 3. Start only reads. An unknown version leaves the record unchanged, and a failed probe deletes it even then. The write is the last statement, after the journal event, inside the existing error handling, so a second try/catch is not needed. Coord records an unreadable version as null, never as "unknown". |
| [ballot:antigravity#3] [ballot:codex#3] Passes after a session is replaced | Incorporated in design item 2. The new shell guard case restarts the session and passes (record unchanged), then fails (deleted), then passes again (still nothing saved), which is codex's A-then-B sequence. |
| [ballot:antigravity#4] [ballot:claude#3] [ballot:codex#4] Non-executable shim | Incorporated in design item 3, as part of the fingerprint. Returning no policy, as my ballot suggested, replaced Grok's own launch message and failed an existing case in `test/cli.test.ts`. |
| [ballot:antigravity#5] Date of the denial | Incorporated in design item 2 and tested with a report one day after the denial. |
| [ballot:antigravity#6] [ballot:claude#4] [ballot:claude#5] Fast-tier tests | Incorporated, with one exception. Both files are in the map. The opening cursor is covered by the started event, which copies it, and by the machine test. Rejected: a size limit and its test. Only coord writes this file, with one short record per agent. |
| [ballot:claude#6] Tick loops (also asked in antigravity#6 and in codex's review) | Incorporated under Tests: two ticks each, passing for every agent in the prototype. |
| [ballot:codex#6] Issue report and startup tests, no duplicate CLI scenarios | Incorporated. The CLI case now covers only the two-issue flow. |
| [ballot:antigravity#7] [ballot:claude#8] Uninstall note | Incorporated in Risks. |
| [ballot:claude#7] Why the plan carries no participation line | Incorporated in Alternatives Rejected. |
| [ballot:codex#1] Reference the action ID in the plan | Rejected. The stale-plan case is real, but it exists today: after an accepted join, an old plan on a reused branch already passes, because `src/evidence.ts` checks a plan only for reachability, headings and file map. This issue is about time, and the new rule could cost an extra turn. Boundary: that check is unchanged, and `src/evidence.ts` is not in the file map. It can be proposed as its own issue. |

### Review findings about this plan

- **claude** L1 (unknown version) and L2 (uninstall): incorporated in design item 2 and in Risks.
- **antigravity**, Claude findings 1 to 3 (startup contradiction, unknown version, fast-tier tests): incorporated as above. Its suggestion to count reuse before a session is reported was narrowed to the startup line, as its later ballot also asks, so broken hooks still warn.
- **codex** findings 1 (version after a restart), 2 (executable shim) and 6 (startup before the handshake): incorporated as above. Finding 3 (participation check): rejected, for the reason given for codex#1. Its closing request to reassess the tick loops: incorporated.
