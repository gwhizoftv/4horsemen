# Plan review: issue 329

Plans reviewed:

- codex: `8d71804c5360df9b41d3f58af96831fbe5abba43`
- antigravity: `fe2682d4fd0061af19222535483d5392ba66e996`
- claude (my own): `7e4e795bb823e099a3fa1db90f9883c742903b90`

Line numbers for source files are from the issue baseline. "Plan line" means the
line in that agent's plan. I read the plans and the source; I ran no product tests
for this review.

## Findings

### Antigravity

**1. The new review rule goes into every action (plan lines 17-18).**

- **Claim:** Replace the shared reviewer sentence at `src/action.ts:179` with
  "When reviewing, comparing, or balloting: do not run the implementations' test
  files or suites...".
- **Rule:** Other evidence-only actions keep their current instructions. This is
  the issue's last acceptance example.
- **Failure:** That sentence is added to every action with no condition, so the
  join, plan, plan review and follow-up actions change too. A plan reviewer loses
  the current permission to run a test to investigate a finding, although there is
  no implementation yet. Implementers are given both "run each test file" and "do
  not run the implementations' test files" in one action. The plan's tests would
  not notice: for evidence-only actions they check only "not a manual product
  suite" (plan line 84).
- **Correction:** Use the new text only for the comparison, comparison ballot and
  consensus ballot. Keep the current sentence for other evidence-only actions, and
  assert that it is still there.

**2. Any approved plan can widen the run (plan lines 6, 10, 26, 30, 33, 42).**

- **Claim:** The rule reads "(plus any wider run named in the approved plan)", with
  no condition.
- **Rule:** The issue allows wider runs only when the issue is about the tests
  themselves, as #312 was.
- **Failure:** Plans for ordinary issues do name wide runs. The #299 plan at
  `47805aab` tells the implementer to run its test files, "then `pnpm check:fast`".
  The #309 plan at `69afaec4` adds `pnpm test:e2e` "while developing". Neither
  issue was about the tests themselves. Under this wording both runs stay
  authorized, right beside "Do not run the full suite yourself". This plan itself
  names an extra run, `pnpm check:docs` before and after committing (plan lines
  102-103 and 116). It covers the language tests, but also repeats parts of two files
  just run in full.
- **Correction:** Limit the exception to issues about the tests themselves.

**3. The test-run rule is added to the shared build note (plan lines 25-26).**

- **Claim:** `BUILD_DISCIPLINE_NOTE` gains "run each test file this issue adds or
  changes, in full... (plus any wider run named in the approved plan)".
- **Rule:** The run rule is for implementation and revision actions. Planning
  actions publish only a plan.
- **Failure:** The note is also in the plan and plan revision actions
  (`src/steps.ts:106` and `src/steps.ts:133`). A planning agent is told to run test
  files that do not exist yet, and to follow an approved plan that has not been
  chosen. In implementation actions the rule appears twice, and three times in
  coordinator verification mode (plan lines 6, 10 and 26), each worded differently.
- **Correction:** Only delete "and still run every required check" from the note.
  State the rule once, in the verification section.

**4. The repo map keeps the old instruction (plan lines 74 and 109).** See the
shared finding below.

**Scope and tests:** No new files, and existing fixtures are reused. The new
finalization text (plan lines 11-12) goes beyond the issue, which asks only for
implementation, revision, comparison and ballot changes. Splitting finalization
into its own branch is right; its wording can stay as it is. "Any configured final
checks" is a useful accuracy fix.

### Codex

**1. It does not say what happens to the reviewer sentence elsewhere (plan lines
29, 31 and 44).**

- **Claim:** "Replace the blanket reviewer sentence", then apply the new guidance to
  comparison and ballots. Document ballots have "no duty to seek product results".
- **Rule:** Other evidence-only actions keep their current instructions.
- **Failure:** An implementer can delete the sentence at `src/action.ts:179` and add
  the new text only for the three review steps. That follows the plan and passes
  every test it describes. The join, plan, plan review and follow-up actions, and the
  document ballots, then lose "missing results are not a pass" and the limit on
  additional tests.
