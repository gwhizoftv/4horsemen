# Plan review: issue 381

Reviewed pins:

- codex `e83046e29e11b9d11491328fd93b1f90be529939`
- claude `aa7facb45349e45d3990faf464d8d635d833e2c2`
- grok `a7bce656d8c9a95780191cb94bd28d3b736722e5`
- muse `3853da7b1faa0aa0dd085072ea078d1b2ef3ab96`
- antigravity `8d41f36a83dfa3e9c0f90b36fbae741e91848dc2`

The deciding case comes from the issue's own commands. An install created with `--source /tmp/4horsemen-src`
has that path as `origin`. For an existing root, `scripts/bootstrap.sh` ignores `--source` and runs
`git fetch origin main`. The owner's re-clone at that exact path is what refreshes `origin` today.

I checked these findings by reading the plans and the current code. I ran one small check, cited in C1. I ran no test suites.

## Findings

### Codex

**C1. Reuse and Scope: `gh repo clone gwhizoftv/4horsemen` through `defaultInteractive`.**
Rule: updating a public checkout must not need GitHub CLI sign-in. Bootstrap treats `gh` as optional, and the
README says public bootstrap works without GitHub authentication.
Failure: with `gh` signed out, `coord update` stops before bootstrap. I ran that clone with an empty `gh` configuration
and no token; it refused with "please run: gh auth login" and created no clone. A machine signed in only
through `GH_TOKEN` fails too, because `defaultInteractive` removes that variable (`withoutAmbientTokens`).
Correction: `git clone --branch main https://github.com/gwhizoftv/4horsemen.git <dir>/src`.

**C2. Reuse and Scope: the official repository is always the source.**
Rule: an install that tracks a fork must not be moved to another repository without the owner choosing that.
Failure: a fork install whose `main` has no commits of its own fast-forwards to upstream `main`, leaving the
fork's update line. The plan sends forks to manual bootstrap in the docs, but the command neither detects nor refuses them.
Correction: use a non-local `origin` as the source, and the official URL only when `origin` is local or missing.

Strengths: this plan handles a stale or deleted local `origin`, runs the newest bootstrap, leaves the launcher alone,
adds no files, and tests the recovery with real Git. `--update-from` is a second source option beside `--source`,
but keeping ordinary reruns unchanged is a reasonable justification.

### Claude (my own plan)

**L1. Proposed behavior, step 3: run the installed `scripts/bootstrap.sh`.**
Rule: the update should apply the installer requirements of the revision being installed.
Failure: suppose `main` moves to pnpm 13 and changes bootstrap's check to match. The owner installs pnpm 13 and runs
`coord update`. The old script fast-forwards the checkout, then stops with "pnpm 12 is required". A second run
works because the checkout now holds the new script, but the first error gives wrong advice. The plan lists
the one-run delay as a risk without giving this failure. The owner's current steps avoid it by running the fresh clone's script.
Correction: run bootstrap from a temporary Git clone, as Codex and Grok do, or tell the owner to rerun once after a failure that follows the fast-forward.

**L2. Bootstrap sketch: `fetch_from=$(cd "$fetch_from" && pwd -P)`.**
Rule: a relative `--source` must resolve to exactly one path.
Failure: if `CDPATH` is exported and matches, `cd` prints the directory too. The captured value then has two lines and the fetch fails.
Correction: redirect `cd` output to `/dev/null`. This is minor.

### Grok

**G1. `src/update.ts` behavior, steps 2, 4 and 5: clone from the install's `origin`, with bootstrap unchanged.**
Rule: `coord update` must reach the latest GitHub `main` on an install made with the issue's commands.
Failure: `origin` is `/tmp/4horsemen-src`. If it was deleted, step 4 fails. If it holds yesterday's clone,
step 4 clones yesterday's `main`, bootstrap fetches the same stale path, and the command reports success without the merged commit.
The fresh clone does not help, since the plan itself notes that bootstrap ignores `--source` here.
Correction: use the GitHub URL for a local `origin`, and make bootstrap fetch the supplied source.

**G2. Step 5: bootstrap is run without `--no-path`.**
Rule: updating an existing install must not depend on who owns `~/.local/bin/coord`.
Failure: an install made with `--no-path` and reached by another launcher is fetched and built. Bootstrap then exits 1
if `~/.local/bin/coord` is foreign, so a completed update is reported as failed. If no launcher exists there, one is created unasked.
Correction: pass `--no-path`.

