# Issue 317 plan: browser owner UI for macOS and Linux

## Exact File List to be changed or deleted

- `src/state.ts`
- `src/setupWorkspace.ts`
- `src/paths.ts`
- `src/cli.ts`
- `src/terminal.ts`
- `src/runLoop.ts`
- `src/detachIssue.ts`
- `src/wipeIssue.ts`
- `src/doctor.ts`
- `src/install.ts`
- `package.json`
- `pnpm-lock.yaml`
- `config.example.json`
- `README.md`
- `docs/coord-driver.md`
- `docs/setup-workspace.md`
- `docs/repo-map.md`
- `test/state.test.ts`
- `test/cli.test.ts`
- `test/doctor.test.ts`
- `test/tmux.test.ts`
- `test/detachIssue.test.ts`
- `test/install.terminalProfiles.test.ts`
- `test/onboard.test.ts`
- `test/runLoop.runner.test.ts`

No files are deleted. src/tmux.ts stays unchanged: TmuxController already accepts an injected opener, closer, title probe, and clipboard command.

## Exact file list to be created

- `src/ownerUi.ts`
- `src/xtermOwnerUi.ts`
- `src/xtermDaemon.ts`
- `src/xtermAttention.ts`
- `src/xtermThemes.ts`
- `templates/xterm/`
- `templates/xterm-themes/`
- `test/xtermDaemon.test.ts`
- `test/xtermAttention.test.ts`

`templates/xterm/` holds the page, script, and stylesheet. `templates/xterm-themes/` holds one JSON theme per existing profile name, with slug filenames so no approved path contains a space.

## Reuse and Scope

Keep the tmux backend, agent launch, nudge delivery, pane capture, composer checks, and linked-session verification. Replace only the owner-view opener, closer, and probe injected into `TmuxController`.

Reuse these existing pieces:

- `TmuxController`, `OwnerTerminalOpener`, `OwnerTerminalCloser`, `OwnerTerminalTitleProbe`, `openOwnerAgentClients`, `agentAttachLaunches`, `agentClientAttachCommand`, `agentClientManualCommand`, `ownerTerminalWindowTitle`, `defaultClipboardCommand`, `resolveTerminalProfile`, `inspectPane`, `capturePane`, `harnessPromptReadiness`, and `paneHasBusyIndicator` in `src/tmux.ts`
- `TerminalAdapter`, `TerminalBackend`, `defaultTerminalBackend`, and `terminalWorkspace` in `src/terminal.ts`
- `coordinatorConfigSchema`, `agentConfigSchema`, `startStateSchema`, `readCursorsState`, `readStartState`, and `readAgentLifecycle` for frozen issue evidence
- `containedPath`, `assertNoSymlink`, and `issueRuntimePaths` in `src/paths.ts`
- `buildWorkspaceConfig` and `agentOwnerUiDefaults` in `src/setupWorkspace.ts`
- `defaultTerminalProfileHost` and `syncTerminalProfiles` in `src/terminalProfiles.ts`
- `doctor`, `DOCTOR_CODES`, and doctor warnings in `src/doctor.ts`
- `detachIssue` and `detachAllOwnerUiSync` in `src/detachIssue.ts`
- install step 1 preflight in `src/install.ts`, which already runs before clones are wired
- existing fixtures in `test/support/installFixture.ts`, `test/support/workspaceFixture.ts`, and `test/support/runLoopFixture.ts`

New files and why each is required:

- `src/ownerUi.ts` resolves `terminal | xterm | none` from the CLI override, workspace config, and platform default, and records the xterm runtime paths. Config parsing stays in `src/state.ts`; this module is the single selection rule used by start, attach, manual, onboard, doctor, and detach.
- `src/xtermOwnerUi.ts` implements the opener, closer, and probe. The opener starts or recovers the daemon, asks it to spawn one `node-pty` running the existing tmux attach command, and returns that PTY TTY so `openOwnerAgentClients` can keep its current client verification.
- `src/xtermDaemon.ts` is the per-runtime process: bind `127.0.0.1` only, serve the page, authenticate every HTTP and WebSocket request with the runtime token, spawn one PTY per agent view, and publish attention snapshots. It is a separate process so it can survive coordinator exits.
- `src/xtermAttention.ts` maps coordinator evidence and the existing pane classifiers onto `working`, `idle`, `needs-decision`, `blocked-permission`, `out-of-allowance`, `gone`, and `unknown`. The page does not classify panes itself.
- `src/xtermThemes.ts` loads bundled theme JSON and resolves global plus per-agent font, size, and theme. `.terminal` files are never parsed.
- `templates/xterm/` is the browser UI: one tab per agent, independent terminals, attention chips, header count, in-page banner, opt-in notifications, and click-to-focus.
- `templates/xterm-themes/` supplies appearance keyed by the existing profile names (`Claude 1`, `Codex 1`, `Grok 1`, `Basic`, and the other current defaults).
- `test/xtermDaemon.test.ts` covers bind address, token refusal, PTY isolation, resize, and stale-daemon recovery without opening a real owner browser.
- `test/xtermAttention.test.ts` covers the evidence-first mapping, including a pending owner question over an idle pane and unavailable quota evidence rendering as `unknown`.

