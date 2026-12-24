# Plan: issue 301, replace the Cursor agent with Grok Build CLI 2.x

Author: claude. Baseline: `d71c0242cfe26a100e2e26ac2044b162730f0caa`.

## Measured behavior

I ran the installed `grok 2.0.25 (d45bc0d81417, public 1.0.116) [unified]` on
macOS with tmux 3.7b before choosing a strategy. The runs used a disposable
repository outside every temp directory, an isolated `HOME`, and a localhost
stub model that returned fixed tool calls. The CLI, TUI, hooks and Seatbelt
sandbox were real; the model and account were not. The owner's Grok is **not
signed in**, so no live-model run has happened.

| # | Observation | Consequence |
| - | - | - |
| M1 | `--sandbox enabled --add-dir <mailbox>` exits at startup: `sandbox profile 'workspace' doesn't let the session write there`. | This is the #298 failure. `--add-dir` checks access; it never grants it. |
| M2 | A custom profile in `<clone>/.grok/sandbox.toml` (`extends = "workspace"`, `read_write = [mailbox, responses]`) with no `--add-dir`: shell and Write-tool writes to the own mailbox succeed, and shell writes to own responses succeed. Writes to a peer mailbox (shell and Write tool), the runtime root and `inputs/` are denied. Reading `inputs/` and `git commit` succeed. | This is the launch strategy. |
| M3 | With that profile, adding `--add-dir <inputs>` also exits at startup. | Read-only inputs must not be passed as `--add-dir`. `workspace` already reads everywhere. |
| M4 | An undefined profile exits 1: `Refusing to start with its protections missing`. | Profile mistakes fail closed. |
| M5 | Under the sandbox, answering the folder-trust dialog makes Grok quit because its trust file is read-only. Launching with `--trust` saves trust before the profile applies. | Trust must be granted at launch. `--trust` is documented but absent from `--help`, so help text cannot be its probe. |
| M6 | In the sandbox `gh auth token` fails (exit 1) and the Keychain item is not found; both work outside. An exported `GH_TOKEN` does reach shell commands. | `coord auth git-credential` strips ambient tokens and reads gh storage, so Grok's `git push` would fail without a fix. |
| M7 | A project `.grok/hooks/*.json` `PreToolUse` hook with matcher `Bash` receives `tool_input.command`, `cwd` and `session_id`. The Claude-shaped deny blocks `git status`. | The existing guard works with one new vendor mapping. |
| M8 | Hooks run inside the sandbox. A hook writing outside the clone gets `Operation not permitted`. | Lifecycle hooks cannot write the owner runtime. Do not install them. |
| M9 | Grok's shell put `/usr/bin/git` ahead of `.coord/bin/git`. | The PATH shim is not effective; the native guard matters. Report shim coverage as unverified. |
| M10 | `pane_current_command` is `agent-host-2.0.` (truncated), even when launched as `grok`. | Match the `agent-host` family, not `grok` alone. |
| M11 | The idle composer is a box: `│ ❯ text │` closed by `╰`. Long prompts wrap inside it. After a turn it can show a suggested reply in italic RGB 88,88,88; typed drafts are RGB 225,225,225. | Needs its own composer parser. Suggestions are not drafts. |
| M12 | During a turn the composer stays visible under a row ending in `[stop]`. Text plus Enter is queued and runs once afterward. | Defer while `[stop]` is visible. |
| M13 | Permission, trust and sign-in screens **replace** the composer. Text plus Enter sent to a permission prompt approved it; Enter on the sign-in screen started a browser login. | Require a visible composer immediately before typing. |

Not measured: a signed-in model turn, `--permission-mode auto` reviewing real
Git commands, a push from the sandbox, SSH-agent access, typing over a suggested
reply, Enter in Grok's optional vim prompt mode, and Linux.

## Design

1. **One participant, two spellings.** New workspaces use `grok`. A workspace
   already configured with `cursor` keeps that ID, clone, launcher name, branches,
   label and history, and runs Grok. `src/protocol.ts` gains `agentVendor(id)`
   (`cursor` becomes `grok`, others unchanged) and
   `resolveAgentAlias(requested, existingIds)`, which maps either spelling to the
   one already present. `--agents`, `--agent`, `COORD_AGENT` and `drop` use it.
   On a fresh workspace `cursor` resolves to `grok`. If there is no saved config
   but a `<project>-cursor` clone exists, `cursor` is kept. A list or config that
   contains both spellings is rejected before any effect.
