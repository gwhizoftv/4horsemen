# Plan: terminal/multiplexer adapter layer (issue 304)

## Summary

Today one class, `TmuxController`, does two jobs. It drives tmux and Terminal.app,
and it holds the vendor delivery policy: readiness gates, Grok/Codex/Muse composer
checks, key choice and authority rechecks. The run loop and CLI name that class
directly, and two places outside it spawn tmux themselves.

This change splits the class at the point where a second backend would differ:

- An abstract `TerminalController` holds the shared delivery policy and declares
  the operations each backend must supply.
- `TmuxController` extends it. It keeps its constructor and sends the same tmux
  commands in the same order.
- One factory, `createTerminalController`, picks the backend. It is the only
  production code that constructs a `TmuxController`.

There is no user-visible behaviour change. No node-pty or xterm.js code, dependency
or setting is added; the issue assigns that implementation to a later issue.

## Exact File List to be changed or deleted

No file is deleted.

- `src/tmux.ts`
  - Move out the backend-neutral code listed under the new terminal file below.
    Re-export that file so every existing import and test keeps working.
  - Declare `TmuxController extends TerminalController`. Constructor parameters,
    their order and their defaults do not change.
  - Implement `sendInput` by mapping each input step to today's arguments: a key to
    `send-keys -t`, text to `send-keys -l -t`, a wait to a blocking `run-shell sleep`.
    Join the steps with the existing `joinCommands` into one tmux invocation.
  - Implement `leaveScrollback` with today's `send-keys -X cancel`.
  - Add `sessionExists`, using the same `has-session -t <name>` arguments the CLI
    uses now.
  - Add `listSessionNamesSync` and `killSessionSync`, moved unchanged from the
    detach module, where uninstall uses them.
  - Make the existing `ownerTerminalCloser` constructor property readable by callers.
- `src/runLoop.ts`
  - Type the dependency and field as `TerminalController | null` and get the default
    from the factory.
  - Keep the dependency name `tmux`. Renaming it would touch dozens of test call
    sites without changing behaviour.
- `src/cli.ts`
  - Use the factory in `defaultStartEffects`, `defaultManualUi` and `sessionName`.
  - Replace the default inline `tmux has-session` probe with `sessionExists`. The
    Vitest default and the injected override stay as they are.
- `src/detachIssue.ts`
  - Use the factory in `detachIssue` and `detachAllOwnerUiSync`.
  - Take the window closer and the synchronous list/kill defaults from the controller.
  - Delete `resolveTerminalCloser`: the controller's own default already returns the
    same closer on macOS, and null elsewhere and under Vitest.
  - Keep all public options, the Vitest no-op runner, the close-before-kill order and
    the log text.
- `docs/repo-map.md`
  - Update the "Harness surface" row and the "Agent launch, nudging, or readiness"
    row, and state that a new backend extends `TerminalController` and is registered
    in the factory.
- `test/tmux.test.ts`
  - Add the cases described under Tests.

## Exact file list to be created

- `src/terminal.ts`: the backend-neutral contract and shared delivery policy. Nearly
  all of it is moved from the tmux module without edits:
  - `SessionKey`, `PaneState`, the outcome types, `OpenOwnerAgentClientsResult`,
    `OwnerTerminalCloser`, `TerminalLogDir`, `GrokLaunch`, `safeName` and
    `resolveAgentLauncher`;
  - the pure screen-reading functions, from `stripAnsi` to `renderNudgeText`,
    including the `NUDGE_*` timings;
  - the methods `nudge`, `remind`, `injectionGate`, `grokRefusal`, `deliverGrok` and
    `typeAndSubmit`.
- `src/terminalBackend.ts`: `TerminalBackendName` (only `"tmux"` for now) and
  `createTerminalController(identity, overrides, backend = "tmux")`. The identity is
  the existing `tmuxNamespace` and `terminalGroup` pair. The overrides are only the
  runner and closer that detach already accepts for tests.

### Contract

New code in the terminal file is limited to this input type and the abstract members:

```ts
export type TerminalInputStep =
  | { type: "key"; key: string }    // existing config key names: Enter, Escape, C-j, i
  | { type: "text"; text: string }  // literal, never interpreted as key names
  | { type: "wait"; ms: number };
```

| Group | Abstract members |
| --- | --- |
| Naming | `sessionName`, `target` |
| Lifecycle | `preflight`, `startSession`, `ensureSession`, `stopSession`, `sessionExists`, `listIssueSessions`, `killIssueSessions` |
| Uninstall (synchronous today) | `listSessionNamesSync`, `killSessionSync` |
| Owner views | `openOwnerAgentClients`, `ownerTerminalCloser` |
| Diagnostics | `issueEnvironmentDiagnostic`, `agentPlacementDiagnostics` |
| Pane access | `inspectPane`, `capturePane`, protected `sendInput`, `leaveScrollback` and `sleep` |

The class comment must record the guarantees callers already rely on:

1. Sessions outlive the coordinator process, and another `coord` process can find
   them by name. Resume, attach, detach and uninstall all depend on this.
2. A target is an opaque string that only its own backend interprets.
3. `sendInput` delivers one call's steps in order, keeps the waits between them, and
   lets no other coordinator input in between. It returns null on success or a
   failure message, so the shared code can recheck authority before it throws,
   as it does today.
4. `capturePane` returns the recent screen with its ANSI styling, or an empty string
   when unavailable. Grok's composer check reads the styling.
