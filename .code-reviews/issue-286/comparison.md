# Issue 286 — Protecting product-owned agent files

## Comparison

I recommend **Codex**. Its design distinguishes ownership of a file from ownership of entries inside it, checks the destination tree before a branch change, and explains how to adopt an old install without treating a lost ownership record as a fresh grant. I authored that candidate. The comparisons below use the same preservation and recovery cases for all three.

| Candidate | Bound implementation | Strongest contribution |
| --- | --- | --- |
| Codex | `8398510147bec7df22d85820f251c951990d272d` | Separates clean transitions, local edits and legacy repair. Requires exact reconstruction and explains what to preserve when proof fails. |
| Claude | `8880f12e48791fe33b922d4eda1a5ebed021170d` | Concise owner guidance, an explicit post-merge ownership regression and a rollout precaution for legacy scripts. |
| Antigravity | `77c2bc8c22e2d90e61679d08c48419b3d3b1e109` | Detailed writer inventory, per-file responsibilities, capability checks and separate clean and dirty fixtures. |

**Scope and reuse.** All three add only `docs/issue-286-agent-files-plan.md` outside the reported coordination evidence. That durable document is justified because issue cleanup removes the working plans. None changes code, hooks, dependencies, scheduling or test files. All keep action delivery, ready receipts, Git enforcement and local handler merging where safe. Each puts the complete protocol beside the action, warns about skipped tracked integrations, separates reading a task from releasing a hold and defers unverified vendor integrations. All propose extending existing suites. The differences below affect what a later implementer would build.

### Findings

1. **Claude — `docs/issue-286-agent-files-plan.md:197-199`, lines 412–417.** Cleanup must preserve the owner's original empty containers. Recording *only* whether coord created the file cannot distinguish owner-created `{}` from `{"hooks":{}}`. The existing merger produces the same Codex hooks from both inputs, and cleanup prunes the empty hooks key (`src/agentHookSync.ts:130-156`, lines 255–258). Keeping the file still loses one owner's structure. Round-trip both inputs separately through refresh and uninstall, asserting the original keys. Antigravity line 86 states the desired result but leaves the distinction implicit. Codex lines 64–68 explicitly retain container creation information.

2. **Antigravity — `docs/issue-286-agent-files-plan.md:131`, lines 159–168 and 207.** Migration needs actual stage-zero object and mode equality with HEAD. The two listed name-only reads cannot supply `indexMatchesHead`. An owner can stage different content at the same spelling while the working file still holds the exact legacy render. A name match would admit the repair and a checkout from HEAD could erase the staged version. Test that state and a staged mode-only change, preserving the original index in both. Claude requires equality without prescribing its implementation. Codex line 59 explicitly checks stage, blob and mode.

3. **Antigravity — `docs/issue-286-agent-files-plan.md:142`, lines 271–274.** Preserving unidentified mailbox entries must still allow bounded progress. The existing reader reopens the directory and counts the first 128 entries every pass (`src/verificationLog.ts:90-96`). With 128 retained foreign files first in stable enumeration order, a valid record after them can wait forever. The existing test actually expects invalid files to disappear (`test/runLoop.test.ts:4188-4202`). Extend that fixture with a valid trailing record and require eventual single ingestion while preserving foreign files. Claude lines 271–273 address progress but exempt skipped entries from the limit, risking unbounded traversal. Codex lines 109 and 169 require both properties.

4. **Claude — `docs/issue-286-agent-files-plan.md:244-251`, lines 452–457.** Any future global dispatcher must reject conflicting workspace identities before a callback. Saying that the environment cannot override the payload still permits proceeding on the payload alone. With two registered clones and a stale inherited clone, this can record a session in spite of the conflict. The current receiver prefers an explicit clone (`src/agentEvent.ts:271-278`). Test conflicting environment and stdin with zero callbacks or injections, as Antigravity line 270 and Codex line 183 require. This matters only if the optional channel ships.

### Selection and follow-up

Codex lines 92–107 and 163–170 connect ownership checks to executable scenarios, including a second install, later owner edits and publication failure. Its file map is less granular than Antigravity's, and its rollout discussion could use Claude's explicit post-merge regeneration test (lines 404–405) and advice to ship standalone-script protection with the first release (lines 377–378). Both are useful refinements within the existing map. Claude also correctly locates the mailbox fixture in the run-loop suite, avoiding a duplicate runner test. I would keep the Codex design and use those refinements when implementing it.

I verified each exported worktree HEAD and document blob against its pin and used the coordinator's changed-path lists. The action supplied no candidate verification reports. This is a design review, with no new product-suite or live vendor results claimed.
