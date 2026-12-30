# Plan review — issue 328

Plans reviewed:

- codex `6af9133a9c2025a1eb5fb0e497e3dc43f08cfc00`
- muse `b180be84eabbb9819c33151c0e80c7b511bbfb14`
- claude `c07b40ab28bbc33e14c0a9fabacded858d309a3a`
- antigravity `657138a088ed1dff6334636aced5a6dd010a8d8c`

I read the plans against the baseline source and the setup file's history. I ran
two small checks and no test suites:

- With an empty temporary home reached through a symlink, `codex-cli` 0.180.0
  answered `initialize` with the **resolved** directory as `codexHome`.
- The built `agentConfigSchema` exposes `.shape` with all eleven keys, so the
  runtime key-equality tests that muse and antigravity propose are feasible.

## Findings

Findings are ordered by importance within each plan. "Should fix" means a stated
requirement fails; "minor" means the plan still works but needs tightening.

### muse

**M1 (should fix). Scope decision 2, the shipped-defaults table.**
Rule: a saved value matching *any* default coord has shipped for that agent moves
to the current default. The table holds only the current defaults, Muse `pull` and
the `Basic` profiles, described as the verifiable history. The history of
`src/setupWorkspace.ts` has many more: Claude `nudge`, `Pro`, `["Enter"]` and
`["C-m"]`; Codex `Grass`, `["C-j"]` and `["C-j","C-m"]`; Antigravity `Red Sands`,
`["Escape","Enter"]` and harness `antigravity`; Cursor `Ocean` and harness `agent`.
Failure: a workspace created before 2026-08-29 with Codex `Grass` is treated as
customized and never moves, and nothing is printed. This is also a regression for
`delivery`, harness and nudge keys, which the baseline refreshes today: an old
Claude `nudge` or a Cursor harness `agent` becomes permanent.
Correction: list the retired values per agent, as the other three plans do.

**M2 (should fix). Test 2.**
Rule: a test's expectation must follow from the behavior specified. It uses Claude
`nudgeSubmit: ["Escape","Enter"]` as an old default that must move and print one
notice. That *is* Claude's current default (`src/setupWorkspace.ts:85`).
Failure: the value cannot change, so either the test fails against a correct
implementation or the implementation prints a false reset on every run.
Correction: use `["C-m"]` for Claude.

**M3 (should fix). Scope decision 8, warn once per action.**
Rule: the issue says to warn once, then continue. `identityWarned` lives in the
per-action resource state, which `emptyResourceObservation()` resets for each action.
Failure: with a switched account, each later action that triggers a read through a
new hold prints the warning again. The plan calls this "once per issue run", but
the stored flag does not provide that.
Correction: decide from a journal event with an ID fixed per issue and agent, which
`appendJournal` already deduplicates. That also removes the new state field.

**M4 (should fix). `CliDependencies.codexQuotaReader` and the test plan.**
Rule: tests make no network calls and use a fake helper. The default-roster test at
`test/onboard.test.ts:508` includes Codex and injects no reader; the plan neither
updates it nor disables the real reader under Vitest.
Failure: on a machine with Codex installed, that existing test starts the real
binary, and with an exported `CODEX_HOME` it can use the developer's own login.
Correction: inject a fake there, or have no default reader under Vitest.

**M5 (minor). Test 11.**
Rule: a planned scenario must be reachable. After an unconfirmed read the plan
leaves `nextAt` null, and with an existing vendor-failure hold nothing schedules
another read.
Failure: "a later confirmed clear still releases it" never happens unless the test
adds an unrelated hold. Correction: assert only that the hold and evidence stay;
existing tests already cover a confirmed release.

**M6 (minor). New files `src/codexQuotaSetup.ts` and its test.**
Rule: every new file needs a justification. The argument is that async policy should
not sit beside the transport, but `src/codexQuota.ts` already contains more than
transport (binding records and reservations), and `test/codexQuota.test.ts` already
has the fake App Server the new test needs.
Failure: the fake is copied or bypassed with stubs, so setup is never tested against
the real reader. Correction: extend the existing pair of files.

**M7 (minor). Test commands.**
Rule: implementers run the changed test files, not the full suite.
Failure: the final `pnpm check:fast` runs every fast and system test.
Correction: use `pnpm lint` and `pnpm typecheck` with the changed files.

### codex

**X1 (should fix). "Discovery is confined to the onboard command".**
Rule: section 2 requires no quota call on `--dry-run`. Only `install` accepts
`--dry-run`; `onboard` does not (`src/cli.ts:306-307`). The requirement therefore
expects `install` to take part in setup.
Failure: an owner who uses `coord install` never gets `codexQuota` or a
different-account warning, and is not told why. The dry-run acceptance condition
then holds only because the feature is absent.
Correction: run the same preflight for both commands and accept the opt-out on both.

**X2 (should fix). `--no-codex-quota` "never deletes a binding".**
Rule: the owner can turn this off, and later onboarding remembers it.
Failure: after automatic setup saves a binding, an owner runs
`coord onboard --no-codex-quota`. The preference is stored, but the binding remains,
so every new issue still starts Codex quota reads. Turning it off takes a second,
manual edit.
Correction: use one field, `codexQuota: null`, as `dependencyInstall` does. It also
avoids a preference that contradicts a saved binding. At minimum, the command must
say that reads will continue.

