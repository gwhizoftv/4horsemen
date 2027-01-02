# Plan — issue 404: Copilot onboarding readiness and sandbox execution

The issue has three independent parts, each fixed where the fault is:

1. **Onboarding** asks the installed Copilot CLI, once, which account is signed in and
   which models it can use. It saves `mai-code-2` only when nothing is configured and
   the account can use it.
2. **Process identity** is read from the kernel (`sysctl` on macOS, procfs on Linux)
   instead of by running the setuid `ps`.
3. **Copilot's `TMPDIR`** moves to a private directory under `/tmp`. Branch preparation
   accepts a clone only when it is a worktree root.

## What was checked before planning

On macOS 26 arm64 with Node 26.12.1 and Copilot CLI 1.0.129:

| Question | Result |
| --- | --- |
| Does Seatbelt block `ps`? | Yes. `sandbox-exec` with `(allow default)` fails with `execvp() of '/bin/ps' failed: Operation not permitted`. |
| Does a `sysctl` read work there? | Yes. The system Perl (not setuid) calling `sysctl` for `KERN_PROC_PID` and `KERN_PROCARGS2` returns the same answer inside and outside Seatbelt. Perl itself starts in about 5 ms. |
| Can it reproduce what `ps` prints? | Yes. With `ps`'s escaping applied, the text equalled `LC_ALL=C ps -ww -o command=` for a 200 KB argument list, an empty argument, UTF-8 and every byte from 1 to 255. |
| What do other cases return? | No such PID: an empty result. Another user's process, or a zombie: `KERN_PROC_PID` succeeds and `KERN_PROCARGS2` fails with `EINVAL`. |
| Can Copilot list models without a prompt? | Yes. `copilot --headless --no-auto-update --stdio` answers the JSON-RPC methods auth.getStatus and models.list, framed with `Content-Length`. |
| What does a signed-out or rejected token return? | Both give `isAuthenticated: false` and a models.list error saying "Not authenticated". |

GitHub's public Copilot SDK uses the same flags and methods. Its generated types describe
models.list as the models available to the authenticated user, each with an `id` and an
optional policy.state of `enabled`, `disabled` or `unconfigured`.

Not checked: a signed-in models.list reply, whether the id is spelled `mai-code-2`
there, and anything on Linux. See Risks.

## Exact File List to be changed or deleted

No files are deleted.

### Part 1: onboarding

- `src/agentTrust.ts`
  - `copilotConfiguredModel` returns `{ model, source } | null`, where `source` is
    `COPILOT_MODEL` or the settings path. The order is unchanged.
  - An unreadable Copilot settings file throws an error naming it. Today it counts as
    "no model", which would let onboarding choose a default over an owner's setting.
- `src/setupWorkspace.ts`
  - `AgentSettingChoices` gains `copilotModel?: string`. `agentSettings()` uses it only
    for Copilot and only when the saved entry has no model.
- `src/install.ts`
  - `OnboardOptions` gains `copilotFindings?: DoctorFinding[]`, passed to `doctor`.
- `src/doctor.ts`
  - `DoctorOptions` gains `copilotFindings`. When supplied, even if empty, it replaces
    the offline sign-in check, so a problem is not reported twice and a verified sign-in
    does not print "not verified offline". Plain `coord doctor` stays offline.
  - `onboard` already withholds "Onboarded" and returns a failing code when doctor has
    findings, so an unresolved check needs no new exit path.
- `src/cli.ts`
  - In `onboard` only, after `reviewAgentSettings`, run the check when the roster
    includes Copilot and a home is available. Pass the chosen model and findings on.
  - Print the model and its source, for example
    `Copilot model: mai-code-2 (coord default, saved in <config path>)`.
  - `CliDependencies` gains `copilotAccess?: CopilotAccessReader`, like `codexQuota`.
  - `resolveConcreteCopilotModel` uses the new return shape. Freezing and relaunch do not
    change.

Outcome of the check:

