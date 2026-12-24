# Review of the issue 299 plans

Reviewed pins:

- grok `b13c1421429c7fde60da50836e48d393779f283d`
- claude `b3e580cdc62c6ccf7e2ea211be73fad08b1c31bd`
- muse `47805aabaebf7fbf63fe74762b5dd5ba94567051`
- codex `42f77f7ac2deb418a6c0697cab9969b2776ce3c7`
- antigravity `fa02f717f58fb073e115b0532f20c0dc76e38d43`

The owner's guidance arrived with this action, after the plans were written: every
profile must share one font size and window size, taken from the existing Codex
settings, and each must have a different color. On the owner's Mac, `Codex 1` is
`SFMono-Regular` 18pt, 80 columns by 70 rows. `Claude 1`, `Gemini 1` and
`Cursor 1` already match it. `Basic` there is `Menlo-Regular` 24pt, 120 by 90.

Evidence used: the bound plans, the baseline source, a read-only look at Terminal's
settings and scripting dictionary, and the built `extractApprovedPaths` run on all
five plans. I ran no product tests and changed no Terminal settings.

## Findings

### All plans

1. **No plan fully meets the owner's guidance.**
   Rule: every generated agent profile uses the Codex font, 18pt and 80x70, with its
   own color.
   Failure: the per-plan gaps are G1, C1, M1, X1 and A1 below.
   Correction: the selected plan should state `SFMono-Regular`, 18pt, 80x70 and one
   distinct background per profile, and its bundled-template test should check them.
   No tmux change is needed: `src/tmux.ts` sets no window size, so an attached
   window takes its size from the Terminal profile.

### grok

- **G1. Reuse and Scope: Grok and Muse defaults stay on `Basic`; changing them is
  out of scope.**
  Rule: each agent has a different color at the Codex size.
  Failure: Grok and Muse windows remain identical to each other, and on the owner's
  Mac both open at 24pt and 120x90. Installing creates nothing for either agent.
  Correction: default to `Grok 1`, `Muse 1` and `OpenCode 1`, with a template for each.
- **G2. File list: four paths such as `templates/terminal-profiles/Claude 1.terminal`.**
  Rule: every file to be created must be in the approved file map.
  Failure: `isFileMapPath` (`src/evidence.ts:94`) rejects any path containing a
  space. The extractor returns no `templates/` path for this plan, so an
  implementation that adds the templates is rejected as outside the file map.
  Correction: also list `templates/terminal-profiles/` in backticks.
- **G3. Risks: export the whole `com.apple.Terminal` domain, add keys, import it.**
  Rule: an install must work, and lose nothing, while Terminal is running.
  Failure: owners normally run `coord` from Terminal, which holds its own copy of
  the profiles. A running Terminal may not see the new names and may later write its
  copy over them. Re-reading the preferences straight after the import can pass and
  still miss this. Importing the whole domain can also revert a setting that Terminal
  saved between the export and the import.
  Correction: import single `.terminal` files through Terminal.
- **G4. New files: a custom name with no template is created by copying live `Basic`.**
  Rule: generated profiles share the Codex size and differ in color.
  Failure: two custom names on this Mac become two identical 24pt, 120x90 profiles.
  Correction: use the Codex size with a distinct color, or warn and let the owner create it.
- **G5. Out of scope: preserving a custom `terminalProfile` across reinstall.**
  Rule: installed profiles match the owner's configuration.
  Failure: an owner changes Claude to `Pro` and reinstalls. `buildWorkspaceConfig`
  resets it to `Claude 1`, and provisioning then follows the reset name. This also
  undercuts the plan's own support for custom names.

### claude (my own plan)

- **C1. Template contents: "The font is Menlo", with no point size.**
  Rule: use the Codex font size and window size.
  Failure: new profiles would use a different font from the four that exist, at a
  size left to the implementer. The 80x70 window size is already correct.
  Correction: use `SFMono-Regular` 18pt and test font, size, rows, columns and
  distinct backgrounds.
- **C2. File list: seven template paths containing spaces.**
  Rule: the approved map should state exactly what may change.
  Failure: the extractor drops all seven. The templates are allowed only because
  prose mentions `templates/terminal-profiles/`. Other prose accidentally approves
  all of `templates/`, as well as `scripts/bootstrap.sh`, which the plan rejects changing.
  Correction: list `templates/terminal-profiles/` in the creation section, and drop
  the backticks from paths that are only discussed.
- **C3. Import through `open`, then close the extra window.**
  Rule: importing must not leave stray windows or close the owner's.
  Failure: the method has not been tried on a real Terminal. If preferences update
  more slowly than the polling limit, the plan warns about a successful import and
  leaves its window open.
  Correction: keep the plan's owner-approved manual check as a condition for
  accepting the implementation.

### muse

- **M1. Reuse and Scope: only Muse gets a new default; Grok and OpenCode keep `Basic`.**
  Rule: each agent has a different color at the Codex size.
  Failure: Grok keeps the 24pt, 120x90 `Basic` look and shares it with OpenCode.
  The templates are "derived from the owner's existing template", but the plan never
  states a font size or window size.
- **M2. File list: six template paths containing spaces.**
  Rule and failure are the same as G2. The extractor returns no `templates/` path, so
  the central deliverable cannot be submitted.
- **M3. Doctor: a missing profile is a new finding with its own exit code.**
  Rule: a cosmetic problem must not block onboarding.
  Failure: `onboard` records the owner workspace only when doctor exits 0
  (`src/install.ts`, `onboard`). A failed import, or the plan's own
  `--skip-terminal-profiles`, makes onboarding exit non-zero without registering the
  workspace, so `coord <issue>` then says the repository is not onboarded.
  Correction: use `DoctorReport.warnings`.
