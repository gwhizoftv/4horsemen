# Plan review — issue 299: macOS Terminal profile provisioning

Bound plans reviewed (all `.plans/issue-299/plan.md`, input set
`2669d1f93fe722b3b7b9d52747dbaaae7249faa15f69b77e8431c280b5da4bde`):

- plan from grok: `b13c1421429c7fde60da50836e48d393779f283d`
- plan from claude: `b3e580cdc62c6ccf7e2ea211be73fad08b1c31bd`
- plan from muse: `47805aabaebf7fbf63fe74762b5dd5ba94567051`
- plan from codex: `42f77f7ac2deb418a6c0697cab9969b2776ce3c7`
- plan from antigravity: `fa02f717f58fb073e115b0532f20c0dc76e38d43`

Code checked against `src/cli.ts`, `src/install.ts`,
`src/setupWorkspace.ts`, `src/tmux.ts`, `src/paths.ts`, `test/install.test.ts`.

## Findings

**F1 — grok plan (`b13c1421429c7fde60da50836e48d393779f283d`) tells the implementation to create coordinator evidence.**
Claim: "Exact file list to be created" lists `.plans/issue-299/plan.md`
(grok plan, §Exact file list to be created). Rule: an implementation file
map covers the product tree only; `.plans/` artifacts are coordinator
evidence the implementation must never write. Failure if followed: the
implementer overwrites the approved plan artifact (or the map is rejected
at implementation review for naming evidence as product work), stalling the
issue on a file-map dispute. Correction: delete that line; the plan
artifact already exists.

**F2 — grok plan (`b13c1421429c7fde60da50836e48d393779f283d`) leaves Muse and Grok visually identical.**
Claim: "Out of scope: changing Grok or Muse defaults away from `Basic`"
(grok plan, §Reuse and Scope). Rule: the issue asks for distinct Muse
(and OpenCode) profiles, and the owner guidance for this action requires
every profile to use a different color. Failure if followed: after a
clean install, Muse and Grok windows both open in stock `Basic` —
indistinguishable — so the issue's enhancement is half undone and a later
issue must redo defaults plus templates. Correction: adopt a distinct
default with a bundled template (as the claude/antigravity/muse plans do).

**F3 — codex plan (`42f77f7ac2deb418a6c0697cab9969b2776ce3c7`) has no proven profile-creation mechanism.**
Claim: "Bundle distinct, readable background, text and cursor RGB values
per agent in the helper" with no `.terminal` files (codex plan, §Reuse
and Scope step 5). Rule: the issue requires bundled `.terminal` files in
Apple's import format, and the owner guidance requires the existing Codex
settings as the font/size template. Failure if followed: hardcoded RGB
triples cannot carry Codex 1's font, geometry, or transparency, and
scripted `make new settings set` has no verified path (Terminal's
scripting dictionary exposes settings sets read-only), so a fresh Mac
gets nothing and every attach silently falls back to current settings —
the issue unsolved with no error. Correction: bundle `.terminal` exports
derived from Codex 1 (vary only colors) and import them, instead of
inventing colors in TypeScript.

**F4 — muse plan (`47805aabaebf7fbf63fe74762b5dd5ba94567051`) turns a cosmetic gap into a failed onboard.**
Claim: "add a `terminalProfiles` finding class (new `DOCTOR_CODES` entry)"
(muse plan, change list and §Reuse and Scope). Rule: `coord onboard`
returns the doctor exit code (`src/cli.ts` onboard handler renders the
report to stderr and returns `result.doctor.exitCode`; `onboard()` in
`src/install.ts:1036` runs `doctor()` post-install), so a nonzero finding
fails workspace setup — cosmetic state must stay warnings-only. Failure
if followed: headless SSH or Automation-denied Mac where provisioning
warned-and-continued now fails `coord onboard` with a terminal-profiles
exit code on an otherwise complete workspace; the owner must discover and
rerun the opt-out flag to get a working install. Correction: report
missing profiles through `DoctorReport.warnings` with exit code unchanged
(the grok/claude pattern).

**F5 — muse plan (`47805aabaebf7fbf63fe74762b5dd5ba94567051`) silently discards owner-chosen profile names.**
Claim: `src/setupWorkspace.ts` gives `muse` the `"Muse 1"` default, with
no keep-saved rule (muse plan, change list and §Reuse and Scope). Rule:
reinstall must not discard an owner's customized `terminalProfile`;
`buildWorkspaceConfig` currently spreads `agentOwnerUiDefaults` over every
seat unconditionally (`src/setupWorkspace.ts:224-236`). Failure if
followed: an owner who set `"Pro"` gets reset to `"Muse 1"` on the next
install, and attach requests a profile that was never their choice while
nothing installs `Pro`. Correction: keep the saved agent's value when
present, migrating only the old generated `Basic` (the claude plan §1
rule).

