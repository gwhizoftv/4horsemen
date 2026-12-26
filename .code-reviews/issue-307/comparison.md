# Issue 307 implementation comparison

## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | `fd6d52ca40b053a38e4370e39ef6e17a1576a46d` | 4 | 4 | 4 | 4 | 3 | 4 | 97.5 | 0 | 97.5 | none |
| codex | `ebdb5be58920efb4fa477686b082c5081b0b0394` | 3 | 4 | 2 | 4 | 4 | 4 | 83.75 | 0 | 83.75 | none |
| antigravity | `03f2241eac2a8b27151a8473f48326126e925484` | 4 | 4 | 3 | 4 | 2 | 4 | 91.25 | 0 | 91.25 | none |

- selected-plan from codex: `321452a88ea3c75c7505d3adaabf04d2d5c52ba9`

- claude / Correctness / observed: repro `coord analytics --issues <20 reference runs>` over both workspaces, exit 0: 57 implementation ballots, 31 self-votes, 6 unanimous, 8 majority, 6 tie-breaks, 15 Codex wins
  Finding: The issue's reference totals must be reproduced from published evidence. They are, and per-election share and margin, eligible win rates and the endorsement matrix are all present. No defect found.
- claude / Regression / observed: src/cli.ts:327
  Finding: Shared lookup must keep its behavior for other commands. Start-header read failures are now rethrown as a new error class for every command that resolves an issue, dropping the original error type and cause. The message is unchanged and no caller was found that inspects the type, so no deduction.
- claude / Simplicity / observed: src/electionAnalytics.ts:251
  Finding: The change should add no more machinery than the two views need. This module is 382 lines against 199 for codex with the same reference results. Separate evidence, result, status and rendering types mean a new coverage reason must be threaded through several places.
- codex / Correctness / observed: src/electionAnalytics.ts:143
  Finding: A run that has ended must not be described as still waiting for a vote. The label depends only on `completed`, so a copy of run 299 marked abandoned with no implementation decision printed "Issue 299  pending" in the single-run view. The other two reported it as missing. The multi-run summary excludes abandoned runs correctly, so totals are unaffected.
- codex / Regression / observed: src/cli.ts:813
  Finding: The approved plan requires safe single-run errors to be kept. The catch wraps lookup and argument resolution as well as state reads, and replaces nearly every error. For an issue never started, `coord analytics --issue 9999` in an onboarded clone printed only "Cannot read analytics for issue 9999."; the existing guidance "No runtime state exists for issue 9999 and this repository. Run coord 9999." is lost. Outside a Git worktree it likewise hides the instruction to pass `--product`. The owner is told a run is unreadable when it does not exist or the location is wrong. A focused test is to run an absent issue through a valid product and expect the "Run coord" guidance.
- codex / Simplicity / observed: src/electionAnalytics.ts:35
  Finding: Decisive strength. One 199-line module covers evidence checks, supersession and pooling, and it reproduced every reference total. It reuses the existing batch-kind, path and profile helpers.
- antigravity / Correctness / observed: repro `coord analytics --issues <20 reference runs>` over both workspaces, exit 0: same totals as the other two
  Finding: Decisive strength. Totals, rates, means and matrix agree, and coverage separates missing decisions from unavailable evidence with a specific reason. With the plan ballots removed from a copy of run 299 it reported "accepted selection response is missing or ambiguous for a bound voter".
- antigravity / Regression / risk: src/cli.ts:729
  Finding: The plan leaves operational commands and their diagnostics unchanged. New symlink refusals were added inside the shared `matchesConfig`, which also serves non-analytics commands through `existingIssueRuntime`. A workspace whose issue folder is a symlink could therefore newly fail at lookup in those commands. This was inferred from the call sites, not reproduced. The guard belongs in the analytics lookup.
- antigravity / Simplicity / observed: src/cli.ts:2029
  Finding: Working lookup code should be reused. The analytics branch repeats workspace resolution inline for both the single-run and multi-run paths instead of calling `existingContext`, so a later lookup fix must be made in several places. Together with a 1,021-line election module, the source change is well over twice the size of either peer's for the same reference results.

**How this was checked.** I read each implementation's source changes, tests and documentation. I built all three pins in scratch folders and ran them read-only on the same 20 runs, on runs 110 (format 3) and 170, on live run 307 and on the same invalid inputs. Abandoned, missing-evidence, missing-journal and symlink cases used scratch copies. Plan totals also agreed: 57 ballots, 25 self-votes, 13 unanimous, 4 majority, 3 tie-breaks and 2 superseded decisions.

**Test evidence.** Test quality is judged by reading. All three suites check classification, pooled denominators, zero votes versus no opportunity, publication mismatches under both policies, restart, drops, format 3, multiple workspaces and private-text redaction. I tried the focused suites in scratch copies, but every pin failed there, including mine, with file-permission and entry-point errors from that setup. Those runs are not counted for or against anyone. No coordinator-recorded results were listed for these pins.
