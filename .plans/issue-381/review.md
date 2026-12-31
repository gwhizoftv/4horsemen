# Issue 381 plan review

Bound plans:

- codex `e83046e29e11b9d11491328fd93b1f90be529939`
- claude `aa7facb45349e45d3990faf464d8d635d833e2c2`
- grok `a7bce656d8c9a95780191cb94bd28d3b736722e5`
- muse `3853da7b1faa0aa0dd085072ea078d1b2ef3ab96`
- antigravity `8d41f36a83dfa3e9c0f90b36fbae741e91848dc2`

The issue asks `coord` to replace the owner's update sequence: recreate a
fresh `gwhizoftv/4horsemen` clone and run that clone's
`scripts/bootstrap.sh --source` against the current install. An existing
install created with `--source` pointing at a local clone has that local
path as `origin`. Current bootstrap ignores `--source` when the install
root already exists and always runs `git fetch origin main`
(`scripts/bootstrap.sh` existing-root branch). A plan that only fetches
`origin` therefore fails the issue's own workflow once that local clone is
deleted or stale.

## Findings

### Codex `e83046e29e11b9d11491328fd93b1f90be529939`

Codex stays on the issue, reuses bootstrap's cleanliness, `main`,
fast-forward, install, and build path, adds no new module, and proposes
focused CLI and bootstrap tests. The `--update-from` fetch is the right
response to bootstrap ignoring `--source` on an existing root. Two claims
still fail if the plan is followed as written.

1. Plan claim: Reuse and Scope — run
   `gh repo clone gwhizoftv/4horsemen <dir>/src -- --branch main` and the
   cloned bootstrap through `CliDependencies.interactive` /
   `defaultInteractive`. Rule: `coord update` must be able to clone the
   sources it names, using the credentials the owner already uses for
   GitHub Git operations. Failure: `defaultInteractive` spawns with
   `withoutAmbientTokens()`, which deletes `GH_TOKEN`, `GITHUB_TOKEN`,
   `GH_ENTERPRISE_TOKEN`, and `GITHUB_ENTERPRISE_TOKEN`. An owner whose
   only GitHub credential is `GH_TOKEN` cannot complete the planned
   `gh repo clone`, so `coord update` fails before bootstrap runs. The
   command also requires `gh` even though bootstrap itself clones with
   Git and needs no GitHub CLI. Smallest correction: spawn `git clone`
   or `gh` with the caller's environment, not `defaultInteractive`.

2. Plan claim: Reuse and Scope and Risks — always clone official
   `gwhizoftv/4horsemen` and fast-forward the running install from that
   checkout. Rule: updating an install must not silently replace the
   remote that install already tracks. Failure: an install whose
   `origin` is a fork URL is fast-forwarded from official `main`
   whenever that history allows it, so `coord update` moves the fork
   install onto upstream. Smallest correction: clone the install's
   remote `origin` when it is a URL, and use the official GitHub source
   only when `origin` is missing or is a local path that is gone or
   stale.

### Claude `aa7facb45349e45d3990faf464d8d635d833e2c2`

Claude correctly identifies that a local `origin` left by
`--source /tmp/4horsemen-src` makes a naive bootstrap rerun fail or
no-op. It reuses bootstrap, adds no new module, and the extended
bootstrap test would fail on the current ignored-`--source` behavior.
Two claims still fail if the plan is followed as written.

1. Plan claim: Proposed behavior — run
   `sh <root>/scripts/bootstrap.sh --root <root> --no-path [--source <url>]`
   from the currently installed tree, and Risks — a bootstrap change
   takes effect on the next run. Rule: the issue's update sequence runs
   the bootstrap script from the newly obtained sources, because that
   script owns fetch, install, and build. Failure: after `main` changes
   `scripts/bootstrap.sh`, the first `coord update` still executes the
   old installed script. New sources can land while the old install and
   build steps run, which is the gap the owner's fresh-clone procedure
   avoids. Smallest correction: obtain the new tree first, then run
   that tree's `scripts/bootstrap.sh` against the install.

