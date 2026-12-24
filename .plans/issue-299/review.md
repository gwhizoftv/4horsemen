# Issue 299 plan review

## Findings

### Findings shared by multiple plans

1. **Grok lines 45–52 and 61–63, Muse 13–16 and 49–58, Claude 84–108, Codex 27–28, Antigravity 32–40 and 72.** New profiles must share the Codex font size and window dimensions, with a different color per agent. I read the existing Codex 1 appearance settings on this Mac and confirmed SFMono-Regular at 18 pt, 80 columns by 70 rows. Grok's default roster shares Basic between Grok and Muse. Muse shares it between Grok and OpenCode even though pull agents also get attach windows (`src/tmux.ts:1043–1051`). Claude specifies Menlo without a point size. Codex sets colors alone. Those choices allow identical colors or unequal window sizes. Antigravity specifies the right agent dimensions but omits the Coordinator dimensions and tests only the template structure. A wrong font archive or duplicate color passes those checks. Use one sanitized Codex appearance template, vary the background, and assert the font, dimensions and distinct colors across all generated profiles. Preserve existing customizations. Check two real tmux attach windows because `src/tmux.ts:760–765` opens a tab before assigning settings.

2. **Grok and Muse creation lists, Claude and Antigravity file maps.** The extracted map must authorize the planned assets and stay within the stated scope. I ran `extractApprovedPaths` on all five exports. Grok and Muse authorize no template directory. Their space-containing filenames are discarded by `src/evidence.ts:93–95`, so submitting those templates fails the implementation scope check at lines 405–409. Claude's prose incidentally authorizes the entire templates tree and bootstrap script. Antigravity correctly lists the narrow directory but also admits unrelated tokens such as `config.json`. List `templates/terminal-profiles/` in the creation section if shipping assets, name each file in plain text there and remove accidental path tokens elsewhere. Check the extracted set against the intended map.

3. **Grok lines 75–83, Muse 13–21, Claude 20–24 and 66–69, Antigravity 75–77.** A repair must keep the saved profile name for the resolved seat and provision that name if absent. With a missing custom Codex profile named “Night Shift”, Grok and Muse let `buildWorkspaceConfig` replace it at `src/setupWorkspace.ts:224–235`. Claude and Antigravity keep the name but leave the profile missing, so attach silently falls back. Claude would also replace an explicit Basic on Claude, where Basic was never the generated default. Preserve explicit selections and create missing custom names from the seat's sanitized appearance, passing the name as data. Test reinstall with both a custom name and an explicit Basic.

4. **Muse lines 25–28 and Antigravity 9, 109–114.** A cosmetic failure must leave an otherwise healthy workspace usable. Any doctor finding makes the exit code nonzero (`src/doctor.ts:555`). If macOS denies access and a profile remains missing, `onboard` skips recording the owner locator (`src/install.ts:1036–1038`) and the CLI returns failure. Antigravity's explicit opt-out only protects users who selected it in advance. Use the existing warnings channel if reporting drift. Test denial with normal onboarding and assert success, warning and locator.

### Grok · `b13c1421429c7fde60da50836e48d393779f283d`

**Risks, lines 131–139, and custom fallback, lines 75–78.** Installation must preserve unrelated Terminal preferences and create appearance-only profiles. Reimporting a whole exported domain loses a customization saved between export and import. Checking two selection keys afterwards misses that loss. Cloning a customized Basic verbatim also propagates its startup command into a new name. Use an additive operation with a fresh presence check and an explicit appearance allowlist.

The resolver, installer effects, warning mechanism and existing fixtures fit. Shared host access justifies the module, and testing actual plist handling in isolation justifies the unit file. The four assets leave the shared Basic seats uncovered. Add the existing CLI test file to the map to check opt-out forwarding.

### Claude · `b3e580cdc62c6ccf7e2ea211be73fad08b1c31bd`

**Import cleanup, lines 56–60 and 248–250.** Installation may close only a window it can identify as its own. A user can open a second window with the new profile during verification. Both windows then pass the all-tabs test, so cleanup closes the user's shell too. Avoid opening windows or leave uncertain windows alone. Test two matching windows and require the unrelated one to survive.

The host interface, per-name assets and existing installer and doctor fixtures have clear roles. The tests are largely focused. The boolean-switch test only covers install in dry-run mode. Exercise onboarding and actual suppression with a fake host too.

### Muse · `47805aabaebf7fbf63fe74762b5dd5ba94567051`

**CLI wiring and tests, lines 22–24 and 115–122.** The initial onboarding path must accept and forward the opt-out. An install-only boolean leaves `coord onboard … --skip-terminal-profiles` rejected by the command-specific parser. The proposed default Vitest invocation excludes both installer and CLI suites. Use the paired command cases in `test/cli.test.ts` and run them with `pnpm test:system`.

The resolver and fake host fit the existing approach. Adding export, destructive reset and a Coordinator asset without a configured consumer expands the work beyond missing-profile installation. Parsing tests alone leave reset and export effects untested. Defer those operations and reuse installer fixtures for the smaller feature.

### Codex · `42f77f7ac2deb418a6c0697cab9969b2776ce3c7`

**Creation and verification, lines 27–28 and 35–40.** The production path must demonstrate it can persist a correctly styled settings set. The local Terminal scripting dictionary marks the application's settings-set collection read-only (`Terminal.sdef:342`). A fake runner can return success even on a system where Terminal rejects creation, leaving every requested name missing. A name-only probe also accepts a new profile with the wrong dimensions. Use the proposed disposable-account check to prove creation, appearance and persistence before relying on this operation. If it fails, switch to a supported import path and include any required assets in the revised map.

This is the narrowest map. One module isolates the host operation, both CLI paths reuse installation, and the existing test fixtures cover the right boundaries. My plan needs the shared sizing and color assertions above.

### Antigravity · `fa02f717f58fb073e115b0532f20c0dc76e38d43`

**Offline provisioning, lines 23–27 and 79–84.** A first install must handle an absent Window Settings dictionary. I tested the proposed nested `plutil -replace` on an empty plist via stdin. It exited 1 with “Key path not found” and succeeded with the parent dictionary present. Recognizing stock names alone leaves the first offline import unable to create Muse 1. Initialize the missing parent safely and test a genuinely empty domain, keeping read errors distinct from absence.

**Installer test, line 90.** Automatic changes must follow the configured roster. A Codex-only install would also create Coordinator 1, which no configured window requests. Remove the unconditional extra target. The shared module and template checks are justified, but four management commands, a separate test-only storage path and export/reset suites add substantial unrelated work. Reuse the installer fixtures and test the production operations through injected commands.

## Conclusion

Revise before implementation. Keep the shared installer, preserve saved names, use the verified Codex dimensions with distinct colors, and prove the macOS operation works without disturbing user windows or settings. Retain the current tmux lifecycle and ensure a profile warning cannot prevent workspace registration.
