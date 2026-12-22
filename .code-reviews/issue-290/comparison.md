## Comparison

I recommend **Claude for revision**. It preserved the owner's selected window when a client attached during recovery, removed the link after a misdirected client disconnected, and handled the C locale. All three pins need changes before approval.

| Candidate | Bound implementation |
| --- | --- |
| Claude | `f57c157725ab3ef5be7c24de0c97888f7aba5825` |
| Antigravity | `ac2192bccf5e9b6aef54a9618cd33321ccd53468` |
| Codex | `904f2278d12a83d650ba5a5655a98716da45523d` |

### Findings

1. **Claude `src/tmux.ts:1510–1527`, Antigravity `src/tmux.ts:1808–1816`**. Repair must require the exact primary before configuring a session. With only `coord-70` present, `has-session -t coord-7` succeeds by prefix. In a real tmux probe, Claude wrote `COORD_ISSUE=7` into `coord-70` before failing. Antigravity failed on its exact scroll target without creating `coord-7`. Exercise both start and repair with that sibling present. Require a distinct primary and unchanged sibling options and environment.

2. **Claude `src/tmux.ts:657–666,1231–1232`, Antigravity `src/tmux.ts:675–686,1222–1236`**. A printed command must preserve occupied or unrelated sessions even if pasted later. With an ungrouped `coord-7-codex` parked on `control` and a window named `codex`, both fallbacks attached to it, selected `codex` and enabled `destroy-unattached`. Closing the tab can then delete the unrelated session. Antigravity also offers these commands after failed inspection. Test the printed command in a PTY against that collision and a live grouped link. Codex's guard refused the collision.

3. **Claude `src/tmux.ts:936–947,1092–1095`**. Resume and diagnostics must validate the client ID against the exact listed link. With the link listed as `$1`, a simulated client row with an empty ID but matching name and group returned `already-open`. Require a named inspection failure without opening or moving a view for malformed rows. Also reject a mismatched ID as proof of attachment.

4. **Codex `src/tmux.ts:1103–1122`, Antigravity `src/tmux.ts:1340–1349,1397–1412`**. Selection must preserve a client that just attached. I attached a client on `control` after the last inventory read and immediately before selection. Both switched it to `codex` and called the opener again. Antigravity also ignores the refreshed attachment count on a newly created link. Repeat this interleaving and require zero opener calls and unchanged selection. Claude's tmux-side occupancy check passed.

5. **Codex `src/tmux.ts:1145–1147,1172–1176`, Antigravity `src/tmux.ts:1493–1500`**. A created link with a live client must survive the failure and expire on detach. When I switched the new client to `control` before verification, both reported the wrong window correctly but left the link alive after disconnection. Test both the live client and subsequent link removal without moving it back.

6. **Codex `src/tmux.ts:1029–1047`, Antigravity `src/tmux.ts:1113–1149`**. The inventory format must survive tmux output conversion. Under `LC_ALL=C`, tmux 3.7b emitted underscores for tab separators. Both rejected a healthy client on resume. Add this locale to a real-client case. Claude's printable separators preserved the fields.

### Scope and evidence

All three stay within the four approved product and test paths. They reuse the clipboard, scrolling and wheel helpers, pass restore authority through the existing run loop, and preserve serial Terminal opening and the agent lifecycle. Each tests actual AppleScript input against growing hooks, delayed issue and manual shells, and seven-agent clipboard behavior. Claude separates preparation, verification and cleanup. Codex shares the PTY fixture and explicitly gates shell startup. Antigravity adds useful multi-client coverage but duplicates preparation and cleanup across branches and exposes timing controls for tests.

The issue journal records successful hook runs of `check:fast` and `test:e2e` for Claude (173, 178), Antigravity (186, 191) and Codex (188, 196). I used targeted tmux and injected-runner probes for these findings. Live Terminal.app verification remains a pre-release check.
