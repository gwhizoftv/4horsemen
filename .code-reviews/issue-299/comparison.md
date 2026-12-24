## Comparison

All five bound implementation pins stay strictly within the 18 product files approved by the selected plan (`d6278487efcfbf281ea6854a7d28509f6caeb84e`), delete no files, preserve existing workspace/install/tmux lifecycles, and reuse `agentOwnerUiDefaults`, `resolveTerminalProfile`, `EffectOptions`, `DoctorReport.warnings`, and `booleanFlags`/`flagIsSet`.

### Pins Compared

- `grok`: `44bf69a55b85d182faf400420c135bce5e7e0923`
- `claude`: `28174034d8353205c2d6388d4c6b9616b8c5248d`
- `antigravity`: `610a2be7e4ff932ccde8db7978c226243eb09df5`
- `codex`: `61b2bd7597bb51ce66d9253c54ec011dd1080c75`
- `muse`: `c60d67dab8c987166ed818c7b3fafbcd1b2e0df4`

### Checks Run During This Comparison

- Validated all 35 bundled `.terminal` files (7 per pin) on macOS with `PropertyListSerialization` and AppKit `NSKeyedUnarchiver` (`NSFont` and `NSColor` converted to `.sRGB`), plus key-set and metadata checks against the selected plan.
- Compiled all 5 AppleScripts with `osacompile` (all 5 compiled with exit code 0).
- Tested `plutil -extract "Window Settings" raw [-expect dictionary] -o - -` on synthetic XML plists (present, absent key, and corrupt input) and pure `osascript` string/list equality with and without `considering case` (without addressing `Terminal.app`).
- Read `/System/Applications/Utilities/Terminal.app` scripting definitions via `sdef` (read-only) to confirm `settings set` property `name` is read-write (`<property name="name" code="pnam" type="text">`).
- The plan's required live macOS `Terminal.app` check (importing a bundled and custom profile in a running Terminal, closing the import window without prompting, confirming unchanged defaults/startup and persistence across quit/reopen, and comparing two attached tmux windows) was not run here because it modifies user-wide Terminal settings.

### Summary Table

| Pin | `.terminal` AppKit Unarchive | `src/terminalProfiles.ts` LOC | Key Strengths | Blocking / Significant Defects |
| --- | --- | --- | --- | --- |
| `claude` (`28174034d8353205c2d6388d4c6b9616b8c5248d`) | Pass (exact sRGB + `Codex 1` XML font, v2.09) | 226 | Smallest change; 64 MiB `maxBuffer`; in-script `not running` check; `try` around window inspection; waits for import window; escaped log names; clean test reuse | Missing `considering case` on `exists settings set` and default/startup equality; `doctor()` does not catch `readdirSync`/`host.installed()` throws; missing `-expect dictionary` on `plutil` |
| `codex` (`61b2bd7597bb51ce66d9253c54ec011dd1080c75`) | Pass (exact sRGB + `Codex 1` XML font, v2.09) | 229 | Lean; `pgrep -u`; `plutil -expect dictionary`; `try/catch` around `host.installed()` for both install & doctor; skips `doctor()` Terminal read on `onboard --no-terminal-profiles`; handles filename-stem rename fallback (`Coord Temporary Import`) | No `maxBuffer` on `defaults export` (fails with `ENOBUFS` above 1 MiB); early `exit repeat` on first non-empty `snapshots` strands `"Coord Temporary Import"` and aborts polling; unwrapped window access throws if any window closes mid-poll; missing `considering case` on `exists` and default/startup |
| `antigravity` (`610a2be7e4ff932ccde8db7978c226243eb09df5`) | Pass (exact sRGB + `Codex 1` XML font, v2.09) | 461 | 16 MiB `maxBuffer`; consistent `considering case` everywhere in AppleScript; `saving no`; `try` around window inspection; stock-profile fallback | Over 2x larger than `claude`/`codex`; no `if application "Terminal" is not running` guard before `tell application "Terminal"` (and no `pgrep -u`); uncaught `host.installed()` throw; raw unescaped control chars logged on invalid name; missing `-expect dictionary` |
| `grok` (`44bf69a55b85d182faf400420c135bce5e7e0923`) | **FAIL** (all 7 files throw `NSKeyedUnarchiver` error 4864 on all 3 colors) | 337 | 16 MiB `maxBuffer`; `saving no` | Broken `.terminal` color archives (`NSRGB` encoded as `<string>` instead of `<data>`); dead `terminalProfileWindowChoiceScript` not used by `importAppleScript`; `$&` corruption in raw `.replace()`; no `not running` guard; early poll exit leaves import window open; `.trim()` corrupts spaced names; duplicated CLI fixture boilerplate |
| `muse` (`c60d67dab8c987166ed818c7b3fafbcd1b2e0df4`) | **FAIL** (all 7 files decode to black-on-black `sRGB(0,0,0)`) | 327 | Stock-profile helper | Fabricated `NSRed`/`NSGreen`/`NSBlue` color archive keys decode to black-on-black; `src/setupWorkspace.ts` migrates retained `cursor` `"Basic"` to `"Cursor 1"`; `plutil` errors silently become empty set; `dryRun` skips validation; no `Already installed` log lines; `open -g --` relies on file association; doc/code mismatch on `--no-terminal-profiles`; weak template key test & missing CLI dry-run test |

