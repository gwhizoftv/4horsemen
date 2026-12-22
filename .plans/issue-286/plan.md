# Plan: stop coord overwriting tracked agent files (issue 286)

The issue asks for a design and a proposed list of files, with **no code base
changes yet**. This issue therefore delivers one document. The code change it
proposes is specified under "Reuse and Scope", whose paths do not expand what
this issue may change, and needs its own owner-approved issue.

**Recommendation in brief**

1. Deliver the coordination protocol beside each action, outside the clone.
   Coord stops writing root instruction files altogether.
2. Keep hooks where each vendor loads them. When such a file is tracked, keep
   coord's additive merge but hide it from Git, and lift it around checkouts.

## Exact File List to be changed or deleted

None. No existing file changes in this issue.

## Exact file list to be created

- `docs/issue-286-plan.md` - the durable design: the findings, design, proposed
  file list, tests, migration and risks below. It is needed because final
  cleanup removes coordination paths, which would delete this plan. It follows
  the existing per-issue plan documents in the same directory.

## Reuse and Scope

### What happens today

Reproduced with the built code on a throwaway repository that tracks all of
these files. The Cursor and GEMINI rows come from reading the code.

| File | Today | Result when the product tracks it |
| --- | --- | --- |
| `CLAUDE.md` | `writeClaudeAgentsShim` replaces the whole file | **Product text lost** in the clone, clone dirty. `clearClaudeAgentsShim` then **deletes** the file on uninstall |
| `AGENTS.md` | Protocol block appended, `skip-worktree` set | Text kept, but agents cannot commit edits to it, and a plain checkout is blocked |
| `.claude/settings.local.json`, `.codex/hooks.json`, `.agents/hooks.json` | Coord handlers merged in; owner handlers kept | Clone dirty, so `prepareAgentIssueBranches` refuses to switch branches. An agent can commit handlers holding machine-specific paths |
| `.cursor/hooks.json` | Same merge code | Same |
| `GEMINI.md` | `coord install` does not write it; the deprecated `scripts/setup_antigravity.sh` replaces it | Product text lost if that script is run |

The deprecated setup scripts also replace `CLAUDE.md`, `.claude/settings.json`,
`.codex/config.toml` and `.cursor/rules/coordination.mdc`.

Ignore rules do not help: `.git/info/exclude` has no effect on tracked files.
The unanchored `CLAUDE.md` rule also hides new, legitimate product files at any
depth.

### Part 1: instructions move beside the action

- Write the text of `templates/product/AGENTS.protocol.md` to `protocol.md` in
  the directory that already holds the agent's `action.md`. Every participant
  must already read that directory, so this needs no vendor flag, launcher
  change or new sandbox grant, and also covers Muse and OpenCode.
- `agentRuntimePaths` gains `protocol`. `InternalOrder` gains an optional
  `protocolPath`, optional like the other rendering fields so saved orders still
  load. `writeAction` writes the protocol atomically before it renames the
  action into place, so an action never names a missing file.
- `renderGitAction` and `renderResponseAction` both open with: read this file
  before acting unless you already have in this session; read it again after a
  restart or context compaction; also read the repository's own `AGENTS.md` if
  your CLI did not load it. Repeating it in every action covers resumed agents.
