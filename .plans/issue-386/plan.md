# Issue 386 — Named SSH destinations and per-run agent selection

## Exact File List to be changed or deleted

- `src/state.ts` — Extend `coordinatorConfigSchema` with optional `remotes`, an array of objects such as `{"name":"lab","host":"my-server","product":"~/work/my-app"}`. Use the existing remote request vocabulary. Require unique case-sensitive names, nonblank fields, names and SSH aliases without whitespace or leading dash, and no NULs. Allow internal spaces in repository paths. Keep old configs valid with absence equivalent to an empty array.
- `src/setupWorkspace.ts` — In `buildWorkspaceConfig` emit `remotes: input.saved?.remotes ?? []` alongside the existing workspace settings. Preserve entries during refresh. Keep desktop SSH settings local to runtime config.
- `src/cli.ts` — Update usage and remote help. In the early remote branch use `parseArgs` and `allowedFlags` for the single value option `--agents`. Dispatch by positional count after parsing. Three arguments always mean explicit host, issue or manual, and server repository, even when host matches a configured name. Two mean name and issue or manual. Only for two, resolve the calling worktree via `resolveWorkspaceFromWorktree(io.cwd)` and `readConfig` on its config path. Match by exact name. For absent, empty or unmatched entries report `remote "<name>" is not configured` and show the explicit syntax. Keep workspace discovery errors actionable by including the explicit syntax with the original diagnostic. Reject other arities before SSH. In `remote-host`, append the decoded optional pair `["--agents", agents]` to the existing recursive `runCli` argument array when present.
- `src/remote.ts` — Feed both forms into the same `remote` function with resolved host, key, path and optional list. Retain host checks and home normalization for both forms. Extend `request` and `remoteRequest` to carry optional string `agents` through the existing single base64url JSON word. Validate on both encode and decode, rejecting nonstrings, blank or option-like values, NULs and any selection with manual. Omit the property when unspecified. Keep the list in order as one argument, with roster semantics checked on the server.
- `docs/setup-workspace.md` — Show the local runtime JSON entry, empty default, calling workspace requirement, both command forms with an issue and `--agents`, and manual without selection. Explain server repository paths, server onboarding, saved rosters and the need to update both installations.
- `test/verify-config.test.ts`, `test/remoteView.test.ts`, `test/cli.test.ts` — Extend the existing coverage below. No deletions.

## Exact file list to be created

None. Existing modules, documentation and test suites cover every changed boundary.

## Reuse and Scope

Use the schema-inferred `CoordinatorConfig` and existing saved config flow. Use the worktree locator for flat and nested workspaces. The explicit form continues to work from an unregistered desktop. Reuse the remote module's SSH lifecycle, shell quoting, fallback and private link handling unchanged. The numeric command already runs `prepareIssueStart`, `resolveIssueAgents` and the ordered `originalRoster` check. This preserves server-side seat aliases, profile rules, invalid ID errors and resume behavior without comparing against the desktop roster. Manual follows the local manual command's flag policy. No new dependency, service, declaration format or SSH command is needed.

## Tests

- In `test/verify-config.test.ts` extend the existing `buildWorkspaceConfig` fixture to check fresh empty output and preservation of a parsed saved entry. Check duplicate names and an unsafe host with in-memory schema inputs. Today the builder emits no section.
- In `test/remoteView.test.ts` extend one existing successful fake SSH `fixture().run` case to pass an ordered list with the explicit form and inspect the captured word using `remoteRequest`. Keep the quoted path assertion and other no-flag cases. Today extra arguments fail usage. Check malformed agent type and manual with selection directly through the decoder without spawning SSH.
- In `test/cli.test.ts` use `registeredWorkspace` with one destination written to its runtime config after setup and a spy on the remote transport to check that named invocation supplies the configured host and path plus the ordered list. Check a missing name returns the specified diagnostic without another call. Today the two-position form fails usage. Extend the existing “answers remote-host with one private line” test by configuring `agents: ["claude", "codex"]` in the solo fixture and sending `agents: "codex"` on its new issue launch and asserting persisted `originalRoster` equals `["codex"]` via `readStartState`. Keep existing flagless joins and manual checks. Today decoding drops that selection. Reuse the current launch sequence without extra retries or new live connections.
- Run each affected file in full with `pnpm exec vitest run test/verify-config.test.ts test/remoteView.test.ts` and `pnpm exec vitest run --config vitest.system.config.ts test/cli.test.ts`. The remote fixture uses `ensureBuilt` for the CLI.

## Alternatives Rejected

A global SSH registry would introduce another configuration location. Looking up every host locally would break explicit calls outside a workspace. Interpolating flags in shell text would bypass the existing structured request. Changing onboarding or storing the chosen roster in workspace settings would affect later runs.

## Risks and Mitigations

Ambiguous names could start work on the wrong machine. Reject duplicates and never fall back to treating an unknown name as a host. Preserve errors for invalid workspace wiring. Validate resolved hosts before opening a socket. Older servers discard unknown JSON fields, so document that agent selection requires updated server code. Keep legacy requests unchanged and avoid retrying an issue launch to negotiate versions.

## Conclusion

The desktop resolves a destination and forwards an optional ordered agent list. The server retains authority over issue startup and resume. Existing explicit calls and configs without remotes remain usable.