| Configured model | Copilot's answer | Result |
| --- | --- | --- |
| Concrete | Listed and not `disabled` | Keep it; print it and its source |
| Concrete | Not listed, or `disabled` | Finding: names the source to edit and lists available ids |
| `auto` or malformed | Any | Finding: choose a concrete model; lists available ids if known |
| None | `mai-code-2` listed and not `disabled` | Save it in the workspace entry |
| None | `mai-code-2` unavailable | Finding: lists available ids; saves nothing |
| Any | Not signed in | Finding: run `copilot login`; also says which model is still unchecked |
| Any | No usable answer | Finding: the reason, that sign-in and model are both unchecked, and the `coord onboard` command to retry |

- Nothing replaces a configured value, and global Copilot settings are never written.
- A session that Copilot reports as `authType: "gh-cli"` counts as not signed in. Coord
  already keeps Copilot's login separate from the repository's GitHub account.
- With `COPILOT_PROVIDER_BASE_URL` set, GitHub's list does not apply. Keep the existing
  offline credential check, require an explicit concrete model, never apply the default,
  and print that the provider's model was not verified.

### Part 2: process identity

- `src/coordinatorRunner.ts`
  - Replace `psArgs`, `psOptions`, `command` and the promisified `ps` call with the new
    module. Keep the three outcomes: the command text, `""` for a completed lookup with
    no match, and `null` when lookup is unavailable and so cannot disprove ownership.
  - The claim error becomes `Cannot identify the coordinator process.`
  - Observers still do not block on a child process.
- `src/postComplete.ts`
  - `processIdentity` uses the new module, still requires the process to lead its own
    group, and still returns `undefined` when that cannot be read. Export it for the
    in-sandbox test.
- `src/setupWorkspace.ts`
  - After the existing probe, `checkCopilotSandboxHost` runs the identity probe for
    coord's own PID outside and then inside the sandbox, and requires equal output.
  - On failure it says process identification is unavailable inside Copilot's sandbox,
    that claims and tests would fail there, and what to check. Doctor already turns this
    into a finding, and every Copilot launch already calls it.
- `src/doctor.ts`
  - Widen that finding's fix text, which now mentions only the sandbox program.

### Part 3: `TMPDIR` and clone roots

- `src/setupWorkspace.ts`
  - Add `copilotTempDir(clone)`: `coord-copilot-<16 hex of the clone path's SHA-256>`
    under the real path of `/tmp`. The name is fixed, so uninstall finds it whatever
    `TMPDIR` was at launch.
  - Add a create function (mode 0700) and a remove function. Both refuse a symbolic link,
    a non-directory, or a directory that another user owns or can access. Create also
    refuses a path inside the clone, `coordRoot` or `completesRoot`.
  - `CopilotSandboxPaths` gains `tmp`. The macOS profile allows writes there instead of
    the clone's old temporary folder, and no longer creates that folder.
- `src/cli.ts`
  - `prepareCopilotLaunch` creates the directory and prints `tmp=<path>`.
- `scripts/lib/launcher.sh`
  - `launcher_prepare_copilot` reads `tmp=`, requires it, and exports or unsets
    `COORD_COPILOT_SANDBOX_TMP` with its siblings.
  - It grants Copilot's file tools the same directory (`--add-dir`, read and write).
    They could reach the old location, so without this an unattended run would stop at a
    permission prompt.
  - The `copilot-bash` template requires the variable, recreates the directory if the
    system cleaned it, and exits 126 if it is a link or has another owner. Linux binds it
    after the `/tmp` tmpfs. Both platforms set `TMPDIR` to it.
- `src/install.ts`
  - `unwireAgentClone` removes the directory for Copilot, including when the clone itself
    is deleted, and honours `--dry-run`. It still removes an empty old folder.
- `src/gitExec.ts`
  - Replace `isGitWorktree` with `isWorktreeRoot`: the folder has its own `.git` entry
    and `worktreeRoot` resolves to the folder itself. Linked worktrees still pass.
- `src/prepareAgentBranch.ts`
  - Use it in `snapshotCloneReadiness` and `planManualClone`, the only two callers. A
    plain subfolder then takes the existing `skipped-missing` path before any branch or
    cleanup command.

### Tests and documentation

- `test/cli.test.ts`
- `test/doctor.test.ts`
- `test/install.launchers.test.ts`
- `test/install.uninstall.test.ts`
- `test/prepareAgentBranch.test.ts`
- `test/runLoop.publication.test.ts`
- `test/support/plainClones.ts`: rename the one overridden helper.
- `docs/setup-workspace.md`: onboarding check and default model, temporary directory,
  doctor's new check, and the macOS verification row.
