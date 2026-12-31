# Plan Review — Issue 386

Reviewed bound plans:
- Codex (`ff62fd9913151c70d32bdb079cf8d7cf66c9d037`)
- Claude (`df7a3bbfdef41ad26b09802f7d900f4f3c0321ac`)
- Antigravity (`b5fc45db9d0b8ed8b640396c91c9d9ba6b160d1e`)

## Findings

### Codex (`ff62fd9913151c70d32bdb079cf8d7cf66c9d037`)

1. **Silent version-skew when `--agents` is sent to an older remote `coord`**
   - **Plan claim:** `Exact File List` (`src/remote.ts`) and `Risks and Mitigations` — carries `agents` inside the existing single base64url JSON word and only documents that the server must be updated.
   - **Rule:** When an operator explicitly restricts a run with `--agents` (e.g., to exclude an agent near quota), an un-upgraded remote `coord` that does not understand `--agents` must fail closed rather than silently starting every configured agent.
   - **Concrete failure:** Current `remoteRequest` (`src/remote.ts:17-20`) only rejects `args.length !== 1` and destructures `{ key, product }`, discarding unknown JSON fields. Running `coord remote host 42 ~/repo --agents codex` against an older server silently ignores `agents`, launches all configured agents, persists the wrong `originalRoster` in `start.json`, and consumes quota on the excluded agents.
   - **Smallest correction:** Pass a second argument to `coord remote-host` whenever `agents` is specified (such as a second encoded word or a `v2` sentinel) so older servers fail closed with `Invalid remote request`, and map that failure to the client's update-coord message.

2. **Empty `remotes` produces the unknown-remote error instead of requiring the 3-argument form**
   - **Plan claim:** `Exact File List` (`src/cli.ts`) — "For absent, empty or unmatched entries report `remote \"<name>\" is not configured` and show the explicit syntax."
   - **Rule:** Issue #386 distinguishes an empty `remotes` array ("If the remotes are empty, the coord command requires the current arguments") from a non-empty `remotes` array that does not contain `<remote-name>` (`remote "<remote name>" is not configured`).
   - **Concrete failure:** In a workspace with the default `remotes: []`, running `coord remote my-server 42` prints `remote "my-server" is not configured` instead of indicating that no remotes are configured and the 3-argument form is required.
   - **Smallest correction:** Check `config.remotes.length === 0` separately to require the 3-argument usage, and emit `remote "<name>" is not configured.` only when `remotes` is non-empty and lacks `<name>`.

3. **Client `$HOME` stripping corrupts literal absolute server paths stored in `config.json`**
   - **Plan claim:** `Exact File List` (`src/remote.ts`) — "Feed both forms into the same `remote` function with resolved host, key, path and optional list. Retain host checks and home normalization for both forms."
   - **Rule:** Stripping the desktop `$HOME` prefix (`src/remote.ts:30-33`) exists only to undo desktop shell tilde expansion on CLI arguments; JSON values in `config.json` are never shell-expanded, so a literal absolute server path must not be rewritten relative to the remote `$HOME`.
   - **Concrete failure:** When the desktop has `HOME=/home/alice`, the server has `HOME=/home/bot`, and `config.json` stores `product: "/home/alice/shared-repo"`, desktop `$HOME` stripping rewrites it to `"shared-repo"`. The server then resolves `/home/bot/shared-repo` and fails with `No repository at /home/bot/shared-repo` (or targets the wrong directory).
   - **Smallest correction:** Apply desktop `io.env.HOME` stripping only to CLI-supplied paths; for paths loaded from `config.json`, strip only a leading `~/`.

