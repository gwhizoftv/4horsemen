# Issue 338 — Opt-in GitHub Copilot CLI

## Exact File List to be changed or deleted

- `src/setupWorkspace.ts`, `src/state.ts`, `src/install.ts` — Register the copilot label, foreground process, automatic delivery adapter, plain Enter and Copilot 1 profile. Preserve DEFAULT_AGENTS and existing owner choices on reinstall. Accept one literal model ID under agent.model. Give new seats a documented concrete default verified in the installed model list (proposed claude-sonnet-4.6), reject auto and require a concrete selection before issue launch. Warn about known model overlap and unknown peer choices without claiming independent vendors.
- `scripts/lib/launcher.sh`, `src/cli.ts`, `src/doctor.ts` — Generate start-copilot.sh using launcher_environment and the existing clone/account/PATH setup. Add Copilot to updateAgentVersions with updates disabled. Resolve the same binary and environment for doctor, version capture and launch. Set COPILOT_AUTO_UPDATE=false before any invocation, also pass --no-auto-update on launch, clear inherited permissive overrides including COPILOT_ALLOW_ALL and set COPILOT_DISABLE_LOGIN_SHELL_ENV=1 to preserve the shim. Pass the frozen model as quoted argv. Record the parsed version in start.agentVersions and model in start.agents, display both in issue diagnostics and reuse them on repair. Block an unavailable or changed binary/version on recovery with a remedy. Distinguish requested model from observed model and hold on visible mismatch.
- `src/agentHookSync.ts`, `src/agentEvent.ts`, `src/shellGuard.ts`, `src/productIgnore.ts`, `templates/product/gitignore.coordination.block` — Add a guard vendor, one clone-local .github/hooks/coord-copilot.json and its exact ignore rule. Wire inspection, sync, removal, command normalization and native denial as described below.
- `src/tmux.ts`, `src/terminal.ts`, `src/runLoop.ts`, `src/ownerAttention.ts`, `src/issueReport.ts`, `templates/xterm/themes.json` — Handle model forwarding, current pane recognition, gate reasons, owner status, version/model reporting and page colors. Keep existing tmux session and recovery paths.
- `README.md`, `docs/setup-workspace.md` — Document optional installation on both hosts, supported builds, authentication, trust, model selection, safety boundaries, prompts, recovery, removal and observed limitations.
- Extend `test/install.launchers.test.ts`, `test/install.terminalProfiles.test.ts`, `test/cli.test.ts`, `test/doctor.test.ts`, `test/agentHookSync.test.ts`, `test/shellGuard.test.ts`, `test/tmux.test.ts` and `test/ownerAttention.test.ts`. No deletions.

## Exact file list to be created

- `templates/terminal-profiles/Copilot 1.terminal` supplies the named Apple Terminal import required by the existing profile loader. Use the existing profile format with a distinct identity and colors matching the page. The generated launcher and managed hook belong to installed clones only.

## Reuse and Scope

Use AgentConfig, agentOwnerUiDefaults, hasTerminalDeliveryAdapter and normal onboarding, profile import, page tab generation and uninstall. Keep the current roster, action receipts, scheduler, recovery controls and final-review eligibility rules. No new dependency, polling service or lifecycle protocol.

**Sign-in and trust.** Require a dedicated owner-provided COPILOT_GITHUB_TOKEN for this integration, including when the workspace selects a GitHub account. Copilot 1.0.129 help gives this token priority over GH_TOKEN and GITHUB_TOKEN. Preserve the selected account for Git and gh. Never copy its token into the dedicated variable or fall back silently. Document how to supply a Copilot-enabled credential securely to the launch environment and refresh stale tmux environments. Doctor checks executable and version first, then missing credential and a bounded non-generating authenticated Copilot access check using that credential alone (verify the supported models endpoint against the target CLI identity before relying on it). Separate rejected login, missing entitlement, unavailable model and indeterminate network responses. Offer installation, token setup and retry instructions, redact all secrets and keep them out of argv, artifacts and logs. Explicitly document the token requirement even for stored-login users.

Tell the owner to review and approve only the resolved clone in interactive trust UI. The prompt-mode --trust-folder flag does not establish interactive trust. Verify the active hook via /env and the join probe. Use the existing per-issue paths for action/protocol and bound input reads, own completion and response writes and assigned worktrees. Check actual path and shell permissions on both hosts before enabling the seat. Do not add the runtime root, trust additional repositories implicitly via --add-dir, grant blanket shell access or use --allow-all. Keep read-only inputs read-only via scoped sandbox rules where supported, otherwise leave access approval interactive and withhold launch where required isolation cannot be enforced. Document the distinction between tool approval and OS isolation.

