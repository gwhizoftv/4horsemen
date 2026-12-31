## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `4fa024a612de430caefd729b2ded27ee6e5b39b2` | 4 | 4 | 4 | 3 | 4 | 4 | 96.25 | 0 | 96.25 | none |
| codex | `e318d08ec6c56e328717dd757a5709bb449d8f5d` | 4 | 4 | 4 | 3 | 4 | 4 | 96.25 | 0 | 96.25 | none |
| antigravity | `0f1a38a74c187c57ab52cda3e787571b548ce4f9` | 4 | 4 | 4 | 4 | 3 | 4 | 97.5 | 0 | 97.5 | none |
| grok | `68f6ca4a9495296e7f099eef2bc231e28bf4436a` | 3 | 4 | 4 | 2 | 3 | 4 | 81.25 | 0 | 81.25 | none |
| muse | `817625668908a0932f2d90a6b5aaa4bd4397c881` | 2 | 3 | 4 | 2 | 3 | 4 | 67.5 | 0 | 67.5 | none |

- selected-plan from codex: `fac67ef3d5c6e2490d3e7ac3f16f90807e11b600`

Verification status: no coordinator check results were recorded in this action for any of the five pins; missing results are reported as missing, not as a pass. All five implementations stay strictly within the five approved paths (`docs/setup-workspace.md`, `scripts/bootstrap.sh`, `src/cli.ts`, `test/bootstrap.test.ts`, `test/cli.test.ts`), pass `sh -n scripts/bootstrap.sh`, keep `docs/setup-workspace.md` free of machine-specific paths, add no new files or dependencies, and preserve `defaultInteractive`, ordinary `bootstrap.sh` `origin/main` reruns, and existing coordinator architecture.

- claude / Correctness / observed: repro PATH=/usr/bin:/bin sh scripts/bootstrap.sh --root /tmp/coord-check-nope --update-from /tmp --no-path | exit 1
  Finding: scripts/bootstrap.sh:81-84 validates `--update-from` conflicts and an existing `--root` directory before `missing_tools`, immediately reporting `--update-from requires an existing install` rather than failing on missing tools first, and src/cli.ts:690-691 registers a temporary `SIGINT` handler so Ctrl-C during clone/bootstrap still lets `finally` remove the temporary directory.
- claude / Test quality / observed: test/cli.test.ts:4277
  Finding: test/cli.test.ts:4277 verifies the short SHA transition (`Updated coord from aaaaaaaa to bbbbbbbb` / `already up to date at aaaaaaaa`) without asserting that `packageVersion` appears in the output, and test/bootstrap.test.ts:317 checks only option-like `--source` without exercising `--update-from` conflict, relative-path, or missing-root refusals; illustrative test: add `expect(text).toContain(packageVersion(repoRoot))` in the success branch and a loop over invalid `--update-from` arguments in `test/bootstrap.test.ts`.
- codex / Simplicity / observed: src/cli.ts:652-694
  Finding: src/cli.ts:652-694 delivers the entire update path in a concise 43-line `updateCoord` helper reusing `hermeticGitEnv`, `gitShaSchema`, `packageVersion`, and `spawnInteractive`, and test/cli.test.ts:83 asserts the exact sanitized `childEnv` object.
- codex / Test quality / observed: test/bootstrap.test.ts:282
  Finding: test/bootstrap.test.ts:282 checks only `stderr` containing `invalid --source` without asserting a non-zero exit status or that no clone directory was created; additionally, test/cli.test.ts:74 checks `GH_TOKEN` retention without `GITHUB_TOKEN` and does not assert `packageVersion` in success output; illustrative test: assert `result.status === 1` and `existsSync(root) === false` in `test/bootstrap.test.ts` and include `GITHUB_TOKEN` plus `packageVersion(repoRoot)` in `test/cli.test.ts`.
- antigravity / Test quality / observed: test/cli.test.ts:4710-4890
  Finding: test/cli.test.ts:4710-4890 and test/bootstrap.test.ts:309-321 cover all four planned CLI source/failure routes, both `GH_TOKEN` and `GITHUB_TOKEN` retention, `GIT_DIR`/`GIT_WORK_TREE`/`GIT_CONFIG_GLOBAL`/`CDPATH` scrubbing, sentinel redaction, `packageVersion` + SHA output, temp-directory existence during clone/bootstrap and cleanup after, 2-advance real-Git recovery, and all five `--source`/`--update-from` pre-clone refusals.
