# Plan Review — Issue 299

Reviewed all five bound plans against issue 299, repository invariants (`src/evidence.ts`, `src/install.ts`, `src/doctor.ts`, `src/setupWorkspace.ts`, `vitest.config.ts`), macOS `Terminal.app` behavior (`Terminal.sdef`, `defaults`/`plutil`/`cfprefsd`), and the owner's guidance that all tmux/terminal profiles must share the same font size and window size using the existing `Codex 1` settings as a template while giving each profile a distinct color.

Bound plan commits reviewed:
- grok: `b13c1421429c7fde60da50836e48d393779f283d` (`.plans/issue-299/plan.md`)
- claude: `b3e580cdc62c6ccf7e2ea211be73fad08b1c31bd` (`.plans/issue-299/plan.md`)
- muse: `47805aabaebf7fbf63fe74762b5dd5ba94567051` (`.plans/issue-299/plan.md`)
- codex: `42f77f7ac2deb418a6c0697cab9969b2776ce3c7` (`.plans/issue-299/plan.md`)
- antigravity: `fa02f717f58fb073e115b0532f20c0dc76e38d43` (`.plans/issue-299/plan.md`)

## Findings

### Grok (`b13c1421429c7fde60da50836e48d393779f283d`)

1. **Plan claim / section**: `## Exact file list to be created` lists `templates/terminal-profiles/Claude 1.terminal`, `templates/terminal-profiles/Codex 1.terminal`, `templates/terminal-profiles/Gemini 1.terminal`, and `templates/terminal-profiles/Cursor 1.terminal` individually without listing the `templates/terminal-profiles/` directory.
   - **Rule**: Every product file created during implementation must match an entry extracted by `extractApprovedPaths` / `isFileMapPath` (`src/evidence.ts:94`), which rejects any backticked token containing a space.
   - **Concrete failure**: `extractApprovedPaths` drops all four space-containing `.terminal` paths, so the implementation commit creating those template files is rejected by `evaluateEvidence` as unapproved paths.
   - **Smallest correction**: Add `templates/terminal-profiles/` to `## Exact file list to be created`.

2. **Plan claim / section**: `## Exact file list to be created` (`src/terminalProfiles.ts`) and `## Risks and Mitigations` import missing profiles exclusively by exporting `com.apple.Terminal`, adding `Window Settings` keys, and importing the domain back via `defaults`, while `## Alternatives Rejected` rejects `open file.terminal`.
   - **Rule**: Profiles provisioned during `coord onboard` / `coord install` while `Terminal.app` is running (the primary macOS workflow) must be visible to `Terminal.app`'s live `settings sets` and survive when `Terminal.app` quits.
   - **Concrete failure**: A running `Terminal.app` caches `Window Settings` in memory (`TTProfileManager`) and ignores external `defaults` writes; immediate `coord manual` / `coord <issue>` attaches still fall back silently to default settings, and when `Terminal.app` later flushes preferences or exits it overwrites `Window Settings` with its stale in-memory state, erasing the profiles `coord` just wrote.
   - **Smallest correction**: Use `defaults`/`plutil` import only when `Terminal.app` is not running; when `Terminal.app` is running, import missing `.terminal` files through `Terminal.app` itself (closing only the temporary import window) or clearly warn that `Terminal.app` must be closed first.

3. **Plan claim / section**: `## Reuse and Scope` leaves `grok`, `muse`, and `opencode` on `Basic`, clones live `Basic` for unbundled custom names, and puts preserving a hand-edited `terminalProfile` in `buildWorkspaceConfig` out of scope — contradicting `## Alternatives Rejected`, which relies on custom `config.json` names being provisioned.
   - **Rule**: (a) If `install` provisions custom `terminalProfile` names from `config.json`, `buildWorkspaceConfig` must not clobber saved `terminalProfile` values before provisioning runs; (b) per owner guidance, all agent profiles must share the same font size and window size derived from the existing `Codex 1` settings (`SFMono-Regular` 18pt, `80x70`) with distinct colors rather than sharing or cloning `Basic`.
   - **Concrete failure**: Re-running `coord install` overwrites any owner-edited `terminalProfile` back to the default before the provisioner sees it, making custom-name creation unreachable during reinstall; cloning `Basic` also produces mismatched font/window dimensions (e.g. `Menlo` 24pt, `120x90` on this host) and identical colors across `grok`, `muse`, and `opencode`.
   - **Smallest correction**: Preserve `savedAgent.terminalProfile` in `buildWorkspaceConfig`, assign distinct defaults and sanitized `Codex 1`-based templates for `grok`, `muse`, and `opencode`, and stop cloning `Basic`.

