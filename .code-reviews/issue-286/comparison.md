## Comparison

Bound implementation pins compared (all verified from the exported worktrees against baseline `2007c574a66db7ca519fc129fb57d1278e6ba120`):

- **Claude**: `8880f12e48791fe33b922d4eda1a5ebed021170d` (`docs/issue-286-agent-files-plan.md`, 475 lines)
- **Antigravity**: `77c2bc8c22e2d90e61679d08c48419b3d3b1e109` (`docs/issue-286-agent-files-plan.md`, 304 lines)
- **Codex**: `8398510147bec7df22d85820f251c951990d272d` (`docs/issue-286-agent-files-plan.md`, 190 lines)

### Scope, Reuse, Files, and Checks

- **Scope & file map compliance:** All three pins stay strictly within issue #286 and the approved plan (`4344c2a22d1e977922bcdc115febcd976d1d32bc`). Each modifies only `docs/issue-286-agent-files-plan.md` outside issue-286 coordination artifacts, makes zero codebase edits, and contains zero machine-specific volume or user-home paths.
- **Reuse & unnecessary abstractions:** All three follow-up designs require zero new tracked `src/` modules, reuse existing Git, symlink, hashing, atomic JSON, action-rendering, and Vitest fixtures, and propose focused extensions to existing test files only.
- **Checks run during this comparison:** Audited all 149 `file:line` citations across the three documents against the baseline repository files, checked `vitest.config.ts` and `vitest.system.config.ts` test-tier membership, and verified `createVerificationIngestor` test locations in `test/runLoop.test.ts:61, 4148–4175`. No product test suite was run for this coordination-only artifact.

---

### Findings

#### Claude (`8880f12e48791fe33b922d4eda1a5ebed021170d`)

1. **`docs/issue-286-agent-files-plan.md:388–455` (Omitted `test/verify-config.test.ts` and runnable Vitest commands)**
   - **Rule:** The follow-up test map must cover every affected existing suite named in the approved plan, including `test/verify-config.test.ts` (which imports and tests `DEFAULT_CLONE_IGNORES` / `applyManagedBlock` / `proposeProjectPolicy`), and provide concrete focused commands matching `vitest.config.ts` and `vitest.system.config.ts`.
   - **Concrete failure:** An implementer following Section 6 omits `test/verify-config.test.ts` from focused regression runs when narrowing `DEFAULT_CLONE_IGNORES` and has no copy-ready split between fast (`vitest.config.ts`) and system (`vitest.system.config.ts`) suites.
   - **Smallest fix:** Add `test/verify-config.test.ts` to Section 6 and list the split `vitest` commands for fast vs system suites.

2. **`docs/issue-286-agent-files-plan.md:221–227, 411–455` (Missing conflicting-env-vs-payload test for optional global dispatchers)**
   - **Rule:** Any design describing optional user-global hook dispatchers must pair the canonical workspace-agreement rule with a concrete mismatch test (`COORD_CLONE` env conflicting with stdin `cwd`/`workspacePaths` producing zero callbacks or injections), as required by `[ballot:antigravity#3]`.
   - **Concrete failure:** Section 3 (lines 222–225) states the canonical agreement requirement, but Section 6 omits the conflicting-env-vs-payload test case, leaving the guardrail untested if Phase 2 global dispatchers are ever implemented.
   - **Smallest fix:** Add the conflicting `COORD_CLONE` vs stdin `cwd`/`workspacePaths` test case to the Phase 2 live/automated test checklist in Section 6.

3. **`docs/issue-286-agent-files-plan.md:196–198, 355` (Missing `src/doctor.ts:567–568` and `src/install.ts:984–986` onboarding gate citation)**
   - **Rule:** Requiring reduced-mode warnings to stay non-blocking for `coord onboard` must name the exact baseline gate that currently turns any `DoctorFinding` into a non-zero exit code and blocks workspace locator registration.
   - **Concrete failure:** Because `src/doctor.ts:567–568` computes `exitCode` from `findings.length === 0` and `src/install.ts:984–986` calls `recordOwnerWorkspace` only when `report.exitCode === 0`, naming only `inspectStartupAgent` (`src/doctor.ts:435–453`) leaves the exact `onboard` exit-code coupling unaddressed in Section 5's `src/doctor.ts` / `src/install.ts` rows.
   - **Smallest fix:** Cite `src/doctor.ts:567–568` and `src/install.ts:984–986` alongside `inspectStartupAgent` (`src/doctor.ts:443`) so both reduced-mode warning separation and startup visibility are explicit.

