# Issue 381 — Add coord update command

After a merge to `main`, the installed `coord` is one commit behind GitHub.
Today the owner clones the latest sources and reruns that clone's
`scripts/bootstrap.sh`. This issue adds `coord update` so the installed CLI
performs those steps itself.

The command updates the checkout that is running this `coord`. It clones
`main` from that checkout's `origin`, then runs the cloned
`scripts/bootstrap.sh` with `--root` set to the running install and
`--source` set to the clone. Bootstrap remains the authority for
fast-forward, dirty-tree refusal, `pnpm install --frozen-lockfile`,
`pnpm build`, and the managed `coord` symlink.

## Exact File List to be changed or deleted

- `src/cli.ts` — register `update` in help, `commandDescriptions`, and
  dispatch. `coord update` takes no positionals and no flags. Help for
  `coord update --help` and `coord help update` uses the new description.
  Dispatch calls the updater with the running install root
  (`coordinatorSourceRoot`), CLI stdio, and environment. Tests may inject
  the updater through `CliDependencies`. Unknown extra arguments fail
  before any clone or bootstrap. A thrown updater error uses the existing
  `coord: …` path and exit 2.
- `README.md` — after the install instructions, document `coord update` as
  the way to refresh an existing machine install after `main` moves.
- `docs/setup-workspace.md` — in the bootstrap section, document
  `coord update`: it clones latest `main` from the install's `origin`,
  runs that clone's bootstrap against the running install, keeps
  bootstrap's dirty / non-`main` / diverged / foreign-launcher refusals,
  and requires a later `coord` invocation to load the rebuilt driver.
  Note that the first upgrade onto a `coord` that already contains this
  command still needs one bootstrap rerun, because older installs do not
  have `coord update`.

No files are deleted.

## Exact file list to be created

- `src/update.ts` — machine-level updater used only by `coord update`.
  New file: `src/cli.ts` is command dispatch, and `src/install.ts` owns
  workspace install, not refreshing the coordination checkout.
- `test/update.test.ts` — focused tests for the new module and the CLI
  dispatch. New file: repo convention is one test file per module;
  `test/cli.test.ts` is a large system suite, and `test/bootstrap.test.ts`
  covers `scripts/bootstrap.sh` rather than CLI orchestration.

## Reuse and Scope

Reuse, without changing these files:

- `scripts/bootstrap.sh` — existing update path: clone or fast-forward a
  clean `main` install, refuse dirty / non-worktree / non-`main` /
  diverged / foreign-launcher trees, run `pnpm install --frozen-lockfile`
  and `pnpm build`, maintain `~/.local/bin/coord` unless `--no-path`.
  `coord update` runs this script from the fresh clone so a bootstrap
  change on `main` is used even when the currently installed script is
  older. `--source` is unused by bootstrap when the install root already
  exists; it is still passed to match the owner's current command.
- `packageVersion` in `src/install.ts` — read the install's
  `package.json` version before and after bootstrap.
- `localConfigGet` in `src/gitExec.ts` — read `remote.origin.url` from
  the install. `git` / `gitOrThrow` for the same hermetic Git environment
  used by install.
- `hermeticGitEnv` in `src/mirror.ts` — clone with `GIT_TERMINAL_PROMPT=0`
  and without inherited `GIT_DIR` / `GIT_WORK_TREE` redirects.
- `coordinatorSourceRoot` in `src/cli.ts` — the checkout that contains
  the running `dist/main.js`, which is the install `coord update` must
  refresh. `COORD_INSTALL_ROOT` is not consulted: PATH `coord` is a
  symlink to one checkout, and updating a different default root would
  leave the running command stale.
- `parseArgs`, `allowedFlags`, `help`, `commandDescriptions`, `runCli`,
  and `CliDependencies` in `src/cli.ts`.
- Bootstrap defaults: public source
  `https://github.com/gwhizoftv/4horsemen.git`, `COORD_SOURCE` when
  origin is missing, and `git clone --branch main`.
- `test/support/workspaceFixture.ts` helpers only if a case needs a
  local Git origin; the planned cases inject the process runner and do
  not need that fixture.

`src/update.ts` behavior:

1. Resolve the install root to an absolute path. If `VITEST` is set and
   that root is the repository under test, refuse before any Git or
   filesystem write, matching the existing test guard that
   `--delete-coordination` must not destroy the tree Vitest is running
   in. Unit tests pass a disposable install root.
2. Require the install root to be a Git worktree. Choose the clone
   source from `origin`, else `COORD_SOURCE`, else the public GitHub
   URL.
3. Create a unique temporary directory (`coord-update-` under
   `os.tmpdir()`). Do not glob-delete `/tmp/4horse*` or any other
   shared temp names.
