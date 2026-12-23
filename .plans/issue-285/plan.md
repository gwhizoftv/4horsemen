# Issue 285: install missing coord dependencies from the bootstrap script

The installation script is `scripts/bootstrap.sh`. Today it stops when git,
pnpm or Node is missing, and says nothing about tmux or `gh`, so the owner first
learns about those when an issue run fails. The change: list what is missing,
ask once, and install it with Homebrew after a yes.

## Exact File List to be changed or deleted

- `scripts/bootstrap.sh`: detect, ask, install (design below).
- `test/bootstrap.test.ts`: fixture isolation and the cases under Tests.
- `README.md`: Requirements and "1. Install" say that bootstrap offers to
  install missing git, Node, pnpm, tmux and `gh` through Homebrew.
- `docs/setup-workspace.md`: "Bootstrap once" documents the dependency list, the
  prompt, the no-Homebrew/no-terminal/declined behavior, and that Node
  *selection* still never downloads Node; only a confirmed bootstrap prompt does.

No files are deleted.

### Dependency review

Audited: subprocess calls in `src/`, plus `coord`, `scripts/`, `githooks/` and
`templates/hooks/`. "Required" means needed whatever the product's language.

| Utility | Used by | Decision |
| --- | --- | --- |
| git | bootstrap, `src/gitExec.ts`, `src/mirror.ts`, hooks | offer |
| Node >= 26 | the driver and its callbacks | offer |
| pnpm | bootstrap; `coord` rebuilds a stale `dist/` | offer |
| tmux | `src/tmux.ts`, every agent session | offer |
| gh | `src/githubIssue.ts`, `src/githubAuth.ts`, `src/runLoop.ts`, launchers | offer |
| bash, `ps`, POSIX tools | `coord`, hooks, launchers, `src/postComplete.ts` | not offered: part of macOS, and Homebrew itself needs bash |
| osascript, pbcopy | macOS-only integration | not offered: part of macOS |
| perl | timestamps in pane logs, `src/tmux.ts` | not offered: falls back to `cat` |
| ctags | `githooks/post-merge` | not offered: skipped when absent |
| python3 | `src/projectChecks.ts`, only for a product's `.py` check | not offered: product-specific |
| agent CLIs | the roster chosen at `coord onboard` | not offered: not known at bootstrap, and each has its own installer and sign-in |

### Design for `scripts/bootstrap.sh`

