# Issue 285 — Offer to install missing coord tools during bootstrap

## Exact File List to be changed or deleted

- `scripts/bootstrap.sh` — detect missing tools, show the proposed install command, obtain consent, install and recheck. Update `--help`.
- `test/bootstrap.test.ts` — exercise the shell installer with isolated tools, terminal input and package manager logs.
- `README.md` — update Requirements and Quick start to describe the offer and what the operator still supplies.
- `docs/setup-workspace.md` — document the dependency list, supported installers, refusal and recovery in Bootstrap once. Keep both public and inspect-first commands.

No deletions.

## Exact file list to be created

None. The downloaded script must run by itself before there is a checkout. The existing system test owns its disposable files.

## Reuse and Scope

Confine package installation to the POSIX shell bootstrap. Reuse its option parser, `command -v` checks, `die`, checkout and update guards, ownership metadata, selected-Node build environment and launcher checks. Keep `--help` and argument errors ahead of all probes and prompts. Use small shell functions for the shared offer and recheck so both sides of the clone step follow one consent rule.

| Tool | Why coord needs it | When to check |
| --- | --- | --- |
| Git | Bootstrap clones or fast-forwards the driver. The mirror and agent clones also use Git. | Before any checkout work |
| Bash | The `coord` wrapper, hook shim and `validateAgentIds` in `src/install.ts` invoke Bash even for non-Node products. | Before checkout |
| pnpm 12 | The driver installs its frozen lockfile and builds with pnpm. | Check presence before checkout and verify the effective major in the driver root with the selected Node before installing dependencies |
| Node >=26 | The driver requires the engine declared in `package.json`. | After checkout via `scripts/lib/node-runtime.sh --resolve` |
| GitHub CLI (`gh`) and tmux | `src/githubAuth.ts` uses gh for accounts and product operations. `TmuxController` in `src/tmux.ts` uses tmux for agent sessions. | Offer both before checkout, separate from the required build tools |

Assume a working `sh` and ordinary host utilities such as `env`, `dirname`, `readlink`, `find`, `grep` and `ps`. The public download uses curl before the script runs. The local source route needs no curl. The `--jq` flag belongs to gh, `pipeToLog` falls back to cat without Perl and Terminal.app integration is platform-specific. Leave those out of the install list. Keep GitHub login, chosen agent CLIs, product tools discovered by `proposeProjectPolicy` and product dependencies under operator control. No changes to `coord install`, onboarding, hooks, agent launches or runtime discovery.

### Installation sequence

1. Collect missing names in a fixed order. Group Git, Bash and pnpm together. Offer missing gh and tmux separately so an owner can still build the driver without installing or authenticating gh. Skip empty groups entirely. Preserve the clean checkout, fast-forward and ownership rules, including on a rerun after a partial installation.
2. Prefer `brew install` when Homebrew is on PATH. Allow only `git`, `bash`, `pnpm`, `gh`, `tmux` and `node`. Where only `apt-get` is available, offer `git`, `bash`, `gh` and `tmux` from configured repositories. Use `apt-get install` as root or show and use `sudo apt-get install` if needed and available. Give manual instructions for Node >=26 and pnpm 12 on that route since distribution packages may miss the required major. Identify any manual steps before asking about the supported subset. Never bootstrap a package manager, add a repository, run a general upgrade, enable Corepack or alter shell profiles.
3. Print the missing tools, their purpose and the exact proposed command to stderr. Require an explicit case-insensitive `y` or `yes` at a default-no prompt. Read with `IFS= read -r` from `/dev/tty` using a guarded redirection that handles a failed open under `set -eu`. Give the installer terminal input too. Never use the script stream for answers or package manager input. Execute fixed arguments directly, with no `eval`, command text from the user or implicit consent.
4. On refusal, EOF, no terminal or unsupported manager, give named manual setup and rerun instructions. Stop nonzero before the dependent step for build tools or Bash. For gh/tmux alone, warn which operations remain unavailable and replace the unconditional ready message with the outstanding steps. An approved command that fails or leaves a requested tool unavailable is a hard error in either group. Refresh shell command lookup, recheck each requested executable and report any unresolved names. Do not loop, silently fall back to another manager or claim success.
5. At the existing Node resolution point, use the checked-out selector first. Keep any explicit `COORD_NODE` authoritative, even when empty or invalid. Preserve its diagnostic and fail without offering a replacement. Only offer Node when automatic discovery finds no usable runtime and Node is absent from PATH. Treat an existing incompatible runtime as a manual repair with the selector's guidance. A missing or broken selector is a checkout error. After installing Node, require the same selector to succeed. Run `pnpm --version` in the checkout with the same Node PATH prefix as install/build, then require a 12.x result. Give actionable guidance for a broken shim or wrong major without replacing an installed tool. Preserve `pnpm install --frozen-lockfile`, `pnpm build`, the output check and `--no-path`.