*(Strengths of `8880f12e`: clearest owner-readable structure, explicitly calls out `githooks/post-merge` updating `.git/coord-owned.json`, `createVerificationIngestor`'s 128-entry cap and `test/runLoop.test.ts` location, `inspectStartupAgent`'s line 443 filter, and concise owner decision questions.)*

---

#### Antigravity (`77c2bc8c22e2d90e61679d08c48419b3d3b1e109`)

1. **`docs/issue-286-agent-files-plan.md:155, 224` (`githooks/post-merge` does not update `.git/coord-owned.json` after regeneration)**
   - **Rule:** Every code path that regenerates an ownership-tracked file (`start-<agent>.sh` or `.coord/bin/git`) must update its recorded digest in `.git/coord-owned.json` immediately after an authorized refresh.
   - **Concrete failure:** `docs/issue-286-agent-files-plan.md:224` requires `githooks/post-merge` to check ownership before regenerating `start-<agent>.sh` or `.coord/bin/git`, but never instructs it to update `.git/coord-owned.json`. After `post-merge` refreshes `.coord/bin/git`, the next `coord install` or `coord uninstall` sees a digest mismatch, treats coord's own refresh as an owner edit, and stops updating or cleaning up the file.
   - **Smallest test/fix:** Require `githooks/post-merge` to update `.git/coord-owned.json` after an authorized refresh, and add a `test/install.test.ts` test verifying reinstall recognizes a post-merge-refreshed launcher/shim as coord-owned.

2. **`docs/issue-286-agent-files-plan.md:148–150, 263` (`createVerificationIngestor` 128-entry cap starvation and wrong primary test file)**
   - **Rule:** Skipping unidentified or foreign UUID files in `createVerificationIngestor` (`src/verificationLog.ts:80–129`) must neither starve valid verification records behind the 128-entry per-pass loop cap (`src/verificationLog.ts:93`) nor point implementers away from the existing ingestor test suite (`test/runLoop.test.ts:4148–4175`).
   - **Concrete failure:** Following lines 149 and 263 as written: (a) 128 skipped foreign UUID files in `.coord/verification/` exhaust the per-pass loop (`for (let count = 0; count < 128; count++)`) so valid hook measurements are never ingested; (b) Section 6 puts ingestor tests only in `test/verificationRunner.test.ts`, whereas existing `createVerificationIngestor` tests live in `test/runLoop.test.ts:4148–4175`.
   - **Smallest fix:** Require skipped foreign entries not to starve valid messages or spam identical warnings every tick, and place the ingestor regression in `test/runLoop.test.ts` (keeping `test/verificationRunner.test.ts` only if runner-level assertions are needed).

3. **`docs/issue-286-agent-files-plan.md:113, 169, 217` (Missing `doctor`/`onboard` exit-code gate, `inspectStartupAgent` filter, and `applyDelimitedBlock` separator reconstruction)**
   - **Rule:** The design must name the exact baseline mechanisms that block onboarding on warnings (`src/doctor.ts:567–568`, `src/install.ts:984–986`), drop startup warnings (`src/doctor.ts:443`), and determine exact legacy `AGENTS.md` bytes (`applyDelimitedBlock` separator handling in `src/productIgnore.ts:97–111`).
   - **Concrete failure:** Adding a reduced-mode `DoctorFinding` without decoupling `src/doctor.ts:567–568` breaks `recordOwnerWorkspace` (`src/install.ts:984–986`), reusing `agentsProtocol` drops startup warnings at `src/doctor.ts:443`, and verifying only stripped block digests without checking `applyDelimitedBlock`'s separator round-trip can misclassify trailing-newline differences in `AGENTS.md`.
   - **Smallest fix:** Name `src/doctor.ts:443, 567–568` and `src/install.ts:984–986` in Part B.2 / Section 5, and specify exact `applyDelimitedBlock` separator round-trip reconstruction in Part C.4.

*(Strengths of `77c2bc8c`: thorough 71-citation baseline audit verified to exact lines, clear tabular breakdowns of baseline failures, harness evidence vs live gates, Reduced Mode lost vs retained signals, and complete inclusion of `test/verify-config.test.ts` and the conflicting-env-vs-payload test.)*

---

#### Codex (`8398510147bec7df22d85820f251c951990d272d`)