- **Scope, reuse, and tests**: Good reuse of `resolveTerminalProfile`, `EffectOptions`, and `DoctorReport.warnings` (so `onboard` is never blocked), and focused test selection. Omits `coord profiles` subcommands and `Coordinator 1`, and relies on `defaults`-only mutation that fails under a running `Terminal.app`.

---

### Claude (`b3e580cdc62c6ccf7e2ea211be73fad08b1c31bd`)

1. **Plan claim / section**: `## Exact file list to be created` lists the seven `.terminal` files with spaces individually (omitting `templates/terminal-profiles/`), while `## Tests` backticks `templates/` and `## Alternatives Rejected` backticks `scripts/bootstrap.sh`.
   - **Rule**: `extractApprovedPaths` (`src/evidence.ts:169`) scans every section outside `Reuse and Scope` and `Review Dispositions`, drops tokens containing spaces (`isFileMapPath`, line 94), and treats every other valid backticked repo path as approved.
   - **Concrete failure**: None of the seven `.terminal` filenames are extracted directly; instead, the incidental backticked `templates/` in `## Tests` over-broadens approved paths to include `templates/hooks/` and `templates/product/`, and `scripts/bootstrap.sh` in `## Alternatives Rejected` becomes approved despite being explicitly rejected.
   - **Smallest correction**: List `templates/terminal-profiles/` explicitly in `## Exact file list to be created` and remove backticks from `templates/` and `scripts/bootstrap.sh` outside `Reuse and Scope`.

2. **Plan claim / section**: `## Problem and Design` section 2 imports exclusively via `open -g -a Terminal <file>`, polls `installed()` synchronously inside `install()`, and closes windows whose tabs all have `name of current settings` equal to the imported name.
   - **Rule**: Importing missing profiles must work when `Terminal.app` is not running (e.g., over headless SSH or from another terminal emulator) without launching `Terminal.app` or leaving stray default windows open, and window closure must only close windows newly created by the import.
   - **Concrete failure**: (a) Over headless SSH on macOS (no GUI WindowServer), `open -g -a Terminal` fails every time instead of completing cleanly via `defaults`/`plutil`; (b) when `Terminal.app` is not running on a desktop Mac, `open -g -a Terminal` launches `Terminal.app`, opens Terminal's own startup window in addition to the `.terminal` window(s), and Claude's close script never closes that stray startup window; (c) polling for several seconds inside synchronous `install()` blocks Node's thread without specifying a non-busy-wait mechanism.
   - **Smallest correction**: Detect whether `Terminal.app` is running (`pgrep -x Terminal`): use `defaults`/`plutil` when offline, and when running use AppleScript `open POSIX file` with pre/post window-ID diffing so only newly opened import windows are closed.

3. **Plan claim / section**: `## Problem and Design` section 4 authors templates using `Menlo` (without specifying font size) and newly chosen sRGB colors rather than the existing `Codex 1` settings as the shared template.
   - **Rule**: Per owner guidance, all terminal profiles must use the same font size and window size using the existing `Codex 1` settings as a template (`SFMono-Regular` 18pt, `80x70`, `useOptionAsMetaKey: true`, `deleteSendsBackspace: true`, `shellExitAction: 1`, `warnOnShellCloseAction: 0`), differing only in color (plus `name`/`WindowTitle`).
   - **Concrete failure**: Generated profiles ship with `Menlo` at an unspecified font size instead of matching `Codex 1`'s `SFMono-Regular` 18pt font and uniform window settings.
   - **Smallest correction**: Derive every bundled `.terminal` template from the sanitized `Codex 1` settings with identical font, font size (18pt), and dimensions (`80x70`) and distinct colors per profile.

