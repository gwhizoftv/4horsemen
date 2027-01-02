# Four Horsemen operator guide (`coord`)

## Authority and safety model

`coord` is an owner-local control-plane process. Owner commands take effect
directly and are journaled; there are no signed drop/override artifacts. After
finalization the driver opens a pull request. Default `prPolicy` is
`coord-open-unmerged` (draft PR; owner merges). `coord-merged` opens a ready PR
and merges it. Legacy `owner-only` is the same as `coord-open-unmerged`.

Agents author and publish work on their own `issue-<n>/<agent>` origin branches.
The coordinator prepares branches and applies the cleanup policy below. It
publishes `protocol.md` before `action.md` in the agent's runtime directory
and leaves repository instructions alone. It fetches those branches
into an owner-side bare mirror and evaluates blobs at the exact submission SHA.

## Runtime topology

`--coord-runtime` must resolve outside every configured clone. Existing symlinks
within derived runtime paths are rejected.

```text
<workspace-root>/
  mirror.git/
  issue-<n>/
    github-issue.json immutable start-time GitHub title/body snapshot
    start.json       immutable session/config baseline, incl. completesRoot
    cursors.json     workflow pointers (not the Cursor agent): step, roster, pins,
                     acceptedResponses, ballotBatches, evidence tip
    agent-lifecycle.json  coordinator-owned CLI delivery/activity observations
    journal.jsonl    append-only owner/effect audit
    accepted-responses/  coordinator-owned archive of accepted ballot bytes
    agents/<agent>/
      protocol.md    shared agent instructions
      action.md      restricted public order
      render.log     optional human log
      responses/     agent-writable private ballot JSON (one file per actionId)

<parent-of-coord-runtime>/completes/<coord-runtime-name>[/<project>]/
  issue-<n>/<agent>/
    complete         exact pushed SHA or `response <actionId>` marker
    ready            `ready <actionId>` after rereading the action
```

Agents write `complete` and `ready` in the mailbox and, for ballot actions,
a private response under `agents/<agent>/responses/`.
Neither grant reaches `cursors.json`, `journal.jsonl`, peers, or the
accepted-response archive. Codex ran `--sandbox danger-full-access` purely
because `complete` used to sit under the runtime directory; it now runs
`workspace-write` plus narrow `--add-dir` grants on its own drop and response
directory.

The mailbox grant is exactly `<completesRoot>/issue-<n>/<agent>` — never the
whole mailbox. The response grant is exactly
`<coordRoot>/issue-<n>/agents/<agent>/responses` when that directory exists.
The generated `start-<agent>.sh` resolves both at launch from
`coord.completesRoot`, `coord.workspaceConfig`, and `COORD_ISSUE`.

The identity segments separate products that share one outer runtime directory:
without them, two workspaces would resolve `issue-42/claude/complete` to the same
file. The runtime directory's name is always present; a nested workspace adds
its project, because the project alone is not unique across runtime directories.

`completesRoot` defaults to that derived path, may be set with
`--completes-root` on `coord install` / `coord onboard`, and is claimed at the
mailbox root so a second workspace cannot silently share it; the resolved absolute value is frozen into `start.json` at
`coord start`, and every later command for that issue reads it from there rather
than from a config that a reinstall may have moved.

For a fresh single-product onboard, `<workspace-root>` is the outer runtime directory
and `config.json` is flat beside these paths. Additional products sharing that
outer root use `workspaces/<project>/` as their workspace root. They therefore
receive distinct mirrors, issue-number namespaces, and tmux session names.
Existing nested installs and their compatible legacy outer runtime state remain
resolvable; ambiguous duplicate state fails closed.

`action.md` exposes only an opaque action UUID, the caller identity, required
path, concrete task, exact bound input commits, and absolute completion path —
the last being an absolute path under `completesRoot`, carried in the action
body rather than the restricted front matter.
Internal step/gate/evidence identifiers remain in `cursors.json`.

## Configuration

Start from `config.example.json`:

