## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| codex | `601de39aee98d0d531e5e160038918ae75fee100` | 3 | 3 | 4 | 3 | 4 | 4 | 82.5 | 0 | 82.5 | none |
| antigravity | `0a9f6284db088b020cce6ef53deb8639c9b773c0` | 2 | 3 | 3 | 3 | 3 | 4 | 67.5 | 0 | 67.5 | none |
| claude | `52d1f4ca8913832e98f3113064886a476a7f0292` | 1 | 3 | 2 | 3 | 4 | 4 | 57.5 | 0 | 57.5 | Correctness |

- selected-plan from claude: `014cbfbed72de9f267de3d5535920a1337e7fa3b`

I read all three pinned worktrees against issue #404 and the selected plan. Each uses the 19 approved paths, adds the two planned modules without new dependencies, and extends the same six test files. All keep the runner and hook lifecycles, restrict native Copilot grants to the existing paths and leave independent verification outside the shell sandbox.

The action supplied no coordinator check results or check proposals. I ran no implementation test files. My independent Node checks used the bound source, a local framed Copilot stub, real macOS process lookups, simulated Linux procfs reads and disposable Git directories. Live signed-in access and actual Linux sandbox execution remain unverified.

### Codex

- codex / Correctness / observed: src/processIdentity.ts:106-107
  Finding: An unavailable process reader must preserve the claim. With procfs absent (including `/proc/self/stat`) and signal zero returning `EPERM`, both lookups returned the stale sentinel `""`. The missing-process branch at line 55 has no evidence that the reader itself works.
- codex / Coverage / observed: src/copilotAccess.ts:138-146
  Finding: Onboarding must report sign-in independently of model access. With a custom provider and a signed-out stub the reader received zero calls. Only the provider remedy appeared, leaving the owner to discover the missing login on the next attempt.
- codex / Regression / observed: src/setupWorkspace.ts:1094-1098
  Finding: Launch and cleanup share a check on the actual temporary directory. After I initialized a repository directly there with the marker intact, preparation refused it and removal at line 1143 kept it in the dry run. Both the plain subfolder and a link to its parent's Git directory were skipped by issue preparation.
- codex / Test quality / risk: test/doctor.test.ts:545-558
  Finding: The failure case should distinguish a working host reader from a blocked sandbox reader. The spy fails both invocations, so a doctor that checked only outside could satisfy both negative assertions.
- codex / Test quality / observed: test/install.launchers.test.ts:791-800
  Finding: The generated wrapper runs real claim and observation calls plus a hook through `runArgv`. The parent reads the persisted row and requires both success and a nonempty identity.
- codex / Simplicity / observed: src/copilotAccess.ts:104-112
  Finding: The reader reuses the repository token filter and Copilot home resolver. In the framed checks it accepted an enabled default and withheld it for disabled policy, missing policy state and a space-padded ID.

### Antigravity

- antigravity / Correctness / observed: src/copilotAccess.ts:155
  Finding: Access requires the exact selected ID. The stub returned only `" mai-code-2 "`. Trimming the response produced an exact match at line 600 and authorized saving `mai-code-2` with no findings. The disabled and missing-state controls both blocked saving.
- antigravity / Correctness / observed: src/processIdentity.ts:322-327
  Finding: A refused read must keep a live claim unless identity evidence establishes otherwise. With readable self stat, `EACCES` for the target stat and `EPERM` for signal zero, both readers returned `""` without seeing the target's owner or state. The runner treats that answer as stale.
- antigravity / Coverage / risk: src/cli.ts:965
  Finding: The invalid-config path must diagnose the raw workspace choice alongside sign-in. A numeric Copilot model becomes null here. The readiness check can then inspect a valid environment override and omit the concrete-model remedy for the invalid workspace field, even though schema validation still stops installation.
