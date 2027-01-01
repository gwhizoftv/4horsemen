# Plan Review — Issue #402

Reviewed bound plans:
- Codex plan: `6fd048ece1634b32d914e3af560d10a7fec83524` (`.plans/issue-402/plan.md`)
- Claude plan: `1d75b68473080ce48d97193a88724a74033e2925` (`.plans/issue-402/plan.md`)
- Antigravity plan: `d96338fc5e03ccdd0af7cb284bd77ceb4baaa3c6` (`.plans/issue-402/plan.md`)

## Findings

### Codex plan (`6fd048ece1634b32d914e3af560d10a7fec83524`)

**Scope, reuse, and test evaluation:** Stays within Issue #402, creates zero new files, reuses `agentConfigSchema`, `agentSeat`, `settingGroups`, `shellQuote`, `renderIssueReport`, and existing stub/unit fixtures without introducing unnecessary Git repositories or loops, and keeps `src/remote.ts` untouched. Notably good catches include keeping vendor flag mapping in `scripts/lib/launcher.sh`, gating Copilot's empty-saved fallback to manual mode only, and rejecting repeated `model=`/`effort=` preflight lines. However, three blocking failures and two minor issues remain:

#### 1. Blocking — Unconditional `mini` prepend on OpenCode breaks OpenCode v1.x and misses non-leading model flags
- **Plan claim / section:** "Reuse and Scope → Transport and vendor launch", item 6 (`"For the coordinator's leading --model ID form prepend mini once, including when the owner invokes the script that way directly."`).
- **Rule that must hold:** `start-opencode.sh` must route `--model` through `opencode mini` only when bare `opencode --help` does not declare `--model` and `opencode mini --help` does declare `--model`, and must handle `--model`/`-m` whenever passed before `--` without an explicit subcommand.
- **Concrete failure:** On an OpenCode v1.x installation (where bare `opencode --model <id>` is the interactive CLI and `mini` is not a subcommand), unconditionally prepending `mini` executes `opencode mini --model <id>`, which treats `mini` as a directory path or fails to launch. Conversely, on OpenCode v2.2.2, invoking `start-opencode.sh --standalone --model provider/model` or `start-opencode.sh -m provider/model` misses the leading-`--model` check and exits 1 with `Unrecognized flag: --model` / `Unrecognized flag: -m`.
- **Smallest correction:** When `$1` starts with `-` and `--model`, `--model=*`, or `-m` appears before `--`, probe `opencode --help` and `opencode mini --help` with the existing bounded `launcher_probe` using an anchored option-line pattern, and prepend `mini` only when bare help omits `--model` and `mini --help` declares it.

#### 2. Blocking — Existing `start-{claude,codex,antigravity,muse}.sh` launchers silently discard `model` and `effort` after upgrade
- **Plan claim / section:** "Reuse and Scope → Transport and vendor launch" (items 1 and 3) and "Reuse and Scope → Reporting and documentation" (relying solely on setup documentation to tell owners to run `coord install` after upgrading).
- **Rule that must hold:** When `model` or `effort` is configured on an agent whose earlier generated launcher ignored positional arguments (`claude`, `codex`, `antigravity`, `muse`), launch preparation must fail closed before starting the pane rather than silently starting the CLI with default settings while `start.json` and `coord status` report the configured values.
- **Concrete failure:** Existing clones generated before this issue have `start-claude.sh`, `start-codex.sh`, `start-antigravity.sh`, and `start-muse.sh` whose `exec` lines drop `"$@"` without error. An owner who upgrades `coord`, adds `agents[].model` or `agents[].effort` to `config.json`, and runs `coord <issue>` or `coord manual` without first running `coord install` gets a successful launch whose frozen `start.json` and `coord status` report the requested model/effort while the agent actually runs on its default model and effort.
- **Smallest correction:** Embed a launcher capability marker in `write_launcher` and check it in `resolveAgentLauncher` whenever `effort` is set, or whenever `model` is set on `claude`, `codex`, `antigravity`, or `muse`, failing closed with a message directing the owner to run `coord install` (leaving configs without those settings unaffected).

