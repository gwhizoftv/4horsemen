# Issue 299: provision the macOS Terminal profiles named in config.json

## Problem and Design

`coord install` writes a `terminalProfile` for every agent into `config.json`
(`src/setupWorkspace.ts:74-93`), but nothing creates those Terminal profiles.
`ownerTerminalOpenAppleScript` (`src/tmux.ts:755`) wraps the assignment in
`try`, so on a new Mac each agent window silently opens with the default look.
Grok, Muse and OpenCode are all assigned `Basic`, so they look alike everywhere.

The change bundles one `.terminal` file per default profile name. `coord install`
(and so `coord onboard`, which calls it) imports the configured profiles that
are missing, and `coord doctor` warns about those still missing.

### 1. Names in the config

- `agentOwnerUiDefaults`: `grok` becomes `Grok 1`, `muse` becomes `Muse 1`, and
  `opencode` becomes `OpenCode 1`. `Claude 1`, `Codex 1`, `Cursor 1` (retained
  legacy Cursor seats) and `Gemini 1` stay. Unknown agent ids still use `Basic`.
- `buildWorkspaceConfig` currently overwrites an owner's `terminalProfile` with
  the default on every reinstall. Keep the saved agent's value unless it is
  absent or `Basic`. Saved `Basic` is the old generated value for Grok, Muse and
  OpenCode, so it must move to the new default. Without this rule a reinstall
  would discard an owner's `Pro` and then import a profile they did not ask for.

### 2. `src/terminalProfiles.ts`

```ts
export type TerminalProfileHost = {
  /** Installed names, or null when they cannot be read. Never launches Terminal. */
  installed(): ReadonlySet<string> | null;
  /** Import one bundled file and close the window that importing opens. */
  importProfile(name: string, path: string): void;
};
export const defaultTerminalProfileHost: () => TerminalProfileHost | null; // null off macOS and under VITEST
export const missingTerminalProfiles: (host, config) => string[] | null;   // null: could not read
export const syncTerminalProfiles: (input: { host, config, installRoot, options: EffectOptions }) => void;
```

- **Read:** run `defaults export com.apple.Terminal -`, then pipe the result to
  `plutil -extract "Window Settings" raw -o - -`, which prints one name per line.
  I ran this extraction on macOS while planning and it printed the names. If the
  export succeeds but the key is absent, the installed set is empty. If the
  export fails, the result is `null` (unknown).
- **Missing:** a configured name counts as available if it is installed or if
  Terminal ships it as
  `/System/Applications/Utilities/Terminal.app/Contents/Resources/Initial Settings/<name>.terminal`.
  Use the unique `resolveTerminalProfile(agent)` values, so config entries with
  no `terminalProfile` are covered too.
- **Import:** run `open -g -a Terminal <file>` only for a missing name that has a
  file in `templates/terminal-profiles/`. Look names up in the directory listing
  instead of building a path from the config value, so a name containing `/`
  cannot escape the directory.
- **Verify:** poll `installed()` for a few seconds, bounded. Report `Installed`
  only once the name appears; otherwise warn.
- **Close the import window:** opening a `.terminal` file also opens a shell
  window. After verification, use AppleScript to collect the ids of windows whose
  tabs all have `name of current settings` equal to the imported name, then close
  them by id. The profile did not exist before this import, so an earlier window
  cannot match. A failed close is only a warning.
- **Never touched:** existing profiles, `Default Window Settings` and
  `Startup Window Settings`.
- **Failure:** provisioning is cosmetic. Every failure logs a warning with the
  manual step (open the bundled file) and the install continues.
- **Output:** a heading, then one line per profile: `Already installed`,
  `Installed`, `Would install` (dry run), or a warning. A configured name that is
  neither available nor bundled is reported as one the owner must create or
  change in `config.json`. Add to `changes` only for an import that ran or, in a
  dry run, would run; a repeat install then still reports no changes.

### 3. Wiring

- `install()` calls `syncTerminalProfiles` right after `writeWorkspaceConfig`,
  using the config it just wrote. New optional inputs on `InstallOptions` and
  `OnboardOptions`: `terminalProfiles?: boolean` (default true) and
  `terminalProfileHost?: TerminalProfileHost | null` (tests and embedding).
- `coord install` and `coord onboard` accept `--no-terminal-profiles`. Add it to
  `booleanFlags` for both commands, to onboard's `allowedFlags`, and to the help.
- `doctor()` adds one entry to its existing `warnings` listing missing profiles,
  with "re-run coord install" for bundled names and "create it in Terminal or
  change terminalProfile" for others. The exit code does not change. If the names
  cannot be read, doctor says nothing.

### 4. Template contents

