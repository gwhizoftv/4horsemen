# Issue 299: provision the macOS Terminal profiles named in the workspace config

## Problem and Design

`coord install` writes a `terminalProfile` for every agent into the workspace
config (`agentOwnerUiDefaults` in `src/setupWorkspace.ts`), but nothing creates
those Terminal profiles. The attach script wraps the assignment in `try`, so on a
new Mac each agent window silently opens with the default look. Grok, Muse and
OpenCode are all assigned `Basic`, so they look alike everywhere.

The change bundles one Terminal profile file per default name. `coord install`, and
so `coord onboard`, imports the configured profiles that are missing. `coord doctor`
warns about those still missing. Terminal problems never fail either command.

### 1. Names in the config

- `agentOwnerUiDefaults`: `grok` becomes `Grok 1`, `muse` becomes `Muse 1` and
  `opencode` becomes `OpenCode 1`. The other defaults stay as they are.
- `buildWorkspaceConfig` keeps the saved `terminalProfile` of the same agent id.
  Today every reinstall replaces it with the default.
- One exception: a saved `Basic` on exactly `grok`, `muse` or `opencode` moves to the
  new default, because `Basic` was the generated value there. A saved `Basic` on any
  other agent, including a retained `cursor` seat, was the owner's choice and stays.
- An owner who wants the Basic look on one of those three agents duplicates Basic in
  Terminal under another name and configures that name. The docs will say so.

### 2. Appearance: the existing Codex settings, with a different color each

All seven files are the owner's `Codex 1` settings with only `name` and the colors
changed. I read these values from the owner's Mac:

- font `SFMono-Regular`, 18pt; 80 columns by 70 rows
- `useOptionAsMetaKey` true, `deleteSendsBackspace` true, `shellExitAction` 1,
  `warnOnShellCloseAction` 0, `ShowRepresentedURLPathInTitle` true,
  `ShowTerminalInDockIcon` true

`CommandString` and `RunCommandAsShell` are removed because they start a command.
`WindowTitle` is removed because `coord` sets each tab's title itself. The allowed
keys are the ones above plus `name`, `type`, `ProfileCurrentVersion`, `Font`,
`columnCount`, `rowCount`, `BackgroundColor`, `TextColor` and `TextBoldColor`.

| Profile | Background (sRGB) | Source |
| --- | --- | --- |
| Claude 1 | 0.000, 0.569, 0.575 | owner's profile |
| Codex 1 | 0.700, 0.317, 0.912 | owner's profile |
| Gemini 1 | 0.017, 0.198, 1.000 | owner's profile |
| Cursor 1 | 0.503, 0.086, 0.258 | owner's profile |
| Grok 1 | 0.130, 0.130, 0.150 | new |
| Muse 1 | 0.050, 0.350, 0.180 | new |
| OpenCode 1 | 0.480, 0.260, 0.050 | new |

Normal and bold text are white in every file. Store the color and font archives in
XML form instead of binary. macOS loads both (I checked this with
`NSKeyedUnarchiver`), and tests can then read the real font, size and colors on any
platform. Generate the files once with a throwaway script that is not committed.

tmux needs no change: coord sets no tmux window size, so an attached window takes
its size from the Terminal profile.

### 3. The new module

```ts
export type TerminalProfileImport =
  | { status: "installed" | "exists"; warning?: string }
  | { status: "skipped"; reason: string };   // stop: Terminal is unavailable to coord
export type TerminalProfileHost = {
  /** Installed names, or null when unreadable. Never launches Terminal. */
  installed(): ReadonlySet<string> | null;
  importProfile(name: string, file: string): TerminalProfileImport;
};
export const defaultTerminalProfileHost: () => TerminalProfileHost | null;
export const missingTerminalProfiles: (host, config) => string[] | null;
export const syncTerminalProfiles: (input: { host, config, installRoot, options: EffectOptions }) => void;
```

`defaultTerminalProfileHost` returns null off macOS and whenever `VITEST` is set, so
no existing test can reach the developer's Terminal. Tests inject a host.

