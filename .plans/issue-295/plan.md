# Plan: protocol beside `action.md`, skip-and-warn on tracked hook files (issue 295)

Baseline: `2007c574a66db7ca519fc129fb57d1278e6ba120`.

## Exact File List to be changed or deleted

No file is deleted.

### Protocol delivery

- `src/paths.ts` — add `protocol: containedPath(root, "protocol.md")` to
  `AgentRuntimePaths` and `agentRuntimePaths`.
- `src/steps.ts` — add required `protocolPath` and `commitPrefix` to
  `InternalOrder`; remove the `skip-worktree` sentence from
  `BRANCH_PREPARED_NOTE`, keeping "already checked this clone out", "do not
  create/switch" and "report instead of repairing".
- `src/action.ts` —
  - Extract the temp-file, fsync and rename body of `writeAction` into a local
    `writeAtomicText`. `writeAction` writes the protocol to
    `order.protocolPath` with it **first**, then `action.md`. All three
    publishers (`prepareAction`, `rewriteOrderedAction`, `reissue`) already
    call `writeAction`, so none can omit or reorder the protocol. A protocol
    write failure throws before `action.md` or any cursor changes.
  - Both renderers emit one shared essential-rules block directly after the
    front matter: agent identity; prepared branch; commit prefix; submission
    mode (response mode: no commit or push); read bound files directly and do
    not run `git status`/`git diff`; complete, re-read, then ready; report
    conflicting instructions instead of choosing silently; absolute
    `protocol.md` path, to be re-read after a restart or compaction. Front
    matter fields and `parseAction` do not change.
  - The block must not contain a line equal to `## Bound input files` or
    starting `Not every bound input could be exported`:
    `coord_action_lists_files` in the generated Git shim greps for both.
- `src/runLoop.ts` — `buildOrder` fills `protocolPath` from
  `agentRuntimePaths` and `commitPrefix` from `agentLabel`; drop the
  `installRoot` lookup and overlay log text in `initializeEffects`, keeping the
  config read that supplies `githubProfile`.
- `src/orderScaffold.ts` — the three "also in AGENTS.md" strings become "also
  in protocol.md".
- `templates/product/AGENTS.protocol.md` — remove the `skip-worktree` and
  clone-overlay passages; say the file sits beside `action.md` and must be
  re-read after restart or compaction. Keep headings, probe and ready rules.
- `templates/product/AGENTS.md` — remove the `skip-worktree` bullet.

### Retire clone instruction files

- `src/agentsProtocol.ts` — remove `writeCloneAgentsProtocol`,
  `writeClaudeAgentsShim`, `clearClaudeAgentsShim`, `liftCloneAgentsProtocol`,
  `ensureAgentsMdSkipWorktree`, `captureCloneAgentsProtocol`,
  `restoreCapturedAgentsProtocol`, `agentsMdDiffersOnlyByProtocol`,
  `cloneAgentsProtocolState` and `clearAgentsProtocolFile`.
  - Add `readAgentProtocol()`, which reads the template from the running
    coordinator's own root (one level above `src/` or `dist/`), so protocol
    text always matches the code that rendered `action.md`.
  - Split the existing intro rendering into `renderProductAgentsMd(...)`.
    `writeProductAgentsProtocol` writes it only when no `AGENTS.md` exists and
    no case alias is tracked; otherwise it logs that the file is left alone.
- `src/install.ts` —
  - Remove the clone overlay/shim calls and the uninstall lift/clear calls.
  - `wroteAgentsMd` is true only when this run creates the file.
  - Uninstall deletes the product `AGENTS.md` only if `wroteAgentsMd`, it is
    untracked, and its bytes equal `renderProductAgentsMd` for the saved
    project, base branch and toolchain. Otherwise report it as kept. The branch
    that strips a protocol block from an existing file is removed.
  - Hook skip results feed `kept` on uninstall; see below.
- `src/setupWorkspace.ts` — remove `liftCloneAgentsProtocol` from
  `syncAgentClone`.
- `src/prepareAgentBranch.ts` — remove `restoreProtocol`, the capture/lift/
  restore calls, `ProtocolRestoreOutcome`, `protocol`, `hadOverlay` and the
  `installRoot` inputs. `blockingDirtyPaths` treats `AGENTS.md` like any other
  path. Remove the manual-mode hidden-edit special case, since a normal edit is
  now visible in status. Batch preflight, WIP preservation, discard policy and
  HEAD/base assertions stay as they are.
