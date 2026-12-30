# Plan review — issue 377

Bound plans:

- codex `b5ac31e8b8164c86443f6cec4dc7d9ca9702b866`
- grok `3d83ff972357abf6ad95d1b7f223ad3e6da80f9a`
- muse `fe270eee98f8ed0eb55d17fb610dc42a481e4ce6`
- claude `d8b8638fbcd1aad7ebe978307a7719739977a621`
- antigravity `fc42b2341c2164fb7e24ce3370e723853093db39`

## Findings

### Muse `fe270eee98f8ed0eb55d17fb610dc42a481e4ce6`

1. **Claim:** In xterm mode the caller stays in the terminal as a plain log follower, streaming the coordinator log, forwarding SIGINT/SIGTERM, and returning the coordinator exit code.
   **Rule:** After a local interactive xterm handoff, once the browser viewer is confirmed and the hosted coordinator has claimed ownership, the launching command must print a short status line and exit `0` without attaching tmux. The issue comment states that the launcher does not need to keep writing to the calling terminal after handoff.
   **Failure:** Followed as written, `coord <N>` on a TTY stays blocked for the whole run, the launching terminal still receives coordinator log lines and the hosted hotkey banner, and Ctrl-C in that shell stops the coordinator. That is the occupied-terminal outcome the issue asks to remove.
   **Correction:** Exit `0` after confirmed xterm handoff. Keep log following only for redirected/non-TTY callers.

2. **Claim:** Gate only on the resolved owner-ui kind; do not require a confirmed browser open.
   **Rule:** If `openOwnerAgentClients` does not confirm `{ status: "opened", viewer: "xterm" }`, fall back to the existing `followRunner` + `followConsole` attach so the owner still has a console.
   **Failure:** A headless or SSH session whose workspace sets `ownerUi: "xterm"` fails to open a browser, then also loses the local tmux console. The operator is left with a log stream and no interactive coordinator prompt.
   **Correction:** Confirm the xterm viewer result before skipping attach; on `failed` or `unsupported`, keep `followConsole`.

3. **Claim:** Two CLI tests are enough: xterm does not attach, and terminal still attaches. The named command is `pnpm exec vitest run --config vitest.config.ts test/cli.test.ts`.
   **Rule:** Tests must cover fresh start, resume, live rejoin, completion/exit during rejoin, browser-failure fallback, `--owner-ui` override, non-TTY following, and startup crash. The implementer must actually run each changed test file. `vitest.config.ts` excludes `test/cli.test.ts`; that file runs under `vitest.system.config.ts`.
   **Failure:** The required fallback, rejoin-race, override, and crash paths can regress without a failing test. The named command also skips `test/cli.test.ts` entirely, so the two proposed cases would not run.
   **Correction:** Add the missing cases and run `test/cli.test.ts` with the system Vitest config.

4. **Claim:** Update only `docs/coord-driver.md`.
   **Rule:** Operator docs for this issue include `docs/setup-workspace.md` *Browser terminals*, which currently tells the operator to run `coord 42` after enabling xterm.
   **Failure:** Setup instructions still imply that local `coord 42` occupies the launching terminal after the browser page is up.

### Grok `3d83ff972357abf6ad95d1b7f223ad3e6da80f9a`

1. **Claim:** On local join, run `restore()` before the handoff decision, and if restore throws because the issue completed or the coordinator exited, drain with `followRunner(..., attach: undefined)`.
   **Rule:** Local join must keep the current `runIssue` order: `followRunner` opens the selected run's `coordinator.log` descriptors first, then restore runs. That run can finish, be wiped, or be replaced while views reopen.
   **Failure:** Restoring before `followRunner` lets a successor rewrite or replace the log during the browser reopen. The later follower can then throw `Coordinator changed`, miss the joined run's exit trailer, or print the successor's output. Returning `0` after restore also skips `followRunner`'s live/exit check, so a coordinator that dies during rejoin restore can be reported as a successful handoff.
   **Correction:** Keep join restore inside `followRunner`. After restore, hand off only if that same runner is still live and the issue is not completing; otherwise drain the joined run's exit.

2. **Claim:** After confirmed xterm handoff, return `0` from `runIssue` without calling `followRunner`.
   **Rule:** Rejoin races must report completion or the joined coordinator's exit without attaching tmux. `followRunner` already owns that drain, including log rotation and pane-exit fallback.
   **Failure:** A live xterm rejoin that confirms the page and then sees the coordinator exit during restore returns success and never prints the exit status the current follower would drain.

### Claude `d8b8638fbcd1aad7ebe978307a7719739977a621`

