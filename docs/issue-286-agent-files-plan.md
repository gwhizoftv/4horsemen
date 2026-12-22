# Issue 286: stop overwriting tracked agent files

Status: design only. Issue 286 asks for a plan and a proposed file list, and no
code changes. A later, separately approved issue would implement this.

All `file:line` references are to commit
`2007c574a66db7ca519fc129fb57d1278e6ba120`.

**The problem.** Coord writes its instructions and hooks into files that a
product may already track, such as `CLAUDE.md`, `AGENTS.md` and
`.codex/hooks.json`. It can destroy product text, leave clones dirty, and stop
agents from committing legitimate changes.

**The design in brief**

1. Instructions travel with each action, outside the clone. Coord stops writing
   root instruction files in clones.
2. Hook files the product does **not** track keep today's marker-based merge.
3. Hook files the product **does** track are never touched. Coord runs in a
   visible *reduced mode* and tells the owner what is lost.
4. Existing clones upgrade in place, but only where coord can prove that nothing
   is lost.

**Decision for the owner:** is reduced mode acceptable as the default for tracked
hook files? Phase 2 describes a possible way to regain that coverage, but it
needs live checks first.

## 1. What fails today

### Instruction files

| File | Where | Failure |
| --- | --- | --- |
| `CLAUDE.md` | `writeClaudeAgentsShim`, `src/agentsProtocol.ts:182-197` | Replaces any differing file with an import of `AGENTS.md`. |
| `CLAUDE.md` | `clearClaudeAgentsShim`, `src/agentsProtocol.ts:199-210` | Uninstall deletes the file without comparing its content. |
| `AGENTS.md` | `writeCloneAgentsProtocol`, `src/agentsProtocol.ts:124-140` | Adds a protocol block and hides the change with `skip-worktree`. Agents cannot commit edits to the file, and a plain checkout can be blocked. |
| `AGENTS.md` | `liftCloneAgentsProtocol`, `src/agentsProtocol.ts:41-46` | Checks out the HEAD copy, discarding any hidden edit. `syncAgentClone` calls it before its dirty check (`src/setupWorkspace.ts:425-426`). |
| Product `AGENTS.md` | `src/install.ts:802-808` | After `--write-product` created the file, uninstall deletes it even if the owner edited or committed it. The comment above promises otherwise. |
| Product `AGENTS.md` | `src/install.ts:809-818` | Otherwise, if `wroteProductIgnore` is set, uninstall strips the protocol block, even from a committed file. |
| `GEMINI.md` | `scripts/setup_antigravity.sh:78` | The deprecated setup script replaces the file. `coord install` does not write it. |

**Uppercase names.** The issue names `AGENTS.MD` and `GEMINI.MD`. On a
case-insensitive disk, writing `CLAUDE.md` overwrites a tracked `CLAUDE.MD`, but
`git ls-files -- CLAUDE.md` finds nothing. Coord therefore treats a tracked file
as untracked. `blockingDirtyPaths` (`src/prepareAgentBranch.ts:135-142`) also
exempts only the exact name `AGENTS.md`, so a modified `AGENTS.MD` blocks an
issue from starting.

`proposeProjectPolicy` needs no change for this. It already rejects names that do
not end in lowercase `.md` (`src/setupWorkspace.ts:168`).

### Hook and settings files

The affected files are `.codex/hooks.json`, `.agents/hooks.json`,
`.cursor/hooks.json` and `.claude/settings.local.json`
(`agentLifecycleHookPath`, `src/agentHookSync.ts:17-31`).

- `syncAgentLifecycleHooks` (`src/agentHookSync.ts:206-225`) keeps owner
  handlers, but still rewrites the file. If it is tracked, the clone becomes
  dirty, branch preparation refuses to switch it, and `git add -A` can commit
  paths that exist only on this machine.
- `removeAgentLifecycleHooks` (`src/agentHookSync.ts:229-290`) deletes the file
  when nothing remains after removing coord's handlers. A valid owner file
  containing only `{"hooks":{}}` is deleted this way.
- `syncClaudeStatusLine` and `removeClaudeStatusLine`
  (`src/claudeStatusLine.ts:203-223`, `226-245`) also write or delete
  `.claude/coord-statusline.sh` and `.claude/coord-statusline.json` (the
  "sidecars"). They do not check whether those paths are tracked.

### Other generated files