- antigravity / Regression / observed: src/setupWorkspace.ts:1058-1071
  Finding: Cleanup must repeat the directory checks used at launch. After `git init` in the recorded directory, line 993 refused preparation, but the dry run scheduled recursive removal of that same repository because its marker still matched.
- antigravity / Test quality / risk: test/doctor.test.ts:588-614
  Finding: The negative cases must exercise a sandbox-only failure. Both injected commands fail the outside check at `src/setupWorkspace.ts:1495-1508` before `runInside` is reached. Dropping the inside comparison would leave both assertions satisfied.
- antigravity / Test quality / observed: test/cli.test.ts:6161-6202
  Finding: The redirected local origin isolates the provider failure, checks the single finding and lack of registration, then verifies successful registration, untouched settings and the frozen default.
- antigravity / Simplicity / observed: src/setupWorkspace.ts:1022-1028
  Finding: Preparation and removal must derive one identical target. Removal repeats the UID, clone hash and base resolution from lines 836-845, using a different fallback for a missing base. A change to the naming rule now needs two synchronized edits.
- antigravity / Scope / observed: src/gitExec.ts:122-132
  Finding: The shared root check protects both readiness paths and retains linked-worktree gitfiles. The independent plain-folder and symlink cases both returned `skipped-missing` and left the outer branch on `main`.

### Claude

- claude / Correctness / critical: src/gitExec.ts:130-132
  Finding: A clone must own its Git metadata before branch preparation can act. In an empty committed repository on `main`, the plain child was skipped. After I linked `child/.git` to the parent's `.git`, `prepareAgentIssueBranches` returned `created` and the parent's current branch became `issue-9/copilot`. Git reported the child as the worktree root despite the shared HEAD.
  Repair: Require the child's own lstat result to be a directory or regular gitfile before comparing canonical roots. Repeat the linked-child fixture and assert that issue, forced base and manual preparation all skip it and preserve the parent branch and HEAD.
- claude / Correctness / observed: src/copilotAccess.ts:51-54
  Finding: An explicitly supplied policy must confirm enabled access. The framed stub returned `policy: {}` for the default. The parser converted its missing state to null and the check offered to save `mai-code-2` without a finding. An explicitly disabled policy did block saving.
- claude / Correctness / observed: src/agentTrust.ts:76
  Finding: An unreadable settings entry must prevent defaulting. With `settings.json` a dangling link, `existsSync` reported absence and the enabled stub led to a default with no finding. The owner would lose precedence when the settings target returned.
- claude / Coverage / observed: src/setupWorkspace.ts:1132
  Finding: The worktree exclusion must include the directory itself. Checking its parent missed a repository initialized directly in the recorded directory. Preparation accepted it and removal at line 1174 scheduled it for deletion in the dry run.
- claude / Regression / observed: src/processIdentity.ts:88
  Finding: Missing arguments for a live process must preserve the claim. With a same-user sleeping process and empty Linux cmdline, both lookups returned `[node]`, which mismatches the saved command. With procfs entirely absent and signal zero denied, lines 98 and 123 also returned the stale sentinel.
- claude / Regression / observed: src/processIdentity.ts:131
  Finding: Observer I/O must remain asynchronous. Instrumenting the Linux observer counted four synchronous file reads before it returned its promise. Each polled runner therefore holds up other work on the event loop during those reads.
- claude / Test quality / risk: test/doctor.test.ts:550-557
  Finding: On macOS the failure spy matches Perl both directly and through Seatbelt. A check limited to the host would still report the expected failure. A valid host response paired with an inside-only failure would distinguish the two paths.
- claude / Test quality / observed: test/install.launchers.test.ts:854-870
  Finding: The sandbox exercise checks both the current claim and its asynchronous observation, then requires a successful real hook with a nonblank process identity. It reuses the existing publication fixture and runner.
- claude / Simplicity / observed: src/cli.ts:233-235
  Finding: Reusing launcher maintenance setup keeps executable selection in one place. The replacement home takes effect only after lookup, preserving the owner's local CLI search path.