- `src/productIgnore.ts` — remove `/AGENTS.md` and `CLAUDE.md` from
  `DEFAULT_CLONE_IGNORES`.
- `src/wipeIssue.ts` — drop the `installRoot` argument.
- `src/cli.ts` — drop `installRoot` from `ManualCleanup` and the
  prepare/readiness calls; replace the two "overlay (skip-worktree) blocks it"
  messages with plain reset-clones advice; make `coord manual` print one
  copyable first message per agent containing its `<agent>/<name>` branch
  pattern, its `Label: ` commit prefix, and the rule not to fabricate
  coordinator evidence.
- `scripts/setup_claude.sh` — stop writing `CLAUDE.md`; drop it from
  `AGENT_IGNORES` and from messages. Keep `.claude/tmp` and hooks setup.
- `scripts/setup_antigravity.sh` — stop writing `GEMINI.md` and
  `AGENT_IDENTITY.md`; drop their ignores, messages and the "ACTION NEEDED"
  AGENTS.md prompt.
- `scripts/setup_codex.sh`, `scripts/setup_cursor.sh` — only the generated
  sentence "Follow the repo-root AGENTS.md workflow exactly" and matching
  comments change, to point automated work at `action.md`/`protocol.md`.
- `scripts/lib/launcher.sh` — correct the Muse comment that says the clone is
  trusted to load an overlay. No generated launcher line changes.

### Tracked hook files

- `src/gitExec.ts` — add `trackedPathAlias(clone, relativePath): string | null`.
  It compares lower-cased paths from `git ls-files -z` and
  `git ls-tree -r -z --name-only HEAD`, returning the tracked spelling.
  - A non-worktree returns null; an unborn `HEAD` uses the index only; any
    other Git failure throws rather than being read as "untracked".
  - Raise `maxBuffer` in `git()` to 64 MiB. Node's default is 1 MiB, and I
    confirmed `spawnSync` fails with `ENOBUFS` above it, so a large product's
    path list would break install. The `:(icase)` pathspec is not an
    alternative: `git ls-tree` rejects it (checked).
- `src/agentHookSync.ts` — add `trackedHookFile(clone, agent)` and one shared
  warning renderer. `syncAgentLifecycleHooks` and `removeAgentLifecycleHooks`
  check it **before** `readDocument`, so even invalid tracked JSON is left
  alone; sync logs the warning, removal returns `kept: true`.
  `inspectAgentLifecycleHooks` gains kind `tracked`.
- `src/claudeStatusLine.ts` — sync, remove and inspect do nothing when
  `settings.local.json`, `coord-statusline.sh` or `coord-statusline.json` is
  tracked; inspect gains kind `tracked`.
- `src/doctor.ts` — add `warnings: string[]` to `DoctorReport`, printed by
  `renderDoctorReport` but excluded from `findings` and `exitCode`. A tracked
  hook or sidecar yields a warning and no `lifecycleHooks` or
  `resourceTelemetry` finding. `inspectStartupAgent` includes the same warning;
  `reportStartup` already prints its strings as `[WARN]`. Remove the
  `agentsProtocol` findings and class; code 21 is not reused.

The warning names the tracked file and says native hooks and signals are
skipped for that agent while Git hooks, `action.md` and `coord next` remain
active.

### Guards when hooks are skipped

- `src/shellGuard.ts` — `containmentPolicy` returns null unless the hook file
  contains `AGENT_LIFECYCLE_HOOK_MARKER`. `recordContainmentProbe` returns
  `{ hook: "unverified", shim: "unverified", pending: false, reason }` when the
  session or policy is absent, and writes no mailbox file. Identity, issue and
  roster errors still throw. Mailbox ingestion does not change.
- `src/tmux.ts` — for Claude only, if the clone settings lack the marker and
  have no explicit `editorMode`, `resolveNudgeKeys` uses `vimInsertPrelude`
  only when the pane shows a Vim indicator; otherwise the prelude is empty.
  Configured `nudgePrelude`, explicit `editorMode`, managed settings and submit
  keys behave as today.

### Documentation

- `docs/setup-workspace.md` — delivery, tracked-hook warnings, uninstall rules,
  and the breaking-change note: re-clone and re-run `coord onboard`, or clear
  `skip-worktree` and remove old `AGENTS.md` overlays and `CLAUDE.md`/
  `GEMINI.md`/`AGENT_IDENTITY.md` shims by hand. There is no changelog file.
