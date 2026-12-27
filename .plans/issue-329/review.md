# Issue #329 plan review

## Findings

### Antigravity — `fe2682d4fd0061af19222535483d5392ba66e996`

1. **Build note and template, lines 24–33.** The plan puts a whole-file run in the shared build note and tests for its presence there. Only implementers and revisers should get that assignment, in their own clone. Planning and plan revision must retain their evidence-only instructions. Both planning tasks include this note (`src/steps.ts:106,133`), so a planner would be told to run proposed files before they exist. Delete the blanket check clause from the note and its template copy. Give the own-clone instruction once in the implementation and revision branch for both modes. Assert its absence from the actual planning tasks.

2. **Wider runs, lines 6–18, 33–44 and 118.** The proposal allows “any wider run named in the approved plan” for implementers and gives reviewers an unconditional prohibition. Wider runs require an issue about the tests themselves and an explicit request in its approved plan. An ordinary feature plan naming a system suite would allow the implementer to run it. Conversely, a reviewer of a test-focused issue like #312 would be told to skip the very run the approved plan requests. State and test the same narrow exception for both roles.

3. **Tests and risks, lines 99–104, 110 and 116.** The plan prescribes the three changed files plus two manual runs of `pnpm check:docs`. This wording issue calls for just the changed test files in full. The script at `package.json:18` repeats filtered cases from two files and runs the unchanged language tests twice. It also omits the scaffold test despite the plan's claim that all three files are wired into it. Keep the three-file command and leave configured checks to their owners.

### Codex — `8d71804c5360df9b41d3f58af96831fbe5abba43` and Antigravity

4. **File maps, Codex lines 5–15 and Antigravity lines 5–55 and 109.** Both omit the agent repo map. Instructions about what an agent must run should remain accurate when hook lists are empty. The example workspace names `docs/repo-map.md` as context (`config.example.json:63`), and the action asks agents to read it first. Lines 67–70 still require `pnpm check:fast` before every product commit and promise a prepush command. An agent with empty hooks would get the same conflicting direction that prompted manual runs in #294. Include the small command-description correction Claude proposes. The context is advisory, so this affects guidance only.

### Claude — `7e4e795bb823e099a3fa1db90f9883c742903b90`

5. **Protocol and root replacement boundaries, lines 96–142.** The proposed edits leave “Follow the named commands in the action or plan” intact in `templates/product/AGENTS.protocol.md:236–237` and `AGENTS.md:119–120`. Listing a coordinator check in a plan must confer no permission to run it manually. An ordinary plan that documents the full final suite alongside its focused command would still give an agent conflicting instructions to follow both commands and to avoid the full suite. Qualify that sentence in both existing files to respect who runs each command and the test-focused exception.

## Conclusion

Claude's action selection best preserves the existing evidence-only instructions. Comparison and the two ballots that judge implementations or revisions bind product pins. Plan and amendment ballots bind documents (`src/runLoop.ts:695–726,747–749`). Keep that distinction, Claude's documentation corrections and Codex's qualification on named commands.

All three plans reuse the renderer, scaffold, protocol and existing test fixtures. None adds files or changes hooks, configuration or coordinator execution. The three changed test files cover the relevant boundaries. I checked the exported plans and their file maps against the source and issue. Claude's scratch results are author-reported. I ran no product tests for this review.
