# Issue 313: which tests need a real repository

Issue #313 asks for a count of the Git fixtures that tests create but do not
use, and for the unnecessary ones to be replaced without losing coverage. This
is the inventory and the result. Counts are for baseline
`fcd7080380ea070a89f844027c6661165beef351` and the change that adds this file.

## Summary

All 58 test files ran, 1,477 test cases. 363 cases created a repository, and 187 of them now use a cheaper fixture.

| Created in one full pass | Before | After | Removed |
| --- | ---: | ---: | ---: |
| Repositories (`git init`) | 397 | 363 | 34 |
| Bare origins and mirrors (`git init --bare`) | 251 | 76 | 175 |
| Clones | 267 | 252 | 15 |
| Bare clones (`git clone --bare`) | 73 | 57 | 16 |
| Linked worktrees | 83 | 83 | 0 |

Leaving out linked worktrees, that is 988 repositories before and 748 after, 240 fewer.

Most of the waste was one helper. `makeProduct` always created a bare origin and
pushed to it, but agent clones are made from the product itself whenever it has
an `origin/main` tracking ref. A first install therefore never reads the origin.

| `makeProduct` setups | Before | After |
| --- | ---: | ---: |
| Full product with a bare origin | 220 | 50 |
| Local Git only | 0 | 152 |
| Directory only | 0 | 18 |

That accounts for 170 of the bare origins. The rest of the savings are direct setup:

- `prepareAgentBranch`: 14 bare clones and 14 second clones.
- `bootstrap`: 5 source repositories and 5 bare origins.
- `cli`: 9 clone repositories for Grok checks that stop before reading them.
- `runLoop.verification` and `verificationRunner`: one seed repository and one bare mirror each.
- `doctor`: one agent clone, for a config error reported before any clone is read.

Shared family totals and direct setup are counted separately, so nothing is
counted twice.

## Method

Every test ran with Git's Trace2 event output pointed at a directory of its own,
set in a `beforeEach`. Each `init`, `clone` and `worktree add` was then counted
from the recorded command lines, including those run by the installer, hooks,
launchers and scripts. `PATH` was not changed. Two files clear the Git
environment, which hides commands from the trace: `bootstrap` runs its script in
a fresh one, and `mirrorGit` in `wipeIssue` drops every `GIT_` variable. Both
were traced again on the baseline with the trace variable passed through. That
added 8 clones made by the bootstrap script, and the mirror clone and linked
worktree in the last `wipeIssue` case. Those tests did not change fixture, so
the same number is added to both sides.

- Counts are per expanded case: each `it.each` row counts once, retries are excluded.
- A linked worktree is not a new repository and has its own column.
- The run was on macOS and no test was skipped.
- No test was added, removed or renamed, so before and after are like for like.
- Cached file durations put `hookSync`, `doctor`, `onboard` and
  `prepareAgentBranch` first in cost. Every reduction was made in one pass, so
  nothing was left for later by priority.

## Fetch comparison

A reinstall that cannot fetch only logs `could not fetch origin/…` and carries
on, so a test can pass without testing the fetch. Every fetch, pull and push
was compared by test case, arguments and exit status across the 19 suites
whose fixtures changed, 477 cases each side.

- No case gained a failed transfer. Both sides have the same 62: 27 pushes that
  hooks refuse in `hookSync`, 2 fetches from origins made unreachable on purpose
  in `prepareAgentBranch`, and 33 fetches in `onboard` (28) and `cli` (5).
- Those 33 were failing before this change. The fixtures use a placeholder GitHub
  URL as the origin, so reinstalls there have always logged
  `could not fetch origin/…`. They test configuration, not the fetch.
- That line is written only when the fetch fails, so no case newly logs it.
- One fetch disappeared: the setup-only `git fetch origin` in `verify-config`
  "inspects index and actual push refs", replaced by a seeded tracking ref.
- The setup pushes to removed origins are gone, as intended.

Three cases exceeded their time limits in both traced runs, which ran together
on a busy machine: two in `install.clones` and one in `install.mailbox`. None
of the three changed fixture, and all three pass in a normal run.

## Counts by file

Before → after. Files that create no repository are listed below the table.

