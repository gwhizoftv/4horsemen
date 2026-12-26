# Issue 313 fixture audit

The fixture changes remove **240 repository creations per test run**, from **988 to 748**. This audit compares one pass at `fcd7080380ea070a89f844027c6661165beef351` with the same cases after migration on 2026-12-25.

Of the 397 setups, 200 got smaller and 197 stayed the same. Of 363 cases that created repositories, 187 use less Git setup and 31 no longer create any repository. All 83 linked worktree operations remain.

| Operation | Baseline | After | Saved |
| --- | ---: | ---: | ---: |
| W — initialize a non-bare worktree | 397 | 363 | 34 |
| R — create a bare origin | 283 | 94 | 189 |
| M — create a mirror or other bare test repository | 41 | 39 | 2 |
| C — clone a non-bare repository | 267 | 252 | 15 |
| L — add a linked worktree | 83 | 83 | 0 |

Each W starts one fixture setup. R, M and C count separate repositories, including those created downstream by the installer. A bare clone counts once under R or M. M includes one redirect decoy in both runs. L shares an existing repository. The figures describe setup work across the run, including replacements at the same path. They do not measure simultaneous disk use.

## What changed

- **Shared products.** The baseline had 187 calls in 173 test declarations. Expanding tables gives 220 calls in 206 cases. All 220 created a worktree and bare origin. After migration 18 use directories, 152 use local Git and 50 still publish a product. This saves 170 origins, 18 initializations and one doctor clone. Doctor alone has 27 declarations, 29 cases and 30 setups because one case installs twice.
- **Other setups.** Of 177 direct initializations, 161 remain. The 30 branch preparation call sites expand to 32 setups. Thirteen now use local history and one uses that history with an offline URL. The other 18 retain published history. This saves 14 origins and 14 second clones. Nine of 12 Grok host rows stop before readiness, five of 14 bootstrap rows stop before cloning, and two verification rows only need runtime data or files. Those 16 avoid 16 initializations, five origins and two mirrors.
- **Isolation.** Each setup owns its paths. A seeded tip uses `git update-ref refs/remotes/origin/main HEAD` in a committed product. The installer can clone locally. URL-only preconditions have no tracking tip. Real remotes remain for transport and independent checkout controls. The same cases now also check an empty profile workspace, an absent locator origin, the initial tracking tip and the fixture instruction in the working guidance, protocol and four actions. These extra assertions add no setups.

## Counting method

Read all 58 test files across the fast, system and e2e configs. Start with `rg -n 'makeProduct|installFixture|\b(init|clone|worktree)\b|BareMirror|initializeEffects' test -g '*.ts'`. Follow test hooks, local wrappers, support helpers, scripts and invoked code. Count each call in a test body to `makeProduct`, installer, onboard or vendor `product`, doctor or hook `installed`, CLI `installedWorkspace` and shell guard `fixture` once. Expand every parameter row, including all five shell guard vendors, and count independent calls in the same row separately. Count direct setups outside those wrappers. A stub folder, injected runner or read of the current checkout contributes zero.

The existing Vitest cache put hookSync, doctor, onboard and prepareAgentBranch at about 90, 88, 88 and 76 seconds. Those historical times guided priorities. The cache also included retired suites. Different batch sizes, concurrency and tracing costs preclude a timing comparison here.

For a cross-check on macOS with Node 26 and Vitest 4, use a fresh per-test `GIT_TRACE2_EVENT` file. Match start, command name and exit by Git session. Count successful init, clone and worktree add calls. Keep failed fetches for the separate transport comparison. Compare rows by file, expanded title and table position. Use the same setup files and inputs for both runs. Two isolated environments require source counts. Bootstrap supplies its own environment for eight first clones, and the last wipe test clears Git variables before cloning its mirror and adding one worktree. The developer checkout in bootstrap is already in the trace.

Baseline measurement covered 848 cases across 36 files. The 20 changed suites were measured again across all 493 cases. Unmodified suites carry their baseline counts forward. Counts assume one run through the observed platform branches, excluding diagnostic reruns. The baseline onboarding defaults case and the later multi-agent profile and trust cases exceeded their time limits under tracing. They passed in isolation with identical allocations and fetch observations.

Without instrumentation, 492 of 493 cases passed in the four focused groups. The account repair case in `install.clones` took 15.2 seconds against a 15-second limit in the ten-file batch. All 13 cases in that file passed on a separate run with the same limits.

## Transport check

The temporary observer recorded the installer warning before forwarding it to the normal logger, including when the caller discarded output. Compared per case and in order, the 20 suites produced **114 → 113** traced fetches, with **35 → 35** failures. The only removal was the successful setup fetch in verify-config. Its replacement fixes the initial tracking ref before later commits. Every other successful fetch remained successful, including the missing-baseline branch preparation. Comparisons normalize per-run paths and the generated Node verification pin.

The same six cases logged all 16 `could not fetch origin/main` warnings in both runs. These paths already used explicit example GitHub URLs. The onboarding defaults case logged ten, custom runtime re-onboarding two, nested re-onboarding one and the later doctor failure one. The two CLI Terminal provisioning cases logged one each. The other 19 failed Git calls had no such warning. They comprise 17 existing origin fetches in onboarding and CLI flows and two deliberate unavailable-origin checks in branch preparation. No new fetch failure appeared.

## Setup totals by file

Cases count expanded rows creating Git resources before and after. Reduced gives affected cases / affected setups. Shared gives the baseline product calls and their replacements as directory / local / full. Direct counts W outside that family before and after. Resource columns include both families. A single number is unchanged.