5. `inspectPane` reports a missing pane as not alive. It reports the foreground
   process name, because the delivery gate compares it with the expected harness.

### Order of work

1. Move the neutral code and re-export it; run the focused tests.
2. Add the abstract class, the input steps and the tmux implementations; rerun them.
3. Add the factory and switch the run loop, CLI and detach code to it.
4. Add the new tests and update the repository map.

## Reuse and Scope

Reused as they are:

- All tmux session, link, clipboard, wheel, logging and Terminal.app code, which
  stays in the tmux module.
- `joinCommands`, `hostTerminal`, `runTmux`, `resolveNudgeKeys`,
  `harnessPromptReadiness` and `closeTitles`.
- The `tmuxNamespace` and `terminalGroup` values from the paths module.
- The test helpers `commandsIn`, `promptFor`, `runnerWithPrompt` and `noopSleep`.

Why each new file is needed:

- The terminal file: a second backend must be able to import the delivery policy
  without importing tmux. `TmuxController` extends the class when its module loads,
  so the shared code also cannot import the tmux module back.
- The backend file: the factory imports `TmuxController`, so putting it in the
  terminal file would create that same import cycle.

Out of scope:

- A node-pty backend, an xterm.js view and any Windows or Linux support claim.
- A backend setting in the workspace config or saved start state (see Alternatives).
- Terminal profile import, which is specific to Terminal.app and already disabled
  off macOS.
- The bootstrap tool checks and tmux wording in messages. Both remain accurate while
  tmux is the only backend.
- Renaming `tmuxNamespace` or the `tmux` dependency.

## Tests

New cases, all in `test/tmux.test.ts`:

1. **Delivery works without tmux.** A small in-memory subclass of
   `TerminalController` records its input steps. The case sends one Claude nudge and
   one Antigravity nudge.
   - Claude must arrive as a single call: text, 300 ms wait, Escape, 150 ms wait,
     Enter.
   - Antigravity must arrive as separate text and Enter calls.
   - A failure message from `sendInput` must surface as an error after the send was
     reserved.

   This fails before the change because the class does not exist.
2. **Session operations belong to the controller.** With a recording runner,
   `sessionExists` sends exactly `has-session -t <name>` and maps the exit code to
   true or false. This fails before the change because the method does not exist.

Existing tests are the parity check and must pass without edited assertions:

- The tmux suite compares exact `send-keys` and `run-shell` arguments for each vendor
  and includes isolated runs against real tmux where it is installed.
- The run-loop, CLI, onboarding, detach, wipe, install and integration suites cover
  the switched call sites. Needing to change one of their assertions means behaviour
  changed, and the implementation must be corrected instead.

Commands:

- While developing: `pnpm typecheck`, then
  `pnpm exec vitest run --config vitest.config.ts tmux runLoop detachIssue`, then
  `pnpm exec vitest run --config vitest.system.config.ts cli onboard wipeIssue install`.
- At commit, the hook runs the declared `pnpm check:fast`.
- The coordinator owns the final `pnpm check`.

Review check: a search of the source tree should find `new TmuxController` only in
the factory, and tmux processes spawned only in the tmux module.

## Alternatives Rejected

- **Put the whole `TmuxController` surface behind an interface.** This is a smaller
  diff, but `nudge` and `remind` would sit behind the interface. A second backend
  would have to copy the readiness and composer safety rules, and the copies could
  drift apart.
- **Replace only `TmuxRunner`.** Its input is tmux command-line arguments, so a
  node-pty backend would have to emulate tmux's command and format language.
- **Compose a separate delivery object with a transport.** This is equally capable,
  but callers and tests use `nudge` and `remind` on the controller, so it adds
  forwarding methods or widespread edits for no present gain.
- **Add a backend setting now.** It could hold only one value. It would also extend
  the strict config and saved-state schemas before the second backend's needs are
  known. The factory argument is the selection point; the next issue adds the setting
  together with a second value to select.
- **Leave the shared policy in the tmux module.** A Windows backend would then depend
  on the tmux and AppleScript module.
- **Add node-pty now.** The issue explicitly defers it.

## Risks and Mitigations

- **The large move hides an edit.** Do the move as its own first step, leave function
  bodies unchanged, and rely on the exact-argument tests. Reviewers can compare moved
  blocks directly.
- **Delivery timing or authority checks shift.** Keep one tmux invocation per batch.
  `sendInput` returns its failure instead of throwing, which preserves the current
  order: run, recheck authority, then report the error. Existing authority-change and
  send-error tests cover this.
- **An import cycle breaks class loading.** Imports go one way: factory to tmux to
  terminal. The terminal file imports neither of the others.
- **Tests touch the owner's live sessions.** Keep the Vitest guards in the detach
  module, the CLI and `hostTerminal`.
- **The contract does not fit node-pty.** These points are left for the next issue:
  - A node-pty child normally ends with its parent, so guarantee 1 needs a
    long-lived host process.
  - Foreground process names are not equally available on Windows, so that backend
    needs another source for the gate.
  - The backend chosen at start must be saved with the issue, so that a later resume
    or detach uses the same one.
  - The synchronous uninstall methods may need to become asynchronous.

## Conclusion

Extract the shared delivery policy into an abstract controller, keep tmux as its first
implementation, and construct it through one factory. The change touches six existing
files and adds two. Existing tests hold tmux behaviour fixed, and one in-memory backend
shows that delivery no longer depends on tmux. The next issue can then add node-pty and
xterm.js by implementing the contract and registering a second backend.
