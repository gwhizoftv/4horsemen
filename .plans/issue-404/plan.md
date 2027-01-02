# Plan — issue 404: Copilot onboarding readiness and sandbox execution

Third revision, of `4e5bb7a948a566d909117f7adf31e5344ac91322`. Only the ownership check on
Copilot's temporary directory has changed. The issue has three independent parts, each fixed
where the fault is:

1. **Onboarding** asks the installed Copilot CLI, once, which account is signed in and
   which models it can use. It saves `mai-code-2` only when nothing is configured and the
   account can use it. Anything left unchecked blocks success.
2. **Process identity** is read from the kernel (`sysctl` on macOS, procfs on Linux)
   instead of by running the setuid `ps`. Saved claims keep today's text.
3. **Copilot's `TMPDIR`** moves to a private directory under `/tmp`. Branch preparation
   accepts a clone only when it is a worktree root.

## What was checked before planning

On macOS 26 arm64 with Node 26.12.1 and Copilot CLI 1.0.129, signed out, in empty homes:

| Question | Result |
| --- | --- |
| Does Seatbelt block `ps`? | Yes, `execvp() of '/bin/ps' failed: Operation not permitted`, even with `(allow default)`. |
| Does a `sysctl` read work there? | Yes. The system Perl (not setuid) reads `KERN_PROC_PID` and `KERN_PROCARGS2` with the same result inside and outside Seatbelt. |
| Can it reproduce `ps` output? | Yes. With `ps`'s escaping applied, it equalled `LC_ALL=C ps -ww -o command=` for a 200 KB argument list, an empty argument, UTF-8 and every byte from 1 to 255. |
| Can it tell why arguments are unreadable? | Yes. `KERN_PROC_PID` also gives the PID, state and owner. It showed root for PID 1 and state 5 for a zombie. Arguments fail with `EINVAL` for both. |
| What if a sandbox hides other processes? | The Perl read still worked. |
| Can Copilot list models without a prompt? | Yes. `copilot --headless --no-auto-update --stdio` answers auth.getStatus and models.list over JSON-RPC with `Content-Length` frames. Signed out, the first says `isAuthenticated: false` and the second is an error. |
| What does that query write? | With `--log-dir` set elsewhere, Copilot's settings file was unchanged. The CLI left an empty lock file and log folder, and added `firstLaunchAt` to its own state file on the first run only. |
| Does it check a custom provider? | No. With `COPILOT_PROVIDER_BASE_URL` pointing at a local server, models.list never contacted it and still required a GitHub sign-in. |
| Does an invalid token count as signed in? | No. With a made-up `COPILOT_GITHUB_TOKEN`, auth.getStatus said `isAuthenticated: false`. |
| Is changing `HOME` enough to isolate it? | No. An inherited `COPILOT_HOME` was still used and written to. Replacing both left it untouched. |
| What happens to a saved `auto` model? | In a flat workspace, `coord onboard` exits 2 with only the schema error and never mentions sign-in. It fails at the command's second saved-config read. From reading the code, a nested workspace fails at the first. |
| Can a test reach a successful onboarding? | Not with a local origin, which always gives a startCompatibility finding. With a GitHub origin that Git's insteadOf setting redirects to a local repository, it exits 0. Today it does so with no model set, which is the bug. |
| What do a stalled and a missing reader look like? | Synchronously, no exit status and `ETIMEDOUT` or `ENOENT`. Asynchronously, a killed child with no exit code, or `ENOENT`. |
| Can a marker inside the directory survive macOS's cleaning of `/tmp`? | Yes, if it is a symbolic link. The cleaning script deletes only idle regular files and empty directories. Running its two searches without the age limits removed every file and left the link and the directory. |
| Does the wrapper's ownership step work in Bash 3.2? | Yes, as a prototype. With the contents swapped in place, so that inode and creation time were identical, it refused and kept the file, both with no marker and with another marker. It also kept a foreign record, and finished a setup interrupted between marker and record. In 20 rounds of six parallel commands recreating the directory, none failed. |
| What does `--add-dir` grant? | File access, and it loads skills and agents from that directory "as trusted configuration" (CLI help). |
| Can a sandboxed test create a sibling under `/tmp`? | No: `Operation not permitted`. Nested `sandbox-exec` does work. |

For Linux I read the procps 4.0.4 source. In the C locale `ps` drops trailing NULs, turns
other NULs and newlines into spaces, and prints remaining control characters as `.` and
bytes from 0x80 as `?`. I ran nothing on Linux, and no signed-in model list was seen.

## Exact File List to be changed or deleted

