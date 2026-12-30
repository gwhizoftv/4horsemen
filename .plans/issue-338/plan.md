# Issue #338 Plan (Revised) — Add GitHub Copilot CLI as an Opt-in Agent

Add GitHub Copilot CLI (`copilot`) as an opt-in participant (`coord onboard /path/to/app --agents codex,claude,copilot`), keeping `DEFAULT_AGENTS` unchanged. Every design choice below is grounded in Copilot CLI `1.0.129` (`copilot --help`, `copilot help config|environment|permissions|hooks|input|limits|billing|sandbox`, and isolated probes on this Ubuntu 24.04 host) and reuses existing coordinator mechanisms.

## Exact File List to be changed or deleted

### Launcher, shims, and ignores

1. `scripts/lib/launcher.sh`
   - Add `copilot` to `launcher_executable()` (`copilot`) and `launcher_environment()`:
     - Prepend `$HOME/.local/bin` before and after `.nvmrc` lookup (matching `claude`, `antigravity`, and `muse`).
     - Export `COPILOT_AUTO_UPDATE=false` (prevents CLI/plugin self-updates and ignores cached newer binaries on standalone installs) and `COPILOT_DISABLE_LOGIN_SHELL_ENV=1` (prevents Copilot's `bash -l` startup capture from shadowing `.coord/bin/git` and `.coord/bin/gh` on `PATH` or re-exporting ambient `GH_TOKEN`/`GITHUB_TOKEN` from login profiles).
   - Add `launcher_copilot_glob_escape()` (escapes `*`, `?`, `[` as `[*]`, `[?]`, `[[]` per Copilot's path-rule glob syntax) and `launcher_prepare_copilot()` (mirroring `launcher_prepare_grok()`):
     - Validate optional argv: accept either zero arguments or exactly `--model <non-empty-id>` (never shell-evaluated).
     - `unset COPILOT_ALLOW_ALL` so an ambient environment variable cannot bypass the no-`--allow-all` policy.
     - After the existing `coord.githubAccount` verification block runs (using `GH_TOKEN` locally inside the launcher), `unset GH_TOKEN GITHUB_TOKEN GH_ENTERPRISE_TOKEN GITHUB_ENTERPRISE_TOKEN` before `exec "${coord_agent_cmd[@]}"` so Copilot uses its own `copilot login` credentials (or an explicit `COPILOT_GITHUB_TOKEN`) instead of the workspace's repo GitHub account token.
     - Call `"$coord_agent_node" "$entry" copilot-launch --clone "$PWD"` to validate launch readiness (hook exclusivity, executable `.coord/bin/git` shim, frozen model consistency, and issue state) before starting Copilot. If an issue is active and verification fails (missing install, conflicting Claude/Copilot hooks, disabled hooks, missing shim, or mismatched supplied `--model`), refuse launch with the actionable remedy instead of degrading to unguarded or manual mode.
     - In automated issue mode (`[[ "${COORD_ISSUE:-}" =~ ^[1-9][0-9]*$ && "${COORD_MANUAL:-}" != 1 ]]`), build `coord_copilot_args` **without** `--allow-all`, `--allow-all-tools`, `--allow-all-paths`, `--allow-all-urls`, or blanket `--allow-tool=shell`:
       - `--add-dir` scoped to the exact four directories other agents receive (`$coord_drop`, `$coord_responses`, `$coord_root/issue-$COORD_ISSUE/inputs`, `$coord_root/issue-$COORD_ISSUE/worktrees` — never `$coord_agent_dir` or `$coord_root`).
       - Narrow built-in read rules: `--allow-tool="read(<escaped-clone>/**)"`, `--allow-tool="read(<escaped-drop>/**)"`, `--allow-tool="read(<escaped-responses>/**)"`, `--allow-tool="read(<escaped-inputs>/**)"`, `--allow-tool="read(<escaped-worktrees>/**)"`, `--allow-tool="read(<escaped-agent-dir>/action.md)"`, and `--allow-tool="read(<escaped-agent-dir>/protocol.md)"`. (During live verification, confirm whether Copilot `1.0.129`'s built-in read tool accepts explicit `read(abs-path)` for `action.md`/`protocol.md` without `--add-dir "$coord_agent_dir"`; never grant write access to `$coord_agent_dir`.)
       - Narrow built-in write rules: `--allow-tool="write(<escaped-clone>/**)"`, `--allow-tool="write(<escaped-drop>/**)"`, `--allow-tool="write(<escaped-responses>/**)"`, plus explicit deny rules `--deny-tool="write(<escaped-inputs>/**)"`, `--deny-tool="write(<escaped-worktrees>/**)"`, `--deny-tool="write(<escaped-agent-dir>/action.md)"`, `--deny-tool="write(<escaped-agent-dir>/protocol.md)"`, and `--deny-tool="write(<escaped-agent-dir>/owner-observation.json)"`.
       - Narrow command-scoped shell rules: `--allow-tool="shell(git:*)"`, `--allow-tool="shell(coord:*)"`, `--allow-tool="shell(gh:*)"`, plus one `--allow-tool="shell(<cmd>:*)"` per sanitized workspace-declared verification executable returned by `coord copilot-launch` (from frozen `start.checks` / `start.verify` / `start.verification` / `start.dependencyInstall`, rejecting general shells such as `sh`/`bash`/`zsh`/`dash` and any non-identifier names). All other shell commands remain interactive, and every shell invocation is additionally gated by the `preToolUse` hook (both Git guard and read-only coordinator path protection in `src/shellGuard.ts`) plus `.coord/bin/git`.
     - In manual mode (`COORD_MANUAL=1` or no `COORD_ISSUE`), emit no issue `--add-dir` / `--allow-tool` / `--deny-tool` rules so Copilot keeps its default interactive permission prompts and clone-only access.
   - Add `copilot` case in `launcher_command()`:
     `exec "${coord_agent_cmd[@]}" --no-auto-update ${coord_copilot_args[@]+"${coord_copilot_args[@]}"} ${coord_copilot_model[@]+"${coord_copilot_model[@]}"}`
   - Add `write_gh_wrapper <path> <real-git> <clone-root>` (with marker `# coord-managed-gh-wrapper`) to generate `.coord/bin/gh` for Copilot clones: strips `.coord/bin` from `PATH` to locate real `gh`, passes through if `COORD_GH_DELEGATE=1` or if `coord.githubAccount` is unset or if the first non-flag subcommand is `auth` (preventing workspace token leakage into `gh auth` probes), and otherwise resolves the workspace account's token via `gh auth token --hostname github.com --user "$account"` on demand and execs real `gh` with `GH_TOKEN` and `GH_PROMPT_DISABLED=1`. No tokens are written to disk or exposed to Copilot's own process environment.
2. `src/productIgnore.ts`
   - Add `"/.github/copilot/settings.local.json"` to `DEFAULT_CLONE_IGNORES` (anchored file path only; never ignore `.github/`).
3. `templates/product/gitignore.coordination.block`
   - Add `"/.github/copilot/settings.local.json"`.
4. `.gitignore`
   - Add `"/.github/copilot/settings.local.json"` to keep parity with `DEFAULT_CLONE_IGNORES` and `templates/product/gitignore.coordination.block`.

### Configuration, themes, workspace setup, install/uninstall, and doctor

5. `src/state.ts`
   - Add `"Copilot 1"` to `themeNames`.
   - Extend `agentConfigSchema`'s `.superRefine` check to allow `model` on `copilot` (using the existing nonblank, no-leading-dash, no-whitespace/control regex `/^[A-Za-z0-9][^\s\p{Cc}]*$/u`) and update the validation message to `"model is only supported on the opencode, grok, and copilot agents"`. Keep `start.agents[].model` as the single source of truth for the frozen starting model (no duplicate `agentModels` field in `startStateSchema`).
6. `templates/xterm/themes.json`
   - Add `"Copilot 1"` at the end (matching `themeNames` order in `src/state.ts`): distinct dark indigo/slate palette (`background: "#151b2b"`, `foreground: "#e6edf3"`, `cursor: "#79c0ff"`, `selectionBackground: "#79c0ff66"`).
7. `src/setupWorkspace.ts`
   - Add `"copilot"` to `hasTerminalDeliveryAdapter()`.
   - Add `copilot: "Copilot"` to `KNOWN_AGENT_LABELS`.
   - Add `case "copilot"` to `agentOwnerUiDefaults()` (`{ nudgePrelude: [], nudgeSubmit: ["Enter"], terminalProfile: "Copilot 1" }`) and `previousAgentDefaults()` (`{ terminalProfile: ["Basic"] }`).
   - Add `GH_WRAPPER_RELATIVE_PATH = ".coord/bin/gh"`, `GH_WRAPPER_MARKER = "# coord-managed-gh-wrapper"`, `writeGhWrapper()`, and `removeGhWrapper()` (mirroring `writeGitWrapper()`/`removeGitWrapper()` and refusing to overwrite or delete foreign, tracked, or edited files).
8. `src/agentTrust.ts`
   - Export `agentCopilotHome(home, env)` (`env.COPILOT_HOME ? resolve(env.COPILOT_HOME) : join(home, ".copilot")`), `readCopilotConfigJsonc(path)` (parses `$COPILOT_HOME/config.json` while preserving leading `//` JSONC comment lines), `copilotConfiguredModel(home, env)` (reads explicit `env.COPILOT_MODEL` or `model` from `$COPILOT_HOME/settings.json`), `inspectCopilotAuth(home, env)`, and `removeAgentTrust()`.
   - Implement `inspectCopilotAuth(home, env)` (synchronous, local, offline — no network calls):
     - Returns `{ status: "token" }` when `env.COPILOT_GITHUB_TOKEN` is non-empty, or when `storeTokenPlaintext: true` in `$COPILOT_HOME/settings.json` and `$COPILOT_HOME/config.json` contains a matching non-empty `copilot_tokens` entry for the active logged-in user.
     - Returns `{ status: "byok-local" }` when `env.COPILOT_PROVIDER_BASE_URL` is set AND either a provider auth var (`COPILOT_PROVIDER_API_KEY`, `COPILOT_PROVIDER_BEARER_TOKEN`, `COPILOT_PROVIDER_API_KEY_COMMAND`) is set or the URL targets loopback (`127.0.0.1` / `localhost` / `[::1]`, e.g. Ollama/vLLM); a bare non-loopback `COPILOT_PROVIDER_BASE_URL` without credentials returns `{ status: "missing", reason: ... }`.
     - Returns `{ status: "stale", reason: ... }` when `$COPILOT_HOME/config.json` is malformed JSONC, when `last_logged_in_user` is present while `logged_in_users` is explicitly empty (`[]`), or when `storeTokenPlaintext: true` has no matching token in `copilot_tokens`.
     - Returns `{ status: "saved-unverified", login, configPath }` when `logged_in_users` contains an active account entry (consistent with `last_logged_in_user` if present) whose token resides in the OS credential store (not verifiable offline without network/keychain calls).
     - Returns `{ status: "missing", reason: ... }` otherwise — deliberately never counting `GH_TOKEN` or `GITHUB_TOKEN`, which `start-copilot.sh` strips when a workspace GitHub account is selected.
   - Extend `syncAgentTrust()` for `"copilot"`:
     - Trust **only** the canonical clone path (`canonical(input.clone)`) in `$COPILOT_HOME/config.json`'s `trustedFolders` array (never the parent directory, since Copilot trusts subfolders).
     - Preserve leading `//` JSONC comments and every unrelated key in `config.json`, writing atomically.
     - Only when coord actually adds `canonical(clone)` (not already present), record provenance in clone-local git config `coord.copilotTrust` as JSON `{"configPath":"<canonical-config-json>","clone":"<canonical-clone>"}`.
     - If `config.json` is unreadable or `trustedFolders` is malformed, throw an actionable error naming the file and telling the owner how to fix it or approve only the clone manually at Copilot's trust prompt.
   - Implement `removeAgentTrust()` for `"copilot"`:
     - Read clone-local `coord.copilotTrust`. If absent, leave `$COPILOT_HOME/config.json` untouched.
     - Compare `recorded.configPath` against the active canonical `join(agentCopilotHome(home, env), "config.json")`.
     - If they differ (e.g. `COPILOT_HOME` changed since install), **never** modify the active `config.json`; report `kept` with `recorded.configPath` so an owner's entry in the new `COPILOT_HOME` is never deleted.
     - If they match, remove only `recorded.clone` from `trustedFolders` (preserving JSONC comments and all other entries) and unset `coord.copilotTrust`.
9. `src/install.ts`
   - Keep `DEFAULT_AGENTS` unchanged (`["codex", "claude", "grok", "antigravity", "muse"]`).
   - During `install()`, call `writeGhWrapper()` for `copilot` clones alongside `writeGitWrapper()`.
   - Extract a shared `unwireAgentClone()` helper used by `uninstallClaimed()` (for all configured agents) and by `install()` **only for a previously configured `copilot` seat omitted from the new `seats` list** (when the clone exists, is a git worktree, and its `coord.workspaceConfig` matches `workspace.configPath`). Unrelated non-Copilot seats keep existing `install()` behavior untouched.
   - `unwireAgentClone()` removes only coord-added wiring (`removeAgentLifecycleHooks`, `removeAgentTrust`, `removeCloneHooks`, `clearCloneIdentity`, `clearCloneGitHubCredential`, `clearCloneExclude`, `removeGitWrapper`, `removeGhWrapper`, and coord-generated launcher) while preserving owner edits, tracked/foreign files, and the clone directory itself.
10. `src/doctor.ts`
    - When `config.agents` includes `"copilot"`, run synchronous, read-only Copilot checks in `doctor()`:
      1. **Missing CLI:** resolve `copilot` via `resolvesExecutable("copilot", clone, searchEnv)` with `$HOME/.local/bin` prepended to `PATH`. If missing, emit `DOCTOR_CODES.toolchain` (subject `"copilot"`) with install URL and `copilot login` fix.
      2. **Sign-in state** (when `copilot` exists and `options.home !== null`): call `inspectCopilotAuth(home, env)`.
         - `"missing"` or `"stale"` -> emit `DOCTOR_CODES.toolchain` (subject `"copilot"`) naming the exact gap (missing login vs stale account metadata vs missing plaintext/BYOK credential) and remediation (`copilot login`, or `COPILOT_GITHUB_TOKEN` for headless use).
         - `"saved-unverified"` -> pass with exit 0 and emit a clear warning in `report.warnings` noting that saved account metadata (`<login>`) exists in `config.json` while OS credential-store token validity is not verified offline (run `copilot login` if launch reports an auth error).
         - `"token"` or `"byok-local"` -> pass cleanly.
    - When `inspectAgentLifecycleHooks()` reports a Copilot hook conflict (`kind: "conflict"`) or `tracked`, emit `DOCTOR_CODES.lifecycleHooks` (mirroring Grok's blocking finding at `src/doctor.ts:313`) with the exact conflicting file path and remediation, instead of degrading silently to shim-only operation.
    - Update the unsupported-agent doctor remediation message to list `copilot`.

### Native hooks, shell guard, lifecycle, and resource classification

11. `src/agentHookSync.ts`
    - Add `"copilot"` to `vendorForAgent()` and map `agentLifecycleHookPath(clone, "copilot")` to `join(clone, ".github", "copilot", "settings.local.json")`.
    - Add `COPILOT_EDITOR_MODE_MARKER = "COORD_COPILOT_EDITOR_MODE=normal"` (mirroring `CLAUDE_EDITOR_MODE_MARKER`).
    - Update `commandOf()` to read `value.bash ?? value.command` so flat Copilot hook entries share marker detection.
    - Emit Copilot's native camelCase flat hooks in `plannedDocument()`:
      - `sessionStart` (carries `COPILOT_EDITOR_MODE_MARKER` when coord manages `editorMode: "normal"`)
      - `sessionEnd`
      - `userPromptSubmitted`
      - `preToolUse`: shell guard entry `{ type: "command", bash: renderShellGuardHookCommand(..., "copilot"), matcher: "bash|powershell", timeoutSec: 10 }` plus lifecycle activity entry `{ type: "command", bash: renderAgentLifecycleHookCommand(..., "copilot", "preToolUse"), timeoutSec: 5 }`
      - `postToolUse`
      - `agentStop`
      - `errorOccurred`
      - `permissionRequest`
      - Set `editorMode: "normal"` only when absent or owned by coord.
    - Enforce exclusive active Copilot guard ownership (preventing product Claude hooks and coord's own from ever both running):
      - Add `inspectCopilotHookConflicts(clone, lookup)` checking **both tracked and untracked** effective Copilot hook sources in the clone:
        - `.claude/settings.json` and `.claude/settings.local.json` (plus case variants via `lookup`): conflict if any non-coord `hooks` entry exists, `disableAllHooks === true`, or JSON is unreadable/malformed. (If an untracked `.claude/settings.local.json` contains only stale coord-marked Claude handlers, `syncAgentLifecycleHooks` strips coord's stale handlers cleanly without touching owner keys.)
        - `.github/copilot/settings.json`: conflict if `disableAllHooks === true`, any `hooks` entry exists, or JSON is malformed.
        - `.github/hooks/*.json`: conflict if any hook file exists in the clone.
        - `.github/copilot/settings.local.json`: conflict if tracked by Git, symlink-redirected outside the clone (`isRedirected`), has `disableAllHooks === true`, or is malformed JSON.
      - Export `assertCopilotHookExclusivity(clone, cliEntry, tracked)` (used by `copilot-launch`, `coord start`, and `ensureSession` recovery): fails closed with the exact conflicting file path and actionable owner remedy if any conflict exists, if `.github/copilot/settings.local.json` is missing/modified, or if `.coord/bin/git` is not executable.
      - During `syncAgentLifecycleHooks()` for `"copilot"`: if `inspectCopilotHookConflicts()` finds a conflict, remove any previously coord-managed handlers from `.github/copilot/settings.local.json` (never modifying tracked or third-party files) and return/log the exact conflict so `doctor` and launch block cleanly with remediation rather than running both hook sets or silently degrading to shim-only operation.
      - Update `hasManagedGuard()` for `"copilot"` to inspect `document.hooks.preToolUse` flat entries matching `git-guard --vendor copilot`.
      - Update `removeHooksFrom()` for `"copilot"` to remove only coord-marked flat handlers, remove `editorMode: "normal"` only if owned by coord, delete `.github/copilot/settings.local.json` only if empty, and prune empty `.github/copilot` (never removing non-empty `.github`).
12. `src/agentEvent.ts`
    - Add `"copilot"` to `lifecycleVendorSchema` (which automatically adds `"copilot"` to `guardVendorSchema`).
    - Extend `normalizeAgentEvent()` for `"copilot"`:
      - Read `sessionId = stringField(raw, "sessionId", "session_id")`.
      - `sessionstart` -> `{ kind: "session-start", ...common }`
      - `sessionend` -> `{ kind: "session-end", ...common }`
      - `userpromptsubmitted` -> `{ kind: "prompt-submitted", ...common, ...(action ? { actionId, actionDigest, actionPath } : {}) }`
      - `pretooluse` -> `{ kind: "tool-start", ...common }`
      - `posttooluse` -> `{ kind: "tool-activity", ...common }`
      - `agentstop` / `stop` -> `{ kind: "stopped", ...common }`
      - `erroroccurred` -> `{ kind: "failed", ...common, failure: { vendor: "copilot", error, errorDetails, lastAssistantMessage: null } }` (extracting string or nested `{ name, message }` error fields safely).
    - Extend `handleAgentEvent()` so `vendor === "copilot"` with `permissionrequest` records a `"permission"` display event via `recordDisplayEvent(paths, agent, "permission", stringField(raw, "sessionId", "session_id"), undefined, now)`, matching Claude and Codex.
13. `src/resourceEvidence.ts`
    - Add `"copilot"` to `resourceEvidenceSchema.shape.vendor`.
    - Add `classifyCopilotFailure(fields: FailureFields): Classification` classifying explicit Copilot error diagnostics conservatively (`usage-window`, `billing`, `auth-account`, `context-overflow`, `transport`, or `unknown`; `classConfidence: "reported"`, `resetsAt: null`).
14. `src/agentLifecycle.ts`
    - Add `"copilot"` to `ObservedFailure["vendor"]` and dispatch to `classifyCopilotFailure(fields)` in `recordFailure()`.
15. `src/shellGuard.ts`
    - Update `shellGuardResponse("copilot", reason)`: return `{}` when allowed, and top-level `{ permissionDecision: "deny", permissionDecisionReason: reason }` when denied (per Copilot `preToolUse` spec).
    - Update `normalizeShellRequest("copilot", value, clone)`: parse `raw.toolArgs` whether it is a JSON string or an object (falling back to `raw.tool_input`), extract `command` (`command` or `cmd`), `cwd` (`toolArgs.cwd ?? raw.cwd ?? clone`), `sessionId` (`raw.sessionId ?? raw.session_id ?? null`), and `vendorVersion` (`raw.version ?? raw.cli_version ?? "unknown"`). If a Copilot shell request has an unparseable/malformed `toolArgs`, fail closed with `permissionDecision: "deny"` rather than silently allowing it.
    - In `guardShellRequest()` for `"copilot"`, after evaluating `staticGitCalls()` via `.coord/bin/git`, also inspect literal redirections and file-mutation commands (`>`, `>>`, `tee`, `cp`, `mv`, `rm`, `touch`, `truncate`, `chmod`, `ln`, `install`, `sed -i`) against the issue's protected read-only coordinator roots (`coordRoot` outside `agents/copilot/responses`, including `inputs/`, `worktrees/`, `action.md`, `protocol.md`, `cursors.json`, `journal.jsonl`, `start.json`, and peer mailboxes under `completesRoot` outside `issue-<n>/copilot`) and deny them with `permissionDecision: "deny"`.

### Terminal delivery, status projection, CLI, and docs

16. `src/terminal.ts`
    - Add `"copilot-turn-chrome"`, `"copilot-no-prompt"`, and `"copilot-composer-not-ready"` to `PromptBlockedReason`.
17. `src/tmux.ts`
    - Implement Copilot's screen recognizer and delivery adapter (measured against Copilot CLI `1.0.129`):
      - `copilotComposer(paneText)`: requires a closed `❯` box via `ruledComposer(paneText, "❯")` with 1–2 footer lines below the closing rule, no `dialogBelow(box.below)`, and a recognized Copilot footer (matching mode/control tokens such as `Interactive`, `Plan`, `Autopilot`, `Manual Approval`, `Allow All`, `open sidebar`, `/ commands`, `? help`, `@ files/sessions`). Any unrecognized or truncated layout fails closed as `null`.
      - `copilotComposerEmpty(paneText)`: single row inside the closed box with empty `composerLineEmpty(row.raw, "copilot")` (only bare empty or SGR-2 dim placeholder counts as empty; normal owner draft text always returns `false`).
      - `copilotTurnChrome(paneText)`: checks live non-fenced, non-quoted rows above the composer box for active turn indicators (braille/status spinners, `inFlightStatusLine(..., "Thinking|Working|Running|Generating|Compacting|Retrying")`, or `esc to (?:cancel|interrupt)`).
      - Update `harnessPromptReadiness(paneText, "copilot")`:
        - Extend trust-dialog check to match Copilot's measured `"Confirm folder trust"` and `"Do you trust the files in this folder?"` -> `"trust-dialog"`.
        - If `copilotTurnChrome(paneText)` -> `"copilot-turn-chrome"`.
        - If `copilotComposer(paneText) === null` -> `"copilot-no-prompt"`.
        - Otherwise ready (`"vendor-prompt"`).
      - Update `paneHasBusyIndicator()` for `"copilot"` -> `copilotTurnChrome(paneText)`.
      - Update `ownerPaneFacts()`:
        - Extend `title`, `selected`, and `controls` patterns to match Copilot's permission prompt (`Yes, and don't ask again`, `No, and tell Copilot what to do differently`, `↑/↓ to navigate · enter to select · esc to cancel`) and trust dialog (`Confirm folder trust` / `Do you trust the files in this folder?`) so `blocked-permission` fires accurately.
        - Extend `LIMIT_LINES` with Copilot's measured limit strings (`Plan: 100% used`, `You've hit the rate limit for this model.`, `You've hit your session rate limit.`, `You've reached your weekly rate limit.`, `You've hit your rate limit.`, `Session limit reached`) so `out-of-allowance` fires accurately.
      - Update `vimInsertPrelude()` / `resolveNudgeKeys()` for `"copilot"`: never send `Escape` (which cancels/interrupts or opens `/rewind` in Copilot); strip any stale `Escape` from configured keys; submit with `["Enter"]`. Preserve `remind()` bypassing screen/composer vetoes so owner `n` and `/steer!` continue to work identically to every other vendor.
      - Update `launchCommands()` to pass `--model <agent.model>` literally for `agent.id === "copilot"` (same branch as `opencode` and `grok`) on fresh start, manual start, and dead-pane repair (`ensureSession`).
      - Update `nudge()` and `typeAndSubmit()` for `"copilot"`:
        - Add `copilotRefusal()` + `deliverCopilot()` (mirroring `grokRefusal()` / `deliverGrok()` on the **split send path**):
          1. Before typing text: re-run `injectionGate`, capture pane, require `harnessPromptReadiness(text, "copilot").ready`, and require either `copilotComposerEmpty(text)` (normal send) or `wholePromptPending(copilotComposer(text)?.rows, actionPath, actionId, actionDigest)` (submit-only recovery). Never allow `hookIdle()` to override an unrecognized layout.
          2. Reserve send immediately before the first write (`send-keys -l`).
          3. Sleep `NUDGE_AFTER_TEXT_MS`.
          4. Before sending `Enter`: re-run `injectionGate`, recapture pane, verify `harnessPromptReadiness(latest, "copilot").ready`, and verify `wholePromptPending(copilotComposer(latest)?.rows, actionPath, actionId, actionDigest)` (retrying briefly while the paste paints). If a permission prompt, trust dialog, busy turn, or owner edit intervenes after text is typed, abort at stage `"mid-send"` without pressing `Enter` (holding under existing `delivery-uncertain` receipt rules).
18. `src/runLoop.ts`
    - Add `DEFERRAL_RATIONALE` entries for `"copilot-turn-chrome"`, `"copilot-no-prompt"`, and `"copilot-composer-not-ready"`.
19. `src/cli.ts`
    - Add `["copilot", { executable: "copilot", update: false }]` to `agentExecutables` so fresh issue start skips `copilot update` and records the first non-empty line of `copilot --version` (`GitHub Copilot CLI 1.0.129.`) into `start.agentVersions`. If `copilot --version` fails or returns `null`, fail fresh start explicitly with remediation rather than dispatching an unverified binary.
    - Before freezing `start.json` at fresh issue start:
      - Resolve Copilot's starting model into `agent.model` on the frozen `start.agents` entry: use explicit `config.json` `agent.model` if set, else `copilotConfiguredModel(home, io.env)` (`COPILOT_MODEL` or `$COPILOT_HOME/settings.json` `model`) if it passes `agentConfigSchema.shape.model`. Never substitute a hard-coded model family. Log the frozen starting model (or explicitly warn that Copilot's model is unpinned and may overlap another agent in the roster, telling the owner how to set `"model"` in `config.json`).
      - Run `assertCopilotHookExclusivity()` preflight before `startSession()` and inside `beforeRepair` / `prepare` for `ensureSession()` (reusing `TerminalRecovery`'s existing callback hooks).
    - Add internal `coord copilot-launch --clone <path>` subcommand (mirroring `grok-launch`): validates `assertCopilotHookExclusivity()`, `.coord/bin/git` executability, frozen model from `start.agents` (issue mode) or `config.agents` (manual mode), and emits `model=<id>` plus sanitized `allow_shell=<cmd>` lines from frozen declared verification commands (`checks`/`verify`/`verification`/`dependencyInstall`).
    - Update `coord --help` usage strings for `agent-event --vendor`, `git-guard --vendor`, and `copilot-launch`.
20. `src/issueReport.ts`
    - Display frozen starting models from `start.agents` (and `start.agentVersions` when present) in `renderIssueReport()` when any agent carries a model or Copilot is active, explicitly noting when Copilot's model was unpinned at start.
21. `README.md`
    - Mention GitHub Copilot CLI (`copilot`) as an opt-in agent alongside OpenCode and link to `docs/setup-workspace.md#github-copilot-cli`.
22. `docs/setup-workspace.md`
    - Add `### GitHub Copilot CLI` covering installation, `copilot login` & `--github-account` sign-in isolation (`GH_TOKEN` stripping + `.coord/bin/gh`), model configuration & freezing, clone-only folder trust with provenance-bound removal, scoped permissions & containment without `--allow-all` or blanket `shell` (including the distinction between Copilot tool rules/`preToolUse` and optional host-dependent MXC `/sandbox`, noting stock Ubuntu 24.04's `kernel.apparmor_restrict_unprivileged_userns=1` limit), `.claude/settings.json` hook exclusivity, version recording / no auto-update, kill/relaunch behavior, and the live verification record table for macOS and Ubuntu 24.04.
    - Update `### Browser terminals` and `### macOS Terminal profiles` lists to include `Copilot 1`.

### Existing test files to extend

23. `test/state.test.ts`
24. `test/install.launchers.test.ts`
25. `test/install.configuration.test.ts`
26. `test/install.terminalProfiles.test.ts`
27. `test/install.setup.test.ts`
28. `test/install.uninstall.test.ts`
29. `test/agentHookSync.test.ts`
30. `test/agentEvent.test.ts`
31. `test/shellGuard.test.ts`
32. `test/doctor.test.ts`
33. `test/tmux.test.ts`
34. `test/ownerAttention.test.ts`
35. `test/cli.test.ts`
36. `test/issueReport.test.ts`

## Exact file list to be created

1. `templates/terminal-profiles/Copilot 1.terminal`
   - Bundled macOS Terminal.app XML plist profile for Copilot (18-point SF Mono, 80 columns, 70 rows, matching `templates/terminal-profiles/OpenCode 1.terminal` structure with the `"Copilot 1"` indigo/slate palette).
   - **Justification:** `src/terminalProfiles.ts` discovers bundled Apple Terminal profiles by filename `<name>.terminal` inside `templates/terminal-profiles/`; there is no shared multi-profile file. No new TypeScript source or test files are created.

## Reuse and Scope

This change stays strictly within adding `copilot` as an opt-in agent (leaving `DEFAULT_AGENTS`, `src/finalReview.ts`, and unrelated seats' `install()` behavior unchanged) and reuses existing architecture, functions, helpers, and fixtures across every subsystem:

- **Launcher & shim pipeline (`scripts/lib/launcher.sh`, `src/setupWorkspace.ts`, `src/cli.ts`):** Reuses `launcher_environment()`, `launcher_vendor_command()`, `write_launcher()`, `write_git_wrapper()`, `resolveRealGit()`, `writeAgentLauncher()`, `writeGitWrapper()`, `removeGitWrapper()`, and `grok-launch`'s launcher-to-CLI preparation pattern (`copilot-launch`). `githooks/post-merge` calls `write_launcher()` automatically and needs no edits.
- **Configuration, UI & themes (`src/state.ts`, `src/setupWorkspace.ts`, `src/xtermDaemon.ts`, `templates/xterm/client.js`, `src/terminalProfiles.ts`):** Reuses `agentConfigSchema.shape.model`, `settingGroups` (`model: "owner"` preserves model on reinstall), `agentOwnerUiDefaults()`, `themeNames`, `syncTerminalProfiles()`, and data-driven xterm tab/theme rendering (`src/xtermDaemon.ts` and `templates/xterm/client.js` require zero edits).
- **Hooks, shell guard & containment (`src/agentHookSync.ts`, `src/agentEvent.ts`, `src/shellGuard.ts`, `src/agentLifecycle.ts`, `src/resourceEvidence.ts`):** Reuses `AGENT_LIFECYCLE_HOOK_MARKER`, `renderAgentLifecycleHookCommand()`, `renderShellGuardHookCommand()`, `staticGitCalls()`, `guardShellRequest()`, `containmentPolicy()`, `recordContainmentProbe()`, `ingestContainmentProbe()`, `observeAgentLifecycleWithResult()`, `recordDisplayEvent()`, and `redactDiagnostic()`.
- **Trust & cleanup (`src/agentTrust.ts`, `src/install.ts`):** Reuses `syncAgentTrust()`, `atomicWriteJson()`, `trackedLookup()`, `clearCloneIdentity()`, `clearCloneGitHubCredential()`, `clearCloneExclude()`, `removeCloneHooks()`, and extracts `unwireAgentClone()` shared by `uninstallClaimed()` and Copilot-only deselection during `install()`.
- **Terminal delivery & status (`src/tmux.ts`, `src/ownerAttention.ts`, `src/runLoop.ts`):** Reuses `ruledComposer()`, `composerLineEmpty()`, `dialogBelow()`, `inFlightStatusLine()`, `wholePromptPending()`, the split-send pattern (`grokRefusal`/`deliverGrok`), `TmuxController.ensureSession()`, `TerminalRecovery` preflight callbacks, `ownerPaneFacts()`, and `projectOwner()`. `src/ownerAttention.ts` requires zero edits.
- **Version & model recording (`src/cli.ts`, `src/issueReport.ts`):** Reuses `updateAgentVersions()` (`agentExecutables`), frozen `start.agents[].model`, and `renderIssueReport()`.
- **Test fixtures:** Reuses existing lightweight helpers (`test/support/installFixture.ts`, `useFakeGit()`, `fakeGit()`, `configuredWorkspace()`, fake `TmuxRunner` in `test/tmux.test.ts`, and isolated temp homes/PATHs) instead of creating unnecessary real Git remotes or new test files.

Every file intended for change is listed in `## Exact File List to be changed or deleted` or `## Exact file list to be created`.

## Tests

Extend existing test files with the fewest focused, deterministic cases that fail before the change and pass after it (using minimal iterations and lightweight fixtures):

1. `test/state.test.ts` — Accept `copilot` with valid `model` and `"Copilot 1"` theme; reject blank, flag-prefixed, or whitespace `model` on `copilot`.
2. `test/install.configuration.test.ts` — Verify `DEFAULT_AGENTS` is unchanged (does not include `copilot`), `copilot` gets `delivery: "both"`, `harnessProcess: "copilot"`, `nudgePrelude: []`, `nudgeSubmit: ["Enter"]`, `terminalProfile: "Copilot 1"`, and reinstall preserves `agents[].model`.
3. `test/install.launchers.test.ts` — Stub `copilot`, `git`, `gh`, and `coord copilot-launch` in a temp PATH to verify `start-copilot.sh`:
   - Resolves `copilot` from `$HOME/.local/bin`, sets `COPILOT_AUTO_UPDATE=false` and `COPILOT_DISABLE_LOGIN_SHELL_ENV=1`, passes `--no-auto-update`, unsets `COPILOT_ALLOW_ALL`, and never passes `--allow-all`, `--allow-all-tools`, `--allow-all-paths`, `--allow-all-urls`, or blanket `--allow-tool=shell`.
   - In issue mode, passes `--add-dir` for only `coord_drop`, `coord_responses`, `inputs`, and `worktrees` (never `coord_agent_dir` or `coord_root`), scoped `read(...)`/`write(...)` rules, explicit `--deny-tool` rules on `inputs/**`, `worktrees/**`, `action.md`, `protocol.md`, and `owner-observation.json` (with glob escaping), and narrow `shell(git:*)`/`shell(coord:*)`/`shell(gh:*)` + declared check executable rules; in manual mode, passes no issue grants.
   - Fails closed when `copilot-launch` rejects a conflict or mismatched `--model`.
   - Passes `--model <id>` literally without shell evaluation.
   - With `coord.githubAccount` set, verifies the account then unsets `GH_TOKEN`/`GITHUB_TOKEN`/`GH_ENTERPRISE_TOKEN`/`GITHUB_ENTERPRISE_TOKEN` before `exec copilot` (preserving explicit `COPILOT_GITHUB_TOKEN`), keeps `.coord/bin/git` and `.coord/bin/gh` first on `PATH`, and verifies `.coord/bin/gh` injects the workspace token for `gh issue` while passing `gh auth` through untouched.
   - Verifies `/.github/copilot/settings.local.json` is in `DEFAULT_CLONE_IGNORES`, `.gitignore`, and `templates/product/gitignore.coordination.block`.
4. `test/install.terminalProfiles.test.ts` — Verify `templates/terminal-profiles/Copilot 1.terminal` is valid plist XML named `Copilot 1` and is discovered/imported by `syncTerminalProfiles()` (and `test/verify-config.test.ts` automatically verifies `themes.json` matches `themeNames`).
5. `test/install.setup.test.ts` — Verify `syncAgentTrust()` for `copilot` parses JSONC `//` comments in `$COPILOT_HOME/config.json`, adds **only** the canonical clone path (never the parent directory) to `trustedFolders`, preserves comments and unrelated keys, is idempotent on repeat install, and records `coord.copilotTrust` (`{ configPath, clone }`) only when coord added it.
6. `test/install.uninstall.test.ts` — Verify both `uninstall()` and re-running `install()` with `copilot` removed from `--agents`:
   - Remove coord's Copilot hooks, coord-added `editorMode: "normal"`, coord-added `trustedFolders` entry (when `COPILOT_HOME` matches recorded `configPath`), `.coord/bin/gh`, `.coord/bin/git`, `start-copilot.sh`, git hooks, exclude block, and clone config.
   - Preserve owner-added settings/hooks in `.github/copilot/settings.local.json`, pre-existing owner `trustedFolders`, foreign/edited wrappers, and the clone directory itself.
   - When `COPILOT_HOME` points to a different `config.json` at removal time, leave the new `COPILOT_HOME`'s `trustedFolders` untouched and report `kept`.
   - When re-installing omits a non-Copilot agent, leave that unrelated agent's wiring unchanged.
7. `test/agentHookSync.test.ts` — Verify:
   - Syncing/inspecting/removing `.github/copilot/settings.local.json` installs all Copilot hooks (`sessionStart`, `sessionEnd`, `userPromptSubmitted`, `preToolUse` with `bash|powershell` matcher, `postToolUse`, `agentStop`, `errorOccurred`, `permissionRequest`) and managed `editorMode: "normal"`, preserving third-party entries.
   - Both tracked and untracked `.claude/settings.json` / `.claude/settings.local.json` with non-coord hooks, `.github/copilot/settings.json` with hooks or `disableAllHooks: true`, `.github/hooks/*.json`, and tracked/symlinked `.github/copilot/settings.local.json` are detected as conflicts by `inspectCopilotHookConflicts()` and blocked by `assertCopilotHookExclusivity()` without modifying product files, removing any stale coord-managed Copilot handlers so both hook sets never run together.
   - Tracked `.claude/settings.json` with no `hooks` key and no `disableAllHooks` allows coord's Copilot hooks to install normally.
   - Stale coord-marked Claude handlers in an untracked `.claude/settings.local.json` inside a Copilot clone are stripped cleanly.
8. `test/agentEvent.test.ts` — Verify normalization of all Copilot camelCase events (`sessionStart`, `sessionEnd`, `userPromptSubmitted`, `preToolUse`, `postToolUse`, `agentStop`, `errorOccurred`), `permissionRequest` display event recording, failure classification, and session replacement after kill/relaunch (`sessionChanged` resets action to `ordered` and `freshSession: true`).
9. `test/shellGuard.test.ts` — Verify `normalizeShellRequest()` and `guardShellRequest()` for `"copilot"`:
   - Both JSON-string and object `toolArgs` payloads return top-level `{"permissionDecision":"deny","permissionDecisionReason":"..."}` on blocked `git status --porcelain` / `git diff` / pinned `git show` and `{}` on allowed commands.
   - Malformed/unparseable `toolArgs` fails closed with `permissionDecision: "deny"`.
   - Shell commands attempting to write to disposable read-only coordinator files (`action.md`, `protocol.md`, `inputs/*`, `worktrees/*`, `cursors.json`, peer mailboxes) are denied while reads and writes to the clone, own `responses/`, and own `complete`/`ready` mailbox are allowed.
   - `containmentPolicy()` and `recordContainmentProbe()` corroborate active hook coverage.
10. `test/doctor.test.ts` — Verify synchronous, local `doctor()` for a `copilot` workspace reports:
    - Missing `copilot` binary (`DOCTOR_CODES.toolchain`) with install + login remediation.
    - Missing login (`DOCTOR_CODES.toolchain`) even when `GH_TOKEN` is set or a bare non-loopback `COPILOT_PROVIDER_BASE_URL` has no credentials.
    - Stale account metadata (`last_logged_in_user` with empty `logged_in_users: []`, or `storeTokenPlaintext: true` without a matching token in `copilot_tokens`) (`DOCTOR_CODES.toolchain`).
    - Saved keychain account metadata (`logged_in_users` active) passes with exit 0 plus an explicit warning that OS credential-store validity is not verified offline.
    - `COPILOT_GITHUB_TOKEN` passes cleanly with no auth warning.
    - Conflicting Claude/Copilot hooks report `DOCTOR_CODES.lifecycleHooks` with exact conflicting path and remediation.
11. `test/tmux.test.ts` — Using captured Copilot `1.0.129` pane fixtures:
    - Sends via split path when Copilot's closed `❯` composer is empty and idle (plain `Enter`, never `Escape`).
    - Refuses on owner draft (`copilot-composer-not-ready`), folder-trust dialog (`trust-dialog`), permission prompt (`copilot-no-prompt`), busy turn chrome (`copilot-turn-chrome`), and unrecognized layout (`copilot-no-prompt`) — including when `hookIdle: () => true`.
    - Aborts at `"mid-send"` without pressing `Enter` when a permission prompt or changed draft appears after text is typed.
    - Performs submit-only recovery only when `wholePromptPending` matches the exact current prompt.
    - Preserves `remind()` bypassing screen/composer vetoes.
    - Passes frozen `--model <id>` literally on fresh start, manual mode, and dead-pane repair (`ensureSession`) even after `$COPILOT_HOME/settings.json` changes.
    - `ownerPaneFacts()` detects Copilot permission prompt, trust dialog, busy chrome, and usage-limit lines.
12. `test/ownerAttention.test.ts` — Verify `projectOwner()` produces `working`, `idle`, `blocked-permission` (from hook display event and pane facts), `out-of-allowance` (from `errorOccurred` and pane limit line), `gone` (dead pane), and unknown (`assigned`/`no data`) for `copilot`.
13. `test/cli.test.ts` — Verify `copilot` runs `--version` (recording `GitHub Copilot CLI 1.0.129.` without running `copilot update`), fails start explicitly when `--version` fails/returns `null`, freezes resolved starting model into `start.agents[].model` (preferring `config.json` over `$COPILOT_HOME/settings.json`, without inventing a default), blocks launch on hook conflicts, and verifies `coord copilot-launch` output and refusal paths.
14. `test/issueReport.test.ts` — Verify `renderIssueReport()` displays Copilot's frozen starting model (or notes unpinned default).

**Live validation (owner/operator acceptance run on macOS and Ubuntu 24.04):**
- Run `coord onboard <test-repo> --agents codex,claude,copilot`; verify `coord doctor` reports missing/signed-out Copilot with fix and passes after `copilot login`.
- Run a live consensus issue through PR creation on both macOS and Ubuntu 24.04, verifying: blocked `git status --porcelain` is refused by `preToolUse` and `.coord/bin/git`, denied writes to a disposable input alongside successful reads and own response writes, untouched owner draft and permission prompt during delivery attempts, killing `copilot` mid-action reports `gone` and `coord attach` relaunches with the frozen model to finish the action, and removing `copilot` / `coord uninstall` removes only coord-added state. Record exact versions, results, and any host limits in `docs/setup-workspace.md`.

## Alternatives Rejected

1. **Passing `--allow-all` / `--yolo`, `--allow-all-paths`, or blanket `--allow-tool=shell`:** Rejected because issue #338 requires least-privilege containment without `--allow-all`, and `copilot help permissions` explicitly excludes shell commands from path-specific `write(path)` rules. Narrow `shell(...)` allow-rules plus `preToolUse` Git and read-only path guards keep both built-in tools and shell invocations constrained without stalling standard repo/check commands.
2. **Mandating Copilot's MXC `--sandbox` unconditionally on all hosts:** Empirically tested on this Ubuntu 24.04 host: `bwrap` succeeds, but `unshare --user --map-current-user` fails with `Operation not permitted` under Ubuntu 24.04's default `kernel.apparmor_restrict_unprivileged_userns = 1`, which blocks MXC's networked sandbox (and macOS < 15 lacks MXC Seatbelt). Requiring MXC unconditionally would fail acceptance criterion #3 on stock Ubuntu 24.04. Instead, we enforce tool-level rules + `preToolUse` + `.coord/bin/git` on all hosts and document optional MXC `/sandbox` prerequisites.
3. **Writing Copilot hooks into `.claude/settings.local.json` or `.github/hooks/coord.json`, or setting `disableAllHooks: true`:** Writing into `.claude/settings.local.json` collides with Claude Code; `.github/hooks/coord.json` cannot manage `editorMode: "normal"`; `disableAllHooks: true` disables coord's own hooks too (empirically verified on `1.0.129`). Using `.github/copilot/settings.local.json` plus fail-closed conflict checks across all effective hook sources prevents double execution and guarantees an active native guard.
4. **Silently degrading to shim-only operation when conflicting Claude hooks exist:** Rejected after review — if native `preToolUse` cannot coexist exclusively with product Claude hooks, blocking activation with exact file path and remediation ensures containment is never silently weakened.
5. **Requiring `COPILOT_GITHUB_TOKEN` for all users or exporting workspace `GH_TOKEN` into `copilot`:** Requiring `COPILOT_GITHUB_TOKEN` breaks standard `copilot login` users and exposes credentials to child processes; exporting workspace `GH_TOKEN` hijacks Copilot's login. Unsetting `GH_TOKEN`/`GITHUB_TOKEN` before `exec copilot` plus `.coord/bin/gh` and `coord auth git-credential` cleanly separates identities.
6. **Hard-coding `claude-sonnet-4.6` as a default model or adding a separate `agentModels` field:** Hard-coding a Claude model duplicates the `claude` seat in `--agents codex,claude,copilot` and breaks orgs without Anthropic access; a separate `agentModels` field can diverge from `start.agents[].model` on relaunch.
7. **Making `coord doctor` perform live network API calls or expanding `src/finalReview.ts` in this issue:** Live network calls break `doctor()`'s synchronous offline contract; expanding `SESSION_REPORTING_SEATS` in `src/finalReview.ts` is deferred until live session replacement is validated end-to-end.

## Risks and Mitigations

- **Copilot `preToolUse` shell path checks are bounded static recognition (not an OS kernel sandbox):** On hosts without MXC user namespaces (e.g. stock Ubuntu 24.04), obfuscated scripts remain outside static shell recognition, just like the existing Git guard. *Mitigation:* Narrow `shell(...)` allow-rules exclude general shells (`sh`/`bash`), built-in tools are governed by explicit `--allow-tool`/`--deny-tool` rules without `--allow-all-paths`, `preToolUse` blocks both Git reconnaissance and literal writes to read-only coordinator paths, and `docs/setup-workspace.md` documents the exact boundary between tool rules/hooks and optional OS sandboxing.
- **Copilot built-in `read(path)` on `action.md`/`protocol.md` outside `--add-dir`:** Copilot `1.0.129`'s path verifier may require `--add-dir` even when a specific `read(abs-path)` allow-rule is passed. *Mitigation:* Verify against live Copilot `1.0.129` during implementation; if `read(abs-path)` requires `--add-dir` for `action.md`/`protocol.md`, keep `preToolUse` blocking shell writes to `$coord_agent_dir/*` and `--deny-tool` blocking built-in writes to those exact files, and test a real denied write alongside a real allowed read.
- **Copilot TUI chrome drift across versions:** *Mitigation:* Disable self-updates (`COPILOT_AUTO_UPDATE=false` + `--no-auto-update`), fail closed on any unrecognized layout (no `hookIdle()` drift override), use split sends with `wholePromptPending` before `Enter`, and keep owner `remind()` unrestricted for manual recovery.
- **Stale keychain credentials behind `$COPILOT_HOME/config.json`:** *Mitigation:* `doctor()` rejects stale `last_logged_in_user` / missing plaintext tokens and explicitly warns when keychain-backed login metadata cannot be verified offline, while keeping `doctor()` fast and synchronous.
- **JSONC comments in `$COPILOT_HOME/config.json` and cross-`COPILOT_HOME` uninstall:** *Mitigation:* Preserve leading `//` comments atomically, trust only the canonical clone path, and bind `coord.copilotTrust` provenance to both canonical `configPath` and `clone` so uninstall never edits a different `COPILOT_HOME`.

## Conclusion

This revised plan integrates GitHub Copilot CLI (`copilot`) as an opt-in participant with `DEFAULT_AGENTS` unchanged, full lifecycle + `preToolUse` hooks for corroborated containment and status projection, least-privilege scoped grants without `--allow-all` or blanket `shell`, `COPILOT_DISABLE_LOGIN_SHELL_ENV=1` and `.coord/bin/gh` sign-in isolation, fail-closed hook exclusivity across tracked and untracked Claude/Copilot sources, split freshly gated automatic delivery preserving `remind()`, frozen single-source starting model and required version capture, local synchronous `doctor()` diagnostics distinguishing stale/unverifiable credentials, provenance-bound clone-only trust cleanup, Copilot-scoped deselection unwiring, `Copilot 1` theming, and focused tests extending the existing suites.

## Review Dispositions

Peer reviews accounted for:
- `codex`: `2ac719e610d3508cf04b8b2c73c1a6ba1f489b06` (`.plans/issue-338/review.md`)
- `antigravity`: `6488ac29c4082f7dbc5da29a58a9521a3935ff0d` (`.plans/issue-338/review.md`)

### Ballot required changes

- `[ballot:codex#1]` & `[ballot:antigravity#1]` (`COPILOT_DISABLE_LOGIN_SHELL_ENV=1` and wrapper/account survival): **Incorporated** in `## Exact File List to be changed or deleted` §1 (`scripts/lib/launcher.sh`) and `## Tests` §3 (`test/install.launchers.test.ts`). Exports `COPILOT_DISABLE_LOGIN_SHELL_ENV=1`, keeps `.coord/bin/git` and `.coord/bin/gh` first on `PATH`, strips `GH_TOKEN`/`GITHUB_TOKEN`/`GH_ENTERPRISE_TOKEN`/`GITHUB_ENTERPRISE_TOKEN` before `exec copilot`, and tests `.coord/bin/gh` token scoping (`gh issue` vs `gh auth`).
- `[ballot:codex#2]` & `[ballot:antigravity#3]` (Least-privilege grants without blanket `shell` or writable `--add-dir "$coord_agent_dir"`, plus denied-write verification): **Incorporated** in §1 (`scripts/lib/launcher.sh`), §15 (`src/shellGuard.ts`), §19 (`src/cli.ts` `copilot-launch`), and `## Tests` §3 & §9 (`test/install.launchers.test.ts`, `test/shellGuard.test.ts`). Removed blanket `--allow-tool=shell` and removed `--add-dir "$coord_agent_dir"`; narrowed `--allow-tool` to explicit `read(...)`, `write(...)`, `shell(git:*)`, `shell(coord:*)`, `shell(gh:*)`, and sanitized workspace-declared verification executables (excluding general shells), added `preToolUse` shell write denial for read-only coordinator paths, and added tests for denied writes to disposable inputs/coordinator files alongside allowed reads and own response writes. *Boundary note:* Unconditional OS-level MXC `--sandbox` is documented and not forced by default because empirical probing on this Ubuntu 24.04 host showed `unshare --user --map-current-user` fails under `kernel.apparmor_restrict_unprivileged_userns = 1`; optional MXC sandboxing and the tool-rule vs OS-sandbox boundary are documented in `docs/setup-workspace.md`.
- `[ballot:codex#3]` & `[ballot:antigravity#7]` (Check tracked and untracked Claude/Copilot hook sources at install, launch, and repair; fail closed instead of degrading to shim-only): **Incorporated** in §11 (`src/agentHookSync.ts`), §10 (`src/doctor.ts`), §19 (`src/cli.ts` `copilot-launch` + `startSession`/`ensureSession` preflight), and `## Tests` §7 & §10 (`test/agentHookSync.test.ts`, `test/doctor.test.ts`). `inspectCopilotHookConflicts()` checks both tracked and untracked `.claude/settings*.json`, `.github/copilot/settings*.json`, and `.github/hooks/*.json`, removes stale coord handlers without touching product files, and `assertCopilotHookExclusivity()` / `doctor()` block activation with exact conflicting path and remediation.
- `[ballot:codex#4]` & `[ballot:antigravity#2]` (Split freshly gated automatic sends, `wholePromptPending` before `Enter`, no `hookIdle()` layout-drift override, preserve `remind()`): **Incorporated** in §17 (`src/tmux.ts`) and `## Tests` §11 (`test/tmux.test.ts`). Copilot uses `deliverCopilot()` on the split send path, rechecks gate + readiness + `wholePromptPending` before `Enter`, never lets `hookIdle()` override unrecognized layouts, tests an intervening permission prompt or changed draft after text, and keeps `remind()` bypassing screen vetoes.
- `[ballot:codex#5]` & `[ballot:antigravity#6]` (Single frozen starting model in `start.agents[].model`, explicit version failure handling, no hard-coded default, repair test after settings change): **Incorporated** in §5 (`src/state.ts`), §17 (`src/tmux.ts`), §19 (`src/cli.ts`), §20 (`src/issueReport.ts`), and `## Tests` §11, §13, §14 (`test/tmux.test.ts`, `test/cli.test.ts`, `test/issueReport.test.ts`). Removed duplicate `agentModels` field; resolved `config.json` or `$COPILOT_HOME/settings.json` / `COPILOT_MODEL` into `start.agents[].model` before launch (without hard-coding a default family), failed fresh start explicitly when `copilot --version` fails/returns `null`, and added dead-pane relaunch test after settings change.
- `[ballot:codex#6]` (Local synchronous `doctor()`, distinguish missing login from unverifiable keychain state, test stale metadata): **Incorporated** in §8 (`src/agentTrust.ts` `inspectCopilotAuth()`), §10 (`src/doctor.ts`), and `## Tests` §10 (`test/doctor.test.ts`). Rejects missing login, `GH_TOKEN`-only, bare non-loopback `COPILOT_PROVIDER_BASE_URL`, stale `last_logged_in_user` with empty `logged_in_users: []`, and `storeTokenPlaintext: true` without matching token; passes active keychain metadata with an explicit offline-unverified warning.
- `[ballot:codex#7]` & `[ballot:antigravity#4]` (Bind trust provenance to canonical `config.json` path and canonical clone path; test changed `COPILOT_HOME`): **Incorporated** in §8 (`src/agentTrust.ts` `coord.copilotTrust = { configPath, clone }`), §9 (`src/install.ts`), and `## Tests` §5 & §6 (`test/install.setup.test.ts`, `test/install.uninstall.test.ts`). Removal touches `trustedFolders` only when active `COPILOT_HOME/config.json` matches the recorded `configPath`.
- `[ballot:codex#8]` & `[ballot:antigravity#5]` (Scope deselection cleanup to Copilot only; defer `src/finalReview.ts` eligibility): **Incorporated** in §9 (`src/install.ts`), `## Exact File List to be changed or deleted` (removed `src/finalReview.ts` and `test/machine.test.ts`), and `## Tests` §6 (`test/install.uninstall.test.ts`).

### Review findings on `a06391de49112eeef88d4e438d38d499f8bd02f5`

- `codex` (`2ac719e610d3508cf04b8b2c73c1a6ba1f489b06`) Finding 1 (blanket shell + writable `--add-dir`): **Incorporated** via `[ballot:codex#2]` / `[ballot:antigravity#3]` above.
- `codex` (`2ac719e610d3508cf04b8b2c73c1a6ba1f489b06`) Finding 2 (tracked/untracked Claude hook conflict failing closed): **Incorporated** via `[ballot:codex#3]` / `[ballot:antigravity#7]` above.
- `codex` (`2ac719e610d3508cf04b8b2c73c1a6ba1f489b06`) Finding 3 (split send path + no `hookIdle()` drift): **Incorporated** via `[ballot:codex#4]` / `[ballot:antigravity#2]` above.
- `codex` (`2ac719e610d3508cf04b8b2c73c1a6ba1f489b06`) Finding 4 (single frozen model + version failure handling): **Incorporated** via `[ballot:codex#5]` / `[ballot:antigravity#6]` above.
- `codex` (`2ac719e610d3508cf04b8b2c73c1a6ba1f489b06`) Finding 5 (stale login metadata & bare provider URL in `doctor()`): **Incorporated** via `[ballot:codex#6]` above.
- `codex` (`2ac719e610d3508cf04b8b2c73c1a6ba1f489b06`) Finding 6 (trust provenance bound to `configPath` + `clone`): **Incorporated** via `[ballot:codex#7]` / `[ballot:antigravity#4]` above.
- `codex` (`2ac719e610d3508cf04b8b2c73c1a6ba1f489b06`) Finding 7 (Copilot-only deselection cleanup & deferring `finalReview.ts`): **Incorporated** via `[ballot:codex#8]` / `[ballot:antigravity#5]` above.
- `antigravity` (`6488ac29c4082f7dbc5da29a58a9521a3935ff0d`) Finding 8 (`COPILOT_DISABLE_LOGIN_SHELL_ENV=1`): **Incorporated** via `[ballot:codex#1]` / `[ballot:antigravity#1]` above.
- `antigravity` (`6488ac29c4082f7dbc5da29a58a9521a3935ff0d`) Finding 9 (removing `--add-dir "$coord_agent_dir"`): **Incorporated** via `[ballot:codex#2]` / `[ballot:antigravity#3]` above.
- `antigravity` (`6488ac29c4082f7dbc5da29a58a9521a3935ff0d`) Findings 1–7 concerned `codex`'s plan (`c00b87b54835a1d74db3621fd1cc3f49d2307fac`) and are already satisfied by this selected plan.
