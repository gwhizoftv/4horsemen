# Review of the issue 286 plans

Reviewed pins:

- claude `d1e63c5714ebe63e6f0522e59a1883be6e5d8a2c` (my own plan)
- codex `cadc10f82228035e75cee37e2dfb4cbd3cbaaaf2`
- antigravity `69c30927e718a72b9c665bcbad9711fd317d602f`

All three create one design document, change no code, and agree on the core
instruction change: stop writing CLAUDE.md and AGENTS.md in clones and deliver
the rules through the action. They differ mainly on hook files that a product
tracks. The findings concern the design each document would hand to the follow-up
issue. I read the cited code and ran small Git experiments; I ran no product
tests.

## Findings

### Codex plan

**X1. A byte digest decides ownership of shared settings files (section 3 table,
rows 2 and 4; section 4).**
Rule: coord must still be able to update and remove its own handlers after the
owner or the vendor CLI adds unrelated settings to the same file. The marker
merge does this today, and test/agentHookSync.test.ts covers it with "keeps an
owner handler added beside a managed nested handler".
Failure: coord generates `.claude/settings.local.json`. The owner then adds a
permission rule, or Claude saves one there. The digest no longer matches, so
coord loses write permission for good. After an install at a new path, the
handlers still call the old one. Uninstall leaves handlers that point to a
removed program. This breaks the ordinary untracked case, which works today, to
fix the tracked case.
Correction: keep marker-based ownership for untracked files. Apply the new
protection only to tracked paths.

**X2. A tracked hook file gets no coord integration (section 4, bullets 1 and
3).**
Rule: the design should adapt coord to repositories that track these files, or
provide an alternative, as the issue asks.
Failure: a product tracks `.codex/hooks.json`. Codex then runs without coord's
native shell guard or Stop event for every issue. Turn acceptance and idle
detection fall back to reading the terminal, and guarding falls back to a PATH
shim that may not resolve. The plan discloses this well, but offers no way to
regain coverage while the file stays tracked.
Correction: provide a supported integration for tracked files, or present the
reduced mode as an explicit owner decision with its costs.

**X3. Every existing workspace must be rebuilt (section 6).**
Rule: an upgrade should migrate state that coord can prove it created.
Failure: coord's normal install sets the hidden bit and the overlay on every
clone whose product tracks AGENTS.md. The plan never clears that bit; it sends
owners to a fresh clone root with a separate runtime. All such workspaces need
that rebuild, even when the file is exactly HEAD plus the generated block, which
`agentsMdDiffersOnlyByProtocol` already detects. In addition, the old Claude shim
is left in place while its exclude rule is removed. In a clone kept in use it
appears as an untracked file, and `blockingDirtyPaths` then refuses the branch
switch.
Correction: migrate exact matches in place and refuse only when other edits
exist.

**X4. The ownership subsystem is larger than the problem (section 3).**
Rule: make the smallest change that solves the issue, and justify each new
abstraction.
Failure: the follow-up must build a new module, versioned receipts, mode and
digest tracking, alias and symlink rules, a relocated lock and drift states
across five writers. Much of this handles cases the issue does not report, and
X1 comes directly from it.
Correction: use one shared tracked-path check, including case variants, plus the
existing symlink guard where files are created.

Strengths to keep: refusing on staged, hidden and case-variant edits before any
lift; the finding that uninstall deletes an edited product AGENTS.md; carrying
the rules inside the digest-covered action; and explicit warnings when an
integration is skipped.

### Antigravity plan

**A1. Hooks for Codex, Cursor and Antigravity move to user-global files for every
install (section 3, lifecycle hook delivery).**
Rule: keep a working mechanism unless a requirement or baseline failure shows it
cannot work. Clone-local hooks fail only when the product tracks the file.
Failure: a product that tracks no hook file gains nothing, yet its hooks now
depend on a global file, a clone registry and a dispatcher. The dispatcher runs
in every unrelated session on the machine. If one install or uninstall writes a
stale copy of the shared registry over another's update, a live clone loses its
entry; the dispatcher then returns the allow response and that clone silently
loses its shell guard. An agent started with a different `CODEX_HOME` loses its
hooks the same way.
Correction: leave untracked clone-local hooks alone and limit any new mechanism
to tracked files.

**A2. Cursor has no fallback if its live check fails (section 2; Risks, first
item).**
Rule: a design that depends on unverified vendor behaviour needs an outcome for
each vendor if the check fails.
Failure: the plan says Cursor could not be checked on this host. It lists
fallbacks for Claude, Codex and Antigravity but none for Cursor. If global and
project Cursor hooks do not merge, the invariant of writing nothing in the clone
leaves Cursor with no hooks at all, including products where they work today.
Correction: define the Cursor fallback, such as keeping the clone-local file.