No files are deleted.

### Part 1: onboarding

- `src/agentTrust.ts`
  - `copilotConfiguredModel` returns `{ model, source } | null`. The order is unchanged:
    `COPILOT_MODEL`, then Copilot's settings file.
  - It throws an error naming the file when that file is unreadable, or its model is not a
    string. Today both count as "no model", which would let onboarding save a default over
    an owner's setting. With no home it reads only the environment.
- `src/setupWorkspace.ts`
  - `AgentSettingChoices` gains `copilotModel?: string`. `agentSettings()` uses it only
    for Copilot and only when the saved entry has no model.
- `src/install.ts`
  - `readPreviousConfig` throws a `SavedConfigError`, with today's message and the config
    path, when a saved config cannot be read or is invalid.
  - `OnboardOptions` gains `copilotFindings?: DoctorFinding[]`, passed to `doctor`.
  - When the roster includes Copilot and no findings were supplied, `onboard` passes a
    blocking "Copilot access was not checked" finding. A direct caller therefore cannot
    register a workspace unchecked.
- `src/doctor.ts`
  - `DoctorOptions` gains `copilotFindings`. When supplied, even if empty, it replaces the
    offline sign-in check, so nothing is reported twice. Plain `coord doctor` stays
    offline.
  - `onboard` already withholds "Onboarded" and the owner registration when doctor has
    findings, so no new exit path is needed.
- `src/cli.ts`
  - In `onboard` only, after `reviewAgentSettings`, run the check whenever the roster
    includes Copilot, with or without a home. Pass the findings on, and the default model
    if one was verified.
  - A saved config can fail validation before that point, for example with `auto`. The
    command reads saved configs in two places. Move the second read next to the first and
    catch `SavedConfigError` around both. If the requested roster includes Copilot, run the
    sign-in decision, and the model decision on the model read from the raw JSON if there is
    one. Then fail with the original error followed by those findings. Nothing from the
    invalid file is installed, no default is offered, and the exit code stays 2. Other
    rosters and `coord install` see today's error.
  - Print the model and its source, for example
    `Copilot model: mai-code-2 (coord default, saved in <config path>)`.
  - `CliDependencies` gains `copilotAccess?: CopilotAccessReader`, like `codexQuota`.
  - `resolveConcreteCopilotModel` uses the new return shape. Freezing and relaunch do not
    change.

The check makes three separate decisions. Each adds its own finding, so one run reports
every problem:

| Decision | Passes when | Otherwise |
| --- | --- | --- |
| Configured model | It is a concrete, valid id, or nothing is configured | `auto`, malformed or unreadable: name the source and say how to choose a concrete model |
| Sign-in | Copilot reports its own sign-in | Run `copilot login`, or replace `COPILOT_GITHUB_TOKEN` if that is set |
| Access | The chosen id, or `mai-code-2` if none is configured, is listed and its policy is absent or `enabled` | If signed out, say access is unchecked, not that the model is unavailable. If signed in and unlisted, say it is unavailable and list usable ids. For any other policy state, including `unconfigured`, say it must be enabled first |

- If there is no usable answer, the finding gives the reason, says that sign-in and model
  access are unchecked, and gives the `coord onboard` command to retry.
- The default is saved only when all three decisions pass and nothing is configured.
  Nothing replaces a configured value, and Copilot's settings are never written.
- With `COPILOT_PROVIDER_BASE_URL` set, access always stays unchecked, because the model
  query does not reach the provider. Onboarding reports a blocking finding: the provider's
  model was not verified; unset the provider variables and rerun `coord onboard`. A
  provider key, a loopback address or GitHub's list does not count.

### Part 2: process identity

- `src/coordinatorRunner.ts`
  - Replace `psArgs`, `psOptions`, `command` and the promisified `ps` call with the new
    module. Claims keep the same command text, so old and new versions agree about a
    running coordinator, and a different command still clears a stale claim.
  - The claim error becomes `Cannot identify the coordinator process.`
  - Handover, polling and signal rules do not change, and observers stay asynchronous.
- `src/postComplete.ts`
  - `processIdentity` uses the new module, still requires the process to lead its own
    group, and still returns `undefined` when that cannot be read.
- `src/setupWorkspace.ts`
  - After the existing probe, `checkCopilotSandboxHost` reads coord's own PID outside and
    then inside the sandbox. It requires the same command, process group and start time.
  - On failure it says process identification is unavailable inside Copilot's sandbox,
    that claims and tests would fail there, and what to check. Doctor already turns this
    into a finding, and every Copilot launch already calls it.
