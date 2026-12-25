# Issue 299 implementation comparison

## Comparison

Bound pins:

- grok `44bf69a55b85d182faf400420c135bce5e7e0923`
- claude `28174034d8353205c2d6388d4c6b9616b8c5248d`
- antigravity `610a2be7e4ff932ccde8db7978c226243eb09df5`
- codex `61b2bd7597bb51ce66d9253c54ec011dd1080c75`
- muse `c60d67dab8c987166ed818c7b3fafbcd1b2e0df4`

Selected plan: Claude revision `d6278487efcfbf281ea6854a7d28509f6caeb84e`.

All five pins stay inside the approved product map: `src/setupWorkspace.ts`, `src/install.ts`, `src/doctor.ts`, `src/cli.ts`, `src/terminalProfiles.ts`, `templates/terminal-profiles/`, `test/install.test.ts`, `test/doctor.test.ts`, `test/cli.test.ts`, and the three docs. Each adds the planned module and exactly seven templates. Each reuses `resolveTerminalProfile`, `agentOwnerUiDefaults`, `EffectOptions`, doctor `warnings`, and the existing install/doctor/cli test files. None adds a dependency, a `coord profiles` command, a doctor finding class, or a change to tmux, uninstall, or bootstrap.

Shared behavior that matches the plan:

- Defaults become Grok 1, Muse 1, and OpenCode 1. Saved names are kept. Saved `Basic` migrates only on grok, muse, and opencode.
- Install and onboard import missing configured names after the config write. `--no-terminal-profiles` skips Terminal access. Dry-run reads names and does not import.
- Doctor warns and leaves the exit code unchanged, so onboard can still record the workspace.
- The default host is null off macOS and under `VITEST`.
- Templates use SFMono-Regular 18 pt, 80×70, white text, the plan background colors, and the allowed key set. `CommandString`, `RunCommandAsShell`, and `WindowTitle` are absent.
- Tests cover missing-only import, repeat no-op, unreadable host, skip-stops-remaining, name preservation, custom-name import, template geometry and colors, window-choice on plain records, CLI opt-out, and denied import with exit 0.

None of the five pins records the required live macOS import check.

Claude `28174034d8353205c2d6388d4c6b9616b8c5248d` follows the selected plan most closely. `readInstalled` returns null on export or unexpected extract failure, treats a missing `Window Settings` key as empty, and unions stock Initial Settings names. Import waits until the profile exists and one new one-tab window can be chosen, then closes only that window. Custom files use a fixed name in a private directory, mode `0600`, and `agentOwnerUiDefaults` for the donor template. The live script uses the same `IMPORT_WINDOW_HANDLER` the test runs. Tests distinguish a missing key from a property-list error, pass the name and file as `osascript` arguments, and cover doctor silence when the list is unreadable.

Antigravity `610a2be7e4ff932ccde8db7978c226243eb09df5` is close. Stock names are applied in `missingTerminalProfiles` and `syncTerminalProfiles` rather than inside `installed()`. The import loop waits for both the profile and a unique window. Custom XML rewrite requires exactly one name key. An extra `home === null` skip is redundant under `VITEST`, where the default host is already null. Coverage is focused and includes host-command fakes and the window handler.

Grok `44bf69a55b85d182faf400420c135bce5e7e0923` matches the plan’s defaults, preservation, wiring, templates, and most tests. Two host defects remain: raw-name parsing treats any output that starts with `<` as XML, and the import poll stops as soon as the settings set exists.

Codex `61b2bd7597bb51ce66d9253c54ec011dd1080c75` matches the plan’s config, wiring, templates, and most tests. The production reader leaves Node’s 1 MiB `spawnSync` buffer in place. Custom import also adds a temporary settings-set name and an AppleScript rename. A default or startup change is reported as `skipped`, which stops later imports.

Muse `c60d67dab8c987166ed818c7b3fafbcd1b2e0df4` matches the plan’s config, templates, doctor warnings, and most install tests. The production reader treats every `plutil` failure as an empty set, and the host test expects that. Import opens the file with `open -g` through `do shell script`. Stock lookup builds a path from the configured name.

Preferred pin: claude `28174034d8353205c2d6388d4c6b9616b8c5248d`.

### Findings

1. muse `c60d67dab8c987166ed818c7b3fafbcd1b2e0df4` `src/terminalProfiles.ts:155-156`. If `defaults export` succeeds and `plutil -extract "Window Settings"` fails, `installed()` must return null so install imports nothing and doctor stays silent. Returning an empty set makes every configured name look missing. Install then tries to import profiles that may already exist, and doctor warns about profiles it could not read. `test/install.test.ts:2027-2028` expects that empty set. Test: fake `plutil` exits 1 with `Property List error`; `pathTerminalProfileHost().installed()` is null.