- Coord then writes neither `AGENTS.md` nor `CLAUDE.md` in a clone. The Claude
  shim is no longer needed: Claude Code reads `AGENTS.md` natively from 2.1.277
  (https://code.claude.com/docs/en/memory). A product with its own `CLAUDE.md`
  keeps its own choice about importing `AGENTS.md`.
- Manual mode has no action and gets no protocol file. The launcher banner
  already states its rules, and Git hooks still enforce identity and branches.
- `coord install --write-product` stays as is: it is opt-in, and it only adds a
  delimited block to an existing `AGENTS.md`.
- Drop `/AGENTS.md` and `CLAUDE.md` from `DEFAULT_CLONE_IGNORES`.

### Part 2: hook files keep their place, with a tracked-file overlay

Hooks must sit where each vendor looks, so this part keeps the current merge and
applies the existing `AGENTS.md` lift/restore pattern to one more file per
clone: the path from `agentLifecycleHookPath`. Untracked files behave as today.

For a **tracked** hook file:

- **Install:** merge with `syncAgentLifecycleHooks` (and `syncClaudeStatusLine`
  for Claude), then set `skip-worktree`. Status stays clean and `git add -A`
  cannot stage coord's handlers.
- **Lift**, before sync, branch preparation, base checkout or uninstall: remove
  the status-line tee, then the handlers, then clear the bit and check out the
  HEAD copy. Removing the tee first matters: otherwise its leftover manifest
  makes the next sync decide that the owner replaced it, and turns telemetry off.
  The HEAD checkout restores the product's exact bytes, including formatting.
- **Restore**, in the existing `finally` blocks: run the same sync against the
  new HEAD's file, using the clone's `coord.cliEntry`, then set the bit. Vendored
  clones record that key too.
- **Hidden edits:** before lifting, compare the file minus coord's handlers and
  tee with HEAD, as parsed JSON. If anything else differs, refuse and name the
  file. This is what `agentsMdDiffersOnlyByProtocol` does for `AGENTS.md`. The
  comparison needs the pure removal logic split out of
  `removeAgentLifecycleHooks`, with no change in its behaviour.
- **Readiness:** refuse to start agents if a tracked hook file lacks the bit or
  the current handlers after preparation.

### Migrating existing clones

Runs from install and from branch preparation, and repeating it changes nothing:

- `AGENTS.md`: remove only the delimited block and clear the bit. Any other edit
  stays in place and becomes visible to the normal dirty check. If HEAD itself
  carries the block (`--write-product`), keep HEAD's copy. Delete an untracked
  file only if nothing remains.
- `CLAUDE.md`: act only if its bytes equal coord's shim. If untracked, delete it.
  If tracked and HEAD differs, restore HEAD. If HEAD is the same text, leave it.
- Uninstall uses the same rules, which fixes the deletion of product files.

### Proposed file list for the follow-up code issue

Change:

- `src/agentsProtocol.ts` - remove the overlay and shim writers; keep the block
  renderer for `--write-product`; add the migration.
- `src/agentHookSync.ts` - split out pure handler removal; add lift, restore and
  state checks for a tracked hook file.
- `src/claudeStatusLine.ts` - let the hidden-edit comparison discount the tee.
- `src/prepareAgentBranch.ts` - lift, restore, dirty and readiness checks for the
  hook file in place of `AGENTS.md`; run the migration; update advice text.
- `src/setupWorkspace.ts` - lift the hook file before a clone is synced.
- `src/install.ts` - stop writing root files; restore and uninstall as above.
- `src/doctor.ts` - report a leftover overlay or a tracked hook file without the
  bit, reusing the existing `agentsProtocol` finding class.
- `src/productIgnore.ts` - drop the two instruction-file rules.
- `src/paths.ts`, `src/steps.ts`, `src/action.ts`, `src/runLoop.ts` - carry, write
  and announce the protocol path; correct `BRANCH_PREPARED_NOTE`.
- `src/orderScaffold.ts`, `src/cli.ts` - correct text that points to `AGENTS.md`
  or its overlay.
- `templates/product/AGENTS.protocol.md`, `templates/product/AGENTS.md` - replace
  the `AGENTS.md` skip-worktree rules with the hook-file rule.
- `scripts/setup_common.sh`, `scripts/setup_claude.sh`, `scripts/setup_codex.sh`,
  `scripts/setup_cursor.sh`, `scripts/setup_antigravity.sh` - one shared guard
  that refuses to replace a tracked file.
- `docs/repo-map.md`, `docs/setup-workspace.md`, `docs/coord-driver.md`,
  `docs/analytics.md` - describe the new delivery path.
- `test/action.test.ts`, `test/agentHookSync.test.ts`,
  `test/prepareAgentBranch.test.ts`, `test/install.test.ts`,
  `test/doctor.test.ts`, `test/runLoop.test.ts`, `test/wipeIssue.test.ts`,
  `test/orderScaffold.test.ts` - new cases, and updates to cases that assert the
  overlay.

Create: none. Delete: none.

This repository's own tracked `AGENTS.md` repeats the protocol and the old
skip-worktree rule. Agents cannot commit it while the bit is set, so the owner
should trim it after the follow-up lands.

### Tests for the follow-up code issue

Each fails today and joins an existing file:

1. `test/install.test.ts`: a product tracking `CLAUDE.md`, `AGENTS.md` and
   `.claude/settings.local.json` keeps the first two byte-identical through
   install, reinstall and uninstall; clone status is empty after install; the
   settings file is byte-identical after uninstall.
2. `test/prepareAgentBranch.test.ts`: for each hook-capable vendor, a clone with
   a tracked hook file moves to an issue branch whose HEAD changed that file, and
   ends with the new owner content, coord's handlers and a clean status. A hidden
   owner edit is refused and preserved.
3. `test/prepareAgentBranch.test.ts`: a clone holding the old overlay and shim is
   migrated, and an unrelated `AGENTS.md` edit survives.
4. `test/action.test.ts`: Git and response actions both name the protocol file,
   and it exists once the action does.
5. `test/agentHookSync.test.ts`: the Claude tee stays enabled after lift and
   restore.

### Existing code reused

`agentLifecycleHookPath`, `syncAgentLifecycleHooks`,
`removeAgentLifecycleHooks`, `syncClaudeStatusLine`, `removeClaudeStatusLine`,
`removeManagedBlock`, `agentRuntimePaths`, `writeAction`, the lift/restore flow
in `src/prepareAgentBranch.ts`, and the fixtures in the tests listed above. No
new module, dependency, CLI flag or config key.

## Tests

This issue adds a document and no behaviour, so no automated test can fail before
it and pass after it. Validation:

- The issue diff against the baseline contains only the new document, apart from
  coordination paths.
- Every existing file named in the document's proposed list exists at the
  baseline.
- The document covers all six files named in the issue.
- The commit hooks run whichever profile the staged file selects.

The five behaviour tests for the later code change are specified under "Reuse and
Scope", each with the existing test file it joins.

## Alternatives Rejected

- **Implement the code now.** The issue explicitly excludes it.
- **Append a protocol block to CLAUDE.md, as AGENTS.md does now.** It stops the
  data loss, but adds a second hidden overlay and still stops agents committing
  legitimate edits to that file.
- **Use CLAUDE.local.md.** It is supported and loads beside CLAUDE.md, but only
  helps Claude, and a product may track it. It also counts as a Claude
  instruction file, so by default it would stop native loading of AGENTS.md.
- **Inject the protocol through vendor flags or session-start hooks.** This needs
  a separate mechanism for each vendor. Claude has a system-prompt flag, but
  equivalents for the others were not verified.
- **Put the protocol text inside every action.** It would repeat several
  kilobytes per action, where one read per session is enough.
- **Store the protocol in the clone's ignored coord directory.** It works, but
  leaves another per-clone file to refresh and check. The runtime directory is
  already written by coord and read by every agent.
- **Move hooks to user-global configuration.** They would run in the owner's
  unrelated sessions and would have to select the right clone themselves.
- **Pass Claude's hooks with its settings flag.** It would solve one vendor only,
  and coord's status-line code deliberately disables telemetry when a launcher
  uses that flag.
- **Refuse to install when these files are tracked.** Safe, but it makes coord
  unusable for the products this issue describes.

## Risks and Mitigations

- **An agent skips the protocol file.** It is no longer loaded automatically.
  Every action names it, critical rules and formats remain in the action itself,
  and Git hooks and shell guards enforce independently. The follow-up should run
  one live issue with every configured vendor before release.
- **Older Claude Code versions do not load AGENTS.md natively.** The action tells
  the agent to read it. Manual sessions on versions before 2.1.277 lose the
  import, so the setup guide should state the minimum version.
- **A tracked hook file changes upstream during an issue.** An agent's own merge
  can then be blocked by the hidden copy. AGENTS.md has this limitation today.
  The follow-up narrows it to products that track a hook file, and coord's own
  checkouts lift the file first.
- **An agent must edit a tracked hook file as product work.** The hidden bit
  prevents staging. The protocol must say to escalate, and the owner makes that
  change outside an agent clone.
- **A product's own hooks run in agent clones.** Coord preserves them, as it does
  now. Disabling them would silently override the product.
- **An upgrade happens during an active issue.** Migration runs in branch
  preparation on resume, preserves other edits, and can be repeated safely.
- **Peers read the proposed list as permission to edit code.** Those paths appear
  only under "Reuse and Scope", which the file-map extractor excludes.

## Conclusion

Create one document in this issue and change no code. It should recommend moving
coordination instructions out of the clone to a protocol file beside each action,
and protecting tracked hook files with the existing lift/restore pattern. That
ends the overwriting and deletion of product instruction files and lets agents
commit to them again. It also lets products that track vendor hook files run
coord without dirty clones.