4. **Two-argument form omits `--product` / `--config` support and leaves `config.example.json` and `README.md` outdated**
   - **Plan claim:** `Exact File List` (`src/cli.ts`) — allows only `--agents` on `coord remote` and resolves only `resolveWorkspaceFromWorktree(io.cwd)`; omits `config.example.json` and `README.md`.
   - **Rule:** Consistent with other owner commands in `src/cli.ts` (`<issue>`, `manual`, `auth`), operators running outside an onboarded worktree (such as `$HOME` on a desktop) need `--product` / `--config` to select a runtime config, and shipped `config.example.json` and `README.md` should reflect the default `"remotes": []` section and updated `coord remote` syntax.
   - **Concrete failure:** Running `coord remote lab 42 --product ~/work/app` or `--config ~/work/coord-runtime/config.json` from `$HOME` fails with `Unknown option --product` / `Unknown option --config`.
   - **Smallest correction:** Allow `--product`, `--config`, and `--coord-runtime` (via `resolveStart`) on the 2-argument form, and update `config.example.json` and `README.md`.

5. **Proposed `test/cli.test.ts` spy targets an unmocked ESM named import**
   - **Plan claim:** `Tests` (`test/cli.test.ts`) — uses `registeredWorkspace` with "a spy on the remote transport to check that named invocation supplies the configured host and path plus the ordered list."
   - **Rule:** Planned tests must work under this repository's ESM Vitest runtime without relying on mutating live ESM namespace exports.
   - **Concrete failure:** `src/cli.ts:47` imports `remote` as a direct ESM binding (`import { remote, remoteRequest } from "./remote.js"`), and `test/cli.test.ts` does not `vi.mock("../src/remote.js")`. Calling `vi.spyOn` on the imported module namespace fails with `TypeError: Cannot redefine property: remote` (or does not intercept calls inside `src/cli.ts`).
   - **Smallest correction:** Exercise `coord remote` with a lightweight fake `ssh` script on `PATH` (as in `test/remoteView.test.ts`) or mock the module explicitly.

### Claude (`df7a3bbfdef41ad26b09802f7d900f4f3c0321ac`)

1. **Client `$HOME` stripping corrupts literal absolute server paths stored in `config.json`**
   - **Plan claim:** `Behavior` and `Exact File List` (`src/remote.ts`, `src/cli.ts`) — "`repository` is the path on the server and gets the same home-directory handling as the current argument" and passes the saved `repository` straight into `remote(args, io, agents?)`.
   - **Rule:** Stripping the desktop `$HOME` prefix (`src/remote.ts:30-33`) exists only to reverse local shell tilde expansion on CLI arguments; JSON strings in `config.json` are never shell-expanded, so a literal absolute server path must not be rewritten relative to the remote `$HOME`.
   - **Concrete failure:** When the desktop has `HOME=/home/alice`, the server has `HOME=/home/deploy`, and `config.json` configures `repository: "/home/alice/repo"`, `remote()` strips `/home/alice/` and transmits `"repo"`. `remote-host` resolves `/home/deploy/repo` and fails with `No repository at /home/deploy/repo` (or targets the wrong checkout).
   - **Smallest correction:** Only strip client `io.env.HOME` for CLI-provided paths; for paths loaded from `config.json`, strip only a leading `~/`.

2. **Two-argument form omits `--config` and turns a missing `<repository>` outside an onboarded repo into a Git worktree error**
   - **Plan claim:** `Behavior`, `Exact File List` (`src/cli.ts`), and `Risks and Mitigations` — locates config through `locateWorkspace` (`cwd` or `--product` only) and reports the worktree error when run outside an onboarded repository.
   - **Rule:** Owner commands in `src/cli.ts` (`resolveStart`) accept `--config` alongside `--product`, and a desktop operator running `coord remote my-server 42` outside any onboarded repo (omitting `<repository>`) must receive `Usage: coord remote ...` rather than an unrelated Git worktree error.
   - **Concrete failure:** (a) `coord remote aws 42 --config /path/to/config.json` fails with `Unknown option --config`. (b) `coord remote my-server 42` from `$HOME` fails with `/home/user is not a Git worktree; run from an onboarded repository or pass --product <repository-path>.` instead of telling the operator the 3-argument usage is required.
   - **Smallest correction:** Use `resolveStart` whenever `--product`, `--config`, `--coord-runtime`, or a local workspace Git locator (`coord.ownerWorkspaceConfig` / `coord.workspaceConfig`) is present, and otherwise emit the usage error covering both forms.

