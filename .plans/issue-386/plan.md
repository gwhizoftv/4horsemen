# Implementation Plan — Issue 386

Support `--agents <a,b,c,d>` on `coord remote` (forwarded through `coord remote-host` to the remote `coord`) and add a `remotes` array to runtime `config.json` (defaulting to `[]`) so `coord remote <remote-name> <issue|manual>` can resolve the SSH host and repository path without repeating them on every invocation.

## Exact File List to be changed or deleted

- `src/state.ts`
  - Add `remoteConfigSchema` (`z.object({ name, host, path }).strict()`) and export `RemoteConfig`.
    - `name`: non-empty string with no leading `-` and no whitespace (`/^-|\s/` rejected).
    - `host`: non-empty string with no leading `-` and no whitespace (`/^-|\s/` rejected, matching `src/remote.ts`).
    - `path`: non-empty string with no NUL characters (`!value.includes("\0")`, matching `src/remote.ts`).
  - Add `remotes: z.array(remoteConfigSchema).default([])` to `coordinatorConfigSchema`, and enforce unique `name` values across `config.remotes` inside `coordinatorConfigSchema.superRefine`.
  - Add optional `remotes` (with the same `remoteConfigSchema` and uniqueness refinement) to `workspaceDeclarationSchema` so `--declare` files can also specify remotes.
- `src/setupWorkspace.ts`
  - In `buildWorkspaceConfig`, include `remotes: declared.remotes ?? []` when constructing the `CoordinatorConfig` object so newly generated runtime `config.json` files contain `"remotes": []` by default, `--declare` can supply entries, and re-onboarding / re-installing preserves saved `remotes`.
- `src/remote.ts`
  - Export a `RemoteTarget` type (`{ host: string; key: string; path: string; agents?: string; expandClientHome?: boolean }`).
  - Add a `parseRemoteAgents(agents: unknown, key: string): string | undefined` helper reusing `agentSeat` from `./state.js`:
    - When `agents === undefined`, return `undefined` (and omit the `agents` property from the serialized JSON payload for backwards compatibility).
    - Reject non-strings or NUL bytes; reject `--agents` when `key === "manual"` (`--agents is only supported for an issue run, not manual.`).
    - Split on `,`, trim each entry, reject empty entries (`--agents contains an empty agent ID.`), reject entries starting with `-` or containing whitespace (preventing CLI flag injection on the remote host), reject duplicate seats via `agentSeat` (`--agents lists '<id>' more than once.`), and return the normalized comma-joined list.
  - Extend `request(key, product, agents?)` and `remoteRequest(args)` to carry optional `agents`.
    - Accept `args` of length 1 (`[word]`) or length 2 (`[word, "v2"]`) where `word` matches `/^[\w-]+$/`.
    - In `remote()`, invoke `exec coord remote-host ${word}` when `agents === undefined` and `exec coord remote-host ${word} v2` when `agents !== undefined`. Because older `remote-host` binaries reject `args.length !== 1` with `Invalid remote request`, version skew fails closed instead of silently ignoring `--agents` and launching every configured agent. Detect `Invalid remote request` when `agents !== undefined` and throw the existing `Cannot start coord on ${host}. Check the repository and update coord on ${host}.` guidance.
  - Update `remote(target: RemoteTarget, io: CliIo)` to validate `host` (`!host || /^-|\s/.test(host)`) and normalize `product`:
    - When `target.expandClientHome !== false` (explicit CLI 3-positional path, which the local shell may have tilde-expanded using the local `$HOME`), keep existing `home` stripping (`home !== "/" && path.startsWith(home) ? path.slice(home.length).replace(/^\/+/, "") : path.replace(/^~\/+/, "")`).
    - When `target.expandClientHome === false` (path loaded from `config.json`, never shell-expanded), only strip a leading `~/` (`path.replace(/^~\/+/, "")`) so literal absolute server paths that happen to share the local `$HOME` prefix are sent verbatim.