**Reading.** Run `defaults export com.apple.Terminal -` and pass the result to
`plutil -extract "Window Settings" raw -o - -`, which prints one name per line. If
the export succeeds but the key is absent, the set is empty. If the export fails, the
result is null: install warns and imports nothing, and doctor stays silent. A name
also counts as available if Terminal ships a stock profile file with that name in its
own Initial Settings resources.

**Choosing the file.** Take the unique `resolveTerminalProfile` names in roster order.
For each missing name:

1. If a bundled file has that exact name, use it. Match against the directory
   listing, never a path built from the name.
2. Otherwise it is a custom name. Copy the bundled file of the first agent that uses
   it, replace only the `name` value with the XML-escaped name, and write it under a
   fixed filename in a new private temporary directory, removed afterwards. The name
   never becomes part of a path or script.
3. If that agent has no bundled file, or the name is blank or has control characters,
   warn and ask the owner to create the profile or change the config.

**Importing.** Do nothing unless Terminal is already running (`pgrep -x Terminal`).
Launching it would open an unrelated startup window, and it cannot start at all
without a desktop session. When it is not running, print one warning: open Terminal
and re-run the command.

Otherwise run one fixed AppleScript through `osascript`, passing the name and file as
arguments. It does the following:

1. Asks the live Terminal whether the settings set exists. If so, it returns `exists`
   without importing. This covers saved preferences that lag behind Terminal, and
   prevents a duplicate such as "Muse 1 1".
2. Records all window ids and the names of the default and startup settings.
3. Opens the file in Terminal.
4. Checks every 0.2 seconds, for at most 5 seconds, until the profile exists and a new
   window appears. AppleScript's `delay` does the waiting, so nothing busy-spins.
5. Closes a window only if its id is new, it has one tab, that tab uses the imported
   profile, and it is the only such window. With none or several, it closes nothing
   and returns a warning.
6. Confirms the profile exists and the default and startup names are unchanged, then
   returns a fixed status word. Anything unexpected becomes a warning.

Every child process has a timeout: 5 seconds for reads and 30 seconds for an import,
which leaves time to answer a macOS permission prompt. A timeout, a denied permission
or an unknown reply stops the remaining imports and gives one warning with the manual
step.

**Output.** A heading, then one line per name: `Already installed`, `Installed`,
`Would install` or a warning. Add to `changes` only for a confirmed import or, in a
dry run, a planned one. Dry run reads names but never imports.

### 4. Wiring

- `install()` calls `syncTerminalProfiles` right after `writeWorkspaceConfig`, using
  the config it just wrote. `InstallOptions` and `OnboardOptions` gain
  `terminalProfiles?: boolean` (default true) and
  `terminalProfileHost?: TerminalProfileHost | null`. `CliDependencies` gains the same
  host override and passes it to install, onboard and doctor.
- `coord install` and `coord onboard` accept `--no-terminal-profiles`, which skips all
  Terminal access during provisioning.
- `doctor()` adds missing names to its existing `warnings` with the repair step. The
  exit code does not change, so `onboard` still records the workspace.

## Exact File List to be changed or deleted

- `src/setupWorkspace.ts`: three new default names; keep saved profile names, with the
  limited Basic migration.
- `src/install.ts`: options, the provisioning call, and pass-through from onboarding.
- `src/doctor.ts`: missing-profile warning and optional host.
- `src/cli.ts`: the opt-out flag for both commands, help text and host override.
- `test/install.test.ts`: provisioning, template and name-preservation cases; three
  existing Basic expectations change.
- `test/doctor.test.ts`: the warning case.
- `test/cli.test.ts`: paired install and onboard cases.
- `docs/setup-workspace.md`: provisioning, opt-out, custom names, the Basic note, and
  the OpenCode example's profile name.
- `docs/coord-driver.md`: the `terminalProfile` defaults.
- `docs/repo-map.md`: add the new module to the workspace and install group.

No files are deleted.

## Exact file list to be created

- `src/terminalProfiles.ts`
- `templates/terminal-profiles/`, containing exactly these seven files:
  - Claude 1.terminal
  - Codex 1.terminal
  - Cursor 1.terminal
  - Gemini 1.terminal
  - Grok 1.terminal
  - Muse 1.terminal
  - OpenCode 1.terminal

