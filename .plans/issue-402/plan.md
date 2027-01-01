# Issue 402 — Starting model and effort per agent

Implementation plan for [issue #402](https://github.com/gwhizoftv/4horsemen/issues/402) · `protocolVersion` 1

Use two independent, optional fields on each workspace agent, `model` and `effort`.
A new issue records the requested settings once. Every launch for that issue
uses the recorded values. Manual sessions use the current workspace settings.
Changing either setting leaves running panes alone.

## Exact File List to be changed or deleted

Change the following existing files. No deletions.

- `src/state.ts` — extend the shared agent schema and its field-specific errors.
- `src/setupWorkspace.ts` — mark effort as owner-controlled alongside model.
- `src/tmux.ts` — transport both optional settings to the launcher in the common pane launch command.
- `src/cli.ts` — include both settings in Grok and Copilot launch preparation.
- `scripts/lib/launcher.sh` — parse launcher arguments, compare managed settings and emit the correct interactive vendor argv.
- `src/issueReport.ts` — show frozen starting effort alongside the existing model summary.
- `README.md` — introduce both keys, supported agents and remote ownership, with a setup guide link.
- `docs/setup-workspace.md` — document the per-agent options, examples, persistence, restart behavior and limitations.
- `test/state.test.ts` — config and frozen state validation.
- `test/install.configuration.test.ts` — saved agent settings across setup runs.
- `test/cli.test.ts` — manual and frozen launch plans and remote workspace selection.
- `test/tmux.test.ts` — literal launcher arguments through initial launch, manual, repair and reviewer restart.
- `test/install.mailbox.test.ts` — generated Claude, Codex, Antigravity and Grok arguments and refusal cases.
- `test/install.launchers.test.ts` — generated Muse, OpenCode and Copilot arguments and refusal cases.
- `test/issueReport.test.ts` — independent presence and omission in the report.

## Exact file list to be created

None. The existing schema, launcher template, report and test fixtures cover the
whole path. Generated clone scripts remain untracked. No dependency is needed.

## Reuse and Scope

### Settings and persistence

Extend `agentConfigSchema`, which already supplies `AgentConfig`, `coordinatorConfigSchema`
and `startStateSchema`. Scope the model check to the seven seats below via
`agentSeat` so `cursor` keeps its stored spelling and shares Grok's behavior.
Continue to reject these settings on other IDs while accepting their existing
configs without either key. Keep the shared single-token model regex for every
seat. Additionally retain OpenCode's `PROVIDER_MODEL` check (including nested
paths and suffixes), its pull requirement and Copilot's case-insensitive ban on
`auto`.

Use an optional string for effort. Require a full lowercase level token matching
`^[a-z][a-z0-9_-]*$` without trimming or coercion. Reject empty values, leading
options, whitespace, controls and punctuation outside that grammar. In the
existing refinement, report errors on `effort` naming the agent and its allowed
levels or lack of support. Enforce the explicit CLI lists below. For Grok and
Codex, validate token syntax and leave model-specific level availability to
the vendor. Never synthesize an effort when only a model is set.

| Agent | Vendor argv for effort | Accepted levels or boundary |
| --- | --- | --- |
| Claude | `--effort LEVEL` | low, medium, high, xhigh, max |
| Antigravity (agy) | `--effort LEVEL` | none, low, medium, high, xhigh, max |
| Muse | `--reasoning-effort LEVEL` | none, minimal, low, medium, high, xhigh, max, ultra |
| Grok or saved Cursor | `--reasoning-effort LEVEL` | literal level supported by that CLI and model |
| Copilot | `--reasoning-effort LEVEL` | none, minimal, low, medium, high, xhigh, max |
| Codex | `-c model_reasoning_effort=LEVEL` | literal level supported by that CLI and model |
| OpenCode | reject configured effort | no interactive effort flag |

Add `effort: "owner"` to `settingGroups`. The existing `agentSettings` loop in
`buildWorkspaceConfig` carries explicit values across both onboarding and install
for retained seats. Absent keys stay absent. Keep `resolvedAgents` and
`resolveIssueAgents` spreading/selecting whole agents. Preserve the issue-only
`resolveConcreteCopilotModel` precedence of config, `COPILOT_MODEL`, then
Copilot settings, with a concrete model required before startup. `startIssue`
already passes that resolved roster to `initializeOperationalState` and to
the launch effects. Old `start.json` files remain valid without migration.

`restoreTerminals` and the final-review restart in `src/runLoop.ts` already
select from `start.agents`. Reuse those paths and the current reviewer eligibility,
repair preflights and scheduling. `remote-host` already re-enters `runCli` with
the server product and optional selection. Leave `src/remote.ts`, SSH arguments,
config discovery and the manual/issue lifecycles unchanged.

