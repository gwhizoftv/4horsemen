# Issue 335 plan review

## Findings

I reviewed the three bound versions of `.plans/issue-335/plan.md`. Line numbers below refer to these versions.

| Plan | Commit |
| --- | --- |
| Claude | `a2a06e14bf8a485ccced971532c52d7451e8425e` |
| Antigravity | `f22fc05f1d48f9c68b500c6a30f4ee361d7ca7e6` |
| Codex | `ba2947d7a81d345b5847c1f67cd3113aa3572207` |

### 1. Attaching to a running coordinator

**Claude 23–25, 50–59, 130–142 and Antigravity 50, 60–68** treat `control` as a normal writable agent view while retaining runners in other terminals. A numeric page must reach the actual runner and must never send owner input to an unrelated program. Start with `coord N --owner-ui none`, then attach with `--owner-ui xterm` or use `coord remote`. The runner stays in the original terminal. The idle shell created at `src/tmux.ts:1755` can pass `checkBrowserView` at line 1335 because that verifies the client, session, window and pane. Selecting a question now reveals a shell or a “running elsewhere” notice with no way to answer. Bind input to the live runner, including on later attach, and keep unowned panes inaccessible. Exercise an answer through this sequence and assert one loop and no shell input.

### 2. Ownership across startup and recovery

**Claude 46–62 and Antigravity 56–64** place the guard at start-state publication or later in `runIssue`. A competing start must lose before it mutates shared clones, updates agents or releases a hold. Two cold starts can both reach branch preparation and dependency installation at `src/cli.ts:1447–1466`. Antigravity also leaves the first tick outside ownership. Both plans place the live-runner check for `resume --run` after `setOwnerPause` at lines 2217–2224, so a rejected or attach-only invocation can release a hold. Reserve ownership before these effects, carry it through any handoff and leave plain owner commands available.

**Antigravity 57, 127 and Claude 36–37** rely on stale lock removal by pathname, directly or through `acquireExclusiveLock` (`src/state.ts:1678–1692`). Recovery must remove only the dead owner's claim. Two contenders can read the dead PID, A can replace the lock, then B can unlink A's live lock. Antigravity admits both runners. Claude can admit both into the record update before either publishes. Test this interleaving with a delayed second reaper and ensure the successor keeps ownership.

### 3. Reopening a remote page

**Claude 145–147, 194–196 and Antigravity 82–86, 108** evict the current feed when issuing a link. A failed second launch must leave the working page usable. Run the command twice while the first tunnel still owns the desktop port. The first page treats `4003` as permanent and stops reconnecting (`templates/xterm/client.js:228–235`). The second forward then fails on the occupied port. Preserve the active viewer through failure, allow stale feeds to expire and test a busy port with a live first page.

### 4. Completion, detach and abandonment

**Antigravity 62, 69, 129** kills the issue sessions before cleaning clones from a runner inside one of those sessions. Normal completion must finish cleanup and report refusals. Killing `control` can hang up the runner and its supervisor before `makeAgentClonesBaseReady` at `src/cli.ts:1023`. Stop agents first, keep the cleanup owner alive through reporting, and test the actual teardown order.

**Antigravity 69** extends the same cleanup to abandonment. Automatic clone cleanup is restricted to completed work (`src/cli.ts:1009–1016`). Abandoning a dirty issue branch would make its uncommitted files eligible for reset and removal. Preserve the existing abandonment path and test that no clone cleanup runs.

**Claude 83–87, 111, 328–330** selects `finish` based on completed state and makes explicit detach stop a hosted runner. Explicit detach must still revoke the viewer, and UI teardown must preserve the existing runner lifecycle. Detaching after completion can leave the credential usable. Detaching during a run kills the coordinator with its session. Select `finish` only for automatic completion and test explicit detach in both states.

### 5. Setup and launch diagnostics

**Claude 150–156, 278–281** relies on onboarding reaching `checkClone`. An unavailable pin must include the install command even when dependency setup runs first. With dependency installation enabled, `src/install.ts:694` reaches `installContext` and can throw `NodePinError` before doctor runs at line 1100. The existing message at `src/verificationEnvironment.ts:57` omits the command. Include the remedy on that path and exercise it.

**Antigravity 7–10, 91–95** relaxes launcher selection to match verification. Doctor must predict the installed launcher's behavior. Existing launchers embed `launcher_environment` (`scripts/lib/launcher.sh:622`) and require nvm at lines 53–60. A matching Node on PATH without nvm passes the proposed probe while an already-installed launcher still exits. Check the actual launcher requirement independently of verification policy. Include an existing installation in the fixture.

**All three plans, Claude 123–128, Antigravity 97–99 and Codex 68**, rely on pane capture for manual diagnostics. An agent that prints a failure and clears the terminal before exiting must still have its last output reported. Clearing the screen and history leaves only tmux's exit marker. Manual startup supplies no terminal log directory (`src/cli.ts:1005`). Adapt the cleared-output fixture at `test/tmux.test.ts:3031` to manual mode and retain a bounded private startup tail through the readiness check.

**Antigravity 97–99, 130** ends polling as soon as the launcher shell hands off. Readiness must reflect the pane when success is reported. A Node harness can start, print an error and exit while the browser opens, leaving manual mode to print ready and return zero. Recheck immediately before reporting success and test a delayed opener.

### 6. Interrupted browser input

**Codex 41–45, 75, 100** drops queued input on disconnect while sharing the interactive decoder. Partial framing from one connection must never consume the next owner's keys. Disconnect after the opening bracketed-paste sequence. The parser at `src/interactive.ts:232–240` has already set `paste` and consumes subsequent keys, including `q` and Ctrl-C, until a closing sequence arrives. Isolate or clear the disconnected source's partial paste, escape timer and decoder state while retaining the accepted edit. Verify that the next status key runs exactly once.

## Conclusion

Revise before implementation. All three plans stay within the requested deployment scope, extend existing tests and justify their new files. The lifecycle and launcher changes above need narrower boundaries.

- **Claude** reuses the interactive loop, linked PTYs, fake SSH and VM page. Separate runner-record and desktop SSH modules have distinct consumers. The isolated tmux test is justified by real pane and exit behavior.
- **Antigravity** reuses the terminal adapter, owner snapshot and CLI fixtures. Its single remote module isolates tunnel management. Keep the six existing test files focused on observable outcomes, including recovery and cleanup, and replace the assertion requiring immediate viewer eviction.
- **Codex** keeps foreground execution and the existing SSH reconnect loop. The shared runner connection module and relocated internal shell helper each have a clear role. Its extra interactive and run-loop cases target the new input path and recovery behavior. Keep those checks on the existing stream and runner fixtures.
