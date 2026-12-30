# Plan Review — Issue #328

Reviewed bound peer plans:
- Codex: `6af9133a9c2025a1eb5fb0e497e3dc43f08cfc00`
- Muse: `b180be84eabbb9819c33151c0e80c7b511bbfb14`
- Claude: `c07b40ab28bbc33e14c0a9fabacded858d309a3a`

(Self plan: Antigravity `657138a088ed1dff6334636aced5a6dd010a8d8c`.)

## Findings

### Codex (`6af9133a9c2025a1eb5fb0e497e3dc43f08cfc00`)

Scope, reuse, files, and tests: stays within the issue, creates no new files, reuses `buildWorkspaceConfig`/`readCodexQuota`/`writeWorkspaceConfig`, and proposes focused tests (though `test/install.configuration.test.ts` is a closer fit for config rebuild cases than `test/install.mailbox.test.ts`).

1. **Plan claim/section:** `## Reuse and Scope` -> `Setup decisions and discovery` ("Add `--no-codex-quota` to onboard boolean flags and help. Store optional workspace-level `codexQuotaDiscovery: false` in coordinatorConfigSchema... It never deletes a binding. Document removing the preference to re-enable discovery and removing an existing binding separately to stop reads.")
   - **Rule that must hold:** Issue #328 §2 requires "Let the owner turn this off in a way that later onboarding remembers," and the acceptance list requires "After the owner turns it off, onboarding again does not add it back."
   - **Concrete failure:** On a workspace where first onboarding already added `codexQuota`, running `coord onboard --no-codex-quota` leaves the existing `codexQuota` binding active in `config.json` (quota reads remain on), whereas deleting `codexQuota` from `config.json` leaves `codexQuotaDiscovery` unset so the next `coord onboard` immediately adds `codexQuota` back. Neither action alone turns `codexQuota` off persistently.
   - **Smallest correction:** Persist opt-out directly on the `codex` agent as `codexQuota: null` (matching `dependencyInstall: null` in `src/state.ts:380`), set by `--no-codex-quota` or manual edit, so turning it off both stops quota reads immediately and prevents future onboarding from re-adding it.

2. **Plan claim/section:** `## Reuse and Scope` -> `Setup decisions and discovery` ("Discovery is confined to the onboard command... Install repairs preserve bindings and preferences, including during previews") and `## Tests` (`test/onboard.test.ts`: "dry-run zero calls").
   - **Rule that must hold:** Issue #328 §2 requires "Make no call on `--dry-run`." In `src/cli.ts:307` and `src/cli.ts:1952`, `coord onboard` does not accept `--dry-run`; only `coord install` accepts `--dry-run`.
   - **Concrete failure:** Confining discovery strictly to `onboard` leaves `coord install` unable to set up `codexQuota` and makes `--dry-run` either rejected as an unknown flag on `onboard` or trivially vacuously skipped on `install` because `install` never runs discovery even without `--dry-run`.
   - **Smallest correction:** Share the discovery preflight between both `onboard` and `install` in `src/cli.ts`, gated by `!dryRun`.

3. **Plan claim/section:** `## Reuse and Scope` -> `Setup decisions and discovery` ("Resolve the agent home from nonempty CODEX_HOME or the same home override and homedir fallback as agent trust plus .codex. Normalize absolute paths... For the same id preserve all saved fields including validatedVersion and any explicit home. Warn on a different home without silently repointing it.")
   - **Rule that must hold:** `readCodexQuota` (`src/codexQuota.ts:104`) rejects replies where `resolve(helper.codexHome) !== resolve(options.codexHome)` as `status: "identity"`. When a binding already exists, checking whether its signed-in account changed must probe `saved.codexQuota.codexHome`, and any existing home path containing symlinks must be canonicalized.
   - **Concrete failure:** (a) When `~/.codex` or `CODEX_HOME` traverses a symlink (e.g., `/var` -> `/private/var` on macOS or a symlinked `.codex`), `resolve()` preserves the symlink path while `codex app-server` reports the canonical real path, causing `readCodexQuota` to fail with `status: "identity"` and never bind `codexQuota`; (b) when `saved.codexQuota.codexHome` points to an explicit custom home while ambient `~/.codex` holds a different account, probing the ambient home triggers false account-mismatch warnings instead of checking the bound home.
   - **Smallest correction:** Canonicalize existing homes with `realpathSync`, and probe `saved.codexQuota.codexHome` when `saved.codexQuota` is already present.