- **M4. The workspace config is not changed to keep saved profile names.**
  Rule and failure are the same as G5.
- **M5. New commands and `Coordinator 1`.**
  Rule: make the smallest change that solves the issue.
  Failure: the issue says it would "consider" the four commands. `reset` must replace
  an installed profile, but the plan gives no mechanism, and importing a name that
  already exists does not replace it. No config entry or window uses `Coordinator 1`.
- **M6. Tests: `pnpm vitest run ... test/install.test.ts ... test/cli.test.ts`.**
  Rule: the named command must run the named tests.
  Failure: the default `vitest.config.ts` excludes both files, so the install and CLI
  cases are silently skipped.
  Correction: use `--config vitest.system.config.ts` for those two.

### codex

- **X1. Step 5: presets supply "background, text and cursor RGB values".**
  Rule: use the Codex font size and window size.
  Failure: no font or window size is set, so created profiles take Terminal's
  defaults rather than 18pt and 80x70. The shared "neutral fallback" also gives two
  unrecognized agents the same color.
  Correction: set font name, font size, rows and columns, which Terminal's scripting
  dictionary exposes, and give fallbacks distinct colors.
- **X2. Step 4: create profiles with `make new settings set`.**
  Rule: the only creation mechanism must be supported, or proven before selection.
  Failure: Terminal's scripting dictionary declares the application's `settings set`
  elements read-only (`access="r"`). If Terminal enforces that, every creation fails
  and the feature only prints warnings. The automated tests use a fake runner, so they
  would still pass. I did not run the command, because it would change the owner's settings.
  Correction: import `.terminal` files, or prove creation on a disposable account
  before the plan is selected.
- **X3. Step 1 and Risks: keep a saved `Basic` and never migrate it.**
  Rule: reinstalling should give existing agents their distinct profiles.
  Failure: this workspace's `config.json` stores the old generated `Basic` for Grok
  and Muse. After the upgrade both keep the same color at 24pt and 120x90, so the
  owner who asked for the change does not get it.
  Correction: treat a saved `Basic` as unset, and keep every other saved name.
- **X4. Reuse and Scope: doctor changes are left as an optional follow-up.**
  Rule: a failed, deliberately non-fatal step should be discoverable later.
  Failure: if permission is denied during onboarding, the only sign is one line in the
  install log. `coord doctor` then reports no findings.
  Correction: add a doctor warning. This is minor beside X1 to X3.

### antigravity

- **A1. Templates: `Cursor 1` is deep burgundy and `Grok 1` is "deep burgundy/crimson".**
  Rule: each profile has a different color.
  Failure: the two are hard to tell apart. `Coordinator 1` also has no 80x70 size.
  Otherwise this plan matches the guidance best: it already names
  `SFMono-Regular` 18pt and 80x70 for all seven agent profiles.
  Correction: choose a clearly different Grok color.
- **A2. Doctor: missing profiles exit with code 24.**
  Rule and failure are the same as M3. Forwarding the opt-out fixes only that case.
  Denied Automation permission, or a custom name with no template, still stops
  onboarding from registering the workspace. Alternative 5 calls
  `resourceTelemetry` non-blocking, but it is a finding, so doctor exits 22 for it.
- **A3. Two import paths, a third path for tests, and four commands.**
  Rule: make the smallest change, justified by the issue.
  Failure: the plan needs an XML property-list reader, keypath escaping, process
  detection, a live import, an offline import, a separate file writer, export and
  reset. Terminal can also start between the "not running" check and the offline
  import, which brings back the overwrite problem the plan identifies. Each path
  needs its own tests, and most exist only for the optional commands.
  Correction: keep the live import and drop export, reset and the offline path.
- **A4. Install also provisions `Coordinator 1`.**
  Rule: create the profiles that match `config.json`.
  Failure: every user gets a profile that no config entry names and no `coord` window uses.

### Scope, reuse and tests

| Plan | Scope | Reuse and new files | Tests |
| --- | --- | --- | --- |
| grok | Too narrow: shared `Basic` remains | Good; templates missing from the map | Focused |
| claude | Fits; fix C1 and C2 | Good; every file justified | Focused, plus a manual Mac check |
| muse | Too broad (commands) and too narrow (Grok) | Good; templates missing from the map | Two suites would not run |
| codex | Fits, but omits doctor | Smallest: one new file | Focused, but cannot detect X2 |
| antigravity | Far beyond the issue | Correct map; oversized module | Broad, mostly for optional commands |

## Conclusion

I recommend the claude plan (`b3e580cdc62c6ccf7e2ea211be73fad08b1c31bd`), and note
that it is my own. It covers the title request with one import path, gives all agents
distinct profiles, moves the old `Basic` values, and keeps Terminal problems from
blocking onboarding. It should be selected only with these changes:

1. Use `SFMono-Regular` 18pt at 80x70 for every template, and test font, size,
   window size and distinct colors.
2. List `templates/terminal-profiles/` in the creation section, and remove backticked
   paths that are not meant to change.
3. Require the owner-approved check of a real import and window close before the
   implementation is accepted.

The antigravity plan is the best source for the shared font and size, and for listing
the template directory correctly. It would be a sound alternative without the
commands, the offline path, `Coordinator 1` and the blocking doctor code. The codex
plan is the smallest, but X1 to X3 must be resolved first. The grok and muse plans
cannot deliver their templates under their current file maps.