- `docs/coord-driver.md`, `docs/repo-map.md` — remove overlay and
  `skip-worktree` descriptions; describe `protocol.md`.

### Existing tests

- `test/action.test.ts`, `test/agentHookSync.test.ts`, `test/cli.test.ts`,
  `test/doctor.test.ts`, `test/evidence.test.ts`, `test/install.test.ts`,
  `test/onboard.test.ts`, `test/orderScaffold.test.ts`, `test/paths.test.ts`,
  `test/prepareAgentBranch.test.ts`, `test/runLoop.test.ts`,
  `test/shellGuard.test.ts`, `test/tmux.test.ts`, `test/wipeIssue.test.ts`

## Exact file list to be created

None. `protocol.md` is a runtime file rendered by coord, not a repository file.

## Reuse and Scope

Reused as is:

- `writeAction`'s atomic write, `containedPath`, `assertNoSymlink` and
  `agentRuntimePaths`. The single `writeAction` choke point enforces ordering.
- `AGENT_LIFECYCLE_HOOK_MARKER`, `plannedDocument` and the existing merge and
  removal code. Untracked files take exactly today's path.
- `agentLabel` for the commit prefix, the same source install uses for
  `consensus.agentLabel`.
- `renderAgentsProtocolBlock`, still used for a newly created product
  `AGENTS.md`.
- `inspectStartupAgent` and `reportStartup` for startup warnings; `kept` for
  uninstall reporting; `vimInsertPrelude` for pane detection.
- Test fixtures: `makeProduct`, `git`, `tryGit`, `installOnce`,
  `uninstallOnce`, `seedClone`, and the existing CLI probe fixture.

New helpers are limited to `trackedPathAlias` (three callers: hooks, status
line, product `AGENTS.md`), `trackedHookFile` with its warning text,
`readAgentProtocol` and `renderProductAgentsMd`. There is no new module or
dependency.

Outside scope, per the issue: migration of old clones, ownership ledgers,
hook backups, mailbox changes, global hook dispatchers and `--settings`
isolation. `docs/analytics.md` is a dated analysis and stays unchanged.

**This repository's own `AGENTS.md` is deliberately not in the file map.** It
contains a stale `skip-worktree` paragraph, but the installed coordinator marks
it `skip-worktree` in every agent clone and agents may not clear that bit, so an
edit could not be staged. The owner should trim it from an ordinary checkout
after release.

## Tests

Each case joins an existing file.

1. `test/install.test.ts`
   - Table over lower- and upper-case `AGENTS`, `CLAUDE`, `GEMINI` names plus
     the four hook JSONs (with one case-aliased hook path): commit them in the
     product, install, prepare the issue branch, uninstall. Bytes, `HEAD`,
     `git ls-files -s -v` and empty `git status --porcelain` stay identical.
     One case variant per product, so it also runs on case-insensitive macOS.
   - A default install creates no clone `AGENTS.md`, `CLAUDE.md`, `GEMINI.md` or
     `AGENT_IDENTITY.md`; replaces the overlay assertions at lines 367-383.
   - `--write-product` leaves an existing `AGENTS.md` byte-identical; replaces
     the "appends the protocol block" case. Uninstall removes an untouched
     generated file and keeps an edited or tracked one.
   - The vendor-identity loop keeps Codex and Cursor, and asserts the Claude and
     Antigravity scripts no longer write the retired files.
2. `test/agentHookSync.test.ts`
   - For each vendor: tracked in the index only, in `HEAD` only, and through a
     case alias. Sync, inspect and remove leave bytes untouched and return
     `tracked`/`kept`. Include invalid tracked JSON and a tracked status-line
     sidecar.
   - A path list over 1 MiB does not break the tracked check.
   - Existing merge, refresh and removal cases stay unchanged as the proof for
     untracked files.
3. `test/doctor.test.ts` — tracked hook: one warning naming the file, exit 0,
   and the same text from `inspectStartupAgent`. Existing missing/modified cases
   still exit non-zero. Remove the two overlay cases.
4. `test/onboard.test.ts` — onboarding a product with a tracked hook prints the
   warning and returns doctor exit 0.
5. `test/action.test.ts`
   - `writeAction` publishes `protocol.md` with the template text; if the
     protocol write fails, no `action.md` appears.
   - Git and response actions carry every inline rule and the absolute protocol
     path; `parseAction` still round-trips; the two shim-matched lines are
     absent when no inputs are bound.
