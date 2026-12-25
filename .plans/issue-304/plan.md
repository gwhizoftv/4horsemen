# Issue 304 — Terminal and multiplexer adapter

The coordinator should be able to run with a different terminal implementation supplied in code. Today it constructs a concrete controller in both the CLI and run loop, probes tmux directly, and tears down sessions through separate paths. Route all of those decisions through one backend selection. Keep tmux with the existing optional macOS Terminal integration as the only shipped implementation. The issue reserves node-pty and xterm.js for a follow-up.

## Exact File List to be changed or deleted

- `src/tmux.ts` — implement the structural session contract, preserve existing exports and constructor, and house the CLI's default tmux liveness probe.
- `src/cli.ts` — select the backend for conflict detection, startup, manual mode, default loop construction and every teardown path. Keep launcher checks independent of that selection.
- `src/runLoop.ts` — consume the session contract for recovery, diagnostics, pane observations, reminders and nudges. Keep the existing injection and disable behavior.
- `src/wipeIssue.ts` — accept the selected issue teardown operation and call it in the existing finally block.
- `src/install.ts` — accept the selected synchronous workspace teardown operation in uninstall.
- `docs/repo-map.md` — update the “Harness surface” and “Agent launch, nudging, or readiness” rows to identify src/terminal.ts as the contract and default selection point and src/tmux.ts as the shipped implementation.
- `test/tmux.test.ts` — verify the relocated liveness probe with a recording process runner.
- `test/cli.test.ts` — exercise a substitute backend through real command dispatch.
- `test/runLoop.test.ts` — exercise delivery through a plain object implementing the contract.
- `test/wipeIssue.test.ts` — extend the existing wipe fixture to verify issue teardown delegation.
- `test/install.test.ts` — extend an existing uninstall scope case to verify synchronous workspace delegation.

No deletions.

## Exact file list to be created

- `src/terminal.ts` — define the session and backend contracts, document delivery guarantees and supply the default backend. This gives the CLI, run loop, wipe and uninstall a shared entry point without making them import one another or construct concrete controllers.

## Reuse and Scope

**Contract and default.** Define two small structural interfaces in the new module. A backend is selected per invocation. A session adapter is bound to a workspace and handles the operations used on a running issue or manual session. This distinction lets uninstall and conflict checks work even when there is no active issue or loop.

1. Define `TerminalAdapter` with the current signatures of `sessionName`, `preflight`, `startSession`, `stopSession`, `ensureSession`, `openOwnerAgentClients`, `target`, `inspectPane`, `capturePane`, `nudge` and `remind`. Keep `issueEnvironmentDiagnostic` and `agentPlacementDiagnostics` optional as in the startup guards. Targets are opaque strings returned to the same adapter. A capture is the visible pane text with styling preserved for the vendor checks. Callers never assemble targets, parse attach commands or send tmux argv.
2. Move the shared type definitions for `SessionKey`, `PaneState`, `TerminalLogDir`, `GrokLaunch`, `OpenOwnerAgentClientsResult`, `PromptBlockedReason`, `GateReason`, `NudgeOutcome`, `OwnerReminderOutcome` and `OwnerTerminalCloser` to the contract. Keep their existing unions, optional arguments and callback signatures. Have `src/tmux.ts` import and re-export these types from `src/terminal.ts` using type-only syntax so callers remain compatible and there is no runtime cycle. Have `TmuxController` implement the interface directly. Keep `TmuxRunner`, command results, TTY verification, clipboard handling, AppleScript and private controller methods out of the interface.
3. Define `TerminalBackend` with a side-effect-free `create({ namespace, terminalGroup })`, asynchronous `sessionExists(name, runner, cwd)`, asynchronous `detachIssue` and synchronous `detachAllOwnerUiSync`. The teardown requests carry workspace identity, agent IDs, dry-run and logger, plus either the issue/manual key and optional closer, or explicit issues and the include-manual flag. Reuse `DetachIssueResult`. Keep the tmux runner, list and kill overrides within the current teardown implementation.
4. Supply a typed `defaultTerminalBackend`. Pass namespace and terminal group to the second and sixth `TmuxController` constructor parameters, preserving all other defaults. Delegate teardown to `detachIssue` and `detachAllOwnerUiSync` in `src/detachIssue.ts`, translating namespace to the legacy option name. These functions already own tmux discovery, title matching, close-before-kill ordering, exit recording on issue detach and synchronous uninstall. Leave their code and low-level tests intact.
5. Put the original CLI probe in a `tmuxSessionExists(name, runner, cwd)` helper in `src/tmux.ts`. Import `ProcessRunner` as a type. Require the supplied runner, pass it `["tmux", "has-session", "-t", name]` with the supplied cwd, return true only for exit code zero and propagate runner errors. The default backend's wrapper returns false under Vitest before invoking this helper. This guard never suppresses an injected backend or explicit probe. Test the helper directly with a recording runner.
6. Re-export `resolveAgentLauncher`, `renderNudgeText`, `harnessPromptReadiness`, `paneActivityDigest` and `paneHasBusyIndicator` through the terminal entry point. Preserve their existing implementations and avoid moving or duplicating the interdependent vendor parsers. Importing the default backend must start no processes.

