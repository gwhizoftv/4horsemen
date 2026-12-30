# Issue #338 Plan (Revision 2) — Add GitHub Copilot CLI as an Opt-in Agent

Add GitHub Copilot CLI (`copilot`) as an opt-in participant (`coord onboard /path/to/app --agents codex,claude,copilot`), keeping `DEFAULT_AGENTS` unchanged. Every design choice below is grounded in Copilot CLI `1.0.129` (`copilot --help`, `copilot help config|environment|permissions|hooks|input|limits|billing|sandbox`, and isolated probes on this Ubuntu 24.04 host, including `COPILOT_BASH_PATH` + `bwrap` verification) and reuses existing coordinator mechanisms.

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
     - Call `"$coord_agent_node" "$entry" copilot-launch --clone "$PWD"` to validate launch readiness before starting Copilot: hook exclusivity across all effective Claude/Copilot sources, executable `.coord/bin/git` and `.coord/bin/copilot-bash` wrappers, verified host OS child-process sandbox (`bwrap` on Linux / `/usr/bin/sandbox-exec` on macOS, failing closed when unavailable in issue mode), concrete frozen `model=<id>` consistency, and canonical issue roots (`coord_root`, `completes_root`, `responses`, `drop`, `sandbox_profile` on macOS). If verification fails, refuse launch with the actionable remedy instead of degrading to unguarded or manual mode.
     - In automated issue mode (`[[ "${COORD_ISSUE:-}" =~ ^[1-9][0-9]*$ && "${COORD_MANUAL:-}" != 1 ]]`), enforce least-privilege access for **both** built-in tools and shell child processes without `--allow-all`, `--allow-all-tools`, `--allow-all-paths`, `--allow-all-urls`, or blanket `--allow-tool=shell`:
       - Export `COPILOT_BASH_PATH="$PWD/.coord/bin/copilot-bash"` plus the canonical issue mount/profile paths (`COORD_COPILOT_SANDBOX_COORD_ROOT`, `COORD_COPILOT_SANDBOX_COMPLETES_ROOT`, `COORD_COPILOT_SANDBOX_RESPONSES`, `COORD_COPILOT_SANDBOX_DROP`, and on macOS `COORD_COPILOT_SANDBOX_PROFILE`) so every agent shell command and **every child process it spawns** (including `pnpm`, `pytest`, `node`, `git`, `gh`, etc.) runs inside an OS-enforced filesystem boundary (`bwrap` on Linux, `sandbox-exec` on macOS).
       - `--add-dir` scoped strictly to the exact four directories other agents receive (`$coord_drop`, `$coord_responses`, `$coord_root/issue-$COORD_ISSUE/inputs`, `$coord_root/issue-$COORD_ISSUE/worktrees` — **never** `$coord_agent_dir` or `$coord_root`).
       - Narrow built-in read rules: `--allow-tool="read(<escaped-clone>/**)"`, `--allow-tool="read(<escaped-drop>/**)"`, `--allow-tool="read(<escaped-responses>/**)"`, `--allow-tool="read(<escaped-inputs>/**)"`, `--allow-tool="read(<escaped-worktrees>/**)"`, `--allow-tool="read(<escaped-agent-dir>/action.md)"`, and `--allow-tool="read(<escaped-agent-dir>/protocol.md)"`. Never widen `--add-dir` to `$coord_agent_dir`: if Copilot's built-in file reader declines files outside `--add-dir`, `coord next --issue <n>` (allowed via `shell(coord:*)` and running inside the read-only OS sandbox) reads `action.md` and `protocol.md` without ever adding `$coord_agent_dir` to `--add-dir`.
       - Narrow built-in write rules: `--allow-tool="write(<escaped-clone>/**)"`, `--allow-tool="write(<escaped-drop>/**)"`, `--allow-tool="write(<escaped-responses>/**)"`, plus explicit deny rules `--deny-tool="write(<escaped-inputs>/**)"`, `--deny-tool="write(<escaped-worktrees>/**)"`, `--deny-tool="write(<escaped-agent-dir>/action.md)"`, `--deny-tool="write(<escaped-agent-dir>/protocol.md)"`, and `--deny-tool="write(<escaped-agent-dir>/owner-observation.json)"`.
       - Narrow command-scoped shell rules: `--allow-tool="shell(git:*)"`, `--allow-tool="shell(coord:*)"`, `--allow-tool="shell(gh:*)"`, plus one `--allow-tool="shell(<cmd>:*)"` per sanitized workspace-declared verification executable returned by `coord copilot-launch` (from frozen `start.checks` / `start.verify` / `start.verification` / `start.dependencyInstall`, rejecting general shells such as `sh`/`bash`/`zsh`/`dash` and non-identifier names). All other shell commands remain interactive; every allowed shell command and its children execute inside the OS sandbox (`copilot-bash`), plus `preToolUse` (`src/shellGuard.ts`) and `.coord/bin/git`.
     - In manual mode (`COORD_MANUAL=1` or no `COORD_ISSUE`), emit no issue `--add-dir` / `--allow-tool` / `--deny-tool` rules and do not set `COPILOT_BASH_PATH` so Copilot keeps its default interactive permission prompts and clone-only access.
   - Add `copilot` case in `launcher_command()`:
     `exec "${coord_agent_cmd[@]}" --no-auto-update ${coord_copilot_args[@]+"${coord_copilot_args[@]}"} ${coord_copilot_model[@]+"${coord_copilot_model[@]}"}`
   - Add `write_gh_wrapper <path> <real-git> <clone-root>` (marker `# coord-managed-gh-wrapper`) to generate `.coord/bin/gh` for Copilot clones: strips `.coord/bin` from `PATH` to locate real `gh`, passes through if `COORD_GH_DELEGATE=1` or if `coord.githubAccount` is unset or if the first non-flag subcommand is `auth`, and otherwise resolves the workspace account's token via `gh auth token --hostname github.com --user "$account"` on demand and execs real `gh` with `GH_TOKEN` and `GH_PROMPT_DISABLED=1`. No tokens are written to disk or exposed to Copilot's process environment.
   - Add `write_copilot_bash_wrapper <path> <real-bash>` (marker `# coord-managed-copilot-bash-wrapper`) to generate `.coord/bin/copilot-bash` for Copilot clones:
     - Empirically verified on Copilot `1.0.129`: Copilot invokes `$COPILOT_BASH_PATH` with `COPILOT_HOOK_DEPTH=1` (and unset `COPILOT_AGENT_SESSION_ID`) for command hooks, and with `COPILOT_HOOK_DEPTH` unset (and `COPILOT_AGENT_SESSION_ID` set) for agent shell tool invocations.
     - When `[[ -n "${COPILOT_HOOK_DEPTH:-}" && -z "${COPILOT_AGENT_SESSION_ID:-}" ]]` (genuine Copilot hook invocation — the agent cannot set `COPILOT_HOOK_DEPTH` in Copilot's parent process): `exec "$REAL_BASH" "$@"` directly so `agent-event` and `git-guard` can record `agent-lifecycle.json`, `journal.jsonl`, and `owner-observation.json`.
     - Otherwise (every agent shell invocation and all child processes it spawns during an automated issue):
       - Require non-empty sandbox env variables; fail closed (exit 126) if missing or if the OS sandbox binary is unavailable.
       - **Linux:** `exec bwrap --dev-bind / / --ro-bind "$COORD_COPILOT_SANDBOX_COORD_ROOT" "$COORD_COPILOT_SANDBOX_COORD_ROOT" --ro-bind "$COORD_COPILOT_SANDBOX_COMPLETES_ROOT" "$COORD_COPILOT_SANDBOX_COMPLETES_ROOT" --bind "$COORD_COPILOT_SANDBOX_RESPONSES" "$COORD_COPILOT_SANDBOX_RESPONSES" --bind "$COORD_COPILOT_SANDBOX_DROP" "$COORD_COPILOT_SANDBOX_DROP" -- "$REAL_BASH" "$@"` (empirically verified on Ubuntu 24.04 under `kernel.apparmor_restrict_unprivileged_userns = 1`: kernel returns `EROFS` on writes to `inputs/`, `worktrees/`, `action.md`, `protocol.md`, `cursors.json`, `journal.jsonl`, and peer mailboxes while allowing reads and writes to the clone, own `responses/`, and own `complete`/`ready` mailbox).
       - **macOS:** `exec /usr/bin/sandbox-exec -f "$COORD_COPILOT_SANDBOX_PROFILE" "$REAL_BASH" "$@"` using the coord-generated Seatbelt profile (`(version 1)(allow default)(deny file-write* (subpath "<coordRoot>") (subpath "<completesRoot>"))(allow file-write* (subpath "<responses>") (subpath "<drop>"))`).
2. `src/productIgnore.ts`
   - Add `"/.github/copilot/settings.local.json"` to `DEFAULT_CLONE_IGNORES` (anchored file path only; never ignore `.github/`).
3. `templates/product/gitignore.coordination.block`
   - Add `"/.github/copilot/settings.local.json"`.
4. `.gitignore`
   - Add `"/.github/copilot/settings.local.json"` to keep parity with `DEFAULT_CLONE_IGNORES` and `templates/product/gitignore.coordination.block`.

### Configuration, themes, workspace setup, install/uninstall, and doctor

5. `src/state.ts`
   - Add `"Copilot 1"` to `themeNames`.
   - Extend `agentConfigSchema`'s `.superRefine` check to allow `model` on `copilot` (using the existing nonblank, no-leading-dash, no-whitespace/control regex `/^[A-Za-z0-9][^\s\p{Cc}]*$/u`), **reject `"auto"` (case-insensitive) on `copilot`** with an explicit message directing the owner to select a concrete model id, and update the allowed-agents message to `"model is only supported on the opencode, grok, and copilot agents"`. Keep `start.agents[].model` as the single source of truth for the frozen starting model.
6. `templates/xterm/themes.json`
   - Add `"Copilot 1"` at the end (matching `themeNames` order in `src/state.ts`): distinct dark indigo/slate palette (`background: "#151b2b"`, `foreground: "#e6edf3"`, `cursor: "#79c0ff"`, `selectionBackground: "#79c0ff66"`).
7. `src/setupWorkspace.ts`
   - Add `"copilot"` to `hasTerminalDeliveryAdapter()`.
   - Add `copilot: "Copilot"` to `KNOWN_AGENT_LABELS`.
   - Add `case "copilot"` to `agentOwnerUiDefaults()` (`{ nudgePrelude: [], nudgeSubmit: ["Enter"], terminalProfile: "Copilot 1" }`) and `previousAgentDefaults()` (`{ terminalProfile: ["Basic"] }`).
   - Add `GH_WRAPPER_RELATIVE_PATH = ".coord/bin/gh"`, `GH_WRAPPER_MARKER = "# coord-managed-gh-wrapper"`, `writeGhWrapper()`, and `removeGhWrapper()` (mirroring `writeGitWrapper()`/`removeGitWrapper()`).
   - Add `COPILOT_BASH_WRAPPER_RELATIVE_PATH = ".coord/bin/copilot-bash"`, `COPILOT_BASH_WRAPPER_MARKER = "# coord-managed-copilot-bash-wrapper"`, `COPILOT_SANDBOX_PROFILE_RELATIVE_PATH = ".coord/copilot-sandbox.sb"`, `writeCopilotBashWrapper()`, `removeCopilotBashWrapper()`, `writeCopilotMacSandboxProfile()`, `removeCopilotMacSandboxProfile()`, and `checkCopilotSandboxHost()` (verifies `bwrap --dev-bind / / -- true` on Linux or `/usr/bin/sandbox-exec -p '(version 1)(allow default)' /usr/bin/true` on macOS, failing closed with exact remediation when unavailable).
8. `src/agentTrust.ts`
   - Export `agentCopilotHome(home, env)` (`env.COPILOT_HOME ? resolve(env.COPILOT_HOME) : join(home, ".copilot")`), `readCopilotConfigJsonc(path)` (parses `$COPILOT_HOME/config.json` while preserving leading `//` JSONC comment lines), `copilotConfiguredModel(home, env)` (reads explicit `env.COPILOT_MODEL` or `model` from `$COPILOT_HOME/settings.json`), `inspectCopilotAuth(home, env)`, and `removeAgentTrust()`.
   - Implement `inspectCopilotAuth(home, env)` (synchronous, local, offline — no network calls):
     - Returns `{ status: "token" }` when `env.COPILOT_GITHUB_TOKEN` is non-empty, or when `storeTokenPlaintext: true` in `$COPILOT_HOME/settings.json` and `$COPILOT_HOME/config.json` contains a matching non-empty `copilot_tokens` entry for the active logged-in user.
     - Returns `{ status: "byok-local" }` when `env.COPILOT_PROVIDER_BASE_URL` is set AND either a provider auth var (`COPILOT_PROVIDER_API_KEY`, `COPILOT_PROVIDER_BEARER_TOKEN`, `COPILOT_PROVIDER_API_KEY_COMMAND`) is set or the URL targets loopback (`127.0.0.1` / `localhost` / `[::1]`); a bare non-loopback `COPILOT_PROVIDER_BASE_URL` without credentials returns `{ status: "missing", reason: ... }`.
     - Returns `{ status: "stale", reason: ... }` when `$COPILOT_HOME/config.json` is malformed JSONC, when `last_logged_in_user` is present while `logged_in_users` is explicitly empty (`[]`), or when `storeTokenPlaintext: true` has no matching token in `copilot_tokens`.
     - Returns `{ status: "saved-unverified", login, configPath }` when `logged_in_users` contains an active account entry (consistent with `last_logged_in_user` if present) whose token resides in the OS credential store (not verifiable offline without network/keychain calls).
     - Returns `{ status: "missing", reason: ... }` otherwise — deliberately never counting `GH_TOKEN` or `GITHUB_TOKEN`.
   - Extend `syncAgentTrust()` for `"copilot"`:
     - Trust **only** the canonical clone path (`canonical(input.clone)`) in `$COPILOT_HOME/config.json`'s `trustedFolders` array (never the parent directory).
     - Preserve leading `//` JSONC comments and every unrelated key in `config.json`, writing atomically.
     - Only when coord actually adds `canonical(clone)` (not already present), record provenance in clone-local git config `coord.copilotTrust` as JSON `{"configPath":"<canonical-config-json>","clone":"<canonical-clone>"}`.
     - If `config.json` is unreadable or `trustedFolders` is malformed, throw an actionable error naming the file and telling the owner how to fix it or approve only the clone manually at Copilot's trust prompt.
   - Implement `removeAgentTrust()` for `"copilot"`:
     - Read clone-local `coord.copilotTrust`. If absent, leave `$COPILOT_HOME/config.json` untouched.
     - Compare `recorded.configPath` against the active canonical `join(agentCopilotHome(home, env), "config.json")`.
     - If they differ (e.g. `COPILOT_HOME` changed since install), **never** modify the active `config.json`; report `kept` with `recorded.configPath`.
     - If they match, remove only `recorded.clone` from `trustedFolders` (preserving JSONC comments and all other entries) and unset `coord.copilotTrust`.
9. `src/install.ts`
   - Keep `DEFAULT_AGENTS` unchanged (`["codex", "claude", "grok", "antigravity", "muse"]`).
   - During `install()`, call `writeGhWrapper()` and `writeCopilotBashWrapper()` for `copilot` clones alongside `writeGitWrapper()`.
   - Extract a shared `unwireAgentClone()` helper used by `uninstallClaimed()` (for all configured agents) and by `install()` **only for a previously configured `copilot` seat omitted from the new `seats` list** (when the clone exists, is a git worktree, and its `coord.workspaceConfig` matches `workspace.configPath`). Unrelated non-Copilot seats keep existing `install()` behavior untouched.
   - `unwireAgentClone()` removes only coord-added wiring (`removeAgentLifecycleHooks`, `removeAgentTrust`, `removeCloneHooks`, `clearCloneIdentity`, `clearCloneGitHubCredential`, `clearCloneExclude`, `removeGitWrapper`, `removeGhWrapper`, `removeCopilotBashWrapper`, `removeCopilotMacSandboxProfile`, and coord-generated launcher) while preserving owner edits, tracked/foreign files, and the clone directory itself.
10. `src/doctor.ts`
    - When `config.agents` includes `"copilot"`, run synchronous, read-only Copilot checks in `doctor()`:
      1. **Missing CLI:** resolve `copilot` via `resolvesExecutable("copilot", clone, searchEnv)` with `$HOME/.local/bin` prepended to `PATH`. If missing, emit `DOCTOR_CODES.toolchain` (subject `"copilot"`) with install URL and `copilot login` fix.
      2. **Sign-in state** (when `copilot` exists and `options.home !== null`): call `inspectCopilotAuth(home, env)`.
         - `"missing"` or `"stale"` -> emit `DOCTOR_CODES.toolchain` (subject `"copilot"`) naming the exact gap and `copilot login` (or `COPILOT_GITHUB_TOKEN`) fix.
         - `"saved-unverified"` -> pass with exit 0 and emit a clear warning in `report.warnings` noting that saved account metadata (`<login>`) exists in `config.json` while OS credential-store token validity is not verified offline.
         - `"token"` or `"byok-local"` -> pass cleanly.
      3. **Wrappers & child-process sandbox:** verify `.coord/bin/copilot-bash` is executable (`DOCTOR_CODES.gitShim`) and `checkCopilotSandboxHost()` succeeds (`DOCTOR_CODES.toolchain`, naming `bwrap` on Linux or `sandbox-exec` on macOS if missing/blocked).
    - When `inspectAgentLifecycleHooks()` reports a Copilot hook conflict (`kind: "conflict"`) or `tracked`, emit `DOCTOR_CODES.lifecycleHooks` (mirroring Grok's blocking finding at `src/doctor.ts:313`) with the exact conflicting file path and remediation.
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
    - Enforce strict exclusive active Copilot guard ownership (preventing product Claude hooks or foreign Copilot hooks from overlapping coord's own):
      - Add `inspectCopilotHookConflicts(clone, lookup)` checking **every effective hook source** in the clone (both tracked and untracked):
        - `.claude/settings.json` and `.claude/settings.local.json` (plus case variants via `lookup`): **any** non-empty `hooks` entry (including stale coord-marked Claude handlers if still present on disk!), `disableAllHooks === true`, symlink redirection, or malformed JSON is a conflict.
        - `.github/copilot/settings.json` (tracked or untracked): any `hooks` entry, `disableAllHooks === true`, symlink redirection, or malformed JSON is a conflict.
        - `.github/hooks/*.json` (tracked or untracked): any hook file is a conflict.
        - `.github/copilot/settings.local.json` itself: tracked by Git, symlink-redirected outside the clone (`isRedirected`), `disableAllHooks === true`, malformed JSON, OR **any non-coord (foreign/owner) hook handler under `hooks`** (including foreign `preToolUse` or any other event handler) is a conflict! Unrelated non-hook owner settings in `.github/copilot/settings.local.json` (e.g. `banner`, `theme`) are preserved cleanly when no foreign hooks exist.
      - During `syncAgentLifecycleHooks()` for `"copilot"`:
        - First, if `.claude/settings.local.json` is **untracked, not symlink-redirected, valid JSON, and its ONLY `hooks` entries are coord-marked Claude handlers** (`AGENT_LIFECYCLE_HOOK_MARKER`), strip those stale coord-marked handlers safely (preserving any unrelated non-hook keys). If it is tracked, symlinked, malformed, or contains ANY foreign hook handler, leave it completely untouched so `inspectCopilotHookConflicts()` blocks cleanly.
        - Then run `inspectCopilotHookConflicts()`. If any conflict exists: preserve all owner/foreign entries untouched, strip only previously coord-managed handlers from an untracked non-symlinked `.github/copilot/settings.local.json` (so neither foreign/Claude hooks nor coord's own ever run together), and log/return the exact conflicting path so `doctor`, `start`, `restoreTerminals`, and `copilot-launch` block activation with remediation.
      - Export `assertCopilotLaunchReady({ paths, agent, cliEntry, env })` (shared by `coord start`, `src/runLoop.ts` `restoreTerminals`, and `coord copilot-launch`): verifies `inspectCopilotHookConflicts()` is clean, `inspectAgentLifecycleHooks()` is `"current"`, `containmentPolicy()` is non-null, `.coord/bin/git` and `.coord/bin/copilot-bash` are executable, and `checkCopilotSandboxHost()` succeeds.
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
    - Update `normalizeShellRequest("copilot", value, clone)`: parse `raw.toolArgs` whether it is a JSON string or an object (falling back to `raw.tool_input`), extract `command` (`command` or `cmd`), `cwd` (`toolArgs.cwd ?? raw.cwd ?? clone`), `sessionId` (`raw.sessionId ?? raw.session_id ?? null`), and `vendorVersion` (`raw.version ?? raw.cli_version ?? "unknown"`). If a Copilot shell request has unparseable/malformed `toolArgs`, fail closed with `permissionDecision: "deny"`.
    - In `guardShellRequest()` for `"copilot"`, after evaluating `staticGitCalls()` via `.coord/bin/git`, also deny literal shell writes/redirections targeting protected read-only coordinator roots (`coordRoot` outside `agents/copilot/responses` and `completesRoot` outside `issue-<n>/copilot`) as defense-in-depth ahead of the kernel-enforced `copilot-bash` OS sandbox.

### Terminal delivery, status projection, recovery, CLI, and docs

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
      - Update `vimInsertPrelude()` / `resolveNudgeKeys()` for `"copilot"`: never send `Escape`; strip any stale `Escape` from configured keys; submit with `["Enter"]`. Preserve `remind()` bypassing screen/composer vetoes so owner `n` and `/steer!` work identically to every other vendor.
      - Update `launchCommands()` to pass `--model <agent.model>` literally for `agent.id === "copilot"` (same branch as `opencode` and `grok`) on fresh start, manual start, and dead-pane repair (`ensureSession`).
      - Update `ensureSession()` (`prepareRepairs`, around line 2255) to invoke `recovery.prepare(agent)` (after `resolveAgentLauncher(agent)`) for `agent.id === "copilot"` in addition to `isGrokSeat(agent.id)`, so dead/missing Copilot panes run `assertCopilotLaunchReady()` BEFORE tmux respawns or replaces the pane.
      - Update `nudge()` and `typeAndSubmit()` for `"copilot"`:
        - Add `copilotRefusal()` + `deliverCopilot()` (mirroring `grokRefusal()` / `deliverGrok()` on the **split send path**):
          1. Before typing text: re-run `injectionGate`, capture pane, require `harnessPromptReadiness(text, "copilot").ready`, and require either `copilotComposerEmpty(text)` (normal send) or `wholePromptPending(copilotComposer(text)?.rows, actionPath, actionId, actionDigest)` (submit-only recovery). Never allow `hookIdle()` to override an unrecognized layout.
          2. Reserve send immediately before the first write (`send-keys -l`).
          3. Sleep `NUDGE_AFTER_TEXT_MS`.
          4. Before sending `Enter`: re-run `injectionGate`, recapture pane, verify `harnessPromptReadiness(latest, "copilot").ready`, and verify `wholePromptPending(copilotComposer(latest)?.rows, actionPath, actionId, actionDigest)` (retrying briefly while the paste paints). If a permission prompt, trust dialog, busy turn, or owner edit intervenes after text is typed, abort at stage `"mid-send"` without pressing `Enter` (holding under existing `delivery-uncertain` receipt rules).
18. `src/runLoop.ts`
    - Add `DEFERRAL_RATIONALE` entries for `"copilot-turn-chrome"`, `"copilot-no-prompt"`, and `"copilot-composer-not-ready"`.
    - In `restoreTerminals()` (around lines 1564–1575), update the `prepare: async (agent) => { ... }` callback passed to `this.terminal.ensureSession(...)` so that when `agent.id === "copilot"`, it calls `assertCopilotLaunchReady({ paths: this.paths, agent, env: this.launchEnv })` (blocking dead/missing pane replacement when a post-start hook conflict, missing wrapper, or unavailable OS sandbox is detected) while keeping Grok's existing `assertGrokLaunchReady` + `checkGrokHost` path intact.
19. `src/cli.ts`
    - Add `["copilot", { executable: "copilot", update: false }]` to `agentExecutables` so fresh issue start skips `copilot update` and records the first non-empty line of `copilot --version` (`GitHub Copilot CLI 1.0.129.`) into `start.agentVersions`. If `copilot --version` fails or returns `null`, fail fresh start explicitly with remediation rather than dispatching an unverified binary.
    - Before freezing `start.json` at fresh issue start:
      - Resolve Copilot's starting model in order: explicit `config.json` `agent.model`, else `copilotConfiguredModel(home, io.env)` (`COPILOT_MODEL` or `$COPILOT_HOME/settings.json` `model`).
      - **Require a concrete valid model (never absent, never `"auto"`):** if missing, invalid, or `"auto"` (case-insensitive), stop fresh start before creating/launching the issue with explicit configuration guidance naming `config.json` (`agents[].model`), `COPILOT_MODEL`, or `$COPILOT_HOME/settings.json` and reminding the owner to choose a model distinct from other agents via Copilot's `/model` list (without hard-coding any default model family).
      - Freeze the concrete resolved model directly into `start.agents[].model` so initial launch, dead-pane repair (`ensureSession`), and `coord copilot-launch` always forward that exact frozen model even if `config.json` or `$COPILOT_HOME/settings.json` changes later.
      - Run `assertCopilotLaunchReady()` preflight before `startSession()`.
    - Add internal `coord copilot-launch --clone <path>` subcommand (mirroring `grok-launch`): validates `assertCopilotLaunchReady()` (hook exclusivity, `.coord/bin/git` and `.coord/bin/copilot-bash`, host OS sandbox), verifies frozen model consistency, generates/updates `.coord/copilot-sandbox.sb` on macOS in issue mode, and emits `model=<id>`, canonical sandbox paths, and sanitized `allow_shell=<cmd>` lines from frozen declared verification commands (`checks`/`verify`/`verification`/`dependencyInstall`, excluding general shells).
    - Update `coord --help` usage strings for `agent-event --vendor`, `git-guard --vendor`, and `copilot-launch`.
20. `src/issueReport.ts`
    - Display frozen starting models from `start.agents` (including Copilot's concrete frozen model) in `renderIssueReport()` when any agent carries a frozen `model`.
21. `README.md`
    - Mention GitHub Copilot CLI (`copilot`) as an opt-in agent alongside OpenCode and link to `docs/setup-workspace.md#github-copilot-cli`.
22. `docs/setup-workspace.md`
    - Add `### GitHub Copilot CLI` covering installation, `copilot login` & `--github-account` sign-in isolation (`GH_TOKEN` stripping + `.coord/bin/gh`), concrete model requirement & freezing (rejecting `auto`/absent without hard-coding a default), clone-only folder trust with provenance-bound removal, scoped permissions & OS-enforced child-process containment (`COPILOT_BASH_PATH` + `bwrap` on Linux / `sandbox-exec` on macOS, without `--allow-all` or blanket `shell`, and explaining why Copilot's built-in MXC `--sandbox` network namespace fails under stock Ubuntu 24.04 `kernel.apparmor_restrict_unprivileged_userns=1` while `bwrap` filesystem isolation works), `.claude/settings.json` / `.github/copilot/settings*.json` hook exclusivity, version recording / no auto-update, kill/relaunch behavior, and the live verification record table for macOS and Ubuntu 24.04.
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
37. `test/runLoop.recovery.test.ts`

## Exact file list to be created

1. `templates/terminal-profiles/Copilot 1.terminal`
   - Bundled macOS Terminal.app XML plist profile for Copilot (18-point SF Mono, 80 columns, 70 rows, matching `templates/terminal-profiles/OpenCode 1.terminal` structure with the `"Copilot 1"` indigo/slate palette).
   - **Justification:** `src/terminalProfiles.ts` discovers bundled Apple Terminal profiles by filename `<name>.terminal` inside `templates/terminal-profiles/`; there is no shared multi-profile file. No new TypeScript source or test files are created.

## Reuse and Scope

This change stays strictly within adding `copilot` as an opt-in agent (leaving `DEFAULT_AGENTS`, `src/finalReview.ts`, and unrelated seats' `install()` behavior unchanged) and reuses existing architecture, functions, helpers, and fixtures across every subsystem:

- **Launcher, shims & OS child isolation (`scripts/lib/launcher.sh`, `src/setupWorkspace.ts`, `src/cli.ts`):** Reuses `launcher_environment()`, `launcher_vendor_command()`, `write_launcher()`, `write_git_wrapper()`, `resolveRealGit()`, `writeAgentLauncher()`, `writeGitWrapper()`, `removeGitWrapper()`, and `grok-launch`'s launcher-to-CLI preparation pattern (`copilot-launch`). `githooks/post-merge` calls `write_launcher()` automatically and needs no edits.
- **Configuration, UI & themes (`src/state.ts`, `src/setupWorkspace.ts`, `src/xtermDaemon.ts`, `templates/xterm/client.js`, `src/terminalProfiles.ts`):** Reuses `agentConfigSchema.shape.model`, `settingGroups` (`model: "owner"` preserves model on reinstall), `agentOwnerUiDefaults()`, `themeNames`, `syncTerminalProfiles()`, and data-driven xterm tab/theme rendering (`src/xtermDaemon.ts` and `templates/xterm/client.js` require zero edits).
- **Hooks, shell guard & containment (`src/agentHookSync.ts`, `src/agentEvent.ts`, `src/shellGuard.ts`, `src/agentLifecycle.ts`, `src/resourceEvidence.ts`):** Reuses `AGENT_LIFECYCLE_HOOK_MARKER`, `renderAgentLifecycleHookCommand()`, `renderShellGuardHookCommand()`, `staticGitCalls()`, `guardShellRequest()`, `containmentPolicy()`, `recordContainmentProbe()`, `ingestContainmentProbe()`, `observeAgentLifecycleWithResult()`, `recordDisplayEvent()`, and `redactDiagnostic()`.
- **Trust & cleanup (`src/agentTrust.ts`, `src/install.ts`):** Reuses `syncAgentTrust()`, `atomicWriteJson()`, `trackedLookup()`, `clearCloneIdentity()`, `clearCloneGitHubCredential()`, `clearCloneExclude()`, `removeCloneHooks()`, and extracts `unwireAgentClone()` shared by `uninstallClaimed()` and Copilot-only deselection during `install()`.
- **Terminal delivery, recovery & status (`src/tmux.ts`, `src/runLoop.ts`, `src/ownerAttention.ts`):** Reuses `ruledComposer()`, `composerLineEmpty()`, `dialogBelow()`, `inFlightStatusLine()`, `wholePromptPending()`, the split-send pattern (`grokRefusal`/`deliverGrok`), `TmuxController.ensureSession()` (`prepareRepairs`), `restoreTerminals()` recovery callbacks, `ownerPaneFacts()`, and `projectOwner()`. `src/ownerAttention.ts` requires zero edits.
- **Version & model recording (`src/cli.ts`, `src/issueReport.ts`):** Reuses `updateAgentVersions()` (`agentExecutables`), frozen `start.agents[].model`, and `renderIssueReport()`.
- **Test fixtures:** Reuses existing lightweight helpers (`test/support/installFixture.ts`, `useFakeGit()`, `fakeGit()`, `configuredWorkspace()`, `test/support/runLoopFixture.ts`, fake `TmuxRunner` in `test/tmux.test.ts`, and isolated temp homes/PATHs) instead of creating unnecessary real Git remotes or new test files.

Every file intended for change is listed in `## Exact File List to be changed or deleted` or `## Exact file list to be created`.

## Tests

Extend existing test files with the fewest focused, deterministic cases that fail before the change and pass after it (using minimal iterations and lightweight fixtures):

1. `test/state.test.ts` — Accept `copilot` with a concrete `model` and `"Copilot 1"` theme; reject blank, flag-prefixed, whitespace, or `"auto"`/`"AUTO"` `model` on `copilot`.
2. `test/install.configuration.test.ts` — Verify `DEFAULT_AGENTS` is unchanged (does not include `copilot`), `copilot` gets `delivery: "both"`, `harnessProcess: "copilot"`, `nudgePrelude: []`, `nudgeSubmit: ["Enter"]`, `terminalProfile: "Copilot 1"`, and reinstall preserves `agents[].model`.
3. `test/install.launchers.test.ts` — Stub `copilot`, `git`, `gh`, and `coord copilot-launch` in a temp PATH to verify `start-copilot.sh` and `.coord/bin/copilot-bash`:
   - Resolves `copilot` from `$HOME/.local/bin`, sets `COPILOT_AUTO_UPDATE=false` and `COPILOT_DISABLE_LOGIN_SHELL_ENV=1`, passes `--no-auto-update`, unsets `COPILOT_ALLOW_ALL`, and never passes `--allow-all`, `--allow-all-tools`, `--allow-all-paths`, `--allow-all-urls`, or blanket `--allow-tool=shell`.
   - In issue mode, passes `--add-dir` for only `coord_drop`, `coord_responses`, `inputs`, and `worktrees` (never `coord_agent_dir` or `coord_root`), scoped `read(...)`/`write(...)` rules, explicit `--deny-tool` rules on `inputs/**`, `worktrees/**`, `action.md`, `protocol.md`, and `owner-observation.json` (with glob escaping), narrow `shell(git:*)`/`shell(coord:*)`/`shell(gh:*)` + declared check executable rules, and exports `COPILOT_BASH_PATH="$PWD/.coord/bin/copilot-bash"`; in manual mode, passes no issue grants and leaves `COPILOT_BASH_PATH` unset.
   - Fails closed when `copilot-launch` rejects a conflict, unavailable sandbox, or mismatched `--model`.
   - Passes `--model <id>` literally without shell evaluation.
   - With `coord.githubAccount` set, verifies the account then unsets `GH_TOKEN`/`GITHUB_TOKEN`/`GH_ENTERPRISE_TOKEN`/`GITHUB_ENTERPRISE_TOKEN` before `exec copilot` (preserving explicit `COPILOT_GITHUB_TOKEN`), keeps `.coord/bin/git` and `.coord/bin/gh` first on `PATH`, and verifies `.coord/bin/gh` injects the workspace token for `gh issue` while passing `gh auth` through untouched.
   - **Real OS child-process boundary test:** execute the generated `.coord/bin/copilot-bash` with a real simulated project check child script (e.g., `node`/`sh` check trying to write internally without literal shell redirections) against disposable `coordRoot` / `completesRoot` trees and assert:
     - Internal writes to `inputs/plan.md`, `action.md`, `protocol.md`, `cursors.json`, and a peer mailbox fail with kernel read-only/permission errors (`EROFS` / `EACCES`).
     - Reads of `action.md`, `protocol.md`, and `inputs/plan.md` succeed.
     - Writes to the clone, own `responses/ballot.json`, and own `complete` mailbox succeed.
     - Hook mode (`COPILOT_HOOK_DEPTH=1` with unset `COPILOT_AGENT_SESSION_ID`) bypasses the read-only mount so hooks can write lifecycle state.
   - Verifies `/.github/copilot/settings.local.json` is in `DEFAULT_CLONE_IGNORES`, `.gitignore`, and `templates/product/gitignore.coordination.block`.
4. `test/install.terminalProfiles.test.ts` — Verify `templates/terminal-profiles/Copilot 1.terminal` is valid plist XML named `Copilot 1` and is discovered/imported by `syncTerminalProfiles()` (and `test/verify-config.test.ts` automatically verifies `themes.json` matches `themeNames`).
5. `test/install.setup.test.ts` — Verify `syncAgentTrust()` for `copilot` parses JSONC `//` comments in `$COPILOT_HOME/config.json`, adds **only** the canonical clone path (never the parent directory) to `trustedFolders`, preserves comments and unrelated keys, is idempotent on repeat install, and records `coord.copilotTrust` (`{ configPath, clone }`) only when coord added it.
6. `test/install.uninstall.test.ts` — Verify both `uninstall()` and re-running `install()` with `copilot` removed from `--agents`:
   - Remove coord's Copilot hooks, coord-added `editorMode: "normal"`, coord-added `trustedFolders` entry (when `COPILOT_HOME` matches recorded `configPath`), `.coord/bin/gh`, `.coord/bin/copilot-bash`, `.coord/copilot-sandbox.sb`, `.coord/bin/git`, `start-copilot.sh`, git hooks, exclude block, and clone config.
   - Preserve owner-added settings/hooks in `.github/copilot/settings.local.json`, pre-existing owner `trustedFolders`, foreign/edited wrappers, and the clone directory itself.
   - When `COPILOT_HOME` points to a different `config.json` at removal time, leave the new `COPILOT_HOME`'s `trustedFolders` untouched and report `kept`.
   - When re-installing omits a non-Copilot agent, leave that unrelated agent's wiring unchanged.
7. `test/agentHookSync.test.ts` — Verify:
   - Syncing/inspecting/removing `.github/copilot/settings.local.json` installs all Copilot hooks (`sessionStart`, `sessionEnd`, `userPromptSubmitted`, `preToolUse` with `bash|powershell` matcher, `postToolUse`, `agentStop`, `errorOccurred`, `permissionRequest`) and managed `editorMode: "normal"`, preserving unrelated non-hook owner settings (e.g. `banner`).
   - Tracked and untracked `.claude/settings.json` / `.claude/settings.local.json` with foreign hooks, tracked or symlinked `.claude/settings.local.json` with coord-marked Claude handlers (cannot be safely removed), `.github/copilot/settings.json` with hooks or `disableAllHooks: true`, `.github/hooks/*.json`, tracked/symlinked `.github/copilot/settings.local.json`, AND untracked `.github/copilot/settings.local.json` containing a foreign `preToolUse` or lifecycle handler are ALL detected as conflicts and blocked by `assertCopilotLaunchReady()` while preserving owner entries untouched.
   - Untracked valid `.claude/settings.local.json` containing ONLY stale coord-marked Claude handlers + unrelated non-hook settings strips coord handlers safely, preserves unrelated settings, and allows Copilot hooks to install.
   - Tracked `.claude/settings.json` with no `hooks` key and no `disableAllHooks` allows coord's Copilot hooks to install normally.
8. `test/agentEvent.test.ts` — Verify normalization of all Copilot camelCase events (`sessionStart`, `sessionEnd`, `userPromptSubmitted`, `preToolUse`, `postToolUse`, `agentStop`, `errorOccurred`), `permissionRequest` display event recording, failure classification, and session replacement after kill/relaunch (`sessionChanged` resets action to `ordered` and `freshSession: true`).
9. `test/shellGuard.test.ts` — Verify `normalizeShellRequest()` and `guardShellRequest()` for `"copilot"`:
   - Both JSON-string and object `toolArgs` payloads return top-level `{"permissionDecision":"deny","permissionDecisionReason":"..."}` on blocked `git status --porcelain` / `git diff` / pinned `git show` and `{}` on allowed commands.
   - Malformed/unparseable `toolArgs` fails closed with `permissionDecision: "deny"`.
   - Defense-in-depth shell write denial on protected read-only coordinator paths while allowing reads and writes to clone, own `responses/`, and own mailbox.
   - `containmentPolicy()` and `recordContainmentProbe()` corroborate active hook coverage.
10. `test/doctor.test.ts` — Verify synchronous, local `doctor()` for a `copilot` workspace reports:
    - Missing `copilot` binary (`DOCTOR_CODES.toolchain`) with install + login remediation.
    - Missing login (`DOCTOR_CODES.toolchain`) even when `GH_TOKEN` is set or a bare non-loopback `COPILOT_PROVIDER_BASE_URL` has no credentials.
    - Stale account metadata (`last_logged_in_user` with empty `logged_in_users: []`, or `storeTokenPlaintext: true` without a matching token in `copilot_tokens`) (`DOCTOR_CODES.toolchain`).
    - Saved keychain account metadata (`logged_in_users` active) passes with exit 0 plus an explicit warning that OS credential-store validity is not verified offline.
    - `COPILOT_GITHUB_TOKEN` passes cleanly with no auth warning.
    - Conflicting Claude/Copilot hooks (including foreign `preToolUse` in `.github/copilot/settings.local.json`) report `DOCTOR_CODES.lifecycleHooks` with exact conflicting path and remediation.
    - Missing `.coord/bin/copilot-bash` or unavailable host sandbox reports actionable doctor findings.
11. `test/tmux.test.ts` — Using captured Copilot `1.0.129` pane fixtures:
    - Sends via split path when Copilot's closed `❯` composer is empty and idle (plain `Enter`, never `Escape`).
    - Refuses on owner draft (`copilot-composer-not-ready`), folder-trust dialog (`trust-dialog`), permission prompt (`copilot-no-prompt`), busy turn chrome (`copilot-turn-chrome`), and unrecognized layout (`copilot-no-prompt`) — including when `hookIdle: () => true`.
    - Aborts at `"mid-send"` without pressing `Enter` when a permission prompt or changed draft appears after text is typed.
    - Performs submit-only recovery only when `wholePromptPending` matches the exact current prompt.
    - Preserves `remind()` bypassing screen/composer vetoes.
    - Passes frozen `--model <id>` literally on fresh start, manual mode, and dead-pane repair (`ensureSession`) even after `$COPILOT_HOME/settings.json` changes, and calls `recovery.prepare(agent)` for `copilot` before respawning a dead pane.
    - `ownerPaneFacts()` detects Copilot permission prompt, trust dialog, busy chrome, and usage-limit lines.
12. `test/ownerAttention.test.ts` — Verify `projectOwner()` produces `working`, `idle`, `blocked-permission` (from hook display event and pane facts), `out-of-allowance` (from `errorOccurred` and pane limit line), `gone` (dead pane), and unknown (`assigned`/`no data`) for `copilot`.
13. `test/cli.test.ts` — Verify `copilot` runs `--version` (recording `GitHub Copilot CLI 1.0.129.` without running `copilot update`), fails start explicitly when `--version` fails/returns `null`, stops with configuration guidance when model is absent or `"auto"`, freezes concrete resolved model from `config.json` or `$COPILOT_HOME/settings.json` into `start.agents[].model`, blocks launch on hook conflicts or unavailable sandbox, and verifies `coord copilot-launch` output and refusal paths.
14. `test/issueReport.test.ts` — Verify `renderIssueReport()` displays Copilot's concrete frozen starting model.
15. `test/runLoop.recovery.test.ts` — Verify `restoreTerminals()` invokes Copilot repair preflight (`assertCopilotLaunchReady`) before pane replacement: introducing a conflicting `.claude/settings.json` hook or foreign `.github/copilot/settings.local.json` handler after issue start blocks repair with the conflicting path before any `respawn-pane` executes.

**Live validation (owner/operator acceptance run on macOS and Ubuntu 24.04):**
- Run `coord onboard <test-repo> --agents codex,claude,copilot`; verify `coord doctor` reports missing/signed-out Copilot with fix and passes after `copilot login`.
- Run a live consensus issue through PR creation on both macOS and Ubuntu 24.04, verifying: blocked `git status --porcelain` is refused by `preToolUse` and `.coord/bin/git`, an actual check child cannot write disposable coordinator files/inputs while reads and own response/mailbox writes succeed, untouched owner draft and permission prompt during delivery attempts, killing `copilot` mid-action reports `gone` and `coord attach` relaunches with the frozen model to finish the action, and removing `copilot` / `coord uninstall` removes only coord-added state. Record exact versions, results, and any host limits in `docs/setup-workspace.md`.

## Alternatives Rejected

1. **Passing `--allow-all` / `--yolo`, `--allow-all-paths`, or blanket `--allow-tool=shell`, or relying solely on static shell inspection for declared verification executables:** Rejected because issue #338 requires least-privilege containment without `--allow-all`, `copilot help permissions` excludes shell commands from path-specific `write(path)` rules, and an auto-approved check tool like `pnpm` can execute project scripts that write protected inputs internally. Wrapping agent shell invocations via `COPILOT_BASH_PATH` in OS-enforced `bwrap` (Linux) / `sandbox-exec` (macOS) isolates every child process at the kernel level while leaving hooks (`COPILOT_HOOK_DEPTH=1`) able to update coordinator lifecycle state.
2. **Using Copilot's built-in MXC `--sandbox` on Linux:** Empirically tested on this Ubuntu 24.04 host: `bwrap` filesystem isolation succeeds (`bwrap OK`), whereas `unshare --user --map-current-user` fails with `Operation not permitted` under Ubuntu 24.04's default `kernel.apparmor_restrict_unprivileged_userns = 1`, which blocks MXC's private network namespace. Using `bwrap` filesystem bind-mounts without `--unshare-net` via `COPILOT_BASH_PATH` works out of the box on stock Ubuntu 24.04 while preserving `git push` and `gh` network access.
3. **Widening `--add-dir` to `$coord_agent_dir`:** Rejected because `$coord_agent_dir` contains coordinator-owned `action.md`, `protocol.md`, and `owner-observation.json`. Keeping `--add-dir` strictly to `coord_drop`, `coord_responses`, `inputs`, and `worktrees` + explicit `read(...)` rules for `action.md`/`protocol.md` + `coord next` inside the read-only OS sandbox avoids widening directory grants.
4. **Permitting unpinned starts or `"auto"` model selection, or hard-coding `claude-sonnet-4.6`:** Permitting absent/`auto` models leaves the effective model unrecorded and prone to overlapping another seat; hard-coding `claude-sonnet-4.6` duplicates `claude` in `--agents codex,claude,copilot` and breaks orgs without Anthropic access. Requiring a concrete resolved model (from `config.json`, `COPILOT_MODEL`, or `$COPILOT_HOME/settings.json`) before issue dispatch guarantees every issue records and preserves a concrete model without guessing a vendor family.
5. **Merging coord hooks alongside foreign handlers in `.github/copilot/settings.local.json`, or degrading to shim-only operation:** Rejected because foreign `preToolUse`/lifecycle hooks or product `.claude/settings.json` hooks would run alongside coord's hooks or bypass native refusal. Blocking activation with exact file path and remediation guarantees exclusive active native guard + shim.
6. **Requiring `COPILOT_GITHUB_TOKEN` for all users or exporting workspace `GH_TOKEN` into `copilot`:** Rejected because standard `copilot login` must work alongside `--github-account` isolation via `.coord/bin/gh` and `coord auth git-credential`.
7. **Making `coord doctor` perform live network API calls or expanding `src/finalReview.ts` in this issue:** Rejected to preserve `doctor()`'s synchronous offline contract and keep unrelated final-review changes out of scope until live session replacement is validated.

## Risks and Mitigations

- **Host lacking working `bwrap` (Linux) or `sandbox-exec` (macOS):** *Mitigation:* `checkCopilotSandboxHost()` runs at `doctor`, `start`, `restoreTerminals`, and `copilot-launch` and fails closed with exact host installation/remediation steps rather than launching an unconfined child shell.
- **Copilot built-in `view`/`read` tool behavior on `action.md`/`protocol.md` outside `--add-dir`:** *Mitigation:* Never widen `--add-dir` to `$coord_agent_dir`; keep explicit `read(<escaped-agent-dir>/action.md)` and `read(<escaped-agent-dir>/protocol.md)` rules and document/rely on `coord next --issue <n>` (inside read-only `copilot-bash`) if built-in `view` declines paths outside `--add-dir`.
- **Copilot TUI chrome drift across versions:** *Mitigation:* Disable self-updates (`COPILOT_AUTO_UPDATE=false` + `--no-auto-update`), fail closed on any unrecognized layout (no `hookIdle()` drift override), use split sends with `wholePromptPending` before `Enter`, and keep owner `remind()` unrestricted for manual recovery.
- **Stale keychain credentials behind `$COPILOT_HOME/config.json`:** *Mitigation:* `doctor()` rejects stale `last_logged_in_user` / missing plaintext tokens / bare non-loopback `COPILOT_PROVIDER_BASE_URL` and explicitly warns when keychain-backed login metadata cannot be verified offline.
- **JSONC comments in `$COPILOT_HOME/config.json` and cross-`COPILOT_HOME` uninstall:** *Mitigation:* Preserve leading `//` comments atomically, trust only the canonical clone path, and bind `coord.copilotTrust` provenance to both canonical `configPath` and `clone` so uninstall never edits a different `COPILOT_HOME`.

## Conclusion

This revised plan integrates GitHub Copilot CLI (`copilot`) as an opt-in participant with `DEFAULT_AGENTS` unchanged, OS-enforced child-process filesystem containment on both Ubuntu 24.04 (`bwrap`) and macOS (`sandbox-exec`) via `COPILOT_BASH_PATH` without `--allow-all` or widening `--add-dir`, full lifecycle + `preToolUse` hooks with strict fail-closed exclusivity across all tracked and untracked Claude/Copilot hook sources at install, launch, and `restoreTerminals` repair, `COPILOT_DISABLE_LOGIN_SHELL_ENV=1` and `.coord/bin/gh` sign-in isolation, split freshly gated automatic delivery preserving `remind()`, a required concrete frozen model (rejecting `auto`/absent without hard-coding a default) and required version capture, local synchronous `doctor()` diagnostics distinguishing stale/unverifiable credentials, provenance-bound clone-only trust cleanup, Copilot-scoped deselection unwiring, `Copilot 1` theming, and focused tests extending the existing suites.

## Review Dispositions

Peer reviews and verification ballots accounted for:
- `codex` review: `2ac719e610d3508cf04b8b2c73c1a6ba1f489b06` (`.plans/issue-338/review.md`)
- `antigravity` review: `6488ac29c4082f7dbc5da29a58a9521a3935ff0d` (`.plans/issue-338/review.md`)
- Round-1 plan verification ballots: `abf6459fe38c36b86cfc1378decd534c58ae125d` (`.plans/issue-338/verify-ballot-codex-round-1.json`, `.plans/issue-338/verify-ballot-antigravity-round-1.json`)

### Round-1 verification required changes

- `[verification-1:codex#1]` (Enforceable child-process boundaries for verification executables on both hosts, withhold unattended execution when unavailable, test real check child, resolve read fallback without widening `$coord_agent_dir`): **Incorporated** in §1 (`scripts/lib/launcher.sh` — `write_copilot_bash_wrapper` + `COPILOT_BASH_PATH` running `bwrap` on Linux and `sandbox-exec` on macOS for all agent shell commands and their children while letting Copilot hooks with `COPILOT_HOOK_DEPTH=1` and unset `COPILOT_AGENT_SESSION_ID` update lifecycle state), §7 (`src/setupWorkspace.ts` — `writeCopilotBashWrapper`, `writeCopilotMacSandboxProfile`, `checkCopilotSandboxHost` failing closed when unavailable), §9 (`src/install.ts`), §10 (`src/doctor.ts`), §19 (`src/cli.ts` `copilot-launch`), and `## Tests` §3 (`test/install.launchers.test.ts` — executing `.coord/bin/copilot-bash` with a real simulated check child to verify kernel-denied writes to disposable inputs/coordinator files/peer mailboxes alongside successful reads and own response/mailbox writes). Resolved the read-rule fallback without widening `--add-dir` to `$coord_agent_dir`: `--add-dir` stays strictly on `coord_drop`, `coord_responses`, `inputs`, and `worktrees`, using explicit `read(...)` rules for `action.md`/`protocol.md` and read-only `coord next` fallback if built-in `view` requires `--add-dir`.
- `[verification-1:codex#2]` (Require concrete resolved model before issue dispatch, reject `auto` and absent selections, keep frozen choice through repair, update reporting): **Incorporated** in §5 (`src/state.ts` — reject case-insensitive `"auto"` on `copilot`), §19 (`src/cli.ts` — stop fresh issue start with configuration guidance if no concrete model is resolved from `config.json`, `COPILOT_MODEL`, or `$COPILOT_HOME/settings.json`; freeze concrete model in `start.agents[].model` without hard-coding a default), §20 (`src/issueReport.ts` — display frozen concrete model), and `## Tests` §1, §11, §13, §14 (`test/state.test.ts`, `test/tmux.test.ts`, `test/cli.test.ts`, `test/issueReport.test.ts`).
- `[verification-1:codex#3]` (Wire `ensureSession` repair preflight in `src/runLoop.ts` `restoreTerminals` + `src/tmux.ts` `prepareRepairs`, and test post-start conflict blocking repair before pane replacement in `test/runLoop.recovery.test.ts`): **Incorporated** in §17 (`src/tmux.ts` — `prepareRepairs` calls `recovery.prepare(agent)` for `copilot`), §18 (`src/runLoop.ts` — `restoreTerminals()` calls `assertCopilotLaunchReady()` for `copilot`), §37 (`test/runLoop.recovery.test.ts` added to file map), and `## Tests` §11 & §15 (`test/tmux.test.ts`, `test/runLoop.recovery.test.ts`).
- `[verification-1:codex#4]` (Reject overlapping foreign `preToolUse`/lifecycle handlers in untracked `.github/copilot/settings.local.json`, and do not exempt coord-marked Claude handlers when they cannot be safely removed): **Incorporated** in §11 (`src/agentHookSync.ts` — `inspectCopilotHookConflicts()` blocks any foreign hook handler in `.github/copilot/settings.local.json` while preserving unrelated non-hook owner entries, and blocks any tracked/symlinked/unremovable coord-marked Claude handler in `.claude/settings.local.json` without modifying the file), §10 (`src/doctor.ts`), and `## Tests` §7 & §10 (`test/agentHookSync.test.ts`, `test/doctor.test.ts`).

### Initial plan-ballot required changes

- `[ballot:codex#1]` & `[ballot:antigravity#1]` (`COPILOT_DISABLE_LOGIN_SHELL_ENV=1` and wrapper/account survival): **Incorporated** in §1 (`scripts/lib/launcher.sh`) and `## Tests` §3 (`test/install.launchers.test.ts`).
- `[ballot:codex#2]` & `[ballot:antigravity#3]` (Enforceable least-privilege grants without `--allow-all`, blanket `shell`, or writable `--add-dir "$coord_agent_dir"`): **Incorporated** in §1 (`scripts/lib/launcher.sh`), §7 (`src/setupWorkspace.ts`), §15 (`src/shellGuard.ts`), §19 (`src/cli.ts`), and `## Tests` §3 & §9 (`test/install.launchers.test.ts`, `test/shellGuard.test.ts`), further strengthened per `[verification-1:codex#1]` with kernel-enforced `bwrap` / `sandbox-exec` child-process isolation via `COPILOT_BASH_PATH`.
- `[ballot:codex#3]` & `[ballot:antigravity#7]` (Check tracked and untracked Claude/Copilot hook sources at install, launch, and repair; fail closed instead of degrading to shim-only): **Incorporated** in §10 (`src/doctor.ts`), §11 (`src/agentHookSync.ts`), §17 (`src/tmux.ts`), §18 (`src/runLoop.ts`), §19 (`src/cli.ts`), and `## Tests` §7, §10, §15 (`test/agentHookSync.test.ts`, `test/doctor.test.ts`, `test/runLoop.recovery.test.ts`), further strengthened per `[verification-1:codex#3]` and `[verification-1:codex#4]`.
- `[ballot:codex#4]` & `[ballot:antigravity#2]` (Split freshly gated automatic sends, `wholePromptPending` before `Enter`, no `hookIdle()` layout-drift override, preserve `remind()`): **Incorporated** in §17 (`src/tmux.ts`) and `## Tests` §11 (`test/tmux.test.ts`).
- `[ballot:codex#5]` & `[ballot:antigravity#6]` (Concrete frozen starting model in `start.agents[].model`, explicit version failure handling, no hard-coded default, repair test after settings change): **Incorporated** in §5 (`src/state.ts`), §17 (`src/tmux.ts`), §19 (`src/cli.ts`), §20 (`src/issueReport.ts`), and `## Tests` §1, §11, §13, §14, strengthened per `[verification-1:codex#2]` to reject absent and `"auto"` selections before dispatch.
- `[ballot:codex#6]` (Local synchronous `doctor()`, distinguish missing login from unverifiable keychain state, test stale metadata): **Incorporated** in §8 (`src/agentTrust.ts` `inspectCopilotAuth()`), §10 (`src/doctor.ts`), and `## Tests` §10 (`test/doctor.test.ts`).
- `[ballot:codex#7]` & `[ballot:antigravity#4]` (Bind trust provenance to canonical `config.json` path and canonical clone path; test changed `COPILOT_HOME`): **Incorporated** in §8 (`src/agentTrust.ts` `coord.copilotTrust = { configPath, clone }`), §9 (`src/install.ts`), and `## Tests` §5 & §6 (`test/install.setup.test.ts`, `test/install.uninstall.test.ts`).
- `[ballot:codex#8]` & `[ballot:antigravity#5]` (Scope deselection cleanup to Copilot only; defer `src/finalReview.ts` eligibility): **Incorporated** in §9 (`src/install.ts`), `## Exact File List to be changed or deleted` (`src/finalReview.ts` and `test/machine.test.ts` omitted), and `## Tests` §6 (`test/install.uninstall.test.ts`).

### Review findings

- `codex` (`2ac719e610d3508cf04b8b2c73c1a6ba1f489b06`) Findings 1–7: **All incorporated** via `[ballot:codex#2]`–`[ballot:codex#8]` and `[verification-1:codex#1]`–`[verification-1:codex#4]` above.
- `antigravity` (`6488ac29c4082f7dbc5da29a58a9521a3935ff0d`) Findings 8–9: **Incorporated** via `[ballot:antigravity#1]` and `[ballot:antigravity#3]` / `[verification-1:codex#1]` above. (Findings 1–7 concerned `codex`'s plan `c00b87b54835a1d74db3621fd1cc3f49d2307fac` and are already satisfied by this plan.)
