# Implementation comparison — issue 279 (`postComplete` hooks)

Bound implementation pins compared:
- antigravity `173d2ee867cfc88b0947bb6f86c9b984c6b13e67`
- claude `3fa0b7720a21465a6de638e405f77ae05f675222`
- codex `bc1041d20d0e840418e0877e05c38dbb6178f0c9`

I read every pin from its bound worktree under `coord-runtime/issue-279/worktrees/` and compared the files directly. I checked one owner-control guard against baseline source. I ran no product tests for this comparison. For my own pin I cite only the checks recorded when it was committed: `pnpm check:fast` (920 fast and 302 system tests) and `test:e2e` passed.

## Comparison

### Shared shape

- **Approved paths:** all three change the same 14 approved product paths and add one new module, `src/postComplete.ts`. None touches unapproved product files.
- **Plan design:** all three follow the selected plan's core design:
  - a strict argv-only declaration in `src/state.ts`, shared by config, `--declare` and the frozen `start.json`;
  - carry-forward in `buildWorkspaceConfig`;
  - an install summary line;
  - an issue-local `tryAcquireLock`/`releaseLock` lock;
  - one cursor row per declaration index;
  - deterministic `post-complete-hook` journal events;
  - hooks called from both `runTick()` and `run()`;
  - a running row is never relaunched.
- **Results survive unrelated writes:** all three write each terminal result against the latest cursor state, so a pause or other unrelated owner write during a long hook doesn't lose the outcome.
- **Reuse:** all three reuse `runArgv`/`ProcessRunner`, `appendJournal`, `mutateCursorsState`, `containedPath`/`assertNoSymlink`, the hookPolicy executable resolver, and the existing install, doctor, CLI and run-loop fixtures. None adds a dependency.

### Size and focus

| | `src/postComplete.ts` | Run-loop tests added | Notes |
| --- | --- | --- | --- |
| codex | 173 lines | 4 | Smallest module. Streams output straight to the log descriptor and records the child PID. |
| claude | 215 lines | 5 | Uses the parent's pipes plus a `writeSync` copy. No PID tracking. |
| antigravity | 561 lines | 7 | Most defensive. Adds a regression test that `runArgv`'s default capture is unchanged. Rows store argv, attempts and PID. Some repetition (three near-identical mutate-and-journal blocks). |

### Findings

**F1 (claude, my own pin): `src/postComplete.ts:150-163`, with `src/runLoop.ts:152` and `:164`.**
- Rule: a hook whose process group outlived its coordinator must not overlap the next hook. Declared order holds only if a hook has really stopped before the next starts.
- Failure:
  1. Hooks run detached in their own process group (`runArgv` sets `detached` when a timeout is given), so a `coord run` stopped by Ctrl-C or a crash leaves a quiet hook running. Take `sleep 120; post-grade`.
  2. On the next `coord N`, my recovery sees the lock is free, records that hook `failed` with an unknown exit, and immediately launches the next hook, for example cleanup or detach, while the grader is still reading the checkout.
  3. A noisy hook instead gets SIGPIPE on its next write, because its output goes through the dead parent's pipes. It is killed partway through an external effect, and its later output is lost.
- Both peers avoid this: they pass the log descriptor straight to the child (`stdio`) and record the PID through `onSpawn`. Codex waits for a live process group (`codex src/postComplete.ts:55-58`); antigravity stops before later hooks (`antigravity src/postComplete.ts:181-186`).
- Test sketch: claim row 0 `running` with the PID of a live detached `sleep 30` process group and leave the lock free. Run `run()` and expect the runner not to have been called for row 1 while `kill(-pid, 0)` still succeeds.

