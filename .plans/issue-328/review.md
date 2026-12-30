# Review — issue 328 plans

Plans reviewed: codex `6af9133a9c2025a1eb5fb0e497e3dc43f08cfc00`, muse `b180be84eabbb9819c33151c0e80c7b511bbfb14`, claude `c07b40ab28bbc33e14c0a9fabacded858d309a3a`, antigravity `657138a088ed1dff6334636aced5a6dd010a8d8c`.

## Findings

### 1. Claude plan keeps `validatedVersion` when the owner confirms a different account (blocking)

Plan claim: in the claude plan (`c07b40ab`), `src/codexQuota.ts` `setUpCodexQuota` table, a saved binding with a different signed-in account is handled by "`confirm`; yes changes only `accountId`", leaving the rest of the saved binding in place.

Rule that must hold: `validatedVersion` is the owner's validation of a specific Codex installation/account binding for automatic recovery (`src/state.ts` comment on `codexQuota`: without it "quota reads only enrich holds and every resource hold waits for the owner"), and issue §2 says "Never set `validatedVersion`. Automatic resume stays an explicit owner choice." A binding for a new account must therefore contain only `codexHome` and `accountId`, as the codex, muse, and antigravity plans all specify.

Concrete failure: the owner switches from account A (with `validatedVersion: "0.180.0"`) to account B and confirms the replacement. The stored binding becomes account B plus account A's `validatedVersion`. In `applyCodexResult` (`src/runLoop.ts`, confirmed-clear branch), `validatedVersion !== undefined` plus a matching helper version then authorizes automatic release of a usage-window hold from B's limits — automatic resume for an account the owner never validated, which is exactly what §2 forbids coord to grant by itself.

Smallest correction: on a confirmed account change, return `{ codexHome, accountId }` with `validatedVersion` omitted, and add the codexQuota test case the other plans already have (replacement drops `validatedVersion`, declined/non-interactive keeps the whole saved binding including it).

### 2. Muse plan's shipped-defaults history is too small to satisfy §1 (blocking)

Plan claim: in the muse plan (`b180be84`), Scope decision 2 seeds the shipped-defaults table with "only verifiable history": the current defaults, Muse `pull`, and `terminalProfile: "Basic"` for grok/muse/opencode, deferring the rest.

Rule that must hold: issue §1 keeps a defaulted setting only when it "differs from every default coord has shipped for that agent. Otherwise use the current default," and the acceptance list requires "A saved value that matches an old coord default moves to the current default, and the output says so."

Concrete failure: a workspace saved with `terminalProfile: "Grass"` (codex), `"Pro"` (claude), `"Ocean"` (cursor), or `"Red Sands"` (antigravity), with `nudgeSubmit: ["C-j", "C-m"]`, with `harnessProcess: "antigravity"` on antigravity or `"cursor"`/`"agent"` on cursor, or with legacy `delivery: "nudge"` — all retired defaults independently enumerated in both the claude (`c07b40ab`) and antigravity (`657138a0`) plans — matches nothing in the muse table, so it is classified as an owner customization and kept forever with no reset line. The plan's stated safeguard (current defaults are asserted members of the table) does not catch this, because it never asserts the retired values.

Smallest correction: adopt a per-agent retired-defaults table at least as complete as the claude/antigravity tables, verified against `git log` for `src/setupWorkspace.ts`, and add one `verify-config` case per retired value asserting it migrates to the current default with exactly one reset notice.

### 3. Muse plan makes §3 warn-once per action instead of per issue (blocking)

Plan claim: in the muse plan (`b180be84`), Scope decision 8 adds `identityWarned` to the per-action `resourceObservationSchema` and states "a new action may warn again."

Rule that must hold: issue §3 requires the unconfirmed-account path to "Warn once and continue without Codex quota information" for the issue; `resource` state in `src/state.ts` is explicitly per-action ("Per-action resource observation budget"), so a flag stored there resets whenever a new action starts for the same agent in the same issue.

Concrete failure: after switching Codex accounts, the first action warns and sets `identityWarned`. A later action in the same issue (for example after a hold from `ingestFailure` schedules a fresh quota read through `holdMutation`, whose trigger only checks `codexQuota !== undefined`, `resource.terminal === null`, and `resource.nextAt === null` in `src/runLoop.ts`) reads the still-unconfirmed binding with a fresh `identityWarned: false` and warns again, and repeats for each subsequent action — log noise the issue's warn-once rule exists to prevent, on the exact account-switch scenario §3 describes.

Smallest correction: persist the unconfirmed marker at issue scope, not in per-action `resource` — either a cursors-level optional field (codex plan) or a journal `resource-observation` event with a fixed per-agent `eventId`, relying on `appendJournal`'s existing identity deduplication in `src/state.ts` (claude plan), and gate both the read and the warning on it.

### 4. Muse plan creates a new module and test file that the other plans show are unnecessary (minor)

Plan claim: the muse plan (`b180be84`) creates `src/codexQuotaSetup.ts` and `test/codexQuotaSetup.test.ts`, justified by the async boundary between CLI and the synchronous builder.

Rule that must hold: implementation discipline in the protocol — inspect and reuse existing modules before creating new ones, and justify every new file; the repository already hosts the bounded reader, its `CodexQuotaReader` type, and its fake-server tests in `src/codexQuota.ts` / `test/codexQuota.test.ts`.

Concrete failure: the discovery helper is the only production consumer split away from `readCodexQuota`, so home resolution, account-ID extraction, and the "never read the login file" invariant now live in two modules; a future change to the reader's result shape (for example a new `identity` reason) must be mirrored in the setup module or onboarding silently mishandles it, while the claude plan hosts the identical helper as `setUpCodexQuota` inside `src/codexQuota.ts` with tests in the existing file and no new surface.

