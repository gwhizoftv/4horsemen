## Findings

### Antigravity — `e2cf239e6fab02a93145c03d2429e6339921fda2`

1. **Branch preparation, line 16.** The plan groups the missing-baseline and offline cases with tests that never access origin. A smaller fixture must still reach each assertion under the original transport conditions. In `test/prepareAgentBranch.test.ts:620–628`, the default local repository has no origin, so removing it fails before the fallback is exercised. At line 148 the missing SHA makes `src/prepareAgentBranch.ts:43–53` fetch from origin. A failed fetch can produce the same expected error as a successful fetch that lacks the requested commit. Keep the reachable origin at 148. For the offline case, start without origin and omit the removal, or keep its original setup.

2. **Audit totals, lines 30 and 41–43.** Count actual allocations per expanded case and reconcile each subtotal with the migration list. The stated 24 repository reductions add up to 25 in the plan's own breakdown. The 27 doctor remotes miss three allocations. There are 27 declarations, two extra parameter rows at `test/doctor.test.ts:76,344` and a second install at 174, giving 30 setups including the separate vendor case at 233. Likewise, 30 textual `seedClone()` calls run 32 times after expanding the three rows at line 181. Publishing the proposed totals would misstate both the baseline and the savings. Recount after correcting the origin cases and separate new test costs from reductions.

3. **Helper tests, lines 68–73.** Each extra repository should cover behavior absent from existing tests. A new full-product check creates another bare origin and push just to prove main was published. `test/install.clones.test.ts:50–67,142–151` already clones from that origin and compares its main tip with the seeded clone. Reuse these controls and check the cheaper tiers in the migrated cases.

### Claude — `712f75dc1f07db6e849b4cb544ee042d582642cc`

4. **Audit and file list, lines 3–7 and 106–120.** The inventory must identify every creating case and distinguish early exits from real transport. The blanket Keep rows leave five bootstrap failures building and pushing sources even though `test/bootstrap.test.ts:142–168` exits during tool checks before `scripts/bootstrap.sh:124` clones. The partial Node pin case at `test/verificationRunner.test.ts:207–237` still builds history and a mirror for filesystem and command lookup. Split those rows, include the missing files in the map and prioritize reductions using suite costs.

5. **Approved paths, lines 69, 119 and 194.** The extracted scope must match the intended edits. Running `extractApprovedPaths` on this pin also authorizes the entire test support directory, the integration suite and a stray root path named install.setup. The directory match in `src/evidence.ts:455–460` would allow edits to unrelated support files. Move incidental path references to Reuse and Scope or use plain prose. Retain the two explicit helper files.

### Claude and Antigravity

6. **Claude audit line 113 and Antigravity Keep list and alternative 3, lines 39 and 88.** Determine the remote requirement per installation. A real clone does not by itself require a bare origin. With a cached tracking tip, `src/setupWorkspace.ts:398–413` clones the product locally. Both plans leave redundant bare initialization and push in the shim inspection at `test/hookSync.test.ts:96–112` and the damaged-index uninstall at `test/install.uninstall.test.ts:83–94`. Claude also retains origins immediately replaced at `test/doctor.test.ts:33–35`. Seed the URL and tracking tip locally for those cases, keep the real clones, and retain reachable origins for actual pushes, independent clones and clean-base reinstall fetches.

### Codex — `cd51a57c1652a2f538e79e0115494909a0144f56`

7. **Doctor migration, lines 3 and 14.** Classify the unreadable-config case separately from checks that inspect clones. Keeping the installed helper at `test/doctor.test.ts:323–329` still commits a product and installs an agent just to overwrite the config. `src/workspace.ts:83–85` accepts the unreadable flat file and `src/doctor.ts:476–504` returns before clone inspection. Use a temporary root with malformed config.json and an explicit project. This correction alone changes the shared-fixture estimate to 18 directory, 151 local Git and 51 full setups.

## Conclusion

Revise before implementation. I counted 187 shared-product call sites in 173 test declarations, giving 220 expected allocations across 206 expanded cases. These are source counts for one pass, excluding independent Git setup. Use the case-level inventory to reconcile both groups.

All three plans preserve the existing workflow, isolation model and test scheduling. Codex and Antigravity justify a durable audit document because coordination plans are removed. Claude's existing repository map can also hold an identifiable inventory. Reuse the two support modules and their cleanup paths. Claude's protocol round trip and Codex's existing fixture and rendering assertions are focused. Keep the full requested testing instruction in the delivered protocol and verify it there, including the condition on repositories, remotes and agent clones.