| File | Cases | Creating | Reduced | Repos | Bare origins | Clones | Bare clones | Worktrees |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `agentEvent.test.ts` | 18 | 7 | 0 | 9 | 0 | 0 | 0 | 0 |
| `agentHookSync.test.ts` | 37 | 7 | 0 | 7 | 0 | 0 | 0 | 0 |
| `agentLanguage.test.ts` | 16 | 1 | 0 | 1 | 0 | 0 | 0 | 0 |
| `ballotPublication.test.ts` | 10 | 1 | 0 | 1 | 0 | 0 | 2 | 1 |
| `bootstrap.test.ts` | 14 | 14 | 5 | 14 → 9 | 14 → 9 | 9 | 0 | 0 |
| `cli.test.ts` | 141 | 63 | 26 | 68 → 59 | 20 → 3 | 18 | 0 | 0 |
| `doctor.test.ts` | 29 | 29 | 29 | 30 → 29 | 30 → 0 | 31 → 30 | 0 | 0 |
| `finalization.test.ts` | 2 | 2 | 0 | 4 | 0 | 0 | 0 | 0 |
| `hookSync.test.ts` | 39 | 39 | 15 | 39 → 38 | 39 → 24 | 38 | 0 | 0 |
| `install.clones.test.ts` | 13 | 12 | 6 | 12 | 13 → 7 | 18 | 0 | 0 |
| `install.configuration.test.ts` | 21 | 21 | 13 | 21 | 21 → 8 | 17 | 0 | 0 |
| `install.launchers.test.ts` | 14 | 14 | 12 | 14 → 13 | 14 → 2 | 13 | 0 | 0 |
| `install.mailbox.test.ts` | 9 | 9 | 6 | 11 → 10 | 11 → 4 | 14 | 0 | 0 |
| `install.setup.test.ts` | 18 | 18 | 18 | 22 → 11 | 21 → 1 | 7 | 0 | 0 |
| `install.terminalProfiles.test.ts` | 6 | 4 | 2 | 4 → 3 | 4 → 2 | 13 | 0 | 0 |
| `install.uninstall.test.ts` | 15 | 11 | 11 | 13 | 13 → 0 | 15 | 0 | 0 |
| `integration.test.ts` | 2 | 1 | 0 | 1 | 2 | 4 | 0 | 15 |
| `mirror.test.ts` | 8 | 5 | 0 | 5 | 11 | 0 | 0 | 4 |
| `onboard.test.ts` | 13 | 13 | 13 | 17 → 16 | 17 → 1 | 24 | 0 | 0 |
| `pinValidation.test.ts` | 3 | 2 | 0 | 3 | 0 | 0 | 0 | 0 |
| `prepareAgentBranch.test.ts` | 25 | 24 | 12 | 32 | 0 | 33 → 19 | 32 → 18 | 0 |
| `runLoop.inputs.test.ts` | 18 | 1 | 0 | 2 | 0 | 0 | 0 | 0 |
| `runLoop.publication.test.ts` | 17 | 4 | 0 | 4 | 0 | 0 | 4 | 16 |
| `runLoop.recovery.test.ts` | 40 | 4 | 0 | 4 | 0 | 0 | 0 | 0 |
| `runLoop.runner.test.ts` | 53 | 1 | 0 | 1 | 1 | 0 | 0 | 0 |
| `runLoop.verification.test.ts` | 16 | 16 | 1 | 16 → 15 | 0 | 0 | 12 → 11 | 25 |
| `shellGuard.test.ts` | 11 | 11 | 11 | 11 → 10 | 11 → 0 | 0 | 0 | 0 |
| `vendor.test.ts` | 2 | 2 | 1 | 2 | 2 → 1 | 3 | 0 | 0 |
| `verificationRunner.test.ts` | 14 | 13 | 1 | 13 → 12 | 0 | 0 | 13 → 12 | 21 |
| `verify-config.test.ts` | 66 | 3 | 3 | 4 | 4 → 0 | 0 | 0 | 0 |
| `wipeIssue.test.ts` | 8 | 8 | 0 | 8 | 0 | 10 | 10 | 1 |
| `workspace.test.ts` | 11 | 3 | 2 | 4 | 3 → 0 | 0 | 0 | 0 |

No repository in these 26 files: `action.test.ts`, `agentLifecycle.test.ts`, `analytics.test.ts`, `ballotResponse.test.ts`, `codexQuota.test.ts`, `cursorHookUsage.test.ts`, `detachIssue.test.ts`, `evidence.test.ts`, `githubAuth.test.ts`, `githubIssue.test.ts`, `hash.test.ts`, `interactive.test.ts`, `issueReport.test.ts`, `machine.test.ts`, `orderScaffold.test.ts`, `paths.test.ts`, `protocol.test.ts`, `runLoop.decisions.test.ts`, `runLoop.delivery.test.ts`, `runLoop.workflow.test.ts`, `state.test.ts`, `tmux.test.ts`, `transcriptRead.test.ts`, `versionBump.test.ts`, `workflows.test.ts`, `wrapper.test.ts`.

## Inventory

"Required fixture" is the cheapest one that still exercises the assertions, for
reduced cases. The fixture levels are described in [the repo map](repo-map.md).
"×" marks a title that covers several rows with the same name.

### agentEvent.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • keeps actual Claude failure fields, redacted, and never journals or counts status renders as activity<br>• never journals tool hooks, which only count as watchdog activity<br>• routes a hook through clone identity into the separate lifecycle state<br>• routes Antigravity status-line session identity from payload cwd without flags or issue env<br>• ignores Cursor callbacks once the clone launches Grok<br>• journals Cursor tool usage and counts the tool only as watchdog activity | 1 repo | as is | Keep: routes hooks through each clone's Git config |
| • journals Claude and Codex identity only when the hooks supply it | 3 repos | as is | Keep: routes hooks through each clone's Git config |

### agentHookSync.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • finds a case alias past 1 MiB in both the unborn index and a staged deletion<br>• preserves newly tracked hooks and refuses an unreadable index<br>• skips tracked owner.txt and leaves a stale lock without a valid PID alone<br>• skips tracked pid and leaves a stale lock without a valid PID alone<br>• skips tracked payload and leaves a stale lock without a valid PID alone<br>• recovers an abandoned untracked lock and distinguishes tracked settings from inventory failures<br>• preserves owner input, output and settings without invoking Git on each refresh | 1 repo | as is | Keep: tracked state is read from a real index |

### agentLanguage.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • keeps internal vocabulary out of hook diagnostics an agent sees | 1 repo | as is | Keep: runs the hook policy against a real clone's config |

### ballotPublication.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • creates a coordinator-authored evidence commit via worktree | 1 repo, 2 bare clones, 1 linked worktree | as is | Keep: commits in a mirror worktree and pushes the evidence branch |