| Test file | Cases | Reduced | Shared | Direct | W | R | M | C | L |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `agentEvent` | 7 | 0 | — | 9 | 9 | 0 | 0 | 0 | 0 |
| `agentHookSync` | 7 | 0 | — | 7 | 7 | 0 | 0 | 0 | 0 |
| `agentLanguage` | 1 | 0 | — | 1 | 1 | 0 | 0 | 0 | 0 |
| `ballotPublication` | 1 | 0 | — | 1 | 1 | 1 | 1 | 0 | 1 |
| `bootstrap` | 14 → 9 | 5 / 5 | — | 14 → 9 | 14 → 9 | 14 → 9 | 0 | 9 | 0 |
| `cli` | 63 → 54 | 26 / 26 | 18 → 0/17/1 | 50 → 41 | 68 → 59 | 20 → 3 | 0 | 18 | 0 |
| `doctor` | 29 → 28 | 29 / 30 | 30 → 1/29/0 | 0 | 30 → 29 | 30 → 0 | 0 | 31 → 30 | 0 |
| `finalization` | 2 | 0 | — | 4 | 4 | 0 | 0 | 0 | 0 |
| `hookSync` | 39 → 38 | 15 / 15 | 39 → 1/14/24 | 0 | 39 → 38 | 39 → 24 | 0 | 38 | 0 |
| `install.clones` | 12 | 6 / 6 | 12 → 0/6/6 | 0 | 12 | 12 → 6 | 1 | 18 | 0 |
| `install.configuration` | 21 | 13 / 13 | 21 → 0/13/8 | 0 | 21 | 21 → 8 | 0 | 17 | 0 |
| `install.launchers` | 14 → 13 | 12 / 12 | 14 → 1/11/2 | 0 | 14 → 13 | 14 → 2 | 0 | 13 | 0 |
| `install.mailbox` | 9 → 8 | 6 / 7 | 11 → 1/6/4 | 0 | 11 → 10 | 11 → 4 | 0 | 14 | 0 |
| `install.setup` | 18 → 9 | 18 / 20 | 21 → 11/9/1 | 1 | 22 → 11 | 21 → 1 | 0 | 7 | 0 |
| `install.terminalProfiles` | 4 → 3 | 2 / 2 | 4 → 1/1/2 | 0 | 4 → 3 | 4 → 2 | 0 | 13 | 0 |
| `install.uninstall` | 11 | 11 / 13 | 13 → 0/13/0 | 0 | 13 | 13 → 0 | 0 | 15 | 0 |
| `integration` | 1 | 0 | — | 1 | 1 | 1 | 1 | 4 | 15 |
| `mirror` | 5 | 0 | — | 5 | 5 | 5 | 6 | 0 | 4 |
| `onboard` | 13 | 13 / 16 | 17 → 1/15/1 | 0 | 17 → 16 | 17 → 1 | 0 | 24 | 0 |
| `pinValidation` | 2 | 0 | — | 3 | 3 | 0 | 0 | 0 | 0 |
| `prepareAgentBranch` | 24 | 12 / 14 | — | 32 | 32 | 32 → 18 | 0 | 33 → 19 | 0 |
| `runLoop.inputs` | 1 | 0 | — | 2 | 2 | 0 | 0 | 0 | 0 |
| `runLoop.publication` | 4 | 0 | — | 4 | 4 | 0 | 4 | 0 | 16 |
| `runLoop.recovery` | 4 | 0 | — | 4 | 4 | 0 | 0 | 0 | 0 |
| `runLoop.runner` | 1 | 0 | — | 1 | 1 | 0 | 1 | 0 | 0 |
| `runLoop.verification` | 16 → 15 | 1 / 1 | — | 16 → 15 | 16 → 15 | 0 | 12 → 11 | 0 | 25 |
| `shellGuard` | 11 → 10 | 11 / 11 | 11 → 1/10/0 | 0 | 11 → 10 | 11 → 0 | 0 | 0 | 0 |
| `vendor` | 2 | 1 / 1 | 2 → 0/1/1 | 0 | 2 | 2 → 1 | 0 | 3 | 0 |
| `verificationRunner` | 13 → 12 | 1 / 1 | — | 13 → 12 | 13 → 12 | 0 | 13 → 12 | 0 | 21 |
| `verify-config` | 3 | 3 / 4 | 4 → 0/4/0 | 0 | 4 | 4 → 0 | 0 | 0 | 0 |
| `wipeIssue` | 8 | 0 | — | 8 | 8 | 8 | 2 | 10 | 1 |
| `workspace` | 3 | 2 / 3 | 3 → 0/3/0 | 1 | 4 | 3 → 0 | 0 | 0 | 0 |
| **Total** | 363 → 332 | 187 / 200 | 220 → 18/152/50 | 177 → 161 | 397 → 363 | 283 → 94 | 41 → 39 | 267 → 252 | 83 |

The other 26 files create no repositories. Names here and in the summary omit `test/` and `.test.ts`.

`action`, `agentLifecycle`, `analytics`, `ballotResponse`, `codexQuota`, `cursorHookUsage`, `detachIssue`, `evidence`, `githubAuth`, `githubIssue`, `hash`, `interactive`, `issueReport`, `machine`, `orderScaffold`, `paths`, `protocol`, `runLoop.decisions`, `runLoop.delivery`, `runLoop.workflow`, `state`, `tmux`, `transcriptRead`, `versionBump`, `workflows`, `wrapper`.

## Case inventory

Each row shows the baseline and the setup used after migration. The letter codes above give physical counts. The last column identifies the dependency or the point where setup can stop. A multiplicity applies to the letter immediately after it. A directory alongside Git resources marks a formerly independent full setup.

### test/agentEvent.test.ts

`runtimeFixture` uses local Git configuration to route real callbacks. Each wired identity gets its own worktree.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| keeps actual Claude failure fields, redacted, and never journals or counts status renders as activity | W | W | Keep — Local routing config |
| never journals tool hooks, which only count as watchdog activity | W | W | Keep — Local routing config |
| routes a hook through clone identity into the separate lifecycle state | W | W | Keep — Local routing config |
| journals Claude and Codex identity only when the hooks supply it | 3W | 3W | Keep — Local routing config |
| routes Antigravity status-line session identity from payload cwd without flags or issue env | W | W | Keep — Local routing config |
| ignores Cursor callbacks once the clone launches Grok | W | W | Keep — Local routing config |
| journals Cursor tool usage and counts the tool only as watchdog activity | W | W | Keep — Local routing config |

### test/agentHookSync.test.ts

The local worktrees exercise index ownership, tracked files, lock recovery and refreshes. Mocking Git would hide index failures.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| finds a case alias past 1 MiB in both the unborn index and a staged deletion | W | W | Keep — Tracked ownership and index state |
| preserves newly tracked hooks and refuses an unreadable index | W | W | Keep — Tracked ownership and index state |
| skips tracked owner.txt and leaves a stale lock without a valid PID alone | W | W | Keep — Tracked ownership and index state |
| skips tracked pid and leaves a stale lock without a valid PID alone | W | W | Keep — Tracked ownership and index state |
| skips tracked payload and leaves a stale lock without a valid PID alone | W | W | Keep — Tracked ownership and index state |
| recovers an abandoned untracked lock and distinguishes tracked settings from inventory failures | W | W | Keep — Tracked ownership and index state |
| preserves owner input, output and settings without invoking Git on each refresh | W | W | Keep — Tracked ownership and index state |

### test/agentLanguage.test.ts

The hook diagnostic test invokes real hook bodies with Git metadata. The workflow text checks reuse the existing renderers without creating a repository.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| keeps internal vocabulary out of hook diagnostics an agent sees | W | W | Keep — Hook lookup |

### test/ballotPublication.test.ts

The publication test starts from a product, bare origin and mirror. Its detached worktree must write attributed evidence to an independent branch.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| creates a coordinator-authored evidence commit via worktree | W R M L | W R M L | Keep — Author and published refs |

### test/bootstrap.test.ts

`fixture` used to couple fake tools and home to published source. `toolFixture` alone exercises failures before clone. The remaining script paths use a real checkout, including the pre-existing developer checkout.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| builds from a pipe when pnpm is accepted but the separate gh and tmux offer is declined | W R C | W R C | Keep — Real checkout and selector |
| stops before cloning without a required tool (declined) | W R | Directory | Reduce — Tool check stops before clone |
| stops before cloning without a required tool (no terminal) | W R | Directory | Reduce — Tool check stops before clone |
| stops before cloning without a required tool (no brew) | W R | Directory | Reduce — Tool check stops before clone |
| stops if tmux remains missing after an approved install (brew exit 0) | W R | Directory | Reduce — Tool check stops before clone |
| stops if tmux remains missing after an approved install (brew exit 2) | W R | Directory | Reduce — Tool check stops before clone |
| offers Node for an old PATH runtime and resolves the new Node even later on PATH | W R C | W R C | Keep — Real checkout and selector |
| reports a checkout error without offering Node if the selector is missing | W R C | W R C | Keep — Real checkout and selector |
| reports a checkout error without offering Node if the selector is not executable | W R C | W R C | Keep — Real checkout and selector |
| stops before frozen install for the wrong effective pnpm major | W R C | W R C | Keep — Real checkout and selector |
| keeps selector diagnostics out of the Node path for overrides and nvm discovery | W R C | W R C | Keep — Real checkout and selector |
| honors --root over the environment, builds, owns its clone, and manages the PATH link | W R C | W R C | Keep — Real checkout and selector |
| fast-forwards a clean checkout and refuses a dirty one without moving HEAD | W R C | W R C | Keep — Real checkout and selector |
| does not claim a pre-existing checkout and refuses foreign launchers | W R C | W R C | Keep — Real checkout and selector |

