# Issue 299 — Create macOS Terminal profiles named in workspace config

`coord install` and `coord onboard` write each agent's `terminalProfile` into
workspace `config.json`. Owner attach windows then ask Terminal.app for that
settings-set name. If the name is missing, the AppleScript `try` falls back to
the current Terminal settings, so a fresh Mac cannot show the configured looks.
This issue makes installation create any configured profile that is absent,
without changing profiles the owner already has.

## Exact File List to be changed or deleted

- `src/install.ts` — after the workspace config is written, call the new
  profile provisioner with the unique resolved `terminalProfile` names from
  that config. Honor `dryRun`, `home: null`, non-Darwin hosts, and a new
  `skipTerminalProfiles` option. Log each name as already installed or
  installed. A provision failure is logged and does not roll back clone or
  config wiring. `onboard` forwards the same skip option into `install`.
- `src/cli.ts` — add boolean `--skip-terminal-profiles` to `install` and
  `onboard`, document it in help, and pass it through. No new top-level
  `coord profiles` command.
- `src/doctor.ts` — on Darwin, when `home` is not `null`, warn for each
  configured profile name that Terminal.app does not currently have. Warnings
  do not change doctor exit codes, so a missing look cannot fail onboard.
- `test/install.test.ts` — inject a fake profile store and assert install
  creates missing configured names, preserves an existing profile's bytes,
  skips when asked, and stays a no-op on dry-run.
- `test/doctor.test.ts` — one case that injects a missing-name lister and
  expects a warning with exit code unchanged; existing `home: null` cases stay
  silent.
- `docs/coord-driver.md` — document that install creates missing configured
  Terminal profiles on macOS, preserves existing ones, and leaves the default
  and startup profiles unchanged.
- `docs/setup-workspace.md` — same install/onboard behavior and the opt-out
  flag.
- `docs/repo-map.md` — list the new profile module under workspace and install.

No file is deleted.

## Exact file list to be created

- `src/terminalProfiles.ts` — list existing Terminal settings-set names, decide
  which configured names are missing, import a bundled template or clone
  `Basic` under a custom name, verify the names exist, and never write
  `Default Window Settings` or `Startup Window Settings`.
- `templates/terminal-profiles/Claude 1.terminal` — stripped export of the
  default Claude look: colors, font, and window size only.
- `templates/terminal-profiles/Codex 1.terminal` — stripped export of the
  default Codex look.
- `templates/terminal-profiles/Gemini 1.terminal` — stripped export of the
  default Antigravity look.
- `templates/terminal-profiles/Cursor 1.terminal` — stripped export of the
  default Cursor look.
- `test/terminalProfiles.test.ts` — unit tests against a temporary plist
  fixture, never the owner's live `com.apple.Terminal` domain.
- `.plans/issue-299/plan.md` — this plan.

## Reuse and Scope

Reuse `resolveTerminalProfile` so a config that omits `terminalProfile` still
provisions the same name attach windows will request. Reuse
`agentOwnerUiDefaults` as the source of the names install already writes:
`Claude 1`, `Codex 1`, `Gemini 1`, `Cursor 1`, and `Basic` for Grok, Muse,
OpenCode, and unknown ids. Reuse `readConfig` / the in-memory config object
install already built, `effectOptions` logging, the existing `home` test seam,
and doctor warnings rather than a new finding class. Reuse `install.test.ts`
`installOnce` and `doctor.test.ts` `installed` fixtures.

The existing owner-window opener keeps its current AppleScript, including the
silent fallback when a profile is absent. This issue makes that fallback rare;
it does not change launch, nudge, or close behavior.

Each new template is justified because Terminal colors are archived
`NSColor` data that cannot be reconstructed from a short palette. Templates
are stripped of `CommandString`, working-directory, and bookmark keys before
they are committed. A configured name with no template, including a later
owner rename, is created by copying the live `Basic` settings set and setting
`name` to the configured string. That still creates the settings set attach
windows ask for.

Out of scope: changing Grok or Muse defaults away from `Basic`; a coordinator
profile that is not named in `config.json`; `coord profiles list|install|export|reset`;
preserving a hand-edited `terminalProfile` across reinstall (`buildWorkspaceConfig`
already rewrites owner UI defaults); uninstall deleting Terminal profiles;
Linux or Windows Terminal apps.

## Tests

Add these cases; each fails on the current tree because install never creates
Terminal profiles and doctor never inspects them.

- `test/terminalProfiles.test.ts` — missing `Claude 1` is imported from the
  bundled template; an existing `Claude 1` is left byte-identical; `Basic` is
  left untouched when config names it; a custom name with no template is
  created from `Basic`; default and startup profile keys are unchanged; a
  second ensure call reports every name already installed.
- `test/install.test.ts` — with an injected empty store, install of
  `claude,codex,grok,antigravity` creates `Claude 1`, `Codex 1`, and
  `Gemini 1` and does not create `Basic`; `--skip-terminal-profiles` /
  `skipTerminalProfiles` writes nothing; dry-run writes nothing.
- `test/doctor.test.ts` — injected lister missing `Claude 1` yields a warning
  that names that profile; exit code stays the pre-existing value.

While developing, run:

```sh
pnpm exec vitest run --config vitest.config.ts test/terminalProfiles.test.ts test/doctor.test.ts
pnpm exec vitest run --config vitest.system.config.ts test/install.test.ts
```

The commit hook owns `pnpm check:fast`. The coordinator owns `pnpm check` at
the approved pin. This plan does not claim those suites as already run.

## Alternatives Rejected

- Bundle only templates and ignore custom `config.json` names. The issue title
  requires the profiles that match config, including owner overrides.
- Drive import with `open file.terminal`. That needs a GUI session and can
  change the selected profile.
- Add `coord profiles list|install|export|reset`. Re-running install already
  creates missing names; extra commands are unused surface.
- Make missing profiles a doctor finding. Onboard returns the doctor exit
  code, so a Mac that cannot write Terminal prefs would fail an otherwise
  complete workspace install.
- Change Grok and Muse defaults to new distinct names. Config currently names
  `Basic` for those agents; creating names config does not list is extra.
- Overwrite existing profiles on every install so bundled looks stay current.
  The issue requires preserving customized profiles.

## Risks and Mitigations

- Writing `com.apple.Terminal` can clobber unrelated prefs if a partial plist
  is imported. Export the full domain, add only missing `Window Settings`
  keys, import that full domain, then re-read and confirm default and startup
  keys are unchanged.
- Tests that call real `defaults` would mutate the owner's Terminal. Production
  writes only on Darwin when `home` is omitted or is the real home directory.
  Tests pass `home: null` or a fixture home and inject a store or lister.
- Terminal may cache preferences. After import, re-list names and log a
  warning if a just-written name is still absent; do not fail clone install.
- Template files could ship a startup command or machine path. Strip
  `CommandString`, working directory, and bookmark keys before commit; the
  unit test rejects those keys in bundled templates.
- `defaults` / `plutil` missing on a Darwin host. Log the failure and continue;
  doctor later warns that the configured names are missing.

## Conclusion

On macOS, `coord install` and `coord onboard` will create any Terminal
settings set named by the workspace config that does not already exist, using
bundled looks for the default non-`Basic` names and a `Basic` clone for any
other missing name. Existing profiles, the default profile, and the startup
profile stay as the owner left them. Reinstall is idempotent. Doctor warns
when a configured name is still missing. Attach-window launch code stays as
it is.