### bootstrap.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • stops before cloning without a required tool (declined)<br>• stops before cloning without a required tool (no terminal)<br>• stops before cloning without a required tool (no brew)<br>• stops if tmux remains missing after an approved install (brew exit 0)<br>• stops if tmux remains missing after an approved install (brew exit 2) | 1 repo, 1 bare origin | fake tools and home; it stops before cloning | Reduce → directory only |
| • builds from a pipe when pnpm is accepted but the separate gh and tmux offer is declined<br>• offers Node for an old PATH runtime and resolves the new Node even later on PATH<br>• reports a checkout error without offering Node if the selector is missing<br>• reports a checkout error without offering Node if the selector is not executable<br>• stops before frozen install for the wrong effective pnpm major<br>• keeps selector diagnostics out of the Node path for overrides and nvm discovery<br>• honors --root over the environment, builds, owns its clone, and manages the PATH link<br>• fast-forwards a clean checkout and refuses a dirty one without moving HEAD<br>• does not claim a pre-existing checkout and refuses foreign launchers | 1 repo, 1 bare origin, 1 clone | as is | Keep: the script clones, updates or inspects a real source |

### cli.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • checks the Grok host on fresh start (missing)<br>• checks the Grok host on fresh start (Cursor CLI)<br>• checks the Grok host on fresh start (Grok 1.x)<br>• checks the Grok host on fresh start (Grok 3.x)<br>• checks the Grok host on fresh start (not unified)<br>• checks the Grok host on fresh start (missing flag)<br>• checks the Grok host on fresh start (prose only)<br>• checks the Grok host on fresh start (failed version)<br>• checks the Grok host on fresh start (timeout) | 1 repo | clone directory; it stops at the compatibility check | Reduce → directory only |
| • onboard provisions Terminal profiles unless opted out or dry-running<br>• install provisions Terminal profiles unless opted out or dry-running<br>• onboard succeeds when Terminal denies access<br>• install succeeds when Terminal denies access<br>• onboard honors an explicit branch without discovery<br>• install honors an explicit branch without discovery<br>• onboard leaves setup untouched after a failed lookup<br>• install leaves setup untouched after a failed lookup<br>• uses the saved account and --origin for bounded discovery during a read-only dry-run<br>• verifies a saved GitHub account before a repair install changes anything<br>• emits a config that coord start accepts unchanged<br>• infers owner and registered clone context while retaining the frozen mailbox<br>• resolves analytics through an onboarded product<br>• returns doctor's class-specific exit code<br>• serves the hook bridge from the workspace config | 1 repo, 1 bare origin, 1 clone | local product with a tracking ref; nothing reads its bare origin | Reduce → 1 repo, 1 clone |
| • accepts the boolean switches without swallowing the next option | 1 repo, 1 bare origin | local product with a tracking ref; nothing reads its bare origin | Reduce → 1 repo |
| • activates adopted commands from code evidence, not an old manifest's pathname | 1 repo, 1 bare origin | committed local product | Reduce → 1 repo |
| • checks the Grok host on fresh start (stale launcher)<br>• checks the Grok host on fresh start (found as agent)<br>• checks the Grok host on fresh start (current)<br>• updates and launches the same 'codex' installation ('coord', product pin: true, case 0)<br>• updates and launches the same 'claude' installation ('home', product pin: true, case 1)<br>• updates and launches the same 'claude' installation ('home', product pin: true, case 2)<br>• updates and launches the same 'claude' installation ('coord', product pin: true, case 3)<br>• updates and launches the same 'claude' installation ('coord', product pin: true, case 4)<br>• updates and launches the same 'antigravity' installation ('home', product pin: true, case 5)<br>• updates and launches the same 'muse' installation ('home', product pin: true, case 6)<br>• updates and launches the same 'claude' installation ('pinned', product pin: true, case 7)<br>• updates and launches the same 'claude' installation ('coord', product pin: false, case 8)<br>• preserves env-split Node shebang arguments for maintenance and launch<br>• preserves direct Node shebang arguments for maintenance and launch<br>• records actual-tool probe observations separately from emitted denials and detects changed policy<br>• refuses to start before any GitHub or runtime effect when the selected account's credential is unavailable<br>• binds start's gh and git calls to the account, freezes it, and re-validates it on resume<br>• resolves coord next from an agent clone without --coord-runtime<br>• grants exactly this participant's completion drop and responses, and repeats without rewriting<br>• never starts an issue through a launcher coord did not generate, and leaves it alone<br>• checks the launcher again after the issue branch replaced it<br>• refuses a guard that cannot run or a missing grant before any pane is repaired<br>• refuses edited, tracked or redirected paths and a runtime the sandbox would leave writable<br>• stops before launch effects when the owner's config.toml conflicts (0)<br>• stops before launch effects when the owner's config.toml conflicts (1)<br>• stops before launch effects when the owner's config.toml conflicts (2)<br>• stops before launch effects when the owner's requirements.toml conflicts (3)<br>• stops before launch effects when the owner's requirements.toml conflicts (4)<br>• stops before launch effects when the owner's disabled-hooks conflicts (5)<br>• stops before launch effects when the owner's trusted_folders.toml conflicts (6)<br>• requires the Git guard, and drops the participant by either name | 1 repo | as is | Keep: clone config, tracked paths or branch state is read |
| • validates only the active roster's clones on resume<br>• reports the workspace account through coord auth status | 3 repos | as is | Keep: clone config, tracked paths or branch state is read |
| • rejects invalid wipe product paths without changing repositories or runtime<br>• detaches tmux/Terminal UI after a completed coord N run<br>• reset-clones makes agent clones base-ready without wiping runtime | 1 repo, 1 bare origin, 1 clone | as is | Keep: resets, detaches or compares a clone and its origin |
| • freezes local hooks for a running issue when saved settings change | 2 repos | as is | Keep: clone config, tracked paths or branch state is read |