The directory is listed because the coordinator's file map drops paths that contain
spaces. No other file may be added to it.

## Reuse and Scope

Reused:

- `agentOwnerUiDefaults` stays the only source of default names, and
  `resolveTerminalProfile` (`src/tmux.ts`) the only resolver.
- `EffectOptions` provides dry run, logging and `changes`.
- `DoctorReport.warnings` and `renderDoctorReport` already print non-fatal results.
- `booleanFlags`, `allowedFlags` and `flagIsSet` handle the flag.
- The `VITEST` and platform guard follows `hostTerminal` in `src/tmux.ts`.
- Tests reuse `installOnce`, `installed`, `installedWorkspace`, `installArgs`,
  `makeProduct` and `silence`, plus the fake executable on `PATH` technique in
  `test/tmux.test.ts`.

Why each new file is needed:

- `src/terminalProfiles.ts`: install and doctor share the reading logic. Install
  already imports doctor, so putting it in install would create a cycle, and
  `src/tmux.ts` owns live sessions rather than installation.
- The seven template files are the data being installed, one for each name that
  `agentOwnerUiDefaults` can generate, in Terminal's own import format.

No dependency is added. Window opening, tmux, launchers, uninstall and
`scripts/bootstrap.sh` do not change. Uninstall leaves profiles in place because they
are user-wide and other workspaces may use them.

## Tests

Automated tests use an injected host or fake executables and never touch the real
Terminal. Each new case fails before the change.

In `test/install.test.ts`:

1. **Imports only what is missing.** With a fake host that already has Claude 1,
   installing `claude,codex,muse` imports exactly Codex 1 and Muse 1. A repeat install
   imports nothing and returns no changes. An unreadable list imports nothing, warns,
   and the install succeeds. A `skipped` result stops further imports.
2. **Keeps the owner's names.** On reinstall, a saved Basic on Claude stays and a saved
   Basic on Muse becomes Muse 1. A missing custom name containing a quote, an ampersand
   and a slash, shared by two agents, is kept and imported once. The imported file has
   the exact name after unescaping, and otherwise equals the first agent's bundled file.
3. **Bundled files follow the Codex settings.** Every default name except Basic has a
   file, and the directory holds nothing else. Each file has only allowed keys, the
   matching name, `SFMono-Regular`, size 18, 80 columns and 70 rows. Decoded backgrounds
   are pairwise distinct by a minimum RGB distance of 0.2, and white text has a contrast
   ratio of at least 3:1, the threshold for large text.
4. **Real host commands.** With fake `defaults`, `plutil`, `pgrep` and `osascript` on
   `PATH`: names with spaces parse; a failed export gives null and an absent key gives
   an empty set; Terminal not running means `osascript` is never called; the name and
   file arrive as separate arguments and not in the script text; an unknown reply
   becomes `skipped`.
5. **Window choice.** The script's rule for choosing a window is one small AppleScript
   handler that takes plain records and returns an id or nothing. On macOS only, run
   that handler with real `osascript` on plain data, without addressing Terminal. One
   new match returns its id; two new matches, an old window or a two-tab window return
   nothing. The test skips on other platforms.

Expectations to update there: the Grok, OpenCode and Muse defaults.

In `test/doctor.test.ts`: a missing profile adds a warning and leaves the exit code at
0; an unreadable list adds none.

In `test/cli.test.ts`, as paired `onboard` and `install` cases with a fake host:

- By default both import the missing profile, and `--no-terminal-profiles` never calls
  the host's import. `install --dry-run` does not either; onboard has no dry run.
- When the host reports denied access, both exit 0 and print the warning. Onboard also
  records the owner workspace.

Focused commands during development:

- `pnpm exec vitest run --config vitest.system.config.ts test/install.test.ts test/cli.test.ts`
- `pnpm exec vitest run --config vitest.config.ts test/doctor.test.ts`

The commit hook owns `pnpm check:fast`, and the coordinator owns the final checks.

**Real macOS check, required before the implementation is accepted.** It changes
user-wide Terminal settings, so it needs the owner's approval, or the owner or a
separate macOS account can run it. Confirm that:

