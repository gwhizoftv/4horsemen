# Issue 298: launch the intended Cursor CLI, or refuse before the team starts

## Findings that shape the design

Observed on the affected machine, 2026-12-23:

1. `agent` and `cursor-agent` both link to `~/.grok/bin/agent-host`
   (`grok 2.0.25 ... [unified]`). Its help also lists `--add-dir`, so flag
   detection cannot tell the hosts apart. `--version` can: the three installed
   Cursor builds print `2026.11.05-86047df`, `2026.11.19-f005e9d` and
   `2026.12.10-bbb5732`.
2. **Selecting the original binary is not sufficient by itself.** Cursor
   2026.12.10 has a host-switch startup step. With an active
   `~/.cursor/grok-switch.json`, an interactive launch invoked as `agent` or
   `cursor-agent` spawns `~/.local/bin/<that name>`, which is Grok here. The
   step requires a TTY, so a piped `--version` probe still reports Cursor.
3. An isolated launch (temporary `HOME`, copied switch record with rewritten
   paths, stub Grok launchers, private tmux socket) ran
   `<versions>/2026.12.10-bbb5732/cursor-agent --disable-auto-update --sandbox enabled --add-dir <dir>`:
   - unmodified environment: printed "Starting the Grok CLI" and executed the stub;
   - `CURSOR_AGENT_HOST_HANDOFF=1`: showed the Cursor 2026.12.10 login screen,
     never executed the stub, and did not reject either flag.

   Not tested: a signed-in session, or sandboxed writes to the granted roots.
4. `updateAgentVersions` (`src/cli.ts`) runs `agent update` before `--version`,
   so on this machine a fresh start invokes Grok's updater for Cursor, and
   records Grok's version without objecting.

## Exact File List to be changed or deleted

No deletions.

- `scripts/lib/launcher.sh`
  - `launcher_environment`: for `cursor` only, read
    `git config --get coord.cursorExecutable` (clone-local, then the owner's
    global value) before PATH discovery. If set, it replaces the discovered
    `bin` and sets `coord_agent_selected=1`. It must be an absolute path to an
    executable file; otherwise print an error naming the key and value and
    return status 3. Never fall back to PATH from an invalid selection.
    Capture it before nvm setup, like the existing lookup, and pass it through
    the existing shebang handling.
  - Add `launcher_verify_vendor <agent>`, a no-op except for `cursor`. It runs
    `"${coord_agent_cmd[@]}" --version </dev/null` and requires the first
    nonblank output line to match `^[0-9]{4}\.[0-9]{2}\.[0-9]{2}-`. On mismatch
    or probe failure it returns status 3 and prints to stderr: the resolved
    path, its symlink target when it is a link, the reported version (or probe
    failure), and the corrective steps below.
  - `write_launcher`: embed the new function with `declare -f`, as is already
    done for `launcher_environment`, and call it directly afterwards. This
    covers manual mode, pane recovery and a link that changes after preflight.
  - `launcher_command`, `cursor` case: export `CURSOR_AGENT_HOST_HANDOFF=1`
    before either existing `exec`. Keep `--sandbox enabled` and all grants
    exactly as they are. A comment records finding 2.
- `src/cli.ts`
  - Extract the shell prologue already in `updateAgentVersions` so maintenance
    and preflight resolve the vendor identically.
  - Add a Cursor preflight in `startIssue`, directly after the existing
    `resolveAgentLauncher` loop and only when the roster includes Cursor. It
    runs `launcher_environment` then `launcher_verify_vendor` in the Cursor
    clone, through the injected `ProcessRunner`, with `io.env`, the marker
    `coord-agent-preflight` and a 30-second limit.
    **Status 3 throws the printed diagnostic.** This is before mailbox creation,
    GitHub access, branch preparation, updates, runtime state and tmux. Any
    other failure (missing CLI, rejected Node selector, timeout, spawn error)
    continues to the documented warn-and-continue maintenance path.
  - In maintenance, skip `update` when `coord_agent_selected` is set, print
    that it was skipped, and still record `--version`. Updating installs a
    different version directory and can relink the global names; it does not
    update the selected file.