Dependencies to add in `package.json`: `@xterm/xterm`, `@xterm/addon-fit`, `node-pty`, and `ws`. No other new runtime dependency.

Owner UI selection:

- Config field `ownerUi` is optional and strict: `terminal`, `xterm`, or `none`.
- CLI `--owner-ui` is accepted on `coord <issue>`, `start`, `attach`, `manual`, and `onboard`.
- Default remains `terminal` on macOS. Other Unix platforms default to `xterm`. `none` prints the existing manual tmux attach commands.
- Start freezes the resolved `ownerUi` in start.json so resume and attach keep the issue UI. Attach may still override for that command.
- `buildWorkspaceConfig` writes the selected `ownerUi` and preserves a saved value on reinstall unless onboard/install received an override.
- Optional workspace `xterm.fontFamily`, `xterm.fontSize`, and `xterm.theme`, plus optional per-agent `xtermFontFamily`, `xtermFontSize`, and `xtermTheme`. Theme defaults to the agent's `terminalProfile` name.

Lifecycle:

- `terminalBackendFor(ownerUi)` in `src/terminal.ts` builds `TmuxController` with the matching opener, closer, probe, and clipboard command. `xterm` and `none` pass a null clipboard command so `pbcopy` is not configured. `terminal` keeps today's Darwin host functions.
- `none` keeps a null opener, which already returns `unsupported` and the manual attach commands.
- Start and attach start the daemon lazily, write a pidfile and a 0600 token file under the coord runtime, and open the page with `open` on macOS or `xdg-open` on Linux. Normal coord logs print the local URL and never the token.
- If the daemon, `node-pty`, or browser open fails, start and attach fall back to the same manual-attach report used when Terminal open fails today. Agents stay in tmux.
- A live pidfile whose process is gone or whose health check fails is treated as stale and replaced on next use.
- Closing the browser drops that page's viewers only. The daemon may keep the PTYs so a reload reattaches to the same linked tmux sessions. `coord detach` closes the views and their PTYs, then kills the issue tmux sessions as today.
- Several viewers may attach at once. `onlyMissing` continues to use live tmux clients, so a Terminal tab and a browser tab do not steal each other's session.

Attention, derived in this order:

1. Dead pane or `harness-gone` hold: `gone`.
2. Non-null `ownerQuestion`: `needs-decision`, even if the pane looks idle. The chip clears only when the question clears.
3. `vendor-wait` hold, `claude-usage-wait`, or confirmed usage/billing exhaustion: `out-of-allowance`.
4. Quota or lifecycle evidence required for that agent but unreadable: `unknown`.
5. `harnessPromptReadiness` reason `trust-dialog`: `blocked-permission`.
6. Else existing pane classification: busy/turn chrome is `working`, ready prompt is `idle`, capture failure or any unmapped not-ready reason is `unknown`.

The page updates chips, title, and favicon without requiring the tab to be focused. Notifications are opt-in, fire only on transition into an attention state, and never repeat for the same state. An in-page banner is always shown. Clicking an attention entry focuses that agent's terminal. Viewing a tab does not clear a chip. Owner keystrokes go to that agent's PTY only; existing composer and `ownerTyping` checks still see typed text, so a nudge cannot overwrite a half-written owner input.

Install and doctor:

- When the resolved UI is `xterm`, install/onboard preflight checks `node-pty` load and daemon bind capability before any clone is wired.
- `coord doctor` reports the same availability as warnings, so a missing native module does not fail onboard by itself. Start then uses the manual-attach fallback.
- When `ownerUi` is `xterm`, skip Terminal profile sync and do not run `osascript`, `defaults`, `plutil`, or `pbcopy`.

Out of scope, matching the issue: replacing tmux, remote hosting, TLS, multi-user auth, native Windows, and any change to workflow, nudges, or pane-capture semantics.

## Tests

Focused tests that fail on the baseline and pass after the change:

