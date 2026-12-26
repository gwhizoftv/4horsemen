# Plan review: issue 307

Reviewed pins:

- claude `e2d298f04f5df291897d2ab0e68663dad5d0147b` (my own plan)
- codex `fb9651c52c2863b925294852274db45f7595ead1`
- antigravity `1dbb1266d0c6bf61b4b3270ba335f74dd01ada1e`

All three plans use the same sound core: take the effective decision from
`cursors.derived`, use that decision's own roster, verify its published batch,
keep the recorded winner, and classify from the counts. The findings below are
where they differ in ways that change results.

To check claims I ran a throwaway read-only script over the 20 reference runs,
listed test files with Vitest, and read the source. I ran no product tests.

## Findings

### Codex and Antigravity

**1. The reference sample cannot be summarized (important).**

- *Claim:* Codex "Choose the runs" and Antigravity section 4 resolve every
  `--issues` entry under one workspace or one `--coord-runtime`.
- *Rule:* The summary must cover the set of completed runs the owner specifies,
  and the documentation must show how to reproduce it.
- *Failure:* The issue's 20 runs are in two local workspaces: 17 under
  `4horsemen` and 3 (285, 298, 299) under `4horsemen-new-coord`. From either
  root, some requested runs are reported missing. The totals of 57 ballots, 31
  self-votes and 6 ties never appear in one report, and the owner must merge
  rates by hand.
- *Correction:* Let `--coord-runtime` accept several roots with `--issues`, and
  reject an issue found in more than one.

### Codex

**2. The matrix cannot distinguish "never endorsed" from "never eligible".**

- *Claim:* "Calculate and display both views" specifies a voter-by-candidate
  *count* matrix. Opportunities are given only per candidate, in total.
- *Rule:* Figures combined across different rosters need a denominator where
  eligibility varies.
- *Failure:* Voter A shows 0 for candidate C both when A passed over C in ten
  elections and when they never shared one. The owner would read the second as a
  lack of support.
- *Correction:* Print `votes/opportunities` in each cell, or `n/a` when there
  were no opportunities.

**3. The repository map is left out (minor; also Antigravity).**

- *Claim:* The file lists add an analytics module but omit `docs/repo-map.md`.
- *Rule:* That map names the files that own each area, including Analytics and
  "Reporting on a finished run".
- *Failure:* An agent using the map to change vote reporting is sent only to
  `src/analytics.ts`. The file cannot be added later without an amendment.
- *Correction:* Add `docs/repo-map.md` to the changed files.

### Antigravity

**4. Reviewed runs are reported as solo work.**

- *Claim:* Section 2, step 2 puts the implementation stage of a `reviewed` run
  in the `solo` category.
- *Rule:* Exclusion reasons must be true, because the issue asks for solo
  evidence to be reported separately.
- *Failure:* A three-agent reviewed run holds a plan election, then adds one to
  the solo count for implementation. The report claims solo work that did not
  happen.
- *Correction:* Use a separate "not in profile" reason.

**5. The focused test command skips the CLI tests.**

- *Claim:* Tests: `pnpm vitest run test/analytics.test.ts test/cli.test.ts`.
- *Rule:* A named verification command must run the tests it names.
- *Failure:* The default `vitest.config.ts` excludes `test/cli.test.ts`. I ran
  `vitest list --filesOnly` with those two paths and it listed only
  `test/analytics.test.ts`. A broken `--issues` command would look green.
- *Correction:* Run the CLI file with `vitest.system.config.ts`, as the other
  two plans do.

**6. Three sources for one choice add failure modes without adding evidence.**

- *Claim:* Section 2, step 5 resolves each choice from the response archive,
  `acceptedResponses` and the journal, and drops the election if a present
  source disagrees or an archived file fails verification.
- *Rule:* Make the smallest change that solves the issue; do not add defenses
  for cases it does not require.
- *Failure:* A damaged archive file removes an election whose decision,
  published batch and accepted response all still agree. It also requires an
  archive-reading callback in the state reader and tests for disagreements. In
  the reference runs, `acceptedResponses` alone resolved all 114 ballots and
  matched the archive every time.