### doctor.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • warns about missing Terminal profiles without failing or guessing after a read error<br>• inspects the active local policy after saved settings change<br>• inspects the active coordinator policy after saved settings change<br>• reuses installation checks for startup without claiming runtime trust<br>• distinguishes a missing or disabled shim from a removed native guard<br>• reports nothing on a healthy install<br>• reports an outdated Grok launcher and a tracked Git guard with their remedies<br>• reports a missing install root distinctly<br>• reports disabled Claude quota telemetry without changing anything<br>• reports missing CLI lifecycle hooks separately from Git hooks<br>• reports nudge delivery for an agent id with no lifecycle vendor mapping<br>• accepts Muse's automatic delivery through its terminal adapter, without lifecycle hooks<br>• reports a missing or crossed agent identity<br>• reports a stale vendor stamp<br>• reports a config coord start would refuse<br>• reports a declared executable that is not on PATH, at install time<br>• accepts intentional empty local checks but reports truly undeclared verify<br>• reports install-root drift separately from a missing install root<br>• exits with the lowest code when several classes are wrong at once<br>• reports, rather than throws, when a clone is no longer a repository<br>• reports a missing clone under its own class, not as an identity fault<br>• warns for tracked Claude settings.local.json without masking drift<br>• warns for tracked Claude coord-statusline.sh without masking drift<br>• reports a clone redirected at a different install root<br>• reports hooks that lost the execute bit<br>• reports a manifest that names a path it may not | 1 repo, 1 bare origin, 1 clone | local product with a tracking ref; nothing reads its bare origin | Reduce → 1 repo, 1 clone |
| • reports missing hooks distinctly from a missing launcher | 2 repos, 2 bare origins, 2 clones | local product with a tracking ref; nothing reads its bare origin | Reduce → 2 repos, 2 clones |
| • classifies a config coord start could not read | 1 repo, 1 bare origin, 1 clone | directory; no Git runs in it | Reduce → directory only |
| • reports a clone with an unreadable index and continues checking the other agents | 1 repo, 1 bare origin, 2 clones | local product with a tracking ref; nothing reads its bare origin | Reduce → 1 repo, 2 clones |

### finalization.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • accepts deletion-only cleanup for the current issue | 1 repo | as is | Keep: real history and tree comparison |
| • rejects product changes and rewritten history | 3 repos | as is | Keep: real history and tree comparison |

### hookSync.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • installs shims that carry no policy and exec the canonical bodies<br>• blocks when the install root points at a directory that no longer exists<br>• enforces branch ownership and the commit-message prefix<br>• still fails closed when an agent clone's identity is malformed<br>• keeps product checks on their Node while selecting the coordinator Node (vendor=false)<br>• keeps product checks on their Node while selecting the coordinator Node (vendor=true)<br>• blocks a commit when a declared precommit command fails, in a non-Node product<br>• blocks a commit when the project declared no verification at all<br>• allows a commit when the project declared verification empty on purpose<br>• blocks documentation publication when the declared docs command fails<br>• reports an edited hook rather than silently repairing it<br>• reports hooks shadowed by core.hooksPath<br>• detects an edited hook even when its manifest digest was edited to match<br>• refuses a manifest that names a path outside the hooks directory | 1 repo, 1 bare origin, 1 clone | local product with a tracking ref; nothing reads its bare origin | Reduce → 1 repo, 1 clone |
| • includes the shared Node selector in the canonical hook digest | 1 repo, 1 bare origin | directory; no Git runs in it | Reduce → directory only |
| • blocks commit and push when the install root is unset<br>• blocks when agentId is unset but the coordination wiring remains<br>• unsets a legacy core.hooksPath so the installed hooks are the ones git runs<br>• skips checks for .plans/issue-1/plan.md with product edits unstaged<br>• skips checks for .code-reviews/issue-1/comparison.md with product edits unstaged<br>• skips checks for .signals/issue-1/ready.json with product edits unstaged<br>• runs the docs profile on a manual branch, but product checks for mixed work and renames<br>• allows a complete docs profile without product verify, but still blocks product work<br>• uses the hook identity's shared branch for a docs-only first push<br>• guards the pushed artifact tree, index and working file in local mode<br>• guards the pushed artifact tree, index and working file in coordinator mode<br>• allows R4.implement product-before-signal and amendment publication with dirty product work<br>• allows R6.revise product-before-signal and amendment publication with dirty product work<br>• rejects a stale current action but leaves response and manual pushes alone<br>• keeps local push checks when start runtime state is unreadable<br>• keeps local push checks when cursors runtime state is unreadable<br>• runs the coordinated lists only for this agent's active issue branch, keeping integrity gates<br>• falls back to the local lists, saying why, for manual branches, multi-ref pushes and unusable runtime state<br>• copies the bodies in and leaves no install root for post-merge to prefer<br>• enforces the same gates from the copied bodies<br>• restores an execute bit that was lost, and reports it until then<br>• preserves and chains a hook the clone already had, and restores it on uninstall<br>• refuses the shared branch, a peer's branch, force-pushes, and deletions<br>• gates every push when the project declared no critical paths | 1 repo, 1 bare origin, 1 clone | as is | Keep: pushes through the installed hooks, or reinstalls and fetches |