**Delivery guarantees.** Document the following on `TerminalAdapter` in `src/terminal.ts`. Preserve the current mode-specific rules in `docs/readiness-policy.md` and the existing outcome types.

- For automatic `nudge`, check pane liveness, scrollback/copy mode, enabled input, expected foreground process, vendor prompt readiness and composer contents before typing. Respect the vendor's draft protection, submit-only recovery and key selection. Keep pre-send checks at their current batch or key boundaries, including Antigravity recapture and Grok's exact message check before Enter. Recheck authority across waits and before further writes. Call `reserveSend` once immediately before the first write. Refusals before typing cost nothing. For partial delivery, preserve the mid-send result or exception so the loop can retain the reservation and record delivery uncertainty pending reconciliation.
- For explicit `remind`, check liveness and authority, recheck across waits before any remaining input and call `onBegin` immediately before the first message write. Never charge automatic credit. Grok and its saved Cursor alias keep the full per-key foreground, scrollback, input, prompt and composer gates for both modes. Other explicit reminders exit scrollback and deliberately bypass the automatic foreground, prompt and composer vetoes. Capture only guides key selection. Report failure before sending and uncertainty after a partial send. A completed owner submission stays sent if completion races the return. Terminal delivery alone never proves vendor acknowledgement.
- Before enabling automatic delivery on another backend, extract and share the vendor rules from `src/tmux.ts` so there is one implementation of prompt, composer and key safety. Defer that extraction until the second transport exists. Keep `injectionGate`, `grokRefusal`, `deliverGrok` and `typeAndSubmit` intact here, including the single timed batches for Claude, Codex and Muse and the separate sends for Antigravity and Grok.

**Wiring.** Resolve `CliDependencies.terminalBackend` once in `runCli`, defaulting to the shipped backend. Reuse `workspaceUiIdentity`, `issueRuntimePaths` and `workspaceTerminalGroup`. Translate the legacy `tmuxNamespace` field at this boundary and retain the separate title group even for flat roots. Leave `CliDependencies.terminal` for interactive owner I/O. Preserve explicit `sessionExists`, `manualUi`, `startEffects`, `makeRunLoop` and profile host overrides, including explicit null and the existing no-op startup when only a custom loop is supplied.

