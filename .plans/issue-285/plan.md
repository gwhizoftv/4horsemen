# Issue 285 — Offer to install missing coord tools during bootstrap

## Exact File List to be changed or deleted

- `scripts/bootstrap.sh` — check the six tools, offer Homebrew installation with fresh consent per command, verify the results and update the final message and `--help`.
- `test/bootstrap.test.ts` — extend the local fixture with isolated terminal input and fake Homebrew. Cover consent, recovery and the older Node case.
- `README.md` — update Requirements and Quick start with the Homebrew offer, manual setup and remaining operator responsibilities.
- `docs/setup-workspace.md` — document the six tools, separate prompts, Node selection, possible effects on existing Node, and recovery after refusal or missing Homebrew or terminal. Keep both public and inspect-first commands.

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

### Consent and verification

Use a single offer function with fixed formula arguments drawn from `git`, `bash`, `pnpm`, `gh`, `tmux` and `node`. Skip empty groups. Only an existing `brew` on PATH can install packages. With no Homebrew, name the missing tools and versions, explain manual installation with the operator's package manager and tell them to rerun. Do not install a manager, elevate privileges, change shell profiles or enable Corepack.

For each offer, explain the purpose and show the exact `brew install` command on stderr. Start with an empty answer every time. Read one line with `IFS= read -r` from a fixed `/dev/tty` in a guarded conditional under `set -eu`. Require a successful read and an explicit case-insensitive `y` or `yes`. Refusal, blank input, EOF and a failed terminal open all skip that command. Give manual recovery instructions. Never accept an environment-supplied answer or terminal path. Redirect Homebrew's stdin from the terminal too, so neither it nor the prompt consumes the piped script. Invoke `brew install "$@"` directly.

If Homebrew fails, name the requested tools and exit nonzero with rerun instructions. On success refresh shell command lookup and recheck **every** requested command with `command -v`. If any remain unavailable, name them, advise checking PATH and linking, and exit nonzero even for gh or tmux. Keep this failure distinct from a skipped offer. Never retry or reuse an answer for a later command.

### Installation sequence

1. Before checkout, collect missing Git, Bash and pnpm. Offer that group together. If any remain absent, including Bash on a host without Homebrew, exit nonzero with manual steps before cloning or updating.
2. Separately offer only missing gh and tmux. Skipping that offer leaves the anonymous driver build available. Preserve the existing clone, clean-root, fast-forward and ownership checks.
3. At the existing Node resolution point, require a regular executable `scripts/lib/node-runtime.sh`. Treat a missing or non-executable selector as a checkout error. Run it with `--resolve`. Use its selected path on success. On failure preserve its diagnostic. Offer Node **only** when `COORD_NODE` is unset and the selector reports its normal discovery failure (exit 1 with `no compatible installed Node found.`). Other failures, including execution errors and invalid or empty explicit overrides, stop without a Node offer. Keep the selector unchanged.
4. That discovery failure qualifies even with Node 24 on PATH. Before asking, warn that `brew install node` may upgrade or link Homebrew Node and change which Node a product uses. An owner can decline, install a compatible runtime separately and set `COORD_NODE`. Stop if skipped. After approved installation and the PATH recheck, run the same selector again and require success before invoking pnpm.
5. In the driver root, run `pnpm --version` with the same selected Node PATH prefix as install and build. Require a 12.x result, with manual guidance for a broken shim or wrong major. Preserve `pnpm install --frozen-lockfile`, `pnpm build`, the output check, managed link and `--no-path`.
6. Recheck gh and tmux at the end. If either is missing, replace the ready line with a successful build summary naming the outstanding tools, affected operations and exact install command for just those tools. Label the Homebrew command as such and give the manual alternative when brew is absent. Otherwise retain the normal next step.

Reuse `BootstrapFixture`, `fixture()`, `bootstrap()`, `git`, `repoRoot`, the bare local origin, fake Node/pnpm, `pnpmLog` and `afterEach` cleanup. Follow the isolated PATH pattern in `test/wrapper.test.ts`. No new dependencies, public switches or production test overrides.

## Tests

Extend only `test/bootstrap.test.ts`. Limit PATH to fixture executables and links to needed host utilities and real Git for the local origin. Stub gh and tmux by default and answer pnpm version probes separately from the build log. All runs use a test copy with every literal `/dev/tty` replaced by a fixture path. Assert the substitution changed the source and no literal remains before spawning. Use a bounded timeout and only fake brew. It logs arguments, can drain stdin, exposes requested fake commands and can replace the answer file for the next prompt.