#### 3. Blocking — Hardcoded per-vendor effort allowlists block new vendor tiers, and unquoted Codex `-c model_reasoning_effort=LEVEL` hits TOML type coercion
- **Plan claim / section:** "Reuse and Scope → Settings and persistence" (`"Enforce the explicit CLI lists below"` for Claude, Antigravity, Muse, and Copilot, and `-c model_reasoning_effort=LEVEL` for Codex with `^[a-z][a-z0-9_-]*$`).
- **Rule that must hold:** `agents[].effort` validation must enforce strict literal token syntax without hardcoding closed per-vendor tier enums that go stale as CLIs evolve, and Codex's `-c` override must encode the effort value as a TOML string literal so Codex's TOML parser cannot coerce bare keywords into non-string types.
- **Concrete failure:** First, vendor CLIs actively add reasoning tiers (Claude recently added `xhigh`, Muse supports `ultra`, Antigravity/Copilot support `none`/`minimal`); hardcoding closed lists in `agentConfigSchema` causes `coord` to reject valid owner `config.json` entries whenever a vendor CLI adds a tier until `coord` itself is patched. Second, Codex `0.180.0` parses `-c key=value` as TOML first: passing unquoted `-c model_reasoning_effort=true` (accepted by `^[a-z][a-z0-9_-]*$` because Codex is excluded from the allowlist) fails Codex bootstrap config loading with `invalid type: boolean 'true', expected a string in 'model_reasoning_effort'`, whereas TOML-quoted `-c 'model_reasoning_effort="high"'` always parses as a TOML string.
- **Smallest correction:** Use one strict literal token grammar across all six effort-capable agents (leaving tier membership to each vendor CLI) and pass Codex's override as a TOML basic string (`-c "model_reasoning_effort=\"$level\""`).