- *Correction:* Use `acceptedResponses`, joined by agent, action ID and digest.
  Report anything unmatched as missing.

**7. The roster-change test does not exercise a roster change.**

- *Claim:* The drop, reopen and restart case is built from synthetic decisions
  D1 and D2 in `test/analytics.test.ts`. `test/runLoop.decisions.test.ts` is not
  in the file list.
- *Rule:* That acceptance example must be tested against the state the
  coordinator actually writes.
- *Failure:* If `dropOwnerAgent` or re-derivation leaves a different shape from
  the hand-built one, the report is wrong and the test still passes.
- *Correction:* Extend the existing `reopens a tied selection after dropping %s`
  case, which already drops, republishes and re-derives through real code.

### Claude (my own plan)

**8. An abandoned run can be counted (important).**

- *Claim:* The summary's "incomplete run" exclusion tests only whether the run
  is completed.
- *Rule:* The summary covers completed runs, not abandoned ones.
- *Failure:* `coord abandon` sets `abandoned: true` without clearing `completed`
  (`src/cli.ts:2109`), so a run finished and then abandoned has both flags and
  would be counted. None of the reference runs is affected.
- *Correction:* Require `completed && !abandoned`, as both peers do.

**9. A decision awaiting its cursor update is called superseded (also
Antigravity).**

- *Claim:* My plan and Antigravity section 2, step 1 treat every journaled
  decision ID other than the effective one as superseded.
- *Rule:* A decision is superseded only if a later decision or a roster reset
  replaced it.
- *Failure:* The journal is written before the cursor. If the coordinator stops
  between the two, the single-run view reports the newest decision as superseded
  when nothing replaced it. My plan calls this brief, but it lasts until the
  coordinator restarts.
- *Correction:* Use Codex's rule: follow `supersedes` links from the effective
  decision, and treat journal-only decisions as pending unless a recorded drop
  invalidated them.

**10. The retained-decision rule has no test.**

- *Claim:* My plan says a late drop can retain a decision made by more voters,
  but its tests cover only a drop that reopens voting.
- *Rule:* A rule that decides the denominator needs a test that fails without it.
- *Failure:* An implementation that uses the final roster would pass every listed
  test and then drop or miscount that election.
- *Correction:* Add Codex's case of a retained decision with a smaller final
  roster.

### Claude and Codex

**11. Usable format 3 ballots are reported as unavailable (minor).**

- *Claim:* Both plans exclude all format 2 and 3 elections for lack of ballot
  batch evidence.
- *Rule:* Report evidence as missing only when it is missing.
- *Failure:* Format 3 ballots were pushed as Git commits. Completed run 110 in
  the `coord` workspace has decisions citing those commits, and
  `cursors.accepted` records a choice for each. A summary would drop two
  elections whose choices are available.
- *Correction:* Either accept Antigravity's citation join for format 3, or keep
  the exclusion and state plainly that format 3 is unsupported. The second is
  acceptable: the reference runs are all format 4.

### Scope, reuse and tests

- One new pure module is justified in all three plans. `src/analytics.ts` is 993
  lines about a single run, and the summary shares none of that logic.
- No plan changes selection, publication, owner controls or stored schemas, so
  existing workflow mechanisms are preserved.
- Codex's stricter checks on batch path, round and roster order are safe. All 40
  reference elections and 114 ballots satisfy them.
- Codex and Claude have focused tests. Antigravity's grow mainly because of the
  extra sources in finding 6.

## Conclusion

No plan should be used unchanged, but no finding requires a new design.

- **Codex** has the most careful evidence rules, including abandonment, pending
  decisions and retained rosters. It needs several runtime roots (1) and matrix
  opportunities (2).
- **Claude** can reproduce the reference sample and has a complete matrix. It
  needs the abandonment check (8), Codex's superseded rule (9) and the
  retained-roster test (10).
- **Antigravity** defines its metrics clearly and handles format 3. It needs
  several roots (1), a correct reviewed-run reason (4), a working test command
  (5), a single choice source (6) and a test through the real drop path (7).

Either the Codex or the Claude plan is a good base once the corrections listed
for it are made. Findings 1 and 8 matter most, because each changes which
elections are counted.