---

### Findings by Implementation Pin

#### `claude` (`28174034d8353205c2d6388d4c6b9616b8c5248d`)

1. **`src/terminalProfiles.ts:69,76,80,87`** — Every profile-name comparison in `IMPORT_SCRIPT` must use case-sensitive matching (`considering case`) to match `missingTerminalProfiles` (`Set.has`) and `IMPORT_WINDOW_HANDLER` (line 37). Because lines 69, 76, 80 (`exists settings set profileName`) and line 87 (`selected is not {name of default settings, name of startup settings}`) run outside `considering case`, AppleScript evaluates strings case-insensitively (`{"Basic", "Basic"} is not {"basic", "Basic"}` returns `false`): if Terminal has `"claude 1"` while config requests `"Claude 1"`, `missingTerminalProfiles` flags `"Claude 1"` missing, `IMPORT_SCRIPT` returns `"exists"` without importing, and `coord doctor` warns indefinitely; a case-only change to default or startup settings on line 87 is also silently missed. (Additionally, line 83 `close (first window whose id is opened)` omits `saving no`.)
   ```applescript
   -- Fails without `considering case`: returns "false" instead of "true"
   osascript -e 'return ({"Basic", "Basic"} is not {"basic", "Basic"})'
   ```

2. **`src/terminalProfiles.ts:103,142-144,154-156` and `src/doctor.ts:560`** — Terminal profile reads are cosmetic and must never throw out of `doctor()` (which runs during `coord onboard` before recording the workspace). `profileFiles(STOCK_PROFILES)` calls `readdirSync` without `try/catch`, and neither `missingTerminalProfiles` nor `doctor()` catches exceptions from `host.installed()`. If `Initial Settings` exists but is unreadable (`EACCES`) or an injected host's `installed()` throws, `doctor()` throws an uncaught error instead of returning exit code 0 with no Terminal warning.
   ```ts
   expect(() => doctor({
     coordRoot, productRoot, home: null,
     terminalProfileHost: { installed: () => { throw new Error("EACCES"); }, importProfile: () => ({ status: "exists" }) }
   })).not.toThrow();
   ```

3. **`src/terminalProfiles.ts:100`** — Extracting `Window Settings` must require a dictionary (`plutil -extract "Window Settings" raw -expect dictionary -o - -`). Without `-expect dictionary`, a corrupted plist where `Window Settings` is a non-dictionary scalar exits 0 and emits that scalar string as a fake installed profile name instead of returning `null`.
   ```ts
   // Stub `defaults` to output `<plist><dict><key>Window Settings</key><string>Claude 1</string></dict></plist>`
   expect(darwinTerminalProfileHost.installed()).toBeNull();
   ```