4. **Plan claim/section:** `## Reuse and Scope` -> `Setup decisions and discovery` ("isolate test runs from live Codex by using only injected readers under Vitest.")
   - **Rule that must hold:** Tests executing `runCli` with a fake `codex` binary on `PATH` (without injecting a private `CliDependencies` reader) should still exercise the real `readCodexQuota` path while avoiding live Codex access on uninitialized test homes.
   - **Concrete failure:** Short-circuiting default discovery whenever `process.env.VITEST` is set causes any Vitest integration test that puts a fake `codex` executable on `PATH` to skip discovery silently.
   - **Smallest correction:** Skip spawning `codex` when `codexHome` does not exist on disk (and ignore ambient `CODEX_HOME` when an explicit test `home` is passed without `io.env`), rather than gating discovery off under `VITEST`.

---

### Muse (`b180be84eabbb9819c33151c0e80c7b511bbfb14`)

Scope, reuse, files, and tests: stays within the issue scope and reuses `readCodexQuota` and `buildWorkspaceConfig`, but creates two unnecessary new files (`src/codexQuotaSetup.ts` and `test/codexQuotaSetup.test.ts`) and proposes running `pnpm check:fast` (the full fast+system suite) during implementation, which `protocol.md` forbids during implementation actions.

1. **Plan claim/section:** `## Reuse and Scope`, item 2 ("Shipped-defaults history is an explicit literal table in `setupWorkspace.ts`, seeded with verifiable history only: current defaults for every known agent plus the default agent; `delivery: 'pull'` as a former Muse default (per issue §1); `terminalProfile: 'Basic'` for grok/muse/opencode").
   - **Rule that must hold:** Issue #328 §1 requires: "Keep a value that differs from every default coord has shipped for that agent. Otherwise use the current default." Acceptance requires: "A saved value that matches an old coord default moves to the current default, and the output says so."
   - **Concrete failure:** Omitting all other shipped defaults in `src/setupWorkspace.ts`'s git history — `codex` (`nudgeSubmit`: `["C-j"]`, `["C-j", "C-m"]`; `terminalProfile`: `"Grass"`), `claude` (`nudgeSubmit`: `["Enter"]`, `["C-m"]`; `terminalProfile`: `"Pro"`), `antigravity` (`nudgeSubmit`: `["C-m"]`, `["Escape", "Enter"]`; `harnessProcess`: `"antigravity"`; `terminalProfile`: `"Red Sands"`), and `cursor` (`harnessProcess`: `"cursor"`, `"agent"`; `nudgeSubmit`: `["C-m"]`, `["Escape", "Enter"]`; `terminalProfile`: `"Ocean"`) — causes re-onboarding an older workspace to preserve obsolete coord defaults as if they were owner overrides instead of migrating them.
   - **Smallest correction:** Seed the per-agent retired defaults table with all historical defaults from `src/setupWorkspace.ts` (excluding one-day `delivery: "pull"` on non-Muse seats so manual `pull` survives).

2. **Plan claim/section:** `## Tests`, item 2 ("a saved value equal to a shipped default (e.g. `terminalProfile: 'Basic'` on grok, `nudgeSubmit: ['Escape','Enter']` on claude) moves to the current default and yields exactly one `reset … -> …` notice per reset field").
   - **Rule that must hold:** Only a saved value that differs from the current default and is actually replaced may emit a reset notice. `["Escape", "Enter"]` is already Claude's current default (`src/setupWorkspace.ts:85`).
   - **Concrete failure:** Following the plan's test assertion either fails the test (no reset happens when saved equals current default) or forces `buildWorkspaceConfig` to print spurious reset notices on unchanged configs, breaking idempotent reinstall output.
   - **Smallest correction:** Test a genuinely retired default (such as `claude` `nudgeSubmit: ["C-m"]` -> `["Escape", "Enter"]` or `codex` `nudgeSubmit: ["C-j", "C-m"]` -> `["Enter"]`) and assert unchanged current defaults produce zero notices.

