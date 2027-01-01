# Implementation comparison for issue 402

## Comparison

All three pins follow the selected plan closely and change the same 16 product files. They
store, freeze, deliver and report both settings the same way. The differences are in a few
directly typed launcher commands, the docs, the tests and the amount of code.

No recorded check results were listed for any pin, so they are missing, not passed. I ran no
implementation's tests. The ratings come from reading the code, and from small checks that
ran the same inputs against every pin and the baseline:

- 47 runs of the generated launchers under `/bin/bash` 3.2 with stub CLIs
- the config schema, the launcher refusal and the tmux start command
- each pin's OpenCode check against the help of the installed OpenCode 2.2.2

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| antigravity | `bcbd0d74dc5f19a06e4067be29d996330443359f` | 4 | 4 | 3 | 3 | 3 | 4 | 90 | 0 | 90 | none |
| codex | `a31fd3ba9d5b0f148ad1b5d441b4432777811398` | 4 | 4 | 3 | 4 | 4 | 4 | 96.25 | 0 | 96.25 | none |
| claude | `f7063c1b573202947e83c322b57564be81d55d58` | 4 | 3 | 3 | 3 | 4 | 4 | 87.5 | 0 | 87.5 | none |

- selected-plan from claude: `28950d84c16b86d16d3499b4db68df2628c1d13f`

### antigravity

- antigravity / Correctness / observed: repro generated launchers with stub CLIs; every planned launch and refusal behaved as specified
  Finding: Each vendor must receive its own flags, and bad or unsaved settings must stop the launch. All seven vendors got the right arguments, including Codex's quoted `"true"`. Repeated, valueless, mismatched and unsaved settings never reached the vendor. This pin also reads help printed to stderr, which the other two do not. OpenCode 2.2.2 prints help to stdout, so that makes no difference today.
- antigravity / Coverage / observed: docs/setup-workspace.md:650
  Finding: The guide must cover the flag table, launcher refresh, frozen values, direct runs, and the remote host's config and version. It covers all of them, with the remote version rule at line 316. One old sentence at line 798 still says no live OpenCode version was available, which contradicts the new 2.2.2 check. The plan did not ask for that line to change, so it does not lower the rating.
- antigravity / Regression / observed: scripts/lib/launcher.sh:268
  Finding: An explicit OpenCode subcommand must be left alone. `start-opencode.sh --standalone mini --model x` now runs `mini --standalone mini --model x`; the baseline passed it through unchanged. OpenCode 2.2.2 accepts an option before `mini`, but rejects the doubled form with `Unexpected positional argument: "mini"`. Only directly typed commands are affected, because coord itself sends only `--model`. Smallest test: that command with the 2.x stub, expecting unchanged arguments.
- antigravity / Test quality / risk: test/tmux.test.ts:2706
  Finding: An effort set on Grok or Copilot must also be refused when the launcher lacks the new marker. The refusal is tested only with a Codex agent, and the Grok stub at line 2649 always has the marker. Limiting the check to the four newly supported agents would still pass, and an outdated Grok launcher would then fail later, in its pane. Smallest test: a Grok launcher with only the Grok marker, and effort set.
- antigravity / Simplicity / observed: src/cli.ts:867
  Finding: New code should reuse what exists and leave nearby code readable. The new helper was inserted between `prepareGrokLaunch` and its doc comment, so the comment now describes the wrong function. Two manual-mode blocks in `scripts/lib/launcher.sh:571` repeat the same logic for model and effort. `src/state.ts:236` exports three names that nothing else imports. The source and launcher diff is 331 changed lines, against 213 and 218 for the others. A separate Grok start test was added where the plan extends the existing one.

### codex

- codex / Correctness / observed: repro generated launchers with stub CLIs; every planned launch and refusal behaved as specified
  Finding: The vendor arguments and refusals match the plan for all seven vendors, as for the other pins. The marker check also needs a whole matching line, so a launcher that only mentions the marker in a comment is still refused. The other two accept it.
