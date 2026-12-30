# Plan — issue 328: keep agent settings on re-onboarding, set up `codexQuota`

Baseline: `1f678d1a8c08d38f74fbd9d20db5d522f48cfb62`. All line numbers refer to it.

## Exact File List to be changed or deleted

No file is deleted.

### `src/state.ts`

- `agentConfigSchema.codexQuota` becomes `.nullable().optional()`. `null` means
  the owner turned it off; absent means never set up. This is the convention
  `dependencyInstall` already uses. Update the comment that says coord never
  discovers a home or account: onboarding may, a running issue may not.
- The "only valid on the codex agent" refinement stays and also covers `null`.

### `src/setupWorkspace.ts`

1. Assign every agent setting to a group, checked by the compiler:

   ```ts
   const AGENT_SETTING_GROUPS = {
     id: "derived", root: "derived", launcher: "derived",
     codexQuota: "owner", model: "owner", xterm: "owner",
     delivery: "default", nudgePrelude: "default", nudgeSubmit: "default",
     harnessProcess: "default", terminalProfile: "default"
   } as const satisfies Record<keyof AgentConfig, "derived" | "owner" | "default">;
   ```

   The builder iterates this map to copy `owner` settings and resolve `default`
   ones, so an entry decides behavior and is not only documentation. A new
   schema key without an entry fails `tsc`. `id` and `launcher` keep coming from
   the seat, so the saved Grok/Cursor identity is unchanged.
2. Add `previousAgentDefaults(agent)` beside `agentOwnerUiDefaults`: the retired
   defaults, taken from the history of this file.

   | Agent | Retired defaults |
   | --- | --- |
   | `claude` | `delivery` `nudge`; `nudgeSubmit` `[Enter]`, `[C-m]`; profile `Pro` |
   | `codex` | `nudgeSubmit` `[C-j]`, `[C-j, C-m]`; profile `Grass` |
   | `cursor` | `harnessProcess` `cursor`, `agent`; `nudgeSubmit` `[C-m]`, `[Escape, Enter]`; profile `Ocean` |
   | `antigravity` | `harnessProcess` `antigravity`; `nudgeSubmit` `[C-m]`, `[Escape, Enter]`; profile `Red Sands` |
   | `grok`, `muse`, `opencode` | profile `Basic` (replaces the `migrateBasic` special case) |
   | any other id | `nudgeSubmit` `[Enter]`, `[C-m]` |

   `pull` was also the default for Codex, Antigravity and Cursor for one day
   (2026-08-11 to 2026-08-12). It is deliberately **not** listed, with a comment:
   the issue's acceptance list requires `pull` to survive on those agents, and
   resetting it would let coord type into an agent the owner made manual.
3. In `buildWorkspaceConfig`, resolve each `default` setting in this order:
   - A safety rule wins: OpenCode `delivery` is `pull`; a Grok seat's
     `nudgeSubmit` is `["Enter"]`.
   - An absent saved value gives the current default.
   - A saved value equal to a retired default gives the current default.
   - Any other saved value is kept.

   Compare by JSON value because key lists are arrays. Every saved value that is
   replaced prints one line through a new optional `log` on `WorkspaceConfigInput`:
   `Agent claude: terminalProfile "Pro" -> "Claude 1" (current coord default)`.
   A safety override says so instead of "current coord default".
4. Muse `pull`: use `agentSettings.museDelivery` when the owner answered.
   Otherwise keep `pull` and print a warning that it may be the old default and
   how to change it.
5. Add optional `agentSettings` (`AgentSettingChoices`) to `WorkspaceConfigInput`:
   `{ reviewed: AgentConfig[] | null; codexQuota?: CodexQuota | null; museDelivery?: "pull" | "both" }`.
   When `codexQuota` is present it replaces the saved value for `codex`;
   otherwise the saved value is copied like any owner setting.

### `src/codexQuota.ts`

Add `setUpCodexQuota({ saved, home, read, confirm, log })`. It returns the
binding to write, or `undefined` for "no change". It makes at most one `read`
call, and never sets `validatedVersion`.

| Saved value | Behavior |
| --- | --- |
| `null` | No call. Print that quota setup is off and how to turn it back on. |
| absent | Canonicalize the agent's home with `realpathSync`, read once. On `ok` with an account ID, return `{ codexHome, accountId }` and print both. Otherwise print the reason, leave the setting out, continue. |
| binding | Read the **saved** home once. Same account: silent, no change. Different account: name both and `confirm`; yes changes only `accountId`; no, or no terminal, keeps the saved value and warns. Failed read or no ID: keep, print the reason. |

- Canonicalizing matters: Codex reports its resolved home, and `readCodexQuota`
  rejects a reply for a different path, so a symlinked `~/.codex` would
  otherwise never be set up. A missing home, or a relative `CODEX_HOME` (which
  the agent would resolve from its own clone), is a printed reason, not an error.
