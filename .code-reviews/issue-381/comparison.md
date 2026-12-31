## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `4fa024a612de430caefd729b2ded27ee6e5b39b2` | 4 | 4 | 4 | 4 | 3 | 4 | 97.5 | 0 | 97.5 | none |
| codex | `e318d08ec6c56e328717dd757a5709bb449d8f5d` | 3 | 4 | 3 | 3 | 4 | 4 | 83.75 | 0 | 83.75 | none |
| antigravity | `0f1a38a74c187c57ab52cda3e787571b548ce4f9` | 4 | 4 | 3 | 4 | 2 | 4 | 91.25 | 0 | 91.25 | none |
| grok | `68f6ca4a9495296e7f099eef2bc231e28bf4436a` | 4 | 4 | 3 | 4 | 2 | 4 | 91.25 | 0 | 91.25 | none |
| muse | `817625668908a0932f2d90a6b5aaa4bd4397c881` | 3 | 4 | 3 | 4 | 3 | 4 | 85 | 0 | 85 | none |

- selected-plan from codex: `fac67ef3d5c6e2490d3e7ac3f16f90807e11b600`

- claude / Correctness / observed: src/cli.ts:663
  Finding: The update clones the selected source fresh, runs that clone's bootstrap with --update-from and --no-path, and returns the clone or bootstrap status; every implementation passed the same independent check `sh scripts/bootstrap.sh --root /tmp/coord-cmp-missing --update-from relative/path` with exit 1 and an absolute-path refusal.
- claude / Regression / observed: src/cli.ts:695
  Finding: A SIGINT handler is installed for the duration of the update and removed in the finally block, so interrupting the owner terminal lets the child report the interruption and the private temporary directory is still removed instead of being left under tmpdir.
- claude / Simplicity / risk: src/cli.ts:656
  Finding: Rule: source classification must stay readable enough that a future editor can tell remote, file: and local sources apart at a glance. The combined scheme regex plus the negated SCP-style regex at isRemoteSource decides the same boundary in two overlapping patterns, so a new source form can be added to one pattern and silently missed by the other.
- codex / Correctness / observed: src/cli.ts:666
  Finding: Rule: a failed HEAD read must surface as a sanitized stage error that names the failing step. head() uses gitShaSchema.parse on the rev-parse output, so a non-SHA result throws the raw Zod validation error through runCli instead of the stage message the other reads produce.
- codex / Regression / risk: src/cli.ts:676
  Finding: Rule: cancelling a long clone or build must not leave the private coord-update- directory behind. No SIGINT handler surrounds the try/finally, so a terminal Ctrl-C that kills the parent process before the finally runs leaves the temporary checkout in tmpdir.
- codex / Test quality / observed: test/bootstrap.test.ts:281
  Finding: Rule: a test for rejection-before-cloning must prove nothing was cloned, not only that a message appeared. The option-like --source case asserts only that stderr contains "invalid --source"; a regression that cloned first and rejected afterwards would still pass this case.
- antigravity / Correctness / observed: src/cli.ts:1915
  Finding: The inline update gives every stage (HEAD read, origin read, clone, bootstrap) its own sanitized error with its exit status, resolves a relative COORD_SOURCE against the caller cwd, and returns the clone or bootstrap exit code unchanged.
- antigravity / Regression / risk: src/cli.ts:1969
  Finding: Rule: cancelling a long clone or build must not leave the private coord-update- directory behind. No SIGINT handler surrounds the try/finally, so a terminal Ctrl-C that kills the parent process before the finally runs leaves the temporary checkout in tmpdir.
- antigravity / Simplicity / risk: src/cli.ts:1915
  Finding: Rule: command dispatch should stay a thin routing layer so update behaviour can be read and tested in one place. The roughly 100-line update implementation lives inside runCli's try block rather than in a named helper like the other implementations, so every future dispatch change must be edited around it.
- grok / Correctness / observed: src/cli.ts:1931
  Finding: The update distinguishes HEAD-read, origin-read, clone and bootstrap failures with separate messages and statuses, treats a config exit 1 as a missing origin, and resolves every non-origin source against the caller cwd before cloning.
- grok / Regression / risk: src/cli.ts:1983
  Finding: Rule: cancelling a long clone or build must not leave the private coord-update- directory behind. No SIGINT handler surrounds the try/finally, so a terminal Ctrl-C that kills the parent process before the finally runs leaves the temporary checkout in tmpdir.
- grok / Simplicity / risk: src/cli.ts:1931
  Finding: Rule: command dispatch should stay a thin routing layer so update behaviour can be read and tested in one place. The roughly 110-line update implementation lives inside runCli's try block with four source-classification helpers beside it, so dispatch and update logic must be maintained together.
- muse / Correctness / observed: src/cli.ts:737
  Finding: Rule: the selected plan requires a nonzero child status to be propagated so clone and bootstrap failures stay distinguishable. The bootstrap status is returned unchanged, but a clone failure is thrown as a generic error and always becomes runCli exit 2, so the clone's own exit code reaches the owner only inside the message text.
- muse / Regression / risk: src/cli.ts:729
  Finding: Rule: cancelling a long clone or build must not leave the private coord-update- directory behind. No SIGINT handler surrounds the try/finally, so a terminal Ctrl-C that kills the parent process before the finally runs leaves the temporary checkout in tmpdir.
- muse / Simplicity / risk: src/cli.ts:691
  Finding: Rule: the category labels printed to the owner should be the same strings the code branches on. runCoordUpdate keeps the category as the internal tokens "origin", "COORD_SOURCE" and "public default" and translates them through a separate updateCategoryLabel helper, so a fourth category must be added in two places or it prints its raw token.
