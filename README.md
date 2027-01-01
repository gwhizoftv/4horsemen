<p align="center">
  <img src="docs/images/new-coord-banner.png" width="100%" alt="Four Horsemen: four coding agents collaborating around a shared software project">
</p>

# Four Horsemen

**Multi-agent CLI/LLM consensus engine and workflow driver for autonomous software development.**

Four Horsemen (`4horsemen`) run by using its `coord` command, short for coordinator.

![Claude Code](https://img.shields.io/badge/agent-Claude_Code-d97757) ![Codex](https://img.shields.io/badge/agent-Codex-10a37f) ![Grok Build](https://img.shields.io/badge/agent-Grok_Build-555555) ![Antigravity](https://img.shields.io/badge/agent-Antigravity-4285f4) [![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Instead of trusting a single model with a change, give a team of coding agents
the same GitHub issue. Four Horsemen runs Claude Code, Codex, Grok Build, Antigravity
and Meta's Muse Code in separate Git clones, coordinates their plans, plan reviews, competitive implementations and peer code reviews, and verifies
the exact commits they submit before publishing a pull request. You choose the
agents, the project's checks, and when to intervene.

## How it works

<p align="center">
  <img src="docs/images/coord-workflow.jpg" width="100%" alt="Workflow overview: a GitHub issue enters independent planning, plan review and voting, implementation, peer code review and revision, then toolchain verification and pull request publication">
</p>

The artwork is an overview; the default **consensus** profile works as follows:

1. **Start with an issue.** `coord N` snapshots the issue's title and body from
   the product's GitHub origin and launches the configured agents.
2. **Plan independently.** Each agent proposes a plan, reviews its peers'
   plans, and votes on the design to implement. The winning author revises the
   plan against the feedback until every active agent approves it or the owner must intervene.
3. **Implement and compare.** Every active agent implements the selected plan
   in its own clone. Peers review the implementations and ballot on a choice.
4. **Revise toward agreement.** One selected reviser addresses the feedback;
   peers ballot on the revision, for up to three rounds. Earlier escalations
   require an owner decision. The third revision concludes after its ballots
   are published: objecting agents file linked follow-up issues, then that exact
   revision goes on.
5. **Review it with fresh eyes.** An agent that did not write the final change,
   Antigravity by default, restarts its CLI and reviews the whole change in a
   new session. The author fixes or answers every finding, for up to three reviews.
6. **Verify the result.** Finalization removes current-issue coordination
   artifacts and runs every configured check on a clean detached worktree at
   the exact cleanup commit. A failed check blocks PR publication.
7. **Publish a pull request.** The default `coord-open-unmerged` policy opens
   an unmerged draft for owner review. The explicit `coord-merged` policy can
   mark it ready and merge it, unless a review point is still disputed or the
   last fix was not reviewed. A comment records every review and answer.

Use **solo** for one agent, **reviewed** for peer plan selection followed by one
implementer, or **consensus** for the full review loop. See
[workflow profiles](docs/coord-driver.md#profiles) for details.

## Why Four Horsemen

- **Review before and after coding.** In consensus mode, peers challenge both
  design plans and concrete implementations.
- **Independent perspectives.** Multiple coding agents propose and compare
  solutions instead of relying on a single model's self-review.
- **Keep your working tree yours.** Default onboarding leaves the product's
  tracked files untouched. Agents use sibling clones; runtime state stays
  outside them. Other developers need no coordination hooks or tooling.
- **Verify more than a completion claim.** Origin-backed commit evidence and
  your project's configured tests and linters gate progress and publication.
- **Stay in control.** Inspect status, pause or resume, reopen agent windows,
  queue steering guidance, and recover holds through the
  [owner controls](docs/coord-driver.md#owner-controls).

Separate clones keep agent work out of your checkout; they are not a universal
security sandbox. Peer agreement and passing checks still need your judgment.

## Requirements

- **Git, Bash, Node 26 or newer, and pnpm 12** to install and run the driver.
- **GitHub CLI (`gh`)**, authenticated for your product's issue and PR operations.
- **tmux** for agent sessions.
- **Your chosen coding-agent harnesses**, installed and authenticated.
- **Your product's tools**, including the package manager and any Node version pinned in `.nvmrc`.

The driver uses Node and pnpm regardless of your product's language. Public
bootstrap works without GitHub authentication.
See the [toolchain upgrade guide](docs/setup-workspace.md#toolchain-versions-and-upgrades)
for the selected patch versions, installation steps, and deferred major updates.

## Quick start

Install once per machine, onboard once per product, then run an issue whenever
you have work to delegate. Your product must have a GitHub `origin` remote.

### 1. Install

```sh
curl -fsSL https://raw.githubusercontent.com/gwhizoftv/4horsemen/main/scripts/bootstrap.sh | sh
```

If Homebrew is on PATH, bootstrap offers to install missing tools. It asks
separately for Git, Bash and pnpm as a group, for `gh` and tmux, and for Node
if needed. Review each command and type `y` to run it. Without Homebrew or a
terminal, install missing tools manually. You can build without `gh` and tmux
and add them before onboarding. Install your agent and product tools yourself.

Bootstrap installs under `~/.local/share/coordination` and links `~/.local/bin/coord`.
Add `~/.local/bin` to your PATH if prompted. To inspect the script first or
install from a private fork, see [bootstrap options](docs/setup-workspace.md#bootstrap-once).

### 2. Onboard your repository

```sh
coord onboard /path/to/app
```

The default is all five agents (Codex, Claude, Grok, Antigravity and Muse)
and your own clone. The first listed agent is the one `--profile solo` runs.
Onboarding creates the agent clones, proposes checks for the product, and runs
`coord doctor`. Install all five harnesses, or name exactly the agents you have
with `--agents` (including opt-in participants such as `opencode` and
[GitHub Copilot CLI (`copilot`)](docs/setup-workspace.md#github-copilot-cli)); this is a one-agent start:

```sh
coord onboard /path/to/app --agents codex --profile solo
```

You can also set optional starting `agents[].model` and `agents[].effort` per
agent in the workspace runtime `config.json` (preserved on reinstall and frozen
per issue); see [starting model and effort](docs/setup-workspace.md#starting-model-and-effort).

To run workspaces under different GitHub accounts at the same time, select one
account per workspace. Onboarding asks once in a terminal, or pass it:

```sh
gh auth login                      # once per account; coord reads gh's saved credentials
coord onboard /path/to/app --github-account my-login
coord auth status                  # account, repository access, clone wiring
coord auth login                   # sign in again when a token expires or is revoked
```

Coord stores the selected account and its public GitHub login and numeric ID.
Onboarding sets the agent clones' Git author to that login and
`<id>+<login>@users.noreply.github.com`. Coordinator-created worktrees use
the same identity. New issues retain their verified worktree author if the
workspace later switches accounts. Re-run `coord onboard /path/to/app` to
repair an existing installation using its saved account. Each run reads that
account's token from gh (`gh auth token --user`) for coordinator git and gh, the agent clones and the
agent terminals, without `gh auth switch`. The origin must be
`https://[login@]github.com/<owner>/<repository>`. When the credential is
unavailable, coord stops with `Run: coord auth login` instead of using another
account. Without a selection, ambient gh and git credentials apply as before.

### 3. Run a GitHub issue

```sh
cd /path/to/app
gh issue create --title "Describe the work" --body "Acceptance criteria…"
coord 42
```

Replace `42` with the issue number just created, or use an existing issue and
skip `gh issue create`. No owner-authored plan file is needed. Keep the
coordinator running while the agents work; press `?` for interactive help.

For work assigned directly in agent chats without an issue, use
[`coord manual`](docs/coord-driver.md#owner-driven-manual-lifecycle).
[Explicit start/run commands](docs/coord-driver.md#starting-and-running) and
[hold recovery](docs/coord-driver.md#delivery-safety-and-unknown-holds) are in the
operator guide; stopping the coordinator does not stop its agent harnesses.

## Build and test settings

`coord onboard` inspects existing project scripts, package commands, Make targets,
CMake presets, shared Xcode schemes and Swift packages without running project
code. It shows the source of each suggestion and lets you choose commands, enter
another ordered command list, or continue without automated checks. Multiple
build systems remain separate choices. Test source files provide context; they
are not executable commands.

Dependency installation is a separate choice. Review the exact command and
folder before approving it. Package scripts can run with your privileges.
You can enter a custom command for a subfolder or decline installation.
Coord remembers your answer for this repository, prepares each agent clone,
and refreshes stale installs at fresh issue start. Noninteractive runs require
saved approval or an explicit [dependency declaration](docs/setup-workspace.md#product-dependencies).
An approved install also runs before nonempty product final checks unless
you already have an install step.

For nonempty commands, choose before each agent commit, before opening a pull
request, or both. Onboarding prints the saved runtime config path. Re-onboarding
offers to keep or change those settings; reinstall preserves them. Noninteractive
runs use explicit declarations, then saved settings, then one fully resolved
suggestion. Ambiguous native parameters require a declaration.

A project with no configured checks can still proceed. Reports say
`Automated checks skipped: none configured.` Build-only commands are reported as
build results. Missing tools, invalid config and failing commands remain errors.
See [workspace setup](docs/setup-workspace.md#product-languages) for native
commands, timing, and how reviewed checks become required during an issue.

## Platforms

On macOS and Ubuntu desktops you can view agents in one local browser page.
Run `coord doctor --owner-ui xterm` before onboarding. Select the browser
with `coord onboard /path/to/repo --owner-ui xterm` or try it for one issue
with `coord 42 --owner-ui xterm`. Each agent has a terminal. The **Coord**
tab shows the coordinator console. Select an owner question in the header to
answer it there. The page keeps the result and pull request link after completion.
Manual mode has only agent tabs.

macOS defaults to Terminal.app. Other hosts default to printed tmux commands.
Select `--owner-ui none` for those commands on either platform. Native Windows
is unsupported. See [browser setup](docs/setup-workspace.md#browser-terminals)
and [recovery](docs/coord-driver.md#browser-views-and-attention).
To start or join an issue on an onboarded server, run
`coord remote my-server 42 ~/work/my-app` on your desktop, adding
`--agents codex,claude` to choose the agents for that run. Save frequent
destinations under `remotes` in runtime `config.json` to shorten this to
`coord remote aws 42` from the onboarded repository. Use `manual` in place of
the number for manual work. Remote runs honor the remote server's own
`agents[].model` and `agents[].effort` in its onboarded `config.json` without
syncing local config files. Keep the [SSH tunnel](docs/setup-workspace.md#view-agents-from-another-computer)
open while viewing. Quitting the tunnel leaves work running on the server.

## Documentation

| Guide | What you'll find |
| --- | --- |
| [Operator & driver guide](docs/coord-driver.md) | Profiles, owner controls, holds, recovery, tmux, and runtime topology |
| [Workspace setup](docs/setup-workspace.md) | Install options, verification policies, and multi-product setups |
| [Readiness policy](docs/readiness-policy.md) | Agent delivery readiness, lifecycle hooks, and completion evidence |
| [Analytics](docs/analytics.md) | Workflow timing, token measurements, and their limitations |
| [Repository map](docs/repo-map.md) | Source layout and implementation entry points |
| [Agent CLI integration assessment](docs/issue-210-agent-cli-analysis.md) | Vendor-specific integration sites, Muse Code assessment, and architecture recommendation |
| [Contributing](CONTRIBUTING.md) | Human contribution workflow and development checks |
| [Security policy](SECURITY.md) | Private vulnerability-reporting guidance |

## Development

From a checkout of this repository, with the Node version in `.nvmrc` and pnpm 12:

```sh
pnpm install --frozen-lockfile
pnpm check:fast
pnpm check
./coord --help
```

`check:fast` runs lint, source/test typechecking, and fast tests. `check` adds
the build and end-to-end suite. See [Contributing](CONTRIBUTING.md) before
opening a pull request; using coord's own multi-agent workflow is optional.

## License

MIT — see [LICENSE](LICENSE). Distributed through GitHub, not npm.
