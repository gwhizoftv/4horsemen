# Issue 299 plan review

Bound plans:

- grok `b13c1421429c7fde60da50836e48d393779f283d`
- claude `b3e580cdc62c6ccf7e2ea211be73fad08b1c31bd`
- muse `47805aabaebf7fbf63fe74762b5dd5ba94567051`
- codex `42f77f7ac2deb418a6c0697cab9969b2776ce3c7`
- antigravity `fa02f717f58fb073e115b0532f20c0dc76e38d43`

## Findings

### grok `b13c1421429c7fde60da50836e48d393779f283d`

1. The created-file list names `` `templates/terminal-profiles/Claude 1.terminal` `` and the other space-named templates. The approved file map must contain every product path the implementation will add. `isFileMapPath` rejects any candidate that contains a space, so those template paths never enter the extracted map. If the plan is followed as written, creating the templates is an out-of-map change and the implementation pin fails. Smallest correction: approve the directory `` `templates/terminal-profiles/` ``, or use space-free template filenames and map each config name to its file.

2. Reuse and Scope leaves preservation of a hand-edited `terminalProfile` out of scope, and install provisions names from the config written after `buildWorkspaceConfig`. Installation must create the profiles named in `config.json`. Today `buildWorkspaceConfig` spreads `agentOwnerUiDefaults()` and drops the saved `terminalProfile`. If the plan is followed as written, an owner who set Grok to a custom name reinstalls, the config is rewritten to `Basic`, and the custom name is never created. Smallest correction: keep a saved agent's `terminalProfile` when rebuilding config, then provision the names that remain.

3. Reuse and Scope creates a missing custom name by cloning live `Basic`, and leaves Grok and Muse on `Basic`. Configured agent windows must be visually distinct, and owner guidance requires the same font size and window size as Codex with a different color per profile. On this baseline, `Codex 1` is SFMono-Regular 18 pt at 80×70, while `Basic` is Menlo-Regular 24 pt at 120×90. If the plan is followed as written, Grok and Muse windows stay on `Basic` and any cloned custom name inherits that different size. Smallest correction: give each configured default a distinct color, and copy Codex 1 font size and 80×70 for every created profile.

The plan otherwise stays on install-time provisioning, reuses `resolveTerminalProfile` and the existing install/doctor fixtures, justifies `src/terminalProfiles.ts`, and keeps tests focused. Those strengths do not repair the three failures above.

### claude `b3e580cdc62c6ccf7e2ea211be73fad08b1c31bd`

1. Exact file list to be created names `` `templates/terminal-profiles/Claude 1.terminal` `` through `` `OpenCode 1.terminal` ``. The approved file map must contain every product path the implementation will add. Space-containing candidates are rejected by `isFileMapPath`, and this plan never approves `` `templates/terminal-profiles/` ``. If the plan is followed as written, the seven template files are outside the extracted map and the implementation pin fails. Smallest correction: add the directory entry `` `templates/terminal-profiles/` ``.

2. Template contents set `columnCount` 80 and `rowCount` 70, and choose Menlo, but never set font size. Owner guidance requires every created profile to use the Codex font size and window size, with only color changing. Baseline `Codex 1` is SFMono-Regular 18 pt. If the plan is followed as written, a Menlo template can ship at Terminal's default size and the agent windows will not share Codex's 18 pt / 80×70 geometry. Smallest correction: pin every bundled template to the Codex 1 font size and 80×70, and assert those values in the template test.

The plan stays within the issue, reuses install, doctor warnings, and existing fixtures, justifies the new module and templates, and proposes focused tests. It also correctly treats Terminal `settings set` elements as read-only and preserves saved profile names.

### muse `47805aabaebf7fbf63fe74762b5dd5ba94567051`

1. Exact file list to be created names `` `templates/terminal-profiles/Claude 1.terminal` `` and the other space-named templates. The approved file map must contain every product path the implementation will add. Those space-containing paths are dropped by `isFileMapPath`, and the plan does not approve `` `templates/terminal-profiles/` ``. If the plan is followed as written, adding the templates is outside the extracted map. Smallest correction: approve `` `templates/terminal-profiles/` ``.

2. The plan changes only the Muse default and never preserves a saved `terminalProfile`. Installation must create the profiles named in `config.json`. `buildWorkspaceConfig` currently rewrites every agent's `terminalProfile` from `agentOwnerUiDefaults`. If the plan is followed as written, a saved custom name is discarded on reinstall and is never provisioned. Smallest correction: keep the saved name, then provision the names in the written config.

