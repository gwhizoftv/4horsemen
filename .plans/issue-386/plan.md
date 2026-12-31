# Issue 386: choose agents and saved remotes in `coord remote`

Baseline: `235a6e12d938e9a1245cde5f3696053a58757e9f`.

## Behavior

| Command | Result |
| --- | --- |
| `coord remote <ssh-host> <issue\|manual> <repository>` | Unchanged. Reads no local config. |
| `coord remote <remote-name> <issue\|manual>` | Uses the `host` and `repository` saved under that name in the local workspace config. |
| Either form with `--agents a,b,c` | The server runs `coord <issue> --agents a,b,c`. |
| Two arguments, `remotes` empty | Prints the usage error, because all three arguments are needed. |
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

`host` is the SSH config name. `repository` is the path on the server and gets
the same home-directory handling as the current argument.

The local config is found the way other owner commands find it: from the
current onboarded repository or agent clone, or from `--product <local path>`.
`--product` is accepted only with the two-argument form.

## Exact File List to be changed or deleted

Changed (none deleted):

1. `src/state.ts`: add `remotes` to `coordinatorConfigSchema` as an array,
   default `[]`, of strict `{ name, host, repository }` objects. `name` and
   `host` must be nonempty, contain no whitespace and not start with `-`, the
   rule `remote()` already applies to a host. `repository` must be nonempty.
   Reject duplicate names in the existing `superRefine`.
2. `src/setupWorkspace.ts`: `buildWorkspaceConfig` lists every key it writes,
   so add `remotes: input.saved?.remotes`. Without it, a reinstall would erase
   the owner's remotes.
3. `src/remote.ts`:
   - `remote(args, io, agents?)` keeps its three-value `args`. The usage text
     names both forms and `--agents`.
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
     then passes the saved host and repository to `remote()`. If the list is
     empty it passes the two positionals on, and `remote()` prints its usage.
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
    the `remotes` section, the short form, `--agents`, and that both machines
    need this version for `--agents`.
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
   - Extend `answers remote-host with one private line...`: register two agents
     and have the launch that starts issue 1 send `claude` as the second word.
     Expect `originalRoster` to equal `["claude"]`. On the baseline the
     two-word request is refused.
   - Add one test for saved remotes, using `registeredWorkspace()` and a small
     fake `ssh` on `PATH` that logs its arguments and fails the remote command.
     With one saved remote, the short form reaches the saved host and the
     logged word decodes to the saved repository and issue. An unknown name
     prints `remote "other" is not configured.` With no remotes, the short form
     prints the usage. `manual --agents claude` is refused. The last three
     never call `ssh`.
3. `test/install.configuration.test.ts`
   - Add one test beside the `postComplete` preservation test: a fresh build
     has `remotes: []`, a rebuild from a saved config keeps its remotes, and a
     duplicate name is rejected by the schema.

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
  read and reports the existing worktree error. The three-argument form still
  works anywhere.
- **Editing remotes while a start is waiting.** The existing check can report
  `Workspace changed. Retry the command.` No state is lost.

## Conclusion

`coord remote` gains the local `--agents` choice by forwarding the list to the
server's existing numeric command, and a two-argument form backed by a
`remotes` list in the workspace config. The tunnel and the three-argument form
do not change, and an older server refuses a list instead of ignoring it.
