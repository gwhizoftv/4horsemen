# Plan: fold the join into the plan step and reuse the guard probe (issue 326)

## Summary

New issues start at the plan step, so no agent spends a turn on the join artifact. The first plan action asks for the containment probe only when coord has no recent result for the same CLI version and guard fingerprint.

Evidence from this workspace's saved runtimes (read only):

- The join gate took a median of 66 s over 26 issues (45 to 125 s). That whole gate goes away.
- Replaying the reuse rule over the recorded probes, 55 of 63 first probes would have been skipped. The other 8 were first sightings or real version or guard changes.
- Grok and Muse have never produced a verified probe, because they report no session. They keep being asked, and gain only from the folded join.

### Design

**1. Start at the plan.** `initialCursors` begins at step R2.plan, gate-2-plans. The R1.join step, its schema, scaffold and evidence check all stay, and so do the step sequences. An issue that is mid-join when coord is upgraded finishes the join and moves on as it does today. The join artifact only echoes values coord supplied, so no check is lost. The owner's display starts at "Round 2: writing plans"; rounds are not renumbered.

**2. Save good results.** Coord keeps one file, verified-guards.json, in the root of its runtime directory. Each agent has one record: `{ issue, version, binding, verifiedAt }`.

- Only `ingestContainmentProbe` writes it. That runs in the coordinator, and agents have no grant to the runtime root.
- A probe that shows the hook active replaces the agent's record. The version is the one coord read at issue start (`agentVersions` in the start state), never the one the agent reported.
- Any other probe result deletes the agent's record.
- Writes take the existing exclusive lock, because two issues can run in one workspace.

**3. Compare once, at issue start.** After coord reads the CLI versions, `reusableGuards` returns the records whose version and current fingerprint both match and whose age is 0 to 7 days. An unknown version, a missing or changed fingerprint, or an unreadable file returns nothing, so the agent is asked to probe. Reuse never renews the date, so each guard is probed again at least weekly.

The result is frozen in the issue's start.json as an optional `guardReuse` map. It must be frozen: coord re-renders an in-flight action on every idle tick, and a changed digest is delivered again. `buildOrder` therefore reads only start state and cursors, never live lifecycle or clone state.

**4. Ask only when needed.** `buildOrder` appends the existing `CONTAINMENT_PROBE_NOTE` to an agent's plan action when that agent has no accepted join and no `guardReuse` record. The protocol template currently tells agents to probe once per session. It must instead say: probe when the action asks, and again after a restart or a hook change. Without that edit, agents would keep probing.

**5. Report it honestly.** `containmentCoverage` takes the frozen record as an optional third argument. It returns hook active plus `reused` only when all of these hold:

- this session has no probe of its own (its own result always wins, good or bad);
- the agent has reported a session, and it is still the first one, because coord does not re-read the version after a restart;
- the live fingerprint still matches (skipped for completed issues, as today).

What the owner sees:

- `coord status`: "containment hook=active, reused from issue 313 shim=unverified".
- Startup: "[OK] claude: Git guard active, reused from issue 313 (verified ..., version ...)." in place of the "not yet verified" warning.
- The coverage journal event includes the `reused` record.

The coverage check and warning now run when an agent's first action is accepted: the plan for new issues, the join for older ones.

**6. Analytics.** The started journal event records the first step. The phase report uses it before the first gate, and falls back to R1.join for older journals.

## Exact File List to be changed or deleted

Source:

- `src/state.ts`: first step, `verifiedGuardSchema`, optional `guardReuse`, first step in the started event
- `src/shellGuard.ts`: read, save and compare saved results; save from `ingestContainmentProbe`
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

- Guard fingerprint: `containmentPolicy(...).binding` in `src/shellGuard.ts` already covers the guard revision, the shim bytes and the clone's hook file.
- Version: `updateAgentVersions` in `src/cli.ts` already reads it after updates and before launch, and freezes it in `agentVersions`.
- State: `atomicWriteJson`, `acquireExclusiveLock`, `containedPath` and `assertNoSymlink`. The optional `guardReuse` field follows the `agentVersions` precedent, so older start files still parse.
- Probe wording: `CONTAINMENT_PROBE_NOTE` in `src/steps.ts` is used unchanged, so that file does not change.
- Test fixtures: `probedClone` in `test/cli.test.ts` already has a real guard, shim and session. `safetyFixture` and `fixture` cover the run loop.
- `test/support/runLoopFixture.ts` gains two small helpers: the smallest acceptable plan (moved out of the workflow test and now shared by three files) and one that puts an issue at the join.

