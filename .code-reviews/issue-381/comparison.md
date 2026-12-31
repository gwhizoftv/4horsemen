## Comparison

Bound implementation pins: claude `4fa024a612de430caefd729b2ded27ee6e5b39b2`, codex `e318d08ec6c56e328717dd757a5709bb449d8f5d`, antigravity `0f1a38a74c187c57ab52cda3e787571b548ce4f9`, grok `68f6ca4a9495296e7f099eef2bc231e28bf4436a`, muse `817625668908a0932f2d90a6b5aaa4bd4397c881`.

Issue #381 asks coord to refresh the running install the way the owner currently does: replace a stale `/tmp/4horsemen-src` clone and rerun bootstrap. The selected plan requires argument-free `coord update` against `coordinatorSourceRoot`, Git clone of `main`, fresh-script `--update-from`, origin/COORD_SOURCE/public-default selection, hermetic child env with retained tokens, category-only reporting, SHA comparison, and private temp cleanup.

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `4fa024a612de430caefd729b2ded27ee6e5b39b2` | 4 | 3 | 4 | 3 | 4 | 4 | 91.25 | 0 | 91.25 | none |
| codex | `e318d08ec6c56e328717dd757a5709bb449d8f5d` | 4 | 3 | 4 | 3 | 4 | 4 | 91.25 | 0 | 91.25 | none |
| antigravity | `0f1a38a74c187c57ab52cda3e787571b548ce4f9` | 4 | 4 | 4 | 3 | 3 | 4 | 93.75 | 0 | 93.75 | none |
| grok | `68f6ca4a9495296e7f099eef2bc231e28bf4436a` | 4 | 4 | 4 | 4 | 4 | 4 | 100 | 0 | 100 | none |
| muse | `817625668908a0932f2d90a6b5aaa4bd4397c881` | 2 | 3 | 4 | 2 | 4 | 4 | 70 | 0 | 70 | none |

- selected-plan from codex: `fac67ef3d5c6e2490d3e7ac3f16f90807e11b600`

- claude / Coverage / observed: src/cli.ts:680
  Finding: requirement print only the source category origin, COORD_SOURCE or public default. Claude reports paraphrases such as "the installation's origin" and "the public default repository", so the required category tokens are not what the command prints.
- claude / Test quality / observed: test/bootstrap.test.ts:294
  Finding: requirement keep the ordinary origin fast-forward and dirty refusal, then recover with an unpushed second advance. The ordinary origin fast-forward remains, but the original dirty origin rerun is replaced by `--update-from` dirty refusal, so a regression in ordinary dirty origin updates would not be caught by this case.
- claude / Correctness / observed: src/cli.ts:663
  Finding: the update path follows remote origin, falls back for local and file origins, clones with separate argv, runs the fresh bootstrap with `--update-from` and `--no-path`, and returns child status.
- codex / Coverage / observed: src/cli.ts:416
  Finding: requirement include source precedence, an example and the running-root target in help. `coord --help` lists `coord update` but the help body never states precedence, an example, or the running-root target; those appear only in commandDescriptions for `coord help update`.
- codex / Test quality / observed: test/cli.test.ts:63
  Finding: requirement HTTPS fork success with changed SHA and unchanged version. The table checks SHA text on success but never asserts packageVersion, and the option-like `--source --help` case does not assert that cloning was skipped.
- codex / Correctness / observed: src/cli.ts:652
  Finding: source selection, hermetic env, clone argv, fresh bootstrap, SHA reporting and temp cleanup match the selected sequence, and clone failure returns the child status.
- antigravity / Test quality / observed: test/bootstrap.test.ts:294
  Finding: requirement keep the ordinary origin dirty refusal and then recover from an unpushed source tip. Ordinary fast-forward remains, but dirty refusal is exercised only on the `--update-from` path after origin is rewritten, so ordinary dirty origin reruns are no longer covered by this case.
- antigravity / Simplicity / observed: src/cli.ts:1915
  Finding: the update sequence is inlined in runCli with extra staging checks and a restrictive SCP regex, which is harder to follow than a small helper while still delivering the required behavior.
- antigravity / Coverage / observed: docs/setup-workspace.md:62
  Finding: help, docs, CLI routes and bootstrap `--update-from` cover the approved plan, including local-fork COORD_SOURCE guidance and recovery.
- grok / Test quality / observed: test/cli.test.ts:4710
  Finding: the CLI table covers the four required source routes, child argv, sanitized env, sentinel leakage, cleanup and SHA reporting, and the bootstrap case keeps ordinary dirty origin refusal before missing-origin recovery.
- grok / Coverage / observed: src/cli.ts:417
  Finding: help states source precedence, an example and the running-root target, and docs cover Git without gh, launcher preservation, trusted code, cleanup and recovery.
- muse / Correctness / observed: src/cli.ts:737
  Finding: requirement propagate nonzero child status. A failed clone throws, and runCli maps that throw to exit 2, so a clone status such as 43 is not returned to the caller.
- muse / Test quality / observed: test/cli.test.ts:1887
  Finding: requirement distinct statuses for clone failure. The public-default clone-failure case expects exit 2, so the test would still pass if the child status were discarded.
- muse / Coverage / observed: docs/setup-workspace.md:141
  Finding: requirement document recovery with SOURCE, ROOT, mktemp cleanup and the advanced installer command. Muse describes recovery in prose and omits the SOURCE/ROOT subshell snippet required by the plan.
- muse / Correctness / observed: test/bootstrap.test.ts:306
  Finding: bootstrap recovery keeps ordinary origin dirty refusal, leaves the second advance unpushed, and checks that origin stays the missing path.
