## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `a2e06d71b3b7fff8e9172adcc8fd8723486fcb85` | 4 | 4 | 4 | 3 | 4 | 4 | 96.25 | 0 | 96.25 | none |
| codex | `aba279f14dbcba42f1ac67f6ad70cf9dbecad112` | 4 | 4 | 4 | 3 | 4 | 4 | 96.25 | 0 | 96.25 | none |
| antigravity | `5a65c4fb2d83c81d0ac14dae6ce45e38e04cf4cb` | 4 | 4 | 4 | 3 | 3 | 4 | 93.75 | 0 | 93.75 | none |

- selected-plan from claude: `de750ed2f585cadc84e51c236d571a647423fb8e`

Verification status: no coordinator-recorded check results are present for any of the three pins (`a2e06d71b3b7fff8e9172adcc8fd8723486fcb85`, `aba279f14dbcba42f1ac67f6ad70cf9dbecad112`, `5a65c4fb2d83c81d0ac14dae6ce45e38e04cf4cb`); all three are missing recorded check results, so ratings below come from reading every changed file and one read-only check verifying `config.example.json` (`remotes: []`) and documentation path hygiene across all three worktrees.

- claude / Test quality / observed: test/remoteView.test.ts:181
  Finding: `test/remoteView.test.ts:181` adds the `coord: Invalid remote request` failure row without passing `--agents` to `view.run`, and `test/cli.test.ts:4299-4332` omits both a saved `~/` repository path and `--agents` combined with a saved remote. The rule is that tests for the older-server guard and saved remotes should exercise the actual two-word and tilde/agents combinations; if two-word emission broke on the error path or saved `~/` stripping regressed while absolute paths stayed intact, these tests would not catch it.
- claude / Simplicity / observed: src/cli.ts:1886
  Finding: Decisive strength: `src/cli.ts:1886-1901`, `src/remote.ts:21-28`, and `src/state.ts:356-357` implement the selected plan with minimal branching, clear helper factoring (`encode`/`decode`, `remoteText`/`remoteWord`), preserved error `cause` (`src/cli.ts:1896`), and idiomatic documentation across all four doc/example files.
- claude / Correctness / risk: src/remote.ts:17
  Finding: `src/remote.ts:17` and `src/remote.ts:27` do not reject NUL bytes in `agents` or a JSON `null` first word in `remoteRequest` (unlike `product` at line 16), so a malformed programmatic payload could throw a raw `TypeError` on destructuring or pass NUL past `request()`; low impact for normal CLI use, where `argv` cannot carry NUL and `coord` produces the JSON object.
- codex / Test quality / observed: test/cli.test.ts:4241
  Finding: `test/cli.test.ts:4241-4259` discards the exit code returned by `runCli`, omits `--product`, a saved `~/` path, and `--agents` on the saved-remote path, sets `PATH: home` without system directories, and decodes the captured word with raw `JSON.parse` instead of `remoteRequest`. The rule is that CLI tests should verify exit codes and the real `remoteRequest` decoder across the documented saved-remote options; returning exit `0` on an unconfigured remote or breaking `--product` / saved `~/` / saved `--agents` forwarding would pass this test unnoticed.
- codex / Test quality / observed: test/remoteView.test.ts:186
  Finding: Decisive strength: `test/remoteView.test.ts:186` passes `--agents codex` on the `coord: Invalid remote request` failure row and `test/remoteView.test.ts:105` asserts `args` has length 4, directly verifying the two-word older-server guard end-to-end; `src/state.ts:399-403` also reports the exact duplicate index path `["remotes", index, "name"]`.
- codex / Coverage / risk: src/cli.ts:487
  Finding: `src/cli.ts:487` embeds the multi-line `remoteUsage` block directly into `commandDescriptions.remote` (immediately duplicated by `help` on `coord remote --help`), and `README.md:208-209` omits mentioning that saved destinations live under `remotes` in runtime `config.json`; minor documentation polish only, as `docs/setup-workspace.md` and `docs/coord-driver.md` document the full schema.
- antigravity / Test quality / observed: test/remoteView.test.ts:180
  Finding: `test/remoteView.test.ts:180` adds the `coord: Invalid remote request` failure row without passing `--agents` to `view.run`. The rule is that the older-server refusal test should exercise the two-word `--agents` request; a regression that only affected two-word error handling would not be caught by this row.
- antigravity / Simplicity / observed: src/cli.ts:1915
  Finding: `src/cli.ts:1915-1922` introduces a mutable `load` closure and `config ??= readConfig(...)` fallback around `locateWorkspace` solely to avoid a second synchronous parse of `config.json`, and `test/cli.test.ts:4236` registers an unused `plainClone` entry for `clones[1]` that `remote-host` does not read. The rule is to reuse `locateWorkspace` and existing fixtures directly without extra state when there is no measured bottleneck; removing the wrapper simplifies the handler without changing behavior.
- antigravity / Correctness / observed: src/remote.ts:21
  Finding: Decisive strength: `src/remote.ts:21-39` rejects NUL bytes in `agents` and `host`, guards `remoteRequest` against non-object JSON payloads before destructuring, and omits the `agents` key when unspecified; `test/cli.test.ts:4295-4375` verifies exit codes on every error case plus both absolute `HOME`-prefixed (`--agents`) and `~/` (`--product`) saved remotes through `remoteRequest`, and `test/install.configuration.test.ts:154-162` also exercises leading-dash and whitespace rejection.

All three implementations stay strictly within the 11 approved files, create no new files, reuse `parseArgs`, `allowedFlags`, `locateWorkspace`, `buildWorkspaceConfig`, and the server-side `resolveIssueAgents` validation without altering the SSH tunnel or issue lifecycle, and keep changes focused on issue #386.
