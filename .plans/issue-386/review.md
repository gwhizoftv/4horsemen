# Plan review: issue 386

Plans reviewed:

- codex `ff62fd9913151c70d32bdb079cf8d7cf66c9d037`
- claude `df7a3bbfdef41ad26b09802f7d900f4f3c0321ac` (my own)
- antigravity `b5fc45db9d0b8ed8b640396c91c9d9ba6b160d1e`

Check I ran: I called the baseline build's `remoteRequest` with a request
containing `agents`. One word returned `{"key":"42","product":"work/app"}`
with no error. Two words threw `Invalid remote request`. I ran no test files.

## Findings

### Codex

**X1 (blocking). `src/remote.ts` entry and Risks: `agents` travels in the existing single JSON word, and old servers are handled by documentation.**
Rule: an explicit `--agents` list must be honored or refused, never ignored.
Failure: the desktop is updated and the server is not. `coord remote lab 42
--agents claude,codex` reaches a server that drops the unknown field and starts
every configured agent, including one left out because its quota is nearly gone.
Nothing is printed, and the saved roster is then fixed for that issue. The check
above shows the baseline decoder doing this.
Correction: when a list is present, send a second `remote-host` argument, which
baseline servers already refuse. No version negotiation or retry is needed.

**X2 (minor). `src/cli.ts` entry: `--agents` is the only option, and the workspace comes only from the current directory.**
Rule: an error must not recommend an option the command rejects.
Failure: outside a Git worktree, `resolveWorkspaceFromWorktree` says to `pass
--product <repository-path>`. The plan keeps that text, but `coord remote lab
42 --product ~/work/app` then fails as an unknown option.
Correction: accept `--product` in the two-argument form through the existing
`locateWorkspace`, or replace that advice.

**X3 (minor). Tests, `answers remote-host...`: configure `["claude", "codex"]` and select `codex`.**
Rule: the fixture must provide every launcher the flow opens.
Failure: `registeredWorkspace()` writes a launcher only for its first clone. The
test's first step is `manual`, which resolves the launcher of every configured
agent, so it stops with `Missing or non-executable launcher for codex` before
reaching the new assertion.
Correction: also call `generatedFiles` for the codex clone in this test.
Selecting `codex` is the right choice, because solo defaults to the first agent.

Scope and reuse are otherwise good. It adds no files, leaves roster rules to the
server and keeps the tests focused.

### Claude (my own plan)

**C1 (blocking for the test). Tests, `test/cli.test.ts`: configure two agents and expect `["claude"]`.**
Rule: the test must fail if `remote-host` decodes the list but does not pass it on.
Failure: the fixture's profile is `solo`, which already picks the first agent.
With `["claude", "codex"]`, an implementation that forgets to append `--agents`
still records `["claude"]` and passes. The missing codex launcher from X3 also
breaks this test's `manual` step.
Correction: select `codex`, and generate its launcher.

**C2 (minor). Behavior: the two-argument form outside an onboarded repository "reports the existing worktree error".**
Rule: the issue says the current arguments are required when no remotes exist,
so the user must be told what they are.
Failure: `coord remote my-server 42` in a plain folder prints the usage today.
Under this plan it prints only `is not a Git worktree`, and never mentions the
repository argument.
Correction: include the three-argument usage with the original error, as the
codex plan does.

**C3 (minor). Behavior: a saved `repository` gets the same home-directory handling as the argument.**
Rule: a path read from JSON was never expanded by the desktop shell, so an
absolute server path must stay absolute.
Failure: the desktop's HOME is `/home/ubuntu`, the server login is `deploy`, and
the saved path is `/home/ubuntu/work/app`. The prefix is stripped and the server
opens `/home/deploy/work/app`.
Correction: for saved paths strip only a leading `~/`, as the antigravity plan
does.

### Antigravity

**A1 (minor). `src/remote.ts` entry: `parseRemoteAgents` splits, trims, checks duplicates and aliases, and rewrites the list.**
Rule: reuse the existing validator and keep one owner of the roster rules.
Failure: `resolveIssueAgents` on the server already makes the empty, duplicate
and alias checks with the same messages. With a second copy on the desktop, a
later alias or rule change on the server can still be refused by an older
desktop, for a list the server would accept.
Correction: check only that the value is a string and that the key is not
`manual`. The server's `parseArgs` receives the list as one option value, and
rejects a value that starts with `-`.

**A2 (minor). `src/state.ts` entry: add `remotes` to `workspaceDeclarationSchema`.**
Rule: stay within the issue, which asks only for a section in the runtime config.
Failure: `buildWorkspaceConfig` merges with `{ ...saved, ...declared }`, so a
declared list replaces the saved one. An owner who reinstalls with a shared
declaration naming one remote loses their own saved SSH entries.
Correction: drop declaration support and write `remotes: input.saved?.remotes`.

**A3 (minor). `src/cli.ts` entry: detect a workspace by reading `worktreeRoot` and two Git config keys, then call `resolveStart`; also accept `--config` and `--coord-runtime`.**
Rule: use the existing workspace lookup rather than a second copy of its rules.
Failure: `resolveWorkspaceFromWorktree` and `ownerLocation` already make these
checks. A later change to how a workspace is located must also be made here, or
the short form will report "no workspace" where `coord 42` works.
Correction: call `locateWorkspace` and add the three-argument usage to its error.
`--product` covers use from another directory.

**A4 (minor). Tests: four files, with many cases for existing behavior.**
Rule: propose the fewest focused tests that fail before the change.
Failure: empty, duplicate and alias lists and a mismatched saved roster are
already the server command's behavior. `test/cli.test.ts` covers the list errors
through `coord 1 --agents`. The default and preservation of `remotes` are tested
in both the schema and builder suites, and flag order tests `parseArgs`. Each
process-based case in `remoteView.test.ts` also adds a spawned CLI run.
Correction: keep one forwarding case, the old-server refusal, one named lookup
with its two error cases, one server roster case and one config preservation
case.

The second-argument guard, the separate handling of saved paths, and keeping
`remote-host` ahead of `parseArgs` are all correct and should be kept.

## Conclusion

All three plans use the same sound outline: a `remotes` list in the workspace
config, the argument count choosing the form, and the server's existing roster
check deciding which agents run. None needs new files or dependencies.

- **Codex** is the smallest, but X1 must be fixed first. As written, a mixed
  version pair ignores the owner's agent choice without a warning.
- **Claude** refuses lists on older servers and stays small. C1 must be fixed so
  its test can catch a dropped list, and C2 and C3 should be adopted.
- **Antigravity** is correct on version skew and saved paths. It should drop the
  duplicate validator, declaration support, separate workspace detection and
  repeated tests.

Any final plan should refuse `--agents` on older servers, keep roster validation
on the server, preserve `remotes` on reinstall, and test the forwarded list with
an agent that is not the solo default.