### test/cli.test.ts

`setup` normally writes launcher stubs. `wireClone` supplies actual Git state for account checks. Grok compatibility refusals use the existing stub, while the launcher and account tests exercise installed metadata, readiness or branch state. `installedWorkspace` seeds a tip and preserves its explicit URL. The wipe, reset and detach controls use independent refs.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| checks the Grok host on fresh start (missing) | W | Launcher stub | Reduce — Host check stops before branch setup |
| checks the Grok host on fresh start (Cursor CLI) | W | Launcher stub | Reduce — Host check stops before branch setup |
| checks the Grok host on fresh start (Grok 1.x) | W | Launcher stub | Reduce — Host check stops before branch setup |
| checks the Grok host on fresh start (Grok 3.x) | W | Launcher stub | Reduce — Host check stops before branch setup |
| checks the Grok host on fresh start (not unified) | W | Launcher stub | Reduce — Host check stops before branch setup |
| checks the Grok host on fresh start (missing flag) | W | Launcher stub | Reduce — Host check stops before branch setup |
| checks the Grok host on fresh start (prose only) | W | Launcher stub | Reduce — Host check stops before branch setup |
| checks the Grok host on fresh start (failed version) | W | Launcher stub | Reduce — Host check stops before branch setup |
| checks the Grok host on fresh start (timeout) | W | Launcher stub | Reduce — Host check stops before branch setup |
| checks the Grok host on fresh start (stale launcher) | W | W | Keep — Issue branch and launcher |
| checks the Grok host on fresh start (found as agent) | W | W | Keep — Issue branch and launcher |
| checks the Grok host on fresh start (current) | W | W | Keep — Issue branch and launcher |
| updates and launches the same 'codex' installation ('coord', product pin: true, case 0) | W | W | Keep — Issue branch and launcher |
| updates and launches the same 'claude' installation ('home', product pin: true, case 1) | W | W | Keep — Issue branch and launcher |
| updates and launches the same 'claude' installation ('home', product pin: true, case 2) | W | W | Keep — Issue branch and launcher |
| updates and launches the same 'claude' installation ('coord', product pin: true, case 3) | W | W | Keep — Issue branch and launcher |
| updates and launches the same 'claude' installation ('coord', product pin: true, case 4) | W | W | Keep — Issue branch and launcher |
| updates and launches the same 'antigravity' installation ('home', product pin: true, case 5) | W | W | Keep — Issue branch and launcher |
| updates and launches the same 'muse' installation ('home', product pin: true, case 6) | W | W | Keep — Issue branch and launcher |
| updates and launches the same 'claude' installation ('pinned', product pin: true, case 7) | W | W | Keep — Issue branch and launcher |
| updates and launches the same 'claude' installation ('coord', product pin: false, case 8) | W | W | Keep — Issue branch and launcher |
| preserves env-split Node shebang arguments for maintenance and launch | W | W | Keep — Issue branch and launcher |
| preserves direct Node shebang arguments for maintenance and launch | W | W | Keep — Issue branch and launcher |
| records actual-tool probe observations separately from emitted denials and detects changed policy | W | W | Keep — Local guard identity |
| refuses to start before any GitHub or runtime effect when the selected account's credential is unavailable | W | W | Keep — Account and readiness metadata |
| binds start's gh and git calls to the account, freezes it, and re-validates it on resume | W | W | Keep — Account and readiness metadata |
| validates only the active roster's clones on resume | 3W | 3W | Keep — Account and readiness metadata |
| reports the workspace account through coord auth status | 3W | 3W | Keep — Account and readiness metadata |
| rejects invalid wipe product paths without changing repositories or runtime | W R C | W R C | Keep — Independent wipe targets |
| resolves coord next from an agent clone without --coord-runtime | W | W | Keep — Workspace and clone config |
| detaches tmux/Terminal UI after a completed coord N run | W R C | W R C | Keep — Remote and clone refs |
| reset-clones makes agent clones base-ready without wiping runtime | W R C | W R C | Keep — Remote and clone refs |
| grants exactly this participant's completion drop and responses, and repeats without rewriting | W | W | Keep — Launcher integrity and clone identity |
| never starts an issue through a launcher coord did not generate, and leaves it alone | W | W | Keep — Launcher integrity and clone identity |
| checks the launcher again after the issue branch replaced it | W | W | Keep — Launcher integrity and clone identity |
| refuses a guard that cannot run or a missing grant before any pane is repaired | W | W | Keep — Launcher integrity and clone identity |
| refuses edited, tracked or redirected paths and a runtime the sandbox would leave writable | W | W | Keep — Launcher integrity and clone identity |
| stops before launch effects when the owner's config.toml conflicts (0) | W | W | Keep — Launcher integrity and clone identity |
| stops before launch effects when the owner's config.toml conflicts (1) | W | W | Keep — Launcher integrity and clone identity |
| stops before launch effects when the owner's config.toml conflicts (2) | W | W | Keep — Launcher integrity and clone identity |
| stops before launch effects when the owner's requirements.toml conflicts (3) | W | W | Keep — Launcher integrity and clone identity |
| stops before launch effects when the owner's requirements.toml conflicts (4) | W | W | Keep — Launcher integrity and clone identity |
| stops before launch effects when the owner's disabled-hooks conflicts (5) | W | W | Keep — Launcher integrity and clone identity |
| stops before launch effects when the owner's trusted_folders.toml conflicts (6) | W | W | Keep — Launcher integrity and clone identity |
| requires the Git guard, and drops the participant by either name | W | W | Keep — Launcher integrity and clone identity |
| onboard provisions Terminal profiles unless opted out or dry-running | W R C | W C | Reduce — Cached tip and real installation |
| install provisions Terminal profiles unless opted out or dry-running | W R C | W C | Reduce — Cached tip and real installation |
| onboard succeeds when Terminal denies access | W R C | W C | Reduce — Cached tip and real installation |
| install succeeds when Terminal denies access | W R C | W C | Reduce — Cached tip and real installation |
| onboard honors an explicit branch without discovery | W R C | W C | Reduce — Cached tip and real installation |
| install honors an explicit branch without discovery | W R C | W C | Reduce — Cached tip and real installation |
| onboard leaves setup untouched after a failed lookup | W R C | W C | Reduce — Cached tip and real installation |
| install leaves setup untouched after a failed lookup | W R C | W C | Reduce — Cached tip and real installation |
| uses the saved account and --origin for bounded discovery during a read-only dry-run | W R C | W C | Reduce — Cached tip and real installation |
| accepts the boolean switches without swallowing the next option | W R | W | Reduce — Local product with cached tip |
| verifies a saved GitHub account before a repair install changes anything | W R C | W C | Reduce — Cached tip and real installation |
| emits a config that coord start accepts unchanged | W R C | W C | Reduce — Cached tip and real installation |
| infers owner and registered clone context while retaining the frozen mailbox | W R C | W C | Reduce — Cached tip and real installation |
| resolves analytics through an onboarded product | W R C | W C | Reduce — Cached tip and real installation |
| returns doctor's class-specific exit code | W R C | W C | Reduce — Cached tip and real installation |
| serves the hook bridge from the workspace config | W R C | W C | Reduce — Cached tip and real installation |
| activates adopted commands from code evidence, not an old manifest's pathname | W R | W | Reduce — Entry point history |
| freezes local hooks for a running issue when saved settings change | 2W | 2W | Keep — Workspace and clone config |