4. **Plan claim / section**: `## Problem and Design` section 1 rewrites a saved `terminalProfile: "Basic"` back to the new default on reinstall ("Keep the saved agent's value unless it is absent or `Basic`").
   - **Rule**: Explicit owner overrides in `config.json` must be preserved on reinstall.
   - **Concrete failure**: An owner who deliberately set `claude` or `codex` (or `muse`) to `"Basic"` in `config.json` has their explicit choice overwritten back to `Claude 1` / `Codex 1` / `Muse 1` on reinstall and has that unwanted profile imported.
   - **Smallest correction**: Preserve any defined `savedAgent.terminalProfile` verbatim on reinstall (or at most restrict legacy migration strictly to `grok`/`muse`/`opencode`, never `claude`/`codex`, and document the choice clearly).

- **Scope, reuse, and tests**: Strong reuse (`DoctorReport.warnings`, `plutil -extract "Window Settings" raw`, `EffectOptions`, `VITEST` guard), tight scope, and realistic tests including fake CLI binaries and manual macOS verification notes. Omits `coord profiles` subcommands and `Coordinator 1`.

---

### Muse (`47805aabaebf7fbf63fe74762b5dd5ba94567051`)

1. **Plan claim / section**: `## Exact file list to be created` lists the six `.terminal` files with spaces individually without listing `templates/terminal-profiles/`.
   - **Rule**: `isFileMapPath` (`src/evidence.ts:94`) rejects tokens containing spaces.
   - **Concrete failure**: All six `.terminal` files are dropped from `approvedPaths`, causing implementation pin rejection in `evaluateEvidence`.
   - **Smallest correction**: Add `templates/terminal-profiles/` to `## Exact file list to be created`.

2. **Plan claim / section**: `## Reuse and Scope` lists profiles via AppleScript (`name of every settings set`), `## Exact File List to be changed or deleted` adds a fatal `DOCTOR_CODES` finding in `src/doctor.ts`, and `src/cli.ts` adds `--skip-terminal-profiles` only to `install` (not `onboard`).
   - **Rule**: (a) Read-only `coord doctor` must never launch `Terminal.app` or trigger macOS Automation prompts; (b) `coord onboard` must support the opt-out flag and must not fail `recordOwnerWorkspace` (`src/install.ts:1024`) or existing `home: null` doctor/onboard tests over missing Terminal profiles.
   - **Concrete failure**: (i) Running `coord doctor` when `Terminal.app` is closed launches `Terminal.app` via AppleScript and can trigger a TCC Automation dialog; (ii) `coord onboard` has no opt-out flag (`--skip-terminal-profiles` is wired only to `install`), and if Terminal import fails or is skipped, a fatal `DOCTOR_CODES` exit code stops `onboard` from writing `coord.ownerWorkspaceConfig`; (iii) without `home: null` gating in `doctor()`, existing `test/doctor.test.ts` tests fail on macOS.
   - **Smallest correction**: Read installed profile names via `defaults export com.apple.Terminal -` (not `osascript`), gate host profile checks on `home !== null` / non-`VITEST`, wire the opt-out flag on both `onboard` and `install`, and emit missing profiles as a `DoctorReport.warnings` entry (or non-blocking during `onboard`).

3. **Plan claim / section**: `## Exact File List to be changed or deleted` (`src/cli.ts`, `src/terminalProfiles.ts`) implements `install` via `open(1)` and adds `coord profiles reset` without closing opened import windows or handling `Terminal.app`'s duplicate-on-open behavior.
   - **Rule**: Installing profiles via `open(1)` must not leave shell windows open, and `coord profiles reset` must replace an existing customized profile in place rather than duplicating it or getting overwritten on Terminal exit.
   - **Concrete failure**: Running `open "Claude 1.terminal"` during `coord profiles reset` when `Claude 1` already exists causes macOS `Terminal.app` to create a duplicate `Claude 1 1` profile while leaving the customized `Claude 1` untouched; during `coord install`, calling `open(1)` without closing the spawned windows leaves up to six open shell windows on the desktop.
   - **Smallest correction**: Close only newly spawned import windows (by window-ID diff) during live `install`, and implement `reset` via `defaults`/`plutil` while refusing to run when `Terminal.app` is open.