Each file is an XML property list with only these keys: `name`, `type`,
`ProfileCurrentVersion`, `BackgroundColor`, `TextColor`, `Font`,
`FontAntialias`, `columnCount` (80), `rowCount` (70), `useOptionAsMetaKey`,
`shellExitAction` (1) and `warnOnShellCloseAction` (0).

Do not commit raw exports of the owner's profiles. On this Mac, `Codex 1` has a
`CommandString` startup command and `Cursor 1` has the window title `Claude 1`.
Author the files from the owner's colours, which I read as sRGB values:

| Profile | Background (r, g, b) |
| --- | --- |
| Claude 1 | 0.000, 0.569, 0.575 |
| Codex 1 | 0.700, 0.317, 0.912 |
| Gemini 1 | 0.017, 0.198, 1.000 |
| Cursor 1 | 0.503, 0.086, 0.258 |
| Grok 1 | new: 0.130, 0.130, 0.150 |
| Muse 1 | new: 0.050, 0.350, 0.180 |
| OpenCode 1 | new: 0.480, 0.260, 0.050 |

Text is white, set explicitly so it stays readable in light and dark mode. The
font is Menlo, which ships with macOS. Colours and fonts are archived `NSColor`
and `NSFont` data; generate them once with a throwaway script that is not
committed.

## Exact File List to be changed or deleted

- `src/setupWorkspace.ts`: three new default names; keep a saved custom `terminalProfile`.
- `src/install.ts`: options, the provisioning call, and pass-through from `onboard`.
- `src/doctor.ts`: missing-profile warning and optional host input.
- `src/cli.ts`: `--no-terminal-profiles` for install and onboard, and help text.
- `test/install.test.ts`: provisioning cases; three existing `Basic` expectations change.
- `test/doctor.test.ts`: missing-profile warning.
- `test/cli.test.ts`: opt-out flag parsing, in the existing boolean-switch test.
- `docs/setup-workspace.md`: provisioning, opt-out, and the OpenCode example's profile name.
- `docs/coord-driver.md`: `terminalProfile` defaults.
- `docs/repo-map.md`: add the new module to the workspace and install group.

No files are deleted.

## Exact file list to be created

- `src/terminalProfiles.ts`
- `templates/terminal-profiles/Claude 1.terminal`
- `templates/terminal-profiles/Codex 1.terminal`
- `templates/terminal-profiles/Cursor 1.terminal`
- `templates/terminal-profiles/Gemini 1.terminal`
- `templates/terminal-profiles/Grok 1.terminal`
- `templates/terminal-profiles/Muse 1.terminal`
- `templates/terminal-profiles/OpenCode 1.terminal`

## Reuse and Scope

Reused:

- `agentOwnerUiDefaults` stays the only source of default names, and
  `resolveTerminalProfile` (`src/tmux.ts`) the only resolver.
- `EffectOptions` and `effectOptions` provide dry run, logging and `changes`.
- `DoctorReport.warnings` and `renderDoctorReport` already print non-fatal results.
- `booleanFlags`, `allowedFlags` and `flagIsSet` handle the new flag.
- The `process.env.VITEST` guard follows the existing default-terminal guard in
  `src/cli.ts:1189`.
- Tests reuse `installOnce`, `installed`, `makeProduct`, `silence`, and the fake
  executable on `PATH` technique from `test/tmux.test.ts:499`.

Why each new file is needed:

- `src/terminalProfiles.ts`: install and doctor share the same reading logic.
  `src/doctor.ts` cannot import it from `src/install.ts` without a cycle, and
  `src/tmux.ts` owns live sessions, not installation.
- The seven `.terminal` files are the data being installed, one for each name
  that `agentOwnerUiDefaults` can generate. This is Terminal's own import format.

No dependency is added. Window opening, tmux, launchers, uninstall and the
bootstrap script do not change. Uninstall leaves the profiles in place because
they are user-wide and other workspaces may use them.

From the issue's list of additional ideas, this includes the `coord doctor`
report, the opt-out flag, and distinct Muse and OpenCode profiles. It leaves out
the `coord profiles` commands and `Coordinator 1`; see Alternatives Rejected.

## Tests

Automated tests use an injected host or fake executables and never touch the
real Terminal. Each new case fails before the change.

In `test/install.test.ts`:

1. **Imports only what is missing.** With a fake host that already has
   `Claude 1`, installing `claude,codex,muse` imports exactly `Codex 1` and
   `Muse 1`. A second install imports nothing and returns `changes: []`. Within
   the same case, dry run and `terminalProfiles: false` import nothing, and an
   import that throws logs a warning while the install succeeds.
