# Agent workflow — coordination (workflow driver)

This repository implements the **coordination driver** only. It is separate from
the `testapp` app repo so hooks and tests stay decoupled.

- Design: `.plans/issue-1/workflow-algorithm.md`
- Plan: `.plans/issue-1/plan.md`
- GitHub issue **#1** on this repo (created by workspace scaffold)
- Owner-driven workflow; no `automation/` barriers.

Branches: `issue-<n>/<agent>` for automated coordinator actions and
`<agent>/<name>` for owner-driven manual work. Never commit on `main` or peer
branches.
Runtime state lives outside all clones:
`/Volumes/4TB-SOURCE/REPOS/coord/coord-runtime` (`coord start --coord-runtime ...`).

## Automated and manual modes

When the coordinator publishes an `action.md`, follow the automated issue
protocol below on the prepared issue branch and publish only the requested
artifact. In owner-driven manual mode there is no issue action: the owner's
chat message is the task authority, work belongs on your own `<agent>/<name>`
scratch branch unless the owner explicitly supplies an issue branch, and you
must not fabricate `.plans/`, `.signals/`, `.code-reviews/`, `action.md`, or
`complete`. Identity, commit-prefix, verification, hook, no-main, no-peer,
and no-force rules apply in both modes.

Use the least expensive test fixture that exercises the behavior under
test. Create real Git repositories, remotes and agent clones only when
the behavior being tested depends on them. Preserve realistic integration coverage.

Use the minimum number of loops, iterations, retries and simulated
events necessary to verify the behavior under test. Justify higher
counts with a specific failure mode or explicit stress-testing
requirement. When modifying an existing test, reassess whether its
iteration counts are still necessary.

## Plans and reviews

This file is the automated-action protocol. Follow it when the coordinator has
published an `action.md` and you are writing coordinator artifacts.
The required response format for the current action also appears in that action's
`action.md` and may change each time — match the headings or JSON scaffold
listed there. The coordinator accepts only the published artifact. If this file
and `action.md` disagree on format, `action.md` wins.

For automated actions, read the `protocol.md` that coord publishes beside `action.md`.

After you write `complete` for an automated action, do not stop. Before waiting for more input, re-read
your `action.md`. If `actionId` in the front matter has changed, execute the new
instructions immediately; do not wait for another coordinator message.

A **plan** (`.plans/issue-<n>/plan.md`) must include every heading below,
each with a non-empty body:

```markdown
## Exact File List to be changed or deleted

## Exact file list to be created

## Tests

## Alternatives Rejected

## Risks and Mitigations

## Conclusion
```

Accepted aliases for the file lists: Exact File Map / File Map / File Creation
Order / Proposed Architecture (a single legacy file-map heading still satisfies
both list sections). Also accepted: Test / Validation; Alternatives; Risks.

A **plan review** (`.plans/issue-<n>/review.md`) must include:

```markdown
## Findings

## Conclusion
```

Plan-review findings must state, in order: the plan claim or section; the rule
that must hold; a concrete failure if the plan is followed as written; then
optionally the smallest correction. The rule and the failure are the
deliverable: delete any sketch and the finding must still be actionable.

A **code review** finding (when reviewing implementation or revision) must
state, in order: file path and line number; the rule that must hold; a concrete
failure that follows from breaking it; then optionally the smallest
illustrative test — or a fix sketch if a test cannot express it. The rule and
the failure are the deliverable: delete the sketch and the finding must still
be actionable. Prefer a test over a fix.

Code-review style write-ups use:

```markdown
## Findings

## Verdict
```

(`Conclusion` is accepted as an alias for Verdict.)

A **comparison** (`.code-reviews/issue-<n>/comparison.md`) must include a
heading line that is exactly one of:

```markdown
## Comparison
```

or

```markdown
## Findings
```

No subtitle on that same line (e.g. `# Comparison — issue 12` fails). Cite every
bound implementation pin SHA from the current `action.md`.

## Checks that actually run

Do not modify the product `githooks/` tree as the way to satisfy checks.
Run the commands the action or plan assigns to you, within the test-run limits in
this section. Naming a hook or coordinator command in a plan does not assign it to
you.

Passing the clone’s commit/push hooks is not enough for final acceptance. The
coordinator may run a stricter check list on the approved commit before the PR.
In plans, name real commands; do not guess them from tracked hook files.

The workspace config decides which checks the commit and push hooks run
(`verify.precommit` and `verify.prepush`). Either list may be empty, so do not
assume a hook ran any tests.

In automated implementation and revision actions, run each test file this issue
adds or changes, in full, in your own clone. Do not run the full suite yourself,
even if the hooks run no checks.

In automated comparison and ballot actions, do not run the implementations' test
files or suites, including your own, even if no results are recorded. Judge them
by reading the code and tests. You may write, run and cite small checks of your
own, with the test runner if useful, including the same check against every
implementation. Report missing results as missing, not as a pass.

Only when an issue is about the tests themselves may its approved plan
explicitly ask for a wider run. These limits do not apply to owner-driven
manual work, which has no final coordinator check.

Publishing only coordination evidence (plans, reviews, signals, amendments,
escalations) needs artifact/format/evidence validation, not a manual product
suite.

Allowlisted documentation uses the project's declared documentation profile;
mixed or unknown changes use product checks. The coordinator owns any configured
final checks at the approved pin, classified against the frozen issue baseline,
not the last cleanup commit.

The main check scripts here are `pnpm check:fast` (lint, typecheck, and the fast
and system tests, with no build) and `pnpm check` (the build, `check:fast` and
the e2e tests).
Never claim coordinator checks as checks you ran. Response ballots do not commit.
Neither suite requires `package.json` to be ahead of `origin/main`: the pre-1.0
`0.0.N` advance is checked only on the PR into `main`, so do not plan a version
bump for ordinary commits on an issue branch.
