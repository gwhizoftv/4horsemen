# Issue 299 · Provision macOS Terminal profiles during workspace installation

On macOS, the first `coord onboard` or `coord install` should leave each selected agent with a usable Terminal profile under the exact name its window will request. Repeating either command should repair missing profiles and leave every existing one alone.

## Exact File List to be changed or deleted

- `src/setupWorkspace.ts` — preserve saved profile names and give new Grok, Muse and OpenCode seats distinct defaults.
- `src/install.ts` — pass the profile option through onboarding and provision once after the workspace config write.
- `src/cli.ts` — accept, document and forward the boolean `--no-terminal-profiles` on both commands.
- `test/install.test.ts` — extend the profile, launcher, upgrade and idempotence coverage with a simulated Terminal.
- `test/cli.test.ts` — exercise both command paths with the same opt-out and default behavior.
- `README.md` — disclose the macOS change and opt-out beside the first onboarding command.
- `docs/setup-workspace.md` — document the install step, overrides, permission prompt, preview, recovery and uninstall behavior.
- `docs/coord-driver.md` — correct the profile defaults and explain how attach uses the saved name.

No deletions.

## Exact file list to be created

- `src/terminalProfiles.ts` — isolate the appearance presets, bounded macOS scripting and verification behind one synchronous installer helper. This keeps platform code out of the clone loop and gives tests one place to substitute a process runner.

## Reuse and Scope

1. **Resolve names once.** In `buildWorkspaceConfig`, apply the matching saved agent's `terminalProfile` over `agentOwnerUiDefaults` when present. Use the ID already resolved by `resolveAgentSeats`. Keep explicit names including Basic, stock themes and custom names. For new or unspecified entries retain Claude 1, Codex 1, Gemini 1 for Antigravity and Cursor 1 for retained Cursor seats. Replace the three shared Basic defaults with Grok 1, Muse 1 and OpenCode 1. Leave other fallbacks, nudge keys, delivery, model and roster untouched. Keep `config.example.json` as a valid example of overrides.
2. **Use the existing installation boundary.** Extend `booleanFlags`, the onboard allowlist and both usage lines. Pass the option from `runCli` through `OnboardOptions` and `InstallOptions` to `install`. Use one optional Terminal runner override on `CliDependencies` and the install options, with null for explicit opt-out and omission for automatic selection. The flag always wins. After `writeWorkspaceConfig` returns and releases its lock, before step 7, map the validated `CoordinatorConfig` agents through `resolveTerminalProfile` from `src/tmux.ts`. Deduplicate exact names in roster order. The first seat supplies the appearance if several share a missing name. Never infer targets from the example config, all possible agents or the workflow profile.
3. **Keep host effects explicit.** Follow the `hostTerminal` guard in `src/tmux.ts`. Select the real runner only on Darwin outside Vitest with no explicit home override. An injected fake can exercise the Darwin path on any test host. Opt-out and unsupported hosts skip all Terminal access. On macOS `--dry-run` lists the names it would check and create if absent, without probing Terminal, prompting, or claiming a definite creation. Reuse `EffectOptions` for logs and changes.
4. **Create only after a positive absence check.** Use `spawnSync` with a fixed AppleScript on stdin to `/usr/bin/osascript`, passing the operation, name and numeric colors as separate arguments to `on run argv`. Bound runtime and output. Keep names out of script text, paths and shell commands. Warn and skip blank or control-bearing names, and escape names for display. Probe Terminal's live settings sets by name. Accept only a clean exit with an expected status token. Distinguish exact presence, absence and ambiguous matches such as a case-only collision. Only absence permits creation. Recheck inside the creation script immediately before `make new settings set` and leave a concurrent arrival untouched.
5. **Apply a preset and verify.** Bundle distinct, readable background, text and cursor RGB values per agent in the helper, with a neutral fallback. Supply only the requested name and appearance properties on creation. Never clone user settings, import commands or paths, change default or startup settings, or open an agent tab. Read the name back through a fresh Terminal query. Report “Already installed” for existing names and “Installed” only for verified additions. Append one change per confirmed addition. Report readiness only if every requested name was confirmed. A missing result, malformed reply, timeout, denial or failed verification produces an actionable warning. Stop on host-wide failure and never infer absence from an error. Preserve workspace success and the existing attach fallback.

The current `ownerTerminalOpenAppleScript` already selects the requested settings set. Leave it and the tmux lifecycle alone. Bootstrap has no workspace roster, and no coordinator window consumes a configured profile. Profile management commands and doctor enhancements are optional follow-ups. Uninstall leaves shared user profiles in place. No dependencies, schema changes or new test fixtures on disk are needed.

## Tests

- In `test/install.test.ts`, extend “writes per-agent Terminal profile defaults into workspace config” and the existing Muse, OpenCode and upgraded Cursor assertions. Reuse `product`, `installOnce`, `readConfig` and the existing saved-config edit pattern. Reinstall with a shared custom name containing spaces, quotes and a backslash, plus an explicit Basic. Verify saved names survive and the runner sees exactly the selected unique names as literal arguments. Today reinstall discards overrides and three fresh seats share Basic.
- In the same file, use `effectOptions` and a small in-memory runner for one mixed install and repeat. Seed a customized profile. Check that only the missing profile gets a creation request, verification follows, existing content survives and a repeat reports no changes. Inspect the actual script and arguments for separation of names from source and absence of default or startup assignments. Exercise dry-run and unsupported-host suppression. Table-test a failed probe and a creation followed by missing readback. Assert no speculative write, false success or fatal workspace error. Today there is no provisioner or reporting.
- In `test/cli.test.ts`, reuse `installedWorkspace`, `installArgs` and the paired onboard/install cases with an explicit base branch. Assert each command invokes the fake by default and succeeds without invoking it with `--no-terminal-profiles`. The current parser rejects the flag.

Run `pnpm test:system test/install.test.ts test/cli.test.ts -t 'Terminal profile|OpenCode|Muse|upgraded Cursor|second run|dry-run'` for the implementation. Keep the existing hook and coordinator checks, including the final `pnpm check` where configured. For this plan publication validate the artifact and extracted paths only.

On a disposable macOS account, check the actual AppleScript against a fresh name and a pre-customized one. Compare default and startup selections before and after, confirm appearance and persistence after relaunch, rerun for zero additions and verify an attach uses the named profile. Keep live Apple Events out of automated tests.

## Alternatives Rejected

[Apple's profile import](https://support.apple.com/en-lamr/guide/terminal/trml4299c696/mac) is useful for manual transfer. [Opening an exported profile from the command line](https://apple.stackexchange.com/questions/99027/how-can-i-import-a-terminal-file-using-the-command-line) can open a window for each import. The small appearance presets support arbitrary saved names without shipping machine-specific data. Rewriting the preferences dictionary risks losing unrelated profiles and conflicting with a running Terminal. Installing during each attach would repeatedly prompt and couple cosmetic setup to session recovery.

## Risks and Mitigations

Terminal automation may launch Terminal or require macOS Automation permission. Explain the opt-out before onboarding and how to grant access and rerun after a warning. If a partial creation already exists, preserve it for the owner to inspect. A saved Basic may be deliberate, so document how to select a distinct name and rerun. Never silently migrate it or reset a customized profile.

## Conclusion

The emitted workspace config determines which profiles to create. A repeat install can fill a gap without changing the owner's existing profiles, default window behavior or running agent sessions.
