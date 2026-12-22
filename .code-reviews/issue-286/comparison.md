# Issue 286 design documents

Pins compared:

- claude `8880f12e48791fe33b922d4eda1a5ebed021170d`
- antigravity `77c2bc8c22e2d90e61679d08c48419b3d3b1e109`
- codex `8398510147bec7df22d85820f251c951990d272d`

I wrote the claude document, so weigh my view of it accordingly.

## Comparison

**Recommendation: use codex as the base.** All three describe the same design, but
codex avoids every technical defect found below. Its own gaps are small wording
and coverage points. The claude document is the shortest and easiest for the owner
to follow, but its upgrade rules need two corrections. Antigravity has the most
detailed file list and four defects.

### Scope and shared ground

- Each pin's product change is one new file, `docs/issue-286-agent-files-plan.md`.
  None changes code, tests or dependencies.
- All three deliver instructions through `action.md` plus `protocol.md`, keep
  today's merge for untracked hook files, never touch tracked ones, upgrade clones
  in place, and propose no new source module.
- All three cover every file the issue names, including uppercase names, and extend
  existing test files.

| Point | claude | antigravity | codex |
| --- | --- | --- | --- |
| Overlay removal when `AGENTS.md` has no final newline | Refused (finding 1) | Refused (finding 1) | Handled |
| When first-upgrade adoption may run | Any file without a record (finding 2) | Any clone without a record (finding 2) | Only a proven pre-286 install |
| Ownership record after a post-merge refresh | Updated | Not stated (finding 3) | Updated |
| Skipped verification files and the 128-entry limit | Handled | Not handled (finding 4) | Handled |
| Scratch paths to keep ignored | One example (finding 5) | Full list | Full list |
| Signals lost in reduced mode | General | General, with vendor events | Per vendor |
| Reminder to trim this repository's own `AGENTS.md` | Yes | Yes | No (finding 7) |
| Length in words | 4,000 | 6,678 | 5,096 |

### Findings

**1. claude and antigravity: the upgrade refuses a clean clone.**
`docs/issue-286-agent-files-plan.md:302` (claude), `:161` (antigravity).

- *Rule:* an overlay that coord added itself must be recognized and removed.
- *Failure:* both require that removing the block gives HEAD's exact bytes.
  `applyDelimitedBlock` (`src/productIgnore.ts:109`) adds two newlines when the
  file has no final newline, and `removeManagedBlock`
  (`src/productIgnore.ts:140`) removes only one. I ran both functions on
  `"# A\ntext"` and got `"# A\ntext\n"`. A product whose `AGENTS.md` lacks a final
  newline would have every untouched clone refused.
- *Codex:* line 96 rebuilds the old file from HEAD, including the separator, and
  compares that instead.
- *Test:* migrate an untouched overlay on an `AGENTS.md` without a final newline,
  and expect HEAD's bytes and a cleared hidden bit.

**2. claude and antigravity: adoption is not limited to old installs.**
`docs/issue-286-agent-files-plan.md:316` (claude), `:169` (antigravity).

- *Rule:* a missing record must not count as proof that coord owns a file.
- *Failure:* if the record is lost after an owner edits `start-claude.sh`, the next
  install treats the clone as a first upgrade and replaces the edited launcher. A
  backup is kept, but the protection promised for later edits is gone. The same
  happens to an owner's own launcher in a new workspace.
- *Codex:* lines 99-105 require an established pre-286 install and say that missing
  or damaged records never reopen adoption.
- *Test:* adopt, edit the launcher, delete the record, reinstall, and expect the
  edit to survive.

**3. antigravity: coord can mistake its own refresh for an owner edit.**
`docs/issue-286-agent-files-plan.md:228`, with `:173`.

- *Rule:* every authorized coord write must update the recorded digest.
- *Failure:* `githooks/post-merge:55-79` rewrites `.coord/bin/git` when the template
  changes. The document asks that hook to check ownership but not to update the
  record. The next install then sees a different digest, keeps the file as
  owner-edited, and stops refreshing the Git shim.
- *Test:* let post-merge refresh the shim, reinstall, and expect it still to be
  recognized as coord's.

**4. antigravity: unknown files can block verification records.**
`docs/issue-286-agent-files-plan.md:142`.

- *Rule:* leaving foreign files in place must not stop valid records being read.
- *Failure:* the reader handles at most 128 entries per pass
  (`src/verificationLog.ts:93`). Today bad entries are deleted, so later passes make
  progress. If they are kept without another change, 128 of them can hide a valid
  record indefinitely. `test/runLoop.test.ts` has an existing case that expects bad
  files to be deleted, but the test plan at `:271` does not name that file for this
  change.
- *Test:* place 128 foreign files beside one valid record, and expect the record to
  be read while the foreign files remain.

**5. claude: the ignore list is incomplete.**
`docs/issue-286-agent-files-plan.md:283`.

- *Rule:* narrowing the ignore rules must not expose existing tool scratch files.
- *Failure:* it gives `/.codex/tmp/` as an example but does not list the Claude,
  Cursor and Antigravity scratch paths. If the implementer omits one, a scratch file
  makes the clone dirty and blocks branch preparation. The other two list them.
- *Test:* create a file in each vendor's scratch directory and expect clean status.

**6. antigravity: the main rule contradicts the migration.**
`docs/issue-286-agent-files-plan.md:11`.

- *Rule:* an absolute rule must state its exceptions.
- *Failure:* it says install, branch preparation and uninstall write zero bytes to
  tracked files, but Part C.4 restores tracked files during those same operations.
  A test written from the rule would fail the required migration. The other two
  state the exception.

**7. codex: small gaps to fix if it is selected.**

- `docs/issue-286-agent-files-plan.md:85-86` puts issue number 286 in general
  recovery commands. An owner who copies them for another issue would look at the
  wrong issue. Use `<n>`.
- It does not say that this repository's own tracked `AGENTS.md` still describes the
  `skip-worktree` protocol. After the upgrade, agents here would load rules that no
  longer apply. Add the reminder the other two include.
- The dense paragraphs in sections B to D are hard to scan. The claude document's
  short summary and list of owner questions would help.

### Checks I ran

- Every numbered source reference written with its full path in the three documents
  points to an existing file and a line within it. I did not confirm the content
  behind each one.
- I ran the block add and remove functions for finding 1. Findings 2 to 6 come from
  reading the documents and the current code.
- I ran no product tests for this comparison.