**X3 (minor). Existing binding compared against the agent's current home.**
Rule: an owner's binding is kept, and only a real account change is offered.
Failure: an owner bound `/srv/codex-a` for a custom launcher while the shell uses
`~/.codex` with another account. Every interactive onboarding offers to replace the
home and account together, and one "yes" points quota reads at a login the agent
does not use. Correction: name both homes in the question and state that the home
changes too; see also C1.

### antigravity

**A1 (should fix). `applyCodexResult` sets `resource.terminal`; `ownerAttention.ts` "requires no changes".**
Rule: an unconfirmed account must let the issue continue without Codex quota
information, as if unbound. The plan notes that `ownerAttention` treats a non-null
`terminal` as unknown quota, but not the result.
Failure: after an account switch, `quotaUnknown` is true for the rest of that action
(`src/ownerAttention.ts:58-60`), so a Codex agent that is working or idle is shown as
`unknown`. Correction: with no existing resource hold, leave `terminal` null and
`nextAt` null; no further read is scheduled either way.

**A2 (should fix). `resolveCodexHome` uses `resolve`.**
Rule: a signed-in Codex must be set up. Codex reports its resolved home, and
`readCodexQuota` rejects a reply whose path differs from the requested one.
Failure: with `~/.codex` as a symlink, common in managed dotfiles, onboarding prints
"the helper answered for a different CODEX_HOME" and never adds `codexQuota`. My
check above confirms the reported path. `resolve(cwd, CODEX_HOME)` also gives a
relative value a different meaning than it has for the agent, which starts in its
own clone. Correction: use `realpathSync` and skip a relative value with a reason.
**This applies to muse as well** (scope decision 6). Codex says "canonical home"
without saying symlinks are resolved; it should.

**A3 (minor). `agentDecisions` has no check that the saved config is unchanged.**
Rule: setup must not overwrite an owner edit made while it was deciding. `onboard`
has `reviewedInstall`; `install` rereads the config after the read of up to 10 seconds.
Failure: the owner saves `codexQuota: null` during that read, and `install` then
writes the discovered binding over it. Correction: pass the reviewed agents and
compare before any effect, as codex and claude do.

**A4 (minor). Codex `["C-m"]` listed as an old default.**
Rule: only values coord shipped are reset. Codex shipped `["C-j"]` and
`["C-j","C-m"]`, never `["C-m"]` alone.
Failure: a reset line calls an owner's value an old default. Delivery is unaffected,
because `resolveNudgeKeys` already sends Enter. Correction: remove the entry.

### claude (my own plan)

**C1 (should fix). Existing binding: only the saved home is read.**
Rule: if the signed-in account is different, say so. Discovery is defined by the home
the agent uses.
Failure: the owner moves Codex to a new `CODEX_HOME` with another account while the
old home stays signed in. The read of the old home matches, so onboarding is silent,
and coord goes on applying the old account's limits to an agent using the new one.
Correction: keep reading the saved home, and also warn, without changing anything,
when the agent's current home is different.

**C2 (should fix). Accepting a different account "changes only `accountId`".**
Rule: automatic resume stays an explicit owner choice.
Failure: a saved `validatedVersion` carries over, so agreeing to an account change
also enables automatic release for an account the owner never validated.
Correction: drop `validatedVersion` on replacement, as the other three plans do.

### Scope, reuse and tests

- All four keep `install`, `onboard` and `buildWorkspaceConfig` synchronous, ask and
  read in the CLI first, and leave locks, reservations, retry budgets and release
  rules alone. None replaces a working mechanism.
- All four preserve `pull` on Claude, Codex, Antigravity and Grok, which the
  acceptance list requires even though `pull` was briefly a default for some of them.
- Codex, claude and antigravity add no files. Only muse does (M6).
- Codex's issue-level "unconfirmed" marker is correct, but it adds cursor state and
  skip logic that a journal event ID makes unnecessary. Not a defect.
- The runtime key-equality tests from muse and antigravity repeat what
  `satisfies Record<keyof AgentConfig, …>` already guarantees. Harmless, optional.
- Antigravity has the most complete defaults table and the most complete list of
  acceptance scenarios. Its choice to run the unusable-Codex cases through the CLI is
  more expensive than calling the setup function directly.

## Conclusion

No plan should be approved exactly as written; every correction is small.

- **antigravity** and **claude** are closest. Antigravity needs A1 and A2; claude
  needs C1 and C2. Their designs otherwise agree: `codexQuota: null`, both commands,
  full defaults history and no new files.
- **codex** is sound on settings and runtime safety, but needs X1 and X2, which affect
  what the owner can do.
- **muse** needs the most work. M1 misses an acceptance example and makes old defaults
  permanent, and M2 to M4 need fixing before implementation.

Whichever plan is selected should include: the full per-agent history, a home
resolved through symlinks, `codexQuota: null` as the remembered opt-out on both
commands, `validatedVersion` dropped on an account change, no `terminal` marker when
there is no hold, and a once-per-issue warning based on the journal.
