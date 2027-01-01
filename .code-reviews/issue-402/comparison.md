# Issue 402 implementation comparison

## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| antigravity | `bcbd0d74dc5f19a06e4067be29d996330443359f` | 3 | 4 | 3 | 3 | 3 | 4 | 81.25 | 0 | 81.25 | none |
| codex | `a31fd3ba9d5b0f148ad1b5d441b4432777811398` | 3 | 4 | 4 | 3 | 4 | 4 | 87.5 | 0 | 87.5 | none |
| claude | `f7063c1b573202947e83c322b57564be81d55d58` | 3 | 4 | 3 | 4 | 4 | 4 | 87.5 | 0 | 87.5 | none |

- selected-plan from claude: `28950d84c16b86d16d3499b4db68df2628c1d13f`

### Requirements and evidence

I checked [issue #402](https://github.com/gwhizoftv/4horsemen/issues/402) against each exported worktree. All three implement the per-agent settings from configuration through launch, recovery and status. Each product change uses exactly the 16 existing files in the plan. The supplied path lists also include the earlier plan and review. There are no new dependencies, test entry points or bound check proposals.

All three use the shared config and start schema, preserve the Cursor alias and OpenCode's pull-only provider/model rule, and classify both settings as owner choices in `src/setupWorkspace.ts:211`. They reuse the frozen roster, pane launch and reviewer restart paths. All check for outdated launchers at `src/tmux.ts:1357` and render model and effort independently at `src/issueReport.ts:253`. They extend the existing install, launcher, CLI, tmux, state and report fixtures. Their remote-host tests exercise the server's own manual roster and saved issue settings. Each setup guide covers the vendor flags, Codex deprecation and OpenCode service limitation, with a pointer from the README.

No coordinator check results were supplied for any pin. I read the tests and ran only independent probes. For each pin I rendered launchers with `write_launcher` in an isolated temporary home. A recording Codex executable received `--model` and the literal value `vendor/star'*` followed by `-c` and one argument containing `model_reasoning_effort="true"` for `--effort true --model "vendor/star'*"`. With only `--effort high`, all three omitted the model and retained the TOML quotes.

With installed OpenCode 2.2.2, all three generated scripts selected `mini` for `--model provider/model --help`. The checks below use the CLI's usage output to identify which command parsed the arguments. They do not verify a live background-service session. For the Copilot boundary check I sourced each template, set issue 17, and invoked `launcher_prepare_copilot` with no arguments and a stub returning complete issue paths, a sandbox profile, `model=AuTo` and `effort=high`. I did not start Copilot. The real TypeScript producers all reject this model. The check isolates how the shell handles malformed input from a producer.

### Antigravity

- antigravity / Correctness / observed: repro scripts/lib/launcher.sh:594 launcher_prepare_copilot accepted model=AuTo from stub issue preflight
  Finding: A saved issue model must be concrete even when no override is supplied. The shell checks presence after generic token validation. My preflight probe returned success with `coord_model=AuTo`. The current producer at `src/cli.ts:1024` prevents this in ordinary operation. An otherwise valid preflight fixture with mixed-case auto should fail before exec.
- antigravity / Regression / observed: repro scripts/lib/launcher.sh:251 start-opencode.sh --log-level info run --model provider/model --help printed mini usage
  Finding: A direct launch must retain an explicit OpenCode subcommand after global flags. The scanner sees the later model option and prepends `mini`. The unwrapped CLI printed `opencode run [flags] [<message...>]`. The generated script sent the same request to the interactive interface. The separate `--prompt mini --model provider/model --help` probe correctly selected `mini`.
- antigravity / Test quality / risk: test/install.launchers.test.ts:599
  Finding: The issue-mode and saved-only captures must verify the association between each option and its value. The four independent membership checks here and at line 630 also accept `--model high --reasoning-effort gpt-5.4`. The exact manual assertion at line 645 would miss a swap confined to saved values. Assert the ordered suffix in the issue captures.
- antigravity / Simplicity / observed: scripts/lib/launcher.sh:561
  Finding: The only mode-specific rule is whether a missing saved field can be filled. Lines 561–589 duplicate the two mismatch checks across modes, so changing how one field is compared requires keeping separate branches in sync. Filling only absent manual fields before a common comparison removes that duplication.
- antigravity / Coverage / observed: test/cli.test.ts:4158
  Finding: The retained Cursor fixture changes both fields after issue start and checks the frozen Grok records separately from manual settings. The real tmux test at `test/tmux.test.ts:3045` clears the previous capture before checking the restarted reviewer.

### Codex

- codex / Correctness / observed: repro scripts/lib/launcher.sh:227 start-opencode.sh --prompt mini --model provider/model --help printed bare usage
  Finding: An option value must not count as a subcommand. The scanner stopped at the prompt text, skipping both model probes. Adding `--standalone` and replacing help with an intentionally invalid flag produced `Unrecognized flag: --model in command opencode` as well as the deliberate error. Test a prompt whose value is `mini` or `run` before the model option.
- codex / Test quality / risk: test/tmux.test.ts:2733
  Finding: Effort must reach a repaired pane even when the owner leaves model selection to the vendor. The only Claude row always supplies a model, and line 2750 expects empty argv whenever model is absent. A change that gates effort on model presence would pass this table. Include a Claude effort-only row expecting exactly `--effort` and `high`.
- codex / Regression / observed: repro scripts/lib/launcher.sh:227 start-opencode.sh --log-level info run --model provider/model --help retained run usage
  Finding: The explicit `--log-level info run --model provider/model --help` probe retained the native `run` usage. The issue preflight check at line 491 also rejected mixed-case auto with a concrete-model diagnostic.
- codex / Coverage / observed: test/cli.test.ts:4685
  Finding: The existing remote-host fixture checks both server settings at the manual session boundary and in the frozen issue. The launcher tests at `test/install.launchers.test.ts:609` and line 636 check saved-only delivery and refusal when a supplied model would mask a missing one. The generator shares vendor mappings at `scripts/lib/launcher.sh:280`.

### Claude

- claude / Correctness / observed: repro scripts/lib/launcher.sh:505 launcher_prepare_copilot accepted model=AuTo from stub issue preflight
  Finding: The shell must refuse a non-concrete saved Copilot issue model even when argv is empty. My preflight probe returned success with `coord_model=AuTo` because this guard only checks for an empty model. The current producer at `src/cli.ts:1026` rejects it. A mixed-case auto record in the existing preflight stub should produce no vendor capture.
- claude / Regression / observed: repro scripts/lib/launcher.sh:253 start-opencode.sh --log-level info run --model provider/model --help printed mini usage
  Finding: OpenCode's explicit command must survive preceding global options. The scan continues past `run` and the later model flag selects the minimal interface. The native invocation printed `opencode run [flags] [<message...>]`. The separate `--prompt mini --model provider/model --help` probe correctly selected `mini`. Include a global option before the explicit subcommand in the routing table.
- claude / Test quality / observed: test/tmux.test.ts:3014
  Finding: The real reviewer test ties the launch token and literal arguments to the same capture. It checks that a model with shell metacharacters survives both parsers and that no file is created. The Claude repair row at line 2733 covers effort alone and both settings. Copilot refusal checks at `test/install.launchers.test.ts:621` assert the reason and absence of vendor execution.
- claude / Simplicity / observed: src/cli.ts:868
  Finding: One helper formats the two optional records for both managed agents and both modes. The launcher at `scripts/lib/launcher.sh:491` reuses the same parser for saved pairs, fills absent manual settings and compares supplied values once.