- `src/doctor.ts`
  - Widen that finding's fix text, which now mentions only the sandbox program.

Synchronous claims and asynchronous observers share these outcomes:

| Evidence | Result | Effect on a claim |
| --- | --- | --- |
| No such process, a zombie, or another user's process | `""` | Cleared |
| Our process, with readable arguments | The command text | Kept only if it matches |
| Reader missing or refused, a short or wrong-PID reply, or our live process with unreadable arguments | `null` | Kept |

"No such process" also requires `kill(pid, 0)` to fail. If it succeeds, the process is
only hidden and the result is `null`. `EPERM` alone never decides.

On macOS every read is a subprocess with a fixed limit, as today:

| Read | Limit | On timeout, missing reader or nonzero exit |
| --- | --- | --- |
| Claim, synchronous | 2 seconds | `null`. Another live process keeps its claim. Publishing our own claim fails with the error above. |
| Observer, asynchronous | 2 seconds | `null`, so the runner still counts as live. The event loop is never blocked. |
| Hook process group and start time | 1 second | `undefined`, as today, so coord never signals that group |
| Sandbox check, each read | 5 seconds, like the existing probe | A failed check |

The sandbox check needs positive evidence: a nonempty command, a process group and a start
time from both reads, which must then match. Two reads that fail the same way do not pass.
Linux reads procfs directly, and only its sandbox check starts a process, with the same
5-second limit.

### Part 3: `TMPDIR` and clone roots

- `src/setupWorkspace.ts`
  - Add one function that prepares the directory and one that removes it. The name is
    `coord-copilot-<uid>-<16 hex of the clone path's SHA-256>` under the real path of
    `/tmp`.
  - Each time coord creates the directory, it puts a marker in it: a symbolic link named
    .coord-owner whose target is a new random 128-bit value in hex. The link points at
    nothing and is only ever read as text. Creating a link fails if one exists, so parallel
    commands agree on one value.
  - Preparing then writes a record, copilot-tmp, in the clone's .coord/bin folder. It has
    three lines: a fixed coord heading, the full path and the marker's value. Cleaning
    `/tmp` cannot remove the record, and Copilot's shell already cannot write there on
    either platform.
  - The directory is coord's only if its marker's value equals the record's. Inode and
    creation time are never used, so it does not matter if a replacement shares them or the
    filesystem does not report them.
  - Coord always works out the expected path itself, from the user id, the clone and the
    base. The record only confirms it and never chooses what is used or deleted.
  - Before the record is read, written or deleted, it must pass the checks the neighbouring
    wrappers use: no symbolic link in its path, a regular file, not tracked by Git, and the
    heading with the expected path. Otherwise launch refuses, uninstall keeps the record and
    the directory, and both name the file. A link's target is never touched. If the clone
    itself is being deleted, the record goes with it and the directory is still kept.
  - An existing directory is used only if it is a real directory, owned by this user with
    mode 0700, and either its marker matches the record or it is empty. Empty means it holds
    nothing, or only a well-formed marker, which is what an interrupted setup leaves. A
    missing or empty one gets a marker if it has none, and its value is recorded by writing
    a temporary file and renaming it. Anything else is refused, even at the recorded path.
    Launch names the directory and says to move it aside.
  - Preparing also refuses a path that overlaps the clone, `coordRoot` or `completesRoot`
    in either direction, or that is inside a Git worktree.
  - Removal needs a trusted record, the same directory checks and a marker that matches. If
    the directory is already gone, only the record is removed. Anything else is kept and
    reported.
  - `CopilotSandboxPaths` gains `tmp`. The macOS profile allows writes there instead of
    the clone's old temporary folder, and stops a command from removing or replacing the
    directory itself, as it does for other protected parents. The old folder is no longer
    created.
- `src/cli.ts`
  - `prepareCopilotLaunch` prepares the directory and prints `tmp=<path>`.
  - `CliDependencies` gains `copilotTempBase?: string`. Only tests set it. No flag,
    environment variable or saved setting can, and the same checks apply.
- `scripts/lib/launcher.sh`
  - `launcher_prepare_copilot` reads and requires `tmp=`, and exports or unsets
    `COORD_COPILOT_SANDBOX_TMP` with its siblings. Copilot's `--add-dir` and tool grants
    do not change.
  - The `copilot-bash` template requires the variable, requires it to equal the recorded
    path, and refuses an overlap with the clone or either root. It recreates a missing
    directory with mode 0700, so cleaning does not break a running session. It exits 126
    unless the directory is private, owned by this user and not a link.
  - It then applies the same ownership rule. If the marker does not match, it lists the
    directory, reads the record again, and only then refuses contents or sets up an empty
    directory. That order lets parallel commands recreate the directory without a lock: a
    file can only appear after some command has recorded the marker, and every command
    records the same value. Like launch, it replaces only a coord-written record. Launch has
    already refused a tracked one.
  - These steps use shell tests and `ls`, `ln`, `readlink`, `od`, `mktemp` and `mv`, with
    options that macOS and Linux share.
  - Linux binds the directory after the `/tmp` tmpfs. Both platforms set `TMPDIR` to it.