- **Launcher:** `writeAgentLauncher` (`src/setupWorkspace.ts:469-512`) replaces
  any differing `start-<agent>.sh`, and uninstall deletes it
  (`src/install.ts:769-774`).
- **Containment probe:** `recordContainmentProbe` (`src/shellGuard.ts:320-341`)
  replaces `.coord/containment-observation.json`. The file stays after it is
  read.
- **Verification records:** `createVerificationIngestor`
  (`src/verificationLog.ts:80-129`) deletes files under `.coord/verification/`
  whose names look like UUIDs, even if coord did not write them.
- **Uninstall leftovers:** uninstall removes coord's ignore block
  (`src/install.ts:766`) but never removes `.coord/bin/git`, which can then
  appear as an untracked file.
- **Deprecated setup scripts** replace these files:

  | Script | Files |
  | --- | --- |
  | `scripts/setup_claude.sh:37-106` | `CLAUDE.md`, `.claude/hooks/git-guard.sh`, `.claude/settings.json` |
  | `scripts/setup_codex.sh:92-112` | `.codex/config.toml`, `.codex/rules/git.rules`, `.codex/codex-instructions.md` |
  | `scripts/setup_cursor.sh:44-74` | `.cursor/rules/coordination.mdc`, `.cursor/rules/working-style.mdc`; deletes `.cursor/rules/consensus-ai.mdc` |
  | `scripts/setup_antigravity.sh:77-78` | `AGENT_IDENTITY.md`, `GEMINI.md` |

### Ignore rules

`DEFAULT_CLONE_IGNORES` (`src/productIgnore.ts:35-54`) cannot protect tracked
files, because Git ignore rules never apply to them. It does hide legitimate new
files: a root `AGENTS.md`, a `CLAUDE.md` at any depth, and anything new under the
vendor directories, such as `.codex/rules/project.rules`.

## 2. What the agent CLIs support

"Confirmed" below means confirmed during planning, from local help output or
vendor documentation. It does **not** mean that combined behaviour with a tracked
file was tested. Phase 1 depends on nothing in the last column.

