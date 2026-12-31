# Issue 326 Implementation Plan: Reduce R1 Join Phase Time

## Exact File List to be changed or deleted

### Production files
- `src/paths.ts` — Add `containmentCachePath(coordRoot)` resolving `containedPath(coordRoot, "containment-cache.json")` inside the owner-controlled workspace runtime directory (outside agent clones and mailboxes, surviving across issues and cleaned up by runtime wipe).
- `src/state.ts` —
  - Define and export `reusedContainmentSchema` (and `ReusedContainment` type) with strict fields `{ issue, version, policyRevision, binding, shim, verifiedAt }`, rejecting blank or case-insensitive `"unknown"` versions and versions over 256 characters.
  - Add optional `reusedContainment: z.record(agentIdSchema, reusedContainmentSchema).optional()` to `startStateSchema` so older runtime state files remain parseable and new runs freeze matched reuse decisions at issue start.
  - Update `initialCursors` to initialize `issueCursor` directly at `{ stepId: "R2.plan", gateId: "gate-2-plans", round: null }` so new issues fold join into planning instead of paying an extra join round-trip.
  - Update `initializeOperationalState` to include `stepId: cursors.issueCursor.stepId` in the `"started"` journal event's `details` so analytics reports the true initial phase for new runs while preserving legacy journals.
- `src/steps.ts` — Remove the unconditional `${CONTAINMENT_PROBE_NOTE}` suffix from `STEP_DEFINITIONS["R1.join"].task` so `buildOrder` attaches `CONTAINMENT_PROBE_NOTE` conditionally per agent (to the initial planning action when probing is required, or to a legacy in-flight join action). Keep `"R1.join"` in `WorkflowStepId`, `STEP_DEFINITIONS`, and `stepsForProfile` so already-running legacy issues at `R1.join` complete cleanly and advance to `R2.plan`, and historical state remains valid.
- `src/agentLifecycle.ts` —
  - Add optional `containmentReuseInvalidated: z.boolean().optional()` to `agentLifecycleEntrySchema` (omitted when unset/false; NOT cleared by `sessionChanged` in `applyLifecycleObservation`, so a failed probe followed by a mid-issue restart cannot resurrect a start-time reused verification).
  - Export `ContainmentCoverage` and extend `containmentCoverage(entry, binding?, reused?)` to accept an optional `ReusedContainment` record:
    1. If the current session already has an ingested `probe` (`probe.sessionId === entry?.sessionId`), evaluate ONLY that fresh probe (returning fresh `"active"`, `"inactive"`, or `"unverified"` without `reusedFrom` so a fresh probe always supersedes reuse, including failures).
    2. Otherwise, if `reused` is provided, `entry?.containmentReuseInvalidated !== true`, and `(binding === undefined || reused.binding === binding)`, return `{ hook: "active", shim: reused.shim, reusedFrom: { issue: reused.issue, verifiedAt: reused.verifiedAt, version: reused.version, policyRevision: reused.policyRevision } }`.
    3. Otherwise return `{ hook: "unverified", shim: "unverified" }`.
  - Update `recordContainmentEvidence` so when `patch.probe` is written inside the single `mutateAgentLifecycle` lock mutation, it evaluates fresh `containmentCoverage` against `patch.probe.binding` and sets `containmentReuseInvalidated: true` if `hook !== "active"` or deletes/clears `containmentReuseInvalidated` if `hook === "active"`.
