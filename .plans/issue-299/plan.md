# Implementation plan — issue 299: provision macOS Terminal profiles at install

Issue 299 asks `coord install` to provision the macOS Terminal.app profiles
named by the workspace config (`terminalProfile` per agent), instead of
relying on the `try / set current settings` fallback in
`ownerTerminalOpenAppleScript` (`src/tmux.ts`), which silently keeps the
current settings when a profile is missing. The issue also proposes
`coord profiles list|install|export|reset`, `coord doctor` coverage, an
opt-out flag, and distinct profiles for Muse (and OpenCode).

## Exact File List to be changed or deleted

- `src/setupWorkspace.ts` — give `muse` its own default profile (`"Muse 1"`
  instead of `"Basic"`) in `agentOwnerUiDefaults`; `grok`/`opencode` stay on
  `"Basic"` (legacy seat naming for grok; `opencode` has no terminal delivery
  adapter).
- `src/install.ts` — after the workspace config is written (step 6), on
  `darwin` only, install any missing bundled profiles for the configured
  agents' resolved profile names; skip entirely under new boolean flag
  `--skip-terminal-profiles`; record each install in `effects.changes` with
  `dryRun` support (report-only when dry).
- `src/cli.ts` — add `coord profiles list|install|export|reset` dispatch,
  `allowedFlags` entries, `booleanFlags` entry for install's
  `--skip-terminal-profiles`, help text, and `commandDescriptions` entries.
- `src/doctor.ts` — add a `terminalProfiles` finding class (new
  `DOCTOR_CODES` entry) reporting configured profiles missing from
  Terminal.app, with remediation `coord profiles install`; read-only, no
  mutation.
- `test/install.test.ts` — update the Terminal-profile-defaults expectation
  (`muse`: `"Basic"` → `"Muse 1"`); add install-step coverage (missing
  profiles installed, existing customized profiles preserved, opt-out flag
  skips, non-darwin no-op, dry-run reports only).
- `test/doctor.test.ts` — cover the missing-profile finding and the clean
  case.
- `test/cli.test.ts` — cover `profiles` subcommand parsing/help and the
  install opt-out flag passthrough.
- `docs/setup-workspace.md` — document the bundled profiles, the install
  behavior (never overwrites, never changes the default profile), the
  opt-out flag, and the `profiles` commands.

No files are deleted.

## Exact file list to be created

- `src/terminalProfiles.ts` — single owner of all Terminal-profile
  operations (see Reuse and Scope).
- `test/terminalProfiles.test.ts` — focused unit tests for the new module
  (see Tests).
- `templates/terminal-profiles/Claude 1.terminal` — bundled profile data.
- `templates/terminal-profiles/Codex 1.terminal` — bundled profile data.
- `templates/terminal-profiles/Cursor 1.terminal` — bundled profile data.
- `templates/terminal-profiles/Gemini 1.terminal` — bundled profile data.
- `templates/terminal-profiles/Muse 1.terminal` — bundled profile data.
- `templates/terminal-profiles/Coordinator 1.terminal` — bundled profile
  data for owner coordinator windows.
- Each `.terminal` file is derived from the owner's existing template
  (colors, fonts, transparency, window size) with machine-specific paths
  and startup commands stripped; `"Basic"` needs no bundle (Apple stock).

## Reuse and Scope

Reuse, not reinvent:

- `resolveTerminalProfile` (`src/tmux.ts`) and `agentOwnerUiDefaults`
  (`src/setupWorkspace.ts`) remain the single source of which profile name
  each agent needs; the installer and `profiles` commands resolve names
  through them, never a parallel map.
- `hostTerminal` injection pattern (`src/tmux.ts:874`) for all osascript
  access: production uses `osascript`, tests inject fakes, so no test ever
  touches the owner's Terminal.app.
- `install` `EffectOptions`/`act`/`effectOptions` for dry-run-safe,
  second-install-is-no-op changes reporting.
- `doctor` `finding()`/`DOCTOR_CODES`/`DoctorReport` for the new finding
  class; `parseArgs`/`allowedFlags`/`booleanFlags`/`commandDescriptions`
  for CLI wiring; `platform()` gating for the existing darwin-only
  Terminal behavior (`src/detachIssue.ts`, `src/tmux.ts`).
- Existing fixtures and tests in `test/install.test.ts`,
  `test/doctor.test.ts`, `test/cli.test.ts` are extended; only
  `test/terminalProfiles.test.ts` is new.

