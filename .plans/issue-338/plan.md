# Issue #338 Plan — Add GitHub Copilot CLI as an Opt-in Agent

Add GitHub Copilot CLI (`copilot`) as an opt-in participant (`coord onboard /path/to/app --agents codex,claude,copilot`), keeping `DEFAULT_AGENTS` unchanged. Every design choice below is grounded in the installed Copilot CLI `1.0.129` (`copilot --help`, `copilot help config|environment|permissions|hooks|input|limits|billing`, and isolated tmux/hook probes) and reuses existing coordinator mechanisms wherever possible.

## Exact File List to be changed or deleted

### Launcher, shims, and ignores

1. `scripts/lib/launcher.sh`
   - Add `copilot` to `launcher_executable()` (`copilot`) and `launcher_environment()` (prepend `$HOME/.local/bin` before and after `.nvmrc` lookup, matching `claude`/`antigravity`/`muse`, and `export COPILOT_AUTO_UPDATE=false` so standalone binaries run their bundled version and skip CLI/plugin updates).
   - Add `launcher_copilot_glob_escape()` (escapes `*`, `?`, `[` as `[*]`, `[?]`, `[[]` per Copilot's `write(path)` glob syntax) and `launcher_prepare_copilot()` to:
     - Validate optional argv: accept either zero args or exactly `--model <non-empty-id>` (stored in `coord_copilot_model=(--model "$2")`, never shell-evaluated).
     - `unset COPILOT_ALLOW_ALL` so an ambient environment variable cannot bypass the no-`--allow-all` policy.
     - After the existing `coord.githubAccount` verification block runs (using `GH_TOKEN` locally inside the launcher), `unset GH_TOKEN GITHUB_TOKEN GH_ENTERPRISE_TOKEN GITHUB_ENTERPRISE_TOKEN` before `exec "${coord_agent_cmd[@]}"` so Copilot uses its own `copilot login` credentials (or an explicit `COPILOT_GITHUB_TOKEN`) instead of the workspace's repo GitHub account token.
     - In automated issue mode (`[[ "${COORD_ISSUE:-}" =~ ^[1-9][0-9]*$ && "${COORD_MANUAL:-}" != 1 ]]`), build `coord_copilot_args` without `--allow-all`, `--allow-all-tools`, `--allow-all-paths`, or `--allow-all-urls`:
       - `--add-dir` for existing issue directories: `$coord_drop` (own mailbox), `$coord_agent_dir` (`$coord_root/issue-$COORD_ISSUE/agents/copilot`, holding `action.md`, `protocol.md`, and `responses/`), `$coord_root/issue-$COORD_ISSUE/inputs`, and `$coord_root/issue-$COORD_ISSUE/worktrees`.
       - `--allow-tool=read` (bounded by Copilot's built-in path verifier to clone + `--add-dir` + temp dir).
       - `--allow-tool="write(<escaped-clone-realpath>/**)"`, `--allow-tool="write(<escaped-coord_drop>/**)"`, and `--allow-tool="write(<escaped-coord_responses>/**)"`.
       - `--allow-tool=shell` (allows git, gh, coord, and any product toolchain command without stalling on prompts; `preToolUse` and `.coord/bin/git` enforce the Git guard, and path/URL verification remains active because `--allow-all-paths` and `--allow-all-urls` are absent).
       - Deny rules (which always win over allow rules in Copilot): `--deny-tool="write(<escaped-coord_agent_dir>/*)"` (blocks editing `action.md`, `protocol.md`, and `owner-observation.json` while keeping single-segment-deeper `responses/**` writable), `--deny-tool="write(<escaped-inputs>/**)"`, and `--deny-tool="write(<escaped-worktrees>/**)"`.
     - In manual mode (`COORD_MANUAL=1` or no `COORD_ISSUE`), emit no issue `--add-dir` / `--allow-tool` / `--deny-tool` rules so Copilot keeps its default interactive permission prompts and clone-only access.
   - Add `copilot` case in `launcher_command()`:
     `exec "${coord_agent_cmd[@]}" --no-auto-update ${coord_copilot_args[@]+"${coord_copilot_args[@]}"} ${coord_copilot_model[@]+"${coord_copilot_model[@]}"}`
   - Add `write_gh_wrapper <path> <real-git> <clone-root>` (with marker `# coord-managed-gh-wrapper`) to generate `.coord/bin/gh` for Copilot clones: strips `.coord/bin` from `PATH` to find real `gh`, passes through if `COORD_GH_DELEGATE=1` or if `coord.githubAccount` is unset or if the first non-flag subcommand is `auth` (preventing token injection into `gh auth` probes), and otherwise fetches the workspace account's token via `gh auth token --hostname github.com --user "$account"` on demand and execs real `gh` with `GH_TOKEN` and `GH_PROMPT_DISABLED=1`. No tokens are written to disk or exposed to Copilot's own process environment.
2. `src/productIgnore.ts`
   - Add `"/.github/copilot/settings.local.json"` to `DEFAULT_CLONE_IGNORES` (anchored file path only; never ignore `.github/` so tracked workflows and repo config remain visible).
3. `templates/product/gitignore.coordination.block`
   - Add `"/.github/copilot/settings.local.json"`.
4. `.gitignore`
   - Add `"/.github/copilot/settings.local.json"` to keep the repo's `.gitignore` consistent with `DEFAULT_CLONE_IGNORES` and `templates/product/gitignore.coordination.block`.

### Configuration, themes, workspace setup, install/uninstall, and doctor

5. `src/state.ts`
   - Add `"Copilot 1"` to `themeNames`.
   - Extend `agentConfigSchema`'s `.superRefine` check to allow `model` on `copilot` (using the existing nonblank, no-leading-dash, no-whitespace/control regex `/^[A-Za-z0-9][^\s\p{Cc}]*$/u`) and update the validation message to `"model is only supported on the opencode, grok, and copilot agents"`.
   - Add optional `agentModels: z.record(agentIdSchema, z.string().trim().min(1).nullable()).optional()` to `startStateSchema` (backwards-compatible with older `start.json` files).
6. `templates/xterm/themes.json`
   - Add `"Copilot 1"` at the end (matching `themeNames` order in `src/state.ts`): distinct dark indigo/slate palette (`background: "#151b2b"`, `foreground: "#e6edf3"`, `cursor: "#79c0ff"`, `selectionBackground: "#79c0ff66"`).
7. `src/setupWorkspace.ts`
   - Add `"copilot"` to `hasTerminalDeliveryAdapter()`.
   - Add `copilot: "Copilot"` to `KNOWN_AGENT_LABELS`.
   - Add `case "copilot"` to `agentOwnerUiDefaults()` (`{ nudgePrelude: [], nudgeSubmit: ["Enter"], terminalProfile: "Copilot 1" }`) and `previousAgentDefaults()` (`{ terminalProfile: ["Basic"] }`).
   - Add `GH_WRAPPER_RELATIVE_PATH = ".coord/bin/gh"`, `GH_WRAPPER_MARKER = "# coord-managed-gh-wrapper"`, `writeGhWrapper()`, and `removeGhWrapper()` (mirroring `writeGitWrapper()`/`removeGitWrapper()` and refusing to overwrite or delete foreign/tracked/edited files).
8. `src/agentTrust.ts`
   - Export `agentCopilotHome(home, env)` (`env.COPILOT_HOME ? resolve(env.COPILOT_HOME) : join(home, ".copilot")`), `readCopilotConfigJsonc(path)` (parses `$COPILOT_HOME/config.json` while preserving leading `//` JSONC comment lines), `copilotConfiguredModel(home, env)` (reads `env.COPILOT_MODEL` or `model` from `$COPILOT_HOME/settings.json`), `copilotHasSavedLogin(home, env)` (checks `logged_in_users`/`loggedInUsers`, `last_logged_in_user`/`lastLoggedInUser`, or `copilot_tokens` in `$COPILOT_HOME/config.json`), and `removeAgentTrust()`.
   - Extend `syncAgentTrust()` for `"copilot"`:
     - Trust **only** the canonical clone path (`canonical(input.clone)`) in `$COPILOT_HOME/config.json`'s `trustedFolders` array (never the parent folder, since Copilot trusts subfolders of every entry).
     - Preserve the leading `//` comment header and every unrelated key in `config.json`, writing atomically.
     - If `canonical(input.clone)` was not already in `trustedFolders`, record clone-local git config `coord.copilotTrustedFolder = <canonical-clone>` as provenance; if it was already trusted by the owner, do not record provenance so uninstall leaves owner trust intact.
     - If `config.json` is unreadable or `trustedFolders` is malformed, throw an actionable error naming the file and instructing the owner to fix it or approve the clone manually at Copilot's trust prompt.
   - Implement `removeAgentTrust()` for `"copilot"`: if clone-local `coord.copilotTrustedFolder` is set, remove only that exact entry from `$COPILOT_HOME/config.json`'s `trustedFolders` (preserving comments and all other entries) and unset `coord.copilotTrustedFolder`.
9. `src/install.ts`
   - Keep `DEFAULT_AGENTS` unchanged (`["codex", "claude", "grok", "antigravity", "muse"]`).
   - During `install()`, call `writeGhWrapper()` for `copilot` clones alongside `writeGitWrapper()`.
   - Extract a shared `unwireAgentClone()` helper from `uninstallClaimed()` that removes only coord-added artifacts (`removeAgentLifecycleHooks`, `removeAgentTrust`, `removeCloneHooks`, `clearCloneIdentity`, `clearCloneGitHubCredential`, `clearCloneExclude`, `removeGitWrapper`, `removeGhWrapper`, and coord-generated launcher, preserving tracked/foreign/edited files and the clone directory itself).
   - Call `unwireAgentClone()` in both `uninstallClaimed()` and in `install()` for any agent present in `previous.agents` that was removed from the new `seats` list (when the clone still exists and its `coord.workspaceConfig` matches `workspace.configPath`), satisfying "Removing the agent or uninstalling removes only what coord added."
10. `src/doctor.ts`
    - When `config.agents` includes `"copilot"`, run read-only Copilot checks in `doctor()`:
      1. **Missing CLI**: resolve `copilot` via `resolvesExecutable("copilot", clone, searchEnv)` with `$HOME/.local/bin` prepended to `PATH`. If missing, report `DOCTOR_CODES.toolchain` (subject `"copilot"`) with install link and `copilot login` fix.
      2. **Not signed in** (when `copilot` exists and `options.home !== null`): consider signed in if `env.COPILOT_GITHUB_TOKEN` is non-empty, or `env.COPILOT_PROVIDER_BASE_URL` is non-empty (BYOK), or `copilotHasSavedLogin(home, env)` is true. Deliberately do not count `GH_TOKEN`/`GITHUB_TOKEN` as proving Copilot login because `start-copilot.sh` strips them when a workspace selects a GitHub account. If not signed in, report `DOCTOR_CODES.toolchain` (subject `"copilot"`) instructing `copilot login` (or `COPILOT_GITHUB_TOKEN` for headless use).
    - Handle Copilot's Claude-hook-collision inspection result as a warning (mirroring `trackedHookWarning`) rather than an error.
    - Update the unsupported-agent doctor remediation message to list `copilot`.

### Native hooks, shell guard, lifecycle, and resource classification

11. `src/agentHookSync.ts`
    - Add `"copilot"` to `vendorForAgent()` and map `agentLifecycleHookPath(clone, "copilot")` to `join(clone, ".github", "copilot", "settings.local.json")`.
    - Add `COPILOT_EDITOR_MODE_MARKER = "COORD_COPILOT_EDITOR_MODE=normal"` (mirroring `CLAUDE_EDITOR_MODE_MARKER`).
    - Update `commandOf()` to read `value.bash ?? value.command` so flat Copilot hook handlers (`{ type: "command", bash: "...", timeoutSec: ... }`) share marker detection cleanly.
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
    - Prevent product Claude hooks and coord's own Copilot hooks from both running:
      - Add `trackedClaudeHooksConflict(clone, lookup)`: checks if `.claude/settings.json` or `.claude/settings.local.json` (including case variants via `lookup`) is tracked by Git and either defines a non-empty `hooks` object or cannot be parsed as JSON (fail closed).
      - When `trackedClaudeHooksConflict()` matches during `syncAgentLifecycleHooks()`: skip installing coord's Copilot hooks, strip any previously coord-managed handlers from `.github/copilot/settings.local.json`, and log a clear warning explaining that the product's Claude hooks take precedence so both do not run together, while Git hooks, `.coord/bin/git`, `action.md`, and `coord next` stay active.
      - When `trackedClaudeHooksConflict()` matches during `inspectAgentLifecycleHooks()`: return `{ kind: "tracked", path }` so `doctor` and startup warn consistently without reporting missing hooks as an error.
      - When syncing Copilot hooks with no tracked Claude conflict, also check an untracked `.claude/settings.local.json` inside the Copilot clone for coord's own `AGENT_LIFECYCLE_HOOK_MARKER` and remove only coord's stale Claude handlers if present.
      - In `inspectAgentLifecycleHooks()`, also check `disableAllHooks === true` across `.github/copilot/settings.json`, `.github/copilot/settings.local.json`, `.claude/settings.json`, and `.claude/settings.local.json` so `doctor` detects disabled hooks.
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
      - `erroroccurred` -> `{ kind: "failed", ...common, failure: { vendor: "copilot", error: stringField(raw, "error", "errorType", "code") ?? null, errorDetails: stringField(raw, "message", "errorMessage", "details") ?? null, lastAssistantMessage: null } }` (also handling nested `raw.error` object `{ name, message }` if present).
    - Extend `handleAgentEvent()` so `vendor === "copilot"` with `permissionrequest` records a `"permission"` display event via `recordDisplayEvent(paths, agent, "permission", stringField(raw, "sessionId", "session_id"), undefined, now)`, matching Claude and Codex.
13. `src/resourceEvidence.ts`
    - Add `"copilot"` to `resourceEvidenceSchema.shape.vendor`.
    - Add `classifyCopilotFailure(fields: FailureFields): Classification` classifying explicit Copilot error diagnostics conservatively (without fabricating reset timestamps):
      - quota / AI credit / rate-limit phrases (`plan: 100% used`, `session limit reached`, `rate limit`, `quota`, `ai credit`) -> `"usage-window"` (`classConfidence: "reported"`, `resetsAt: null`)
      - billing / allowance / subscription errors -> `"billing"`
      - authentication / unauthorized / `401` / `copilot login` errors -> `"auth-account"`
      - context window / token limit errors -> `"context-overflow"`
      - server / network / 5xx errors -> `"transport"`
      - anything else -> `"unknown"`
14. `src/agentLifecycle.ts`
    - Add `"copilot"` to `ObservedFailure["vendor"]` and dispatch to `classifyCopilotFailure(fields)` in `recordFailure()`.
15. `src/shellGuard.ts`
    - Update `shellGuardResponse("copilot", reason)`: return `{}` when allowed, and `{ permissionDecision: "deny", permissionDecisionReason: reason }` (top-level per Copilot `preToolUse` spec) when denied.
    - Update `normalizeShellRequest("copilot", value, clone)`: parse `raw.toolArgs` whether it is a JSON string or an object (falling back to `raw.tool_input`), extract `command` (`command` or `cmd`), `cwd` (`toolArgs.cwd ?? raw.cwd ?? clone`), `sessionId` (`raw.sessionId ?? raw.session_id ?? null`), and `vendorVersion` (`raw.version ?? raw.cli_version ?? "unknown"`).

### Terminal delivery, status projection, final review, CLI, and docs

16. `src/terminal.ts`
    - Add `"copilot-turn-chrome"`, `"copilot-no-prompt"`, and `"copilot-composer-not-ready"` to `PromptBlockedReason`.
17. `src/tmux.ts`
    - Implement Copilot's screen recognizer and delivery adapter (measured against Copilot CLI `1.0.129`):
      - `copilotComposer(paneText)`: requires a closed `❯` box via `ruledComposer(paneText, "❯")` with 1–2 footer lines below the closing rule, no `dialogBelow(box.below)`, and a recognized Copilot footer (matching mode/control tokens such as `Interactive`, `Plan`, `Autopilot`, `Manual Approval`, `Allow All`, `open sidebar`, `/ commands`, `? help`, `@ files/sessions`). Anything unrecognized fails closed as `null`.
      - `copilotComposerEmpty(paneText)`: single row inside the closed box with empty `composerLineEmpty(row.raw, "copilot")` (only bare empty or SGR-2 dim placeholder counts as empty; normal owner draft text always returns `false`).
      - `copilotTurnChrome(paneText)`: checks live non-fenced, non-quoted rows above the composer box for active turn indicators (braille/status spinners, `inFlightStatusLine(..., "Thinking|Working|Running|Generating|Compacting|Retrying")`, or `esc to (?:cancel|interrupt)`).
      - Update `harnessPromptReadiness(paneText, "copilot")`:
        - Extend trust-dialog check to match Copilot's measured `"Confirm folder trust"` and `"Do you trust the files in this folder?"` -> `"trust-dialog"`.
        - If `copilotTurnChrome(paneText)` -> `"copilot-turn-chrome"`.
        - If `copilotComposer(paneText) === null` -> `"copilot-no-prompt"`.
        - Otherwise ready (`"vendor-prompt"`).
      - Update `paneHasBusyIndicator()` for `"copilot"` -> `copilotTurnChrome(paneText)`.
      - Update `idleScreenProblem()` for `"copilot"` -> requires `copilotComposerEmpty(text)` with no turn chrome and no dialog below.
      - Update `ownerPaneFacts()`:
        - Extend `title`, `selected`, and `controls` patterns to match Copilot's permission prompt (`Yes, and don't ask again`, `No, and tell Copilot what to do differently`, `↑/↓ to navigate · enter to select · esc to cancel`) and trust dialog (`Confirm folder trust` / `Do you trust the files in this folder?`) so `blocked-permission` fires accurately.
        - Extend `LIMIT_LINES` with Copilot's measured limit strings (`Plan: 100% used`, `You've hit the rate limit for this model.`, `You've hit your session rate limit.`, `You've reached your weekly rate limit.`, `You've hit your rate limit.`, `Session limit reached`) so `out-of-allowance` fires accurately.
      - Update `vimInsertPrelude()` / `resolveNudgeKeys()` for `"copilot"`: never send `Escape` (which cancels/interrupts or opens `/rewind` in Copilot); strip any stale `Escape` from configured keys; if `-- NORMAL --` is visible, use `["a"]` prelude; submit with `["Enter"]`.
      - Update `launchCommands()` to pass `--model <agent.model>` literally for `agent.id === "copilot"` (same branch as `opencode` and `grok`).
      - Update `nudge()`:
        - Use `wholePromptPending(copilotComposer(text)?.rows, actionPath, actionId, actionDigest)` for submit-only recovery so an owner draft quoting an action ID is never submitted.
        - Check `copilotComposerEmpty(text)` in `strictRefusal()` -> `"copilot-composer-not-ready"`.
        - Support `hookIdle()` drift tolerance only when a closed `❯` box is still visible with an empty composer, no turn chrome above, and no dialog below.
        - Include `"copilot"` in the pre-send recapture check (`claude`, `codex`, `muse`, `copilot`) so a late owner draft or permission prompt aborts before reserving a send.
18. `src/finalReview.ts`
    - Add `"copilot"` to `SESSION_REPORTING_SEATS` so Copilot can act as an independent final reviewer with restart session verification when eligible.
19. `src/runLoop.ts`
    - Add `DEFERRAL_RATIONALE` entries for `"copilot-turn-chrome"`, `"copilot-no-prompt"`, and `"copilot-composer-not-ready"`.
20. `src/cli.ts`
    - Add `["copilot", { executable: "copilot", update: false }]` to `agentExecutables` so fresh issue start skips `copilot update` and records the first non-empty line of `copilot --version` (`GitHub Copilot CLI 1.0.129.`) into `start.agentVersions`.
    - At fresh issue start, compute `agentModels` for the roster (`agent.model ?? (agent.id === "copilot" ? copilotConfiguredModel(home, io.env) : null)`), store `agentModels` in `start.json`, log each recorded model, and emit a concise note when `copilot` has no explicit `model` configured in `config.json` (reminding the owner to set `"model"` to avoid overlapping another agent's model family).
    - Update `coord --help` usage strings for `agent-event --vendor` and `git-guard --vendor` to include `copilot`.
21. `src/issueReport.ts`
    - Display recorded `start.agentModels` in `renderIssueReport()` when any agent has a recorded/configured model (clearly distinguishing requested `config.json` model from default/unset).
22. `README.md`
    - Mention GitHub Copilot CLI (`copilot`) as an opt-in agent alongside OpenCode and link to `docs/setup-workspace.md#github-copilot-cli`.
23. `docs/setup-workspace.md`
    - Add `### GitHub Copilot CLI` covering installation, `copilot login` & `--github-account` sign-in isolation, model configuration & recording, clone-only folder trust, scoped permissions & containment without `--allow-all`, `.claude/settings.json` hook collision handling, version recording / no auto-update, kill/relaunch behavior, and observed limits (including the live verification record table for macOS and Ubuntu 24.04).
    - Update `### Browser terminals` and `### macOS Terminal profiles` lists to include `Copilot 1`.

### Existing test files to extend

24. `test/state.test.ts`
25. `test/install.launchers.test.ts`
26. `test/install.configuration.test.ts`
27. `test/install.terminalProfiles.test.ts`
28. `test/install.setup.test.ts`
29. `test/install.uninstall.test.ts`
30. `test/agentHookSync.test.ts`
31. `test/agentEvent.test.ts`
32. `test/shellGuard.test.ts`
33. `test/doctor.test.ts`
34. `test/tmux.test.ts`
35. `test/ownerAttention.test.ts`
36. `test/cli.test.ts`
37. `test/machine.test.ts`
38. `test/issueReport.test.ts`

## Exact file list to be created

1. `templates/terminal-profiles/Copilot 1.terminal`
   - Bundled macOS Terminal.app XML plist profile for Copilot (18-point SF Mono, 80 columns, 70 rows, matching `templates/terminal-profiles/OpenCode 1.terminal` structure with the `"Copilot 1"` indigo/slate palette).
   - **Justification:** `src/terminalProfiles.ts` discovers bundled Apple Terminal profiles by filename `<name>.terminal` inside `templates/terminal-profiles/`; there is no shared multi-profile file. No new TypeScript source or test files are created.

## Reuse and Scope

This change stays strictly within adding `copilot` as an opt-in agent and reuses existing architecture, functions, helpers, and fixtures across every subsystem:

- **Launcher & shim pipeline (`scripts/lib/launcher.sh`, `src/setupWorkspace.ts`):** Reuses `launcher_environment()`, `launcher_vendor_command()`, `write_launcher()`, `write_git_wrapper()`, `resolveRealGit()`, `writeAgentLauncher()`, `writeGitWrapper()`, and `removeGitWrapper()` patterns. `githooks/post-merge` calls `write_launcher()` automatically and needs no edits. `write_gh_wrapper()` / `writeGhWrapper()` / `removeGhWrapper()` mirror the Git shim's marker-and-canonical-render safety contract.
- **Configuration, UI & themes (`src/state.ts`, `src/setupWorkspace.ts`, `src/xtermDaemon.ts`, `templates/xterm/client.js`, `src/terminalProfiles.ts`):** Reuses `agentConfigSchema.shape.model`, `settingGroups` (`model: "owner"` preserves model on reinstall), `agentOwnerUiDefaults()`, `themeNames`, `syncTerminalProfiles()`, and data-driven xterm tab/theme rendering (`src/xtermDaemon.ts` and `templates/xterm/client.js` require zero edits).
- **Hooks, shell guard & containment (`src/agentHookSync.ts`, `src/agentEvent.ts`, `src/shellGuard.ts`, `src/agentLifecycle.ts`, `src/resourceEvidence.ts`):** Reuses `AGENT_LIFECYCLE_HOOK_MARKER`, `renderAgentLifecycleHookCommand()`, `renderShellGuardHookCommand()`, `staticGitCalls()`, `guardShellRequest()`, `containmentPolicy()`, `recordContainmentProbe()`, `ingestContainmentProbe()`, `observeAgentLifecycleWithResult()`, `recordDisplayEvent()`, and `redactDiagnostic()`.
- **Trust & cleanup (`src/agentTrust.ts`, `src/install.ts`):** Reuses `syncAgentTrust()`, `atomicWriteJson()`, `trackedLookup()`, `clearCloneIdentity()`, `clearCloneGitHubCredential()`, `clearCloneExclude()`, `removeCloneHooks()`, and extracts a single `unwireAgentClone()` helper shared by `uninstallClaimed()` and agent removal during `install()`.
- **Terminal delivery & status (`src/tmux.ts`, `src/ownerAttention.ts`, `src/runLoop.ts`, `src/finalReview.ts`):** Reuses `ruledComposer()`, `composerLineEmpty()`, `dialogBelow()`, `inFlightStatusLine()`, `wholePromptPending()`, `TmuxController.nudge()`, `TmuxController.ensureSession()`, `ownerPaneFacts()`, `projectOwner()`, and `selectFinalReviewer()`. `src/ownerAttention.ts` already projects `working`, `idle`, `blocked-permission`, `out-of-allowance`, `gone`, and unknown from `ownerPaneFacts` + lifecycle/display events and requires zero edits.
- **Version & model recording (`src/cli.ts`, `src/issueReport.ts`):** Reuses `updateAgentVersions()` (`agentExecutables`), `startStateSchema`, and `renderIssueReport()`.
- **Test fixtures:** Reuses existing lightweight helpers (`test/support/installFixture.ts`, `useFakeGit()`, `fakeGit()`, `configuredWorkspace()`, `MockTmuxRunner` / fake `TmuxRunner` in `test/tmux.test.ts`, and isolated temp homes/PATHs) instead of creating unnecessary real Git remotes or new test files. Only the existing integration tests that verify real clone wiring use real Git clones.

Every file intended for change is listed in `## Exact File List to be changed or deleted` or `## Exact file list to be created`.

## Tests

Extend existing test files with the fewest focused, deterministic cases that fail before the change and pass after it (using minimal iterations and lightweight fixtures):

1. `test/state.test.ts` — Accept `copilot` with valid `model` and `"Copilot 1"` theme; reject blank/flag-prefixed/whitespace `model` on `copilot`; parse `agentModels` in `startStateSchema`.
2. `test/install.configuration.test.ts` — Verify `DEFAULT_AGENTS` is unchanged (does not include `copilot`), `copilot` gets `delivery: "both"`, `harnessProcess: "copilot"`, `nudgePrelude: []`, `nudgeSubmit: ["Enter"]`, `terminalProfile: "Copilot 1"`, and reinstall preserves `agents[].model`.
3. `test/install.launchers.test.ts` — Stub `copilot`, `git`, and `gh` binaries in a temp PATH to verify `start-copilot.sh`:
   - Resolves `copilot` from `$HOME/.local/bin`, sets `COPILOT_AUTO_UPDATE=false`, passes `--no-auto-update`, unsets `COPILOT_ALLOW_ALL`, and never passes `--allow-all`/`--allow-all-tools`/`--allow-all-paths`/`--allow-all-urls`.
   - In issue mode, passes exact `--add-dir` grants, scoped `--allow-tool` (`read`, clone/drop/responses `write`, `shell`), and `--deny-tool` (`action.md`/`protocol.md` parent `*`, `inputs/**`, `worktrees/**`), escaping glob metacharacters in paths; in manual mode, passes none of the issue grants.
   - Passes `--model <id>` literally (including special characters) without shell evaluation; rejects unexpected extra args.
   - With `coord.githubAccount` set, verifies the account then unsets `GH_TOKEN`/`GITHUB_TOKEN` before `exec copilot` (preserving an explicit `COPILOT_GITHUB_TOKEN`), while `.coord/bin/gh` injects the workspace account token for `gh issue` and does not inject it for `gh auth`.
   - Verifies `/.github/copilot/settings.local.json` is in `DEFAULT_CLONE_IGNORES`, `.gitignore`, and `templates/product/gitignore.coordination.block`.
4. `test/install.terminalProfiles.test.ts` — Verify `templates/terminal-profiles/Copilot 1.terminal` is valid plist XML with name `Copilot 1` and is discovered/imported by `syncTerminalProfiles()` (and `test/verify-config.test.ts` automatically verifies `themes.json` matches `themeNames`).
5. `test/install.setup.test.ts` — Verify `syncAgentTrust()` for `copilot` parses JSONC `//` comments in `$COPILOT_HOME/config.json`, adds **only** the canonical clone path (never the parent directory) to `trustedFolders`, preserves comments and unrelated keys, is idempotent on repeat install, and records `coord.copilotTrustedFolder` only when coord added it.
6. `test/install.uninstall.test.ts` — Verify both `uninstall()` and re-running `install()` with `copilot` removed from `--agents`:
   - Remove coord's Copilot hooks, coord-added `editorMode: "normal"`, coord-added `trustedFolders` entry, `.coord/bin/gh`, `.coord/bin/git`, `start-copilot.sh`, git hooks, exclude block, and clone config.
   - Preserve owner-added settings/hooks in `.github/copilot/settings.local.json`, pre-existing owner `trustedFolders` entries in `$COPILOT_HOME/config.json`, foreign/edited wrappers, and the clone directory itself.
7. `test/agentHookSync.test.ts` — Verify:
   - Syncing/inspecting/removing `.github/copilot/settings.local.json` installs all Copilot hooks (`sessionStart`, `sessionEnd`, `userPromptSubmitted`, `preToolUse` with `bash|powershell` matcher, `postToolUse`, `agentStop`, `errorOccurred`, `permissionRequest`) and managed `editorMode: "normal"`, preserving third-party entries.
   - When Git tracks `.claude/settings.json` (or `.claude/settings.local.json`) with a non-empty `hooks` object (or invalid JSON), sync skips installing coord's Copilot hooks (removing prior coord handlers if present) and warns, and inspect returns `tracked` so both never run together.
   - When Git tracks `.claude/settings.json` with no `hooks` key, coord's Copilot hooks still install normally.
   - `disableAllHooks: true` in `.claude/settings.json` or `.github/copilot/settings.json` is detected by `inspectAgentLifecycleHooks()`.
8. `test/agentEvent.test.ts` — Verify normalization of all Copilot camelCase events (`sessionStart`, `sessionEnd`, `userPromptSubmitted`, `preToolUse`, `postToolUse`, `agentStop`, `errorOccurred`), `permissionRequest` display event recording, quota/auth/billing classification, and session replacement after kill/relaunch (`sessionChanged` resets action to `ordered` and `freshSession: true`).
9. `test/shellGuard.test.ts` — Verify `normalizeShellRequest` and `guardShellRequest` for `"copilot"` with both JSON-string and object `toolArgs`, top-level `{"permissionDecision":"deny","permissionDecisionReason":"..."}` on blocked `git status --porcelain` / `git diff` / pinned `git show`, `{}` on allowed commands, and `containmentPolicy` + `recordContainmentProbe` corroboration.
10. `test/doctor.test.ts` — Verify `doctor()` for a `copilot` workspace reports:
    - Missing `copilot` binary (`DOCTOR_CODES.toolchain`) with install + login remediation.
    - Installed `copilot` with no saved login (`DOCTOR_CODES.toolchain`) with `copilot login` remediation, even when `GH_TOKEN` is set in `env`.
    - Clean pass when `copilot` is on PATH (or `$HOME/.local/bin`) and signed in via `$COPILOT_HOME/config.json` (`logged_in_users` / `last_logged_in_user`) or `COPILOT_GITHUB_TOKEN`.
11. `test/tmux.test.ts` — Using captured Copilot `1.0.129` pane fixtures:
    - Sends only when Copilot's closed `❯` composer is empty and idle (using plain `Enter`, never `Escape`).
    - Refuses on owner draft (`copilot-composer-not-ready`), folder-trust dialog (`trust-dialog`), permission prompt (`copilot-no-prompt`), busy turn chrome (`copilot-turn-chrome`), and unrecognized screen (`copilot-no-prompt`).
    - Performs submit-only recovery only when the exact current prompt is in the box, never submitting an owner draft mentioning an action ID.
    - Passes `--model <id>` literally on fresh start, manual mode, and dead-pane relaunch (`ensureSession`).
    - `ownerPaneFacts()` detects Copilot permission prompt, trust dialog, busy chrome, and usage-limit lines.
12. `test/ownerAttention.test.ts` — Verify `projectOwner()` produces `working`, `idle`, `blocked-permission` (from hook display event and from pane facts), `out-of-allowance` (from `errorOccurred` and from pane limit line), `gone` (dead pane), and unknown (`assigned`/`no data`) for `copilot`.
13. `test/cli.test.ts` — Verify `copilot` runs `--version` (recording `GitHub Copilot CLI 1.0.129.` without running `copilot update`), records `agentModels` in `start.json`, and prints the model note when unset.
14. `test/machine.test.ts` — Verify `selectFinalReviewer()` treats `copilot` as eligible when active and not the author.
15. `test/issueReport.test.ts` — Verify `renderIssueReport()` displays recorded `agentModels`.

**Live validation (owner/operator acceptance run on macOS and Ubuntu 24.04):**
- Run `coord onboard <test-repo> --agents codex,claude,copilot`, verify `coord doctor` fails cleanly when `copilot` is missing or signed out and passes after `copilot login`.
- Run a full consensus issue through PR creation, confirming: blocked `git status --porcelain` is refused by `preToolUse` (and `.coord/bin/git`), an owner draft and a permission prompt are never typed over, killing `copilot` mid-action reports `gone` and `coord attach` relaunches it to completion, and removing `copilot` / `coord uninstall` cleans up only coord-added state. Record exact versions and any host limits in `docs/setup-workspace.md`.

## Alternatives Rejected

1. **Passing `--allow-all` / `--yolo` or `--allow-all-paths` to Copilot:** Rejected because issue #338 explicitly requires containment without `--allow-all`, keeping Copilot's path and URL verification active and restricting built-in writes to the clone, own completion drop, and own responses directory.
2. **Writing Copilot hooks into `.claude/settings.local.json` or `.github/hooks/coord.json`:** Writing into `.claude/settings.local.json` would collide directly with Claude Code's settings file if a clone is inspected or shared; `.github/hooks/coord.json` cannot carry `editorMode: "normal"` and would require ignoring part of `.github/hooks/`. Using `.github/copilot/settings.local.json` matches Copilot's own `--local` repository settings path, holds both hooks and managed `editorMode: "normal"`, and needs only a single anchored ignore rule (`/.github/copilot/settings.local.json`).
3. **Setting `disableAllHooks: true` when a product tracks `.claude/settings.json`:** Tested on Copilot `1.0.129` — `disableAllHooks: true` disables **all** repository hooks including coord's own `.github/copilot/settings.local.json` and `.github/hooks/*.json`. Using Copilot's undocumented `disabledHooks` content-hash keys would be brittle across Copilot versions. Skipping coord's native hooks with a clear warning when tracked `.claude/settings*.json` defines hooks guarantees product Claude hooks and coord's own never both run, leaves tracked product files untouched, and keeps Git hooks + `.coord/bin/git` active.
4. **Exporting workspace `GH_TOKEN` into the `copilot` process:** Rejected because Copilot `1.0.129` gives `GH_TOKEN`/`GITHUB_TOKEN` precedence over `copilot login` credentials, breaking Copilot whenever the selected repository GitHub account has no Copilot license. Unsetting `GH_TOKEN`/`GITHUB_TOKEN` before `exec copilot` while routing `git` through `coord auth git-credential` and non-`auth` `gh` through `.coord/bin/gh` isolates both identities with zero tokens on disk.
5. **Trusting the parent folder of clones in `$COPILOT_HOME/config.json`:** Rejected because Copilot trusts all subfolders of a `trustedFolders` entry and issue #338 requires trusting only the agent's own clone.
6. **Pull-only delivery (like OpenCode):** Rejected because issue #338 explicitly requires automatic delivery when Copilot's prompt is empty and idle, with draft/permission/busy protection and hook-backed status/containment.
7. **Forcing `--sandbox` (MXC) by default:** Rejected for the default launch because Copilot's MXC sandbox requires macOS 15+ or Linux `bwrap`/`slirp4netns`/unprivileged user namespaces (often restricted on Ubuntu 24.04 via AppArmor `kernel.apparmor_restrict_unprivileged_userns`), and would break hosts without those prerequisites; owners can still opt in via Copilot settings, documented as a limit.

## Risks and Mitigations

- **Copilot TUI chrome drift across versions:** Copilot updates its footer, banner, or spinner wording over time. *Mitigation:* Pin no auto-updates during runs (`COPILOT_AUTO_UPDATE=false` + `--no-auto-update`), fail closed whenever the closed `❯` composer box or footer is unrecognized, allow bounded `hookIdle()` drift tolerance only when hooks prove idleness and the closed `❯` box has no dialog/busy chrome, and surface the exact refusal code + recorded `copilot` version via `warnHookIdleRefusal()`.
- **JSONC comments and concurrent writes in `$COPILOT_HOME/config.json`:** Copilot `1.0.129` writes `//` comment lines at the top of `config.json` and manages the file itself while running. *Mitigation:* Parse `config.json` with a comment-aware reader that preserves the header and unrelated keys, write atomically, only modify `trustedFolders` when the clone path is absent/present with coord's provenance receipt, and fail with an actionable manual-approval message if `config.json` is malformed.
- **Copilot reading `gh` auth as a fallback when not signed in via `copilot login`:** *Mitigation:* `.coord/bin/gh` skips injecting the workspace `GH_TOKEN` on `gh auth` subcommands, and `coord doctor` checks Copilot's own saved login (`$COPILOT_HOME/config.json` or `COPILOT_GITHUB_TOKEN`) rather than accepting `GH_TOKEN`/`GITHUB_TOKEN`.
- **Path glob characters in `--allow-tool="write(<path>/**)"`:** A clone or runtime path containing `[` or `?` or `*` would be parsed as a glob by Copilot. *Mitigation:* `launcher_copilot_glob_escape()` escapes glob metacharacters in every generated path rule, tested in `test/install.launchers.test.ts`.
- **Product tracking `.claude/settings.json` with hooks:** Native Copilot `preToolUse` and lifecycle hooks are intentionally skipped to prevent both hook sets from running together. *Mitigation:* Emit an explicit warning in `install`, `doctor`, and startup; keep Git hooks and `.coord/bin/git` active; report unverified native hook coverage honestly in `coord status`; document this limit in `docs/setup-workspace.md`.
- **Removing an agent from `--agents` on re-onboard:** Unwiring a dropped clone could disturb another workspace if paths overlapped. *Mitigation:* Only unwire a removed agent when its clone's `coord.workspaceConfig` matches this workspace's `configPath`, and never delete the clone directory or foreign/edited files.

## Conclusion

This plan integrates GitHub Copilot CLI (`copilot`) as a full opt-in participant while keeping `DEFAULT_AGENTS` unchanged and preserving all existing coordinator architecture. It settles all three design points from issue #338 — sign-in isolation from workspace `GH_TOKEN` via launcher unsetting plus `.coord/bin/gh`, owner-configurable and per-issue recorded `model`, and collision-safe handling of tracked `.claude/settings.json` hooks — alongside clone-only trust with provenance-tracked cleanup, scoped `--add-dir`/`--allow-tool`/`--deny-tool` permissions without `--allow-all`, `preToolUse` + Git shim containment, measured `1.0.129` TUI delivery/status/permission/draft/limit detection, `coord doctor` missing/signed-out diagnostics, version recording without auto-updates, Apple Terminal and xterm theming (`Copilot 1`), and focused tests extending the existing test suite.