- Call `resolveAgentLauncher` directly on the issue roster in `startIssue` after the manual conflict check and on configured agents in manual mode before workspace checks. Retain the relative-path, containment, symlink, executable and Grok launcher checks even when the backend is injected. Preserve the controller's additional preflight and launch-time rechecks. Leave install, onboard and doctor on their existing `TerminalProfileHost` injection, null, opt-out and platform defaults.
- Use the selected adapter's names for manual/automated exclusion, nested and legacy lookups, leftover checks and manual reporting. In the absence of an explicit probe, call the selected backend with the name, CLI process runner and `io.cwd`. Preserve confirmation and clone readiness gates.
- Keep mirror initialization in `defaultStartEffects`. Start with the current issue, roster, per-agent terminal log callback and Grok paths, open owner clients and capture the same adapter for stop cleanup. Preserve the durable-start versus initial-tick failure boundary. Manual mode still runs preflight, ensures the manual session and opens only missing clients. Keep all four open outcomes and manual attach fallback commands. Avoid naming tmux in generic runtime summaries for a substituted backend. Keep default help and actionable recovery messages accurate.
- Pass the selected workspace adapter to every default `CoordinatorRunLoop` via a new `terminal` dependency. Direct construction resolves explicit terminal first, then the existing `tmux` dependency retyped to the interface, then the default factory with the supplied paths. Test for undefined at both steps so null disables terminal effects. Use that one adapter throughout the loop. Preserve `restoreTerminals` roster checks, authority callbacks, log paths, Grok repair preparation, only-missing attach, advisory diagnostics, observation cadence, watchdog evidence, resend options and owner delivery semantics.
- Route manual, explicit numeric, confirmed leftover and completed-issue detach through the selected backend, including the post-completion deferral. Pass its teardown capabilities into `WipeIssueOptions` and `UninstallOptions` as narrow picks of the backend with the same default for standalone callers. Preserve the wipe closer override, error paths and result fields. Keep uninstall synchronous before config deletion.

Keep selection injectable until another implementation exists. No platform switch, config or saved-state change, new package, shell launcher edits, server, browser UI, protocol change or version bump. Keep the existing terminal tests, including `fakeOwnerServer`, `ownerViews`, the vendor pane fixtures, teardown runner/closer fakes and profile-host fakes.

## Tests

1. In `test/cli.test.ts`, reuse `setup` and `successfulStartGit` with a typed in-memory backend using distinctive session names. Seed a paused issue with the existing attach fixture's `fakeLoop` setup. For subsequent commands omit the loop, UI and probe overrides. A reported live issue must block manual launch. Once absent, assert the workspace identity, preflight, manual ensure, only-missing open and reported name or fallback commands. Exercise attach through the default loop with no live manual conflict, then numeric dry-run detach. Verify numeric recovery and the scoped detach request reach the same backend. Guard against live tmux with fail-fast spies on controller preflight and ensure, restored in teardown. Baseline ignores the backend and cannot observe the fake conflict or dispatch.
2. In `test/runLoop.test.ts`, use `safetyFixture("codex")` and its `makeLoop` with a plain typed adapter overriding the fixture's legacy controller. Exercise restore, one initial nudge, then a requested reminder for the outstanding action. Verify the restore callbacks and log directory, current ID and digest, one reservation before sending, no automatic credit charged for the reminder, and zero fixture tmux sends. The fake invokes the provided authority, reserve and begin callbacks. Baseline uses the legacy controller instead. Existing null, mid-send, hold, recovery and diagnostic cases remain regression coverage.
3. Extend the issue 9 wipe case in `test/wipeIssue.test.ts` with a recording async detach returning distinctive session and title values. Assert issue, group, clone IDs, explicit null closer and propagated results. Extend the sole flat workspace wipe-runtime case in `test/install.test.ts` via `product`, `installOnce` and `uninstallOnce` with a recording synchronous detach. Assert config still exists at the call, namespace is null, group is preserved, issues contain only 1 and manual cleanup is included. Baseline bypasses both injected operations.
4. In `test/tmux.test.ts`, exercise the new `tmuxSessionExists` directly with a recording `ProcessRunner`. Assert exact argv `["tmux", "has-session", "-t", name]`, the forwarded cwd and true for exit code 0 versus false for nonzero. In the same case confirm that the default wrapper under Vitest reports absent without calling the runner. Keep Vitest enabled throughout. The baseline has only an inline CLI probe hidden by the guard.

Retain the existing launcher rejection, vendor prompt and exact-key tests, Grok mid-send refusal, explicit reminder bypass, owner-completion race and crashed-reservation cases. Inspect both repository map rows against the implemented exports.

