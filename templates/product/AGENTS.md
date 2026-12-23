# Agent workflow — {{PROJECT}}

Written once by `coord install --write-product`. It is opt-in: by default
coordination adds no tracked file to this repository, and a developer who
clones it normally has no coordination hooks, no Node requirement, and no new
git obligations. This file describes the rules that apply to **agent clones**
(`{{PROJECT}}-<agent>`) driven by the owner's coordination runtime.

## Branch scheme

- `{{BASE_BRANCH}}` — shared truth. Agents never commit or push to it.
- `issue-<n>/<agent>` — an agent's working branch for issue n. For automated
  work coordination creates and checks this out before the agent CLI starts, so
  the agent never creates it or switches to it.
- `<agent>/<name>` — an agent-owned scratch branch for owner-driven manual work.
- `issue-<n>/final` — the consensus branch, updated only by merging a reviewed
  pull request.

## Rules enforced in agent clones

- Commit only on branches carrying your own agent name.
- Commit messages start with your agent label, e.g. `Claude: fix login redirect`.
- No `--no-verify`, no force-push, no editing `core.hooksPath` to get around a
  hook. If a hook blocks you, fix the state it names.
- Automated issue instructions are delivered at runtime via `action.md` and
  `protocol.md` under the coordinator runtime directory; coordination does not
  modify or hide repository instruction files in agent clones.

## Verification

Coordination adds no tests to this repository. It runs whatever this project
declares, as argument vectors, in the owner's workspace config:

- `verify.precommit` / `verify.prepush` — run in the agent's clone by its hooks.
- `checks` — run by the coordinator in a throwaway worktree at the exact
  approved commit, and they must pass before a pull request is created.

Toolchain: `{{TOOLCHAIN}}`.

## Transient evidence

When the coordinator publishes an automated `action.md`, Git-mode actions use
the prepared `issue-<n>/<agent>` branch and publish artifacts under
`.plans/issue-<n>/`, `.signals/issue-<n>/`, and `.code-reviews/issue-<n>/`.
Response-mode ballot actions write only a private response file plus a
completion marker (`response <actionId>`); they do not commit or push. The
coordinator later publishes accepted ballots onto a dedicated evidence branch.
Final product cleanup deletes coordination paths from the `-final` branch so a
merge-ready pull request contains none of them and `{{BASE_BRANCH}}` never does.

In owner-driven manual mode there is no coordinator action or evidence. Follow
the owner's chat request on your own `<agent>/<name>` scratch branch unless the
owner explicitly supplies an issue branch. Do not invent coordinator artifacts.
All identity, hook, verification, no-force, and no-main-commit rules above remain
in force.
