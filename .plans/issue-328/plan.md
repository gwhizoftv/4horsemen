# Plan — issue 328: keep agent settings on re-onboarding, set up `codexQuota`

Baseline: `1f678d1a8c08d38f74fbd9d20db5d522f48cfb62`. All line numbers refer to it.
Revises `c07b40ab28bbc33e14c0a9fabacded858d309a3a`.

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
   - A safety rule wins: OpenCode `delivery` is `pull`; a Grok seat (`grok` or a
     saved `cursor`) gets `nudgeSubmit` `["Enter"]` and `nudgePrelude` `[]`, the
     only keys `resolveNudgeKeys` ever sends it.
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
call, and never sets `validatedVersion`. `home` is the agent's current home.

| Saved value | Behavior |
| --- | --- |
| `null` | No call. Print that quota setup is off and how to turn it back on. |
| absent | Canonicalize the agent's home with `realpathSync`, read once. On `ok` with a usable account ID, return `{ codexHome, accountId }` and print both. Otherwise print the reason, leave the setting out, continue. |
| binding | Read the **saved** home once. Same account: no change. Different account: name both and `confirm`. Yes returns a **new** `{ codexHome, accountId }` with the saved home and **no** `validatedVersion`. No, or no terminal, keeps the whole saved binding and warns. Failed read or no usable ID: keep it all, print the reason. |

- Canonicalizing matters: Codex reports its resolved home, and `readCodexQuota`
  rejects a reply for a different path, so a symlinked `~/.codex` would
  otherwise never be set up. A missing home, or a relative `CODEX_HOME` (which
  the agent would resolve from its own clone), is a printed reason, not an error.
- With a saved binding, also compare its real path with the agent's current home.
  If they differ, warn and name both, even when the saved account still matches.
  Do not read the second home or change the binding. A symlink to the same
  directory is not a difference.
- The account ID comes only from `limits.accountId`. The login file is not read.
- A usable ID is nonblank after trimming. `parseCodexRateLimits` lets whitespace
  through but the config schema rejects it, which would abort setup. The check
  runs before any prompt or save.
- A `read` that rejects is handled like a failed read, with a one-line reason.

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
  synchronous setup call as GitHub and check selection already are. `install`
  takes part because it is the setup command that accepts `--dry-run`, for which
  the issue requires no call:
  - Muse on the roster with saved `pull`: ask through the existing `choose`.
    `null` (no terminal) leaves `museDelivery` unset.
  - Codex on the roster: call `setUpCodexQuota` with the existing `confirm`.
  - `--dry-run`: ask nothing and make no quota call; print that it was skipped.
- `--no-codex-quota` on both commands saves `codexQuota: null` without a call, so
  the owner can decline before the first read. It also replaces an existing
  binding, so one command stops all reads for later issues. Later onboarding
  remembers it.
  Removing the `null` from `config.json` turns setup back on.
- Add `codexQuota?: CodexQuotaReader` to `CliDependencies`, defaulting to
  `readCodexQuota`. It is not switched off under Vitest, so a test may put a fake
  `codex` on `PATH`. Existing tests stay away from a real login because:
  - `home: null` skips the check;
  - a home that does not exist is skipped before anything is started;
  - an explicit `home` ignores the ambient `CODEX_HOME`, using only an `env` the
    test passes itself;
  - the one existing test with Codex on its roster gets an injected reader.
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
- That event is the issue-level unconfirmed state. A small private helper looks it
  up in the journal; no cursor field is added. It is consulted only when needed,
  not on every tick:
  - `holdMutation` does not schedule a read when the event exists. Without this, a
    later unrelated hold would start another helper, because `terminal` is null.
  - `observeCodexQuota` clears a due `nextAt` instead of reading when it exists.
  - `observeCodexQuota` logs one `WARNING` only when the event is new.

  So reads and warnings stop for that agent for the rest of the issue, across new
  actions and restarts. The next issue checks again.
- Remove the `auth-account` case from the local `evidence` helper, now unused.
- The stale-snapshot, reaping, budget and release branches are unchanged.

### `src/doctor.ts`

The missing-home check (line 392) skips a `null` setting.

### `docs/setup-workspace.md`

- Replace the statement at lines 433–436 that hand-edited policy is not retained.
  List the three groups, the printed resets and the Muse question.
- Document automatic `codexQuota` setup on both commands, `--no-codex-quota`,
  `null`, the moved-home warning, and that accepting another account removes
  `validatedVersion`.

### `docs/coord-driver.md`

- Delivery section (line 629): saved per-agent values survive reinstalling.
- Codex quota section (line 1338): discovery during `onboard` or `install` only,
  the unconfirmed account warning, that reads stop for the rest of that issue, and
  that `validatedVersion` is still set only by the owner.