- `src/shellGuard.ts` —
  - Export `CONTAINMENT_CACHE_FORMAT_VERSION = 1`, `CONTAINMENT_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000`, `containmentCacheSchema`, `knownAgentVersion(value)`, `readContainmentCache(coordRoot)`, `saveContainmentCacheEntry(coordRoot, agent, entry)`, `clearContainmentCacheEntry(coordRoot, agent)`, and `resolveReusedContainment({ coordRoot, agents, agentVersions, now? })`.
  - Read and write `containmentCachePath(coordRoot)` strictly inside coordinator-owned code (never from agent-invoked `recordContainmentProbe`), enforcing `assertNoSymlink`, bounded file size (<= 65,536 bytes), `acquireExclusiveLock` on `${path}.lock`, strict Zod validation, and `atomicWriteJson`. Fail closed to an empty cache on missing, symlinked, oversized, or invalid files.
  - In `resolveReusedContainment`, reuse an agent's cached entry ONLY when: (1) coord's own `knownAgentVersion(agentVersions[agent.id])` is non-null and equals `cached.version`, (2) live `containmentPolicy(agent.root, agent.id)` is non-null and matches both `cached.binding` and `cached.policyRevision`, and (3) `cached.verifiedAt` parses to a finite timestamp not more than 60s in the future and at most 7 days (`CONTAINMENT_CACHE_MAX_AGE_MS`) before `now`.
  - In `ingestContainmentProbe`: compute fresh `coverage = containmentCoverage(state.agents[agent], probe.binding)`. If `coverage.hook === "active"`, read coord's own `version = knownAgentVersion(start.agentVersions?.[agent])` (never `probe.vendorVersion`) and, when non-null, persist `{ issue: start.issue, version, policyRevision: probe.policyRevision, binding: probe.binding, shim: probe.shim, verifiedAt: probe.at }` via `saveContainmentCacheEntry`. If `coverage.hook !== "active"`, call `clearContainmentCacheEntry(paths.coordRoot, agent)` so a failed or unverified last probe forces fresh probing on future issues.
- `src/runLoop.ts` —
  - Import `CONTAINMENT_PROBE_NOTE` from `src/steps.ts` and `clearContainmentCacheEntry` from `src/shellGuard.ts`.
  - In `buildOrder`, compute `needsContainmentProbe` as `(stepId === "R1.join" || (stepId === "R2.plan" && !cursors.accepted.some((s) => s.stepId === "R1.join" && s.agent === agent))) && start.reusedContainment?.[agent] === undefined`, and append `CONTAINMENT_PROBE_NOTE` to `task` only when true.
  - In `reportStartup`, pass `start.reusedContainment?.[agent.id]` to `containmentCoverage`. When `coverage.hook === "active" && coverage.reusedFrom !== undefined`, log `[OK] ${agent.id}: containment hook=active, reused from issue ${coverage.reusedFrom.issue} (verified ${coverage.reusedFrom.verifiedAt}; probe skipped).` instead of logging a warning or falsely reporting a fresh current-session pass.
  - In `accept`, run the initial containment coverage check on `R1.join` OR on `R2.plan` when `R1.join` was not accepted for that agent. Pass `start.reusedContainment?.[decision.agent]` to `containmentCoverage`, include `reusedFromIssue`, `verifiedAt`, and `evidence: "reused from issue <n>"` in the `containment-coverage` journal details when reused, and when `coverage.hook !== "active"`, call `clearContainmentCacheEntry(this.paths.coordRoot, decision.agent)` and log the existing `WARNING`.
- `src/issueReport.ts` —
  - Pass `start.reusedContainment?.[id]` to `containmentCoverage` in both the top-level `uncertain` `[WARN]` cue calculation and the per-agent status line (still passing `binding = undefined` when `cursors.completed` so completed runs stay `[OK]` across later clone drift).
  - Render reused containment honestly as `containment hook=active, reused from issue ${coverage.reusedFrom.issue}; shim=${coverage.shim} (verified ${coverage.reusedFrom.verifiedAt}, vendor=${coverage.reusedFrom.version}, policy=${coverage.reusedFrom.policyRevision})`, and suppress the `[WARN] <agent>: runtime hook trust/activity not yet verified` line when `coverage.hook === "active"`.
- `src/cli.ts` —
  - In `startIssue`, after `prepareAgentIssueBranches` and `updateAgentVersions(roster, runner, io)`, call `resolveReusedContainment({ coordRoot, agents: roster, agentVersions })` and pass `reusedContainment` (when non-empty) into `initializeOperationalState`.
  - Update the CLI help example from `R1.join → R2.plan` to `R2.plan → R3.review`.
- `src/analytics.ts` — Update `derivePhases` to initialize `activeName` from `string(object(startedEvent?.details)?.stepId) ?? "R1.join"` so new issues starting directly at `R2.plan` report `R2.plan` while historical journals without `started.details.stepId` continue reporting `R1.join`.
- `templates/product/AGENTS.protocol.md` — Update the two join-action references in the containment-probe section to state that the initial planning action requests the containment probe when verification is needed and omits it when a recent verified check is reused, while retaining the restart and configuration-change probe instructions and obeying all agent-facing language rules.

