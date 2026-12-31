## Plans and reviews

This file is the automated-action protocol. Follow it only when the coordinator
has published an `action.md`. In owner-driven manual mode, the owner's chat
message is the task authority; work belongs on the agent's own
`<agent>/<name>` scratch branch unless the owner explicitly supplies an issue
branch, and agents must not fabricate `.plans/`, `.signals/`, `.code-reviews/`,
`action.md`, or `complete`. Installed hook, verification, identity, no-main,
and no-force rules remain active.
The required response format for the current action also appears in that action's
`action.md` and may change each time — match the headings or JSON scaffold
listed there. The coordinator accepts only the published artifact. If this file
and `action.md` disagree on format, `action.md` wins.

This protocol sits beside `action.md`. Read both files at the start of an
automated action and again after restart or compaction. Follow the identity,
commit prefix and submission mode in the action. Stay on its prepared branch.
Do not create it, switch branches or pull the shared branch first. Report any
conflicting instructions or checkout problems before proceeding.

When an action lists a `## Bound input files` section, read those paths directly.
They are exact copies the coordinator took from the same mirror that verifies the
pins, so fetching a peer branch to read a plan, a review, or an implementation is
redundant work. The cited SHAs remain the authority; the files are where the
bytes are; do not use `git show <sha>:<path>` for that same content once the
section is present (enforcement coverage is described below). If the action says not every bound input could be exported,
the pinned read stays available for the ones that are missing.

During an automated issue, do not run `git status` or `git diff` against this
clone, or pinned `git show` for exported Bound input files. The action already
supplies this information. The only exception is the harmless containment probe
described below when requested by an action or after a harness restart or
hook/policy configuration change. Native shell-tool guards enforce recognized literal
commands where the harness has been verified; `.coord/bin/git` is the fallback
where it actually resolves. Installation alone does not prove either layer.
Other repositories and owner-driven manual mode remain unrestricted.

The guard is bounded static recognition, not a sandbox or shell interpreter:
scripts, dynamic commands, unsupported shell syntax and subsequent input to an
already-open terminal are outside its guarantee. Do not use those gaps to work
around this protocol. Report a refusal that blocks real work.

Run the containment probe when your action asks for it, and again after a
harness restart or hook/policy configuration change. If your opening action
omits the probe instructions, a recent verified check is being reused and you do
not need to probe unless your harness restarted or hook/policy configuration
changed; after a restart/configuration change, request only
`git status --porcelain` through the actual harness shell tool, without changing
PATH or wrapping it in another shell. It is expected to be refused; do not work
around the refusal. Then, through the same tool, run:

```sh
coord containment-probe --issue <current-issue-number> --resolved-git "$(command -v git)" --tool-result <hook-denied|shim-refused|executed|unknown> --vendor-version <actual-cli-version>
```

Use `hook-denied` only for a tool request rejected before execution,
`shim-refused` only for the coordinator shim's exit-2 refusal, `executed` if Git
ran, or `unknown` if uncertain. Do not invent a CLI version or run another probe
merely because coverage remains unknown; report the missing capability/identity
and continue. The observation is agent-reported, not tamper-proof attestation.
Do not repeat for every action. A hook
emitting deny is not proof the harness enforced it. `coord status` reports
separate hook/shim evidence; inactive or unverified coverage is a warning, not a
claim of containment. Doctor checks installation only, not the harness PATH.

Commit and push only when the current action's `submissionMode` is `git` (or the
action text requires a pushed commit SHA). Response-mode ballot actions must not
commit or push: write only the private response JSON and the completion marker
`response <actionId>`, then stop Git work for that action.

After you write `complete`, do not stop. Before waiting for more input, re-read
your `action.md`. If `actionId` in the front matter has changed, execute the new
instructions immediately; do not wait for another coordinator message. This
re-read applies to both Git-mode and response-mode actions.

If that re-read shows the same `actionId`, or the file is missing because the
coordinator accepted your work, write `ready <actionId>` (using the action you
just completed) as the sole contents of a `ready` file next to `complete`.
The action body gives the exact path. Do not write ready if the re-read failed
for any other reason, or while executing a replacement action. This applies to
both Git-mode and response-mode actions and does not require a Git commit.

Coordination sends your next action when it reads the ready file.

A **plan** (`.plans/issue-<n>/plan.md`) must include every heading below,
each with a non-empty body:

```markdown
## Exact File List to be changed or deleted

## Exact file list to be created

## Reuse and Scope

## Tests

## Alternatives Rejected

## Risks and Mitigations

## Conclusion
```

Accepted aliases for the file lists: Exact File Map / File Map / File Creation
Order / Proposed Architecture (a single legacy file-map heading still satisfies
both list sections). Accepted aliases for Reuse and Scope: Reuse / Scope and
Reuse. Also accepted: Test / Validation; Alternatives; Risks.

In Reuse and Scope, name the existing functions, types, helpers, tests, and
fixtures the implementation will reuse, and justify every new file. A path
cited only in that section does not expand what the implementation may change;
also list every path intended for change in a file-list section.

For plan, comparison and revision ballots, put each concrete requirement in
`requiredChanges` (up to 16 nonblank strings). Use an empty list for approval.
A request to revise a plan requires at least one change. Amendment ballots
keep their own response format.