### test/doctor.test.ts

`installed` keeps the installer and real clone diagnostics with the original URL and a local tracking tip. Separate installs isolate damage. The malformed config case supplies the project and runtime directly and still checks startup compatibility. The stale vendor case retains real vendoring.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| warns about missing Terminal profiles without failing or guessing after a read error | W R C | W C | Reduce — Installed diagnostics from cached tip |
| inspects the active local policy after saved settings change | W R C | W C | Reduce — Installed diagnostics from cached tip |
| inspects the active coordinator policy after saved settings change | W R C | W C | Reduce — Installed diagnostics from cached tip |
| reuses installation checks for startup without claiming runtime trust | W R C | W C | Reduce — Installed diagnostics from cached tip |
| distinguishes a missing or disabled shim from a removed native guard | W R C | W C | Reduce — Installed diagnostics from cached tip |
| reports nothing on a healthy install | W R C | W C | Reduce — Installed diagnostics from cached tip |
| reports an outdated Grok launcher and a tracked Git guard with their remedies | W R C | W C | Reduce — Installed diagnostics from cached tip |
| reports a missing install root distinctly | W R C | W C | Reduce — Installed diagnostics from cached tip |
| reports missing hooks distinctly from a missing launcher | 2W 2R 2C | 2W 2C | Reduce — Two independent damaged installs |
| reports disabled Claude quota telemetry without changing anything | W R C | W C | Reduce — Installed diagnostics from cached tip |
| reports missing CLI lifecycle hooks separately from Git hooks | W R C | W C | Reduce — Installed diagnostics from cached tip |
| reports nudge delivery for an agent id with no lifecycle vendor mapping | W R C | W C | Reduce — Installed diagnostics from cached tip |
| accepts Muse's automatic delivery through its terminal adapter, without lifecycle hooks | W R C | W C | Reduce — Installed diagnostics from cached tip |
| reports a missing or crossed agent identity | W R C | W C | Reduce — Installed diagnostics from cached tip |
| reports a stale vendor stamp | W R C | W C | Reduce — Vendored install from cached tip |
| reports a config coord start would refuse | W R C | W C | Reduce — Installed diagnostics from cached tip |
| reports a declared executable that is not on PATH, at install time | W R C | W C | Reduce — Installed diagnostics from cached tip |
| accepts intentional empty local checks but reports truly undeclared verify | W R C | W C | Reduce — Installed diagnostics from cached tip |
| reports install-root drift separately from a missing install root | W R C | W C | Reduce — Installed diagnostics from cached tip |
| exits with the lowest code when several classes are wrong at once | W R C | W C | Reduce — Installed diagnostics from cached tip |
| reports, rather than throws, when a clone is no longer a repository | W R C | W C | Reduce — Installed diagnostics from cached tip |
| reports a missing clone under its own class, not as an identity fault | W R C | W C | Reduce — Installed diagnostics from cached tip |
| classifies a config coord start could not read | W R C | Directory | Reduce — Malformed runtime config |
| reports a clone with an unreadable index and continues checking the other agents | W R 2C | W 2C | Reduce — Installed diagnostics from cached tip |
| warns for tracked Claude settings.local.json without masking drift | W R C | W C | Reduce — Installed diagnostics from cached tip |
| warns for tracked Claude coord-statusline.sh without masking drift | W R C | W C | Reduce — Installed diagnostics from cached tip |
| reports a clone redirected at a different install root | W R C | W C | Reduce — Installed diagnostics from cached tip |
| reports hooks that lost the execute bit | W R C | W C | Reduce — Installed diagnostics from cached tip |
| reports a manifest that names a path it may not | W R C | W C | Reduce — Installed diagnostics from cached tip |

### test/finalization.test.ts

Local histories exercise ancestry and deletion-only cleanup. Independent negative examples require separate histories.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| accepts deletion-only cleanup for the current issue | W | W | Keep — Real commit range |
| rejects product changes and rewritten history | 3W | 3W | Keep — Real commit range |

### test/hookSync.test.ts

`installed` and `installedFromTrackingRef` share `installWith`. Both run the installer. Commit, drift and removal checks need a real clone and index. Push hooks require a reachable receiver even for refusals. Clean reinstalls exercise fetch.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| installs shims that carry no policy and exec the canonical bodies | W R C | W C | Reduce — Cached tip and installed clone |
| blocks commit and push when the install root is unset | W R C | W R C | Keep — Push to a real receiver |
| blocks when the install root points at a directory that no longer exists | W R C | W C | Reduce — Cached tip and installed clone |
| enforces branch ownership and the commit-message prefix | W R C | W C | Reduce — Cached tip and installed clone |
| blocks when agentId is unset but the coordination wiring remains | W R C | W R C | Keep — Push to a real receiver |
| still fails closed when an agent clone's identity is malformed | W R C | W C | Reduce — Cached tip and installed clone |
| unsets a legacy core.hooksPath so the installed hooks are the ones git runs | W R C | W R C | Keep — Fetch during reinstall or push |
| keeps product checks on their Node while selecting the coordinator Node (vendor=false) | W R C | W C | Reduce — Cached tip and installed clone |
| keeps product checks on their Node while selecting the coordinator Node (vendor=true) | W R C | W C | Reduce — Cached tip and installed clone |
| blocks a commit when a declared precommit command fails, in a non-Node product | W R C | W C | Reduce — Cached tip and installed clone |
| blocks a commit when the project declared no verification at all | W R C | W C | Reduce — Cached tip and installed clone |
| allows a commit when the project declared verification empty on purpose | W R C | W C | Reduce — Cached tip and installed clone |
| skips checks for .plans/issue-1/plan.md with product edits unstaged | W R C | W R C | Keep — Push to a real receiver |
| skips checks for .code-reviews/issue-1/comparison.md with product edits unstaged | W R C | W R C | Keep — Push to a real receiver |
| skips checks for .signals/issue-1/ready.json with product edits unstaged | W R C | W R C | Keep — Push to a real receiver |
| runs the docs profile on a manual branch, but product checks for mixed work and renames | W R C | W R C | Keep — Push to a real receiver |
| blocks documentation publication when the declared docs command fails | W R C | W C | Reduce — Cached tip and installed clone |
| allows a complete docs profile without product verify, but still blocks product work | W R C | W R C | Keep — Push to a real receiver |
| uses the hook identity's shared branch for a docs-only first push | W R C | W R C | Keep — Fetch during reinstall or push |
| guards the pushed artifact tree, index and working file in local mode | W R C | W R C | Keep — Push to a real receiver |
| guards the pushed artifact tree, index and working file in coordinator mode | W R C | W R C | Keep — Push to a real receiver |
| allows R4.implement product-before-signal and amendment publication with dirty product work | W R C | W R C | Keep — Push to a real receiver |
| allows R6.revise product-before-signal and amendment publication with dirty product work | W R C | W R C | Keep — Push to a real receiver |
| rejects a stale current action but leaves response and manual pushes alone | W R C | W R C | Keep — Push to a real receiver |
| keeps local push checks when start runtime state is unreadable | W R C | W R C | Keep — Push to a real receiver |
| keeps local push checks when cursors runtime state is unreadable | W R C | W R C | Keep — Push to a real receiver |
| runs the coordinated lists only for this agent's active issue branch, keeping integrity gates | W R C | W R C | Keep — Push to a real receiver |
| falls back to the local lists, saying why, for manual branches, multi-ref pushes and unusable runtime state | W R C | W R C | Keep — Push to a real receiver |
| copies the bodies in and leaves no install root for post-merge to prefer | W R C | W R C | Keep — Fetch during reinstall or push |
| enforces the same gates from the copied bodies | W R C | W R C | Keep — Fetch during reinstall or push |
| reports an edited hook rather than silently repairing it | W R C | W C | Reduce — Cached tip and installed clone |
| reports hooks shadowed by core.hooksPath | W R C | W C | Reduce — Cached tip and installed clone |
| includes the shared Node selector in the canonical hook digest | W R | Directory | Reduce — Digest inputs only |
| restores an execute bit that was lost, and reports it until then | W R C | W R C | Keep — Fetch during reinstall or push |
| detects an edited hook even when its manifest digest was edited to match | W R C | W C | Reduce — Cached tip and installed clone |
| refuses a manifest that names a path outside the hooks directory | W R C | W C | Reduce — Cached tip and installed clone |
| preserves and chains a hook the clone already had, and restores it on uninstall | W R C | W R C | Keep — Fetch during reinstall or push |
| refuses the shared branch, a peer's branch, force-pushes, and deletions | W R C | W R C | Keep — Push to a real receiver |
| gates every push when the project declared no critical paths | W R C | W R C | Keep — Push to a real receiver |

