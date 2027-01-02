# Installing Four Horsemen onto a product's local repository

## Breaking change for existing workspaces

Save local work, re-clone the agent repositories and rerun `coord onboard`.
There is no in-place migration. If retaining a clone, inspect owner changes
first, manually clear old `skip-worktree` flags on instruction files and
remove only the old coordinator shims or protocol blocks.

Each automated action now has a sibling `protocol.md` under
`coord-runtime/issue-<n>/agents/<agent>/`. Both files must be readable by
the CLI. In manual mode, copy the agent's first message from `coord manual`.
Coordination leaves clone instruction files alone. With `--write-product`
it creates product `AGENTS.md` only if absent from disk, the index and HEAD,
including case variants. Uninstall preserves edited or tracked copies.

If Git tracks a vendor hook file or a case variant, install, doctor and
startup warn and skip native hooks and signals for that agent. Git hooks,
`action.md` and `coord next` stay active. A tracked Claude status-line
sidecar alone disables only telemetry. Untracked hook JSONs keep their
existing owner entries.

## The rule everything else follows

> Four Horsemen constrains **agents and the owner control plane**. It does not
> constrain the product's other developers. One person must be able to use plain
> VS Code on the product repo — no `coord`, no Node, no new git obligations —
> while another drives agents against the same GitHub remote.

|  | Human clone of the product | Agent clone (`<product>-<agent>`) |
| --- | --- | --- |
| Coordination hooks | **none added** | branch ownership, commit prefix, declared `verify` |
| Identity / install root | none | `consensus.agentId`, `coord.installRoot`, `coord.cliEntry`, `coord.workspaceConfig` |
| Launcher | none | `start-<agent>.sh` |
| Day-to-day git | exactly as before onboarding | gated |

A default `coord onboard` or `coord install` leaves the product's tracked tree byte-for-byte
unchanged: `git status` in the product master is empty afterwards. Everything
coordination adds lives in each agent clone's untracked per-clone state
(`.git/hooks/`, `.git/info/exclude`, local git config) or under `--coord-runtime`.

If the product already has its own hooks for its own humans, coordination leaves
them alone. "No hooks for humans" means none *from coordination*.

## Bootstrap once

Run the public installer from a shell with curl. You can do this before
signing in to GitHub.

```sh
curl -fsSL https://raw.githubusercontent.com/gwhizoftv/4horsemen/main/scripts/bootstrap.sh | sh
```

If you already have Git, you can inspect the script first.

```sh
git clone https://github.com/gwhizoftv/4horsemen.git 4horsemen-src
# Review 4horsemen-src/scripts/bootstrap.sh first.
sh 4horsemen-src/scripts/bootstrap.sh --source "$PWD/4horsemen-src"
```

### Updating coord

After a merge to `main`, update from any directory:

```sh
coord update
coord --version
```

The command clones `main` into a private temporary directory and runs that
clone's bootstrap on the installation you are running. The clone is removed
afterwards. Your `coord` launcher and the installation's Git `origin` stay as
they are. The installation must be a clean `main` checkout, and the build needs
the tools listed below. You do not need to sign in to `gh`, but Git must be able
to read the source.

| Installation's `origin` | Source used |
| --- | --- |
| Remote URL, including a fork | That URL |
| Missing, a local path or a `file:` URL | `COORD_SOURCE` if set, otherwise the public repository |

A local origin is often a temporary clone that is old or deleted, so coord never
updates from it. **If you installed from a local clone of a fork, set
`COORD_SOURCE` to the fork's URL.** An update runs code from its source, so use
one you trust.

Update between issues. Running coordinators are not restarted, and the next
`coord` command uses the new build. An installation older than this command needs
one last manual bootstrap to get it.

If an update fails after moving to the new commit, fix the reported problem and
rerun `coord update`. If `coord` no longer starts, run the updated installer
yourself. Set `ROOT` to the installation's absolute path and `SOURCE` to the same
source as in the table (a URL or an absolute path):

```sh
(
  set -eu
  dir=$(mktemp -d)
  trap 'rm -rf "$dir"' EXIT
  git clone --branch main -- "$SOURCE" "$dir/src"
  sh "$ROOT/scripts/bootstrap.sh" --root "$ROOT" --update-from "$dir/src" --no-path
)
```

### Installing missing tools

Bootstrap checks the same six tools for every product language. If Homebrew
is on PATH, it shows the exact command for each group with missing tools.
Each command requires a separate `y` or `yes` at the terminal. Press Enter to
skip. Prompts and Homebrew read from `/dev/tty`, leaving the piped script intact.

| When | Tools | If you skip the offer |
| --- | --- | --- |
| Before cloning or updating | Git, Bash and pnpm 12 | Install missing tools manually and rerun bootstrap. |
| Separate prompt before checkout | GitHub CLI (`gh`) and tmux | The build can finish. The final message lists what you still need for GitHub operations and agent sessions. |
| After checkout, if automatic discovery finds no compatible Node | Node 26 or newer | Install Node separately and rerun. Bootstrap can reuse the clean checkout. |