2. muse `c60d67dab8c987166ed818c7b3fafbcd1b2e0df4` `src/terminalProfiles.ts:102`. Import must talk to an already running Terminal and must not launch it. `do shell script "open -g -- "` hands the file to Launch Services. If Terminal exits after `pgrep` succeeds, `open` starts Terminal and creates a startup window that coord cannot identify as its own. Test: the live import script contains `tell application "Terminal" to open` and does not contain `open -g`.

3. muse `c60d67dab8c987166ed818c7b3fafbcd1b2e0df4` `src/terminalProfiles.ts:52-53`. A configured name must be matched against the Initial Settings directory listing, never a path built from that name. `join(stockSettingsDir(), \`${name}.terminal\`)` uses the config string as a path after only rejecting `/`. A name such as `Basic/../Ocean` is already blocked, but any future name that `existsSync` resolves outside the listing would count as stock and skip import. Test: list Initial Settings entries and treat a name as stock only when `${name}.terminal` is in that listing.

4. grok `44bf69a55b85d182faf400420c135bce5e7e0923` `src/terminalProfiles.ts:81-90`. `plutil -extract "Window Settings" raw` prints one profile name per line. A saved name may start with `<`. `parseProfileNames` treats any trimmed output that starts with `<` as XML and collects `<key>` tags. On this Mac, a fixture whose first raw name is `<Weird` prints `<Weird`, `Claude 1`, and `Muse 1`. The XML branch finds no keys, so those saved names disappear from `installed()`. Doctor then warns about profiles that exist, and install tries to import them again. Test: fake `plutil` prints `<Night\nClaude 1\n`; `installed()` contains both names.

5. grok `44bf69a55b85d182faf400420c135bce5e7e0923` `src/terminalProfiles.ts:147-154`. After opening the file, the import script must wait until the profile exists and a new window appears, then close only one new one-tab match. The loop exits as soon as `settings set profileName` exists, then snapshots windows once. If the settings set appears before the import window, the snapshot finds no match, the window stays open, and the reply is `installed-open`. Test: the live script keeps polling until a new matching window is chosen or the 5-second limit ends.

6. codex `61b2bd7597bb51ce66d9253c54ec011dd1080c75` `src/terminalProfiles.ts:110-114`. Reading Terminal preferences must succeed when the XML export is larger than Node’s default 1 MiB `spawnSync` buffer. These calls set only `encoding` and `timeout`. A 2 MiB child write on this Node returns `ENOBUFS`. `installed()` then returns null, install imports nothing, and doctor stays silent even though the profiles can be read. Test: a fake `defaults` writes more than 1 MiB of valid plist that `plutil` can extract; `installed()` returns the extracted names.

7. codex `61b2bd7597bb51ce66d9253c54ec011dd1080c75` `src/terminalProfiles.ts:88` and `src/terminalProfiles.ts:136`. After a confirmed import, a changed default or startup name must become a warning. The script returns `changed`, and the host maps that to `skipped`. `syncTerminalProfiles` then stops the remaining imports even though the current profile may already exist. Test: host `importProfile` returns `{ status: "installed", warning: "default or startup profile changed" }` after a confirmed import; the next missing name is still attempted.

8. grok `44bf69a55b85d182faf400420c135bce5e7e0923`, claude `28174034d8353205c2d6388d4c6b9616b8c5248d`, antigravity `610a2be7e4ff932ccde8db7978c226243eb09df5`, codex `61b2bd7597bb51ce66d9253c54ec011dd1080c75`, and muse `c60d67dab8c987166ed818c7b3fafbcd1b2e0df4` contain no recorded live macOS import evidence. The selected plan requires that check before acceptance: a missing bundled profile and a missing custom name import under the exact name, the import window closes, default and startup profiles stay unchanged, and a second run imports nothing. Without that evidence, custom-name import is unverified, including whether Terminal uses the plist `name` or the `.terminal` filename. Codex writes `Coord Temporary Import.terminal` and renames the new settings set; the other pins write `profile.terminal` and expect the plist name. Test: the owner-approved live check in the selected plan.

Claude `28174034d8353205c2d6388d4c6b9616b8c5248d` and antigravity `610a2be7e4ff932ccde8db7978c226243eb09df5` have no comparable host-read or import-launch defect in the inspected code. Their remaining gap is the unrun live macOS check.