3. **`remotes[].repository` schema does not reject NUL bytes**
   - **Plan claim:** `Exact File List` (`src/state.ts`) — "`repository` must be nonempty." (No `\0` validation.)
   - **Rule:** `src/state.ts` should reject values that `src/remote.ts:13` rejects (`product.includes("\0")`) during config parsing so invalid configs fail at load time (consistent with `dependencyInstallSchema` and the `name`/`host` checks).
   - **Concrete failure:** A `config.json` containing `\u0000` in `remotes[].repository` passes `coordinatorConfigSchema.parse` and `coord doctor`, only failing later when `coord remote <name> <issue>` invokes `request()`.
   - **Smallest correction:** Add `.refine((value) => !value.includes("\0"), ...)` on the repository path field in `src/state.ts`.

4. **Proposed `remote-host` test in `test/cli.test.ts` can pass without proving `--agents` was forwarded**
   - **Plan claim:** `Tests` (`test/cli.test.ts`) — "Extend `answers remote-host with one private line...`: register two agents and have the launch that starts issue 1 send `claude` as the second word. Expect `originalRoster` to equal `["claude"]`."
   - **Rule:** A test for `--agents` pass-through in `remote-host` must fail if `remote-host` drops the `agents` value before calling `runCli`.
   - **Concrete failure:** `registeredWorkspace()` (`test/cli.test.ts:3979`, backed by `configuredWorkspace` in `test/support/installFixture.ts:121`) defaults to `profile: "solo"` with `"claude"` first. Under `solo`, `resolveIssueAgents` (`src/cli.ts:580`) picks `agents.slice(0, 1)` = `["claude"]` even when `--agents` is absent, so selecting `"claude"` with `claude` first passes the `originalRoster` check even if `remote-host` ignores `agents`.
   - **Smallest correction:** Use a non-solo profile (`reviewed` or `consensus`) or select the second configured agent (and wire its clone launcher with `generatedFiles`) so omitting `--agents` yields a different `originalRoster`.

### Scope, Reuse, and Cross-Plan Notes

- **Scope and reuse:** Both Codex and Claude stay within issue #386, create no new files, preserve the existing SSH tunnel/reconnect architecture in `src/remote.ts`, delegate roster membership and resume checks to `resolveIssueAgents` on the remote host, and place focused tests in existing suites.
- **Documentation coverage:** Claude's plan identifies `docs/coord-driver.md` (config field list at lines 94-105 and `--agents` section at lines 321-330), which is a worthwhile addition alongside `README.md`, `docs/setup-workspace.md`, and `config.example.json` (and was omitted in Antigravity's own plan `b5fc45db9d0b8ed8b640396c91c9d9ba6b160d1e`).
- **Config field naming:** The three plans use three different names for the remote repository field (`product` in Codex, `repository` in Claude, `path` in Antigravity). The chosen plan should keep one consistent name across `src/state.ts`, `config.example.json`, and docs.

## Conclusion

Claude's plan (`df7a3bbfdef41ad26b09802f7d900f4f3c0321ac`) is stronger than Codex's (`ff62fd9913151c70d32bdb079cf8d7cf66c9d037`) because it fails closed on older remote servers (using a second `remote-host` word), distinguishes empty `remotes` from an unknown remote name, updates `config.example.json` / `README.md` / `docs/coord-driver.md`, and avoids an unmocked ESM spy in `test/cli.test.ts`. Both peer plans share the desktop `$HOME` stripping defect on saved config paths, and Claude's plan needs small corrections for `--config` / non-worktree usage handling, NUL rejection in the config schema, and making its `remote-host` `--agents` test discriminate against a dropped flag.