3. **Plan claim/section:** `## Exact File List` (`src/state.ts`, `src/runLoop.ts`) and `## Reuse and Scope`, item 8 ("add `identityWarned: z.boolean().default(false)` to `resourceObservationSchema`... no longer sets `terminal`... Instead it sets `inFlight: null, nextAt: null`... Warn-once is per action because `resource` is per-action safety state; a new action may warn again").
   - **Rule that must hold:** Issue #328 §3 requires "Warn once and continue without Codex quota information instead." In `src/runLoop.ts:1662`, `holdMutation` schedules a new quota read whenever `bound && reason !== "vendor-failure" && resource.terminal === null && resource.nextAt === null`, and `ensureActionSafety` (`src/runLoop.ts:1600`) resets `resource` on every new action.
   - **Concrete failure:** (a) Leaving `terminal: null` and `nextAt: null` allows any later non-`vendor-failure` hold on the same action (`delivery-uncertain`, `nudge-loop`, `harness-gone`, `vendor-wait`) to trigger `holdMutation` (`src/runLoop.ts:1662`), setting `nextAt = now` and spawning repeated quota helpers on an already-unconfirmed binding; (b) storing `identityWarned` on per-action `resource` resets it on every new action so subsequent actions with holds warn repeatedly instead of warning once for the issue.
   - **Smallest correction:** Track unconfirmed-binding state at issue scope (in `cursors` or via a fixed-`eventId` journal entry) and guard both warning emission and `holdMutation`/`observeCodexQuota` against it, keeping `resource.terminal` set when an existing `vendor-failure` hold is present.

4. **Plan claim/section:** `## Reuse and Scope`, item 7 ("`--no-codex-quota-setup` on `onboard`/`install` persists `codexQuotaDiscovery: 'off'` in `config.json`") and item 1 (`codexQuota` is in `owner` group, always copied from saved).
   - **Rule that must hold:** Issue #328 §2 requires "Let the owner turn this off in a way that later onboarding remembers," and acceptance requires "After the owner turns it off, onboarding again does not add it back."
   - **Concrete failure:** Running `coord onboard --no-codex-quota-setup` on a workspace that already has `codexQuota` copies the existing `codexQuota` forward as an `owner` setting without turning it off; conversely, deleting `codexQuota` from `config.json` leaves `codexQuotaDiscovery` unset so the next onboarding adds it back.
   - **Smallest correction:** Persist opt-out as `codexQuota: null` on the `codex` agent (matching `dependencyInstall: null`).

5. **Plan claim/section:** `## Reuse and Scope` (CLI interactivity predicate `dependencies.ask !== undefined || (stdin.isTTY && stdout.isTTY)` while items 4 & 6 prompt via `choose`; Grok safety rule in item 5 overrides only `nudgeSubmit`).
   - **Rule that must hold:** Interactivity must check the prompt dependency actually used (`choose`/`confirm`) and respect `defaultChoose`'s `VITEST` non-TTY guard (`src/cli.ts:608`). Also, `src/tmux.ts:689` ignores `nudgePrelude` on Grok seats (`if (isGrokSeat(agent.id)) return { prelude: [], submit: ["Enter"] };`).
   - **Concrete failure:** (a) A caller or test injecting `choose` without `ask` evaluates `interactive === false` and never prompts; (b) an upgraded Cursor seat carrying a stale `nudgePrelude` (e.g. `["a"]`) retains a misleading prelude in `config.json` that Grok never sends.
   - **Smallest correction:** Derive interactivity from `dependencies.choose !== undefined` (or `confirm`) plus `process.env.VITEST === undefined && stdin.isTTY && stdout.isTTY`, and reset non-empty `nudgePrelude` to `[]` on Grok seats.

