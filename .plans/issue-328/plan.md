# Issue 328 — Preserve agent settings and bind Codex quota during onboarding

## Exact File List to be changed or deleted

- `src/setupWorkspace.ts` — classify and merge agent fields in buildWorkspaceConfig, report migrations and carry the saved discovery preference.
- `src/install.ts` — pass reviewed agent decisions through onboard and install, check the saved snapshot and route notices to the setup logger.
- `src/cli.ts` — collect interactive decisions, expose the discovery opt-out and inject the bounded reader.
- `src/state.ts` — add the optional workspace preference and issue-local unconfirmed-account marker, and correct the binding comment.
- `src/runLoop.ts` — stop quota observation for an unconfirmed binding without changing holds.
- `test/install.mailbox.test.ts` — extend config rebuild coverage.
- `test/onboard.test.ts` — exercise CLI decisions and persistence.
- `test/runLoop.recovery.test.ts` — replace the old account-hold expectation and protect existing holds.
- `docs/setup-workspace.md` and `docs/coord-driver.md` — explain reinstall precedence, quota setup, opt-out and recovery.

No deletions.

## Exact file list to be created

None. Existing setup, state and recovery modules and fixtures cover the change.

## Reuse and Scope

### Rebuild from the saved seat

Keep resolveAgentSeats, the actual saved Grok or Cursor spelling, launcher selection, relativeFrom and the current clone layout. Use the saved agent with that resolved id. In buildWorkspaceConfig use a complete field policy checked with `satisfies Record<keyof AgentConfig, …>` including optional fields. Drive the merge from that policy so a future field requires a decision. Rebuild id, root and launcher by the existing rules. Carry model, xterm and the entire codexQuota object whenever present, subject to existing schema restrictions and the explicit rebind decision below. Never mutate the saved object or spread unknown keys over generated values.

Generate current delivery, harness and UI values with the existing defaults, agentHarnessProcess and agentOwnerUiDefaults. For delivery, harnessProcess, terminalProfile, nudgePrelude and nudgeSubmit compare each defined saved value against that field’s current and historical values for that specific id. Use ordered array equality including empty arrays. Keep custom values. Missing fields take the current default. For every actual replacement emit one line naming the seat, field and JSON-escaped old and new values through effects.log. Avoid messages for equal arrays or missing fields. Label dry-run changes as previews.

Use a small per-seat list of earlier generated values alongside the current defaults. The setup history includes these transitions:

- Codex Grass to Codex 1 and submit C-j then C-j plus C-m to Enter. Claude Pro to Claude 1 and Enter or C-m to Escape plus Enter. Cursor Ocean to Cursor 1 and Antigravity Red Sands to Gemini 1, with C-m and Escape plus Enter superseded by Enter. Retain the existing Basic migration only for Grok, Muse and OpenCode. Do not apply the fallback agent’s historical keys to later named seats.
- Cursor harness cursor then agent to agent-host and Antigravity antigravity to agy. Keep custom harness strings. Keep runtime resolveNudgeKeys safety intact. Grok and its Cursor alias always get empty prelude and plain Enter even for stale overrides. OpenCode remains pull-only. Keep existing schema rejection of invalid settings.
- The early installer generated Claude nudge and other original seats pull before both. Migrate historical nudge to both where generated. The explicit manual-delivery requirement takes precedence over old defaults for Claude, Codex, Antigravity and Grok including Cursor. Preserve their pull without asking. For Muse pull alone, offer the move to both with an explicit warning that this enables typing. Only yes changes it. Without interaction keep pull and warn. Preserve other custom delivery modes.

### Setup decisions and discovery

Keep synchronous install and onboard APIs. In runCli use the existing asynchronous preflight before setup.onboard or setup.install. Share the Muse decision between both commands. Use dependencies.confirm or defaultConfirm with existing TTY detection, decline safely on no answer and never prompt in a dry run. Read the selected workspace via savedGitHubAccount even when install has an explicit GitHub override. Pass decisions separately from the unmodified saved snapshot through OnboardOptions, InstallOptions and WorkspaceConfigInput. Check the snapshot against previous before effects, reusing reviewedInstall on onboard and an equivalent guard for install decisions. Preserve writeWorkspaceConfig’s lock, race check and adopted-check merge. Direct synchronous callers retain saved settings and conservative defaults without spawning a helper.

Discovery is confined to the onboard command as requested in the change to #140. Install repairs preserve bindings and preferences, including during previews. Add `--no-codex-quota` to onboard boolean flags and help. Store optional workspace-level `codexQuotaDiscovery: false` in coordinatorConfigSchema and carry it through reinstall and roster changes. Omit it by default. The flag suppresses discovery and comparison immediately and on future runs. It never deletes a binding. Document removing the preference to re-enable discovery and removing an existing binding separately to stop reads.