### Transport and vendor launch

1. In `TmuxController.launchCommands` append independent `--model ID` and
   `--effort LEVEL` pairs in that order after the launcher. These are the
   generated script's arguments. Use the existing `shellQuote` on every word
   of the command including the launcher and any runtime environment prefix.
   Extend the current quoted path to any configured agent, keeping the existing
   no-option invocation for other agents. Keep `COORD_GROK_*` and `COORD_COPILOT_*`
   scoped to their own panes. `startSession`, manual and repair via `ensureSession`,
   and `restartPane` share this builder. Retain `commandString` for the outer
   tmux parser and preserve the reviewer token and log setup.
2. In `prepareGrokLaunch` and `prepareCopilotLaunch` replace the duplicate model
   formatters with one small formatter returning optional `model=…` and
   `effort=…` lines in stable order. Emit the registered agent's values for
   manual mode and only the validated frozen agent's values for issues. Retain
   the manual marker, profile, sandbox paths and allowed commands. Keep clone
   ownership, active roster, runtime location, hook, profile and concrete
   Copilot model checks intact.
3. In `write_launcher` embed one Bash 3.2 compatible pair parser via `declare -f`
   for the six effort-capable seats. Use it to avoid duplicating the two strict
   parsers and to keep arbitrary flags out of the four newly configurable
   launchers. Accept either pair alone, both once, or neither. Check arity before
   reading values under `set -u`. Reject duplicate, unknown, positional, missing,
   empty, option-like or malformed inputs. Match the schema's token shapes,
   allowing model punctuation such as quotes and dollar signs as data. Keep
   supplied values separate from coordinator output. Preserve the grant block
   for ordinary agents
   (it depends on `prepare` being empty).
4. Read the extra line with `IFS= read -r` in `launcher_prepare_grok` and
   `launcher_prepare_copilot`. In issue mode take both final values solely
   from the preflight output. Each supplied value must match its saved counterpart exactly,
   including refusal if that field is absent. When a pair is omitted, still use
   the saved value. Reject malformed or repeated setting lines, failed preflight
   and incomplete issue context before vendor exec. In particular, keep
   Copilot's supplied-value fallback confined to manual mode. Preserve Grok's
   registered manual comparison, Copilot's manual conflict check, and existing
   standalone manual behavior without an installation. Apply the same rules to
   effort. Keep token stripping, sandbox and grant boundaries unchanged.
5. Keep vendor mapping in `launcher_command` and its shell helpers. Append
   `--model` and one literal ID if present, then the table's effort arguments
   if present. Use quoted arrays with the existing empty-array guard.
   For Codex the override is one key/value argument following a separate `-c`,
   alongside its existing update and vim settings. Never evaluate input as shell
   code or pass arbitrary config overrides through. Keep all existing vendor
   flags, including Codex's daemon setting, and preserve the launcher markers
   and Copilot digest generation.
6. Keep OpenCode's own quoted `"$@"` forwarding. For the coordinator's leading
   `--model ID` form prepend `mini` once, including when the owner invokes the
   script that way directly. Keep the bare interactive invocation when unset
   and leave explicit subcommands alone. No permission overrides, automatic
   delivery, `run` command or conversion to a variant.

**Measured OpenCode behavior.** With an isolated home, `opencode --version`
reported v2.2.2. `opencode --standalone --model opencode/big-pickle` exited 1
with an unrecognized flag. `opencode mini --standalone --model opencode/big-pickle`
opened the interactive composer showing “Big Pickle · OpenCode”. The private
server flag isolated this check only. No prompt was submitted.

### Reporting and documentation

Keep `renderIssueReport`'s existing `Starting models:` line. Independently
render `Starting effort:` with comma-separated `id=level` entries in frozen
roster order, skipping unset fields and suppressing each empty line. This
also covers `coord status`. Describe these as starting requests, since owners
can switch settings in the pane.