- `src/install.ts`
  - `unwireAgentClone` removes the directory and record for Copilot before removing the
    wrappers, whether or not the clone is being deleted, and honours `--dry-run`. It still
    removes an empty old folder.
  - `InstallOptions`, `OnboardOptions` and `UninstallOptions` gain the same test-only
    `copilotTempBase`, so removal never takes its base from the record.
- `src/gitExec.ts`
  - `isGitWorktree` now requires the folder to have its own `.git` entry and
    `worktreeRoot` to resolve to the folder itself. Linked worktrees still pass.
  - Its only callers are `snapshotCloneReadiness` and `planManualClone`. A plain subfolder
    then takes their existing `skipped-missing` path before any branch or cleanup command.

### Tests and documentation

- `test/cli.test.ts`
- `test/doctor.test.ts`
- `test/install.launchers.test.ts`
- `test/install.uninstall.test.ts`
- `test/prepareAgentBranch.test.ts`
- `test/runLoop.publication.test.ts`
- `docs/setup-workspace.md`: onboarding check, default model, custom-provider limit,
  temporary directory, doctor's new check, and the macOS verification row.
- `docs/repo-map.md`: list the two new modules.

## Exact file list to be created

- `src/processIdentity.ts`
  - Synchronous and asynchronous command lookups, a process group and start time lookup,
    and the command line the sandbox check runs. All share one parser.
  - macOS: run `/usr/bin/perl` by absolute path with a clean environment, on every
    supported Node version. Check the reply's length and PID, and read only the declared
    number of arguments, never the environment that follows them.
  - Linux: read `cmdline`, `stat` and `status` under `/proc`. Start time is the kernel's
    tick count plus the boot id, which clock changes cannot move.
  - Apply each platform's `ps` escaping for the C locale.
  - Apply the limits above in one place, and map every failure to "unavailable".
- `src/copilotAccess.ts`
  - `readCopilotAccess`: start Copilot through the launcher library's existing executable
    lookup, send the two requests, and return the sign-in state and models. Bound time and
    output, always stop the child, and never include raw replies in messages.
  - It uses the same Copilot home and credentials as the launcher, and removes the same
    four repository token variables. Logs, and the GitHub CLI's config folder, point to a
    private temporary directory that is always deleted. A session reported as
    `authType: "gh-cli"` counts as not signed in.
  - With no home, a supplied, nonblank `COPILOT_GITHUB_TOKEN` is required. Without one,
    Copilot is not started, and the finding says sign-in and access are unchecked and how to
    supply a token. With one, the child gets that temporary directory as both `HOME` and
    `COPILOT_HOME`, replacing any inherited values. These overrides apply to the Copilot
    child only, not to finding the program.
  - `checkCopilotReadiness`: the three decisions above, given a reader.

## Reuse and Scope

Reused as they are:

- Onboarding: `launcher_environment` in the launcher library, the `reviewed` guard against
  settings changing mid-onboarding, `DoctorFinding`, `COPILOT_MODEL_PATTERN`, and the
  injected-reader pattern of `readCodexQuota`.
- Sandbox: `isPathInside`, the protected .coord/bin folder, and the managed-file checks.
  Those already refuse a stale launcher or wrapper and tell the owner to run
  `coord install`, so the new launch line needs no migration.
- Branches: `worktreeRoot`, and the `skipped-missing` result.
- Tests: `runnerFixture`, `recordedCommands`, `describedProduct`,
  `installedCopilotFixture`, `seedLocalClone`, `fixture`, `seedPendingPublication`,
  `ensureBuilt`, and the existing `runInSandbox` helper.

Why each new file is needed:

- `src/processIdentity.ts` is used by the runner, post-completion and the sandbox check.
  The runner imports post-completion, which imports workspace setup, so keeping it in the
  runner would create an import cycle. Workspace setup would work, but that file is
  already 1,500 lines about installation.
- `src/copilotAccess.ts` holds one vendor's protocol. `runArgv` cannot be used: it closes
  the child's input and, with a timeout, keeps only the last 32 KiB of output. Codex's
  reader has different framing and a Codex-specific sequence.