4. **`src/terminalProfiles.ts:107`** — `pgrep -x Terminal` checks all users on a multi-user macOS machine rather than scoping to the current user (`pgrep -u <uid> -x Terminal`). Line 67's `if application "Terminal" is not running` prevents an unintended launch, so this is non-fatal, but scoping `pgrep` avoids spawning `osascript` needlessly when only another logged-in user has Terminal open.

5. **`src/terminalProfiles.ts:163-170`** — Custom profile names are written to a fixed `profile.terminal` file relying on `<key>name</key>` rather than the filename stem. As noted in the plan's Risks section, if macOS Terminal names an imported `.terminal` set after the file stem (`"profile"`) instead of `<key>name</key>`, custom names will not import under `name`. The required real macOS check must verify this before acceptance; if Terminal uses the filename stem, a guarded rename (similar to Codex's `Coord Temporary Import` approach, without its early-exit/unwrapped-window bugs) is needed.

---

#### `codex` (`61b2bd7597bb51ce66d9253c54ec011dd1080c75`)

1. **`src/terminalProfiles.ts:109-114`** — Reading `com.apple.Terminal` via `defaults export com.apple.Terminal -` must configure a `maxBuffer` larger than Node's 1 MiB default, because Terminal preferences embed base64-encoded fonts, color archives, and background image bookmarks across every saved profile. `read` on line 109 omits `maxBuffer`, so any Mac whose exported `com.apple.Terminal` plist exceeds 1,048,576 bytes causes `spawnSync` to fail with `ENOBUFS` (`prefs.status === null`); `installed()` permanently returns `null`, preventing both `coord install` and `coord doctor` from provisioning or checking profiles.
   ```ts
   // Stub `defaults` on PATH to emit a valid XML plist > 1.1 MiB containing <key>Claude 1</key>
   expect(darwinTerminalProfileHost.installed()?.has("Claude 1")).toBe(true);
   ```

2. **`src/terminalProfiles.ts:67-82`** — The import poll loop must keep waiting until the newly opened import window matching `importName` is found (or timeout expires), and must never strand `"Coord Temporary Import"` un-renamed. Line 67 checks `if snapshots is not {}` and unconditionally runs `exit repeat` at line 82 even when `candidate is missing value`. If any unrelated Terminal window opens during the first poll (before the import window appears or alongside it), the loop exits immediately without renaming `"Coord Temporary Import"` to `wanted` (line 76); line 86 returns `"unconfirmed"` (`skipped`), halting all remaining imports and leaving an orphaned `"Coord Temporary Import"` profile in Terminal that causes `"conflict"` on line 46 for every future custom-profile import.
   ```applescript
   -- Fix sketch: only `exit repeat` when `candidate is not missing value` (and if the loop finishes
   -- without a unique window but `settings set importName` exists uniquely, still rename it to `wanted`).
   ```

3. **`src/terminalProfiles.ts:60-65`** — Per-window queries inside the poll loop (`window id (contents of wid)`, `count tabs of w`, `name of current settings of tab 1 of w`) must be wrapped in `try ... end try` so concurrent window lifecycle changes cannot abort the import. Because lines 60–65 have no `try` block, if any unrelated Terminal window closes between `set liveIds to id of every window` (line 59) and line 62–64, AppleScript raises an unhandled error (`Can't get window id ...`), `osascript` exits non-zero, the import window remains open, any `"Coord Temporary Import"` profile remains un-renamed, and `importProfile` returns `skipped`, stopping all remaining profiles.
   ```applescript
   -- Fix sketch: wrap lines 61-64 in `try ... end try` so closed windows are skipped safely.
   ```