- a missing bundled profile and a missing custom name both import under the exact name
- the import window closes without a prompt, and other windows stay open
- the default and startup profiles are unchanged
- a second run imports nothing, and the profiles survive quitting and reopening Terminal
- two attached agent tmux windows have the same font size and 80x70 size, with
  different colors

The implementation evidence must list any of these that were not run.

## Alternatives Rejected

- **Writing Terminal's preferences directly, even only when Terminal is closed.** This
  would let an install work with Terminal closed. It needs a second import path, and
  Terminal can start between the check and the write and later discard or overwrite the
  change. Warning and re-running is simpler and cannot damage the owner's profiles.
- **Launching Terminal to import.** It opens a startup window that `coord` cannot
  safely identify as its own.
- **Creating profiles through AppleScript.** Terminal's scripting dictionary marks its
  settings sets read-only.
- **Provisioning during bootstrap.** No workspace config exists then.
- **The `coord profiles` commands.** The issue offers them as ideas to consider. Doctor
  covers list, a repeat install covers install, and Terminal has its own export. Reset
  would overwrite owner customizations.
- **A Coordinator 1 profile.** The issue's example shows one, but no config field names
  it and `coord` opens no window that would use it.
- **Making a missing profile a doctor finding.** A non-zero exit would stop onboarding
  from recording the workspace over a cosmetic problem.

## Risks and Mitigations

- **The import has not been tried on a real Terminal.** The required macOS check covers
  it, including whether Terminal names a custom profile from the file's contents.
- **Terminal is closed or there is no desktop session.** Install succeeds with one
  warning, and doctor keeps reporting the missing profiles.
- **macOS asks for Automation permission, or it is denied.** The import has a timeout,
  the warning explains how to grant access and re-run, and no further imports are tried.
- **Closing the wrong window.** Only a single, new, one-tab window using the imported
  profile is closed. Any doubt leaves windows open.
- **Doctor reads saved preferences that lag behind Terminal.** It may briefly warn about
  a profile that was just imported. The text says so, and the exit code is unaffected.
- **An existing profile differs from the Codex size.** It is never changed, because the
  issue requires preserving customized profiles. The shared size applies to profiles
  that `coord` creates.
- **An owner deliberately chose Basic for Grok, Muse or OpenCode.** It cannot be told
  apart from the old generated value. The docs describe the duplicate-profile route.
- **Running issues.** Their agent settings are frozen when the issue starts, so new
  names apply only to issues started after a reinstall.

## Conclusion

Bundle seven profiles that share the owner's Codex font and size and differ in color.
Import the missing ones named in the workspace config during install and onboard, and
warn through doctor about any that remain. Existing profiles, the default profile and
unrelated windows stay untouched, repeat runs change nothing,
`--no-terminal-profiles` opts out, and no Terminal problem can fail an installation.

## Review Dispositions

### Required changes