- `docs/repo-map.md`: list the two new modules.

## Exact file list to be created

- `src/processIdentity.ts`
  - `processCommand(pid)`, an asynchronous version for observers, `processBirth(pid)`
    (process group and start time), and `processProbe(pid)`, the command line the sandbox
    check runs.
  - macOS: run `/usr/bin/perl` by absolute path with a clean environment. `EINVAL` from
    the argument read means "no match"; any other failure means "unavailable".
  - Linux: read `cmdline` and `stat` under `/proc`. Start time is the kernel's tick count
    plus the boot id. A missing process is "no match" only if `/proc` itself is readable.
  - Apply the escaping `ps` uses, so a coordinator started before an upgrade still
    matches its saved claim.
- `src/copilotAccess.ts`
  - `readCopilotAccess`: start Copilot through the launcher library's existing executable
    lookup, remove the four repository token variables as the launcher does, send the two
    requests, and return the sign-in state and models. Bound time and output, and always
    stop the child.
  - `checkCopilotReadiness`: the decision table above, given a reader.

## Reuse and Scope

Reused as they are:

- Onboarding: `launcher_environment` in the launcher library, the `reviewed` guard
  against settings changing mid-onboarding, `DoctorFinding`, `inspectCopilotAuth`, and
  the injected-reader pattern of `readCodexQuota`.
- Sandbox: the managed-file checks. They already refuse a stale launcher or wrapper and
  tell the owner to run `coord install`, so the new launch line needs no migration.
- Branches: `worktreeRoot`, and the `skipped-missing` result.
- Tests: `runnerFixture`, `recordedCommands`, `describedProduct`,
  `installedCopilotFixture`, `seedLocalClone`, `ensureBuilt`, and the existing sandbox
  fixture in the launcher tests.

Why each new file is needed:

- `src/processIdentity.ts` is used by the runner, post-completion and the sandbox check.
  The runner imports post-completion, which imports workspace setup, so keeping it in the
  runner would create an import cycle. Workspace setup would work, but that file is
  already 1,500 lines about installation, and this is platform code with its own tests.
- `src/copilotAccess.ts` holds one vendor's protocol. `runArgv` cannot be used: it closes
  the child's input and, with a timeout, keeps only the last 32 KiB of output. Codex's
  reader has different framing and a Codex-specific sequence.

No dependency or new test file is added. Out of scope:

- `ps` in test-only tmux helpers, which list whole process trees to clean up servers.
- `coord install`, which stays a repair command without a network check.
- The sandbox's other rules, and the coordinator's own verification, which stays outside.

## Tests

Each case fails today unless marked as a guard.

`test/cli.test.ts`

1. Process lookup: a child with UTF-8, tab, newline and empty arguments is identified,
   and a vanished PID gives `""`. Compare with `ps` only where `ps` can run.
2. Change "distinguishes an invisible PID from an unavailable ps" to control the new
   module instead of a fake `ps` on `PATH`. Point the non-blocking check at the new probe.
3. Onboarding decisions, one table over the injected reader with recorded setup commands:
   default saved; saved entry beats environment beats settings; `auto`; unlisted;
   disabled; signed out with a model set; no answer; custom provider. Assert the model
   passed on, the findings and the printed source. A roster without Copilot never calls
   the reader.
4. Extend the existing real Copilot onboarding case so its stub `copilot` speaks the
   protocol and records whether it saw `GH_TOKEN`. Expect exit 0 and `mai-code-2` in
   the workspace config, then start an issue with the same environment and expect that model
   frozen. Onboard again with a different saved model and expect it kept.
5. In the existing launch case, expect `tmp=` and a private directory outside the clone.

`test/install.launchers.test.ts`

6. In the existing `copilot-bash` case, make the fixture clone a real repository, because
   the fault depends on Git discovery. Inside the sandbox:
   - `$TMPDIR` is writable and outside the clone, and Git does not resolve it to the
     clone. As a control, a folder inside the clone does resolve to it.
   - A Node script using the built modules claims a runner under `$TMPDIR`, observes it,
     and reads `processIdentity` for a child that leads its own group.