4. **Plan claim / section**: `## Exact File List to be changed or deleted` (`src/setupWorkspace.ts`) keeps `grok` and `opencode` on `Basic`, does not preserve saved `terminalProfile` in `buildWorkspaceConfig`, and derives `.terminal` files from existing owner profiles without unifying font size and window size across all profiles (and `1 Muse` on this host has no font, dimensions, or colors).
   - **Rule**: Per owner guidance, all bundled profiles must share the same font size and window size using existing `Codex 1` settings as the template, with a distinct color for each profile; default onboarded agents (`DEFAULT_AGENTS` includes `grok`) should not be left on `Basic`.
   - **Concrete failure**: Default `coord onboard` still gives `grok` `Basic`, reinstalls clobber custom `terminalProfile` values in `config.json`, and profiles diverge in font size and window dimensions.
   - **Smallest correction**: Give `grok`, `muse`, and `opencode` distinct defaults and sanitized `Codex 1`-based templates with uniform font/window size and distinct colors, and preserve `savedAgent.terminalProfile` in `buildWorkspaceConfig`.

5. **Plan claim / section**: `## Tests` specifies `pnpm vitest run test/terminalProfiles.test.ts test/install.test.ts test/doctor.test.ts test/cli.test.ts`.
   - **Rule**: `vitest.config.ts` excludes `test/install.test.ts` and `test/cli.test.ts`, which belong exclusively to `vitest.system.config.ts`.
   - **Concrete failure**: That command silently excludes `test/install.test.ts` and `test/cli.test.ts`, giving false confidence while running zero tests from either file.
   - **Smallest correction**: Run `test/install.test.ts` and `test/cli.test.ts` with `--config vitest.system.config.ts`.

- **Scope, reuse, and tests**: Good module isolation (`src/terminalProfiles.ts`), but under-specifies `export`/`reset` mechanics and introduces real macOS runtime failures (`open` duplicates, unclosed windows, `osascript` in `doctor`).

---

### Codex (`42f77f7ac2deb418a6c0697cab9969b2776ce3c7`)

1. **Plan claim / section**: `## Reuse and Scope` items 4–5 create missing profiles by running `make new settings set` inside `tell application "Terminal"` via `/usr/bin/osascript`, and `## Alternatives Rejected` rejects `.terminal` files and `com.apple.Terminal` preferences.
   - **Rule**: The chosen profile creation mechanism must be supported by macOS `Terminal.app`'s AppleScript dictionary (`/System/Applications/Utilities/Terminal.app/Contents/Resources/Terminal.sdef`).
   - **Concrete failure**: `Terminal.sdef` line 342 declares `<element type="settings set" access="r">` (read-only), and `TTApplication` does not support `make` for `settings set`. Running `make new settings set` fails on every real macOS host with an AppleEvent error (`-2710` / `-10000`), so Codex's provisioner can never create a single profile on macOS even though its mocked-runner tests pass.
   - **Smallest correction**: Bundle sanitized `.terminal` XML property list templates under `templates/terminal-profiles/` (as described in issue 299) and import them via live `Terminal.app` `open POSIX file` (when running) or `defaults`/`plutil` (when offline).

2. **Plan claim / section**: `## Reuse and Scope` item 5 sets only background, text, and cursor RGB values on creation and omits font, font size, window size, and `Codex 1` template properties.
   - **Rule**: Per owner guidance, all terminal profiles must use the same font size and window size using the existing `Codex 1` settings as a template (`SFMono-Regular` 18pt, `80x70`), differing only in color.
   - **Concrete failure**: Even if creation were supported, created profiles would inherit arbitrary Terminal defaults for font, font size, and dimensions rather than matching `Codex 1`'s uniform window and font size.
   - **Smallest correction**: Derive all bundled `.terminal` templates from the sanitized `Codex 1` settings with identical font, font size, and `80x70` dimensions and distinct colors per profile.