### install.clones.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • advertises owner-driven manual work after installation<br>• leaves the product master with an empty git status<br>• preserves and reports a edited Git shim<br>• preserves and reports a tracked Git shim<br>• launches an agent with the selected account's token only after GitHub accepts it | 1 repo, 1 bare origin, 1 clone | local product with a tracking ref; nothing reads its bare origin | Reduce → 1 repo, 1 clone |
| • refuses a selected GitHub account on an SSH origin before creating any clone | 1 repo, 1 bare origin | initialized worktree | Reduce → 1 repo |
| • leaves a fresh human clone with no coordination hooks and no new obligations | 1 repo, 1 bare origin, 2 clones | as is | Keep: origin contents, a push alias, a human clone or a fetching reinstall |
| • wires the agent clone rather than the product | 1 repo, 1 bare origin, 1 clone | as is | Investigate: no origin contact seen after setup. Before reducing it, check that a local tracking ref passes with the same assertions. Kept for now |
| • keeps tracked instructions and hooks clean through uninstall (case aliases false)<br>• keeps tracked instructions and hooks clean through uninstall (case aliases true) | 1 repo, 1 bare origin, 4 clones | as is | Keep: origin contents, a push alias, a human clone or a fetching reinstall |
| • seeds new agent clones from origin, not diverged local product main | 1 repo, 1 bare origin, 1 clone | as is | Keep: origin contents, a push alias, a human clone or a fetching reinstall |
| • binds clones to a selected GitHub account without storing a token, keeps it on reinstall, and removes it on uninstall | 1 repo, 2 bare origins, 1 clone | as is | Keep: origin contents, a push alias, a human clone or a fetching reinstall |

### install.configuration.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • dry-run reports work without performing it<br>• rejects unusable branch bad..branch before clone/config writes<br>• rejects unusable branch @{-1} before clone/config writes<br>• rejects unusable branch missing/branch before clone/config writes | 1 repo, 1 bare origin | committed `main` and an origin URL | Reduce → 1 repo |
| • uses a supplied tracking branch without creating an owner branch<br>• is accepted by the driver's own config parser unchanged<br>• records the install stamp under coord-runtime, never in the product tree<br>• installs a new workspace with intentional empty final checks<br>• writes the managed ignore block and AGENTS.md only with --write-product<br>• preserves existing product AGENTS.md verbatim<br>• preserves existing product AGENTS.MD verbatim<br>• leaves an absent but committed case alias absent<br>• preserves chosen timing on reinstall and refuses malformed saved settings | 1 repo, 1 bare origin, 1 clone | local product with a tracking ref; nothing reads its bare origin | Reduce → 1 repo, 1 clone |
| • makes no changes on a second run<br>• installs, preserves and explicitly clears the owner's post-completion hooks<br>• only removes untouched product instructions after reinstall (edited)<br>• only removes untouched product instructions after reinstall (tracked)<br>• only removes untouched product instructions after reinstall (unchanged)<br>• refreshes Claude's native preference in installed launchers with old Node first<br>• fast-forwards a clean clone and refuses to rewrite a dirty one<br>• refreshes every stamp field that the run's options changed | 1 repo, 1 bare origin, 1 clone | as is | Keep: reinstalls on a clean shared branch, which fetches |

### install.launchers.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • check mode decides without running an allowed real Git command, including delegate/manual branches | 1 repo, 1 bare origin | directory; no Git runs in it | Reduce → directory only |
| • installs an untracked shim the launcher puts on PATH<br>• refuses the reads coordination owns and delegates everything else<br>• refuses even when the suite itself runs under a delegated git<br>• stays out of the way of manual mode and of other repositories<br>• blocks the pinned peer read only once the action lists the files<br>• uses native pnpm without Corepack (pnpm=true, corepack=true, lockfile=true)<br>• uses native pnpm without Corepack (pnpm=true, corepack=false, lockfile=true)<br>• uses native pnpm without Corepack (pnpm=false, corepack=true, lockfile=true)<br>• uses native pnpm without Corepack (pnpm=true, corepack=true, lockfile=false)<br>• launches Muse unsandboxed with automatic delivery and no self-update<br>• launches Antigravity unattended without losing its execution mode | 1 repo, 1 bare origin, 1 clone | local product with a tracking ref; nothing reads its bare origin | Reduce → 1 repo, 1 clone |
| • replaces its own stale copy but never a file it did not write<br>• installs OpenCode with a persistent model and forwards argv without changing owner permissions | 1 repo, 1 bare origin, 1 clone | as is | Keep: reinstalls, which fetch |

### install.mailbox.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • records the mailbox root in the clone and grants only the current drop | 1 repo, 1 bare origin, 2 clones | local product with a tracking ref; nothing reads its bare origin | Reduce → 1 repo, 2 clones |
| • passes each harness exactly its own current drop, and nothing in manual mode | 1 repo, 1 bare origin, 3 clones | local product with a tracking ref; nothing reads its bare origin | Reduce → 1 repo, 3 clones |
| • starts Grok only with the prepared profile, passing no added directories and no approval mode<br>• uninstall clears the mailbox key so a stale grant cannot survive | 1 repo, 1 bare origin, 1 clone | local product with a tracking ref; nothing reads its bare origin | Reduce → 1 repo, 1 clone |
| • withdraws the peer-clone trust and non-workspace access an older Antigravity install kept | 1 repo, 1 bare origin | directory; no Git runs in it | Reduce → directory only |
| • refuses a second workspace that would share one mailbox | 2 repos, 2 bare origins, 1 clone | tracking ref for the first install; committed `main` and an origin URL for the refused one | Reduce → 2 repos, 1 clone |
| • installs and restores Codex automatic approval review without blanket filesystem access | 1 repo, 1 bare origin, 1 clone | as is | Keep: reinstalls, or existing clones made from the origin |
| • keeps an upgraded Cursor participant's id and clone, and refuses two clones of the one participant | 2 repos, 2 bare origins, 4 clones | as is | Keep: reinstalls, or existing clones made from the origin |
| • uninstalls only the Grok launcher coord generated | 1 repo, 1 bare origin, 1 clone | as is | Investigate: no origin contact seen after setup. Before reducing it, check that a local tracking ref passes with the same assertions. Kept for now |

