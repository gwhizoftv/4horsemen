# Issue 381: `coord update`

## Current behavior

The owner updates coord by deleting and re-cloning `/tmp/4horsemen-src`, then running that clone's
`scripts/bootstrap.sh --source /tmp/4horsemen-src`. Bootstrap already does all the real work: it
checks tools, refuses a dirty, non-`main` or diverged install, fast-forwards, installs dependencies and builds.

Two gaps make the temporary clone necessary:

1. No `coord` command runs bootstrap against the running install.
2. An install first created with `--source /tmp/4horsemen-src` has that path as its Git `origin`.
   Bootstrap ignores `--source` when the install exists and always runs `git fetch origin main`
   (`scripts/bootstrap.sh`, existing-root branch). It sees new commits only if `/tmp/4horsemen-src` has
   been recreated. If the path is stale, bootstrap reports success without updating. If it is gone, the fetch fails.

A command that only runs bootstrap would therefore still need the temporary clone on such an install.

## Proposed behavior

`coord update` takes no arguments. It updates the install that is running, from any directory:

1. Take `coordinatorSourceRoot`, already resolved in `src/cli.ts`, as the root. This works for a custom
   `--root` and does not depend on the current directory or `COORD_INSTALL_ROOT`.
2. Read the install's `remote.origin.url`.
   - A URL (including an SSH or non-GitHub fork) is used as is: pass no `--source`.
   - A local origin (absolute path or `file:` URL) cannot be trusted to be current. Pass
     `--source` with `COORD_SOURCE` if set, else `https://github.com/gwhizoftv/4horsemen.git`.
   - No origin: treat it like a local origin.
3. Print the root and source, then run, attached to the terminal:
   `sh <root>/scripts/bootstrap.sh --root <root> --no-path [--source <url>]`.
   `--no-path` leaves the owner's existing launcher alone, so an install reached through another link still updates.
4. On success print `coord <old version> -> <new version>`, or `coord <version> is up to date` if the
   version did not change. On failure, throw an error with bootstrap's exit code and
   the direct bootstrap command for retrying. `runCli` already turns that into exit code 2.

Bootstrap changes only in its existing-root branch: an explicit `--source` is now fetched instead of ignored.

```sh
# option parsing: --source also sets source_given=true (initially false)
fetch_from=origin
if [ "$source_given" = true ]; then
  fetch_from=$source_repo
  # git -C would resolve a relative path from the install, not the caller.
  if [ -d "$fetch_from" ]; then fetch_from=$(cd "$fetch_from" && pwd -P); fi
fi
git -C "$root" fetch "$fetch_from" main
git -C "$root" merge --ff-only FETCH_HEAD || die "install root cannot fast-forward to main from $fetch_from; ..."
```

Without `--source`, reruns still follow `origin`, and `COORD_SOURCE` alone still does not redirect an existing
install. The saved `origin` is never rewritten. All refusals stay before the fetch or at `--ff-only`.

## Exact File List to be changed or deleted

- `scripts/bootstrap.sh`: honor an explicit `--source` for an existing install, as above; say so in `--help`.
- `src/cli.ts`: add the `update` command branch, its usage line in `help`, and its `commandDescriptions` entry.
  Reject positionals and flags with the existing `allowedFlags` and positional checks.
- `test/bootstrap.test.ts`: extend one test and let the fake `git` accept the new fetch and merge arguments.
- `test/cli.test.ts`: add one table test for `coord update`.
- `README.md`: one short "update" note after the install step.
- `docs/setup-workspace.md`: in "Checkout and runtime selection", document `coord update` and correct the
  `--source` rerun behavior. State that running issues should be finished or stopped first, and that
  onboarding should be rerun when generated callbacks need refreshing (existing guidance).

No files are deleted.

## Exact file list to be created

None. The command is a short branch in `src/cli.ts`, and both test files already exist.

## Reuse and Scope

- `scripts/bootstrap.sh` stays the only implementation of update, dependency install and build.
- `coordinatorSourceRoot` and `packageVersion` supply the root and both versions. `packageVersion` reads
  `package.json` on each call, so calling it after bootstrap returns the new version.
- `dependencies.processRunner ?? runArgv` reads the origin with `git config --local --get remote.origin.url`.
  The injectable runner is used instead of `localConfigGet` so tests do not depend on the test checkout's own origin.
