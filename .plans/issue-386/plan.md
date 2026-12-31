# Issue 386: choose agents and saved remotes in `coord remote`

Baseline: `235a6e12d938e9a1245cde5f3696053a58757e9f`.
Revises the plan at `df7a3bbfdef41ad26b09802f7d900f4f3c0321ac`.

## Behavior

| Command | Result |
| --- | --- |
| `coord remote <ssh-host> <issue\|manual> <repository>` | Unchanged. Reads no local config. |
| `coord remote <remote-name> <issue\|manual>` | Uses the `host` and `repository` saved under that name in the local workspace config. |
| Either form with `--agents a,b,c` | The server runs `coord <issue> --agents a,b,c`. |
| Two arguments, `remotes` empty | `No remotes are configured, so "<name>" needs an SSH host and a repository.` followed by the usage. |
| Two arguments, no workspace config found | The existing lookup error, followed by the usage. |
| Two arguments, name absent from a nonempty list | `remote "<name>" is not configured.` |
| `--agents` with `manual` | Refused before any SSH connection. Local manual mode has no `--agents` either. |

The argument count selects the form, so a saved name can never change what an
existing three-argument command does.

The config section is an array, empty by default:

```json
"remotes": [
  { "name": "aws", "host": "my-server", "repository": "~/work/my-app" }
]
```

`host` is the SSH config name. `repository` is the path on the server.

The two forms treat paths differently for one reason. The desktop shell may have
expanded `~` in a typed argument, so the three-argument form keeps turning a
path under the desktop HOME into one relative to the server home. Nothing
expands a path in JSON, so a saved path only loses a leading `~/`. A saved
absolute path is sent unchanged, even when it starts with the desktop HOME.

The local config is found the way other owner commands find it: from the
current onboarded repository or agent clone, or from `--product <local path>`.
`--product` is accepted only with the two-argument form.

## Exact File List to be changed or deleted

Changed (none deleted):

1. `src/state.ts`: add `remotes` to `coordinatorConfigSchema` as an array,
   default `[]`, of strict `{ name, host, repository }` objects. `name` and
   `host` must be nonempty, contain no whitespace and not start with `-`, the
   rule `remote()` already applies to a host. `repository` must be nonempty.
   All three reject NUL characters, as `request()` already does for the path.
   Reject duplicate names in the existing `superRefine`.
2. `src/setupWorkspace.ts`: `buildWorkspaceConfig` lists every key it writes,
   so add `remotes: input.saved?.remotes`. Without it, a reinstall would erase
   the owner's remotes.
3. `src/remote.ts`:
   - `remote(args, io, options?)` keeps its three-value `args`. `options` is
     `{ agents?: string; saved?: boolean }`. When `saved` is true, skip the
     desktop HOME stripping and keep the existing `~/` stripping.
   - Export the usage text, which names both forms and `--agents`, so
     `src/cli.ts` prints the same text.
   - `request()` rejects `agents` that is not a string, and `agents` with
     `manual`.
   - When `agents` is defined, including `""`, send it as a **second** encoded
     word: `coord remote-host <word> <agents-word>`. Both words are base64url
     of JSON, so no new shell quoting is needed and an empty list still
     produces a word. Without `agents`, the command is the same as today.
   - `remoteRequest()` accepts one or two words and returns
     `{ key, product, agents }`.
   - A server without this change rejects two words with
     `Invalid remote request`. Add that text to the existing
     `unknown command remote-host` test so the user is told to update coord on
     the host.
4. `src/cli.ts`:
   - The `remote` branch uses `parseArgs` and `allowedFlags`. For two
     positionals it reads `remotes` through `locateWorkspace` and `readConfig`,
     then passes the saved host and repository to `remote()` with `saved: true`.
   - If that lookup throws, rethrow its message followed by the usage. The
     message's advice to pass `--product` is valid here, because this form
     accepts it. An empty list prints its own message and the usage.
   - The `remote-host` branch adds `"--agents", agents` to its existing
     `runCli` call when `agents` is defined.
   - Update the `coord remote` lines in `help` and `commandDescriptions`.
5. `config.example.json`: add `"remotes": []`.
6. `test/remoteView.test.ts`: see Tests.
7. `test/cli.test.ts`: see Tests.
8. `test/install.configuration.test.ts`: see Tests.
9. `README.md`: mention `--agents` and the short form beside the existing
   `coord remote` example.
