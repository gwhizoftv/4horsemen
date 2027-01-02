# Issue 404 plan review

| Plan | Reviewed commit |
| --- | --- |
| Claude | `16cef32e8199a41ace9b17f2cb91239d0c0e4760` |
| Codex | `4a03d6e282860cd7b5853c1f2bbdc924f9363551` |
| Antigravity | `6dfc31a29b6b8835dfe66e1f6860c6192b94bd3d` |

## Findings

### 1. Claude can register a workspace with unchecked access

**Claim** Lines 47–57 make live findings optional and run the check in the CLI only with a home. Lines 79–81 accept offline provider credentials and print that the model is unverified.

**Rule** Every successful Copilot onboarding must establish usable authentication and access to the effective model before owner registration.

**Failure** A direct `onboard()` call with a token, working CLI and no model can pass offline doctor and register the workspace (`src/install.ts:1224–1244`). The unchanged first start then fails at `src/cli.ts:935–941`. Even through the CLI, a loopback provider with no listening service passes the offline credential check (`src/agentTrust.ts:111–121`) with an arbitrary concrete ID.

**Correction** Require verified results for the installed Copilot seat in `onboard`. Missing proof, including unverified provider access, must produce a blocking finding with a retry. Keep standalone doctor offline.

### 2. Antigravity can overwrite the effective preference with a default

**Claim** Lines 9–10 retain the current settings reader's behavior. Lines 101–110 remove the settings model for the probe and default when selection returns no ID.

**Rule** Saving the default requires positive evidence that all higher-priority sources are unset.

**Failure** With no workspace or environment ID, settings containing `{"model":42}` return null today (`src/agentTrust.ts:64–78`). A successful catalog reply can then persist `mai-code-2`, hiding the invalid preference and shadowing future corrections to it.

**Correction** Distinguish absent, invalid and unreadable settings before sanitizing the probe copy. Report the source alongside any independent sign-in error and test that no default is saved.

### 3. Antigravity can discard a live owner's claim

**Claim** Lines 15–17 and 93 classify every macOS `proc_pidinfo` result other than 136 bytes as not found, even when PID presence is established.

**Rule** An unsuccessful inspection of a present PID cannot disprove ownership. Confirmed absence or identity mismatch can.

**Failure** A denied or short read for the active coordinator makes `liveRunner` false. The contender removes the owner's file at `src/coordinatorRunner.ts:179` and can publish a second owner. A successful self-probe would not detect this target-specific failure.

**Correction** Return unavailable for ambiguous reads. Test both readers with a present PID and a short result, separately from confirmed disappearance. Never authorize a signal from unavailable evidence.

### 4. Codex loses PID reuse detection across upgrades

**Claim** Lines 49 and 69 treat all unversioned commands as unverifiable while the PID exists and replace the old mismatch fixtures with current-format birth mismatches.

**Rule** Existing claims must retain the ability to reject demonstrably unrelated processes while protecting a matching live owner.

**Failure** An old coordinator crashes and a long-lived service inherits its PID. Even with a readable, different command, the old owner now blocks every new claim at `src/coordinatorRunner.ts:185`. Changing the fixtures removes the regression signal at `test/cli.test.ts:768,1246`.

**Correction** Preserve compatible command comparison for legacy records and add birth evidence for new records. Keep matching and mismatching legacy cases alongside the new birth mismatch test. Require positive identity before signaling.

### 5. Claude and Antigravity cannot establish ownership before cleanup

**Claim** Claude lines 107–128 rely on a predictable directory and owner/mode checks. Antigravity lines 35–38 and 203–205 also accept a recorded path with the user's basename prefix.

**Rule** Grant and remove only private scratch created for that clone. Same-user ownership alone cannot authorize deletion.

**Failure** Claude's uninstall can remove a pre-existing private directory at the computed path even if Copilot never launched. A stale local setting for Antigravity clone A pointing at clone B's legitimate scratch passes the prefix, UID and non-overlap checks. Deselecting A then deletes B's files. The proposed `022` mask also accepts world-readable mode `0755`.

**Correction** Verify exact clone binding, private permissions and recorded directory identity outside the writable child on reuse and removal. Preserve mismatches. Exercise an unrelated same-user directory in the existing uninstall case.

### 6. Claude promotes scratch to trusted configuration

**Claim** Lines 117–125 add the persistent temporary directory to `--add-dir` and grant native tools access.

**Rule** Moving the shell's temporary files must preserve existing Copilot trust boundaries.

**Failure** Installed Copilot CLI 1.0.129 help says this flag loads local skills and agents as trusted configuration. A command leaving a skill under the temporary directory's `.github/skills` can affect the next launch. The shell write grant alone does not require this trust.

**Correction** Keep the existing CLI grants and expose the dedicated child through the OS sandbox and `TMPDIR`.

### 7. Claude and Codex hard-code a test location outside the enclosing sandbox

**Claim** Claude lines 107–109 and 234–244 and Codex lines 55–57 and 70–71 derive every clone's scratch from system `/tmp`, including clones created by tests.

**Rule** The affected tests must be able to create their fixtures when run by Copilot under the existing write restrictions.

**Failure** On macOS the outer profile permits the outer clone's particular scratch subtree (`src/setupWorkspace.ts:1107–1115`). A fixture clone has a different hash. Its uninstall test tries to create a sibling under `/private/tmp`, which Seatbelt rejects before the cleanup check runs.

**Correction** Give fixtures a validated private test base beneath the enclosing writable temporary directory, separate from the fixture roots. Keep production grants narrow and use the same binding for teardown.

### 8. Claude and Antigravity stop the wrapper test at the identity helper

**Claim** Claude lines 222–227 and 240–242 and Antigravity lines 157–161 and 171 check a detached child's identity directly inside the wrapper.

**Rule** Issue 404 requires exercising post-complete processing inside `copilot-bash`, including the identity that recovery actually receives.

**Failure** Omitting the identity write in the hook spawn callback leaves both helper checks green while the sandboxed journal lacks the evidence needed for timeout cleanup.

**Correction** Use the existing pending-publication fixture to run one real hook through `runPostComplete` inside the wrapper. Assert a nonempty persisted identity for its leader. Keep mismatch and timeout coverage in the existing recovery case.

### 9. Antigravity's effective file map exceeds its stated scope

**Claim** The file lists name 18 intended changes and additions. Other sections put incidental paths and dotted expressions in backticks.

**Rule** The coordinator must authorize only intended files. Its parser scans beyond the file lists (`src/evidence.ts:183–193,581–585`).

**Failure** Running `extractApprovedPaths` on the bound plans returned 47 entries for Antigravity, including the entire `dist/` tree and unrelated `src/codexQuota.ts`. Claude and Codex returned their intended 21 and 18 paths respectively.

**Correction** Move reference-only paths into Reuse and Scope or use plain prose. Check the extracted set against the exact file list.

## Conclusion

Revise before implementation. All three plans address the three issue areas and retain the claim lifecycle, asynchronous observations, hook scheduling and independent verification. Each justifies two new source files for the bounded Copilot exchange and shared platform inspection. Existing onboarding, doctor, launcher, publication and branch fixtures are appropriate. The own-entry and canonical-root checks belong before any checkout or cleanup.

Keep the tests focused on those boundaries. One enclosing repository suffices for the three branch operations. Antigravity can exercise manual apply once for the shared guard. Claude's proposed signed-in owner run should remain optional, with any unobserved result recorded as unverified. The fake CLI can exercise the protocol and failure paths without changing an owner's workspace.