4. **`src/terminalProfiles.ts:45-46,69,85`** — `exists settings set wanted` (line 45), `exists settings set importName` (line 46), `name of current settings of tab 1 of w is importName` (line 69), and default/startup name comparisons (line 85) must run inside `considering case` to agree with `chooseImportWindow` (line 23), lines 71–76, and JS `Set.has`. Outside `considering case`, a case-only profile match returns `"exists"` while `missingTerminalProfiles` continues reporting it missing, and line 85 misses case-only default/startup changes.
   ```applescript
   osascript -e 'return ("Claude 1" is "claude 1")' -- returns true without `considering case`
   ```

---

#### `antigravity` (`610a2be7e4ff932ccde8db7978c226243eb09df5`)

1. **`src/terminalProfiles.ts:87-90,242`** — `coord install` must never launch `Terminal.app` when it is not running for the current user. Line 242 runs `pgrep -x Terminal` without `-u <uid>`, and `IMPORT_PROFILE_APPLESCRIPT` line 90 immediately calls `my profileExists(targetName)` (entering `tell application "Terminal"` on line 76) without first checking `if application "Terminal" is not running then return "not-running"`. If Terminal quits between `pgrep` and `osascript`, or another logged-in user on a multi-user Mac is running Terminal while the current user is not, `tell application "Terminal"` launches Terminal.app and opens an unrelated startup window.
   ```applescript
   -- Fix sketch: add `if application "Terminal" is not running then return "not-running"` at line 90
   -- before `my profileExists(targetName)`, and pass `-u <uid>` to `pgrep` at line 242.
   ```

2. **`src/terminalProfiles.ts:321,360` and `src/doctor.ts:569`** — Profile inspection must never throw out of `install()` or `doctor()`. Neither `missingTerminalProfiles` (line 321), `syncTerminalProfiles` (line 360), nor `doctor()` (`src/doctor.ts:569`) wraps `host.installed()` in `try/catch`, so a throwing host crashes `install()` or `doctor()` instead of warning or staying silent.
   ```ts
   expect(() => syncTerminalProfiles({
     host: { installed: () => { throw new Error("boom"); }, importProfile: () => ({ status: "exists" }) },
     config, installRoot, options: effects
   })).not.toThrow();
   ```

3. **`src/terminalProfiles.ts:375`** — Invalid profile names containing control characters must be escaped before logging to stdout. Line 375 interpolates raw `${name}` directly (`  ! ${name} — Warning: ...`), so a config entry containing ANSI escape sequences (e.g. `\u001b[31m`) or carriage returns writes raw terminal control characters to the operator's terminal.
   ```ts
   // Configure agent.terminalProfile = "Bad\u001b[31mName" and capture `options.log`:
   expect(output).not.toContain("\u001b");
   ```

4. **`src/terminalProfiles.ts:227`** — Same missing `-expect dictionary` on `plutil -extract "Window Settings" raw -o - -` as `claude` (a non-dictionary `Window Settings` scalar exits 0 instead of returning `null`). Also shares `claude`'s reliance on `profile.terminal` + `<key>name</key>` pending the live macOS check.

5. **Scope and minimalism (`src/terminalProfiles.ts`, 461 LOC)** — At 461 lines (more than 2x `claude`'s 226 and `codex`'s 229 lines), `antigravity` adds extra exported surface (`formatMissingTerminalProfilesWarning`, `BUILTIN_STOCK_PROFILES`, `IMPORT_PROFILE_APPLESCRIPT`) and ~255 lines in `test/install.test.ts` (vs ~145 in `claude` and ~150 in `codex`) without solving more of the issue.

---

#### `grok` (`44bf69a55b85d182faf400420c135bce5e7e0923`)

