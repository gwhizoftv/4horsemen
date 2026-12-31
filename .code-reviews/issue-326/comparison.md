## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `53f43b095500766707e1865b0844b16b1c0ea78c` | 2 | 4 | 3 | 3 | 4 | 4 | 75 | 0 | 75 | none |
| antigravity | `4a9868002a530790d32a605a47d764746a5ba1c3` | 3 | 4 | 3 | 3 | 3 | 4 | 81.25 | 0 | 81.25 | none |
| codex | `91581602e9351cf8c846ceaed85e9a013917cd68` | 2 | 4 | 4 | 4 | 4 | 4 | 82.5 | 0 | 82.5 | none |

- selected-plan from claude: `277a3a38ce0d6ed5b9499c4ae7f768d75e954fbe`

**Shared behavior and evidence**

I reviewed the three pinned trees against issue #326 and the selected plan. The action lists no coordinator check results or check proposals. I read the tests and ran independent Node checks against the pinned source in temporary folders. I did not run candidate suites or measure elapsed startup time.

All three start at `R2.plan`, retain the legacy join and preserve the existing delivery and gate machinery. In each tree I rendered a new plan without a saved result, a plan with a match, a legacy join and a plan after that join. The probe command appeared once, zero times, once and zero times respectively. Removing execute permission after the snapshot left the matching plan byte-identical. Each implementation records the opening step for analytics and falls back to `R1.join` for older journals.

All three keep product edits within the 24 approved paths. They reuse the existing probe note, lifecycle evidence, journal, exclusive lock, atomic writer and test fixtures. Each adds focused cases to existing files and reduces the legacy handoff loops to two ticks. There are no new repository files or dependencies for the feature. The findings below affect advisory evidence, probe selection and warnings. The checks found no case where the coordinator accepted an invalid submission or blocked the workflow.

**Claude**

- claude / Correctness / observed: src/shellGuard.ts:29-34
  Finding: Reuse requires a shim the coordinator can execute. With a matching record for mode 0755, changing the owner’s shim to 0641 made `accessSync(X_OK)` fail. The remaining other-execute bit kept the fingerprint unchanged and `reusableGuards` still returned a hit. The opening action skips the check even though the guard cannot launch the shim.
- claude / Correctness / observed: src/shellGuard.ts:410-419
  Finding: Only a probe accepted by the lifecycle update may change the saved record. I delivered session B’s startup during the shim read for A’s corroborated report. The locked identity check at `src/agentLifecycle.ts:342` discarded A’s report. Ingestion still journaled A as unverified and deleted the earlier success, forcing a needless probe next issue.
- claude / Regression / observed: src/shellGuard.ts:41-58
  Finding: Updating one agent must preserve the other agents’ records. With a valid peer record in a mode 000 file and a writable parent, the read returned EACCES. A confirmed Codex probe then replaced the file with just Codex because the reader treated the error as an empty map. Restoring access could no longer recover the peer’s result.
- claude / Test quality / risk: test/runLoop.delivery.test.ts:445-464
  Finding: Acceptance must journal the reused record and suppress the warning for a matching first session. Every handoff here expects unverified coverage. Dropping the saved argument at `src/runLoop.ts:2996` would leave these assertions intact while producing a false warning on a verified plan. The startup and status tests exercise different callers.
- claude / Coverage / observed: test/cli.test.ts:1955-1975
  Finding: The two-issue case checks that the agent command leaves the owner file absent, a stale completion mailbox blocks startup, and the next clean start freezes the coordinator’s version, binding and original denial time. The shared first-action predicate at `src/runLoop.ts:1065` keeps probe selection and acceptance aligned.

**Antigravity**

- antigravity / Correctness / observed: src/shellGuard.ts:471-479
  Finding: Discarded reports must have no cache or journal effect. Switching from A to B during the shim read left B with no probe, as required by `src/agentLifecycle.ts:356`. Ingestion evaluated B’s empty coverage as A’s failure, logged A as unverified and removed an otherwise reusable record.
- antigravity / Regression / observed: src/shellGuard.ts:61-65
  Finding: An unchanged executable shim should preserve corroborated coverage when an issue resumes across an upgrade. Inserting the new exec field changes even the normal executable fingerprint. I checked the old formula against this run’s stored binding and passed a matching legacy denial and probe to `containmentCoverage`. With identical files, the result changed from active to unverified. An agent that already joined receives no new probe on its plan.
- antigravity / Regression / observed: src/shellGuard.ts:77-80
  Finding: A read failure must preserve unrelated records during an update. With a valid peer record in a mode 000 file and a writable parent, EACCES became an empty map. The success write at lines 103-107 then replaced the peer with Codex alone.
- antigravity / Test quality / observed: test/shellGuard.test.ts:199-203
  Finding: The oversized fixture must isolate the 16 KiB limit. Its extra `pad` key failed strict parsing at `src/shellGuard.ts:32-37` even without a size check. Removing the byte limit would still satisfy this assertion. Trailing whitespace on valid JSON would isolate size.
- antigravity / Test quality / risk: test/runLoop.delivery.test.ts:445-464
  Finding: The handoffs should distinguish reused acceptance from missing coverage. All assert an unverified warning. Omitting the record at `src/runLoop.ts:3006` could lose the source issue at acceptance without affecting these checks.
- antigravity / Simplicity / risk: src/runLoop.ts:1079-1083
  Finding: Planning and acceptance need the same per-agent definition of a first action. The accepted-join search is repeated at lines 2998-2999. A change to only one copy could suppress the probe but still repeat the acceptance warning after a legacy join.
- antigravity / Coverage / observed: test/issueReport.test.ts:287-312
  Finding: The live status case checks both summary and agent warnings before a session, after a matching first session, after policy drift and after completion. The implementation also prints the verification date and version alongside the source issue at `src/issueReport.ts:374-376`.

**Codex**

- codex / Correctness / observed: src/shellGuard.ts:81
  Finding: An accepted failed probe must invalidate a prior success even after clock rollback. I seeded a matching record dated 30 seconds ahead of the check. It correctly missed at first. Ingestion accepted an executed command as inactive, but the timestamp comparison returned before deleting the record when called from line 433. At 31 seconds the old record matched again, so the next issue could skip the probe and claim active coverage after failure.
- codex / Regression / observed: src/shellGuard.ts:424-427
  Finding: The session and probe timestamp are checked again after the locked lifecycle update. Switching sessions during the same shim read preserved the prior record and emitted no stale event. The unreadable-file check also preserved the peer and recorded the current live result. The executable fingerprint retained legacy coverage and changed when owner execution failed.
- codex / Test quality / observed: test/runLoop.delivery.test.ts:447-468
  Finding: One existing handoff supplies a matching guard through the shared fixture. The assertions require a single action-specific coverage event with the reused record, an unverified shim and no warning. The other handoffs still require the warning. The size case at `test/shellGuard.test.ts:137-141` pads valid JSON with whitespace.
- codex / Simplicity / observed: src/runLoop.ts:1064-1066
  Finding: One predicate handles legacy joins and opening plans in both order construction and acceptance. The saved map and frozen snapshot share the schema at `src/state.ts:540`, and the existing startup, status and delivery fixtures share the guard setup at `test/support/runLoopFixture.ts:36-47`.