Justification for every new file: `src/terminalProfiles.ts` is the one
module that shells out to Terminal.app (listing via
`name of every settings set`, installing via `open(1)` of a `.terminal`
file plus verification, exporting via `defaults`-free plist copy);
spreading osascript across `install`/`cli`/`doctor` would triple the
untestable surface. The six `.terminal` files are data, not code, and must
ship with the install root (resolved relative to `installRoot`, like
`scripts/lib/launcher.sh`). The new test file keeps profile-operation
tests beside the module instead of bloating `install.test.ts`.

Out of scope: changing `ownerTerminalOpenAppleScript`'s try-fallback
(stays as the safety net), changing any agent default except `muse`,
touching `githooks/`, `scripts/`, verification config, or the user's
default Terminal profile.

## Tests

Fewest focused tests that fail before and pass after (all runnable with
real commands; product gate is `pnpm check:fast` = `pnpm lint` +
`pnpm typecheck` + `pnpm test:fast` + `pnpm test:system`):

1. `test/terminalProfiles.test.ts` (new) — profile-name resolution
   through `resolveTerminalProfile` (incl. new `muse` → `"Muse 1"`);
   AppleScript string escaping for hostile profile names; list/install
   logic against an injected opener/probe: missing installed, present
   preserved (never overwritten), `open` failure surfaced with the
   profile name.
2. `test/install.test.ts` (extended) — updated defaults map
   (`muse: "Muse 1"`); install step installs only missing profiles,
   preserves customized ones, `--skip-terminal-profiles` skips, non-darwin
   is a no-op, `--dry-run` reports without executing.
3. `test/doctor.test.ts` (extended) — missing configured profile yields
   the `terminalProfiles` finding with `coord profiles install`
   remediation; all-present yields no finding.
4. `test/cli.test.ts` (extended) — `profiles list|install|export|reset`
   parse/dispatch and help text; install accepts
   `--skip-terminal-profiles`.

Run: `pnpm vitest run test/terminalProfiles.test.ts`
`test/install.test.ts` `test/doctor.test.ts` `test/cli.test.ts`, then
`pnpm check:fast`. Manual verification on a macOS host only:
`coord profiles list`, `coord profiles install`, `coord doctor`.

## Alternatives Rejected

- Generating profiles purely via AppleScript (`make new settings set`):
  rejected — scriptable color/font/transparency control is fragile and
  cannot reproduce the owner's tuned templates; `.terminal` files are
  Apple's supported export/import format.
- Overwriting existing same-named profiles on every install: rejected —
  destroys owner customization; the issue explicitly requires preserving
  customized profiles. Install is add-missing-only; `profiles reset`
  requires explicit confirmation.
- Changing the user's default Terminal profile or auto-selecting a
  profile on open: rejected — the issue requires leaving the default
  unchanged; coord only assigns per-tab settings it already assigns
  today.
- Storing `.terminal` files per workspace under `coord-runtime`:
  rejected — identical bytes per install; bundle once in the install
  root and resolve relative to `installRoot`.
- New `muse`/`opencode` behavior beyond the profile name: rejected —
  nudge keys, delivery adapters, and lifecycle hooks are untouched; only
  the profile-name default for `muse` changes so it gets a distinct
  window like every other adapter-backed agent (`grok` keeps `"Basic"`,
  `opencode` keeps `"Basic"`, both out of scope for distinct styling).

## Risks and Mitigations

- `.terminal` plist format is Apple-undocumented and may drift: mitigate
  by exporting from a current macOS Terminal, keeping only standard keys,
  and verifying post-install by re-listing `name of every settings set`.
- Tests or install mutating the owner's real profiles: mitigate with the
  `hostTerminal`-style injectable runner; production osascript path is
  constructed once in `src/terminalProfiles.ts`, tests inject fakes, and
  no test asserts against live `osascript` output.
- Name collision with an owner's unrelated same-named profile: mitigate
  with add-missing-only semantics — a present name is never overwritten
  or modified, only reported as already installed.
- Non-macOS hosts (`platform() !== "darwin"`): the whole step is a no-op
  and `profiles` commands report unsupported; CI (Linux) exercises only
  the injected paths.
- Scope creep into `coord profiles` becoming a settings editor: the
  commands are list/install/export-from-Terminal/reset-with-confirmation
  only; no editing, no default-profile changes.

## Conclusion

Bundle six `.terminal` templates, add one `src/terminalProfiles.ts`
module behind the existing `resolveTerminalProfile` names, hook it into
`install` (darwin-only, add-missing-only, `--skip-terminal-profiles`
opt-out) plus `coord profiles` subcommands and a read-only `doctor`
finding, give `muse` its own `"Muse 1"` default, document it in
`docs/setup-workspace.md`, and cover it with one new test file plus
extensions to the three existing test files. Smallest change that fully
delivers the issue's installer provisioning, opt-out, commands, and
doctor reporting without touching delivery, hooks, or verification.