| Change | Disposition |
| --- | --- |
| [ballot:codex#1] | Incorporated: Design 2; install test 3. |
| [ballot:codex#2] | Incorporated: the creation list names the directory, with filenames in plain text. I ran `extractApprovedPaths` on this revision and compared it with the intended map. |
| [ballot:codex#3] | Incorporated: Design 1; install test 2. |
| [ballot:codex#4] | Incorporated: Design 3, "Choosing the file"; install test 2. |
| [ballot:codex#5] | Incorporated: Design 3, import step 5; install test 5. |
| [ballot:codex#6] | Incorporated: Design 3, "Reading" and "Importing" (live existence check, null for unreadable, timeouts); the real macOS check. |
| [ballot:codex#7] | Incorporated: the paired CLI cases. Dry run is tested on install only, because onboard has no such option. |
| [ballot:claude#1] | Incorporated: Design 2. |
| [ballot:claude#2] | Incorporated: install test 3. |
| [ballot:claude#3] | Incorporated: the creation list; extractor check as for codex#2. |
| [ballot:claude#4] | Incorporated: Design 1; install test 2. |
| [ballot:claude#5] | Incorporated: Design 3, "Choosing the file"; install test 2. |
| [ballot:claude#6] | Incorporated: Design 3, import steps 2 and 5; install test 5. |
| [ballot:claude#7] | Incorporated: AppleScript `delay` with a 5-second limit. A closed Terminal is not launched, so no startup window appears; install test 4. |
| [ballot:claude#8] | Incorporated: the paired CLI cases. |
| [ballot:claude#9] | Incorporated: the real macOS check. |
| [ballot:grok#1] | Incorporated: Design 2; install test 3. |
| [ballot:grok#2] | Incorporated: the creation list and plain-text paths elsewhere. |
| [ballot:grok#3] | Incorporated: Design 1; install test 2. |
| [ballot:grok#4] | Incorporated: Design 3, import steps 2 and 5; install test 5. |
| [ballot:grok#5] | Incorporated: Terminal is never launched, and doctor only warns; install test 4 and the CLI cases. |
| [ballot:antigravity#1] | Incorporated: the creation list and plain-text paths elsewhere. |
| [ballot:antigravity#2] | Incorporated: Design 2; install test 3. |
| [ballot:antigravity#3] | Incorporated: Design 3, import steps 2, 5 and 6; install test 5. |
| [ballot:antigravity#4] | Incorporated: Design 1; install test 2. |
| [ballot:antigravity#5] | Incorporated in `test/cli.test.ts`, which covers both commands, the denied import, exit 0 and the recorded workspace. The parenthesized `test/onboard.test.ts` addition is rejected as a duplicate of the same path. |
| [ballot:muse#1] | Incorporated: doctor uses `warnings` only (Design 4); doctor test and CLI cases. |
| [ballot:muse#2] | Incorporated: Design 2; Grok is near-black and Cursor burgundy. Coordinator 1 does not ship. |
| [ballot:muse#3] | Incorporated: only `resolveTerminalProfile` names from the config are provisioned; install test 1. |
| [ballot:muse#4] | Resolved by design: this plan never writes the preferences, so the race cannot occur. Boundary: Design 3 imports only through a running Terminal; install test 4. |
| [ballot:muse#5] | Incorporated: the default host is null under `VITEST`, and tests inject `terminalProfileHost`. The name differs from the ballot's; the behavior is the same. |

### Review findings about this plan

**claude `fddcf790155e8de7fcbdc6e1fd9da1c5bd93de80`**

- Finding 1 (all plans) and C1, font and size: incorporated in Design 2 and install
  test 3.
- C2, file map: incorporated in the creation list.
- C3, import not tried on a real Terminal: incorporated as the required macOS check.

**grok `b0e16a5772aca7571fa63579b03374bea4f15f33`**

- Finding 1, template paths outside the map: incorporated in the creation list.
- Finding 2, no font size: incorporated in Design 2 and install test 3.

**antigravity `dfe8e6741a6a555bf9b4aa21afca0f0fa1df897c`**

- Finding 1, file map: incorporated in the creation list and in plain-text paths.
- Finding 2, import when Terminal is closed: partly incorporated. The stray startup
  window, window identification and busy waiting are fixed in Design 3. The suggested
  offline preferences path is rejected for the reasons in Alternatives Rejected.
  Boundary: a closed Terminal gives one warning and a successful install (install test 4).
- Finding 3, Codex settings as the template: incorporated in Design 2.
- Finding 4, overwriting a deliberate Basic: incorporated in Design 1 with the
  restricted migration that the finding allows.

**codex `a75beeedd313ead9b7f6a69c69ada82035aa812e`**

- Shared finding 1, appearance: incorporated in Design 2, install test 3 and the macOS
  check of two attached windows.
- Shared finding 2, file map: incorporated in the creation list.
- Shared finding 3, custom names and explicit Basic: incorporated in Design 1 and 3 and
  install test 2.
- Shared finding 4, cosmetic failures blocking onboarding: it names other plans. This
  plan already used warnings, and the CLI cases now test it.
- Claude section, closing a user's window: incorporated in Design 3 and install test 5.
- Claude section, onboarding and suppression coverage: incorporated in the CLI cases.

**muse `c2728da793b91c4531bdfce1e591b69e37f799eb`**

- F10, geometry not copied from Codex 1: incorporated in Design 2.
- Conclusion, one opt-out spelling and warnings-only doctor: `--no-terminal-profiles`,
  and Design 4.
