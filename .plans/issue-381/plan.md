# Issue 381: Add `coord update` command

The owner currently updates coord by hand: `rm -rf /tmp/4horse*`, `gh repo clone gwhizoftv/4horsemen /tmp/4horsemen-src`, then `sh /tmp/4horsemen-src/scripts/bootstrap.sh --source /tmp/4horsemen-src`. This plan adds a `coord update` command that performs the update through the existing `scripts/bootstrap.sh` machinery, with no temporary clone, no `gh` dependency, and no duplicated Git logic in TypeScript.

## Exact File List to be changed or deleted

- `src/cli.ts` (changed): dispatch a new `update` command in `runCli`, add its `booleanFlags` entry (`update: ["no-path"]`), add the `coord update [--root <path>] [--source <git-url-or-path>] [--no-path]` line to the `help` text, and add a `commandDescriptions.update` entry. No file is deleted.
- `README.md` (changed): document `coord update` in the Quick start / Install section after the bootstrap instructions.
- `docs/setup-workspace.md` (changed): document `coord update`, its defaults, and its refusal behaviour in the "Bootstrap once" / "Checkout and runtime selection" section.
- `test/cli.test.ts` (changed): add dispatch, help, and argument-validation cases for `coord update` using an injected fake update implementation, following the existing injected-dependency pattern.

## Exact file list to be created

- `src/update.ts` (created): the self-update implementation, kept separate from `src/cli.ts` so it can be unit-tested with an injected process spawner without running a real bootstrap.
- `test/update.test.ts` (created): focused unit tests for `src/update.ts` using a temporary fixture install root and a fake `scripts/bootstrap.sh`, following the fixture style of `test/bootstrap.test.ts`.

No other files are created. In particular there is no change to `package.json`: no new dependency is needed, and the pre-1.0 `0.0.N` version advance remains a CI-on-merge step, not part of this change.

## Reuse and Scope

Existing code and behaviour reused, not reimplemented:

- `coordinatorSourceRoot` in `src/cli.ts` (the `resolve(dirname(fileURLToPath(import.meta.url)), "..")` value already used for `coord --version`): the default update root is the checkout this running `coord` belongs to, so `coord update` always updates its own installation.
- `packageVersion(installRoot)` from `src/install.ts`: read the version before and after the update so the command can report `coord updated: <old> -> <new>`.
- `scripts/bootstrap.sh` itself, invoked as `sh <root>/scripts/bootstrap.sh --root <root>`: its existing safeguards are the update semantics. A rerun fast-forwards a clean `main` checkout (`git fetch origin main` plus `merge --ff-only`), refuses a dirty root, a non-`main` branch, a non-worktree, and a diverged history, runs `pnpm install --frozen-lockfile` and `pnpm build`, checks the pnpm 12 and Node >= 26 requirements through `scripts/lib/node-runtime.sh`, and maintains the managed `~/.local/bin/coord` symlink. None of that Git, toolchain, or launcher logic is copied into TypeScript.
- The `spawn(..., { stdio: "inherit" })` pattern of `defaultInteractive` in `src/cli.ts`: bootstrap output (fetch, pnpm, build) must stream to the owner's terminal, and bootstrap's Homebrew offers already read from `/dev/tty` directly. The captured-pipe `ProcessRunner`/`runArgv` from `src/runLoop.ts` is deliberately not used, because it would hide progress and interactive prompts until exit.
- The established CLI plumbing in `src/cli.ts`: `parseArgs`, `booleanFlags`, `allowedFlags`, `help`, `commandDescriptions`, and the `CliDependencies` injection pattern (as with `workspaceCommands`). `src/update.ts` accepts an injectable spawn function, and `CliDependencies` gains an optional update override so `test/cli.test.ts` can dispatch `coord update` without spawning a real bootstrap.

Behaviour of the new command:

1. `coord update` takes no positional arguments. `--root <path>` overrides the target checkout (default: `coordinatorSourceRoot`); `--source <git-url-or-path>` and `--no-path` are forwarded verbatim to `bootstrap.sh` only when supplied. Unknown flags and positionals are rejected through the existing `allowedFlags`/`parseArgs` errors.
2. Before spawning, `src/update.ts` verifies the target root exists and contains an executable-readable `scripts/bootstrap.sh`. If it is missing (for example a pre-bootstrap installation), the command fails with a message naming the manual recovery (`curl -fsSL https://raw.githubusercontent.com/gwhizoftv/4horsemen/main/scripts/bootstrap.sh | sh`) and spawns nothing.
3. The bootstrap child runs with `cwd` set to the target root and the caller's environment passed through unchanged. Its exit code becomes the `coord update` exit code: a non-zero bootstrap (dirty root, non-`main`, diverged, pnpm failure, foreign launcher) is a failed update with no success message, and the existing bootstrap messages are the diagnostics.
4. On success the command prints the old and new `packageVersion` values and advises restarting any running coordinators and re-running `coord onboard`/`coord install` per workspace when `coord doctor` reports install drift. It does not kill runners, tmux sessions, or terminals, and it does not touch any product workspace, agent clone, or issue runtime.

Scope limits: no automatic restart of running coordinators (they keep the already-loaded code; the `coord` launcher script already rebuilds when `src` is newer than `dist` on the next invocation), no re-onboarding of workspaces, no agent-CLI updates (that is the separate fresh-start `updateAgentVersions` mechanism in `src/cli.ts`), and no change to `scripts/bootstrap.sh` behaviour.