- antigravity / Simplicity / observed: src/cli.ts:1891-1988
  Finding: src/cli.ts:1891-1988 inlines a ~98-line `command === "update"` branch directly inside `runCli` instead of extracting a compact `updateCoord` helper like the peer implementations, increasing `runCli` length without adding new behavior; fix sketch: extract the inline block into a module-local `updateCoord` helper.
- grok / Correctness / observed: docs/setup-workspace.md:130-137
  Finding: docs/setup-workspace.md:130-137 shows a manual recovery subshell without `set -eu` or `&&` between `git clone` and `sh "$ROOT/scripts/bootstrap.sh" --root "$ROOT" --update-from "$dir/src" --no-path`; the rule from the approved plan is that bootstrap must run only on clone success with `SOURCE` and `ROOT` set, so if `git clone` fails or either variable is unset, the snippet still invokes `bootstrap.sh` on an absent/empty path; fix sketch: add `set -eu` at the top of the subshell.
- grok / Test quality / observed: test/cli.test.ts:4775-4799
  Finding: test/cli.test.ts:4775-4799 asserts `existsSync(tempDir)` is `false` after `runCli` returns but never checks `existsSync(tempDir)` is `true` during `clone` or `bootstrap`, so a regression that never created or prematurely removed the temp directory would still pass; additionally, test/bootstrap.test.ts:294-327 adds a third commit and redundant dirty refusal rather than the approved plan's two-advance test; illustrative test: assert `existsSync(cwd) === true` inside the mock `clone` and `interactive` callbacks and drop the extra pushed dirty commit.
- grok / Simplicity / observed: src/cli.ts:1931-2043
  Finding: src/cli.ts:1931-2043 inlines a ~113-line `update` branch inside `runCli` supported by six small URL helper functions (`src/cli.ts:668-683`), adding more ceremony than needed for one command.
- muse / Correctness / observed: src/cli.ts:670-681
  Finding: src/cli.ts:670-681 resolves `COORD_SOURCE` via `resolve(cwd, override)` inside `selectUpdateSource` before `src/cli.ts:720` checks `source.trim() === "" || source.startsWith("-")`, breaking the rule that blank and leading-dash overrides must be rejected before cloning: `COORD_SOURCE=""` resolves to `cwd` and attempts to clone the caller's working directory, and `COORD_SOURCE="--upload-pack=evil"` resolves to `<cwd>/--upload-pack=evil` instead of being rejected. Separately, `src/cli.ts:729` throws on non-zero clone exit instead of returning `clone.exitCode`, turning every clone failure (for example exit `43`) into exit code `2` instead of propagating the child status; illustrative test: invoke `runCli(["update"])` with `origin="/tmp/4horsemen-src"` and `COORD_SOURCE=""` or `COORD_SOURCE="-x"` and expect exit `2` with zero `git clone` calls, and with `cloneExit: 43` expect exit `43`.
- muse / Coverage / observed: docs/setup-workspace.md:138-144
  Finding: docs/setup-workspace.md:138-144 describes manual recovery only in prose pointing at `<clone>/scripts/bootstrap.sh` without the approved plan's clean-shell subshell, `SOURCE`/`ROOT` variables, `trap` EXIT cleanup, or `$ROOT/scripts/bootstrap.sh` invocation for the advanced installer; fix sketch: include the planned `set -eu` / `mktemp -d` / `trap` subshell block.
- muse / Test quality / observed: test/cli.test.ts:1886
  Finding: test/cli.test.ts:1886 asserts `expect(code).toBe(2)` for `cloneExit: 43`, locking in the exit-code propagation bug; test/cli.test.ts:1829-1858 also omits `GIT_CONFIG*` removal and `GITHUB_TOKEN` retention assertions, and test/bootstrap.test.ts:294-322 adds an extra commit and redundant dirty refusal beyond the plan's two-advance test; illustrative test: assert `expect(code).toBe(43)` and include `GIT_CONFIG_COUNT` and `GITHUB_TOKEN` in `updateIo`.
- muse / Simplicity / observed: test/cli.test.ts:1834-1960
  Finding: test/cli.test.ts:1834-1960 writes four separate repetitive test bodies instead of the planned single `it.each` table, duplicating setup and assertions across scenarios.