3. **Plan claim / section**: `## Reuse and Scope` item 4 probes existing profiles exclusively through `osascript` against `Terminal.app` and omits `coord doctor` reporting.
   - **Rule**: Checking whether configured profiles already exist must not launch `Terminal.app` or trigger Automation prompts when `Terminal.app` is not running, and `coord doctor` should report missing configured profiles.
   - **Concrete failure**: Running `coord onboard` / `coord install` over SSH or from another terminal emulator launches `Terminal.app` or fails on Automation permission denial even when all configured profiles already exist; missing profiles remain invisible to `coord doctor`.
   - **Smallest correction**: Read existing profile names from `defaults export com.apple.Terminal -` (and Initial Settings when uninitialized) without invoking `osascript`, and add non-blocking missing-profile reporting in `src/doctor.ts`.

- **Scope, reuse, and tests**: Cleanest reuse of `buildWorkspaceConfig` saved-profile preservation, `hostTerminal`-style isolation, and zero-overbroadening file map, but the core `make new settings set` mechanism does not work on macOS.

---

### Antigravity (`fa02f717f58fb073e115b0532f20c0dc76e38d43`)

1. **Plan claim / section**: `## Exact file list to be created` (`templates/terminal-profiles/`) describes `Coordinator 1.terminal` without uniform `80x70` window dimensions or common `Codex 1` keys (`deleteSendsBackspace`, `useOptionAsMetaKey`, `shellExitAction`, `warnOnShellCloseAction`), gives `Cursor 1.terminal` and `Grok 1.terminal` the same deep burgundy/crimson background color, and does not specify uniform high-contrast `TextColor` across every dark-background template.
   - **Rule**: Per owner guidance, every bundled `.terminal` profile must use the existing `Codex 1` settings as a template (identical font `SFMono-Regular` 18pt and `80x70` window size, stripped of `CommandString` and `RunCommandAsShell`) with a distinct color per profile.
   - **Concrete failure**: Following the plan as written yields mismatched window dimensions on `Coordinator 1.terminal` and indistinguishable colors between `Cursor 1` and `Grok 1`.
   - **Smallest correction**: Base all 8 `.terminal` files strictly on the sanitized `Codex 1` template (`SFMono-Regular` 18pt, `columnCount: 80`, `rowCount: 70`, `deleteSendsBackspace: true`, `useOptionAsMetaKey: true`, `ShowRepresentedURLPathInTitle: true`, `ShowTerminalInDockIcon: true`, `shellExitAction: 1`, `warnOnShellCloseAction: 0`, no `CommandString` / `RunCommandAsShell` / `BackgroundImageBookmark`) and assign all 8 profiles strictly distinct background colors (e.g., giving `Grok 1` a distinct dark indigo/slate palette separate from `Cursor 1`'s burgundy) with crisp legible text colors.

2. **Plan claim / section**: `## Exact File List to be changed or deleted` (`src/doctor.ts`, `src/install.ts`) and `## Risks and Mitigations` add a fatal `DOCTOR_CODES.terminalProfiles = 24` finding while `install()` warns-and-continues on live-import failure (such as Automation `-1743`) and `onboard()` only writes `coord.ownerWorkspaceConfig` when `report.exitCode === 0` (`src/install.ts:1024`).
   - **Rule**: A cosmetic Terminal Automation denial or an unbundled custom `terminalProfile` in `config.json` must not abort `onboard()`'s workspace registration (`recordOwnerWorkspace`) when the Git/hook/clone installation itself succeeded.
   - **Concrete failure**: Running `coord onboard` (without `--no-terminal-profiles`) from iTerm2/VS Code while `Terminal.app` is open and Automation permission is denied — or re-onboarding a workspace whose `config.json` names a custom profile not yet created — causes `doctor()` to return exit code `24`, preventing `onboard()` from recording `coord.ownerWorkspaceConfig` and breaking `coord <issue>` / `coord manual`.
   - **Smallest correction**: Report missing configured Terminal profiles via `DoctorReport.warnings` (just like tracked hook warnings in `src/doctor.ts`) rather than a fatal `DOCTOR_CODES` exit code, so `coord doctor` clearly reports missing profiles and remedies without breaking `coord onboard` workspace registration.

3. **Plan claim / section**: `## Exact file list to be created` (`src/terminalProfiles.ts`) runs `/usr/bin/plutil` against `<home>/Library/Preferences/com.apple.Terminal.plist` whenever `home` is an explicit string directory, which includes ~40 existing `installOnce` calls in `test/install.test.ts` (`home: join(fixture.workspaceRoot, "home")`) and `test/onboard.test.ts:295`.
   - **Rule**: Existing `test/install.test.ts` and `test/onboard.test.ts` system tests (some already near timeout) must remain fast and deterministic without spawning unnecessary per-profile `plutil` subprocesses during unrelated tests.
   - **Concrete failure**: Spawning multiple `/usr/bin/plutil` subprocesses per profile inside every `installOnce` call slows `test/install.test.ts` and `test/onboard.test.ts` on macOS (risking the 15s test timeout) and creates `home/Library/Preferences/com.apple.Terminal.plist` inside fixtures whose tests only intend to exercise Git/hook/trust wiring.
   - **Smallest correction**: Follow the `VITEST` guard (`src/cli.ts:1189`) so real host/subprocess Terminal provisioning defaults to `null` under `VITEST` unless an explicit `terminalProfileBackend` (or explicit plist-store option in `test/terminalProfiles.test.ts` / dedicated install tests) is passed.

- **Scope, reuse, and tests**: Correctly identifies the `isFileMapPath` space-token rule (`templates/terminal-profiles/`), handles both running and offline `Terminal.app` safely, covers `coord profiles list|install|export|reset` with safe running-Terminal reset refusal and export sanitization, and keeps test commands aligned with `vitest.config.ts` vs `vitest.system.config.ts`. Adding `docs/repo-map.md` to the change list would keep the module table in sync as well.

## Conclusion

None of the five plans is ready to implement without targeted corrections:

- **Codex (`42f77f7ac2deb418a6c0697cab9969b2776ce3c7`)** has a fundamental macOS blocker: `Terminal.sdef` marks `settings set` read-only, so `make new settings set` cannot create profiles on macOS; it also omits font/window-size parity with `Codex 1` and `coord doctor`.
- **Grok (`b13c1421429c7fde60da50836e48d393779f283d`)** fails `extractApprovedPaths` on its space-named `.terminal` files, breaks when `Terminal.app` is running (`defaults` overwritten on exit / stale in-memory cache), and leaves `grok`/`muse`/`opencode` on `Basic` while clobbering custom `terminalProfile` on reinstall.
- **Muse (`47805aabaebf7fbf63fe74762b5dd5ba94567051`)** fails `extractApprovedPaths` on space-named `.terminal` files, invokes `osascript` in read-only `doctor`, breaks `onboard` (no opt-out flag + fatal doctor code), duplicates profiles on `reset` / leaks windows on `open`, and names an invalid `vitest` command.
- **Claude (`b3e580cdc62c6ccf7e2ea211be73fad08b1c31bd`)** has a crisp, minimal scope with non-blocking doctor warnings and verified `plutil -extract "Window Settings" raw` reads, but leaks over-broad backticked paths (`templates/`, `scripts/bootstrap.sh`), lacks an offline `defaults`/`plutil` path (leaving stray startup windows or failing over SSH), uses `Menlo` instead of the `Codex 1` template, and silently overwrites deliberate `"Basic"` overrides.
- **Antigravity (`fa02f717f58fb073e115b0532f20c0dc76e38d43`)** is the strongest foundation — it is the only plan that properly approves `templates/terminal-profiles/` under `isFileMapPath`, handles both live and offline `Terminal.app` without duplicate creation or exit-time clobber, preserves custom `terminalProfile` values, and specifies sanitized export and safe `reset` — and needs three small revisions before implementation: (1) derive all 8 bundled `.terminal` files uniformly from the sanitized `Codex 1` template (`SFMono-Regular` 18pt, `80x70`) with strictly distinct colors per profile (including separating `Grok 1` from `Cursor 1`), (2) report missing Terminal profiles via `DoctorReport.warnings` instead of a fatal `DOCTOR_CODES` exit code so `onboard` never blocks on cosmetic Automation denials, and (3) guard default host provisioning under `VITEST` behind explicit backend injection so unrelated `test/install.test.ts` and `test/onboard.test.ts` suites stay fast and isolated.
