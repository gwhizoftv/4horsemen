# Issue 354 plan review

## Findings

### 1. Antigravity and Claude grant more file access than their lists declare

Antigravity lists five files (lines 25–35) and Claude lists four (lines 51–97). The coordinator must derive exactly those intended paths. I ran `extractApprovedPaths` on the bound plans. It returned **25** for Antigravity, **7** for Claude and **3** for Codex. It scans backticks outside Reuse and Scope and Review Dispositions, including examples in tests, risks and diagnosis.

Antigravity's map would allow changes to the production branch preparation code, the machine tests and both Vitest configs despite expressly leaving them alone. Claude's would allow edits to `test/verificationRunner.test.ts` despite line 154 calling it read-only, plus paths named `runLoop.decisions` and `verified.excerpt`. The implementation scope check would accept such edits. Move reference-only tokens into Reuse and Scope or use plain prose. Verify the extracted set against the intended list.

### 2. Antigravity and Claude can still omit the only timeout

Antigravity's excerpt rule (lines 64–68) and Claude's section rule (lines 73–83) keep report order within the eight-line limit. The timed-out test and its message must survive selection together. Vitest 4.1.12's `printErrorsSummary` prints failed suites before failed tests. With four distinct suite errors and the single #351 timeout, the first eight primary lines are four suite titles and their messages. Applying the proposed cutoff to those lines followed by the actual #351 pair omitted both the test and the timeout. The correction would repeat that omission.

Prioritize a complete timeout group before applying the line and character limits. Put the suite errors ahead of the timeout in the proposed noisy-output regression. Keep the full signature and raw log unchanged.

### 3. Antigravity's shared template changes unrelated tests and risks invalid remotes

The template design (lines 50–61, 95–103) replaces the local, offline and online fixtures throughout the file and rewrites a Git config line with a regular expression. Independent clones must still fetch from the intended origin for any valid temporary directory. In a small check with `git config --file - --get remote.origin.url`, Git read an unquoted replacement of `/tmp/team#2/batch/origin.git` as `/tmp/team`. A successful regex match would still leave a broken remote. Even the clean clone could then refuse on fetch instead of naming the three blocking agents.

Sharing one existing seed within the affected batch avoids the URL rewrite and the new file-wide setup and teardown. It also avoids changing unrelated offline, refresh and cleanup tests. Update the count on line 75 from 22 to the 25 expanded cases in #351.

### 4. Antigravity overstates the explanation for the last slowdown

The third jump and conclusion (lines 21–23 and 111) attribute the timeout to moving from file rank 11 to 12. The issue record must distinguish measured contention from a proposed explanation for a particular increase. A file's queue position does not establish what ran alongside its twelfth test. In #337 and #343 the preceding tests took 36.84 and 36.75 seconds respectively. In #343 the machine file took 39 ms and the decisions file grew from 30.67 to 65.71 seconds. Those logs cannot isolate a rank effect from changes in concurrent work. Recording rank as the proven cause would give the owner a diagnosis unsupported by those measurements.

Report the load comparison, label the scheduling explanation as inference and preserve a short diagnosis for the #354 update after plan cleanup.

### 5. Codex leaves out the candidate correction

Codex's file list and diagnostic display (lines 3–7 and 35–37) rely on finalization already forwarding the excerpt. The acceptance criterion asks for the timeout in a failing check's summary and correction. A coordinator candidate check can run the same Vitest command. At `src/runLoop.ts:3629–3636`, its rejection carries only the command failure, log path and optional note. Even a perfect excerpt would disappear before `buildOrder` constructs the correction. Add that file for the bounded excerpt formatting and extend the existing failing-candidate test. No change to the verification decision is needed.

### 6. Codex loses the first title of a grouped failure

Codex's pairing rule (line 35) requires the error before the next FAIL title. A shared error must retain the test names it explains. Vitest's `printTaskErrors` groups identical stacks and prints consecutive titles followed by one message. For two parameterized cases with the same timeout at one declaration, the first title would be dropped even though all three lines fit. Accumulate the consecutive titles until their common diagnostic and cover this in the planned regression row.

## Conclusion

- **Antigravity** `3794316fe1c8a1170fdcfd6ed86d3fb140038539` reuses Git and both verification fixtures. Narrow the fixture changes and correct the map, diagnosis and cutoff. The gate test can cover the reported timeout once. Keep separate runner cases only for distinct parsing behavior.
- **Claude** `82189a4f40420a41ea88d839433dae071c963dfc` provides the strongest direct load comparison. Copying a pristine seed before edits preserves independent indexes and branch refs. The adjacent two-clone case has documented timing risk and uses the same helper. Its existing gate tests are a focused place to verify both corrections. Correct the map and timeout priority.
- **Codex** `56b1e58bf8950cd4c902fdab368bda6dc063113d` scopes the fixture to the reported batch and reuses real fetches, ancestry checks and the final gate fixture. The matched fast-tier measurements target the reported load effect. Extend coverage to candidate corrections and grouped titles.

All three retain the four-state batch, existing scheduling and timeout, and need no new files or dependencies. The coordinator's full check remains necessary to establish the actual timing margin.
