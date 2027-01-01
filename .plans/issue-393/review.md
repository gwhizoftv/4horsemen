## Findings

Reviewed the four bound plans for issue 393.

| Plan | Commit |
| --- | --- |
| Copilot | `e0aa18739c3b20d2c13d93275056496345c1e678` |
| Codex | `f760f870ed28314bfd83bd727ab6a860b85ee59b` |
| Claude | `8611c06d6018d9afdb89b78e5d6bfad2608bb34d` |
| Antigravity | `06b56b4913630f612373df4966db79225ff061ec` |

### 1. Codex and Copilot can keep a detached run open indefinitely

Codex's server rule 2 and Copilot's “Completion before cleanup finishes” mitigation keep a completed issue active whenever teardown has a null exit code or hooks remain outstanding.

The desktop must wait for active cleanup and still return after an explicit detach interrupts it.

Publication saves a null teardown code (`src/runLoop.ts:3721-3722`). If the owner detaches during the final effect, the stopped runner skips automatic teardown (`src/cli.ts:1724-1726`). Explicit detach then closes the sessions and retains the runtime without writing a cleanup result (`src/cli.ts:2648-2676`). Both plans keep polling a field that nobody will update, even after reconnect.

Distinguish an active cleanup owner from interrupted cleanup. After claim release, reread the same run and cover pending cleanup with the original session confirmed gone. Return an incomplete outcome with the PR, a nonzero code and recovery instructions. Keep the same snapshot pending while cleanup still owns the run.

### 2. Copilot and Claude can mistake a tmux error for detach

Copilot's session probes and Claude's two-poll rule use the injected `sessionExists` boolean.

Only confirmed disappearance of the watched session can establish detach. Failed observations must leave a live manual session or a stopped console with surviving agents accessible.

The production helper maps every nonzero `tmux has-session` exit to false (`src/tmux.ts:27-28`). A socket permission error lasting two polls closes a live manual tunnel in either design. Repetition cannot distinguish that error from absence.

Use an exact, bounded probe that distinguishes absence from uncertainty, following `samePrimary` in `src/xtermDaemon.ts:120-136`. Test an error with the session still live and then a confirmed disappearance.

### 3. Copilot and Claude can follow a replacement during a drop

Copilot's request identifies the product and key. Claude's run word identifies numeric issues but uses only the literal `manual` for manual sessions.

Reconnect must report the end of the session that opened the tunnel.

Detach manual mode and start it again while the desktop is offline. The replacement has the same workspace session name (`src/tmux.ts:1938-1945`). Both watches see a live session and miss the detach permanently. Copilot can also report a replacement issue's PR after wipe and restart under the same number.

Capture the original primary identity at registration for manual mode and the saved start identity for issues. Test reconnect with the same name and a different primary.

### 4. Copilot's test commands lose the file filters

Copilot's Tests section puts `--` before each test path.

Implementation verification must run both changed files in full and stay within those files.

The scripts already supply the Vitest command and config. With the proposed separator the installed Vitest `parseCLI` returned an empty filter for both invocations, selecting the whole respective tier if forwarded. Removing it produced exactly the requested file in each filter.

Use `pnpm test:fast test/remoteView.test.ts` and `pnpm test:system test/cli.test.ts`.

### 5. Claude and Copilot can report a previous failure during live recovery

Claude's server table waits on a live claim only for unfinished cleanup. Copilot checks outstanding hooks and a null teardown exit code. Both treat a recorded numeric exit with finished hooks as final.

An active retry must finish before the desktop reports its result.

A previous teardown error leaves exit code 2. Recovery retries it without first clearing that code (`src/cli.ts:1805-1825`). If recovery starts before the next watch poll, the watch can see the live start claim, return the old error and close while the retry is still working. The retry can subsequently succeed.

Gate the result on the relevant issue owner and read the final state after release. Test a live recovery with code 2 followed by a saved 0.

### 6. Antigravity and Copilot can report detach before manual cleanup finishes

Antigravity's daemon design and manual watch tests cache and return detached on `control("close")`. Copilot reports manual detach as soon as the session disappears.

The desktop must wait through server cleanup. Closing a viewer only begins the detach sequence.

The closer runs before tmux sessions are killed (`src/detachIssue.ts:156-168`). Manual clone readiness runs later under the workspace claim (`src/cli.ts:1603-1626`). Antigravity can return success while the primary still exists. Both designs can report success while the server is still returning clones to base.

Keep the watch pending through the applicable detach claim and confirm the original session is gone before serving the terminal result.

### 7. Antigravity drops existing PR links on abandonment and detach

Antigravity's watch protocol and tests return only state and key for abandoned and detached issues.

The closing lines must include the PR whenever one exists.

A merge failure can leave a saved PR URL before completion (`src/runLoop.ts:4275-4289`). Abandoning or detaching then caches a reply without that link, so the desktop cannot print it. Preserve the URL from the same issue in those terminal responses, including cached reads.

### 8. Antigravity's effective file map exceeds its stated scope

Antigravity lists 13 files but also backticks dotted identifiers and example filenames outside Reuse and Scope.

The extracted authorization must match the intended file list.

Running `extractApprovedPaths` on the bound plan yielded 29 paths. The extra 16 include root-level `cli.ts`, `start.json` and `page.finished`. Those would become approved product paths despite having no assigned change. Remove the incidental path formatting or move those references into Reuse and Scope and recheck extraction.

## Conclusion

Revise before implementation. All four plans preserve the existing SSH forward and reuse existing fixtures without new files or dependencies. Copilot has the smallest file map. Claude reuses report formatting and tests the long-running watch. Codex uses the registration callback to avoid a second identity lookup. Antigravity reuses the daemon's exact primary checks but adds a second credential and a cache whose lifetime must account for page revocation.

Keep the transport tests focused on actual process behavior. Copilot need not repeat an active poll before every outcome, and Antigravity can cover clean completion once through the subprocess instead of repeating it through the direct client. Exercise state variants in the existing in-process fixtures. I checked the input hashes, file maps and Vitest argument parsing. I ran no product suites.