2. **Keeps the owner's choice.** A saved `Pro` survives reinstall, and a saved
   `Basic` on Muse becomes `Muse 1`. `Pro` is not reported as needing a bundled file.
3. **Bundled files are complete and clean.** Every non-`Basic` default from
   `agentOwnerUiDefaults` for the known agent ids has a file. Its `<key>name</key>`
   matches the filename, and its top-level keys are within the allowlist above, so
   no `CommandString` or path can ship. Parse the XML as text, so this also runs
   on Linux.
4. **Real host commands.** With fake `defaults`, `plutil`, `open` and `osascript`
   on `PATH`, check that names containing spaces parse, that `open` receives the
   bundled path as one argument, and that a failed export gives `null`, not an
   empty set.

Existing expectations to update there: Grok's default (line 288), OpenCode's
(line 1552) and Muse's (line 1682).

In `test/doctor.test.ts`: a missing profile adds a warning and leaves
`exitCode` at 0; an unreadable profile list adds none.

In `test/cli.test.ts`: extend "accepts the boolean switches without swallowing
the next option" with `--no-terminal-profiles`.

Focused commands during development:

- `pnpm exec vitest run --config vitest.system.config.ts test/install.test.ts test/cli.test.ts`
- `pnpm exec vitest run --config vitest.config.ts test/doctor.test.ts`

The commit hook owns `pnpm check:fast`, and the coordinator owns the final checks.
`templates/` changes also select `pnpm test:e2e` in the shipped example policy.

**Manual macOS check, needed because CI cannot cover Terminal itself.** It
changes user-wide Terminal settings, so the implementer must get the owner's
approval first or ask the owner to run it. Import `Muse 1` where it is absent,
then confirm that:

- the name appears in `installed()` within the polling limit
- the extra window closes without a prompt, and other windows stay open
- the default and startup profiles are unchanged
- a second run imports nothing

If this check is not run, the implementation evidence must say so.

## Alternatives Rejected

- **Writing the `com.apple.Terminal` preferences with `defaults write`.** It opens
  no window, but a running Terminal keeps its own copy of the settings and can
  overwrite the change. It also edits the store holding the owner's custom profiles.
- **Creating profiles through AppleScript.** Terminal's scripting dictionary marks
  the application's `settings set` elements read-only, and the issue asks for
  importable `.terminal` files.
- **Reading names through AppleScript.** This can launch Terminal and trigger an
  Automation permission prompt, which is wrong for the read-only `coord doctor`.
- **Provisioning in `scripts/bootstrap.sh`.** No `config.json` exists then, so
  bootstrap cannot know which agents or names were chosen.
- **`coord profiles list|install|export|reset`.** The issue offers these as things
  to consider. Doctor covers list, a repeat install covers install, and Terminal
  has its own export. `reset` would overwrite owner customisations.
- **`Coordinator 1`.** The issue's example shows it, but its title asks for the
  profiles in `config.json`. No config field names a coordinator profile, and
  `coord` opens no coordinator window that would use one.
- **Copying the owner's profiles as they are.** They contain a startup command and
  an incorrect window title.
- **Making a missing profile a doctor finding.** A non-zero exit would stop
  `onboard` from recording the workspace over a cosmetic problem.

## Risks and Mitigations

- **Terminal renames a duplicate import (`Muse 1 1`).** Import only when the name
  is known to be absent. An unreadable list means import nothing and warn.
- **Preferences lag behind a running Terminal.** Polling handles a short delay
  after import. On timeout, warn and do not retry within that run.
- **Closing the wrong window.** Match only on the profile created moments earlier,
  require every tab in the window to use it, and skip closing if the import was
  not verified.
- **An SSH session has no desktop.** `open` fails, install warns and succeeds, and
  doctor keeps reporting the missing profile.
- **Tests change a developer's Terminal.** The default host is `null` under
  `VITEST`. Any test that starts the built CLI for install or onboard with a
  replaced environment must keep `VITEST` or pass `--no-terminal-profiles`.
- **An owner deliberately chose `Basic`.** It cannot be told apart from the old
  generated value, so reinstall replaces it, as it already does today for Claude
  and Codex. The docs will say so; any other name is kept.
- **Running issues.** Their agent settings are frozen in `start.json`, so the new
  default names apply only to issues started after a reinstall.
- **Non-macOS platforms.** The host is `null`, so nothing runs and nothing prints.

## Conclusion

Bundle seven clean `.terminal` files, import the missing ones named in
`config.json` during install and onboard, and report any still missing through
doctor. Existing profiles and the default profile stay untouched, repeat runs
change nothing, `--no-terminal-profiles` opts out, and no Terminal problem can
fail an installation.