- `origin`: canonical Git origin used by the bare mirror
- `agents[]`: stable id, clone root, executable launcher, delivery policy,
  optional foreground harness process and optional [starting `model` and
  `effort`](setup-workspace.md#starting-model-and-effort). `coord status` shows
  the starting values saved for the issue.
- `branch`: must contain `{issue}` and `{agent}`
- `profile`: persisted default (`solo`, `reviewed`, or `consensus`) used by
  product-resolved start and `coord N`
- `maxRevisionRounds`: fixed at 3 or less; no round 4 is possible
- `finalReviewer`: optional agent preferred for the independent final review in
  the `consensus` profile; defaults to `antigravity`. A saved workspace
  declaration accepts it too. Each issue keeps the value it started with
- `prPolicy`: `coord-open-unmerged` (default; draft PR, owner merges),
  `coord-merged` (coord merges), or legacy `owner-only` (same as open-unmerged)
- `digestPaths`: optional additional config-relative, confined source
  templates; the list may be empty
- `contextPaths`: optional confined product-relative files an agent should read
  first to orient — a repo map, an architecture note. Coordination names them
  in a `## Repo context` section of every `action.md`; it never inlines their
  contents, because the measured cost is what enters an agent's context, and
  naming a short list is what replaces a repository-wide search rather than
  adding to it. They are advisory documentation and are deliberately **not**
  digest material: an owner must be able to correct a stale context note
  mid-run without invalidating every published artifact.
- `remotes[]`: optional saved remote targets (`name`, `host`, `repository`) for
  `coord remote <remote-name> <issue|manual>`; defaults to `[]` and is preserved
  across reinstalls
- `checks[]`: explicit argv arrays executed in a clean worktree at the final
  pin; no shell is invoked
- `pollIntervalMs`: bounded completion-file polling interval

Any `{worktree}` token in one check argument is replaced with the verification
worktree path. Expansion never creates shell text.

### Coordinator-owned verification

With `verification.mode` `"coordinator"` frozen in `start.json`, coord gates every
implementation and revision product pin before acceptance. It selects candidate
checks from the frozen baseline through the pin and runs them in a worktree
materialized from the mirror. A failure rejects the submission: the agent
receives a reissued action naming the command, exit code and log
(`<issue-root>/verification-logs/`). A coordinator launch error throws instead,
and the submission is re-evaluated on a later tick. Success records the results
on the accepted submission; comparison, ballot and revision actions list each
bound pin's results under `## Coordinator check results for the bound pins`, so
every reviewer reads one execution.

Finalization keeps the consensus-to-final pin check and the baseline
classification, then runs each declared final component. A component with a
trusted receipt for equivalent inputs is skipped (`verification-reused`); every
other component runs. With no receipts, the full declared gate runs.

If a final check fails the same way on the approved commit and the issue's
starting commit, coord pauses for the owner. For Vitest, coord compares the
failed tests and their assertions, ignoring test order, passing tests' output
and generated values such as temporary folder suffixes and log names. A
different failure goes back to the agent with any unmatched test names.
If the same final commit fails again under the same policy, even with a new
signal, coord pauses and shows both attempts' logs. After repairing the cause
or submitting a new cleanup commit for a repeated failure, use `coord resume`
to run verification again.

Receipts live in `<coord-runtime>/verification/receipts/<key>.json`, outside every
clone. The key is a digest of the origin, the input identity (tree id, or a
digest of the tree without coordination evidence), the declared argv, the
frozen policy digest, platform, architecture, Node version, probe outputs,
declared environment digests and the declared dependency paths' digest. A
command, or a cache probe, that modifies tracked files fails the gate before
anything runs or is reused on the changed bytes. A receipt is written only
after an exit-0 run whose declared dependencies were unchanged afterwards, and
every read re-validates the schema and the key. Hook records, agent signals, failed, interrupted or dirty runs never become
receipts.

A per-key lock (`verification/running/`) makes a second runner for the same
key wait and then reuse the owner's receipt (`verification-joined`). An owner
that failed or died leaves no receipt, so the waiter runs the command itself.
A waiter stops after 30 minutes of a live owner holding the key: the submission
stays in verification (`retry`) and is re-evaluated on a later tick, so a hung
runner cannot stall this coordinator, and the key never has two live runners.
`expensive` commands take one of `maxConcurrentExpensive` slots
(`verification/slots/`). A lock is reclaimed only when its owner is proven gone
(same host, dead process); age alone never reclaims it. Verification runs
inside the tick, as finalization always has, with authority re-checked between
steps; while a suite runs, other agents' completions wait for the next tick.

### Full checks before consensus

New consensus issues save `reviewVerification: true` in `start.json`, in either
verification mode. Coord then runs the full configured checks, the same policy
finalization uses, on each selected revision while the agents review it. The
competing implementations are not checked this way.

Coord writes the ballot orders, waits until each reviewer has been sent its
order, and then runs the checks inside the tick. Pull-only agents need only the
published order. Every order names one results file under
`<issue-root>/inputs/review-verification-<commit>.json`. It says
`pending` first and later `passed`, `failed` or `baseline-failed`, with the
command, exit code, receipt, log and excerpt. The saved cursor state is the
authority; coord rewrites the file from it. An open owner question, a pause or a
hold delays the checks.

Consensus needs both the published ballots and a pass for that exact commit and
policy. A failure starts the next revision even if every vote approved. The votes
stay as cast, and the author's order carries the failure. Escalations are still
answered first.

Nothing after the last allowed revision or a final fix could correct a failure,
so coord checks those before accepting them and returns a failure to the author
in the same round. A check proposal that cannot be adopted returns to its author
in any round, even if the same commit passed without it. A final review reuses the
pass. If its commit has no result,
coord checks it during the review, and the reviewer must report a failure as a
blocking finding. Skipping the review does not skip the checks.

If the starting commit fails the same way, coord pauses without using a round.
`coord status` shows both logs. Repair the shared failure and run `coord resume`
to check the same commit again. Coord also pauses if a commit fails when no agent
is left to correct it.

Finalization still runs its own gate and reuses only valid receipts, never the
saved review status. A check without a `cache` declaration therefore runs in
review and again at finalization. To reuse its result after evidence cleanup,
declare `"cache": { "inputs": "tree-excluding-evidence", ... }` with the probes,
environment and dependencies that affect it.

Issues started before this feature have no `reviewVerification` and keep their
earlier sequence, with the full checks at finalization only.

### Post-completion hooks

Declare ordered owner commands in `postComplete`. After the final branch and
draft PR are published (or the PR is merged with `coord-merged`), the coordinator
saves issue completion and runs each hook before automatic teardown. Abandoned
issues skip hooks. The frozen hook list is independent of agent check proposals.
A hook failure appears in the owner terminal and the next pending hook runs.
The accepted final pin and publication outcome stay intact.

| Hook environment | Value |
| --- | --- |
| `COORD_ISSUE`, `COORD_PROJECT` | Issue number and configured project name |
| `COORD_RUNTIME_ROOT`, `COORD_ISSUE_DIR` | Workspace runtime and the current issue directory |
| `COORD_PRODUCT_ROOT` | Owner checkout, or empty if unavailable in an unstamped workspace |
| `COORD_MIRROR_PATH`, `COORD_FINAL_SHA` | Bare mirror and published product commit. Use these to inspect the exact tree being graded. |
| `COORD_CONSENSUS_SHA` | Consensus commit bound at finalization, including the selected implementation in solo and reviewed runs. Empty when no pin was bound. |
| `COORD_FINAL_BRANCH`, `COORD_PR_URL` | Final branch and PR URL when available, otherwise empty |
| `COORD_OUTCOME` | `completed` |

The owner can inspect each command’s combined stdout and stderr in
`issue-N/post-complete/<position>-<attempt-id>.log`, numbered from one. The hook records in
`cursors.json` and `journal.jsonl` give its status, log path and exit code. A timeout records 124. Actions sent to agents omit hook declarations and results.

On restart, the coordinator skips terminal results and resumes pending commands
in order. If a hook was interrupted, it recovers a journaled result first.
A foreground run waits for a surviving process group up to the original deadline.
On POSIX it stops the group at timeout if it can verify the original leader
and records exit 124 after the group exits. An unknown exit is recorded as failed.
One-shot ticks yield to a live coordinator. If the PID was never saved, or if
the process group cannot be identified or stopped at its deadline, the owner
gets a warning and teardown is deferred. Verify that the command has stopped, create the indicated
`issue-N/post-complete-<position>.stopped` file and rerun `coord N` to continue.
Inspect the log and any external effect before manually repeating a command.


## Advisory sections in `action.md`

Two body sections are rendered only when they have content, so a step with
neither is byte-identical to what it produced before they existed.

- `## Repo context` lists the configured `contextPaths`.
- `## Changed paths for the bound pins` lists, for each bound input that pins a
  product commit, the paths that commit changed against the issue baseline.
  Coordination resolves each pin once per tick, so N agents comparing the same
  pins cost N diffs rather than N×N. The list is capped per pin and marked when
  truncated.

Both are informational. `approvedPaths` remains the only authority over what an
implementation may change, and neither section is read back by any verifier.

Paths in both sections are JSON-encoded strings, one per line. Git permits
backticks and newlines in pathnames, and an advisory hint must never be able to
abort action preparation or forge a heading — so the encoding is total over
valid pathnames rather than rejecting the awkward ones.

Every new run always hashes the exact config bytes and a canonical snapshot of
GitHub issue N from `config.origin`; optional `digestPaths` are added after
those mandatory sources. Agent-authored plans are later protocol evidence, not
owner-provided start input.

## Owner-driven manual lifecycle

`coord manual` is a launch/attach lifecycle, not a workflow profile. From an
onboarded product it resolves the registered config; explicit callers may use
`--product` or `--config <path> --coord-runtime <path>`. It validates all
configured launchers, creates or repairs the workspace's
`coord-manual-<group>` tmux session, reuses live agent panes, respawns dead
panes, creates missing agent windows, opens the selected owner views,
checks newly launched programs and returns. If a pane exits during startup
or cannot be inspected, the command prints its last output and fails. A live
pane without a recognized prompt after about 11 seconds gets a warning.
You can still open it locally or through `coord remote` to follow startup.
`coord manual --owner-ui xterm` uses the
workspace's current settings with a browser override. Detach reads the
saved manual selection from the tmux option `@coord-owner-ui`.

There is no coordinator process after launch. Manual mode does not fetch or
snapshot a GitHub issue, initialize the mirror, create `issue-*` runtime state,
write `start.json`, cursors, journals, lifecycle state, `action.md`, or
`complete`, nudge agents, run checks/consensus/finalization, publish a branch,
or open a PR. Owner chat is the task authority and agents work on their own
`<agent>/<name>` scratch branches without fabricating protocol evidence. Git
hooks and all identity, verification, no-main, no-peer, commit-prefix, and
no-force rules remain enabled.

Manual startup holds a workspace claim until launch finishes. It refuses
while a start, uninstall or other conflicting operation is in progress, even
before any issue session exists. A live numeric issue session also blocks it.
Numeric start/resume/run/attach refuses while the exact manual session is live.
This prevents both modes from racing on the same clones. `coord detach manual`
closes exact grouped Terminal titles before killing the exact primary and
linked manual tmux sessions, without touching configuration, clones, runtime,
branches, or another product. Re-run `coord manual` to recover missing/dead UI.
Uninstall performs the same workspace-scoped cleanup even when there are no
`issue-*` directories.

## Starting and running

New issues open at `R2.plan`. Each agent publishes its plan as its first
submission. There is no separate participation commit or wait for other
agents to join before planning. A run already at `R1.join` finishes that
phase and continues to planning with its original instructions.

The coordinator prints each phase's start timestamp in UTC and its elapsed time
in seconds when the phase ends, including the finalization phase. For example:

```text
Issue 42: R2.plan; started at 2026-10-12T16:00:00.000Z
Issue 42: R2.plan → R3.review; R2.plan took 65.250s; started at 2026-10-12T16:01:05.250Z
```

Timing comes from the durable journal and includes waiting, pauses, and runner
downtime. Resuming a run preserves the original phase start. Revision rounds
are labeled separately; an amendment ballot ends the current implementation or
revision interval, which starts a new interval when that work resumes.
Owner answers and agent drops also end an interval when they change its step or
round; controls that leave the phase unchanged preserve its original start.

Confirm the installed driver with `coord --version` (or `-V`). Pre-1.0 releases
use `0.0.N`, and the patch advances on every merge so a merge is visible after
reinstall/refresh. **Nobody bumps it by hand.** The `version-bump-on-merge`
GitHub Action runs on each push to `main`, advances `package.json`, and atomically
pushes a `chore: release 0.0.N` commit and its `v0.0.N` tag back to the repository.
The same run publishes a GitHub Release for that exact tag with generated notes,
so `coord --version` maps to a release page and source archive; npm publishing
and binary assets remain out of scope. Runs are serialized with up to 100 pending
runs queued rather than replaced. Queue overflow cancels additional runs, and
dispatch order is not guaranteed. No branch reserves a version in advance;
because each run fetches main, nearby merges can share a release snapshot. The
first release's generated notes can cover the earlier history.

If only release creation fails after the atomic push, the tag and version commit
are already published. Do **not** rerun the job: it would bump again. Confirm the
release is missing, then run this from an authenticated repository checkout,
replacing `<version>` with the version reported by the successful bump step:

```sh
gh release create "v<version>" --verify-tag --title "v<version>" --generate-notes
```

Nothing on a branch requires or checks a version advance — not `pnpm check:fast`,
not `pnpm check`, not any PR workflow — so an issue branch stays at `main`'s
version for as long as the work takes, and a plan that lists `package.json` for a
bump is listing a file the protocol will never need to change.

After `coord onboard`, the daily command is:

```sh
cd /path/to/onboarded/product
coord 42
```

The positive-number command resolves only the current registered worktree (or
an explicit `--product`), starts issue 42 if no compatible runtime exists, and
then enters the normal run loop. Repeating it resumes durable state without
refetching or rebinding an edited issue. From an unrelated worktree, pass
`--product /path/to/onboarded/product`; coordination never guesses from a
machine-global registry.

To choose agents for one issue, list their configured IDs in the order they should run.
For example, use `coord 42 --agents claude,codex,antigravity`,
`coord start 42 --agents claude,codex,antigravity`, or
`coord remote my-server 42 ~/work/my-app --agents claude,codex,antigravity`
(or `coord remote aws 42 --agents claude,codex,antigravity` with a saved remote).
Each ID must appear in the
workspace config and may appear only once in the list. Empty entries are errors.
With the solo profile, pass a single ID. If you omit `--agents`, solo uses the
first configured agent and the reviewed and consensus profiles use all configured
agents in config order.

To continue an existing issue, run `coord 42` or repeat the numeric command
with the original list in the same order. Coord resumes with the saved active
agents, including any changes made with `coord drop`.

`--product` takes a filesystem path, not a project nickname. Relative paths are
resolved from the directory where you invoke `coord`; for example, from a parent
directory use `--product ./my-product` or an absolute path to that onboarded
worktree. A typo reports **working directory does not exist**, while a regular
file reports **working directory is not a directory**. Directory symlinks remain
supported. An existing non-repository directory still reports **not a Git
worktree**, and a repository without a valid owner locator still requires
onboarding. Correcting a path does not bypass those checks.

If the directory is valid but Git cannot be launched, the error retains the OS
failure and may suggest checking PATH; use `command -v git` in the invoking shell.
An inaccessible-directory error instead calls for checking that path's access
permissions. Invalid product selection stops before `wipe-issue` effects, even
with `--force`. These errors alone do not establish earlier repository damage:
check the resolved path and preceding commands rather than running `git init`,
resetting, or re-cloning a repository as a diagnostic repair.

The explicit forms remain available:

```bash
nvm use 26
pnpm install --frozen-lockfile
pnpm check
pnpm build

coord start 42 --product /path/to/onboarded/product

coord start 42 \
  --config /absolute/owner/runtime/config.json \
  --coord-runtime /absolute/owner/runtime

COORD_ISSUE=42 coord run --coord-runtime /absolute/owner/runtime
```

Add `--pause` to `coord 42` or `coord start 42` when an agent may open with a trust,
settings or other prompt that you want to answer first. The agents start and their
windows open, but coord orders and types nothing. Press `p` or Space when they are
ready. After `coord start`, use the printed `coord resume ... --run` command. This is
the ordinary manual pause, so it applies only to a new issue; use `coord pause` on an
existing one. Without the flag, work starts by itself.

Fresh starts validate each selected launcher and check the Grok host, owner
policy, sandbox layout and Git guard when Grok is on the roster. These checks run before GitHub lookup, branch
preparation, mailbox creation and agent updates.

`start` derives the repository from `config.origin`, runs an argv-safe `gh issue
view N --repo owner/repo`, validates the response, and canonicalizes the title
and body. Missing or unreadable issues fail before runtime, mirror, or tmux
effects with create/auth remediation. It then preflights the exact origin
baseline, the running coordinator checkout's real `HEAD` as its trusted source
commit and digest inputs. After
preparing the selected roster's issue branches, a fresh start (including the
first `coord N`) updates each known agent in roster order: `codex update`,
`claude update`, and `agy update` for Antigravity. The Grok host is shared with the
owner's other Grok and Cursor sessions, so coord records its version and never
updates it.
Each attempt has a three-minute timeout, with up to one second for process-group
termination; failures warn and continue with the available installation.
Maintenance and generated launchers resolve the vendor executable before applying
the clone's Node pin. They use the Node >=26 selector beside the clone's recorded
`coord.cliEntry` (including `COORD_NODE`), preferring that Node's bin directory
over the inherited PATH; Claude, Antigravity and Muse prefer executable launchers
in `~/.local/bin` ahead of both. If Claude's native launcher is absent or not
executable, the existing Node-bin and PATH search remains available.
An installation reachable only through the product's nvm pin remains a final
fallback. Both paths execute the resolved vendor by absolute path, and standard
Node-shebang CLIs use coordination's Node explicitly. Direct `.../node` shebangs
retain their optional interpreter argument; `/usr/bin/env -S node ...` retains
its flags and `env`'s argument quoting and expansion. Maintenance also puts that
Node first on its child PATH so updater subprocesses use it. Interactive agent
children keep the product PATH and Node pin for development commands and checks.
A configured selector failure stops that invocation rather than falling back to
an incompatible Node. For vendors other than Grok, maintenance warns and
continues with a null version. A generated launcher reports the error and exits. Without
`coord.cliEntry`, maintenance uses the selector beside the running coordinator;
launchers warn and fall back to PATH discovery.
Custom agent IDs without a known updater warn and skip it.

