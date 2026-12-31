# Issue 381 — Update the running coord installation

Revision of e83046e29e11b9d11491328fd93b1f90be529939.

## Exact File List to be changed or deleted

- `src/cli.ts` — Register argument-free `coord update` in help, commandDescriptions and runCli's try block before workspace lookup. Include source precedence, an example and the running-root target in help. Reject extra arguments before I/O. Implement the sequence below.
- `scripts/bootstrap.sh` — Add `--update-from <absolute-local-checkout>` to parsing and usage. Validate sources as described below and add one fetch branch inside existing-root handling.
- `test/cli.test.ts` — Exercise dispatch, source selection, process boundaries, reporting and cleanup with injected dependencies.
- `test/bootstrap.test.ts` — Extend the existing real fast-forward and dirty refusal case.
- `docs/setup-workspace.md` — Under Bootstrap once, document usage from any directory, source precedence including local forks, Git access without gh login, running-root and launcher behavior, clean main prerequisites, trusted code execution, temporary cleanup and recovery below. Older installations need one manual upgrade to acquire this command. Recommend updating between runs.

No deletions.

## Exact file list to be created

None. Only the command's private temporary checkout exists during execution.

## Reuse and Scope

1. Use coordinatorSourceRoot, independent of caller directory and COORD_INSTALL_ROOT. Use CliDependencies.processRunner or runArgv for captured Git operations with explicit cwd and env. Build a copy with hermeticGitEnv(io.env), removing any remaining GIT_CONFIG* keys and CDPATH. Preserve caller credentials including GH_TOKEN and GITHUB_TOKEN. Apply this environment to every update child including sh. For terminal bootstrap reuse the spawn, error and close handling of defaultInteractive by extracting its body into a local env-taking function. Keep defaultInteractive as the unchanged two-argument behavior using withoutAmbientTokens(). Allow the injected interactive callback an optional third env argument and use it or the env-taking function directly for update. Other commands keep their defaults.
2. In the install read HEAD via git rev-parse --verify HEAD and remote.origin.url via git config --local --get. Treat config exit 1 as absent and stop on other errors. Use a non-file scheme:// URL or SCP-style [user@]host:path directly. Check file: first. Treat absolute and relative filesystem paths, file: URLs and missing origin as fallback cases, regardless of whether a previous temporary clone still exists. For these use COORD_SOURCE if defined, otherwise https://github.com/gwhizoftv/4horsemen.git. Tell local fork owners to set COORD_SOURCE explicitly. Never follow a temporary directory's own Git configuration. Reject blank and leading-dash selected values before cloning. Resolve relative filesystem overrides against io.cwd with path.resolve before changing cwd. Preserve Git URLs. Print only the source category (origin, COORD_SOURCE or public default).
3. Allocate a private absolute directory with mkdtempSync under tmpdir. Inside try/finally await `git clone --branch main -- <source> <dir>/src` there. Pass separate argv elements. Capture clone output and report only stage and status on failure, including sanitized exceptions without raw command, URLs or child diagnostics. Do not proceed after failure. Await `sh <dir>/src/scripts/bootstrap.sh --root <coordinatorSourceRoot> --update-from <dir>/src --no-path` there with inherited stdio. The installer sees only local path arguments. Never echo source values in updater diagnostics. Propagate nonzero child status, map signals to failure and always remove only the allocated directory with recursive forced rmSync after children finish, including on exceptions.
4. In bootstrap reject empty or option-like explicit --source before Git, including on initial clone. For --update-from require a nonempty absolute directory and existing install before any creation, reject conflicting --source, and leave ordinary --source semantics intact. No source cd is necessary. Keep existing worktree-root, clean and main checks. Then in update mode run `git -C "$root" fetch "$update_from" refs/heads/main` and only on success `git -C "$root" merge --ff-only FETCH_HEAD`. Preserve the ordinary origin/main branch verbatim. Never change saved remotes. Share runtime selection, frozen install, build and dist check. --no-path preserves the launcher.
5. After success read HEAD again at the same root. Compare full SHAs and report short before/after IDs or unchanged HEAD, with packageVersion for the result. A same-version advance counts. No success on failed reads or child failure. The next invocation loads the new build. Leave agent updates, running coordinators, workspaces and scheduling untouched.

## Tests