**F6 — muse plan (`47805aabaebf7fbf63fe74762b5dd5ba94567051`) ships a profile nothing references.**
Claim: creates `templates/terminal-profiles/Coordinator 1.terminal`
"for owner coordinator windows" (muse plan, create list). Rule: every new
file must be justified by a consumer; no config field names a coordinator
profile and `resolveTerminalProfile` (`src/tmux.ts:563`) only serves
agents. Failure if followed: a dead template ships, and any install step
that provisions it writes a profile nothing will ever request. Correction:
drop the file unless a consumer is named in the plan.

**F7 — antigravity plan (`fa02f717f58fb073e115b0532f20c0dc76e38d43`) turns a cosmetic gap into a failed onboard.**
Claim: "`terminalProfiles: 24` to `DOCTOR_CODES`" with a doctor finding
for missing profiles (antigravity plan, change list and Tests). Rule: as
in F4, onboard exits with the doctor code, so cosmetic drift must not be
a finding. Failure if followed: identical to F4 — `coord onboard` exits
24 whenever provisioning could not write (denied Automation, headless
session), blocking workspace setup over window dressing despite the
plan's own `--no-terminal-profiles` escape hatch. Correction: warnings
with exit code unchanged.

**F8 — antigravity plan (`fa02f717f58fb073e115b0532f20c0dc76e38d43`) offline import races a running Terminal.**
Claim: offline `/usr/bin/defaults export` + `plutil -replace` +
`/usr/bin/defaults import` whenever `Terminal.app` is "not running"
(antigravity plan, create list). Rule: provisioning must never corrupt
existing profiles; the plan's own rejected Alternative 1 admits Terminal
holds settings in memory and flushes them on exit, erasing external
edits. Failure if followed: the owner launches Terminal between the
running check and the import; the write verifies, then the exit-time
flush silently removes the new profile (and risks neighboring keys).
Correction: re-verify Terminal-not-running immediately before the import
and treat a mid-run launch as warn-and-skip, or route all live-host
writes through the AppleScript path.

**F9 — antigravity plan (`fa02f717f58fb073e115b0532f20c0dc76e38d43`) provisions a profile no config names.**
Claim: install test "provisions missing profiles matching `config.json`
plus `Coordinator 1`" (antigravity plan, Tests). Rule: as in F6, every
provisioned name must come from the workspace config. Failure if
followed: every install writes `Coordinator 1` into user-global
preferences that no window requests, and the idempotency tests enshrine
the extra write. Correction: provision exactly the deduplicated
`resolveTerminalProfile` names (plus nothing).

**F10 — claude plan (`b3e580cdc62c6ccf7e2ea211be73fad08b1c31bd`) hardcodes geometry instead of copying Codex 1.**
Claim: templates authored with fixed "Menlo … `columnCount` (80),
`rowCount` (70)" from a color table (claude plan, §4). Rule (owner
guidance for this action): all profiles share one font size and window
size, using the existing Codex settings as the template; only colors
differ. Failure if followed: if Codex 1 uses a different font or
geometry, the shipped set is internally inconsistent and violates the
guidance the implementation was told to follow, forcing a re-export of
all seven files. Correction: export Codex 1 first, copy its font/column/
row keys verbatim into every template, and vary only background/text/
cursor color — then the guidance holds by construction.

## Conclusion

No plan is implementable as written; the claude plan
(`b3e580cdc62c6ccf7e2ea211be73fad08b1c31bd`) is closest. It is
the only one that is simultaneously warnings-only in doctor (safe under
the onboard exit-code rule), preserves saved `terminalProfile` values,
uses the proven `.terminal`-import mechanism, and keeps tests focused and
injected — it needs only F10 (anchor all templates to Codex 1 geometry)
before implementation. The grok plan
(`b13c1421429c7fde60da50836e48d393779f283d`) needs F1 (drop `.plans` from
the create list) and F2 (distinct Muse profile) but is otherwise the
smallest safe change. The codex plan
(`42f77f7ac2deb418a6c0697cab9969b2776ce3c7`) needs a mechanism rework
(F3: bundle and import `.terminal` files instead of hardcoded RGB
presets). The muse plan (`47805aabaebf7fbf63fe74762b5dd5ba94567051`)
needs F4 (warnings, not a finding), F5 (keep saved names), and F6 (drop
`Coordinator 1`). The antigravity plan
(`fa02f717f58fb073e115b0532f20c0dc76e38d43`) needs F7 (warnings, not exit
24), F8 (close the offline-import race), and F9 (drop `Coordinator 1`),
plus a scope trim: the dual live/offline engine, plist parser,
export/reset surface, and eight templates are far beyond the smallest
change that delivers the issue. Whoever reconciles the plans must also pick one
opt-out spelling — `--no-terminal-profiles` (claude/antigravity/codex)
versus `--skip-terminal-profiles` (grok/muse) — and must hold doctor
severity at warnings-only, or fresh installs will fail over cosmetics.
