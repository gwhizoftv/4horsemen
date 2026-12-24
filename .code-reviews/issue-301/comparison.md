## Comparison

I recommend **Codex for revision**. Neither pin is ready for approval.

- Codex `974c1bb2596d85d6a065714d7ef8a36372a8656e`
- Claude `3298eb7dbcd8cf2f25ac003a27187e598f4e0407`

Codex preserves pull delivery, rejects unverified launchers, checks both grants before opening panes and keeps spaces inside action paths significant. Its offline writer exercises both successful and denied writes. I would keep those properties and adopt Claude's checks for owner policy, launcher ownership on uninstall, host discovery across Node versions and the live composer footer.

### Codex

1. `src/grokSandbox.ts:39–54` and `scripts/lib/launcher.sh:253` — Automated trust must respect explicit distrust of this clone and a disabled project guard. The policy scan omits `trusted_folders.toml` and `disabled-hooks` and accepts `allow_managed_hooks_only = true` in requirements. A locally intact guard therefore passes preflight and coord requests `--trust` even with a recorded refusal. Reuse Claude's `test/cli.test.ts:2311–2333` cases. Require no launch and unchanged settings for each conflict.
2. `src/install.ts:790–794` — Uninstall must preserve owner scripts in retained clones. Replacing the generated launcher with a custom script and running ordinary uninstall deletes that script unconditionally. Test both custom and tracked launchers and check their bytes survive.
3. `src/tmux.ts:233,378–390` — Delivery requires positive evidence of the live idle composer and must ignore scrollback. With the footer removed, my simulated pane received text and Enter. With a complete empty composer below earlier prose containing “trust this folder”, the same controller returned `trust-dialog` and sent nothing. Test both spellings and repeat the clipped capture between text and Enter.
4. `src/tmux.ts:1764–1768,1822–1824` — An explicit reminder already present in full should receive Enter alone. I simulated an interrupted send by leaving the identical wrapped reminder in the composer. The reminder path excludes pending matches and returned `grok-composer-not-ready`, leaving recovery stuck. Test an exact reminder and a one-character edit, expecting Enter and no keys respectively.
5. `scripts/lib/launcher.sh:67–71` — An incompatible owner executable must allow a verified fallback after product Node selection. I put an incompatible `grok` first and exposed a compatible same-name stub through a fixture `nvm use`. The first successful path lookup prevented the second lookup. Codex exited 1 and Claude selected the product executable.

### Claude

1. `src/grokSandbox.ts:140` and `src/tmux.ts:891,1691–1695` — Automated launch must verify the script that actually runs and enforce the guard and two scoped grants. An executable custom `start-cursor.sh` containing just `exec grok` skips readiness checks and runs without the prepared profile, even when a separate host probe succeeds. Test that the script survives install and launch stops before any pane starts.
2. `src/tmux.ts:301–305` — Only the exact action may receive Enter. Removing all whitespace conflates distinct paths. With the same ID and digest, my simulated draft used `/test/withspace/` where the action specified `/test/with space/`. Claude sent Enter and reported success. Codex preserved the draft. Retain the exact wrapped control case.
3. `src/setupWorkspace.ts:231` — Reinstall must retain an explicit delivery choice. Passing a saved Cursor seat with `delivery: "pull"` through `buildWorkspaceConfig` returned `both`, enabling future automatic typing. Both implementations preserved the model in this probe.
4. `src/grokSandbox.ts:108–112` — Cleanup may remove only files created by this invocation. If the PID-based staging path already exists, exclusive creation fails and the unconditional cleanup deletes the pre-existing file. Pre-create that path with sentinel bytes and verify a failed refresh preserves both files.
5. `src/tmux.ts:1612–1645` — Repair must check a missing Grok host before starting other panes. With a dead Claude pane first and a missing Grok executable second, the loop respawns Claude before discovering the failure. Test zero respawns in this case and retain the live-pane skip.
6. `test/cli.test.ts:2265–2289` — Automated coverage must exercise a denied external write. The fixture checks profile text and rejects foreign context, so it never detects a writer succeeding on a peer file. Reuse the grant-derived writer in Codex's `test/install.test.ts:1186–1194`, including a withheld own grant, absent receipt and unchanged peer.

### Scope and evidence

Both stay within the approved product paths, with one justified new module, `src/grokSandbox.ts`, for profile ownership and access checks. Both reuse the shared launcher template, saved roster and model, Git guard and credential helper, tmux transport, reservations and ready receipts. Neither adds dependencies or changes voting, scheduling or lock order. Both extend existing fixtures for alias upgrades, literal model arguments, guarded delivery and quiet restarts. Claude separates policy cases well. Codex's long launcher test would be easier to diagnose if the policy and writer cases shared setup in the same file.

The issue journal records successful hook runs of `check:fast` for the two matching trees and `test:e2e` for their outgoing ranges. I ran focused pane, configuration and executable-selection probes against the supplied trees. Both setup records describe isolated Grok 2.0.25 observations and report a signed-out Mac. Full `pnpm check` at the approved revision and signed-in consensus acceptance remain open, including automatic join, hooked push, accepted private ballot, next delivery after ready, peer denial and recovery without duplicate submission.
