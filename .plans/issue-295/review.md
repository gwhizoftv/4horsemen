# Issue 295 plan review

## Findings

I reviewed the three plans from the coordinator's manifest.

- Claude `a3b16b999ca49012d7125e67db721d2176770d11`
- Codex `c29532973ffd21aea91de43a17ee3d798b058db7`
- Antigravity `6ae8d094043e163111d3ffab2897b9c367f47374`

1. **Claude lines 110–112 and Antigravity lines 48–50 guard three Claude status-line paths.** The tracked-file rule must cover every path the tee can remove, including the lock and its descendants in either Git inventory. In a disposable product I committed `.claude/coord-statusline.lock/owner.txt` and ran the existing installer and uninstaller. The child remained in the index but disappeared from disk. Neither proposed check sees that child. Uninstall recursively removes the lock at `src/claudeStatusLine.ts:242`, and the wrapper also reaps old locks at lines 158–159. Include the case-folded lock name and its slash-delimited subtree in the existing check before installing, refreshing or removing the tee. Test the tracked child and allow unrelated untracked lifecycle hooks to work.

2. **Claude lines 126–135 and 287–289 explicitly permit binding a tracked file containing the marker.** A tracked vendor file must remain outside coord's native policy, and a skipped Claude configuration without editor mode or visible Vim state must leave a plain composer alone. A repository can commit local settings containing a copied marked command and no editor mode. Installation skips them, but the proposed marker check still produces a binding, and the managed-settings fallback still types a literal `a` into a plain prompt. Check tracking before binding. For Claude, require explicit Vim mode or a visible indicator before applying the automatic prelude. Keep configured key overrides.

3. **Claude lines 52–54 and Antigravity's file map, tests and non-goals use backticks for illustrative paths.** The extracted scope must grant only the intended repository edits. Running `extractApprovedPaths` on the bound plans returned 57 entries for Claude and 78 for Antigravity. Claude grants all of `src/`, so even an unrelated source edit passes the path check in `src/evidence.ts:197–202`. Antigravity grants `package.json` and `.coord/containment-observation.json`. Both grant root `AGENTS.md` despite expressly excluding it. Keep illustrative names in plain text or the excluded Reuse and Scope section and compare the extracted set with the intended files. Codex's 37 entries match its list.

4. **Claude's uninstall design and test 1, and Antigravity lines 51–54 and test 5, expect clean retained clones.** A fresh install followed by uninstall must leave no newly visible coordinator files. The installer writes `.coord/bin/git` at `src/install.ts:520`. Lines 766–774 clear the managed exclude and remove the launcher while leaving the shim. I confirmed the shim appeared in the disposable clone's unignored file list after uninstall. Removing instruction generation alone leaves that failure intact. Reuse the wrapper render and marker to remove only an unchanged, regular, untracked generated shim. Preserve edited and foreign files and the rest of the directory.

5. **Codex line 49 and Antigravity line 7 use the current Git runner for full NUL-delimited inventories.** Both listings must be read completely before treating a file as untracked. The default output limit at `src/gitExec.ts:37` breaks normal installation on sufficiently large products. I reproduced `spawnSync git ENOBUFS` with a 1,090,300-byte index listing in a disposable repository. Codex's fail-closed rule prevents damage but still blocks installation. Adopt Claude's larger bounded buffer for these inventory calls, reject failed or partial reads and cover a match beyond 1 MiB. Other Git commands can keep their current limits.

6. **Antigravity lines 17, 24 and 32 make protocol delivery optional.** Every published action must have its readable sibling and absolute path. The existing order fixture in `test/action.test.ts:13–32` omits the proposed optional field, so its call to `writeAction` at line 181 can still publish an action alone. Production orders from `buildOrder` do supply the field. Enforce the same invariant at the writer by deriving the sibling from the contained action path or requiring a matching path on every order. The latter also needs the order fixture in `test/evidence.test.ts` added to the file map.

7. **Codex lines 39 and 63 remove script identities but leave the vendor identity test unaddressed.** Tests must check manual guidance where it is delivered. The loop in `test/install.test.ts:306–320` still requires the removed Claude and Antigravity text, including each scratch branch, so the system suite fails even when manual output works. Use Claude's proposed split in the already listed file. Retain assertions for the two remaining identity sources, verify the retired writers are absent and check per-agent guidance through the CLI.

## Conclusion

I recommend revising the Codex plan with findings 5 and 7 before implementation. It covers tracked lock contents, marked tracked hooks, clean uninstall and mandatory publication within an exact file map. Use Claude's large-list regression and Antigravity's approach of computing the prefix in `buildOrder` to avoid importing workspace setup from the action renderer.

All three plans reuse the atomic writer, hook merge logic and existing test fixtures. They preserve branch preflight, delivery order and mailbox ingestion and need no new repository files or dependencies. Keep the focused fixture extensions and the live three-CLI read check before release. I verified the bound files, extracted scopes and two baseline failure cases in disposable repositories. No product suite or live CLI release check ran for this review.