- `src/tmux.ts`: `harnessLooksReady` also accepts `cursor-agent` when
  `agent` is expected. A selected executable has that basename, which tmux can
  report on platforms that derive the name from argv. Existing configurations
  keep `harnessProcess: "agent"`.
- `test/install.test.ts`, `test/cli.test.ts`, `test/tmux.test.ts`: see Tests.
- `docs/coord-driver.md`: in the start/maintenance section, document the
  preflight, its placement, the selected-executable update skip, and that other
  probe failures still warn and continue.
- `docs/setup-workspace.md`: beside the existing Cursor settings, document
  selection and removal of `coord.cursorExecutable`, and the need to run
  `coord install` once after upgrading so existing launchers are regenerated.

Diagnostic (wording may be tightened; every element is required):

```text
ERROR: Cursor's command resolves to an incompatible executable.
  Path:    /Users/me/.local/bin/agent -> /Users/me/.grok/bin/agent-host
  Version: grok 2.0.25 (d45bc0d81417, public 1.0.116) [unified]
Select a Cursor CLI for this clone, without changing global links:
  git -C '<cursor clone>' config --local coord.cursorExecutable /absolute/path/to/cursor-agent
Installed versions are usually under ~/.local/share/cursor-agent/versions/<version>/cursor-agent
Then retry. If the launcher predates this check, run coord install first.
```

## Exact file list to be created

None. Every change and test case belongs in an existing file.

## Reuse and Scope

- `launcher_environment` remains the only vendor resolver. Generated launchers,
  maintenance and preflight share it, so preflight cannot approve a different
  binary from the one the pane launches.
- `declare -f` embedding, `coord_agent_cmd` and `coord_grant` are unchanged.
- Clone-scoped Git config follows `coord.cliEntry`, `coord.completesRoot` and
  `coord.githubAccount`. It survives launcher regeneration by `coord install`
  and `githooks/post-merge`, neither of which needs editing.
  `configureCloneIdentity` writes only its own keys, so reinstall keeps the
  owner's value. The key is owner-managed and is not added to `IDENTITY_KEYS`.
- `ProcessRunner`, `startIssue` and `resolveAgentLauncher` are reused. No new
  command, flag, schema field, dependency or abstraction is added.
- Tests reuse `product`, `installOnce`, `setup`, `successfulStartGit`,
  `runArgv`, `fakeLoop`, `fixtureGit` and `writeAgentLauncher`.
- Out of scope: other vendors' identity checks, automatic choice among
  installed Cursor versions, sandbox changes, and update or preflight on
  attach/resume/run/manual. Those paths are still covered by the launcher check.

## Tests

New cases, all with stub executables and an isolated `HOME`:

1. `test/install.test.ts`, beside "passes each harness exactly its own current
   drop": link both `agent` and `cursor-agent` to one stub that prints the
   Grok version and, for any other argv, records a launch.
   - Without a selection, the generated `start-cursor.sh` exits nonzero, names
     the path and version, and the stub records no launch.
   - With `coord.cursorExecutable` set to a Cursor stub in a path containing a
     space, that stub receives exactly `--sandbox enabled` plus the four
     `--add-dir` pairs and `CURSOR_AGENT_HOST_HANDOFF=1`; both links still
     point to the Grok stub.
   - A selection that does not exist fails and names the key, without launching
     either PATH command.

   Before the change the first part launches the stub and the second ignores
   the selection, so the case fails.
2. `test/cli.test.ts`, fresh-start maintenance group: run `coord start` through
   the real shell for Cursor with both names linked to the Grok stub. Expect a
   nonzero result containing path, version and the `git config` step; no
   `update` for any agent; no branch preparation, runtime directory, mailbox or
   `startEffects`. Then select a Cursor stub and expect success, no `update` on
   that stub, and its version in `agentVersions`. This fails before the change
   because start currently warns or proceeds.