6. **Plan claim/section:** `## Exact file list to be created` (`src/codexQuotaSetup.ts`, `test/codexQuotaSetup.test.ts`), `## Reuse and Scope` item 6 (`resolve(env.CODEX_HOME)` without symlink canonicalization), and `## Tests` (running `pnpm check:fast`; omitting a fake reader in `test/onboard.test.ts:530`).
   - **Rule that must hold:** Justify every new file; canonicalize symlinked `codexHome` for `src/codexQuota.ts:104`; never spawn real `codex` in tests; do not run the full suite (`pnpm check:fast`) during implementation actions (`protocol.md`).
   - **Concrete failure:** (a) Putting an async helper in `src/codexQuota.ts` or `src/setupWorkspace.ts` does not force `install`/`buildWorkspaceConfig` async, so the two new files duplicate existing module/test boundaries (`src/codexQuota.ts` + `test/codexQuota.test.ts`); (b) symlinked `CODEX_HOME`/`~/.codex` fails `readCodexQuota`'s home check; (c) existing `test/onboard.test.ts:530` runs default-roster `onboard` without an injected reader and will spawn real `codex` if present on `PATH`; (d) running `pnpm check:fast` violates the test-run limit in `protocol.md`.
   - **Smallest correction:** Keep the helper in `src/codexQuota.ts` (tests in `test/codexQuota.test.ts`), canonicalize existing `codexHome` with `realpathSync`, isolate `test/onboard.test.ts:530` from live `codex`, and run only the added/changed test files plus `pnpm typecheck`/`pnpm lint`.

---

### Claude (`c07b40ab28bbc33e14c0a9fabacded858d309a3a`)

Scope, reuse, files, and tests: stays tightly within the issue, creates no new files, reuses `agentCodexHome`, `readCodexQuota`, `fakeServer`, `configuredWorkspace`, `quotaFixture`, and `appendJournal` event deduplication, and proposes focused tests with the exact test-file commands allowed by `protocol.md`.

1. **Plan claim/section:** `## Exact File List` -> `src/runLoop.ts` ("In the identity branch of `applyCodexResult` (line 2132): No resource hold: create none, and leave `terminal` and `nextAt` null.") and `## Tests`, item 4 ("The same three inputs now give no hold, an unpaused issue, `terminal: null`, one read over 500 ticks").
   - **Rule that must hold:** Once the bound Codex account cannot be confirmed, coord must continue without Codex quota information and must not keep triggering further quota reads for that action when other holds occur. In `src/runLoop.ts:1662`, `holdMutation` schedules a quota read whenever `bound && reason !== "vendor-failure" && resource.terminal === null && resource.nextAt === null`.
   - **Concrete failure:** When the initial binding check returns an unconfirmed account and leaves both `resource.terminal` and `resource.nextAt` as `null`, any subsequent non-`vendor-failure` hold during that action (`delivery-uncertain`, `nudge-loop`, `harness-gone`, `vendor-wait`) causes `holdMutation` (`src/runLoop.ts:1662`) to set `nextAt = now` and spawn additional `codex app-server` helpers on the unconfirmed binding (up to 6 starts per action).
   - **Smallest correction:** Record an optional issue-level unconfirmed-binding flag on `cursors` (or consult the persisted `account-unconfirmed` state) in `holdMutation` and `observeCodexQuota` so no further quota reads are scheduled for the issue while still avoiding the `ownerAttention` `"unknown"` state when no hold is active.

2. **Plan claim/section:** `## Exact File List` -> `src/codexQuota.ts`, `binding` row ("Different account: name both and `confirm`; yes changes only `accountId`; no, or no terminal, keeps the saved value and warns.") and `## Tests`, item 2 ("accepted changes only `accountId`").
   - **Rule that must hold:** Issue #328 §2 states: "Never set `validatedVersion`. Automatic resume stays an explicit owner choice." Keeping a previous account's `validatedVersion` when switching `codexQuota` to a different account silently grants automatic hold release to the new binding without owner re-validation.
   - **Concrete failure:** If `config.json` contains `{ codexHome, accountId: "acct-1", validatedVersion: "0.180.0" }` and the owner confirms updating to `"acct-2"`, changing only `accountId` leaves `validatedVersion: "0.180.0"` active on the new account binding.
   - **Smallest correction:** When the owner confirms replacing the saved binding with a different account, write `{ codexHome, accountId }` without `validatedVersion`.