- `src/cli.ts`
  - Update `help` and `commandDescriptions.remote` to document both forms (`coord remote <ssh-host> <issue|manual> <repository-on-host> [--agents <a,b,c>]` and `coord remote <remote-name> <issue|manual> [--agents <a,b,c>] [--product <path> | --config <path>]`).
  - Keep `if (command === "remote-host")` before `parseArgs` (so base64url payloads that start with `-` are never misparsed as flags). Destructure `{ key, product, agents } = remoteRequest(rest)` and pass `[key, "--product", cwd, "--owner-ui", "xterm", ...(agents === undefined ? [] : ["--agents", agents])]` into the inner `runCli` call.
  - Move `if (command === "remote")` after `parseArgs` and restrict flags with `allowedFlags(parsed, ["agents", "product", "config", "coord-runtime"])`:
    - 3 positionals (`[host, key, path]`): reject if `--product`, `--config`, or `--coord-runtime` was also supplied; call `remote({ host, key, path, agents: parsed.flags.get("agents"), expandClientHome: true }, io)`.
    - 2 positionals (`[remoteName, key]`):
      - Determine whether a workspace config is in scope: either one of `--product`, `--config`, `--coord-runtime` is set, OR `io.cwd` is inside a Git worktree (`worktreeRoot(resolve(io.cwd)) !== null`) that has `OWNER_WORKSPACE_CONFIG_KEY` or `WORKSPACE_CONFIG_KEY` configured in local Git config.
      - If no workspace config is in scope, throw a clear usage error stating both the 3-argument form and how to use a configured remote (run from an onboarded repository or pass `--product` / `--config`).
      - Otherwise resolve the workspace via `resolveStart(parsed, io)` (surfacing any invalid config or broken locator errors directly):
        - If `resolution.config.remotes.length === 0`, throw an error stating no remotes are configured and requiring the 3-argument usage `coord remote <ssh-host> <issue|manual> <repository> [--agents <a,b,c>]`.
        - Otherwise look up `resolution.config.remotes.find((entry) => entry.name === remoteName)`. If missing, throw `new Error(\`remote "${remoteName}" is not configured.\`)`.
        - If found, call `remote({ host: entry.host, key, path: entry.path, agents: parsed.flags.get("agents"), expandClientHome: false }, io)`.
    - Any other positional count: throw usage error showing both forms.
- `config.example.json`
  - Add `"remotes": [],` so the shipped example reflects the default empty section written by workspace setup.
- `README.md`
  - Update the `coord remote` paragraph under `## Platforms` to document `--agents` and named remotes configured in runtime `config.json`.
- `docs/setup-workspace.md`
  - Update `### View agents from another computer` to document `--agents <a,b,c>`, the `remotes` array (`name`, `host`, `path`) in runtime `config.json`, `coord remote <remote-name> <issue|manual>` (including `--product` / `--config` outside an onboarded checkout), empty-`remotes` fallback to 3 arguments, and the unconfigured-remote error.
- `test/state.test.ts`
  - Add focused unit tests for `remoteConfigSchema`, `coordinatorConfigSchema.remotes`, and `workspaceDeclarationSchema.remotes`.
- `test/verify-config.test.ts`
  - Add a focused unit test verifying `buildWorkspaceConfig` emits `remotes: []` by default, accepts `declared.remotes`, and preserves `saved.remotes` across rebuilds.
- `test/remoteView.test.ts`
  - Extend the fake-SSH remote suite to test `--agents` forwarding (3-arg and 2-arg named remote, flag before or after positionals), named remote lookup via `--config`, literal absolute server paths in config, empty `remotes` and unknown remote errors, `v2` fail-closed behavior against an older remote `coord`, and `remoteRequest` validation of `agents`.
- `test/cli.test.ts`
  - Extend the `remote-host` test to verify `agents` forwarding starts an issue with the requested subset, joins with matching `--agents`, rejects mismatched `--agents` on an existing issue, and rejects `manual` with `agents`; add lightweight `plainClone`-based tests for `coord remote <remote-name> <issue>` workspace inference (empty `remotes: []`, missing remote name, un-onboarded directory, and 3-arg + `--config` conflict).