### install.setup.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • uses the selected pnpm in setup helpers without enabling Corepack, and keeps dry-run inert<br>• does not use home as the shared trusted parent<br>• does not use ancestor as the shared trusted parent<br>• does not use filesystem root as the shared trusted parent<br>• does not use shallow folder as the shared trusted parent<br>• refuses malformed claude trust settings without replacing them ×2<br>• refuses malformed antigravity trust settings without replacing them | 1 repo, 1 bare origin | directory; no Git runs in it | Reduce → directory only |
| • isolates its bootstrap Node PATH from the product environment<br>• shares trust with setup scripts, respects vendor homes, and makes dry-run write nothing<br>• leaves no staging file in the clone during a dry run | 1 repo, 1 bare origin, 1 clone | local product with a tracking ref; nothing reads its bare origin | Reduce → 1 repo, 1 clone |
| • persists parent trust for all vendors while preserving existing settings and repeat-install bytes | 2 repos, 2 bare origins, 4 clones | full product for the repeated install; directory for the outside home | Reduce → 1 repo, 1 bare origin, 4 clones |
| • explains setup trust failure for a missing install root<br>• explains setup trust failure for a missing trust module<br>• rejects a malformed or duplicated agent id before creating anything | 1 repo, 1 bare origin | initialized worktree | Reduce → 1 repo |
| • adds Codex trust when the same path appears only as an unrelated value | 2 repos, 2 bare origins | directory; no Git runs in it | Reduce → directory only |
| • keeps invalid declarations from leaving a wired clone behind | 1 repo, 1 bare origin | committed `main` and an origin URL | Reduce → 1 repo |
| • refuses to adopt a directory that is not a clone of this product | 3 repos, 2 bare origins | committed `main` and an origin URL, for both products | Reduce → 3 repos |

### install.terminalProfiles.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • reads saved names, distinguishes errors, and passes import arguments outside AppleScript | 1 repo, 1 bare origin | directory; no Git runs in it | Reduce → directory only |
| • writes per-agent Terminal profile defaults into workspace config | 1 repo, 1 bare origin, 4 clones | local product with a tracking ref; nothing reads its bare origin | Reduce → 1 repo, 4 clones |
| • imports only missing names, records confirmed changes and stops on failure | 1 repo, 1 bare origin, 3 clones | as is | Keep: reinstalls, which fetch |
| • keeps owner settings, migrates generated Basic, and safely shares the first agent's custom template | 1 repo, 1 bare origin, 6 clones | as is | Keep: reinstalls, which fetch |

### install.uninstall.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • checks all retained indexes before unwiring and allows whole-clone deletion after an index failure<br>• decides the dirty-clone refusal before unwiring anything | 1 repo, 1 bare origin, 2 clones | local product with a tracking ref; nothing reads its bare origin | Reduce → 1 repo, 2 clones |
| • clears the wiring and the workspace entry, and keeps the clone<br>• installs the Claude status-line tee in the ignored clone layer and removes it on uninstall<br>• refuses to delete a dirty clone without --force<br>• refuses --delete-coordination for a checkout it did not create<br>• keeps owner-authored material in the workspace directory<br>• flat --wipe-runtime deletes the outer root when it is the sole workspace<br>• refuses --delete-coordination because no install owns the checkout | 1 repo, 1 bare origin, 1 clone | local product with a tracking ref; nothing reads its bare origin | Reduce → 1 repo, 1 clone |
| • removes the managed product ignore block only when the install wrote it<br>• flat --wipe-runtime never deletes nested siblings when forced on a shared root | 2 repos, 2 bare origins, 2 clones | local product with a tracking ref; nothing reads its bare origin | Reduce → 2 repos, 2 clones |

### integration.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • drives exact-SHA evidence, a drop, one revision, consensus, and finalization without merging | 1 repo, 2 bare origins, 4 clones, 15 linked worktrees | as is | Keep: the realistic end-to-end run |

### mirror.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • attributes ordinary detached commits and repairs mirrors that already have linked worktrees | 1 repo, 2 bare origins, 1 linked worktree | as is | Keep: the mirror's own fetch, worktree, config and authorship behavior |
| • retains the issue author in its worktree after another issue changes the mirror defaults | 1 repo, 2 bare origins, 3 linked worktrees | as is | Keep: the mirror's own fetch, worktree, config and authorship behavior |
| • constrains proposal reads to ordinary tracked files at the exact pin<br>• fetches explicit origin refs and reads exact-commit blobs | 1 repo, 2 bare origins | as is | Keep: the mirror's own fetch, worktree, config and authorship behavior |
| • ignores ambient Git repository and config redirectors | 1 repo, 3 bare origins | as is | Keep: the mirror's own fetch, worktree, config and authorship behavior |