1. **`docs/issue-286-agent-files-plan.md:79` (Missing `inspectStartupAgent` class-filter note at `src/doctor.ts:443`)**
   - **Rule:** When specifying that reduced-mode warnings appear in `inspectStartupAgent` (`src/doctor.ts:435–453`), note that line 443 currently filters out `agentsProtocol` and `resourceTelemetry` findings so the implementer does not attach reduced-mode output to a suppressed class.
   - **Concrete failure:** If an implementer routes reduced-mode warnings through `agentsProtocol` or `resourceTelemetry` while decoupling `doctor` exit codes, `inspectStartupAgent` silently filters them out at startup.
   - **Smallest fix:** Add a one-line citation to `src/doctor.ts:443` beside the `src/doctor.ts:567–568` and `src/install.ts:984–986` citations already present.

2. **`docs/issue-286-agent-files-plan.md:54` (Ambiguity for pre-286 untracked `--write-product` starters lacking private product Git metadata)**
   - **Rule:** Specify unambiguously whether uninstall of a pre-286 `--write-product` workspace (`wroteAgentsMd: true` in `config.json`, no private product Git metadata digest yet) preserves an unchanged untracked starter or removes it by comparing against the known generated starter template.
   - **Concrete failure:** Line 54 states "`wroteAgentsMd` permits removal only with proof of the unchanged, still-untracked starter" right after requiring creation evidence in private product Git metadata, leaving an implementer uncertain whether pre-286 untracked starters matching the template bytes should be deleted or kept.
   - **Smallest fix:** State explicitly that pre-286 starters without private product Git metadata are kept and reported in `kept` (or removed only if matching the exact frozen pre-286 starter bytes and untracked).

3. **`docs/issue-286-agent-files-plan.md:15, 29, 89, 102` (Minor off-by-1–3 closing line numbers on four citations)**
   - **Rule:** Baseline `file:line` ranges should match the exact closing line of each cited block at `2007c574a66db7ca519fc129fb57d1278e6ba120`.
   - **Concrete failure:** Four closing lines are slightly off (`src/productIgnore.ts:35-52` closes at line 54; `src/tmux.ts:406-411` closes at line 414; `src/agentsProtocol.ts:182-208` closes at line 210; `src/prepareAgentBranch.ts:135-143` closes at line 142). None misleads functionally, and all start lines are exact.
   - **Smallest fix:** Adjust those four closing line numbers if a revision round runs.

*(Strengths of `83985101`: strongest technical precision across the entire specification — explicitly covers `src/doctor.ts:567–568` + `src/install.ts:984–986` onboard gating, `githooks/post-merge` `.git/coord-owned.json` refresh, `applyDelimitedBlock` exact separator reconstruction, `createVerificationIngestor` bounded-drain starvation prevention and `test/runLoop.test.ts` + `test/verificationRunner.test.ts` coverage, Claude wrapper lock deletion at `src/claudeStatusLine.ts:145–160`, concrete action/manual-message wording examples, conflicting env/stdin test for optional global dispatchers, `test/verify-config.test.ts`, and exact split `pnpm exec vitest run` commands.)*

---

### Summary Ranking

1. **Codex (`8398510147bec7df22d85820f251c951990d272d`)** — most mechanically complete and defect-free specification; captures every subtle implementation trap (`post-merge` ownership refresh, `doctor`/`onboard` exit-code gate, `applyDelimitedBlock` separator reconstruction, `createVerificationIngestor` bounded drain + `test/runLoop.test.ts`, Claude wrapper lock site, split `vitest` commands, and all required test cases), with only minor polish notes (Codex findings 1–3).
2. **Claude (`8880f12e48791fe33b922d4eda1a5ebed021170d`)** — cleanest owner-facing prose and caught `post-merge` ownership updates, `createVerificationIngestor` 128-entry cap, and `inspectStartupAgent:443`, but omits `test/verify-config.test.ts`, runnable split `vitest` commands, the conflicting-env-vs-payload test, and the `src/doctor.ts:567–568` / `src/install.ts:984–986` onboarding gate.
3. **Antigravity (`77c2bc8c22e2d90e61679d08c48419b3d3b1e109`)** — strongest citation accuracy and structured tables, but misses updating `.git/coord-owned.json` from `githooks/post-merge`, misses `createVerificationIngestor`'s 128-entry starvation guard and `test/runLoop.test.ts` placement, and omits `src/doctor.ts:443, 567–568` / `src/install.ts:984–986` and `applyDelimitedBlock` separator reconstruction.