Run focused checks during implementation with `pnpm exec vitest run --config vitest.config.ts test/runLoop.test.ts test/tmux.test.ts test/detachIssue.test.ts` and `pnpm exec vitest run --config vitest.system.config.ts test/cli.test.ts test/wipeIssue.test.ts test/install.test.ts`. Use `pnpm typecheck` for interface conformance. Leave mandatory product checks to the configured hook and coordinator, including the final `pnpm check` at the approved pin. This plan submission requires only evidence validation.

## Alternatives Rejected

Wrapping a command runner would require a future PTY backend to emulate tmux commands, linked sessions and Terminal window scripts. Subclassing the concrete controller would couple substitutes to private state. Extracting a shared input transport now would change the code that implements timing and per-key safety before the second transport is available to exercise it. A user-facing selector has only one working choice today.

## Risks and Mitigations

- A missed probe or teardown could affect another workspace. Check all coordinator call sites for direct controller construction, raw tmux probes and direct concrete teardown calls. The only concrete paths should be the backend composition and its existing implementation modules. Preserve flat versus nested naming, exact manual scope, dry runs and Vitest protections.
- A backend can outlive an individual CLI command. Require stable workspace/session identities and discovery on later invocations. Keep no global mutable backend or process-local session registry. Preserve the current separation of launch, recovery, detach and synchronous uninstall.
- A send racing completion can corrupt delivery accounting. Keep the authority checks across waits, the reservation immediately before the first write, uncertain results after a partial send, and the distinction between injection and vendor acknowledgement. Leave scheduling, locks, retry budgets and the verified tmux key sequences unchanged.

## Conclusion

The coordinator can select a different terminal implementation through one dependency for the full lifecycle. Existing users retain tmux sessions, macOS owner windows and manual attach on unsupported hosts. A future node-pty and xterm.js implementation can supply the same operations without changing workflow decisions.

## Review Dispositions

This revision builds on selected plan `d3b6fec51b904d6a7a4403a61327c9a72ecdd665` and the three ballots published at `c71fe324043925fbbcdb038520e7fd710f79961f`.

**Claude review** `3d5f0e60ab21d128ee831435fb18e3e21c556994`

- C1 and [ballot:claude#1] are incorporated in Delivery guarantees. Document safety and partial-send accounting on the interface and require shared vendor rules before another backend enables automatic typing. Defer the review's immediate extraction as allowed by the ballot. The current implementation is the only transport and already has exact-key and per-key refusal coverage. Preserve the explicit owner exceptions tested by the reminder bypass and completion-race cases. Applying every automatic veto or reservation to all reminders would break those cases.
- C2, [ballot:claude#3] and [ballot:codex#1] are incorporated in Contract and default and Wiring. Remove backend launcher validation. Re-export the existing helper and keep both early CLI calls unconditional, backed by the existing launcher rejection tests.
- C2 and [ballot:claude#4] are incorporated in Wiring. Remove the profile provider from the contract and leave profile setup and diagnostics unchanged. The install module changes only for uninstall.
- C3, [ballot:claude#2] and [ballot:codex#2] are incorporated in the changed-file list, probe design and Tests item 4. Test the actual command, runner, cwd and exit mapping below the default no-host guard.
- The repository map recommendation and [ballot:claude#5] are incorporated in the changed-file list and documentation check. Both requested rows identify the contract, selection point and shipped implementation.

**Codex review** `0ff27ce7e8816822fa13fff277d9c588ad39e481`

No blocking finding on the selected plan. The delivery reuse concern is incorporated in Delivery guarantees. The scope and probe concerns raised for alternatives are covered by backend-owned scoped teardown, the forwarded CLI runner and tests 1, 3 and 4. The file lists name every intended edit.

**Grok review** `ce49d734e78e086a9bf293e2a09551cc7fe261c6`

No blocking finding or ballot change for the selected plan. Retain the single backend selection, substitute tests and existing vendor helpers. The bypass and timing risks identified in the other plans are covered by command dispatch, wipe and uninstall tests and by leaving the current split sends and timed batches intact.
