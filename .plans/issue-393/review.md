## Findings

### 1. Completion must not be reported while cleanup is still unfinished

Claude's **When a run has ended (server)** table says a completed run with unfinished hooks or cleanup and no live claim ends with code 3, and Antigravity's **GET /watch** design returns a completed summary with `"Cleanup pending"` when no issue runner is live. A completed run must remain pending until the server-side hooks and teardown are actually recorded as finished; a missing process is not a completion of those operations. A coordinator that saves `postComplete.status = "running"` and then crashes leaves `teardown.exitCode` null and releases its claim when the process dies; both plans would therefore print a terminal result and close the tunnel while the saved state still says cleanup is unfinished. Keep the state pending (or explicitly mark a failed final state) and let a later recovery finish the outstanding work before returning the completed outcome.

Plans: Claude at `8611c06d6018d9afdb89b78e5d6bfad2608bb34d`; Antigravity at `06b56b4913630f612373df4966db79225ff061ec`.

### 2. Manual detach must wait for the detach operation's clone cleanup

Copilot's **Reuse and Scope** says a missing manual session is immediately `manual-detached`, and Antigravity's manual watch rule revokes the page and reports `detached` as soon as `samePrimary` is false. The terminal result for `coord detach manual` must not precede the server operation that is still restoring and rechecking the manual clones. `detachManualClaimed` closes the tmux sessions first and only then performs its `apply` readiness pass; a missing manual session can therefore be observed while that same detach command still owns the workspace claim and is either cleaning clones or about to report a refusal. Copilot or Antigravity would let `coord remote` exit and announce detachment before the detach operation has finished. Gate manual termination on the successful absence of the tmux session **and** release of the applicable workspace-wide detach claim, and preserve a failed cleanup/refusal outcome if that operation does not finish cleanly.

Plans: Copilot at `e0aa18739c3b20d2c13d93275056496345c1e678`; Antigravity at `06b56b4913630f612373df4966db79225ff061ec`.

### 3. Failed tmux probes are not proof of an issue detach

Copilot's **Reuse and Scope** and Claude's unfinished-run table infer detached state from the existing boolean `sessionExists` result, with Claude retrying that boolean in a second poll. A detach decision must distinguish a proved absent/replaced session from an unavailable, timed-out, or failed tmux probe. The existing `tmuxSessionExists` is `(await runner(...)).exitCode === 0`, so a missing tmux executable, socket error, permission failure, or other transient nonzero result becomes `false` exactly like a genuinely absent session. An active coordinator whose tmux probe fails once (Copilot) or twice (Claude) would therefore be reported as detached and its tunnel closed even though the run is still running. Use a probe that returns and validates the original primary identity, treating any result other than a successful listing with proven absence/replacement as unknown and retryable.

Plans: Copilot at `e0aa18739c3b20d2c13d93275056496345c1e678`; Claude at `8611c06d6018d9afdb89b78e5d6bfad2608bb34d`.

## Conclusion

Revise the affected plans before implementation. Codex's plan at `f760f870ed28314bfd83bd727ab6a860b85ee59b` has no blocking finding: it waits for durable cleanup, observes the manual detach claim, and requires an authoritative listing of the bound primary before classifying detach.
