# Issue 326 — Start with the plan and reuse verified guard results

Give each active agent one initial plan action, one push and one completion. In a three-agent run this removes three readiness submissions and the wait for the slowest of them before planning can start. Ask only agents without a matching recent hook verification to run the diagnostic.

## Exact File List to be changed or deleted

- `src/state.ts` — Start fresh cursors at planning, record the initial step in the started event and freeze each agent's reuse decision in the issue start state.
- `src/steps.ts` — Carry the optional, coordinator-supplied participation line on the internal order. Keep the legacy join definition and profile transitions available for recovery.
- `src/runLoop.ts` — Build the combined plan order, conditionally include the probe note, and report coverage at startup and first acceptance.
- `src/evidence.ts` — Check the participation line together with the initial plan at the submitted commit.
- `src/shellGuard.ts` — Read and update the owner cache, select eligible results and resolve fresh versus reused coverage for reporting.
- `src/cli.ts` — Select reuse after fresh-start version collection and update the help example.
- `src/issueReport.ts` — Use the same coverage for the status summary, agent details and warnings.
- `src/analytics.ts` — Use the journal's initial step before the first transition.
- `templates/product/AGENTS.protocol.md` — Make the initial diagnostic conditional and retain instructions for a harness restart or policy change.
- `docs/coord-driver.md` and `docs/analytics.md` — Document the first action, timing, cache lifetime, diagnostic provenance and historical behavior.
- `test/machine.test.ts`, `test/runLoop.workflow.test.ts`, `test/runLoop.inputs.test.ts`, `test/runLoop.runner.test.ts`, `test/runLoop.delivery.test.ts`, `test/ownerAttention.test.ts`, `test/support/runLoopFixture.ts` — Adapt the first action, submission, handoff, phase clock, guidance and owner display fixtures.
- `test/evidence.test.ts`, `test/shellGuard.test.ts`, `test/cli.test.ts`, `test/analytics.test.ts` and `test/integration.test.ts` — Cover the combined evidence, cache decisions, reporting and workflow below.

## Exact file list to be created

None in the repository. The coordinator creates one small workspace cache at runtime. No deletions, dependencies, configuration switches or new test harnesses are needed.

## Reuse and Scope

### One submission

1. Set `initialCursors` to `R2.plan`, `gate-2-plans`, null round, idle agents and empty accepted lists. Have `initializeOperationalState` write an optional-on-read `planStart` object containing the reuse map, empty for a cold start. Record `initialStep` from the cursor in `started.details`. Never default the new object when reading a saved start. Existing cursors at `R1.join` can finish their original orders, and already-issued legacy plans require no new metadata. In `derivePhases` fall back to the old first interval for unmarked journals.
2. Keep `stepsForProfile`, `decide`, `participantsForStep` and the first-send rule in `maybeLifecycleNudge`. All profiles already require every active plan. Solo proceeds to implementation, reviewed and consensus proceed to review. Keep the existing drop, pause, guidance, ready-receipt and retry behavior. Never manufacture accepted joins or a zero-duration transition.
3. For a new initial plan only, reuse the scaffold context in `buildOrder` and `artifactScaffoldValue` from `src/orderScaffold.ts` with the existing participation definition. Wrap its compact protocol-v1 JSON in a one-line Markdown HTML comment. Give the agent that exact first line to copy into `.plans/issue-<n>/plan.md` and carry the same expected string on `InternalOrder`. Keep the normal plan headings, single required path, commit and completion instructions. In `evaluateEvidence` compare the first line of the fetched plan to the bound line, allowing CRLF. Reject missing or altered bindings with a concrete correction. Exact equality covers agent, issue, session, baseline, automation digest, protocol and artifact. Keep reachability, `checkPlan` and `extractApprovedPaths` intact. Only one plan pin is accepted. Revised plans and legacy orders keep their current contracts.

### Guard verification

1. In `startIssue`, use the full trimmed strings returned by `updateAgentVersions` and frozen as `StartState.agentVersions`. Read `containment-cache.json` under `paths.coordRoot` once for the selected roster. Define a strict versioned Zod object with an `agents` map keyed by agent ID. Each value contains `sourceIssue`, `version`, `binding` and `verifiedAt` in UTC. Share the entry schema from `src/state.ts` with `startStateSchema` using `agentIdSchema`, `issueSchema`, `digestSchema` and timestamp validation. Bound file size, require a regular file, use `containedPath` and `assertNoSymlink` on cache and lock paths, and treat missing, malformed, unsafe or unreadable data as a miss.
2. Require a known, nonblank coordinator version, exact version equality, a present matching `containmentPolicy(...).binding` and age from zero through seven days inclusive. Reject unknown versions, future dates and expired results. The binding includes guard revision, shim bytes and managed hook configuration. A short shim revision alone cannot identify the policy. Never key reuse on a reported vendor version. Freeze just the eligible entries before launch. Use that decision in every reconstruction of the same order, including correction and coordinator restart. Append `CONTAINMENT_PROBE_NOTE` only on a miss for the new initial plan. Keep the old join note for legacy runs. The sibling protocol should require an initial check only when requested, then a fresh check after a real harness restart or hook/policy change. Re-reading an action or compacting context alone requires no repeat.
3. Update the cache from coordinator-side `ingestContainmentProbe` after mailbox, issue, agent, session, freshness, binding and lifecycle checks. Confirm the accepted probe is the observation just ingested. Use the existing strict `containmentCoverage` on that session's actual evidence. Save only a corroborated active hook with a known coordinator version, using the original matching hook denial time as verification time. Never refresh it on a cache hit, replay or plan acceptance. A newer valid inactive or unverified observation, including shim-only success, evicts that agent's prior success even after planning. Retire obsolete entries for selected agents on start misses so a missing replacement observation cannot restore them. Ignore malformed, stale or foreign mailbox reports. Neither the guard callback nor the agent CLI writes the cache.
4. Serialize changes with `acquireExclusiveLock`, reread under the lock and preserve other agents. When retiring a miss, remove only the entry actually examined. Discard an older observation if a newer verification is already stored. Use `atomicWriteJson` and release the lock in `finally`. Keep Git inspection outside locks and cache writes separate from lifecycle and cursor mutations. Report cache errors as advisory diagnostics. No extra vendor commands, polling jobs, agent write grants or workflow prerequisites.
5. Share a reporting helper across `reportStartup`, `accept` and `renderIssueReport`. Fresh observations, including failures, take precedence. Without a fresh attempt, allow the frozen hit across the initial session boundary only while its live binding matches. A replacement session (`retiredSessionIds`), a new probe denial awaiting its result or policy drift requires fresh evidence. Keep completed reports historical. Leave `AgentLifecycleEntry`, live session checks, activity health and delivery authority independent of reuse. Report “active, reused from issue 313” with the actual source issue and original time, shim unverified, and no claim of current-session refusal. Retain independent installation and health warnings. At initial plan acceptance (legacy join for old runs), journal coverage with source and time under a stable per-action event ID. Warn on missing or failed coverage without blocking the plan. Never copy a prior session's probe or denial into the new lifecycle.