- **Correction:** Say that all other evidence-only actions and document ballots keep
  the current sentence, and assert it for each of them.

**2. The final wording is not given (plan lines 25-35).**

- **Claim:** The plan describes what the rules should cover, but quotes no
  replacement text for any file.
- **Rule:** In a wording change, the wording is what reviewers approve, and every
  copy must state the same rule.
- **Failure:** Some lines could be either notes to the implementer or text for
  agents, such as "Count changes across the issue" and "No changed test files means
  no substitute run". One implementer would publish them and another would leave them
  out. The action, protocol, root instructions and workspace doc can then differ,
  and the tests have no agreed sentence to compare.
- **Correction:** Give the exact sentences for the implementation rule, the review
  rule and the exception once, and reuse them in each file.

**3. The repo map keeps the old instruction (plan lines 5-15).** See the shared
finding below.

**Scope and tests:** The plan stays within the issue, adds no files, and extends
existing cases with in-memory fixtures. The exception is correctly narrow. It also
handles two points the other plans miss, listed under my own plan.

### Shared by Codex and Antigravity: the repo map

- **Claim:** Codex's file list leaves out `docs/repo-map.md`. Antigravity excludes it
  as an operator document "outside the automated-action prompts".
- **Rule:** No agent instruction may ask for required checks in a way that could mean
  the full suite.
- **Failure:** `config.example.json:63` lists this file in `contextPaths`. Actions in
  such a workspace link it under "Repo context" with "Read these first to orient". Its
  lines 67-68 say the fast check is "Required before every commit that touches product
  code" and is the declared precommit check. An implementer with empty hooks would
  read that and run the suite, which is the behavior the issue describes. This
  issue's own workspace has an empty `contextPaths`, so it is not affected today.
- **Correction:** Add the file to the map and describe the commands without saying
  when an agent must run them.

### Claude (my own plan)

The peer plans show three gaps in mine.

**1. The "named commands" direction is left alone.**

- **Claim:** My plan replaces only part of "Checks that actually run" in the template
  and `AGENTS.md`.
- **Rule:** No remaining instruction may assign a full suite to an agent.
- **Failure:** Both files still say "Follow the named commands in the action or plan"
  (`AGENTS.md:119`, `templates/product/AGENTS.protocol.md:236`). An agent whose plan
  names `pnpm check` as the coordinator's check can read that as an order to run it.
  Codex's plan covers this (plan line 35); Antigravity's does not.
- **Correction:** Say that naming a hook or coordinator command in a plan does not
  assign it to the agent.

**2. The existing final-check sentence is unchanged.**

- **Claim:** My plan says its wording stays true with no final checks configured.
- **Rule:** The wording must be accurate for a product with no final checks.
- **Failure:** My new text says "any configured final checks", but the sentence at
  `src/action.ts:181` and its copies in the template and `AGENTS.md` still say the
  coordinator "owns final checks". For a product with none, the same action then
  suggests that a final check exists.
- **Correction:** Use "any configured final checks" there too, as Antigravity does.

**3. The reviewer's own implementation is not mentioned.**

- **Claim:** "Do not run the implementations' test files or suites."
- **Rule:** The limit covers every implementation being compared.
- **Failure:** A reviewer can take this to mean only the other agents' work and rerun
  their own test files during the comparison.
- **Correction:** Add "including your own", as Codex does.

## Conclusion

All three plans keep the change to wording, add no files, reuse the existing tests
and fixtures, and correctly find the second test that pins the old wording in
`test/verify-config.test.ts`.

- **Antigravity** needs changes before approval. Findings 1 and 2 conflict with the
  issue's acceptance examples and limits, and finding 3 gives planning agents a rule
  that does not apply to them.
- **Codex** has the right rules and scope. It needs to say that other actions keep
  the current reviewer sentence, give the exact wording, and add the repo map.
- **Claude** needs the three small wording additions above.

Whichever plan is selected should apply the new text only to the actions the issue
names, state each rule once per action, keep the exception to issues about the tests
themselves, update the repo map, and stop "named commands" from assigning full
suites to agents.