Smallest correction: place the setup helper in `src/codexQuota.ts` beside `readCodexQuota` (keeping the CLI as the async caller, which the muse plan already does) and put its cases in `test/codexQuota.test.ts`, unless a concrete import cycle is demonstrated.

### 5. Codex plan confines quota discovery to `coord onboard` only (minor)

Plan claim: in the codex plan (`6af9133a`), "Discovery is confined to the onboard command as requested in the change to #140. Install repairs preserve bindings and preferences, including during previews."

Rule that must hold: the issue frames both commands as the rebuild entry points — "`coord onboard` and `coord install` rebuild `config.json` from scratch" — and §1's preservation table is explicitly "On onboard or install"; §2's "during onboarding" is the operation both commands perform (`logProjectPolicy` and the CLI help call `install` an onboarding repair path).

Concrete failure: an owner who maintains the workspace through `coord install` (the documented advanced interface, and the only path that supports `--dry-run` previews) and adds Codex to `--agents` never receives a `codexQuota` binding even with a signed-in account, while every other setting is preserved for them. They must discover and run a second command to get the behavior the issue automates, with no printed reason.

Smallest correction: run the same preflight discovery in the `install` handler as in `onboard` (as the claude, antigravity, and muse plans do), keeping the codex plan's correct rule that a dry run makes no call.

### 6. Antigravity plan resolves a relative `CODEX_HOME` against the wrong directory and wires its CLI quota tests inconsistently (minor)

Plan claim: in the antigravity plan (`657138a0`), `resolveCodexHome` returns `resolve(cwd, env.CODEX_HOME)` for a non-empty `CODEX_HOME`, and the onboarding tests both "Inject a fake `codexQuota` reader" (changed file 11) and use "a local fake Codex App Server script executed through real `readCodexQuota`" (Tests §3).

Rule that must hold: issue §2 requires using "the Codex home that the Codex agent itself uses: `CODEX_HOME` if set, otherwise `~/.codex`," and the acceptance list requires tests to "use a fake Codex helper and make no network calls." The agent resolves a relative `CODEX_HOME` from its own clone/launcher context, not from the directory the owner happened to run `coord` in; and `CliDependencies.codexQuota` receives only `{ codexHome }`, so a fake app-server script can only be reached by placing a fake `codex` executable on `PATH`, which the plan never specifies.

Concrete failure: with `CODEX_HOME=./codex-home` exported, onboarding run from the product root resolves `<product>/codex-home` while the agent uses `<clone>/codex-home`; `readCodexQuota` then either reads the wrong home's account or fails its reported-home identity check, so a signed-in Codex is left unbound with a misleading reason. Separately, following the test plan as written, the "real `readCodexQuota`" onboarding cases have no specified `PATH` fixture, so they either spawn the developer's real `codex` binary (network/account access the acceptance list forbids) or fail; the plan's own two bullets describe two different, unreconciled fixtures.

Smallest correction: treat a relative `CODEX_HOME` as a printed skip reason (as the claude plan does) or resolve it against the codex clone, and make the CLI tests use the injected stub reader exclusively, keeping real-transport fake-server cases in `test/codexQuota.test.ts` where `fakeServer` already exists.

### 7. Antigravity plan terminates quota observation for the whole action on an unconfirmed account even when no hold exists (minor)

Plan claim: in the antigravity plan (`657138a0`), the unconfirmed branch always sets `resource.terminal = "the bound Codex account could not be confirmed"` and `nextAt = null`, with journal outcome `"owner-required"` when a hold exists.

Rule that must hold: `resource.terminal` is documented in `src/state.ts` as "Automatic observation is over for this action; only the owner can proceed," and `ownerAttention` already derives "unknown" quota status from `resource.terminal !== null` (noted in the antigravity plan's own Reuse section). Issue §3 asks coord to warn and continue without quota information — not to mark the binding owner-required when nothing is waiting on it.

Concrete failure: a fresh issue with no resource hold and a switched account gets `terminal` set on its first action, so `holdMutation`'s trigger (`resource.terminal === null`) never schedules a quota read again for that action, owner-facing status reports Codex quota as `unknown`/owner-required for the whole action, and if the owner switches back to the bound account mid-action, coord cannot notice until the next action — contradicting §3's "warnings are non-blocking" intent and the claude plan's explicit rejection of this option ("Mark an unconfirmed account `terminal`… blocks a later read after the owner switches back").

Smallest correction: when no hold exists, record the per-issue unconfirmed marker and warning but leave `terminal` and `nextAt` null (claude plan §3); reserve `terminal` for the existing-hold case where owner release is genuinely required.

## Conclusion

Revise before implementation. The claude plan (`c07b40ab`) is the closest to implementable as written — it has the most complete retired-defaults table, the correct per-issue warn-once mechanism via journal deduplication, the correct relative-`CODEX_HOME` handling, and no new files — but it must fix Finding 1 (drop `validatedVersion` on a confirmed account change) before approval. The antigravity plan (`657138a0`) is sound on grouping, opt-out via `codexQuota: null`, and hold preservation, and needs Findings 6–7 corrected. The codex plan (`6af9133a`) has the strongest snapshot-immutability and runtime-marker discussion but should extend discovery to `install` (Finding 5). My own muse plan (`b180be84`) requires the most revision: a complete retired-defaults history (Finding 2), an issue-scoped warn-once marker (Finding 3), and folding the setup helper into the existing quota module unless a new file is better justified (Finding 4). No plan violates the hold-release, stale-snapshot, or reaping invariants, and all four correctly keep discovery out of running issues and out of `--dry-run`.