No dependency or new test file is added, and no Node entry point is spawned from source.
Out of scope:

- `ps` in test-only tmux helpers, which list whole process trees to clean up servers.
- `coord install`, which stays a repair command without a network check.
- The sandbox's other rules, and the coordinator's own verification, which stays outside.

## Tests

Each case fails today unless marked as a guard.

`test/cli.test.ts`

1. Process lookup: a child with UTF-8, tab, newline and empty arguments is identified, and
   a vanished PID gives `""`. Where `ps` can run, the text must equal its output. Saved as
   a claim, that text is observed as live, and a different text is not. The existing
   dead-record fixtures stay as they are (guard).
2. Change "distinguishes an invisible PID from an unavailable ps" to feed the shared
   parser instead of putting a fake `ps` on `PATH`. For both synchronous and asynchronous
   readers under `EPERM`: another user's process and a zombie clear the claim. A short
   reply and our own process with unreadable arguments keep it. So do a timeout and a
   missing reader, and with either one publishing our own claim fails. Inject those two
   through the `childProcess` spy this file already uses. The new module looks up
   `execFile` when it is called, so the spy reaches both readers. Expect the 2-second limit
   on both calls. No test waits for a real timeout. These two need macOS, where the reader
   is a subprocess. Point the non-blocking check at the new probe.
3. Onboarding decisions, one table over the injected reader with recorded setup commands:
   - default saved; saved entry beats environment beats settings
   - `auto` while signed out gives both findings; an unreadable settings file saves nothing
   - unlisted; `disabled`; `unconfigured`; no answer; custom provider; no home

   Assert the model passed on, the findings and the printed source. A roster without
   Copilot never calls the reader.

   Add a saved `auto` while signed out, once in a flat and once in a nested workspace,
   because they fail at different reads. Expect exit 2, the schema error, the model remedy
   and the sign-in remedy. Setup is never called and the config file is unchanged.
4. `readCopilotAccess` against a small stub `copilot`, with no workspace: split and
   out-of-order frames, a signed-out error, a policy state passed through, a secret in a
   malformed reply kept out of the message, and a hang stopped by a short limit. The stub
   records its environment, which must have no repository token. Then, with no home and an
   inherited `COPILOT_HOME` holding a sentinel file:
   - Without a token, the stub never starts and sign-in is unchecked.
   - With one, the stub sees the same private directory as `HOME` and `COPILOT_HOME`. The
     inherited folder is unchanged and the private one is gone afterwards.
5. Extend the existing real Copilot onboarding case, with the same stub. Give its product a
   GitHub origin redirected to the fixture's local repository, so that nothing but the
   Copilot check can block it:
   - Call `onboard` directly without a check. Expect a blocking finding, no "Onboarded", no
     registration and no saved model.
   - Run `coord onboard` with `COPILOT_PROVIDER_BASE_URL` set to a loopback port where
     nothing listens, and everything else healthy. Expect a failing exit whose only finding
     is the unchecked provider and its remedy, no "Onboarded", no registration and no saved
     model. This goes through the real `onboard` and `doctor`, so it fails if either drops
     the finding.
   - Unset the provider and run it again. Expect exit 0, `mai-code-2` in the workspace
     config, and an unchanged Copilot settings file. Start an issue, using the start stub
     from the existing Copilot start case, and expect that model frozen.
   - Onboard again with a different saved model and expect it kept.
6. In the existing launch case, expect `tmp=` and a private directory outside the clone.

`test/install.launchers.test.ts`

7. In the existing `copilot-bash` case, make the fixture clone a real repository, because
   the fault depends on Git discovery. Inside the sandbox:
   - `$TMPDIR` is writable and outside the clone, and Git does not resolve it to the
     clone. As a control, a folder inside the clone does resolve to it.
   - After the directory is deleted from outside, the next command works again. Then empty
     it in place, marker included, and add an owner's file. The next command exits 126 and
     the file survives.
   - A path that differs from the record, and a missing variable, each exit 126.
   - A Node script using the built modules claims and observes a runner, then runs one real
     hook through `runPostComplete` with `runArgv`. The saved row must have a nonempty
     `processIdentity`. The parent test prepares the runtime with `fixture` and
     `seedPendingPublication` under the sandbox's `TMPDIR`. The hook sleeps briefly so that
     its identity can be read.
8. In the existing launcher case, expect the exported variable and unchanged grants.

Other files

9. `test/doctor.test.ts`: replace the probe with a failing command, then with one that
   succeeds but prints nothing both inside and outside. Expect an actionable Copilot finding
   each time. The existing healthy case is the guard.