- `dependencies.interactive ?? defaultInteractive` runs bootstrap with inherited stdio, so its prompts and
  progress work unchanged.
- `isAbsolute` from `node:path` is the local-path check. Git stores a local clone source as an absolute path.
- Tests reuse `fixture`, `plainFixture`, `bootstrap`, `git` and `headOf` in `test/bootstrap.test.ts`, and
  injected `CliDependencies` in `test/cli.test.ts`.

Out of scope: automatic or scheduled updates, update notices, version selection, rollback, updating agent
CLIs, re-onboarding workspaces, and restarting coordinators.

## Tests

1. `test/bootstrap.test.ts`, extend "fast-forwards a clean checkout and refuses a dirty one without moving HEAD":
   - Run the first update without `--source`; it must still follow `origin`.
   - Commit "three" in `source` without pushing it to `origin`. The dirty run with `--source source`
     is refused and HEAD stays put, as now.
   - Remove `dirty.txt` and repeat the same command. HEAD must equal the `source` tip. **This fails
     before the change**, because bootstrap fetches the stale `origin` and exits 0 without moving.

   This needs real Git because the fetch source and fast-forward are the behavior. It adds one bootstrap
   run and no repository or commit. The `plainFixture` fake `git` changes its accepted fetch and merge
   strings to `fetch <source> main` and `merge --ff-only FETCH_HEAD`; those cases keep their assertions.

2. `test/cli.test.ts`, one `it.each` with injected `processRunner` and `interactive` (no Git, network or build):
   - HTTPS origin, bootstrap exits 0: exact argv has the running root and `--no-path`, with no `--source`; result 0.
   - Local origin `/tmp/4horsemen-src`, `COORD_SOURCE` unset, bootstrap exits 1: argv ends with
     `--source https://github.com/gwhizoftv/4horsemen.git`; result 2 and stderr names the exit code.

   Both rows fail before the change because `update` is an unknown command.

Run in the implementer's clone:

```sh
pnpm exec vitest run --config vitest.system.config.ts test/bootstrap.test.ts test/cli.test.ts
pnpm lint
pnpm typecheck
```

## Alternatives Rejected

- **Clone to a temporary directory and run its bootstrap, exactly as the owner does.** It downloads the
  repository each time, needs cleanup, and works only while `origin` happens to equal that temporary path.
- **Reimplement fetch, install and build in TypeScript.** It would duplicate bootstrap's refusals, Node
  selection and pnpm checks. `install --bootstrap-coordination` does not fetch, so it cannot do this either.
- **Rewrite a local `origin` to GitHub.** It silently changes the owner's Git configuration. Passing the
  source for one run is enough.
- **Always fetch the public repository.** It would move installs of forks off their own remote.
- **Add `--source` or `--root` to `coord update`.** `COORD_SOURCE` and direct bootstrap already cover these cases.

## Risks and Mitigations

- **Bootstrap replaces its own file while running.** Git replaces a changed file with a new one rather than
  writing into it, so the running shell keeps reading the old script. A change to bootstrap's own steps therefore
  takes effect on the next run. The installed copy also supplies the update steps, so the first release
  with this command must be installed the old way once.
- **Updating under a live coordinator.** Hooks and new `coord` processes would use the new build while the
  running coordinator keeps the old one. The manual steps have the same effect today. The help and docs say to
  finish or stop issues first. There is no machine-wide list of runners to check, so the command does not claim to check.
- **A private fork installed from a local clone.** Its `origin` is local, so the default is the public
  repository. The source is printed before fetching, `COORD_SOURCE` overrides it, and `--ff-only` refuses diverged history.
- **Install or build fails after the fast-forward.** Bootstrap's output stays visible and the error gives the
  direct bootstrap command, which works even if the new `coord` cannot start.
- **`--source` on a rerun changes meaning.** It was silently ignored for existing installs. Callers that pass
  the same source as `origin`, including the owner's current commands, get the same result.
- **Developer checkouts.** Bootstrap already refuses dirty trees and branches other than `main`, and never resets.

## Conclusion

Add a small `coord update` command that runs the existing bootstrap on the running install, and make bootstrap
honor an explicit `--source` on reruns. Together these replace the owner's temporary clone and bootstrap commands,
including on installs whose `origin` is that temporary clone, with no new files or dependencies.