3. `src/doctor.ts` adds a `terminalProfiles` finding class, and onboard returns `doctor.exitCode`. A missing look must not prevent a successful workspace install from being recorded. `onboard` calls `recordOwnerWorkspace` only when doctor exits 0. If the plan is followed as written, a Mac that cannot import a profile still wires clones and config, then onboard exits non-zero and leaves the owner workspace unrecorded. Smallest correction: report missing profiles as doctor warnings, matching the existing non-fatal warning path.

4. Tests says to run `pnpm vitest run test/terminalProfiles.test.ts test/install.test.ts test/doctor.test.ts test/cli.test.ts`. The named command must actually execute the cited suites. Default `vitest.config.ts` excludes `test/install.test.ts` and `test/cli.test.ts`. If the plan is followed as written, the install and CLI cases never run under that command. Smallest correction: run those two files with `vitest.system.config.ts`.

5. Reuse and Scope changes only Muse to `Muse 1` and leaves Grok on `Basic`. Configured agent windows must be distinctive, and owner guidance requires Codex font size and window size with a different color per profile. Baseline Grok config uses `Basic` (Menlo 24 pt, 120×90), not Codex 1 (SFMono 18 pt, 80×70). If the plan is followed as written, Grok windows keep the Basic geometry. Smallest correction: give Grok a distinct default derived from Codex 1 size, or document and test that every provisioned profile copies Codex 1 font size and 80×70.

The plan reuses existing install and doctor seams and justifies the new module. The extra `coord profiles` commands are optional issue ideas, but they do not cure the file-map, preservation, doctor-exit, or test-command failures.

### codex `42f77f7ac2deb418a6c0697cab9969b2776ce3c7`

1. Reuse and Scope creates a missing profile with AppleScript `make new settings set`. Installation must actually create the configured Terminal profile. Terminal's scripting dictionary exposes application `settings set` elements as `access="r"`, so a new settings set cannot be made that way. If the plan is followed as written, every creation attempt fails, install warns, and a fresh Mac still has none of the configured names. Smallest correction: import a bundled `.terminal` file, or write the missing `Window Settings` entry, then verify the name exists.

2. Apply a preset supplies only name and appearance RGB values. Created profiles must match the configured names and, under owner guidance, share Codex font size and window size. The plan never sets font, font size, rows, or columns. If the plan is followed as written, a newly created settings set can keep Terminal's current size, which on this baseline is not Codex 1's 18 pt / 80×70. Smallest correction: copy Codex 1 font size and 80×70 onto every created profile and assert those properties after creation.

The plan stays close to the issue title, preserves saved names including `Basic`, reuses install and CLI seams, and keeps tests focused. It does not create files whose names contain spaces. The creation mechanism is still unusable as specified.

### antigravity `fa02f717f58fb073e115b0532f20c0dc76e38d43`

1. `src/doctor.ts` adds `terminalProfiles: 24` as a finding class, and `onboard` forwards `skipTerminalProfiles` into `doctor()`. A missing Terminal look must not block recording a completed onboard. `onboard` records the owner workspace only when `doctor.exitCode === 0`. If the plan is followed as written, install can finish clone wiring, profile import can fail or remain missing, and onboard then exits 24 without writing the owner locator. Smallest correction: keep missing-profile reports as warnings so doctor exit stays independent of cosmetic Terminal state.

The plan otherwise stays within the issue, preserves saved names, gives Grok, Muse, and OpenCode distinct defaults, copies SFMono 18 pt and 80×70, approves `` `templates/terminal-profiles/` `` so space-named templates are in scope, reuses existing helpers, justifies the new files, and names focused tests with the correct Vitest configs.

## Conclusion

No bound plan is ready to implement unchanged.

- grok `b13c1421429c7fde60da50836e48d393779f283d` needs a file-map path that can approve the templates, preservation of saved `terminalProfile` values, and Codex-sized distinct profiles instead of cloning `Basic`.
- claude `b3e580cdc62c6ccf7e2ea211be73fad08b1c31bd` needs the template directory in the file map and an explicit Codex font-size pin.
- muse `47805aabaebf7fbf63fe74762b5dd5ba94567051` needs the template directory in the file map, saved-name preservation, warning-only doctor reporting, a test command that runs the system suites, and Codex geometry for Grok.
- codex `42f77f7ac2deb418a6c0697cab9969b2776ce3c7` needs a creation method Terminal actually allows, plus Codex font size and window size on every created profile.
- antigravity `fa02f717f58fb073e115b0532f20c0dc76e38d43` is the closest complete design; it still needs missing-profile doctor results to stay warnings so onboard can record the workspace.

Revise each plan against the findings for that pin before implementation.