10. `test/install.uninstall.test.ts`, in the existing Copilot case:
    - Deselection removes the recorded directory and its contents.
    - Empty the recorded directory in place and add an owner's file, leaving the record as
      it was. This stands for a replacement that got the same inode and creation time, and
      guarantees both on every host without waiting or relying on inode reuse. Launch
      preparation refuses it, uninstall keeps and reports it, and the file survives both.
      Repeat with a marker holding a different value, and with no record. An empty directory
      is accepted.
    - Make the record a link to an owner's file, then a file tracked by Git. Each time,
      preparation refuses, and uninstall keeps and reports the record, the directory and the
      link's target.
11. `test/prepareAgentBranch.test.ts`: one repository with a tracked edit, an untracked
    file and a plain subfolder given as the agent root. Call issue preparation, base
    readiness with `force-wipe`, and manual apply. Expect `skipped-missing` each time, with
    the branch, HEAD and both files unchanged.
12. `test/runLoop.publication.test.ts`: the interrupted-hook case decides what to expect by
    running `ps`, so it would fail inside the sandbox once the product works there. Expect
    a saved identity on macOS and Linux instead.

Temporary directories in cases 6, 7 and 10 use a base inside the test's own `TMPDIR`, so
they also work inside Copilot's sandbox and are deleted with the fixture. No loops or
retries are added.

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
- **Node's `node:ffi`, Python or a native add-on.** The first prints an experimental
  warning and is missing from Node 26.0. The second needs Apple's developer tools. The
  third adds a compiled dependency.
- **Store a start time in runner claims.** It changes the format, so a coordinator running
  during an upgrade could no longer be recognised by its claim.
- **Check the model with `copilot -p`, or open an agent session.** The first spends a
  request. The second creates a session the check does not need.
- **Run the model query in a copied Copilot home.** A copy duplicates any plaintext token.
  A copy without tokens might not find a keychain login, and a signed-out test cannot show
  whether it would. A wrong "not signed in" would block every such owner.
- **Make the marker a regular file.** macOS deletes files in `/tmp` after about three idle
  days, which would leave a directory coord could no longer trust. It does not delete links.
- **Record only the path.** The path outlives the directory, so an owner's private directory
  later placed there could be reused and deleted.
- **Record the inode and creation time.** The previous revision did. Linux can give a new
  directory the inode of a deleted one, and creation times in whole seconds can match or be
  missing, so a replacement could pass.
- **Store the value as an extended attribute.** Node has no call for it, and the command-line
  tools differ between macOS and Linux.
- **Use the caller's `TMPDIR` or a folder beside the clone.** On this Mac the first would
  make a 95-byte path, leaving almost no room for Unix socket names. The second puts a
  folder in the owner's project directory.
- **Set `GIT_CEILING_DIRECTORIES`.** Coord strips it on purpose, and it protects only
  tools that pass it on.

## Risks and Mitigations

- **No signed-in model list has been seen.** This covers the reply's shape, the exact
  `mai-code-2` id and the meaning of `unconfigured`. The implementer asks the owner to run
  `coord onboard` once while signed in and records the result in the macOS row. If that
  does not happen, the row stays marked as pending. A surprise gives a finding, never a
  false success.
- **Rejecting `unconfigured` may be too strict.** The finding names the state and the
  owner can choose another model. Relax it only on evidence from a signed-in account.
- **Custom-provider owners cannot complete onboarding.** That follows from the issue's rule
  against success with an unresolved check. Onboarded workspaces keep working, because
  issue start does not use this check. The guide says so.
- **The query touches Copilot's home.** It leaves the same lock file and state entry as any
  Copilot launch, and its logs go elsewhere. Case 5 checks that settings do not change.
- **Copilot changes its server protocol.** The result is "no usable answer", with the
  reason and the retry command.
- **Apple removes Perl.** Claims would then fail on macOS with a clear error, and doctor
  would report it. All platform code is in one file, so replacing the reader is local.
- **Linux is unverified from this machine.** Case 1 compares with the real `ps`, and case 7
  runs the real `bwrap` path on a Linux host.
- **Scratch files can block a launch or a command.** If the record or the marker is lost while
  the directory still holds files, coord refuses until the owner moves them. Coord cannot
  tell whose they are, so it names the directory instead of guessing. A command in Copilot's
  shell could cause this by deleting only the marker. Emptying the whole directory does not.
- **A full copy passes.** If someone copies coord's directory, marker included, back to the
  same path, coord treats the copy as its own.