| CLI | Confirmed | Must be checked live before Phase 2 |
| --- | --- | --- |
| Claude Code 2.1.356 | Reads `AGENTS.md` natively from 2.1.277, unless a `CLAUDE.md` or `CLAUDE.local.md` takes precedence ([documentation](https://code.claude.com/docs/en/memory)). Offers `--settings` and `--append-system-prompt`. | How `--settings` hooks combine with a tracked `.claude/settings.local.json`; which status line and `editorMode` win. |
| Codex CLI 0.179.0 | Offers `--profile`, and requires persisted trust for hooks. | Whether user-level and tracked project hooks both run; trust for new hooks; context added at session start. |
| Antigravity 1.6.2 | Its bundled documentation describes global hooks that run from the hook file's directory, not the clone. | Whether global hooks run beside a tracked `.agents/hooks.json`. |
| Cursor | Documentation describes a user-level hook file and native `AGENTS.md` support. The `agent` command on the planning host was a different program, so nothing was confirmed locally. | Everything, on a real Cursor CLI. |
| Muse, OpenCode | No coord lifecycle hooks today. | Nothing; they use the action only. |

Two places in coord depend on Claude's settings:

- Status-line telemetry turns itself off if the launcher contains `--settings`
  (`src/claudeStatusLine.ts:107-109`).
- `readClaudeEditorMode` reads only `.claude/settings.local.json`
  (`src/tmux.ts:406-414`). If no mode is set there or shown on screen,
  `vimInsertPrelude` sends the Vim key `a` (`src/tmux.ts:384-390`). In a normal
  editor that types a stray letter before the prompt.

## 3. Recommended design

### Rule that must always hold

Install, onboard, branch preparation, clone sync and uninstall never write,
reformat, change the mode of, hide, untrack or delete a path that is tracked in
the index or HEAD, under any upper- or lowercase spelling. Coord never sets
`skip-worktree` on an instruction or hook file.

There is one exception, limited to repairing coord's own earlier changes: the
migration in "Upgrading existing clones" may restore HEAD's exact bytes and clear
the hidden bit, after the proofs listed there.

### Part A: instructions travel with the action

**Stop writing instruction files in clones.** Remove the `AGENTS.md` overlay, the
`CLAUDE.md` shim, and the code that lifts and restores them.

**Put the essential rules in every action.** Replace `BRANCH_PREPARED_NOTE`
(`src/steps.ts:62`) with a short block that states:

- the agent's label, prepared branch and commit prefix;
- no commits to the shared branch or a peer's branch, and no bypassing hooks;
- how to use bound input files, and when a pinned read is still allowed;
- which Git reads are refused during an automated issue;
- to read the project's own guidance, including a root `AGENTS.md` the CLI did
  not load, and to report conflicts before acting.

This text is covered by the existing action digest. Keep the containment probe
instruction on the first action, and afterwards only after a restart or a policy
change.

**Put the full protocol beside the action.** `writeAction`
(`src/action.ts:402-414`) writes the rendered `AGENTS.protocol.md` template to
`protocol.md` in the agent's existing runtime directory. It does this atomically,
before renaming `action.md` into place, so an action never names a missing file.
Git and response actions both point to it and ask the agent to read it again
after a restart or context compaction. Agents already read this directory, so no
new permission or CLI flag is needed.

**Manual mode.** There is no action, and a full-screen CLI can hide the launcher
banner from both the owner and the model. `coord manual` and the launcher
therefore show the owner a first message to paste, using the real names, for
example:

> Use `codex/my-task` with the `Codex: ` commit prefix, follow the project's
> checks, and do not create coordination evidence.

Coord does not start a turn by itself. Git hooks still enforce identity and
branches.

**Keep `--write-product` opt-in and make it safe.** Create a starter `AGENTS.md`
only if no file or case variant exists. Never edit an existing one. On uninstall:

- remove the starter only if it is untracked and byte-identical to the generated
  text;
- never strip a protocol block from a tracked or ambiguous file;
- report every file that was kept.

### Part B: hook and settings files

**Untracked files keep today's behaviour.** Coord merges its marked handlers and
later removes only those. Owner or CLI additions, such as a permission rule, must
not stop coord from updating its own handlers. Add these protections:

- Check every path separately for tracking, case variants and symlinks before
  each write, mode change or deletion. This includes both sidecars and the
  launcher, even when the settings file itself is untracked.
- Create absent files exclusively, so a file that appears meanwhile is not
  replaced.
- Record a digest for each launcher, sidecar and other file that coord owns
  outright in `.git/coord-owned.json`. Once a record exists, replace or delete
  the file only if its marker and digest still match. Otherwise keep and report
  it. `src/hookSync.ts` already uses a similar manifest for Git hooks.
- Do **not** apply whole-file digests to shared JSON files. For those, record only
  whether coord created the file. Delete an emptied file only with that proof, so
  an owner's `{}` or `{"hooks":{}}` survives.
- Move the status-line lock into private Git metadata, so that lock cleanup
  cannot delete an owner's directory.

**Tracked files use reduced mode.** Coord leaves the bytes, mode and index entry
alone and skips that integration.

| Lost in reduced mode | Still works |
| --- | --- |
| Native shell guard | Git hooks |
| Session start and end events, including restart detection | The Git shim on `PATH`, where the CLI resolves it |
| Prompt acknowledgment, which releases some delivery holds automatically | Terminal delivery and `ready` receipts |
| Turn-end and failure events (`Stop`, Claude `StopFailure`) | The stall watchdog, using terminal and transcript activity |
| Tool activity events and Cursor token counts | Reading the assignment with `coord next --issue <n>` |
| Claude usage-limit telemetry and managed `editorMode` | |

Install, `coord doctor` and issue startup each show this as a warning, separate
from real faults such as drift or malformed JSON. The warning must not stop
onboarding.

**Recovering a held delivery in reduced mode.** Without prompt acknowledgment, a
`delivery-uncertain` hold may need the owner. `coord next` only prints the
assignment and cannot release a hold. The owner should:

1. Look at the agent's terminal to see whether the prompt arrived.
2. Run `coord status --issue <n>` to find the hold ID.
3. Run `coord resume --issue <n> --hold <HOLD_ID>` to release only that hold.

**Code that must understand reduced mode**

- `containmentPolicy` (`src/shellGuard.ts:21-28`) must not treat a product's hook
  file as coord's policy.
- `recordContainmentProbe` currently throws if there is no session ID. It must
  report unverified coverage instead, invent no evidence, and not block the
  action.
- `resolveNudgeKeys` (`src/tmux.ts:442-495`) must respect an explicit editor mode
  from any settings file it can read, and must not send a blind `a` when the mode
  is unknown. If the mode cannot be determined safely, document pull delivery.

**Phase 2, optional: isolated hooks for tracked files.** This is an owner choice
and never the default.

- *Claude:* put coord's hooks, status line and editor mode in
  `.coord/claude-settings.json` and pass it with `--settings`. Accept only coord's
  own path when deciding whether telemetry is safe.
- *Codex, Antigravity and Cursor:* user-level hooks are an unverified option.
  They would run in every session on the machine, need shared state between
  workspaces, and can be missed when a different `CODEX_HOME` is used. If one is
  ever built, it must act only when the hook's reported workspace path matches a
  registered clone. An inherited `COORD_CLONE` value must never override that
  path.
- If a check fails, or the owner declines, **every** vendor falls back to reduced
  mode.

### Part C: shared safeguards and upgrades

**One tracked-path check.** Add a helper to `src/gitExec.ts` that compares paths
without regard to case against NUL-delimited names from the index and HEAD. It
also reports whether the index matches HEAD, and whether an incoming commit
contains a given path.

**Check incoming commits first.** Before `git merge --ff-only`
(`src/setupWorkspace.ts:451`) and before each branch checkout, compare the target
tree with coord's generated files. Git may silently replace an ignored file when
the target starts tracking that path, and the post-merge hook runs too late to
prevent it.

**Protect everything under `.coord/`.** This covers the Git shim, the containment
observation, verification records and any Phase 2 settings file.

- Check tracking, symlinks and ownership when the file is used, not only at
  install.
- The verification reader skips and reports files it cannot identify as coord's,
  instead of deleting them. Skipped files must not use up its limit of 128
  entries per pass or repeat the same warning on every pass.
- Uninstall removes coord's own files **before** it removes the `.coord/` ignore
  rule. It keeps and reports anything else.

**Keep the ownership record current.** `githooks/post-merge` can regenerate the
launcher and the Git shim. It must update `.git/coord-owned.json` when it does.
Otherwise the next install would mistake coord's own refresh for an owner edit
and stop updating the file.

**Narrow the ignore rules.** Drop `/AGENTS.md` and `CLAUDE.md`. Replace the
whole-directory vendor rules with coord's generated files and known scratch
paths, such as `/.codex/hooks.json`, `/.codex/tmp/` and
`/.claude/coord-statusline.*`. Tool caches stay hidden, while a new
`.codex/rules/project.rules` can be committed normally. Leave owner-written
ignore rules alone.

**Deprecated setup scripts.** Remove their writes to `CLAUDE.md`, `GEMINI.md` and
`AGENT_IDENTITY.md`. Add one shared check that refuses to replace a tracked or
foreign settings or rules file.

#### Upgrading existing clones

Migration runs before sync, checkout or ignore-rule removal. A second run changes
nothing. If any check fails, coord changes nothing, names the file, stops before a
conflicting checkout, and explains how to recover.

| Existing file | Required proof | Action |
| --- | --- | --- |
| Tracked `AGENTS.md` that already equals HEAD, even with a committed protocol block | Index and mode match HEAD | Clear the hidden bit only |
| Tracked `AGENTS.md` with coord's overlay | Index and mode match HEAD; removing the block gives HEAD's exact bytes; the block matches a known earlier protocol digest | Restore HEAD's copy and clear the hidden bit |
| Untracked `AGENTS.md` | The whole file is a known earlier protocol block | Delete |
| Untracked `CLAUDE.md` | Bytes equal the old shim, and no case variant is tracked | Delete |
| Tracked `CLAUDE.md` or a case variant holding the old shim | Index and mode match HEAD, and HEAD differs from the shim | Restore HEAD's copy |
| Tracked hook file with coord's handlers already merged in | Index and mode match HEAD; the file is byte-identical to what the old version would have generated from HEAD | Restore HEAD's copy |

Two details matter here:

- The protocol template will change, so coord must keep a fixed list of digests
  for the protocol blocks that earlier versions installed.
- Comparing parsed JSON is not enough for hook files. It would miss an owner's
  formatting change or an edited coord command. The old rendering must stay
  reproducible, including the Claude status-line entry.

**Files with no ownership record.** No existing clone has
`.git/coord-owned.json`, and current launchers carry no marker. Without a
first-upgrade rule, coord would stop refreshing them. For untracked regular files
with no case variant or symlink:

- *Launcher:* replace it, as today. If its bytes differ, first save a copy under
  `.git/coord-backups/` and tell the owner. New launchers carry a marker.
- *Sidecars:* adopt them if the manifest is valid and the wrapper contains coord's
  marker. Otherwise keep and report them.
- *Git shim:* accept its existing marker as proof.

Coord then records each file and enforces the digest from that point on.

## 4. Alternatives rejected

| Alternative | Why not |
| --- | --- |
| Keep hiding merged hook files with `skip-worktree` | Can discard staged or formatting-only edits, blocks agents from committing the file, and interferes with ordinary Git checkouts and merges. |
| Whole-file digests for shared settings files | One new permission rule would stop coord from ever updating or removing its own handlers. |
| Move all hooks to user-level files | Changes installs that work today, runs in unrelated sessions, and adds state shared between workspaces. |
| Require a fresh clone for every upgrade | Unnecessary when the old change can be proven and reversed exactly. |
| Give each clone its own vendor home directory | Risks breaking sign-in, session history, trust and usage tracking. |
| Use override files such as `CLAUDE.local.md` or `AGENTS.override.md` | A product can track these too. The Codex override replaces the product's `AGENTS.md`, and a `CLAUDE.local.md` stops Claude from loading `AGENTS.md` natively. None of them helps with hook files. |
| Require session-start or CLI-flag injection | Needs a different mechanism for each vendor, and some are unverified. It could be a later improvement for manual mode. |
| Implement it in issue 286 | The issue asks for a plan only. |

## 5. Proposed file list for the follow-up

No new source file is needed.

### Phase 1: instructions, protection and migration

| File | Change |
| --- | --- |
| `src/gitExec.ts` | Tracked-path, index-matches-HEAD and incoming-tree checks |
| `src/productIgnore.ts` | Narrower ignore rules; ownership-record helper |
| `src/agentsProtocol.ts` | Remove the overlay and shim; add migration and known digests; make `--write-product` safe |
| `src/agentHookSync.ts` | Skip tracked files; keep owner containers; reproduce the old rendering for migration |
| `src/claudeStatusLine.ts` | Per-path checks for sidecars; move the lock |
| `src/shellGuard.ts` | Honest probe results in reduced mode; protect the observation file |
| `src/verificationLog.ts` | Never delete unidentified files |
| `src/tmux.ts` | Safe Claude prompt keys when the editor mode is unknown |
| `src/paths.ts`, `src/action.ts` | Protocol path; write and announce `protocol.md` |
| `src/steps.ts`, `src/runLoop.ts`, `src/orderScaffold.ts` | Essential rules in actions; remove overlay wording |
| `src/prepareAgentBranch.ts` | Remove lift and restore; run migration; check incoming paths |
| `src/setupWorkspace.ts` | Check before fast-forward; protect the launcher and Git shim |
| `src/install.ts` | Stop writing instruction files; safe uninstall order and both product cleanup branches |
| `src/doctor.ts` | Reduced-mode warning; report leftover overlays. `inspectStartupAgent` (`435-453`) hides the `agentsProtocol` class, so it must surface the new warning |
| `src/cli.ts` | Manual first message; updated recovery text |
| `src/agentLanguage.ts` | Cover the new agent-facing text |
| `scripts/lib/launcher.sh`, `githooks/post-merge` | Launcher marker and manual message; ownership checks and record updates |
| `templates/product/AGENTS.protocol.md`, `templates/product/AGENTS.md` | Remove the `skip-worktree` rules; describe the new delivery |

### Phase 2: optional isolation, setup scripts and documentation

| File | Change |
| --- | --- |
| `src/claudeStatusLine.ts`, `src/tmux.ts`, `src/shellGuard.ts`, `src/agentHookSync.ts`, `scripts/lib/launcher.sh` | Claude `--settings` isolation, only after the live checks pass |
| `scripts/setup_common.sh`, `scripts/setup_claude.sh`, `scripts/setup_codex.sh`, `scripts/setup_cursor.sh`, `scripts/setup_antigravity.sh` | Shared refusal check; remove instruction-file writes |
| `docs/setup-workspace.md`, `docs/coord-driver.md`, `docs/repo-map.md`, `docs/analytics.md` | Delivery, reduced mode, hold recovery and upgrade steps |

Until the setup scripts are updated, they can still overwrite the files listed in
section 1. If the two phases ship separately, move the scripts into Phase 1.

This repository's own tracked `AGENTS.md` also contains the old protocol and
`skip-worktree` rules. Agents cannot commit it while the bit is set, so the owner
should trim it after the upgrade.

## 6. Tests for the follow-up

All cases join existing test files. The behaviour cases should fail before the
change and pass after it. Cases marked *(regression)* protect behaviour that
already works.

**`test/install.test.ts`, `test/onboard.test.ts`**

- *Clean tracked files:* every named file keeps its bytes, mode and index entry
  through dry run, install, reinstall and uninstall, and Git status stays empty.
  Include `{"hooks":{}}`, a tracked launcher, and separate fixtures for uppercase
  names. Onboarding completes and shows the reduced-mode warning.
- *Already dirty tracked files:* staged and formatting-only edits are compared
  with their initial state, not with an empty status.
- *Product opt-in:* uninstall keeps an edited and committed starter, removes an
  unchanged untracked one, and never strips a committed protocol block.
- *Migration:* cover each row of the upgrade table, refusal of a formatting-only
  edit and of an edited coord command, and a second run that changes nothing.
- *First upgrade without a record:* launcher backup, sidecar and shim adoption, a
  second install that changes nothing, and a clean uninstall.
- *Post-merge refresh:* after the hook regenerates the launcher or shim, the next
  install still recognizes it as coord's.
- *`.coord/` files:* owner files survive; uninstall after a real probe leaves
  nothing untracked; a fast-forward that starts tracking a generated path is
  refused first.
- *Ignore rules:* `.codex/tmp/` stays hidden while `.codex/rules/project.rules`
  is visible.

**`test/agentHookSync.test.ts`**

- *(regression)* Owner handlers, a permission rule, the editor mode and the
  previous status line survive a CLI path update and uninstall.
- Owner-created empty containers survive, symlinked parents are refused, and
  tracked or edited sidecars are kept when the settings file is untracked.

**`test/prepareAgentBranch.test.ts`, `test/wipeIssue.test.ts`**

- Clean switches between commits with different agent files match the target
  commit.
- Dirty files and incoming collisions are refused before anything changes.
- *(regression)* Work on the same branch survives.

**`test/doctor.test.ts`, `test/shellGuard.test.ts`**

- Reduced mode is distinct from drift.
- A product's hook file is never treated as coord's policy.
- A probe without a session reports unverified coverage and does not fail.

**`test/tmux.test.ts`**

- With tracked Claude settings and no visible mode, no stray `a` is typed.
  Explicit modes are respected.

**`test/runLoop.test.ts`, `test/action.test.ts`, `test/orderScaffold.test.ts`,
`test/agentLanguage.test.ts`, `test/cli.test.ts`**

- `protocol.md` exists before either kind of action names it.
- Actions carry the essential rules and no overlay wording.
- *(regression)* Two actions in a row are delivered through `ready` receipts with
  no hook events.
- The verification reader keeps unidentified files. Its existing tests are in
  `test/runLoop.test.ts`; use `test/verificationRunner.test.ts` only if a
  runner-level case is needed.
- New agent-facing text passes the language check.
- Manual mode and hold-recovery messages are correct.

Tests must use a temporary home directory and never the real one.

**Live checks**

- Before releasing Phase 1: run one issue with each configured CLI and confirm
  that the agent reads `protocol.md`.
- Before enabling any Phase 2 option: complete the checks in section 2 for that
  CLI, against a repository that tracks all six files named in the issue.

## 7. Risks and open questions

| Risk | Mitigation |
| --- | --- |
| An agent does not read `protocol.md`, which is no longer loaded automatically | Essential rules are in every action; Git hooks enforce identity and branches; live check before release |
| Reduced mode has less protection and automation | Clear warnings, documented hold recovery, and an optional Phase 2 path |
| Older Claude Code versions do not load `AGENTS.md` | The action asks the agent to read it; state the minimum version for manual use |
| Migration discards owner work | Exact-byte proofs, a check of the index as well as the working file, and refusal by default |
| Narrower ignore rules reveal an unknown tool cache | Keep known scratch paths ignored; add others as they are found |
| An upgrade happens during an active issue | Finish or pause the issue first. Migration runs before checkout and can be repeated |

**Questions to settle before coding**

1. Does the owner accept reduced mode as the default for tracked hook files?
2. Which earlier protocol versions must migration recognize? A clone from an
   unlisted version is refused, not guessed.
3. Is the optional Claude isolation wanted at all, given the live checks it needs?
