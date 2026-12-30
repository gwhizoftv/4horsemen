# Issue 374 plan — owner typing before the run, forced owner sends, and Antigravity prompt suggestions

## Exact File List to be changed or deleted

- `src/cli.ts` — after a fresh issue is initialized, set the existing manual pause before the initial tick; print that the owner may type to agents and must unpause to start JOIN delivery; update `/steer` and `n` help so both are owner-forced terminal sends.
- `src/ownerControls.ts` — keep `queueOwnerGuidance`; add the owner-forced `/steer` dispatch that queues guidance and requests immediate terminal delivery of that text.
- `src/runLoop.ts` — while a fresh issue is still on JOIN and manually paused with no published orders, prepare and publish JOIN `action.md` files without automatic delivery; send owner `/steer` text through the same owner-reminder transport as `n`; allow `n` and `/steer` during that startup pause once JOIN is published.
- `src/tmux.ts` — when an automatic Antigravity send sees a non-empty composer that is not this action's message, type one Space, recapture, and continue only if the composer is then empty or holds this action's message; keep the measured palette-103 startup hint as empty; leave Grok's existing Space-to-focus path unchanged.
- `src/interactive.ts` — document startup pause, forced `n`, and forced `/steer` delivery.
- `src/terminal.ts` — extend the owner-reminder contract only if `/steer` needs a distinct message kind on the existing `remind` path.
- `docs/readiness-policy.md` — record the startup pause, the Antigravity Space probe, and that owner `n` / `/steer` may type even when a prompt looks occupied.
- `docs/coord-driver.md` — record that `coord start` begins paused, that unpause starts the run, and that `/steer` both queues guidance and force-sends it.
- `README.md` — mention the startup pause and forced owner sends in the existing owner-control summary.
- `test/tmux.test.ts` — Antigravity Space-probe cases, including a suggestion that clears and a draft that remains.
- `test/cli.test.ts` — fresh start leaves the issue manually paused and does not auto-send JOIN.
- `test/interactive.test.ts` — `/steer` still queues and now reports immediate owner delivery.
- `test/runLoop.runner.test.ts` — startup pause publishes JOIN without automatic send; `n` and `/steer` can force delivery while that pause holds; later manual pause stays observation-only.

No files are deleted.

## Exact file list to be created

No product files are created. This plan is the coordination artifact at `.plans/issue-374/plan.md`.

## Reuse and Scope

Reuse `setOwnerPause` / `setPaused`, the existing paused `runTick` observation path, `queueOwnerGuidance` / `enqueueOwnerGuidance` / `bindOwnerGuidance`, `sendOwnerReminder` and `TmuxController.remind`, `composerLineEmpty` and the Antigravity ruled-composer checks, `renderNudgeText`, and the current JOIN prepare/publish path. Reuse the existing test fixtures in `test/tmux.test.ts`, `test/cli.test.ts`, `test/interactive.test.ts`, and `test/runLoop.runner.test.ts`. Do not add a new terminal backend, a new pause flag, or a new owner command.

A fresh `coord start` launches agent terminals, writes runtime state, then sets manual pause before JOIN delivery. The owner can attach and type trust answers, settings, or other startup input. Unpause with the existing `p` / `coord resume` path starts automatic JOIN delivery. Resume of an already-started issue does not re-pause.

During that initial JOIN pause only, the run loop still prepares and publishes JOIN orders so `n` and `/steer` have something to send. Automatic delivery stays off until unpause. A later manual pause keeps today's observation-only behavior.

`n` continues to resend the outstanding action and to bypass automatic readiness, spacing, budgets, and holds. The owner may force it whenever an action is outstanding, including when the composer looks occupied. Grok sign-in, trust, and permission screens still block `n`, because Enter would answer those screens. Final-review first-send checks stay in place.

`/steer <text>` still queues durable guidance for the next cohort and still binds that snapshot into later `action.md` files. It also immediately sends the same text to every active agent through the owner-reminder transport. The owner judges whether that send is safe. Completed or abandoned issues still refuse `/steer`.

Automatic Antigravity delivery keeps refusing turn chrome, verify overlays, trust dialogs, and menus. If the prompt is otherwise ready and the composer holds unrecognized text, coord types one Space and recaptures. An empty composer, the known palette-103 hint, or this action's pending message may then proceed. Remaining text is still `antigravity-composer-not-ready`. The Space probe is automatic only; owner `n` / `/steer` do not need it because those sends already type over a draft.

Out of scope: changing vendor launch flags, rewriting placeholder-color tables without a measured capture, in-flight `/steer` as a replacement for queued `action.md` guidance, and automatic typing into trust or permission dialogs.

## Tests

Implementation runs each of these files in full:

- `test/tmux.test.ts` — an Antigravity box whose unrecognized suggestion disappears after Space receives the normal text-and-Enter send; a box that still holds text after Space sends no action text and returns `antigravity-composer-not-ready`; the existing palette-103 startup hint still sends with no Space; turn chrome, menus, and trust dialogs still send nothing; owner `remind` still types over a draft.
- `test/cli.test.ts` — `coord start` records `manualPaused` and `paused`, launches the issue, and does not inject JOIN before unpause; help text names the startup pause and forced `/steer`.
- `test/interactive.test.ts` — `/steer keep helpers` queues that text and reports that it was sent to the agents; empty `/steer` is still rejected.
- `test/runLoop.runner.test.ts` — a paused JOIN start publishes `action.md` and sends nothing automatically; `n` then delivers the outstanding JOIN action; `/steer` journals the queue and delivers the steer text; a later manual pause still does not prepare the next cohort.

These cases fail on the current baseline: start auto-sends when the prompt looks ready, unrecognized Antigravity composer text is refused with no Space probe, and `/steer` only queues.

## Alternatives Rejected

- Start unpaused and rely only on readiness waits. The owner still races the first automatic JOIN send, and a changed startup prompt can stall the run with no owner window.
- Teach coord every new Antigravity suggestion string or color. The issue reports that the prompt changed; a Space probe matches the requested test and does not depend on one measured hint.
- Make `/steer` immediate-only and drop queued `action.md` guidance. Later recipients, reissues, and restarts would lose the durable snapshot.
- Auto-answer trust or settings dialogs. The owner asked to type those answers, not to have coord guess them.
- Start paused and leave JOIN unpublished until unpause. Then `n` and `/steer` cannot force the first send after the owner has typed.

## Risks and Mitigations

- Unattended `coord start` now waits for unpause. Mitigation: print the pause and the unpause command at start; `coord resume --run` remains the non-interactive recovery.
- The Space probe can insert a space into a real owner draft. Mitigation: the issue accepts that; recapture still refuses leftover text, and the owner can edit the pane.
- Forced `/steer` or `n` can interrupt a turn or append to a draft. Mitigation: that is the requested owner override; automatic sends keep the current keystroke-safety checks; Grok permission screens still block `n`.
- Publishing JOIN during the startup pause could let an agent read `action.md` before delivery. Mitigation: that is already true for pull delivery; automatic typing still waits for unpause or an explicit owner send.
- A later manual pause must not start publishing the next cohort. Mitigation: the publish-without-send exception applies only while JOIN orders are still unpublished.

## Conclusion

Issue 374 is solved by pausing a fresh start so the owner can type to agents, letting the owner force `n` and `/steer` to the terminals, and probing an unrecognized Antigravity composer with Space before treating it as a draft. Existing pause, reminder, guidance-queue, and composer checks stay in place except for those three owner-facing changes.
