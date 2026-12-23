## Comparison

I recommend **Codex for revision**. All three pins need the first fix before approval. Codex preserved the most owner data in the focused tests below.

| Candidate | Bound implementation |
| --- | --- |
| Codex | `652003cf0fd3d43c6823d456f6097c29dc3a8223` |
| Claude | `159d724e2999e2585bfd4bb78da828b4a0e4c3e0` |
| Antigravity | `18b716ed2c65e3d0ef35d5fef8df10f28f9ea810` |

### Findings

1. **All three** — `src/claudeStatusLine.ts:160-161` (Codex and Antigravity), `src/claudeStatusLine.ts:177-178` (Claude). A tracked lock descendant must survive cleanup even when it first becomes tracked after the tee was installed. Refresh and inspection detect the collision, but the existing local settings still invoke the wrapper. Its stale-lock branch recursively deletes the directory when there is no live receiver. I installed the tee in each disposable repo, staged `.claude/coord-statusline.lock/owner.txt`, aged the directory five minutes, refreshed and invoked the configured wrapper with `{}` on stdin. All three reported a tracked collision, exited zero and deleted the working copy while leaving its index entry. Extend the lock-child test through wrapper execution. Require the owner bytes to survive, including when the tracked child is a payload or PID file. Keep the existing single-receiver lifecycle.

2. **Claude and Antigravity** — `src/setupWorkspace.ts:622-632` (Claude), `src/setupWorkspace.ts:636-663` (Antigravity). Uninstall may remove only an unchanged, untracked shim at the managed location. Checking the last component with `lstatSync` and querying the nominal Git path misses a symlinked parent. I moved the generated bin directory to `backup`, staged `backup/git`, and linked `.coord/bin` to that directory. Both removal helpers deleted the tracked backup through the link. Codex checks the resolved location and preserved it. Add this case alongside the edited-shim test.

3. **Claude and Antigravity** — `src/install.ts:436-441,458` (Claude), `src/agentsProtocol.ts:68-78` and `src/install.ts:439-449` (Antigravity). Carrying creation ownership across reinstalls requires unchanged generated text under the previous configuration. Both compare an existing file against the incoming configuration alone. I changed the generated toolchain from `node 22` to `node 24` by hand and supplied `node 24` to the reinstall ownership helpers. Both accepted the edited file and their removal helpers deleted it. Codex checks the previous render inputs before retaining the stamp. Test the two declarations in succession with the matching owner edit between them and require uninstall to preserve the edit.

4. **Claude and Antigravity** — `src/shellGuard.ts:22-27,36-39` (Claude), `src/shellGuard.ts:26-30,40-52` (Antigravity). A containment binding requires a managed shell guard for the requested vendor. Claude accepts a copied command under an unrelated backup key with empty hooks. Both accepted a Claude guard in the Codex event and an owner echo command containing the marker and guard text. These returned a binding for a foreign configuration where the probe should take the unverified, no-policy path. In the same fixtures Codex returned null for all three and accepted the genuine untracked guard. Assert both outcomes in the existing guard tests. A binding by itself never proves runtime coverage.

### Scope and coverage

All three use the same 41 approved product paths, reuse the existing order and publication flow, marker merge, branch preparation and test fixtures, and add no repository files or dependencies for the feature. Each publishes the protocol before the action, removes clone overlays, prints manual guidance, and separates tracked warnings from doctor errors. Tests cover case variants, index and HEAD inventories beyond 1 MiB, owner hooks, protocol replacement, probes and plain Claude input. The lock tests stop before the installed command runs.

- **Codex** keeps the product rendering and single-match tracking helpers small. Its install test compares index flags and directory spelling through refresh, branch preparation and uninstall. It has the smallest remaining correction.
- **Claude** gives useful diagnostics for unreadable inventories and explicitly reports retained files. Its additional full inventory reads before doctor and uninstall duplicate work done by the individual checks, though the uninstall preflight can prevent partial cleanup across clones.
- **Antigravity** gives precise skip reasons and explicit publication checks. Its target map, duplicated sidecar names and separate ownership prediction add maintenance work. The extra directory pruning extends cleanup beyond the one generated shim.

### Verification

I checked each supplied worktree HEAD and read the issue journal's advisory hook observations. The matching product trees recorded successful `check:fast` runs at events 180, 193 and 206 respectively. Codex event 176 failed with the partial-commit index before the successful retry on the same tree. The corresponding push ranges recorded successful `test:e2e` runs at 183, 197 and 210. I ran only targeted reproductions against the bound sources for this review. Coordinator final checks and live CLI access to both runtime files remain separate release checks.