When Codex is requested and discovery enabled, run one readCodexQuota via an injectable CodexQuotaReader after normal CLI preflight. Resolve the agent home from nonempty CODEX_HOME or the same home override and homedir fallback as agent trust plus .codex. Normalize absolute paths, and skip with a reason when the agent home cannot be determined safely, including a relative override dependent on the agent working directory. Respect null test home and isolate test runs from live Codex by using only injected readers under Vitest. No login-file reads, network probes beyond the existing helper, retries or changes to helper bounds.

Use only a reaped ok result with a nonblank limits.accountId. Keep readCodexQuota’s bracketed identity and reported-home checks. On missing executable, failed or rejected read, timeout, signed-out or API-key identity, unreaped helper or absent id, give a safe one-line reason and continue with the old binding or none. Never dump credentials, raw protocol data or helper stderr. For an unbound seat save and announce the canonical home and returned id. For the same id preserve all saved fields including validatedVersion and any explicit home. Warn on a different home without silently repointing it. If the id differs, show the old and proposed binding, warn and keep the saved value unless an interactive owner explicitly confirms replacing it. A replacement or new binding contains only codexHome and accountId. Never copy validation to a different account. Keep prompts and helper calls outside locks. Log successful additions or replacements only after successful persistence.

### Runtime

In applyCodexResult handle a fresh identity result, null account id or mismatch before assessing capacity. Clear inFlight and nextAt, record a resource-observation with a safe reason and mark the issue’s Codex binding unconfirmed in an optional backwards-compatible cursors field. Emit one visible warning via the existing run-loop logger on that transition. Skip later reads for this issue in observeResources and prevent holdMutation scheduling new reads for the disabled binding. Keep ingestFailure and other safety processing active. The persisted marker survives action changes and runner restarts. Never call holdOn, enrichMutation or release on this branch. Leave all existing holds, evidence, deadlines and pause state intact. Keep the existing initial trigger, reservation and reaping, lifecycle and stale-result guards, retry budgets, validated release conditions and start snapshots unchanged. No runtime account discovery or config rewrite.

### Documentation

Correct the setup guide’s blanket policy-loss statement. Describe saved settings versus declarations, migrations and Muse consent. In both guides explain the onboarding-only check, binding output, persistent opt-out, account replacement and manual validatedVersion, plus the warning and owner recovery for existing holds. Settings apply to future starts.

## Tests

- In `test/install.mailbox.test.ts` extend the configuredWorkspace/build tests using in-memory saved agent arrays. Round-trip twice with custom and empty keys, profiles, harnesses, delivery, model, xterm and validated binding. Exercise historical values by seat, the same value as a custom override elsewhere, Cursor identity, rebuilt root, Grok safety, OpenCode pull and exact change notices. Baseline drops fields and silently resets overrides. The exhaustive policy provides the future-key compile check.
- In `test/onboard.test.ts` reuse runCli, the existing local product and captured output with a scripted reader and confirmation callback. Exercise first add and unchanged repeat, saved validation, mismatch declined, noninteractive and accepted, persistent opt-out and reinstall. Cover Muse consent and conservative install fallback. Use lightweight preflight cases for failed, identity, null-id and thrown reads, custom and fallback home, no Codex and dry-run zero calls. Use no live account or remote service. Reuse a real workspace only to prove persisted CLI round trips. Baseline never discovers or prompts and loses the binding.
- In `test/runLoop.recovery.test.ts` use quotaFixture, codexLimits, safetyFixture, existing fake clock and journal assertions. Update the different, absent and non-ChatGPT account table to require one warning, no new hold, continued progress and no repeat reads across ticks and reload. Add a mismatch at the recheck of an exhausted validated binding and assert the original hold and evidence remain unchanged even with otherwise clear limits. Baseline creates or enriches a hold. Retain matched release, stale and unreaped-helper tests.

During implementation run each changed test file in full and check the exhaustive map with TypeScript.

```sh
pnpm exec vitest run --config vitest.system.config.ts test/install.mailbox.test.ts test/onboard.test.ts
pnpm exec vitest run --config vitest.config.ts test/runLoop.recovery.test.ts
pnpm typecheck
```

## Alternatives Rejected

Blindly spreading old agents preserves obsolete defaults and clone paths. A global historical list misclassifies another seat’s custom value. Changing the synchronous installer to async would ripple through unrelated callers. Reading credentials or guessing from a helper version cannot establish the agent’s account. Removing an existing hold on identity failure would mistake missing evidence for capacity.

## Risks and Mitigations

Historical pull is ambiguous and enabling typing is consequential. Require affirmative Muse consent and preserve explicit manual delivery elsewhere. Keep the saved config immutable during discovery so concurrent owner edits fail the existing checks. Use an optional issue marker because resource.terminal is action-local and cannot alone suppress later warnings. A failed helper remains nonfatal during setup, while an unconfirmed runtime read can never authorize automatic recovery.

## Conclusion

Reinstall preserves owner choices and explains every migration. Onboarding can establish a bounded, visible quota binding without granting automatic resume. An account change disables quota information for that issue while preserving all safety holds.
