## Comparison

| Agent | Pin | Correctness 35 | Coverage 20 | Regression 15 | Test quality 15 | Simplicity 10 | Scope 5 | Earned | Unknown | Max | Critical |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | 9b7c0fb2b1c37c172744829f16b2a321f1f49584 | 3 | 4 | 3 | 4 | 4 | 4 | 87.5 | 0 | 87.5 | none |
| antigravity | 4cfd7dcd863c72863f1d8cfcf204bb971d868e54 | 3 | 3 | 3 | 3 | 3 | 4 | 76.25 | 0 | 76.25 | none |
| codex | 2e7693d5358a8d04c2b0a76f20dee70f38f119f0 | 3 | 4 | 3 | 3 | 4 | 4 | 83.75 | 0 | 83.75 | none |

I checked the same report against each pin's `evaluateEvidence` using an in-memory mirror. The control had one bound candidate, a separate plan citation, a Regression rating of 1, 88.75 earned, a pipeline reproduction and a separate repair. All three accepted it, rejected 88.76, required the repair, accepted a matching recorded check and rejected a contradictory local exit.

All three stay within the eight approved product paths, reuse the existing evidence flow and consensus canary, and document the weights, uncertainty and calibration. At `src/runLoop.ts:719` each adds the approved requirements to comparison only. Ballot inputs, voting, tie resolution, revision ancestry and historical feedback remain intact. I found no critical failure.

Two other checks are worth sharing across revisions. At `src/evidence.ts:306` (Claude) and `src/evidence.ts:369` (Antigravity), a citation must identify the exact supporting commit. Appending `8` to the only plan SHA still passed both substring checks. At `src/evidence.ts:259` (Antigravity) and `src/evidence.ts:322` (Codex), the rubric must render as a table. Indenting the entire table by four spaces produced a Markdown code block that both accepted.

### Claude

- claude / Correctness / observed: src/evidence.ts:290
  Finding: A file citation must supply a non-placeholder filename. Replacing the sole critical source with `<path>:42` still passed. The digits make the whole string look filled while the filename is a placeholder. Test the filename independently.
- claude / Regression / observed: src/evidence.ts:330
  Finding: Unrelated findings tables must remain usable. Appending a three-column `File / Pin / Retried writes` table with `src/save.ts`, the pin and `3` rejected the control as noncontiguous. A SHA followed by a small count is insufficient to identify a detached assessment. Check the row shape too.
- claude / Test quality / observed: test/integration.test.ts:474
  Finding: The privacy test confirms one vote was actually accepted before checking that the public tip and batch stayed unchanged. Lines 511–515 also compare exported feedback against both the stored blobs and original submissions. The named mutations at `test/evidence.test.ts:1005` check specific corrections.

### Antigravity

- antigravity / Coverage / observed: src/evidence.ts:424
  Finding: Every candidate must appear exactly once across the report. Only rows inside the detected table are checked. Appending another full row after the notes for the same agent and pin with six 4s, 100 earned and no blocker still passed alongside the blocked 88.75 row. Add a detached-row case with both scores present.
- antigravity / Correctness / observed: src/evidence.ts:252
  Finding: A demonstrated blocker needs a concrete repair. Replacing the repair with `unknown` or `TBD.` still passed. Normalize the placeholder before validating the field.
- antigravity / Regression / observed: src/evidence.ts:535
  Finding: Reviewers must be able to add ordinary file references. Adding `- src/io/save.ts:42 also handles retry.` rejected the control for an unbound candidate. The parser treated path separators as note delimiters.
- antigravity / Test quality / observed: test/integration.test.ts:435
  Finding: The export test should detect missing approval files. It checks for one matching approval SHA shared by three voters. An export containing only one approval would satisfy that assertion. Check the voter paths and read each exported file.
- antigravity / Simplicity / risk: src/orderScaffold.ts:170
  Finding: The row shape should follow the shared criteria. Both row templates spell out six rating fields and `src/evidence.ts:476` uses fixed offsets for totals. A column change could leave the supplied row out of sync with the generated header. Derive the cells and offsets from the shared list.

### Codex

- codex / Correctness / observed: src/evidence.ts:253
  Finding: A blocker must carry an unambiguous, filled repair. Appending a second indented `Repair: Delete the old file immediately.` after the instruction to retain it passed. Only the expected positions are read. A sole repair of `TBD.` also passed at line 211. Test both malformed notes.
- codex / Regression / observed: src/evidence.ts:238
  Finding: Ordinary prose outside notes must remain legal. Appending `- src / test / docs: all updated` rejected the control as a malformed note. Require a recognizable evidence key before treating a slash-separated list as a note.
- codex / Test quality / observed: test/evidence.test.ts:847
  Finding: A note mismatch test must isolate that rule. Changing `unknown` to 4 leaves 72.5 earned and 15 unknown, so arithmetic alone guarantees rejection even if the note check disappears. Set the totals to 87.5, 0 and 87.5 and assert the mismatch diagnostic.
- codex / Simplicity / observed: src/evidence.ts:263
  Finding: The row checker uses the same ordered weights as the scaffold, computes exact quarter-points in one pass and keeps calculations separate from note parsing. The integration test reuses one manifest reader across exports.

### Verification

The action supplied no coordinator check results. I assessed test quality from the fixtures and assertions at each pin. My earlier local `pnpm check:fast` and `pnpm test:e2e` passed at the Codex pin. The focused comparisons above establish only the reported behaviors. Full-suite results for Claude and Antigravity remain unverified here.