**G3. Tests 1 and 2: the runner and the clone are both simulated.**
Rule: at least one focused test must show that new upstream commits reach the install.
Failure: the happy path passes when the argv is right, although G1's stale `origin` leaves HEAD unchanged.
Correction: extend the real-Git fast-forward case in `test/bootstrap.test.ts` with a stale `origin`.

Scope: two new files and an injected updater are more than this needs. `CliDependencies.interactive` already supplies the test seam.

### Muse

**M1. Behaviour 3 and Alternatives Rejected: bootstrap's existing-root path "already fetches and fast-forwards the real install root".**
Rule: `coord update` must reach the latest GitHub `main` on an install made with the issue's commands.
Failure: it fetches `origin`, which is `/tmp/4horsemen-src`. A deleted path makes the update fail. A stale path makes it
exit 0 and print a success message with the same old version. The owner still needs the manual clone.
Correction: use the GitHub URL for a local `origin`, and make bootstrap honor it.

**M2. Behaviour 1: `coord update --source <url>` is forwarded to an unchanged bootstrap.**
Rule: an accepted option must take effect or be refused.
Failure: `coord update --source https://github.com/gwhizoftv/4horsemen.git`, the obvious remedy for M1, still fetches
`origin`. Bootstrap uses `--source` only when creating a root, and this command requires an existing one, so the option never has an effect.
Correction: change bootstrap to fetch an explicit `--source`, or drop the option.

**M3. Tests 1 to 5 use a fake spawn.**
Rule: tests must cover the outcome the issue asks for.
Failure: every case passes while M1 and M2 hold, because they check forwarding and not what bootstrap fetches.
Correction: add a stale-`origin` step to the existing real-Git bootstrap test.

L1 also applies here, since the installed script is used. `--root` is not needed by the issue, and the two new files
wrap one child process that the existing `interactive` dependency can run.

### Antigravity

**A1. `src/update.ts` steps 1, 3 and 4: reimplement bootstrap in TypeScript.**
Rule: reuse the existing mechanism and make the smallest change that solves the issue. Bootstrap already owns the checkout
checks, fast-forward, Node selection, pnpm check, install and build.
Failure: two implementations of one procedure can drift. They already differ: bootstrap requires pnpm 12, while this
plan reads the major version from `packageManager`. A later bootstrap step added for new installs would be missing from `coord update`,
leaving updated installs unlike fresh ones.
Correction: run bootstrap and add only the source selection it lacks.

**A2. Source resolution: a local `origin` is recovered only with bootstrap ownership metadata.**
Rule: a stale local `origin` must not produce a false "up to date" result.
Failure: an install cloned from `/tmp/4horsemen-src` without `coord-bootstrap.json` (for example, cloned by hand and then
built with bootstrap) fetches the stale path and prints "already up to date".
Correction: use the official URL for this run whenever `origin` is local, and print the source. No ownership check is needed if `origin` is not rewritten.

**A3. Step 3: rewrite `remote.origin.url` and update `refs/remotes/origin/main`.**
Rule: keep the change within the issue, which asks for an update and not a change to saved Git configuration.
Failure: an owner who bootstrapped from a local clone on purpose, to review commits before installing them, has `origin`
switched to GitHub by the first update. Later updates then bypass that review clone.
Correction: fetch the chosen URL for one run and leave `origin` alone.

**A4. Step 4: `pnpm install` and `pnpm build` run through `runArgv`.**
Rule: a long owner-run command must show progress.
Failure: `runArgv` collects output until the process exits and passes on no terminal input. A slow install or a native
`node-pty` build therefore looks hung, whereas the current steps show live output.
Correction: use `CliDependencies.interactive`.

Scope: the ownership refactor in `src/install.ts`, the `installRoot` dependency, origin repair and the large failure matrix
in `test/update.test.ts` all follow from A1 and A3. They are unnecessary if bootstrap is reused. The stale staging-clone test
is a good one and covers the right case.

## Conclusion

Grok and Muse need revision: on an install made with the issue's own commands, both can fail or report success without
updating (G1, M1). Antigravity handles the main case, but duplicates bootstrap and changes saved Git configuration.

Codex and Claude both solve the main case with no new files and a real-Git regression test. Codex needs plain `git clone`
instead of `gh` (C1) and should respect fork origins (C2). Claude respects fork origins and needs no `gh`,
but runs the older installer once (L1). The best result combines them: choose the source from `origin`, falling back to
the official URL when it is local or missing; clone that source with Git into a private temporary directory; and run its
bootstrap with `--no-path` and an explicit source that bootstrap actually fetches.