## Tests

Each new case fails before the change (unknown `update` command, missing `src/update.ts`) and passes after it. Implementation runs each added/changed test file in full, plus `pnpm build`, `pnpm lint`, and `pnpm typecheck`; it does not run the full suite.

In the new `test/update.test.ts`, using a `mkdtempSync` fixture root with a fake `scripts/bootstrap.sh` that records its arguments, mirroring the least-expensive fixture style of `test/bootstrap.test.ts`:

1. Exact argv and forwarding: with an injected fake spawn, `updateCoord` invokes `sh <root>/scripts/bootstrap.sh --root <root>`, forwards `--source` and `--no-path` only when supplied, uses `cwd` equal to the resolved root and `stdio: "inherit"`, and returns exit code 0.
2. Failure propagation: a fake spawn returning a non-zero code makes `updateCoord` return that same code and print no success or version-change line.
3. Missing bootstrap script: a fixture root without `scripts/bootstrap.sh` produces the manual-bootstrap recovery error and never calls the fake spawn.
4. Version reporting: a fake spawn that rewrites the fixture `package.json` version makes the success output report the old and new versions read through `packageVersion`.

In the changed `test/cli.test.ts`:

5. Dispatch and validation: `runCli(["update"], ...)` with an injected fake update returns the fake's exit code; `runCli(["update", "--unknown"], ...)` and a positional argument return exit 2; `runCli(["update", "--help"], ...)` and `runCli(["help", "update"], ...)` return 0, contain an `Example:` line, and invoke no process, following the existing "serves command help outside a repository" case. The `--help` output assertion for `coord update` joins the existing help-content assertions.

Existing `test/bootstrap.test.ts` cases remain the coverage for the underlying update mechanics (fast-forward of a clean checkout, dirty refusal without moving HEAD, foreign-launcher refusal); they are not duplicated.

## Alternatives Rejected

- Replicate the owner's manual steps literally (`gh repo clone` into `/tmp`, then bootstrap `--source <tmp-clone>`): requires `gh`, performs a second full clone that bootstrap then ignores for an existing root, and needs a destructive `rm -rf /tmp/4horse*` glob. Bootstrap's existing-root path already fetches and fast-forwards the real install root.
- Implement fetch/fast-forward/pnpm in TypeScript inside `src/cli.ts`: duplicates bootstrap's dirty, branch, divergence, pnpm-major, Node-selection, and launcher safeguards, and the two copies would drift. The shell script is the single owner of install-root semantics, as `bootstrapCoordination` in `src/install.ts` already recognises by shelling out to pnpm rather than reimplementing it.
- Reuse `coord install --bootstrap-coordination` as the update: it only runs `pnpm install` and `pnpm build` in the install root and never fetches new source, and it requires `--product`/`--coord-runtime` workspace arguments for what is a machine-level operation.
- Download or replace a released binary, or pipe the public bootstrap from `curl` on every update: there is no release-artifact channel in this repository; the installed checkout plus bootstrap is the distribution mechanism documented in `README.md` and `docs/setup-workspace.md`.
- Enumerate every workspace from the update command and re-run install/onboard for each: there is no workspace registry to enumerate from the install root, and silently migrating workspaces exceeds the issue. `coord doctor` already names install drift with its remediation.

## Risks and Mitigations

- Dirty, non-`main`, or diverged install root: bootstrap refuses without resetting, deleting, or moving HEAD. `coord update` surfaces that refusal unchanged; the risk is a confusing first experience, mitigated by bootstrap's existing specific messages and by documenting the refusal in `docs/setup-workspace.md`.
- A coordinator or agent hook is running from the install root while it is replaced: already-loaded processes keep the old code, and the `coord` launcher rebuilds on the next invocation when `src` is newer than `dist`. The success message tells the owner to restart running coordinators; forcibly stopping them is out of scope because update runs outside any one workspace.
- Workspaces record the install commit they were installed against, so `coord doctor` reports `installDrift` after an update until that workspace is re-installed. This is deliberate, already-diagnosed behaviour; the success message names the remediation instead of hiding the drift.
- Partial failure after a successful fast-forward but a failed `pnpm install`/`build`: the checkout has advanced but is unbuilt. Bootstrap is rerunnable and refuses only on dirty/diverged state, so re-running `coord update` resumes; no reset or force path is introduced.
- Foreign `~/.local/bin/coord` launcher: bootstrap dies rather than replacing it. `--no-path` is forwarded as the documented escape, and the default remains the managed symlink.
- Non-interactive invocation: bootstrap's Homebrew offers already degrade to manual instructions without a terminal. Tests inject a fake spawn and a fake bootstrap script, so no test run touches the developer's terminal, Homebrew, or the real install root, consistent with the isolation in `test/bootstrap.test.ts`.

## Conclusion

Add `coord update` as a thin, testable wrapper in a new `src/update.ts` over the existing `scripts/bootstrap.sh`, dispatched from `src/cli.ts` with the established help, flag, and dependency-injection plumbing. This gives the owner the single self-update command the issue asks for, reuses every existing safeguard instead of duplicating Git and toolchain logic, needs no `gh` or temporary clone, and is covered by focused unit tests in `test/update.test.ts` plus dispatch/help cases in `test/cli.test.ts`.