- In `test/state.test.ts`, accept `ownerUi` values `terminal`, `xterm`, and `none`, reject any other value, and keep an omitted field valid. Freeze `ownerUi` on a new start.json and still parse an older start document that lacks the field.
- In `test/cli.test.ts`, `--owner-ui xterm` on start, attach, manual, and onboard selects the xterm backend; a daemon or browser failure prints the existing manual attach commands and does not stop agents; help lists the new flag. Assert logs never contain the runtime token.
- In `test/xtermDaemon.test.ts`, the daemon listens only on 127.0.0.1, refuses HTTP and WebSocket requests without the token, writes the token file as 0600, returns a distinct PTY TTY per agent, delivers typed bytes only to that agent's PTY, applies resize to that PTY, and replaces a stale pidfile on next start.
- In `test/xtermAttention.test.ts`, a pending `ownerQuestion` yields `needs-decision` over an idle pane; unreadable quota evidence yields `unknown`; `trust-dialog` yields `blocked-permission`; `claude-usage-wait` yields `out-of-allowance`; a dead pane yields `gone`; a ready prompt yields `idle`; turn chrome yields `working`. Clearing the underlying evidence clears the chip; focusing the tab does not.
- In `test/tmux.test.ts`, inject the xterm opener and keep the existing TTY-to-linked-session verification. With a null opener, the result stays `unsupported` plus manual commands. With a null clipboard command, session setup does not install a `pbcopy` copy-command.
- In `test/detachIssue.test.ts`, xterm detach closes daemon views and PTYs before killing tmux sessions, and dry-run changes nothing.
- In `test/doctor.test.ts`, missing `node-pty` or an unusable daemon bind is a warning, exit code stays 0 when no other finding exists, and the warning text names the manual-attach fallback.
- In `test/onboard.test.ts` and `test/install.terminalProfiles.test.ts`, `--owner-ui xterm` writes `ownerUi: xterm`, skips Terminal profile sync, and runs the availability check before clone wiring.
- In `test/runLoop.runner.test.ts`, restore still reopens only missing views and still reports the manual-attach fallback when the owner UI cannot open.

During implementation run the focused files with pnpm exec vitest run, then pnpm check:fast. The coordinator gate remains pnpm check. This plan publishes coordination evidence only, so no product suite is required for the plan commit.

## Alternatives Rejected

- Replacing tmux with `node-pty`-spawned agent sessions. The issue keeps tmux and replaces only the owner-view layer.
- Keeping Apple Terminal as the only automatic UI and documenting Linux attach commands. That leaves Linux without the requested owner UI and leaves background-tab attention unsolved on every platform.
- Embedding the HTTP server in the coordinator process. The daemon must survive coord exits while agents remain in tmux.
- Binding a public interface or adding TLS and multi-user auth. The issue is a local browser on the machine coord runs on.
- Parsing Apple Terminal profile files for xterm colors. Appearance comes from config and bundled theme JSON keyed by profile name.
- A second pane classifier in the browser. Attention must reuse coordinator evidence and the existing readiness helpers.
- Making missing `node-pty` a doctor finding with a new exit class. Onboard records the workspace only when doctor exits 0; a finding would block Linux setup even though the issue requires a manual-attach fallback.
- Defaulting macOS to `xterm`. The issue keeps `terminal` as the macOS default.

## Risks and Mitigations

- `node-pty` is a native module and may fail to load. Doctor warns, start/attach fall back to printed tmux attach commands, and agents continue in tmux.
- A token leak would let a local process attach. Bind loopback only, store the token as 0600, refuse unauthenticated connections, and keep the token out of normal logs.
- A stale daemon could point at a dead port or an old token. Health-check the pidfile on each start/attach and replace a stale daemon before opening views.
- Browser reload could spawn duplicate tmux clients. Reuse a live PTY for that agent when the daemon still holds it; otherwise attach to the same linked session and let existing client verification confirm the TTY.
- Attention could hide a stuck agent if the page guessed. Unavailable evidence is `unknown`; coordinator records win over pane appearance; chips clear only when the underlying state clears.
- Clipboard or profile helpers could still run under `xterm`. Construct that backend with a null clipboard command and skip Terminal profile sync.
- File-map extraction ignores space-named paths. Theme files use slug names under the approved `templates/xterm-themes/` directory.
- Native module install can make tests host-dependent. Daemon tests inject a fake PTY spawner by default; a real `node-pty` case runs only when the module loads.

## Conclusion

Issue 317 adds an owner UI choice and a local xterm.js daemon so coord can open agent views on Linux and in a browser on macOS, while tmux, nudges, and pane capture stay as they are. The plan names every file to change or create, reuses the existing opener/closer/probe seam, and limits tests to the selection, daemon, attention, fallback, and teardown behaviors the issue requires.