### onboard.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • reports the actual tracked alias at install and doctor while both commands succeed<br>• authors agent commits as the verified GitHub user and repairs the saved selection<br>• discovers and refreshes a remote-tracking default without moving working branches<br>• onboards python without declarations and reports the effective policy<br>• onboards flutter without declarations and reports the effective policy<br>• persists a selected profile and numeric dispatch resumes without refetching<br>• re-onboarding without --coord-runtime keeps the registered custom runtime<br>• does not publish the owner locator when doctor fails<br>• keeps a valid locator when a later re-onboard doctor check fails | 1 repo, 1 bare origin, 1 clone | local product with a tracking ref; nothing reads its bare origin | Reduce → 1 repo, 1 clone |
| • applies the happy-path defaults without changing the tracked product tree | 3 repos, 3 bare origins, 6 clones | full product for the independent human clone; directory for the outside home; worktree for the unrelated product | Reduce → 2 repos, 1 bare origin, 6 clones |
| • adds Muse on default re-onboarding while a started issue keeps its frozen roster | 1 repo, 1 bare origin, 5 clones | local product with a tracking ref; nothing reads its bare origin | Reduce → 1 repo, 5 clones |
| • isolates the same issue number for two products sharing an outer runtime<br>• re-onboarding a registered nested workspace keeps the shared runtime | 2 repos, 2 bare origins, 2 clones | local product with a tracking ref; nothing reads its bare origin | Reduce → 2 repos, 2 clones |

### pinValidation.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • allows only current-issue coordination commits after a pin | 1 repo | as is | Keep: real history after a pin |
| • rejects post-pin product and cross-issue changes | 2 repos | as is | Keep: real history after a pin |

### prepareAgentBranch.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • rejoins its exact issue branch without touching local commits, index, worktree or untracked work<br>• checks out the baseline instruction bytes with ordinary index flags<br>• does not reset an existing issue branch that already has commits<br>• refuses a branch switch even for a whitespace edit to product instructions<br>• refuses a dirty clone on main<br>• refuses a dirty clone on issue-10/claude<br>• refuses a dirty clone on detached<br>• names the paths and points untracked-only leftovers at reset-clones, tracked edits at commit/stash<br>• refuses dirty work on another issue branch without changing it | 1 repo, 1 clone, 1 bare clone | local two-commit history | Reduce → 1 repo |
| • refuses a mixed batch before touching eligible same-branch WIP or another clone<br>• supports an all-clone preflight for wipe without partial cleanup | 2 repos, 2 clones, 2 bare clones | local two-commit history | Reduce → 2 repos |
| • uses and reports the local base when origin is unavailable | 1 repo, 1 clone, 1 bare clone | local history with an unreachable origin URL | Reduce → 1 repo |
| • leaves instructions intact if branch preparation fails<br>• dry-run moves no ref, even when origin has advanced<br>• discards tracked and untracked WIP only on the completed issue branch<br>• checks out a clean issue clone without deleting its issue branch<br>• resets local base to origin when it contains commits absent from origin<br>• audits a completed discard when a later base checkout fails | 1 repo, 1 clone, 1 bare clone | as is | Keep: compares or fetches a reachable origin, or an advanced one |
| • returns clean, published clones to base and keeps branch refs and base instructions<br>• judges publication by origin now, not a stale tracking ref or an unreachable origin<br>• resets every wipe clone's diverged local base before discard | 2 repos, 2 clones, 2 bare clones | as is | Keep: compares or fetches a reachable origin, or an advanced one |
| • refuses the whole batch on unpushed commits, dirt or a local base ahead, changing nothing | 4 repos, 4 clones, 4 bare clones | as is | Keep: compares or fetches a reachable origin, or an advanced one |
| • preserves owner edits to AGENTS.md on refusal | 1 repo, 1 clone, 1 bare clone | as is | Investigate: no origin contact seen after setup. Before reducing it, check that a local history passes with the same assertions. Kept for now |
| • refreshes origin base before checking out a clean issue clone | 1 repo, 2 clones, 1 bare clone | as is | Keep: compares or fetches a reachable origin, or an advanced one |

### runLoop.inputs.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • replaces a worktree whose checkout does not match the bound pin | 2 repos | as is | Keep: compares each checkout's HEAD with its pin |

### runLoop.publication.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • selects the final profile from the entire pinned issue range: README.md | 1 repo, 1 bare clone, 7 linked worktrees | as is | Keep: final checks run on pinned commits from the mirror |
| • selects the final profile from the entire pinned issue range: source.ts | 1 repo, 1 bare clone, 5 linked worktrees | as is | Keep: final checks run on pinned commits from the mirror |
| • selects the final profile from the entire pinned issue range: missing-history | 1 repo, 1 bare clone, 3 linked worktrees | as is | Keep: final checks run on pinned commits from the mirror |
| • keeps failed final checks in verification and performs no publication effect | 1 repo, 1 bare clone, 1 linked worktree | as is | Keep: final checks run on pinned commits from the mirror |

### runLoop.recovery.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • observes repeated edits, untracked files and index changes across restarts, then recovers after quiet<br>• recovers a lost prompt in a large clean clone<br>• never declares quiet from truncated file enumeration<br>• never declares quiet from failed file enumeration | 1 repo | as is | Keep: progress is read from a real index and worktree |

### runLoop.runner.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • reopens missing Terminal windows without disturbing same-branch agent WIP | 1 repo, 1 bare origin | as is | Keep: real mirror initialization beside agent work in progress |

### runLoop.verification.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • leaves local-mode submissions to the hooks and binds recorded results into later actions | 1 repo, 1 bare clone | runtime files; local mode never reads the pins | Reduce → directory only |
| • keeps the actionable final diagnostic and routes pass baseline evidence<br>• keeps the actionable final diagnostic and routes different baseline evidence<br>• keeps the actionable final diagnostic and routes generic baseline evidence<br>• keeps the actionable final diagnostic and routes details baseline evidence<br>• keeps the actionable final diagnostic and routes shared baseline evidence<br>• adopts checks and retries saving before publication in solo<br>• adopts checks and retries saving before publication in reviewed<br>• adopts checks and retries saving before publication in consensus<br>• rejects a failing candidate with its command and log, and fails again after a restart | 1 repo, 1 bare clone, 2 linked worktrees | as is | Keep: checks out exact pins from the mirror |
| • pauses on a shared missing tool and publishes the original verified pin after owner repair | 1 repo, 1 bare clone, 3 linked worktrees | as is | Keep: checks out exact pins from the mirror |
| • shares one execution across equivalent pins and finalization runs only what no receipt covers | 1 repo, 1 bare clone, 4 linked worktrees | as is | Keep: checks out exact pins from the mirror |
| • deduplicates across ticks and restart without rescanning per record, and changes no gates<br>• bounds draining and discards invalid, stale, oversized, symlinked and skewed records<br>• does not accumulate unattributed manual observations<br>• does not accumulate unattributed unreadable session observations | 1 repo | as is | Keep: the recorder uses the clone's identity and branch |

