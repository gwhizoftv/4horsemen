# Issue 307: report how agents win plan and implementation votes

`coord analytics` gains a per-run selection breakdown and a summary over a named
set of runs. Both are derived, read-only, from state the coordinator already
records. No workflow, ballot, winner, schema or journal event changes.

## Exact File List to be changed or deleted

| File | Change |
| --- | --- |
| `src/state.ts` | `readAnalyticsRuntime` also returns the evidence it already parses: `profile`, `completed`, `derived`, `acceptedResponses`, `ballotBatches`. For runtime formats 2 and 3 this evidence is `null`. No schema change. |
| `src/analytics.ts` | `buildAnalytics` accepts that optional evidence and adds `selections` to `AnalyticsReport` (`null` when not supplied). `renderAnalytics` prints the section after "Phase count". The calculations live in the new module. |
| `src/cli.ts` | `analytics` accepts `--issues <a,b,c>`, mutually exclusive with `--issue`. Update the usage text and the `analytics` help line. |
| `test/analytics.test.ts` | Classification, metric and aggregation cases. |
| `test/runLoop.decisions.test.ts` | Extend the existing drop-and-reopen case with report assertions. |
| `test/cli.test.ts` | One case for the summary command. |
| `docs/analytics.md` | New section: both commands, definitions, denominators, exclusions, example report, reference sample. |
| `docs/repo-map.md` | Add the new module to the Analytics row and to "Reporting on a finished run". |

No file is deleted. `package.json` is not changed.

## Exact file list to be created

| File | Why it is needed |
| --- | --- |
| `src/selectionAnalytics.ts` | Pure functions: evaluate one stage of one run, aggregate many, render both. `src/analytics.ts` is already 993 lines about one run's time and tokens. The summary spans runs and shares none of that logic, so a separate module keeps both readable. |

No new test file, fixture file or dependency.

## Reuse and Scope

### What already exists

- `cursors.derived.planSelection` and `.implementationSelection` are the
  effective decisions. A drop clears or replaces them and a restart reloads
  them, so reading them needs no replay of roster history.
- Each decision records its own `activeRoster`, `algorithm`, `tiedAgents`,
  winner and exact citations. A ballot citation has `agent`, `actionId`,
  `submissionSha` (the response digest) and `evidenceCommitSha`.
- `cursors.acceptedResponses` holds each choice. `cursors.ballotBatches` holds
  each batch's `status` and `commitSha`.
- `decision-derived` journal events hold earlier decision IDs.
- Reuse `readAnalyticsRuntime`, `existingContext`, `context`, `parseIssue`,
  `allowedFlags`, `issueRuntimePaths`, and the exported state types
  (`CursorsState`, `BallotBatch`, `JournalEvent`).
- Tests reuse `election`, `publication`, `selectionTick` and `fixture` in
  `test/runLoop.decisions.test.ts`; `acceptedResponse` and
  `publishedBallotBatchFixture` style builders and `setup` in
  `test/cli.test.ts`; and `start` in `test/analytics.test.ts`.

### Evaluating one stage of one run

1. Take the effective decision. Its own roster is the electorate, not the
   current `activeRoster`: a late drop can legitimately retain an earlier
   decision made by more voters.
2. Candidates are the agents cited as `plan` or `implementation` inputs who are
   also in the decision roster. This matches `pluralityResult`.
3. Require exactly one ballot citation per roster member, all naming one
   `evidenceCommitSha`, and a `published` batch of the matching kind with that
   commit and the same agent, action ID and digest for every entry.
4. Join each citation to one accepted response of that stage by agent, action
   ID and digest, then read its choice. Every choice must be a candidate.
5. The recorded winner must share the lead. For `plurality-draw-v2`, the
   recorded `tiedAgents` must equal the leaders found (empty if there is no tie).

If steps 3 to 5 fail, the stage is `unavailable` with a reason. It is never
guessed, recounted into a different winner, or partly tallied.

Classification uses `votes` for the leader and `voters` for the roster, tested
in this order so each result has one class:

| Class | Condition |
| --- | --- |
| tie-break | two or more candidates share the lead |
| unanimous | `votes === voters` |
| majority | `2 * votes > voters` |
| plurality | otherwise |

The report shows the recorded algorithm and what it does on a tie:
`plurality-active-roster-v1` takes the first tied agent in active-roster order;
`plurality-draw-v2` uses the recorded hash draw. It does not rerun either rule.
Winning share is `votes / voters`. Margin is the leader's votes minus the
highest other candidate's votes: 0 for a tie, and all the leader's votes if
there is no other candidate.

### Exclusions

Each run and stage is either counted once or excluded for exactly one reason,
checked in this order:

| Reason | When |
| --- | --- |
| run unavailable | state is absent or unreadable; the error is shown |
| incomplete run | summary only: the run is not completed |
| missing evidence | runtime format 2 or 3, which lacks this ballot-batch evidence, or a check above failed |
| solo | no effective decision and a solo profile or one remaining agent; or a one-agent decision roster |
| not in profile | implementation stage of a `reviewed` run, which has no such vote |
| no effective decision | none of the above explains its absence |

Superseded decisions are a separate count: distinct journaled decision IDs of
that kind other than the effective one. They are not another run exclusion,
because the same run can still contribute its effective result.

For an unfinished run, the single-run view shows a stage only once its published
decision exists. Before that it prints `no published selection` and nothing
about responses received, choices or an interim tally. The same applies after a
drop reopens voting.

### Summary metrics

Plan and implementation figures are never combined. For each agent and stage,
over counted elections only:

| Metric | Numerator | Denominator |
| --- | --- | --- |
| Participation | ballots the agent cast | counted elections with the agent in the roster |
| Win rate, with wins split by class | elections won | counted elections where the agent was a candidate |
| Self-vote rate | ballots cast for itself | ballots it cast |
| Peer endorsements | other agents' ballots for it | other agents' ballots in elections where it was a candidate |

A zero denominator prints `n/a`, not 0%. Participation is normally 100%, since a
selection needs every active agent's ballot; the count is the useful part.

Each stage also prints:

- an endorsement matrix, voter by candidate, as `votes/opportunities`. An
  opportunity is a ballot the voter cast while that candidate was eligible. The
  diagonal is self-votes;
- one line per election: issue, winner, class, votes, margin and winning share;
- the mean margin and mean winning share, each election weighted equally;
- counted elections, exclusions by reason with issue numbers, and superseded
  decisions.

### Command

```sh
coord analytics --issue 299 --coord-runtime <root>
coord analytics --issues 285,298,299 --coord-runtime <root>
coord analytics --issues 255,285 --coord-runtime <root-a>,<root-b>
```

With `--issues`, `--coord-runtime` may list several roots separated by commas.
This is required, not speculative: the issue's reference sample is split across
two local workspaces (17 runs in one, 3 in the other), so one root cannot
reproduce it. `--product` and workspace inference work as they do today.

- Repeated issue numbers count once. Malformed entries are errors.
- An issue found in more than one listed root is an error. Choosing one
  silently could count the wrong run.
- An absent or unreadable run is reported as excluded and the rest continue. If
  no run can be read, the command fails.
- `--issues` ignores `COORD_ISSUE` and reads no vendor transcripts.
- `--issue` keeps its current behavior, with only the new section added.

### Out of scope

JSON output, dashboards, automatic discovery of runs, consensus and amendment
ballots, changes to selection policy, and reconstructing format 2 or 3 choices.

## Tests

Each new assertion fails today because the section and flag do not exist.

`test/analytics.test.ts`, using small in-memory builders:

1. **Classification table.** 3–0 is unanimous, 2–1 majority, 2–1–1 plurality and
   2–2–1 a tie-break, plus 1–1. Each gives one win, with its margin and share.
   The tie runs under both algorithms with a recorded winner that is not first
   alphabetically, proving the winner is read rather than recalculated.