Existing generated launchers must be refreshed with `coord install` (or
onboarding) after upgrading coordination. A pull alone does not refresh an
existing launcher. The post-merge hook regenerates only missing launchers.
Coord checks for launchers that can accept `effort` or a newly supported
`model` before starting a pane. If an older launcher would ignore either
setting, run `coord install` to replace it.

After all updates finish, start probes `--version` (five-second timeout plus the
same cleanup allowance), prints a line per agent, and freezes the results in
the `agentVersions` map in runtime `start.json`. A failed or empty version probe
stops startup for Grok. For other agents it warns and records null, displayed
as `unknown`. Older runs may omit the map.
Attach, resume, numeric continuation, pane recovery, and manual mode do not
update or replace this snapshot. It records the observed versions; it does not
prevent an owner or an independent vendor updater from changing installations.

Only then does start initialize active issue state, prepare the mirror and tmux,
create an attachable `coord-<issue>` session, and invoke each selected
`start-<agent>.sh`. A failed partial tmux
launch or later startup write is cleaned up, including the issue snapshot, and
no apparently active issue runtime is left behind.
Once state is committed, a failure in the initial tick is reported without
deleting the resumable runtime or terminating the successfully launched panes.

### Reusing Git guard checks

At startup, coord compares each observed CLI version and guard fingerprint
with the last verified result in `verified-guards.json` under the runtime root.
The fingerprint covers the guard revision, hook configuration, shim contents
and execute permission. A match up to seven days old lets the agent skip the
probe. An unknown version, an unavailable or changed policy, a failed probe
or an expired or unreadable record means the first plan action asks for a check.
The decision stays fixed in `start.json` so resuming keeps the same instructions.

Only coord updates this file. It pairs an observed tool refusal with the
matching hook denial and dates the result from that denial. Reuse never
extends the deadline. A failed or inconclusive probe clears the agent's entry.
A pass after a harness restart can confirm live coverage, but the startup
version no longer identifies the process, so coord leaves the saved entry alone.

Startup names the source issue and verification time. Once the agent reports
its first session, `coord status` can show `hook=active, reused from issue 313
shim=unverified`. Shim resolution depends on that session's PATH. Status stays
unverified before the session arrives. A fresh probe takes priority, and a
restart or policy change calls for another check. Coverage warnings remain
advisory and independent of delivery and activity checks.

### Checking and sandboxing Grok

Grok Build 2.x is the shared host behind `grok`, `agent` and `cursor-agent`.
Startup tries those names in that order and uses the first whose `--version` is a
unified 2.x build, such as `grok 2.0.25 (…) [unified]`, and whose `--help` lists
`--sandbox` and `--model`. Each probe is limited to five seconds. An error names
every executable tried. Run `grok update` yourself; coord never updates the host.

Refresh generated launchers with `coord install` or re-onboard after upgrading. A
fresh start and a pane repair both refuse a launcher made for the old Cursor CLI.

For an issue, the launcher asks coord to check the clone's saved binding and write
`.grok/sandbox.toml` in the clone. That profile extends Grok's `workspace` sandbox
with exactly two writable directories: this agent's completion drop and its
private responses. Peer mailboxes, accepted evidence, issue inputs and the rest of
the runtime stay read-only. Grok starts with `--trust --sandbox <profile>` and
receives `--model` and `--reasoning-effort` for the settings saved at issue
start. Manual launches use the current workspace settings. `--add-dir` is not used, because it grants no write
access. The permission mode stays the owner's: coord never passes an
approve-everything option.

`workspace` also lets Grok write the clone, `~/.grok`, `/tmp`, `/var/tmp` and the
macOS temporary directories. Startup therefore refuses a runtime or completion
mailbox inside any of those. It also stops, naming the file to review and changing
nothing, when:

- `GROK_SANDBOX`, or a user or administrator config, selects a profile other than
  `off` or `workspace`, or a requirements file pins any profile;
- a sandbox setting uses a form coord cannot check;
- owner policy disables coord's Git guard, or the guard file is missing, changed or
  tracked by Git;
- Grok recorded that this clone is not trusted;
- `.grok/sandbox.toml` was edited, is tracked by Git, or is a symbolic link.

Grok's sandbox cannot read the macOS Keychain. For a workspace with a selected
GitHub account, the launcher exports that account's token to the Grok session, and
coord's Git credential helper gives it to Git only after GitHub confirms that the
token belongs to the selected account.

Manual sessions get no issue profile and use the owner's own Grok settings.

### Browser views and attention