7. In the existing launcher case, expect the exported variable and the new grants.

Other files

8. `test/doctor.test.ts`: replace the probe with a failing command and expect an
   actionable Copilot finding. The existing healthy case is the guard.
9. `test/install.uninstall.test.ts`: in the existing Copilot case, put a file in the
   temporary directory and expect deselection to remove the directory.
10. `test/prepareAgentBranch.test.ts`: one repository with a tracked edit, an untracked
    file and a plain subfolder given as the agent root. Call issue preparation, base
    readiness with `force-wipe`, and manual readiness. Expect `skipped-missing` each time,
    with the branch, HEAD and both files unchanged.
11. `test/runLoop.publication.test.ts`: the interrupted-hook case decides what to expect
    by running `ps`, so it would fail inside the sandbox once the product works there.
    Compare the saved identity with `processIdentity` instead.

No loops or retries are added. Cases 4 to 7 remove the `/tmp` directories they create.

The implementer runs each changed test file in full, plus `pnpm lint` and
`pnpm typecheck`:

- `pnpm exec vitest run --config vitest.config.ts` with the doctor, branch and
  publication test files
- `pnpm exec vitest run --config vitest.system.config.ts` with the CLI, launcher and
  uninstall test files

## Alternatives Rejected

- **Allow `ps` in the profile, or run it unsandboxed.** macOS refuses setuid programs
  under any Seatbelt profile, and the issue forbids weakening the sandbox.
- **`pgrep` or `lsof`.** Both run under Seatbelt, but neither reports start time, which
  post-completion needs before it may signal a process group.
- **A native add-on, or Node's `node:ffi`.** The first adds a compiled dependency. The
  second is still marked experimental in Node 26.
- **Store a start time in runner claims.** A format change the issue does not need.
  Claims keep comparing the command, as they do now.
- **Check the model with `copilot -p`.** It spends a request on every onboarding.
  Searching CLI help is free, but the issue rules it out.
- **Verify online in every `coord doctor` or issue start.** It would make a local
  diagnostic depend on the network. Only onboarding promises readiness.
- **Use `os.tmpdir()` or a folder beside the clone.** The first changes with the caller's
  `TMPDIR`, so uninstall could miss it, and it could itself be inside a repository. The
  second puts a folder in the owner's project directory.
- **Set `GIT_CEILING_DIRECTORIES`.** Coord strips it on purpose, and it protects only
  tools that pass it on.

## Risks and Mitigations

- **The signed-in model reply is unverified here.** I ran Copilot only with an empty home,
  to avoid using the owner's account. Before finishing, the implementer asks the owner to
  run `coord onboard` once while signed in and records the result in the macOS row. A
  different reply shape or id gives a finding, never a false success.
- **Copilot changes its server protocol.** The result is "no usable answer" with the
  reason and retry command. An onboarded workspace keeps working, because issue start
  does not use this check.
- **Apple removes Perl.** Claims would then fail on macOS with a clear error, and doctor
  would report it. All platform code is in one file, so replacing the reader is local.
- **Linux is unverified from this machine.** Case 6 runs the real `bwrap` path on a Linux
  host. I expect `ps` to print `?` for non-ASCII bytes in the C locale there; case 1
  compares against the real program and settles it.
- **Upgrading during a run.** Runner claims still match. An interrupted hook saved by an
  older version will not match, so coord takes the existing path of asking the owner to
  confirm it stopped. A Copilot session still open when its clone is reinstalled lacks the
  new variable; its shell refuses to run until `coord attach` relaunches it.
- **A predictable name in shared `/tmp`.** Ownership, mode and link checks run at launch,
  again in the wrapper, and before removal. Another user can only cause a refusal.
- **Another user's process reuses a PID.** Its arguments cannot be read, so it counts as
  no match. That is safe because claim files are readable only by the user who wrote them.

## Conclusion

Onboarding stops reporting success until Copilot's sign-in and model are confirmed, and it
fills in `mai-code-2` only when nothing else is set. Coord identifies processes inside
Copilot's sandbox without weakening it, and doctor proves that on each host. Temporary
files leave the clone, and branch preparation cannot act on an enclosing repository even
if a temporary directory ends up inside one again. The change adds two source files and no
dependency.