2. **Executable check.** `launcher_check_grok` replaces the Cursor check. It tries
   `grok`, then `agent`, then `cursor-agent`, and accepts the first whose version
   matches `grok <major>.<minor>.<patch> ... [unified]` with major version 2 or later and whose help declares
   `--sandbox`, `--permission-mode` and `--model`. Failure prints each candidate,
   its link target and version, and says to install or update Grok Build.
   The date pattern, `CURSOR_AGENT_HOST_HANDOFF` and `coord.cursorExecutable`
   are removed; a leftover key is ignored. The check stays in fresh-start
   preflight, before GitHub lookup or panes, and runs only if this participant is
   on the issue roster. The stale-launcher check moves to a
   `coord-grok-verified-v1` marker and tells the owner to run `coord install`.
3. **Launch.** For an automated issue the launcher writes a marked block to the
   clone's untracked `.grok/sandbox.toml` before every exec. It defines profile
   `coord-issue-<n>` with exactly two `read_write` paths: this participant's drop
   and its `responses` directory. It then runs
   `--trust --sandbox coord-issue-<n> --permission-mode auto --no-alt-screen`
   plus any `--model` pair. Inputs and worktrees are readable and never granted.
   The launcher refuses, with a fix, if either directory is missing, a path cannot
   be written as a TOML literal or contains glob characters, `.grok` or the file
   is a symlink, the file is tracked, or the owner's `sandbox.toml` already
   defines that profile name (the owner's definition would win). Owner content in
   an untracked file is kept outside the marked block. Manual mode adds no
   sandbox, trust or permission flags. `auto` matches how Claude is launched.
   Bypass modes are never passed, and administrator requirements still win.
4. **Push credentials.** Only the Grok launcher also exports
   `COORD_GITHUB_TOKEN_ACCOUNT=<account>`, after its existing check that the token
   belongs to that account. `gitCredentialResponse` tries gh storage first; if that
   fails, it uses `GH_TOKEN` only when that variable equals the account the helper
   was asked for. Otherwise it still answers `quit=1`. Without a selected account
   the launcher warns that Grok cannot read the Keychain and names
   `coord auth login`.
5. **Hooks.** Add `grok` to the vendor enum and install only the `PreToolUse`
   shell guard, in `.grok/hooks/coord.json`. Reinstall removes coordination's
   entries from an upgraded clone's `.cursor/hooks.json` and keeps owner entries.
   Like Muse, progress comes from artifacts and `ready` receipts. Doctor reports
   the guard as installed and lifecycle and token telemetry as unavailable. New
   Grok sessions report usage as unavailable; old journaled Cursor usage stays
   readable.
6. **Delivery.** Add `grokComposer` beside `museComposer`. Readiness returns
   `trust-dialog`, `grok-turn-chrome`, `grok-no-prompt` (sign-in, permission and
   anything else without a composer) or `grok-composer-not-ready` (an owner draft).
   Grok joins the existing branch that recaptures the pane immediately before
   sending, and the Muse rule that rechecks whether the prompt is already pending.
   Submit is `Enter`, with no prelude, and never `Escape`. If the owner enabled
   Grok's vim prompt mode, a draft still starts in Insert mode, so no key is added.
7. **Model.** Allow `model` on `grok` and its alias as one nonblank token with no
   whitespace or control characters and no leading `-`. OpenCode keeps its own
   pattern. `launchAgent` passes `--model <id>` as separate quoted arguments;
   reinstall copies the saved value and restart uses the issue's `start.json`.

## Exact File List to be changed or deleted

- `src/protocol.ts`: `agentVendor`, `resolveAgentAlias`.
- `src/state.ts`: model rule for Grok; reject a config with both spellings.
- `src/setupWorkspace.ts`: process name, UI defaults, label, delivery adapter, saved model.
- `src/install.ts`: default roster, alias resolution, legacy hook removal, no trust-file edit for Grok.
- `src/cli.ts`: check, update and version steps, stale-launcher marker, alias flags, help text.
- `src/agentTrust.ts`: remove the Cursor marker branch; Grok saves its own trust.
- `src/agentHookSync.ts`: Grok guard file; removal of legacy Cursor entries.
- `src/agentEvent.ts`: `grok` in the vendor enum.
- `src/shellGuard.ts`: resolve the vendor from the participant ID.
- `src/githubAuth.ts`: account-bound token fallback.
- `src/tmux.ts`: process match, composer, readiness, busy and pending checks, keys, model argument.
- `src/runLoop.ts`: operator text for the new refusal codes only.
- `src/analytics.ts`: legacy Cursor usage only when the journal has it.
- `src/doctor.ts`: supported IDs and honest hook and telemetry coverage.
- `src/productIgnore.ts`: add `.grok/`; keep `.cursor/`.
- `templates/product/gitignore.coordination.block`: add `.grok/`.
- `scripts/lib/launcher.sh`: check, profile writer, launch command, token account.
- `scripts/setup_common.sh`: recognize `grok`.
- `scripts/setup_cursor.sh`: delete, replaced by `scripts/setup_grok.sh`.
- `config.example.json`: use `grok`.
- `README.md`: roster and requirements.
- `docs/setup-workspace.md`: setup, sign-in, model, upgrade, trust.
- `docs/coord-driver.md`: replace the Cursor selection section; sandbox and delivery.
- `docs/readiness-policy.md`: Grok states; receipts instead of lifecycle hooks.
- `docs/analytics.md`: Grok telemetry unavailable; Cursor is history.
- `test/protocol.test.ts`
- `test/state.test.ts`
- `test/install.test.ts`
- `test/onboard.test.ts`
- `test/cli.test.ts`
- `test/tmux.test.ts`
- `test/runLoop.test.ts`
- `test/agentHookSync.test.ts`
- `test/shellGuard.test.ts`
- `test/githubAuth.test.ts`
- `test/analytics.test.ts`
- `test/doctor.test.ts`
- `test/agentLanguage.test.ts`

## Exact file list to be created

- `scripts/setup_grok.sh`: replaces the deleted Cursor script for the standalone setup path.
- `docs/issue-301-smoke.md`: the redacted live record the issue requires. Until the live run happens it states the blocker and marks the item open.

## Reuse and Scope

Reused as they are:

- `launcher_environment`, `launcher_command` and `write_launcher`, including the
  existing drop and responses path derivation.
- The maintenance runner in `updateAgentVersions`, and `checkCursor`'s structure,
  renamed for Grok.
- `renderShellGuardHookCommand`, `shellGuardResponse` and
  `withoutManagedNestedHandlers`. The Claude-shaped response needs no new format.
- `museComposer`, `composerLineEmpty`, `proofRefusal`, `injectionGate`,
  `typeAndSubmit` and the Muse receipt-based progress path.
- OpenCode's existing model argument path and saved-model copy.
- The install test that runs real generated launchers against stub harnesses,
  and the `fresh-start agent maintenance` table in the CLI tests.

`setup_grok.sh` is a rename-and-edit because the setup scripts are one per
vendor. The smoke record is a separate document because it is dated evidence.
There are no new source modules, test files or dependencies.

Out of scope: the protocol, voting, other agents, renaming existing clones or
branches, Grok usage parsing, and wider model work (#263). Historical documents
and `src/cursorHookUsage.ts` stay, because old issues still need them.

## Tests

Automated cases use stubs and no credentials:

- `test/install.test.ts`: extend the generated-launcher test. Cover `grok` alone,
  all three names pointing to one host, and legacy Cursor alone (refused with a
  diagnostic). Assert exact argv, no `--add-dir`, the two granted paths with a
  space in one, a refreshed block after the issue number changes, preserved owner
  TOML, and refusal for a tracked file, symlink or profile-name collision.
- `test/install.test.ts`, denied write: run a real `/usr/bin/sandbox-exec` child on
  macOS only, with a policy built from the generated `read_write` list. The own drop
  is writable and a peer drop is denied. This checks our path list, not Grok's
  sandbox; Grok's enforcement is covered by the smoke test. A second stub that
  exits as in M1 checks that a startup refusal is reported.
- `test/onboard.test.ts`: default roster has `grok`; reinstalling a `cursor`
  workspace with `--agents ...,grok` keeps its ID, clone, branch and model and
  creates no second clone; naming both spellings fails before any effect.
- `test/cli.test.ts`: replace the Cursor scenarios with missing, legacy,
  incompatible, changed-by-update and stale-launcher cases. A roster without Grok
  starts with no Grok installed. `drop` and `next` accept either spelling.
- `test/tmux.test.ts`: fixtures from M10 to M13 for idle, wrapped prompt, draft,
  suggestion, busy, permission, trust and sign-in. Only idle and suggestion permit
  typing. A permission screen that appears between the first and second capture
  sends nothing. A pending prompt is submitted, not retyped. Restart passes the
  saved model as one argument.
- `test/runLoop.test.ts`: a coordinator restart after delivery does not send the
  action again, and `ready` releases the next action without lifecycle hooks.
- `test/agentHookSync.test.ts` and `test/shellGuard.test.ts`: guard shape, the M7
  payload, denial, and legacy cleanup that keeps owner entries.
- `test/githubAuth.test.ts`: the fallback answers only for the bound account; a
  mismatch or missing binding still returns `quit=1`.
- `test/protocol.test.ts`, `test/state.test.ts`, `test/analytics.test.ts`,
  `test/doctor.test.ts` and `test/agentLanguage.test.ts`: alias rules, model
  validation, old Cursor history, coverage wording and shipped text.

Focused runs during development:

    pnpm exec vitest run --config vitest.config.ts test/tmux.test.ts test/state.test.ts test/protocol.test.ts
    pnpm exec vitest run --config vitest.system.config.ts test/install.test.ts test/onboard.test.ts test/cli.test.ts test/agentHookSync.test.ts

The commit hook owns `pnpm check:fast`. The issue requires `pnpm check`, which the
coordinator owns at the approved pin.

Live smoke test, required before closing and **currently blocked because the
owner has not signed in to Grok**. The owner runs `grok login`; no agent does it.
Use a disposable GitHub repository and a runtime outside `/tmp`, `/var/tmp` and
`$TMPDIR`, because the `workspace` profile can write those and a denial there would
prove nothing. Then:

1. `coord onboard <repo> --agents codex,claude,grok --profile consensus`, then `coord <issue>`.
2. Record automatic join, a real commit and push with hooks enabled, an accepted
   private ballot, and the next action after `ready`.
3. From Grok, write its own receipt, then attempt a write to a disposable peer
   mailbox and record the denial.
4. Kill the Grok pane during an action, recover it, and confirm one submission.
5. Confirm that no owner Grok settings changed other than trust for the clone.

## Alternatives Rejected

- **Keep `--add-dir`.** It exits at startup (M1, M3).
- **Write the profile to `~/.grok/sandbox.toml`, or set `GROK_HOME`.** The first
  edits owner settings. The second hides the owner's login and policy.
- **Extend `devbox`, disable the sandbox, or grant the issue root.** Each exposes
  peer mailboxes, responses or accepted evidence.
- **Use `--always-approve`.** It worked with the stub, but it skips the review that
  the owner may rely on. Reconsider only with owner approval if `auto` cannot
  complete the live run.
- **Rename existing `cursor` workspaces to `grok`.** That would rewrite clone
  identity, branches and saved rosters, which the issue says to preserve.
- **Install Grok lifecycle hooks through a clone-local queue.** That adds a new
  mechanism; Muse already shows that receipts are enough.
- **Reuse the `.cursor/hooks.json` entries.** Grok ignores them by default.
- **Let Grok queue prompts during a turn.** It works (M12), but a permission prompt
  can appear at any time during a turn, and Enter would approve it (M13).

## Risks and Mitigations

- **`auto` may stop at a permission prompt during unattended work.** Delivery then
  reports `grok-no-prompt` and types nothing. The live run decides whether the flag
  is sufficient; if it is not, the acceptance item stays open.
- **A Grok update may change the TUI.** An unrecognized screen has no composer, so
  delivery stops instead of typing. Fixtures record version 2.0.25.
- **A prompt could appear between the last capture and Enter.** Sends happen only
  when idle and use the existing single tmux batch, which leaves a small window.
- **Grok can edit its clone's `.grok/sandbox.toml`.** The running sandbox cannot
  change, and the launcher rewrites the block outside the sandbox at each start.
  Symlinks are refused so that write cannot be redirected.
- **`workspace` can write temp directories.** A runtime placed there is not
  protected from Grok. The launcher warns when the runtime is under one.
- **`--trust` also enables the clone's project hooks and MCP servers.** This is the
  trust that install already gives other agents, limited to the clone.
- **`GH_TOKEN` is visible to Grok's shell.** The launcher already exports it for
  every agent with a selected account; this change adds only the account name.
- **Product checks may need a cache outside the clone.** Exercise the commit hook in
  the live run, and report a denial instead of widening the profile.
- **An issue in progress during the upgrade.** Its saved ID stays `cursor`, so it
  resumes after `coord install` refreshes the launcher.

## Conclusion

Launch the unified CLI under a generated per-issue sandbox profile that grants
only Grok's mailbox and responses, and keep `cursor` as another name for the same
participant. The sandbox strategy has been demonstrated with the real CLI and a
stub model. A signed-in consensus run has not, and the issue should stay open
until that run is recorded.