On a local desktop, select `--owner-ui xterm` on `coord start 42`,
`coord 42`, `coord run --issue 42`, `coord attach 42` or `coord manual`. Use `terminal` for Apple
Terminal or `none` to print commands. The initial start freezes the resolved
choice, fonts and roster in `start.json`. An attach or numeric resume override
lasts for that invocation. Older issues use available workspace settings.
See [setup](setup-workspace.md#browser-terminals) for themes and prerequisites.

For an issue, the **Coord** tab connects to the coordinator's tmux
`control` window, even when the issue started with `--owner-ui none`.
Select a pending question in the header to answer it there. A stopped
coordinator shows its last output and a resume command. On completion,
the page becomes a read-only report with the pull request link. You can
reload this report after the session ends, while the page stays connected.
Explicit detach, wipe, abandon or uninstall withdraws access. Manual mode has only agent tabs.

From a local terminal, `coord 42`, `coord run` and `coord resume --run` return
to the shell once the page is confirmed open and the coordinator is running.
Use the **Coord** tab for its controls and output. `coord detach 42` stops the
coordinator, and `coord attach 42` reopens the page. If the page cannot be
confirmed, the coordinator console opens in the calling terminal instead.

Browser mode opens a single local page. Select a tab to type or paste into
its tmux client. The status bar shows only the machine name, time and date
on the left. The first connected page keeps control if you open a second copy.
To switch copies, close the first page and reload the second.
In tabs where tmux handles the mouse (including **Coord** and agents that do
not capture the mouse), releasing a plain drag copies the text to the viewing
computer's clipboard (including through `coord remote`) and briefly shows
**Copied** on the button. **⌘C** and
**Copy selection** copy that tab's last dragged text again until the next
selection there; outside macOS, **Ctrl+C** still interrupts the terminal. If
the browser blocks the automatic copy, the button prompts you to click it or
press **⌘C**. Hold **Option** on macOS or **Shift** on Linux while dragging to
select text yourself—for example in an agent that handles the mouse itself or
when tmux has `set-clipboard off`—and that selection takes priority for **⌘C**
and **Copy selection**. With `set-clipboard on`, a program in the active tab
could imitate tmux's OSC 52 copy just after your drag; tmux's default
`set-clipboard external` blocks that.
Resizing the visible panel fits the terminal to it. During reconnect, input
is disabled. If tmux switches a browser link to another window, the viewer
drops pending input and checks exclusive ownership before restoring the
agent window. Re-enter any discarded text after reconnection. If an agent
leaves the issue, its tab closes to input while the other tabs stay live.
After detach, open a fresh page with `coord attach 42` or `coord manual`.

The page heading says where the whole issue is, such as
`Issue #345 · Round 3: revising the plan (pass 2)`. The round number comes from
the step, and a pass appears only when a step repeats. A completed issue shows
`finished`. The heading shows the issue number alone when the page is closed or
disconnected, or when issue state cannot be read.

Each agent tab says what that agent is doing:

| Tab | Meaning |
| --- | --- |
| `plan`, `plan review`, `coding`, `code review` or `finishing` | The step the agent has. Shown alone when nothing looks wrong, including while you type in that terminal, a quota reading is missing or its submission waits for coord to check another agent's |
| `idle` | The agent finished its step and is waiting for the others |
| `<step> · not started` | Coord has not delivered the step, and the agent has not picked it up |
| `<step> · checking` | Coord is checking the agent's submission |
| `<step> · stopped` | The agent's turn ended before it finished the step, or its own usage-limit message is on screen. A reason follows only when it is known: `usage limit`, `billing`, `signed out`, `context full`, `rate limited`, `server error` or `interrupted` |
| `<step> · quiet` | Coord reported the agent quiet, but nothing proves it stopped |
| `<step> · on hold` | Coord is holding delivery |
| `no data` | Issue state cannot be read, or the page lost its connection. An alert that the terminal shows takes its place when only the issue state is missing |

An alert comes first, followed by the step: `blocked-permission · coding`. A
live approval or trust menu shows `blocked-permission`. Respond in the agent's
own interface. An exited harness shows `gone`. A usage limit is also an alert.
It shows `coding · stopped: usage limit, resets 3:45 PM` once the agent has
stopped, or `usage limit · coding` before that. The time appears only when the
provider gave an exact one, in the browser's time zone. No callback answers a
prompt.

An agent that ends its turn while its own checks run in the background shows
`stopped` until it submits or runs another tool. Agents that report no turn
endings show `quiet` instead, unless a limit message is on screen.

The header lists every alert, then agents that are `stopped`, `quiet`,
`on hold` or `no data`. Only alerts are counted and notify. Click an agent entry
to focus it. A pending owner question appears once, scoped to the issue if no
unique author or reviser is available. Use the existing owner decision flow to
answer it.

The daemon polls every two seconds. The banner, title and icon work without
notifications. **Enable alerts** asks the browser for permission and alerts
on new episodes. Reloading or focusing a tab does not resolve a condition.
Manual sessions have no steps and rely only on pane evidence. A tab shows
`working` when its terminal is visibly busy, an alert when there is one, and
nothing otherwise.

The daemon binds an ephemeral port on `127.0.0.1`. The private `owner-ui/`
directory under the effective workspace runtime holds `daemon.json` with
the PID, port, protocol, instance and control token. The desktop opener gets
the path to an owner-readable HTML file in that directory. The daemon removes
it on use, cancellation or expiry. Keep these files and browser URLs private.
The launch URL is single use for 60 seconds. Its
redirect grants access to one registration, including interactive terminal
input. Never publish the port or share the page. To open it from another
computer, use only the [SSH tunnel](setup-workspace.md#view-agents-from-another-computer)
created by `coord remote my-server 42 ~/work/my-app` on your desktop.
This starts or joins the server issue. Substitute `manual` for manual mode.
The server opens no browser. Repeating the command moves control only when
the new page connects. Ctrl-C in the tunnel command leaves the server running. Permission and interrupt callbacks replace the current agent's `owner-observation.json` with session,
action, turn and receipt identity. They do not record prompts or tool arguments.

Closing the browser detaches its clients. The coordinator and agents survive.
The daemon stays while a run is live, a registered issue or manual session is
open, or a page is connected. Otherwise it exits about 10 seconds later. The
next open starts it again. For an already finished run, `coord N` prints the
report and `coord remote` prints the outcome without opening a tunnel or
browser page. Older desktop clients still open the report in a new page.
Use `coord attach 42` to reconnect. After a failed launch or a five-second
page timeout, use the printed tmux commands or retry attach. A late page can
still connect. The browser's `-_xterm-` links and the commands' `-_fallback-`
links use the same tmux server and independent window selections. After an
upgrade the next open replaces the old daemon and closes its pages. Reattach
other open issues to restore their views. Agents continue running in tmux.
Explicit detach and wipe revoke the matching page and close matching
Terminal windows, including those opened with an attach override, before
killing sessions. Uninstall also shuts down the daemon for that workspace.

### Terminal sessions and recovery

The coordinator runs in the issue's tmux `control` window. Closing the
calling terminal leaves it running. Use `coord 42` to join or resume.
New issue sessions reserve an exited pane for the coordinator. Coord never
replaces a live program in that pane. If an older session still has a shell
in `control`, rename that window in tmux and retry. Coord creates a new
`control` window and leaves the renamed window running.
For direct inspection, flat workspaces retain the legacy session name. Nested
workspaces append the hash printed in startup diagnostics.

```bash
tmux attach -t coord-42
```

Each automated agent run records terminal output under
`issue-N/agents/<agent>/terminal/run-<start>.log`. New logs prefix each line with
an ISO-8601 UTC timestamp with milliseconds, taken when its first byte arrives;
prompts without a newline are flushed immediately. Existing logs are unchanged.
These are timestamped diagnostic streams, not raw terminal replay files. If
Perl is unavailable the recorder falls back to the prior untimestamped stream.

In macOS Terminal mode, `coord start` / `coord N` also opens one Terminal.app window per
agent, each attached to that agent's tmux window (separate clients — no Ctrl-b n).
A resume of `coord N` recreates missing tmux sessions and dead agent panes, and
opens Terminal windows that are not already open. Windows are titled on the **tab**
as `coord-N-<group>/<agent>`, where `<group>`
is a stable 10-hex fingerprint of the workspace root. Attach uses `do script`
and sets that tab's custom title only. Detach/wipe close **only tabs whose
title exactly matches those ids** — never bare agent names and never
ungrouped `coord-N/<agent>`. Re-open those views
later with `coord attach N`. For an unfinished issue, attach also recreates
missing tmux windows and respawns dead panes, preserving live agents. Starting
`coord N` restores those terminals even while paused, so you can answer login
or other startup questions before releasing a hold. Terminal recovery does not
prepare branches, send tasks, or clear pauses/holds. `coord detach N` closes matching Terminal windows
(by unique title / window name) then kills the issue tmux sessions, without
wiping runtime, clones, or branches. When `coord N` / `coord run` finishes with
a completed workflow, it keeps a read-only report, stops the agents,
makes each participating clone base-ready and finally removes the session. A missing/non-worktree clone is skipped. A
dirty clone is eligible for `git reset --hard HEAD` plus `git clean -fd` only
when `HEAD` is exactly that agent's configured `issue-N/<agent>` branch for the
completed issue; dirt on any other branch is left unchanged and logged with a
manual-stash/forced-wipe remediation. Eligible and already-clean clones fetch
origin and check out the configured base at `origin/<base>`. If origin is temporarily
unavailable, cleanup uses and identifies the existing local base instead. When
a fresh fetch shows that local base contains commits absent from origin, cleanup
resets the clone's local base to `origin/<base>` (agent clones must not keep
unpushed owner-only history). If any clone cannot be made base-ready, `coord N`
/ `coord run` exit non-zero, print per-clone reasons, append a
`clone-readiness-refused` journal event, and tell the owner to run
`coord reset-clones N` — not raw `git checkout`. The summary distinguishes
discarded, checked-out, refused, and skipped clones, and the coordinator never
creates a cleanup commit or pushes from this path.
`coord reset-clones N` exposes the same base-ready cleanup without deleting
`coord-runtime/issue-N` (analytics stay). `--force` matches wipe's discard
override for unrelated dirt.
`coord uninstall` tears down owner tmux/Terminal for discovered issues and the
exact workspace-grouped manual identity. It never closes bare agent-named tabs
or another product's sessions.

`coord wipe-issue N` is the owner reset for reusing a GitHub issue number: it
checks out each agent clone on the base branch, deletes origin `issue-N/<agent>`
and `*-final` branches, and drops leftover `refs/remotes/origin/issue-N/*`
tracking refs in clones, the product worktree, and `coord-runtime/mirror.git`.
`issue-N/coordinator-evidence` is retained by default (ballot audit trail); pass
`--delete-evidence` to remove it. A local `issue-N/*` branch in the product is
kept when it has uncommitted work or commits that are not just a checkout of the
clone (arbitrary owner branches are not treated as coordinator-owned). Removes
`coord-runtime/issue-N`, and runs the same UI teardown as `detach`. It does
**not** close the GitHub issue or uninstall the product. Without `--force`,
leftover dirt is discarded only when every dirty clone is on its exact branch
for the issue being wiped; ambiguous dirt refuses before any clone is changed.
`--force` remains the explicit override for other clone dirt.

On `coord N` start and resume, clones already on their exact `issue-N/<agent>`
branch keep local commits, staged and unstaged edits and untracked work.
Before switching branches, coordination checks the whole batch. Dirty work in
a clone that needs to switch blocks the batch. Git checks out the existing
issue branch or creates it at the baseline. Agents stay on the prepared branch.

Nudge delivery uses literal `send-keys -l` (not paste-buffer — some TUIs such
as Antigravity ignore paste). New agents default to `delivery: both` except
pull-only OpenCode. Setup preserves manual pull and custom settings on reinstall.
For Muse it asks before moving from the former pull default to both.
Per-agent config controls owner UI:

- `nudgePrelude` — tmux key names sent before the text (Codex default: `i` for
  vim insert, sent only when tmux reports the block cursor of Vim NORMAL).
  Generated Codex launchers disable vim per process. Claude gets `Escape` and `i`
  only when its clone-local settings say `editorMode: "vim"`; setup installs
  `"normal"` when the owner set nothing. An explicit Claude prelude overrides both.
  Copilot gets the same two keys for the same setting, in automatic delivery only. Each
  entry is one key followed by the prelude gap, so a trailing space such as
  `"a "` adds no delay. When any prelude key is sent, the typed text starts with
  a space, so a key that lands in the composer reads `i Read and execute …`
  rather than running into the prompt
- `nudgeSubmit` — tmux keys after the text (Claude default: `Escape` then
  `Enter` to leave vim INSERT and dismiss autocomplete; Antigravity, Muse and
  Grok default: `Enter` only — Escape cancels Antigravity, and interrupts a
  running Muse or Grok turn, so those two never receive it or a prelude, even
  from configured keys; Codex default: `Enter`.
  Old Codex `["C-j", "C-m"]` and `["C-m"]` settings resolve to Enter.
  Stale single `Enter`/`C-m` on Claude, mistaken Escape+Enter on
  Antigravity, and stale `C-m` on Antigravity, are upgraded)

Codex, Claude and Muse receive one tmux command batch containing literal
text followed by real submit-key events. Blocking `run-shell 'sleep …'` commands
inside the batch wait 150 ms after each prelude key, 300 ms after text and 150 ms
between submit keys. The prelude gap lets the vim mode switch (`i`, `a`) land
before the text instead of joining its burst (issue 206); the text gap keeps
Enter out of paste detection; the Escape/Enter gap prevents Alt+Enter in vim
mode. These commands must not use `-b`, which would let the following key
run before the sleep finishes. The coordinator does not poll for the
pasted prompt or send fallback submit keys. A matching `UserPromptSubmit`
hook is sufficient acceptance evidence; delayed hooks also
clear the corresponding delivery-uncertain hold without resetting the send
budget or clearing other holds/manual pause. A tmux write alone is injection,
not acceptance. AGY keeps its working delivery without a new hook requirement.
Grok is also sent text and Enter separately, with its screen checked before each;
see [readiness-policy.md](readiness-policy.md).
The Codex launcher passes `--no-daemon`: the shared app-server would otherwise run
hooks with the `COORD_ISSUE` of whichever launch started it, not this pane's.
It also passes `-c check_for_update_on_startup=false`, so Codex does not perform
another update inside the pane after the coordinator's fresh-start update.
Existing clones keep their old `start-codex.sh` until `coord install` rewrites it.
- `terminalProfile` selects the macOS Terminal profile for each agent window.
  Defaults are `Claude 1`, `Codex 1`, `Gemini 1` (Antigravity), `Grok 1`,
  `Muse 1`, `OpenCode 1` and `Cursor 1` (retained Cursor seats).
  [Workspace setup](setup-workspace.md#macos-terminal-profiles) imports
  missing profiles unless you pass `--no-terminal-profiles`.

For automatic delivery, a current vendor Stop allows the next prompt even while background work remains;
no idle text, Working indicator or empty-composer confirmation is required.
Without Stop, nudge uses pane readiness. Before the batch, the driver re-reads
`pane_dead`, `pane_current_command`, `pane_in_mode`, and `pane_input_off`; dead,
copy-mode, input-off, and non-harness panes still refuse delivery. Trust dialogs,
usage waits and account-verification overlays still block. AGY retains its 2.5s
pre-delivery recapture, text/submit delays and per-key gates.
If the first delivery is skipped, the action remains ordered. It is eligible
again only after a positive lifecycle observation says the CLI became idle or
the CLI session was replaced. After a successful send, the coordinator records
only `injected`. Native CLI hooks separately establish `accepted`, `queued`,
`working`, `idle`, or `failed`. Missing lifecycle events are normal during a
long turn: their age does not degrade health, warn the owner, pause the issue or
authorize another send. One nudge is allowed per new eligible idle transition.

There is one narrowly scoped recovery for a successful tmux write whose
keystrokes never reached the CLI: no hook may have correlated a turn, pending
input and background work must be absent, and a fresh pane capture must show a
vendor-ready prompt that does not contain the exact action UUID. Only that
positive proof returns the action to `ordered`; elapsed time or a missing
`complete` file alone never authorizes a duplicate.

For Grok (including `cursor` in upgraded workspaces), coord accepts the
versioned 2.x host, which tmux may truncate to `agent-host-2.0.`, or the exact
command names `grok` and `bwrap`. On Linux, tmux may show `bwrap` because
Bubblewrap runs Grok in a sandbox. These names apply regardless of the saved
`harnessProcess`. Launch confirmation and automatic delivery still require a
recognizable Grok prompt.

Typed nudge text includes both the opaque `actionId` and the SHA-256 digest of the exact
`action.md`. A delayed hook for an older rewrite therefore cannot accept the
current action accidentally.
Phase changes (R2.plan → R3.review, and later RN steps) always print.
Use `coord N -v` for tick-level nudge and roster logs.

### Agent-facing language boundary

Internal step ids (`R2.plan`), gate ids (`gate-2-plans`), evidence ids
(`plan-published`), and delivery vocabulary stay in cursors state, the journal,
analytics, CLI output, and this document. They are the operator's and the
owner's view of the workflow, and nothing here needs sanitizing.

Three surfaces do reach an agent and must stay free of that vocabulary: the
rendered `action.md` body, the typed injection text, and the sibling
`protocol.md`. `src/agentLanguage.ts` holds the single banned-term list
plus `agentFacingSubject`, which names the artifact behind an evidence id so a
pin-lineage rejection can be reported without the id itself — those diagnostics
are re-rendered to the agent under `Correct these outstanding items:`.
`test/agentLanguage.test.ts` scans every entry in `STEP_DEFINITIONS`, with and
without bound inputs and with a non-empty correction block, so a new step cannot
be added without being covered.

The checker is a test-time invariant, not a runtime guard: `outstanding` strings
carry git output and branch names from outside the process, so a false positive
must fail a test rather than abort a run loop. Do not "fix" the operator
documentation or analytics tables to satisfy it; they are deliberately out of
scope.

### CLI lifecycle state

The model never writes `waiting.json`, `working.json`, or equivalent state.
The vendor CLI produces deterministic hook/status payloads, `coord agent-event`
validates them, and the coordinator persists only normalized fields. Delivery
(`ordered`, `injected`, `accepted`), execution (`unknown`, `queued`, `working`,
`idle`, `failed`), and observability health (`unknown`, `healthy`, `degraded`)
are separate axes. They are stored outside `cursors.json` so a hook arriving
during Git/tmux work cannot invalidate the workflow authority revision.

Correlation uses the configured clone identity, issue, action UUID and digest,
plus the vendor session/conversation and turn/generation identifiers. A new
session invalidates observations from the replaced process. Antigravity queue
depth, pending tool confirmations and `fullyIdle: false`, and Claude background
tasks/session crons, keep an agent non-idle even after a stop callback. `coord
status` prints all three axes and any pending/background indicators.

While an implementation or revision action remains in flight, each poll
re-resolves the approved file map from the pinned plan evidence and rewrites
`action.md` with the same action UUID. If an extractor upgrade changes those
paths, the changed action digest invalidates stale hook correlation and the
coordinator still applies the lifecycle idle gate before injecting it.

## Agent completion contract

An agent may push any number of intermediate commits. Only `complete` expresses
intent:

```text
0123456789abcdef0123456789abcdef01234567
```

The exact alternative form `commit 0123456789abcdef0123456789abcdef01234567`
is also valid. Uppercase, padding, BOMs, abbreviated SHAs, JSON, prose, and
multiple lines are rejected.

The driver refreshes only the expected origin branch, proves the SHA is
reachable there, and checks the required path/schema/pins against that exact
commit. A failed mechanical check clears `complete` and reissues the same
action with concrete outstanding items. Attempts are diagnostic only and never
drop an agent or advance a gate.

A transient mirror fetch error preserves `complete`, emits no missing-artifact
verdict, and retries with the normal polling cadence. An absent agent is waited
for indefinitely unless the owner explicitly drops it.

Pull-capable agents can fetch their current action without seeing internal step,
gate, evidence, or global cursor state. From an agent clone after onboard:

```sh
coord next --issue 42
```

`coord.workspaceConfig` and `consensus.agentId` supply the runtime and caller.
Explicit forms remain available:

```sh
COORD_AGENT=codex coord next --issue 42 --coord-runtime /path/to/runtime
```

## Profiles

- `solo`: the first configured agent; plan, implementation, and finalization use solo
  checks.
- `reviewed`: all configured reviewers participate in plan selection, one
  designated implementer continues with solo final checks.
- `consensus`: every active agent plans, reviews, implements, compares,
  and ballots; one reviser prepares up to three rounds. An independent
  [final review](#final-review) follows.

In reviewed and consensus runs, the selected author revises the plan before
implementation, even when ballots request no changes. The author and all
verifiers receive the active reviews, published plan ballots, and previous
verification ballots as bound files. The author starts from the selected plan
or its preceding revision and accounts for each review and change ID in
`## Review Dispositions`. Verifiers check the updated plan, including the
file map and tests, against that feedback. Solo runs skip this loop.

Plan, comparison, verification and consensus ballots carry `requiredChanges`
(up to 16 nonblank strings, each at most 1,000 non-whitespace UTF-16 units).
The 131,072-byte response limit includes JSON syntax, escapes and whitespace.
It accommodates six-byte Unicode escapes for all 16 changes and the rationale
at their field limits. Approvals require an empty list. A plan verification
vote of `revise` requires at least one change.
Published verification ballots live at
`.plans/issue-N/verify-ballot-AGENT-round-R.json` on the evidence branch.

Only unanimous published approval opens implementation. The journal records
each approving ballot batch once, even if a new roster approves the same plan.
A revision request returns to the author. An escalation opens a
`plan-ballot-escalation` question. A revision request in round three opens a
`plan-revision-limit` question. The owner can retry verification, request
another revision while rounds remain, or abandon.

The coordinator saves acceptance and queues cleanup in the same cursor write
for both Git submissions and private responses. A restart can then pick up
an unaccepted submission or finish clearing an accepted one before issuing
the next order. This prevents a revision SHA from being mistaken for a vote.

A roster change that reopens selection discards
drafts and votes. A lone remaining author keeps an already approved plan.
Implementation binds the approved revision, and its map governs amendments
and product revisions. Solo and older runs already past selection without a
revision use their original plan.

Plan and implementation choices are tallied from the exact accepted active
ballot set after the coordinator publishes that gate's evidence batch. Agents
submit private responses; the coordinator archives them, builds one
fast-forward commit on `issue-<n>/coordinator-evidence`, and only then derives
selection or advances. A unique leader wins outright. A tie chooses a starting
point for revision and conveys no judgment about relative quality. Selected plans,
the implementation owner/pin, and the authorized reviser are stored separately.
Round 1 binds the selected implementation
as its single product parent, plus the published comparison-ballot batch and
accepted comparisons as feedback. The ballots and comparisons are materialized
as readable files under the action's Bound input files section. Later rounds bind
the preceding accepted revision as the single product parent and also bind the
previous round's published consensus ballot batch.

When drops leave one active agent, future unresolved work degrades to the solo
sequence. Completed historical gates and immutable product pins are retained.

### Comparing implementations

Each reviewer's `comparison.md` rates every active implementation, including
their own, on the same six criteria. The action supplies the table with agents
and pins filled in. It also binds the approved plan and approved amendments,
which reviewers need to judge coverage. Comparison ballots do not bind those
documents.

| Criterion | Weight | Why this weight |
| --- | ---: | --- |
| Correctness | 35 | A wrong result defeats the purpose of the change. |
| Coverage | 20 | Missing issue or approved-plan requirements can leave the task unfinished. |
| Regression | 15 | Existing behavior deserves protection. Deduct for concrete interactions, not speculation. |
| Test quality | 15 | Tests should catch the original failure and real regressions. A green suite alone does not show this. |
| Simplicity | 10 | Maintenance cost separates sound solutions without punishing necessary complexity. |
| Scope | 5 | Hard scope limits already apply. This rewards focus, not omissions. |

That puts 55 points on delivering the requested behavior, 30 on protecting
existing behavior and detecting failures, and 15 on maintenance and focus. These
pilot weights are engineering priorities, not estimates from past ballots.

Rate each criterion **4** fully supported, **3** minor gap, **2** material but
bounded gap, **1** major gap, or **0** demonstrated failure. Use **unknown** when
evidence is unavailable. A higher Regression rating means a safer change.
Earned is the sum of `weight × rating / 4` over known ratings, Unknown is the
weight not rated, and Max is their sum. Totals move in steps of 1.25.

| Example, in table order | Earned | Unknown | Max | Reading |
| --- | ---: | ---: | ---: | --- |
| 3, 4, 3, 2, 4, 4 | 80 | 0 | 80 | Raising test quality to 4 adds 7.5. Raising correctness to 4 adds 8.75. |
| 3, 4, 3, unknown, 4, 4 | 72.5 | 15 | 87.5 | The range overlaps 80, so this row is not ranked above or below it. |
| 4, 4, 1, 4, 4, 4 | 88.75 | 0 | 88.75 | A demonstrated recovery failure outranks the higher total. |

Every rating below 4, every unknown and every critical failure needs a note, and
each implementation needs at least one. Its labeled lines are indented directly
below it, with no blank line between them:

```markdown
- codex / Test quality / unknown: no recorded result for the macOS suite
  Resolve: A coordinator result for that suite at this pin.
- claude / Regression / critical: repro interrupted write | recovery
  Finding: Recovery must keep the last good record. A failed write deletes it.
  Repair: Keep the previous record until the replacement succeeds.
```

`observed` is a demonstrated result and `risk` is an inference; both need a
`Finding:` line. A zero needs an `observed` or `critical` note. An unknown rating
takes only `unknown` notes. Sources are
`<file>:<line>`, `requirement <criterion>`, `repro <command and result>` or
`check <name> exit <code>`. A check may not contradict the coordinator's result
for that pin. `recorded-check <name> exit <code>` must match one exactly. Cite a
small check you wrote and ran yourself as `repro`, not a run of an implementation's
own tests.

Count a defect once unless independent evidence shows a second problem. In #299 a
mocked process lookup passed although the real macOS lookup could miss Terminal.
Reproducing that is Correctness evidence. Showing that the mock cannot detect
ancestor filtering is Test quality evidence. The option still counts toward
Coverage because it exists.

The coordinator checks the table, bindings, arithmetic, note format and any
recorded results. It cannot tell whether evidence is persuasive or a defect was
counted twice; reviewers and the owner judge that. Only new submissions are
checked. Accepted older comparisons stay readable and are not rescored.

Reviewers keep their choice out of the comparison and cast one private vote. The
rationale explains any departure from their highest complete score or
uncertainty that mattered, for example: "Claude scores 88.75 but loses records on
recovery, so I chose Cursor at 80." If every implementation has a critical
failure, the reviews keep them all, and the rationale says which is the safest
to repair. Applicable repairs go in `requiredChanges`. Points never elect a
winner or waive verification, scope or revision approval.

To assess the pilot, gather published comparisons and ballots and look at:

- the spread of ratings and unknowns per criterion on identical pins
- votes that depart from the voter's highest complete score, and their reasons
- defects caught in revision and follow-up defects confirmed later, and whether
  a comparison had noted them
- comparison time from `coord analytics`

Recompute close comparisons with small weight shifts that still total 100.
Revisit the weights or anchors if the order often reverses or reviewers
repeatedly miss the same failure mode. Do not tune them to favor a vendor or to
reproduce past winners.

### Replaying tied votes

Fresh issues store `selectionPolicy` in `cursors.json` at initialization. It holds
`plurality-draw-v2`, the issue number and a repository hash. For a GitHub origin
recognized by `githubRepositoryFromOrigin`, hash the UTF-8 string `github:` followed
by the lowercase owner/repository. For other origins hash `origin:` followed by
the exact frozen origin. All hashes here use SHA-256 in lowercase hexadecimal.
An older issue without this field retains `plurality-active-roster-v1` for its
entire run, including pending votes, restarts and reopened selections. Under v1
the first eligible leader in the persisted active roster wins. Historical
decisions and their IDs stay unchanged.

Finish issues started with `selectionPolicy` on a coordinator version that
supports it. Older versions cannot read these issues because their strict
cursor schema rejects the `selectionPolicy` field.

For v2, take just the eligible active candidates with the highest vote count.
For each tied candidate, hash these five strings in order, concatenated without
separators. Prefix each string with its decimal UTF-8 byte length and a colon.

1. `plurality-draw-v2`
2. The 64-character repository hash
3. The decimal issue number without leading zeros
4. `R3.plan-ballot` for plans or `R5.compare-ballot` for implementations
5. The candidate's saved agent ID

The smallest digest wins. If several candidates share that minimum, score just
those candidates again, appending a sixth length-prefixed field to each original
input. This field is the decimal collision round starting at `1`. Repeat for any
remaining equal minima with the next round number until one winner remains.
Removing a losing self-voter leaves the other candidates' scores unchanged.

The cursor and `decision-derived` journal event record the algorithm and outcome
(`selectedAgents` for a plan or `winner`, `implementationPin` and `reviser` for
an implementation). For v2, `tiedAgents` lists the original vote leaders in ASCII
order for a tie and is empty for a unique winner. To replay a historical draw,
use those IDs with the saved policy and stage. The v2 decision ID binds a
separate hash of the length-prefixed algorithm, repository hash, decimal issue
number and full evidence hash. The evidence includes the ordered roster and
exact citations. Republishing identical votes under a different commit changes
the decision ID while preserving the winner.

## Additive file-map amendments

Implementation and revision actions include an alternative
`plan-amendment-request` JSON scaffold at their existing required signal path.
Use it only for files necessary to the original issue, not feature expansion.
The request binds the current action UUID, input hash, and scope hash, includes
a nonblank `explanation` of the omission, and lists at most 100 unique, exact
repository-relative product paths with nonblank per-file `reason` values.
Ballot judgments retain their separate `rationale` field.
Directory-prefix forms, patterns, traversal, Git metadata, coordination paths,
and files already covered by the effective map are refused. Commit only the
request artifact (leave unfinished product edits unstaged), push, and submit
that commit SHA. It needs no product pin and grants no permission by itself.

The coordinator serializes requests in active-roster order, preserving accepted
product pins and local work. It retires the old orders and opens a private
amendment ballot for **every active agent**, including reviewed profiles and
explicit solo approval. `approve` means the additions are necessary;
`revise` rejects the proposal, not the code. No tally, plurality, timeout, or
owner override can approve a missing vote. Only unanimous approval followed by
successful publication of the canonical ballot batch expands the effective map.

The selected plan remains immutable. Approved exact additions form a durable
overlay bound to that selected plan set; amendment sequence numbers are separate
from revision rounds. Fresh work actions carry the resulting `scopeHash`, which
subsequent readiness signals must echo once any amendment applies. Scope
documents are separately exported: revision `basedOn` still contains only its
single authorized product parent. Rejected requests resume unchanged scope
with the reasons. A new request gets a new sequence and new action UUIDs.

Pending proposals, accepted private responses, and published decisions survive
restart. Failed evidence pushes retry the same frozen SHA; scope never changes
before publication. Pause, holds, and concurrent owner controls retain their
normal authority. Dropping an agent cancels a pending proposal and retires its
orders; existing selection recovery then runs with the reduced roster. Prior
approved overlays apply only while the exact selected plan set is unchanged.
No-amendment format-4 issues load with empty history and keep their ordinary
workflow; no new owner command is required.

## Concluding the third revision

After the complete third-round ballot batch is published, both `revise` and
`escalate` become recorded follow-up obligations. Earlier rounds retain their
revision and owner-escalation behavior. A unanimous ballot goes straight to
finalization; otherwise the decision is labeled `revision-limit-active-roster-v1`,
not unanimous approval, and `R6.follow-up` orders only the active objectors.
There is no fourth revision or same-pin retry vote at the limit.

Each objector creates one issue for its remaining objections. The action gives
the exact repository, non-closing parent backlink, final revision, and stable
tracking key. Search all issue states for that key and reuse the matching
filing on reissue or uncertain creation; use a body file for multiline issue
text. Only after the private ballots are published is public filing authorized.
The agent commits its filing receipt; the coordinator checks the remote issue
and required backlink/revision/key, then retains its verified number and URL.
Transient lookup failures retain the receipt for another verification attempt,
not another issue creation. Missing or incorrectly linked issues need correction.

After active objectors have filed, the [final review](#final-review) runs and the
authorized reviser performs the usual current-issue cleanup. Ancestry checks and
the final suite still apply to the exact revision plus any accepted final fixes,
classified from the frozen baseline. The PR describes the
capped conclusion and links the follow-ups. The configured PR policy, including
whether the coordinator merges, is unchanged. Failed checks cannot be deferred
as objections. Status names outstanding filers; inspect access or a harness
hold before using the existing owner recovery controls. Dropping an eligible
non-reviser removes its active filing obligation but records it as dropped,
not as having approved or filed; the authorized reviser cannot be dropped.

Existing format-4 limit questions recover from the preserved final ballots;
the coordinator retires the obsolete question without fabricating an owner
answer. Pauses and holds still require their ordinary recovery. A late drop
preserves the final product pin and earlier selection authority while the
remaining final ballot denominator is republished. It cannot restart product
work, including when one agent remains. Earlier escalation questions still
use the numbered prompt menu (number + Enter; `s` redisplays it).

## Owner controls

Issue controls accept either an explicit workspace `--coord-runtime` or an
onboarded repository `--product` (the flag spelling is unchanged). Without either,
controls infer the workspace from the current owner or registered agent worktree,
including subdirectories. A crossed/invalid locator is an error, not a fallback.
Resolution preserves flat/nested and legacy ambiguity checks and the issue's
frozen completion mailbox. From unrelated folders, supply the explicit runtime
root. `COORD_ISSUE` may replace `--issue`.

`coord COMMAND --help` and `coord help COMMAND` explain commands without requiring
a repository or changing state. Reports use “repository” in prose; old flag names
such as `--product` and `--write-product` remain compatible.

```bash
coord drop cursor --product /path/to/app --issue 42
coord pause --product /path/to/app --issue 42
coord resume --product /path/to/app --issue 42
coord restart-action --agent codex --product /path/to/app --issue 42
coord answer <question-id> <retry|revise|abandon> --product /path/to/app --issue 42
coord abandon --product /path/to/app --issue 42
```

`drop` refuses the final agent, clears only the dropped agent's local action and
completion, retains other agents' valid accepted evidence and pending intent,
and rederives only unresolved affected actions so their input sets omit that
agent. Later stale completions from the dropped agent are ignored.
An already-authorized reviser cannot be dropped because revision and
finalization may not be silently rebound without a new authorization.

`pause` retains actions, mirror data, journal, tmux sessions, and the hosted
coordinator: manual pauses and safety holds are waiting states, not exits.
While held, no workflow preparation, delivery, acceptance or publication runs;
only already-authorized resource observations remain possible, and manual pause
stops those too. Recovery reports print on meaningful changes, not every poll.
Plain `resume` clears only the manual pause; active safety holds still prevent
advancement. `resume --agent NAME` releases exactly one hold for that active
agent, preserving every other hold and manual pause; an ambiguous selector
fails and lists IDs for `--hold ID` instead. Nudge-loop release still requires
`--reset-nudge-budget`, which is invalid for other hold kinds.

Each running issue has one coordinator in tmux. `coord N` and `coord run`
join it or restore the saved issue if it stopped. The most recent calling
terminal takes the console. Switching windows in the primary session leaves
that terminal on the console. `coord start N` still prepares a one-shot start.
Plain `resume` changes state beside a running coordinator. `resume --run`
refuses to change a pause or hold while one is running.

Press `q` in the console to stop the coordinator. It asks `Also close the
agents? [y/N]`. `y` closes them and the page, and Enter leaves them running.
Ctrl-C stops without asking and leaves them running. A script that sends only
`q` must now send Enter too. `coord detach N` asks the coordinator to stop between steps
and closes the session and page, keeping state for `coord N`. If it is
starting or takes more than 30 seconds to stop, detach closes nothing.
Wait for the step to finish and repeat detach. Wipe and uninstall refuse
while startup, running or cleanup is in progress. Dry runs take no claim.
The workspace's private `coordinators/` directory tracks ownership.
The issue's `coordinator.log` retains up to two 1 MiB files for this run.

After recovery, the runner continues from strict versioned state. State changes use a short
exclusive lock plus a monotonic revision, so an in-flight fetch or check cannot
overwrite a concurrent pause, drop, or abandon. `restart-action` reissues
pending work without changing a gate. `answer` consumes one typed pending
question, is idempotent for the same answer, and cannot create round 4.
`abandon` ends the workflow, stops the coordinator and closes the agents, tmux
session and page. It keeps the audit state and never changes a clone: it lists
each clone that is off the base branch or has uncommitted files. If the
coordinator is still in a step after 30 seconds, nothing is closed and the
command exits 1. Repeat it to finish. Answering `abandon` to an owner question
does the same. A completed run cannot be abandoned, so its report is kept.

### What each ending leaves behind

| Ending | Agents and tmux | Page | Clones | Saved state | Next command |
| --- | --- | --- | --- | --- | --- |
| Complete | Closed | Read-only report | Returned to base | Kept | `coord N` prints the report |
| `coord abandon` | Closed | Closed | Unchanged, reported | Kept, abandoned | `coord reset-clones N` or `coord wipe-issue N` |
| `q`, then Enter | Running | Open | Unchanged | Kept | `coord N` or `coord detach N` |
| `q`, then `y` | Closed | Closed | Unchanged | Kept | `coord N` |
| Ctrl-C, EOF or a signal | Running | Open | Unchanged | Kept | `coord N` or `coord detach N` |
| `coord detach N` | Closed | Closed | Unchanged | Kept | `coord N` |
| Crash | Running | Open | Unchanged | Kept | `coord N` resumes; `coord detach N` closes |
| Merged or closed by hand | Running | Open | Unchanged | Kept, paused | `coord abandon`, or accept the offer |

`coord N`, `start`, `run`, `resume --run` and `manual` look for sessions that
other stopped or crashed issues left open, and offer to close or resume each
one. `attach` and plain `resume` do this only after a crash. Resuming replaces
the command you ran. Closing never stops a coordinator, and is skipped if the
run resumed or its session was replaced while the question was open. `status`
reports the same things but never asks or changes anything. Without a terminal nothing is closed: the output gives
the exact close and resume commands. Commands run from an agent's pane make no
offers.

Two issues can run side by side only with different clones. Starting or
resuming one is refused, before any clone is touched, while another issue that
uses any of the same clones is running or still has its session open. The
message names that issue, the shared agents and the command that closes it.
This includes issues from another config that shares the runtime root. `attach`
makes the same check before it relaunches agents, and keeps other starts off those
clones until the agents are up. It can always reopen views.

For a paused, held or waiting run, these commands also ask GitHub whether the
issue was closed or its work merged since the run started. They check the
run's branches, recorded pull request and accepted commits. If so, they offer
to end the run as `abandon` does. The default is no, and being paused never
ends a run by itself. A squash merge from an unrelated branch that leaves the
issue open cannot be detected, so use `coord abandon` for that.

### Foreground interactive controls

With `--owner-ui terminal` or `none`, `coord N`, `coord run` and
`coord resume --run` attach the calling terminal to the same prompt as the
Coord tab. In `xterm` mode they do so only if the browser page cannot be
confirmed. Otherwise they return 0 once the page is open, which means the
coordinator is running, not that the issue finished. Closing the terminal
leaves work running. With redirected input or output the caller follows the
log and forwards SIGINT and SIGTERM in every mode. Attached and redirected
callers return the coordinator's exit code when it stops. Owner CLI commands
remain usable from another shell. Logs clear and redraw the current edit.

| Key | Operation |
| --- | --- |
| `s` | Snapshot of active step/round, roster, commits, publication/PR, holds and queued guidance count |
| `p` / Space | Toggle manual pause, never release holds |
| `a` | Reopen missing agent Terminal clients using the existing attach flow |
| `d` | Numbered active-agent menu; Enter selects, a separate `y` confirms |
| `n` | Send an owner reminder to any configured agent, or all agents, including during pauses and holds, whether or not it has an outstanding action |
| `r` | Release a selected hold after inspection; a reminder-limit reset asks a separate `y/N` question |
| `?` / `h` | Help |
| Return | Newline and prompt redraw in hotkey mode; no state change |
| `/` | Begin a `/steer <text>` line to queue guidance, or `/steer! <text>` to send it now; Backspace edits, Esc cancels |
| `q` | Quit outside an edit, after asking whether to close the agents; `y` closes them, Enter keeps them, Esc cancels |

Owner questions appear as numbered menus with only `allowedAnswers`. Select a
number and press Enter; abandon also requires `y`. The captured question ID is
validated under the same lock as external `coord answer`, so stale selections
cannot answer a replacement question. Esc returns to hotkeys; `s` redisplays a
pending question. Menus likewise capture agent/hold identities and revalidate
them when applied. For a reminder-limit hold, confirming `r` permits four more
sends for that action, exactly like `coord resume --hold ID --reset-nudge-budget`;
it cannot reset a provider's quota. No control silently releases
other holds or manual pause. Unknown printable input is quoted with help;
multi-character plain pastes are inert. Pasted text does not execute hotkeys or confirmations; to paste
guidance, press `/` first. In an edit, `q` is ordinary text.

`n` queues each explicit selection in the live runner for direct terminal delivery
on its next poll. The menu includes every configured agent, including busy,
held, pull-configured, dropped and currently unassigned agents. Repeated selections
are separate owner requests. Each request resolves the selected agent's assignment
at dispatch: an outstanding action gets its current UUID and digest; any other agent
gets a short check-in that tells it to wait for its next assignment. No action or
completion file is deleted, and no task is restarted.

`/steer! <text>` opens the same menu and types your text instead. It is sent once and
is not queued for the next cohort. Your text goes to the agent's prompt as written, so
text that starts with `/` can run one of the agent's own commands.

Owner delivery bypasses automatic readiness, spacing, send budgets, reservations,
and manual pause/holds. It exits tmux copy mode before typing. Pane capture is
only a best-effort hint for vim key selection; turn chrome, a composer draft,
foreground mismatches and dialogs do not veto the owner's request, for any agent.
A forced send can therefore answer a dialog, be added to a draft or interrupt a turn;
look at the agent's window first if that matters. A final reviewer is the one
exception: see [final review sessions](readiness-policy.md#final-review-sessions). The existing
vendor keys and short paste/submit timing remain in use. Each result names sent,
failed or uncertain delivery and its actual cause, such as a missing pane or a
tmux error. Sent means handed to the terminal, not acknowledged by the vendor.
An assignment or submission changing before typing is reported as failed; a change
between keys stops remaining keys and is uncertain. Once the complete submit
succeeds, delivery remains sent even if the assignment or submission changed
before tmux returned. Any skipped lifecycle update is reported separately.
All agents continues after a target fails.

Owner requests do not charge or reset the automatic allowance, release holds,
or advance the workflow. No automatic send is added for the same agent on that
poll. An initial assignment suppressed by that rule remains eligible for a later
poll under the usual automatic gates, including after restart. Explicit requests
run while paused; automatic work remains paused until
the appropriate recovery. An ambiguous owner send is journalled without queuing
an automatic replay of that request; another explicit `n` remains available.

There is no force-complete/next-stage key: a drafted plan or idle terminal is not
validated evidence. An **action** is the assigned task in `action.md`; a **turn**
is one agent prompt/response cycle; a **pin** is an exact commit. Use `n` to remind,
`r` to recover a diagnosed hold, or the explicit destructive `restart-action`
command when a replacement assignment is really needed.

`/steer` queues a nonblank single line (maximum 2,000 characters; 32 pending
entries) in `cursors.json` and journals it. At the first actual order preparation
for the next cohort, all pending entries bind atomically to that step, round and
cohort generation. Every recipient, reissue and restart of that cohort sees the
same snapshot, even when more advice is queued between agents. Advice entered
after the snapshot waits for the following cohort; a same-round owner retry is
a new cohort. Skipped/normalized steps do not consume the queue. Amendment
ballots have their own snapshot and preserve the interrupted product cohort's
advice for resumed work. Existing pre-feature in-flight work is not retrofitted.
Git and response actions render this as advisory **Owner guidance**; it cannot
expand the file map, alter pins or paths, or override checks or evidence rules.
There is no external `coord steer` command. Only `/steer!` types into a running turn.

Quit, Ctrl-C, EOF and termination restore terminal settings and stop waiting;
an already-running workflow effect may finish before the runner exits. Unless
you answer `y` to quit's question, they do not call `detach`, kill tmux, close agent clients, or wipe state, even if that
last tick completes the issue. Normal un-interrupted completion retains its
existing cleanup behavior. Direct typing into agent panes is unchanged.

### Reading progress and startup diagnostics

Each complete status snapshot is enclosed by `----` lines. `[WAIT]` means ordinary
ongoing work, `[OK]` a confirmed result, `[WARN]` uncertainty to inspect, and
`[ACTION]` owner intervention. Task message sent/acknowledged is separate from
submission received/validated. Check preparation, waiting, execution and outcomes
are announced; reused checks are labelled, not claimed as rerun. Branch pushes
and PR operations announce their work too. Ballot contents stay private.

Recovery commands include the actual shell-quoted `--coord-runtime`, so they also
work from another folder. A provider recheck time is not a promise of availability;
an unknown provider failure is not evidence of exhausted quota.

Startup/resume inspect installed hook definitions, clone identity, wiring and
issue branch read-only. Installed files and a matching tmux `COORD_ISSUE` do not
prove an already-running child trusts hooks or inherited that environment. Until
current-session activity and actual-tool containment observations exist, runtime
trust remains “not yet verified”: inspect the trust prompt/hook setup and use
`coord doctor`, repairing/restarting through coord rather than inventing receipts.
Repeated distinct turns without a matching Stop produce an advisory warning;
when turn IDs are absent, completed actions are counted separately and labelled
as actions. Matching current Stop/session replacement clears the episode; stale
callbacks do not. These warnings neither grant readiness nor create holds.

### Delivery safety and unknown holds

All vendors (including Antigravity) share a durable automatic delivery budget for each
unfinished action: one initial send and at most three automatic repeats, spaced
at least 60, 120 and 240 seconds after the previous send. These are minimum delays,
not permission to send: lifecycle and terminal readiness must still allow it.
The 45-second wait before checking unknown/idle lost delivery is independent of
delivery spacing; it is not an agent-health timeout.
Reissue, coordinator restart, changing error text and fresh idle epochs do not
reset this budget. Partial/ambiguous sends consume a reservation and hold for
owner inspection; a refusal before any key is sent consumes nothing.

Automatic deferral journals are transition-only: each `(agent, actionId, reason code)` is
recorded once, including across restarts. Repeating a reason does not grow the
journal or print another warning. Owner reminders instead journal every explicit
request outcome, with a unique request identity, message kind, stage and reason.
Up to eight distinct unrecognized automatic codes keep
their original diagnostics; one overflow record then signals suppression of
further unknown codes. Status remains available on demand.

An exhausted nudge budget, ambiguous delivery, missing/dead harness, active
Claude usage wait or explicit blocking resource evidence creates a durable whole-issue
hold. The coordinator preserves the roster, selected roles, pins, action files
and incoming completion/response bytes; it does not hand off or pretend work
completed. It does not stop an already-running vendor process. Claude wait UI
vetoes typing even when a prompt is visible, including immediately before keys;
the coordinator never disables Claude's native waiter.

Delivered, unfinished work is presumed to continue even without fresh lifecycle
events or changing terminal output. This does not synthesize acceptance or an
execution event. Quiet work creates no observation warning or hold; completion
continues through normal validation. No prompt is sent merely to test liveness.
Local pane checks run no more than once per minute per action/hold generation;
a dead pane observed at a delivery boundary still holds immediately. Probe cadence
is in memory (restart may probe again), without cursor revisions or writes.
Inspection/capture exceptions leave activity unknown and are retried on that
cadence. Existing tmux harness-loss classification and resource controls remain.

Old observation counters/deadlines remain readable but no longer cause holds.
An `unobservable` hold already persisted by an older coordinator is not released
automatically: inspect the agent and use the scoped owner recovery below once.
Other holds and a manual pause retain their existing semantics.

Use `coord status --issue N` to see the hold ID and recovery instruction. After
inspecting the agent and fixing the underlying problem, from another shell:

```sh
coord resume --issue N --agent claude
# If that agent has multiple holds, select exactly one:
coord resume --issue N --hold HOLD_ID
# A nudge-loop latch requires explicit authorization for a fresh send budget:
coord resume --issue N --agent claude --reset-nudge-budget
coord resume --issue N  # separately clear a manual pause, if present
# Only if the coordinator was stopped: release one hold and restart together.
coord resume --issue N --agent claude --run
```

Include `--product PATH` or `--coord-runtime PATH` as usual. Releasing one hold never
clears another hold or a manual pause, and is audited. Retired actions cannot be
released; `restart-action` and `drop` require resolving holds first. Owner release
acknowledges a hold, not the continuing condition: a fresh local observation of
the same dead pane or wait banner can re-hold immediately, even without new hooks.
Each acknowledged hold generation has a distinct crash-idempotent journal identity.

This intentionally replaces the earlier pushed-tip recovery on harness death:
even a valid submission at origin without a completion receipt does not bypass
a dead-harness hold. Inspect the published work and restore the harness/receipt
before releasing the hold; the coordinator does not synthesize completion.

**Claude native continuation alone does not resume the coordinator.** Even if
Claude resumes overnight and writes `complete`, the issue stays held until the
owner releases it. A new lifecycle callback or completion bytes alone are not
automatic hold-clearance authority.

Delivery-safety holds mean **unknown cause and unknown reset**, not confirmed
quota exhaustion; vendor evidence and narrowly scoped resource recovery are
described below and do not release other safety holds.

### Vendor quota evidence and resource holds

Holds carry vendor evidence when it is available. They report the failure
class (usage window, billing, throttling, context overflow, account,
cancellation, transport or unknown) separately from deadline confidence. A
reset time is shown only when the provider supplied an absolute epoch, and it
is the time of a recheck, not a promise that capacity will be back. Rendered
clock text such as "resets 3:45pm" is never parsed.

- **Claude.** `StopFailure` fields are kept as sanitized diagnostics
  (`error`, `error_details`, `last_assistant_message`). `coord install` adds a
  status-line tee to the clone's `.claude/settings.local.json`. The tee runs
  your effective status-line command on the original bytes and gives coord a
  bounded copy of `rate_limits.five_hour`/`seven_day`. It is installed only
  when precedence is provable. If managed settings or a launcher `--settings`
  outrank the clone, or the command shape is unsupported, telemetry is
  disabled and `coord doctor` says why. Uninstall restores the prior value
  while the tee is still coord's, and your later edits are preserved. A
  matching exhausted window gives an exact deadline. At that deadline plus 30
  seconds, coord re-evaluates the hold once without sending a prompt. It then
  leaves release to you, because a render is not a fresh capacity check.
  Model-family limits, stale telemetry and spend restrictions keep
  `reset unknown`. `autoContinueAtUsageLimit` and launcher arguments are never
  changed.
- **Codex.** Only `coord onboard` and `coord install` discover a binding.
  With Codex on the roster they check `CODEX_HOME` or `~/.codex` once and
  report the binding they add, for example
  `"codexQuota": { "codexHome": "/abs/path", "accountId": "..." }`.
  Setup checks existing bindings at the saved home, warns about a different
  home and asks before replacing an account. A replacement clears
  `validatedVersion`. Use `--no-codex-quota` to persist `"codexQuota": null`
  or remove that field to allow discovery again. Dry runs skip the check.

  An issue uses only its starting binding. If the account cannot be confirmed,
  coord warns once and continues without quota reads for the rest of the issue,
  even after a restart. Existing holds remain in place for owner resolution.
  Check your account and rerun setup before the next issue.

  Each read is one `codex app-server --listen stdio://` helper
  that runs `account/read` and `account/rateLimits/read` and nothing else. It
  has a 10 s lifetime and a 256 KiB output cap, and it is always reaped.
  During an issue, reads are triggered only by the initial binding check, by a new hold for
  that agent, or by an exact deadline plus 30 seconds. Limits:
  - at most one helper runs per binding, across issues in this runtime directory;
  - starts are at least 5 minutes apart;
  - after a failed read there are two retries (at +5 then +10 minutes);
  - each action gets six starts in total, and neither restarts nor your
    acknowledgments replenish them.
  Automatic release is off unless the binding names the Codex CLI version you
  validated live: `"validatedVersion": "0.156.1"`. Even then, it needs a
  fresh read in which every bucket explicitly reports no restriction and every
  previously blocked window is back below its limit with the same duration.
  The helper must report that version and the bound home, and the account must
  be unchanged across the read. It removes only that resource hold. Without a
  validated version, quota reads only enrich the hold and you release it. A binding shared by two separately managed runtime directories
  cannot be serialized and is unsupported.
- **Grok** reports no failure or quota events. **Cursor** (older runs) errors stay unknown and `aborted` is a cancellation. **Antigravity**
  keeps the vendor-independent protections only.

Manual pause, other holds, the nudge budget, roster, reviews and pins are never
changed by resource recovery. Whenever evidence is missing, the report says
`owner release required`.

## Final review

New `consensus` issues get up to three independent reviews after the agents agree
and any follow-up issues are filed, and before cleanup. Issues already started
without it, `solo` and `reviewed` runs keep their previous sequence.

**Who reviews.** Coord starts at `finalReviewer` and follows the issue's saved
agent order. It takes the first active agent that did not write the final change
and whose CLI reports its session: Codex, Claude or Antigravity. Grok (including
an upgraded Cursor), OpenCode and Muse cannot show that a restart replaced their
session. Status and the log name anyone passed over and why. A usage limit or
hold delays the reviewer; it does not replace them. If a reviewer is dropped and
the agreement still stands (see **Drops** below), their accepted reviews stand
too. The author first answers any open findings, then the next eligible agent takes
the next round. With nobody eligible, coord records a skip and finalizes.

**A new session.** Coord waits until the reviewer's last turn has finished, then
restarts its CLI in the same terminal pane, so open Terminal and browser views
keep working. Codex and Claude must report a different session ID before coord
publishes the review. Antigravity can create its conversation on first input.
Coord matches its startup report to the exact process it launched, sends the
review once and confirms the conversation ID when it arrives.
[Readiness policy](readiness-policy.md#final-review-sessions) has the exact rules.

**What the reviewer gets.** The frozen issue, the approved plan and its approved
extra files, and a separate checkout of the whole product at the reviewed commit.
That checkout omits this issue's own `.plans`, `.signals` and `.code-reviews`
folders. Coord checks that it holds exactly what Git checks out for that commit, so
files Git always calls modified, such as old CRLF files under `* text eol=lf`, are
accepted and real edits are not. The order gives a command that prints the full change since the issue
baseline, and asks the reviewer not to look up earlier comparisons or votes.
Later rounds add the previous review and its answers. If any of this is missing,
coord retries instead of sending a partial review.

**Findings and answers.** Each finding is `blocking` or `minor`. With no blockers
the run goes on, and minor findings are recorded. Otherwise the author gives every
finding one answer: `fixed`, with a product change, or `rejected`, with a reason.
A fix is ordinary revision work: one product parent, the approved files, the usual
amendment vote for extra ones, and the configured candidate checks. A new session
then reviews the whole change again, even if every finding was rejected. After the
third review the author's answer is final and nobody reviews it.

**What still needs you.** Coord does not merge, even under `coord-merged`, while the
last review has a rejected or unanswered blocker or a product change came after it.
It opens a draft whose first lines name each one. A later clean review of the whole
change clears earlier objections. Coord posts one comment with every review and
answer, linked to the full documents, before any merge. If GitHub refuses it, the
pull request stands; run `coord N` again to retry only the comment.

**When it is stuck.** `coord status` shows what the review is waiting for.

```bash
coord restart-action --agent <reviewer> --issue N   # begin this review again in another session
coord skip-final-review --issue N                   # go on without it
```

A skip works only while a review is owed. It cannot drop blockers the author has
not answered, and it leaves other holds and a manual pause in place.

**Drops.** A drop after agents have agreed keeps that revision, its approved files and
every accepted review and fix when any of these is true:

- the remaining votes still elect the same plan and implementation
- only one agent is left
- the agreement came in the third revision

Coord publishes the remaining ballots again and continues. Otherwise the votes now
elect something else, so the agreed revision and its reviews are withdrawn and the
plan ballot runs again. A vote for the dropped agent no longer counts.

**Saved history.** Before each review, answer, cleanup and merge, coord checks that
every accepted review and answer names the exact inputs of its round, and that the
votes that approved the plan, including those of agents dropped since, are unchanged.
If not, it neither finalizes nor merges.

## Recovery and finalization

On restart, pending completion SHAs are reverified, current actions are reused,
and satisfied origin evidence prevents duplicate advancement. Runtime format
mismatches fail closed (formats 2 and 3 require `coord wipe-issue` and a fresh
start under format 4).

Finalization binds the accepted product pin (the agreed revision, or the last
accepted [final fix](#final-review)) to a separate cleanup pin. From consensus to cleanup, only deletion of the current issue's
`.plans/**`, `.signals/**`, and `.code-reviews/**` files is allowed. The driver
then materializes a clean detached worktree at the cleanup pin and runs every
configured argv check. Any verifier or check failure blocks PR creation. After
accepted R7 the driver pushes `issue-<n>/<chosen-agent>-final` at the cleanup
pin and opens a PR. Ballot evidence stays on `issue-<n>/coordinator-evidence`;
the product PR head is the ballot-free `finalSha`. `coord-open-unmerged` (and
legacy `owner-only`) leaves that PR as a draft for the owner to merge.
`coord-merged` marks it ready and merges it. Publication failures never discard
accepted finalization. `coord status` and a completed `coord N` print the
chosen agent, final pin, published branch, evidence branch/tip, and PR URL.