2. **Self-votes and endorsements.** A and B each choose themselves: both are 1/1
   self and 0/1 peer, and only the recorded winner gets the tie-break win. Then
   A and B choose A while C chooses B: A has one self-vote and 1/2 peer; B has 0
   self and 1/2 peer. Check the matrix in the same case.
3. **Aggregation.** Combine runs with different rosters and both stages, plus
   solo, `reviewed`, incomplete, format 3, an unpublished batch and a citation
   with no matching response. Check every denominator, that an agent absent from
   a roster gains no opportunity, that stages stay separate, and that each
   exclusion appears once. The unpublished run's rendered output must contain no
   choice or tally.

`test/runLoop.decisions.test.ts`:

4. **Roster change and restart.** Extend `reopens a tied selection after
   dropping %s`. After the drop, a report built from `readAnalyticsRuntime`
   shows no published selection. After republication and a fresh read from disk,
   it shows one result for the reduced roster and one superseded decision.

`test/cli.test.ts`:

5. **Command.** `--issues` over two roots with a duplicate and an absent issue
   prints the summary and the exclusion. State and journal bytes are unchanged.
   `--issue` with `--issues`, an issue present in both roots, and a set with no
   readable run all fail clearly.

While developing, run:

```sh
pnpm exec vitest run --config vitest.config.ts test/analytics.test.ts test/runLoop.decisions.test.ts
pnpm exec vitest run --config vitest.system.config.ts test/cli.test.ts -t analytics
```

The commit hook owns `pnpm check:fast`; the
coordinator owns the final checks.

### Reference sample

I ran a throwaway read-only script using the joins above over the 20 listed
runs. The implementer should reproduce these with the finished command and
report the result; the automated tests must not depend on those workspaces.

| Stage | Elections | Ballots | Self-votes | Unanimous | Majority | Plurality | Tie-break |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Implementation | 20 | 57 | 31 | 6 | 8 | 0 | 6 |
| Plan | 20 | 57 | 25 | 13 | 4 | 0 | 3 |

For implementations, Codex won 15 (6 unanimous, 5 majority, 4 tie-breaks) and
chose itself on 18 of 20 ballots. These match the issue exactly. Issues 261 and
287 each have one superseded plan decision.

## Alternatives Rejected

- **Rebuild results from the journal.** It would need its own rules for drops,
  retries and restarts. The cursor state already holds the effective decision.
- **Read ballots from the evidence branch.** This adds Git access to an offline
  command. The recorded digests and published commit already bind each choice.
- **Tally all accepted responses for a stage.** This can include unpublished or
  reopened ballots, which the issue forbids exposing.
- **Call the exported `deterministicWinner`.** It applies the current roster and
  policy, so it could disagree with a historical decision.
- **Accept only one runtime root.** The reference sample could then be reported
  only as two partial summaries whose rates cannot be read as one.
- **Add a separate command.** The issue asks to extend `coord analytics`.
- **Put everything in `src/analytics.ts`.** It would mix cross-run voting totals
  into a long single-run timing module.

## Risks and Mitigations

| Risk | Mitigation |
| --- | --- |
| Private choices leak from an open vote | Choices are read only through an effective decision and its published batch. Test 3 checks the rendered text. |
| A retained decision is judged by a later, smaller roster | Use the decision's own roster throughout. |
| Old or damaged evidence skews rates | Exclude the whole stage with a reason; never tally part of it. |
| A live run changes between reading cursors and journal | A new decision could briefly appear as superseded in the single-run view. The summary accepts only completed runs, so its figures are unaffected. |
| Selection counts are read as a quality score | The section heading and docs say a selection chooses a starting point for revision and does not measure final quality. |
| Small samples look conclusive | Every rate prints its numerator and denominator. |
| A runtime path contains a comma | Comma splitting applies only with `--issues`; document the limit. `--issue` still accepts such a path. |

## Conclusion

Read the effective decision, verify its published ballots, classify it once, and
aggregate only what verifies. This needs one new pure module, a wider return
value from the existing reader and one new flag. The method already reproduces
the issue's reference figures, and historical winners stay exactly as recorded.
