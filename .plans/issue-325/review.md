## Findings

1. Claude `cc50d0352de0b58f40327264bcc931ce30af4a14`, Tests steps 1–4. The test should verify what a newly opened browser shows before any subsequent session repair. The existing fixture calls `terminal.ensureSession` after browser launch, and the proposed steps then reset Claude's row and call `browser.ensureSession` before checking either browser. A change that configures browser rows only in the repair loop would pass while every fresh launch still shows the default window list until reattach. Check the rendered browser rows immediately after browser open, before Terminal repair, then reuse that assertion after the simulated upgrade. Poll for the redraw in both places.

2. Codex `d2fc46b553aa2e02b327afd0d2b64d858eb0cf1d`, file map and Tests step 1. For an exact match to the acceptance example the machine name should start in column one. The space after `#[align=left]` prints a blank first column and the literal option assertion would require that indentation. The issue's suggested format includes this space, so I consider this a minor presentation point. Start the format with `#{host_short}` as in Claude's plan.

## Conclusion

Both plans correctly gate on link kind, so a fallback printed in browser mode stays unchanged. Both reuse `linkedSessionOptions` through `prepareView` and the same-group repair in `ensureSession`, preserving shared windows and client lifecycles. Each extends one existing `realOwnerViews` case with no new files or dependencies. Claude's documentation sentence is within scope. I recommend Claude's unpadded format and rendered assertions with Codex's separate check before repair. The prototype results are Claude's reported evidence. I did not run product tests for this review.