6. `test/shellGuard.test.ts` — `containmentPolicy` is null for a foreign hook
   file and set for a managed one.
7. `test/cli.test.ts` — `containment-probe` with no session or no managed hook
   exits 0, reports unverified and writes no mailbox file; `coord manual` prints
   the branch pattern and commit prefix for each agent.
8. `test/tmux.test.ts` — unmanaged Claude settings and a plain pane give an
   empty prelude; a visible NORMAL or VISUAL indicator still gives the Vim keys;
   explicit `vim` still gives `a`. Three assertions that expect a blind `a` for
   absent or invalid settings change, because those files are also unmanaged.
9. `test/prepareAgentBranch.test.ts`, `test/wipeIssue.test.ts`,
   `test/runLoop.test.ts` — remove overlay-only cases; keep WIP, discard,
   refusal and base-reset cases on a plain tracked `AGENTS.md`; assert its index
   flag stays normal and that an edited `AGENTS.md` blocks a branch switch.
10. `test/paths.test.ts`, `test/orderScaffold.test.ts`, `test/evidence.test.ts`
    — new path, wording and required order fields.

Focused commands during development:

```sh
pnpm vitest run --config vitest.config.ts test/action.test.ts test/doctor.test.ts test/evidence.test.ts test/orderScaffold.test.ts test/paths.test.ts test/prepareAgentBranch.test.ts test/runLoop.test.ts test/shellGuard.test.ts test/tmux.test.ts
pnpm vitest run --config vitest.system.config.ts test/agentHookSync.test.ts test/cli.test.ts test/install.test.ts test/onboard.test.ts test/wipeIssue.test.ts
```

The commit hook owns `pnpm check:fast`; the coordinator owns the full
`pnpm check`.

**Owner check before release:** in live Claude, Codex and Antigravity sessions,
confirm each can read `action.md` and `protocol.md` under current permissions.
They share a directory and no grant changes, but automated tests cannot prove
this, and implementers must not report it as done.

## Alternatives Rejected

- **Write `protocol.md` at each publication site.** Three sites must then stay
  ordered; a later fourth could publish an action without its protocol.
- **Render from the workspace's recorded install root.** It can be missing,
  moved or a different version, and vendored clones record none.
- **Write `protocol.md` once at issue start.** A coordinator upgraded mid-issue
  would pair new actions with old protocol text.
- **Report a tracked hook as an ordinary doctor finding, or with code 0.**
  Findings define the exit code; a zero code would hide real drift through
  `Math.min`.
- **Check only the index, or only the exact path.** Misses a file staged for
  removal but present in `HEAD`, and case aliases on macOS.
- **Record a hash of the generated product `AGENTS.md`.** Re-rendering and
  comparing bytes needs no schema change. After a template upgrade it keeps the
  file, which is the safe direction.
- **Detect and repair old overlays.** The issue excludes migration.

## Risks and Mitigations

- **Old clones.** An overlay left under `skip-worktree` can block a checkout or
  show stale rules, and old shims become visible untracked files once their
  ignores go. This is the accepted breaking change; the docs give both
  remedies.
- **Skipped hooks reduce signals.** The guard, session identity and activity
  signals are absent for that agent. The warning says so, containment stays
  unverified, and later actions still go out on the `ready` file.
- **A Claude user with Vim enabled only in home settings and a tracked local
  file.** No blind `a` is sent when the pane shows no indicator, as the issue
  requires. Explicit `nudgePrelude` remains the override and will be documented.
- **A tracked file that contains coord's marker.** Install still leaves it
  untouched, while `containmentPolicy` may bind it, because the issue defines
  managed by marker. Coverage still needs an observed denial and probe.
- **Reinstall forgets ownership of a generated product `AGENTS.md`.** This is
  existing behavior: a second run records `wroteAgentsMd: false`. Uninstall then
  leaves the file, never deleting owner content.
- **Longer actions.** The inline block is short and fixed; full detail stays in
  `protocol.md`.
- **Broad removal in `prepareAgentBranch.ts`.** Existing WIP, discard and
  batch-refusal tests stay and guard the behavior that is not being retired.

## Conclusion

Publish the protocol through the one existing action writer, delete the clone
overlay machinery, and put one tracked-path check in front of the existing hook
merge code. Untracked hook files behave as they do today; tracked files are never
touched and produce warnings that do not change exit codes. The change adds no
repository files and no migration.