3. `test/tmux.test.ts`: one assertion beside the existing readiness assertions
   that `harnessLooksReady("cursor-agent", "agent")` is true.

Necessary fixture updates: the Cursor stubs in the existing install grant test
and in the `cursor` row of "updates and launches the same installation" must
answer `--version` with a Cursor-shaped version, and the latter must expect the
additional verification probes. Their existing assertions about argv, grants,
Node selection and update order must stay.

The existing "warns and continues after ... failures" test must pass unchanged;
it guards the boundary between status 3 and other failures.

Commands:

- while developing, as independent parallel runs:
  `pnpm exec vitest run test/install.test.ts`,
  `pnpm exec vitest run test/cli.test.ts`,
  `pnpm exec vitest run test/tmux.test.ts`
- mandatory commit check, run by the hook: `pnpm check:fast`
- final acceptance, owned by the coordinator: `pnpm check`

Owner check on the affected machine, which stubs cannot replace: select
`2026.12.10-bbb5732`, start a fresh consensus test issue, and confirm that
Cursor is signed in, joins by writing its mailbox receipt, and submits one
ballot. Until this is done, report real sandboxed writes as unverified.

## Alternatives Rejected

- **Use `cursor-agent` instead of `agent`:** both names resolve to Grok here.
- **Only select the original binary:** it hands an interactive launch back to
  Grok (finding 3), although a `--version` check passes.
- **Detect support from `--help`:** Grok also advertises `--add-dir`.
- **Drop `--sandbox enabled` or the grants for Grok:** this weakens containment
  and runs the wrong vendor.
- **Search the versions directory and choose the newest:** it depends on a
  private layout and silently overrides a host switch the owner may have made.
  The diagnostic points there and the owner decides.
- **Try `cursor-agent` when `agent` is incompatible:** it adds a second
  resolution path that does not help the reported case; selection covers it.
- **Environment variable or workspace-config field:** an environment variable
  must reach every later pane restart, and a config field needs schema, install
  and launcher plumbing. Git config is already read by the launcher.
- **Make every maintenance failure fatal:** this breaks the documented and
  tested offline and update-failure behavior.
- **Recommend only `cursor-agent update --channel cursor`:** Cursor offers it to
  undo the switch, but it changes the global links the issue asks to preserve.

## Risks and Mitigations

- **`CURSOR_AGENT_HOST_HANDOFF` is internal to Cursor and may change.** It is
  verified on 2026.12.10 only. It is confined to one commented line in the
  Cursor case. If it stops working, Grok starts and rejects the grant visibly,
  as today; it does not run with wider access. The owner check covers it.
- **Cursor changes its version format.** The pattern checks only the date
  prefix. A false refusal shows the exact path and version, and occurs before
  any start effects.
- **A selected version is later removed by Cursor's cleanup.** Start and the
  launcher refuse, naming the missing path; neither falls back to Grok.
- **Existing launchers lack the check and guard.** Preflight can pass while an
  old launcher still hands off. The docs and diagnostic require `coord install`,
  which is the existing upgrade rule for launcher changes.
- **Preflight times out on a slow machine.** This is not status 3, so start
  continues and the launcher verifies again.
- **Added latency.** One `--version` per fresh start and one per Cursor launch.
- **A global selection affects every workspace.** Documentation uses `--local`;
  a local value overrides a global one.

## Conclusion

Verify the resolved Cursor executable by its version before a fresh start has
any effect, and again in the launcher. Let the owner select an executable
through `coord.cursorExecutable`, and stop that executable from handing off to
Grok. Sandboxing, scoped grants, update tolerance and the tmux lifecycle stay as
they are. The change touches three source files, three existing test files and
two documents, and creates no files.