1. Add `offer_install <formula>...`:
   - Print the missing names to stderr.
   - If `brew` is not on PATH, say to use the system package manager or install
     Homebrew (https://brew.sh) and rerun; return 1.
   - Read the answer from the terminal, not stdin: under the documented
     `curl ... | sh`, stdin is the script. Use
     `tty=${COORD_BOOTSTRAP_TTY:-/dev/tty}` and test it by opening it,
     `(: <"$tty") 2>/dev/null`; `/dev/tty` exists even with no controlling
     terminal, so `-r` is not enough. The variable is a commented test seam, not
     a documented option.
   - Prompt `Run 'brew install ...' now? [y/N]`. Only y/yes installs. Anything
     else, including no terminal, prints the exact `brew install` command and
     returns 1.
   - Run `brew install "$@" <"$tty"`, so brew cannot consume the rest of the
     piped script. On failure, `die` with a rerun instruction.
2. Replace the two checks at lines 57-60: collect whichever of git, pnpm, tmux
   and gh fail `command -v`, call `offer_install` once for all of them, then keep
   the existing git and pnpm `die` checks and messages. Missing tmux or gh
   remains nonfatal, as today, but is now reported.
3. At line 99, if `node-runtime.sh --resolve` fails, exit when `COORD_NODE` is
   set (an explicit override is authoritative). Otherwise call
   `offer_install node` and resolve again; exit 1 if declined or still
   unresolved.

Node is asked for separately because its selector exists only after the
checkout, so a machine missing everything sees two prompts. Formula names equal
command names; Homebrew's `node` is currently 26.15.1 and has the alias
`node@26`.

When nothing is missing, there is no prompt and behavior is unchanged.

## Exact file list to be created

None. The logic must live in `scripts/bootstrap.sh`, because `curl | sh` delivers
only that file and there is no checkout to source a helper from.

## Reuse and Scope

- Reuse `die` and the message style in `scripts/bootstrap.sh`.
- Reuse `scripts/lib/node-runtime.sh --resolve`, unmodified, as the only
  definition of a compatible Node (COORD_NODE, PATH, nvm).
- Reuse `fixture()`, its fake `pnpm`/`node`, and the `bootstrap()` helper in
  `test/bootstrap.test.ts`; reuse `git` and `repoRoot` from
  `test/support/workspaceFixture.ts`.
- Clone, fast-forward, ownership metadata and PATH-link behavior stay as they are.
- Out of scope: upgrading tools already present, `gh auth login`, installing
  Homebrew or agent CLIs, `coord doctor`, and the superseded `scripts/setup_*.sh`.

No new file, abstraction beyond one shell function, or package dependency.

## Tests

All cases join `test/bootstrap.test.ts`, which `vitest.system.config.ts` runs.

Fixture change: `fixture()` sets `COORD_BOOTSTRAP_TTY` to a nonexistent path.
Otherwise the existing "missing tools" case, which has no pnpm, could wait on a
developer's real terminal. The new cases use a PATH of `fakeBin` plus a directory
of symlinks to just the system tools bootstrap needs, so a host's own tmux, gh or
Node cannot affect the result. A fake `brew` logs its arguments, reads stdin to
EOF, and creates the requested fake commands. No test calls real Homebrew.

1. **Installs after consent, piped.** Feed the script on stdin to `/bin/sh -s`,
   with pnpm, tmux, gh and Node missing and a terminal file containing `y`.
   Expect exit 0, brew log exactly `install pnpm tmux gh` then `install node`,
   and `dist/main.js` built. This also fails if brew inherits the script's stdin.
2. **Never installs without consent** (`it.each`: answer `n`; no terminal). With
   only tmux and gh missing, expect exit 0, no brew log, and
   `brew install tmux gh` in stderr.
3. **Extend the existing "missing tools" case**: stderr also names pnpm among the
   missing dependencies, and the existing fatal message is retained.
4. **Extend the existing unsupported `COORD_NODE` rejection**: add a fake brew and
   a `y` terminal file; expect no `install node`.

Cases 1 to 3 fail on the current script, which prints no dependency list and
never calls brew. Case 4 is a regression guard and passes before the change.

Focused run: `pnpm exec vitest run --config vitest.system.config.ts test/bootstrap.test.ts`.
The docs edits are covered by the existing `test/verify-config.test.ts`. The
commit hook owns `pnpm check:fast`, and the coordinator owns the final `pnpm check`.

Evidence so far: a scratch prototype of this design, using a fake brew, behaved
as described for consent, decline (required and optional), and no terminal, with
the script piped to `/bin/sh`. Consent also passed under `dash` and through a real
pseudo-terminal without the seam. Real `brew install` was not run, and no
repository tests have been run for this plan.

## Alternatives Rejected

- **Read the answer from stdin.** Under `curl | sh` it would consume script text.
- **Install without asking, or add `--yes`.** The issue asks for a prompt, and
  nobody has requested unattended installation.
- **Support apt, dnf and others.** Package names, sudo and repositories differ,
  and distribution Node is often below 26. Homebrew also runs on Linux; other
  users get the list of missing tools.
- **Install Homebrew itself.** That is a much larger, administrator-level change
  than the listed tools; link to it instead.
- **Check Node before cloning, for a single prompt.** This would duplicate the
  selector in bootstrap, and the two could disagree.
- **Make missing tmux or gh fatal.** Noninteractive installs that succeed today
  would start failing.
- **Put the check in `coord onboard`.** That code needs Node and a build, so it
  cannot supply the first dependencies.

## Risks and Mitigations

- **Automation hangs on a prompt.** With no controlling terminal, the open test
  fails and bootstrap continues without asking. Automation that does allocate a
  terminal will see the prompt when a tool is missing.
- **brew consumes the piped script.** Its stdin is redirected; test 1 covers it.
- **`brew install` fails or cannot link**, for example over an old Corepack pnpm
  shim. Bootstrap stops with brew's own error. For the first group, this happens
  before the checkout is touched. The docs already describe the shim recovery.
- **Homebrew's versions float.** The Node selector still enforces >= 26, and
  `package.json` and the frozen lockfile still pin pnpm 12.15.0 and packages. An
  already installed but incompatible pnpm is not detected, as today.
- **brew is installed but not on PATH.** It is treated as absent, because tools
  it installed would not be on PATH either.
- **`gh` is installed but not signed in.** The docs keep `gh auth login` as a
  separate step.

## Conclusion

One function and two call sites in `scripts/bootstrap.sh` cover the five
utilities coord needs for any product. Nothing is installed without a yes at the
terminal, machines that already have the tools see no change, and Node selection
keeps a single definition.
