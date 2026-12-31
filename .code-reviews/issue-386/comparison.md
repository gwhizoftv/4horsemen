# Implementation comparison for issue 386

## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `a2e06d71b3b7fff8e9172adcc8fd8723486fcb85` | 4 | 4 | 4 | 3 | 4 | 4 | 96.25 | 0 | 96.25 | none |
| codex | `aba279f14dbcba42f1ac67f6ad70cf9dbecad112` | 4 | 4 | 4 | 3 | 4 | 4 | 96.25 | 0 | 96.25 | none |
| antigravity | `5a65c4fb2d83c81d0ac14dae6ce45e38e04cf4cb` | 4 | 4 | 4 | 4 | 3 | 4 | 97.5 | 0 | 97.5 | none |

- selected-plan from claude: `de750ed2f585cadc84e51c236d571a647423fb8e`

No implementation includes a check proposal, and the action lists no recorded
check results.

### What I checked

I built a scratch copy of each pin and ran the same script against all three,
with a real Git repository as the workspace and a fake `ssh`. Each pin also
passed its build, both typechecks and lint. I did not run any implementation's
tests.

All three gave the same result in all 18 cases, apart from message wording:

- A saved absolute path under the desktop HOME arrived unchanged. A saved
  `~/work/my app` and a typed HOME path arrived relative to the server home.
- `--agents` arrived as a second word in order, before or after the positionals,
  and an empty list was still sent rather than dropped.
- Three arguments used the first as a host even when it matched a saved name.
- An unknown name, an empty list, a missing workspace, a bad issue key, a
  duplicate name, and `manual` with `--agents` all stopped before `ssh`.
- The server side refused three words, a list that was not a string, and
  `manual` with a list.

The script did not start an issue on a server. That step rests on reading the
code and the roster tests.

### Notes

- claude / Correctness / observed: repro fake-ssh probe "saved-abs+agents" reached host srv with the literal path and "codex,claude" as the second word
  Finding: A saved absolute path and the chosen list must reach the server unchanged, and both did.
- claude / Test quality / observed: test/cli.test.ts:4327
  Finding: The documented saved form `~/work/my-app` must keep working. The only saved path tested is absolute, so a change that sent every saved path verbatim would pass this test while the server looked for a folder literally named `~`. The test does cover `--product` at line 4324.
- claude / Simplicity / observed: src/remote.ts:45
  Finding: Strength. One small encoder serves both words, and the lookup in src/cli.ts:1897 reuses `locateWorkspace` and `readConfig` directly.
- codex / Correctness / observed: repro fake-ssh probe "saved-abs+agents" reached host srv with the literal path and "codex,claude" as the second word
  Finding: A saved absolute path and the chosen list must reach the server unchanged, and both did.
- codex / Test quality / observed: test/cli.test.ts:4259
  Finding: The documented saved form `~/work/my-app` and the `--product` option must keep working. The test uses only an absolute saved path and never passes `--product`, so a change that sent `~/` verbatim or refused `--product` would pass. Both work at this pin in the probe.
- codex / Simplicity / observed: src/cli.ts:1896
  Finding: Strength. It has the smallest change of the three and reuses the existing lookup without wrappers or new exported types.
- antigravity / Correctness / observed: repro fake-ssh probe "saved-abs+agents" reached host srv with the literal path and "codex,claude" as the second word
  Finding: A saved absolute path and the chosen list must reach the server unchanged, and both did.
- antigravity / Test quality / observed: test/cli.test.ts:4354
  Finding: Strength. It checks a saved `~/` path together with `--product`, and a saved absolute path together with a forwarded list, so it catches the regressions described for the other two.
- antigravity / Simplicity / observed: src/cli.ts:1930
  Finding: New code should reuse the existing lookup without redundant layers. A `load` wrapper captures the config and is then followed by a fallback read, where one `readConfig` call on the located path is enough. The exported `RemoteConfig` type at src/state.ts:368 has no user, and `remoteRequest` casts values to `string` that `request` then checks. A maintainer must work out why two ways of loading the config exist.

### Shared strengths

- Each sends the list as a second word, so the baseline server refuses it instead
  of starting every agent, and each turns that refusal into advice to update
  coord on the host.
- Each roster test selects `codex` in a workspace whose default is `claude`, so
  it fails if the list is decoded but not passed on.
- Each keeps saved remotes on reinstall and leaves roster rules to the server.
- Each changes only approved files, adds no product files or dependencies, and
  leaves the tunnel, login fallback and reconnect code alone.