4. `git clone --branch main <source> <temp>/src`. Fail if the clone
   lacks `scripts/bootstrap.sh`.
5. Run `sh <temp>/src/scripts/bootstrap.sh --root <installRoot> --source
   <temp>/src` with inherited stdio so bootstrap messages and any
   Homebrew prompt stay on the owner's terminal.
6. Always remove the temporary directory. On clone or bootstrap
   failure, surface the error and do not claim the install was updated.
7. On success, print the previous and new `packageVersion` and tell the
   owner that the next `coord` invocation uses the rebuilt driver. The
   process that ran `coord update` keeps the already-loaded code until
   it exits.

Out of scope: changing `scripts/bootstrap.sh`; adding `--root` /
`--source` / `--no-path` flags to `coord update`; updating agent CLIs;
restarting a running issue coordinator; rewriting bootstrap in
TypeScript; `gh repo clone` (bootstrap already clones with Git and does
not need `gh`); deleting unrelated `/tmp` trees.

## Tests

Add these cases to `test/update.test.ts`. Each fails on the current
baseline because `coord update` is an unknown command and the updater
does not exist. They pass after the change. Use an injected process
runner and a disposable install root; do not clone GitHub and do not
run the real bootstrap against the repository under test.

1. Happy path: `origin` is read from the fixture install; the runner
   records `git clone --branch main <origin> <temp>/src`; the mock clone
   writes `scripts/bootstrap.sh`; the runner then records
   `sh <cloned-bootstrap> --root <installRoot> --source <temp>/src`;
   the temporary directory is gone afterwards; stdout names the old and
   new package versions.
2. Failure cleanup: clone or bootstrap non-zero removes the temporary
   directory and throws; the fixture install's recorded version is
   unchanged.
3. CLI: `runCli(["update"], { updateCoord })` calls the injected
   updater and returns 0. `runCli(["update", "extra"])` and
   `runCli(["update", "--root", "/tmp"])` return 2 and do not call the
   updater. `runCli(["update", "--help"])` prints the update
   description and the usage line `coord update`.

No existing test file is extended. `test/bootstrap.test.ts` already
covers bootstrap fast-forward and dirty-tree refusal; those cases stay
as they are. Iteration counts: each new case runs once.

Implementation runs `pnpm exec vitest run --config vitest.config.ts test/update.test.ts`
in full. This plan action does not run that suite.

## Alternatives Rejected

- Run the currently installed `scripts/bootstrap.sh` with no fresh
  clone. After a merge, that script can itself be stale; the owner
  currently runs bootstrap from the newly cloned sources.
- Reimplement fetch, fast-forward, install, and build in TypeScript.
  That duplicates bootstrap and would drift from the documented
  install path.
- Keep the owner's `rm -rf /tmp/4horse*` cleanup. That glob is broader
  than this command's temporary clone.
- Use `gh repo clone`. Public bootstrap and this updater only need Git;
  `gh` is for product issue and PR operations.
- Default `--root` to `COORD_INSTALL_ROOT` or
  `~/.local/share/coordination`. The running `coord` may be a different
  checkout; the command must refresh the install that is executing it.
- Put the updater in `src/install.ts` or inline it in `src/cli.ts`.
  Workspace install and CLI dispatch are different jobs from refreshing
  the machine coordination checkout.

## Risks and Mitigations

- A test that called the real updater could fast-forward or rebuild the
  clone under test. Mitigation: refuse when `VITEST` is set and the
  install root is that repository; CLI tests inject the updater; unit
  tests use a disposable root and a fake runner.
- Bootstrap can refuse a dirty tree, a non-`main` branch, a diverged
  history, or a foreign `~/.local/bin/coord`. Mitigation: keep those
  refusals by invoking bootstrap unchanged; `coord update` reports the
  failure and does not reset or force.
- Clone or bootstrap can fail after creating the temp directory.
  Mitigation: remove that directory in `finally`.
- The running `coord update` process still has the old modules loaded.
  Mitigation: print that the next `coord` invocation uses the new
  build; do not re-exec.
- Installs that predate this command cannot run `coord update`.
  Mitigation: document one bootstrap rerun to obtain the command.
- Private forks need Git credentials for clone and for bootstrap's
  later `fetch origin main`. Mitigation: clone the install's `origin`
  with the ambient Git environment, same as bootstrap; do not add a
  workspace GitHub-account requirement to this machine-level command.

## Conclusion

`coord update` is the smallest owner-facing replacement for cloning
latest `main` and rerunning that clone's bootstrap against the current
install. Bootstrap stays the update engine. The change adds one CLI
command, one updater module, one focused test file, and owner docs.
