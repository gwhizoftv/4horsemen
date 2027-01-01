# Plan review — issue 402

Plans reviewed:

- codex `6fd048ece1634b32d914e3af560d10a7fec83524`
- claude `1d75b68473080ce48d97193a88724a74033e2925` (my own, held to the same rules)
- antigravity `d96338fc5e03ccdd0af7cb284bd77ceb4baaa3c6`

All three stay within the issue, create no files, and extend the same schema, launcher
template, launch builder and test fixtures. They differ in the points below.
"Important" findings should be fixed before implementation.

## Findings

### Codex plan

**C1. Important: outdated launchers.**
- **Claim:** the documentation section will "explain how to refresh generated launchers with
  `coord install`". Nothing detects a launcher that was not refreshed.
- **Rule:** a configured model or effort must take effect or stop the launch.
- **Failure:** the owner upgrades coord, sets Claude's model and effort, and starts an issue
  without reinstalling. I generated a launcher from the current template and ran it with
  `--model opus --effort high` against a stub. The stub received only
  `--permission-mode auto`. The agent would run on its default model while `start.json` and
  `coord status` report the requested one. Codex, Antigravity and Muse launchers have the
  same gap, because their launch lines never use `"$@"`.
- **Correction:** stamp new launchers with a marker and check it in `resolveAgentLauncher`
  when these settings are present, as is already done for Grok.

**C2. Important: fixed effort lists.**
- **Claim:** the schema enforces explicit levels for Claude, Antigravity, Muse and Copilot.
- **Rule:** the issue asks for literal validation of the token. Which levels exist is decided
  by each CLI release and model.
- **Failure:** a CLI update adds a level. The CLI accepts it, but coord rejects the whole
  workspace config until coord is released again. The frozen issue state uses the same
  schema, so removing a level from a list later would make a running issue's `start.json`
  unreadable. The lists also give no guarantee: Copilot's help says supported levels depend
  on the model.
- **Correction:** keep the token pattern for every agent, as the plan already does for Grok
  and Codex.

**C3. OpenCode always switches to `mini`.**
- **Claim:** step 6 prepends `mini` whenever the arguments start with `--model`.
- **Rule:** a working setup must keep working. Coord already supports bare
  `opencode --model` on releases that accept it.
- **Failure:** on a release without the `mini` command, `mini` would be read as the project
  directory and the configured model would stop launching. This is inferred: only 2.2.2 is
  installed here.
- **Correction:** read bare `--help` with the existing `launcher_probe`, and add `mini` only
  when `--model` is not listed.

**C4. Minor: unquoted Codex effort.**
- **Claim:** Codex receives `-c model_reasoning_effort=LEVEL`.
- **Rule:** a value the schema accepts must reach the CLI as a string.
- **Failure:** the pattern accepts `true`. Codex 0.180.0 then exits 1 with "invalid type:
  boolean `true`, expected a string". The same value in TOML quotes exits 0.
- **Correction:** send `model_reasoning_effort="LEVEL"`. The pattern already excludes quotes.

**C5. Minor: a missing document.**
- **Claim:** the file list covers only the README and the setup guide.
- **Rule:** documentation that lists launch options must stay correct, and only listed files
  may change.
- **Failure:** `docs/coord-driver.md:524` says Grok starts with its sandbox options "plus
  `--model` when one is saved". That becomes incomplete, and fixing it during implementation
  would need an amendment.
- **Correction:** add that file to the list.

### Claude plan

**M1. Important: the test command skips most of the changed files.**
- **Claim:** run each changed file with `pnpm exec vitest run <file>`.
- **Rule:** every changed test file must run in full.
- **Failure:** that command uses the default config, which excludes the CLI and install
  suites. Listing the seven files with it selects three. `test/cli.test.ts` and the three
  `test/install.*.test.ts` files are dropped, and when all seven are passed together nothing
  says so. The launcher and remote-host coverage would appear to pass without running.
- **Correction:** use the two commands in the Codex plan: `pnpm test:fast` for the state, tmux
  and report files, `pnpm test:system` for the other four.

**M2. Minor: unquoted Codex effort.**
- **Claim:** Codex receives `-c "model_reasoning_effort=$coord_effort"`.
- **Rule and failure:** the same as C4. This plan's pattern also accepts `true`.
- **Correction:** the same as C4.

