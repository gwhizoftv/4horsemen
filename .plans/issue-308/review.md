# Issue 308 plan review

## Findings

### Grok — `b7680281dc4e14c880df4921f15301cef252640d`

1. **Draw inputs and fixed winners.** The field list goes from the stage directly to the sorted IDs. A replay using the documented bytes must agree with the tests. For issue 1 at `/origin.git`, length-prefixing each listed field for the claude/codex plan tie gives digest prefixes `06684799a2` for claude and `969d245122` for codex. That selects claude, while the test requires codex. Inserting a length-prefixed decimal count immediately before the sorted IDs reproduces all six stated two- and three-way outcomes. Specify that field in the algorithm and guide.

2. **In-flight retention.** The plan applies the new rule to every decision still pending on upgrade. A running issue must keep its selection policy through restart, including when it has published votes but has yet to write a decision. With the intended count field above, restarting the old coordinator's issue 1 after publishing the two self-votes in claude-first order would pick codex after upgrade, while uninterrupted execution picks claude. Restoring a matching journal entry cannot cover this window because no entry exists yet. Freeze the policy at issue initialization and interpret absence as the original policy throughout the run. That also keeps the existing journal replay mechanism sufficient.

3. **Tests for publication.** The restart and drop cases leave same-election republication untested. Changing only the publication commit must change the evidence identity while preserving the tied set and winner. A regression that feeds the evidence commit into the score can pass a restart using the same commit and a drop using different candidates. Compare two otherwise identical published fixtures with different commit SHAs and assert both properties.

### Claude — `86da74d10edb8391a8cf2365e9b3a478bc4d9583`

4. **Decision records and the existing hash test.** The plan wraps the evidence hash with the policy for v2, but only calls out signature updates for the existing citation test. The roster and kind assertions must still detect loss of either input. In `test/runLoop.test.ts` lines 1907–1912 the comparisons would pit a raw hash against a wrapped one. Both inequalities would pass even if the evidence hash ignored roster and kind. Compare the raw variants with the original raw hash and separately check the exact v2 wrapper, or keep those assertions on a v1 fixture and compare complete v2 derivations. This is a test correction within the listed files.

I reproduced all twelve Claude table outcomes. Scoring each candidate independently and minimizing over the canonical tied set satisfies the order requirement and preserves a surviving winner when only another tied candidate leaves. The immutable start field carries the policy into both derivation paths. The extra owner-control and scaffold edits follow directly from the required argument.

### Codex — `6a50f5ecf7ea444618ddb445c02630c633305473`

I reproduced the eight table outcomes, the reduced-roster winner and the local-origin example. The top-level policy survives the existing cursor spreads when the derived slots are cleared. Both derivations already receive that state. The planned comparison of complete v2 records covers roster and publication changes. Keep the original kind comparison at the raw evidence-hash level as in finding 4.

## Conclusion

Claude and Codex both provide a reproducible draw and retain the original policy for older issues. Preserve the evidence regression when introducing either wrapper. Grok needs the encoding, upgrade boundary and republication coverage corrected before implementation.

All three file maps stay within issue 308. They reuse the accepted-response and published-batch checks, existing hash helpers and current test fixtures. Each extends focused suites without new files or dependencies. The seven-file maps account for passing start state through callers. The five-file map keeps the policy in the existing cursor. None requires changing scheduling, locks, ballot privacy, approval gates or revision authority.