### Tests changed

`test/install.configuration.test.ts`, `test/codexQuota.test.ts`,
`test/cli.test.ts`, `test/onboard.test.ts`, `test/runLoop.recovery.test.ts`,
`test/state.test.ts`.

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
- `appendJournal` event identity and `readJournal`: the issue-level unconfirmed
  state, across actions and restarts.
- Test fixtures `configuredWorkspace`, `fakeServer`, `quotaFixture`,
  `describedProduct` and `recordedCommands`.

Boundaries:

- Started issues keep their saved settings; `start.json` is not rewritten.
- An agent left out of `--agents` is still removed with its settings, as today.
- Usage limits for Antigravity, Grok and Muse are out of scope.
- No version bump and no new dependency.

## Tests

All cases join existing files. None uses the network or a real Codex. Only the
extended onboarding test uses a real repository, which it already creates.

1. **`test/install.configuration.test.ts`**, using the pure `build({ saved })` of
   `configuredWorkspace`:
   - Table over all supported agents: `xterm`, a custom `terminalProfile` and
     custom nudge keys survive two builds, and the second build equals the first.
     Also `model` on Grok and OpenCode, and `codexQuota` (binding and `null`) on
     Codex. OpenCode's `delivery` and both key settings on `grok` and a saved
     `cursor` stay forced, with one reset line for each value replaced.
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
   - API key, signed out, null account ID, whitespace-only account ID, missing
     command and missing home each add nothing and print a reason. Timed-out and
     rejected reads use a stub reader; the real timeout already has a test.
   - A saved binding is kept whole for a null or whitespace-only ID and for a
     failed read, without a prompt.
   - A saved `null` makes no request.
   - A saved binding with `validatedVersion`: unchanged account and declined change
     (which is also the answer without a terminal) keep it whole; an accepted
     change saves only the home and new ID.
   - A different current home warns, makes one request to the saved home and
     changes nothing. A symlink to the saved home does not warn.
3. **`test/cli.test.ts`**, beside the Terminal profile choice test, for both
   commands with `recordedCommands` and an injected reader:
   - The discovered binding reaches setup.
   - `--no-codex-quota` passes `null` and makes no call, also over a saved
     binding. `install --dry-run` makes no call and asks nothing, with both a Muse
     `pull` and a Codex seat saved. A roster without Codex makes no call.
   - `CODEX_HOME` from the CLI environment is used, otherwise `~/.codex`; a
     relative one is skipped with a reason.
   - Owner edit during setup: with the real `install` and `onboard`, the injected
     reader changes the saved agents before answering. Setup fails with the
     "changed during onboarding" error, creates no clone and leaves the edit.
     Repeat for `install` with the edit made during the Muse question.
4. **`test/onboard.test.ts`**: extend the default-roster test, which already runs
   the full CLI, with an existing temporary Codex home and an injected reader. The
   binding is saved in `config.json` and printed. This also keeps that test away
   from a real Codex.
5. **`test/runLoop.recovery.test.ts`**: replace "sends %s to the owner as an
   account hold", which asserts the behavior the issue removes. The same three
   inputs now give no hold, an unpaused issue, `terminal: null`, one read over
   500 ticks, and one warning, also after a new loop is created. Add two cases:
   - After an unconfirmed read, an unrelated hold on the same action, then a new
     action with its own hold, then a new loop: still one read and one warning,
     no account hold, and the unrelated holds stay in place.
   - An exhausted hold with a matching `validatedVersion`, followed by a
     different-account read with otherwise clear limits, keeps its hold and
     evidence, with no `hold-released` event.
6. **`test/state.test.ts`**: extend the existing `codexQuota` case to accept `null`
   on Codex and reject it on another agent.

The unassigned-setting acceptance example is covered by `satisfies` under
`pnpm typecheck`; a runtime test would only repeat it.

The implementer runs these six files in full, plus `pnpm lint` and
`pnpm typecheck`. The full suite belongs to the coordinator.