### test/install.clones.test.ts

`installOnce` exercises real clone creation. Keep independent origin coverage for human checkout, wiring, pushed aliases, divergence and account repair. Single installs can clone from a cached local tip. SSH refusal only needs the configured URL.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| advertises owner-driven manual work after installation | W R C | W C | Reduce — Cached tip and real installation |
| leaves the product master with an empty git status | W R C | W C | Reduce — Cached tip and real installation |
| leaves a fresh human clone with no coordination hooks and no new obligations | W R 2C | W R 2C | Keep — Independent human checkout |
| wires the agent clone rather than the product | W R C | W R C | Keep — Full clone wiring control |
| keeps tracked instructions and hooks clean through uninstall (case aliases false) | W R 4C | W R 4C | Keep — Pushed aliases and reinstall |
| keeps tracked instructions and hooks clean through uninstall (case aliases true) | W R 4C | W R 4C | Keep — Pushed aliases and reinstall |
| preserves and reports a edited Git shim | W R C | W C | Reduce — Cached tip and real installation |
| preserves and reports a tracked Git shim | W R C | W C | Reduce — Cached tip and real installation |
| seeds new agent clones from origin, not diverged local product main | W R C | W R C | Keep — Published and local tips diverge |
| binds clones to a selected GitHub account without storing a token, keeps it on reinstall, and removes it on uninstall | W R M C | W R M C | Keep — Reinstall and mirror credentials |
| launches an agent with the selected account's token only after GitHub accepts it | W R C | W C | Reduce — Cached tip and real installation |
| refuses a selected GitHub account on an SSH origin before creating any clone | W R | W | Reduce — SSH URL without transport |

### test/install.configuration.test.ts

`installOnce` needs a configured URL and committed main for dry run and bad branches. The previous checkout for `@{-1}` and explicit release refs remain. Reinstallation must still fetch and protect dirty work.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| makes no changes on a second run | W R C | W R C | Keep — Clean-base synchronization |
| dry-run reports work without performing it | W R | W | Reduce — Committed main and URL |
| uses a supplied tracking branch without creating an owner branch | W R C | W C | Reduce — Cached tip and real installation |
| rejects unusable branch bad..branch before clone/config writes | W R | W | Reduce — Committed main and URL |
| rejects unusable branch @{-1} before clone/config writes | W R | W | Reduce — Committed main and URL |
| rejects unusable branch missing/branch before clone/config writes | W R | W | Reduce — Committed main and URL |
| is accepted by the driver's own config parser unchanged | W R C | W C | Reduce — Cached tip and real installation |
| installs, preserves and explicitly clears the owner's post-completion hooks | W R C | W R C | Keep — Clean-base synchronization |
| records the install stamp under coord-runtime, never in the product tree | W R C | W C | Reduce — Cached tip and real installation |
| installs a new workspace with intentional empty final checks | W R C | W C | Reduce — Cached tip and real installation |
| writes the managed ignore block and AGENTS.md only with --write-product | W R C | W C | Reduce — Cached tip and real installation |
| preserves existing product AGENTS.md verbatim | W R C | W C | Reduce — Cached tip and real installation |
| preserves existing product AGENTS.MD verbatim | W R C | W C | Reduce — Cached tip and real installation |
| leaves an absent but committed case alias absent | W R C | W C | Reduce — Cached tip and real installation |
| only removes untouched product instructions after reinstall (edited) | W R C | W R C | Keep — Clean-base synchronization |
| only removes untouched product instructions after reinstall (tracked) | W R C | W R C | Keep — Clean-base synchronization |
| only removes untouched product instructions after reinstall (unchanged) | W R C | W R C | Keep — Clean-base synchronization |
| refreshes Claude's native preference in installed launchers with old Node first | W R C | W R C | Keep — Clean-base synchronization |
| fast-forwards a clean clone and refuses to rewrite a dirty one | W R C | W R C | Keep — Clean-base synchronization |
| refreshes every stamp field that the run's options changed | W R C | W R C | Keep — Clean-base synchronization |
| preserves chosen timing on reinstall and refuses malformed saved settings | W R C | W C | Reduce — Cached tip and real installation |

### test/install.launchers.test.ts

The fake Git check uses a child working directory. Generated launchers and shims still execute against actual installed clones. Existing-clone refreshes keep their remote.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| check mode decides without running an allowed real Git command, including delegate/manual branches | W R | Directory | Reduce — Fake Git and working directory |
| installs an untracked shim the launcher puts on PATH | W R C | W C | Reduce — Cached tip and real launcher |
| refuses the reads coordination owns and delegates everything else | W R C | W C | Reduce — Cached tip and real launcher |
| refuses even when the suite itself runs under a delegated git | W R C | W C | Reduce — Cached tip and real launcher |
| stays out of the way of manual mode and of other repositories | W R C | W C | Reduce — Cached tip and real launcher |
| blocks the pinned peer read only once the action lists the files | W R C | W C | Reduce — Cached tip and real launcher |
| replaces its own stale copy but never a file it did not write | W R C | W R C | Keep — Reinstall fetch |
| installs OpenCode with a persistent model and forwards argv without changing owner permissions | W R C | W R C | Keep — Reinstall fetch |
| uses native pnpm without Corepack (pnpm=true, corepack=true, lockfile=true) | W R C | W C | Reduce — Cached tip and real launcher |
| uses native pnpm without Corepack (pnpm=true, corepack=false, lockfile=true) | W R C | W C | Reduce — Cached tip and real launcher |
| uses native pnpm without Corepack (pnpm=false, corepack=true, lockfile=true) | W R C | W C | Reduce — Cached tip and real launcher |
| uses native pnpm without Corepack (pnpm=true, corepack=true, lockfile=false) | W R C | W C | Reduce — Cached tip and real launcher |
| launches Muse unsandboxed with automatic delivery and no self-update | W R C | W C | Reduce — Cached tip and real launcher |
| launches Antigravity unattended without losing its execution mode | W R C | W C | Reduce — Cached tip and real launcher |