#### 4. Minor — Ambiguous quoting rule in `TmuxController.launchCommands` risks breaking `test/tmux.test.ts` when unset
- **Plan claim / section:** "Reuse and Scope → Transport and vendor launch", item 1 (`"Extend the current quoted path to any configured agent, keeping the existing no-option invocation for other agents."`).
- **Rule that must hold:** When neither `model` nor `effort` is configured and no Grok/Copilot runtime context is injected, `launchCommands` must keep the existing unquoted `launcher` string for `claude`, `codex`, `antigravity`, and `muse`.
- **Concrete failure:** Reading "any configured agent" as any of the seven supported seats (rather than an agent with `model` or `effort` configured) wraps `join(clone, "start-claude.sh")` in single quotes even when both fields are unset, breaking `test/tmux.test.ts:808` (`expect(launch.at(-1)).toEqual(["respawn-pane", "-k", "-t", "coord-3:claude", "-c", clone, join(clone, "start-claude.sh")])`).
- **Smallest correction:** Clarify that `shellQuote` applies only when runtime context or `model`/`effort` arguments are present, or for `opencode`, `grok`/`cursor`, and `copilot` (matching today's omission command verbatim).

#### 5. Minor — `docs/coord-driver.md` Grok launch description omitted from file list
- **Plan claim / section:** "Exact File List to be changed or deleted" (lists `README.md` and `docs/setup-workspace.md`, omitting `docs/coord-driver.md`).
- **Rule that must hold:** Operator documentation describing Grok's launch flags should remain consistent with the implemented flags.
- **Concrete failure:** `docs/coord-driver.md:525` continues to state `"Grok starts with --trust --sandbox <profile>, plus --model when one is saved"`, omitting `--reasoning-effort`.
- **Smallest correction:** Include `docs/coord-driver.md` in the file list to update that line alongside the other docs.

---

### Claude plan (`1d75b68473080ce48d97193a88724a74033e2925`)

**Scope, reuse, and test evaluation:** Stays within Issue #402, creates zero new files, reuses `agentConfigSchema`, `agentSeat`, `settingGroups`, `resolveAgentLauncher`, `launchCommands`, `shellQuote`, `launcher_probe`, and existing test fixtures, and proposes focused tests without extra Git fixtures. Notably good catches include the `# coord-start-settings-v1` marker check in `resolveAgentLauncher` to prevent outdated launchers from silently dropping settings, keeping vendor flag translation centralized in `scripts/lib/launcher.sh`, and rejecting hardcoded per-vendor effort level enums. However, three blocking failures and one test-coverage gap remain:

#### 1. Blocking — OpenCode `mini` routing does not verify `opencode mini --help`, lacks anchored option matching, and ignores non-leading `--model`/`-m`
- **Plan claim / section:** "Exact File List to be changed or deleted → `scripts/lib/launcher.sh`" (`"When the first is --model, the launcher reads --help through the existing five-second launcher_probe. If bare help does not list --model, it runs opencode mini; otherwise it runs bare opencode"`).
- **Rule that must hold:** `start-opencode.sh` must inspect bare `opencode --help` with an anchored option-line pattern (not a plain substring check), must confirm `opencode mini --help` actually declares `--model` before prepending `mini`, and must detect `--model`/`-m` anywhere before `--` when no explicit subcommand was supplied.
- **Concrete failure:** (a) If `launcher_probe "${coord_agent_cmd[@]}" --help` times out, fails, or runs against a build/wrapper that lacks both `--model` in bare help and a `mini` subcommand, blindly prepending `mini` executes `opencode mini --model <id>` and fails with an unrelated `mini` subcommand/directory error instead of surfacing the CLI's actual `--model` error. (b) Without anchored option-line matching (as used in `launcher_check_grok` at `scripts/lib/launcher.sh:204`), any help prose mentioning `--model` falsely selects bare `opencode` and crashes on OpenCode v2.2.2 with `Unrecognized flag: --model`. (c) Checking only `$1 == --model` misses direct owner invocations such as `start-opencode.sh --standalone --model provider/model` or `start-opencode.sh -m provider/model`, which crash on OpenCode v2.2.2 with `Unrecognized flag`.
- **Smallest correction:** Scan arguments before `--` whenever `$1` starts with `-` for `--model`, `--model=*`, or `-m`; check both `opencode --help` and `opencode mini --help` with an anchored option-line regex, and prepend `mini` only when bare help lacks `--model` and `mini --help` declares it.

#### 2. Blocking — `launcher_prepare_copilot` keeps the empty-saved `model` fallback unguarded in issue mode while rejecting manual-mode `--effort` inconsistently
- **Plan claim / section:** "Exact File List to be changed or deleted → `scripts/lib/launcher.sh`" (`"A supplied effort that differs from the saved one, including when none is saved, stops the launch. Existing model rules stay as they are."`).
- **Rule that must hold:** In automated issue mode (`COORD_ISSUE` set and `COORD_MANUAL != 1`), `start-copilot.sh` must take both frozen `model` and frozen `effort` strictly from `coord copilot-launch` and fail closed on any mismatch or missing frozen `model=` (never falling back to argv). In manual mode, direct launcher invocations when `config.json` omits `model` or `effort` must behave consistently across both options, and duplicate preflight setting lines must be rejected.
- **Concrete failure:** Preserving `scripts/lib/launcher.sh:450-452` (`if [[ -n "$supplied" && -z "$model" ]]; then model="$supplied"; fi`) unchanged leaves the argv-to-model fallback active even during automated issues — masking a missing `model=` line in `copilot-launch` output before line 457's completeness check can reject it. Meanwhile, in manual mode when `config.json` defines neither `model` nor `effort`, `start-copilot.sh --model gpt-5.4` succeeds (as required by `test/install.launchers.test.ts:586`) while `start-copilot.sh --model gpt-5.4 --effort high` fails closed.
- **Smallest correction:** Restrict the empty-saved argv fallback for both `model` and `effort` to manual mode only, fail closed in issue mode whenever supplied `model` or `effort` differs from `copilot-launch` output (including when frozen `effort` is unset or `model=` is absent), and reject duplicate `model=`/`effort=` lines from preflight output.

#### 3. Blocking — Unquoted Codex `-c "model_reasoning_effort=$coord_effort"` contradicts the TOML-quoted command measured in the plan and fails on TOML bare keywords
- **Plan claim / section:** "Exact File List to be changed or deleted → `src/state.ts`" (`effort` matching `^[A-Za-z][A-Za-z0-9_-]*$`) and "`scripts/lib/launcher.sh`" (`"Codex gets -c \"model_reasoning_effort=$coord_effort\", like its two existing -c settings."`).
- **Rule that must hold:** Every effort token accepted by `agentConfigSchema` for Codex must be encoded as a TOML string in `-c model_reasoning_effort=...` so Codex's `-c` TOML parser cannot reinterpret bare keywords as booleans or floats.
- **Concrete failure:** In Bash, `-c "model_reasoning_effort=$coord_effort"` strips the shell double quotes and passes bare `model_reasoning_effort=<level>` (differing from the TOML-quoted `codex -c model_reasoning_effort="high"` reported in the plan's own "What was measured" section). Because `^[A-Za-z][A-Za-z0-9_-]*$` accepts `true` and `false` (and `inf`/`nan`), passing `-c model_reasoning_effort=true` to Codex `0.180.0` aborts bootstrap config loading with `invalid type: boolean 'true', expected a string in 'model_reasoning_effort'`.
- **Smallest correction:** Pass `-c "model_reasoning_effort=\"$coord_effort\""` (a valid TOML basic string) so Codex always parses the override as a string.

#### 4. Minor — Test plan misses Copilot `effort` in `test/tmux.test.ts`, absent-saved-effort refusal in strict launcher tests, and effort-only rendering in `test/issueReport.test.ts`
- **Plan claim / section:** "Tests", items 3, 4, 5, and 7.
- **Rule that must hold:** Tests must verify `TmuxController` delivery for Copilot `effort`, fail-closed refusal in `start-grok.sh` and `start-copilot.sh` when `--effort` is passed for an issue with no frozen `effort` (plus duplicate/malformed pairs), and independent rendering of `Starting effort:` when no agent configures `model`.
- **Concrete failure:** Following the planned test list as written would not catch (a) `TmuxController` omitting Copilot's `--effort` during `startSession` or dead-pane repair, (b) `start-grok.sh` or `start-copilot.sh` silently accepting `--effort` in issue mode when `start.json` froze no `effort`, or (c) `renderIssueReport` failing to emit `Starting effort:` (or emitting an empty `Starting models:`) when only `effort` is set.
- **Smallest correction:** Extend the existing Copilot test in `test/tmux.test.ts`, add absent-saved-effort and malformed-flag assertions to the existing Grok and Copilot launcher tests in `test/install.mailbox.test.ts` and `test/install.launchers.test.ts`, and add an effort-only case to `test/issueReport.test.ts`.

---

### Antigravity plan (`d96338fc5e03ccdd0af7cb284bd77ceb4baaa3c6`)

**Scope, reuse, and self-audit:** Stays within Issue #402, creates zero new files, reuses existing fixtures and schema/launcher/reporting modules, and includes anchored dual-probe OpenCode `mini` detection plus TOML-quoted Codex `-c model_reasoning_effort="..."`. Reviewing it against the same rules surfaces two concrete gaps to address if selected:

#### 1. Blocking — Existing `start-{claude,codex,antigravity,muse}.sh` launchers silently discard `model` and `effort` after upgrade
- **Plan claim / section:** "Exact File List to be changed or deleted → `src/tmux.ts` and `scripts/lib/launcher.sh`" (relying on docs to remind owners to run `coord install` rather than checking a launcher capability marker).
- **Rule that must hold:** When `model` or `effort` is configured on an agent whose earlier generated launcher dropped positional arguments (`claude`, `codex`, `antigravity`, `muse`), `resolveAgentLauncher` must fail closed before launch rather than silently starting the CLI with default settings while `start.json` and `coord status` report the configured values.
- **Concrete failure:** On an upgraded workspace whose clones were not yet refreshed with `coord install`, `start-claude.sh`, `start-codex.sh`, `start-antigravity.sh`, and `start-muse.sh` ignore `"$@"` and exit 0 into the CLI with its default model and effort.
- **Smallest correction:** Stamp a marker (such as `# coord-start-settings-v1`) in `write_launcher` and check it in `resolveAgentLauncher` when `effort` is set, or when `model` is set on `claude`, `codex`, `antigravity`, or `muse`.

#### 2. Minor — Vendor flag mapping is split across `src/tmux.ts` and `scripts/lib/launcher.sh`, and `launcher_prepare_copilot` should reject duplicate preflight lines and restrict its `model` fallback to manual mode
- **Plan claim / section:** "Exact File List to be changed or deleted → `src/tmux.ts` and `scripts/lib/launcher.sh`".
- **Rule that must hold:** Vendor CLI flag translation should live in one place (`scripts/lib/launcher.sh`), and `launcher_prepare_copilot` / `launcher_prepare_grok` should reject duplicate `model=`/`effort=` preflight lines and restrict empty-saved argv fallbacks to manual mode only.
- **Concrete failure:** Splitting `--reasoning-effort` and `-c model_reasoning_effort=...` into `src/tmux.ts` forces both `src/tmux.ts` and `scripts/lib/launcher.sh` to stay in lockstep on vendor flag spellings and allows unrestricted `"$@"` forwarding on `claude`/`codex`/`antigravity`/`muse`; additionally, retaining Copilot's unguarded `if [[ -n "$supplied" && -z "$model" ]]` in issue mode masks a missing `model=` preflight line.
- **Smallest correction:** Pass uniform `--model` / `--effort` pairs from `src/tmux.ts`, parse and map them to vendor flags in `scripts/lib/launcher.sh`, reject duplicate preflight lines, and confine Copilot's empty-saved fallback to manual mode.

## Conclusion

All three bound plans (`6fd048ece1634b32d914e3af560d10a7fec83524`, `1d75b68473080ce48d97193a88724a74033e2925`, `d96338fc5e03ccdd0af7cb284bd77ceb4baaa3c6`) are well-scoped, create no new files, reuse existing schema/launcher/test infrastructure, and independently confirm that OpenCode v2.2.2 rejects bare `opencode --model` and requires `opencode mini --model`. Each plan has concrete blocking defects that should be resolved during plan revision:

- **Codex (`6fd048ece1634b32d914e3af560d10a7fec83524`):** unconditionally prepends `mini` on OpenCode (breaking v1.x and non-leading `--model`/`-m`), lacks a stale-launcher check (allowing existing `start-{claude,codex,antigravity,muse}.sh` launchers to silently ignore `model`/`effort`), and hardcodes closed per-vendor effort enums while leaving Codex `-c` unquoted against TOML type coercion.
- **Claude (`1d75b68473080ce48d97193a88724a74033e2925`):** routes OpenCode to `mini` without checking `opencode mini --help` or using anchored option-line matching (and only when `$1 == --model`), leaves Copilot's empty-saved `model` fallback active in issue mode while inconsistently rejecting manual-mode `--effort`, and passes unquoted Codex `-c "model_reasoning_effort=$coord_effort"` despite accepting TOML boolean/float keywords in `effort`.
- **Antigravity (`d96338fc5e03ccdd0af7cb284bd77ceb4baaa3c6`):** lacks the stale-launcher capability marker check in `resolveAgentLauncher`, splits vendor flag mapping between `src/tmux.ts` and `scripts/lib/launcher.sh`, and leaves Copilot's empty-saved `model` fallback unguarded in issue mode.

Combining Claude's launcher capability marker (`# coord-start-settings-v1` checked in `resolveAgentLauncher`), single-site vendor flag mapping in `scripts/lib/launcher.sh`, and non-hardcoded effort validation with Codex's strict manual-only Copilot fallback and duplicate-preflight-line rejection — plus Antigravity's anchored dual-probe OpenCode `mini` detection and TOML-quoted Codex `-c "model_reasoning_effort=\"...\""` — resolves every blocking finding cleanly.