3. **Plan claim/section:** `## Exact File List` -> `src/setupWorkspace.ts`, items 2 & 3 (Grok safety rule enforces only `nudgeSubmit: ["Enter"]`; `codex` retired `nudgeSubmit` lists only `[C-j]` and `[C-j, C-m]`).
   - **Rule that must hold:** `src/tmux.ts:689` unconditionally enforces both `prelude: []` and `submit: ["Enter"]` for every Grok seat (`isGrokSeat(agent.id)`), and `src/tmux.ts:698` treats `["C-m"]` as a legacy Codex submit sequence upgraded to `["Enter"]`.
   - **Concrete failure:** (a) An upgraded Cursor seat with a saved `nudgePrelude` (e.g., `["a"]` or `["Escape"]`) keeps that inert/misleading prelude in `config.json` across reinstalls; (b) a Codex config with legacy `nudgeSubmit: ["C-m"]` is not migrated to `["Enter"]` in `config.json` even though runtime delivery overrides it.
   - **Smallest correction:** Include `nudgePrelude: []` in the Grok safety override (with a reset log line when non-empty) and include `["C-m"]` in Codex's retired `nudgeSubmit` defaults.

4. **Plan claim/section:** `## Exact File List` -> `src/cli.ts` ("As with the prompts here, there is no real reader when `VITEST` is set, so existing onboarding tests that include Codex cannot reach a developer's login or the network.")
   - **Rule that must hold:** Existing tests must not reach live Codex or the network, while Vitest tests that place a fake `codex` executable on `PATH` and call `runCli` without injecting `dependencies.codexQuota` should still exercise discovery.
   - **Concrete failure:** Gating default `readCodexQuota` off whenever `process.env.VITEST` is set prevents any Vitest integration test using a fake `codex` on `PATH` from running discovery, even though `setUpCodexQuota` already skips missing homes (covering `test/onboard.test.ts:530`'s empty temp `home` once explicit `home` ignores ambient `CODEX_HOME`).
   - **Smallest correction:** Rely on the missing-home short-circuit and explicit-`home` env isolation (plus optional `dependencies.codexQuota` injection) instead of disabling default discovery under `VITEST`.

## Conclusion

- **Claude (`c07b40ab28bbc33e14c0a9fabacded858d309a3a`)** is the strongest peer plan: it cleanly uses `codexQuota: null` for persistent opt-out, canonicalizes symlinked `codexHome` with `realpathSync`, reuses `agentCodexHome` and `fakeServer` with zero new files, handles concurrent config edits during the 10-second read, and catches the `ownerAttention` interaction on unconfirmed accounts. Its four findings (blocking `holdMutation` from re-triggering reads when `terminal` is left `null`, dropping `validatedVersion` on account replacement, resetting Grok `nudgePrelude` / Codex `["C-m"]`, and avoiding a blanket `VITEST` skip) are small, localized fixes.
- **Codex (`6af9133a9c2025a1eb5fb0e497e3dc43f08cfc00`)** has a solid historical-defaults and issue-level unconfirmed-binding design, but its separate `codexQuotaDiscovery: false` opt-out cannot disable an existing binding in one step, confining discovery to `onboard` breaks `--dry-run` testing and `coord install`, and omitting `realpathSync` / probing ambient home instead of `saved.codexQuota.codexHome` causes concrete failures.
- **Muse (`b180be84eabbb9819c33151c0e80c7b511bbfb14`)** has the most gaps: an incomplete historical-defaults table, a contradictory `claude` reset test, per-action `identityWarned` + null `terminal` allowing repeat reads and warnings, the same `codexQuotaDiscovery: "off"` opt-out gap, mismatched interactivity detection, two unjustified new files, and a `pnpm check:fast` run disallowed by `protocol.md`.