2. Plan claim: Proposed behavior step 2 — a local `origin` (absolute
   path or `file:` URL) is not trusted, so pass `--source` with
   `COORD_SOURCE` or `https://github.com/gwhizoftv/4horsemen.git`.
   Rule: a still-present local `origin` is the source that install was
   created from, including the documented inspect-first
   `bootstrap --source <local-clone>` path. Failure: a private-fork
   install whose `origin` is an existing local clone is updated from
   public GitHub unless the owner has set `COORD_SOURCE`. If the fork
   can fast-forward to public `main`, the install moves off the fork.
   Smallest correction: if the local `origin` still exists, fetch from
   it, or from that clone's own remote URL; use the public GitHub
   default only when the local path is missing.

### Grok `a7bce656d8c9a95780191cb94bd28d3b736722e5`

Grok stays close to the owner's steps, runs the cloned bootstrap, and
justifies `src/update.ts` and `test/update.test.ts`. The tests are
focused, but they mock `origin` and never exercise a local or missing
`origin`, so they would pass while the issue workflow still fails.

1. Plan claim: introduction and `src/update.ts` steps 2–5 — clone
   `main` from the install's `origin`, then run the cloned bootstrap
   with `--source` set to that clone; Reuse and Scope also states that
   bootstrap ignores `--source` when the install root already exists.
   Rule: `coord update` must refresh the install from current GitHub
   `main` in the workflow the issue describes, including an install
   whose `origin` is the temporary local clone. Failure: bootstrap
   created that install with
   `git clone --branch main /tmp/4horsemen-src <root>`, so `origin` is
   `/tmp/4horsemen-src`. The owner's sequence deletes that path
   (`rm -rf /tmp/4horse*`). Followed as written, `coord update` clones
   the missing `origin` and fails. If a stale `/tmp/4horsemen-src`
   remains, the clone and the later `git fetch origin main` succeed
   without GitHub's new commits, and the command can report success
   while the install stays behind. The fresh temporary clone never
   becomes the fetch source, because existing-root bootstrap still
   fetches `origin`. Smallest correction: when `origin` is a missing or
   local path, obtain current `main` from the upstream GitHub remote
   (or from that local clone's own `origin`), and fast-forward the
   install from that fetched tree rather than from the stale local
   `origin`.

### Muse `3853da7b1faa0aa0dd085072ea078d1b2ef3ab96`

Muse reuses bootstrap, keeps Git logic out of TypeScript, and proposes
focused unit tests. The new files are justified. The plan does not
change bootstrap, and that is the failure.

1. Plan claim: Reuse and Scope — invoke
   `sh <root>/scripts/bootstrap.sh --root <root>`, and Alternatives
   Rejected — bootstrap's existing-root path already fetches and
   fast-forwards the install. Rule: `coord update` must update an
   install produced by the issue's `--source /tmp/4horsemen-src`
   bootstrap, including after that temporary clone is removed.
   Failure: existing-root bootstrap runs `git fetch origin main` and
   ignores `--source`. With `origin` equal to deleted
   `/tmp/4horsemen-src`, `coord update` fails. With a stale leftover
   clone, bootstrap fast-forwards to yesterday's local `main` and can
   exit 0 while GitHub has moved. Smallest correction: same as the
   grok finding — obtain current upstream `main` and make the existing
   install fast-forward from that tree.

2. Plan claim: Behaviour step 1 — `--source <git-url-or-path>` is
   forwarded verbatim to `bootstrap.sh` when supplied. Rule: a
   documented `coord update --source` value must select the commits
   the existing install receives. Failure: current bootstrap uses
   `--source` only when creating a missing install root. On the
   existing install `coord update` targets, `--source` is ignored, so
   `coord update --source https://github.com/gwhizoftv/4horsemen.git`
   still fetches the stale or missing local `origin`. Smallest
   correction: either change bootstrap so an explicit existing-root
   source is fetched, or do not advertise `--source` as an update
   control.

3. Plan claim: Reuse and Scope — run the installed
   `<root>/scripts/bootstrap.sh`. Rule: the issue runs bootstrap from
   the newly cloned sources. Failure: the first update after
   `scripts/bootstrap.sh` changes on `main` still executes the old
   installed script, so new bootstrap install or build steps are
   skipped. Smallest correction: run bootstrap from the newly obtained
   tree.

### Antigravity `8d41f36a83dfa3e9c0f90b36fbae741e91848dc2`

Antigravity handles the stale local-clone `origin` case and keeps
fail-closed dirty / non-`main` / `--ff-only` behavior. The origin-repair
design is aimed at the issue workflow. The plan does not reuse the
existing update engine, and the tests re-cover bootstrap.

1. Plan claim: Exact file list to be created, `src/update.ts` steps
   1–4, and Reuse and Scope — `scripts/bootstrap.sh` stays unchanged
   while `updateCoord` reimplements worktree checks, fetch,
   fast-forward, Node selection, pnpm verification,
   `pnpm install --frozen-lockfile`, and `pnpm build`. Rule: the
   implementation must reuse existing functions and mechanisms; the
   smallest change that solves the issue is required; working update
   architecture stays in `scripts/bootstrap.sh`. Failure: `coord update`
   and bootstrap become two installers. Bootstrap currently requires
   pnpm `12.x.x`, selects Node through `scripts/lib/node-runtime.sh`,
   and owns dirty, branch, divergence, and launcher refusals. The
   planned TypeScript path reads a pnpm major from `packageManager`
   and skips bootstrap's tool checks. A later bootstrap fix does not
   apply to `coord update`, and the two paths can accept or refuse
   different installs. Smallest correction: keep bootstrap as the
   update engine; add only the missing piece that lets an existing
   install fast-forward from newly obtained sources when `origin` is
   a local or missing path.

2. Plan claim: Tests — `test/update.test.ts` rejects non-worktree,
   dirty worktree, non-`main`, detached HEAD, non-fast-forward,
   missing Node selector, wrong-major pnpm, failed install, and failed
   build. Rule: propose the fewest focused tests, reuse existing test
   support, and do not duplicate coverage that already exists.
   Failure: `test/bootstrap.test.ts` already covers fast-forward and
   dirty refusal for the real update engine. Re-testing those
   refusals, plus pnpm and build failures, is required only because
   the plan replaced bootstrap. The suite is larger than the issue
   needs. Smallest correction: drop the reimplementation tests and
   keep CLI dispatch plus one real case that updates an install whose
   `origin` is a stale or deleted local clone.

## Conclusion

No bound plan is ready to implement as written.

Codex `e83046e29e11b9d11491328fd93b1f90be529939` is the closest reuse of
the owner's sequence: fresh clone, then that clone's bootstrap, with an
explicit fetch into the existing install. It still runs `gh` through
`defaultInteractive`, which strips `GH_TOKEN`, and it always updates
from official `gwhizoftv/4horsemen`.

Claude `aa7facb45349e45d3990faf464d8d635d833e2c2` correctly treats a
local `origin` as unusable when it is only a leftover temp path, and
its bootstrap `--source` change is justified. It still runs the
installed bootstrap, and it treats every local `origin` as public
GitHub even when that local clone still exists.

Grok `a7bce656d8c9a95780191cb94bd28d3b736722e5` and Muse
`3853da7b1faa0aa0dd085072ea078d1b2ef3ab96` do not solve the issue
workflow. Both ultimately fast-forward from the install's `origin`.
After `--source /tmp/4horsemen-src`, that `origin` is the temporary
clone the owner deletes or leaves stale. Muse's forwarded `--source`
does not change that, because current bootstrap ignores `--source` on
an existing root.

Antigravity `8d41f36a83dfa3e9c0f90b36fbae741e91848dc2` does address
stale bootstrap-owned local origins, but it replaces bootstrap with a
second TypeScript installer and then tests that duplicate path.

A selectable plan needs to obtain current `main` independently of a
deleted or stale local `origin`, run the bootstrap from those new
sources against the running install, and keep bootstrap as the only
install and build implementation.
