# Issue 381 — Update the running coord installation

## Exact File List to be changed or deleted

- `src/cli.ts` — Add `coord update` to general help and commandDescriptions. Dispatch inside runCli's try block after help/version and before workspace resolution. Reject any remaining arguments before I/O. Use coordinatorSourceRoot as the explicit install root even when invoked through a symlink from a product directory.
- `scripts/bootstrap.sh` — Add a narrowly scoped `--update-from <absolute-local-checkout>` option to parsing and usage. Require an existing install and a valid absolute source directory in this mode. After the existing worktree, cleanliness and main checks, fetch main from that quoted directory and merge FETCH_HEAD with --ff-only. Fail immediately on fetch or merge error. Leave ordinary clone, --source and origin/main reruns unchanged. Share the remaining runtime selection, frozen install, build and output checks.
- `test/cli.test.ts` — Cover command dispatch, child arguments, exit status and cleanup.
- `test/bootstrap.test.ts` — Exercise the new fetch path with an unavailable origin.
- `docs/setup-workspace.md` — Under Bootstrap once, show `coord update` from any directory and `coord --version` afterward. Explain the official main source, GitHub CLI access, clean main and build prerequisites, unchanged launcher and origin, and manual bootstrap for older versions or forks. Recommend updating between runs.

No deletions.

## Exact file list to be created

None. The temporary checkout exists only during execution.

## Reuse and Scope

Use CliDependencies.interactive and its defaultInteractive implementation for both argv calls with inherited terminal streams. Create a private directory with mkdtempSync under tmpdir and resolve its absolute path. Within try/finally run `gh repo clone gwhizoftv/4horsemen <dir>/src -- --branch main` from the private directory. Return any nonzero result immediately. Then await `sh <dir>/src/scripts/bootstrap.sh --root <coordinatorSourceRoot> --update-from <dir>/src --no-path` from the same directory and return its status. Use rmSync recursively with force on the allocated directory alone in finally, including on spawn errors. Let runCli report exceptions. Await the second child before cleanup.

Reuse the existing bootstrap safety checks and build pipeline. The new option distinguishes an explicit one-run fetch from normal --source semantics. No new module, dependency, worker, workspace configuration or agent update behavior is needed. Reuse the CLI suite's vi spies and filesystem assertions and the bootstrap suite's fixture, bootstrap, git and headOf helpers with fake pnpm.

## Tests

- In `test/cli.test.ts`, inject interactive into runCli outside a workspace. Check ordered argv, official source, actual repoRoot, private directory existence during bootstrap, propagated distinctive bootstrap failure code and removal after return. A second case returns a clone failure and asserts one call, its code and cleanup. Check help and invalid arguments without launching children. No network or real install.
- In `test/bootstrap.test.ts`, extend the clean fast-forward and dirty refusal test. Keep its ordinary origin update. For the second advance point the install's origin at a missing path, use --update-from with input.source for the dirty refusal, then remove only the fixture dirt and retry that same advance cleanly. Assert the new HEAD and unchanged missing origin URL. Two advances distinguish ordinary reruns from recovery with a stale remote. Reuse the same real Git fixture because fetch and fast-forward semantics matter.
- During implementation run `pnpm exec vitest run --config vitest.system.config.ts test/cli.test.ts test/bootstrap.test.ts` in full. Baseline lacks both the command and the new bootstrap option.

## Alternatives Rejected

Running the installed bootstrap alone misses upstream installer changes. Passing only --source to a fresh script still fetches origin on existing installs. The issue's previous clone may have been deleted or may contain yesterday's main. Rewriting origin would permanently change user configuration. Fixed temporary names and wildcard deletion risk unrelated files.

## Risks and Mitigations

This executes upstream code with the caller's permissions. Identify the official repository in help and docs and retain the inspect-first manual workflow for other sources. Use separate argv elements for paths containing spaces. Skip link creation to preserve custom installations. A build failure after fast-forward can leave the checkout advanced. Surface the failing status and advise correcting the reported prerequisite and rerunning bootstrap without resetting local work. No running coordinator is restarted.

## Conclusion

One command obtains the latest main bootstrap and updates the installation that launched it, even when its original temporary source is gone.