Out of scope: renumbering rounds, removing the join step, getting Grok or Muse to verify, re-reading versions after a restart, and any change to what the guard blocks.

## Tests

Each new assertion joins an existing file.

New behavior:

- `test/machine.test.ts`: new issues begin at the plan, and an issue already at the join still orders the join.
- `test/cli.test.ts`, one new case on `probedClone`: a verified probe saves coord's version rather than the agent's, and starting issue 2 freezes that record. No reuse follows a different version, an unknown version, an age over 7 days, a future date or a changed shim. A later inconclusive probe removes the record.
- `test/agentLifecycle.test.ts`: reuse counts only for the first session, on the same fingerprint, with no probe of its own.
- `test/runLoop.inputs.test.ts`: the plan action asks for the probe by default. It does not when that agent has a reusable result or has already joined. A peer's result does not count.
- `test/runLoop.runner.test.ts`: the startup line names the source issue and does not say "not yet verified".
- `test/issueReport.test.ts`: status shows "active, reused from issue 313" with no warning.
- `test/analytics.test.ts`: the first interval is the plan for new journals and the join for older ones.

Updated because they assumed the join comes first:

- `test/runLoop.delivery.test.ts`: also proves that an unverified guard still warns, now when the plan is accepted.
- `test/ownerAttention.test.ts`, `test/runLoop.runner.test.ts` (owner guidance case), `test/integration.test.ts` and the status text in `test/cli.test.ts`.
- `test/runLoop.workflow.test.ts`: the phase-log and two-handoff cases now start at the join on purpose, which covers upgrading mid-join.

Iteration counts are unchanged. The reuse case needs one probed clone and no real repository.

I prototyped this in a scratch copy. The changed test files, typecheck and lint pass there. Every new case, and most of the updated ones, was also run against the unmodified sources and fails there. I did not run the full suite. The docs edits were not prototyped.

The implementer runs each changed test file in full, plus `pnpm lint` and `pnpm typecheck`.

## Alternatives Rejected

- **Remove the join step entirely.** An issue that is mid-join during an upgrade would have saved state that no longer parses.
- **Keep the join but make it a private response.** It saves only the commit and push, and still costs every agent a turn.
- **Run the join and plan actions together.** Coord gives each agent one action at a time. Changing that is a new delivery model for an artifact that carries no information.
- **Decide reuse while rendering the action.** The text could change during a task, for example when a permission is saved to the hook file, and coord would send the action again.
- **Keep reuse in the lifecycle file.** It changes during a task, so the action text would have the same problem.
- **Trust the agent's reported version.** The issue rules this out.
- **One results file per agent.** The issue asks for one small file, and the existing lock makes that safe.

## Risks and Mitigations

- **A CLI updates itself during an issue.** Reuse stops counting once the session is replaced, and the protocol still asks for a probe after a restart. The next issue start reads the new version and asks again.
- **The guard file changes after start, for example during a paused start.** The live fingerprint check turns coverage back to unverified, and coord warns when the plan is accepted. The action text stays as sent.
- **A broken guard is noticed later.** The acceptance warning now comes when the plan is accepted, not after a one-minute join. Status shows unverified until then, and the probe is still requested in the first action.
- **A saved result hides a real failure.** Any probe in the session outranks reuse, a probe that does not confirm the guard deletes the record, and 7 days is the limit.
- **Saving fails.** The write stays inside the existing advisory error handling, so the workflow continues. A lost good result costs one extra probe. A lost deletion could leave an old good result in place for at most the rest of its 7 days.
- **An agent fails to start.** The plan gate now shows it instead of the join gate. Dropping an agent there already works and is covered by the integration test.
- **Uninstall leaves the small results file in a flat runtime root**, as it already does for quota records. It is harmless: with the hooks removed, no fingerprint matches.

## Conclusion

This removes the join turn, a median of 66 s per issue here, and skips most probes, while keeping the guard evidence honest. It adds no files, dependencies or workflow steps, and issues already in progress finish as they started.