### Test support

Use `fixture`, `safetyFixture`, the fake `BareMirror` runner and the existing ready-before-verification test's minimal plan. Share that body in the existing run-loop fixture so delivery and owner tests can prepend the line from the actual action. Reuse the evidence test's `order` and `mirror`, the CLI guard test's `probedClone`, `successfulStartGit` and `fakeLoop`, and the four-agent canary's `currentOrder` and `submit`. Only that existing canary needs real pushes.

## Tests

- In `test/machine.test.ts` change the opening-order expectation to planning for each profile with its proper roster. Keep the partial-roster and solo advancement checks. In `test/runLoop.workflow.test.ts` check simultaneous plan actions and the first transition to review. Explicitly seed a saved legacy join for the existing two-handoff test so it still proves recovery through join, plan and implementation. Advance only to each send and one subsequent tick to detect duplicate delivery.
- In `test/runLoop.inputs.test.ts` render a hit and miss in the same roster. Check the executable diagnostic appears only on the miss, later actions omit it, and the protocol explains the restart exception. Rebuild after a cache change to prove stable instructions. In `test/evidence.test.ts` check a valid bound plan, a missing line and a stale binding with otherwise identical Markdown. Verify the approved paths are unchanged and the legacy plan remains valid.
- In `test/shellGuard.test.ts` use a fixed clock and a temporary owner directory to check exact matching at seven days, expiry just beyond it, future dates, changed or unknown version, missing or changed binding, and corrupt or symlinked cache data. For a frozen hit, check that a replaced session or changed live binding suppresses reuse.
- In `test/cli.test.ts` extend the existing denial and mailbox test. Verify that a denial alone cannot seed reuse, an ingested active result saves the coordinator version despite a different reported string, and replay preserves the timestamp. Use a second issue with a distinct session to check omission, startup, status and acceptance provenance without a false warning or fresh shim claim. A subsequent failed probe must override reuse, clear only that agent's entry and force a miss. Reuse the existing failure observations where possible.
- In `test/runLoop.delivery.test.ts` and `test/ownerAttention.test.ts` submit the combined plan through the existing fake mirrors. Preserve the nonblocking warning, waiting-peer and owner heading assertions. In `test/runLoop.runner.test.ts` advance guidance from plans to reviews. In `test/analytics.test.ts` check planning before any transition alongside the existing unmarked historical journal.
- In `test/integration.test.ts` remove the entire readiness submission loop and its tick. Send each agent's bound line with its first plan. Assert no standalone join action or acceptance, retain partial progress, drop and exact-pin checks, and carry the same run through finalization. Measure the eliminated work by counting submissions and transitions, avoiding timing thresholds.

During implementation run each changed test file in full with its configured runner.

```sh
pnpm test:fast test/machine.test.ts test/runLoop.workflow.test.ts test/runLoop.inputs.test.ts test/runLoop.runner.test.ts test/runLoop.delivery.test.ts test/ownerAttention.test.ts test/evidence.test.ts test/shellGuard.test.ts test/analytics.test.ts
pnpm test:system test/cli.test.ts
pnpm test:e2e test/integration.test.ts
```

## Alternatives Rejected

A private readiness response would still require every agent to complete an extra turn. Dropping participation validation would let a plan from a different baseline or automation configuration pass the Markdown checks. Looking up the mutable cache every time an order renders could change a delivered action's digest during polling.

## Risks and Mitigations

- A later failed probe can be hidden by a previous success. Invalidate on ingestion, keep live evidence authoritative, and never extend the seven-day window through reuse.
- A shared cache could lose another agent's update. Keep the locked operation short and change only the relevant entry. Cache failure leaves the ordinary diagnostic available.
- A protocol change could strand a saved action. Use the frozen start marker to distinguish new orders and keep the existing join schemas, evidence checks and transition order for older issues.

## Conclusion

Planning can start immediately for every active agent. A cold start still measures actual hook behavior during planning. A matching warm start skips the diagnostic and tells the owner where and when the hook was last verified.