### test/install.mailbox.test.ts

`installOnce` wires the mailbox and `uninstallOnce` or `uninstall` checks ownership. Only the mailbox is shared between the two claimants. Settings migration runs the embedded program on files. The legacy participant flows keep their existing clone lifecycle.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| records the mailbox root in the clone and grants only the current drop | W R 2C | W 2C | Reduce — Cached tip and real mailbox wiring |
| installs and restores Codex automatic approval review without blanket filesystem access | W R C | W R C | Keep — Existing clone refresh |
| passes each harness exactly its own current drop, and nothing in manual mode | W R 3C | W 3C | Reduce — Cached tip and real mailbox wiring |
| starts Grok only with the prepared profile, passing no added directories and no approval mode | W R C | W C | Reduce — Cached tip and real mailbox wiring |
| keeps an upgraded Cursor participant's id and clone, and refuses two clones of the one participant | 2W 2R 4C | 2W 2R 4C | Keep — Existing clone refresh |
| uninstalls only the Grok launcher coord generated | W R C | W R C | Keep — Existing Grok clone reinstall |
| withdraws the peer-clone trust and non-workspace access an older Antigravity install kept | W R | Directory | Reduce — Embedded settings script |
| refuses a second workspace that would share one mailbox | 2W 2R C | 2W C | Reduce — Cached tip for owner, URL for claimant |
| uninstall clears the mailbox key so a stale grant cannot survive | W R C | W C | Reduce — Cached tip and real mailbox wiring |

### test/install.setup.test.ts

Tool and trust inputs are ordinary files under a canonical root. Outside homes are separate. Setup failures that read config keep Git. Preflight uses the prerequisites before each rejection and checks for unwanted writes. The stranger is an independent repository.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| uses the selected pnpm in setup helpers without enabling Corepack, and keeps dry-run inert | W R | Directory | Reduce — Fake pnpm and files |
| isolates its bootstrap Node PATH from the product environment | W R C | W C | Reduce — Cached tip and real installation |
| persists parent trust for all vendors while preserving existing settings and repeat-install bytes | 2W 2R 4C | W R 4C + directory | Reduce — Published product plus outside home |
| shares trust with setup scripts, respects vendor homes, and makes dry-run write nothing | W R C | W C | Reduce — Cached tip and real installation |
| does not use home as the shared trusted parent | W R | Directory | Reduce — Trust paths and settings |
| does not use ancestor as the shared trusted parent | W R | Directory | Reduce — Trust paths and settings |
| does not use filesystem root as the shared trusted parent | W R | Directory | Reduce — Trust paths and settings |
| does not use shallow folder as the shared trusted parent | W R | Directory | Reduce — Trust paths and settings |
| explains setup trust failure for a missing install root | W R | W | Reduce — Local Git config |
| explains setup trust failure for a missing trust module | W R | W | Reduce — Local Git config |
| adds Codex trust when the same path appears only as an unrelated value | 2W 2R | 2 directories | Reduce — Trust tree and separate home |
| refuses malformed claude trust settings without replacing them (projects array) | W R | Directory | Reduce — Trust paths and settings |
| refuses malformed antigravity trust settings without replacing them | W R | Directory | Reduce — Trust paths and settings |
| refuses malformed claude trust settings without replacing them (invalid JSON) | W R | Directory | Reduce — Trust paths and settings |
| rejects a malformed or duplicated agent id before creating anything | W R | W | Reduce — Unborn worktree for early refusal |
| keeps invalid declarations from leaving a wired clone behind | W R | W | Reduce — Committed main and URL |
| refuses to adopt a directory that is not a clone of this product | 3W 2R | 3W | Reduce — Two URL-only products and one stranger |
| leaves no staging file in the clone during a dry run | W R C | W C | Reduce — Cached tip and real installation |

### test/install.terminalProfiles.test.ts

Run fake commands with an empty directory for settings and arguments. `installOnce` still provisions actual agent clones. Repeated installs retain clean-branch synchronization.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| imports only missing names, records confirmed changes and stops on failure | W R 3C | W R 3C | Keep — Reinstall fetch |
| keeps owner settings, migrates generated Basic, and safely shares the first agent's custom template | W R 6C | W R 6C | Keep — Reinstall fetch |
| reads saved names, distinguishes errors, and passes import arguments outside AppleScript | W R | Directory | Reduce — Empty root and fake commands |
| writes per-agent Terminal profile defaults into workspace config | W R 4C | W 4C | Reduce — Cached tip and profile config |

### test/install.uninstall.test.ts

Seed the tip before `installOnce`. Keep real clone indexes, hooks, owner edits, nested runtime boundaries and deletion behavior through uninstall.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| checks all retained indexes before unwiring and allows whole-clone deletion after an index failure | W R 2C | W 2C | Reduce — Cached tip and installed state |
| clears the wiring and the workspace entry, and keeps the clone | W R C | W C | Reduce — Cached tip and installed state |
| installs the Claude status-line tee in the ignored clone layer and removes it on uninstall | W R C | W C | Reduce — Cached tip and installed state |
| removes the managed product ignore block only when the install wrote it | 2W 2R 2C | 2W 2C | Reduce — Cached tip and installed state |
| refuses to delete a dirty clone without --force | W R C | W C | Reduce — Cached tip and installed state |
| refuses --delete-coordination for a checkout it did not create | W R C | W C | Reduce — Cached tip and installed state |
| keeps owner-authored material in the workspace directory | W R C | W C | Reduce — Cached tip and installed state |
| decides the dirty-clone refusal before unwiring anything | W R 2C | W 2C | Reduce — Cached tip and installed state |
| flat --wipe-runtime deletes the outer root when it is the sole workspace | W R C | W C | Reduce — Cached tip and installed state |
| flat --wipe-runtime never deletes nested siblings when forced on a shared root | 2W 2R 2C | 2W 2C | Reduce — Cached tip and installed state |
| refuses --delete-coordination because no install owns the checkout | W R C | W C | Reduce — Cached tip and installed state |

### test/integration.test.ts

The full workflow pushes from four separate agent clones. The mirror must read exact pins and supply detached worktrees through revision and finalization.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| drives exact-SHA evidence, a drop, one revision, consensus, and finalization without merging | W R M 4C 15L | W R M 4C 15L | Keep — Independent agents and exact pins |

### test/mirror.test.ts

`repository` publishes a seed for `BareMirror`. Real refs, detached worktrees, author identity and environment isolation are the behavior under test. The poisoned path is an additional bare repository.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| attributes ordinary detached commits and repairs mirrors that already have linked worktrees | W R M L | W R M L | Keep — Published refs and mirror |
| retains the issue author in its worktree after another issue changes the mirror defaults | W R M 3L | W R M 3L | Keep — Published refs and mirror |
| constrains proposal reads to ordinary tracked files at the exact pin | W R M | W R M | Keep — Published refs and mirror |
| fetches explicit origin refs and reads exact-commit blobs | W R M | W R M | Keep — Published refs and mirror |
| ignores ambient Git repository and config redirectors | W R 2M | W R 2M | Keep — Mirror and redirect decoy |

### test/onboard.test.ts