### shellGuard.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • binds only untracked managed shell guards<br>• reports the observed shim without creating lifecycle state or an unbound probe<br>• distinguishes shell-local targeting assignments from exported and command-local values | 1 repo, 1 bare origin | initialized worktree | Reduce → 1 repo |
| • classifies literal commands through the real shim for claude<br>• classifies literal commands through the real shim for codex<br>• classifies literal commands through the real shim for cursor<br>• classifies literal commands through the real shim for antigravity<br>• classifies literal commands through the real shim for grok<br>• keeps the pinned-read materialization fallback and local HEAD reads<br>• treats manual mode and stale inherited issue bindings as owner work, not automation | 1 repo, 1 bare origin | committed local product | Reduce → 1 repo |
| • bounds recursion and does not interpret dynamic words or heredoc data | 1 repo, 1 bare origin | directory; no Git runs in it | Reduce → directory only |

### vendor.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • refuses to replace a hook the product already tracks | 1 repo, 1 bare origin, 1 clone | local product with a tracking ref; nothing reads its bare origin | Reduce → 1 repo, 1 clone |
| • leaves a human clone able to commit even with the committed hooks switched on | 1 repo, 1 bare origin, 2 clones | as is | Keep: pushes, then makes a fresh human clone |

### verificationRunner.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • resolves installed partial Node pins and reports an unavailable pin to doctor and hooks | 1 repo, 1 bare clone | directory with the pin file and fake binaries | Reduce → directory only |
| • announces checks before running and distinguishes fresh, reused, and failed results<br>• keys on the declared dependencies as prepared, and withholds the receipt when the command changed them<br>• cannot reuse an earlier policy receipt after adding a check obligation | 1 repo, 1 bare clone, 3 linked worktrees | as is | Keep: runs checks in worktrees of the mirror, or reads pinned trees for receipts |
| • keys on every declared input and ignores only coordination evidence when asked | 1 repo, 1 bare clone | as is | Keep: runs checks in worktrees of the mirror, or reads pinned trees for receipts |
| • writes no receipt for a failure, and treats corrupt or mismatched receipts as misses<br>• fails the command that modifies tracked files, so nothing later runs or reuses against changed bytes<br>• stops waiting for a live owner that never finishes without running the same key unlocked<br>• keeps the original failure when a diagnostic retry passes | 1 repo, 1 bare clone, 1 linked worktree | as is | Keep: runs checks in worktrees of the mirror, or reads pinned trees for receipts |
| • uses the pinned Node in pnpm scripts in hooks, candidate and final checks<br>• fails, rather than reuses a receipt, when a probe modifies tracked files<br>• joins a live owner's execution and never treats a dead owner's lock as success<br>• bounds concurrent expensive commands and records the queue wait | 1 repo, 1 bare clone, 2 linked worktrees | as is | Keep: runs checks in worktrees of the mirror, or reads pinned trees for receipts |

### verify-config.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • proposes an exact tracked prose allowlist with empty checks and product fallback | 1 repo, 1 bare origin | initialized worktree | Reduce → 1 repo |
| • inspects index and actual push refs, not unstaged work or HEAD alone | 1 repo, 1 bare origin | local product with a tracking ref in place of the setup fetch | Reduce → 1 repo |
| • keeps every suite's fixtures off the index of a path-limited commit | 2 repos, 2 bare origins | committed local product | Reduce → 2 repos |

### wipeIssue.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • deletes origin and local issue-N refs including tracking and -final, then wipe cannot resume | 1 repo, 2 clones, 2 bare clones | as is | Keep: deletes or protects real refs on the origin, clones and mirror |
| • keeps the reserved coordinator-evidence branch unless --delete-evidence<br>• keeps origin when the product pushed commits the clone does not have<br>• returns to base with the product instructions and ordinary index flags<br>• wipes a clean issue clone through its local base when origin is unavailable<br>• refuses dirty clones without --force | 1 repo, 1 clone, 1 bare clone | as is | Keep: deletes or protects real refs on the origin, clones and mirror |
| • unregisters materialized worktrees before deleting the runtime | 1 repo, 1 clone, 2 bare clones, 1 linked worktree | as is | Keep: unregisters a real worktree from the mirror |
| • keeps product-local issue branches that have owner commits or uncommitted work | 1 repo, 2 clones, 1 bare clone | as is | Keep: deletes or protects real refs on the origin, clones and mirror |

### workspace.test.ts

| Test | Current fixture | Required fixture | Action |
| --- | --- | --- | --- |
| • uses a safe owner-only locator rather than an agent-wiring key | 1 repo, 1 bare origin | initialized worktree | Reduce → 1 repo |
| • keeps same-named products registered in their own canonical worktrees | 2 repos, 2 bare origins | initialized worktree | Reduce → 2 repos |
| • resolves registered clone subdirectories but rejects crossed or invalid locators | 1 repo | as is | Keep: locators are per-worktree Git config |