- **A Linux host may clean `/tmp` differently.** If its cleaner removes the link but not every
  file, the result is the same refusal, never a deletion. This was not tested.
- **Upgrading during a run.** Runner claims still match. An interrupted hook saved by an
  older version will not match, so coord takes the existing path of asking the owner to
  confirm it stopped. A Copilot session still open when its clone is reinstalled lacks the
  new variable, and its shell refuses to run until `coord attach` relaunches it.

## Conclusion

Onboarding reports success only when Copilot's sign-in and model are both confirmed, and it
fills in `mai-code-2` only when nothing else is set. Coord identifies processes inside
Copilot's sandbox without weakening it or changing its saved claims, and doctor proves that
on each host. Temporary files leave the clone, and routine cleaning does not break a
session. Coord deletes only the directory it created, not whatever is now at that path.
Branch preparation cannot act on an enclosing repository.
The change adds two source files and no dependency.

## Review Dispositions

Reviews:

- antigravity `c6cbc08d7d469836b2d3fb16d9c17cb07045abfc`
- claude `801f83a9be6f0129d8da242a4ace5124a2c0ad6d`
- codex `65e853a5e1f177cf53d4e73a32be7208036bc956`

Verification ballots: `ae2dcd853f802d892eadcaf9a325a71c000c4ab4` (round 1) and
`d56483b2e8bb75779125267e05b68f4adeca01b6` (round 2). Antigravity and claude approved both
times. Codex required six changes in round 1 and one in round 2.

### Required changes from verification