```sh
pnpm exec vitest run --config vitest.config.ts test/codexQuota.test.ts test/runLoop.recovery.test.ts test/state.test.ts
pnpm exec vitest run --config vitest.system.config.ts test/install.configuration.test.ts test/cli.test.ts test/onboard.test.ts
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
  shown as `unknown` for the action, and it is lost when the next action starts.
- **Allow a new read on each later hold.** It would notice an owner switching back,
  but starts more helpers for an account already known to be wrong. The reviewers
  preferred stopping for the issue, which also matches the issue text.
- **A new cursor field for the unconfirmed state.** The journal event already
  exists, survives restarts and is deduplicated.
- **Limit discovery to `onboard`.** Then "no call on `--dry-run`" would have no
  meaning, since only `install` accepts it, and `install` users would miss out.
- **Disable the real reader under Vitest.** Safe, but it silently blocks tests that
  put a fake `codex` on `PATH`; isolating the home is enough.

## Risks and Mitigations

- **The agent may use another home.** A running tmux server or custom launcher can
  have a different `CODEX_HOME` than the onboarding shell. The chosen home is
  printed, a later move is reported, and an unconfirmed account now only warns.
- **Switching back to the saved account mid-issue does not restore quota
  information** until the next issue. The docs say so.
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
started issues and the hold release rules unchanged. The revision adds the
reviewers' corrections without adding a file or a state field.

## Review Dispositions

Reviews: claude `003bb1d24d15045ea28fdb5eed399854ffd9ffb0`, codex
`6482e19610583c9a7ab4439897b36d1b800d794a`, muse
`06f39989babc20cfe32de865c6c8c50f1b8ccff4`, antigravity
`44176fe700e0c9c7820ef895dd4830c96d588f5f`. Ballots:
`65e3f6760d178e07d4e6da08f71dbf2b30352db8`.

### Required changes

| Change | Disposition |
| --- | --- |
| [ballot:codex#1] [ballot:claude#1] [ballot:antigravity#1] [ballot:muse#1] | Incorporated: an accepted account change saves a new binding without `validatedVersion`; every other outcome keeps the saved one whole. `src/codexQuota.ts` table; test 2. |
| [ballot:codex#2] [ballot:claude#3] [ballot:antigravity#2] [ballot:muse#4] | Incorporated: an ID must be nonblank after trimming, checked before a prompt or save, and a rejected read is nonfatal. `src/codexQuota.ts`; test 2, with and without a binding. |
| [ballot:codex#3] [ballot:claude#2] [ballot:antigravity#3] [ballot:muse#3] | Incorporated: one read of the saved home, plus a warning when the agent's real home differs. `src/codexQuota.ts`; test 2, including a symlink alias. |
| [ballot:codex#4] [ballot:antigravity#4] [ballot:muse#2] | Incorporated: the journal event is issue-level state that stops scheduling, reads and repeated warnings, with `terminal` null when there is no resource hold. `src/runLoop.ts`; test 5. |
| [ballot:claude#5] | Incorporated in the stricter form the other ballots ask for: a later hold in a new action causes no further read, rather than a limited number. Test 5. |
| [ballot:antigravity#5] [ballot:claude#4] [ballot:muse#5] | Incorporated: Grok seats also get `nudgePrelude` `[]`, with a reset line. `src/setupWorkspace.ts` item 3; test 1. |
| [ballot:codex#5] | Incorporated: both commands take part, with the reason stated. No read or prompt on dry-run, and opting out replaces an existing binding with `null`. `src/cli.ts`, docs; test 3. |
| [ballot:codex#6] | Incorporated: the real reader is tested through `fakeServer` (test 2), existing CLI tests are isolated (`src/cli.ts`, test 4), and an owner edit during setup is tested (test 3). |
| [ballot:claude#6] | Incorporated: test 3 covers an edit during the quota check and during the Muse question. |
| [ballot:muse#6] | Incorporated: the Vitest switch is removed. Home isolation and an injected reader in the default-roster test replace it. `src/cli.ts`; test 4. |

### Review findings about this plan

| Finding | Disposition |
| --- | --- |
| claude C1 (moved home), C2 (`validatedVersion`) | Incorporated, as above. |
| codex 1 (discovery only on `onboard`) | Rejected: only `install` accepts `--dry-run`, so the issue's dry-run rule assumes it takes part. Codex's later ballot asks to document this instead, which the plan does. Boundary: no discovery while an issue runs. |
| codex 2 (blank ID), codex 3 (`validatedVersion`) | Incorporated, as above. |
| muse 1 (`validatedVersion`) | Incorporated, as above. |
| antigravity Claude-1 (later holds start reads) | Incorporated, as above. |
| antigravity Claude-2 (`validatedVersion`) | Incorporated, as above. |
| antigravity Claude-3a (Grok prelude) | Incorporated, as above. |
| antigravity Claude-3b (Codex `["C-m"]` as an old default) | Rejected: coord shipped `["C-j"]` and `["C-j", "C-m"]` for Codex, never `["C-m"]` alone, so the issue's rule keeps it. Delivery is unaffected, because `resolveNudgeKeys` already sends Enter. No ballot requires it. |
| antigravity Claude-4 (Vitest switch) | Incorporated, as above. |

The remaining findings in these reviews concern the other plans. Where they
describe a general requirement, this plan already meets it: full defaults history,
symlinked and relative homes, one opt-out, once-per-issue warnings, no new files,
and only the assigned test files.