### Test files
- `test/shellGuard.test.ts` — Add focused unit tests for cache persistence, symlink/size/corruption fail-closed reads, `resolveReusedContainment` match/miss/expiry/version-source rules, and `ingestContainmentProbe` save-on-active (using coord-read version) and evict-on-failure behavior.
- `test/agentLifecycle.test.ts` — Add focused unit tests for `containmentCoverage` with reused records, live binding drift, completed-issue `binding: undefined`, fresh-probe precedence over reuse, and `containmentReuseInvalidated` surviving `sessionChanged`.
- `test/issueReport.test.ts` — Add focused unit tests verifying honest `"active, reused from issue 313"` rendering without warnings, live policy drift downgrade to `[WARN]`, completed-issue preservation, and fresh failed probe override.
- `test/machine.test.ts` — Update initial-state assertion to expect `"R2.plan"` from `initialCursors`, and add a backward-compatibility case proving an in-flight `"R1.join"` cursor still prepares `"R1.join"` and advances to `"R2.plan"`.
- `test/runLoop.inputs.test.ts` — Update containment-probe inclusion assertions for `R2.plan` without reuse, `R2.plan` omitted with `start.reusedContainment`, and `R2.plan` omitted after legacy `R1.join` acceptance.
- `test/runLoop.workflow.test.ts` — Update tests starting from `fixture()` / `safetyFixture()` initial state to reflect `R2.plan` as the opening step (ready-receipt handoff `R2.plan` -> `R4.implement` -> `R7.finalize`, simultaneous plan order preparation, phase logging `R2.plan` -> `R3.review`, disappear-without-completion, concurrent control).
- `test/runLoop.delivery.test.ts` — Update quiet-work completion test to submit a plan at `R2.plan` and assert the `R2.plan` containment journal/warning, plus a focused case verifying reused containment suppresses the warning and journals `reusedFromIssue`.
- `test/runLoop.runner.test.ts` — Update the owner-guidance cohort handoff test from `R2.plan` to `R3.review`, and add a focused `reportStartup()` assertion for `[OK] ... containment hook=active, reused from issue ...`.
- `test/ownerAttention.test.ts` — Update the two tests seeded from initial state to use a plan artifact stub and expect `"Round 2: writing plans"`.
- `test/analytics.test.ts` — Add a focused case verifying a journal with `started.details.stepId: "R2.plan"` reports `"R2.plan"` as the initial in-progress phase while keeping legacy `"R1.join"` fixtures intact.
- `test/state.test.ts` — Add focused assertions for `reusedContainment` schema validation, `initialCursors` starting at `R2.plan` / `gate-2-plans`, and `started` journal `details.stepId: "R2.plan"`.
- `test/cli.test.ts` — Update the interactive status assertion to expect `Active step: writing plans (R2.plan)`, and extend the containment-probe test to verify cross-issue cache write, reuse at `coord start` of a subsequent issue (omitting probe instructions and using coord-read version), and cache eviction after a failed probe.
- `test/integration.test.ts` — Update the end-to-end consensus integration flow to start directly at `R2.plan` without an `R1.join` round-trip.

## Exact file list to be created

None. All production changes fit cleanly into existing cohesive modules (`src/paths.ts`, `src/state.ts`, `src/steps.ts`, `src/agentLifecycle.ts`, `src/shellGuard.ts`, `src/runLoop.ts`, `src/issueReport.ts`, `src/cli.ts`, `src/analytics.ts`, `templates/product/AGENTS.protocol.md`), and all new test cases extend existing test files.

## Reuse and Scope