**A3. Ignore rules for vendor directories are removed (section 3, exclude
tightening).**
Rule: local files made by agent tools must not block branch preparation or enter
commits.
Failure: `DEFAULT_CLONE_IGNORES` would no longer cover `.codex/`, `.cursor/`,
`.agents/` and the rest. The Codex clone on this machine holds a package-manager
cache and review output under `.codex/tmp/`. In a product without its own ignore
rule these become untracked files. `prepareAgentIssueBranches` refuses to switch
the clone, and `git add -A` stages them.
Correction: stop ignoring only the root instruction files and keep the
directory rules. Ignore rules never affect files the product already tracks.

**A4. Protocol injection adds a second delivery path per vendor (section 3,
harness-native session injection).**
Rule: make the smallest change that solves the issue.
Failure: every action already carries the core rules and the protocol path. The
follow-up must still build and live-test a Claude flag, a Codex response format
and an Antigravity response format, while Cursor, Muse and OpenCode get none. The
benefit is mainly manual mode, and it is uneven there.
Correction: ship action delivery first. Treat manual-mode injection as a separate
optional change.

Strengths to keep: the case-variant audit; the note that uninstall deletes
product AGENTS.md; clear separation of verified and unverified vendor behaviour;
and the narrow, lossless migration rules.

### Claude plan (my own)

**C1. Uppercase file names are missed (Migrating existing clones; Part 2).**
Rule: the design must handle the names in the issue, which include AGENTS.MD and
GEMINI.MD, on case-insensitive disks.
Failure: I confirmed on this machine that with a tracked CLAUDE.MD, writing
CLAUDE.md overwrites it, while `git ls-files -- CLAUDE.md` returns nothing. My
migration would therefore class coord's old shim as untracked and **delete** the
product's tracked file instead of restoring it from HEAD.
Correction: use a case-insensitive tracked-path check, as both peers propose.

**C2. The product opt-in is called safe and left alone (Part 1, `--write-product`
bullet).**
Rule: uninstall must not delete a file the owner has edited or committed.
Failure: `uninstall` removes the product's AGENTS.md whenever `wroteAgentsMd` is
true, without comparing content, although its comment promises to keep edited
files. An owner who opts in, edits the file and later uninstalls loses those
edits. Both peers found this; my plan did not.
Correction: delete it only if untracked and unchanged from the generated text.

**C3. The hidden-edit check ignores the index (Part 2, "Hidden edits").**
Rule: lifting must not discard staged work.
Failure: the check compares the working file with HEAD. If an owner staged a
hook-file change and the working copy then returned to HEAD's content, the check
passes and checking out the HEAD copy discards the staged version.
Correction: also require the index entry to match HEAD before lifting.

**C4. The overlay keeps the hidden bit for tracked hook files (Part 2).**
Rule: the replacement should not repeat the problems being removed.
Failure: agents cannot commit a legitimate change to a tracked hook file, and an
upstream change to it can block an agent's merge. The plan states both limits.
They now affect only products that track such a file, but this is the plan's main
cost and the document should present it as an owner decision.

**C5. Manual sessions lose the protocol from model context (Part 1, manual-mode
bullet).**
Rule: the design must say how manual agents learn branch and commit rules.
Failure: the launcher banner is printed for the person at the terminal and may
never reach the model. An agent can pick a wrong branch or prefix and learn only
when a Git hook refuses.
Correction: adopt Codex's short first-message example for the owner.

### Scope, reuse, new files and tests

- **Scope:** all three comply. The coordinator's own path extractor approves
  exactly one new document for each plan and no source file.
- **New file now:** justified in all three, because cleanup removes the temporary
  plan. The Claude and Codex plans use `docs/issue-286-plan.md`, which matches
  the issue 193 and 197 documents.
- **Follow-up reuse:** the Claude plan adds no module or registry. Codex adds one
  module and a receipt format. Antigravity adds no source module, but adds a
  dispatcher, a registry and global registrations.
- **Tests:** all three correctly add none now. For the follow-up, Claude proposes
  five focused cases but lacks the ones needed for C1 to C3. Codex and
  Antigravity cover more, partly because their designs have more to test.

## Conclusion

No plan should become the final document unchanged. I recommend the Claude plan
as the base. It keeps today's working behaviour for untracked hook files,
supports tracked ones without new global state, and migrates existing clones in
place. I am reviewing my own plan here, so peers should weigh C1 to C5
independently.

Required changes to that base:

1. Detect tracked instruction and hook files case-insensitively, with a test (C1).
2. Delete an opt-in product AGENTS.md only if untracked and unmodified (C2).
3. Refuse to lift a hook file with staged changes (C3).
4. Present the hidden-bit overlay as an owner decision, beside Codex's
   alternative of skipping the integration with a visible warning (C4, X2).
5. Add the owner's first-message example for manual sessions (C5).

If the Codex plan is chosen, X1 and X3 must be fixed first. If the Antigravity
plan is chosen, A1, A2 and A3 must be fixed first.
