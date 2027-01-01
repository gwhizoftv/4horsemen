# Issue 402 plan review

`protocolVersion` 1. I reviewed the three bound plans against [issue #402](https://github.com/gwhizoftv/4horsemen/issues/402).

| Plan | Bound commit |
| --- | --- |
| Codex | `6fd048ece1634b32d914e3af560d10a7fec83524` |
| Claude | `1d75b68473080ce48d97193a88724a74033e2925` |
| Antigravity | `d96338fc5e03ccdd0af7cb284bd77ceb4baaa3c6` |

## Findings

### 1. Codex and Claude — preserve the Codex effort as a string

**Claim.** Codex lines 48–63 and 119–125 and Claude lines 41–42 and 64–67 accept alphabetic effort tokens and send `-c model_reasoning_effort=LEVEL`.

**Rule.** Every accepted string must reach the CLI as a string. Shell quoting protects the argument boundary, but Codex then parses the assignment as TOML.

**Failure.** Both grammars accept `"true"`. With an isolated home on Codex 0.180.0, `codex -c model_reasoning_effort=true features list` exited 1 during bootstrap with “invalid type: boolean … expected a string”. The same command with `-c 'model_reasoning_effort="true"'` exited 0. This checks the type conversion only, without establishing that a model supports that level.

**Correction.** Keep literal TOML double quotes around the validated token inside the single assignment argument, as Antigravity proposes. Assert the quotes survive in the existing Codex vendor capture.

### 2. Codex — preserve working OpenCode launches

**Claim.** Transport item 6 (lines 127–137) always prepends `mini` to a leading `--model` pair.

**Rule.** Fix the measured 2.2.2 failure while preserving interactive launches on CLIs that already support bare `--model`.

**Failure.** OpenCode v1.2.10 [registers the default TUI without a mini subcommand](https://github.com/anomalyco/opencode/blob/v1.2.10/packages/opencode/src/index.ts#L118-L138). Its [TUI treats the positional argument as a project and changes directory](https://github.com/anomalyco/opencode/blob/v1.2.10/packages/opencode/src/cli/cmd/tui/thread.ts#L41-L105). A previously working configured launch would now try to open a project named `mini`, failing when it is absent or leaving the intended clone root when it exists.

**Correction.** Reuse the bounded help probe on configured launches. Keep bare support where advertised and select the minimal interface on 2.2.2. Use the existing two executable stubs for these two help shapes. Leave the no-model path probe-free.

### 3. Claude — make the OpenCode probe available in the generated script

**Claim.** Lines 58–76 specify copying `launcher_settings` into launchers and using `launcher_probe` for OpenCode.

**Rule.** Every helper used at launch must be emitted into the standalone script. The generator currently embeds `launcher_probe` only in the Grok branch (`scripts/lib/launcher.sh` lines 1015–1023).

**Failure.** Copying only the proposed settings helper leaves `start-opencode.sh` with a missing command at the first configured launch. A failed probe treated as empty help would also route an older bare-capable CLI into `mini`.

**Correction.** Include `launcher_probe` with `declare -f` in the OpenCode render and distinguish a failed probe from successful help without the option. Exercise the generated script with the proposed stubs.

### 4. Antigravity — correct the OpenCode option matcher

**Claim.** Lines 54–58 and 192–194 use a pattern beginning `$(^|\n)` to detect model support and fall back to the original arguments if neither probe matches.

**Rule.** The Bash expression must recognize the actual option declaration on a later help line.

**Failure.** I passed the stated pattern as a variable to `/bin/bash` against installed 2.2.2 `opencode mini --help`. The match returned 1 despite the line `--model, -m string`. Both probes therefore miss the capability and the script sends the unsupported bare flag.

**Correction.** Reuse the line-start expression in `launcher_check_grok`, with an actual newline and no leading dollar in the regex. That form matched the same output. Keep the real alias order in the stub.

### 5. Antigravity — limit the extracted scope

**Claim.** The numbered list and conclusion specify 16 existing files, excluding changes to hooks and generated scripts.

**Rule.** The coordinator's extracted file map must equal those intended paths. `extractApprovedPaths` scans backticked tokens throughout the plan outside the excluded sections (`src/evidence.ts` lines 183–193).

**Failure.** Direct extraction returned 36 paths. The 20 extras include `githooks/`, `AGENTS.md`, `config.json` and `test/verify-config.test.ts`. The directory entry makes unrelated hook edits match the approved scope under `matchesApprovedPath`. Codex and Claude extracted exactly their respective 15 and 16 intended files.

**Correction.** Move incidental path references into Reuse and Scope or remove their code formatting. Check exact set equality after revision.

### 6. Claude and Antigravity — run the system test files

**Claim.** Claude lines 189–190 and Antigravity line 170 prescribe default `pnpm exec vitest run` with file filters.

**Rule.** Implementation must run all seven changed test files in full with the configuration that includes each file.

**Failure.** `vitest.config.ts` lines 7–10 exclude `test/cli.test.ts` and all three install files. A combined filtered run can pass with only the three fast files, missing the generated launcher, reinstall, preflight and remote assertions.

**Correction.** Use the scoped `pnpm test:fast` and `pnpm test:system` invocations in the Codex plan, lines 211–214.

### 7. Antigravity — test the actual reviewer command boundary

**Claim.** Test 5 (lines 157–160) proposes running the captured respawn command through a shell for all paths, including `restartPane`.

**Rule.** The restart test must check what reaches the launcher after tmux parses the guarded command.

**Failure.** At `src/tmux.ts` lines 2776–2789 the runner receives `if-shell` with an encoded multi-command branch. The ordinary `commandsIn` fixture cannot find a top-level `respawn-pane` there. Passing that branch to `/bin/sh` would interpret tmux commands as executables and bypass the parser under test.

**Correction.** Capture argv in the existing Antigravity review-token test at `test/tmux.test.ts` line 3002. Keep the mocked shell capture for ordinary launches. The proposed eight-ID by four-combination helper matrix can shrink to one case per distinct vendor mapping, the Cursor alias and independent omission boundaries.

### 8. Antigravity — keep launcher arguments within scope

**Claim.** Line 50 appends unrestricted `"$@"` to the Claude, Codex, Antigravity and Muse commands.

**Rule.** Adding two settings should preserve the existing launch behavior for unrelated arguments. Quoting preserves each argument but places no limit on what the CLI can interpret as an option.

**Failure.** For example, `start-codex.sh --version` currently ignores that argument and opens the interactive session. Under this plan the CLI would print its version and exit. Arbitrary extra `-c` assignments would reach it too.

**Correction.** Reuse the pair parser for these four launchers and translate only model and effort into vendor options. One unknown-option check in the stub harness suffices.

## Conclusion

Revise before implementation. All three plans reuse the shared schema, owner-setting merge, frozen roster, common tmux launch path and existing test fixtures. They leave remote configuration on the server and preserve the current recovery and review lifecycles. No new file, dependency or repository fixture is needed.

Claude's shared parser keeps vendor flags in the launcher. Its marker addresses older scripts that ignore settings. Include that marker in the configured Cursor and reviewer stubs. Codex covers the distinction between missing and mismatched frozen effort. Antigravity handles TOML string typing explicitly. The existing schema, installer, CLI, launcher, tmux and report tests cover distinct boundaries. Keep the focused cases and avoid repeating equivalent combinations.

I checked the exported plan hashes, extracted paths, CLI parsing and help matching. No product suite ran for this review.