### Existing code, types, helpers, and fixtures reused
- `containmentPolicy(clone, vendor, tracked)` in `src/shellGuard.ts` already computes the exact guard fingerprint (`binding = sha256(GUARD_REVISION + sha256(shim) + raw hook config)` and `policyRevision`) and rejects missing, modified/unmanaged, or Git-tracked hook files. Reusing `policy.binding` directly guarantees that any change to `.coord/bin/git`, the vendor hook JSON, tracked status, or `GUARD_REVISION` invalidates cached results automatically.
- `updateAgentVersions(roster, runner, io)` in `src/cli.ts` and `start.agentVersions` in `src/state.ts` already collect and freeze coord's own CLI version reads for every agent at issue start (after `prepareAgentIssueBranches` and updates). Reusing `start.agentVersions` satisfies "Use the version coord read itself, not the one the agent reports" with zero extra subprocess invocations.
- `acquireExclusiveLock` and `atomicWriteJson` in `src/state.ts`, plus `containedPath` and `assertNoSymlink` in `src/paths.ts`, provide symlink-safe, locked, atomic `0o600` persistence for the cache file in `coord-runtime`.
- `containmentCoverage`, `recordContainmentEvidence`, and `mutateAgentLifecycle` in `src/agentLifecycle.ts` remain the single source of truth for containment evaluation and lifecycle mutations; extending `containmentCoverage` with an optional `reused` parameter keeps all 5 call sites consistent and backward compatible.
- `src/machine.ts`, `src/evidence.ts`, `src/orderScaffold.ts`, `src/protocol.ts`, `src/action.ts`, `src/agentLanguage.ts`, `src/doctor.ts`, `src/install.ts`, and `src/wipeIssue.ts` require no edits:
  - `src/machine.ts` already routes `R2.plan` across `solo`, `reviewed`, and `consensus`, and keeps `R1.join` in `stepsForProfile` so legacy in-flight issues continue uninterrupted.
  - `maybeLifecycleNudge` in `src/runLoop.ts` already authorizes initial delivery via `cursors.agents[agent]?.lastAcceptedActionId == null`, which works identically when the first action is `R2.plan`.
  - `src/install.ts` (`uninstall --wipe-runtime`) already removes the entire workspace runtime root, cleaning up the cache file automatically, while `src/wipeIssue.ts` removes only `issue-<n>` so the cache survives issue wipes.
  - `test/agentLanguage.test.ts` remains untouched and continues enforcing the agent-facing vocabulary rule on all rendered actions and `templates/product/AGENTS.protocol.md`.
- Existing lightweight test fixtures (`plainClone` in `test/support/plainClones.ts`, `fixture` and `safetyFixture` in `test/support/runLoopFixture.ts`, `makeTempDirectory` in `test/support/workspaceFixture.ts`) are reused everywhere; no new real Git repositories or heavy fixtures are added beyond the single existing real-repo case in `test/integration.test.ts`.

### Scope boundaries
- No new files, dependencies, CLI subcommands, or runtime format bumps (`RUNTIME_FORMAT_VERSION` stays `4`).
- No weakening of `recordContainmentProbe`, `guardShellRequest`, or fresh-probe corroboration rules (`hookDenial` + `hook-denied` + non-`"unknown"` `vendorVersion` remain required to earn a saved `"active"` cache entry).
- No changes to hook installation, sandbox profiles, or delivery/watchdog state machines.

## Tests

Every test case below fails before the change and passes after it, using the least expensive fixture (plain temp dirs / `plainClone` / stub `BareMirror` wherever real Git repos are unnecessary) and minimum iterations (1 probe/issue transition per scenario):

1. **`test/shellGuard.test.ts`** (pure filesystem + `plainClone` fixtures):
   - Cache write/read/evict: `ingestContainmentProbe` saves an entry to `containmentCachePath(coordRoot)` ONLY when `coverage.hook === "active"` and coord-read `start.agentVersions[agent]` is known, storing coord's version even when `--vendor-version` differs; refuses to save when `start.agentVersions[agent]` is `null`/`"unknown"`; evicts an existing good entry when a later probe yields `inactive` (`executed`/`shim-refused`) or `unverified` (`unknown`/uncorroborated).
   - `resolveReusedContainment`: matches exact coord-read version + live `containmentPolicy` binding within 7 days; rejects unknown/missing version, version mismatch, missing/tracked/changed guard or shim fingerprint, age > 7 days (boundary check at 7 days vs 7 days + 1s), future timestamp > 60s ahead, and symlinked/corrupt/oversized cache files (fail closed).
2. **`test/agentLifecycle.test.ts`** (pure in-memory unit tests):
   - `containmentCoverage` returns `{ hook: "active", shim, reusedFrom }` when `reused` matches `binding` (and when `binding` is `undefined` for completed runs), even with `sessionId: null` or a different session; returns `unverified` on binding mismatch; lets a current-session fresh probe override `reused` on both pass (no `reusedFrom`) and fail (`inactive`/`unverified`); keeps reuse invalidated across `sessionChanged` after a failed probe (`containmentReuseInvalidated`) until a fresh active probe clears it.