## Exact file list to be created

None. All behavior and tests fit directly into existing modules and test files.

## Reuse and Scope

- Reuses `parseArgs`, `allowedFlags`, `resolveStart`, `resolveIssueAgents`, and the existing `coord <issue> --agents` roster validation and saved-roster mismatch check in `src/cli.ts`.
- Reuses `agentSeat` from `src/state.ts` so duplicate seat detection (including `cursor`/`grok` aliasing) in `src/remote.ts` matches `resolveIssueAgents` and `coordinatorConfigSchema`.
- Reuses `worktreeRoot` and `localConfigGet` from `src/gitExec.ts`, `OWNER_WORKSPACE_CONFIG_KEY` from `src/workspace.ts`, and `WORKSPACE_CONFIG_KEY` from `src/hookPolicy.ts` to detect whether `io.cwd` has a local workspace locator before falling back to 3-argument usage.
- Reuses `buildWorkspaceConfig` in `src/setupWorkspace.ts` (`declared = { ...input.saved, ...input.declared }`) so `remotes` is emitted as `[]` on initial setup and preserved automatically on re-onboard / re-install without touching `src/install.ts`.
- Reuses the existing `fixture()` in `test/remoteView.test.ts`, the existing `remote-host` test and `registeredWorkspace()` / `plainClone()` fixtures in `test/cli.test.ts` (avoiding real Git repos where `plainClone` suffices), the existing `configFixture` in `test/state.test.ts`, and the existing `buildWorkspaceConfig` setup in `test/verify-config.test.ts`.
- Scope stays strictly within issue #386: no interactive onboarding prompt for remotes, no global `~/.config/coord` config store outside runtime `config.json`, no new CLI subcommands, and no changes to `coord manual`'s lack of `--agents`.

## Tests

All new test cases join existing test files and use the least expensive fixture required:

1. `test/state.test.ts` (fast unit tests, no Git repos)
   - `coordinatorConfigSchema` defaults `remotes` to `[]` when omitted, accepts valid `{ name, host, path }` entries, rejects duplicate `name`s, unknown properties, empty fields, whitespace or leading `-` in `name` / `host`, and NUL bytes in `path`.
   - `workspaceDeclarationSchema` accepts valid `remotes` and rejects duplicate names or malformed entries.
2. `test/verify-config.test.ts` (fast unit test, no Git repos)
   - `buildWorkspaceConfig` emits `remotes: []` by default, adopts `declared.remotes`, and preserves `saved.remotes` when `declared` omits `remotes`.
3. `test/remoteView.test.ts` (fast fake-SSH process tests, reusing existing `fixture()`, no Git repos)
   - `coord remote coord-aws 42 <path> --agents codex,claude` (and flag before positionals) encodes `{ key: "42", product, agents: "codex,claude" }` and passes the `v2` argument to `remote-host`; omitting `--agents` keeps the exact 1-argument `remote-host` call and `{ key, product }` payload.
   - `coord remote aws 42 --config <config.json> --agents codex,claude` resolves `{ host: "coord-aws", path }` from `config.json` (including preserving a literal absolute server path that starts with client `HOME`, and stripping `~/` from a tilde server path).
   - Old remote server returning `Invalid remote request` when `--agents` is passed exits non-zero and prints the update-coord error instead of opening a browser.
   - Validation failures before SSH (exit 2, no SSH spawned): `manual` with `--agents`, empty/duplicate/`cursor,grok`/flag-prefixed `--agents`, malformed `remoteRequest` payloads (non-string `agents`, invalid extra arg).
4. `test/cli.test.ts` (system tests, reusing existing `remote-host` test and `plainClone` / `registeredWorkspace` without extra Git repos)
   - `remote-host` forwards `agents` from the encoded request so a new issue starts with only the requested agent subset (`originalRoster` and `remoteLink` receive only those agents), joining with matching `agents` succeeds, joining with mismatched `agents` fails with the existing saved-roster error, and `manual` with `agents` fails.
   - `coord remote <remote-name> <issue>` invoked from an onboarded worktree (`plainClone` with `OWNER_WORKSPACE_CONFIG_KEY`) with `remotes: []` fails requiring the 3-argument usage; with non-empty `remotes` and an unknown `<remote-name>` fails with `remote "<remote-name>" is not configured.`; from a non-onboarded directory without `--config`/`--product` fails with usage guidance; and 3 positional arguments combined with `--config` fails cleanly.