- In `test/cli.test.ts` use runCli, vi.fn, injected ProcessRunner and interactive with a disposable cwd. One table covers distinct routes. HTTPS fork with a sentinel credential succeeds with changed SHA and unchanged version. Absolute /tmp/4horsemen-src selects the public default and fails cloning. A file: origin uses a relative COORD_SOURCE resolved against caller cwd and fails bootstrap. Missing origin selects the public default and succeeds with unchanged SHA. Check exact clone and fresh-script argv, order, root, sanitized env and retained token, no bootstrap after clone failure, distinct statuses, SHA reporting, and private directory removal. Include a sentinel in simulated clone stderr and assert no leakage in captured output. Check help and rejected arguments without spawning. No network or live install.
- In `test/bootstrap.test.ts` reuse fixture, bootstrap, git, headOf and fake pnpm. Keep the ordinary origin fast-forward. For the second advance leave the new commit in input.source without pushing, set the install origin to a missing path and use --update-from with input.source as the fresh main checkout. Verify dirty refusal and unchanged HEAD, remove only the fixture dirt and retry cleanly. Assert HEAD equals the new source tip and origin remains the missing path. Two advances distinguish ordinary reruns from recovery. Reuse the existing repositories because actual Git fetch and fast-forward semantics matter. Check option-like --source rejection cheaply with plainFixture before cloning.
- Baseline lacks the command, update option and explicit option-like source guard. During implementation run `pnpm exec vitest run --config vitest.system.config.ts test/cli.test.ts test/bootstrap.test.ts` in full. No product suite for this plan.

## Alternatives Rejected

The installed script can apply obsolete prerequisites after a merge. Ordinary --source does not redirect existing installs. A separate update mode preserves ordinary reruns. Reimplementing bootstrap in TypeScript duplicates safeguards. Wildcard deletion risks unrelated data. A saved temporary path may have changed owners since installation.

## Risks and Mitigations

The chosen upstream supplies executable code. Use trusted remotes and credential helpers. A build failure may leave HEAD advanced. Correct the reported prerequisite and rerun update. If the launcher cannot start, document a manual recovery from a clean shell using the same trusted source selection and absolute install root. Set SOURCE privately to the chosen URL or absolute path and ROOT to the running installation. In a subshell create a fresh private directory with mktemp -d, arrange EXIT cleanup of only that directory, clone main there with Git and on success run `sh "$ROOT/scripts/bootstrap.sh" --root "$ROOT" --update-from "$dir/src" --no-path` using the advanced installer. Do not print credentials or reset local work.

## Conclusion

Use one fresh main checkout for both installer and fetch, keeping the installed origin and launcher intact even when the old staging clone is gone.

## Review Dispositions

Reviews of the selected plan, incorporated as follows.

- Codex dff9ec10edfffc727d672f9301bb3c4cfc078752 finding 5 and Claude 90a3fe90a77bf36034dd533a8fe09f90448c42b3 C1 and C2 — steps 2–3 and CLI tests replace gh and honor remote forks.
- Grok 476cbb2725ac7194515ba67a8d0c3ffa16cfafb4 findings 1–2 and Muse 3c8c3568c103a9972d2ca970ec26e9d8ab8d679e combined finding — steps 1–4 preserve Git access, fork selection and fresh bootstrap. Local origins follow the explicit fallback boundary below.
- Antigravity 918c9da8c91172b77c62ead9275a6f0b829a2d10 findings 1–2 — steps 1–3 and injected tests cover both child environments, credentials and Git source selection.

Ballot changes from e742492b42f58d56cc0e2220e17a04e3a262acac are incorporated except for the specific conflict below.

- [ballot:claude#1] [ballot:grok#1] [ballot:muse#1] [ballot:grok#2] [ballot:codex#4] [ballot:antigravity#4] — steps 1 and 3 use plain Git and isolated caller environments for both processes.
- [ballot:claude#2] [ballot:grok#3] [ballot:codex#2] [ballot:antigravity#1] — step 2, help, docs and file: test specify remote precedence and local fallback.
- [ballot:muse#2] — incorporated remote fork selection and unchanged origin. Reject consulting the local staging checkout's upstream before COORD_SOURCE. This conflicts with Claude and Grok's explicit fallback order and could execute a replacement directory owner's bootstrap with caller credentials. The absolute-path test requires public fallback without querying the staging repository. Local fork owners select their trusted upstream explicitly.
- [ballot:codex#1] [ballot:claude#3] [ballot:grok#6] [ballot:antigravity#3] — category-only reporting, captured Git errors, sentinel assertions and private recovery variables in steps 2–3, Tests and Risks.
- [ballot:codex#3] [ballot:antigravity#2] — steps 1–4 validate sources and resolve paths without shell directory capture, eliminating CDPATH output.
- [ballot:codex#5] [ballot:antigravity#5] — step 5 and CLI tests compare commit IDs.
- [ballot:codex#6] — step 3 runs the new installer immediately and Risks covers launcher-independent retry.
- [ballot:grok#4] [ballot:grok#5] [ballot:claude#4] [ballot:muse#3] — steps 3–4 and both test files retain private cleanup, exact argv, source cases and real missing-origin recovery.