**Guard ownership.** Extend agentLifecycleHookPath, syncAgentLifecycleHooks, inspectAgentLifecycleHooks and removeAgentLifecycleHooks using the dedicated Grok file ownership checks. Before installing or launching, inspect effective Claude settings and Copilot hook sources for overlapping Claude hooks, disabled hooks, malformed files and duplicate guards. Refuse conflicting configurations with the exact source and owner remedy. Never rewrite product Claude settings or install a second Claude adapter. Refuse tracked, redirected or foreign destinations. Remove only an unchanged managed file on deselection or uninstall, preserving edits, sibling hooks and pre-existing directories. Validate again after branch preparation and on relaunch.

Use renderShellGuardHookCommand in a version 1 preToolUse command hook. Capture real bash payloads, normalize toolName, serialized or object toolArgs, cwd and session identity through normalizeShellRequest. Route through guardShellRequest and staticGitCalls with existing issue policy and evidence binding. Return permissionDecision deny and permissionDecisionReason through shellGuardResponse for prohibited calls and unreadable shell requests. Return neutral output for ordinary calls so permission checks still run. Verify native denial and shim resolution independently. Keep coverage unverified when evidence is missing.

**Delivery and status.** Capture sanitized ANSI pane tails and foreground names on both hosts before defining supported layouts. Extend the Muse-style composer path to require a live matching process, stable empty editable box, known footer and idle controls. Inspect every wrapped row, ignoring only proven styled placeholders. Reject scrollback, disabled input, drafts, overlays, trust/login, menus, permission, active turns, exhaustion and any ambiguous or truncated layout. Apply to initial delivery, retries and owner reminders. Recheck authority, pane and screen across waits and before each write. Send literal text without prelude, then Enter only after wholePromptPending proves the entire expected message with current action identity and digest. Never clear a draft, duplicate a pending message or submit after a changed screen. Keep uncertain sends held under existing receipt rules.

Use the same live evidence for page status. Prefer proven exit, current permission controls and explicit allowance errors over idle. Require active turn indicators for working and a recognized idle composer for idle. Ignore historical transcript strings, show unknown for missing evidence and invalidate stale observations when the pane changes. Keep ready receipts authoritative for progress. Reuse existing dead-pane repair to relaunch with frozen settings and resume the outstanding action.

## Tests

Use configuredWorkspace, generatedFiles and the OpenCode stub launcher pattern in install.launchers for opt-in generation, model persistence, token separation, update flags, scoped grants and removal. Extend install.terminalProfiles for matching profile/theme lookup. In cli use the existing fake runner to check unchanged defaults, explicit selection, no updater and frozen version/model. In doctor stub missing CLI, absent or rejected token and successful access without network calls.

In agentHookSync use one temporary clone for tracked ownership, conflict refusal, idempotent installation and preservation on removal. In shellGuard replay captured native inputs against the existing blocked-command cases plus a benign control and malformed shell input. In tmux reuse the fake tmux runner, ok and noopSleep with inline captures. Assert exact keys for idle and pending prompts, zero input for unsafe states and no Enter when a permission dialog or edit intervenes. Include a dead pane and repair with the original model. In ownerAttention check the same live evidence maps to the requested statuses and clears on replacement. These cases expose the baseline generic launcher, unsupported guard/model and missing Copilot gate. Use one transition per distinct failure.

Run the changed files in full during implementation.

- `pnpm test:fast test/doctor.test.ts test/shellGuard.test.ts test/tmux.test.ts test/ownerAttention.test.ts`
- `pnpm test:system test/install.launchers.test.ts test/install.terminalProfiles.test.ts test/cli.test.ts test/agentHookSync.test.ts`

For acceptance run one authorized live consensus issue each on macOS and Ubuntu 24.04 with codex, claude and copilot through PR creation. Record CLI build, model, trust and actual hook count, blocked Git refusal and shim evidence, scoped access, page status and untouched draft and permission screens during delivery attempts. Kill Copilot mid-action, verify gone, relaunch and finish that action. Check removal against original owner files. Record sanitized evidence and any missing host or credential as outstanding validation.

## Alternatives Rejected

Pull-only delivery misses automatic dispatch. Generic prompt matching can submit owner text. Sharing the workspace token assumes Copilot entitlement. Editing Claude settings risks losing product hooks. A separate event loop duplicates existing pane and receipt handling.

## Risks and Mitigations

Local 1.0.129 help establishes available options only. Verify authentication, sandbox enforcement, hook payloads and live layouts before declaring support. Fail closed on unsupported versions or uncertain screens. Terminal sampling cannot eliminate a simultaneous owner keystroke between observation and injection. Minimize that interval and stop on any intervening change. Document model switching and credential exposure to trusted child processes.

## Conclusion

Enable Copilot only by explicit selection. Require evidence from both platforms before claiming live acceptance and keep other agents' defaults and recovery behavior intact.