After implementation, run each modified test file in full (`pnpm vitest run --config vitest.config.ts test/state.test.ts test/verify-config.test.ts test/remoteView.test.ts` and `pnpm vitest run --config vitest.system.config.ts test/cli.test.ts`).

## Alternatives Rejected

- **Adding a separate global remotes file (e.g. `~/.config/coord/remotes.json`)**: Issue #386 explicitly specifies adding `remotes` as a section in runtime `config.json` during workspace setup. A separate config file would diverge from the request and duplicate workspace configuration management.
- **Validating `--agents` names against the local `config.json` before SSH**: The remote host may be onboarded with a different set of agents than the local machine (or the local machine may have no local config when using the 3-argument form). Local validation therefore checks only syntax, duplicates, and `manual` incompatibility, while the remote host's `resolveIssueAgents` remains authoritative for configured agent membership.
- **Sending `agents` only in the base64url JSON with a 1-argument `remote-host` invocation**: Older remote `coord` versions destructure only `{ key, product }` and ignore unknown fields, which would silently launch all configured agents despite `--agents` (e.g. burning quota on an excluded agent). Appending the `v2` argument only when `agents` is specified causes older servers to fail closed (`Invalid remote request`) while keeping calls without `--agents` 100% compatible with older servers.
- **Applying client `$HOME` prefix stripping to `remotes[].path` from `config.json`**: Shell tilde expansion only happens on CLI arguments, never on JSON strings. Stripping client `$HOME` from a JSON config path would corrupt a literal absolute server path that happens to share the desktop's `$HOME` prefix.
- **Adding an interactive `onboard` prompt for remotes**: Issue #386 specifies that `remotes` defaults to empty in runtime `config.json`; adding a mandatory prompt would slow down onboarding for local-only users without being requested.

## Risks and Mitigations

- **Version skew between desktop and server `coord`**: If the desktop passes `--agents` to an un-upgraded server, the server could ignore the field. Mitigated by sending the second `v2` argument only when `agents` is set so older `remoteRequest` rejects it (`args.length !== 1`) and the client surfaces an update-coord error.
- **Existing `config.json` files lacking `"remotes"`**: Older workspaces must continue to load without migration. Mitigated by `.default([])` on `coordinatorConfigSchema.remotes` so omitted `remotes` parses cleanly as `[]`, and by preserving `saved.remotes` in `buildWorkspaceConfig`.
- **Base64url payloads starting with `-` in `remote-host`**: Moving `remote-host` through `parseArgs` could misparse a `-`-prefixed base64url token as an option. Mitigated by keeping `if (command === "remote-host")` before `parseArgs` in `src/cli.ts`.
- **Swallowing broken local workspace config during 2-argument `coord remote`**: If a user is inside an onboarded repo whose `config.json` is invalid, silently falling back to a generic usage message would hide the real config error. Mitigated by checking for locator presence first and calling `resolveStart` directly whenever a locator or explicit `--config`/`--product`/`--coord-runtime` flag is present.
- **Existing `test/remoteView.test.ts` fake `coord` script**: The fake script logs `$STARTUP:$1:$2`, which captures `remote-host` and `${word}`. Extending the script to log `$3` (or keeping `$1:$2` for the 1-arg path and checking `$3` when present) preserves all existing assertions while verifying the `v2` guard cleanly.

## Conclusion

This plan adds `--agents` pass-through to `coord remote` / `coord remote-host` and adds the default-empty `remotes` array to runtime `config.json` with named-remote lookup (`coord remote <remote-name> <issue|manual>`), reusing existing CLI argument parsing, workspace config resolution, seat normalization, and config-building paths with minimal code changes and focused tests in existing suites.
