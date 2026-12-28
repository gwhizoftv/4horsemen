## Findings

### Codex — `6ca1e1faed5a247e2f6655a4fc5f6b5949591bca`

1. **Compare the selected report, lines 25–27**, stops at the first stack frame. Different assertions in one test must remain distinguishable when Vitest supplies the failing expression. If the baseline fails on `expect(first.exitCode).toBe(0)` and the approved commit fails on `expect(second.exitCode).toBe(0)`, both can print the same title and “expected 1 to be 0” with identical diffs. The plan drops the distinguishing evidence and pauses for a shared failure. Retain the source expression identified by the caret without the line number or neighboring source. Test both a different expression and a line shift.

2. **Compare the selected report, line 25**, relies on excluding noise outside the report. Incidental paths and log identifiers must also compare equal when the failing test includes them in its own diagnostic. Two otherwise identical errors ending in `(log: /tmp/coord-loop-abc123/verification-logs/one.log)` and `(log: /tmp/coord-loop-def456/verification-logs/two.log)` still enter the signature verbatim. Coord sends the shared failure back once. Put changing log metadata inside a group in the shared fixture and normalize that context while retaining literal asserted values.

3. **Route the failure once, lines 35–39**, requires both the signal and final SHAs to match. The repeat guard should follow the unchanged commit being checked within the same action and policy. A new evidence-only signal can name the same final SHA under `src/evidence.ts:873–889`. Rewriting that signal on every correction then allows unlimited reissues for the identical checked commit. Keep the exact submission SHA for authorized replay, but compare the checked pin for repeat detection. Exercise a new signal for the same pin and a genuinely new final pin separately.

### Claude — `40e1348d201c4b0ad24ade2b9a693bc3750f7445`

4. **Completion choice, lines 75–78, and test 3** prefer a syntactically valid marker over the paused submission on resume. Recovery must preserve the authorized retry through fresh verification. I checked `parseCompletion` with forty zeroes, the marker used in the existing missing-tool test. It accepts that string as a SHA. Recording it at `src/runLoop.ts:4228–4235` drops the retry via `src/state.ts:1698–1705` before reachability is checked. A stale marker can thus turn owner recovery into another agent correction without ever rerunning the paused pin. Keep the bound replay for both pause reasons and test resume with a changed marker.

### Antigravity — `56bc82791dcf813817247084a78b4add6f750ef7`

5. **Failure group details, lines 6–17**, include every body line until a divider or footer. Matching assertions must survive source movement. Inserting a comment above a failing assertion shifts both the Vitest stack location and numbered code frame. Neither is removed by the proposed substitutions, so identical assertions produce different signatures and an incorrect reissue. Compare the assertion payload and marked expression without stack locations, source numbers or surrounding code.

6. **Tick persistence, lines 60–62**, records a rejection before the decision to reissue. The repeat guard must count a correction actually issued. If the coordinator restarts after this write but before `reissue` clears the original marker, the next tick reads that same marker and pauses on a supposed resubmission. The agent never gets the first correction for an approved-only failure. Carry the record alongside the baseline flag and save it in the existing reissue mutation at `src/runLoop.ts:3073–3095`.

### Findings common to Claude and Antigravity

7. **Claude's stableText, lines 34–49, and Antigravity's normalizeSignatureText, lines 8–18**, transform titles and assertion data based on token shape. Changed asserted values and distinct parameterized test titles must remain different. Claude collapses literal color codes `a1b2c3d4` and `e5f60718`. Antigravity collapses an asserted timeout string changing from `100ms` to `200ms`. Either can cause a false shared pause even with the same source expression. Restrict substitutions to identifiable run metadata and include a literal lookalike in the values-only test.

8. **Both plans' file lists and later backticked references** expand the approved scope. The extracted map must match the listed edits. Running `extractApprovedPaths` on the bound files yielded 15 paths for Claude's six edits and 27 for Antigravity's eight. Both authorize edits to `test/runLoop.workflow.test.ts` despite promising to leave it unchanged. Dotted expressions also become paths. Move read-only references into Reuse and Scope or remove path-like inline code formatting outside that section. Verify exact map equality before resubmission.

## Conclusion

Revise before implementation. All three plans reuse the current report parser, final gate, pause and verification fixtures. None needs a new file, dependency, scheduler or publication mechanism. Codex's seven extracted paths match its list. Claude's documentation paragraph fits the change, but substituting a new submission during resume expands the recovery lifecycle. Antigravity's pure parser tests are a good place for the value variations. Keep the real mirror tests focused on routing, restart and publication instead of duplicating each parser case through the gate.

The review used the exported plans, the existing code and tests, and local checks of file extraction and marker parsing. No product suite was run.