- codex / Correctness / observed: scripts/lib/launcher.sh:227
  Finding: An option's value must not be mistaken for a subcommand. `--prompt run --model x` is left without `mini`, because the scan stops at any argument equal to `mini` or `run`. OpenCode 2.2.2 then rejects `--model`, as it does at the baseline. Only a prompt or agent named exactly `mini` or `run`, typed before the model, triggers it, so the rating stays at 4. The same rule keeps `--standalone mini --model x` working, which the other two break.
- codex / Coverage / observed: docs/setup-workspace.md:647
  Finding: The guide must cover the same list. It does, and it gives the CLI version checked for each vendor and says at line 256 that older servers reject `effort`. It is the only pin that corrects the old statement that no live OpenCode version was available.
- codex / Regression / observed: scripts/lib/launcher.sh:491
  Finding: In manual mode, Copilot must accept a supplied model when none is saved. This pin adds an unplanned refusal of `auto` that applies in manual mode too. Outside an issue, `start-copilot.sh --model auto` now exits 1; the baseline and the other two pins launch it, and Copilot's own help documents `auto`. Issue launches already refused `auto` before this change. No test covers the new refusal. Smallest fix: remove the block. Smallest test: a manual run with `--model auto`, expecting it to reach the stub.
- codex / Test quality / observed: test/tmux.test.ts:2650
  Finding: Tests should fail if any affected agent skips the launcher check. This is the only pin that tests a Grok launcher with the old marker and effort set. Its real tmux restart test at line 3015 also uses a model containing an apostrophe, so it checks the nested quoting.
- codex / Simplicity / observed: scripts/lib/launcher.sh:280
  Finding: Vendor flags should be easy to compare and change. One short block sets them for every vendor, and each command line adds the result once. This is the smallest source and launcher diff of the three, and it has no unused exports.

### claude

- claude / Correctness / observed: repro generated launchers with stub CLIs; every planned launch and refusal behaved as specified
  Finding: The vendor arguments and refusals match the plan for all seven vendors, as for the other pins. Its OpenCode check also chose `mini` against the real 2.2.2 help.
- claude / Coverage / observed: docs/setup-workspace.md:264
  Finding: The plan says the docs will warn that an older server rejects `effort`. This pin only says to set the values on the server. An owner who adds `effort` before upgrading the server gets a config error there with no guidance. The flag table also leaves out the checked CLI versions, and line 766 keeps the outdated statement that no live OpenCode version was available. Smallest fix: one sentence in the remote section.
- claude / Regression / observed: scripts/lib/launcher.sh:263
  Finding: An explicit OpenCode subcommand must be left alone. `start-opencode.sh --standalone mini --model x` becomes `mini --standalone mini --model x`, which OpenCode 2.2.2 rejects with `Unexpected positional argument: "mini"`. The baseline passed it through. This is the same defect as in the antigravity pin, with the same limited reach.
- claude / Test quality / risk: test/tmux.test.ts:2715
  Finding: An effort set on Grok or Copilot must also be refused when the launcher lacks the new marker. Only a Codex agent is tested, so limiting the check to the four newly supported agents would still pass. In its favour, the refusal tests check the error text as well as the exit status, and the real tmux restart test at line 3014 uses a model full of shell characters.
- claude / Simplicity / observed: scripts/lib/launcher.sh:228
  Finding: New code should replace duplication, not add to it. One 16-line parser replaces both older argument checks and also validates the saved values. One helper in `src/cli.ts` serves both launch commands.

### Scope and reuse

No pin adds a file, a dependency or a new mechanism, and all three reuse the existing
fixtures. Antigravity also replaces Copilot's model pattern with a shared one and rewrites an
unaffected Gemini line. Codex adds the `auto` refusal covered above. None of this is large
enough to lower Scope.

One limit applies to all three. Whether OpenCode's default background service applies the
configured model is still unverified, and each pin's docs say so.
