# Plan review — issue 295

Reviewed pins:

- claude `a3b16b999ca49012d7125e67db721d2176770d11`
- codex `c29532973ffd21aea91de43a17ee3d798b058db7`
- antigravity `6ae8d094043e163111d3ffab2897b9c367f47374`

Evidence run for this review: a throwaway script against this clone's built
`dist/` at the issue baseline, using temporary repositories and no global Git
configuration. No product suite was run.

## Findings

### Claude plan (my own)

**C1 — blocking. Tests item 1 requires empty `git status --porcelain` after
uninstall, but no source change makes that true.**
Rule: a clone kept by uninstall must have a clean status, as the issue's
verification list requires.
Failure: uninstall clears the managed exclude block but leaves
`.coord/bin/git`. Running baseline install then uninstall printed
`?? .coord/bin/git` and `?? AGENTS.md`. The plan removes only the second, so its
own test fails and every uninstalled clone stays dirty.
Correction: adopt Codex's fix. During uninstall, remove the shim only when it is
untracked and still coord's own copy; never remove `.coord` recursively.

**C2 — minor. Risks accepts that reinstall forgets ownership of a generated
product `AGENTS.md`.**
Rule: uninstall should remove an untouched, untracked file that coord created.
Failure: running `install --write-product` twice records `wroteAgentsMd: false`,
so uninstall leaves coord's unedited file in the product permanently.
Correction: carry prior ownership forward while the file is untracked and
byte-identical to the render, as both peer plans do.

**C3 — minor. `containmentPolicy` checks only the marker.**
Rule: a tracked file that coord deliberately skipped must not be reported as a
coord-managed policy.
Failure: a product commits a hook file generated in another clone. It contains
the marker and names that other clone. Doctor says hooks are skipped, while this
plan still creates a binding from the same file, so a probe can be recorded
against policy coord does not manage here.
Correction: return null for tracked files as well, as both peers propose.

### Codex plan

**X1 — blocking. "Skip tracked hook targets before parsing" uses the existing
`git` runner for full index and `HEAD` listings and fails closed on errors.**
Rule: the tracked check must work in any product repository that installs today.
Failure: `git()` in `src/gitExec.ts` sets no `maxBuffer`, so Node's 1 MiB default
applies. With 12,000 index entries of about 100 bytes, `git(repo, "ls-files",
"-z")` threw `spawnSync git ENOBUFS`. Failing closed then makes install, refresh,
doctor and uninstall fail for a large product even when no hook file is tracked.
Correction: raise the runner's `maxBuffer` and add one listing test over 1 MiB.
The `:(icase)` pathspec does not solve this, because `git ls-tree` rejects it.

**X2 — scope. "Leave instruction files to their owners" adds a tracked check to
`setup_claude.sh` for `.claude/settings.json` and
`.claude/hooks/git-guard.sh`.**
Rule: the change stays within the four hook files, status-line sidecars and
instruction files named by the issue.
Failure: the shell script needs its own case-insensitive index and `HEAD` check,
separate from the shared TypeScript helper. The two can drift, and no listed test
covers the new shell behavior; `bash -n` checks syntax only.
Correction: drop it, or file it separately.

**X3 — minor. `scripts/setup_codex.sh` and `scripts/setup_cursor.sh` are not in
the file map.**
Rule: text coord generates must not send agents to a protocol that has moved.
Failure: both scripts still generate "Follow the repo-root AGENTS.md workflow
exactly". After this change that file is absent or purely the product's own, so
the agent gets an instruction competing with `action.md` and `protocol.md`.
Correction: add both files for that one sentence.

Strengths: it is the only plan that finds the leftover shim; it preserves prior
product-file ownership; and it handles a missing lifecycle file in the probe.
Making `protocolPath` required prevents an order without a protocol.

### Antigravity plan

**A1 — blocking. `test/install.test.ts` requires a clean status through
uninstall, but the plan leaves `.coord/bin/git` behind.**
Rule and failure: the same as C1. The plan cites `GIT_WRAPPER_MARKER` only when
rejecting a ledger and lists no shim removal, so its own test cannot pass.
Correction: the same as C1. Removing coord's own marked shim needs no ledger.

**A2 — blocking. `findGitTrackedPath` reads full listings through `git`, with no
output limit change and no stated behavior for Git errors.**
Rule: a large listing must work, and an unreadable inventory must never be
treated as "untracked".
Failure: the `ENOBUFS` failure in X1 applies unchanged. Separately, the plan says
to return null when a path is untracked or the directory is not a worktree root,
but not what to do when `ls-files` or `ls-tree` exits non-zero. Because `git()`
returns non-zero exits instead of throwing, a direct implementation sees empty
output, returns null, and merges into or deletes a tracked owner file.
Correction: raise `maxBuffer`; treat a confirmed unborn `HEAD` as index-only; and
throw on every other Git failure.

**A3 — should fix. `docs/repo-map.md` and `docs/coord-driver.md` are not in the
file map.**
Rule: documents agents are told to read first must not contradict the new
protocol.
Failure: `config.example.json` lists `docs/repo-map.md` in `contextPaths`, so
actions using that configuration direct agents to it. It would still say
`AGENTS.md` is `skip-worktree` in every clone and carries a managed overlay.
`docs/coord-driver.md` would still tell owners that cleanup restores the overlay.
Correction: add both files.

**A4 — minor. `protocolPath` is optional and `writeAction` skips the protocol
when it is absent.**
Rule: `protocol.md` is published before every `action.md`.
Failure: an order built without the field silently publishes an action with no
protocol and no path to it, and type checking does not catch the omission.
Correction: make the field required and update the order fixture in
`test/evidence.test.ts`, which must then join the file map.

**A5 — minor.** X3 also applies to this plan.

Strengths: the separate `warnings` list keeps exit codes based on real findings;
the module-cycle reason for passing `commitPrefix` is sound; and the visible-Vim
rules are precise.

### Scope, reuse and tests across the plans

All three add no repository files or dependencies, reuse the marker merge and the
single `writeAction` publisher, leave mailbox ingestion alone, and exclude
migration. None replaces delivery, locking or scheduling. Tests extend existing
files and are mostly focused. Codex's hard-link and directory-spelling checks go
further than needed, but they are cheap and not a reason to revise.

## Conclusion

No plan is ready as written. All three share the right design, and the blocking
corrections are small:

- Claude needs shim removal on uninstall (C1).
- Codex needs a larger Git output limit (X1) and should drop the extra script
  scope (X2).
- Antigravity needs shim removal (A1), safe Git inventory handling (A2) and the
  two missing documents (A3).

The strongest result is either the Claude or the Codex plan with the other's
blocking correction: shim removal and ownership retention from Codex, and the
output limit plus the Codex/Cursor wording fix from Claude. The live Claude,
Codex and Antigravity read check remains an owner step before release.