3. **`test/issueReport.test.ts`** (pure in-memory report rendering):
   - Renders `containment hook=active, reused from issue 313; shim=unverified` without `[WARN] runtime hook trust/activity not yet verified` or top-level `[WARN]` cue when live policy matches; downgrades to `unverified` + `[WARN]` when live policy drifts on an active issue; stays `[OK]` after completion; lets a fresh failed probe override reuse.
4. **`test/machine.test.ts` & `test/state.test.ts`** (pure unit tests):
   - `initialCursors` starts at `R2.plan` / `gate-2-plans`; `decide()` prepares `R2.plan` for all active participants immediately; legacy in-flight `R1.join` cursor still prepares `R1.join` and advances to `R2.plan`; `startStateSchema` validates `reusedContainment` (rejecting `"unknown"` version); `initializeOperationalState` records `stepId: "R2.plan"` on the `started` journal event.
5. **`test/analytics.test.ts`** (in-memory journal):
   - A journal whose `started` event carries `details.stepId: "R2.plan"` emits `phases: [{ name: "R2.plan", state: "in-progress", ... }]` before the first gate, while legacy journals without `stepId` still emit `R1.join`.
6. **`test/runLoop.inputs.test.ts`, `test/runLoop.workflow.test.ts`, `test/runLoop.delivery.test.ts`, `test/runLoop.runner.test.ts`, `test/ownerAttention.test.ts`** (lightweight `fixture` / `safetyFixture` + stub mirror):
   - `buildOrder` includes `CONTAINMENT_PROBE_NOTE` on `R2.plan` when not reused, omits it when `start.reusedContainment?.[agent]` is set, and omits it on `R2.plan` after legacy `R1.join` acceptance.
   - `reportStartup()` logs `[OK] <agent>: containment hook=active, reused from issue <n>` when reused and `[WARN]` when not reused.
   - `accept()` on `R2.plan` journals `containment-coverage` with `reusedFromIssue` and logs no warning when reused, and logs `WARNING` + clears cache when unverified/inactive.
   - Existing workflow, delivery, runner, and owner-attention suites updated to start directly at `R2.plan`.
7. **`test/cli.test.ts`** (system-tier CLI flow with stub process runner):
   - End-to-end two-issue CLI test: Issue 1 runs `git-guard` + `containment-probe` + `ingestContainmentProbe` -> saves coord-read version and binding to cache -> Issue 2 `coord start` freezes `reusedContainment` into `start.json` (with `issue: 1`), omits probe instructions from `R2.plan`, and `coord status` reports `active, reused from issue 1` without warnings; a subsequent failed probe evicts the cache so Issue 3 probes again.
8. **`test/integration.test.ts`** (e2e-tier consensus flow):
   - Full consensus workflow starts directly at `R2.plan` without an `R1.join` round-trip.

### Commands to run during implementation
- Fast modified tests (plus agent-language validation to verify protocol prose):
  `pnpm exec vitest run --config vitest.config.ts test/shellGuard.test.ts test/agentLifecycle.test.ts test/issueReport.test.ts test/machine.test.ts test/runLoop.inputs.test.ts test/runLoop.workflow.test.ts test/runLoop.delivery.test.ts test/runLoop.runner.test.ts test/ownerAttention.test.ts test/analytics.test.ts test/state.test.ts test/agentLanguage.test.ts`
- System modified tests:
  `pnpm exec vitest run --config vitest.system.config.ts test/cli.test.ts`
- E2E modified test:
  `pnpm exec vitest run --config vitest.e2e.config.ts test/integration.test.ts`
- Typecheck and lint:
  `pnpm typecheck && pnpm lint`

## Alternatives Rejected

1. **Removing `R1.join` completely from `WorkflowStepId`, `stepsForProfile`, and `src/state.ts` schemas**:
   - Rejected because any in-flight issue currently in `R1.join` during upgrade would fail schema parsing or abruptly abandon an active agent turn, and historical `coord analytics` / `coord status` reports on past issues would break. Starting new issues at `R2.plan` while keeping `R1.join` definitions intact eliminates the join round-trip for every new issue with zero backward-compatibility breakage.
2. **Storing failed probe results in the cache file alongside good results**:
   - Rejected because issue #326 explicitly specifies "Save only when the probe shows the guard hook is active" and "Probe again when unsure ... or a last probe that failed." Evicting the agent's cached good entry on any failed/unverified probe keeps the on-disk file strictly good-only while guaranteeing the next issue probes again.