Reuse `BootstrapFixture`, `fixture()`, `bootstrap()`, `git`, `repoRoot`, the bare local origin, fake Node/pnpm, `pnpmLog` and `afterEach` cleanup. Follow the isolated PATH pattern in `test/wrapper.test.ts`. No new dependencies, public switches or production test overrides.

## Tests

Extend `test/bootstrap.test.ts`. Limit PATH to fixture executables and links to required host utilities and real Git for the local origin. Stub gh and tmux for ordinary runs. Teach fake pnpm to answer version probes separately from its existing install/build log. Use a test-only copy of the script with the literal terminal path redirected to a fixture answer file or an unavailable path, so a test cannot read a developer's terminal. Use only fake package managers and fake sudo, with a bounded subprocess timeout.

- **Consent and rerun.** Feed the script through `/bin/sh -s` with the local origin, simulate consent and have fake brew log arguments and expose missing tools in the fixture bin. Cover missing pnpm, gh, tmux and Node, verify only missing packages were requested, then check the normal frozen install, build and link. Repeat with all tools present and assert no offer or further manager invocation. Exercise the apt mapping with Git and Bash missing, exposing the real Git and Bash links only after consent. Assert the displayed and executed arguments agree.
- **No consent.** Extend the existing missing-tools case with deterministic PATH isolation. Cover refusal and absent terminal with a missing build prerequisite. Assert a named error, no manager call and no clone even with `yes` on stdin. For gh/tmux alone verify a warning, successful public build without authentication and no misleading ready message.
- **Failed recovery.** Table-test a missing manager, nonzero installer and zero exit without the requested executable. Check the diagnostic and absence of downstream build/link work. Extend the existing Node selection case to prove an invalid override never invokes the installer and compatible nvm discovery works without an offer. Check a wrong effective pnpm major stops before the frozen install.

During implementation run `sh -n scripts/bootstrap.sh`, `pnpm exec vitest run --config vitest.system.config.ts test/bootstrap.test.ts` and `pnpm check:docs`. Preserve the existing update, dirty-root, metadata and foreign-link assertions. Leave mandatory hook checks to the hooks and candidate/final verification to the coordinator, including the script-triggered e2e suite and the full `pnpm check` components.

## Alternatives Rejected

- Putting prompts in TypeScript would require a working Node installation and a built driver before the first repair could run.
- Copying the Node version search into the downloaded script would duplicate PATH, nvm and override semantics and risk replacing an already usable runtime.
- Reading stdin or automatically accepting in unattended runs could consume downloaded shell commands or install software without the owner's consent.

## Risks and Mitigations

- Package availability and versions vary by host. Show the exact command before execution, constrain it to missing names and verify the actual selected tools. Report manual recovery for unavailable versions and leave existing toolchains intact.
- The Node selector only exists after checkout. A declined Node installation can leave an owned clone. Preserve its metadata and explain that a normal rerun resumes from that clean checkout without deleting user files.
- Installing gh cannot authenticate an account. Keep the bootstrap anonymous and direct the operator to the documented login step before onboarding.

## Conclusion

Bootstrap will offer to install the tools shared across product languages, verify each approved installation and distinguish a successful driver build from readiness to start an issue. A fully provisioned machine follows the existing install and update path without prompts.