With no Homebrew or no controlling terminal, bootstrap skips package installation
and gives manual instructions. Use your system package manager to install the
missing tools. If an approved command fails or a requested executable is still
missing, bootstrap stops. Check the Homebrew output, links and PATH before
rerunning. A broken pnpm shim or an effective version outside major 12 also
stops the build. See [toolchain versions and upgrades](#toolchain-versions-and-upgrades).

**An older Node on PATH can still trigger an offer.** Homebrew may upgrade or
link Node and change which version your product uses. To keep that version,
decline and install a separate Node 26 or newer, then set `COORD_NODE` as
described below. An explicit override or a missing or broken Node selector
prevents a Node offer. After installing Node, bootstrap runs discovery again.

Bootstrap leaves GitHub sign-in, agent installation and authentication, and
product-specific tools and dependencies to you.

### Checkout and runtime selection

The POSIX shell bootstrap clones or updates a complete install at
`${COORD_INSTALL_ROOT:-$HOME/.local/share/coordination}` (override with
`--root`), runs `pnpm install --frozen-lockfile` and `pnpm build`, and creates
the managed `$HOME/.local/bin/coord` symlink unless `--no-path` is set.
`--source` accepts a local path or git URL for a new install. A rerun
fast-forwards a clean `main` checkout from its own `origin`; it refuses dirty, diverged, non-worktree, or foreign launcher
paths without resetting or deleting anything.

Only a checkout created by bootstrap receives ownership metadata under its
`.git/` directory. Building a developer checkout never makes uninstall the
owner of that checkout.

Coord selects its own Node >=26 before loading driver code. It checks an explicit
`COORD_NODE` first, then Node executables in PATH order, then the newest compatible
installation under `${NVM_DIR:-$HOME/.nvm}/versions/node`. `COORD_NODE` must be an
absolute path to an executable named `node`; an invalid override fails rather
than falling back, including an explicitly empty `COORD_NODE=`. Use `unset
COORD_NODE` to restore automatic discovery. For example, `COORD_NODE=/path/to/node26/bin/node coord onboard
/path/to/app` lets the product keep an older development Node. Selection does
not download Node, source nvm, or change your version-manager defaults.

The driver and its installed Git/harness callbacks use that compatible runtime,
while product commands retain their original PATH. Only coordination's own
dependency installation and builds prepend the selected Node directory. pnpm 12
must also be available for those steps. If no compatible Node is found, coord
stops before loading JavaScript and explains how to install one or set the
override. Re-run onboarding after upgrading coord to refresh existing generated
callbacks; those callbacks then resolve Node at each invocation, so removing an
older Node patch installation does not require regenerating them when a compatible
replacement is discoverable. They use the selector beside their target CLI and
retain the Node that generated them as a validated last resort, so a one-shot
onboarding override also works for later callbacks without that environment.
An explicit current `COORD_NODE` always wins; update it yourself if its executable
is removed. Other coordinator entry points still need a discoverable Node or an
exported override. The selector's internal `--resolve` mode prints only the chosen
absolute executable path for coordinator builds.

`COORD_SOURCE` supplies the default source; `--source` overrides it. For private
forks, authenticate Git and pass a local authenticated clone as `--source`.
The anonymous commands require a public upstream: release preparation does not
itself change repository visibility. Owner release gates remain in
[issue #139](https://github.com/gwhizoftv/4horsemen/issues/139).

GitHub CLI (`gh`) authentication is needed for product issue/PR operations, not
for public bootstrap. Interactive operation also needs tmux, the configured
harnesses and the product's own tools. macOS defaults to Terminal.app.
Other hosts default to manual tmux commands.

### Browser terminals

Use a local macOS or Ubuntu desktop with tmux and a default browser. The
launcher uses `open` on macOS and `xdg-open` on Ubuntu. The page uses the
local `@xterm/xterm` and `@xterm/addon-fit` packages. The driver uses `ws`
for WebSockets. Each viewer needs the optional native `node-pty` 1.1.0 module.

Ubuntu needs Python 3, make and g++ to compile this version, which has no Linux
prebuilds. Install these before `pnpm install`. After a failed optional build,
retry with `pnpm install --force` in the driver checkout, then `pnpm build`.
On macOS the packaged spawn-helper may lack its execute bit. A real xterm
install or first daemon startup can replace an owned helper with an executable
local copy. The read-only probe can report a spawn failure before that repair.

```sh
coord doctor --owner-ui xterm
coord onboard /path/to/repo --owner-ui xterm
cd /path/to/repo
coord 42
```

`coord 42` returns to the shell once the browser page is open. Use the page's
**Coord** tab from then on. If the page cannot be confirmed, the coordinator
console opens in the calling terminal.

The standalone check works before any clone exists. Pass `--coord-runtime`
with the effective workspace directory to include daemon health. The check
binds an ephemeral loopback port and runs a short PTY command. It leaves
the runtime untouched. In an installed workspace, `coord doctor --owner-ui xterm`
also runs the normal installation checks and preserves their exit codes. If the
workspace already selects xterm, `coord doctor` includes the browser check.
If a desktop, browser or native module is missing,
use the printed manual commands. Startup continues with the agents in tmux.

Set `ownerUi` in the workspace config or declaration. The string `"xterm"`
uses the default monospace family and size 16 on a new installation. To set
defaults and customize one agent, merge the corresponding fields below into
your existing config, retaining that agent's existing launcher and root.

```json
{
  "ownerUi": { "kind": "xterm", "fontFamily": "Menlo, monospace", "fontSize": 16 },
  "agents": [
    { "id": "codex", "root": "../app-codex", "launcher": "start-codex.sh",
      "xterm": { "theme": "Ocean", "fontSize": 18 } }
  ]
}
```

Font sizes are integers from 6 through 72. Each agent inherits any omitted
font field independently. Choose Basic, Grass, Pro, Ocean, Red Sands, Claude 1,
Codex 1, Cursor 1, Gemini 1, Grok 1, Muse 1, OpenCode 1 or Copilot 1. An omitted theme
uses a matching `terminalProfile` name, then the agent default. Custom Apple
profile names still work in Terminal mode. Only Terminal mode syncs profiles
or checks Apple preferences.

`coord onboard` and `coord install` save the flag's kind over declared and
previous settings and retain saved font overrides. Reinstall existing clones
to refresh the managed Claude and Codex permission and interrupt hooks.
On versions without those callbacks, live approval menus can still be detected.

### View agents from another computer

Install the current coord on both machines. **Before upgrading**, stop any
coordinator started by an older release with `q` in its terminal. Older
versions do not register their process for other callers to find.

On the server, onboard the repository and check `coord doctor --owner-ui xterm`.
Set [starting model and effort](#starting-model-and-effort) in the server's
workspace `config.json`. Upgrade coord and refresh launchers there before
adding `effort`. Older servers reject the field. The desktop sends the roster
selection and leaves the server's settings in place.
The server needs tmux and the browser support packages above. A missing
`xdg-open` is fine for remote use. Verify `ssh my-server` from the desktop,
then run one of these commands there.

```sh
coord remote my-server 42 ~/work/my-app
coord remote my-server 42 ~/work/my-app --agents codex,claude
coord remote my-server manual ~/work/my-app
```

Use the repository path **on the server**. A typed path under your desktop home
directory is interpreted relative to the server home so shell `~` expansion
works across machines. Quote paths containing spaces. The first command starts
or joins issue 42. Pass `--agents a,b,c` to choose which agents configured on
the server run for that issue, using the same roster and resume rules as a local
`coord <issue> --agents` run. Both machines need a current `coord` for
`--agents`; an older server refuses the option rather than ignoring it. `--agents`
is not supported with `manual`. Select **Coord** for status, pause, guidance and
questions. The manual command opens agent tabs only. Close the issue session
before using manual mode.

To avoid repeating the SSH host and server path, add entries to the `remotes`
array in the local workspace's runtime `config.json` (empty `[]` by default and
preserved across reinstalls):

```json
"remotes": [
  { "name": "aws", "host": "my-server", "repository": "~/work/my-app" }
]
```

Then run the two-argument form from that onboarded repository (or with
`--product <local-repo>`):

```sh
coord remote aws 42
coord remote aws 42 --agents codex,claude
coord remote aws manual
```

Unlike a typed argument, a saved `repository` in `config.json` is never
expanded by the desktop shell, so only a leading `~/` is treated as relative to
the server home; a saved absolute path is sent unchanged even if it starts with
your desktop home directory. When `remotes` is empty, the three-argument form is
required. When `remotes` is non-empty and the given name is absent, `coord`
reports `remote "<name>" is not configured.`

Keep the desktop command running while viewing. It stays open while the run is
paused, on hold or waiting for your answer. After a network drop it reconnects
and checks the original run, even if it ended while you were offline. Ctrl-C
closes only the tunnel. Run the command again to reopen a live page. When the
new page connects, the earlier one loses control. If the local port is busy,
close the old tunnel or the program using that port and retry.

After publication, the page updates as hooks and cleanup finish. Once the run
ends and the server finishes working, the desktop closes the tunnel, prints the
outcome and any pull request link, and returns to the shell. It lists failed
hooks and refused clone resets. You cannot reload the finished page through a
closed tunnel. An older server without outcome reporting keeps the tunnel open
until you press Ctrl-C.

| Exit code | What happened |
| --- | --- |
| 0 | The issue completed cleanly or manual mode was detached. Check the output of `coord detach manual` for any refused resets. |
| 1 or 2 | Connection, startup or command error. |
| 3 | The issue completed but publication, review reporting, a hook or cleanup needs attention. Cleanup may have stopped partway. |
| 4 | The issue was abandoned, detached, replaced or removed. |
| 129, 130 or 143 | SIGHUP, Ctrl-C or SIGTERM interrupted the command before it learned the outcome. |

If cleanup stopped, run `coord 42` on the server (use your issue number) or
repeat `coord remote`. If another issue holds the clones, wait until it stops.
This resumes unfinished hooks, retries a missing final review comment and
completes pending cleanup. Completed hooks and recorded clone resets are
skipped. For an already finished run the desktop prints the result directly
without opening a new page. Ctrl-C during the brief final page refresh skips
the delay and preserves the result.

Both ends listen on `127.0.0.1`. The browser opens a private file containing a
single-use link. Never share the page, publish the port or open a firewall
rule for it. Anyone with access to the page can type into your terminals.

### Launch checks

For a product with `.nvmrc`, install nvm and run `nvm install` in the clone
or use the version-specific command from onboarding or `coord doctor`. Check
the server user's `NVM_DIR` and shell startup files if the pin is still
missing. A fresh start checks the selected clones before launching agents.
Recovery checks the pins for missing or dead panes before restarting any
agents. Reopening live panes requires no new GitHub authentication.
If a launcher exits, inspect its last output and fix the cause. Run
`coord manual` again to retry failed launches. Running agents stay in place.

## Toolchain versions and upgrades

The project pins pnpm **12.15.0** in `package.json` and Node **26.12.1** in
`.nvmrc`. Release CI reads both declarations. Node >=26 remains the supported
runtime floor. pnpm 12 is a native executable; the driver still needs Node.

The following stable releases were checked on **2026-10-22 PDT**. Versions in
the latest column are a dated inventory, not floating installation targets.

| Tool | Before this upgrade | Latest checked | Selection |
| --- | --- | --- | --- |
| pnpm | 11.10.0 in this checkout | 12.15.0 | 12.15.0 |
| GitHub CLI | 2.102.0 | 2.103.0 | 2.103.0 |
| Node | 26.7.0 | 26.12.1 Current; 24.22.1 LTS | 26.12.1; Node 24 is below the driver's floor |
| npm | 11.19.0 | 12.2.1 | Use Node 26.12.1's bundled 11.20.0; the project installs with pnpm |
| Git | Apple Git 2.50.1 | 2.56.0 | Optional host upgrade after coordination is idle |
| tmux | 3.7b | 3.8 | Optional host upgrade after existing sessions finish |
| Homebrew | 7.0.8 | 7.0.10 | 7.0.10 through brew update |

Sources: [pnpm releases](https://github.com/pnpm/pnpm/releases),
[gh 2.103.0](https://github.com/cli/cli/releases/tag/v2.103.0),
[Node releases](https://nodejs.org/dist/index.json),
[npm metadata](https://registry.npmjs.org/npm/latest),
[Git formula](https://formulae.brew.sh/formula/git),
[tmux formula](https://formulae.brew.sh/formula/tmux), and
[Homebrew 7.0.10](https://github.com/Homebrew/brew/releases/tag/7.0.10).
Node 26.12.1 is a [security release](https://nodejs.org/en/blog/release/v26.12.1).
The pnpm setup action moves to
[v6.1.0](https://github.com/pnpm/action-setup/releases/tag/v6.1.0), which adds
pnpm 12 support. The newer
[setup-node v7.1.0](https://github.com/actions/setup-node/releases/tag/v7.1.0)
and [checkout v7.0.1](https://github.com/actions/checkout/releases/tag/v7.0.1)
remain separate migrations because they change runner and authentication behavior.

The dependency choices keep the existing schema and test coverage in place:

| Package | Previous lockfile | Latest checked | Selected resolution |
| --- | --- | --- | --- |
| zod | 4.4.3 | 4.6.7 | 4.6.7 |
| typescript-eslint | 8.66.0 | 8.72.0 | 8.72.0 |
| @types/node | 24.13.3 | 26.6.5 | 26.6.5, matching the runtime major |
| vitest | 4.1.11 | 5.0.5 | 4.1.12, latest 4.x |
| js-yaml | 4.3.2 | 5.5.0 | 4.3.2, latest 4.x |
| @types/js-yaml | 4.0.9 | 4.0.9 | 4.0.9 |
| eslint | 9.39.5 | 10.13.0 | 9.39.5, migration outstanding |
| @eslint/js | 9.39.5 | 10.0.1 | 9.39.5 with ESLint 9 |
| typescript | 5.9.3 | 7.0.2 | 5.9.3 |

These versions were checked against the npm registry. In particular,
[typescript-eslint 8.72.0](https://registry.npmjs.org/typescript-eslint/8.72.0)
supports TypeScript >=4.8.4 and <6.1.0, so TypeScript 7 is incompatible with
that parser. TypeScript 6 is a separate compiler migration. Vitest 5 changes
[mock clearing and runner behavior](https://vitest.dev/guide/migration/), and
js-yaml 5 needs validation of workspace declaration parsing.

**ESLint 9 is end-of-life**, according to its
[support policy](https://eslint.org/version-support/). Retaining it is an
outstanding support risk. ESLint 10's
[updated recommended rules](https://eslint.org/docs/latest/use/migrate-to-10.0.0)
include `preserve-caught-error`; existing error wrappers need a source review
before that migration. This upgrade does not disable those checks, claim every
package is current, or resolve every dependency advisory.

### Upgrade an existing macOS installation

Run shared host upgrades once, not independently from each agent clone. On an
nvm-managed machine, install the selected Node version without removing the old
runtime or changing the default alias:

```sh
nvm install 26.12.1
nvm use 26.12.1
brew update
brew info gh pnpm
```

Confirm the formula versions are still gh 2.103.0 and pnpm 12.15.0 before
proceeding. Reassess any newer target rather than treating this dated procedure
as approval for another major version.

```sh
brew upgrade gh
brew install pnpm # use brew upgrade pnpm if already managed by Homebrew
```

If an old Corepack shim owns `pnpm`, inspect it with
`ls -l "$(command -v pnpm)"`. Corepack 0.32.0 was observed failing to launch
pnpm 12 with a missing `bin/pnpm.cjs` error. If Homebrew installed pnpm but could
not link it because of those shims, remove only Corepack's pnpm/pnpx shims and
link the installed formula:

```sh
corepack disable pnpm --install-directory "$(brew --prefix)/bin"
brew link pnpm
hash -r
```

Use this recovery only when those paths belong to Corepack; do not overwrite
another installation blindly or unlink the entire Node installation. Other
platforms can use the [official pnpm installation instructions](https://pnpm.io/installation).
Do not re-enable the incompatible Corepack pnpm shim after installing native pnpm.
The agent setup helper and generated launchers use the selected `pnpm`
executable directly, so a missing or older Corepack installation does not
replace it or prevent the frozen dependency install or agent startup.

From the driver checkout, verify the effective versions and a reproducible
installation. The project pin can differ from the global launcher's version.

```sh
nvm use
command -v node pnpm gh
node --version
pnpm --version
gh --version
pnpm install --frozen-lockfile --strict-peer-dependencies
pnpm list --depth 0
gh auth status
gh issue view 248 --repo gwhizoftv/4horsemen --json number,title,url
gh pr list --repo gwhizoftv/4horsemen --limit 1 --json number,url
```

Keep existing GitHub authentication settings; the new expiring-token preview is
not required. Run the repository's declared checks before accepting dependency
updates; coordinated agents follow their action's verification responsibilities.

### Recorded host results for issue 248

On the upgrade machine, Node 26.12.1 was installed under nvm, pnpm 12.15.0 was
installed and linked through Homebrew, gh was upgraded to 2.103.0, and Homebrew
reported 7.0.10. pnpm and gh resolved from `/opt/homebrew/bin`; the old pnpm
command there had been a Corepack 0.32.0 shim, not an installed pnpm formula.
The prior Node installation and nvm default alias were retained. GitHub auth,
issue JSON, and PR-list JSON checks passed. Git, tmux, and the unrelated
Homebrew formulae were not upgraded. These are host observations; a repository
checkout alone does not perform these system upgrades.

## Onboard a product

```sh
coord onboard /path/to/app
```

The runtime directory defaults to `coord-runtime` beside the product checkout.
The four agent clones also sit beside that checkout:

```text
/path/to/app/
/path/to/app-claude/
/path/to/app-codex/
/path/to/app-grok/
/path/to/app-antigravity/
/path/to/coord-runtime/config.json
/path/to/completes/coord-runtime/
```

Use `--coord-runtime` to choose a different runtime directory, for example:

```sh
coord onboard /path/to/app --coord-runtime /path/to/app-runtime
```

Its completion mailbox then defaults to `/path/to/completes/app-runtime/`.

Re-running `coord onboard` without `--coord-runtime` reuses the runtime the
repository is already registered to, so a custom runtime keeps its issue state.

For GitHub origins, `onboard` and `install` read the repository's current default
branch through `gh api`. That branch becomes runtime `config.json`'s
`baseBranch` and each agent clone's local Git setting `consensus.sharedBranch`.
Discovery uses the selected workspace GitHub account, or ambient gh credentials
when no account is selected. Non-GitHub origins retain the `main` default.

Pass `--base-branch release/alpha` to either command to choose a branch explicitly
and skip discovery. Repeat the override on later setup runs if you want a branch
other than GitHub's current default. Without it, re-onboarding refreshes the
default from GitHub; a failed lookup stops setup with recovery guidance rather
than writing a guessed branch. Existing issue snapshots keep their original base.
`install --dry-run` also performs the read-only lookup unless an override is given,
but does not write clones or runtime configuration.

The branch must exist locally or as an `origin/<branch>` tracking commit. If it
is missing, fetch it before retrying, for example
`git fetch origin refs/heads/release/alpha:refs/remotes/origin/release/alpha`.
Setup leaves the owner's checkout and agents' working branches in place.

Both `onboard` and `install` accept `--declare /path/to/policy.json` for
verification, caching, documentation and other policy overrides. Setup keeps
saved workspace policy unless you replace it with a declaration or new choices.
Keep the declaration if you want to apply those overrides again.

For agents you keep on the roster, both commands preserve `model`, `effort`, `xterm` and
`codexQuota`. Setup rebuilds `root` from the clone location and retains the
existing launcher and Grok/Cursor seat rules. Custom `delivery`, `nudgePrelude`,
`nudgeSubmit`, `harnessProcess` and `terminalProfile` survive. Values matching
retired defaults for that agent move to current defaults. Each reset prints
the old and new value. Restoring a retired default by hand will trigger the
same migration next time. OpenCode stays pull-only and Grok always submits
with plain Enter and no prelude.

Manual `pull` delivery is preserved. Muse once defaulted to `pull`, so setup
asks before enabling automatic typing with `both`. Without an answer it keeps
`pull` and warns.

With Codex on the roster, setup runs one bounded read-only quota check using
`CODEX_HOME` or `~/.codex`. It prints the home and account ID it adds. A missing
or relative home, failed check or missing account ID leaves setup usable.
A saved binding is checked at its saved home. Setup warns if your current home
differs. Confirm an account change only after checking the displayed IDs.
Replacing the account clears `validatedVersion` and disables automatic resume.
Without confirmation the binding stays unchanged.

Pass `--no-codex-quota` to either command to save `"codexQuota": null`, even
over a previous binding. Future setup and new issues skip the check until you
remove that field and rerun setup. An install preview with `--dry-run` skips
quota reads and agent setting questions. Running issues keep their snapshot.

To run an evaluator or send a notification after issue completion, add an ordered
`postComplete` list to the owner’s workspace config or supply a declaration such as

```json
{
  "postComplete": [
    { "name": "grade", "argv": ["/path/to/owner/grade", "--format", "json"], "timeoutMs": 600000 }
  ]
}
```

`coord start` saves the list for that issue. Reinstalling preserves the saved
list when the declaration omits it. Supply an empty list to clear it for future
issues. Each command receives literal arguments and the owner’s PATH. Executables such as
`./grade` require the owner product checkout. Headless workspaces can declare
absolute executables or commands on PATH and use the config directory as their working directory. `coord doctor`
checks that each executable can be found there. The default timeout is ten
minutes per hook. Keep private evaluators outside product and agent checkouts.
See [post-completion hooks](coord-driver.md#post-completion-hooks) for runtime details.

Install/onboard persist folder trust for each selected agent in its user
configuration. They trust the product repository's parent when it has at least
three path components and is neither home nor an ancestor of home. Otherwise,
they trust their own clone. Grok is different: coord never edits its trust
store. The Grok launcher passes `--trust` for its own clone only, and install
prints that this lets Grok load that clone's project hooks and MCP servers. Codex and Claude also receive explicit own-clone entries for their
repository-specific configuration. The standalone `setup_<agent>.sh` scripts
reuse the same trust writer. Reinstall preserves unrelated settings and does not
rewrite unchanged trust entries; `install --dry-run` makes no trust changes.
Launchers retain their existing sandbox and tool-permission settings.

Muse Code is part of the default onboarding roster; an explicit `--agents`
list without `muse` leaves it out. Muse receives its actions automatically
(`delivery: "both"`) through the same `complete`/`ready` protocol as the other
agents, with no lifecycle hooks: initial JOIN needs no prior acceptance, and
each matching ready receipt authorizes the next send. Muse sends no prompt
acknowledgement, session or tool events and has no transcript reader, so the
stall watchdog reads only pane activity; `coord status` reports its hook
coverage as unverified. Usage analytics and quota recovery are unavailable.

Muse's terminal adapter follows its measured screen (Muse Code 1.4.10). The
pane command is the versioned `muse-bin-<version>`. The live composer is the
last `❯` line above a `─` rule and exactly one status footer that starts with
the model (`muse-wonder-1.0 · high · …`). For model IDs outside the `muse-`
family, coord also checks for a recognized effort level between the first
two separators, as in `claude-opus-5-5 · high · …`. A running turn keeps that composer
painted and shows `◈ Thinking (3s · esc to interrupt)` above it, so coord
refuses delivery (`muse-turn-chrome`): Enter would steer the running turn.
Narrow panes shorten or clip that line (`runn… (24s · esc to interrupt)`,
`◇ Thinking (0s · esc to interr` at 30 columns), so the elapsed timer
`(…s ·` is what identifies it. The measured placeholder uses foreground RGB
`103,108,116` (`SGR 38;2;103;108;116`), which counts as empty even when the hint
wraps across lines. Matching hint words, SGR dim alone, and unknown colors do
not establish an empty composer. Coord submits this action's complete current
prompt without retyping. For other text in an idle composer, including text
after a foreground reset, coord presses Space once to dismiss an unknown
suggestion. If the input stays nonempty, coord leaves the space in the draft
and waits (`muse-composer-not-ready`). If the composer changes
between the first check and the final recapture, delivery defers and decides
again on the next poll. An unknown screen, including a missing or replaced
footer, fails closed (`muse-no-prompt`). Delivery
types the prompt and Enter with no vim prelude. Muse never receives Escape,
which interrupts a turn, even from configured keys. Explicit owner reminders
keep bypassing readiness.

The launcher passes run-local `--trust-workspace` to load `AGENTS.md` without
writing persisted trust. It also passes `--disable-sandbox --approval-mode never`
because Muse's sandbox protects `.git`, preventing the commits required by
coordination. This permits writes anywhere the owner can write; no filesystem
isolation is claimed. The PATH Git shim remains installed. `MUSE_NO_AUTO_UPDATE=1`
suppresses wrapper updates during version collection and launches; update Muse
outside coord sessions.

Live verification (issue 235) used Muse Code 1.4.10 (1.4.10-R6427.1), tmux
3.7b and macOS. It ran in a disposable workspace with a local bare origin
standing in for GitHub, through the generated `start-muse.sh` with no lifecycle
hooks:

- **Coordinator run:** `coord start` and `coord run` drove JOIN, plan,
  implementation and finalization to an accepted final pin with no owner
  input. The first send waited for Muse's startup screen (`muse-no-prompt`)
  and then sent JOIN. Each later action was picked up when Muse re-read
  `action.md`, as the protocol allows, and Muse wrote its final `ready`
  receipt. Only the stubbed draft-PR creation failed.
- **Terminal delivery** through the same adapter:
  - A private response with `response <actionId>`, then `ready`, was followed
    by a Git action sent on that ready receipt.
  - Running turns were refused with `muse-turn-chrome`, including the
    `Double checking` phase Muse runs after writing `ready`.
  - An owner draft was refused and left intact.
  - A pending action prompt was submitted without retyping.
  - After Muse was killed mid-action and relaunched, a single resend
    completed the action once.
- **Narrow panes:** at 44 and 30 columns, Muse kept the elapsed timer on the
  busy line while shortening or clipping the rest, and shortened the footer
  path. At 30 columns, a prompt sent mid-turn briefly replaced the footer with
  a steering notice.
- **Containment:** Muse's own `git status --porcelain` request was refused by
  the PATH Git shim.

### Starting model and effort

After upgrading, run `coord install` to refresh the launchers. Use `coord doctor`
to check that they support your configured settings. Edit an existing
entry in `agents` in the workspace `config.json`. Keep its generated paths and
other settings. For example, add these two fields to the Codex entry.

```json
{
  "model": "gpt-5.4",
  "effort": "high"
}
```

Use a model id from the CLI, such as the id shown by `agy models` for
Antigravity. Model ids start with an ASCII letter or digit and contain no
whitespace or control characters. Effort starts with an ASCII letter and
allows letters, digits, `_` and `-`. Check the levels supported by your model
and CLI version. Coord checks the spelling pattern and passes the value
through. A vendor may reject or ignore an unsupported level.

| Agent | CLI version checked | Model option | Effort option |
| --- | --- | --- | --- |
| Claude | 2.1.358 | `--model` | `--effort` |
| Codex | 0.180.0 | `--model` | `-c 'model_reasoning_effort="high"'` for high effort |
| Antigravity | 1.6.7 | `--model` | `--effort` |
| Muse | 1.5.5 | `--model` | `--reasoning-effort` |
| Grok, including retained Cursor clones | 2.0.31 | `--model` | `--reasoning-effort` |
| Copilot | 1.0.129 | `--model` | `--reasoning-effort` |
| OpenCode | 2.2.2 | `mini --model` | Unsupported |

Either field can be omitted. The launcher leaves unspecified options to the
vendor, except that [Copilot issues need a concrete model](#github-copilot-cli).
Codex marks `-c` as deprecated. The override applies only to the launched
process. OpenCode requires `provider/model` and rejects `effort` in coord's
config. If bare OpenCode lacks `--model` and `mini` supports it, the launcher
opens the minimal interactive interface. If either help command fails or
neither lists `--model`, the launcher warns and passes the original arguments
to bare OpenCode. That command may reject the model option.

Model selection was verified on OpenCode 2.2.2 with `mini --standalone` and
a private server. The default background service still needs an owner-attended
check. With the service already running from another issue, confirm the
requested model in the new session. Ask OpenCode to run `printenv COORD_ISSUE`
and `command -v git` in its shell. The first command should print the new
issue number. The second should resolve to the current clone's
`.coord/bin/git` through `PATH`.

`coord status` shows the starting settings saved for an issue. Editing the
workspace affects future issues and new manual launches. A repaired pane
or restarted reviewer gets the original issue settings. You can still
switch models or effort in a running session where the CLI supports it.

When running a launcher directly, pass `--model <id>` and, where supported,
`--effort <level>`. Only the Grok and Copilot launchers consult coord for
saved settings. Both check supplied options against the issue snapshot.
In manual mode they use the current workspace settings, and Copilot also
accepts a value for an unset option.

### OpenCode and OpenRouter

OpenCode is an opt-in participant with attended, pull-only delivery. Install
OpenCode first, then include it explicitly when onboarding or installing:

```sh
coord onboard /path/to/app --agents codex,opencode
```

The default roster does not include OpenCode. Its generated start-opencode.sh
opens the interactive CLI in its own clone and tmux window. The launcher uses
the shared executable lookup (coordination's Node directory and the owner's
PATH), with ~/.opencode/bin as an additional fallback. Fresh issue startup records
the installed version using `opencode --version`; coordination skips automatic
upgrades and sets `OPENCODE_DISABLE_AUTOUPDATE=1` for the process.

In the OpenCode window, run `/connect`, choose OpenRouter, and enter your provider
key. Run `/models` to select a tool-capable model available to your account.
OpenRouter is OpenCode's provider, so the coordinator agent id stays `opencode`.
Credentials remain in OpenCode's own authentication storage. See the upstream
[OpenRouter setup](https://opencode.ai/docs/providers/#openrouter).

For a repeatable model selection, edit the OpenCode entry in runtime config.json
before starting an issue. Keep the generated root and launcher values. This
illustrative entry uses a model placeholder; replace it with the **complete** id
reported by `opencode models openrouter`:

```json
{
  "id": "opencode",
  "root": "/path/to/app-opencode",
  "launcher": "start-opencode.sh",
  "delivery": "pull",
  "harnessProcess": "opencode",
  "model": "openrouter/provider/model:free",
  "nudgePrelude": [],
  "nudgeSubmit": ["Enter"],
  "terminalProfile": "OpenCode 1"
}
```

OpenCode's optional `model` field accepts a provider
and model separated by `/`, including further slashes and suffixes such as
`:free` or `:nitro`, without whitespace or control characters. Coordination
validates that shape. OpenCode validates whether the provider/model exists.
The model is passed as one literal `--model` argument, and is preserved when
reinstalling a selected OpenCode agent. Delete the field to return to OpenCode's
own selection defaults. No OpenCode configuration file is generated or rewritten.

See [starting model and effort](#starting-model-and-effort) for the `mini`
interface and issue restart behavior. Without a model, the launcher skips
the help probes and opens OpenCode normally. Use `/models` to change models
in the current session.
These options are described in the [OpenCode CLI reference](https://opencode.ai/docs/cli/).

Pull delivery means coordination publishes action.md but does not type actions
automatically, including after a ready receipt. Once provider setup is finished,
ask OpenCode to read and execute the output of `coord next --issue N`. For each
later action, repeat that instruction or use the coordinator's `n` owner reminder
menu at OpenCode's normal prompt. Owner reminders send the action text and Enter
without a vim letter or Escape. Intentional custom nudge keys are respected.
Owner reminders bypass automatic prompt checks, so do not send them into a
provider picker, permission dialog, or a running turn. OpenCode nudge/both
delivery is rejected until an automatic terminal adapter is implemented.

OpenCode's permission settings, including an inherited `OPENCODE_PERMISSION`,
are preserved. The launcher does not add permission overrides or pass another
vendor's --add-dir flags. Native policy may ask for access to the completion
mailbox, the agent's response directory, and bound inputs/worktrees, as well as
Git commands or checks. Approve the needed operations in the attended session
or configure the specific paths through OpenCode's own permission settings.
Session-only approvals may need renewing after a restart. See the upstream
[permissions reference](https://opencode.ai/docs/permissions/). Leave provider
keys and permission policy out of the coordinator's model entry.

Read the runtime action and protocol in OpenCode. Git-mode completion still requires a pushed commit and
complete/ready receipts, and ballots still use their private response files.
OpenCode has no coordinator lifecycle hooks, transcript/usage reader, or quota
recovery. The PATH Git shim is installed, but its resolution and actual refusal
must be measured through the normal containment probe; native hook coverage is
unverified. Automated launcher, model transport and owner send tests use
isolated stubs. Live OpenRouter authentication and the default OpenCode
service still need an owner-attended check.

### GitHub Copilot CLI

GitHub Copilot CLI (`copilot`) is an opt-in participant; the default roster
(`DEFAULT_AGENTS`) does not include it. Install Copilot CLI first
([installation docs](https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli)),
sign in with `copilot login`, and include `copilot` explicitly when onboarding
or installing:

```sh
copilot login
coord onboard /path/to/app --agents codex,claude,copilot
```

- **Sign-in isolation (`--github-account`):** `start-copilot.sh` verifies the
  workspace's selected GitHub account before launch and then unsets `GH_TOKEN`,
  `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, and `GITHUB_ENTERPRISE_TOKEN` before
  starting Copilot so Copilot uses its own `copilot login` (or explicit
  `COPILOT_GITHUB_TOKEN`). Repo `gh` commands invoked by Copilot resolve the
  workspace account's token on demand through the untracked `.coord/bin/gh`
  wrapper (leaving `gh auth` untouched), and `COPILOT_DISABLE_LOGIN_SHELL_ENV=1`
  prevents Copilot's login-shell capture from clobbering `.coord/bin` on `PATH`
  or re-injecting repo tokens.
- **Onboarding check, default model & custom-provider limit:** During
  `coord onboard` with `copilot` in the roster, coord runs a single read-only
  JSON-RPC check against `copilot --headless --no-auto-update --stdio` (with
  repo tokens stripped and logs plus `GH_CONFIG_DIR` redirected to a temporary
  private directory that is always deleted) to verify Copilot's own sign-in
  (never counting `authType: "gh-cli"`) and access to the chosen model. If no
  model is configured in workspace `config.json` (`agents[].model`),
  `COPILOT_MODEL`, or `$COPILOT_HOME/settings.json` (`model`), coord checks
  `mai-code-2` and saves it in workspace `config.json` only when all three
  checks (configured model, sign-in, and enabled model access) pass. Existing
  configured values are never overwritten, invalid or unreadable settings block
  onboarding rather than falling back to the default, and `$COPILOT_HOME/settings.json`
  is never written. When `COPILOT_PROVIDER_BASE_URL` is set, Copilot's model
  query does not reach the custom provider, so `coord onboard` reports a
  blocking finding (unset custom provider variables and rerun `coord onboard`);
  already-onboarded workspaces continue to work at issue start because issue
  start does not run this onboarding check.
- **Concrete frozen model:** Before starting an issue with Copilot, configure a
  concrete model id (never `"auto"` and never omitted) in workspace
  `config.json` (`agents[].model`), `COPILOT_MODEL`, or `$COPILOT_HOME/settings.json`
  (`model`), or let `coord onboard` save `mai-code-2` when available. Pick a
  model from Copilot's `/model` list that differs from your other agents.
  Coordination freezes that model in `start.json` and passes it literally with
  `--model <id>` on initial launch and dead-pane repair even if `config.json`
  or `$COPILOT_HOME/settings.json` changes later.
- **Version recording without self-update:** `start-copilot.sh` sets
  `COPILOT_AUTO_UPDATE=false` and passes `--no-auto-update`. Fresh issue start
  records `copilot --version` into `start.agentVersions` without running
  `copilot update`, and stops explicitly if `copilot --version` fails.
- **Clone-only folder trust & clean removal:** `coord install` adds only the
  canonical Copilot clone path (never the parent folder) to
  `$COPILOT_HOME/config.json`'s `trustedFolders` while preserving JSONC `//`
  comments and unrelated keys, and records `{ configPath, clone }` provenance
  in clone-local `coord.copilotTrust` only when coord added it. Removing
  `copilot` from `--agents` or running `coord uninstall` removes only
  coord-added hooks, wrappers, launcher, and trust (when the active
  `$COPILOT_HOME/config.json` matches recorded provenance), leaving owner edits
  and the clone directory intact.
- **Least-privilege permissions & OS child-process containment:** In automated
  issue mode, `start-copilot.sh` never passes `--allow-all`, `--allow-all-tools`,
  `--allow-all-paths`, `--allow-all-urls`, or blanket `--allow-tool=shell`. It
  scopes `--add-dir` strictly to this agent's completion drop, own responses
  directory, and issue `inputs`/`worktrees` (never the agent directory or
  `coord-runtime` root), applies explicit `--deny-tool` rules over read-only
  coordinator paths and clone enforcement files, and exports
  `COPILOT_BASH_PATH=.coord/bin/copilot-bash` so every agent shell command and
  all child processes run inside an OS-enforced least-privilege boundary:
  `bwrap --ro-bind / /` with read-only masked `coordRoot`/`completesRoot` on
  Linux (verified on Ubuntu 24.04) and `/usr/bin/sandbox-exec` with
  `(deny file-write*)` and read-blocked runtime roots on macOS.
  Sandboxed shell commands receive `TMPDIR` pointing to a private (`0700`)
  external directory under `/tmp` (`coord-copilot-<uid>-<clone-hash>`) outside
  the clone so temporary repositories created under `$TMPDIR` never inherit the
  clone's Git discovery; ownership is bound to a random 128-bit `.coord-owner`
  symlink inside that directory matching the protected `.coord/bin/copilot-tmp`
  record in the clone, so routine `/tmp` cleaning can recreate an empty
  directory while nonempty replacements are refused and preserved across launch
  and uninstall. If Copilot's
  built-in file reader declines `action.md` or `protocol.md` outside `--add-dir`,
  `coord next --issue <n>` and `coord next --issue <n> --protocol` provide a
  read-only fallback without changing default `coord next` output. Manual mode
  keeps Copilot's default interactive prompts without issue grants or
  `COPILOT_BASH_PATH`.
- **Hook exclusivity & preflight:** Coord installs native Copilot hooks
  (`sessionStart`, `sessionEnd`, `userPromptSubmitted`, `preToolUse`,
  `postToolUse`, `agentStop`, `errorOccurred`, `permissionRequest`) into
  untracked `.github/copilot/settings.local.json` (ignored via
  `/.github/copilot/settings.local.json`). Because Copilot also loads
  `.claude/settings*.json`, `.github/copilot/settings.json`, and
  `.github/hooks/*.json`, `coord doctor`, `coord start`, `coord copilot-launch`,
  and `restoreTerminals()` fail closed if any conflicting/foreign hook,
  tampered enforcement wrapper/launcher/profile, or unavailable OS sandbox is
  detected.
- **Delivery, status & recovery:** Automatic sends wait for Copilot's idle,
  empty closed `❯` composer box and re-check the pane between typing and
  `Enter` (never sending `Escape`, never typing over owner drafts, trust
  dialogs, permission prompts, running turns, or unrecognized layouts; owner
  `n` / `/steer!` remain available). Plain `coord doctor` remains offline and
  checks missing `copilot`, missing/stale sign-in (ignoring `GH_TOKEN`/`GITHUB_TOKEN`,
  and warning when keychain metadata cannot be verified offline), hook
  conflicts, wrapper integrity, host sandbox support, and that kernel process
  identification (`sysctl` via `/usr/bin/perl` on macOS, procfs on Linux)
  returns matching command, process group, and start time both outside and
  inside Copilot's sandbox (without invoking setuid `ps`). Killing Copilot
  mid-action projects `gone` and `coord attach` relaunches it with the frozen
  model to finish the action.

#### Live verification record

| Host | Copilot CLI version | Containment & sandbox | Delivery & recovery | Notes |
| --- | --- | --- | --- | --- |
| Ubuntu 24.04 | `GitHub Copilot CLI 1.0.129.` | `bwrap` (`--ro-bind / /`) + `preToolUse` + `.coord/bin/git` verified in isolated tests | Pending live owner consensus run | `unshare --user` blocked by stock AppArmor (`restrict_unprivileged_userns=1`), so `bwrap` is used instead of Copilot's built-in MXC `--sandbox` |
| macOS | `GitHub Copilot CLI 1.0.129.` (signed-out & stub checks); signed-in `coord onboard` pending owner run | `/usr/bin/sandbox-exec` + `preToolUse` + `.coord/bin/git` + sandbox `sysctl` process identity + external `TMPDIR` verified in isolated tests | Pending live owner consensus run | Live signed-in `coord onboard` check (verifying live `models.list` payload and `mai-code-2` policy state) remains pending owner confirmation |

### Grok Build

Grok Build 2.x replaces the Cursor CLI participant. Install it, sign in once with
`grok login`, and select it as `grok`:

```bash
coord onboard /path/to/app --agents codex,claude,grok
```

`cursor` and `grok` name one participant. A workspace that already has a Cursor
clone keeps that id, clone, branch names and commit prefix, so its history stays
readable. Commands accept either name. Re-onboard to replace its launcher and
hooks. Coord keeps a launcher that you wrote or that Git tracks, but it
will not start Grok through it, because it cannot verify the sandbox. Move it
aside and run `coord install` to generate one. If both `<app>-cursor` and `<app>-grok` clones exist, move one aside first.

Set [`model` and `effort`](#starting-model-and-effort) on the Grok or retained
Cursor agent in the workspace `config.json`. An issue keeps both starting values.

Startup checks, the sandbox and its limits are described in
[coord-driver.md](coord-driver.md#checking-and-sandboxing-grok).

#### Live verification record

| Check | Result |
| --- | --- |
| Host | `grok 2.0.25 (d45bc0d81417, public 1.0.116) [unified]`, macOS, tmux 3.7b |
| `--sandbox enabled --add-dir <path>` (the old Cursor flags) | Grok exits at startup |
| Profile generated by coord, isolated home, local stub model | own completion, response and clone writes succeed; peer mailbox, peer responses and runtime root are denied |
| Generated Git guard, same session | `git status` is rejected before it runs; other commands run |
| Prompt replaces the gray suggestion and is submitted once | passed with the stub model |
| Text and Enter sent to a permission prompt | approves it, which is why coord checks the screen before each key |
| Keychain inside the sandbox | blocked; an exported `GH_TOKEN` is visible to the session |
| Signed-in consensus issue: join, completion marker, private ballot, push | **not run** |

The last row is an open acceptance item. Blocker: Grok was not signed in on the
test machine, so a session stops at the sign-in screen. After `grok login`, start a
disposable consensus issue and confirm that Grok joins, pushes its evidence, writes
its completion marker and submits a private ballot. Record the version and result
here, without tokens, account names or prompts.

### Agent editor modes

Install/onboard set Claude's clone-local `.claude/settings.local.json` to
`"editorMode": "normal"` when the owner has not already set a value there.
This overrides home vim settings without interfering with quota telemetry.
Uninstall removes this default only when coordination created it and it still
has that value; existing owner settings and later edits are preserved. Codex
launchers pass `-c tui.vim_mode_default=false` for that process. Reinstall to
refresh launchers and settings, then restart the agent panes to apply them.

Grok receives no vim or Escape keys, so its editor mode stays the owner's choice.
Antigravity has no vim mode.

Login or account prompts can still require owner input. Use the agent terminal
to answer them. If a terminal has exited or disappeared, `coord attach N`
recreates missing windows or restarts dead panes, including while the issue is
paused. This leaves holds and task delivery paused until the owner resumes.

Onboard is a preset over the same installer described below. It selects the
four standard agents and consensus profile, creates the agent wiring, runs
doctor, and returns doctor's class-specific non-zero status on any finding.
Only after doctor succeeds does it record `coord.ownerWorkspaceConfig` in the
product worktree's **local** Git config. It does not set the three agent-wiring
keys on that product. The locator is untracked and does not appear in a fresh
human clone.

Overrides kept on the simple command include `--coord-runtime`, `--clone-root`,
`--agents`, `--profile`, and `--no-terminal-profiles`. Use advanced install for policy declarations,
vendoring, tracked product changes, origin/base overrides, or dry runs.

### macOS Terminal profiles

Open Terminal before running `coord onboard` or `coord install`. On macOS, both
commands import missing profiles named by the workspace's `terminalProfile`
settings. New profiles use 18-point SF Mono, 80 columns and 70 rows, with a
different background for each agent. Existing profiles keep your settings.
Profiles belong to your macOS account and survive `coord uninstall`.

Use `--no-terminal-profiles` with either command to skip Terminal access for that
run, including the doctor check inside `coord onboard`. A later `coord doctor`
still checks for missing profiles. `coord install --dry-run` reads saved names
and lists planned imports.
Other platforms skip this step automatically.

To use your own profile, set the agent's `terminalProfile` in the workspace
`config.json` and rerun setup. If the name is missing, setup uses the matching
bundled profile or copies the first agent's colors for a shared custom name.
Setup replaces the old defaults Grass for Codex, Pro for Claude, Ocean for
Cursor and Red Sands for Antigravity with their current profiles. The old
Basic defaults on Grok, Muse, OpenCode and Copilot become `Grok 1`, `Muse 1`, `OpenCode 1` and `Copilot 1`. To keep the Basic
look on those agents, duplicate Basic in Terminal under another name and use
that name. Running issues keep their original settings.

macOS may ask for permission to control Terminal. Each import can briefly open
a window. Setup closes only a single new, one-tab window with the imported
profile. If setup warns about an ambiguous window, check it and close it
yourself. Terminal takes the profile name from the filename, so setup renames
its new `Coord Temporary Import` profile to your custom name. If that temporary
name is already in use, create the custom profile in Terminal yourself.

If Terminal is closed or permission is denied, setup still succeeds. Open
Terminal, check **System Settings → Privacy & Security → Automation** if needed,
and repeat the command. `coord doctor` warns about missing profiles without
changing its exit code. Saved settings can lag behind a recent import.

## Advanced install

```bash
coord install \
  --product /path/to/app \
  --coord-runtime /path/to/coord-runtime \
  --agents codex,claude,grok,antigravity,muse \
  --profile consensus
  # --write-product            # opt-in tracked product changes (additive only)
  # --vendor                   # copy hook bodies into agent clones instead of exec'ing them
  # --bootstrap-coordination   # pnpm install + pnpm build in the coordination install first
  # --clone-root <dir>         # default: the product's parent directory
  # --declare <file.json>      # declare verify / checks / critical paths explicitly
  # --no-terminal-profiles    # skip macOS Terminal profile setup
  # --dry-run
```

| Step | Default action |
| --- | --- |
| 0 | Optional bootstrap/build of the coordination install |
| 1 | Preflight and containment (product ⊄ coord-runtime, clone root ⊄ product, …) |
| 2 | Create missing `<product>-<agent>` clones from the product **origin** URL (not the local product worktree); adopt only a worktree of this product; fast-forward a clean one; **never reset one** |
| 3 | Write `start-<agent>.sh`; add the managed block to each clone's `.git/info/exclude` |
| 4 | Record `consensus.*`, `coord.installRoot`, `coord.cliEntry`, `coord.workspaceConfig` in each clone |
| 5 | Install fail-closed shims into each agent clone's `.git/hooks/` |
| 6 | Write the workspace config under `--coord-runtime` and import missing macOS Terminal profiles |
| 7 | Print explicit `coord doctor` / `coord manual` / `coord start` / `coord run` next steps — nothing is auto-started |

Not written by default: the product's `githooks/`, `.gitignore`, `package.json`,
`AGENTS.md`, or `scripts/setup_*`.

A second `coord install` with the same arguments makes no changes. `--dry-run`
prints what a run would do and touches nothing — including inside the clones.

Everything knowable is decided before any effect: agent ids are validated
against the coordinator's own schema, checked for duplicates, and checked for a
launcher; the workspace config is built and validated. A product whose checks
cannot be inferred is refused before a clone exists, not after.

**Adoption.** An existing directory at the clone path is adopted only when it is
the root of a git worktree whose `origin` is this product. Anything else is
refused rather than wired, because coordination would otherwise write identity,
policy, hooks, and a launcher into an unrelated repository.

**Syncing.** A clone that is clean and on the base branch is fast-forwarded, so a
reinstall does not leave an agent working from a stale baseline. A dirty or
diverged clone is reported and left exactly as it is; coordination never rewrites
a clone.

## Uninstall

```bash
coord uninstall --coord-runtime /path/to/coord-runtime --product /path/to/app
  # --delete-clones        # refuses a dirty clone unless --force
  # --force
  # --wipe-runtime
  # --delete-coordination  # only if this install recorded bootstrap ownership
  # --dry-run
```

To reuse a GitHub issue number without closing it (reset clones + delete origin
`issue-N/<agent>` and `*-final` branches + leftover tracking refs, keeping
`issue-N/coordinator-evidence` unless `--delete-evidence`, and keeping any
product-local issue branch that has owner commits or uncommitted work + local
issue runtime + tmux/Terminals):

```bash
coord wipe-issue N --product /path/to/app
  # --force             # discard dirty clone worktrees
  # --delete-evidence   # also remove issue-N/coordinator-evidence
  # --dry-run
```

To close owner Terminal windows and kill issue tmux sessions without wiping
runtime or branches:

```bash
coord detach N --product /path/to/app
```

For owner-driven work with no GitHub issue or coordinator artifacts, run
`coord manual` from the onboarded product (or pass `--product`). It creates or
repairs the workspace-scoped `coord-manual-<group>` agent UI and returns; repeat
launches reuse healthy panes and open only missing Terminal clients. Agents
follow owner chat on `<agent>/<name>` scratch branches, with all installed git
safety and verification rules still active. Automated and manual sessions may
not share one workspace; detach the active mode first. Close manual UI with:

```bash
coord detach manual --product /path/to/app
```

Re-open Terminal views afterward with `coord N` (recreates tmux/agents and
missing windows) or `coord attach N` while the coordinator is already running.

By default uninstall clears the agent-clone hook wiring, the managed exclude block, the
launchers, and the clone's coordination git config, restores any hook that was
displaced at install time, and deletes the workspace **config file**. It removes
the managed `.gitignore` block and the generated `AGENTS.md` from the product
**only if the install recorded writing them**, and it never touches unrelated
ignore lines or a human-authored `AGENTS.md`. A hook file edited after
installation is left in place and reported rather than deleted.

The same conservative rule applies to CLI lifecycle hooks. Uninstall removes
only entries carrying coordination's lifecycle marker. Other Codex, Claude,
Grok, Cursor, and Antigravity hooks remain in their original arrays/objects. If the
owner replaces the managed Antigravity status-line command after installation,
uninstall leaves that new command and its recovery metadata in place rather
than guessing what to restore.

### The completion mailbox

Agents publish a completion marker to `complete`: either a pushed commit SHA
(Git-mode actions) or `response <actionId>` (ballot response-mode). That file
does not live under the runtime directory. It lives in a sibling tree so the harness
can be granted the single directory it must write without also being granted
`cursors.json`, the journal, or another agent's `action.md`:

```text
/path/to/completes/<coord-runtime-name>[/<project>]/issue-<n>/<agent>/complete
```

Ballot responses live under the issue runtime at
`issue-<n>/agents/<agent>/responses/<actionId>.json`. The launcher grants that
directory when it exists, in addition to the mailbox drop. It never grants the
issue root, peer paths, or the accepted-response archive.

`completesRoot` defaults to `<parent-of-coord-runtime>/completes/<coord-runtime-name>`
for a flat install, with the project appended for a nested one, and is created by
`coord install`. Those segments are what keep two products sharing an outer root
— or two outer roots sharing a parent — from resolving the same
`issue-42/claude/complete`. Pass `--completes-root <path>` to `coord install` or `coord onboard` when
neither derived location suits the layout; the resolved absolute value is
written to the workspace config. It must be outside the runtime directory and outside
every agent clone, or install refuses it.

Install also records a claim file at the mailbox root naming the workspace whose
receipts live there. A second workspace pointed at the same root is refused with
the path of the workspace that already owns it, because sharing one mailbox
means sharing `issue-<n>/<agent>/complete` — the last agent to write wins and
each coordinator reads the other product's SHA as its own agent's intent. A
claim whose workspace config no longer exists is stale and is taken over
silently, so uninstalling a product releases its mailbox.

Install records the resolved root in each clone as `coord.completesRoot`. The
generated `start-<agent>.sh` combines it with `coord.workspaceConfig` and
`COORD_ISSUE` at launch and passes up to two directories to the harness
(`--add-dir`): the mailbox drop and the agent's response directory. Nothing
issue-specific is written into the launcher, which is why `githooks/post-merge`
can still regenerate it. A harness started outside an automated issue gets no
grant and says so on stdout.

Five scoping rules matter:

- By default only the workspace config is deleted; an empty nested workspace
  directory may also be removed. Issue snapshots and run state stay unless
  `--wipe-runtime` is explicit.
- `--wipe-runtime` removes this product's issue state and, when no other
  workspace still uses the outer runtime directory, deletes that folder and the
  workspace's completion mailbox too (e.g. `./coord-runtime` and
  `./completes/coord-runtime`). If nested siblings share the root, wipe stays
  scoped to this product's targets and keeps the outer directory and every
  mailbox—even with `--force`.
  Without force, a shared flat runtime is still refused as an extra confirmation
  boundary.
- Owner tmux/Terminal teardown is limited to issue identities under this
  workspace plus its exact `coord-manual-<group>` identity. Manual cleanup runs
  even with no `issue-*` directories. Uninstall must not kill another product's
  numeric or manual sessions.
- Every refusal — dirty clones, checkout ownership — is decided before anything
  is unwired, so a refused uninstall leaves the workspace byte-for-byte intact.
- `--delete-coordination` requires that this install *created* the coordination
  checkout. Running bootstrap commands inside a checkout you already had is not
  ownership of it, so the flag refuses.

## Hook delivery

- **Canonical bodies:** `coordination/githooks/**` in the install, and nowhere
  else.
- **Agent clones:** `.git/hooks/<name>` is a shim that execs
  `$(git config --local coord.installRoot)/githooks/<name>`.
- **Missing or unset install root on an agent clone:** commit and push are
  **blocked**, with the remediation command printed.
- **Human product clone:** no coordination shims, so nothing changes for it.
- **A hook the clone already had** is renamed to `<hook>.coord-original` and
  chained by the shim, which runs coordination's body first and the original
  after. Uninstall puts it back. Adding coordination's gates never removes the
  product's own.
- **Identity resolution keys on coordination wiring**, not on the hooks' mere
  presence. A clone carrying `coord.installRoot`, `coord.cliEntry`,
  `coord.workspaceConfig`, or a hook manifest is an agent clone, so a missing or
  malformed `consensus.agentId` there **blocks**. Without any of that wiring the
  hooks pass through, which is what keeps a human clone usable.

`core.hooksPath` is deliberately unused. When it points at a directory that does
not exist, git runs no hooks and reports nothing — every gate silently off, with
successful commits and pushes as the only evidence. `.git/hooks/` is git's
default path and cannot be clobbered by a pull. An install that finds `core.hooksPath`
set (a clone migrating off the old tracked-`githooks/` layout) unsets it, so the
shims it just wrote are the hooks git actually runs.

`--vendor` copies the bodies into the clone's `.git/hooks/` instead, for a clone
that must run them without resolving `coord.installRoot`. The manifest stamps
the source commit, and `coord doctor` reports copies that fell behind the
install. There is no configuration in which both delivery modes are live and no
fallback between them: exactly one copy is authoritative.

`--vendor` is not a way to make a product's default branch work for outside
contributors. Outside humans should use a normal product clone with no
coordination hooks at all.

`--write-product --vendor` is the one path that puts hook bodies into a tracked
tree, and it is additive: it refuses to replace a hook the product already
maintains. The bodies it writes stay harmless to humans for the reason above —
they resolve identity from coordination wiring a human clone does not have — so
a developer who enables the committed hooks out of curiosity gets a
pass-through, not a blocked repository. There is a test for exactly that.

### Agent CLI lifecycle hooks

Git hooks enforce repository policy; CLI lifecycle hooks answer a different
question: whether an action was merely typed, accepted, queued, working, or
stopped. `coord install` adds a marked command entry to each agent clone's
local vendor configuration:

```text
<codex-clone>/.codex/hooks.json
<claude-clone>/.claude/settings.local.json
<grok-clone>/.grok/hooks/coord.json
<antigravity-clone>/.agents/hooks.json
```

Existing documents and unrelated hook entries are merged, never replaced.
Invalid JSON and a third-party Antigravity hook already using coordination's
reserved name are refused. Reinstall repairs only marked entries; uninstall
removes only those entries. These clone-local directories are already excluded
from agent Git status and are never copied into a fresh human clone.

The Grok file holds only the Git guard; Grok reports no turn, token or usage
events to coord. Installing it removes the entries an earlier coord added to
`.cursor/hooks.json`, because Grok loads that file too.

The commands pipe vendor JSON to the internal, fail-open `coord agent-event`
bridge. The callback validates the clone's `consensus.agentId` and
`coord.workspaceConfig`, the issue inherited from the tmux session, the runtime
roster, and the action path/UUID/digest before updating owner runtime. Hook
failures are diagnostic and do not block a prompt or prevent a CLI from
stopping.

Antigravity exposes `pending_input_count`, `agent_state`, and background task
count only through its user-global status line. Install therefore writes a
marked multiplexer under `~/.gemini/antigravity-cli/`: it forwards the payload
to `coord agent-event` asynchronously, then invokes the owner's previous
status-line command with the same payload and returns that command's display
output. With no previous command it prints a small `coord lifecycle` label.
The receiver routes the official payload's workspace `cwd` through clone-local
configuration; if the hook environment has no issue number, exactly one active
issue containing that agent may supply it, while an ambiguous match is ignored.
The previous setting is kept in coordinator-owned recovery metadata and
restored on uninstall only while the managed command is still selected.

Restart Codex/Claude after install if their current session predates the hook
file. Codex may also require reviewing the new project hook in `/hooks`.
`coord status` reports `degraded` when an injected action receives no lifecycle
observation, and the run loop prints the corresponding CLI-restart remedy on
normal output once per degradation; `coord doctor` reports missing or modified
static hook wiring. A custom agent id with nudge delivery is also a doctor
finding until it has a supported lifecycle-vendor mapping; use pull delivery
rather than promising hook-gated reinjection for an uninstrumented CLI.

## What runs, and whose it is

Coordination adds no tests to the product. It runs what the product declares, at
three tiers that are easy to conflate:

| Tier | Whose | Where | On failure |
| --- | --- | --- | --- |
| 1 | coordination's own | the coordination repo | blocks coordination development |
| 2 | product-declared `verify` | the agent's clone, via its hooks | blocks that agent's commit or push |
| 3 | product-declared `checks` | a throwaway worktree at the exact approved commit | blocks pull-request creation |

Tiers 2 and 3 run the product's own suite and answer different questions. Tier 2
is fast feedback in a dirty worktree; tier 3 is hermetic and is what gates
publication. The journal records which tier failed.

### Product languages

The driver needs Node 26 and pnpm 12; the product may use any toolchain.
Discovery reads the local tree without running build tools, project scripts,
package installation, or CI workflows. It lists suggestions with their source
files. Existing test directories are context, not commands. Generated config is
saved outside the product, at the printed absolute runtime config path (including
shared-runtime layouts).

| Source | Suggested command or sequence |
| --- | --- |
| `scripts/check*.sh`, `scripts/test*.sh`, Bash or Python equivalents | Run the existing script with its interpreter |
| `package.json` | Existing check/test script, or a build-only script; manager follows the lockfile |
| `Makefile` | Existing test, check, or all target |
| `Cargo.toml`, `go.mod` | Cargo tests; Go build then tests |
| Python test sources or pytest configuration | `pytest -q` |
| Flutter SDK dependency in `pubspec.yaml` | Analyze; also test when test sources exist |
| `Package.swift` | `swift build`; also `swift test` when a test target is declared |
| `CMakePresets.json` | Configure, build, and associated test presets in order |
| Shared Xcode schemes | `xcodebuild` against the selected project/workspace and scheme |

CMake includes and inheritance are resolved from files inside the project.
CTest commands include `--output-on-failure --no-tests=error`; a fresh worktree
configures and builds before testing. Incomplete or conditional preset chains
need an explicit command. Xcode choices identify the project/workspace, scheme,
and configured test action. Onboarding asks for an unresolved configuration or
destination; it never chooses a device, signing identity, or build directory.
Shared schemes without a test action are build-only choices. A custom project
script can supply more complex native setup.

Choose an existing suggestion, enter an ordered command list, or choose
**Continue without automated checks for now**. For a nonempty list the timing
choices are **Before each agent commit**, **Before opening a pull request**, and
**Both**. These map to `verify.precommit`, `checks`, or both; they do not create a
push requirement. Empty lists skip the timing question. Commands are stored as
argv arrays: quoted spaces remain one argument, and no implicit shell expansion
occurs. Put pipelines in a project script or explicitly name a shell.

A noninteractive run gives explicit declaration fields priority over saved
settings and otherwise accepts only one fully resolved suggestion. Multiple
build systems or unresolved native parameters require interactive onboarding or
`--declare <file.json>`. A first-time tree without a recognized command is saved
with empty lists and the message `Automated checks skipped: none configured.`
Malformed metadata/configuration is an error, not an empty result.

Re-onboarding offers to keep or change the saved project settings. Replacing
build commands resets accepted additions and the advanced check overrides
shown in the preview. Editing just the install preserves those settings.
Cancellation leaves the settings unchanged. Active issues retain their frozen
checks. Doctor checks executable availability. Build and test commands run at
their configured gates.

### Product dependencies

During `coord onboard`, review the proposed command and folder. Package scripts
run with your privileges in each selected clone and in fresh verification
worktrees. Approval persists across future changes to the lockfile. Choose
**Do not install dependencies** to manage them yourself. Use **Change settings**
to enable, replace or revoke an earlier choice.

Coord reads files at the Git worktree root without starting a package manager.
Even when you pass a subdirectory or a symlink to the checkout, the install
folder is relative to that root.

| Project evidence | Suggested command |
| --- | --- |
| `pnpm-lock.yaml` | `pnpm install --frozen-lockfile` |
| `package-lock.json` | `npm ci` |
| `yarn.lock` with Yarn 1 evidence | `yarn install --frozen-lockfile` |
| `yarn.lock` with modern Yarn evidence | `yarn install --immutable` |
| `uv.lock` | `uv sync --locked` |
| Flutter SDK in `pubspec.yaml` | `flutter pub get` |

Yarn detection uses the package manager pin, `.yarnrc.yml` and lockfile
markers. With missing or conflicting evidence, or a nested project, enter the
command and repository-relative folder yourself or decline. Cargo and Go
normally fetch dependencies during builds.

For noninteractive use, pass a JSON file with `--declare`. This example
approves a root install.

```json
{"dependencyInstall":{"argv":["pnpm","install","--frozen-lockfile"],"cwd":"."}}
```

For a project in a subfolder, this example also names an output to watch
relative to that folder. Keep custom outputs ignored by the product.

```json
{"dependencyInstall":{"argv":["./setup"],"cwd":"client","outputPath":"vendor"}}
```

Paths must stay inside the checkout without passing through symlinks.
Omitted `cwd` means the root. Arguments are literal. Supply
`{"dependencyInstall":null}` to decline. Omitting this field keeps the
saved decision for the same origin. Without approval, noninteractive setup
reports the skip. Declaring a final check alone never approves a clone install.

Onboarding installs after saving settings. Fresh issue starts check each
selected clone after checkout. Coord uses the project's `.nvmrc` with a
repository-root fallback. Install the required Node version beforehand.
A private receipt records a clean success, the approved settings, Node
version, project manifests, locks and observed outputs. Unchanged clones
skip installation. Removing an observed dependency directory, Yarn PnP
loader, virtual environment or Flutter package configuration triggers a
refresh. A successful install can have no outputs. Without an indicator,
coord cannot detect the loss of a custom dependency tree.

A fresh verification worktree runs the approved install before other product
final checks unless the list is empty or already declares an install.
This includes checks activated from earlier issues. If an amendment adds
the first check during an issue, coord uses the install approved at issue
start. Local hooks keep their existing commands.

When the workspace is idle, `coord doctor` checks the approved install
folder, executable and Node version even if there are no final checks.
If an install fails, read the clone name and output tail, resolve the cause
and repeat onboarding or the failed start. Save pending tracked edits first.
Installers that change tracked files fail even if the command exits
successfully. Inspect any reported recovery problem before retrying.
Uninstall removes the private receipt and managed excludes from retained
clones and leaves dependencies in place.

### Checks introduced during an issue

An implementation-ready or revision-ready signal may include `checkProposal`:

```json
{
  "implementationCommitSha": "<the signal's product pin>",
  "commands": [{ "name": "native-regression", "argv": ["sh", "scripts/check.sh"] }],
  "entryPointPaths": ["scripts/check.sh"],
  "description": "Run the new native regression suite"
}
```

Use ordinary tracked entry point files (including the manifest when a new
command is added to an existing manifest). The proposal is bound and exported
with the submitted code for normal implementation comparison and revision
review. It may add commands, never remove existing obligations. Omission in a
later revision carries a proposal forward; an explicit replacement for the same
entry point paths can correct it before adoption. No separate approval stage or
early mandatory full suite is introduced.

After the normal code decision authorizes the pin, coord records an additive
issue amendment alongside the immutable start snapshot. It runs the effective
commands in a fresh worktree before publication and binds results and receipts
to the effective policy and code. A failed check blocks publication. Saving the
accepted addition is also required before publication; a failed save remains
retryable on restart rather than losing the obligation.

Accepted additions are saved conditionally for future issues. An unmerged script
or a new command in an existing manifest does not become a missing-command gate
on older starting code. Activation requires ancestry from an accepted/witnessed
pin, or matching approved entry point contents (including squash merges).
Once witnessed, later descendants retain the obligation. Removed active entry
points produce an error. If a squash merge also changes entry point contents
before activation, the addition stays pending with guidance to review/change
settings through `coord onboard`; pathname existence alone is insufficient.

To customize the defaults, save a declaration outside the product's tracked
tree. The resulting settings persist for reinstalls. For example, a Python project that already
uses Ruff can declare it explicitly, adjusting commands and paths to its layout:

```json
{
  "toolchain": "python",
  "verify": {
    "precommit": [{ "name": "lint", "argv": ["ruff", "check", "."] }],
    "prepush": [{ "name": "test", "argv": ["pytest", "-q"] }]
  },
  "checks": [{ "name": "test", "argv": ["pytest", "-q"] }],
  "workflowCriticalPrefixes": ["src/", "tests/"],
  "workflowCriticalFiles": ["pyproject.toml", "uv.lock"]
}
```

```sh
coord install --product /path/to/app --coord-runtime /path/to/coord-runtime \
  --agents codex --profile solo --declare /path/to/declaration.json
coord doctor --coord-runtime /path/to/coord-runtime --product /path/to/app
```

Alternatively, use `coord onboard /path/to/app --declare /path/to/declaration.json`.
For this override, install Ruff/pytest and expose
them on the PATH inherited by the agents and coordinator (including any virtual
environment); doctor reports a `toolchain` finding when an `argv[0]` cannot be
resolved. The same requirement applies to Go/Cargo and every declared tool.
Arguments are passed directly, not interpreted as shell syntax.

`config.product.example.json` illustrates a **full generated Go workspace
config**, not a file accepted by `--declare`: identity, agent roots and the
installation stamp are generated by install and are forbidden in declarations.
Reuse only its policy fields when writing a declaration. Its absolute example
paths are placeholders to replace, not shell variables or real install stamps.

### Declaring verification

```jsonc
"verify": {
  "precommit": [{ "name": "vet",  "argv": ["go", "vet", "./..."] }],
  "prepush":   [{ "name": "test", "argv": ["go", "test", "./..."] }]
}
```

- No hook branches on `package.json`, a lockfile, or a script name. A project
  whose checks are `make test` or a bare binary is verified exactly like a pnpm
  one.
- **An absent `verify` blocks**, with the fix printed. Opting out must be
  explicit: `"verify": { "precommit": [], "prepush": [] }`. This applies only
  where coordination hooks are installed — that is, agent clones. A human clone
  has no coordination hooks and is unaffected whether or not `verify` exists.
- Onboarding can save empty local and final lists explicitly. A first-time
  noninteractive run without a recognized command announces that decision.
- `coord doctor` fails when a declared `argv[0]` is not on PATH, at install time
  rather than at an agent's first commit.

`coord install` proposes a `verify` / `checks` / critical-path set from the
product's obvious ecosystem (cargo, go, pnpm/npm/yarn, make, Python, or Flutter) and writes it into
the config for review. That detection happens once, in the installer, and is
recorded. Hooks never sniff.

### Scoping verification

```jsonc
"workflowCriticalPrefixes": ["cmd/", "internal/", "pkg/"],
"workflowCriticalFiles": ["go.mod", "go.sum"]
```

Critical paths always retain product checks, even if also listed as documentation.
Unknown paths and indeterminate diffs run product checks too: critical-path lists
are no longer an implicit exemption for every other path.

Install/onboard propose an exact documentation allowlist from tracked `.md`
files at the repository root or beneath `docs/`. Agent instructions (`AGENTS.md`,
`CLAUDE.md`, `GEMINI.md`, `SKILL.md`), executable files, symlinks and proposed
critical paths are excluded. The instruction-name exclusion applies at every
depth: `docs/AGENTS.md` can govern agent work within `docs/`, and a `SKILL.md`
can supply agent behavior. Their location and extension alone do not establish
that they are prose. Templates outside those locations are not included.
With no eligible files there is no proposed profile. This default has empty
precommit, prepush and final check lists, so changes confined to these recorded
paths skip code checks. Newly added docs need a new proposal or explicit
declaration; mixed and unknown changes keep product checks.

An owner can explicitly exempt a reviewed reference document whose name matches
an instruction file. For example, if `docs/AGENTS.md` and `docs/SKILL.md` are
reference material in your product, a declaration passed to
`coord onboard <product> --declare <file>` can contain:

```json
{
  "documentation": {
    "paths": ["README.md", "docs/guide.md", "docs/AGENTS.md", "docs/SKILL.md"],
    "verify": { "precommit": [], "prepush": [] },
    "checks": []
  }
}
```

Changes confined to those exact paths then skip precommit, prepush and final
code checks. This declaration replaces the proposal, so include all intended
documentation paths. Workflow-critical paths still retain product checks.

Products whose tests read documentation should declare those checks, for example:

```json
"documentation": {
  "paths": ["README.md", "docs/guide.md", "docs/diagram.png"],
  "verify": {
    "precommit": [{ "name": "docs", "argv": ["pnpm", "check:docs"] }],
    "prepush": [{ "name": "docs", "argv": ["pnpm", "check:docs"] }]
  },
  "checks": [
    { "name": "install", "argv": ["pnpm", "install", "--frozen-lockfile"] },
    { "name": "docs", "argv": ["pnpm", "check:docs"] }
  ]
}
```

Hooks and finalization never infer a profile from an extension: they use the
recorded exact paths. Executable templates such as
`templates/product/AGENTS.protocol.md` are product behavior.
The example config declares this repository's small `pnpm check:docs` profile,
which retains README/docs content and verification-instruction assertions without
running onboarding or the full suite. Review and install the declaration to opt
in; updating the example does not change an existing runtime's config.

The shared selector inspects only the staged index at commit time (unstaged edits
do not count), every actual outgoing ref range at push time, and the frozen issue
baseline through the approved product pin at finalization. Both rename paths are
included, and NUL-delimited paths preserve tabs/newlines. First pushes compare to
the merge base with the configured remote/base; missing history fails closed.
Deleting evidence in the last commit cannot hide earlier product changes.
Finalization and active-issue hooks use the documentation profile, critical paths
and check commands snapshotted at issue start. Ordinary workspace changes apply
to new issues. Manual branches use the current saved workspace policy.

Coordination-only changes under `.plans/`, `.signals/`, `.code-reviews/`,
`.amendments/`, and `.escalations/` launch no product suite. Identity, branch,
commit-message, no-rewrite, artifact, and pin gates remain intact. The same
classification applies on manual agent scratch branches. Mixed docs/product
changes use product checks; without a docs profile even a README uses them.

Agents validate evidence format rather than manually running a product suite to
publish a plan or review. Hooks run whatever local checks the workspace declares,
possibly none. In automated issues, implementers and revisers run each test file
the issue adds or changes, in full, but not the full suite. Agents comparing or
voting on implementations read the code and tests. They do not run the
implementations' test files or suites, including their own, but may run small
checks they write themselves. Only when an issue is about the tests themselves
may its approved plan explicitly ask for a wider run.
Coordinator-owned final checks are not results an agent should claim to have run.
Response-mode ballots continue to avoid commits and pushes entirely.

### Coordinator verification mode

`verification` is an opt-in declaration. Absent, or `"mode": "local"`, keeps the
behavior above. `"mode": "coordinator"` moves the mandatory suites of automated
runs into coord (see `config.example.json`):

```jsonc
"verification": {
  "mode": "coordinator",
  "coordinated": { "precommit": [/* cheap checks */], "prepush": [] },
  "candidate": {
    "checks": [/* run at every implementation/revision pin */],
    "covers": { "prefixes": ["src/", "test/"], "files": [] },
    "rules": [
      { "prefixes": ["githooks/"], "add": ["test:e2e"] },
      { "files": ["package.json", "pnpm-lock.yaml"], "add": "all" }
    ]
  },
  "maxConcurrentExpensive": 1
}
```

- **Binding.** Hooks use `coordinated` only when the committed branch, or the
  single pushed branch, is this agent's `issue-<n>/<agent>` branch and that
  issue's `start.json` freezes coordinator mode for this clone, and the run is
  neither completed nor abandoned with the agent still on its active roster.
  Manual branches, multi-ref pushes, detached HEAD and missing, unreadable or
  mismatched runtime state all run the local `verify` lists and print why. An
  absent runtime never means "skip". Integrity gates are unchanged.
- **Candidate selection.** Coord classifies the frozen baseline through the
  submitted product pin with the shared classifier. Evidence-only changes run
  nothing; allowlisted documentation runs the docs checks. Product changes run
  `candidate.checks`, plus the final `checks` that matching rules name. A rule
  adding `"all"`, a path outside `covers` and every rule, an undecodable name,
  or missing history runs the full `checks`. Both rename paths count.
- **Names.** A check name identifies one command: a candidate check sharing a
  name with a final check must have the same `argv`, and rules may only add
  declared final checks.
- **Caching.** A command with `cache` may be satisfied by a coordinator receipt
  for equivalent inputs. `inputs: "tree"` keys on the pin's tree;
  `"tree-excluding-evidence"` ignores only coordination evidence paths and is
  appropriate only for commands that never read them. `probes` (argv run in the
  worktree, for example `["node", "--version"]`) and `env` (names whose value
  digests are keyed) declare toolchain and environment inputs; `dependencies`
  (worktree paths such as `node_modules/.pnpm`) declare untracked
  inputs, hashed when the command runs and re-checked afterwards. File bytes and
  link targets are hashed with the worktree's own path normalized out (package
  shims embed it); links are recorded, not followed, and must resolve inside the
  declared paths. Declare everything a command can execute or import (for pnpm,
  all of `node_modules`, including `.bin` shims and top-level links) and list
  tool state that changes on every install or run in `dependencyExcludes` (the
  example excludes `.modules.yaml`, `.pnpm-workspace-state-v1.json`, `.vite`
  and `.vite-temp`); otherwise leave the command uncached. Never cache a
  command that reads Git history, commit identity, external services or
  undeclared environment; setup commands such as `install` and `build` stay
  uncached so they always run.
- **Retries.** `retry` (0–2) re-runs a failed command for diagnosis only. The
  original failure remains the outcome.
- **Tracked files.** A command that leaves tracked files different from the pin
  fails the gate, even with exit 0, so every later command, receipt and result
  describes the pin's own bytes.
- **Expensive commands.** `expensive` commands share `maxConcurrentExpensive`
  slots across every issue runner in the workspace.

The policy and its digest are frozen into `start.json`, so changing the
declaration affects only issues started afterwards. Switch modes between
issues.

Onboarding does not guess `verification` or command caches: script names cannot
prove which environment, services or Git data a command reads. To adopt this
repository's reviewed policy, copy the policy fields from `config.example.json`
(including ordered setup/check commands, `verify`, `verification` and
`documentation`) into a declaration and run `coord onboard <product> --declare
<file>`. Do not pass the whole generated workspace config as a declaration.
For fresh verification worktrees, use the approved dependency install or
declare your own setup command before checks. Keep setup and builds uncached.

Receipts live under the workspace runtime's `verification/receipts/` directory,
shared across its agents and issues. Reuse still requires equivalent command,
policy, tree, toolchain, environment and dependency identities. Candidate and
final checks should share names and argv for the same work; a single aggregate
`pnpm run check` is not interchangeable with its component checks. Passing the
declaration on later onboard/install runs preserves the chosen policy; it does
not change a running issue's frozen policy.

The unit suite (`test:fast`) excludes the filesystem/process suites now in
`test:system`. `pnpm check:fast` runs both, so existing local `verify` lists
that name it keep their full coverage; the example's coordinated pre-commit
list names `lint`, `typecheck` and `test:fast` directly to stay cheap while coord
owns the system suites.

## Workspace layouts and issue input

A fresh single-product runtime is flat:

```text
<coord-runtime>/
  config.json
  mirror.git/
  issue-42/
    github-issue.json
    start.json
    ...
```

If a different flat product already occupies that root, the next product uses
`<coord-runtime>/workspaces/<project>/`. Its config, mirror, issue directories,
and tmux namespace all stay inside that workspace, so the same issue number in
two repositories cannot collide. Flat resolution wins for a matching product;
existing nested installs remain supported by onboard/install, start, doctor,
and uninstall. The first flat product is never moved or overwritten merely
because a second product is added. Outer `issue-N` or `mirror.git` left by a
config-only flat uninstall also occupies the flat slot, so another product
cannot inherit the old control plane.

At every new start, coordination reads the requested issue with `gh issue view
--repo <owner/repo>` derived from the configured origin. The canonical
`github-issue.json` snapshot is mandatory digest material together with the
exact config bytes. `digestPaths` is only a list of optional additional,
config-relative inputs and may be empty. `contextPaths` is deliberately excluded
from digest material: those files are advisory reading named in every action,
not authority over a run, and folding them in would make correcting a stale
context note invalidate every artifact already published for the issue. The owner does **not** write a plan
before start. After launch, each agent creates `.plans/issue-<n>/plan.md` on its
own issue branch as R2 evidence. Coordination checks that clone out on
`issue-N/<agent>` at the issue baseline before JOIN.

## Doctor

```bash
coord doctor --coord-runtime /path/to/coord-runtime --product /path/to/app
```

Each class of drift has its own exit code, so a script can act on the answer.
The process exits with the lowest code among the findings and prints all of
them, since a missing install root usually explains the hook findings under it.

What doctor compares hooks against is the **canonical source in the install**,
never the manifest in the clone. That manifest sits in an agent's own working
copy, so it is evidence to be checked rather than the authority — an agent that
rewrote a hook and restamped its digest would otherwise be certified healthy,
by the tool built to catch exactly that. For the same reason the stamp records a
digest of the hook bodies, shim, and launcher template, so an uncommitted edit
in the install root is reported even though the commit has not moved.

| Code | Class | Meaning |
| --- | --- | --- |
| 10 | `installRoot` | install root, CLI entry, or per-clone `coord.*` config missing |
| 11 | `hooks` | hooks absent, unmanaged, missing, edited, non-executable, shadowed, or described by an invalid manifest |
| 12 | `vendorStamp` | vendored copies are behind the install |
| 13 | `launcher` | `start-<agent>.sh` missing or not executable |
| 14 | `identity` | `consensus.agentId` missing, malformed, or crossed with another clone |
| 15 | `startCompatibility` | the config is one `coord start` would refuse |
| 16 | `toolchain` | a declared `argv[0]` is not on PATH |
| 17 | `installDrift` | the install root moved, its canonical hook bytes changed without a commit, or a clone points elsewhere |
| 18 | `verifyUndeclared` | no `verify` declared, so every agent commit would block |
| 19 | `cloneMissing` | an agent clone is absent, or is no longer a git worktree |
| 20 | `lifecycleHooks` | vendor lifecycle hooks are missing or differ from their managed definitions |

## Transient evidence on agent branches

While an issue is in flight, agent branches carry `.plans/issue-<n>/`,
`.signals/issue-<n>/`, and `.code-reviews/issue-<n>/`. They are the protocol's
evidence: agents publish artifacts at exact commits and the coordinator reads
blobs at those SHAs, so they must be committed and pushed.

They are transient by design. R7 finalization is deletion-only cleanup of
exactly those prefixes, enforced by `verifyFinalization`, which rejects any
change that is not a deletion under the current issue's coordination paths. A
maintainer on the base branch never sees them, and a merge-ready pull request
contains none of them.

## Migrating off `scripts/setup_*.sh`

The setup scripts no longer create clones, write launchers, write ignore rules,
or wire hooks; `coord install` owns all of that, sharing the driver's own
containment logic and covered by `pnpm check`. What remains in them is
vendor-specific harness configuration, and they now refuse to run it against a
clone the installer has not wired.

A clone that still has `core.hooksPath=githooks` from the old layout is migrated
by the next `coord install`, which unsets it.