**M3. Minor: Copilot effort in manual mode.**
- **Claim:** a supplied effort that differs from the saved one, "including when none is
  saved", stops the launch for both Grok and Copilot.
- **Rule:** effort should follow each launcher's existing model rule. Copilot's manual mode
  accepts a supplied model when none is saved.
- **Failure:** in manual mode with neither value configured,
  `start-copilot.sh --model X` starts, but adding `--effort high` is refused.
- **Correction:** apply the strict rule to Copilot in issue mode only.

### Antigravity plan

**A1. Important: outdated launchers.**
- **Claim:** the risks section says an older launcher "would ignore forwarded argv until
  reinstalled", and relies on documentation to prevent it.
- **Rule and failure:** the same as C1. The plan identifies the silent failure and leaves it
  in place.
- **Correction:** the same as C1.

**A2. Important: the file map includes the hooks directory.**
- **Claim:** the file section says updated launchers work "with no edits to `githooks/`".
- **Rule:** the approved map must contain only files intended for change. Coord collects
  backticked paths from the whole plan except the reuse and dispositions sections.
- **Failure:** coord's own `extractApprovedPaths` returns 36 entries for this plan. They include
  `githooks/`, `githooks/post-merge`, `AGENTS.md`, `config.json`, `start.json` and seven
  generated launchers. A directory entry approves everything under it, so an implementation
  that changed a hook would pass the scope check.
- **Correction:** remove the backticks from paths that are only mentioned, then run the
  extractor again.

**A3. Vendor flags in two places, and unchecked arguments.**
- **Claim:** `agentLaunchArgs` in `src/tmux.ts` builds vendor flags, and the Claude, Codex,
  Antigravity and Muse launchers append `"$@"`.
- **Rule:** `scripts/lib/launcher.sh:228` records that the launcher template is the only place
  for vendor flags. Launchers should accept only the settings coord defines, as Grok's and
  Copilot's do.
- **Failure:** a vendor renaming a flag would need matching edits in TypeScript and shell.
  Running `start-codex.sh --sandbox danger-full-access` would pass that option through, where
  today it is ignored and the Grok launcher refuses it.
- **Correction:** send `--model` and `--effort` to every launcher, and let one strict shell
  parser and `launcher_command` translate them.

**A4. OpenCode loses its mailbox warnings.**
- **Claim:** setting `prepare` for OpenCode "also omits the unused `coord_grant`" block.
- **Rule:** existing diagnostics must survive unrelated changes.
- **Failure:** the grant array is unused, but the same block prints the mailbox and response
  locations and warns when either is missing (`scripts/lib/launcher.sh:1051`, `:1067`,
  `:1090`). An OpenCode pane with a missing response directory would start without the warning
  that its ballots cannot be written.
- **Correction:** run the OpenCode check without setting `prepare`.

**A5. Important: the test command skips most of the changed files.**
- **Claim:** run the modified files with `pnpm exec vitest run <modified test files>`.
- **Rule and failure:** the same as M1. The same four files are dropped.
- **Correction:** the same as M1.

**A6. Minor: repeated test coverage.**
- **Claim:** test `agentLaunchArgs` for eight agents in four combinations, then the tmux
  controller through four launch paths, then the generated launchers.
- **Rule:** add the fewest focused tests. All four launch paths share `launchCommands`.
- **Failure:** every vendor flag is asserted in at least two files, so one flag change breaks
  several tests without catching anything new.
- **Correction:** assert exact vendor arguments once, by running the generated launchers, and
  keep one tmux case for each distinct quoting path.

## Conclusion

Each plan needs changes, and none needs a redesign. The combination I recommend:

- one canonical `--model` and `--effort` interface, with a single strict parser in the
  launcher template (Codex and Claude plans)
- refusal of outdated launchers when these settings are configured (Claude plan)
- token validation without fixed level lists (Claude and Antigravity plans)
- a quoted Codex value (Antigravity plan)
- OpenCode's `mini` only when bare help lacks `--model` (Claude and Antigravity plans)
- the Codex plan's test commands

One question is open in all three plans. The Codex plan and mine measured OpenCode's model
selection with a private server, and the Antigravity plan reports help output only. Nobody has
confirmed it with the default background service, so the documentation should say so.

Checks I ran: a launcher from the current template with a stub Claude, three Codex parsing
probes in an isolated home, test file listings under both vitest configs, and the path extractor
on all three plans. I ran no product test suites.