| Change | Disposition |
| --- | --- |
| [verification-2:codex#1] | Incorporated. A random value made at each creation replaces inode and creation time. Launch, the wrapper and uninstall all require the directory's marker to match the protected record, and only a missing or empty directory is set up again. Cases 7 and 10 swap the contents in place, which guarantees an identical inode and creation time on every host. An unavailable creation time needs no case, because coord never reads it. |
| [verification-1:codex#1] | Incorporated, and strengthened by the row above. The record is tied to the directory coord created, not to its path. Launch, the wrapper and uninstall all refuse a nonempty replacement, and a missing directory is recreated and recorded again. Cases 7 and 10. |
| [verification-1:codex#2] | Incorporated. The record gets the neighbouring wrappers' link, file-type, tracked-file and content checks before any use, and the expected path and base never come from it. Untrusted records and their targets are kept and reported. Case 10 covers a linked and a tracked record. |
| [verification-1:codex#3] | Incorporated. The schema error stays, followed by the model and sign-in remedies, with no install and no default. A flat workspace fails at a later read than the one cited, so both reads are covered. Case 3 tests both layouts. |
| [verification-1:codex#4] | Incorporated. Case 5 runs the real command against an unreachable loopback provider before the successful retry. Its origin had to change too, because the fixture's local origin blocks success on its own. |
| [verification-1:codex#5] | Incorporated. Without a home, a token is required before Copilot starts, and both `HOME` and `COPILOT_HOME` are replaced. Case 4 uses an inherited folder with a sentinel, with and without a token. |
| [verification-1:codex#6] | Incorporated. Part 2 has a table of limits and failure results, and the sandbox check needs positive evidence from both reads. Cases 2 and 9. |

### Required changes from the first ballot

| Change | Disposition |
| --- | --- |
| [ballot:antigravity#1] | Incorporated. The access decision accepts only an absent or `enabled` policy. Case 3. |
| [ballot:antigravity#2] | Incorporated. The check runs without a home, `onboard` fails closed, and a custom provider blocks. Cases 3 and 5. |
| [ballot:antigravity#3] | Incorporated. The decisions are separate, and an unreadable or non-string setting is a finding that saves nothing. Case 3. |
| [ballot:antigravity#4] | Partly incorporated. Logs go to a private directory that is always deleted, and no token is copied. Rejected: isolating the whole home, for the keychain reason under Alternatives. What remains is an empty lock file, an empty log folder and the CLI's own first-run entry, as with any Copilot launch. Case 5 checks that settings do not change. |
| [ballot:antigravity#5] | Incorporated. No new grants, and the wrapper refuses overlaps. Cases 7 and 8. |
| [ballot:antigravity#6] | Incorporated. The name includes the user id, removal needs a trusted record that matches the directory itself, and tests can set a checked base. Cases 7 and 10. |
| [ballot:antigravity#7] | Incorporated in the outcome table, with one refinement: a zombie still accepts `kill(pid, 0)` but is dead, so it clears the claim, as `ps` does today. Case 2. |
| [ballot:antigravity#8] | Incorporated. Case 7 runs a real hook through `runPostComplete`. |
| [ballot:claude#1] | Incorporated. Same change as antigravity 2. |
| [ballot:claude#2] | Incorporated. A custom provider is always a blocking finding. Case 3. |
| [ballot:claude#3] | Incorporated. Same change as antigravity 1, and the risk says when to relax it. |
| [ballot:claude#4] | Incorporated. Case 3 includes `auto` while signed out, from the environment and from a saved config. |
| [ballot:claude#5] | Incorporated. Case 8 expects unchanged grants. |
| [ballot:claude#6] | Incorporated through `copilotTempBase`, which only tests can set. |
| [ballot:claude#7] | Incorporated. Case 7. |
| [ballot:claude#8] | Incorporated. Owner and state come from `KERN_PROC_PID`. Case 2. |
| [ballot:claude#9] | Incorporated. The name includes the user id. |
| [ballot:codex#1] | Incorporated. Claim text is unchanged on both platforms, with the escaping rules stated. Case 1 covers a match and a mismatch, existing mismatch fixtures stay, and hook identity is separate. |
| [ballot:codex#2] | Incorporated. One Perl reader serves every Node version. The sandbox check requires command, process group and start time. |
| [ballot:codex#3] | Incorporated. One outcome table covers claims and observers. Case 2 tests both. Signal rules do not change. |
| [ballot:codex#4] | Satisfied by design. No Node entry point is spawned from source: the query runs inside the asynchronous command, and the sandbox check runs Perl or `cat`. Case 4 uses the framed stub, and case 7 runs the built reader in the wrapper. |
| [ballot:codex#5] | Incorporated. The custom-provider outcome is defined. Case 3 covers its finding, and case 5 runs the real command with a provider and shows no banner, registration or default. |
| [ballot:codex#6] | Incorporated. Home, tokens, GitHub CLI fallback and the no-home case are specified, and the signed-in reply is marked unverified. Cases 3 and 4 cover policy and sign-in failures, and case 4 checks the no-home environment. |
| [ballot:codex#7] | Incorporated more simply. One directory replaces the parent and child, and the record is stored in the clone, where cleaning cannot remove it. It identifies the directory itself, not only its path. A missing directory is recreated, an empty one is accepted, and other contents are refused and kept. Cases 7 and 10. |
| [ballot:codex#8] | Incorporated. Tests use a checked base inside their own `TMPDIR`. Preparation, the wrapper and removal all use the same record. |

### Review findings about this plan

| Finding | Disposition |
| --- | --- |
| antigravity, Claude 1 (`unconfigured`) | Incorporated, as in antigravity 1. |
| antigravity, Claude 2 (no home, direct call) | Incorporated, as in antigravity 2. |
| antigravity, Claude 3 (custom provider) | Incorporated, as in antigravity 2. |
| antigravity, Claude 4 (combined findings) | Incorporated, as in antigravity 3. |
| antigravity, Claude 5 (Copilot home) | Partly incorporated, as in antigravity 4. |
| antigravity, Claude 6 (user id in the name) | Incorporated, as in antigravity 6. |
| antigravity, Claude 7 (`--add-dir`, overlap) | Incorporated, as in antigravity 5. |
| antigravity, scope note on renaming `isGitWorktree` | Incorporated. The name stays and only its body changes, so the branch source and the plain-clone test helper leave the file map. |
| codex 1 (unchecked registration) | Incorporated, as in antigravity 2. |
| codex 5 (ownership before cleanup) | Incorporated. The record identifies the directory by a random value made when coord created it, which is stronger than the inode the finding suggested. Case 10 puts unrelated contents at the recorded path. |
| codex 6 (trusted configuration) | Incorporated, as in antigravity 5. |
| codex 7 (test location) | Incorporated, as in codex change 8. |
| codex 8 (post-complete in the wrapper) | Incorporated, as in antigravity 8. |
| codex, conclusion on the signed-in run | Incorporated. It is requested, not required, and stays marked as pending if it does not happen. |
| claude S1 (custom provider) | Incorporated, as in claude change 2. |
| claude S2 (`unconfigured`) | Incorporated, as in claude change 3. |
| claude, conclusion items 1 to 4 | Incorporated: unchanged claim text, hidden processes told apart, a fixed directory the wrapper recreates, and models.list. |

Codex findings 2, 3, 4 and 9, and the other findings in the antigravity and claude reviews,
are about the other plans. Their lessons are covered above: an invalid setting is never
overwritten, an unclear read never clears a claim, older claims still compare, and the
extracted file list was checked against this map.