- **Independent consent.** Feed the script to `/bin/sh -s` with pnpm, gh and tmux missing. Answer yes for pnpm, then no for gh and tmux. Verify both displayed commands in order, only the pnpm install in the brew log, a successful build, and a final line naming gh and tmux with `brew install gh tmux` in place of readiness.
- **No consent or manager.** Extend the missing-tools case with refusal, missing terminal even with yes on stdin, and missing Bash without brew. Expect a named error and recovery guidance, no manager call and no clone.
- **Failed installation.** Exercise a nonzero brew exit and a zero exit that leaves tmux absent despite approval. Both must fail before further work, name the failed tool and omit readiness.
- **Node recovery.** With only Node 24 on PATH and no compatible nvm runtime, verify the warning and offer. Have fake brew add a compatible Node later on PATH. Assert the build sees that selected version. Extend the existing selector case to check compatible nvm discovery, a rejected override and a missing or non-executable selector with no brew call.
- **Existing build cases.** Check a wrong effective pnpm major fails before frozen install. Retain the provisioned rerun and assert no prompt or install offer.

During implementation run `sh -n scripts/bootstrap.sh`, `pnpm exec vitest run --config vitest.system.config.ts test/bootstrap.test.ts` and `pnpm check:docs`. Preserve the existing update, dirty-root, metadata and foreign-link assertions. Leave mandatory hook checks to the hooks and candidate/final verification to the coordinator, including the script-triggered e2e suite and the full `pnpm check` components.

## Alternatives Rejected

- Putting prompts in TypeScript would require a working Node installation and a built driver before the first repair could run.
- Copying the Node version search into the downloaded script would duplicate PATH, nvm and override semantics and risk replacing an already usable runtime.
- Reading stdin or automatically accepting in unattended runs could consume downloaded shell commands or install software without the owner's consent.

## Risks and Mitigations

- Homebrew may change a linked Node. Warn before consent and explain the separate runtime option. Verify the resulting runtime and effective pnpm major instead of assuming formula versions.
- The selector has no distinct status for automatic discovery failure. Match its specific diagnostic as well as status. A changed diagnostic conservatively stops the install. The older Node test exercises this contract.
- The Node selector only exists after checkout. A declined Node installation can leave an owned clone. Preserve its metadata and explain that a normal rerun resumes from that clean checkout without deleting user files.
- Installing gh cannot authenticate an account. Keep the bootstrap anonymous and direct the operator to the documented login step before onboarding.

## Conclusion

Bootstrap will offer to install the tools shared across product languages, verify each approved installation and distinguish a successful driver build from readiness to start an issue. A fully provisioned machine follows the existing install and update path without prompts.

## Review Dispositions

Revised from `c6c977c518e72ecc5d9f8b498bfc71db90761179` using both ballots at `f47c394c8c5f93cbaeebb46678d2beb9e4517ad4`.

Claude review `4c1f75d1a86447bc4e7b7f12ee71f01dfa4a8fb2` raised X1–X3 on the selected plan and C1–C5 on the alternative. Codex review `1d04d2e8a9a3cad2ff918eea67c574c898a83805` found no blocker in the selected plan. Its findings 1–5 on the alternative also inform the changes below. Both reviews' reuse and scope recommendations are retained.

- [ballot:codex#1] [ballot:claude#7] Incorporated X1 and Codex finding 4 in steps 3–4 and Node recovery. An old PATH Node now qualifies after failed discovery. The prompt warns about linking or upgrading, explicit overrides and selector errors remain authoritative, and success requires fresh resolution.
- [ballot:codex#2] Incorporated X2 in Consent and verification, the documentation scope and Tests. Removed the partial apt and sudo route, which could leave the required toolchain unresolved. Homebrew is the only automated installer. Manual recovery preserves the separate build and runtime outcomes.
- [ballot:codex#3] [ballot:claude#5] Incorporated X3, C5 and Codex finding 1 in the fixed terminal rule and test fixture. Tests assert the substitution and isolate consent, refusal, installer failure and Node recovery.
- [ballot:claude#1] Incorporated C1 and Codex finding 2 in the post-install checks and the zero-exit missing-tmux test.
- [ballot:claude#2] Incorporated C2 in step 6 and the final-line assertion for declined runtime tools.
- [ballot:claude#3] [ballot:claude#6] Incorporated C3 and Codex finding 1 in steps 1–2 and Independent consent. Every displayed command needs its own answer. The mixed-answer case installs pnpm and skips gh and tmux.
- [ballot:claude#4] Incorporated C4 and Codex finding 3 in step 1 and the missing-Bash case without Homebrew.
- [ballot:claude#8] Incorporated Codex finding 5 in the exact four-file list. Reference-only paths stay under Reuse and Scope or this section. Verified that `extractApprovedPaths` returns exactly the four listed edits.