**F2 (claude): `src/doctor.ts:485-488`.**
- Rule: during an active issue, `coord doctor` must check the hook list that issue froze, because that list is the one that will run at completion.
- Failure: issue 7 starts with `postComplete: [{ argv: ["/opt/grade-v1"] }]`. The owner removes `/opt/grade-v1` and fixes `config.json` to point at `grade-v2`. My doctor checks only the live config and reports no findings, but issue 7 will still fail when it completes.
- Both peers read `readStartState(...).postComplete` for each active issue (`codex src/doctor.ts:541-550`, `antigravity src/doctor.ts:576-592`).

**F3 (codex): `src/postComplete.ts:49-54`.**
- Rule: an interrupted claim needs a defined, low-friction recovery that is visible from the coordinator.
- Failure: if the coordinator dies between `save(index, "pending", running)` (line 132) and `onSpawn` saving the PID, the row is `running` with `pid: null`. Every later `coord N` on that completed issue then throws out of `run()`/`runTick()` until the owner creates `issue-N/post-complete-<position>.stopped`, and no later hook runs. This is documented (`docs/coord-driver.md:178-182`), and the window is one synchronous stretch, so it is rare. Antigravity records the same case as `failed` with an unknown exit and continues, which is safe because no PID means no child was registered.
- Test sketch: a `running` row with `pid: null` and the lock free should record `failed` (unknown exit) and let `run()` finish.

**F4 (codex): `src/postComplete.ts:148`.**
- Rule: the owner terminal should name the failure reason the plan lists ("nonzero exits, timeouts, launch errors").
- Failure: a timed-out hook prints `Command exited with code 124.` The timeout appears only inside the log, because streamed output leaves `runArgv` returning just its own `Timed out after …` stderr. Antigravity and claude both print `timed out after <ms> ms`. This affects clarity only.

**F5 (antigravity): `src/cli.ts:1276`, with `src/postComplete.ts:44-55` and `:314-325`.**
- Rule: per the plan, product-root discovery runs only when hooks are configured, and a running issue uses what `coord start` froze rather than re-reading `config.json`.
- Failure:
  - Every `coord start` now runs `git rev-parse` and `git config` in the owner's cwd, even with no hooks declared.
  - When nothing was frozen, the hook runner falls back to reading the live config at completion for `COORD_PROJECT`/`COORD_PRODUCT_ROOT`, and runs from `dirname(configPath)`. A config edited mid-issue then changes the environment the hooks of an already-running issue receive.
- This is a minor deviation. In exchange, a headless start is never refused, which my plan review asked for.

**F6 (codex and antigravity): `codex src/postComplete.ts:74-76`; `antigravity src/postComplete.ts:258-271`.**
- Rule: a single-tick owner command should not block on hooks another live coordinator owns.
- Failure: with `coord run` in one terminal executing a 10-minute grader, the `runTick()` behind an owner command on the same completed issue has no signal, so it loops on the lock until the grader finishes. Claude's `runTick()` path logs and returns instead. This is minor, because owner commands are mostly refused on completed issues.

### Scope and tests

- **codex:** tightest code. It also restructures the owner-reminder loop at the top of `runTick` (adding a break when completed), a small change outside the hook path. Its four run-loop cases cover the process-group wait, an unrelated cursor bump, journal reconciliation and gating. It has no explicit regression assertion for `runArgv`'s default capture path.
- **antigravity:** broadest coverage (spawn error, solo/legacy environment, a default-capture regression, and stamped, owner-checkout and headless CLI starts), at roughly three times the module size. It still stays within the approved files.
- **claude:** the most compact test set, with real-child execution, ordering, the literal `$HOME` argument, private log mode, and >32 KiB output. It is missing F1 and F2.

### Overall

- **Codex** is closest to the selected plan and the most economical. It has the strongest overlap protection (it waits for a surviving process group) and durable direct-to-file logs. F3 and F4 are its only real rough edges.
- **Antigravity** is correct on the same safety points, with more tests but more code. F5 is a minor deviation from the plan.
- **Claude** (my own pin) should not be preferred, because of F1 (a surviving hook can overlap the next one, or be killed through its pipes) and F2 (doctor ignores the frozen list).

I rank codex first, antigravity second, claude third.