1. **Claim:** Keep `followRunner` for handoff; if the xterm attach callback sees a completed issue, return without attaching. Ignore a local xterm rejoin restore error only when `currentState()` shows the same run completed.
   **Rule:** If rejoin finds the issue already completed and teardown still running, or completion happens during restore, the caller must follow teardown output to the final exit without attaching tmux. `followRunner`'s `completing()` is true only when completion has no outstanding post-completion hooks.
   **Failure:** Restore throws `Issue finished` while hooks are still outstanding. After the planned ignore, the attach callback returns without attaching. `followRunner` then sees a truthy `attach`, a live coordinator, and `completing() === false`, so it prints the handoff or "still running" path and returns `0` instead of draining teardown. The same hook window exists for a join that starts after `state.completed` if the attach callback is used instead of `attach: undefined`.
   **Correction:** After a completed restore or completed join, pass `attach: undefined` or otherwise force the non-attach drain until the exit trailer, even when hooks are outstanding. Do not treat a void attach return as a live detach.

### Antigravity `fc42b2341c2164fb7e24ce3370e723853093db39`

1. **Claim:** In `followRunner`, skip calling `attach` if `completing()` is already true after `restore()`.
   **Rule:** Non-xterm modes, including `terminal` and `none`, must keep today's TTY `followConsole` behavior. `followRunner` is shared by those modes.
   **Failure:** A local TTY rejoin of a completed `terminal` or `none` issue that is still finishing teardown currently still attaches. Skipping attach whenever `completing()` is true changes that shared follower for every owner-ui kind, which the issue leaves unchanged.
   **Correction:** Keep the completing/teardown no-attach rule on the xterm join path in `runIssue`, or gate any `followRunner` skip so `terminal`/`none` callers stay on the current attach path.

2. **Claim:** For fresh start or stopped resume, if the TTY xterm viewer is confirmed, write the handoff line and return `0` without calling `followRunner`. For live rejoin, use the modified `followRunner`.
   **Rule:** After restore or claim, a coordinator that has already exited must still surface its exit status. Join restore must stay inside `followRunner` so the selected run's log descriptors are open first.
   **Failure:** The split is safe for join only if live rejoin never takes the early return. The plan's `!restore && !state.completed` early return matches stopped resume after restore is cleared, which is acceptable, but a live rejoin still depends on the `followRunner` changes in finding 1. If those shared-follower edits are narrowed, the rejoin path still needs an explicit xterm handoff that checks liveness after restore.

3. **Claim:** During implementation run `pnpm vitest run test/runLoop.runner.test.ts test/cli.test.ts`.
   **Rule:** The implementer must run each changed test file in full. Default `vitest.config.ts` excludes `test/cli.test.ts`.
   **Failure:** The named command does not execute `test/cli.test.ts`, so the new start/resume/rejoin/fallback cases would not run.
   **Correction:** Run `test/cli.test.ts` with `vitest.system.config.ts` and `test/runLoop.runner.test.ts` with the fast config.

### Codex `b5ac31e8b8164c86443f6cec4dc7d9ca9702b866`

1. **Claim:** Add an optional `followRunner` callback that returns a handoff message after restore and before attach; keep live local restoration inside `followRunner`; confirm `{ status: "opened", viewer: "xterm" }`; fall back to `followConsole` when unconfirmed.
   **Rule:** The plan must preserve join log-descriptor order, require browser confirmation, exit `0` only for a live confirmed xterm handoff, and drain completion/exit races without attaching.
   **Failure:** None found that follows from the plan as written. Risks require liveness, exit-trailer, token, and completion checks before handoff or fallback attach, and require draining teardown when restore throws during completion. Tests name the system config for `test/cli.test.ts`. Scope stays on existing files and reuses the current open result.

## Conclusion

Codex `b5ac31e8b8164c86443f6cec4dc7d9ca9702b866` is the plan that matches the issue: confirm the xterm viewer, keep join restore inside `followRunner`, hand off a live local TTY session, and fall back when the browser is unconfirmed.

Muse should be revised or rejected: it keeps the launcher attached as a log follower, skips browser confirmation, omits required tests and `docs/setup-workspace.md`, and names a Vitest command that excludes `test/cli.test.ts`.

Grok should be revised so local join restore stays inside `followRunner` and handoff cannot return `0` after the joined coordinator has already exited.

Claude should be revised so a completed rejoin with outstanding hooks still drains teardown instead of taking the live attach-return path.

Antigravity should be revised so `followRunner` changes do not alter `terminal`/`none` completed-join attach behavior, and so `test/cli.test.ts` is run under the system Vitest config.
