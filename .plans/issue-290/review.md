# Issue 290 Plan Review

Reviewed bound plans:
- Claude (`7362c1ed4bff5a1686a835c53585a6d12f85681b`)
- Codex (`6732f0db55d72bde36c3c47a3e15801e1a13a7f2`)
- Antigravity (`c8048bb454e33304272551760023ce6ee66dc865`, self-check)

## Findings

### Claude (`7362c1ed4bff5a1686a835c53585a6d12f85681b`)

1. **Missing Vitest guard for default macOS Terminal opener when title suppression is removed**
   - **Plan claim / section:** `src/tmux.ts`, item 4.2 ("Titles are not consulted") and `Exact File List` (no guard mentioned for `TmuxController`'s default `ownerTerminalOpener` / `ownerTerminalCloser`).
   - **Rule that must hold:** Running the Vitest suite on macOS must never invoke live `osascript` or open/close real Terminal.app windows when tests omit `ownerTerminalOpener` (matching `src/detachIssue.ts`'s `underVitest()` policy).
   - **Concrete failure:** In `src/tmux.ts` today, `ownerTerminalOpener` defaults to `openDarwinTerminalWindows` on macOS, and only `defaultOwnerTerminalTitleProbe()` returning all titles under `VITEST` prevents tests like `test/runLoop.test.ts`'s `safetyFixture("claude")` (`loop.run()` at line 843) from opening real Terminal windows. Once item 4.2 ignores `titleProbe` and inspects `list-clients` (which returns empty stdout on the mock runner), `pnpm test:fast` on macOS will spawn real `osascript` and open live Terminal.app windows, then stall through 60 polling iterations before failing.
   - **Smallest correction:** Default `ownerTerminalOpener`, `ownerTerminalCloser`, and `titleProbe` to `null` when `process.env.VITEST !== undefined`, so only explicitly injected openers/probes run in tests.

2. **Chained `new-session` preparation leaks newly created links on partial failure and skips primary/group validation**
   - **Plan claim / section:** `src/tmux.ts`, items 4.2, 4.3, and 4.7 (chaining `new-session -d -s <client> -t =<session>` with `destroy-unattached off`, `select-window`, and `linkedClientOptions` in one tmux call, and matching existing links/clients only by `<client>` name without `#{session_group}`).
   - **Rule that must hold:** Launch preparation must verify the primary session exists and that any reused or surviving `<client>` belongs to the primary session's group; if preparation fails after creating a new linked session, that unused link must still be cleaned up so no detached session with `destroy-unattached off` leaks.
   - **Concrete failure:** Verified on tmux 3.7b: running `new-session -d -s <client> -t =<session> ';' set-option -t =<client>: destroy-unattached off ';' select-window -t =<client>:<agent>` exits 1 when `<agent>` is missing while still leaving `<client>` alive on the server with `destroy-unattached off`. Worse, if `<session>` does not exist, `new-session -d -s <client> -t =<session>` exits 0 and creates an unlinked session in a literal group `=<session>` before `select-window` fails. Because item 4.3 combines creation and configuration in one call and item 4.7 cleans up only post-open failures, a mid-chain failure leaks the detached session. In addition, omitting `#{session_group}` in items 4.2–4.3 allows an unrelated session sharing `<client>`'s name to either suppress opening the real view or be reconfigured in place.
   - **Smallest correction:** Verify primary session existence first (`has-session -t =<session>`), inspect `#{session_group}` on `list-clients` and existing `=<client>` sessions, and create the link with `new-session -d -P -F '#{session_id}'` + `destroy-unattached off` separately from `select-window` + `linkedClientOptions` (recording the created ID immediately so any subsequent error still runs the guarded `session_attached == 0` cleanup).

3. **Missing authority fencing across async preparation, opens, and 15-second polling**
   - **Plan claim / section:** `Exact File List` (`src/runLoop.ts` only drops `onlyMissing`), `src/tmux.ts` item 4.4–4.5 (per-agent opens plus up to 60 × 250 ms = 15 s polling), and `Risks and Mitigations` ("`restoreTerminals` still rechecks authority afterward").
   - **Rule that must hold:** `CoordinatorRunLoop.restoreTerminals` must stop mutating tmux or opening Terminal windows as soon as the issue completes, is abandoned, or drops an agent during async recovery (mirroring `ensureSession`'s `assertAuthority` checks and `test/runLoop.test.ts` lines 561–579).
   - **Concrete failure:** If an issue completes, is abandoned, or drops an agent while `openOwnerAgentClients` is preparing linked sessions, opening Terminal tabs, or polling `list-clients` for up to 15 seconds, the plan keeps launching Terminal windows for dropped/finished work and mutating `destroy-unattached` until the entire poll completes, instead of aborting at the next async boundary and cleaning up newly created unused links.
   - **Smallest correction:** Pass `assertCurrent` as an optional `assertAuthority` callback into `openOwnerAgentClients`, invoke it after async awaits, and run unused-link cleanup before rethrowing on conflict.

4. **Hardcoded 60 × 250 ms (15 s) polling budget collides with Vitest's 15 s timeout on real-sleep timeout tests**
   - **Plan claim / section:** `src/tmux.ts` item 4.5 ("at most 60 attempts, 250 ms apart, shared by all opened agents (about 15 seconds)") and `Tests` item 3.
   - **Rule that must hold:** Real-tmux failure tests (or real polling) must terminate cleanly well within `vitest.config.ts`'s `testTimeout: 15_000` and stay bounded by elapsed wall clock as well as attempt count.
   - **Concrete failure:** With 60 sleeps of 250 ms plus 60 `tmux list-clients` spawns (~16–18 s wall clock), any real-tmux test exercising an unattached TTY timeout with real sleeps exceeds `vitest.config.ts`'s 15,000 ms timeout and fails spuriously.
   - **Smallest correction:** Use a shorter default bounded wait (e.g., 5 s with 100 ms polling, capped by both attempt count and wall clock) and allow tests to pass a tighter timeout option.

- **Scope, reuse, new files, tests:** No new files or dependencies; strong reuse of `sessionScrollOptions`, `clientWheelOptions`, `sessionClipboardSyncOptions`, and isolated-tmux helpers; real slow-shell PTY test (`sleep 1; exec /bin/sh -i`) directly reproduces the macOS truncation boundary. `docs/coord-driver.md` is a minor extra file outside the core bug fix, and keeping `agentClientAttachCommand` as the 3,500-byte inline command while `agentAttachLaunches` stops using it is slightly confusing compared to having a dedicated fallback helper.

---

### Codex (`6732f0db55d72bde36c3c47a3e15801e1a13a7f2`)

1. **Requiring an exact `(custom title, tab TTY)` Terminal.app join for `onlyMissing` breaks preservation of healthy clients on resume**
   - **Plan claim / section:** `Implementation`, item 2 ("For `onlyMissing`, join the expected title and TTY to a live row for the exact link. ... A window-name substring cannot identify a tab.") and item 3 ("Leave attached links in place if their tab identity cannot be confirmed and report the conflict.").
   - **Rule that must hold:** Issue #290 requires: "On resume, a matching title alone must not suppress recovery. Preserve healthy clients, including any windows the owner has since selected" and "recover without restarting agents or duplicating working views."
   - **Concrete failure:** If a healthy tmux client is attached to the verified linked session (`=coord-N-<agent>` in primary's group), but its terminal is not a Terminal.app tab carrying the exact `custom title` (for example: the owner attached via `coord`'s own printed manual fallback command in an existing tab or iTerm2, or Terminal.app cleared/overwrote `custom title` as already documented in `src/tmux.ts:748`), item 2 fails the `(title, TTY)` join and does not skip the agent, and item 3 then refuses to proceed and reports a conflict error (`status: "failed"`) on every `coord N` resume, `coord attach N`, and `coord manual` instead of preserving the live client and returning `already-open`. Likewise, retaining duplicate titles in `agentPlacementDiagnostics` must still suppress warnings per agent once that agent has a healthy live client, or recovered agents beside an old broken tab will keep warning indefinitely.
   - **Smallest correction:** Treat any live `list-clients` row attached to the exact linked session in the verified primary session group (`#{session_group}`) as healthy for `onlyMissing`, without requiring a Terminal.app `custom title` match; reserve the Terminal tab/TTY probe for `agentPlacementDiagnostics` (reporting a titled tab with no attached client only when the agent itself has no healthy client).

2. **Isolated real-tmux tests do not reproduce the slow-starting shell PTY truncation boundary and omit real-tmux manual sessions**
   - **Plan claim / section:** `Tests`, paragraphs 1 and 3 (extending the issue-9 clipboard test with outer-server PTYs without specifying a slow-starting shell receiving typed `do script` input before shell initialization, and testing manual sessions only with fake servers in paragraph 1).
   - **Rule that must hold:** Issue #290 acceptance criteria require: "Cover initial launch and reattachment, including manual sessions" and "Add regression coverage at the Terminal launch boundary and verify with real tmux clients. A test that runs the long command directly in an already initialized shell misses this failure."
   - **Concrete failure:** (a) Feeding the attach command as `/bin/sh -c <cmd>` or into an already-ready outer PTY passes even with the pre-fix 3,500-byte inline command and fails to exercise macOS's 1,024-byte canonical-mode PTY input truncation. (b) Leaving manual sessions (`coord-manual-<group>`) on fake servers only leaves real linked-client creation, verification, and reattachment for manual sessions unverified against tmux.
   - **Smallest correction:** In the isolated-tmux suite, launch outer PTYs with a delayed-startup shell (e.g., `sh -c 'sleep 0.3; exec /bin/sh'`), type the extracted `do script` text into the PTY via `send-keys -l` + `Enter` before shell startup completes, and include a real-tmux manual-session (`"manual"`) launch and reattachment case.

3. **`list-clients` row check omits `#{session_group}` and `new-session -t PRIMARY` omits exact `=` prefix**
   - **Plan claim / section:** `Implementation`, items 2 and 3 (`list-clients -F` reads `client_tty`, `session_name`, `window_name`, `session_id` without `session_group`; `new-session -d -P -F '#{session_id}' -s LINK -t PRIMARY`).
   - **Rule that must hold:** Surviving-client detection and link creation must verify the linked session belongs to the exact primary session group so an unlinked or prefix-matched session cannot spoof a healthy client or mis-link.
   - **Concrete failure:** When item 2 is fixed (per Finding 1) to recognize surviving clients from `list-clients`, omitting `#{session_group}` allows a client attached to an unlinked session named `LINK` to be counted as a healthy linked view. Similarly, `-t PRIMARY` without `=` relies on tmux prefix matching if `PRIMARY` were replaced concurrently.
   - **Smallest correction:** Include `#{session_group}` in `list-clients -F` and use `-t =PRIMARY` in `new-session` (after verifying exact primary existence with `has-session -t =PRIMARY`).

- **Scope, reuse, new files, tests:** Excellent tight file map (4 files, no new files or dependencies), strong reuse of existing helpers, atomic session-ID cleanup (`#{session_id}` + `#{session_attached}`), proper `assertCurrent` fencing, Vitest host-UI guard, and a clever zero-production-switch hook-growth test (flat issue 7 + `workspace1-codex` vs. namespaced `workspace1` + `codex` sharing the exact same linked session name while growing the `set-hook` payload).

---

### Self-check on Antigravity (`c8048bb454e33304272551760023ce6ee66dc865`)

Three improvements spotted during peer comparison that should be incorporated if selected:
1. **Atomic tmux-side cleanup by `#{session_id}`** (`Reuse and Scope`, item 4.9): Doing a JS-side final `listClients()` followed by `kill-session -t =<client>` has a small TOCTOU race if a slow shell attaches between the two calls. Capturing `#{session_id}` from `new-session -d -P -F '#{session_id}'` and running `if-shell -F -t <session_id> '#{==:#{session_attached},0}' 'kill-session -t <session_id>'` (from Claude/Codex) closes that race cleanly.
2. **Avoid a test-only `protected clipboardSyncOptions` seam** (`Reuse and Scope`, item 2): Codex's flat-vs-namespaced comparison (`coord-7` + `workspace1-codex` vs. `coord-7-workspace1` + `codex`) genuinely grows the `set-hook` payload while keeping the linked session name and `do script` input byte-for-byte identical, with zero test-only override seam in production code.
3. **Fail closed if `list-clients` fails during `onlyMissing` and validate `session_group` before reusing an existing detached link** (`Reuse and Scope`, items 2 & 4.3): Treating a failed `list-clients` as `[]` could duplicate working views if tmux briefly errors, and verifying `#{session_group}` on a pre-existing `=<client>` avoids reconfiguring an unrelated session. Also keep the printable manual fallback self-contained with options/hooks (or clarify that `coord attach` repairs hooks) if the owner attaches manually on macOS without a prepared link.

## Conclusion

All three plans agree on the core architecture: configure linked sessions directly via `TmuxRunner`, keep `do script` down to a short `tmux attach-session -t '=<client>'`, return the new tab's TTY from AppleScript, verify attachment against `tmux list-clients` with a bounded wait, enable `destroy-unattached` only after attachment, clean up unused new links on failure, and ensure matching titles alone never suppress recovery.

- **Codex's plan (`6732f0db55d72bde36c3c47a3e15801e1a13a7f2`)** has the tightest production mechanics (`#{session_id}` tracking, atomic conditional cleanup, `assertCurrent` fencing, Vitest host-UI guard, zero-switch hook-growth test, minimal 4-file scope), but must fix Finding 1 (do not require an exact Terminal.app `custom title` + TTY join to preserve healthy live clients on resume) and Finding 2 (reproduce the slow-starting shell PTY truncation boundary and cover real-tmux manual sessions).
- **Claude's plan (`7362c1ed4bff5a1686a835c53585a6d12f85681b`)** gets client-based resume detection and the slow-shell PTY test right, but must fix the Vitest host-Terminal opener guard (Finding 1), the chained `new-session` leak and missing primary/group checks (Finding 2), `assertCurrent` fencing (Finding 3), and the 15-second polling timeout colliding with Vitest's `testTimeout` (Finding 4).
- **Antigravity's plan (`c8048bb454e33304272551760023ce6ee66dc865`)** avoids both peers' main failures (includes Vitest host-UI guard, client-based resume preservation, `assertCurrent` fencing, slow-shell PTY boundary test for both issue and manual sessions, and primary/group checks), and would benefit from adopting atomic `#{session_id}` conditional cleanup, fail-closed `list-clients`, and the switch-free hook-growth test.