1. **`templates/terminal-profiles/Claude 1.terminal:5,52,72` (and all 6 other `.terminal` files)** — Every bundled `BackgroundColor`, `TextColor`, and `TextBoldColor` archive must decode cleanly via macOS `NSKeyedUnarchiver` to an `NSColor`. In all 7 files, the inner XML keyed archive encodes `<key>NSRGB</key>` pointing to `<string>0 0.569 0.575 1</string>` instead of `<data>` bytes. On macOS, `NSKeyedUnarchiver.unarchivedObject(ofClass: NSColor.self, from:)` fails on all 21 color archives with `NSCocoaErrorDomain Code=4864` (`value for key (NSRGB) is not a blob of bytes`), so Terminal.app cannot decode any bundled profile's colors. Grok's own test (`test/install.test.ts:1839-1881`) missed this because it regex-parsed `<string>` rather than validating `NSKeyedArchiver` binary/data fields.
   ```swift
   // Fails on every templates/terminal-profiles/*.terminal file in grok-44bf69a5:
   let color = try NSKeyedUnarchiver.unarchivedObject(ofClass: NSColor.self, from: bgData)
   ```

2. **`src/terminalProfiles.ts:115-175`** — The window-selection handler exercised by the macOS test must be the same handler invoked by `importAppleScript`, the script must wait for the import window before checking open windows, it must check `if application "Terminal" is not running` before `tell application "Terminal"`, and comparisons must use `considering case`. `terminalProfileWindowChoiceScript` (lines 115–127) is dead code never included in `importAppleScript` (lines 129–175); line 132 enters `tell application "Terminal"` without checking whether Terminal is running (risking a launch on a `pgrep` race or multi-user Mac); lines 142–148 `exit repeat` as soon as `exists settings set profileName` is true without waiting for the import window to open, then inspect `windows` only once (leaving the import window open whenever window creation lags behind profile registration); and lines 134, 157, and 168–169 omit `considering case`.
   ```ts
   expect(importAppleScript).toContain("chooseImportWindow(");
   ```

3. **`src/terminalProfiles.ts:238-241`** — Replacing `<key>name</key><string>...</string>` for custom profile names must not interpret JavaScript `String.prototype.replace` `$`-patterns. Line 238 passes a template string `` `<key>name</key>\n\t<string>${xmlEscape(name)}</string>` `` rather than a replacer callback, so any custom profile name containing `$&`, `` $` ``, `$'`, or `$$` expands into nested XML tags and produces a malformed plist.
   ```ts
   // Custom name 'Team $& Ops' produces invalid XML containing nested `<key>name</key>` inside `<string>`
   const host = fakeHost();
   // install with terminalProfile: 'Team $& Ops' -> assert plutil -lint passes on imported file
   ```

4. **`src/terminalProfiles.ts:89,105-107,207`** — Raw `plutil` profile names must not be `.trim()`med (line 89 corrupts names with leading/trailing spaces); `readInstalledProfileNames` (line 105) matches `/Could not extract/` too broadly instead of specifically absent key path (and lacks `-expect dictionary`); and `importThroughTerminal` (line 207) drops `"changed-default"` and `"changed-startup"` into generic `skipped` instead of reporting that the profile was imported while default/startup changed. Also `test/cli.test.ts:2927-3003` duplicates fixture creation instead of reusing `installedWorkspace` and `installArgs`.

---

#### `muse` (`c60d67dab8c987166ed818c7b3fafbcd1b2e0df4`)

1. **`templates/terminal-profiles/Claude 1.terminal:5,65,92` (and all 6 other `.terminal` files)** — Every bundled `BackgroundColor`, `TextColor`, and `TextBoldColor` archive must decode via macOS AppKit `NSKeyedUnarchiver` to the specified background sRGB and white (`1, 1, 1`) text. All 7 files fabricate non-existent `NSColor` archiver keys (`NSColorSpace: 2`, `NSRed`, `NSGreen`, `NSBlue`, `NSAlpha`). AppKit's `NSColor initWithCoder:` ignores those keys and unarchives `BackgroundColor`, `TextColor`, and `TextBoldColor` in all 7 files to pure black `sRGB(0.000, 0.000, 0.000)` — unreadable black-on-black terminal windows. Muse's test (`test/install.test.ts:1966-1971`) read those fabricated tags directly and never caught the bug.
   ```swift
   // On every templates/terminal-profiles/*.terminal file in muse-c60d67da,
   // BackgroundColor, TextColor, and TextBoldColor all decode to sRGB (0.000, 0.000, 0.000).
   ```