- The account ID comes only from `limits.accountId`. The login file is not read.

### `src/agentTrust.ts`

Export the existing `env.CODEX_HOME || join(home, ".codex")` expression as
`agentCodexHome(home, env)` and use it at its current call site, so folder trust
and quota setup cannot choose different homes.

### `src/install.ts`

- Add `agentSettings` to `InstallOptions` and `OnboardOptions`; `onboard`
  forwards it and `install` passes it, with `log`, to `buildWorkspaceConfig`.
- Before any effect, if `agentSettings` is present and `reviewed` differs from the
  agents in the config just read, stop with the existing "settings changed during
  onboarding, run again" error. A 10-second read must not overwrite an owner edit.

### `src/cli.ts`

- Add one async helper used by both `onboard` and `install`, run before the
  synchronous setup call as GitHub and check selection already are:
  - Muse on the roster with saved `pull`: ask through the existing `choose`.
    `null` (no terminal) leaves `museDelivery` unset.
  - Codex on the roster: call `setUpCodexQuota` with the existing `confirm`.
  - `--dry-run`: ask nothing and make no quota call; print that it was skipped.
- `--no-codex-quota` on both commands saves `codexQuota: null` without a call, so
  the owner can decline before the first read. Later onboarding remembers it.
  Removing the `null` from `config.json` turns setup back on.
- Add `codexQuota?: CodexQuotaReader` to `CliDependencies`. As with the prompts
  here, there is no real reader when `VITEST` is set, so existing onboarding tests
  that include Codex cannot reach a developer's login or the network. `home: null`
  also skips the check. As in `syncAgentTrust`, an explicit `home` ignores the
  ambient `CODEX_HOME`.
- Update `booleanFlags` and the help text.

### `src/runLoop.ts`

- `codexBinding` returns `?? undefined`, and the `bound` check in `holdMutation`
  (line 1660) becomes `!= null`, so `null` behaves as unbound.
- In the identity branch of `applyCodexResult` (line 2132):
  - **No resource hold:** create none, and leave `terminal` and `nextAt` null.
    Setting `terminal` would make `ownerAttention` show Codex as `unknown`
    for the whole action.
  - **Existing resource hold:** leave it and its evidence unchanged, and set
    `terminal` as today, so the owner releases it.
  - Both cases journal `resource-observation` with outcome
    `account-unconfirmed` and an `eventId` fixed per agent. `appendJournal`
    deduplicates by that ID.
- `observeCodexQuota` logs one `WARNING` only when that event was not already in
  the journal, so it appears once per issue, including after a restart.
- Remove the `auth-account` case from the local `evidence` helper, now unused.
- The stale-snapshot, reaping, budget and release branches are unchanged.

### `src/doctor.ts`

The missing-home check (line 392) skips a `null` setting.

### `docs/setup-workspace.md`

- Replace the statement at lines 433–436 that hand-edited policy is not retained.
  List the three groups, the printed resets and the Muse question.
- Document automatic `codexQuota` setup, `--no-codex-quota` and `null`.

### `docs/coord-driver.md`

- Delivery section (line 629): saved per-agent values survive reinstalling.
- Codex quota section (line 1338): discovery at onboarding only, the unconfirmed
  account warning, and that `validatedVersion` is still set only by the owner.

### Tests changed

`test/install.configuration.test.ts`, `test/codexQuota.test.ts`,
`test/cli.test.ts`, `test/runLoop.recovery.test.ts`, `test/state.test.ts`.

## Exact file list to be created

None. Every change belongs to an existing module or test file.

## Reuse and Scope

Reused without behavior changes:

- `readCodexQuota` and `CodexQuotaReader`: the bounded, reaped, read-only check.
- `agentOwnerUiDefaults`, `agentHarnessProcess`, `isGrokSeat`: current defaults.
- `choose` and `confirm` in `src/cli.ts`: both already have a safe answer
  without a terminal.
- `savedGitHubAccount`: already returns the saved config before any effect.
- `writeWorkspaceConfig`: locking, change detection and no-op second runs.
- `appendJournal` event identity: "warn once" across restarts.
- Test fixtures `configuredWorkspace`, `fakeServer`, `quotaFixture`,
  `describedProduct` and `recordedCommands`.

Boundaries:

- Started issues keep their saved settings; `start.json` is not rewritten.
- An agent left out of `--agents` is still removed with its settings, as today.
- Usage limits for Antigravity, Grok and Muse are out of scope.
- No version bump and no new dependency.

## Tests

All cases join existing files. None needs a real Git repository, a clone, the
network or a real Codex.