`product` commits the check files before seeding the tracking tip. Keep explicit account URLs, real `runCli` or installer calls and independent products. The default flow alone needs a pushed origin for a fresh human clone.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| reports the actual tracked alias at install and doctor while both commands succeed | W R C | W C | Reduce — Cached tip after checks commit |
| authors agent commits as the verified GitHub user and repairs the saved selection | W R C | W C | Reduce — Cached tip after checks commit |
| discovers and refreshes a remote-tracking default without moving working branches | W R C | W C | Reduce — Cached tip after checks commit |
| onboards python without declarations and reports the effective policy | W R C | W C | Reduce — Cached tip after checks commit |
| onboards flutter without declarations and reports the effective policy | W R C | W C | Reduce — Cached tip after checks commit |
| applies the happy-path defaults without changing the tracked product tree | 3W 3R 6C | 2W R 6C + directory | Reduce — Full product, outside home and unrelated worktree |
| adds Muse on default re-onboarding while a started issue keeps its frozen roster | W R 5C | W 5C | Reduce — Cached tip after checks commit |
| persists a selected profile and numeric dispatch resumes without refetching | W R C | W C | Reduce — Cached tip after checks commit |
| isolates the same issue number for two products sharing an outer runtime | 2W 2R 2C | 2W 2C | Reduce — Cached tip after checks commit |
| re-onboarding without --coord-runtime keeps the registered custom runtime | W R C | W C | Reduce — Cached tip after checks commit |
| re-onboarding a registered nested workspace keeps the shared runtime | 2W 2R 2C | 2W 2C | Reduce — Cached tip after checks commit |
| does not publish the owner locator when doctor fails | W R C | W C | Reduce — Cached tip after checks commit |
| keeps a valid locator when a later re-onboard doctor check fails | W R C | W C | Reduce — Cached tip after checks commit |

### test/pinValidation.test.ts

Independent local histories check post-pin ancestry and product or cross-issue edits.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| allows only current-issue coordination commits after a pin | W | W | Keep — Real commit ancestry |
| rejects post-pin product and cross-issue changes | 2W | 2W | Keep — Real commit ancestry |

### test/prepareAgentBranch.test.ts

`seedLocalClone` puts main at v1 and keeps v2 addressable. The online `seedClone` publishes the same history and clones it. Multiple participants get separate roots. Offline preparation still removes the remote before the fallback. The base-refresh test also clones a publisher.

The owner-edit refusal needs only one committed worktree with an uncommitted edit to the tracked `AGENTS.md` on `claude/notes`. `planManualClone` rejects dirty paths before contacting origin. The plan keeps a clone of published history here to check that the refusal preserves the owner's branch and edits even when origin is reachable. The row counts the full setup actually used.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| rejoins its exact issue branch without touching local commits, index, worktree or untracked work | W R C | W | Reduce — Local branch, index and history |
| refuses a mixed batch before touching eligible same-branch WIP or another clone | 2W 2R 2C | 2W | Reduce — Local branch, index and history |
| checks out the baseline instruction bytes with ordinary index flags | W R C | W | Reduce — Local branch, index and history |
| does not reset an existing issue branch that already has commits | W R C | W | Reduce — Local branch, index and history |
| leaves instructions intact if branch preparation fails | W R C | W R C | Keep — Missing SHA fetch |
| refuses a branch switch even for a whitespace edit to product instructions | W R C | W | Reduce — Local branch, index and history |
| refuses a dirty clone on main | W R C | W | Reduce — Local branch, index and history |
| refuses a dirty clone on issue-10/claude | W R C | W | Reduce — Local branch, index and history |
| refuses a dirty clone on detached | W R C | W | Reduce — Local branch, index and history |
| names the paths and points untracked-only leftovers at reset-clones, tracked edits at commit/stash | W R C | W | Reduce — Local branch, index and history |
| returns clean, published clones to base and keeps branch refs and base instructions | 2W 2R 2C | 2W 2R 2C | Keep — Published refs and base readiness |
| refuses the whole batch on unpushed commits, dirt or a local base ahead, changing nothing | 4W 4R 4C | 4W 4R 4C | Keep — Published refs and base readiness |
| preserves owner edits to AGENTS.md on refusal | W R C | W R C | Keep — Published clone control, minimum one local worktree |
| judges publication by origin now, not a stale tracking ref or an unreachable origin | 2W 2R 2C | 2W 2R 2C | Keep — Published refs and base readiness |
| dry-run moves no ref, even when origin has advanced | W R C | W R C | Keep — Published refs and base readiness |
| discards tracked and untracked WIP only on the completed issue branch | W R C | W R C | Keep — Published refs and base readiness |
| checks out a clean issue clone without deleting its issue branch | W R C | W R C | Keep — Published refs and base readiness |
| refreshes origin base before checking out a clean issue clone | W R 2C | W R 2C | Keep — Independent publisher advances base |
| refuses dirty work on another issue branch without changing it | W R C | W | Reduce — Local branch, index and history |
| supports an all-clone preflight for wipe without partial cleanup | 2W 2R 2C | 2W | Reduce — Local branch, index and history |
| resets local base to origin when it contains commits absent from origin | W R C | W R C | Keep — Published refs and base readiness |
| resets every wipe clone's diverged local base before discard | 2W 2R 2C | 2W 2R 2C | Keep — Published refs and base readiness |
| audits a completed discard when a later base checkout fails | W R C | W R C | Keep — Published refs and base readiness |
| uses and reports the local base when origin is unavailable | W R C | W | Reduce — Local history and removed origin |

### test/runLoop.inputs.test.ts

The stub mirror initializes the same path twice. An incorrect HEAD causes the first repository to be removed before the second materialization.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| replaces a worktree whose checkout does not match the bound pin | 2W | 2W | Keep — Distinct checkout identities |

### test/runLoop.publication.test.ts

The publication loop checks complete commit ranges and runs final checks on detached trees. The missing-history row deliberately lacks part of the range.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| selects the final profile from the entire pinned issue range: README.md | W M 7L | W M 7L | Keep — Pinned tree and range |
| selects the final profile from the entire pinned issue range: source.ts | W M 5L | W M 5L | Keep — Pinned tree and range |
| selects the final profile from the entire pinned issue range: missing-history | W M 3L | W M 3L | Keep — Pinned tree and range |
| keeps failed final checks in verification and performs no publication effect | W M L | W M L | Keep — Pinned tree and range |

### test/runLoop.recovery.test.ts

`editingFixture` exercises live index and worktree changes, large trees and enumeration failures during recovery.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| observes repeated edits, untracked files and index changes across restarts, then recovers after quiet | W | W | Keep — Live index and file enumeration |
| recovers a lost prompt in a large clean clone | W | W | Keep — Live index and file enumeration |
| never declares quiet from truncated file enumeration | W | W | Keep — Live index and file enumeration |
| never declares quiet from failed file enumeration | W | W | Keep — Live index and file enumeration |

### test/runLoop.runner.test.ts

The loop reopens a real issue branch with pending edits and initializes a mirror. Preserving that work is the assertion.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| reopens missing Terminal windows without disturbing same-branch agent WIP | W M | W M | Keep — Mirror and existing branch edits |

### test/runLoop.verification.test.ts