2. **`src/setupWorkspace.ts:223,231,248-250`** — Reinstall must migrate saved `"Basic"` ONLY on exact agent ids `grok`, `muse`, and `opencode`, and must keep a saved `"Basic"` on a retained `cursor` seat while matching saved profiles strictly by `saved.id === agent`. Line 231 checks `BASIC_MIGRATING_SEATS.has(agentSeat(agent))`, where `agentSeat("cursor")` returns `"grok"` (`src/state.ts:214`), silently overwriting a retained `cursor` seat's explicit `"Basic"` with `"Cursor 1"`. Line 249 also matches `(isGrokSeat(agent) && isGrokSeat(saved.id))`, crossing `cursor` and `grok` ids.
   ```ts
   const config = buildWorkspaceConfig({
     ...baseInput, agents: ["cursor"],
     saved: { ...savedConfig, agents: [{ ...savedCursorAgent, id: "cursor", terminalProfile: "Basic" }] }
   }, stamp);
   expect(config.agents[0]?.terminalProfile).toBe("Basic"); // fails: returns "Cursor 1"
   ```

3. **`src/terminalProfiles.ts:152-155`** — A failed `plutil` read (corrupt plist, missing binary, timeout, or exceeded 4 MiB `maxBuffer` on line 37) must return `null` so install warns without importing and doctor stays silent, rather than returning an empty set. Line 154 returns `new Set()` for every `!names.ok`, treating all `plutil` errors as "no profiles installed" and causing `install` to attempt importing already-installed profiles and `doctor` to emit false warnings.
   ```ts
   // Stub `defaults` to exit 0 with corrupt output and `plutil` to exit 1 with "Property List error":
   expect(pathTerminalProfileHost().installed()).toBeNull(); // fails: returns Set(0)
   ```

4. **`src/terminalProfiles.ts:93-120`** — `liveImportScript` must guard against launching a closed Terminal, open the `.terminal` file directly through `Terminal.app` rather than shell file associations, wait for the import window, use `considering case`, and close with `saving no`. Line 93 omits `if application "Terminal" is not running`; line 99 runs `do shell script "open -g -- "` (which breaks if another app owns `.terminal`); lines 101–104 exit the repeat loop as soon as `exists settings set profileName` is true without waiting for the window to open; lines 65, 94, 102, 124 omit `considering case`; and line 119 omits `saving no`.

5. **`src/terminalProfiles.ts:268-285` and `docs/setup-workspace.md:646` / `src/install.ts:1072`** — `syncTerminalProfiles` must validate profile names (including whitespace-only names) and template availability before `dryRun`, and log `Already installed` for already-present names. Line 269 returns `Would install` inside `if (options.dryRun)` before checking invalid names (line 281, which checks `name === ""` and accepts `"   "`) or missing templates (line 285), so dry-run reports planned installs that real install cannot perform; iterating only `missing` also suppresses `Already installed` output. Separately, `docs/setup-workspace.md:646` claims `--no-terminal-profiles` skips all Terminal access, whereas `src/install.ts:1072` still forwards `options.terminalProfileHost` to `doctor()` during `onboard`.

6. **`test/install.test.ts:1954` and `test/cli.test.ts:2613-2633`** — Template key validation must inspect all top-level keys, and CLI tests must cover `install --dry-run`. `test/install.test.ts:1954` slices `text.split("<data>")[0]`, which stops at `BackgroundColor` (the first key) and skips every remaining key in the plist; `test/cli.test.ts` never tests `install --dry-run` with a fake host.

---

### Scope, Reuse, and Test Coverage Comparison

