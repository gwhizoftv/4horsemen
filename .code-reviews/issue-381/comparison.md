## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `4fa024a612de430caefd729b2ded27ee6e5b39b2` | 4 | 4 | 4 | 4 | 4 | 4 | 100 | 0 | 100 | none |
| codex | `e318d08ec6c56e328717dd757a5709bb449d8f5d` | 4 | 4 | 4 | 3 | 4 | 4 | 96.25 | 0 | 96.25 | none |
| antigravity | `0f1a38a74c187c57ab52cda3e787571b548ce4f9` | 2 | 4 | 4 | 4 | 4 | 4 | 82.5 | 0 | 82.5 | none |
| grok | `68f6ca4a9495296e7f099eef2bc231e28bf4436a` | 3 | 3 | 4 | 3 | 4 | 4 | 82.5 | 0 | 82.5 | none |
| muse | `817625668908a0932f2d90a6b5aaa4bd4397c881` | 1 | 3 | 4 | 3 | 4 | 4 | 65 | 0 | 65 | Correctness |

- selected-plan from codex: `fac67ef3d5c6e2490d3e7ac3f16f90807e11b600`

All five pins stay within the five approved product paths, reuse bootstrap's existing clean-main and fast-forward checks, and keep workspace lifecycles intact. All extend the CLI and real Git bootstrap fixtures without adding dependencies. Each exercises the missing-origin recovery with a commit available only from the new source. The coordinator supplied no check results for these pins. Ratings reflect inspection and the isolated checks described below. No candidate suite was run for this comparison.

- claude / Correctness / observed: src/cli.ts:700
  Finding: The source selected for cloning must supply both the installer and the update. The clone destination feeds both arguments, clone and bootstrap statuses propagate separately, and cleanup runs before the final HEAD read. The temporary SIGINT listener lets cleanup run when the foreground child is interrupted.
- claude / Test quality / observed: test/cli.test.ts:4250
  Finding: The fork test checks the exact local origin lookup as well as clone arguments. Reading a different configuration key would fail the assertion even if the fake returned the same URL.
- codex / Correctness / observed: src/cli.ts:679
  Finding: A stale staging path must never decide which installer runs. The selected source is cloned privately, its bootstrap receives the same checkout and running root, and the finally block removes only the allocated directory.
- codex / Test quality / risk: test/cli.test.ts:95
  Finding: Source selection tests should distinguish the installation's local origin from unrelated configuration. The mock returns the fork for any config command, so a typo in remote.origin.url would still pass while real fork installs fell back to public main.
- antigravity / Correctness / observed: src/cli.ts:663
  Finding: SCP-style origins must preserve valid SSH aliases. Running the extracted isGitRemoteUrl predicate in Node returned false for x:fork.git because the bare host pattern requires two characters. With no override this selects the public installer for a fork using a one-character alias.
- antigravity / Test quality / observed: test/bootstrap.test.ts:308
  Finding: Recovery must advance the existing install and preserve its missing origin. The test checks both after removing the fixture dirt and separately exercises conflicting options without another repository.
- grok / Correctness / risk: src/cli.ts:1983
  Finding: The staging checkout must be absolute before the child changes directory. With TMPDIR=tmp, join preserves the relative prefix. Git runs inside the new directory and receives a destination prefixed by that same directory again, and bootstrap requires an absolute update path.
- grok / Coverage / risk: docs/setup-workspace.md:134
  Finding: Manual recovery must run bootstrap only after a successful private clone. The subshell continues on failure, so failed mktemp can direct clone and bootstrap to /src and a failed clone still invokes the installer.
- grok / Test quality / observed: test/bootstrap.test.ts:307
  Finding: The planned second advance should exercise recovery without redundant events. The test pushes the second advance and creates a third commit after another dirty refusal. Leaving the second advance unpushed exercises the same missing-origin boundary with fewer Git operations.
- grok / Regression / observed: scripts/bootstrap.sh:167
  Finding: The new fetch uses the fresh checkout and FETCH_HEAD only in update mode. Ordinary reruns retain the origin/main path.
- muse / Correctness / critical: src/cli.ts:675
  Finding: Reject a blank override before resolving a local path. Running the extracted runCoordUpdate in Node with a local origin, empty COORD_SOURCE and cwd /product recorded git clone of /product followed by sh on its cloned bootstrap. The injected children recorded argv only. A caller repository with main and that script would supply executable installer code instead of receiving a validation error.
  Repair: Validate the raw override before resolve, including whitespace and leading dashes. Assert zero clone and bootstrap calls for rejected input.
- muse / Correctness / risk: src/cli.ts:730
  Finding: Temporary checkout paths must be absolute. A relative TMPDIR makes the clone destination relative to the child directory again and violates the absolute --update-from contract.
- muse / Coverage / observed: src/cli.ts:737
  Finding: The command must propagate the clone status. Throwing instead routes all nonzero clone results through the CLI error exit of 2. The test at test/cli.test.ts:1887 expects 2 for clone exit 43.
- muse / Test quality / observed: test/bootstrap.test.ts:308
  Finding: The recovery fixture needs only the second unpushed advance. Pushing it and creating a fourth version repeats commit work without isolating a new failure mode.
- muse / Regression / observed: test/bootstrap.test.ts:322
  Finding: A one-run source must leave saved configuration intact. The test explicitly checks the missing origin URL after the successful update.
