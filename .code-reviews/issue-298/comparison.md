# Issue 298 implementation comparison

Pins compared:

- claude: `216e40fc5c9650af50a0418b1b386e54e018fa14` (my own implementation)
- codex: `cf466a18d578726b46884250514f923d87bb4d90`

## Comparison

### Overall

Both pins fix the reported failure with nearly the same design:

- `launcher_environment` honors a clone-local `coord.cursorExecutable` and never
  falls back from an invalid value.
- The version identifies Cursor, and help must show both required options.
- Fresh start checks before GitHub lookup, branch preparation and updates, again
  before Cursor's update, and after all updates.
- An owner-selected build is not updated.
- A stale generated launcher is refused; a custom one is left alone.
- The interactive launch sets `CURSOR_AGENT_HOST_HANDOFF=1` and keeps
  `--sandbox enabled` with the four existing grants.
- `harnessLooksReady` accepts `cursor-agent`.

Neither changes tmux launch interfaces, lifecycle, runtime schema or other
vendors' update policy. Each changes the same eight approved product files,
creates none, and adds no dependency. I found no blocking defect in either pin.
The findings below are edge cases and documentation.

I generated `start-cursor.sh` from each exported worktree and ran both against
the same stub executables. Results marked "observed" come from those runs.

| Probe | claude | codex |
|---|---|---|
| `agent` missing | refused, correction shown | refused, **no correction** |
| invalid selection | refused, correction shown | refused, key named, no command |
| `--add-dir` only mentioned in prose | refused | **launched** |
| options listed inline, not at line start | **refused** | launched |
| `--sandbox[=<mode>]` | launched | **refused** |
| version line ending in CRLF | **refused** | launched |
| `--version` prints, then exits nonzero | version **not reported** | version reported |

### Findings: claude `216e40fc5c9650af50a0418b1b386e54e018fa14`

**L1. Moderate: the driver guide contradicts the new behavior.**

- Location: `docs/coord-driver.md:374`.
- Rule: documentation of a startup failure must match what start does.
- Failure: the guide still says that when the Node selector fails, "Maintenance
  catches that failure, warns, and continues with a null version". For Cursor
  the same failure now stops the start. An owner relying on this paragraph would
  expect a warning and get a refusal. The following section states the new rule,
  so the page contradicts itself. Line 353 also still lists launcher validation
  after the baseline checks, although it runs first, and line 573 does not
  mention `cursor-agent`. The codex pin corrects all three.
- Fix: limit the sentence to vendors other than Cursor, and take codex's wording
  for the other two.

**L2. Minor: option matching depends on help layout.**

- Location: `scripts/lib/launcher.sh:171`.
- Rule: rewording or reflowing help must not refuse a CLI that has the options.
- Failure: the pattern requires each option at the start of a line. Observed: a
  stub printing `Options: --sandbox <mode> --add-dir <path>` was refused. All
  three installed Cursor builds list options at line start, so none is affected
  today, but a layout change would block every Cursor start.
- Test: run the launcher against that inline stub and expect a launch.

**L3. Minor: version handling loses useful output.**

- Location: `scripts/lib/launcher.sh:150` and `:155`.
- Rule: a refusal reports the observed version whenever one was printed.
- Failure: if `--version` prints a build and then exits nonzero, the message says
  the version is unknown and discards the output. Observed separately: a CRLF
  version line is refused while the message shows a valid-looking version.
- Test: a stub that prints a build and exits 3; expect the build in the error.

### Findings: codex `cf466a18d578726b46884250514f923d87bb4d90`

**X1. Moderate: direct launches can be refused without the corrective step.**

- Location: `scripts/lib/launcher.sh:51` and `:87`; the remedy is printed only
  after `launcher_check_cursor` fails at `:497`.
- Rule: a refusal reports the corrective steps, including when the generated
  launcher is run manually or for pane repair.
- Failure: `launcher_environment` fails first when `agent` is missing or the
  selection is invalid, so `set -e` exits before the remedy. Observed: with no
  `agent`, the pane shows only "agent was not found ..." and exits, with no
  mention of `coord.cursorExecutable`. This happens after an upgrade removes the
  command and the owner repairs the pane. `coord start` is unaffected because
  `checkCursor` in `src/cli.ts` always adds the step.
- Test: in the install fixture, run the launcher with no `agent` on PATH and
  expect `coord.cursorExecutable` in stderr.

**X2. Minor: a prose mention passes as an available option.**

- Location: `scripts/lib/launcher.sh:156`.
- Rule: a dated build without a required option is refused before launch.
- Failure: the token may appear anywhere in help. Observed: a stub offering only
  `--sandbox <mode>  Use with --add-dir` was accepted and launched; a real CLI
  would then reject `--add-dir` in the pane after the team had started. The
  plan's "missing token" test does not catch it because its stub prints
  `--add-directory` instead.
- Test: use that prose line as the missing-option stub.

**X3. Minor: a common optional-value form is refused.**

- Location: `scripts/lib/launcher.sh:156`.
- Rule: option syntax must not refuse a CLI that has the option.
- Failure: `[` is not an accepted delimiter. Observed: `--sandbox[=<mode>]` was
  refused as missing. Current Cursor builds use `--sandbox <mode>`.
- Fix: accept `[` and `<` after the option name.

### Tests

- Both suites use the existing fixtures and cover the double Grok link, handoff
  guard, exact grants, unchanged links, invalid selection, stale launcher,
  timeout, both retargeting cases, a failed update and an owner-selected build.
- Codex puts the startup cases in one table and extends the existing mailbox
  test, which adds less code. It also asserts the exact order of Cursor's
  verification probes relative to the update.
- Claude additionally covers a runner spawn error, both start commands for the
  collision, four invalid selection forms and a prose-only option. Its stale
  launcher comes from the real template with the new lines removed; codex uses a
  three-line synthetic script. It filters verification probes out of the
  same-installation test, which is weaker than codex's order assertion there.

### Scope and maintainability

- Codex keeps the correction text in `src/cli.ts` plus one launcher line. Claude
  uses a shared shell helper, so all launcher failures show the same command with
  the clone path. This is more shell code, but it is why claude avoids X1.
- Codex's guide is better organized: a separate section, with the surrounding
  statements corrected.

### Verification

For my pin I ran typecheck, lint, and the fast and system suites. Two tests timed
out while five suites ran at once, and both passed when rerun separately. I also
launched the real Cursor 2026.12.10 from the generated launcher in an isolated
terminal: it stayed at its login screen with the guard and handed off to a stub
Grok without it. I did not run build or end-to-end tests.

For codex's pin I ran only the launcher probes above, not its test suites. No
coordinator results were listed in this action for either pin. For both,
signed-in sandbox writes to the mailbox and ballot directories remain
unverified.

### Recommendation

Both are acceptable bases. I give a slight preference to claude
`216e40fc5c9650af50a0418b1b386e54e018fa14`, because X1 is a gap in behavior the
issue asks for, while L1 is a documentation correction. This is my own work, so
weigh that preference accordingly. A final revision should combine:

1. claude's remedy on every launcher failure (X1);
2. codex's documentation corrections (L1);
3. codex's version handling: trim carriage returns and report a version printed
   before a nonzero exit (L3);
4. one option rule that refuses the prose-only case and accepts the bracket form
   (X2, X3). Inline layout (L2) conflicts with refusing prose mentions, so prefer
   the line-start rule unless a supported build needs otherwise.