1. **`test/install.configuration.test.ts`**, using the pure `build({ saved })` of
   `configuredWorkspace`:
   - Table over all supported agents: `xterm`, a custom `terminalProfile` and
     custom nudge keys survive two builds, and the second build equals the first.
     Also `model` on Grok and OpenCode, and `codexQuota` (binding and `null`) on
     Codex. Grok's `nudgeSubmit` and OpenCode's `delivery` stay forced.
   - `delivery: "pull"` survives on Claude, Codex, Antigravity, Grok and a saved
     `cursor` seat.
   - Each retired default moves to the current one with exactly one line naming
     both values; an unchanged config prints nothing.
   - Muse `pull`: unanswered keeps it and warns; `both` changes it; `pull` keeps
     it without a warning.
2. **`test/codexQuota.test.ts`**, `setUpCodexQuota` through the real
   `readCodexQuota` and the existing `fakeServer`:
   - A signed-in account is added and printed, without `validatedVersion`; a
     second run with the result returns no change.
   - A symlinked home is saved as its real path.
   - API key, signed out, null account ID, missing command and missing home each
     add nothing and print a reason. A timed-out result uses a stub reader; the
     real timeout already has a test.
   - A saved `null` makes no request.
   - A different account: declined keeps the saved binding and warns; accepted
     changes only `accountId`.
3. **`test/cli.test.ts`**, beside the Terminal profile choice test, for both
   commands with `recordedCommands` and an injected reader:
   - The discovered binding reaches setup.
   - `--no-codex-quota` passes `null` and makes no call; `install --dry-run` and
     a roster without Codex make no call.
   - `CODEX_HOME` from the CLI environment is used, otherwise `~/.codex`.
4. **`test/runLoop.recovery.test.ts`**: replace "sends %s to the owner as an
   account hold", which asserts the behavior the issue removes. The same three
   inputs now give no hold, an unpaused issue, `terminal: null`, one read over
   500 ticks, and one warning, also after a new loop is created. Add one case: an
   exhausted hold followed by a different-account read keeps its hold and
   evidence, with no `hold-released` event.
5. **`test/state.test.ts`**: extend the existing `codexQuota` case to accept `null`
   on Codex and reject it on another agent.

The unassigned-setting acceptance example is covered by `satisfies` under
`pnpm typecheck`; a runtime test would only repeat it.

The implementer runs these five files in full, plus `pnpm lint` and
`pnpm typecheck`. The full suite belongs to the coordinator.

```sh
pnpm exec vitest run --config vitest.config.ts test/codexQuota.test.ts test/runLoop.recovery.test.ts test/state.test.ts
pnpm exec vitest run --config vitest.system.config.ts test/install.configuration.test.ts test/cli.test.ts
```

## Alternatives Rejected

- **Copy the whole saved agent over the new defaults.** Smallest, but retired
  defaults would never move forward and new settings would need no decision.
- **Record which values the owner changed.** Precise from now on, but existing
  configs have no such record, so the comparison would still be needed.
- **Treat the one-day `pull` default as retired for Codex and Antigravity.**
  Matches the general rule literally, but contradicts the acceptance example and
  fails in the unsafe direction.
- **Ask about `pull` on every agent.** Repeated prompts for a one-day-old
  default, where the acceptance list already gives the answer.
- **A separate `codexQuotaSetup: false` setting.** Two fields could disagree;
  `null` has one meaning and an existing precedent.
- **Make `install` asynchronous and discover inside it.** It changes a public
  synchronous API and its callers. The CLI already gathers async answers first.
- **Use the per-account reservation for the onboarding read.** Its key needs the
  account ID, which is unknown on first setup, and it would delay the first
  issue's own read by five minutes.
- **Mark an unconfirmed account `terminal`.** It avoids the hold but leaves Codex
  shown as `unknown` and blocks a later read after the owner switches back.

## Risks and Mitigations

- **The agent may use another home.** A running tmux server or custom launcher can
  have a different `CODEX_HOME` than the onboarding shell. The chosen home is
  printed, and an unconfirmed account now only warns.
- **An owner value that equals a retired default is reset**, for example Claude
  with `Pro`. The issue asks for this; the printed line shows how to restore it,
  but the next onboarding would reset it again. The docs say so.
- **Muse asks again** on each interactive run while `pull` is kept. The issue does
  not ask coord to remember the answer; keeping `pull` is always safe.
- **Onboarding can take up to 10 seconds longer** when Codex does not answer. The
  existing limit bounds it, and `--no-codex-quota` avoids it.
- **An onboarding read may overlap a running issue's read.** Both are read-only,
  request no token refresh and are reaped. The docs limit the one-helper guarantee
  to issues.
- **An older coord rejects `codexQuota: null`.** Only owners who turn setup off
  and then downgrade are affected; removing the field fixes it.
- **Relaxing the account rule could release a hold.** The identity branch never
  reaches the release code, and the added recovery test checks it.

## Conclusion

Three contained changes: a compiler-checked grouping that decides which agent
settings survive setup, one optional quota read before setup writes anything, and
a warning in place of a hold when the account is unconfirmed. They reuse the
existing reader, prompts, config writer and journal, add no files, and leave
started issues and the hold release rules unchanged.