In both guides explain which agents accept `agents[].model` and `agents[].effort`,
omission defaults, the Copilot exception and how `coord remote` uses only the
remote server's workspace `config.json` for these fields. In the setup
guide add a JSON example and the option/level table, correct the OpenCode-only
model claim, explain the interactive `mini` requirement and pull-only behavior,
and update the existing preservation and live-check notes. Explain how to refresh
generated launchers with `coord install` after upgrade, remove settings, and
distinguish manual launches, direct script arguments and frozen issue restarts.
Codex 0.180.0 warns that `-c` is deprecated. Explain that this per-launch override
leaves owner files alone and that defaults can live in `config.toml` or profiles.
Available levels depend on the [selected Codex model and client](https://developers.openai.com/codex/config-reference/).

## Tests

Extend existing cases with the smallest inputs that distinguish the new behaviors.

- `test/state.test.ts` — replace the Claude rejection with acceptance. Reuse
  `initialize` and the existing config/snapshot round trip for valid rows,
  including stored Cursor, effort alone and omitted settings. Check both schemas
  reject OpenCode effort, unsupported IDs with settings, a disallowed vendor
  level and representative malformed tokens (empty, leading dash, whitespace,
  control and assignment). Preserve existing invalid-model and legacy coverage.
- `test/install.configuration.test.ts` — in the existing per-ID `configuredWorkspace`
  case set model on every row and effort on every capable row. The first saved
  build proves preservation and the second proves idempotence after migration.
- `test/cli.test.ts` — use `launchFixture` with the plain Cursor clone and the
  existing `installedCopilotFixture` startup case. Change workspace values after
  start, then assert `readStartState` and issue preflight retain the original
  lines while manual preflight returns current values. Preserve the Copilot
  model fallback exercise. In the existing `registeredWorkspace` remote-host
  case save both fields on server Codex and check manual `ensureSession` and
  the selected issue snapshot. Reuse the existing calls without another SSH session.
- `test/tmux.test.ts` — reuse `commandsIn` and the OpenCode NUL capture with
  a quoted path and shell metacharacters in a model. Cover both fields at
  start on Codex, effort alone in manual mode on Claude, model alone and omission on OpenCode, retaining
  literal OpenCode coverage and checking no injected file appears. Extend the
  existing Cursor and Copilot assertions for effort and runtime isolation,
  including dead-pane repair. Capture arguments on the token-bearing restart
  in the existing Antigravity tmux test to exercise the second quoting layer.
  Keep one scenario per distinct boundary instead of a vendor-by-mode matrix.
- `test/install.mailbox.test.ts` — use the current `generatedFiles`, `fakeGit`
  and stub vendor captures to assert exact issue argv for Claude, Codex and
  Antigravity with both options after the unchanged grants. Keep manual omission
  checks. Extend the Grok profile stub with effort and verify saved-only and
  matching arguments, mismatched and unrecorded effort, and malformed pairs.
  Exercise the shared parser's duplicate, missing-value and unknown-flag refusals
  once each. Retain both managed launchers' existing wrong-model checks.
- `test/install.launchers.test.ts` — use the existing Bash and fake vendor
  captures for Muse's configured and default argv, OpenCode's `mini --model ID`
  versus bare launch, and Copilot's exact model and effort pairs with existing
  isolation intact. Pair the two OpenCode executable lookup paths with issue
  and manual coverage instead of multiplying independent cases. Exercise
  Copilot's saved value when omitted, manual fallback, mismatch and attempted
  injection when no effort was frozen. For both strict launchers prove refusal
  happens before vendor execution. Include a quote and literal shell syntax in
  model captures to catch splitting or evaluation.
- `test/issueReport.test.ts` — extend the existing frozen Copilot report with
  an effort-only participant, a participant with both fields and a baseline
  without either. Assert exact labels, order and omission.

During implementation run `pnpm build` before the system fixtures that invoke
the built CLI, then `pnpm typecheck` and `pnpm lint`. Run each changed test
file in full with its existing Vitest configuration.

```sh
pnpm test:fast test/state.test.ts test/tmux.test.ts test/issueReport.test.ts
pnpm test:system test/install.configuration.test.ts test/install.mailbox.test.ts test/install.launchers.test.ts test/cli.test.ts
```

## Alternatives Rejected

Baking options into scripts at installation would make edits stale and give
recovered issues the wrong settings. Reading live config for issue arguments
would also lose the distinction between an omitted setting and a later edit.
Forwarding unrestricted arguments to managed launchers would allow callers to
supply sandbox or permission flags. Syncing a desktop config would override the
remote owner's choices. OpenCode's noninteractive run mode would lose the
attended pane.

## Risks and Mitigations

- **Version differences.** Document the measured interactive OpenCode version
  and Codex deprecation. Keep vendor defaults when fields are absent. Surface
  vendor errors for unsupported model combinations without silently retrying
  with another model.
- **Quoting and permissions.** Shell quoting at transport, fixed option names,
  literal arrays and comparisons with saved settings protect argument boundaries.
  Retain the permission, identity and environment assertions in existing tests.
- **Configuration drift.** Keep optional fields on each saved agent, including
  the legacy Cursor ID. Test changes made after startup and report only what
  the issue requested. No run format, selection or delivery policy changes.

## Conclusion

The workspace supplies each new session's settings. The issue snapshot keeps
them reproducible through repair and review. Owners can see what was requested,
and remote workspaces follow the same rules without a new transport.
