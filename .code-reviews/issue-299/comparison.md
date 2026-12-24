## Comparison

**Use Codex as the revision base.** It handles Terminal's filename-based imports, preserves a retained Cursor profile and suppresses both reads and writes during opted-out onboarding. Its custom import can still stop polling too early. I would require the polling and buffer corrections plus the remaining live verification before acceptance.

All five pins use the approved 18 product paths. Each adds the shared profile module and seven templates, reuses `resolveTerminalProfile`, installer effects and doctor warnings, and extends the existing three test files. None adds a dependency, changes tmux or launcher lifecycles, or alters scheduling, locking or uninstall.

| Candidate and implementation pin | Scope, reuse and coverage |
| --- | --- |
| Codex `61b2bd7597bb51ce66d9253c54ec011dd1080c75` | Reuses the saved agent and seat lookups and the existing CLI fixtures. Tests cover the retained Cursor case, escaped shared names, temporary file cleanup and zero host reads on opt-out. The live rename needs the delayed-window test below. |
| Claude `28174034d8353205c2d6388d4c6b9616b8c5248d` | Compact saved-profile override and shared window selector. Reuses `installOnce` and `installedWorkspace` well. Strong repeat-install and denial checks. The custom-name test stops at the XML handed to a fake host. |
| Antigravity `610a2be7e4ff932ccde8db7978c226243eb09df5` | Correct default migration, useful denied-access and template checks. The hardcoded stock list duplicates discovery, and doctor adds another pass over templates to classify repairs. The window test only supplies complete records. |
| Grok `44bf69a55b85d182faf400420c135bce5e7e0923` | Uses the existing resolver for donor selection and tests repeat installs. Recreates CLI fixture setup at `test/cli.test.ts:2943`. The standalone selector test exercises a different implementation from the live script. |
| Muse `c60d67dab8c987166ed818c7b3fafbcd1b2e0df4` | Reuses CLI fixtures and checks the recorded workspace after denial. Adds a test-call generator to production and a substantial archive parser to tests. Its custom-name fixture exercises sharing, but starts Muse at `Muse 1` and misses the Cursor migration error. |

### Findings

1. **Grok `templates/terminal-profiles/Codex 1.terminal:5,52,72` and Muse `templates/terminal-profiles/Codex 1.terminal:5,65,92`.** Terminal must decode distinct backgrounds and white normal and bold text. AppKit decoded all three colors as opaque black across all seven files in each of these two pins. That produces 1:1 contrast and identical backgrounds. The string extraction at Grok `test/install.test.ts:1764` and scalar reads at Muse `test/install.test.ts:1966` miss this. Unarchive the three data fields as `NSColor`, convert to sRGB and assert actual components.

2. **Grok `src/terminalProfiles.ts:146,251`, Claude `src/terminalProfiles.ts:74,173`, Antigravity `src/terminalProfiles.ts:98,430` and Muse `src/terminalProfiles.ts:102,258`.** The saved settings set must have the configured custom name. All four open `profile.terminal` and expect the embedded name to win. In the earlier live check, Terminal imported `Profile.terminal` as `Profile` despite the custom plist name. These paths leave the requested name absent, miss its import window and stop subsequent imports. Test a filename-derived settings set, its exact final name, and a second run with no duplicate.

3. **Codex `src/terminalProfiles.ts:67–89`.** A new unrelated window must not end polling before the import window arrives. With the temporary settings set available, a new Basic window on poll one triggers the unconditional exit at line 84. The matching window on poll two is missed. The temporary profile remains unrenamed and line 47 blocks later custom imports. A plain-record replay stopped after one poll with no match even though the second sample selected ID 3. Test that sequence, retaining the rule to close nothing on ambiguity and never adopting a pre-existing temporary profile.

4. **Antigravity `src/terminalProfiles.ts:108–114,129` and Muse `src/terminalProfiles.ts:110–123`.** Cleanup requires proof of exactly one tab. If the first tab matches and querying the second tab throws, both scripts can submit a one-element list and close the entire two-tab window. Test a failed second-tab read and require zero closes. **Grok `src/terminalProfiles.ts:155–183`.** A failed close must warn the owner. Its separate live loop swallows the failure and returns plain success even though the window stays open. Test a rejected close through the production path.

5. **Grok `src/install.ts:1052–1056`, Claude `src/install.ts:1052`, Antigravity `src/install.ts:1054–1058` and Muse `src/install.ts:1068–1072`.** Opting out must suppress all setup-time Terminal access. Onboard forwards the host to doctor after skipping provisioning. The host still reads preferences and can warn about the very profiles the owner declined. Assert zero calls to both host methods with `onboard --no-terminal-profiles`.

6. **Muse `src/setupWorkspace.ts:231` and `src/state.ts:214`.** Only the literal IDs grok, muse and opencode should migrate Basic. Normalizing cursor to grok converts a retained Cursor owner's explicit Basic to Cursor 1. Reinstall a retained Cursor clone with Basic saved and assert it survives.

7. **Grok `src/terminalProfiles.ts:249–257,311–332`, Muse `src/terminalProfiles.ts:247–260,298` and Antigravity `src/terminalProfiles.ts:168,389`.** Filesystem errors in cosmetic provisioning must leave setup successful. A failed temporary write in Grok or Muse, or an unreadable template directory in Antigravity, escapes after the config write and prevents onboarding from recording the workspace. Inject these failures and assert a warning, exit zero and a valid owner locator.

8. **Codex `src/terminalProfiles.ts:110–115`.** Discovery should accommodate valid preference exports with embedded profile data. The default child-process buffer cut off a 1.2 MB probe with `ENOBUFS`. A valid export of that size skips all imports and silences doctor. Test a large fake export and use a bounded allowance like Claude's.

### Verification

I checked the five worktree heads and compiled the five import scripts without running them against Terminal. I decoded the 35 templates with AppKit. Claude, Antigravity and Codex produced the planned backgrounds and white text. I ran the two focused probes above and no additional product suite.

Codex's implementation evidence records 260 passing focused tests and staged live checks of the two imports, cleanup, unchanged original windows and defaults, repeat setup and two differently colored 80×70 tmux clients with 18-point SF Mono. A fresh end-to-end run after the fixes and persistence across a Terminal restart remain unverified. Claude explicitly records its live check as unrun. The other three product commit messages give no live results. The action supplies no coordinator suite results for these pins. Missing evidence remains open.