3. **Comparing or saving the agent-reported `--vendor-version` instead of coord's `start.agentVersions`**:
   - Rejected both because issue #326 explicitly forbids it ("Use the version coord read itself, not the one the agent reports") and because agent-reported strings frequently differ in format from `<cli> --version` output, causing spurious misses or spoofable cache keys.
4. **Dynamically removing `CONTAINMENT_PROBE_NOTE` from `R2.plan` after an asynchronous probe arrives mid-step**:
   - Rejected because `rewriteOrderedAction` would mutate `action.md` and `actionDigest` mid-turn based on asynchronous lifecycle state. Freezing `reusedContainment` at issue start in `start.json` keeps action rendering deterministic while live `containmentCoverage` still reacts immediately to policy drift or fresh probe failures.
5. **Creating a separate containment-cache source module**:
   - Rejected to avoid unnecessary files: `src/shellGuard.ts` already owns `containmentPolicy`, `recordContainmentProbe`, and `ingestContainmentProbe`, so keeping the small cache helpers beside them preserves cohesion and keeps the file map minimal.

## Risks and Mitigations

- **Stale reuse after a failed probe followed by a mid-issue harness restart**:
  - *Risk*: `applyLifecycleObservation` clears `entry.containment` on `sessionChanged`. Without tracking invalidation, a failed probe in session 1 followed by a restart into session 2 could fall back to `start.reusedContainment`.
  - *Mitigation*: `recordContainmentEvidence` atomically sets `containmentReuseInvalidated: true` on any non-active probe and `applyLifecycleObservation` preserves that flag across `sessionChanged` until a fresh active probe clears it; `ingestContainmentProbe` also evicts the workspace cache entry immediately.
- **Symlink, corruption, or concurrent write hazards on the shared workspace cache file**:
  - *Risk*: Multiple agents completing probes concurrently could race on `containment-cache.json`, or a corrupted/symlinked file could crash startup or falsely grant reuse.
  - *Mitigation*: Reads fail closed to an empty cache after `assertNoSymlink`, size cap, and strict Zod parse; writes run only inside coordinator-owned code under `acquireExclusiveLock` + `atomicWriteJson` (`0o600`).
- **Mid-issue guard/shim tampering after a cache hit at start**:
  - *Risk*: If hooks or `.coord/bin/git` are modified, deleted, or tracked in Git after issue start, trusting `start.reusedContainment` blindly would hide broken containment.
  - *Mitigation*: Every live `containmentCoverage` check (`reportStartup`, `accept`, and non-completed `renderIssueReport`) re-reads live `containmentPolicy(agent.root, agent.id)?.binding ?? null` and immediately degrades to `unverified` + `[WARN]` if the binding no longer matches `reused.binding`.
- **Analytics misreporting initial phase for new vs. historical issues**:
  - *Risk*: Hardcoding `"R1.join"` in `derivePhases` would mislabel new in-progress `R2.plan` runs; changing the default blindly to `"R2.plan"` would corrupt historical format 2/3/4 journals.
  - *Mitigation*: `initializeOperationalState` records `stepId: "R2.plan"` on the `started` journal event, and `derivePhases` uses `started.details.stepId ?? "R1.join"`.
- **Agent-facing language regression in updated protocol prose**:
  - *Risk*: Updating `templates/product/AGENTS.protocol.md` could accidentally introduce banned internal vocabulary (`R1`, `R2`, `step`, `phase`, `gate`, `join artifact`).
  - *Mitigation*: Keep prose strictly in action-oriented language and run the existing agent-language test suite to verify zero violations across all rendered actions and protocol templates.

## Conclusion

Folding `R1.join` into `R2.plan` for new issues eliminates an entire multi-agent commit/push/verification round-trip while preserving backward compatibility for legacy in-flight issues and historical journals. Persisting verified active containment results in a coordinator-owned, locked, symlink-safe cache file in `coord-runtime` — keyed by coord's own CLI version read and `containmentPolicy` fingerprint with a 7-day expiry and immediate eviction on any failed probe — removes redundant per-issue probe turns whenever agent version and guard policy are unchanged, while honestly reporting `"active, reused from issue <n>"` across startup logs, status output, and journal events without spurious warnings.