- **Scope & file map**: All 5 pins modified the exact same 18 product files (`src/terminalProfiles.ts`, 7 `.terminal` files, `src/setupWorkspace.ts`, `src/install.ts`, `src/doctor.ts`, `src/cli.ts`, 3 test files, 3 docs). None touched `src/tmux.ts`, `scripts/bootstrap.sh`, uninstall, or `githooks/`.
- **Minimalism**: `claude` (226 LOC) and `codex` (229 LOC) are the leanest and cleanest implementations of `src/terminalProfiles.ts`. `grok` (337 LOC) and `muse` (327 LOC) are mid-sized, while `antigravity` (461 LOC) is unnecessarily verbose.
- **Test reuse & focus**: `claude` and `codex` both closely match the plan's 5 install tests, 3 updated default expectations, doctor test, and paired `onboard`/`install` CLI tests while reusing `installedWorkspace`, `installArgs`, and `installOnce`. `codex` additionally verifies `installed()` is not called under `onboard --no-terminal-profiles` and tests `$&` in custom profile names. `antigravity` covers all required cases but adds more verbose test boilerplate. `grok` duplicates CLI fixture creation instead of reusing `installedWorkspace`/`installArgs` and tests a dead AppleScript handler. `muse` misses `install --dry-run` in `test/cli.test.ts` and checks only keys before the first `<data>` tag in `test/install.test.ts`.

### Recommendation

1. **Select `claude` (`28174034d8353205c2d6388d4c6b9616b8c5248d`)** as the winning implementation for a small, targeted revision pass:
   - It ships valid AppKit-verified `.terminal` archives, has the smallest and clearest code footprint (226 LOC), handles >1 MiB Terminal plists (64 MiB `maxBuffer`), guards against launching a closed Terminal inside AppleScript, waits properly for the import window with `try`-wrapped window inspection, escapes logged profile names, and has clean, focused tests.
   - Required fixes before final acceptance: (a) wrap `exists settings set` and default/startup comparisons in `considering case` and add `saving no` on window close (`src/terminalProfiles.ts:69,76,80,83,87`); (b) wrap `profileFiles(STOCK_PROFILES)` and `host.installed()` in `try/catch` so `doctor()` can never throw (`src/terminalProfiles.ts:103,142-144,154-156`); (c) add `-expect dictionary` to `plutil` (`src/terminalProfiles.ts:100`) and `-u <uid>` to `pgrep` (`src/terminalProfiles.ts:107`); (d) run the plan's mandatory live macOS `Terminal.app` check (and if Terminal names custom imports after the filename stem rather than `<key>name</key>`, incorporate a guarded rename step).
2. **`codex` (`61b2bd7597bb51ce66d9253c54ec011dd1080c75`)** is a strong runner-up with several good defensive touches (`-u` on `pgrep`, `-expect dictionary`, `try/catch` around `host.installed()` in `doctor()`, skipping `doctor()` Terminal access under `onboard --no-terminal-profiles`), but requires fixing its missing `maxBuffer` (`ENOBUFS` >1 MiB), early `exit repeat` stranding `"Coord Temporary Import"`, unwrapped window lookup in AppleScript, and missing `considering case`.
3. **`antigravity` (`610a2be7e4ff932ccde8db7978c226243eb09df5`)** is functionally viable on `.terminal` archives and case-sensitive AppleScript, but is over twice the size of `claude`/`codex` and still needs the in-script `not running` / `pgrep -u` guard, `try/catch` around `host.installed()`, escaped invalid-name logging, and `-expect dictionary`.
4. **Reject `grok` (`44bf69a55b85d182faf400420c135bce5e7e0923`) and `muse` (`c60d67dab8c987166ed818c7b3fafbcd1b2e0df4`)**: both ship `.terminal` files whose color archives fail or decode to black-on-black under macOS AppKit `NSKeyedUnarchiver`, alongside multiple behavioral defects (`grok`'s dead window-choice script and `$&` XML corruption; `muse`'s `cursor` `"Basic"` migration regression and `plutil` error conflation).