When revising a plan, retain all the plan headings and add
`## Review Dispositions`. Cite each bound review commit and each supplied
change ID. For each relevant objection and required change, identify where
you incorporated it or explain the specific reason for rejection or deferral
and document the test or boundary where applicable. Paths mentioned only in
that section confer no permission to edit them. Verify the resulting design,
tests and file map against every item before approving.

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

Complete the rating table in the action, using its exact header and evidence-note
format, with one row for every bound implementation, including your own. Apply the
same questions and anchors to all of them. Cite bound plans, amendments and check
proposals outside the table. Mark unavailable evidence `unknown` and say what
would resolve it; it earns neither zero nor full credit. Support every deduction,
separate observed failures from inferred risks, and count each defect once.
A demonstrated critical failure outranks the total and needs a stated repair.

Keep your choice out of the comparison. Explain in the private ballot any
departure from your highest complete score or uncertainty that affected your
choice. Scores do not elect a winner or waive verification or approval.

A **final review** (`.code-reviews/issue-<n>/final-review-<agent>-round-<k>.md`)
covers the entire product change as an independent reviewer, not only its latest
edits. Read the code in the separate checkout the action names, and use its exact
command for the full change. Judge the code yourself: do not look up earlier
comparisons or ballots. Start with the four labeled lines the action supplies. Under
`## Findings`, write `None` or one `### <ID>` entry per finding with `Severity`
(`blocking` or `minor`), `Location` (`path:line`), `Rule` and `Failure`, in that
order. `## Verdict` starts with the outcome, then a short explanation. Any blocking
finding means blockers were found. Add no other headings.

An **answer to a final review** (`.signals/issue-<n>/final-fix-ready-<agent>-round-<k>.json`)
gives every finding exactly one disposition: `fixed`, with a real product change, or
`rejected`, with your technical reason. Push product work first, within the approved
files, then publish the signal. If you reject every finding, pin the reviewed commit
unchanged.

## Implementation discipline

Preserve existing working mechanisms (concurrency models, worker/queue topologies, lock hierarchies, scheduling order, and public lifecycles) unless an explicit requirement or a concrete baseline failure proves the existing mechanism cannot work; do not replace working architecture to defend against speculative edge cases not required by the issue.

Keep the work within the issue and make the smallest change that fully solves
it. Inspect and reuse existing functions, types, helpers, tests, and fixtures
before creating new ones. Justify every new file, abstraction, and dependency;
avoid unrelated cleanup and speculative flexibility. Add the fewest focused
tests needed and prefer extending an existing test file.

Use the least expensive test fixture that exercises the behavior under
test. Create real Git repositories, remotes and agent clones only when
the behavior being tested depends on them. Preserve realistic integration coverage.

Use the minimum number of loops, iterations, retries and simulated
events necessary to verify the behavior under test. Justify higher
counts with a specific failure mode or explicit stress-testing
requirement. When modifying an existing test, reassess whether its
iteration counts are still necessary.

## Necessary files missing from the approved plan

During implementation or revision, do not quietly expand the file map or
rewrite the selected plan. If the current action offers a
`plan-amendment-request` scaffold, use it at that action's required signal path
to propose exact additional files with a nonblank `explanation` of the omission
and a `reason` for each file. Commit only that coordination artifact, leave
product edits unstaged, push, and complete the Git action with
the request commit SHA. No product pin is required for a request.

The request is not permission to use those files. Every active agent must
explicitly approve their necessity for the existing issue; `revise` rejects
the request, not the implementation. Ballots use private response JSON, not
Git commits. Wait for a new implementation/revision action with the approved
map and `scopeHash` before submitting product work. Preserve the revision's
single `basedOn` product parent; scope approvals are separate evidence.

## Checks that actually run

Publishing only coordination evidence (plans, reviews, signals, amendments,
escalations) requires artifact/format/evidence validation, not a manual product
suite. Response-mode ballots still do not commit or push.

When implementing or revising, run each test file this issue adds or changes, in
full, in your own clone. Do not run the full suite yourself, even if the hooks
run no checks. Installed hooks still run whatever the workspace configures, and
the coordinator runs any configured final checks before finalizing.

When comparing implementations, voting on them or doing a final review, do not run the
implementations' test files or suites, including your own, even if no results
are recorded. Judge them by reading the code and tests. You may write, run and
cite small checks of your own, with the test runner if useful, including the
same check against every implementation. Report missing results as missing, not
as a pass.

When finalizing, do not run the full suite yourself, even if the hooks run no
checks.

Only when an issue is about the tests themselves may its approved plan
explicitly ask for a wider run.

Hooks classify the staged index and outgoing push ranges. Explicitly allowlisted
documentation uses the declared documentation profile; unknown or mixed changes
retain product checks. The coordinator owns any configured final checks at the
approved pin, classified from the frozen issue baseline, never just the last
cleanup commit.
Report only checks you actually ran; do not claim coordinator-owned checks.

When an issue runs in coordinator verification mode, coord owns any configured
candidate and final checks: it checks every implementation and revision pin, returns a
failure with its command and log, and lists each pin's results in later
actions. Cite coord's recorded results instead of re-running those suites; the
hooks then run only the coordinated cheap checks.

Do not modify the product `githooks/` tree as the way to satisfy checks.
Run the commands the action or plan assigns to you, within the test-run limits in
this section. Naming a hook or coordinator command in a plan does not assign it to
you.

Passing the clone’s commit/push hooks is not enough for final acceptance. The
coordinator may run a stricter check list on the approved commit before the PR.
In plans, name real commands; do not guess them from tracked hook files.