`gateFixture` supplies commit ranges, a mirror and isolated check worktrees. The local candidate bypass uses `fixture` and distinct pins with a recorded runner. `measurementFixture` still needs Git config for attribution.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| keeps the actionable final diagnostic and routes pass baseline evidence | W M 2L | W M 2L | Keep — Pinned verification range |
| keeps the actionable final diagnostic and routes different baseline evidence | W M 2L | W M 2L | Keep — Pinned verification range |
| keeps the actionable final diagnostic and routes generic baseline evidence | W M 2L | W M 2L | Keep — Pinned verification range |
| keeps the actionable final diagnostic and routes details baseline evidence | W M 2L | W M 2L | Keep — Pinned verification range |
| keeps the actionable final diagnostic and routes shared baseline evidence | W M 2L | W M 2L | Keep — Pinned verification range |
| pauses on a shared missing tool and publishes the original verified pin after owner repair | W M 3L | W M 3L | Keep — Pinned verification range |
| adopts checks and retries saving before publication in solo | W M 2L | W M 2L | Keep — Pinned verification range |
| adopts checks and retries saving before publication in reviewed | W M 2L | W M 2L | Keep — Pinned verification range |
| adopts checks and retries saving before publication in consensus | W M 2L | W M 2L | Keep — Pinned verification range |
| rejects a failing candidate with its command and log, and fails again after a restart | W M 2L | W M 2L | Keep — Pinned verification range |
| shares one execution across equivalent pins and finalization runs only what no receipt covers | W M 4L | W M 4L | Keep — Pinned verification range |
| leaves local-mode submissions to the hooks and binds recorded results into later actions | W M | Runtime | Reduce — Runtime and runner spy |
| deduplicates across ticks and restart without rescanning per record, and changes no gates | W | W | Keep — Attribution config |
| bounds draining and discards invalid, stale, oversized, symlinked and skewed records | W | W | Keep — Attribution config |
| does not accumulate unattributed manual observations | W | W | Keep — Attribution config |
| does not accumulate unattributed unreadable session observations | W | W | Keep — Attribution config |

### test/shellGuard.test.ts

The wrapper executes real Git where command targeting, tracking, history and identity matter. Only the recursion and parsing bounds use a plain directory.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| binds only untracked managed shell guards | W R | W | Reduce — Local index or config and wrapper |
| reports the observed shim without creating lifecycle state or an unbound probe | W R | W | Reduce — Local index or config and wrapper |
| classifies literal commands through the real shim for claude | W R | W | Reduce — Local history and wrapper |
| classifies literal commands through the real shim for codex | W R | W | Reduce — Local history and wrapper |
| classifies literal commands through the real shim for cursor | W R | W | Reduce — Local history and wrapper |
| classifies literal commands through the real shim for antigravity | W R | W | Reduce — Local history and wrapper |
| classifies literal commands through the real shim for grok | W R | W | Reduce — Local history and wrapper |
| distinguishes shell-local targeting assignments from exported and command-local values | W R | W | Reduce — Local index or config and wrapper |
| keeps the pinned-read materialization fallback and local HEAD reads | W R | W | Reduce — Local history and wrapper |
| treats manual mode and stale inherited issue bindings as owner work, not automation | W R | W | Reduce — Local history and wrapper |
| bounds recursion and does not interpret dynamic words or heredoc data | W R | Directory | Reduce — Parser input only |

### test/vendor.test.ts

`vendorInstall` shares `installOnce`. A fresh human checkout needs a push. The ownership refusal needs a tracking tip fixed before committing the product hook.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| leaves a human clone able to commit even with the committed hooks switched on | W R 2C | W R 2C | Keep — Push followed by human checkout |
| refuses to replace a hook the product already tracks | W R C | W C | Reduce — Cached tip before hook commit |

### test/verificationRunner.test.ts

`setup` supplies a seed and mirror for tree identities, receipts and check execution. Partial Node pin selection only reads files and resolves binaries.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| announces checks before running and distinguishes fresh, reused, and failed results | W M 3L | W M 3L | Keep — Real isolated checks |
| keys on every declared input and ignores only coordination evidence when asked | W M | W M | Keep — Tree identity at pinned commits |
| writes no receipt for a failure, and treats corrupt or mismatched receipts as misses | W M L | W M L | Keep — Real isolated checks |
| fails the command that modifies tracked files, so nothing later runs or reuses against changed bytes | W M L | W M L | Keep — Real isolated checks |
| keys on the declared dependencies as prepared, and withholds the receipt when the command changed them | W M 3L | W M 3L | Keep — Real isolated checks |
| resolves installed partial Node pins and reports an unavailable pin to doctor and hooks | W M | Directory | Reduce — Node layout and fake tools |
| uses the pinned Node in pnpm scripts in hooks, candidate and final checks | W M 2L | W M 2L | Keep — Real isolated checks |
| fails, rather than reuses a receipt, when a probe modifies tracked files | W M 2L | W M 2L | Keep — Real isolated checks |
| joins a live owner's execution and never treats a dead owner's lock as success | W M 2L | W M 2L | Keep — Real isolated checks |
| stops waiting for a live owner that never finishes without running the same key unlocked | W M L | W M L | Keep — Real isolated checks |
| bounds concurrent expensive commands and records the queue wait | W M 2L | W M 2L | Keep — Real isolated checks |
| keeps the original failure when a diagnostic retry passes | W M L | W M L | Keep — Real isolated checks |
| cannot reuse an earlier policy receipt after adding a check obligation | W M 3L | W M 3L | Keep — Real isolated checks |

### test/verify-config.test.ts

Use local indexes for allowlists and hook-environment isolation. Seed the outgoing tracking ref before the docs and product commits so the merge base stays fixed.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| proposes an exact tracked prose allowlist with empty checks and product fallback | W R | W | Reduce — Local tracked inventory |
| inspects index and actual push refs, not unstaged work or HEAD alone | W R | W | Reduce — Fixed initial tracking ref |
| keeps every suite's fixtures off the index of a path-limited commit | 2W 2R | 2W | Reduce — Two independent indexes |

### test/wipeIssue.test.ts

`initClone` and separate product, agent and remote refs exercise cleanup, publication safety and offline recovery. Mirror cases also check tracking refs and worktree registration.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| deletes origin and local issue-N refs including tracking and -final, then wipe cannot resume | W R M 2C | W R M 2C | Keep — Independent refs and cleanup |
| keeps the reserved coordinator-evidence branch unless --delete-evidence | W R C | W R C | Keep — Independent refs and cleanup |
| keeps product-local issue branches that have owner commits or uncommitted work | W R 2C | W R 2C | Keep — Independent refs and cleanup |
| keeps origin when the product pushed commits the clone does not have | W R C | W R C | Keep — Independent refs and cleanup |
| returns to base with the product instructions and ordinary index flags | W R C | W R C | Keep — Independent refs and cleanup |
| wipes a clean issue clone through its local base when origin is unavailable | W R C | W R C | Keep — Independent refs and cleanup |
| refuses dirty clones without --force | W R C | W R C | Keep — Independent refs and cleanup |
| unregisters materialized worktrees before deleting the runtime | W R M C L | W R M C L | Keep — Independent refs and cleanup |

### test/workspace.test.ts

Registration and owner locators depend on Git config, independent canonical worktrees and symlink resolution. They need no shared history.

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| resolves registered clone subdirectories but rejects crossed or invalid locators | W | W | Keep — Independent local config |
| uses a safe owner-only locator rather than an agent-wiring key | W R | W | Reduce — Independent local config |
| keeps same-named products registered in their own canonical worktrees | 2W 2R | 2W | Reduce — Independent local config |