10. `docs/setup-workspace.md`: in "View agents from another computer", document
    the `remotes` section, the short form, `--agents`, how saved and typed paths
    differ, and that both machines need this version for `--agents`.
11. `docs/coord-driver.md`: add `remotes` to the config field list, and note
    `coord remote` beside the existing `--agents` paragraph.

## Exact file list to be created

None.

## Reuse and Scope

- `parseArgs`, `allowedFlags`, `locateWorkspace` and `readConfig` handle the
  options and find the local config. No new lookup or global config is added.
- `resolveIssueAgents` on the server stays the only validator of the agent
  list: unknown, duplicate or empty IDs, the Grok/Cursor alias, and order. The
  desktop does not check IDs because the server's roster can differ from the
  local one.
- The resume check in the numeric command already refuses a list that differs
  from the saved roster. Its message reaches the desktop through the existing
  stderr relay.
- `request`, `remoteRequest`, the tunnel, login fallback and reconnect code
  keep their structure.
- Tests reuse `fixture()` in `test/remoteView.test.ts`, `registeredWorkspace()`
  and the existing `remote-host` test in `test/cli.test.ts`, and
  `configuredWorkspace().build` in `test/install.configuration.test.ts`.
- No new files, dependencies or helper modules.

Out of scope: `--profile` or `--pause` for `coord remote`, a command that edits
remotes, and `remotes` in `--declare` files. Owners edit `config.json`.

## Tests

All cases join existing files. Each fails on the baseline.

1. `test/remoteView.test.ts`
   - Extend `keeps a private loopback tunnel across noisy login or fallback` to
     pass `--agents "codex, claude"`, and expect `remoteRequest` to decode the
     same string. Its two existing rows cover both shell routes. The fake
     `coord` also logs its third argument when there is one. The other tests
     stay without `--agents` and prove the one-word command still works.
   - Add one row to `opens nothing on failure`: the host replies
     `coord: Invalid remote request` with status 2, and the output says to
     update coord on the host.
2. `test/cli.test.ts`
   - Extend `answers remote-host with one private line...`: register
     `["claude", "codex"]`, in that order, and have the launch that starts
     issue 1 send `codex` as the second word. Expect `originalRoster` to equal
     `["codex"]`. The fixture's profile is `solo`, which defaults to `claude`, so
     the test fails if the list is decoded but not passed on. Call
     `generatedFiles` for the codex clone, because the `manual` step resolves
     every configured agent's launcher. On the baseline the two-word request is
     refused.
   - Add one test for saved remotes, using `registeredWorkspace()` and a small
     fake `ssh` on `PATH` that logs its arguments and fails the remote command.
     - One saved remote whose `repository` is an absolute path starting with the
       desktop HOME: the short form reaches the saved host, and the logged word
       decodes to the issue and that exact path.
     - An unknown name prints `remote "other" is not configured.`
     - With no remotes, the short form prints the empty-list message and usage.
     - From a folder that is not a repository, it prints the lookup error and
       the usage.
     - `manual --agents claude` is refused.

     The last four never call `ssh`. The existing HOME tests in
     `test/remoteView.test.ts` stay unchanged and cover typed paths.
3. `test/install.configuration.test.ts`
   - Add one test beside the `postComplete` preservation test: a fresh build
     has `remotes: []`, a rebuild from a saved config keeps its remotes, and the
     schema rejects a duplicate name and a NUL in each of the three fields.

Commands for the implementer, each file in full:

```sh
pnpm exec vitest run --config vitest.config.ts test/remoteView.test.ts
pnpm exec vitest run --config vitest.system.config.ts test/cli.test.ts test/install.configuration.test.ts
pnpm lint
pnpm typecheck
```

No loops, retries or real SSH connections are added.

## Alternatives Rejected

- **Put `agents` inside the existing JSON word.** The current `remoteRequest`
  ignores unknown keys, so an older server would silently start every agent,
  including one the owner left out for quota reasons. A second word makes it
  refuse.
- **Pass `--agents a,b` as plain text to `remote-host`.** It would need quoting
  through two shells, one of them the user's login shell. The encoded word
  avoids that, as it already does for the repository path.
- **Check the first argument against saved names in every form.** A saved name
  could then redirect an existing three-argument command.
- **An object keyed by name.** It would make names unique without a check, but
  the issue describes a list and `agents` is already a list with an `id`.
- **A per-user remotes file.** The issue asks for the runtime `config.json`.
- **Validate agent IDs on the desktop.** Only the server knows its own roster.
- **Treat saved and typed paths alike.** A saved `/home/alice/app` would open
  under a different server home when the desktop HOME is `/home/alice`.
- **Accept `--config` and `--coord-runtime` in the short form.** The issue does
  not ask for them, and `--product` already covers use from another folder.

## Risks and Mitigations

- **Older server.** `--agents` fails before any work starts and names the fix.
  Commands without `--agents` keep working against older servers.
- **Older local coord.** The config schema is strict, so a release from before
  this change cannot read a config containing `remotes`. This is true of every
  added config field. Configs without the field still load through the default.
- **Reinstall drops remotes.** Prevented by the `buildWorkspaceConfig` change
  and its test.
- **Config digest.** The digest covers the whole config file, so editing
  remotes changes it for issues started later. Running issues keep the digest
  saved at start.
- **Desktop without an onboarded repository.** The short form has no config to
  read. Its error includes the three-argument usage, which works anywhere.
- **A wrong path from a saved remote.** A saved path keeps its meaning on every
  desktop. The server reports `No repository at ...` if it does not exist.
- **Editing remotes while a start is waiting.** The existing check can report
  `Workspace changed. Retry the command.` No state is lost.

## Conclusion

`coord remote` gains the local `--agents` choice by forwarding the list to the
server's existing numeric command, and a two-argument form backed by a
`remotes` list in the workspace config. The tunnel and the three-argument form
do not change, and an older server refuses a list instead of ignoring it.

## Review Dispositions

### Required changes

All three ballots ask for the same four changes. All are incorporated.

| Change | IDs | Where |
| --- | --- | --- |
| Saved paths lose only a leading `~/`. Typed paths keep the current handling. | [ballot:antigravity#1] [ballot:claude#1] [ballot:codex#1] | Behavior; `src/remote.ts` (`saved`); `src/cli.ts`; `docs/setup-workspace.md`; saved-remote test with a HOME-prefixed absolute path |
| Reject NUL characters in the config. | [ballot:antigravity#2] [ballot:claude#4] [ballot:codex#4] | `src/state.ts`, for `name`, `host` and `repository` as codex asked; `test/install.configuration.test.ts` |
| Show the three-argument usage with the workspace lookup error. | [ballot:antigravity#3] [ballot:claude#3] [ballot:codex#3] | Behavior; `src/cli.ts`; the test case run from a folder that is not a repository |
| Make the roster test select `codex`, after `claude`, with its launcher generated. | [ballot:antigravity#4] [ballot:claude#2] [ballot:codex#2] | `test/cli.test.ts`, the `remote-host` case |

### Review from codex, `ccbe36746a631691bf1c5aa45f2573d3b449dd06`

- Finding 1, saved path handling: incorporated, as above.
- Finding 2, roster test: incorporated, as above.
- Findings 3 and 4 concern the other plans. This plan already sends a second
  word that older servers refuse, has no `--declare` support, and leaves roster
  rules to the server.
- Conclusion, show both the name and the usage for an empty list: incorporated
  in the empty-list message, and tested.

### Review from claude, `29ba7a1e9f53b8dfe42c5b63fd24ba5f56343c3e`

- C1, roster test: incorporated. C2, missing usage: incorporated. C3, saved
  paths: incorporated.
- X1 to X3 and A1 to A4 concern the other plans. None of the choices they object
  to is adopted here.

### Review from antigravity, `dc531020031db4e304b213b94f873af84ca6cb32`

- Claude finding 1, saved paths: incorporated.
- Claude finding 2(b), usage outside a repository: incorporated.
- Claude finding 2(a), accept `--config`: rejected. The issue does not ask for
  it, no ballot requires it, and `--product` selects a workspace from any
  folder. `allowedFlags` refuses it by name.
- Claude finding 3, NUL characters: incorporated.
- Claude finding 4, roster test: incorporated.
- Cross-plan notes: the field is named `repository` in the schema, tests and
  docs. `docs/coord-driver.md` stays in the file list.
- The five codex findings concern the other plan. This plan already separates an
  empty list from an unknown name, and uses a fake `ssh` instead of a module spy.
